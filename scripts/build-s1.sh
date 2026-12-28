#!/bin/bash
# Compile just the S1 helper. Headers and linked runtimes must be from the
# same node-llama-cpp release. No external build tree or model downloads.
set -euo pipefail
umask 077
output="$1"
work="$(mktemp -d "${TMPDIR:-/tmp}/tess-s1-build.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
node -e 'if(require("./node_modules/node-llama-cpp/package.json").version!=="3.22.5")process.exit(1)'
src=node_modules/node-llama-cpp/llama/gitRelease.bundle
rev=f82e6e1e869a807611ba8090edebf5d4a9248763
git -c pack.threads=1 -c index.threads=1 clone --quiet --bare --no-tags "$src" "$work/git"
git --git-dir="$work/git" archive "$rev" include ggml/include LICENSE | tar -xf - -C "$work"
opts=(-std=c++17 -O2 -DNDEBUG "-I$work/include" "-I$work/ggml/include" src/mac/s1/Worker.cpp -o "$output")
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)
    libs='node_modules/@node-llama-cpp/mac-arm64-metal/bins/mac-arm64-metal'
    xcrun clang++ -arch arm64 -mmacosx-version-min=14.0 "${opts[@]}" \
      "$libs/libllama.metal.v1.0.0.dylib" "$libs/libggml.metal.v1.0.0.dylib" "$libs/libggml-base.dylib" \
      -Wl,-rpath,"@executable_path/../Resources/$libs"
    xcrun strip -S -x "$output"
    codesign --force -s - --identifier local.tessvoice.s1 "$output"
    codesign --verify --strict "$output"
    ;;
  Linux-x86_64)
    libs="$PWD/node_modules/@node-llama-cpp/linux-x64/bins/linux-x64"
    c++ "${opts[@]}" -L"$libs" -Wl,-rpath,"$libs" \
      -l:libllama.v1.0.0.so -l:libggml.v1.0.0.so -l:libggml-base.so
    ;;
  *) echo 'No tested native S1 engine for this platform.' >&2; exit 1 ;;
esac
if [[ -n "${2:-}" ]]; then install -m 644 "$work/LICENSE" "$2"; fi
