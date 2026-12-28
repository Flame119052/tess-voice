#!/bin/bash
# Compile only FluidAudio's Cohere implementation and half-precision conversion.
# It has no package manager or external runtime dependencies.
set -euo pipefail
out="$1"
work="$(mktemp -d "${TMPDIR:-/tmp}/tess-ane.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
curl -fsSL --retry 3 'https://codeload.github.com/FluidInference/FluidAudio/tar.gz/refs/tags/v0.18.8' -o "$work/engine.tgz"
echo "61bf5ddd3128b695c5a59ed4a24b2b58f68c2625fe13da4119d47c27b34147fd  $work/engine.tgz" | shasum -a 256 -c -
base="FluidAudio-0.18.8/Sources/FluidAudio"
tar -xzf "$work/engine.tgz" -C "$work" "$base/ASR/Cohere" "$base/Shared/Float16Conversion.swift"
mkdir -p "$(dirname "$out")"
xcrun swiftc -swift-version 5 -parse-as-library -Osize -whole-module-optimization -num-threads 1 -j 1 \
  -target arm64-apple-macosx14.0 -module-name TessNeuralSpeech \
  -framework CoreML -framework Accelerate -framework CoreVideo \
  "$work/$base/ASR/Cohere/"*.swift "$work/$base/Shared/Float16Conversion.swift" \
  src/mac/ane/*.swift -o "$out"
codesign --force -s - "$out"
