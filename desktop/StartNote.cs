using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace CloudMemo;

/// <summary>
/// 메모 앱 화면에서 받은 실행 파일의 끝에는 쪽지가 붙어 있다 (web 의 windowsApp.ts): 메모 앱 주소와, 초대 링크에서
/// 받았으면 그 초대. 그래서 받은 사람은 파일을 켜기만 하면 되고, 비밀번호도 앱 안에서 정한다.
/// 설치된 앱과 서버에 둔 파일에는 쪽지가 없다.
/// </summary>
internal static class StartNote
{
    private const string Mark = "\r\nCloudMemoStart\r\n";
    private const int MaxLength = 1024;

    private static readonly string InviteFile = Path.Combine(Settings.DefaultFolder, "invite.txt");

    /// <summary>받은 파일의 쪽지를 설정으로 옮긴다. 이미 다른 메모 앱에 이어진 PC 는 그대로 둔다.</summary>
    public static void Apply(string file)
    {
        var bytes = File.ReadAllBytes(file);
        var at = Find(bytes);
        if (at < 0) return;
        var values = Encoding.ASCII.GetString(bytes, at, bytes.Length - at).Split(new[] { "\r\n" }, StringSplitOptions.None)
            .Select(line => line.Split(new[] { '=' }, 2)).Where(pair => pair.Length == 2)
            .GroupBy(pair => pair[0]).ToDictionary(group => group.Key, group => group.First()[1]);
        if (!values.TryGetValue("address", out var raw) || Settings.ParseAddress(raw) is not { } address) return;

        var settings = new Settings(Settings.DefaultFolder);
        settings.Address ??= address;
        if (values.TryGetValue("invite", out var invite) && IsInvite(invite) && settings.Address!.Authority == address.Authority)
            File.WriteAllText(InviteFile, invite);
    }

    /// <summary>기다리는 초대가 있으면 그것을 여는 주소를 한 번만 준다.</summary>
    public static string? TakeInvite()
    {
        try
        {
            if (!File.Exists(InviteFile)) return null;
            var invite = File.ReadAllText(InviteFile);
            File.Delete(InviteFile);
            // 떠 있는 로그인 화면과 주소가 달라야 화면이 새로 열린다.
            return IsInvite(invite) ? $"/login?app=1#invite={invite}" : null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    /// <summary>쪽지를 뺀 프로그램.</summary>
    public static byte[] ReadProgram(string file)
    {
        var bytes = File.ReadAllBytes(file);
        var at = Find(bytes);
        return at < 0 ? bytes : bytes.Take(at).ToArray();
    }

    private static bool IsInvite(string text) => Regex.IsMatch(text, "^[A-Za-z0-9_-]{20,200}$");

    private static int Find(byte[] bytes)
    {
        var start = Math.Max(0, bytes.Length - MaxLength);
        var at = Encoding.ASCII.GetString(bytes, start, bytes.Length - start).LastIndexOf(Mark, StringComparison.Ordinal);
        return at < 0 ? -1 : start + at;
    }
}
