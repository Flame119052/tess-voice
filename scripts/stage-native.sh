#!/bin/bash
# Called in the extracted build directory. Never run npm in the final bundle.
set -euo pipefail
umask 077
export OMP_NUM_THREADS=1 GOMAXPROCS=1 RAYON_NUM_THREADS=1
export NODE_LLAMA_CPP_SKIP_DOWNLOAD=true npm_config_maxsockets=3
app="$1"
[[ ! -e "$app" && "$app" = /*/"Tess Voice.app" ]] || { echo 'Provide a new absolute staging path ending in /Tess Voice.app'; exit 1; }
# shellcheck source=scripts/mac-signing.sh
source scripts/mac-signing.sh
signer="$(tess_certificate_id "${TESS_VOICE_SIGNING_IDENTITY:-}")" || {
  echo 'Use Install Tess Voice.command or pass a Keychain certificate fingerprint in TESS_VOICE_SIGNING_IDENTITY.' >&2
  exit 1
}
[[ "$(node -p 'process.platform+"-"+process.arch+"-"+process.version')" == darwin-arm64-v24.19.0 ]]
node_bin="$(node -p 'process.execPath')"
helpers="$app/Contents/Helpers"
resources="$app/Contents/Resources"
main="$app/Contents/MacOS/Tess Voice"
mkdir -p "$resources"/{assets,scripts,dist/src} "$helpers" "$(dirname "$main")"
cp assets/native-info.plist "$app/Contents/Info.plist"
if [[ -n "${TESS_INSTALL_DIGEST:-}" ]]; then
  printf '%s\n' "$TESS_INSTALL_DIGEST" > "$resources/installer.sha256"
fi
cp assets/trayTemplate.png "$resources/"
cp assets/cohere-ane.json "$resources/assets/"
cp -R assets/notices "$resources/assets/"
mkdir -p "$resources/training" "$resources/docs"
cp training/{__init__,__main__,head,lessons,local,test_tune,tune}.py training/requirements.txt "$resources/training/"
cp docs/{fine-tuning,learning}.md "$resources/docs/"
cp scripts/{ane-model.mjs,synthetic-lessons.py} "$resources/scripts/"
cp scripts/mac-update.mjs "$resources/scripts/"
cp update.json "$resources/"
cp package.json "$resources/"
cp -R dist/src/{formatting,learning,main,recognition,shared,desktop} "$resources/dist/src/"
rm -f "$resources"/dist/src/main/{index,windows}.js
icon="$(mktemp -d "${TMPDIR:-/tmp}/tess-icon.XXXXXXXX")/Voice.iconset"
mkdir -p "$icon"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" assets/app.png --out "$icon/icon_${size}x$size.png" >/dev/null
  sips -z $((2*size)) $((2*size)) assets/app.png --out "$icon/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil --convert icns -o "$resources/Voice.icns" "$icon"
rm -rf -- "$(dirname "$icon")"
echo 'Building the native Mac host…'
nice -n 8 bash scripts/build-native.sh "$main"
if [[ -n "${TESS_ANE_WORKER:-}" ]]; then
  codesign --verify --strict "$TESS_ANE_WORKER"
  install -m 755 "$TESS_ANE_WORKER" "$helpers/tess-ane"
elif [[ "${TESS_NO_ANE:-0}" != 1 ]]; then
  echo 'Building the optional Apple Neural Engine worker…'
  nice -n 8 bash scripts/build-ane.sh "$helpers/tess-ane"
fi

echo 'Installing the two local speech engines…'
if [[ "${TESS_REUSE_DEPS:-0}" != 1 ]]; then
  nice -n 10 npm ci --no-fund --no-audit --ignore-scripts --omit=dev --include=optional --loglevel=error
fi
# Only production packages. Keep runtime code, Metal binaries and notices.
for required in @node-llama-cpp/mac-arm64-metal @transcribe-cpp/darwin-arm64-metal node-llama-cpp transcribe-cpp zod; do
  test -d "node_modules/$required" || { echo "Missing native package $required"; exit 1; }
done
if [[ "${TESS_BUILD_S1:-1}" == 1 ]]; then
  echo 'Building the lightweight local language worker…'
  nice -n 8 bash scripts/build-s1.sh "$helpers/tess-s1" "$resources/assets/notices/llama.cpp.LICENSE"
fi
if [[ "${TESS_BUILD_NANO:-1}" == 1 ]]; then
  echo 'Building the lightweight local speech worker…'
  nice -n 8 bash scripts/build-nano.sh "$helpers/tess-nano"
fi
copy="$resources/node_modules"
cp -R node_modules "$copy"
rm -rf -- "$copy/.bin" "$copy/typescript" "$copy/@types" "$copy/zod/src" "$copy/node-llama-cpp/llama/gitRelease.bundle" \
  "$copy/node-llama-cpp/llama/llama.cpp" "$copy/node-llama-cpp/docs"
find "$copy" -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.cts' -o -name '*.d.mts' \) -delete
install -m 755 "$node_bin" "$helpers/tess-engine"
# Strip private symbol tables only from our copied executable. Dynamic Node
# symbols used by the speech addons remain available.
codesign --remove-signature "$helpers/tess-engine" 2>/dev/null || true
xcrun strip -S -x "$helpers/tess-engine"
if [[ -f "$(dirname "$node_bin")/../LICENSE" ]]; then
  cp "$(dirname "$node_bin")/../LICENSE" "$resources/assets/notices/node.LICENSE"
elif [[ -f "${TESS_NODE_LICENSE:-}" ]]; then
  cp "$TESS_NODE_LICENSE" "$resources/assets/notices/node.LICENSE"
fi
find "$copy" -type f \( -name '*.node' -o -name '*.dylib' -o -name '*.so' \) -print0 | while IFS= read -r -d '' binary; do
  codesign --force -s - "$binary"
done
codesign --force -s - --identifier local.tessvoice.engine "$helpers/tess-engine"
tess_sign_host "$app" assets/native-entitlements.plist "$signer"
codesign --verify --deep --strict "$app"
codesign -d --entitlements - --xml "$app" > "$app.signed.plist"
test "$(/usr/libexec/PlistBuddy -c 'Print :com.apple.security.device.audio-input' "$app.signed.plist")" = true
rm -f "$app.signed.plist"
"$helpers/tess-engine" --version
if [[ "${TESS_COMPRESS:-1}" == 1 ]]; then
  # APFS clones otherwise skip compression. Verify the signed copy before
  # replacing the staged bundle. The GGUF weights are separate and unchanged.
  staging="$(mktemp -d "$(dirname "$app")/compression.XXXXXXXX")"
  compact="$staging/Tess Voice.app"
  if /usr/bin/nice -n 12 /usr/bin/ditto --noclone --hfsCompression "$app" "$compact" &&
      codesign --verify --deep --strict "$compact" &&
      [[ "$(du -sk "$compact" | cut -f1)" -lt "$(du -sk "$app" | cut -f1)" ]]; then
    mv "$app" "$staging/plain.app"
    mv "$compact" "$app" || { mv "$staging/plain.app" "$app"; exit 1; }
  fi
  rm -rf -- "$staging"
fi
du -sh "$app" "$helpers/tess-engine" "$copy"
