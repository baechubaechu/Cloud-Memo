using System;
using System.Drawing;
using System.Windows.Forms;

namespace CloudMemo;

/// <summary>메뉴 안의 "위젯 투명도" 줄: 글자와 끄는 막대.</summary>
internal sealed class TransparencyItem : ToolStripControlHost
{
    private const int Step = 5;

    private readonly Label _label = new() { AutoSize = true, Anchor = AnchorStyles.Left, Margin = Padding.Empty };
    private readonly TrackBar _bar = new()
    {
        Maximum = Settings.MaxTransparency / Step, LargeChange = 2, TickStyle = TickStyle.None, AutoSize = false,
        AccessibleName = "위젯 투명도", Margin = Padding.Empty,
    };

    public TransparencyItem() : base(new TableLayoutPanel { ColumnCount = 1, AutoSize = true, BackColor = Color.Transparent })
    {
        var panel = (TableLayoutPanel)Control;
        var scale = panel.DeviceDpi / 96f;
        _bar.Size = new Size((int)(170 * scale), (int)(26 * scale));
        _bar.BackColor = SystemColors.Menu;
        panel.Controls.Add(_label);
        panel.Controls.Add(_bar);
        _bar.ValueChanged += (_, _) =>
        {
            ShowValue();
            Changed?.Invoke(Value);
        };
        ShowValue();
    }

    public event Action<int>? Changed;

    public int Value
    {
        get => _bar.Value * Step;
        set => _bar.Value = value / Step;
    }

    private void ShowValue() => _label.Text = $"위젯 투명도 {Value}%";
}
