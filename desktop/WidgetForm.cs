using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace CloudMemo;

/// <summary>
/// 바탕화면 위젯. 메모 앱의 /widget 화면을 테두리 없는 창에 띄운다. 자리와 순서만 여기서 맡는다.
/// </summary>
internal sealed class WidgetForm : Form
{
    private const int Edge = 6; // 잡아서 크기를 바꾸는 가장자리 (96 DPI 기준)

    private readonly Settings _settings;
    private readonly MemoView _view;
    private readonly Task<CoreWebView2Environment> _environment;
    private DesktopLayer? _layer;

    public WidgetForm(Settings settings, Task<CoreWebView2Environment> environment)
    {
        _settings = settings;
        _environment = environment;
        Text = "Cloud Memo 위젯";
        FormBorderStyle = FormBorderStyle.None;
        MaximizeBox = false;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None;
        BackColor = MemoView.Paper(settings.WidgetDark);
        Font = SystemFonts.MessageBoxFont;
        _view = new MemoView(settings, "/widget", isWidget: true);
        _view.ThemeChanged += dark => BackColor = MemoView.Paper(dark);
        _view.LinkOpened += link => LinkOpened?.Invoke(link);
        _view.RemindersReceived += message => RemindersReceived?.Invoke(message);
        _view.TransparencyReceived += OnTransparencyMessage;
        _view.MenuRequested += () => MenuRequested?.Invoke();
        Controls.Add(_view);
        SetTransparency(settings.Transparency);
        ResizeEnd += (_, _) => _settings.SetBounds("widget", Bounds);
    }

    public event Action<string>? LinkOpened;

    public event Action<string>? RemindersReceived;

    public event Action? MenuRequested;

    private int Scaled(int value) => value * DeviceDpi / 96;

    protected override bool ShowWithoutActivation => true;

    protected override CreateParams CreateParams
    {
        get
        {
            var parameters = base.CreateParams;
            parameters.ExStyle |= Native.WS_EX_TOOLWINDOW; // Alt+Tab 에 나오지 않는다
            return parameters;
        }
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        MinimumSize = new Size(Scaled(260), Scaled(360));
        Padding = new Padding(Scaled(Edge));
        Bounds = _settings.GetBounds("widget") ?? DefaultBounds();
        var round = 2; // Windows 11 의 둥근 모서리. Windows 10 에서는 무시된다.
        Native.DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int));
        _layer = new DesktopLayer(this, _settings.AlwaysOnTop);
        _ = _view.Start(_environment);
    }

    public void SetAlwaysOnTop(bool value)
    {
        if (_layer is not null) _layer.AlwaysOnTop = value;
    }

    /// <summary>글자까지 창 전체가 함께 비친다.</summary>
    public void SetTransparency(int percent)
    {
        Opacity = 1 - percent / 100.0;
        _view.Tell($"transparency:{percent}");
    }

    /// <summary>
    /// 화면의 막대: "transparency?" 는 지금 값을 묻는 것, "transparency:30" 은 끄는 중, "transparency:30:save" 는 놓은 것.
    /// 끄는 중에는 화면에 되돌려 말하지 않는다. 늦게 닿은 옛 값이 막대를 되돌려 놓는다.
    /// </summary>
    private void OnTransparencyMessage(string message)
    {
        if (message == "transparency?")
        {
            _view.Tell($"transparency:{_settings.Transparency}");
            return;
        }
        var parts = message.Split(':');
        if (parts.Length < 2 || !int.TryParse(parts[1], out var percent)) return;
        percent = Math.Max(0, Math.Min(Settings.MaxTransparency, percent));
        Opacity = 1 - percent / 100.0;
        if (parts.Length == 3 && parts[2] == "save") _settings.Transparency = percent;
    }

    public void ResetPlace()
    {
        Bounds = DefaultBounds();
        _settings.SetBounds("widget", Bounds);
    }

    public void Reload() => _view.Reload();

    private Rectangle DefaultBounds()
    {
        var area = Screen.PrimaryScreen.WorkingArea;
        var size = new Size(Scaled(320), Math.Min(Scaled(600), area.Height));
        var margin = Scaled(24);
        return new Rectangle(area.Right - size.Width - margin, area.Top + margin, size.Width, size.Height);
    }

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

    protected override void Dispose(bool disposing)
    {
        if (disposing) _layer?.Dispose();
        base.Dispose(disposing);
    }
}
