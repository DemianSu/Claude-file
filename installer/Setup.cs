// Claude File - graphical installer (ClaudeFileSetup.exe)
//
// A small window: logo, "Claude File", a progress bar, and a status line that
// says what is happening in real time. When it finishes, an "App installed"
// window offers to run the app. Installs for the current user only - no
// administrator rights.
//
// Built with the C# compiler that ships with Windows (see build-installer.cmd),
// so it needs nothing installed and runs on any Windows 10/11 PC.
//
// Optional switches (mostly for testing):
//   /source <url or file>   where to get Claude File.exe from
//   /dir <folder>           where to install it
//   /noshortcuts            don't create Start menu / desktop shortcuts
//   /auto                   start installing immediately and close when done (no finish window)
//   /shot <path prefix>     save pictures of the windows instead of showing them
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

static class Program
{
    static string Source = "https://raw.githubusercontent.com/DemianSu/Claude-file/main/dist/ClaudeFile.exe";
    // The full system edition is pinned to 1.3 - it never updates.
    static string FullSource = "https://github.com/DemianSu/Claude-file/releases/download/v1.3-full-system/ClaudeFile-FullSystem.exe";
    const string FullVersion = "1.3";
    static string Src { get { return FullSystem ? FullSource : Source; } }
    static string Dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\Claude File");
    static bool NoShortcuts, Auto, FullSystem;
    static string Shot;

    static string ExePath { get { return Path.Combine(Dir, "Claude File.exe"); } }
    const string VersionUrl = "https://raw.githubusercontent.com/DemianSu/Claude-file/main/version.json";
    static string Version = ""; // the version being installed, e.g. "1.0"

    // "1.0.0" -> "1.0"
    static string ShortVersion(string v)
    {
        if (string.IsNullOrEmpty(v)) return "";
        v = v.Trim();
        return v.EndsWith(".0") && v.IndexOf('.') != v.LastIndexOf('.') ? v.Substring(0, v.Length - 2) : v;
    }

    static void ShowVersion(Window w)
    {
        if (Version == "") return;
        w.Dispatcher.Invoke(new Action(delegate { ((TextBlock)w.FindName("Ver")).Text = "Version " + Version + (FullSystem ? "  -  FULL SYSTEM edition" : ""); }));
    }

    // Before installing: ask GitHub which version is current, just to show it under the name.
    static void LookUpVersion(Window w)
    {
        try
        {
            if (File.Exists(Src)) Version = ShortVersion(FileVersionInfo.GetVersionInfo(Src).ProductVersion);
            else
            {
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(VersionUrl);
                req.UserAgent = "ClaudeFileSetup/1.0";
                req.Timeout = 6000;
                using (WebResponse resp = req.GetResponse())
                using (StreamReader r = new StreamReader(resp.GetResponseStream()))
                {
                    System.Text.RegularExpressions.Match m = System.Text.RegularExpressions.Regex.Match(r.ReadToEnd(), "\"version\"\\s*:\\s*\"([0-9.]+)\"");
                    if (m.Success) Version = ShortVersion(m.Groups[1].Value);
                }
            }
            ShowVersion(w);
        }
        catch { }
    }

    // ------------------------------------------------------------ look
    static string Themed(string xaml)
    {
        bool light = true;
        try
        {
            object v = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
            if (v is int) light = (int)v != 0;
        }
        catch { }
        string[,] c = light
            ? new[,] { { "{bg}", "#FFFFFF" }, { "{foot}", "#F3F3F3" }, { "{fg}", "#1B1B1B" }, { "{sub}", "#5D5D5D" }, { "{line}", "#E0E0E0" }, { "{box}", "#8A8A8A" }, { "{track}", "#E6E6E6" }, { "{plain}", "#FBFBFB" } }
            : new[,] { { "{bg}", "#2B2B2B" }, { "{foot}", "#202020" }, { "{fg}", "#FFFFFF" }, { "{sub}", "#C8C8C8" }, { "{line}", "#3D3D3D" }, { "{box}", "#9A9A9A" }, { "{track}", "#454545" }, { "{plain}", "#373737" } };
        for (int i = 0; i < c.GetLength(0); i++) xaml = xaml.Replace(c[i, 0], c[i, 1]);
        return xaml.Replace("{accent}", "#D97757");
    }

    const string Head = @"<Window xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml'
  Width='460' SizeToContent='Height' WindowStyle='None' AllowsTransparency='True' Background='Transparent'
  WindowStartupLocation='CenterScreen' ResizeMode='NoResize' ShowInTaskbar='True'
  FontFamily='Segoe UI Variable Text, Segoe UI' TextOptions.TextFormattingMode='Display' UseLayoutRounding='True' {extra}>
  <Window.Resources>
    <Style x:Key='Primary' TargetType='Button'>
      <Setter Property='Foreground' Value='White'/><Setter Property='FontSize' Value='14'/><Setter Property='Height' Value='32'/><Setter Property='Width' Value='130'/><Setter Property='Cursor' Value='Hand'/>
      <Setter Property='Template'><Setter.Value><ControlTemplate TargetType='Button'>
        <Border x:Name='Bd' CornerRadius='4' Background='{accent}'><ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/></Border>
        <ControlTemplate.Triggers><Trigger Property='IsMouseOver' Value='True'><Setter TargetName='Bd' Property='Opacity' Value='0.88'/></Trigger></ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
    <Style x:Key='Danger' TargetType='Button'>
      <Setter Property='Foreground' Value='White'/><Setter Property='FontSize' Value='14'/><Setter Property='Height' Value='34'/><Setter Property='Width' Value='140'/><Setter Property='Cursor' Value='Hand'/>
      <Setter Property='Template'><Setter.Value><ControlTemplate TargetType='Button'>
        <Border x:Name='Bd' CornerRadius='4' Background='#E5484D'><ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/></Border>
        <ControlTemplate.Triggers><Trigger Property='IsMouseOver' Value='True'><Setter TargetName='Bd' Property='Opacity' Value='0.88'/></Trigger></ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
    <Style x:Key='Link' TargetType='Button'>
      <Setter Property='Foreground' Value='{sub}'/><Setter Property='FontSize' Value='13'/><Setter Property='Cursor' Value='Hand'/>
      <Setter Property='Template'><Setter.Value><ControlTemplate TargetType='Button'>
        <TextBlock x:Name='Tx' Text='{TemplateBinding Content}' Padding='8,4'/>
        <ControlTemplate.Triggers><Trigger Property='IsMouseOver' Value='True'><Setter TargetName='Tx' Property='TextDecorations' Value='Underline'/></Trigger></ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
    <Style x:Key='Plain' TargetType='Button'>
      <Setter Property='Foreground' Value='{fg}'/><Setter Property='FontSize' Value='14'/><Setter Property='Height' Value='32'/><Setter Property='Width' Value='130'/><Setter Property='Cursor' Value='Hand'/>
      <Setter Property='Template'><Setter.Value><ControlTemplate TargetType='Button'>
        <Border x:Name='Bd' CornerRadius='4' Background='{plain}' BorderBrush='{line}' BorderThickness='1'><ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/></Border>
        <ControlTemplate.Triggers><Trigger Property='IsMouseOver' Value='True'><Setter TargetName='Bd' Property='Opacity' Value='0.8'/></Trigger></ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
    <Style TargetType='CheckBox'>
      <Setter Property='Foreground' Value='{fg}'/><Setter Property='FontSize' Value='14'/><Setter Property='Cursor' Value='Hand'/>
      <Setter Property='Template'><Setter.Value><ControlTemplate TargetType='CheckBox'>
        <StackPanel Orientation='Horizontal' Background='Transparent'>
          <Border x:Name='B' Width='20' Height='20' CornerRadius='4' BorderThickness='1' BorderBrush='{box}' Background='Transparent'>
            <Path x:Name='T' Data='M4.5,10 L8.5,14 L15,6' Stroke='White' StrokeThickness='2' StrokeStartLineCap='Round' StrokeEndLineCap='Round' StrokeLineJoin='Round' Visibility='Collapsed'/>
          </Border>
          <ContentPresenter Margin='10,0,0,0' VerticalAlignment='Center'/>
        </StackPanel>
        <ControlTemplate.Triggers><Trigger Property='IsChecked' Value='True'>
          <Setter TargetName='B' Property='Background' Value='{accent}'/><Setter TargetName='B' Property='BorderBrush' Value='{accent}'/><Setter TargetName='T' Property='Visibility' Value='Visible'/>
        </Trigger></ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
  </Window.Resources>
  <Border Margin='22' CornerRadius='8' Background='{bg}' BorderBrush='{line}' BorderThickness='1'>
    <Border.Effect><DropShadowEffect BlurRadius='28' ShadowDepth='6' Direction='270' Opacity='0.35'/></Border.Effect>";

    const string SetupBody = @"
    <Grid>
      <StackPanel Margin='34,34,34,28'>
        <Grid x:Name='Logo' Width='96' Height='96' HorizontalAlignment='Center' RenderTransformOrigin='0.5,0.5'>
          <Grid.RenderTransform><ScaleTransform x:Name='LogoScale' ScaleX='1' ScaleY='1'/></Grid.RenderTransform>
          <Border x:Name='NormalLogo' CornerRadius='22' Background='#26221E'>
            <Canvas Width='96' Height='96'>
              <Rectangle Canvas.Left='16.5' Canvas.Top='26.25' Width='37.5' Height='18.75' RadiusX='6' RadiusY='6' Fill='#B05434'/>
              <Rectangle Canvas.Left='16.5' Canvas.Top='35.25' Width='63' Height='37.5' RadiusX='6.75' RadiusY='6.75' Fill='#D97757'/>
              <Ellipse Canvas.Left='41.25' Canvas.Top='47.25' Width='13.5' Height='13.5' Fill='#FAF0E6'/>
            </Canvas>
          </Border>
          <Border x:Name='DeepLogo' CornerRadius='22' Background='#0D0D0D' Opacity='0'>
            <Border.Effect><DropShadowEffect Color='#FFCC00' BlurRadius='22' ShadowDepth='0' Opacity='0.55'/></Border.Effect>
            <Viewbox Margin='12'>
              <Canvas Width='120' Height='120'>
                <Path Data='M14,34 A10,10 0 0 1 24,24 H46 C50,24 53,25.5 55.5,28 L61.5,34 H96 A10,10 0 0 1 106,44 V50 H14 Z' Fill='#FFCC00' Opacity='0.55'/>
                <Path Data='M14,46 H106 V84 A10,10 0 0 1 96,94 H24 A10,10 0 0 1 14,84 Z' Fill='#FFCC00'/>
                <Canvas x:Name='Bang' RenderTransformOrigin='0.5,0.5' Width='120' Height='120'>
                  <Canvas.RenderTransform><ScaleTransform x:Name='BangScale' CenterX='60' CenterY='70' ScaleX='0' ScaleY='0'/></Canvas.RenderTransform>
                  <Rectangle Canvas.Left='55' Canvas.Top='53' Width='10' Height='20' RadiusX='3' RadiusY='3' Fill='#0D0D0D'/>
                  <Ellipse Canvas.Left='54.5' Canvas.Top='77.5' Width='11' Height='11' Fill='#0D0D0D'/>
                </Canvas>
              </Canvas>
            </Viewbox>
          </Border>
        </Grid>
        <TextBlock Text='Claude File' FontSize='26' FontWeight='SemiBold' Foreground='{fg}' HorizontalAlignment='Center' Margin='0,16,0,0'/>
        <TextBlock x:Name='Ver' Text=' ' FontSize='13' Foreground='{sub}' HorizontalAlignment='Center' Margin='0,2,0,0'/>
        <Grid Height='8' Margin='0,24,0,0'>
          <Border x:Name='Track' CornerRadius='4' Background='{track}'/>
          <Border x:Name='Fill' CornerRadius='4' Background='{accent}' HorizontalAlignment='Left' Width='0'/>
        </Grid>
        <TextBlock x:Name='Status' Text=' ' FontSize='13' Foreground='{sub}' TextAlignment='Center' TextWrapping='Wrap' Margin='0,12,0,0' MinHeight='36'/>
        <CheckBox x:Name='DeskBox' IsChecked='True' HorizontalAlignment='Center' Margin='0,8,0,0'>Create a desktop shortcut</CheckBox>
        <StackPanel x:Name='Buttons' HorizontalAlignment='Center' Margin='0,16,0,0'>
          <TextBlock Text='Install Claude File' FontSize='17' FontWeight='SemiBold' Foreground='{fg}' HorizontalAlignment='Center'/>
          <StackPanel Orientation='Horizontal' HorizontalAlignment='Center' Margin='0,12,0,0'>
            <Button x:Name='NormalBtn' Content='Normal' Style='{StaticResource Primary}' Width='140' Height='34' IsDefault='True' Margin='0,0,10,0'/>
            <Button x:Name='FullBtn' Content='Full system' Style='{StaticResource Danger}'/>
          </StackPanel>
          <TextBlock Text='Full system: every Dangerous setting always on, administrator at every start, no updates.' FontSize='11.5' Foreground='{sub}' TextWrapping='Wrap' TextAlignment='Center' MaxWidth='300' Margin='0,8,0,0'/>
          <Button x:Name='CancelBtn' Content='Cancel' Style='{StaticResource Link}' IsCancel='True' HorizontalAlignment='Center' Margin='0,6,0,0'/>
        </StackPanel>
      </StackPanel>
    </Grid>
  </Border>
</Window>";

    const string DoneBody = @"
    <Grid>
      <Grid.RowDefinitions><RowDefinition Height='Auto'/><RowDefinition Height='Auto'/></Grid.RowDefinitions>
      <StackPanel Grid.Row='0' Margin='24,24,24,22'>
        <StackPanel Orientation='Horizontal'>
          <Grid Width='36' Height='36' Margin='0,0,14,0'>
            <Ellipse Fill='#16A34A'/>
            <Path Data='M10,18.5 L15.5,24 L26,12.5' Stroke='White' StrokeThickness='3' StrokeStartLineCap='Round' StrokeEndLineCap='Round' StrokeLineJoin='Round'/>
          </Grid>
          <TextBlock Text='App installed' FontSize='20' FontWeight='SemiBold' Foreground='{fg}' VerticalAlignment='Center'/>
        </StackPanel>
        <TextBlock x:Name='Thanks' Text='Thanks for installing Claude File.' FontSize='14' Foreground='{sub}' Margin='0,16,0,0' TextWrapping='Wrap'/>
        <CheckBox x:Name='RunBox' IsChecked='True' Margin='0,18,0,0'>Run Claude File</CheckBox>
      </StackPanel>
      <Border Grid.Row='1' Background='{foot}' BorderBrush='{line}' BorderThickness='0,1,0,0' CornerRadius='0,0,8,8' Padding='24,16'>
        <Button x:Name='OkBtn' Content='OK' Style='{StaticResource Primary}' IsDefault='True' HorizontalAlignment='Right'/>
      </Border>
    </Grid>
  </Border>
</Window>";

    static Window Build(string body, string title)
    {
        string xaml = Themed(Head.Replace("{extra}", "Title='" + title + "' Topmost='True'") + body).Replace('\'', '"');
        Window w = (Window)XamlReader.Parse(xaml);
        w.MouseLeftButtonDown += delegate { try { w.DragMove(); } catch { } };
        return w;
    }

    // ------------------------------------------------------------ the install work (background thread)
    static void Set(Window w, double fraction, string status)
    {
        w.Dispatcher.Invoke(new Action(delegate
        {
            Border track = (Border)w.FindName("Track"), fill = (Border)w.FindName("Fill");
            fill.Width = Math.Max(0, Math.Min(1, fraction)) * track.ActualWidth;
            ((TextBlock)w.FindName("Status")).Text = status;
        }));
    }

    static void Step(Window w, double fraction, string status)
    {
        Set(w, fraction, status);
        Thread.Sleep(280); // long enough to read what is happening
    }

    static void Download(Window w, string to)
    {
        Stream input;
        long total;
        if (File.Exists(Src))
        {
            FileStream f = File.OpenRead(Src);
            input = f; total = f.Length;
        }
        else
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(Src);
            req.UserAgent = "ClaudeFileSetup/1.0";
            req.Timeout = 30000;
            WebResponse resp = req.GetResponse();
            total = resp.ContentLength;
            input = resp.GetResponseStream();
        }
        using (input)
        using (FileStream output = File.Create(to))
        {
            byte[] buf = new byte[65536];
            long done = 0;
            int n, last = 0;
            while ((n = input.Read(buf, 0, buf.Length)) > 0)
            {
                output.Write(buf, 0, n);
                done += n;
                int now = Environment.TickCount;
                if (now - last > 50 || done == total)
                {
                    last = now;
                    if (total > 0)
                        Set(w, 0.04 + 0.80 * done / total, string.Format("Downloading Claude File...  {0:0.0} of {1:0.0} MB  ({2}%)", done / 1048576.0, total / 1048576.0, 100 * done / total));
                    else
                        Set(w, 0.4, string.Format("Downloading Claude File...  {0:0.0} MB", done / 1048576.0));
                }
            }
        }
    }

    static void Shortcut(string lnk, string target)
    {
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic s = shell.CreateShortcut(lnk);
        s.TargetPath = target;
        s.WorkingDirectory = Path.GetDirectoryName(target);
        s.IconLocation = target + ",0";
        s.Description = "Claude File - fast, customizable file explorer";
        s.Save();
    }

    static void Install(Window w, bool desktop)
    {
        string tmp = Path.Combine(Path.GetTempPath(), "ClaudeFile-" + Guid.NewGuid().ToString("N") + ".download");
        try
        {
            Step(w, 0.02, File.Exists(Src) ? "Reading the install file..." : "Connecting to GitHub...");
            Download(w, tmp);

            Step(w, 0.86, "Checking the download...");
            byte[] head = new byte[2];
            long size;
            using (FileStream f = File.OpenRead(tmp)) { f.Read(head, 0, 2); size = f.Length; }
            if (head[0] != 0x4D || head[1] != 0x5A || size < 1048576)
                throw new Exception("The download doesn't look like the Claude File program.");
            // the program itself says which version it is - that is what gets recorded
            try { string v = ShortVersion(FileVersionInfo.GetVersionInfo(tmp).ProductVersion); if (v != "") Version = v; } catch { }
            ShowVersion(w);
            string named = Version == "" ? "Claude File" : "Claude File " + Version;

            Step(w, 0.89, "Creating folder " + Dir + "...");
            Directory.CreateDirectory(Dir);

            Step(w, 0.92, "Installing " + named + "...");
            for (int attempt = 0; ; attempt++)
            {
                try { File.Copy(tmp, ExePath, true); break; }
                catch (Exception ex)
                {
                    if (!(ex is IOException || ex is UnauthorizedAccessException) || attempt >= 30) throw new Exception("Claude File is open, so it could not be replaced. Close it and try again.");
                    Set(w, 0.92, "Claude File is open - please close it to continue...");
                    Thread.Sleep(1000);
                }
            }

            if (!NoShortcuts)
            {
                Step(w, 0.95, "Adding Claude File to the Start menu...");
                Shortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Claude File.lnk"), ExePath);
                if (desktop)
                {
                    Step(w, 0.97, "Creating the desktop shortcut...");
                    Shortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Claude File.lnk"), ExePath);
                }
            }

            Step(w, 0.98, "Writing the version manifest (" + (Version == "" ? "unknown version" : "version " + Version) + ")...");
            File.WriteAllText(Path.Combine(Dir, "manifest.json"),
                "{\n  \"name\": \"Claude File\",\n  \"version\": \"" + Version + "\",\n  \"installedAt\": \"" + DateTime.Now.ToString("s") + "\",\n  \"installedBy\": \"ClaudeFileSetup\",\n  \"tutorial\": true" +
                (FullSystem ? ",\n  \"edition\": \"full-system\",\n  \"deepAccess\": true" : ",\n  \"edition\": \"normal\"") + "\n}\n");

            Step(w, 0.99, "Saving install details...");
            string cfg = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "ClaudeFile");
            Directory.CreateDirectory(cfg);
            File.WriteAllText(Path.Combine(cfg, "install.json"),
                "{\n  \"gui\": true,\n  \"installedTo\": \"" + Dir.Replace("\\", "\\\\") + "\",\n  \"installedAt\": \"" + DateTime.Now.ToString("s") + "\"\n}\n");

            Step(w, 1.0, "Finished.");
            w.Dispatcher.Invoke(new Action(delegate { w.DialogResult = true; }));
        }
        catch (Exception ex)
        {
            string msg = ex is WebException ? "Couldn't download Claude File. Check your internet connection and try again." : ex.Message;
            w.Dispatcher.Invoke(new Action(delegate
            {
                TextBlock st = (TextBlock)w.FindName("Status");
                st.Text = "Install failed: " + msg;
                st.Foreground = new SolidColorBrush(Color.FromRgb(0xE5, 0x48, 0x4D));
                ((Border)w.FindName("Fill")).Width = 0;
                ((Button)w.FindName(FullSystem ? "FullBtn" : "NormalBtn")).Content = "Try again";
                ((Button)w.FindName("CancelBtn")).Content = "Close";
                ((FrameworkElement)w.FindName("Buttons")).Visibility = Visibility.Visible;
            }));
        }
        finally
        {
            try { File.Delete(tmp); } catch { }
        }
    }

    // Full system: the logo turns into the deep-access start-up logo (yellow folder with an exclamation mark).
    static void ShowFullLogo(Window w, bool animate)
    {
        FrameworkElement normal = (FrameworkElement)w.FindName("NormalLogo"), deep = (FrameworkElement)w.FindName("DeepLogo");
        ScaleTransform logo = (ScaleTransform)w.FindName("LogoScale"), bang = (ScaleTransform)w.FindName("BangScale");
        ((Border)w.FindName("Fill")).Background = new SolidColorBrush(Color.FromRgb(0xFF, 0xCC, 0x00));
        if (!animate) { normal.Opacity = 0; deep.Opacity = 1; bang.ScaleX = bang.ScaleY = 1; return; }
        Duration d = new Duration(TimeSpan.FromMilliseconds(320));
        normal.BeginAnimation(UIElement.OpacityProperty, new System.Windows.Media.Animation.DoubleAnimation(0, d));
        deep.BeginAnimation(UIElement.OpacityProperty, new System.Windows.Media.Animation.DoubleAnimation(1, d));
        System.Windows.Media.Animation.DoubleAnimationUsingKeyFrames pop = new System.Windows.Media.Animation.DoubleAnimationUsingKeyFrames();
        pop.KeyFrames.Add(new System.Windows.Media.Animation.EasingDoubleKeyFrame(0.82, System.Windows.Media.Animation.KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(160))));
        pop.KeyFrames.Add(new System.Windows.Media.Animation.EasingDoubleKeyFrame(1.14, System.Windows.Media.Animation.KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(420))));
        pop.KeyFrames.Add(new System.Windows.Media.Animation.EasingDoubleKeyFrame(1.0, System.Windows.Media.Animation.KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(640))));
        logo.BeginAnimation(ScaleTransform.ScaleXProperty, pop);
        logo.BeginAnimation(ScaleTransform.ScaleYProperty, pop);
        System.Windows.Media.Animation.DoubleAnimation b = new System.Windows.Media.Animation.DoubleAnimation(0, 1, new Duration(TimeSpan.FromMilliseconds(380)));
        b.BeginTime = TimeSpan.FromMilliseconds(380);
        b.EasingFunction = new System.Windows.Media.Animation.BackEase { Amplitude = 0.8, EasingMode = System.Windows.Media.Animation.EasingMode.EaseOut };
        bang.BeginAnimation(ScaleTransform.ScaleXProperty, b);
        bang.BeginAnimation(ScaleTransform.ScaleYProperty, b);
    }

    static void Begin(Window w, bool full)
    {
        FullSystem = full;
        if (full)
        {
            Version = FullVersion;
            ShowVersion(w);
            ShowFullLogo(w, true);
        }
        else
        {
            // back to the normal logo (e.g. "Try again" after a failed Full system install)
            FrameworkElement normal = (FrameworkElement)w.FindName("NormalLogo"), deep = (FrameworkElement)w.FindName("DeepLogo");
            normal.BeginAnimation(UIElement.OpacityProperty, null); deep.BeginAnimation(UIElement.OpacityProperty, null);
            normal.Opacity = 1; deep.Opacity = 0;
            ((Border)w.FindName("Fill")).Background = (Brush)new BrushConverter().ConvertFromString(Themed("{accent}"));
        }
        TextBlock st = (TextBlock)w.FindName("Status");
        CheckBox desk = (CheckBox)w.FindName("DeskBox");
        st.ClearValue(TextBlock.ForegroundProperty);
        st.Foreground = (Brush)new BrushConverter().ConvertFromString(Themed("{sub}"));
        bool desktop = desk.IsChecked == true;
        desk.Visibility = Visibility.Collapsed;
        ((FrameworkElement)w.FindName("Buttons")).Visibility = Visibility.Collapsed;
        Thread t = new Thread(delegate () { if (FullSystem) Thread.Sleep(900); Install(w, desktop); }); // let the logo animation play
        t.IsBackground = true;
        t.Start();
    }

    // ------------------------------------------------------------ pictures (testing)
    static void Snap(Window w, string file)
    {
        w.UpdateLayout();
        w.Dispatcher.Invoke(new Action(delegate { }), System.Windows.Threading.DispatcherPriority.Render);
        RenderTargetBitmap bmp = new RenderTargetBitmap((int)w.ActualWidth, (int)w.ActualHeight, 96, 96, PixelFormats.Pbgra32);
        bmp.Render(w);
        PngBitmapEncoder enc = new PngBitmapEncoder();
        enc.Frames.Add(BitmapFrame.Create(bmp));
        using (FileStream f = File.Create(file)) enc.Save(f);
    }

    static Window OffScreen(Window w)
    {
        w.WindowStartupLocation = WindowStartupLocation.Manual;
        w.Left = -5000; w.Top = -5000; w.ShowActivated = false; w.ShowInTaskbar = false;
        w.Show();
        return w;
    }

    // ------------------------------------------------------------ start
    [STAThread]
    static int Main(string[] args)
    {
        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i].ToLowerInvariant();
            if (a == "/source" && i + 1 < args.Length) Source = args[++i];
            else if (a == "/fullsource" && i + 1 < args.Length) FullSource = args[++i];
            else if (a == "/dir" && i + 1 < args.Length) Dir = args[++i];
            else if (a == "/shot" && i + 1 < args.Length) Shot = args[++i];
            else if (a == "/noshortcuts") NoShortcuts = true;
            else if (a == "/auto") Auto = true;
            else if (a == "/fullsystem") FullSystem = true;
        }
        Application app = new Application();
        app.ShutdownMode = ShutdownMode.OnExplicitShutdown;

        if (Shot != null)
        {
            Window s = OffScreen(Build(SetupBody, "Claude File Setup"));
            ((TextBlock)s.FindName("Ver")).Text = "Version 1.3";
            Snap(s, Shot + "-1-start.png");
            FullSystem = true; Version = FullVersion; ShowVersion(s); ShowFullLogo(s, false);
            ((FrameworkElement)s.FindName("DeskBox")).Visibility = Visibility.Collapsed;
            ((FrameworkElement)s.FindName("Buttons")).Visibility = Visibility.Collapsed;
            s.UpdateLayout();
            ((Border)s.FindName("Fill")).Width = 0.47 * ((Border)s.FindName("Track")).ActualWidth;
            ((TextBlock)s.FindName("Status")).Text = "Downloading Claude File...  4.8 of 10.3 MB  (47%)";
            Snap(s, Shot + "-2-progress.png");
            s.Close();
            Window d = OffScreen(Build(DoneBody, "Claude File"));
            Snap(d, Shot + "-3-done.png");
            d.Close();
            return 0;
        }

        Window setup = Build(SetupBody, "Claude File Setup");
        ((Button)setup.FindName("NormalBtn")).Click += delegate { Begin(setup, false); };
        ((Button)setup.FindName("FullBtn")).Click += delegate { Begin(setup, true); };
        ((Button)setup.FindName("CancelBtn")).Click += delegate { setup.Close(); };
        setup.Loaded += delegate { Thread t = new Thread(delegate () { LookUpVersion(setup); }); t.IsBackground = true; t.Start(); };
        bool preselectFull = FullSystem;
        if (Auto) setup.Loaded += delegate { Begin(setup, preselectFull); };
        bool installed = setup.ShowDialog() == true;
        if (!installed) return 1;
        if (Auto) return 0;

        Window done = Build(DoneBody, "Claude File");
        if (Version != "") ((TextBlock)done.FindName("Thanks")).Text = "Thanks for installing Claude File " + Version + (FullSystem ? " (full system edition). Windows will ask for administrator permission when it starts." : ".");
        bool run = false;
        ((Button)done.FindName("OkBtn")).Click += delegate { run = ((CheckBox)done.FindName("RunBox")).IsChecked == true; done.Close(); };
        done.ShowDialog();
        if (run)
        {
            try { Process.Start(new ProcessStartInfo(ExePath) { WorkingDirectory = Dir }); } catch { }
        }
        return 0;
    }
}
