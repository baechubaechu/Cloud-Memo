using System;
using System.Drawing;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace CloudMemo;

/// <summary>메모 창.</summary>
internal sealed class MainForm : Form
{
    private readonly Settings _settings;
    private readonly MemoView _view;
    private bool _placed;
    private bool _startMinimized;

    public MainForm(Settings settings, Task<CoreWebView2Environment> environment, string path)
    {
        _settings = settings;
        Text = "Cloud Memo";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        AutoScaleMode = AutoScaleMode.None;
        StartPosition = FormStartPosition.Manual;
        BackColor = MemoView.Paper(settings.Dark);
        Font = SystemFonts.MessageBoxFont;
        _view = new MemoView(settings, path, isWidget: false);
        _view.ThemeChanged += ShowTheme;
        _view.LinkOpened += link => _ = OpenLink(link);
        _view.RemindersReceived += message => RemindersReceived?.Invoke(message);
        _view.WidgetAsked += message => WidgetAsked?.Invoke(message);
        Controls.Add(_view);
        Load += (_, _) =>
        {
            Place();
            _ = _view.Start(environment);
        };
        Activated += (_, _) => _view.FocusPage();
        ResizeEnd += (_, _) => Remember();
        SizeChanged += (_, _) => Remember();
    }

    public event Action<string>? RemindersReceived;

    public event Action<string>? WidgetAsked;

    /// <summary>위젯이 켜져 있는지 계정 창에 알린다.</summary>
    public void TellWidget(bool on) => _view.Tell(on ? "widget:on" : "widget:off");

    /// <summary>앞으로 가져온다.</summary>
    public void Reveal()
    {
        Show();
        if (WindowState == FormWindowState.Minimized)
            WindowState = _settings.Maximized ? FormWindowState.Maximized : FormWindowState.Normal;
        Activate();
        Native.SetForegroundWindow(Handle);
    }

    /// <summary>작업 표시줄에 내려 둔 채로 띄운다. 업데이트 전에 그랬을 때.</summary>
    public void ShowMinimized()
    {
        _startMinimized = true;
        Show();
    }

    /// <summary>메모 앱 주소(/memo?note=…, /memo?today=1)를 연다. 화면이 떠 있으면 새로 열지 않고 그 안에서 옮긴다.</summary>
    public async Task OpenLink(string path)
    {
        var at = path.IndexOf('?');
        var search = at < 0 ? "" : path.Substring(at);
        // 주소는 메모 화면이 준 것이지만, 글자를 그대로 스크립트에 넣지 않는다.
        if (!await _view.Ask($"open(decodeURIComponent(\"{Uri.EscapeDataString(search)}\"))")) _view.Load(path);
    }

    /// <summary>화면을 통째로 바꾼다. 초대를 열 때.</summary>
    public async Task OpenPage(string path)
    {
        await SaveNow();
        await Task.Delay(500);
        _view.Load(path);
    }

    public Task SaveNow() => _view.Ask("save()");

    /// <summary>녹음 중이거나 아직 저장되지 않은 글이 있다.</summary>
    public Task<bool> IsBusy() => _view.Ask("busy?.()");

    public void Reload() => _view.Reload();

    private void Place()
    {
        var scale = DeviceDpi / 96f;
        MinimumSize = new Size((int)(480 * scale), (int)(400 * scale));
        var area = Screen.PrimaryScreen.WorkingArea;
        var size = new Size(Math.Min((int)(1280 * scale), area.Width), Math.Min((int)(840 * scale), area.Height));
        Bounds = _settings.GetBounds("main")
            ?? new Rectangle(area.Left + (area.Width - size.Width) / 2, area.Top + (area.Height - size.Height) / 2, size.Width, size.Height);
        if (_settings.Maximized) WindowState = FormWindowState.Maximized;
        if (_startMinimized) WindowState = FormWindowState.Minimized;
        ShowTheme(_settings.Dark);
        _placed = true;
    }

    private void ShowTheme(bool dark)
    {
        BackColor = MemoView.Paper(dark);
        var mode = dark ? 1 : 0; // 제목 글자와 창 단추의 색
        Native.DwmSetWindowAttribute(Handle, 20, ref mode, sizeof(int));
        var caption = ColorTranslator.ToWin32(BackColor); // Windows 11: 제목 줄을 화면과 같은 색으로
        Native.DwmSetWindowAttribute(Handle, 35, ref caption, sizeof(int));
    }

    private void Remember()
    {
        if (!_placed || WindowState == FormWindowState.Minimized || !Visible) return;
        _settings.Maximized = WindowState == FormWindowState.Maximized;
        if (WindowState == FormWindowState.Normal && (MouseButtons & MouseButtons.Left) == 0) _settings.SetBounds("main", Bounds);
    }
}
