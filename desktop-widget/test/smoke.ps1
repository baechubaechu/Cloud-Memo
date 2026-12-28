# 위젯을 실제 Windows 바탕화면에 띄워 본다: 화면 읽기, 다른 창 아래에 있기, 바탕화면 보기에서 남기,
# 끌어 옮기기, 링크를 브라우저로 넘기기, 다시 켰을 때 자리 기억, 두 번 켜지 않기.
#   powershell -File desktop-widget\test\smoke.ps1 -Exe <CloudMemoWidget.exe> -Out <결과 폴더>
param([Parameter(Mandatory)][string]$Exe, [Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class W {
  public struct RECT { public int L, T, R, B; }
  public struct POINT { public int X, Y; }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string t);
  /// 시험이 띄운 콘솔이 화면을 가리지 않게 숨긴다.
  public static void HideTerminals() {
    for (var h = IntPtr.Zero; (h = FindWindowEx(IntPtr.Zero, h, "CASCADIA_HOSTING_WINDOW_CLASS", null)) != IntPtr.Zero;) ShowWindow(h, 0);
  }
  /// 위에서부터의 창 순서 (보이는 창과 위젯의 표식 창).
  public static string ZOrder() {
    var all = new StringBuilder();
    for (var h = GetTopWindow(IntPtr.Zero); h != IntPtr.Zero; h = GetWindow(h, 2)) {
      var c = new StringBuilder(64); GetClassName(h, c, 64); var t = new StringBuilder(64); GetWindowText(h, t, 64);
      if (!IsWindowVisible(h) && !t.ToString().StartsWith("CloudMemo")) continue;
      RECT r; GetWindowRect(h, out r);
      all.AppendFormat("      {0} [{1}] {2},{3},{4},{5}{6}\n", c, t, r.L, r.T, r.R, r.B, (GetWindowLong(h, -20) & 8) != 0 ? " topmost" : "");
    }
    return all.ToString();
  }
  public static IntPtr TopAt(int x, int y) { return GetAncestor(WindowFromPoint(new POINT { X = x, Y = y }), 2); }
}
"@
[void][W]::SetProcessDPIAware()
New-Item -ItemType Directory -Force $Out | Out-Null
$log = Join-Path $Out "requests.log"; Set-Content $log ""
$data = Join-Path $Out "data"; New-Item -ItemType Directory -Force $data | Out-Null
Set-Content (Join-Path $data "settings.txt") "address=http://127.0.0.1:8099"
$script:failed = 0

function Check($name, $ok) { if ($ok) { Write-Host "ok    $name" } else { Write-Host "FAIL  $name"; Write-Host ([W]::ZOrder()); $script:failed++ } }
function WaitUntil([scriptblock]$test, $seconds = 30) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) { if (& $test) { return $true }; Start-Sleep -Milliseconds 200 }
  return $false
}
function Shot($name) {
  $area = [Windows.Forms.SystemInformation]::VirtualScreen
  $image = New-Object Drawing.Bitmap $area.Width, $area.Height
  [Drawing.Graphics]::FromImage($image).CopyFromScreen($area.Location, [Drawing.Point]::Empty, $area.Size)
  $image.Save((Join-Path $Out "$name.png"))
  $small = New-Object Drawing.Bitmap $image, ([int]($area.Width/2)), ([int]($area.Height/2)); $ms = New-Object IO.MemoryStream
  $small.Save($ms, [Drawing.Imaging.ImageFormat]::Jpeg); $b = [Convert]::ToBase64String($ms.ToArray())
  for ($i = 0; $i -lt $b.Length; $i += 4000) { Write-Host "SHOT $name $($b.Substring($i, [Math]::Min(4000, $b.Length - $i)))" }
  $image.Dispose()
}
function Widget { [W]::FindWindow([NullString]::Value, "Cloud Memo 위젯") }
function Rect($h) { $r = New-Object W+RECT; [void][W]::GetWindowRect($h, [ref]$r); $r }
function OnTopAtCenter($h) { $r = Rect $h; [W]::TopAt(($r.L + $r.R) / 2, ($r.T + $r.B) / 2) -eq $h }
function Start-Widget { Start-Process $Exe -ArgumentList "--data", "`"$data`"" -PassThru }
function Click($x, $y) { [void][W]::SetCursorPos($x, $y); Start-Sleep -Milliseconds 200; [W]::mouse_event(2,0,0,0,0); Start-Sleep -Milliseconds 100; [W]::mouse_event(4,0,0,0,0) }

$server = Start-Process node -ArgumentList "`"$PSScriptRoot\server.cjs`"", "`"$log`"" -PassThru -WindowStyle Hidden
$widget = $null; $cover = $null
try {
  $shell = New-Object -ComObject Shell.Application
  $shell.MinimizeAll(); Start-Sleep 2
  $widget = Start-Widget
  Check "page loads" (WaitUntil { (Get-Content $log) -contains "/ready" } 60)
  $h = Widget
  Check "window is visible" ([W]::IsWindowVisible($h))
  Check "hidden from Alt+Tab" (([W]::GetWindowLong($h, -20) -band 0x80) -ne 0)
  Start-Sleep 2; Shot "1-desktop"
  Check "visible on the desktop" (OnTopAtCenter $h)

  # 다른 창으로 덮는다.
  $cover = Start-Process powershell -PassThru -ArgumentList '-NoProfile', '-Command', 'Add-Type -AssemblyName System.Windows.Forms; $f = New-Object Windows.Forms.Form; $f.Text = \"WidgetCover\"; $f.WindowState = \"Maximized\"; [void]$f.ShowDialog()'
  Check "another window opens" (WaitUntil { [W]::FindWindow([NullString]::Value, "WidgetCover") -ne [IntPtr]::Zero })
  $c = [W]::FindWindow([NullString]::Value, "WidgetCover"); [W]::HideTerminals(); Start-Sleep 2
  Check "stays below other windows" ((OnTopAtCenter $c) -and -not (OnTopAtCenter $h))

  # 반쯤 덮은 창 옆에서 위젯을 눌러도 올라오지 않는다.
  $r = Rect $h
  [void][W]::SetWindowPos($c, 0, 0, 0, ($r.L + 100), ($r.B + 50), 0x40)
  Start-Sleep 1; Click ($r.R - 60) ($r.B - 60); Start-Sleep 1
  Shot "2-clicked-below"
  Check "clicking does not raise it" ([W]::TopAt($r.L + 40, $r.B - 60) -eq $c)

  # 바탕화면 보기 (Win+D).
  $shell.ToggleDesktop(); Start-Sleep 5; Shot "3-show-desktop"
  Check "stays visible when showing the desktop" (OnTopAtCenter $h)
  $shell.ToggleDesktop(); Start-Sleep 3; Shot "4-restored"
  Check "goes back below afterwards" ((([W]::GetWindowLong($h, -20) -band 8) -eq 0) -and ([W]::TopAt($r.L + 40, $r.B - 60) -eq $c))
  Stop-Process $cover -Force; $cover = $null; Start-Sleep 1

  # 화면의 제목 줄을 끌어 옮긴다.
  $r = Rect $h; $x = $r.L + 150; $y = $r.T + 30
  [void][W]::SetCursorPos($x, $y); Start-Sleep -Milliseconds 300; [W]::mouse_event(2,0,0,0,0)
  foreach ($i in 1..20) { [W]::mouse_event(1, -10, 3, 0, 0); Start-Sleep -Milliseconds 30 }
  Start-Sleep -Milliseconds 300; [W]::mouse_event(4,0,0,0,0); Start-Sleep 1
  $moved = Rect $h
  Check "dragging the header moves it" (($r.L - $moved.L) -gt 50)
  Shot "5-moved"

  # 링크는 기본 브라우저로.
  Click ($moved.L + 150) ($moved.T + 110)
  Check "links open in the browser" (WaitUntil { (Get-Content $log) -contains "/memo?today=1" } 60)

  # 두 번 켜면 하나만 남고, 껐다 켜면 제자리에 뜬다.
  $second = Start-Widget
  Check "second start exits" ($second.WaitForExit(10000))
  Stop-Process $widget -Force; $widget.WaitForExit(); Start-Sleep 2
  Clear-Content $log
  $widget = Start-Widget
  Check "starts again" (WaitUntil { (Get-Content $log) -contains "/ready" } 60)
  $again = Rect (Widget)
  Check "remembers its place" ($again.L -eq $moved.L -and $again.T -eq $moved.T)

  # 서버가 없을 때 켜도 서버가 돌아오면 이어진다.
  Stop-Process $widget -Force; $widget.WaitForExit(); Stop-Process $server -Force; Start-Sleep 2
  $widget = Start-Widget; Start-Sleep 6; Shot "6-offline"
  Clear-Content $log
  $server = Start-Process node -ArgumentList "`"$PSScriptRoot\server.cjs`"", "`"$log`"" -PassThru -WindowStyle Hidden
  Check "reconnects by itself" (WaitUntil { (Get-Content $log) -contains "/ready" } 40)
} finally {
  foreach ($process in $widget, $cover, $server) { if ($process -and -not $process.HasExited) { Stop-Process $process -Force } }
}
Get-Content (Join-Path $env:TEMP "widget-trace.log") | ForEach-Object { "TRACE $_" }
if ($script:failed) { Write-Host "$script:failed check(s) failed"; exit 1 }
Write-Host "ALL CHECKS PASSED"
