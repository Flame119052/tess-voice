#!/bin/bash
set -euo pipefail
out="$1"
work="$(mktemp -d "${TMPDIR:-/tmp}/tv-link.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$(dirname "$out")"
for part in src/desktop/AXTarget.m src/mac/app/TVKeys.m src/mac/app/EditorPaste.m src/mac/app/InsertionCheck.m; do
  xcrun clang -DTESS_NATIVE=1 -Os -fobjc-arc -fblocks -target arm64-apple-macosx14.0 -c "$part" -o "$work/$(basename "$part").o"
done
xcrun clang -std=c11 -O2 -target arm64-apple-macosx14.0 -c src/mac/app/MeetingMix.c -o "$work/MeetingMix.o"
options=(-parse-as-library -swift-version 5 -target arm64-apple-macosx14.0 -module-name TessVoice
  -import-objc-header src/mac/app/AppBridge.h -num-threads 1 -j 1)
# The selected SDK can be older than the installed Swift toolchain.
sdk="$(xcrun --sdk macosx --show-sdk-version)"
if (( ${sdk%%.*} >= 26 )); then
  options+=(-D TESS_GLASS_SDK)
fi
if [[ "${TESS_TYPECHECK:-0}" == 1 ]]; then
  xcrun swiftc "${options[@]}" -typecheck src/mac/app/*.swift
  exit
fi
xcrun swiftc "${options[@]}" -Osize -whole-module-optimization \
  -framework AppKit -framework CoreGraphics -framework Foundation -framework QuartzCore \
  -framework CoreMedia -framework AVFoundation -framework Accelerate -framework ScreenCaptureKit -framework CoreAudio \
  -framework ApplicationServices -framework Carbon -framework ServiceManagement \
  src/mac/app/*.swift "$work"/*.o -o "$out"
