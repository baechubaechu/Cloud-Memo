#!/usr/bin/env bash
# Build "Cloud Memo.app" and CloudMemo-mac.zip. Needs macOS with the Xcode command line tools (docs/APP_UPDATES.md).
#
#   mac/build.sh OUT [--version 1.2.3] [--update-key BASE64] [--testing]
#
#   --version     default: from the time of the build, so a later build is always newer
#   --update-key  public key that signs new versions. Default: the one the Windows app trusts (desktop/CloudMemo.csproj)
#   --testing     include the test hook (mac/Sources/TestHook.swift)
set -euo pipefail
mkdir -p "$1"
out=$(cd "$1" && pwd); shift
cd "$(dirname "$0")"
now=$(date +%s)
version="1.$((now / 86400 - 18262)).$((now % 86400 / 60))"   # days since 2020-01-01, minute of the day (UTC)
key=$(sed -n 's|.*<UpdateKey[^>]*>\([^<]*\)<.*|\1|p' ../desktop/CloudMemo.csproj)
flags=()
while [ $# -gt 0 ]; do
  case "$1" in
    --version) version=$2; shift ;; --update-key) key=$2; shift ;; --testing) flags+=(-D TESTING) ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
[ -n "$key" ] || { echo "no update key" >&2; exit 1; }

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
app="$out/Cloud Memo.app"
rm -rf "$app" "$out/CloudMemo-mac.zip"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/ko.lproj"

# One program for both kinds of Mac.
for arch in arm64 x86_64; do
  swiftc -O -swift-version 5 -suppress-warnings -target "$arch-apple-macos12.0" -module-name CloudMemo ${flags[@]+"${flags[@]}"} Sources/*.swift -o "$work/$arch"
done
lipo -create "$work/arm64" "$work/x86_64" -output "$app/Contents/MacOS/CloudMemo"
strip -x "$app/Contents/MacOS/CloudMemo"

sed -e "s|@VERSION@|$version|g" -e "s|@UPDATE_KEY@|$key|" Info.plist > "$app/Contents/Info.plist"
printf 'APPL????' > "$app/Contents/PkgInfo"
printf '"CFBundleDisplayName" = "Cloud Memo";\n"CFBundleName" = "Cloud Memo";\n' > "$app/Contents/Resources/ko.lproj/InfoPlist.strings"
mkdir "$work/app.iconset"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" icon.png --out "$work/app.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size * 2))" "$((size * 2))" icon.png --out "$work/app.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$work/app.iconset" -o "$app/Contents/Resources/app.icns"

# Without a paid Apple developer account the app carries only this "ad hoc" signature: Apple silicon needs one to run
# anything, and it seals the files so that a damaged download is noticed.
codesign --force --sign - --timestamp=none "$app"
codesign --verify --deep --strict "$app"
(cd "$out" && ditto -c -k --norsrc --noextattr --noqtn --keepParent "Cloud Memo.app" CloudMemo-mac.zip)
echo "built $version: $out/CloudMemo-mac.zip ($(stat -f %z "$out/CloudMemo-mac.zip") bytes)"
