# Claude File - DEEP SYSTEM ACCESS (full system) installer
#
# This is the hidden full-system edition. It is NOT linked from anywhere public.
# To install it, paste this into PowerShell:
#   irm https://raw.githubusercontent.com/DemianSu/Claude-file/full-system/deep-system-access.ps1 | iex
#
# WARNING: the full-system edition asks Windows for administrator permission every
# time it starts, keeps every Dangerous setting on with no switches, and updates
# from its own full-system channel. It can break your PC. Only run this if you know exactly what you want.
param(
    [string]$Setup = 'https://raw.githubusercontent.com/DemianSu/Claude-file/main/dist/ClaudeFileSetup.exe',
    [string]$InstallDir,
    [switch]$NoShortcuts,
    [switch]$Auto
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

Write-Host ''
Write-Host '  Claude File - FULL SYSTEM (deep system access) setup' -ForegroundColor Red
Write-Host '  This edition runs as administrator every start and cannot be made safe.' -ForegroundColor Red
$exe = Join-Path ([IO.Path]::GetTempPath()) 'ClaudeFileSetup.exe'
try {
    Write-Host '  Getting the installer...' -ForegroundColor Gray
    if (Test-Path -LiteralPath $Setup) { Copy-Item -LiteralPath $Setup -Destination $exe -Force }
    else { (New-Object Net.WebClient).DownloadFile($Setup, $exe) }

    $head = [IO.File]::ReadAllBytes($exe)[0..1]
    if ($head[0] -ne 0x4D -or $head[1] -ne 0x5A) { throw "The download doesn't look like the installer." }

    $setupArgs = @('/fullsystem')
    if ($InstallDir)  { $setupArgs += '/dir', "`"$InstallDir`"" }
    if ($NoShortcuts) { $setupArgs += '/noshortcuts' }
    if ($Auto)        { $setupArgs += '/auto' }

    Write-Host '  The installer window is open - continue there.' -ForegroundColor White
    $p = Start-Process -FilePath $exe -ArgumentList $setupArgs -PassThru -Wait
    if ($p.ExitCode -eq 0) { Write-Host '  Full system Claude File is installed.' -ForegroundColor Green }
    else { Write-Host '  Setup was closed before it finished. Nothing more was changed.' -ForegroundColor Gray }
}
catch {
    Write-Host ("  Install failed: " + $_.Exception.Message) -ForegroundColor Red
}
finally {
    Remove-Item -LiteralPath $exe -Force -ErrorAction SilentlyContinue
}
Write-Host ''
