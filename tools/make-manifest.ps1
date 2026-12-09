# Writes version.json - the file the app and the installer read from GitHub to
# learn which version is the newest. Run by build.cmd after every build.
#
# To publish a new version:
#   1. change  version = "x.y.0"  in src-tauri\Cargo.toml  AND  "version" in src-tauri\tauri.conf.json
#   2. add what changed to the "notes" list in version.json (optional)
#   3. run build.cmd, then upload everything to GitHub
$root = Split-Path $PSScriptRoot
$exe = Join-Path $root 'dist\ClaudeFile.exe'
$out = Join-Path $root 'version.json'

$cargo = [IO.File]::ReadAllText((Join-Path $root 'src-tauri\Cargo.toml'))
if ($cargo -notmatch '(?m)^version\s*=\s*"([0-9.]+)"') { throw 'No version found in Cargo.toml' }
$version = $Matches[1] -replace '^(\d+\.\d+)\.0$', '$1'   # 1.0.0 -> 1.0

$notes = @('First release.')
if (Test-Path $out) { try { $old = Get-Content $out -Raw | ConvertFrom-Json; if ($old.notes) { $notes = @($old.notes) } } catch {} }

$manifest = [ordered]@{
    name     = 'Claude File'
    version  = $version
    notes    = $notes
    download = 'https://raw.githubusercontent.com/DemianSu/Claude-file/main/dist/ClaudeFile.exe'
    size     = (Get-Item $exe).Length
    sha256   = (Get-FileHash $exe -Algorithm SHA256).Hash.ToLower()
}
[IO.File]::WriteAllText($out, ($manifest | ConvertTo-Json) + "`n")
Write-Host "version.json: Claude File $version ($($manifest.size) bytes)"
