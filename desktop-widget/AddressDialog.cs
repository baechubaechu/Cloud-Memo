using System;
using System.Drawing;
using System.Windows.Forms;

namespace CloudMemoWidget;

/// <summary>처음 켰을 때 메모 앱 주소를 묻는다.</summary>
internal sealed class AddressDialog : Form
{
    private readonly TextBox _input = new() { Dock = DockStyle.Top };
    private readonly Label _error = new() { AutoSize = true, ForeColor = Color.Firebrick, Margin = new Padding(0, 4, 0, 8) };

    public AddressDialog(string current)
    {
        Text = "Cloud Memo 위젯";
        Font = SystemFonts.MessageBoxFont;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        Padding = new Padding(16);

        _input.Text = current;
        _input.Width = 340;
        var save = new Button { Text = "위젯 띄우기", AutoSize = true, Anchor = AnchorStyles.Right };
        save.Click += (_, _) => Save();
        AcceptButton = save;

        var layout = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, WrapContents = false };
        layout.Controls.Add(new Label { Text = "메모 앱 주소", AutoSize = true, Margin = new Padding(0, 0, 0, 4) });
        layout.Controls.Add(_input);
        layout.Controls.Add(_error);
        layout.Controls.Add(save);
        Controls.Add(layout);
    }

    public Uri? Address { get; private set; }

    private void Save()
    {
        Address = Settings.ParseAddress(_input.Text);
        if (Address is null) _error.Text = "https:// 로 시작하는 주소를 넣어 주세요. 예: https://memo.example.org";
        else DialogResult = DialogResult.OK;
    }
}
