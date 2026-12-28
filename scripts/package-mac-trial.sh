#!/bin/bash
# Build the small native installer without any personal data or model binaries.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d "${TMPDIR:-/tmp}/tess-mac.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
trial="$work/Tess Voice"
mkdir -p "$trial/Resources" release
install -m 755 scripts/install-mac.command "$trial/Install Tess Voice.command"
install -m 644 scripts/mac-install-location.sh "$trial/Resources/mac-install-location.sh"
install -m 644 scripts/{prepare-update,finish-update}.sh "$trial/Resources/"
# Keep the host entry point at its normal path so worker and installer URLs
# still resolve. One file avoids hundreds of module opens on every launch.
mkdir -p "$work/dist/src"
cp -R dist/src/main "$work/dist/src/"
node_modules/.bin/esbuild dist/src/main/mac-service.js --target=node24 --bundle \
  --platform=node --format=esm --minify --legal-comments=inline --outfile="$work/dist/src/main/mac-service.js"
ffmpeg -v error -threads 1 -filter_threads 1 -f lavfi \
  -i "flite=text='Hello there. I would like to schedule a meeting for tomorrow afternoon.':voice=slt" \
  -ar 16000 -ac 1 -f f32le "$work/speech.f32le"
tar -czf "$trial/Resources/trial.tar.gz" package.json package-lock.json \
  dist/src/{learning,recognition,desktop,formatting,shared} assets \
  scripts/{build-native.sh,build-ane.sh,build-s1.sh,build-nano.sh,stage-native.sh,mac-signing.sh,prepare-pair.mjs,test-pair.mjs,check-s1.mjs,check-nano.mjs,ane-model.mjs,test-ane.mjs,footprint.mjs,footprint-macos.c,synthetic-lessons.py} \
  scripts/{mac-update.mjs,bench-personal.mjs,practice-fixtures.mjs,check-practice.mjs,bench-dictation.mjs,bench-previews.mjs,score-voice.mjs} \
  src/desktop/{AXTarget.m,AXTarget.h,Hotkey.h} src/mac/{app,ane,s1,nano} \
  docs/{fine-tuning,learning}.md training/{__init__,__main__,head,lessons,local,test_tune,tune}.py training/requirements.txt \
  -C "$work" dist/src/main speech.f32le
mkdir "$work/stamp"
tar -xzf "$trial/Resources/trial.tar.gz" -C "$work/stamp"
node scripts/mac-release.mjs stamp "$work/stamp"
tar -czf "$trial/Resources/trial.tar.gz" -C "$work/stamp" assets dist package.json package-lock.json scripts src docs training speech.f32le update.json
# A one-time signing migration may reuse a known, verified local build. Limit
# it to the exact two payloads, and only if all application inputs agree.
if [[ -n "${TESS_SIGNING_BASE_ZIP:-}${TESS_SIGNING_BASE_CDHASH:-}" ]]; then
  [[ -f "${TESS_SIGNING_BASE_ZIP:-}" && "${TESS_SIGNING_BASE_CDHASH:-}" =~ ^[a-f0-9]{40}$ ]] || exit 1
  unzip -p "$TESS_SIGNING_BASE_ZIP" 'Tess Voice/Resources/trial.tar.gz' > "$work/old.tar.gz"
  mkdir "$work/old" "$work/new"
  tar -xzf "$work/old.tar.gz" -C "$work/old"
  tar -xzf "$trial/Resources/trial.tar.gz" -C "$work/new"
  # Only the two installer-side signing scripts may differ.
  for tree in "$work/old" "$work/new"; do
    rm -f "$tree/scripts/mac-signing.sh" "$tree/scripts/stage-native.sh"
  done
  diff -qr "$work/old" "$work/new"
  printf '%s %s %s\n' "$(shasum -a 256 < "$trial/Resources/trial.tar.gz" | cut -d' ' -f1)" \
    "$(shasum -a 256 < "$work/old.tar.gz" | cut -d' ' -f1)" "$TESS_SIGNING_BASE_CDHASH" \
    > "$trial/Resources/signing-upgrade"
fi
output="$PWD/release/tess-voice-Mac.zip"
(cd "$work" && zip -qr -0 trial.zip "Tess Voice")
mv "$work/trial.zip" "$output"
echo "$output"
