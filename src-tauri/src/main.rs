// Claude File - backend.
// Rule #1 of this file: nothing here may ever block the window. Every piece of
// disk work runs on its own thread, streams results, can be cancelled, and
// anything small is wrapped in a timeout.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod shellmenu;

use serde::Serialize;
use std::collections::HashSet;
use std::ffi::OsStr;
use std::fs;
use std::io::Read;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

const ATTR_DIR: u32 = 0x10;
// Cloud placeholder flags: OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS
const ATTR_CLOUD_ONLY: u32 = 0x1000 | 0x40000 | 0x400000;

// ---------------------------------------------------------------- helpers

static CANCELLED: OnceLock<Mutex<HashSet<u64>>> = OnceLock::new();

fn is_cancelled(id: u64) -> bool {
    CANCELLED
        .get_or_init(Default::default)
        .lock()
        .map(|s| s.contains(&id))
        .unwrap_or(false)
}

/// Run `f` on its own thread and give up waiting after `d`.
fn with_timeout<T: Send + 'static>(
    d: Duration,
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(f());
    });
    rx.recv_timeout(d)
        .map_err(|_| "Timed out: the drive or cloud provider did not answer in time.".to_string())
}

/// Async wrapper: never blocks the async runtime, never waits longer than `secs`.
async fn bg<T: Send + 'static>(
    secs: u64,
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || with_timeout(Duration::from_secs(secs), f))
        .await
        .map_err(|e| e.to_string())?
        .and_then(|r| r)
}

/// Async wrapper with no timeout (for real work like copy/delete) - still off the UI thread.
async fn work<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

fn nice_err(e: &std::io::Error) -> String {
    use std::io::ErrorKind::*;
    match e.kind() {
        NotFound => "This location doesn't exist. It may have been moved, renamed, or the drive is unplugged.".into(),
        PermissionDenied => "Access denied. Windows won't let this account open it.".into(),
        _ => {
            let s = e.to_string();
            match e.raw_os_error() {
                Some(21) => "The drive is not ready (no disc or card inserted).".into(),
                Some(53) | Some(67) => "The network location can't be reached.".into(),
                _ => s,
            }
        }
    }
}

fn filetime_ms(ft: u64) -> i64 {
    if ft == 0 {
        0
    } else {
        (ft / 10_000) as i64 - 11_644_473_600_000
    }
}

/// The "full system" edition: every Dangerous setting always on, deep system access
/// at every start (Windows still asks each time), no update checks.
/// Built with:  cargo build --release --features full-system
const FULL_SYSTEM: bool = cfg!(feature = "full-system");

/// Set when the app was restarted as administrator ("deep system access"): the
/// elevated copy may run under a different Windows account, so it is told where
/// the original user's settings live.
static APPDATA_OVERRIDE: OnceLock<PathBuf> = OnceLock::new();

fn app_dir() -> PathBuf {
    if let Some(d) = APPDATA_OVERRIDE.get() {
        return d.clone();
    }
    let d = dirs::config_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("ClaudeFile");
    let _ = fs::create_dir_all(&d);
    d
}

fn wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

// ---------------------------------------------------------------- listing

#[derive(Serialize, Clone)]
struct Entry {
    n: String, // name
    d: bool,   // is directory
    s: u64,    // size in bytes
    m: i64,    // modified (unix ms)
    a: u32,    // raw Windows attributes
    #[serde(skip_serializing_if = "Option::is_none")]
    p: Option<String>, // full path (search results only)
}

/// Build an entry from the metadata Windows already returned with the directory
/// listing. This never opens the file, so cloud placeholders are not downloaded
/// and the OneDrive sync client is never asked anything per file.
fn entry_from(name: String, md: &fs::Metadata) -> Entry {
    let a = md.file_attributes();
    Entry {
        n: name,
        d: a & ATTR_DIR != 0,
        s: md.file_size(),
        m: filetime_ms(md.last_write_time()),
        a,
        p: None,
    }
}

#[derive(Serialize, Clone)]
struct ListMsg {
    id: u64,
    entries: Vec<Entry>,
    done: bool,
    error: Option<String>,
    ms: u64,
}

#[tauri::command]
async fn cancel(req_id: u64) {
    if let Ok(mut s) = CANCELLED.get_or_init(Default::default).lock() {
        s.insert(req_id);
    }
}

#[tauri::command]
async fn list_dir(path: String, req_id: u64, on_event: Channel<ListMsg>) -> Result<(), String> {
    std::thread::spawn(move || {
        let t0 = Instant::now();
        let send = |entries: Vec<Entry>, done: bool, error: Option<String>| {
            on_event
                .send(ListMsg { id: req_id, entries, done, error, ms: t0.elapsed().as_millis() as u64 })
                .is_ok()
        };
        let rd = match fs::read_dir(&path) {
            Ok(r) => r,
            Err(e) => {
                send(vec![], true, Some(nice_err(&e)));
                return;
            }
        };
        let mut batch: Vec<Entry> = Vec::with_capacity(512);
        let mut last = Instant::now();
        let mut first = true;
        for item in rd {
            if is_cancelled(req_id) {
                return;
            }
            let Ok(item) = item else { continue };
            let name = item.file_name().to_string_lossy().into_owned();
            let e = match item.metadata() {
                Ok(md) => entry_from(name, &md),
                Err(_) => Entry { n: name, d: false, s: 0, m: 0, a: 0, p: None },
            };
            batch.push(e);
            if first || batch.len() >= 500 || last.elapsed() > Duration::from_millis(40) {
                first = false;
                if !send(std::mem::take(&mut batch), false, None) {
                    return;
                }
                last = Instant::now();
            }
        }
        send(batch, true, None);
    });
    Ok(())
}

/// Recursive name search, streamed, cancellable, capped in time and results.
#[tauri::command]
async fn search_dir(path: String, query: String, req_id: u64, on_event: Channel<ListMsg>) -> Result<(), String> {
    std::thread::spawn(move || {
        let t0 = Instant::now();
        let q = query.to_lowercase();
        // A query like "*.exe", ".py" or "ext:png" searches for that file type only.
        let want_ext = parse_ext_query(&q);
        let send = |entries: Vec<Entry>, done: bool, error: Option<String>| {
            on_event
                .send(ListMsg { id: req_id, entries, done, error, ms: t0.elapsed().as_millis() as u64 })
                .is_ok()
        };
        let mut stack = vec![PathBuf::from(&path)];
        let mut batch: Vec<Entry> = Vec::new();
        let mut found = 0usize;
        let mut last = Instant::now();
        let mut note = None;
        'outer: while let Some(dir) = stack.pop() {
            let Ok(rd) = fs::read_dir(&dir) else { continue };
            for item in rd {
                if is_cancelled(req_id) {
                    return;
                }
                if t0.elapsed() > Duration::from_secs(30) {
                    note = Some("Search stopped after 30 seconds - showing what was found.".to_string());
                    break 'outer;
                }
                let Ok(item) = item else { continue };
                let Ok(md) = item.metadata() else { continue };
                let name = item.file_name().to_string_lossy().into_owned();
                let is_link = md.file_type().is_symlink();
                if md.file_attributes() & ATTR_DIR != 0 && !is_link {
                    stack.push(item.path());
                }
                let hit = match &want_ext {
                    Some(ext) => md.file_attributes() & ATTR_DIR == 0 && name.rsplit('.').next().map(|e| e.eq_ignore_ascii_case(ext)).unwrap_or(false) && name.contains('.'),
                    None => name.to_lowercase().contains(&q),
                };
                if hit {
                    let mut e = entry_from(name, &md);
                    e.p = Some(item.path().to_string_lossy().into_owned());
                    batch.push(e);
                    found += 1;
                    if found >= 5000 {
                        note = Some("Showing the first 5,000 matches.".to_string());
                        break 'outer;
                    }
                }
                if !batch.is_empty() && last.elapsed() > Duration::from_millis(60) {
                    if !send(std::mem::take(&mut batch), false, None) {
                        return;
                    }
                    last = Instant::now();
                }
            }
        }
        send(batch, true, note);
    });
    Ok(())
}

// ---------------------------------------------------------------- home / drives

#[derive(Serialize, serde::Deserialize)]
struct Place {
    name: String,
    path: String,
    kind: String,
}

#[derive(Serialize)]
struct Drive {
    path: String,
    label: String,
    kind: String,
    total: u64,
    free: u64,
}

#[derive(Serialize)]
struct Home {
    places: Vec<Place>,
    drives: Vec<Drive>,
}

fn drive_details(root: String) -> (String, u64, u64) {
    use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetVolumeInformationW};
    let w = wide(&root);
    let mut name = [0u16; 261];
    let (mut avail, mut total, mut free) = (0u64, 0u64, 0u64);
    unsafe {
        GetVolumeInformationW(
            w.as_ptr(),
            name.as_mut_ptr(),
            name.len() as u32,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
        );
        GetDiskFreeSpaceExW(w.as_ptr(), &mut avail, &mut total, &mut free);
    }
    let len = name.iter().position(|&c| c == 0).unwrap_or(0);
    (String::from_utf16_lossy(&name[..len]), total, avail)
}

#[tauri::command]
async fn home_info() -> Result<Home, String> {
    work(|| {
        use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};
        let mut places = Vec::new();
        let mut add = |name: &str, kind: &str, p: Option<PathBuf>| {
            if let Some(p) = p {
                places.push(Place { name: name.into(), kind: kind.into(), path: p.to_string_lossy().into_owned() });
            }
        };
        add("Desktop", "desktop", dirs::desktop_dir());
        add("Downloads", "downloads", dirs::download_dir());
        add("Documents", "documents", dirs::document_dir());
        add("Pictures", "pictures", dirs::picture_dir());
        add("Music", "music", dirs::audio_dir());
        add("Videos", "videos", dirs::video_dir());
        add("OneDrive", "cloud", std::env::var_os("OneDrive").map(PathBuf::from));
        add("User folder", "user", dirs::home_dir());
        if APPDATA_OVERRIDE.get().is_some() {
            // Running as administrator: show the original user's folders, saved before the restart.
            if let Ok(txt) = fs::read_to_string(app_dir().join("places.json")) {
                if let Ok(saved) = serde_json::from_str::<Vec<Place>>(&txt) {
                    if !saved.is_empty() {
                        places = saved;
                    }
                }
            }
        } else if let Ok(txt) = serde_json::to_string(&places) {
            let _ = fs::write(app_dir().join("places.json"), txt);
        }

        // Drive letters come from a bitmask (instant, touches no disk). Details
        // (label, free space) are asked in parallel with one shared deadline, so
        // a dead network drive or empty card reader can't hold anything up.
        let mask = unsafe { GetLogicalDrives() };
        let mut pending = Vec::new();
        for i in 0..26u32 {
            if mask & (1 << i) == 0 {
                continue;
            }
            let root = format!("{}:\\", (b'A' + i as u8) as char);
            let kind = match unsafe { GetDriveTypeW(wide(&root).as_ptr()) } {
                2 => "removable",
                3 => "fixed",
                4 => "network",
                5 => "cd",
                6 => "ram",
                _ => "unknown",
            };
            let (tx, rx) = mpsc::channel();
            let r2 = root.clone();
            std::thread::spawn(move || {
                let _ = tx.send(drive_details(r2));
            });
            pending.push((root, kind, rx));
        }
        let deadline = Instant::now() + Duration::from_millis(900);
        let mut drives = Vec::new();
        for (root, kind, rx) in pending {
            let (label, total, free) = rx
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap_or_default();
            drives.push(Drive { path: root, label, kind: kind.into(), total, free });
        }
        Ok(Home { places, drives })
    })
    .await
}

// ---------------------------------------------------------------- details

#[derive(Serialize)]
struct Props {
    path: String,
    is_dir: bool,
    size: u64,
    created: i64,
    modified: i64,
    accessed: i64,
    attrs: u32,
}

#[tauri::command]
async fn stat_path(path: String) -> Result<Props, String> {
    bg(4, move || {
        let md = fs::symlink_metadata(&path).map_err(|e| nice_err(&e))?;
        let a = md.file_attributes();
        Ok(Props {
            path,
            is_dir: a & ATTR_DIR != 0,
            size: md.file_size(),
            created: filetime_ms(md.creation_time()),
            modified: filetime_ms(md.last_write_time()),
            accessed: filetime_ms(md.last_access_time()),
            attrs: a,
        })
    })
    .await
}

#[derive(Serialize, Clone)]
struct SizeMsg {
    id: u64,
    bytes: u64,
    files: u64,
    folders: u64,
    done: bool,
    partial: bool,
}

/// Folder size: streamed running total, cancellable, gives up after 20 seconds.
#[tauri::command]
async fn dir_size(path: String, req_id: u64, on_event: Channel<SizeMsg>) -> Result<(), String> {
    std::thread::spawn(move || {
        let t0 = Instant::now();
        let (mut bytes, mut files, mut folders) = (0u64, 0u64, 0u64);
        let mut stack = vec![PathBuf::from(&path)];
        let mut last = Instant::now();
        let mut partial = false;
        'outer: while let Some(dir) = stack.pop() {
            let Ok(rd) = fs::read_dir(&dir) else { continue };
            for item in rd {
                if is_cancelled(req_id) {
                    return;
                }
                if t0.elapsed() > Duration::from_secs(20) {
                    partial = true;
                    break 'outer;
                }
                let Ok(item) = item else { continue };
                let Ok(md) = item.metadata() else { continue };
                if md.file_attributes() & ATTR_DIR != 0 {
                    folders += 1;
                    if !md.file_type().is_symlink() {
                        stack.push(item.path());
                    }
                } else {
                    files += 1;
                    bytes += md.file_size();
                }
                if last.elapsed() > Duration::from_millis(120) {
                    last = Instant::now();
                    if on_event
                        .send(SizeMsg { id: req_id, bytes, files, folders, done: false, partial: false })
                        .is_err()
                    {
                        return;
                    }
                }
            }
        }
        let _ = on_event.send(SizeMsg { id: req_id, bytes, files, folders, done: true, partial });
    });
    Ok(())
}

#[tauri::command]
async fn path_kind(path: String) -> Result<String, String> {
    bg(4, move || {
        Ok(match fs::metadata(&path) {
            Ok(md) if md.is_dir() => "dir",
            Ok(_) => "file",
            Err(_) => "missing",
        }
        .to_string())
    })
    .await
}

#[derive(Serialize)]
struct Preview {
    text: String,
    truncated: bool,
}

/// First 64 KB of a text file. Refuses cloud-only files so a preview never
/// triggers a download.
#[tauri::command]
async fn read_preview(path: String) -> Result<Preview, String> {
    bg(3, move || {
        let md = fs::symlink_metadata(&path).map_err(|e| nice_err(&e))?;
        if md.file_attributes() & ATTR_CLOUD_ONLY != 0 {
            return Err("Online-only file - not downloaded for preview.".into());
        }
        const MAX: usize = 64 * 1024;
        let mut buf = vec![0u8; MAX];
        let mut f = fs::File::open(&path).map_err(|e| nice_err(&e))?;
        let mut n = 0;
        while n < MAX {
            match f.read(&mut buf[n..]) {
                Ok(0) => break,
                Ok(k) => n += k,
                Err(e) => return Err(nice_err(&e)),
            }
        }
        buf.truncate(n);
        if buf.iter().take(4096).any(|&b| b == 0) {
            return Err("Not a text file.".into());
        }
        Ok(Preview { text: String::from_utf8_lossy(&buf).into_owned(), truncated: md.file_size() as usize > n })
    })
    .await
}

/// "*.exe", ".py", "ext:png" -> Some("exe"/"py"/"png"); anything else -> None.
fn parse_ext_query(q: &str) -> Option<String> {
    let q = q.trim();
    let rest = q.strip_prefix("*.").or_else(|| q.strip_prefix("ext:")).or_else(|| q.strip_prefix('.'))?;
    if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric()) {
        Some(rest.to_lowercase())
    } else {
        None
    }
}

#[derive(Serialize)]
struct TextFile {
    text: String,
    truncated: bool,
    binary: bool,
    readonly: bool,
}

const TEXT_MAX: u64 = 8 * 1024 * 1024; // the Seer editor opens files up to 8 MB

/// Full text of a file, for the built-in editor ("Claude File Seer").
#[tauri::command]
async fn read_text(path: String) -> Result<TextFile, String> {
    bg(5, move || {
        let md = fs::symlink_metadata(&path).map_err(|e| nice_err(&e))?;
        if md.file_attributes() & ATTR_DIR != 0 {
            return Err("That's a folder, not a file.".into());
        }
        if md.file_attributes() & ATTR_CLOUD_ONLY != 0 {
            return Err("This file is online-only. Open it in Claude File first so Windows downloads it, then try again.".into());
        }
        let truncated = md.file_size() > TEXT_MAX;
        let take = md.file_size().min(TEXT_MAX) as usize;
        let mut buf = vec![0u8; take];
        let mut f = fs::File::open(&path).map_err(|e| nice_err(&e))?;
        let mut n = 0;
        while n < take {
            match f.read(&mut buf[n..]) {
                Ok(0) => break,
                Ok(k) => n += k,
                Err(e) => return Err(nice_err(&e)),
            }
        }
        buf.truncate(n);
        let binary = buf.iter().take(8192).any(|&b| b == 0);
        let readonly = md.permissions().readonly();
        Ok(TextFile { text: String::from_utf8_lossy(&buf).into_owned(), truncated, binary, readonly })
    })
    .await
}

/// Save edited text back to a file (atomic: write a temp file, then replace).
#[tauri::command]
async fn write_text(path: String, content: String) -> Result<(), String> {
    work(move || {
        let p = Path::new(&path);
        if p.is_dir() {
            return Err("That's a folder, not a file.".into());
        }
        if content.len() as u64 > TEXT_MAX {
            return Err("That's too large to save from the editor (over 8 MB).".into());
        }
        let dir = p.parent().ok_or("Can't save here.")?;
        let tmp = dir.join(format!(".claudefile-save-{}.tmp", std::process::id()));
        fs::write(&tmp, content.as_bytes()).map_err(|e| nice_err(&e))?;
        fs::rename(&tmp, p).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            nice_err(&e)
        })
    })
    .await
}

// ---------------------------------------------------------------- file operations

/// Ask Windows to open a file/folder the normal way, starting it in its own
/// folder (programs often expect that). Never waits more than a few seconds.
fn shell_open(path: String, dir: Option<String>) -> Result<(), String> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        use windows::core::{w, HSTRING, PCWSTR};
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let code = unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let file = HSTRING::from(path.as_str());
            let d = dir.as_deref().map(HSTRING::from);
            let dptr = d.as_ref().map(|h| PCWSTR(h.as_ptr())).unwrap_or(PCWSTR::null());
            ShellExecuteW(None, w!("open"), &file, PCWSTR::null(), dptr, SW_SHOWNORMAL).0 as isize
        };
        let _ = tx.send(code);
    });
    match rx.recv_timeout(Duration::from_secs(12)) {
        Ok(code) if code > 32 => Ok(()),
        Ok(2) | Ok(3) => Err("Windows can't find this file.".into()),
        Ok(5) => Err("Access denied.".into()),
        Ok(31) => Err("No program is set up to open this kind of file.".into()),
        Ok(code) => Err(format!("Windows couldn't open this (code {code}).")),
        Err(_) => Ok(()), // still working (for example downloading from the cloud) - don't block
    }
}

fn parent_string(path: &str) -> Option<String> {
    Path::new(path).parent().map(|p| p.to_string_lossy().into_owned()).filter(|s| !s.is_empty())
}

#[tauri::command]
async fn open_path(path: String) -> Result<(), String> {
    work(move || {
        let dir = parent_string(&path);
        shell_open(path, dir)
    })
    .await
}

fn on_path(exe: &str) -> bool {
    std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).any(|d| d.join(exe).is_file()))
        .unwrap_or(false)
}

/// Name of the default Linux system in WSL, or a plain-language reason it can't be used.
fn linux_distro() -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    let out = with_timeout(Duration::from_secs(8), || {
        std::process::Command::new("wsl.exe").args(["-l", "-q"]).creation_flags(0x0800_0000).output()
    })
    .map_err(|_| "Linux (WSL) didn't answer in time.".to_string())?
    .map_err(|_| "Linux support needs WSL, which isn't installed. In a terminal, run:  wsl --install".to_string())?;
    let wide: Vec<u16> = out.stdout.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16_lossy(&wide)
        .lines()
        .map(|l| l.trim().trim_matches('\0').to_string())
        .find(|l| !l.is_empty())
        .ok_or_else(|| "WSL is installed but has no Linux system yet. In a terminal, run:  wsl --install -d Ubuntu".to_string())
}

#[tauri::command]
async fn linux_status() -> Result<String, String> {
    work(linux_distro).await
}

/// Run a program file.
/// how = "direct"   : start it like a double-click, in its own folder
///       "terminal" : run it in a terminal window that stays open (Python, batch files, ...)
///       "linux"    : run it inside Linux (WSL) in a terminal window that stays open
#[tauri::command]
async fn run_program(path: String, how: String) -> Result<(), String> {
    work(move || {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const NEW_CONSOLE: u32 = 0x10;
        let p = Path::new(&path);
        let dir = p.parent().ok_or("Can't run this.")?.to_path_buf();
        let name = p.file_name().ok_or("Can't run this.")?.to_string_lossy().into_owned();
        let ext = ext_of(p);
        let md = fs::symlink_metadata(p).map_err(|e| nice_err(&e))?;
        if md.file_attributes() & ATTR_DIR != 0 {
            return Err("That's a folder, not a program.".into());
        }
        match how.as_str() {
            "linux" => {
                if !["sh", "run", "appimage", "bin", "out", "elf"].contains(&ext.as_str()) && md.file_attributes() & ATTR_CLOUD_ONLY == 0 {
                    let mut head = [0u8; 4];
                    let n = fs::File::open(p).and_then(|mut f| f.read(&mut head)).unwrap_or(0);
                    if !(n >= 4 && head == [0x7f, b'E', b'L', b'F']) && !(n >= 2 && &head[..2] == b"#!") {
                        return Err("This doesn't look like a Linux program or script.".into());
                    }
                }
                linux_distro()?;
                let q = name.replace('\'', "'\\''");
                let runner = if ext == "sh" { format!("bash ./'{q}'") } else { format!("./'{q}'") };
                let script = format!("{runner}; echo; echo '[finished - press Enter to close]'; read _");
                Command::new("wsl.exe")
                    .arg("--cd")
                    .arg(&dir)
                    .args(["-e", "bash", "-lc"])
                    .arg(script)
                    .creation_flags(NEW_CONSOLE)
                    .spawn()
                    .map_err(|e| format!("Couldn't start Linux (WSL): {}", nice_err(&e)))?;
                Ok(())
            }
            "terminal" => {
                if name.contains('"') || name.contains('%') {
                    return Err("This file name has characters a terminal can't handle safely. Rename it first.".into());
                }
                let line = match ext.as_str() {
                    "py" | "pyw" => {
                        let py = if on_path("py.exe") { "py" } else if on_path("python.exe") { "python" } else {
                            return Err("Python isn't installed (or isn't on the PATH), so this script can't be run.".into());
                        };
                        format!("{py} \"{name}\"")
                    }
                    "ps1" => format!("powershell -File \"{name}\""),
                    "jar" => format!("java -jar \"{name}\""),
                    _ => format!("\"{name}\""),
                };
                Command::new("cmd.exe")
                    .raw_arg(format!("/s /k \"{line}\""))
                    .current_dir(&dir)
                    .creation_flags(NEW_CONSOLE)
                    .spawn()
                    .map_err(|e| format!("Couldn't open a terminal: {}", nice_err(&e)))?;
                Ok(())
            }
            _ => shell_open(path.clone(), Some(dir.to_string_lossy().into_owned())),
        }
    })
    .await
}

fn valid_name(name: &str) -> Result<(), String> {
    let t = name.trim();
    if t.is_empty() || t == "." || t == ".." {
        return Err("Please type a name.".into());
    }
    if name.chars().any(|c| "\\/:*?\"<>|".contains(c) || (c as u32) < 32) {
        return Err("A name can't contain any of these characters:  \\ / : * ? \" < > |".into());
    }
    Ok(())
}

#[tauri::command]
async fn rename_path(from: String, to_name: String) -> Result<String, String> {
    work(move || {
        valid_name(&to_name)?;
        let src = PathBuf::from(&from);
        let dst = src.parent().ok_or("Can't rename this.")?.join(to_name.trim());
        let same = src.to_string_lossy().to_lowercase() == dst.to_string_lossy().to_lowercase();
        if !same && fs::symlink_metadata(&dst).is_ok() {
            return Err("Something with that name already exists here.".into());
        }
        fs::rename(&src, &dst).map_err(|e| nice_err(&e))?;
        Ok(dst.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
async fn new_folder(dir: String, name: String) -> Result<String, String> {
    work(move || {
        valid_name(&name)?;
        let base = name.trim().to_string();
        let mut candidate = base.clone();
        let mut i = 2;
        while fs::symlink_metadata(Path::new(&dir).join(&candidate)).is_ok() {
            candidate = format!("{base} ({i})");
            i += 1;
        }
        fs::create_dir(Path::new(&dir).join(&candidate)).map_err(|e| nice_err(&e))?;
        Ok(candidate)
    })
    .await
}

/// Default: Recycle Bin. `permanent` is only ever true when the user switched
/// that on in Settings and confirmed.
#[tauri::command]
async fn delete_paths(paths: Vec<String>, permanent: bool) -> Result<(), String> {
    work(move || {
        if permanent {
            for p in &paths {
                let md = fs::symlink_metadata(p).map_err(|e| nice_err(&e))?;
                let r = if md.file_attributes() & ATTR_DIR != 0 && !md.file_type().is_symlink() {
                    fs::remove_dir_all(p)
                } else if md.file_attributes() & ATTR_DIR != 0 {
                    fs::remove_dir(p)
                } else {
                    fs::remove_file(p)
                };
                r.map_err(|e| format!("{p}: {}", nice_err(&e)))?;
            }
            Ok(())
        } else {
            trash::delete_all(&paths).map_err(|e| format!("Couldn't move to the Recycle Bin: {e}"))
        }
    })
    .await
}

#[derive(Serialize, Clone)]
struct PasteMsg {
    id: u64,
    count: u64,
    current: String,
    finished: bool,
    error: Option<String>,
}

fn unique_dest(dest_dir: &Path, name: &OsStr) -> PathBuf {
    let first = dest_dir.join(name);
    if fs::symlink_metadata(&first).is_err() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().unwrap_or(name).to_string_lossy().into_owned();
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut i = 1;
    loop {
        let n = if i == 1 { format!("{stem} - Copy{ext}") } else { format!("{stem} - Copy ({i}){ext}") };
        let c = dest_dir.join(n);
        if fs::symlink_metadata(&c).is_err() {
            return c;
        }
        i += 1;
    }
}

fn copy_tree(src: &Path, dst: &Path, id: u64, count: &mut u64, last: &mut Instant, ch: &Channel<PasteMsg>) -> Result<(), String> {
    if is_cancelled(id) {
        return Err("Cancelled.".into());
    }
    let md = fs::symlink_metadata(src).map_err(|e| format!("{}: {}", src.display(), nice_err(&e)))?;
    if md.file_type().is_symlink() {
        return Ok(()); // links/junctions are skipped rather than followed (avoids loops)
    }
    if md.file_attributes() & ATTR_DIR != 0 {
        fs::create_dir_all(dst).map_err(|e| format!("{}: {}", dst.display(), nice_err(&e)))?;
        let rd = fs::read_dir(src).map_err(|e| format!("{}: {}", src.display(), nice_err(&e)))?;
        for item in rd.flatten() {
            copy_tree(&item.path(), &dst.join(item.file_name()), id, count, last, ch)?;
        }
    } else {
        fs::copy(src, dst).map_err(|e| format!("{}: {}", src.display(), nice_err(&e)))?;
        *count += 1;
        if last.elapsed() > Duration::from_millis(100) {
            *last = Instant::now();
            let _ = ch.send(PasteMsg {
                id,
                count: *count,
                current: src.file_name().unwrap_or_default().to_string_lossy().into_owned(),
                finished: false,
                error: None,
            });
        }
    }
    Ok(())
}

#[tauri::command]
async fn paste(paths: Vec<String>, dest: String, mv: bool, req_id: u64, on_event: Channel<PasteMsg>) -> Result<(), String> {
    std::thread::spawn(move || {
        let dest_dir = PathBuf::from(&dest);
        let mut count = 0u64;
        let mut last = Instant::now();
        let mut run = || -> Result<(), String> {
            for p in &paths {
                let src = PathBuf::from(p);
                let name = src.file_name().ok_or("Can't copy a whole drive this way.")?.to_owned();
                let lower = |x: &Path| x.to_string_lossy().to_lowercase();
                let d = lower(&dest_dir);
                let s = lower(&src);
                if d == s || d.starts_with(&(s.clone() + "\\")) {
                    return Err(format!("Can't put \"{}\" inside itself.", name.to_string_lossy()));
                }
                let same_folder = src.parent().map(|x| lower(x) == d).unwrap_or(false);
                if mv {
                    if same_folder {
                        continue;
                    }
                    let target = unique_dest(&dest_dir, &name);
                    if fs::rename(&src, &target).is_err() {
                        // Different drive: copy, then remove the original.
                        copy_tree(&src, &target, req_id, &mut count, &mut last, &on_event)?;
                        let md = fs::symlink_metadata(&src).map_err(|e| nice_err(&e))?;
                        if md.file_attributes() & ATTR_DIR != 0 {
                            fs::remove_dir_all(&src).map_err(|e| nice_err(&e))?;
                        } else {
                            fs::remove_file(&src).map_err(|e| nice_err(&e))?;
                        }
                    } else {
                        count += 1;
                    }
                } else {
                    let target = unique_dest(&dest_dir, &name);
                    copy_tree(&src, &target, req_id, &mut count, &mut last, &on_event)?;
                }
            }
            Ok(())
        };
        let error = run().err();
        let _ = on_event.send(PasteMsg { id: req_id, count, current: String::new(), finished: true, error });
    });
    Ok(())
}

// ---------------------------------------------------------------- extract archives

#[derive(Serialize)]
struct Extractors {
    winrar: Option<String>,
    sevenzip: Option<String>,
}

fn find_tool(rel: &str) -> Option<String> {
    ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]
        .iter()
        .filter_map(|v| std::env::var_os(v))
        .map(|base| PathBuf::from(base).join(rel))
        .find(|p| p.is_file())
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
async fn find_extractors() -> Result<Extractors, String> {
    bg(3, || Ok(Extractors { winrar: find_tool("WinRAR\\WinRAR.exe"), sevenzip: find_tool("7-Zip\\7z.exe") })).await
}

#[derive(Serialize, Clone)]
struct ExtractMsg {
    id: u64,
    finished: bool,
    error: Option<String>,
}

/// Extract an archive into `dest` with the chosen tool ("winrar", "7zip", or the
/// extractor built into Windows). Runs as a separate hidden process on its own
/// thread; cancelling kills that process.
#[tauri::command]
async fn extract_archive(path: String, dest: String, tool: String, req_id: u64, on_event: Channel<ExtractMsg>) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    std::thread::spawn(move || {
        let run = || -> Result<(), String> {
            fs::create_dir_all(&dest).map_err(|e| format!("Can't create the destination folder: {}", nice_err(&e)))?;
            let mut cmd = match tool.as_str() {
                "winrar" => {
                    let exe = find_tool("WinRAR\\WinRAR.exe").ok_or("WinRAR isn't installed on this PC.")?;
                    let mut c = Command::new(exe);
                    let d = if dest.ends_with('\\') { dest.clone() } else { format!("{dest}\\") };
                    c.args(["x", "-ibck", "-y"]).arg(&path).arg(d);
                    c
                }
                "7zip" => {
                    let exe = find_tool("7-Zip\\7z.exe").ok_or("7-Zip isn't installed on this PC.")?;
                    let mut c = Command::new(exe);
                    c.arg("x").arg(&path).arg(format!("-o{dest}")).arg("-y");
                    c
                }
                _ => {
                    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
                    let mut c = Command::new(PathBuf::from(root).join("System32\\tar.exe"));
                    c.arg("-xf").arg(&path).arg("-C").arg(&dest);
                    c
                }
            };
            let mut child = cmd
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .creation_flags(0x0800_0000) // no console window
                .spawn()
                .map_err(|e| format!("Couldn't start the extractor: {}", nice_err(&e)))?;
            let mut stderr = child.stderr.take();
            let reader = std::thread::spawn(move || {
                let mut s = String::new();
                if let Some(e) = stderr.as_mut() {
                    let mut buf = Vec::new();
                    let _ = e.read_to_end(&mut buf);
                    s = String::from_utf8_lossy(&buf).into_owned();
                }
                s
            });
            let status = loop {
                if is_cancelled(req_id) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("Extraction cancelled. Files extracted so far were left in the destination folder.".into());
                }
                match child.try_wait() {
                    Ok(Some(s)) => break s,
                    Ok(None) => std::thread::sleep(Duration::from_millis(80)),
                    Err(e) => return Err(nice_err(&e)),
                }
            };
            if status.success() {
                return Ok(());
            }
            let msg = reader.join().unwrap_or_default();
            let msg = msg.trim();
            let tail: String = msg.chars().rev().take(300).collect::<Vec<_>>().into_iter().rev().collect();
            Err(if tail.is_empty() {
                format!("The extractor couldn't open this file (code {}). It may be damaged, password-protected, or not an archive.", status.code().unwrap_or(-1))
            } else {
                format!("Extraction failed: {tail}")
            })
        };
        let existed = Path::new(&dest).exists();
        let error = run().err();
        if error.is_some() && !existed {
            let _ = fs::remove_dir(&dest); // only removes it if nothing was extracted
        }
        let _ = on_event.send(ExtractMsg { id: req_id, finished: true, error });
    });
    Ok(())
}

// ---------------------------------------------------------------- compress

#[derive(Serialize, Clone)]
struct CompressMsg {
    id: u64,
    finished: bool,
    error: Option<String>,
    created: Option<String>,
}

/// Runs a hidden tool process to completion; cancelling kills it.
fn run_hidden(mut cmd: std::process::Command, req_id: u64) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .creation_flags(0x0800_0000)
        .spawn()
        .map_err(|e| format!("Couldn't start the tool: {}", nice_err(&e)))?;
    let mut stderr = child.stderr.take();
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(e) = stderr.as_mut() {
            let _ = e.read_to_end(&mut buf);
        }
        String::from_utf8_lossy(&buf).into_owned()
    });
    let status = loop {
        if is_cancelled(req_id) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Cancelled.".into());
        }
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) => std::thread::sleep(Duration::from_millis(80)),
            Err(e) => return Err(nice_err(&e)),
        }
    };
    if status.success() {
        return Ok(());
    }
    let msg = reader.join().unwrap_or_default();
    let tail: String = msg.trim().chars().rev().take(300).collect::<Vec<_>>().into_iter().rev().collect();
    Err(if tail.is_empty() { format!("The tool reported a problem (code {}).", status.code().unwrap_or(-1)) } else { tail })
}

/// Compress `paths` (all in the same folder) into `<dest_dir>\<name>.<format>`.
/// format: zip, 7z, rar, tar, tar.gz, tar.bz2, tar.xz, tar.zst
/// tool:   "winrar", "7zip", or anything else for the one built into Windows.
#[tauri::command]
async fn compress_archive(paths: Vec<String>, dest_dir: String, name: String, format: String, tool: String, req_id: u64, on_event: Channel<CompressMsg>) -> Result<(), String> {
    use std::process::Command;
    std::thread::spawn(move || {
        let mut made: Option<PathBuf> = None;
        let mut run = || -> Result<String, String> {
            valid_name(&name)?;
            const FORMATS: &[&str] = &["zip", "7z", "rar", "tar", "tar.gz", "tar.bz2", "tar.xz", "tar.zst"];
            if !FORMATS.contains(&format.as_str()) {
                return Err("Unknown format.".into());
            }
            let first = Path::new(paths.first().ok_or("Nothing selected.")?);
            let parent = first.parent().ok_or("Can't compress a whole drive this way.")?.to_path_buf();
            let mut names = Vec::new();
            for p in &paths {
                let p = Path::new(p);
                if p.parent().map(|x| x.to_string_lossy().to_lowercase()) != Some(parent.to_string_lossy().to_lowercase()) {
                    return Err("Select items from one folder at a time.".into());
                }
                names.push(p.file_name().ok_or("Can't compress a whole drive this way.")?.to_owned());
            }
            // never overwrite: "name.zip", "name (2).zip", ...
            let base = name.trim();
            let mut out = Path::new(&dest_dir).join(format!("{base}.{format}"));
            let mut i = 2;
            while fs::symlink_metadata(&out).is_ok() {
                out = Path::new(&dest_dir).join(format!("{base} ({i}).{format}"));
                i += 1;
            }
            let mut cmd = match (tool.as_str(), format.as_str()) {
                ("winrar", "rar") | ("winrar", "zip") => {
                    let exe = find_tool("WinRAR\\WinRAR.exe").ok_or("WinRAR isn't installed on this PC.")?;
                    let mut c = Command::new(exe);
                    c.args(["a", "-ibck", "-ep1", "-r", "-y"]);
                    if format == "zip" {
                        c.arg("-afzip");
                    }
                    c.arg(&out).args(&paths);
                    c
                }
                (_, "rar") => return Err("The RAR format needs WinRAR, which isn't installed on this PC.".into()),
                ("7zip", "zip") | ("7zip", "7z") | ("7zip", "tar") => {
                    let exe = find_tool("7-Zip\\7z.exe").ok_or("7-Zip isn't installed on this PC.")?;
                    let mut c = Command::new(exe);
                    c.arg("a").arg(format!("-t{format}")).arg("-y").arg(&out).args(&paths);
                    c
                }
                _ => {
                    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
                    let mut c = Command::new(PathBuf::from(root).join("System32\\tar.exe"));
                    c.arg("-a").arg("-cf").arg(&out).arg("-C").arg(&parent).arg("--").args(&names);
                    c
                }
            };
            cmd.current_dir(&parent);
            made = Some(out.clone());
            run_hidden(cmd, req_id)?;
            Ok(out.file_name().unwrap_or_default().to_string_lossy().into_owned())
        };
        let res = run();
        if res.is_err() {
            if let Some(p) = &made {
                let _ = fs::remove_file(p); // don't leave a half-written archive behind
            }
        }
        let (created, error) = match res {
            Ok(n) => (Some(n), None),
            Err(e) => (None, Some(e)),
        };
        let _ = on_event.send(CompressMsg { id: req_id, finished: true, error, created });
    });
    Ok(())
}

// ---------------------------------------------------------------- other apps' right-click options
// Both commands start a helper copy of this exe (see shellmenu.rs) so that a
// badly behaved app extension can only hang or crash the helper.

fn helper(args: Vec<String>) -> Result<std::process::Child, String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    let exe = std::env::current_exe().map_err(|e| nice_err(&e))?;
    Command::new(exe)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(0x0800_0000)
        .spawn()
        .map_err(|e| nice_err(&e))
}

/// Waits for the helper at most `limit`, then kills it. Returns (exit ok, stdout).
fn helper_output(mut child: std::process::Child, limit: Duration) -> Result<(bool, String), String> {
    let mut out = child.stdout.take();
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(o) = out.as_mut() {
            let _ = o.read_to_string(&mut s);
        }
        s
    });
    let t0 = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) if t0.elapsed() > limit => {
                let _ = child.kill();
                return Err("timeout".into());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(12)),
            Err(e) => return Err(nice_err(&e)),
        }
    };
    Ok((status.success(), reader.join().unwrap_or_default()))
}

#[tauri::command]
async fn shell_menu(paths: Vec<String>, bg: bool) -> Result<String, String> {
    work(move || {
        let mut args = vec!["--shellmenu".to_string(), if bg { "bg" } else { "item" }.to_string()];
        args.extend(paths);
        let (_, out) = helper_output(helper(args)?, Duration::from_secs(6))?;
        Ok(out)
    })
    .await
}

#[tauri::command]
async fn shell_invoke(paths: Vec<String>, bg: bool, idx: String, label: String) -> Result<(), String> {
    work(move || {
        let mut args = vec!["--shellinvoke".to_string(), if bg { "bg" } else { "item" }.to_string(), idx, label];
        args.extend(paths);
        let mut child = helper(args)?;
        // Only wait long enough to catch an immediate failure. The helper is never
        // killed here: it may live on while the other app's window is open.
        let t0 = Instant::now();
        while t0.elapsed() < Duration::from_millis(1500) {
            if let Ok(Some(status)) = child.try_wait() {
                if status.success() {
                    return Ok(());
                }
                let mut msg = String::new();
                if let Some(o) = child.stdout.as_mut() {
                    let _ = o.read_to_string(&mut msg);
                }
                let msg = msg.trim();
                return Err(if msg.is_empty() { "Windows couldn't run that option.".to_string() } else { msg.to_string() });
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Ok(())
    })
    .await
}

// ---------------------------------------------------------------- settings, icons, mods

#[tauri::command]
async fn load_settings() -> Result<String, String> {
    bg(4, || Ok(fs::read_to_string(app_dir().join("settings.json")).unwrap_or_else(|_| "{}".into()))).await
}

#[tauri::command]
async fn save_settings(json: String) -> Result<(), String> {
    work(move || {
        let dir = app_dir();
        let tmp = dir.join("settings.json.tmp");
        fs::write(&tmp, json).map_err(|e| nice_err(&e))?;
        fs::rename(&tmp, dir.join("settings.json")).map_err(|e| nice_err(&e))
    })
    .await
}

const ICON_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "ico", "bmp", "svg"];

fn ext_of(p: &Path) -> String {
    p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn import_icon_file(src: &Path) -> Result<String, String> {
    let ext = ext_of(src);
    if !ICON_EXTS.contains(&ext.as_str()) {
        return Err("Please choose a picture file (PNG works best).".into());
    }
    let md = fs::metadata(src).map_err(|e| nice_err(&e))?;
    if md.len() > 8 * 1024 * 1024 {
        return Err("That picture is larger than 8 MB - please pick a smaller one.".into());
    }
    let dir = app_dir().join("icons");
    fs::create_dir_all(&dir).map_err(|e| nice_err(&e))?;
    let stem: String = src
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(40)
        .collect();
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let name = format!("{stamp}_{stem}.{ext}");
    fs::copy(src, dir.join(&name)).map_err(|e| nice_err(&e))?;
    Ok(name)
}

/// Opens the Windows "choose a file" dialog and copies the picked picture into
/// the app's own icons folder. Returns the stored icon name, or None if cancelled.
#[tauri::command]
async fn pick_icon() -> Result<Option<String>, String> {
    work(|| {
        let picked = rfd::FileDialog::new()
            .set_title("Choose an icon picture")
            .add_filter("Pictures (PNG, JPG, ICO...)", ICON_EXTS)
            .pick_file();
        match picked {
            Some(p) => import_icon_file(&p).map(Some),
            None => Ok(None),
        }
    })
    .await
}

#[tauri::command]
async fn import_icon(path: String) -> Result<String, String> {
    work(move || import_icon_file(Path::new(&path))).await
}

#[derive(Serialize)]
struct ModFile {
    name: String,
    kind: String,
    content: String,
    error: Option<String>,
}

const MOD_README: &str = "Claude File - mods folder\r\n\r\nDrop files here, then open Settings > Mods & tweaks and switch them on.\r\n\r\n  *.css  - a theme / style tweak. Plain CSS. Handy variables: --bg --text --accent --panel --border --row-h\r\n  *.js   - a small script. It receives an `api` object:\r\n             api.toast(text)                 show a message\r\n             api.navigate(path)              go to a folder\r\n             api.currentPath()               the folder being shown\r\n             api.onNavigate(fn)              call fn(path) whenever the folder changes\r\n             api.addButton(label, title, fn) add a button to the top toolbar\r\n             api.statusItem(text)            add a text item to the status bar (returns the element)\r\n           If the script returns a function, it is called when the mod is switched off.\r\n\r\nA broken mod can't crash the app: the error is shown next to its toggle.\r\n";

const MOD_NEON: &str = "/* Neon glow: makes the selected items and the active tab glow in the accent color. */\n.item.sel { box-shadow: 0 0 0 1px var(--accent), 0 0 14px color-mix(in srgb, var(--accent) 60%, transparent); }\n.tab.active { box-shadow: 0 -2px 12px color-mix(in srgb, var(--accent) 55%, transparent); }\n#toolbar { border-bottom: 1px solid var(--accent); }\n";

const MOD_BIG: &str = "/* Roomy rows: taller rows and bigger text for the Details and List views. */\n:root { --row-h: 40px !important; }\n.item .nm { font-size: 1.08em; }\n";

const MOD_CLOCK: &str = "// Clock: shows the time in the status bar.\nconst el = api.statusItem('');\nconst tick = () => { el.textContent = new Date().toLocaleTimeString(); };\ntick();\nconst timer = setInterval(tick, 1000);\nreturn () => clearInterval(timer);\n";

const MOD_BROKEN: &str = "// Broken on purpose: shows that a bad mod only produces an error message next to its toggle.\nthis.is.not.valid.code();\n";

fn mods_path() -> PathBuf {
    let d = app_dir().join("mods");
    if !d.exists() {
        let _ = fs::create_dir_all(&d);
        let _ = fs::write(d.join("README.txt"), MOD_README);
        let _ = fs::write(d.join("neon-glow.css"), MOD_NEON);
        let _ = fs::write(d.join("roomy-rows.css"), MOD_BIG);
        let _ = fs::write(d.join("clock.js"), MOD_CLOCK);
        let _ = fs::write(d.join("broken-example.js"), MOD_BROKEN);
    }
    d
}

#[tauri::command]
async fn mods_dir() -> Result<String, String> {
    bg(4, || Ok(mods_path().to_string_lossy().into_owned())).await
}

#[tauri::command]
async fn list_mods() -> Result<Vec<ModFile>, String> {
    bg(5, || {
        let mut out = Vec::new();
        let Ok(rd) = fs::read_dir(mods_path()) else { return Ok(out) };
        for item in rd.flatten() {
            let p = item.path();
            let kind = ext_of(&p);
            if kind != "css" && kind != "js" {
                continue;
            }
            let name = item.file_name().to_string_lossy().into_owned();
            let too_big = item.metadata().map(|m| m.len() > 1024 * 1024).unwrap_or(false);
            let (content, error) = if too_big {
                (String::new(), Some("File is larger than 1 MB - skipped.".to_string()))
            } else {
                match fs::read_to_string(&p) {
                    Ok(c) => (c, None),
                    Err(e) => (String::new(), Some(nice_err(&e))),
                }
            };
            out.push(ModFile { name, kind, content, error });
        }
        out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        Ok(out)
    })
    .await
}

unsafe extern "system" fn font_cb(
    lf: *const windows::Win32::Graphics::Gdi::LOGFONTW,
    _tm: *const windows::Win32::Graphics::Gdi::TEXTMETRICW,
    _kind: u32,
    l: windows::Win32::Foundation::LPARAM,
) -> i32 {
    let out = &mut *(l.0 as *mut Vec<String>);
    let face = &(*lf).lfFaceName;
    let len = face.iter().position(|&c| c == 0).unwrap_or(face.len());
    let name = String::from_utf16_lossy(&face[..len]);
    if !name.is_empty() && !name.starts_with('@') {
        out.push(name);
    }
    1
}

/// Names of every font family installed on this PC (for the font picker).
#[tauri::command]
async fn list_fonts() -> Result<Vec<String>, String> {
    bg(6, || {
        use windows::Win32::Foundation::LPARAM;
        use windows::Win32::Graphics::Gdi::{EnumFontFamiliesExW, GetDC, ReleaseDC, DEFAULT_CHARSET, LOGFONTW};
        let mut names: Vec<String> = Vec::new();
        unsafe {
            let hdc = GetDC(None);
            let lf = LOGFONTW { lfCharSet: DEFAULT_CHARSET, ..Default::default() };
            EnumFontFamiliesExW(hdc, &lf, Some(font_cb), LPARAM(&mut names as *mut Vec<String> as isize), 0);
            ReleaseDC(None, hdc);
        }
        names.sort_by_key(|n| n.to_lowercase());
        names.dedup();
        Ok(names)
    })
    .await
}

#[tauri::command]
async fn startup_path() -> Option<String> {
    std::env::args().nth(1).filter(|a| !a.starts_with('-'))
}

// ---------------------------------------------------------------- version, install manifest, updates

/// "1.0.0" -> "1.0" (what people see).
fn short_version(v: &str) -> String {
    v.strip_suffix(".0").filter(|s| s.contains('.')).unwrap_or(v).to_string()
}

fn app_version() -> String {
    short_version(env!("CARGO_PKG_VERSION"))
}

/// Every installation carries a small manifest.json next to the program that
/// says which version it is. It is refreshed on start so it is always true.
fn write_install_manifest(dir: &Path, version: &str) {
    let mut m = read_manifest_at(dir);
    if m.get("version").and_then(|v| v.as_str()) == Some(version) && m.get("name").is_some() {
        return;
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    // everything else in the manifest (settings, themes, tutorial, install details) is kept
    if let Some(prev) = m.get("version").cloned() {
        if prev.as_str() != Some(version) && prev.as_str() != Some("") {
            m["previousVersion"] = prev;
        }
    }
    m["name"] = "Claude File".into();
    m["version"] = version.into();
    m["updatedAtUnix"] = stamp.into();
    let _ = fs::write(dir.join("manifest.json"), serde_json::to_string_pretty(&m).unwrap_or_default());
}

/// The manifest as a JSON object ({} if there is none yet or it is unreadable).
fn read_manifest_at(dir: &Path) -> serde_json::Value {
    fs::read_to_string(dir.join("manifest.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| serde_json::json!({}))
}

fn install_dir() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| nice_err(&e))?;
    exe.parent().map(Path::to_path_buf).ok_or_else(|| "Can't find the install folder.".to_string())
}

#[tauri::command]
async fn read_manifest() -> Result<serde_json::Value, String> {
    bg(4, || Ok(read_manifest_at(&install_dir()?))).await
}

/// Merge the given keys into the manifest (the app mirrors its on/off settings,
/// themes and tutorial state there). Only writes when something changed.
#[tauri::command]
async fn update_manifest(patch: serde_json::Value) -> Result<(), String> {
    work(move || {
        let dir = install_dir()?;
        let mut m = read_manifest_at(&dir);
        let before = m.clone();
        if let (Some(obj), Some(p)) = (m.as_object_mut(), patch.as_object()) {
            for (k, v) in p {
                if !matches!(k.as_str(), "name" | "version") {
                    obj.insert(k.clone(), v.clone());
                }
            }
        }
        if m != before {
            fs::write(dir.join("manifest.json"), serde_json::to_string_pretty(&m).unwrap_or_default()).map_err(|e| nice_err(&e))?;
        }
        Ok(())
    })
    .await
}

#[derive(Serialize)]
struct AppInfo {
    version: String,
    folder: String,
}

#[tauri::command]
async fn app_info() -> Result<AppInfo, String> {
    let exe = std::env::current_exe().map_err(|e| nice_err(&e))?;
    Ok(AppInfo { version: app_version(), folder: exe.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default() })
}

/// Replace this program with a newer one. The window downloads and checks the
/// new program and hands the bytes over here; this swaps the files (a running
/// program can be renamed but not overwritten), starts the new copy and reports
/// back so the old one can close.
#[tauri::command]
async fn apply_update(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("The update didn't arrive in one piece.".into());
    };
    let version = request.headers().get("cf-version").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let data = data.clone();
    work(move || {
        if data.len() < 1024 * 1024 || data[0] != 0x4D || data[1] != 0x5A {
            return Err("The download doesn't look like the Claude File program. Nothing was changed.".into());
        }
        let exe = std::env::current_exe().map_err(|e| nice_err(&e))?;
        let dir = exe.parent().ok_or("Can't find the install folder.")?.to_path_buf();
        let fresh = dir.join("Claude File.new");
        let old = dir.join("Claude File.old");
        fs::write(&fresh, &data).map_err(|e| format!("Couldn't save the update: {}", nice_err(&e)))?;
        let _ = fs::remove_file(&old);
        if let Err(e) = fs::rename(&exe, &old) {
            let _ = fs::remove_file(&fresh);
            return Err(format!("Couldn't replace the program: {}", nice_err(&e)));
        }
        if let Err(e) = fs::rename(&fresh, &exe) {
            let _ = fs::rename(&old, &exe); // put the old one back
            let _ = fs::remove_file(&fresh);
            return Err(format!("Couldn't put the new program in place: {}", nice_err(&e)));
        }
        if !version.is_empty() {
            write_install_manifest(&dir, &version);
        }
        std::process::Command::new(&exe).arg("--updated").current_dir(&dir).spawn().map_err(|e| format!("Updated, but couldn't restart: {}", nice_err(&e)))?;
        Ok(())
    })
    .await
}

// ---------------------------------------------------------------- uninstall
// A running program can't delete itself, so the app copies itself to the temp
// folder and starts that copy in "--uninstall" mode; the copy waits for the app
// to close and then removes it.

#[tauri::command]
async fn uninstall_app() -> Result<(), String> {
    work(|| {
        if is_elevated() {
            return Err("Leave deep system access first, then uninstall.".into());
        }
        let exe = std::env::current_exe().map_err(|e| nice_err(&e))?;
        let dir = install_dir()?;
        let helper = std::env::temp_dir().join("ClaudeFileUninstall.exe");
        fs::copy(&exe, &helper).map_err(|e| format!("Couldn't prepare the uninstaller: {}", nice_err(&e)))?;
        std::process::Command::new(&helper)
            .arg("--uninstall")
            .arg(&dir)
            .arg(app_dir())
            .current_dir(std::env::temp_dir())
            .spawn()
            .map_err(|e| format!("Couldn't start the uninstaller: {}", nice_err(&e)))?;
        Ok(())
    })
    .await
}

/// Where a shortcut (.lnk) points to.
fn lnk_target(lnk: &Path) -> Option<PathBuf> {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ};
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let file: IPersistFile = link.cast().ok()?;
        file.Load(&HSTRING::from(lnk.as_os_str()), STGM_READ).ok()?;
        let mut buf = [0u16; 520];
        link.GetPath(&mut buf, std::ptr::null_mut(), 0).ok()?;
        let len = buf.iter().position(|&c| c == 0).unwrap_or(0);
        (len > 0).then(|| PathBuf::from(String::from_utf16_lossy(&buf[..len])))
    }
}

/// The "--uninstall <install folder> <settings folder>" mode. Only ever removes
/// Claude File's own files - never a whole folder it merely happened to be run from.
fn run_uninstall(args: &[String]) -> i32 {
    let (Some(dir), Some(settings)) = (args.get(1).map(PathBuf::from), args.get(2).map(PathBuf::from)) else { return 2 };
    let quiet = std::env::var_os("CF_UNINSTALL_QUIET").is_some();
    let exe = dir.join("Claude File.exe");
    let same = |a: &Path, b: &Path| a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase();

    // 1. the program itself (wait for the app to close - its file is locked until then)
    let mut removed_app = !exe.exists();
    for _ in 0..80 {
        if removed_app {
            break;
        }
        if trash::delete(&exe).is_ok() || fs::remove_file(&exe).is_ok() {
            removed_app = true;
        } else {
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    // 2. its own side files, then the folder - but only if nothing else is left in it
    for name in ["manifest.json", "Claude File.old", "Claude File.new"] {
        let _ = fs::remove_file(dir.join(name));
    }
    let _ = fs::remove_dir(&dir);

    // 3. shortcuts, only the ones that point at this copy
    let mut shortcuts = 0;
    let places = [dirs::desktop_dir(), dirs::config_dir().map(|c| c.join("Microsoft\\Windows\\Start Menu\\Programs"))];
    for lnk in places.into_iter().flatten().map(|p| p.join("Claude File.lnk")) {
        if lnk.exists() && lnk_target(&lnk).map(|t| same(&t, &exe)).unwrap_or(false) && fs::remove_file(&lnk).is_ok() {
            shortcuts += 1;
        }
    }

    // 4. settings, themes, icons and mods -> Recycle Bin (so a mistake can be undone)
    let mut removed_settings = false;
    if settings.file_name().map(|n| n == "ClaudeFile").unwrap_or(false) && settings.is_dir() {
        removed_settings = trash::delete(&settings).is_ok();
    }
    // 5. the window's cache
    if let Some(cache) = dirs::data_local_dir().map(|d| d.join("com.claudefile.app")) {
        let _ = fs::remove_dir_all(cache);
    }

    if !quiet {
        use windows::core::HSTRING;
        use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONINFORMATION, MB_ICONWARNING, MB_OK};
        let text = if removed_app {
            format!(
                "Claude File has been uninstalled.\n\nRemoved: the app, {shortcuts} shortcut(s){}.\nThe app and your settings are in the Recycle Bin if you change your mind.\n\nTo install it again, paste this into PowerShell:\nirm https://raw.githubusercontent.com/DemianSu/Claude-file/main/install.ps1 | iex",
                if removed_settings { ", and your settings, themes, icons and mods" } else { "" }
            )
        } else {
            "Claude File could not be fully removed because the program was still open.\nClose every Claude File window and try again.".to_string()
        };
        unsafe {
            MessageBoxW(None, &HSTRING::from(text), &HSTRING::from("Claude File"), MB_OK | if removed_app { MB_ICONINFORMATION } else { MB_ICONWARNING });
        }
    }
    // 6. finally, this temporary uninstaller copy removes itself a moment after it closes
    if let Ok(me) = std::env::current_exe() {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("cmd.exe")
            .raw_arg(format!("/c ping -n 4 127.0.0.1 >nul & del /f /q \"{}\"", me.display()))
            .creation_flags(0x0800_0000)
            .spawn();
    }
    if removed_app { 0 } else { 1 }
}

// ---------------------------------------------------------------- deep system access
// "Deep" = the app restarted as administrator (through Windows' own permission
// prompt, which only the person at the PC can approve). It then also lists the
// volumes that have no drive letter (EFI, Recovery...) and the Linux file systems.

/// Some folders (System Volume Information, other users' private folders, parts
/// of the registry storage) are locked even for administrators. Administrators
/// are allowed to switch on the "backup" and "restore" rights, which is how
/// backup programs get in. Deep system access switches them on for this app only;
/// they go away when the app closes. Returns which ones were actually granted.
fn enable_deep_rights() -> Vec<&'static str> {
    use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_SUCCESS, HANDLE, LUID};
    use windows::Win32::Security::{
        AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_BACKUP_NAME, SE_PRIVILEGE_ENABLED, SE_RESTORE_NAME,
        TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    let mut granted = Vec::new();
    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &mut token).is_err() {
            return granted;
        }
        for (label, name) in [("read", SE_BACKUP_NAME), ("write", SE_RESTORE_NAME)] {
            let mut luid = LUID::default();
            if LookupPrivilegeValueW(None, name, &mut luid).is_err() {
                continue;
            }
            let tp = TOKEN_PRIVILEGES { PrivilegeCount: 1, Privileges: [LUID_AND_ATTRIBUTES { Luid: luid, Attributes: SE_PRIVILEGE_ENABLED }] };
            if AdjustTokenPrivileges(token, false, Some(&tp), 0, None, None).is_ok() && GetLastError() == ERROR_SUCCESS {
                granted.push(label);
            }
        }
        let _ = CloseHandle(token);
    }
    granted
}

static DEEP_RIGHTS: OnceLock<Vec<&'static str>> = OnceLock::new();

fn is_elevated() -> bool {
    unsafe { windows::Win32::UI::Shell::IsUserAnAdmin().as_bool() }
}

#[derive(Serialize)]
struct Volume {
    path: String,        // \\?\Volume{GUID}\
    mounts: Vec<String>, // drive letters / folders it is mounted at (often none)
    label: String,
    fs: String,
    total: u64,
    free: u64,
}

#[derive(Serialize)]
struct DeepInfo {
    elevated: bool,
    rights: Vec<&'static str>,
    volumes: Vec<Volume>,
    linux: Vec<String>,
    folders: Vec<Place>,
}

fn volume_details(name: Vec<u16>) -> Volume {
    use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetVolumeInformationW, GetVolumePathNamesForVolumeNameW};
    let from_w = |b: &[u16]| String::from_utf16_lossy(&b[..b.iter().position(|&c| c == 0).unwrap_or(b.len())]);
    let mut label = [0u16; 261];
    let mut fsname = [0u16; 261];
    let mut paths = [0u16; 2048];
    let mut len = 0u32;
    let (mut avail, mut total, mut free) = (0u64, 0u64, 0u64);
    unsafe {
        GetVolumeInformationW(name.as_ptr(), label.as_mut_ptr(), 261, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), fsname.as_mut_ptr(), 261);
        GetDiskFreeSpaceExW(name.as_ptr(), &mut avail, &mut total, &mut free);
        GetVolumePathNamesForVolumeNameW(name.as_ptr(), paths.as_mut_ptr(), 2048, &mut len);
    }
    let mounts = paths[..(len as usize).min(2048)]
        .split(|&c| c == 0)
        .filter(|s| !s.is_empty())
        .map(String::from_utf16_lossy)
        .collect();
    Volume { path: from_w(&name), mounts, label: from_w(&label), fs: from_w(&fsname), total, free: avail }
}

#[tauri::command]
async fn deep_info() -> Result<DeepInfo, String> {
    work(|| {
        use windows_sys::Win32::Storage::FileSystem::{FindFirstVolumeW, FindNextVolumeW, FindVolumeClose};
        let elevated = is_elevated();
        let mut names: Vec<Vec<u16>> = Vec::new();
        unsafe {
            let mut buf = [0u16; 128];
            let h = FindFirstVolumeW(buf.as_mut_ptr(), 128);
            if !h.is_null() && h as isize != -1 {
                loop {
                    names.push(buf.to_vec());
                    buf = [0u16; 128];
                    if FindNextVolumeW(h, buf.as_mut_ptr(), 128) == 0 || names.len() > 64 {
                        break;
                    }
                }
                FindVolumeClose(h);
            }
        }
        // details in parallel with one deadline - a sleeping or broken disk can't hold this up
        let pending: Vec<_> = names
            .into_iter()
            .map(|n| {
                let (tx, rx) = mpsc::channel();
                std::thread::spawn(move || {
                    let _ = tx.send(volume_details(n));
                });
                rx
            })
            .collect();
        let deadline = Instant::now() + Duration::from_millis(1500);
        let volumes = pending
            .into_iter()
            .filter_map(|rx| rx.recv_timeout(deadline.saturating_duration_since(Instant::now())).ok())
            .collect();
        let linux = linux_distro().map(|d| vec![d]).unwrap_or_default();
        let sys = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        let drive = sys.get(..3).unwrap_or("C:\\").to_string();
        let folders = [
            ("Windows system folder", sys.clone()),
            ("System32", format!("{sys}\\System32")),
            ("Registry files (config)", format!("{sys}\\System32\\config")),
            ("Drivers", format!("{sys}\\System32\\drivers")),
            ("ProgramData", format!("{drive}ProgramData")),
            ("All users' folders", format!("{drive}Users")),
            ("Recycle Bin storage", format!("{drive}$Recycle.Bin")),
            ("System Volume Information", format!("{drive}System Volume Information")),
        ]
        .into_iter()
        .map(|(name, path)| Place { name: name.into(), path, kind: "deep".into() })
        .collect();
        Ok(DeepInfo { elevated, rights: DEEP_RIGHTS.get().cloned().unwrap_or_default(), volumes, linux, folders })
    })
    .await
}

/// Restart Claude File as administrator. Windows shows its own permission prompt;
/// if the person says no (or can't), this returns an error and nothing changes.
#[tauri::command]
async fn relaunch_admin() -> Result<(), String> {
    work(relaunch_elevated).await
}

fn relaunch_elevated() -> Result<(), String> {
    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    if is_elevated() {
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(|e| nice_err(&e))?;
    let data = app_dir().to_string_lossy().into_owned();
    if data.contains('"') {
        return Err("The settings folder path can't be passed on safely.".into());
    }
    let params = HSTRING::from(format!("--deep --appdata \"{data}\""));
    let code = unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        ShellExecuteW(None, w!("runas"), &HSTRING::from(exe.as_os_str()), &params, PCWSTR::null(), SW_SHOWNORMAL).0 as isize
    };
    if code > 32 {
        Ok(())
    } else {
        Err("Windows didn't give administrator permission.".into())
    }
}

/// Leave deep access: start a normal (non-administrator) copy through the desktop shell.
#[tauri::command]
async fn leave_deep() -> Result<(), String> {
    work(|| {
        let exe = std::env::current_exe().map_err(|e| nice_err(&e))?;
        std::process::Command::new("explorer.exe").arg(exe).spawn().map_err(|e| nice_err(&e))?;
        Ok(())
    })
    .await
}

#[tauri::command]
async fn exit_app(app: tauri::AppHandle) {
    app.exit(0);
}

// ---------------------------------------------------------------- picture protocol
// http://cf.localhost/icon?n=<stored icon name>   -> a custom icon
// http://cf.localhost/thumb?p=<full path>         -> a local picture, for thumbnails/preview
// Cloud-only files are refused, so thumbnails never start a download.

fn query_param(q: &str, key: &str) -> Option<String> {
    q.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        (k == key).then(|| percent_encoding::percent_decode_str(v).decode_utf8_lossy().into_owned())
    })
}

fn mime_for(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" | "jfif" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        _ => "application/octet-stream",
    }
}

fn serve(req: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let fail = |code: u16| tauri::http::Response::builder().status(code).body(Vec::new()).unwrap();
    let uri = req.uri();
    let q = uri.query().unwrap_or("");
    let file = match uri.path() {
        "/icon" => {
            let Some(n) = query_param(q, "n") else { return fail(400) };
            if n.contains(['/', '\\', ':']) || n.contains("..") {
                return fail(400);
            }
            app_dir().join("icons").join(n)
        }
        "/thumb" => {
            let Some(p) = query_param(q, "p") else { return fail(400) };
            let p = PathBuf::from(p);
            if mime_for(&ext_of(&p)) == "application/octet-stream" {
                return fail(415);
            }
            match fs::symlink_metadata(&p) {
                Ok(md) if md.file_attributes() & ATTR_CLOUD_ONLY == 0 && md.file_size() <= 24 * 1024 * 1024 => p,
                _ => return fail(404),
            }
        }
        _ => return fail(404),
    };
    match fs::read(&file) {
        Ok(bytes) => tauri::http::Response::builder()
            .header("Content-Type", mime_for(&ext_of(&file)))
            .header("Cache-Control", "max-age=600")
            .header("Access-Control-Allow-Origin", "*")
            .body(bytes)
            .unwrap(),
        Err(_) => fail(404),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if matches!(args.first().map(String::as_str), Some("--shellmenu") | Some("--shellinvoke")) {
        std::process::exit(shellmenu::run_helper(&args));
    }
    if args.first().map(String::as_str) == Some("--uninstall") {
        std::process::exit(run_uninstall(&args));
    }
    // Keep the install manifest true, and clear what an update left behind.
    if let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) {
        write_install_manifest(&dir, &app_version());
        let old = dir.join("Claude File.old");
        if old.exists() {
            std::thread::spawn(move || {
                for _ in 0..10 {
                    if fs::remove_file(&old).is_ok() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(700));
                }
            });
        }
    }
    if args.first().map(String::as_str) == Some("--updated") {
        std::thread::sleep(Duration::from_millis(900)); // let the old copy close first
    }
    // Deep system access = this copy is really running as administrator.
    let deep = is_elevated();
    if deep {
        let _ = DEEP_RIGHTS.set(enable_deep_rights());
    }
    if args.first().map(String::as_str) == Some("--deep") {
        if deep {
            if let (Some("--appdata"), Some(dir)) = (args.get(1).map(String::as_str), args.get(2)) {
                let p = PathBuf::from(dir);
                if p.is_dir() {
                    let _ = APPDATA_OVERRIDE.set(p);
                }
            }
        }
        // give the copy that started us a moment to close
        std::thread::sleep(Duration::from_millis(900));
    }
    // "Keep deep system access on": the manifest remembers that deep access was
    // switched on, so a normal start asks Windows for administrator permission
    // again straight away. Windows still asks every time - that prompt can't and
    // shouldn't be skipped. If it is refused, the app simply starts normally.
    let mut deep_refused = false;
    if !deep && args.is_empty() {
        if let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) {
            let mut m = read_manifest_at(&dir);
            // The full system edition is a separate build (cargo feature "full-system"): it always
            // asks Windows for administrator permission at start.
            let mut kept = FULL_SYSTEM
                || (m.get("deepAccess").and_then(|v| v.as_bool()) == Some(true)
                    && m.get("settings").and_then(|s| s.get("keepDeep")).and_then(|v| v.as_bool()) == Some(true));
            // "Leave deep access" in the full-system edition: start normally just this once.
            if m.get("skipDeepOnce").and_then(|v| v.as_bool()) == Some(true) {
                kept = false;
                if let Some(o) = m.as_object_mut() {
                    o.remove("skipDeepOnce");
                }
                let _ = fs::write(dir.join("manifest.json"), serde_json::to_string_pretty(&m).unwrap_or_default());
            }
            if kept {
                match relaunch_elevated() {
                    Ok(()) => std::process::exit(0),
                    Err(_) => deep_refused = true,
                }
            }
        }
    }
    let mut builder = tauri::Builder::default();
    // Tell the window before it draws anything (deep: it opens on the deep-access warning).
    let mut script = String::new();
    if deep {
        script.push_str("window.__CF_DEEP__ = true;");
    } else if deep_refused {
        script.push_str("window.__CF_DEEP_REFUSED__ = true;");
    }
    if FULL_SYSTEM {
        script.push_str("window.__CF_FULL_SYSTEM__ = true;");
    }
    if !script.is_empty() {
        builder = builder.plugin(tauri::plugin::Builder::<tauri::Wry>::new("cfdeep").js_init_script(script).build());
    }
    builder
        .register_asynchronous_uri_scheme_protocol("cf", |_ctx, request, responder| {
            std::thread::spawn(move || responder.respond(serve(&request)));
        })
        .invoke_handler(tauri::generate_handler![
            cancel,
            list_dir,
            search_dir,
            home_info,
            stat_path,
            dir_size,
            path_kind,
            read_preview,
            read_text,
            write_text,
            open_path,
            run_program,
            linux_status,
            rename_path,
            new_folder,
            delete_paths,
            paste,
            shell_menu,
            shell_invoke,
            find_extractors,
            extract_archive,
            compress_archive,
            load_settings,
            save_settings,
            pick_icon,
            import_icon,
            mods_dir,
            list_mods,
            list_fonts,
            app_info,
            uninstall_app,
            read_manifest,
            update_manifest,
            apply_update,
            deep_info,
            relaunch_admin,
            leave_deep,
            exit_app,
            startup_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running Claude File");
}
