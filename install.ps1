# Claude File - installer
#
# Easiest way to run it (paste into PowerShell):
#   irm https://raw.githubusercontent.com/DemianSu/claude-file-explorer/main/install.ps1 | iex
#
# It asks three questions, downloads the app with a loading bar, and installs it
# for the current user only (no administrator rights needed):
#   %LOCALAPPDATA%\Programs\Claude File
param(
    [string]$Source = 'https://raw.githubusercontent.com/DemianSu/claude-file-explorer/main/dist/ClaudeFile.exe',
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\Claude File'),
    [switch]$Yes,          # answer "y" to every question (no typing needed)
    [switch]$NoShortcuts,  # don't create Start Menu / Desktop shortcuts
    [switch]$NoPopup,      # don't show the "App installed" window
    [string]$PopupPng      # (testing) save a picture of the popup instead of showing it
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Ask([string]$question) {
    if ($Yes) { Write-Host "  $question (y/n): y" -ForegroundColor Gray; return $true }
    while ($true) {
        Write-Host "  $question " -NoNewline
        Write-Host '(y/n)' -ForegroundColor DarkYellow -NoNewline
        $a = Read-Host ' '
        if ($a -match '^\s*y') { return $true }
        if ($a -match '^\s*n') { return $false }
        Write-Host '  Please type y or n.' -ForegroundColor DarkGray
    }
}

function Show-Bar([long]$done, [long]$total) {
    $width = 34
    if ($total -gt 0) {
        $pct = [Math]::Min(100, [int](100 * $done / $total))
        $fill = [int]($width * $pct / 100)
        $bar = ('#' * $fill) + ('-' * ($width - $fill))
        $text = '  [{0}] {1,3}%  {2:N1} / {3:N1} MB' -f $bar, $pct, ($done / 1MB), ($total / 1MB)
    } else {
        $text = '  Downloading...  {0:N1} MB' -f ($done / 1MB)
    }
    Write-Host ("`r" + $text + '   ') -NoNewline -ForegroundColor Yellow
}

function Get-App([string]$from, [string]$to) {
    if (Test-Path -LiteralPath $from) {
        # local file (offline install / testing): copy it with the same loading bar
        $in = [IO.File]::OpenRead($from); $total = $in.Length
    } else {
        Add-Type -AssemblyName System.Net.Http
        $client = New-Object System.Net.Http.HttpClient
        $client.Timeout = [TimeSpan]::FromMinutes(10)
        $client.DefaultRequestHeaders.UserAgent.ParseAdd('ClaudeFileInstaller/1.0')
        $resp = $client.GetAsync($from, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).Result
        if (-not $resp.IsSuccessStatusCode) { throw "The download failed (the server said $([int]$resp.StatusCode)). Check your internet connection and try again." }
        $total = $resp.Content.Headers.ContentLength; if (-not $total) { $total = 0 }
        $in = $resp.Content.ReadAsStreamAsync().Result
    }
    $out = [IO.File]::Create($to)
    try {
        $buf = New-Object byte[] 65536; $done = 0L; $last = 0
        while (($n = $in.Read($buf, 0, $buf.Length)) -gt 0) {
            $out.Write($buf, 0, $n); $done += $n
            $now = [Environment]::TickCount
            if ($now - $last -gt 60) { Show-Bar $done $total; $last = $now }
        }
        if ($total -le 0) { $total = $done }
        Show-Bar $done $total
        Write-Host ''
    } finally { $out.Dispose(); $in.Dispose() }
}

function New-Shortcut([string]$lnk, [string]$target) {
    $ws = New-Object -ComObject WScript.Shell
    $s = $ws.CreateShortcut($lnk)
    $s.TargetPath = $target
    $s.WorkingDirectory = Split-Path $target
    $s.IconLocation = "$target,0"
    $s.Description = 'Claude File - fast, customizable file explorer'
    $s.Save()
}

# The "App installed" window, styled like a Windows 11 dialog. Returns $true when
# "Run Claude File" is ticked and OK is pressed.
function Show-Installed([string]$png) {
    Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
    $light = $true
    try { $light = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -ErrorAction Stop).AppsUseLightTheme -ne 0 } catch {}
    if ($light) { $bg = '#FFFFFF'; $foot = '#F3F3F3'; $fg = '#1B1B1B'; $sub = '#5D5D5D'; $line = '#E5E5E5'; $box = '#8A8A8A' }
    else        { $bg = '#2B2B2B'; $foot = '#202020'; $fg = '#FFFFFF'; $sub = '#C8C8C8'; $line = '#3A3A3A'; $box = '#9A9A9A' }
    $accent = '#D97757'
    [xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Claude File" Width="460" SizeToContent="Height" WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        WindowStartupLocation="CenterScreen" Topmost="True" ResizeMode="NoResize" ShowInTaskbar="True"
        FontFamily="Segoe UI Variable Text, Segoe UI" TextOptions.TextFormattingMode="Display" UseLayoutRounding="True">
  <Border Margin="22" CornerRadius="8" Background="$bg" BorderBrush="$line" BorderThickness="1">
    <Border.Effect><DropShadowEffect BlurRadius="28" ShadowDepth="6" Direction="270" Opacity="0.35"/></Border.Effect>
    <Grid>
      <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>
      <StackPanel Grid.Row="0" Margin="24,24,24,22">
        <StackPanel Orientation="Horizontal">
          <Grid Width="36" Height="36" Margin="0,0,14,0">
            <Ellipse Fill="#16A34A"/>
            <Path Data="M10,18.500 L15.500,24 L26,12.500" Stroke="White" StrokeThickness="3" StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round"/>
          </Grid>
          <TextBlock Text="App installed" FontSize="20" FontWeight="SemiBold" Foreground="$fg" VerticalAlignment="Center"/>
        </StackPanel>
        <TextBlock Text="Thanks for installing Claude File." FontSize="14" Foreground="$sub" Margin="0,16,0,0" TextWrapping="Wrap"/>
        <CheckBox x:Name="RunBox" IsChecked="True" Margin="0,18,0,0" Cursor="Hand" Foreground="$fg" FontSize="14">
          <CheckBox.Template>
            <ControlTemplate TargetType="CheckBox">
              <StackPanel Orientation="Horizontal" Background="Transparent">
                <Border x:Name="B" Width="20" Height="20" CornerRadius="4" BorderThickness="1" BorderBrush="$box" Background="Transparent">
                  <Path x:Name="T" Data="M4.500,10 L8.500,14 L15,6" Stroke="White" StrokeThickness="2" StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round" Visibility="Collapsed"/>
                </Border>
                <ContentPresenter Margin="10,0,0,0" VerticalAlignment="Center"/>
              </StackPanel>
              <ControlTemplate.Triggers>
                <Trigger Property="IsChecked" Value="True">
                  <Setter TargetName="B" Property="Background" Value="$accent"/>
                  <Setter TargetName="B" Property="BorderBrush" Value="$accent"/>
                  <Setter TargetName="T" Property="Visibility" Value="Visible"/>
                </Trigger>
              </ControlTemplate.Triggers>
            </ControlTemplate>
          </CheckBox.Template>
          Run Claude File
        </CheckBox>
      </StackPanel>
      <Border Grid.Row="1" Background="$foot" BorderBrush="$line" BorderThickness="0,1,0,0" CornerRadius="0,0,8,8" Padding="24,16">
        <Button x:Name="OkBtn" Content="OK" IsDefault="True" HorizontalAlignment="Right" Width="130" Height="32" Cursor="Hand" Foreground="White" FontSize="14">
          <Button.Template>
            <ControlTemplate TargetType="Button">
              <Border x:Name="Bd" CornerRadius="4" Background="$accent">
                <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </Border>
              <ControlTemplate.Triggers>
                <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Bd" Property="Opacity" Value="0.88"/></Trigger>
              </ControlTemplate.Triggers>
            </ControlTemplate>
          </Button.Template>
        </Button>
      </Border>
    </Grid>
  </Border>
</Window>
"@
    $win = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))
    $runBox = $win.FindName('RunBox'); $ok = $win.FindName('OkBtn')
    $script:popupRun = $false
    $ok.Add_Click({ $script:popupRun = [bool]$runBox.IsChecked; $win.Close() })
    $win.Add_MouseLeftButtonDown({ try { $win.DragMove() } catch {} })
    if ($png) {
        # testing: draw the window off-screen into a picture, don't show it
        $win.Opacity = 1; $win.Left = -5000; $win.Top = -5000; $win.WindowStartupLocation = 'Manual'; $win.ShowActivated = $false
        $win.Show(); $win.UpdateLayout()
        $rtb = New-Object Windows.Media.Imaging.RenderTargetBitmap ([int]$win.ActualWidth), ([int]$win.ActualHeight), 96, 96, ([Windows.Media.PixelFormats]::Pbgra32)
        $rtb.Render($win)
        $enc = New-Object Windows.Media.Imaging.PngBitmapEncoder; $enc.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rtb))
        $fs = [IO.File]::Create($png); $enc.Save($fs); $fs.Dispose(); $win.Close()
        return $false
    }
    [void]$win.ShowDialog()
    return $script:popupRun
}

# ------------------------------------------------------------------ the install
Write-Host ''
Write-Host '  +-----------------------------------------+' -ForegroundColor DarkYellow
Write-Host '  |            Claude File setup            |' -ForegroundColor DarkYellow
Write-Host '  |   fast - customizable - never stuck     |' -ForegroundColor DarkYellow
Write-Host '  +-----------------------------------------+' -ForegroundColor DarkYellow
Write-Host ''

$gui = Ask 'GUI mode?'
if (-not (Ask 'Do you want to install this file explorer?')) {
    Write-Host ''
    Write-Host '  Nothing was installed. Bye!' -ForegroundColor Gray
    return
}
$desktop = Ask 'Make a desktop shortcut?'
Write-Host ''

$exe = Join-Path $InstallDir 'Claude File.exe'
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("ClaudeFile-" + [Guid]::NewGuid().ToString('N') + '.download')
try {
    Write-Host '  Downloading Claude File...' -ForegroundColor White
    Get-App $Source $tmp

    # make sure what arrived really is a Windows program before installing it
    $head = New-Object byte[] 2; $f = [IO.File]::OpenRead($tmp); [void]$f.Read($head, 0, 2); $size = $f.Length; $f.Dispose()
    if ($head[0] -ne 0x4D -or $head[1] -ne 0x5A -or $size -lt 1MB) { throw "The download doesn't look like the Claude File program. Nothing was installed." }

    Write-Host '  Installing...' -ForegroundColor White
    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    try { Copy-Item -LiteralPath $tmp -Destination $exe -Force }
    catch { throw 'Claude File is open right now, so it could not be replaced. Close it and run the installer again.' }

    # remember the GUI mode answer for the app
    $cfg = Join-Path $env:APPDATA 'ClaudeFile'
    New-Item -ItemType Directory -Force -Path $cfg | Out-Null
    [IO.File]::WriteAllText((Join-Path $cfg 'install.json'), (@{ gui = [bool]$gui; installedTo = $InstallDir; installedAt = (Get-Date).ToString('s') } | ConvertTo-Json))

    if (-not $NoShortcuts) {
        New-Shortcut (Join-Path ([Environment]::GetFolderPath('Programs')) 'Claude File.lnk') $exe
        if ($desktop) { New-Shortcut (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Claude File.lnk') $exe }
    }
    Write-Host '  Done!' -ForegroundColor Green
    Write-Host "  Installed to: $InstallDir" -ForegroundColor Gray
    Write-Host ''

    if ($PopupPng) { [void](Show-Installed $PopupPng) }
    elseif (-not $NoPopup) {
        if (Show-Installed '') { Start-Process -FilePath $exe -WorkingDirectory $InstallDir }
    }
}
catch {
    Write-Host ''
    Write-Host ("  Install failed: " + $_.Exception.Message) -ForegroundColor Red
}
finally {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
}
