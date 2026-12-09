// Reads (and runs) the right-click options that other apps registered with
// Windows - "Edit with Notepad++", 7-Zip, WinRAR, "Open Git Bash here"...
//
// This code only ever runs in a short-lived HELPER PROCESS (the same exe started
// with --shellmenu / --shellinvoke). App extensions are other people's DLLs: if
// one hangs or crashes, it takes the helper down, never the Claude File window.

use serde::Serialize;
use std::time::{Duration, Instant};
use windows::core::{Interface, BOOL, HSTRING, PCSTR, PSTR, PWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    ILFindLastID, IContextMenu, IContextMenu2, IShellFolder, SHBindToObject, SHBindToParent, SHParseDisplayName,
    CMF_NORMAL, CMINVOKECOMMANDINFO, GCS_VERBW,
};
use windows::Win32::UI::WindowsAndMessaging::*;

#[derive(Serialize)]
struct Item {
    label: String,
    verb: String,
    idx: String,
    children: Vec<Item>,
}

unsafe fn parse(path: &str) -> windows::core::Result<*mut ITEMIDLIST> {
    let mut pidl = std::ptr::null_mut();
    SHParseDisplayName(&HSTRING::from(path), None, &mut pidl, 0, None)?;
    Ok(pidl)
}

unsafe fn build(paths: &[String], bg: bool) -> windows::core::Result<(IContextMenu, HMENU)> {
    let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    let cm: IContextMenu = if bg {
        let pidl = parse(&paths[0])?;
        let folder: IShellFolder = SHBindToObject(None, pidl, None)?;
        folder.CreateViewObject(HWND::default())?
    } else {
        let mut abs = Vec::new();
        for p in paths {
            abs.push(parse(p)?);
        }
        let folder: IShellFolder = SHBindToParent(abs[0], None)?;
        let children: Vec<*const ITEMIDLIST> = abs.iter().map(|p| ILFindLastID(*p) as *const ITEMIDLIST).collect();
        folder.GetUIObjectOf(HWND::default(), &children, None)?
    };
    let menu = CreatePopupMenu()?;
    cm.QueryContextMenu(menu, 0, 1, 0x7FFF, CMF_NORMAL).ok()?;
    Ok((cm, menu))
}

fn clean(s: &str) -> String {
    let s = s.split('\t').next().unwrap_or("");
    let mut out = String::new();
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '&' {
            if chars.peek() == Some(&'&') {
                out.push('&');
                chars.next();
            }
        } else {
            out.push(c);
        }
    }
    out.trim().to_string()
}

struct Raw {
    label: String,
    id: u32,
    sub: HMENU,
    skip: bool,
}

unsafe fn item_at(menu: HMENU, i: u32) -> Option<Raw> {
    let mut buf = [0u16; 512];
    let mut mii = MENUITEMINFOW {
        cbSize: std::mem::size_of::<MENUITEMINFOW>() as u32,
        fMask: MIIM_FTYPE | MIIM_ID | MIIM_SUBMENU | MIIM_STRING | MIIM_STATE,
        dwTypeData: PWSTR(buf.as_mut_ptr()),
        cch: 511,
        ..Default::default()
    };
    GetMenuItemInfoW(menu, i, true, &mut mii).ok()?;
    let len = (mii.cch as usize).min(511);
    Some(Raw {
        label: clean(&String::from_utf16_lossy(&buf[..len])),
        id: mii.wID,
        sub: mii.hSubMenu,
        skip: mii.fType.0 & MFT_SEPARATOR.0 != 0 || mii.fState.0 & (MFS_DISABLED.0 | MFS_GRAYED.0) != 0,
    })
}

/// Lets an extension fill a submenu it builds only when opened.
unsafe fn init_popup(cm: &IContextMenu, sub: HMENU, pos: u32) {
    if let Ok(cm2) = cm.cast::<IContextMenu2>() {
        let _ = cm2.HandleMenuMsg(WM_INITMENUPOPUP, WPARAM(sub.0 as usize), LPARAM(pos as isize));
    }
}

unsafe fn walk(cm: &IContextMenu, menu: HMENU, prefix: &str, depth: u32) -> Vec<Item> {
    let mut out = Vec::new();
    let n = GetMenuItemCount(Some(menu)).max(0) as u32;
    for i in 0..n.min(200) {
        let Some(raw) = item_at(menu, i) else { continue };
        if raw.skip || raw.label.is_empty() {
            continue;
        }
        let idx = if prefix.is_empty() { i.to_string() } else { format!("{prefix}.{i}") };
        if !raw.sub.is_invalid() {
            if depth >= 3 {
                continue;
            }
            init_popup(cm, raw.sub, i);
            let children = walk(cm, raw.sub, &idx, depth + 1);
            out.push(Item { label: raw.label, verb: String::new(), idx, children });
        } else {
            let mut vb = [0u16; 160];
            let mut verb = String::new();
            if raw.id >= 1 && cm.GetCommandString((raw.id - 1) as usize, GCS_VERBW, None, PSTR(vb.as_mut_ptr() as *mut u8), 159).is_ok() {
                let len = vb.iter().position(|&c| c == 0).unwrap_or(0);
                verb = String::from_utf16_lossy(&vb[..len]);
            }
            out.push(Item { label: raw.label, verb, idx, children: Vec::new() });
        }
    }
    out
}

unsafe extern "system" fn any_visible(hwnd: HWND, l: LPARAM) -> BOOL {
    if IsWindowVisible(hwnd).as_bool() {
        *(l.0 as *mut bool) = true;
        return BOOL(0);
    }
    BOOL(1)
}

unsafe fn invoke(paths: &[String], bg: bool, idx: &str, label: &str) -> Result<(), String> {
    let (cm, mut menu) = build(paths, bg).map_err(|e| e.message())?;
    let steps: Vec<u32> = idx.split('.').filter_map(|s| s.parse().ok()).collect();
    let mut found = None;
    for (n, &i) in steps.iter().enumerate() {
        let raw = item_at(menu, i).ok_or("That option is no longer available.")?;
        if n + 1 == steps.len() {
            found = Some(raw);
        } else {
            if raw.sub.is_invalid() {
                return Err("That option is no longer available.".into());
            }
            init_popup(&cm, raw.sub, i);
            menu = raw.sub;
        }
    }
    let raw = found.ok_or("That option is no longer available.")?;
    if raw.label != label || raw.id < 1 || !raw.sub.is_invalid() {
        return Err("That option changed - open the menu again.".into());
    }
    let dir = std::ffi::CString::new(paths[0].clone()).ok();
    let ici = CMINVOKECOMMANDINFO {
        cbSize: std::mem::size_of::<CMINVOKECOMMANDINFO>() as u32,
        lpVerb: PCSTR((raw.id - 1) as usize as *const u8),
        lpDirectory: match (&dir, bg) {
            (Some(d), true) => PCSTR(d.as_ptr() as *const u8),
            _ => PCSTR::null(),
        },
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    cm.InvokeCommand(&ici).map_err(|e| e.message())?;
    // Stay alive briefly so the extension can finish starting its program; if it
    // opened a window of its own inside this helper, stay until that closes.
    let t0 = Instant::now();
    loop {
        let mut msg = MSG::default();
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        std::thread::sleep(Duration::from_millis(25));
        let mut visible = false;
        let _ = EnumThreadWindows(GetCurrentThreadId(), Some(any_visible), LPARAM(&mut visible as *mut bool as isize));
        let e = t0.elapsed();
        if (e > Duration::from_millis(2500) && !visible) || e > Duration::from_secs(3600) {
            break;
        }
    }
    Ok(())
}

/// Entry point of the helper process. Returns the process exit code.
/// args: --shellmenu <item|bg> <path>...            -> prints JSON to stdout
///       --shellinvoke <item|bg> <idx> <label> <path>...
pub fn run_helper(args: &[String]) -> i32 {
    let bg = args.get(1).map(|s| s == "bg").unwrap_or(false);
    unsafe {
        if args[0] == "--shellmenu" {
            let paths = &args[2.min(args.len())..];
            if paths.is_empty() {
                return 2;
            }
            match build(paths, bg) {
                Ok((cm, menu)) => {
                    let items = walk(&cm, menu, "", 0);
                    println!("{}", serde_json::to_string(&items).unwrap_or_else(|_| "[]".into()));
                    0
                }
                Err(_) => {
                    println!("[]");
                    1
                }
            }
        } else {
            if args.len() < 5 {
                return 2;
            }
            match invoke(&args[4..], bg, &args[2], &args[3]) {
                Ok(()) => 0,
                Err(e) => {
                    println!("{e}");
                    1
                }
            }
        }
    }
}
