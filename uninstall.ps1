# Claude File - uninstaller
#
# Paste into PowerShell:
#   irm https://raw.githubusercontent.com/DemianSu/Claude-file/main/uninstall.ps1 | iex
#
# Removes the installed app, its shortcuts and its settings for the current user.
# Everything goes to the Recycle Bin, so it can be restored from there.
param(
    [switch]$KeepSettings  # keep your settings, themes, icons and mods (%APPDATA%\ClaudeFile)
)

Add-Type -AssemblyName Microsoft.VisualBasic
function Recycle([string]$path, [string]$what) {
    if (-not (Test-Path -LiteralPath $path)) { Write-Host "  (not there)  $what" -ForegroundColor DarkGray; return }
    try {
        if ((Get-Item -LiteralPath $path -Force).PSIsContainer) {
            [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($path, 'OnlyErrorDialogs', 'SendToRecycleBin')
        } else {
            [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($path, 'OnlyErrorDialogs', 'SendToRecycleBin')
        }
        Write-Host "  removed      $what" -ForegroundColor Green
    } catch {
        Write-Host "  FAILED       $what - $($_.Exception.Message)" -ForegroundColor Red
    }
}

Write-Host ''
Write-Host '  Uninstalling Claude File...' -ForegroundColor DarkYellow
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\Claude File'

# close the installed copy if it is open
Get-Process -Name 'Claude File' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($installDir, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object {
    try { $_.CloseMainWindow() | Out-Null; if (-not $_.WaitForExit(3000)) { $_.Kill() } } catch {}
}
Start-Sleep -Milliseconds 500

Recycle $installDir 'the app'
Recycle (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Claude File.lnk') 'desktop shortcut'
Recycle (Join-Path ([Environment]::GetFolderPath('Programs')) 'Claude File.lnk') 'Start menu shortcut'
Recycle (Join-Path $env:LOCALAPPDATA 'com.claudefile.app') 'window cache'
if ($KeepSettings) { Write-Host '  (kept)       your settings, themes, icons and mods' -ForegroundColor DarkGray }
else { Recycle (Join-Path $env:APPDATA 'ClaudeFile') 'your settings, themes, icons and mods' }

Write-Host ''
Write-Host '  Done. Everything went to the Recycle Bin.' -ForegroundColor Green
Write-Host '  To install again:  irm https://raw.githubusercontent.com/DemianSu/Claude-file/main/install.ps1 | iex' -ForegroundColor Gray
Write-Host ''
