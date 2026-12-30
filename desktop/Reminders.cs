using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows.Forms;

namespace CloudMemo;

/// <summary>
/// 시각을 적은 할 일(docs/TODOS.md)을 제시간에 알린다. 목록은 떠 있는 화면이 준다 (web 의 useReminders.ts).
/// 메모 창과 위젯이 같은 것을 주므로 알린 것을 기억해 한 번만 알리고, 앱을 다시 켜도 되풀이하지 않는다.
/// </summary>
internal sealed class Reminders : IDisposable
{
    public const string Prefix = "reminders:";

    /// <summary>방금 지난 것까지는 알린다. 적은 직후이거나 목록이 조금 늦게 온 것.</summary>
    private static readonly TimeSpan Late = TimeSpan.FromMinutes(2);

    /// <summary>앱을 켰을 때, 꺼져 있던 동안 지난 것을 알리는 범위.</summary>
    private static readonly TimeSpan Missed = TimeSpan.FromHours(12);

    private sealed class Item
    {
        public DateTimeOffset At;
        public string Note = "";
        public string Label = "";
        public string Key = "";
    }

    private readonly Settings _settings;
    private readonly Action<string, string, string> _show; // 제목, 글, 누르면 열 주소
    private readonly Timer _timer = new() { Interval = 5_000 };
    private readonly HashSet<string> _done;
    private List<Item> _waiting = new();
    private bool _received;

    public Reminders(Settings settings, Action<string, string, string> show)
    {
        _settings = settings;
        _show = show;
        _done = new HashSet<string>(settings.Reminded.Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries));
        _timer.Tick += (_, _) => Tick();
        _timer.Start();
    }

    /// <summary>화면이 준 새 목록. 끝내거나 지운 할 일은 여기서 빠진다.</summary>
    public void Receive(string message)
    {
        var now = DateTimeOffset.Now;
        var before = new HashSet<string>(_waiting.Select(item => item.Key));
        var oldest = now - (_received ? Late : Missed);
        _received = true;
        // 컴퓨터가 잠든 사이에 지난 것은 앞의 목록에 있었으므로 오래됐어도 남긴다.
        _waiting = message.Split('\n').Skip(1).Select(Read).OfType<Item>()
            .Where(item => !_done.Contains(item.Key) && (item.At > oldest || before.Contains(item.Key)))
            .GroupBy(item => item.Key).Select(same => same.First()).ToList();
        Tick();
    }

    private static Item? Read(string line)
    {
        var parts = line.Split('\t');
        if (parts.Length != 3 || !long.TryParse(parts[0], out var at) || !Guid.TryParse(parts[1], out var note)) return null;
        if (at < 0 || at > 253402300799999 || parts[2].Trim().Length == 0) return null;
        return new Item
        {
            At = DateTimeOffset.FromUnixTimeMilliseconds(at).ToLocalTime(), Note = note.ToString(), Label = parts[2].Trim(),
            Key = $"{at / 1000}:{Hash(parts[2].Trim()):x8}",
        };
    }

    /// <summary>다시 켜도 같은 값. 설정 파일에 할 일의 글을 남기지 않으려고 쓴다.</summary>
    private static uint Hash(string text) => text.Aggregate(2166136261u, (hash, letter) => unchecked((hash ^ letter) * 16777619u));

    private void Tick()
    {
        var now = DateTimeOffset.Now;
        var due = _waiting.Where(item => item.At <= now).OrderBy(item => item.At).ToList();
        if (due.Count == 0) return;
        _waiting.RemoveAll(item => item.At <= now);
        foreach (var item in due) _done.Add(item.Key);
        var old = now.AddDays(-3).ToUnixTimeSeconds();
        _done.RemoveWhere(key => !long.TryParse(key.Split(':')[0], out var at) || at < old);
        _settings.Reminded = string.Join(",", _done);

        var late = due.All(item => item.At < now - Late);
        var title = due.Count == 1 ? $"{Clock(due[0], now)} {(late ? "지난 할 일" : "할 일")}" : late ? $"지난 할 일 {due.Count}개" : $"할 일 {due.Count}개";
        var lines = due.Count == 1 ? due[0].Label : string.Join("\n", due.Take(4).Select(item => $"{Clock(item, now)}  {Short(item.Label, 40)}"));
        _show(title, Short(lines, 240), $"/memo?note={due[0].Note}");
    }

    private static string Clock(Item item, DateTimeOffset now) =>
        item.At.Date == now.Date ? item.At.ToString("HH:mm") : item.At.ToString("M/d HH:mm");

    private static string Short(string text, int length) => text.Length <= length ? text : text.Substring(0, length - 1) + "…";

    public void Dispose() => _timer.Dispose();
}
