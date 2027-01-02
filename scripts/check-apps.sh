#!/usr/bin/env bash
# The app files in web/public/apps must be built from the current desktop/, mac/ and android/ and be intact.
# Installed apps update themselves from these files, so a forgotten build would never reach them.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/app-source.sh
apps=web/public/apps
value() { grep "^$2=" "$apps/$1.txt" | cut -d= -f2-; }
failed=0
fail() { echo "FAIL $*"; failed=1; }

for pair in windows:desktop mac:mac android:android; do
  if [ "$(value "${pair%%:*}" source)" != "$(app_source "${pair##*:}")" ]; then
    fail "${pair##*:}/ changed after its app file was built. Run scripts/build-apps.sh and commit web/public/apps (docs/APP_UPDATES.md)."
  fi
done
[ "$(value android sha256)" = "$(sha256sum "$apps/CloudMemo.apk" | cut -d' ' -f1)" ] || fail "CloudMemo.apk does not match android.txt"

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
python3 - "$work/key.der" <<'PY'
# The public key inside the app (a bare RSA modulus) as a DER file for openssl.
import base64, re, sys
def der(tag, body):
    size = len(body)
    head = bytes([size]) if size < 128 else (lambda b: bytes([128 + len(b)]) + b)(size.to_bytes((size.bit_length() + 7) // 8, "big"))
    return bytes([tag]) + head + body
modulus = base64.b64decode(re.search(r"<UpdateKey[^>]*>([^<]+)<", open("desktop/CloudMemo.csproj", encoding="utf-8").read()).group(1))
key = der(0x30, der(2, b"\0" + modulus) + der(2, b"\1\0\1"))
rsa = bytes.fromhex("300d06092a864886f70d0101010500")
open(sys.argv[1], "wb").write(der(0x30, rsa + der(3, b"\0" + key)))
PY
# The Windows app and the Mac app trust the same key.
for pair in windows:CloudMemo.exe mac:CloudMemo-mac.zip; do
  value "${pair%%:*}" signature | base64 -d > "$work/signature"
  openssl dgst -sha256 -verify "$work/key.der" -keyform DER -signature "$work/signature" "$apps/${pair##*:}" >/dev/null \
    || fail "${pair##*:} is not signed with the key the app trusts"
done
[ "$failed" = 0 ] && echo "app files are current: Windows $(value windows version), Mac $(value mac version), Android $(value android version)"
exit "$failed"
