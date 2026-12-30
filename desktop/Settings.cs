using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using Microsoft.Win32;

namespace CloudMemo;

/// <summary>주소와 창 위치. 노트 내용이나 비밀번호는 여기에 남기지 않는다.</summary>
internal sealed class Settings
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string RunName = "CloudMemo";

    /// <summary>설정과 로그인(WebView2 프로필)을 두는 곳.</summary>
    public static readonly string DefaultFolder =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CloudMemo");

    private readonly string _file;
    private readonly Dictionary<string, string> _values = new();

    public Settings(string folder)
    {
        Folder = folder;
        Directory.CreateDirectory(folder);
        _file = Path.Combine(folder, "settings.txt");
        if (!File.Exists(_file)) return;
        foreach (var line in File.ReadAllLines(_file))
        {
            var at = line.IndexOf('=');
            if (at > 0) _values[line.Substring(0, at)] = line.Substring(at + 1);
        }
    }

    public string Folder { get; }

    /// <summary>메모 앱 주소의 앞부분 (https://호스트). 정하지 않았으면 null.</summary>
    public Uri? Address
    {
        get => _values.TryGetValue("address", out var raw) ? ParseAddress(raw) : null;
        set => Set("address", value!.GetLeftPart(UriPartial.Authority));
    }

    public bool AlwaysOnTop
    {
        get => _values.TryGetValue("alwaysOnTop", out var raw) && raw == "1";
        set => Set("alwaysOnTop", value ? "1" : "0");
    }

    /// <summary>위젯이 비치는 정도(%). 0 이면 비치지 않는다. 아주 사라져 못 찾는 일이 없게 위를 막는다.</summary>
    public int Transparency
    {
        get => _values.TryGetValue("transparency", out var raw) && int.TryParse(raw, out var value)
            ? Math.Max(0, Math.Min(MaxTransparency, value)) : 0;
        set => Set("transparency", value.ToString());
    }

    public const int MaxTransparency = 80;

    public bool ShowWidget
    {
        get => !_values.TryGetValue("widget", out var raw) || raw == "1";
        set => Set("widget", value ? "1" : "0");
    }

    /// <summary>화면이 마지막으로 알려 준 밝기. 다음에 켤 때 화면이 뜨기 전부터 이 색으로 보인다.</summary>
    public bool Dark
    {
        get => _values.TryGetValue("dark", out var raw) && raw == "1";
        set => Set("dark", value ? "1" : "0");
    }

    /// <summary>위젯의 밝기. 화면에서 메모 창과 다르게 고를 수 있다. 아직 모르면 메모 창과 같게.</summary>
    public bool WidgetDark
    {
        get => _values.TryGetValue("widgetDark", out var raw) ? raw == "1" : Dark;
        set => Set("widgetDark", value ? "1" : "0");
    }

    /// <summary>스스로 설치해 본 마지막 버전. 설치에 실패한 버전을 되풀이해 앱을 자꾸 다시 켜지 않게 한다.</summary>
    public string UpdateTried
    {
        get => _values.TryGetValue("updateTried", out var raw) ? raw : "";
        set => Set("updateTried", value);
    }

    /// <summary>이미 알린 할 일의 표시 (Reminders.cs). 할 일의 글은 없다.</summary>
    public string Reminded
    {
        get => _values.TryGetValue("reminded", out var raw) ? raw : "";
        set => Set("reminded", value);
    }

    public bool Maximized
    {
        get => _values.TryGetValue("maximized", out var raw) && raw == "1";
        set => Set("maximized", value ? "1" : "0");
    }

    /// <summary>창 자리. name 은 "main" 또는 "widget". 화면 밖에 있으면(모니터를 뺐을 때) null.</summary>
    public Rectangle? GetBounds(string name)
    {
        if (!_values.TryGetValue(name + "Bounds", out var raw)) return null;
        var parts = raw.Split(',').Select(part => int.TryParse(part, out var n) ? n : (int?)null).ToArray();
        if (parts.Length != 4 || parts.Any(part => part is null)) return null;
        var bounds = new Rectangle(parts[0]!.Value, parts[1]!.Value, parts[2]!.Value, parts[3]!.Value);
        return Screen.AllScreens.Any(screen =>
        {
            var header = Rectangle.Intersect(screen.WorkingArea, new Rectangle(bounds.X, bounds.Y, bounds.Width, 40));
            return header.Width >= 80 && header.Height >= 20;
        }) ? bounds : null;
    }

    public void SetBounds(string name, Rectangle b) => Set(name + "Bounds", $"{b.X},{b.Y},{b.Width},{b.Height}");

    public static bool StartWithWindows
    {
        get
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKey);
            return key?.GetValue(RunName) is not null;
        }
        set
        {
            using var key = Registry.CurrentUser.CreateSubKey(RunKey);
            if (value) key.SetValue(RunName, $"\"{Installer.ProgramFile}\" --background");
            else key.DeleteValue(RunName, throwOnMissingValue: false);
        }
    }

    /// <summary>비밀번호가 오가는 주소라 https 만 받는다. 이 PC 안(localhost)은 http 도 된다.</summary>
    public static Uri? ParseAddress(string raw)
    {
        raw = raw.Trim();
        if (raw.Length > 0 && !raw.Contains("://")) raw = "https://" + raw;
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var uri)) return null;
        return uri.Scheme == Uri.UriSchemeHttps || (uri.Scheme == Uri.UriSchemeHttp && uri.IsLoopback) ? uri : null;
    }

    private void Set(string key, string value)
    {
        if (_values.TryGetValue(key, out var old) && old == value) return;
        _values[key] = value;
        // 쓰는 도중에 꺼져도 설정이 반쪽이 되지 않게 옆에 쓰고 바꿔 끼운다.
        var temp = _file + ".tmp";
        File.WriteAllLines(temp, _values.Select(pair => $"{pair.Key}={pair.Value}"));
        if (File.Exists(_file)) File.Replace(temp, _file, null);
        else File.Move(temp, _file);
    }
}
