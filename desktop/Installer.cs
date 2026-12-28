using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace CloudMemo;

/// <summary>
/// 받은 파일을 켜면 이 사용자에게만 설치한다 (관리자 권한이 필요 없다). 새 버전도 같은 방법으로 덮어쓴다.
/// </summary>
internal static class Installer
{
    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\CloudMemo";

    private static readonly string ProgramFolder =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "CloudMemo");

    private static readonly string[] Shortcuts =
        new[] { Environment.SpecialFolder.Programs, Environment.SpecialFolder.DesktopDirectory }
            .Select(folder => Path.Combine(Environment.GetFolderPath(folder), "Cloud Memo.lnk")).ToArray();

    public static readonly string ProgramFile = Path.Combine(ProgramFolder, "CloudMemo.exe");

    public static bool IsInstalledCopy =>
        string.Equals(Application.ExecutablePath, ProgramFile, StringComparison.OrdinalIgnoreCase);

    public static void Install()
    {
        var update = File.Exists(ProgramFile);
        if (!StopRunning())
        {
            MessageBox.Show("실행 중인 Cloud Memo 를 끝내지 못했습니다.\n알림 영역 아이콘에서 끝낸 뒤 다시 켜 주세요.", "Cloud Memo");
            return;
        }
        RemoveOldWidget();

        Directory.CreateDirectory(ProgramFolder);
        File.Copy(Application.ExecutablePath, ProgramFile, overwrite: true);
        Embedded.Extract("CloudMemo.exe.config", ProgramFile + ".config");
        // 새 버전을 덮어쓸 때, 지운 바로 가기나 끈 자동 실행을 되살리지 않는다.
        if (!update)
        {
            foreach (var path in Shortcuts) CreateShortcut(path);
            Settings.StartWithWindows = true;
        }
        using (var key = Registry.CurrentUser.CreateSubKey(UninstallKey))
        {
            key.SetValue("DisplayName", "Cloud Memo");
            key.SetValue("DisplayVersion", Application.ProductVersion);
            key.SetValue("DisplayIcon", ProgramFile);
            key.SetValue("InstallLocation", ProgramFolder);
            key.SetValue("UninstallString", $"\"{ProgramFile}\" --uninstall");
            key.SetValue("QuietUninstallString", $"\"{ProgramFile}\" --uninstall --quiet");
            key.SetValue("EstimatedSize", (int)(new FileInfo(ProgramFile).Length / 1024), RegistryValueKind.DWord);
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
        Process.Start(new ProcessStartInfo(ProgramFile) { UseShellExecute = false })?.Dispose();
    }

    public static void Uninstall(bool quiet)
    {
        if (!quiet && MessageBox.Show(
                "Cloud Memo 를 이 PC 에서 지울까요?\n서버에 있는 노트는 그대로 남습니다.", "Cloud Memo",
                MessageBoxButtons.OKCancel) != DialogResult.OK) return;
        StopRunning();
        Settings.StartWithWindows = false;
        foreach (var path in Shortcuts) File.Delete(path);
        Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, throwOnMissingSubKey: false);
        // 켜져 있는 자기 자신은 지울 수 없어, 끝난 뒤에 지우도록 맡긴다.
        Process.Start(new ProcessStartInfo("cmd.exe",
            $"/c ping -n 4 127.0.0.1 >nul & rmdir /s /q \"{ProgramFolder}\" & rmdir /s /q \"{Settings.DefaultFolder}\"")
        {
            CreateNoWindow = true, UseShellExecute = false, WorkingDirectory = Path.GetTempPath(),
        })?.Dispose();
    }

    /// <summary>켜져 있는 앱에 끝내 달라고 하고 기다린다.</summary>
    private static bool StopRunning()
    {
        using var single = new Mutex(false, Program.MutexName);
        using var quit = new EventWaitHandle(false, EventResetMode.AutoReset, Program.QuitName);
        if (!Program.TryEnter(single, 0))
        {
            quit.Set();
            if (!Program.TryEnter(single, 15_000)) return false;
        }
        else quit.Reset();
        single.ReleaseMutex();
        // 프로세스가 완전히 끝나야 파일을 바꿀 수 있다.
        var self = Process.GetCurrentProcess().Id;
        return Process.GetProcessesByName("CloudMemo")
            .Where(process => process.Id != self && process.SessionId == Process.GetCurrentProcess().SessionId)
            .All(process => process.WaitForExit(10_000));
    }

    /// <summary>위젯만 따로 있던 첫 버전(CloudMemoWidget)을 끄고 자동 실행에서 뺀다.</summary>
    private static void RemoveOldWidget()
    {
        using (var run = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", writable: true))
            run?.DeleteValue("CloudMemoWidget", throwOnMissingValue: false);
        foreach (var process in Process.GetProcessesByName("CloudMemoWidget"))
        {
            process.Kill();
            process.WaitForExit(5000);
        }
    }

    private static void CreateShortcut(string path)
    {
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        var shortcut = shell.CreateShortcut(path);
        shortcut.TargetPath = ProgramFile;
        shortcut.WorkingDirectory = ProgramFolder;
        shortcut.Description = "Cloud Memo";
        shortcut.Save();
    }
}
