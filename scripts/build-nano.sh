#!/bin/bash
# Keep the C header and packaged dylib in lockstep. Only the tiny helper
# ships in the application. No compilation or downloads at dictation time.
set -euo pipefail
umask 077
output="$1"
work="$(mktemp -d "${TMPDIR:-/tmp}/tess-nano-build.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
node -e 'if(require("./node_modules/transcribe-cpp/package.json").version!=="0.6.0")process.exit(1)'
if [[ -f "${TESS_TRANSCRIBE_HEADER:-}" ]]; then
  cp "$TESS_TRANSCRIBE_HEADER" "$work/transcribe.h"
else
  curl -fsSL --retry 2 --max-time 40 https://raw.githubusercontent.com/handy-computer/transcribe.cpp/v0.6.0/include/transcribe.h -o "$work/transcribe.h"
fi
echo "0805c6208f32446bb9fea011861062c6557ca035c9d939146dd42b0c0a5b7312  $work/transcribe.h" | shasum -a 256 -c -
opts=(-std=c++17 -O2 -DNDEBUG "-I$work" src/mac/nano/Worker.cpp -o "$output")
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)
    libs='node_modules/@transcribe-cpp/darwin-arm64-metal'
    xcrun clang++ -arch arm64 -mmacosx-version-min=14.0 "${opts[@]}" "$libs/libtranscribe.dylib" \
      -Wl,-rpath,"@executable_path/../Resources/$libs"
    xcrun strip -S -x "$output"
    codesign --force -s - --identifier local.tessvoice.nano "$output"
    codesign --verify --strict "$output"
    ;;
  Linux-x86_64)
    libs="$PWD/node_modules/@transcribe-cpp/linux-x64-cpu-vulkan"
    c++ "${opts[@]}" -L"$libs" -Wl,-rpath,"$libs" -ltranscribe
    ;;
  *) echo 'No tested native Nano engine for this platform.' >&2; exit 1 ;;
esac
