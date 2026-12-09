# Claude File - installer launcher
#
# Paste into PowerShell:
#   irm https://raw.githubusercontent.com/DemianSu/Claude-file/main/install.ps1 | iex
#
# This fetches the graphical installer (ClaudeFileSetup.exe) and starts it. The
# window shows the logo, a progress bar and what it is doing, then an
# "App installed" window. Installs for the current user only - no administrator
# rights - into %LOCALAPPDATA%\Programs\Claude File.
param(
    [string]$Setup = 'https://raw.githubusercontent.com/DemianSu/Claude-file/main/dist/ClaudeFileSetup.exe',
    [string]$Source,       # (optional) where the installer should get Claude File.exe from
    [string]$InstallDir,   # (optional) install somewhere else
    [switch]$NoShortcuts,  # don't create Start menu / desktop shortcuts
    [switch]$Auto          # install straight away and close when done (no questions, no finish window)
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

Write-Host ''
Write-Host '  Claude File setup' -ForegroundColor DarkYellow
$exe = Join-Path ([IO.Path]::GetTempPath()) 'ClaudeFileSetup.exe'
try {
    Write-Host '  Getting the installer...' -ForegroundColor Gray
    if (Test-Path -LiteralPath $Setup) { Copy-Item -LiteralPath $Setup -Destination $exe -Force }
    else { (New-Object Net.WebClient).DownloadFile($Setup, $exe) }

    $head = [IO.File]::ReadAllBytes($exe)[0..1]
    if ($head[0] -ne 0x4D -or $head[1] -ne 0x5A) { throw "The download doesn't look like the installer." }

    $setupArgs = @()
    if ($Source)      { $setupArgs += '/source', "`"$Source`"" }
    if ($InstallDir)  { $setupArgs += '/dir', "`"$InstallDir`"" }
    if ($NoShortcuts) { $setupArgs += '/noshortcuts' }
    if ($Auto)        { $setupArgs += '/auto' }

    Write-Host '  The installer window is open - continue there.' -ForegroundColor White
    $p = if ($setupArgs.Count) { Start-Process -FilePath $exe -ArgumentList $setupArgs -PassThru -Wait } else { Start-Process -FilePath $exe -PassThru -Wait }
    if ($p.ExitCode -eq 0) { Write-Host '  Claude File is installed.' -ForegroundColor Green }
    else { Write-Host '  Setup was closed before it finished. Nothing more was changed.' -ForegroundColor Gray }
}
catch {
    Write-Host ("  Install failed: " + $_.Exception.Message) -ForegroundColor Red
}
finally {
    Remove-Item -LiteralPath $exe -Force -ErrorAction SilentlyContinue
}
Write-Host ''
