using System;
using System.Text;
using System.Windows.Forms;

namespace CloudMemoWidget;

/// <summary>
/// 위젯을 바탕화면 바로 위, 다른 모든 창 아래에 둔다.
/// "바탕화면 보기"(Win+D)는 바탕화면을 모든 보통 창 위로 올리므로, 그동안만 위젯을 맨 위로 올린다.
/// 바탕화면이 올라왔는지는 맨 아래에 숨겨 둔 표식 창보다 위에 있는지로 안다.
/// </summary>
internal sealed class DesktopLayer : IDisposable
{
    private const uint KeepPlace = Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE;

    private readonly Form _widget;
    private readonly MarkerWindow _marker = new();
    private readonly Timer _timer = new() { Interval = 500 };
    // 콜백이 수집되지 않게 필드로 들고 있는다.
    private readonly Native.WinEventProc _onForeground;
    private readonly IntPtr _hook;
    private bool _alwaysOnTop;
    private bool _raised; private int _n;

    public DesktopLayer(Form widget, bool alwaysOnTop)
    {
        _widget = widget;
        _alwaysOnTop = alwaysOnTop;
        _onForeground = (_, _, _, _, _, _, _) => Update();
        _hook = Native.SetWinEventHook(
            Native.EVENT_SYSTEM_FOREGROUND, Native.EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, _onForeground, 0, 0, 0);
        _timer.Tick += (_, _) => Update();
        _timer.Start();
        Apply();
    }

    public bool AlwaysOnTop
    {
        get => _alwaysOnTop;
        set
        {
            _alwaysOnTop = value;
            Apply();
        }
    }

    /// <summary>누르거나 활성화해도 다른 창 위로 올라오지 않게, 순서를 바꾸려는 시도를 맨 아래로 돌린다.</summary>
    public void Constrain(ref Native.WINDOWPOS position)
    {
        if (!_alwaysOnTop && !_raised && (position.flags & Native.SWP_NOZORDER) == 0)
            position.hwndInsertAfter = Native.HWND_BOTTOM;
    }

    private void Update()
    {
        var raised = IsDesktopRaised();
        // 바탕화면을 올리는 도중에 Windows 가 '항상 위'를 다시 풀기도 해서, 풀렸으면 또 올린다.
        var topmost = (Native.GetWindowLong(_widget.Handle, Native.GWL_EXSTYLE) & Native.WS_EX_TOPMOST) != 0;
        System.IO.File.AppendAllText(System.IO.Path.GetTempPath() + "widget-trace.log", $"{DateTime.Now:HH:mm:ss.fff} raised={raised} was={_raised} topmost={topmost}\n"); // TRACE
        if (raised) {
            _raised = true; _n++;
            void T(string n, IntPtr h, IntPtr after, uint f) {
                var ok = Native.SetWindowPos(h, after, 0, 0, 0, 0, f); var err = System.Runtime.InteropServices.Marshal.GetLastWin32Error();
                var up = false; Native.EnumWindows((w, _) => { if (w == _widget.Handle) { up = true; return false; } var c = new StringBuilder(32); Native.GetClassName(w, c, 32); return c.ToString() != "Progman"; }, IntPtr.Zero);
                System.IO.File.AppendAllText(System.IO.Path.GetTempPath() + "widget-trace.log", $"raised exp {_n} {n} ok={ok} err={err} ex={Native.GetWindowLong(_widget.Handle, -20):x} up={up} owner={Native.GetWindow(_widget.Handle, 4)}\n");
            }
            if (_n == 1) T("A-topmost", _widget.Handle, Native.HWND_TOPMOST, KeepPlace);
            if (_n == 2) T("B-top", _widget.Handle, IntPtr.Zero, KeepPlace);
            if (_n == 3) { T("C-marker", _marker.Handle, Native.HWND_TOPMOST, KeepPlace); T("C-noown", _widget.Handle, Native.HWND_TOPMOST, KeepPlace | 0x200); }
            if (_n == 4) T("D-activate", _widget.Handle, Native.HWND_TOPMOST, 3);
            if (_n == 5) T("E-nosendchanging", _widget.Handle, Native.HWND_TOPMOST, KeepPlace | 0x400);
            if (_n == 6) { T("F-not", _widget.Handle, Native.HWND_NOTOPMOST, KeepPlace); T("F-top", _widget.Handle, Native.HWND_TOPMOST, KeepPlace); }
            return;
        }
        if (raised == _raised && topmost == (raised || _alwaysOnTop)) return;
        _raised = raised;
        Apply();
    }

    private void Apply()
    {
        if (_alwaysOnTop || _raised)
        {
            Native.SetWindowPos(_widget.Handle, Native.HWND_TOPMOST, 0, 0, 0, 0, KeepPlace);
            return;
        }
        // Constrain 이 모든 순서를 맨 아래로 바꾸므로, '항상 위' 표시는 TopMost 해제로 먼저 지운다.
        _raised = true;
        Native.SetWindowPos(_widget.Handle, Native.HWND_NOTOPMOST, 0, 0, 0, 0, KeepPlace);
        _raised = false;
        Native.SetWindowPos(_widget.Handle, Native.HWND_BOTTOM, 0, 0, 0, 0, KeepPlace);
        Native.SetWindowPos(_marker.Handle, Native.HWND_BOTTOM, 0, 0, 0, 0, KeepPlace);
    }

    private bool IsDesktopRaised()
    {
        // 창을 위에서부터 훑어 바탕화면이 표식 창보다 먼저 나오는지 본다. 바탕화면은 Progman 이거나,
        // 배경 화면 설정에 따라 아이콘을 그리는 창(SHELLDLL_DefView)을 가진 WorkerW 다.
        var raised = false;
        Native.EnumWindows((hwnd, _) =>
        {
            if (hwnd == _marker.Handle) return false;
            var name = new StringBuilder(32);
            Native.GetClassName(hwnd, name, name.Capacity);
            raised = name.ToString() switch
            {
                "Progman" => true,
                "WorkerW" => Native.FindWindowEx(hwnd, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero,
                _ => false,
            };
            return !raised;
        }, IntPtr.Zero);
        return raised;
    }

    public void Dispose()
    {
        _timer.Dispose();
        Native.UnhookWinEvent(_hook);
        _marker.DestroyHandle();
    }

    private sealed class MarkerWindow : NativeWindow
    {
        public MarkerWindow() => CreateHandle(new CreateParams
        {
            Caption = "CloudMemoWidgetMarker",
            Style = unchecked((int)0x80000000), // WS_POPUP, 보이지 않음
            ExStyle = Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE,
        });
    }
}
