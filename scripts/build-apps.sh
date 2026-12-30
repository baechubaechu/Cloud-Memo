#!/usr/bin/env bash
# Build the Windows and Android apps, sign them and put them in web/public/apps, where installed apps
# look for a new version (docs/APP_UPDATES.md). Commit the result together with the source change.
#
#   scripts/build-apps.sh --keys DIR [--only windows|android] [--address https://memo.example.org --out DIR]
#
#   --keys     folder with windows-app/signing/update-key.pem and android-app/signing/{cloudmemo.jks,password.txt}
#   --only     build just one app and leave the other one's file and version as they are
#   --address  also build the files a person installs by hand the first time, with this address inside.
#              They go to --out and never into the repository, which is public.
# Needs: .NET SDK 8, JDK 17, Android SDK (ANDROID_HOME), openssl.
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
case "$ONLY" in ""|windows|android) ;; *) echo "--only takes windows or android" >&2; exit 2 ;; esac
if [ -n "$ADDRESS" ] && [ -z "$OUT" ]; then echo "--address needs --out" >&2; exit 2; fi
WINDOWS_KEY="$KEYS/windows-app/signing/update-key.pem"
ANDROID_KEY="$KEYS/android-app/signing/cloudmemo.jks"
ANDROID_PASSWORD=$(tr -d '\r\n' < "$KEYS/android-app/signing/password.txt")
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
if want android; then
  mv "$work/CloudMemo.apk" "$apps/"
  printf 'version=%s\nsha256=%s\nsource=%s\n' "$android_version" \
    "$(sha256sum "$apps/CloudMemo.apk" | cut -d' ' -f1)" "$(app_source android)" > "$apps/android.txt"
fi
scripts/check-apps.sh
