@echo off
rem Builds the "full system" edition of Claude File (every Dangerous setting always on,
rem administrator at every start, no updates) into release-files\full-system\ClaudeFile-FullSystem.exe.
rem It is published as a GitHub release asset; the installer's "Full system" button downloads it.
setlocal
set "CARGO_TARGET_DIR=%LOCALAPPDATA%\ClaudeFile\build"
set "RUSTFLAGS=--remap-path-prefix=%USERPROFILE%=~"
cd /d "%~dp0..\src-tauri"
cargo build --release --features full-system || (echo Build failed. & exit /b 1)
if not exist "%~dp0..\release-files\full-system" mkdir "%~dp0..\release-files\full-system"
copy /y "%CARGO_TARGET_DIR%\release\claude-file.exe" "%~dp0..\release-files\full-system\ClaudeFile-FullSystem.exe" >nul
echo Built release-files\full-system\ClaudeFile-FullSystem.exe
echo Note: run build.cmd afterwards if you also need the normal program rebuilt (both use the same build folder).
