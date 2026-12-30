using System;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Threading;
using System.Windows.Forms;

namespace CloudMemo;

internal static class Program
{
    public const string MutexName = @"Local\CloudMemo";
    public const string QuitName = @"Local\CloudMemo.Quit";
    private const string ShowName = @"Local\CloudMemo.Show";

    /// <param name="args">--background: 메모 창 없이 위젯만 (자동 실행). --minimized: 메모 창을 내려 둔 채로.
    /// --update: 스스로 받은 새 버전이 자기를 설치한다. --updated: 그 뒤에 켜졌다. --uninstall [--quiet]: 지우기.</param>
    [STAThread]
    private static void Main(string[] args)
    {
        Embedded.ResolveAssemblies();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if (args.Contains("--uninstall")) Installer.Uninstall(args.Contains("--quiet"));
        else if (!Installer.IsInstalledCopy)
        {
            if (args.Contains("--update")) Installer.Update(string.Join(" ", args.Where(arg => arg is "--background" or "--minimized")));
            else Installer.InstallOrOpen();
        }
        else Run(args.Contains("--background"), args.Contains("--minimized"), args.Contains("--updated"));
    }

    public static bool TryEnter(Mutex mutex, int milliseconds)
    {
        try
        {
            return mutex.WaitOne(milliseconds);
        }
        catch (AbandonedMutexException)
        {
            return true; // 앞의 것이 강제로 꺼졌다
        }
    }

    // WebView2 형식을 쓰는 코드가 ResolveAssemblies 보다 먼저 준비되지 않게 따로 둔다.
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void Run(bool background, bool minimized, bool updated)
    {
        using var single = new Mutex(false, MutexName);
        using var show = new EventWaitHandle(false, EventResetMode.AutoReset, ShowName);
        using var quit = new EventWaitHandle(false, EventResetMode.AutoReset, QuitName);
        if (!TryEnter(single, 0))
        {
            // 이미 켜져 있으면 그 창을 앞으로 부른다. 꺼지는 중이면(다시 시작) 기다렸다 이어 켠다.
            Native.AllowSetForegroundWindow(-1);
            if (!background && !minimized) show.Set();
            if (!TryEnter(single, 3000)) return;
            show.Reset();
        }
        var settings = new Settings(Settings.DefaultFolder);
        if (settings.Address is null)
        {
            if ((Settings.ParseAddress(Embedded.DefaultAddress) ?? AskAddress()) is not { } address) return;
            settings.Address = address;
        }
        using var app = new App(settings, background, minimized, updated, show, quit);
        Application.Run(app);
        single.ReleaseMutex();
    }

    private static Uri? AskAddress()
    {
        using var dialog = new AddressDialog("https://");
        return dialog.ShowDialog() == DialogResult.OK ? dialog.Address : null;
    }
}
