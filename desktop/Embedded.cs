using System;
using System.IO;
using System.Linq;
using System.Reflection;

namespace CloudMemo;

/// <summary>실행 파일 안에 넣어 둔 라이브러리를 꺼내 쓴다.</summary>
internal static class Embedded
{
    private static readonly Assembly Self = typeof(Embedded).Assembly;

    public static string DefaultAddress => Metadata("DefaultAddress");

    /// <summary>빌드할 때 넣은 값 (CloudMemo.csproj 의 AssemblyMetadata).</summary>
    public static string Metadata(string name) =>
        Self.GetCustomAttributes<AssemblyMetadataAttribute>().FirstOrDefault(item => item.Key == name)?.Value ?? "";

    /// <summary>WebView2 형식을 처음 쓰기 전에 불러야 한다.</summary>
    public static void ResolveAssemblies() => AppDomain.CurrentDomain.AssemblyResolve += (_, args) =>
    {
        var bytes = Read(new AssemblyName(args.Name).Name + ".dll");
        return bytes is null ? null : Assembly.Load(bytes);
    };

    /// <summary>파일로 꺼내 놓는다. 이미 같은 내용이면 두고, 쓰는 중이라 못 바꾸면 있던 것을 쓴다.</summary>
    public static void Extract(string name, string path)
    {
        var bytes = Read(name) ?? throw new FileNotFoundException(name);
        if (File.Exists(path) && File.ReadAllBytes(path).SequenceEqual(bytes)) return;
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        try
        {
            File.WriteAllBytes(path, bytes);
        }
        catch (IOException) when (File.Exists(path))
        {
        }
    }

    private static byte[]? Read(string name)
    {
        using var stream = Self.GetManifestResourceStream(name);
        if (stream is null) return null;
        using var copy = new MemoryStream();
        stream.CopyTo(copy);
        return copy.ToArray();
    }
}
