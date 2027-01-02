Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class G {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, int d, int e);
}
"@
[void][G]::SetProcessDPIAware()
$out = Join-Path $pwd "out\guide"; New-Item $out -ItemType Directory -Force | Out-Null
function Shot($name) {
  $a = [Windows.Forms.SystemInformation]::VirtualScreen; $i = New-Object Drawing.Bitmap $a.Width, $a.Height
  [Drawing.Graphics]::FromImage($i).CopyFromScreen($a.Location, [Drawing.Point]::Empty, $a.Size)
  $f = Join-Path $out "$name.png"; $i.Save($f); $t = [Convert]::ToBase64String([IO.File]::ReadAllBytes($f))
  for ($p = 0; $p -lt $t.Length; $p += 30000) { [Console]::WriteLine("SHOT $name " + $t.Substring($p, [Math]::Min(30000, $t.Length - $p))) }
}
function Hide-Terminals { foreach ($p in Get-Process WindowsTerminal, conhost, cmd, pwsh, hosted* -ErrorAction SilentlyContinue) { if ($p.MainWindowHandle -ne 0) { [void][G]::ShowWindow($p.MainWindowHandle, 0) } } }
function Place($title, $x, $y, $w, $h) { $q = [G]::FindWindow([NullString]::Value, $title); if ($q -ne 0) { [void][G]::SetWindowPos($q, 0, $x, $y, $w, $h, 0x40) } else { "no window $title" } }
# 이름이 맞는 단추를 찾아 자리를 적고, 누르라고 하면 누른다.
function Element($names, [switch]$press) {
  $root = [Windows.Automation.AutomationElement]::RootElement
  foreach ($win in $root.FindAll("Children", [Windows.Automation.Condition]::TrueCondition)) {
    if ($win.Current.ClassName -match "Chrome_Widget|CASCADIA") { continue }
    foreach ($n in $names) {
      $e = $win.FindFirst("Descendants", (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::NameProperty), $n))
      if ($e) {
        $b = $e.Current.BoundingRectangle; $v = $win.Current.BoundingRectangle
        [Console]::WriteLine("FOUND $n $b in $($win.Current.Name) $v")
        if ($press) { [void][G]::SetCursorPos($b.X + $b.Width / 2, $b.Y + $b.Height / 2); Start-Sleep -Milliseconds 200; [G]::mouse_event(2,0,0,0,0); [G]::mouse_event(4,0,0,0,0) }
        return $true
      }
    }
  }
  return $false
}
