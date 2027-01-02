#!/usr/bin/env bash
# Build the Windows and Android apps, sign them and put them in web/public/apps, where installed apps
# look for a new version (docs/APP_UPDATES.md). Commit the result together with the source change.
# The Mac app can only be built on a Mac: the "Mac app" workflow builds it and commits the file, and this
# script signs what it finds (--only mac when nothing else changed).
#
#   scripts/build-apps.sh --keys DIR [--only windows|android|mac] [--address https://memo.example.org --out DIR]
#
#   --keys     folder with windows-app/signing/update-key.pem and android-app/signing/{cloudmemo.jks,password.txt}
#   --only     build just one app and leave the others' files and versions as they are
#   --address  also build the files a person installs by hand the first time, with this address inside.
#              They go to --out and never into the repository, which is public.
# Needs: .NET SDK 8, JDK 17, Android SDK (ANDROID_HOME), openssl, python3 (only openssl and python3 for --only mac).
set -euo pipefail
cd "$(dirname "$0")/.."
KEYS= ADDRESS= OUT= ONLY=
while [ $# -gt 0 ]; do
  case "$1" in
    --keys) KEYS=$2 ;; --address) ADDRESS=$2 ;; --out) OUT=$2 ;; --only) ONLY=$2 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift 2
done
[ -n "$KEYS" ] || { echo "--keys is required" >&2; exit 2; }
case "$ONLY" in ""|windows|android|mac) ;; *) echo "--only takes windows, android or mac" >&2; exit 2 ;; esac
if [ -n "$ADDRESS" ] && [ -z "$OUT" ]; then echo "--address needs --out" >&2; exit 2; fi
WINDOWS_KEY="$KEYS/windows-app/signing/update-key.pem"
ANDROID_KEY="$KEYS/android-app/signing/cloudmemo.jks"
. scripts/app-source.sh

apps=web/public/apps
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$apps"

now=$(date +%s)
windows_version="1.3.$((now / 86400 - 18262)).$((now % 86400 / 60))"   # days since 2020-01-01, minute of the day (UTC)
android_version=$(((now - 1767225600) / 60))                            # minutes since 2026-01-01

build_windows() {  # $1 = address, $2 = file
  dotnet build desktop -c Release -o "$work/windows" -p:Version="$windows_version" -p:DefaultAddress="$1" -v quiet -nologo
  cp "$work/windows/CloudMemo.exe" "$2"
}
build_android() {  # $1 = address, $2 = file
  ANDROID_PASSWORD=$(tr -d '\r\n' < "$KEYS/android-app/signing/password.txt")
  (cd android && ./gradlew --no-daemon -q assembleRelease -PappVersion="$android_version" -PdefaultAddress="$1" \
    -Pkeystore="$(realpath "$ANDROID_KEY")" -PkeystorePassword="$ANDROID_PASSWORD" -PkeyAlias=cloudmemo)
  cp android/app/build/outputs/apk/release/app-release.apk "$2"
}

# An installed app already knows its address, so the published files carry none.
want() { [ -z "$ONLY" ] || [ "$ONLY" = "$1" ]; }
if want windows; then build_windows "" "$work/CloudMemo.exe"; fi
if want android; then build_android "" "$work/CloudMemo.apk"; fi
if [ -n "$ADDRESS" ]; then
  mkdir -p "$OUT"
  if want windows; then build_windows "$ADDRESS" "$OUT/CloudMemo.exe"; fi
  if want android; then build_android "$ADDRESS" "$OUT/CloudMemo.apk"; fi
fi

if want windows; then
  mv "$work/CloudMemo.exe" "$apps/"
  printf 'version=%s\nsignature=%s\nsource=%s\n' "$windows_version" \
    "$(openssl dgst -sha256 -sign "$WINDOWS_KEY" "$apps/CloudMemo.exe" | base64 -w0)" "$(app_source desktop)" > "$apps/windows.txt"
fi
if want mac; then
  # The workflow leaves the commit it built from. Sign only a file that was built from the mac/ that is here now.
  value() { grep "^$1=" "$apps/mac.txt" | cut -d= -f2- || true; }   # the line is not there once the file is signed
  built=$(value commit)
  if [ -n "$built" ]; then
    git diff --quiet "$built" -- mac ':!mac/test' ':!mac/*.md' \
      || { echo "mac/ changed after the Mac app was built. Run the \"Mac app\" workflow with publish again (docs/APP_UPDATES.md)." >&2; exit 1; }
  elif [ "$(value source)" != "$(app_source mac)" ]; then
    echo "The Mac app is older than mac/. Run the \"Mac app\" workflow with publish, pull, and run this again (docs/APP_UPDATES.md)." >&2; exit 1
  fi
  mac_version=$(unzip -p "$apps/CloudMemo-mac.zip" "Cloud Memo.app/Contents/Info.plist" \
    | python3 -c 'import plistlib, sys; print(plistlib.loads(sys.stdin.buffer.read())["CFBundleVersion"])')
  printf 'version=%s\nsignature=%s\nsource=%s\n' "$mac_version" \
    "$(openssl dgst -sha256 -sign "$WINDOWS_KEY" "$apps/CloudMemo-mac.zip" | base64 -w0)" "$(app_source mac)" > "$apps/mac.txt"
  if [ -n "$ADDRESS" ]; then
    # The address goes into the app the way the browser puts it there (web/src/lib/macApp.ts).
    python3 - "$apps/CloudMemo-mac.zip" "$OUT/Cloud Memo.zip" "$ADDRESS" <<'PY'
import plistlib, shutil, sys, time, zipfile
source, target, address = sys.argv[1:]
shutil.copyfile(source, target)
note = zipfile.ZipInfo("Cloud Memo.app/Contents/Resources/ko.lproj/locversion.plist", time.localtime()[:6])
note.external_attr = 0o100644 << 16
with zipfile.ZipFile(target, "a") as app:
    app.writestr(note, plistlib.dumps({"CloudMemoAddress": address}))
PY
  fi
fi
if want android; then
  mv "$work/CloudMemo.apk" "$apps/"
  printf 'version=%s\nsha256=%s\nsource=%s\n' "$android_version" \
    "$(sha256sum "$apps/CloudMemo.apk" | cut -d' ' -f1)" "$(app_source android)" > "$apps/android.txt"
fi
scripts/check-apps.sh
