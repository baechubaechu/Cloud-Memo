using System;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace CloudMemoWidget;

internal static class Program
{
    /// <param name="args">시험용: --data 폴더 (설정과 로그인을 둘 곳). 평소에는 쓰지 않는다.</param>
    [STAThread]
    private static void Main(string[] args)
    {
        var testing = args.Length == 2 && args[0] == "--data";
        var folder = testing
            ? args[1]
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CloudMemoWidget");

        using var single = new Mutex(true, @"Local\CloudMemoWidget", out var first);
        // 다시 시작할 때는 앞의 것이 꺼지기를 잠깐 기다린다.
        if (!first && !WaitFor(single)) return;

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        var settings = new Settings(folder);
        var firstRun = settings.FirstRun;
        if (settings.Address is null)
        {
            if ((BundledAddress() ?? AskAddress()) is not { } address) return;
            settings.Address = address;
        }
        if (firstRun && !testing) Settings.StartWithWindows = true;
        Application.Run(new WidgetForm(settings));
    }

    private static bool WaitFor(Mutex single)
    {
        try
        {
            return single.WaitOne(3000);
        }
        catch (AbandonedMutexException)
        {
            return true;
        }
    }

    /// <summary>실행 파일 옆의 address.txt 에 주소가 있으면 묻지 않고 쓴다.</summary>
    private static Uri? BundledAddress()
    {
        var file = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "address.txt");
        return File.Exists(file) ? Settings.ParseAddress(File.ReadAllText(file)) : null;
    }

    private static Uri? AskAddress()
    {
        using var dialog = new AddressDialog("https://");
        return dialog.ShowDialog() == DialogResult.OK ? dialog.Address : null;
    }
}
