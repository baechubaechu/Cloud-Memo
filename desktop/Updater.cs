using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace CloudMemo;

/// <summary>
/// 서버의 /apps/windows.txt 를 보고 새 버전을 받아 둔다. 설치는 받은 파일이 스스로 한다 (Installer).
/// 받은 파일은 이 앱에 넣어 둔 열쇠로 서명한 것일 때만 켠다. 서버가 남의 손에 들어가도 아무 프로그램이나 켜지 않게 하려는 것.
/// </summary>
internal sealed class Updater
{
    private readonly Settings _settings;
    private readonly string _folder;

    public Updater(Settings settings)
    {
        _settings = settings;
        _folder = Path.Combine(settings.Folder, "update");
    }

    public static Version Current => Installer.VersionOf(Application.ExecutablePath);

    /// <summary>새 버전이 있으면 받아서 확인하고 그 파일을, 없으면 null 을 준다. 받지 못하면 예외.</summary>
    public async Task<string?> Download()
    {
        using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
        {
            Timeout = TimeSpan.FromMinutes(2), MaxResponseContentBufferSize = 50_000_000,
        };
        var values = Parse(await http.GetStringAsync(new Uri(_settings.Address!, "/apps/windows.txt")));
        if (!values.TryGetValue("version", out var raw) || !values.TryGetValue("signature", out var signature)
            || !Version.TryParse(raw, out var version)) return null; // 이 서버에는 아직 앱 파일이 없다
        if (version <= Current) return null;

        var bytes = await http.GetByteArrayAsync(new Uri(_settings.Address!, "/apps/CloudMemo.exe"));
        if (!IsSigned(bytes, signature)) throw new InvalidDataException("서명이 맞지 않습니다.");
        var file = Path.Combine(_folder, "CloudMemo.exe");
        Directory.CreateDirectory(_folder);
        File.WriteAllBytes(file, bytes);
        // 적힌 버전은 서명되지 않은 글자다. 옛 버전으로 되돌리지 못하게 파일 안의 버전으로 다시 본다.
        return Installer.VersionOf(file) > Current ? file : null;
    }

    /// <summary>받은 파일을 켠다. 그 파일이 이 앱을 끝내고, 덮어쓰고, 다시 켠다.</summary>
    public static void Install(string file, string windowState) =>
        Process.Start(new ProcessStartInfo(file, $"--update {windowState}") { UseShellExecute = false })?.Dispose();

    private static Dictionary<string, string> Parse(string text) => text.Split('\n')
        .Select(line => line.Trim().Split(new[] { '=' }, 2)).Where(pair => pair.Length == 2)
        .GroupBy(pair => pair[0]).ToDictionary(group => group.Key, group => group.First()[1]);

    private static bool IsSigned(byte[] bytes, string signature)
    {
        using var key = new RSACng();
        key.ImportParameters(new RSAParameters
        {
            Modulus = Convert.FromBase64String(Embedded.Metadata("UpdateKey")), Exponent = new byte[] { 1, 0, 1 },
        });
        return key.VerifyData(bytes, Convert.FromBase64String(signature), HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
    }
}
