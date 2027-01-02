# 앱을 실제 Windows 바탕화면에 설치해 써 본다. 받은 파일 하나를 켜는 것부터 지우는 것까지.
# 이 사용자에게 설치된 Cloud Memo 를 바꾸고 마지막에 지우므로, 쓰던 PC 에서는 돌리지 않는다.
#   powershell -File desktop\test\smoke.ps1 -Exe <CloudMemo.exe> -Older <옛 버전> -Newer <새 버전> -Auto <스스로 받을 더 새 버전> -Signature <그 서명, base64> -Out <결과 폴더>
param([Parameter(Mandatory)][string]$Exe, [Parameter(Mandatory)][string]$Older, [Parameter(Mandatory)][string]$Newer, [Parameter(Mandatory)][string]$Auto, [Parameter(Mandatory)][string]$Signature, [Parameter(Mandatory)][string]$Out)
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
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, IntPtr e);
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint f, IntPtr e);
  public static void Key(byte key, byte scan, uint f) { keybd_event(key, scan, f, IntPtr.Zero); System.Threading.Thread.Sleep(40); keybd_event(key, scan, f | 2, IntPtr.Zero); System.Threading.Thread.Sleep(60); }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr LoadKeyboardLayout(string id, uint f);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetLayeredWindowAttributes(IntPtr h, out uint key, out byte alpha, out uint flags);
  public static int Alpha(IntPtr h) { uint k, f; byte a; return GetLayeredWindowAttributes(h, out k, out a, out f) ? a : 255; }
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, Each e, IntPtr p);
  /// 화면에 보이는 끄는 막대. 메뉴가 닫혀 있으면 0.
  public static IntPtr Slider() {
    var found = IntPtr.Zero;
    EnumWindows((top, _) => { if (IsWindowVisible(top)) EnumChildWindows(top, (h, __) => {
      var c = new StringBuilder(128); GetClassName(h, c, 128); var n = c.ToString();
      if (n.IndexOf("trackbar", StringComparison.OrdinalIgnoreCase) >= 0 && IsWindowVisible(h)) found = h; return true; }, IntPtr.Zero);
      return true; }, IntPtr.Zero);
    return found;
  }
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
      if (!IsWindowVisible(h) && !t.ToString().StartsWith("CloudMemoMarker")) continue;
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
$apps = Join-Path $Out "apps"; New-Item -ItemType Directory -Force $apps | Out-Null
$data = Join-Path $env:LOCALAPPDATA "CloudMemo"; $program = Join-Path $env:LOCALAPPDATA "Programs\CloudMemo\CloudMemo.exe"
if ((Test-Path $data) -or (Test-Path $program)) { throw "Cloud Memo is already installed for this user. Not touching it." }
$script:failed = 0

function Check($name, $ok) { if ($ok) { Write-Host "ok    $name" } else { Write-Host "FAIL  $name"; Write-Host ([W]::ZOrder()); Get-Content $log -Tail 12 | ForEach-Object { Write-Host "      request $_" }; $script:failed++ } }
function WaitUntil([scriptblock]$test, $seconds = 30) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) { if (& $test) { return $true }; Start-Sleep -Milliseconds 200 }
  return $false
}
function Shot($name) {
  $area = [Windows.Forms.SystemInformation]::VirtualScreen
  $image = New-Object Drawing.Bitmap $area.Width, $area.Height
  [Drawing.Graphics]::FromImage($image).CopyFromScreen($area.Location, [Drawing.Point]::Empty, $area.Size)
  $image.Save((Join-Path $Out "$name.png")); $image.Dispose()
}
function Widget { [W]::FindWindow([NullString]::Value, "Cloud Memo 위젯") }
function Memo { [W]::FindWindow([NullString]::Value, "Cloud Memo") }
function Seen($path) { (Get-Content $log) -contains $path }
function App { Get-Process CloudMemo -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $program } }
# 막 켜진 앱은 끝내라는 신호를 아직 만들지 않았을 수 있다.
function Quit { $script:quitSignal = $null; [void](WaitUntil { [Threading.EventWaitHandle]::TryOpenExisting("Local\CloudMemo.Quit", [ref]$script:quitSignal) } 20); $e = $script:quitSignal; [void]$e.Set(); $e.Dispose(); WaitUntil { -not (App) } 20 }
function RunKey { Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" }
# node 가 실제 서버를 자식 프로세스로 띄우는 환경이 있어, 포트를 쥔 쪽을 끝낸다.
function Stop-Server { Get-NetTCPConnection -LocalPort 8099 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force } }
function Start-Server { Start-Process node -ArgumentList "`"$PSScriptRoot\server.cjs`"", "`"$log`"", "`"$apps`"" -PassThru -WindowStyle Hidden }
function Rect($h) { $r = New-Object W+RECT; [void][W]::GetWindowRect($h, [ref]$r); $r }
function OnTopAtCenter($h) { $r = Rect $h; [W]::TopAt(($r.L + $r.R) / 2, ($r.T + $r.B) / 2) -eq $h }
function Click($x, $y) { [void][W]::SetCursorPos($x, $y); Start-Sleep -Milliseconds 200; [W]::mouse_event(2,0,0,0,0); Start-Sleep -Milliseconds 100; [W]::mouse_event(4,0,0,0,0) }

$menu = Join-Path ([Environment]::GetFolderPath("Programs")) "Cloud Memo.lnk"
$icon = Join-Path ([Environment]::GetFolderPath("DesktopDirectory")) "Cloud Memo.lnk"
$uninstall = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\CloudMemo"
$server = Start-Server; $cover = $null
try {
  $shell = New-Object -ComObject Shell.Application
  $shell.MinimizeAll(); Start-Sleep 2

  # 한글 입력기. 앱이 켜지기 전에 있어야 한다.
  Set-WinUserLanguageList ko-KR -Force
  Set-WinDefaultInputMethodOverride -InputTip "0412:{A028AE76-01B1-46C2-99C4-ACD9858AE02F}{B5FE1F02-D5F2-4445-9C03-C568F23C99A1}"
  Start-Process ctfmon

  # 설치: 받은 파일은 이것 하나뿐이다.
  $download = Join-Path $Out "download"; New-Item -ItemType Directory -Force $download | Out-Null
  $setup = Join-Path $download "CloudMemo-setup.exe"
  # 메모 앱 화면에서 받은 것처럼 끝에 쪽지를 붙인다 (web 의 windowsApp.ts). 주소는 여기서만 알게 된다.
  function Invited($invite) { [IO.File]::WriteAllBytes($setup, [IO.File]::ReadAllBytes($Exe) + [Text.Encoding]::ASCII.GetBytes("`r`nCloudMemoStart`r`naddress=http://127.0.0.1:8099`r`ninvite=$invite`r`n")) }
  Invited "first-invite-0123456789"
  $run = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"; if (-not (Test-Path $run)) { New-Item $run | Out-Null }
  Set-ItemProperty $run CloudMemoWidget "old.exe"
  Check "setup finishes" ((Start-Process $setup -PassThru).WaitForExit(30000))
  Check "installs and starts" (WaitUntil { App })
  Check "adds shortcuts" ((Test-Path $menu) -and (Test-Path $icon))
  Check "is listed in installed apps" ((Get-ItemProperty $uninstall).DisplayName -eq "Cloud Memo")
  Check "starts with Windows" ((RunKey).CloudMemo -eq "`"$program`" --background")
  Check "replaces the old widget" ($null -eq (RunKey).CloudMemoWidget)
  Check "learns the address from the download" ((Get-Content (Join-Path $data "settings.txt")) -contains "address=http://127.0.0.1:8099")
  Check "opens the invite it was downloaded with" (WaitUntil { Seen "/invited-first-invite-0123456789" } 60)
  Check "installed program carries no invite" ((Get-FileHash $program).Hash -eq (Get-FileHash $Exe).Hash)
  Check "memo window loads" (WaitUntil { Seen "/ready-memo" } 60)
  Check "widget loads" (WaitUntil { Seen "/ready-widget" } 60)
  $m = Memo; $h = Widget; Start-Sleep 2; Shot "0-first-start"
  Check "memo window is in front" (OnTopAtCenter $m)
  Check "typing goes to the page" ([W]::GetForegroundWindow() -eq $m)

  # 시각을 적은 할 일을 알린다. 꺼져 있던 동안 지난 것도 켤 때 한 번. 알린 것은 설정에 표시가 남는다.
  function Reminded { $line = Get-Content (Join-Path $data "settings.txt") | Where-Object { $_ -like "reminded=*" }; if ($line) { @($line.Substring(9) -split ",") } else { @() } }
  Check "reminds of missed and due todos, not of later ones" ((WaitUntil { (Reminded).Count -eq 2 } 40) -and (Reminded).Count -eq 2)
  Shot "0b-reminder"

  # 메모 창을 닫아도 위젯은 남는다.
  [void][W]::SendMessage($m, 0x10, 0, 0); Start-Sleep 2; Shot "1-desktop"
  Check "closing the memo window saves first" (Seen "/saved")
  Check "closing the memo window keeps the widget" (-not [W]::IsWindowVisible($m) -and [W]::IsWindowVisible($h))
  Check "widget is hidden from Alt+Tab" (([W]::GetWindowLong($h, -20) -band 0x80) -ne 0)
  Check "widget is visible on the desktop" (OnTopAtCenter $h)

  # 화면이 어둡다고 알리면 위젯의 가장자리도 같은 색이 되고, 다음에 켤 때를 위해 기억한다.
  $r = Rect $h; $image = New-Object Drawing.Bitmap 1, 1
  [Drawing.Graphics]::FromImage($image).CopyFromScreen(($r.L + 3), ($r.B - 60), 0, 0, $image.Size)
  Write-Host "      edge $($image.GetPixel(0, 0).Name)"
  Check "window follows the dark page" ($image.GetPixel(0, 0).ToArgb() -eq [Drawing.Color]::FromArgb(0x1b, 0x1c, 0x1f).ToArgb())
  $saved = Get-Content (Join-Path $data "settings.txt")
  Check "dark is remembered for the widget only" (($saved -contains "widgetDark=1") -and -not ($saved -contains "dark=1"))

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
  $shell.ToggleDesktop(); Start-Sleep 3; Shot "3-show-desktop"
  Check "stays visible when showing the desktop" (OnTopAtCenter $h)
  $shell.ToggleDesktop(); Start-Sleep 3; Shot "4-restored"
  Check "goes back below afterwards" ((([W]::GetWindowLong($h, -20) -band 8) -eq 0) -and ([W]::TopAt($r.L + 40, $r.B - 60) -eq $c))
  Stop-Process $cover -Force; $cover = $null; Start-Sleep 1

  # 위젯을 오른쪽 단추로 눌러 투명도를 바꾼다. 막대의 오른쪽 빈 곳을 누르면 한 칸(10%)씩 간다.
  function Pixel { $image = New-Object Drawing.Bitmap 1, 1; [Drawing.Graphics]::FromImage($image).CopyFromScreen(($r.R - 40), ($r.B - 40), 0, 0, $image.Size); $image.GetPixel(0, 0).ToArgb() }
  function OpenMenu { [void][W]::SetCursorPos($r.R - 60, $r.B - 60); Start-Sleep -Milliseconds 200; [W]::mouse_event(8,0,0,0,0); Start-Sleep -Milliseconds 100; [W]::mouse_event(16,0,0,0,0); WaitUntil { [W]::Slider() -ne [IntPtr]::Zero } 10 }
  $r = Rect $h; [void][W]::SetCursorPos(5, 5); Start-Sleep 1; $solid = Pixel
  Check "is opaque at first" ([W]::Alpha($h) -eq 255)
  Check "right click opens the menu" (OpenMenu)
  $s = Rect ([W]::Slider())
  foreach ($i in 1..4) { Click ($s.R - 14) (($s.T + $s.B) / 2); Start-Sleep -Milliseconds 700 }
  Start-Sleep 1; Shot "4b-transparency"
  $alpha = [W]::Alpha($h); Write-Host "      alpha $alpha"
  Check "slider makes the widget transparent" ($alpha -lt 200)
  Click ($r.L + 20) ($r.B - 20)
  Check "clicking the widget closes the menu" (WaitUntil { [W]::Slider() -eq [IntPtr]::Zero } 5)
  [void][W]::SetCursorPos(5, 5); Start-Sleep 1; Shot "4c-transparent"
  Check "desktop shows through" ((Pixel) -ne $solid)
  Check "transparency is remembered" ((Get-Content (Join-Path $data "settings.txt")) -match "^transparency=[1-9]")
  Check "menu slider tells the page" (Seen "/told-$((Get-Content (Join-Path $data "settings.txt")) -match "^transparency=" -replace "=", ":")")

  # 화면에 있는 막대로도 바뀌고 기억한다.
  Click ($r.L + 150) ($r.T + 186)
  Check "the page changes the transparency" (WaitUntil { [Math]::Abs([W]::Alpha($h) - 128) -le 1 } 5)
  Check "transparency from the page is remembered" (WaitUntil { (Get-Content (Join-Path $data "settings.txt")) -contains "transparency=50" } 5)
  $alpha = [W]::Alpha($h)
  Check "still stays on the desktop" (OnTopAtCenter $h)

  # 화면의 제목 줄을 끌어 옮긴다.
  $r = Rect $h; $x = $r.L + 150; $y = $r.T + 30
  [void][W]::SetCursorPos($x, $y); Start-Sleep -Milliseconds 300; [W]::mouse_event(2,0,0,0,0)
  foreach ($i in 1..20) { [W]::mouse_event(1, -10, 3, 0, 0); Start-Sleep -Milliseconds 30 }
  Start-Sleep -Milliseconds 300; [W]::mouse_event(4,0,0,0,0); Start-Sleep 1
  $moved = Rect $h
  Check "dragging the header moves it" (($r.L - $moved.L) -gt 50)
  Shot "5-moved"

  # 위젯에서 누른 노트는 메모 창에서 열린다. 화면을 새로 열지 않는다.
  Clear-Content $log
  Click ($moved.L + 150) ($moved.T + 110)
  Check "widget links open in the memo window" (WaitUntil { Seen "/opened?today=1" })
  Start-Sleep 1; Shot "6-opened"
  Check "memo window comes to the front" ([W]::IsWindowVisible($m) -and [W]::GetForegroundWindow() -eq $m)
  Check "page is not reloaded" (-not (Seen "/ready-memo"))
  Check "both windows share the login" (Seen "/login-from-widget")

  # 위젯을 눌렀다 메모 창으로 돌아와도 한글이 그 자리에서 조합된다. 페이지 안에서 포커스를 다시 옮기면 증상이 사라지므로 누르기만 한다.
  function Composed { @(Get-Content $log | Where-Object { $_ -eq "/composing" }).Count }
  function TypeHangul { $before = Composed; [W]::Key(0x52, 0x13, 0); [W]::Key(0x4B, 0x25, 0); WaitUntil { (Composed) -gt $before } 1 } # ㄱ, ㅏ
  [void][W]::SetWindowPos($m, 0, 0, 0, 480, 500, 0x40); Start-Sleep 1
  Click 200 300; [void][W]::PostMessage($m, 0x50, 0, [W]::LoadKeyboardLayout("00000412", 1)); Start-Sleep 1
  $hangul = TypeHangul
  for ($i = 0; $i -lt 4 -and -not $hangul; $i++) { [W]::Key(0x15, 0x72, 1); Start-Sleep -Milliseconds 300; $hangul = TypeHangul } # 한/영 키
  Check "Korean input works" $hangul
  $lost = 0
  foreach ($i in 1..8) {
    Click ($moved.R - 60) ($moved.B - 60); Start-Sleep -Milliseconds 300
    if ([W]::GetForegroundWindow() -ne $h) { Write-Host "      widget was not clicked"; $lost++ }
    Click 200 300; Start-Sleep -Milliseconds 300
    if (-not (TypeHangul)) { $lost++ }
  }
  Write-Host "      lost $lost of 8"
  Check "Korean input survives going to the widget and back" ($lost -eq 0)
  Shot "6b-hangul"

  # 바깥 링크는 기본 브라우저로.
  $r = Rect $m; Click (($r.L + $r.R) / 2) ($r.T + 90)
  Check "outside links open in the browser" (WaitUntil { Seen "/outside" } 60)
  Start-Sleep 2; Get-Process msedge, chrome, firefox -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { [void]$_.CloseMainWindow() }

  # 이미 켜져 있을 때 또 켜면 닫아 둔 창이 다시 나온다.
  [void][W]::SetWindowPos($m, 0, 60, 40, 700, 500, 0x14); Start-Sleep 1
  [void][W]::SendMessage($m, 0x10, 0, 0); Start-Sleep 1
  $second = Start-Process $program -PassThru
  Check "second start shows the window" (WaitUntil { [W]::IsWindowVisible($m) } 10)
  Check "second start exits" ($second.WaitForExit(10000))

  # 메모 화면에서 위젯을 끄고 켠다. 화면이 지금 켜져 있는 것을 들어 알아야 첫 단추가 끄는 것이 된다.
  $old = Widget; $r = Rect $m; Clear-Content $log
  Click (($r.L + $r.R) / 2) ($r.T + 455)
  Check "the page turns the widget off" ((WaitUntil { -not [W]::IsWindowVisible($old) } 5) -and [W]::IsWindowVisible($m))
  Check "widget off is remembered" ((Seen "/told-widget:off") -and (Get-Content (Join-Path $data "settings.txt")) -contains "widget=0")
  Click (($r.L + $r.R) / 2) ($r.T + 455)
  Check "the page turns the widget on" ((WaitUntil { Seen "/ready-widget" } 30) -and [W]::IsWindowVisible((Widget)) -and (Seen "/told-widget:on"))
  Start-Sleep 1; Shot "6c-widget-on"

  # 끝냈다 켜면 제자리에 뜬다. 자동 실행이면 위젯만.
  Check "quits" (Quit)
  Clear-Content $log
  Start-Process $program -ArgumentList "--background"
  Check "starts again" (WaitUntil { Seen "/ready-widget" } 60)
  $again = Rect (Widget)
  Check "widget remembers its place" ($again.L -eq $moved.L -and $again.T -eq $moved.T)
  Check "page learns the transparency at start" (WaitUntil { Seen "/told-transparency:50" } 10)
  Check "transparency survives a restart" ([W]::Alpha((Widget)) -eq $alpha)
  Start-Sleep 7; Check "does not remind twice after a restart" ((Reminded).Count -eq 2)
  Check "starts quietly with Windows" (-not [W]::IsWindowVisible((Memo)))
  $second = Start-Process $program -PassThru; Check "memo window opens later" (WaitUntil { Seen "/ready-memo" } 30); [void]$second.WaitForExit(10000)
  $r = Rect (Memo)
  Check "memo window remembers its place" ($r.L -eq 60 -and $r.T -eq 40 -and ($r.R - $r.L) -eq 700)

  # 서버가 없을 때 켜도 서버가 돌아오면 이어진다.
  Check "quits with the window open" (Quit); Stop-Server; Start-Sleep 1
  Clear-Content $log; Start-Process $program; Start-Sleep 6; Shot "7-offline"
  Check "server is really off" (-not (Seen "/memo"))
  Clear-Content $log; $server = Start-Server
  Check "reconnects by itself" (WaitUntil { (Seen "/ready-memo") -and (Seen "/ready-widget") } 40); Shot "8-back"

  # 받은 파일을 바탕화면에 두고 눌러도 다시 설치하지 않고 창만 띄운다. 옛 버전 파일이어도 마찬가지.
  $copy = Join-Path ([Environment]::GetFolderPath("DesktopDirectory")) "CloudMemo.exe"
  $m = Memo; $before = (App).Id; $version = (Get-Item $program).VersionInfo.FileVersion; Clear-Content $log
  foreach ($file in $Exe, $Older) {
    Copy-Item $file $copy -Force; $name = if ($file -eq $Exe) { "same" } else { "older" }
    [void][W]::SendMessage($m, 0x10, 0, 0); Start-Sleep 1
    [void](Start-Process $copy -PassThru).WaitForExit(20000)
    Check "$name version on the desktop opens the window" (WaitUntil { [W]::IsWindowVisible($m) -and [W]::GetForegroundWindow() -eq $m } 10)
    Start-Sleep 4
    Check "$name version does not reinstall" ((App).Id -eq $before -and (Get-Item $program).VersionInfo.FileVersion -eq $version -and -not (Seen "/ready-memo"))
  }

  # 켜 둔 채로 다른 초대가 붙은 파일을 켜면 떠 있는 창에서 그 초대를 연다. 다시 켤 때는 열지 않는다.
  Invited "second-invite-0123456789"
  [void](Start-Process $setup -PassThru).WaitForExit(20000)
  Check "opens a second invite in the running app" ((WaitUntil { Seen "/invited-second-invite-0123456789" } 20) -and (App).Id -eq $before)
  Check "an invite is opened only once" ((WaitUntil { Seen "/ready-memo" } 20) -and -not (Test-Path (Join-Path $data "invite.txt")))
  Start-Sleep 4 # 창만 부르고 끝나는 두 번째 실행은 3초쯤 기다린다. 그 사이에 끝내면 이어서 켜진다.

  # 켜 둔 채로 새 버전을 덮어쓴다. 사용자가 지운 바로 가기는 되살리지 않고, 바탕화면에 둔 옛 파일은 새것으로 바꾼다.
  Remove-Item $icon; Copy-Item $Newer $setup -Force; $latest = (Get-Item $Newer).VersionInfo.FileVersion
  Check "update finishes" ((Start-Process $setup -PassThru).WaitForExit(40000))
  Check "update restarts the app" (WaitUntil { (App) -and (App).Id -ne $before -and (Seen "/ready-memo") } 40)
  Check "update replaces the files" ((Get-Item $program).VersionInfo.FileVersion -eq $latest)
  Check "update keeps removed shortcuts removed" (-not (Test-Path $icon))
  Check "update refreshes the copy on the desktop" ((Get-Item $copy).VersionInfo.FileVersion -eq $latest)
  Remove-Item $copy

  # 스스로 업데이트한다. 서명이 맞지 않는 파일은 받아도 켜지 않는다.
  function Installed { (Get-Item $program).VersionInfo.FileVersion }
  $next = (Get-Item $Auto).VersionInfo.FileVersion
  Check "quits before the next version appears" (Quit)
  Copy-Item $Newer (Join-Path $apps "CloudMemo.exe"); Set-Content (Join-Path $apps "windows.txt") "version=$next`nsignature=$Signature"
  Clear-Content $log; Start-Process $program
  Check "looks for a new version" (WaitUntil { Seen "/apps/CloudMemo.exe" } 60)
  [void][W]::SendMessage((Memo), 0x10, 0, 0); Start-Sleep 25
  Check "refuses a file with a wrong signature" ((Installed) -eq $latest -and (App))
  Check "quits after refusing" (Quit)

  # 메모 창을 쓰는 동안에는 바꾸지 않고, 닫으면 바꾼 뒤 위젯만 다시 띄운다.
  Copy-Item $Auto (Join-Path $apps "CloudMemo.exe") -Force
  Clear-Content $log; Start-Process $program
  Check "downloads the new version" (WaitUntil { Seen "/apps/CloudMemo.exe" } 60)
  $before = (App).Id; Start-Sleep 25
  Check "does not update while the window is open" ((Installed) -eq $latest -and (App).Id -eq $before)
  Clear-Content $log; [void][W]::SendMessage((Memo), 0x10, 0, 0)
  Check "updates itself once the window is closed" (WaitUntil { (Installed) -eq $next } 60)
  Check "comes back with the widget only" ((WaitUntil { (App) -and (App).Id -ne $before -and (Seen "/ready-widget") } 40) -and -not [W]::IsWindowVisible((Memo)))
  Check "is listed with the new version" ($next.StartsWith((Get-ItemProperty $uninstall).DisplayVersion))
  Shot "9-updated"

  # 지우기.
  Check "uninstall finishes" ((Start-Process $program -ArgumentList "--uninstall", "--quiet" -PassThru).WaitForExit(40000))
  Check "uninstall removes everything" (WaitUntil { try { -not ((App) -or (Test-Path $menu) -or (Test-Path $uninstall) -or (Test-Path $program) -or (Test-Path $data) -or (RunKey).CloudMemo) } catch { $false } } 30)
} finally {
  App | Stop-Process -Force
  Stop-Server
  foreach ($process in $cover, $server) { if ($process -and -not $process.HasExited) { Stop-Process $process -Force } }
}
if ($script:failed) { Write-Host "$script:failed check(s) failed"; exit 1 }
Write-Host "ALL CHECKS PASSED"
