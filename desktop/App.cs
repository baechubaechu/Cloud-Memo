using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace CloudMemo;

/// <summary>
/// 메모 창과 위젯을 함께 띄우는 프로그램 하나. 둘은 같은 프로필을 써서 한 번만 로그인한다.
/// 위젯을 켜 두었으면 메모 창을 닫아도 알림 영역에 남고, 위젯을 껐으면 메모 창과 함께 끝난다.
/// </summary>
internal sealed class App : ApplicationContext
{
    private readonly Settings _settings;
    private readonly Task<CoreWebView2Environment> _environment;
    private readonly NotifyIcon _tray = new();
    private readonly Control _ui = new(); // 다른 스레드에서 온 신호를 화면 스레드로 옮긴다
    private MainForm? _main;
    private WidgetForm? _widget;
    private readonly Reminders _reminders;
    private string _balloonLink = "/memo"; // 떠 있는 알림을 누르면 열 주소
    private readonly Updater _updater;
    private readonly System.Windows.Forms.Timer _updateTimer = new() { Interval = 15_000 };
    private DateTime _nextCheck = DateTime.UtcNow.AddSeconds(20);
    private string? _update; // 받아 둔 새 버전
    private bool _updating;
    private bool _quitting;

    public App(Settings settings, bool background, bool minimized, bool updated, WaitHandle showSignal, WaitHandle quitSignal)
    {
        _settings = settings;
        var loader = Path.Combine(settings.Folder, "bin");
        Embedded.Extract("WebView2Loader.dll", Path.Combine(loader, "WebView2Loader.dll"));
        CoreWebView2Environment.SetLoaderDllFolderPath(loader);
        _environment = CoreWebView2Environment.CreateAsync(null, Path.Combine(settings.Folder, "WebView2"));

        _ = _ui.Handle;
        Listen(showSignal, () => ShowMain(StartNote.TakeInvite() ?? "/memo"));
        Listen(quitSignal, () => _ = Quit());
        BuildTray();
        _reminders = new Reminders(settings, Say);
        if (settings.ShowWidget) ShowWidget();
        if (StartNote.TakeInvite() is { } invite) ShowMain(invite);
        else if (minimized)
        {
            CreateMain("/memo");
            _main!.ShowMinimized();
        }
        else if (!background || !settings.ShowWidget) ShowMain("/memo");

        _updater = new Updater(settings);
        _updateTimer.Tick += (_, _) => _ = Update(asked: false);
        _updateTimer.Start();
        if (updated) Say($"새 버전으로 업데이트했습니다 ({Updater.Current}).");
    }

    /// <summary>
    /// 새 버전을 받아 두었다가 쓰지 않을 때 바꾼다: 메모 창이 닫혔거나 내려가 있거나, 10분 동안 컴퓨터를 쓰지 않았을 때.
    /// 메뉴에서 직접 고르면(asked) 바로 바꾼다.
    /// </summary>
    private async Task Update(bool asked)
    {
        if (_updating || _quitting) return;
        _updating = true;
        try
        {
            if (asked || (_update is null && DateTime.UtcNow >= _nextCheck))
            {
                _nextCheck = DateTime.UtcNow.AddHours(1);
                _update = await _updater.Download();
                if (asked && _update is null) Say($"최신 버전입니다 ({Updater.Current}).");
            }
            if (_update is null) return;
            var version = Installer.VersionOf(_update).ToString();
            if (!asked && (version == _settings.UpdateTried || !IsAway())) return;
            if (_main is not null)
            {
                await _main.SaveNow();
                await Task.Delay(1500);
                if (await _main.IsBusy())
                {
                    if (asked) Say("녹음 중이거나 저장하지 못한 글이 있어 나중에 업데이트합니다.");
                    return;
                }
                if (!asked && !IsAway()) return; // 그 사이에 돌아왔다
            }
            _settings.UpdateTried = version;
            Updater.Install(_update, _main is not { Visible: true } ? "--background"
                : _main.WindowState == FormWindowState.Minimized ? "--minimized" : "");
            _update = null;
        }
        catch (Exception error)
        {
            // 연결이 없거나 파일을 못 쓰는 것. 앱은 그대로 쓰고 다음에 다시 본다.
            if (asked) Say($"업데이트하지 못했습니다. {error.Message}");
        }
        finally
        {
            _updating = false;
        }
    }

    private bool IsAway() => _main is not { Visible: true } || _main.WindowState == FormWindowState.Minimized
        || Native.IdleTime() > TimeSpan.FromMinutes(10);

    private void Say(string text) => Say("Cloud Memo", text, "/memo");

    private void Say(string title, string text, string link)
    {
        _balloonLink = link;
        _tray.ShowBalloonTip(5000, title, text, ToolTipIcon.None);
    }

    private void Listen(WaitHandle signal, Action action) => ThreadPool.RegisterWaitForSingleObject(
        signal, (_, _) => _ui.BeginInvoke(action), null, Timeout.Infinite, executeOnlyOnce: false);

    private void ShowMain(string path)
    {
        if (_quitting) return;
        if (_main is null)
        {
            CreateMain(path);
            _main!.Reveal();
            return;
        }
        _main.Reveal();
        if (path.StartsWith("/login?")) _ = _main.OpenPage(path);
        else if (path != "/memo") _ = _main.OpenLink(path);
    }

    private void CreateMain(string path)
    {
        _main = new MainForm(_settings, _environment, path);
        _main.FormClosing += OnMainClosing;
        _main.RemindersReceived += _reminders.Receive;
        // 화면의 말을 받는 도중에는 WebView2 를 새로 만들지 못하므로, 끝난 뒤에 한다.
        _main.WidgetAsked += message => _ui.BeginInvoke(new Action(() => OnWidgetAsked(message)));
    }

    /// <summary>계정 창의 위젯 칸 (web 의 WidgetToggle.tsx).</summary>
    private void OnWidgetAsked(string message)
    {
        if (_quitting) return;
        if (message == "widget?")
        {
            _main?.TellWidget(_settings.ShowWidget);
            return;
        }
        var on = message == "widget:on";
        var wasOff = _widget is null;
        SetWidget(on);
        // 위젯은 다른 창 아래에 떠서, 메모 창이 가리고 있으면 켜진 줄 모른다.
        if (on && wasOff && !_settings.AlwaysOnTop) Say("바탕화면에 위젯을 켰습니다. 창에 가려 있으면 Win+D 를 누르세요.");
    }

    private void OnMainClosing(object sender, FormClosingEventArgs args)
    {
        if (_quitting || args.CloseReason is CloseReason.WindowsShutDown or CloseReason.ApplicationExitCall) return;
        args.Cancel = true;
        // 닫으라는 메시지를 처리하는 도중에는 WebView2 를 부르지 못할 수 있어, 끝난 뒤에 한다.
        _ui.BeginInvoke(new Action(() =>
        {
            if (!_settings.ShowWidget)
            {
                _ = Quit();
                return;
            }
            _ = _main!.SaveNow();
            _main.Hide();
        }));
    }

    private void ShowWidget()
    {
        _widget = new WidgetForm(_settings, _environment);
        _widget.LinkOpened += ShowMain;
        _widget.RemindersReceived += _reminders.Receive;
        _widget.MenuRequested += ShowMenuAtCursor;
        _widget.Show();
    }

    private void SetWidget(bool on)
    {
        _settings.ShowWidget = on;
        _main?.TellWidget(on);
        if (on && _widget is null) ShowWidget();
        if (on) return;
        _widget?.Dispose();
        _widget = null;
        // 창도 위젯도 없으면 켜져 있다는 것을 알기 어렵다.
        if (_main is not { Visible: true }) ShowMain("/memo");
    }

    private async Task Quit()
    {
        if (_quitting) return;
        _quitting = true;
        _tray.Visible = false;
        _widget?.Hide();
        if (_main is not null)
        {
            _main.Hide();
            // 방금 쓴 글이 서버에 닿을 시간을 준다.
            await _main.SaveNow();
            await Task.Delay(1500);
        }
        ExitThread();
    }

    private void BuildTray()
    {
        var widget = new ToolStripMenuItem("바탕화면 위젯") { CheckOnClick = true };
        widget.Click += (_, _) => SetWidget(widget.Checked);
        var onTop = new ToolStripMenuItem("위젯을 다른 창 위에 두기") { CheckOnClick = true };
        onTop.Click += (_, _) =>
        {
            _settings.AlwaysOnTop = onTop.Checked;
            _widget?.SetAlwaysOnTop(onTop.Checked);
        };
        var place = new ToolStripMenuItem("위젯을 처음 자리로 옮기기", null, (_, _) => _widget?.ResetPlace());
        var transparency = new TransparencyItem();
        // 끄는 동안 바로 보여 주고, 메뉴를 닫을 때 기억한다.
        transparency.Changed += value => _widget?.SetTransparency(value);
        var startup = new ToolStripMenuItem("Windows 시작할 때 켜기") { CheckOnClick = true };
        startup.Click += (_, _) => Settings.StartWithWindows = startup.Checked;
        var open = new ToolStripMenuItem("Cloud Memo 열기", null, (_, _) => ShowMain("/memo"));
        open.Font = new Font(open.Font, FontStyle.Bold);

        var menu = new ContextMenuStrip();
        menu.Items.Add(open);
        menu.Items.Add("오늘 노트 열기", null, (_, _) => ShowMain("/memo?today=1"));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(widget);
        menu.Items.Add(onTop);
        menu.Items.Add(place);
        menu.Items.Add(transparency);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(startup);
        menu.Items.Add("새로고침", null, async (_, _) =>
        {
            _widget?.Reload();
            if (_main is null) return;
            await _main.SaveNow();
            await Task.Delay(1000);
            _main.Reload();
        });
        menu.Items.Add("메모 앱 주소 바꾸기…", null, (_, _) => ChangeAddress());
        menu.Items.Add("업데이트 확인", null, (_, _) => _ = Update(asked: true));
        menu.Items.Add("끝내기", null, (_, _) => _ = Quit());
        menu.Opening += (_, _) =>
        {
            widget.Checked = _settings.ShowWidget;
            onTop.Checked = _settings.AlwaysOnTop;
            onTop.Enabled = place.Enabled = transparency.Enabled = _settings.ShowWidget;
            transparency.Value = _settings.Transparency;
            startup.Checked = Settings.StartWithWindows;
        };

        menu.Closed += (_, _) => _settings.Transparency = transparency.Value;

        _tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        _tray.Text = "Cloud Memo";
        _tray.ContextMenuStrip = menu;
        _tray.MouseClick += (_, args) =>
        {
            if (args.Button == MouseButtons.Left) ShowMain("/memo");
        };
        _tray.BalloonTipClicked += (_, _) => ShowMain(_balloonLink);
        _tray.Visible = true;
    }

    /// <summary>
    /// 위젯에서 부른 메뉴도 알림 영역 아이콘의 것과 같은 길로 띄운다. ContextMenuStrip.Show 로 띄우면
    /// 다른 프로세스가 그리는 WebView2 를 눌렀을 때 닫히지 않는다.
    /// </summary>
    private void ShowMenuAtCursor() => typeof(NotifyIcon)
        .GetMethod("ShowContextMenu", BindingFlags.Instance | BindingFlags.NonPublic)!.Invoke(_tray, null);

    private void ChangeAddress()
    {
        using var dialog = new AddressDialog(_settings.Address!.AbsoluteUri);
        if (dialog.ShowDialog() != DialogResult.OK) return;
        _settings.Address = dialog.Address!;
        _widget?.Reload();
        _main?.Reload();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _updateTimer.Dispose();
            _reminders.Dispose();
            _tray.Dispose();
            _widget?.Dispose();
            _main?.Dispose();
            _ui.Dispose();
        }
        base.Dispose(disposing);
    }
}
