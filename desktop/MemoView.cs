using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace CloudMemo;

/// <summary>
/// 메모 앱의 한 화면을 띄우는 칸. 메모 창과 위젯이 같이 쓴다. 메모 앱이 아닌 주소는 기본 브라우저로 넘기고,
/// 새 창으로 열려는 메모 앱 주소는 LinkOpened 로 알린다. 연결이 안 되면 스스로 다시 시도한다.
/// </summary>
internal sealed class MemoView : Panel
{
    /// <summary>화면의 바탕색 (web 의 globals.css 에 있는 --paper).</summary>
    public static Color Paper(bool dark) => dark ? Color.FromArgb(0x1b, 0x1c, 0x1f) : Color.FromArgb(0xfb, 0xfa, 0xf8);

    private readonly Settings _settings;
    private readonly bool _isWidget;
    private readonly PageView _web = new() { Dock = DockStyle.Fill, Visible = false };
    private readonly Label _status = new()
    {
        Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, Text = "메모 앱에 연결하는 중…",
    };
    private readonly Timer _retry = new() { Interval = 10_000 };
    private string _path;

    public MemoView(Settings settings, string path, bool isWidget)
    {
        _settings = settings;
        _path = path;
        _isWidget = isWidget;
        Dock = DockStyle.Fill;
        ShowTheme(isWidget ? settings.WidgetDark : settings.Dark);
        Controls.Add(_web);
        Controls.Add(_status);
        _retry.Tick += (_, _) => Load(_path);
    }

    /// <summary>화면이 새 창으로 열려고 한 메모 앱 주소 (경로와 뒷부분).</summary>
    public event Action<string>? LinkOpened;

    /// <summary>화면이 밝거나 어둡게 바뀌었다 (web 의 theme.ts).</summary>
    public event Action<bool>? ThemeChanged;

    /// <summary>알릴 할 일의 목록이 왔다 (Reminders.cs).</summary>
    public event Action<string>? RemindersReceived;

    /// <summary>위젯 화면의 투명도 막대에서 온 말 (WidgetForm.cs).</summary>
    public event Action<string>? TransparencyReceived;

    /// <summary>계정 창의 위젯 칸에서 온 말: widget? · widget:on · widget:off (App.cs).</summary>
    public event Action<string>? WidgetAsked;

    /// <summary>위젯을 오른쪽 단추로 눌렀다.</summary>
    public event Action? MenuRequested;

    public async Task Start(Task<CoreWebView2Environment> environment)
    {
        try
        {
            await _web.EnsureCoreWebView2Async(await environment);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            ShowStatus("WebView2 런타임이 필요합니다.\nMicrosoft 사이트에서 설치한 뒤 다시 켜 주세요.");
            if (!_isWidget) OpenOutside("https://developer.microsoft.com/microsoft-edge/webview2/");
            return;
        }
        catch (Exception error) when (error is COMException or IOException or UnauthorizedAccessException)
        {
            ShowStatus($"화면을 띄우지 못했습니다.\n{error.Message}");
            return;
        }
        if (IsDisposed) return;

        var core = _web.CoreWebView2;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        if (_isWidget)
        {
            core.Settings.IsNonClientRegionSupportEnabled = true; // 화면의 날짜 줄을 끌어 창을 옮긴다
            core.ContextMenuRequested += (_, args) =>
            {
                args.Handled = true;
                BeginInvoke(new Action(() => MenuRequested?.Invoke()));
            };
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
        }
        core.NewWindowRequested += (_, args) =>
        {
            args.Handled = true;
            if (IsMemoAddress(args.Uri)) LinkOpened?.Invoke(new Uri(args.Uri).PathAndQuery);
            else OpenOutside(args.Uri);
        };
        core.NavigationStarting += (_, args) =>
        {
            if (IsMemoAddress(args.Uri)) return;
            args.Cancel = true;
            OpenOutside(args.Uri); // 구글 연결도 여기로 온다. 구글은 앱 안의 화면에서 로그인하는 것을 막는다.
        };
        core.PermissionRequested += (_, args) =>
        {
            // 녹음과 템플릿의 클립보드 읽기. 그 밖의 권한은 쓰지 않는다.
            var used = !_isWidget && IsMemoAddress(args.Uri)
                && args.PermissionKind is CoreWebView2PermissionKind.Microphone or CoreWebView2PermissionKind.ClipboardRead;
            args.State = used ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
        };
        core.WebMessageReceived += (_, args) =>
        {
            if (!IsMemoAddress(args.Source)) return;
            string message;
            try { message = args.TryGetWebMessageAsString(); }
            catch (ArgumentException) { return; } // 글자가 아닌 것
            if (message.StartsWith(Reminders.Prefix, StringComparison.Ordinal)) RemindersReceived?.Invoke(message);
            if (_isWidget && message.StartsWith("transparency", StringComparison.Ordinal)) TransparencyReceived?.Invoke(message);
            if (!_isWidget && message is ("widget?" or "widget:on" or "widget:off")) WidgetAsked?.Invoke(message);
            if (message is not ("theme:dark" or "theme:light")) return;
            var dark = message == "theme:dark";
            if (_isWidget) _settings.WidgetDark = dark;
            else _settings.Dark = dark;
            ShowTheme(dark);
            ThemeChanged?.Invoke(dark);
        };
        core.NavigationCompleted += (_, args) =>
        {
            // 다른 주소로 가려다 막은 것은 실패가 아니다.
            if (args.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
            _retry.Enabled = !args.IsSuccess;
            if (!args.IsSuccess)
            {
                ShowStatus("메모 앱에 연결하지 못했습니다.\n잠시 뒤 다시 시도합니다.");
                return;
            }
            // 초대는 열릴 때까지 다시 시도하되, 한 번 열렸으면 새로고침할 때 또 열지 않는다.
            if (_path.StartsWith("/login?")) _path = "/memo";
            _web.Visible = true;
            _status.Visible = false;
            if (!_isWidget && Form.ActiveForm == FindForm()) _web.Focus();
        };
        core.ProcessFailed += (_, args) =>
        {
            if (args.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) Application.Restart();
            else if (args.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) Load(_path);
        };
        Load(_path);
    }

    /// <summary>주소를 새로 연다. 아직 준비되지 않았으면 준비된 뒤 그 주소로 시작한다.</summary>
    public void Load(string path)
    {
        _path = path;
        _web.CoreWebView2?.Navigate(new Uri(_settings.Address!, path).AbsoluteUri);
        // 한 번 연 노트 주소를 다시 시도하거나 새로고침할 때 또 열지는 않는다.
        if (_web.CoreWebView2 is not null && path.StartsWith("/memo?")) _path = "/memo";
    }

    public void Reload() => Load(_path);

    /// <summary>
    /// 떠 있는 메모 화면에 부탁한다 (web 의 useAppHost.ts). 쓰던 글을 두고 화면을 새로 열지 않으려는 것.
    /// 화면이 아직 없거나 로그인 화면이면 false.
    /// </summary>
    public async Task<bool> Ask(string call)
    {
        if (_web.CoreWebView2 is null) return false;
        return await _web.CoreWebView2.ExecuteScriptAsync($"window.cloudMemoHost?.{call} === true") == "true";
    }

    /// <summary>화면에 한마디 보낸다. 화면이 아직 없으면 아무 일도 없다.</summary>
    public void Tell(string message) => _web.CoreWebView2?.PostWebMessageAsString(message);

    public void FocusPage() => _web.Focus();

    private void ShowTheme(bool dark)
    {
        BackColor = Paper(dark);
        _web.DefaultBackgroundColor = Paper(dark);
        _status.ForeColor = dark ? Color.Gainsboro : SystemColors.ControlText;
    }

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

    protected override void Dispose(bool disposing)
    {
        if (disposing) _retry.Dispose();
        base.Dispose(disposing);
    }
}

/// <summary>
/// 창이 앞으로 나오는 처리가 다 끝난 뒤에 화면으로 포커스를 넘긴다. WebView2 는 그 도중에 넘기는데, 메모 창과 위젯처럼
/// 한 프로그램의 두 화면을 오가면 입력기가 화면과 끊겨 한글 상태에서도 영어가 써진다 (WebView2Feedback #5799).
/// </summary>
internal sealed class PageView : WebView2
{
    protected override void OnGotFocus(EventArgs e) => BeginInvoke(new Action(() =>
    {
        // 화면을 직접 누른 것이면 포커스는 이미 그 안에 있다.
        if (!IsDisposed && Native.GetFocus() == Handle) base.OnGotFocus(e);
    }));
}
