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
/// 같은 버전이거나 옛 버전이면 설치된 앱을 띄우기만 한다. 그래서 받은 파일을 바탕화면에 두고 눌러도 된다.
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

    public static void InstallOrOpen()
    {
        StartNote.Apply(Application.ExecutablePath);
        if (!(File.Exists(ProgramFile) && File.Exists(ProgramFile + ".config")
                && VersionOf(ProgramFile) >= VersionOf(Application.ExecutablePath))) Install();
        else StartInstalled();
    }

    /// <summary>앱이 스스로 받은 새 버전이 켜졌다. 묻거나 알리는 창 없이 덮어쓰고, 안 되면 있던 것을 다시 켠다.</summary>
    /// <param name="windowState">업데이트 전의 창 상태를 그대로 넘겨받는 인수.</param>
    public static void Update(string windowState)
    {
        var installed = false;
        try
        {
            if (StopRunning())
            {
                CopyProgram();
                installed = true;
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // 백신 등이 파일을 잡고 있다. 있던 파일은 그대로다.
        }
        StartInstalled(installed ? $"{windowState} --updated" : windowState);
    }

    private static void StartInstalled(string arguments = "") =>
        Process.Start(new ProcessStartInfo(ProgramFile, arguments) { UseShellExecute = false })?.Dispose();

    public static Version VersionOf(string file) =>
        Version.TryParse(FileVersionInfo.GetVersionInfo(file).FileVersion, out var version) ? version : new Version(0, 0);

    private static void Install()
    {
        var update = File.Exists(ProgramFile);
        if (!StopRunning())
        {
            MessageBox.Show("실행 중인 Cloud Memo 를 끝내지 못했습니다.\n알림 영역 아이콘에서 끝낸 뒤 다시 켜 주세요.", "Cloud Memo");
            return;
        }
        RemoveOldWidget();

        CopyProgram();
        // 새 버전을 덮어쓸 때, 지운 바로 가기나 끈 자동 실행을 되살리지 않는다.
        if (!update)
        {
            foreach (var path in Shortcuts) CreateShortcut(path);
            Settings.StartWithWindows = true;
        }
        StartInstalled();
    }

    /// <summary>자기 자신을 설치 자리에 놓고, 설치된 앱 목록과 바탕화면의 옛 사본을 새 버전에 맞춘다.</summary>
    private static void CopyProgram()
    {
        Directory.CreateDirectory(ProgramFolder);
        // 복사하다 끊겨도 있던 프로그램이 반쪽이 되지 않게 옆에 쓰고 바꿔 끼운다.
        var fresh = ProgramFile + ".new";
        File.WriteAllBytes(fresh, StartNote.ReadProgram(Application.ExecutablePath));
        if (File.Exists(ProgramFile)) File.Replace(fresh, ProgramFile, null);
        else File.Move(fresh, ProgramFile);
        Embedded.Extract("CloudMemo.exe.config", ProgramFile + ".config");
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
        RefreshDesktopCopy();
    }

    /// <summary>
    /// 사용자가 바탕화면에 둔 옛 실행 파일을 새것으로 바꾼다. 1.1 은 켤 때마다 자기 버전으로 다시 설치하므로
    /// 그대로 두면 새 버전을 되돌린다.
    /// </summary>
    private static void RefreshDesktopCopy()
    {
        var copy = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "CloudMemo.exe");
        if (!File.Exists(copy) || string.Equals(copy, Application.ExecutablePath, StringComparison.OrdinalIgnoreCase)) return;
        if (FileVersionInfo.GetVersionInfo(copy).ProductName != "Cloud Memo" || VersionOf(copy) >= VersionOf(ProgramFile)) return;
        try
        {
            File.Copy(ProgramFile, copy, overwrite: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // 못 바꿔도 설치는 끝났다.
        }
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
