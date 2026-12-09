# Claude File

A fast, customizable file explorer for Windows 11 that never gets stuck on a folder.

> A personal hobby project. It is **not** made by, affiliated with, or endorsed by Anthropic.
> It is its own app: it does not change Windows File Explorer, OneDrive or any system setting.

## Install

**Option 1 - download the installer:**
[ClaudeFileSetup.exe](https://github.com/DemianSu/Claude-file/raw/main/dist/ClaudeFileSetup.exe)
and double-click it. Windows may show a blue "Windows protected your PC" box because the installer
is not signed; choose **More info > Run anyway**.

**Option 2 - one line in PowerShell** (starts the same installer, without that blue box):

```powershell
irm https://raw.githubusercontent.com/DemianSu/Claude-file/main/install.ps1 | iex
```

The installer is a small window with the logo, a progress bar and a line that says what it is doing
as it happens. You can choose whether to get a desktop shortcut. When it is done, an "App installed"
window offers to run Claude File. It installs for your user only - no administrator rights needed -
into `%LOCALAPPDATA%\Programs\Claude File`. The first time the app opens it shows a short tour.

To remove it, use **Settings > Uninstall app** (at the very bottom of Settings), or paste this into
PowerShell. Either way it removes the app, its shortcuts and your settings, and the program and
settings go to the Recycle Bin:

```powershell
irm https://raw.githubusercontent.com/DemianSu/Claude-file/main/uninstall.ps1 | iex
```

Needs Windows 10/11 with the WebView2 runtime (already part of Windows 11).

## Why it doesn't get stuck

- Folders are read on a background thread and items appear as they arrive.
- You can always click somewhere else, press **Esc**, or press **Stop** while a folder loads.
- If a folder gives no answer for 30 seconds, loading stops by itself with a "Try again" button.
- Sizes, dates and cloud status come straight from the folder index, so OneDrive files are
  never opened or downloaded just to show a list. Thumbnails and previews skip online-only files.
- Lists are virtualized: folders with tens of thousands of items stay smooth.

## Features

- Tabs, breadcrumbs and typed paths, back/forward/up, Details / List / Grid views, sorting,
  instant filter-as-you-type and subfolder search, preview pane.
- **One file type only**: type `.exe`, `*.py` or `ext:png` in the filter box, or pick a type from the
  list next to it. Press Enter to search every subfolder for that type.
- Open, rename, copy / cut / paste, new folder, properties. Delete goes to the Recycle Bin.
- **Settings** (top right, or Ctrl+,): colors and saved themes, any installed font, text size,
  lots of switches, custom icons from PNG files (all folders, a file type, or one folder),
  opening animation, and mods.
- **Mods**: `.css` and `.js` files in `%APPDATA%\ClaudeFile\mods`, each with its own on/off switch.
  A broken mod only shows an error next to its switch.

### Right-click menu extras

- **See with Claude File Seer** on any file: a built-in text editor in your theme. Save (Ctrl+S),
  Copy, Undo / Redo, Find (Ctrl+F, Enter / F3 = next) and Replace all, word wrap, text size, and
  line / column info. Exit (Esc) asks before throwing away unsaved changes. Windows line endings
  are kept. Files that aren't text, read-only files and files over 8 MB open read-only.
- **Run program** on .exe, .bat, .cmd, .msi, .py and .jar files. Python scripts run in a terminal
  window that stays open; double-clicking a .py does the same.
- **Extract folder…** on archives, optionally with WinRAR or 7-Zip.
- **Compress to…** ZIP, 7Z, RAR, TAR, TAR.GZ, TAR.BZ2, TAR.XZ or TAR.ZST. Nothing is overwritten.
- **From your apps**: whatever your other programs added to Windows' right-click menu
  (Edit with Notepad++, 7-Zip, WinRAR, Git, VLC, Open with…), in your theme. These are read by a
  small separate helper process, so a misbehaving add-on can't freeze the app.

### Settings > Dangerous

All of these are off by default and ask before switching on.

- **Linux apps support** - experimental; runs Linux programs and .sh scripts through WSL.
- **See secret system files** - shows files Windows hides for itself (desktop.ini...), see-through and striped.
- **Deep system access** - three warnings, then Windows asks for administrator permission and the
  app restarts as administrator: everything is shown, plus hidden boot/recovery volumes and the
  Linux system files. A red bar stays at the top with a "Leave deep access" button. It ends when
  you close the app. Script mods are paused while it is on. **This can break your PC.**
- **Keep deep system access on** - with this on, once deep system access has been turned on it comes
  back at every start (Windows still asks for administrator permission each time) until you switch
  it off. The choice is remembered in the install manifest (`deepAccess`).

## Versions and updates

- This is **version 1.4**. Every installation has a `manifest.json` next to the program. It records
  the version, your on/off settings, your themes, and `tutorial` - `true` on a fresh install, switched
  to `false` the moment you finish the first-run tutorial.
- When the app starts it asks GitHub for the newest version number (`version.json` in this
  repository). If there is a newer one, an "Update available" window appears above everything with
  **Update now** / **Later**. Updating downloads the new program, checks it against the published
  size and checksum, swaps it in and restarts - your settings, icons and mods are kept.
- You can switch the automatic check off, or check by hand, in Settings > About & updates.

## Good to know

- Copy / cut / paste works inside Claude File (it does not share the clipboard with Windows Explorer).
- The list refreshes when you come back to the window, after your own actions, or with F5.
- No drag-and-drop yet.

## Build from source

Needs [Rust](https://rustup.rs) with the Visual Studio C++ build tools. No Node or npm required.

```
build.cmd
```

- `ui\` - the window (plain HTML, CSS, JavaScript)
- `src-tauri\src\main.rs` - the disk work (Rust, [Tauri 2](https://tauri.app))
- `src-tauri\src\shellmenu.rs` - the helper that reads other apps' right-click options
- `installer/Setup.cs` - the graphical installer (builds to `dist/ClaudeFileSetup.exe`)
- `install.ps1` - one-line launcher that downloads and starts the installer
- `version.json` - the newest version, written by `tools/make-manifest.ps1` during `build.cmd`
- `dist\ClaudeFile.exe` - the built program the installer downloads
