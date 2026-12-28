#!/bin/bash
# Called only from the verified release archive, in a private staging directory.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
original="$1"
stage="$2"
mode="$3"
payload="$stage/Tess Voice/Resources/trial.tar.gz"
app="$stage/Tess Voice.app"
[[ -O "$stage" && ! -L "$stage" && ! -e "$app" && ! -L "$app" && -O "$original" && ! -L "$original" ]]
mkdir "$stage/source"
cd "$stage/source"
tar -xzf "$payload"
# shellcheck source=scripts/mac-signing.sh
source scripts/mac-signing.sh
prior="$(tess_voice_signer "$original")"
signer="$(tess_resolve_identity "$prior" "")"
[[ "$prior" == "$signer" ]]
codesign -d --verbose=4 "$original" 2>&1 | sed -n 's/^CDHash=//p' > "$stage/base"
[[ -s "$stage/base" ]]
if [[ "$mode" == quick ]]; then
  # The host can be refreshed without another model or dependency download.
  src="$original/Contents/Resources/update.json"
  "$original/Contents/Helpers/tess-engine" -e '
    const read = path => JSON.parse(require("node:fs").readFileSync(path)).components
    const installed = read(process.argv[1])
    if (!installed || installed !== read("update.json")) process.exit(1)
  ' "$src"
  /usr/bin/ditto "$original" "$app"
  cp assets/native-info.plist "$app/Contents/Info.plist"
  cp update.json "$app/Contents/Resources/"
  shasum -a 256 < "$payload" | cut -d' ' -f1 > "$app/Contents/Resources/installer.sha256"
  export CLANG_MODULE_CACHE_PATH="$stage/cache/clang" SWIFT_MODULECACHE_PATH="$stage/cache/swift"
  nice -n 12 bash scripts/build-native.sh "$app/Contents/MacOS/Tess Voice"
  tess_sign_host "$app" assets/native-entitlements.plist "$signer"
elif [[ "$mode" == full ]]; then
  TESS_UPDATE_STAGE="$stage" bash "$stage/Tess Voice/Install Tess Voice.command"
else
  exit 1
fi
tess_check_update "$original" "$app" "$prior" "$signer"
mkdir "$stage/tess-test-update"
"$app/Contents/MacOS/Tess Voice" --self-test "$stage/tess-test-update"
