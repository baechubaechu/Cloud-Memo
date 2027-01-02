#!/usr/bin/env bash
# Compile the Mac program (needs macOS with Xcode). Everything around it is put together by scripts/mac-bundle.sh, which runs anywhere.
#   mac/compile.sh OUT [extra swiftc flags]
set -euo pipefail
cd "$(dirname "$0")"
out=$1; shift
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
for arch in arm64 x86_64; do
  swiftc -O -swift-version 5 -target "$arch-apple-macos13.0" -module-name CloudMemo "$@" Sources/*.swift -o "$work/$arch"
done
lipo -create "$work/arm64" "$work/x86_64" -output "$out"
strip -x "$out"
