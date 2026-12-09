@echo off
rem Builds dist\ClaudeFileSetup.exe (the graphical installer) with the C# compiler that ships with Windows.
setlocal
set "FW=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319"
if not exist "%FW%\csc.exe" set "FW=%WINDIR%\Microsoft.NET\Framework\v4.0.30319"
if not exist "%~dp0..\dist" mkdir "%~dp0..\dist"
"%FW%\csc.exe" /nologo /target:winexe /optimize+ /platform:anycpu ^
  /out:"%~dp0..\dist\ClaudeFileSetup.exe" /win32icon:"%~dp0..\src-tauri\icons\icon.ico" ^
  /lib:"%FW%\WPF" /r:PresentationFramework.dll /r:PresentationCore.dll /r:WindowsBase.dll /r:System.Xaml.dll /r:Microsoft.CSharp.dll /r:System.Core.dll ^
  "%~dp0Setup.cs" || (echo Installer build failed. & exit /b 1)
echo Built dist\ClaudeFileSetup.exe
