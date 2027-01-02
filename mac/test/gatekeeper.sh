#!/usr/bin/env bash
# 참고용 시험: 인터넷에서 받은 표시가 붙은 앱을 맥이 막을 때, 설정의 "그래도 열기"로 여는 길을 그대로 가 본다.
#   mac/test/gatekeeper.sh OUT     (OUT/build 에 --testing 으로 만든 앱)
set -u
out=$(cd "$1" && pwd)
here=$(cd "$(dirname "$0")" && pwd)
pass='Gate-keeper-0102'
shot() { screencapture -x -t jpg "$out/$1.jpg"; sips -Z 1400 -s formatOptions 45 "$out/$1.jpg" >/dev/null 2>&1; echo "SHOT $1 $(base64 -i "$out/$1.jpg" | tr -d '\n')"; }
ui() { osascript "$here/ui.applescript" "$@" 2>&1 | cut -c1-300 | head -120; }
state() {
  echo "--- $1"
  pgrep -fl CloudMemo | cut -c1-200 || echo "  not running"
  [ -f /tmp/cloudmemo-test/log.txt ] && sed 's/^/  app /' /tmp/cloudmemo-test/log.txt
  [ -f "$out/requests.log" ] && tail -5 "$out/requests.log" | sed 's/^/  request /'
}

sw_vers -productVersion; spctl --status
swiftc -O "$here/gate.swift" -o "$out/gate" && echo "screen $("$out/gate" size)"
gate() { "$out/gate" "$@"; }
# 맥의 암호를 묻는 창에 답할 수 있게, 이 시험용 맥의 암호를 정한다.
sudo sysadminctl -resetPasswordFor runner -newPassword "$pass" 2>&1 | tail -2
dscl . -authonly runner "$pass" && echo "password works"
mkdir -p "$out/apps"
node "$here/../../desktop/test/server.cjs" "$out/requests.log" "$out/apps" &
server=$!

# 브라우저가 받은 것처럼: 쪽지를 넣고, 내려받기 폴더에 풀고, 인터넷에서 받은 표시를 붙인다.
cp "$out/build/CloudMemo-mac.zip" "$out/Cloud Memo.zip"
python3 - "$out/Cloud Memo.zip" <<'PY'
import sys, zipfile
note = '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CloudMemoAddress</key><string>http://127.0.0.1:8099</string><key>CloudMemoInvite</key><string>gate-invite-0123456789</string></dict></plist>\n'
with zipfile.ZipFile(sys.argv[1], "a") as z: z.writestr("Cloud Memo.app/Contents/Resources/ko.lproj/locversion.plist", note)
PY
rm -rf "$HOME/Downloads/Cloud Memo.app"
ditto -x -k "$out/Cloud Memo.zip" "$HOME/Downloads"
app="$HOME/Downloads/Cloud Memo.app"
xattr -r -w com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;$(uuidgen)" "$app"
codesign --verify --deep --strict "$app" && echo "seal ok"
spctl --assess --type execute -vv "$app" 2>&1 | head -3

echo "=== 1. open it"
open "$app" &
sleep 8
shot g1-blocked
ui dump CoreServicesUIAgent
r=$(ui press CoreServicesUIAgent Done); echo "press Done: $r"
[ "$r" = pressed ] || { gate click 0.442 0.442; echo "clicked where Done is"; }
sleep 3
shot g1b-after-done
state "after Done"

echo "=== 2. System Settings > Privacy & Security"
open "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Security"
sleep 8
gate click 0.6 0.55 2>/dev/null; gate scroll -200; sleep 1; gate scroll -200; sleep 2
shot g2-settings
ui dump "System Settings" | grep -iE "window|elements|open|cloud|block|anyway|error" | head -40
r=$(ui press "System Settings" "Open Anyway"); echo "press Open Anyway: $r"
sleep 4
shot g3-after-open-anyway
for p in "System Settings" CoreServicesUIAgent SecurityAgent coreautha UserNotificationCenter; do ui dump "$p" | grep -iE "window|elements|not running|open|cloud|anyway|trash|done|cancel|password|text field|error" | head -25; done

echo "=== 3. the second question"
for p in CoreServicesUIAgent "System Settings"; do r=$(ui press "$p" "Open Anyway"); echo "press Open Anyway in $p: $r"; [ "$r" = pressed ] && break; done
sleep 4
shot g4-password
for p in SecurityAgent coreautha "System Settings" CoreServicesUIAgent; do ui dump "$p" | grep -iE "window|elements|not running|password|text field|button|error" | head -20; done

echo "=== 4. the Mac's password"
gate type "$pass"; sleep 1; shot g4b-typed; gate key 36
sleep 12
shot g5-opened
state "after the password"
ls -d "/Applications/Cloud Memo.app" 2>&1
xattr -l "/Applications/Cloud Memo.app" 2>&1 | cut -c1-120
xattr -l "$app" 2>&1 | cut -c1-120

echo "=== 5. quit and open the installed one again: it must not ask again"
pkill -f "Cloud Memo.app/Contents/MacOS/CloudMemo"; sleep 3
open "/Applications/Cloud Memo.app"; sleep 8
shot g6-again
state "opened again"
kill $server
pkill -f "Cloud Memo.app/Contents/MacOS/CloudMemo"
exit 0
