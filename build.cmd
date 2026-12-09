@echo off
rem Rebuilds Claude File from the source code.
rem Needs Rust (https://rustup.rs) with the Visual Studio C++ build tools.
rem Output: "Claude File.exe" next to this file, and dist\ClaudeFile.exe (the copy the installer downloads).
setlocal
rem Build output is kept outside the project folder so cloud-synced folders (OneDrive) never try to sync it.
set "CARGO_TARGET_DIR=%LOCALAPPDATA%\ClaudeFile\build"
rem Keep this PC's user-folder path out of the built program (it gets published).
set "RUSTFLAGS=--remap-path-prefix=%USERPROFILE%=~"
where node >nul 2>&1 && (node --check "%~dp0ui\app.js" || (echo The window script has an error - not building. & pause & exit /b 1))
cd /d "%~dp0src-tauri"
cargo build --release || (echo Build failed. & pause & exit /b 1)
taskkill /im "Claude File.exe" >nul 2>&1
if not exist "%~dp0dist" mkdir "%~dp0dist"
copy /y "%CARGO_TARGET_DIR%\release\claude-file.exe" "%~dp0Claude File.exe" >nul
copy /y "%CARGO_TARGET_DIR%\release\claude-file.exe" "%~dp0dist\ClaudeFile.exe" >nul
call "%~dp0installer\build-installer.cmd"
powershell -NoProfile -File "%~dp0tools\make-manifest.ps1"
echo Done. Start "Claude File.exe".
