using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace CloudMemoWidget;

/// <summary>
/// 메모 앱의 /widget 화면을 띄우는 테두리 없는 창. 내용은 전부 웹 화면이 그리고, 이 창은 자리와
/// 순서만 맡는다. 다른 주소는 여기서 열지 않고 기본 브라우저로 넘긴다.
/// </summary>
internal sealed class WidgetForm : Form
{
    private const int Edge = 6; // 잡아서 크기를 바꾸는 가장자리 (96 DPI 기준)
    private static readonly Color Paper = Color.FromArgb(0xfb, 0xfa, 0xf8);

    private readonly Settings _settings;
    private readonly WebView2 _web = new() { Dock = DockStyle.Fill, DefaultBackgroundColor = Paper, Visible = false };
    private readonly Label _status = new()
    {
        Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, Text = "메모 앱에 연결하는 중…",
    };
    private readonly Timer _retry = new() { Interval = 10_000 };
    private readonly NotifyIcon _tray = new();
    private DesktopLayer? _layer;

    public WidgetForm(Settings settings)
    {
        _settings = settings;
        Text = "Cloud Memo 위젯";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        FormBorderStyle = FormBorderStyle.None;
        MaximizeBox = false;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None;
        BackColor = Paper;
        Font = SystemFonts.MessageBoxFont;
        Controls.Add(_web);
        Controls.Add(_status);
        _retry.Tick += (_, _) => Navigate();
        ResizeEnd += (_, _) => _settings.Bounds = Bounds;
        BuildTray();
    }

    private Uri WidgetUri => new(_settings.Address!, "/widget");
    private int Scaled(int value) => value * DeviceDpi / 96;

    protected override CreateParams CreateParams
    {
        get
        {
            var parameters = base.CreateParams;
            parameters.ExStyle |= Native.WS_EX_TOOLWINDOW; // Alt+Tab 에 나오지 않는다
            return parameters;
        }
    }

    protected override async void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        MinimumSize = new Size(Scaled(260), Scaled(360));
        Padding = new Padding(Scaled(Edge));
        var saved = _settings.Bounds;
        Bounds = saved is { } bounds && IsReachable(bounds) ? bounds : DefaultBounds();
        var round = 2; // Windows 11 의 둥근 모서리. Windows 10 에서는 무시된다.
        Native.DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int));
        _layer = new DesktopLayer(this, _settings.AlwaysOnTop);
        await StartWebView();
    }

    // ---------- 화면 ----------

    private async Task StartWebView()
    {
        try
        {
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(_settings.Folder, "WebView2"));
            await _web.EnsureCoreWebView2Async(environment);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            ShowStatus("WebView2 런타임이 필요합니다.\nMicrosoft 사이트에서 설치한 뒤 위젯을 다시 켜 주세요.");
            OpenOutside("https://developer.microsoft.com/microsoft-edge/webview2/");
            return;
        }
        catch (Exception error) when (error is COMException or IOException or UnauthorizedAccessException)
        {
            ShowStatus($"화면을 띄우지 못했습니다.\n{error.Message}");
            return;
        }

        var core = _web.CoreWebView2;
        core.Settings.IsNonClientRegionSupportEnabled = true; // 화면의 제목 줄을 끌어 창을 옮긴다
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
        core.NewWindowRequested += (_, args) =>
        {
            args.Handled = true;
            OpenOutside(args.Uri);
        };
        core.NavigationStarting += (_, args) =>
        {
            if (IsMemoAddress(args.Uri)) return;
            args.Cancel = true;
            OpenOutside(args.Uri);
        };
        core.PermissionRequested += (_, args) => args.State = CoreWebView2PermissionState.Deny;
        core.NavigationCompleted += (_, args) =>
        {
            // 다른 주소로 가려다 막은 것은 실패가 아니다.
            if (args.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
            _retry.Enabled = !args.IsSuccess;
            if (args.IsSuccess)
            {
                _web.Visible = true;
                _status.Visible = false;
            }
            else ShowStatus("메모 앱에 연결하지 못했습니다.\n잠시 뒤 다시 시도합니다.");
        };
        core.ProcessFailed += (_, args) =>
        {
            if (args.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) Application.Restart();
            else if (args.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) Navigate();
        };
        Navigate();
    }

    private void Navigate() => _web.CoreWebView2?.Navigate(WidgetUri.AbsoluteUri);

    private void ShowStatus(string text)
    {
        _status.Text = text;
        _status.Visible = true;
        _web.Visible = false;
    }

    private bool IsMemoAddress(string raw) =>
        Uri.TryCreate(raw, UriKind.Absolute, out var uri)
        && Uri.Compare(uri, _settings.Address, UriComponents.SchemeAndServer, UriFormat.Unescaped, StringComparison.OrdinalIgnoreCase) == 0;

    private static void OpenOutside(string raw)
    {
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var uri)) return;
        if (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp) return;
        Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true })?.Dispose();
    }

    // ---------- 자리와 순서 ----------

    private Rectangle DefaultBounds()
    {
        var area = Screen.PrimaryScreen.WorkingArea;
        var size = new Size(Scaled(320), Math.Min(Scaled(600), area.Height));
        var margin = Scaled(24);
        return new Rectangle(area.Right - size.Width - margin, area.Top + margin, size.Width, size.Height);
    }

    /// <summary>모니터를 뺐을 때 화면 밖에 남지 않게, 제목 줄이 보이는 자리인지 본다.</summary>
    private static bool IsReachable(Rectangle bounds) =>
        Screen.AllScreens.Any(screen =>
        {
            var seen = Rectangle.Intersect(screen.WorkingArea, new Rectangle(bounds.X, bounds.Y, bounds.Width, 40));
            return seen.Width >= 80 && seen.Height >= 20;
        });

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == Native.WM_WINDOWPOSCHANGING && _layer is not null)
        {
            var position = Marshal.PtrToStructure<Native.WINDOWPOS>(m.LParam);
            _layer.Constrain(ref position);
            Marshal.StructureToPtr(position, m.LParam, false);
        }
        base.WndProc(ref m);
        if (m.Msg == Native.WM_NCHITTEST) m.Result = (IntPtr)HitTest(PointToClient(Cursor.Position));
    }

    private int HitTest(Point at)
    {
        var edge = Scaled(Edge);
        var column = at.X < edge ? 0 : at.X >= ClientSize.Width - edge ? 2 : 1;
        var row = at.Y < edge ? 0 : at.Y >= ClientSize.Height - edge ? 2 : 1;
        // HTTOPLEFT 13, HTTOP 12, HTTOPRIGHT 14 / HTLEFT 10, HTCAPTION 2, HTRIGHT 11 / HTBOTTOMLEFT 16, HTBOTTOM 15, HTBOTTOMRIGHT 17
        return new[] { 13, 12, 14, 10, 2, 11, 16, 15, 17 }[row * 3 + column];
    }

    // ---------- 알림 영역 메뉴 ----------

    private void BuildTray()
    {
        var onTop = new ToolStripMenuItem("다른 창 위에 두기") { Checked = _settings.AlwaysOnTop, CheckOnClick = true };
        onTop.CheckedChanged += (_, _) =>
        {
            _settings.AlwaysOnTop = onTop.Checked;
            if (_layer is not null) _layer.AlwaysOnTop = onTop.Checked;
        };
        var startup = new ToolStripMenuItem("Windows 시작할 때 켜기") { CheckOnClick = true };
        startup.Click += (_, _) => Settings.StartWithWindows = startup.Checked;
        var visible = new ToolStripMenuItem("위젯 숨기기", null, (_, _) => ToggleVisible());

        var menu = new ContextMenuStrip();
        menu.Items.Add("메모 앱 열기", null, (_, _) => OpenOutside(new Uri(_settings.Address!, "/memo").AbsoluteUri));
        menu.Items.Add(visible);
        menu.Items.Add("새로고침", null, (_, _) => Navigate());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(onTop);
        menu.Items.Add(startup);
        menu.Items.Add("처음 자리로 옮기기", null, (_, _) =>
        {
            Bounds = DefaultBounds();
            _settings.Bounds = Bounds;
        });
        menu.Items.Add("메모 앱 주소 바꾸기…", null, (_, _) => ChangeAddress());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("위젯 끝내기", null, (_, _) => Close());
        menu.Opening += (_, _) =>
        {
            startup.Checked = Settings.StartWithWindows;
            visible.Text = Visible ? "위젯 숨기기" : "위젯 보이기";
        };

        _tray.Icon = Icon;
        _tray.Text = "Cloud Memo 위젯";
        _tray.ContextMenuStrip = menu;
        _tray.DoubleClick += (_, _) => ToggleVisible();
        _tray.Visible = true;
    }

    private void ToggleVisible() => Visible = !Visible;

    private void ChangeAddress()
    {
        using var dialog = new AddressDialog(_settings.Address!.AbsoluteUri);
        if (dialog.ShowDialog() != DialogResult.OK) return;
        _settings.Address = dialog.Address!;
        Navigate();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _tray.Visible = false;
            _tray.Dispose();
            _retry.Dispose();
            _layer?.Dispose();
        }
        base.Dispose(disposing);
    }
}
