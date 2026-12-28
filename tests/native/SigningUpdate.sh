#!/bin/bash
# macOS only. Exercise the real staging/verification functions in a throwaway
# home and keychain. No test app is opened and no privacy grants are requested.
set +x
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
[[ "$(uname -s)" == Darwin ]] || exit 77
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/mac-signing.sh
source scripts/mac-signing.sh

scratch="$(mktemp -d /private/tmp/tess-signing-test.XXXXXXXX)"
export HOME="$scratch" TMPDIR="$scratch/" CFFIXED_USER_HOME="$scratch"
cleanup() {
  local test_key
  for test_key in "$scratch"/key*.keychain-db; do
    if [[ -f "$test_key" ]]; then security delete-keychain "$test_key" || true; fi
  done
  rm -rf -- "$scratch"
}
trap cleanup EXIT
mkdir -p "$HOME/Library/Keychains"
prepare_key() {
  local pass identity
  export TESS_VOICE_SIGNING_KEYCHAIN="$scratch/key $1.keychain-db"
  pass="$(openssl rand -hex 32)"
  printf 'create-keychain -p %s "%s"\n' "$pass" "$TESS_VOICE_SIGNING_KEYCHAIN" |
    security -i -q >/dev/null 2>&1
  [[ -f "$TESS_VOICE_SIGNING_KEYCHAIN" ]]
  identity="$(tess_resolve_identity absent '')"
  # Stand in for a user's initial Keychain approval on this disposable key.
  # Never change partitions in a real keychain.
  printf 'set-key-partition-list -S apple-tool:,apple: -s -k %s "%s"\n' "$pass" "$TESS_VOICE_SIGNING_KEYCHAIN" |
    security -i -q >/dev/null 2>&1
  [[ "$(tess_resolve_identity adhoc '')" == "$identity" ]]
  [[ "$(tess_resolve_identity "$identity" '')" == "$identity" ]]
  signer="$identity"
}
make_app() {
  mkdir -p "$1/Contents/MacOS" "$1/Contents/Resources"
  cp assets/native-info.plist "$1/Contents/Info.plist"
  printf 'int main(void) { return %d; }\n' "$2" |
    xcrun clang -Os -x c - -o "$1/Contents/MacOS/Tess Voice"
}
rejected() {
  if "$@" >/dev/null 2>&1; then
    echo "Expected $1 to reject this update." >&2
    exit 1
  fi
}

old="$scratch/Old Tess Voice.app"
first="$scratch/First Tess Voice.app"
second="$scratch/Second Tess Voice.app"
make_app "$old" 0
make_app "$first" 1
make_app "$second" 2
codesign --force -s - "$old"
[[ "$(tess_voice_signer "$old")" == adhoc ]]
prepare_key 1
original="$signer"
tess_sign_host "$first" assets/native-entitlements.plist "$signer"
tess_sign_host "$second" assets/native-entitlements.plist "$signer"
tess_check_update "$scratch/absent" "$first" absent "$signer"
tess_check_update "$old" "$first" adhoc "$signer"
tess_check_update "$first" "$second" "$signer" "$signer"
[[ "$(tess_voice_requirement "$first")" == "$(tess_voice_requirement "$second")" ]]
if cmp -s "$first/Contents/MacOS/Tess Voice" "$second/Contents/MacOS/Tess Voice"; then exit 1; fi
echo 'Passed initial signing, migration, key reuse and two-way update verification.'

prepare_key 2
[[ "$original" != "$signer" ]]
rejected tess_resolve_identity "$original" ''
tess_sign_host "$second" assets/native-entitlements.plist "$signer"
rejected tess_check_update "$first" "$second" "$original" "$signer"
rejected tess_check_update "$first" "$old" "$original" "$original"
printf 'broken\n' >> "$first/Contents/MacOS/Tess Voice"
rejected tess_voice_signer "$first"
echo 'Rejected a missing key, a same-name replacement, an ad hoc downgrade and a damaged signature.'
