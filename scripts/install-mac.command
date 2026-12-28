#!/bin/bash
# Private one-job build. No development packages, Electron runtime or
# dependency cache survive in the application or its data directory.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export RAYON_NUM_THREADS=1 OMP_NUM_THREADS=1 GOMAXPROCS=1
if [[ "$(uname -s)" != Darwin || "$(sysctl -n hw.optional.arm64)" != 1 || "$(sw_vers -productVersion | cut -d. -f1)" -lt 14 ]]; then
  echo 'Tess Voice requires macOS 14 or later on Apple silicon.'
  exit 1
fi
if [[ "$(uname -m)" != arm64 ]]; then exec /usr/bin/arch -arm64 /bin/bash "./$(basename "$0")"; fi
if ! xcode-select -p >/dev/null 2>&1 || ! xcrun --find swiftc >/dev/null 2>&1; then
  echo 'Install Apple Command Line Tools with xcode-select --install and run this installer again.'
  exit 1
fi
# shellcheck source=scripts/mac-install-location.sh
source Resources/mac-install-location.sh
select_tess_voice_install /Applications "$HOME/Applications"
profile="$HOME/Library/Application Support/tess-voice"
old="$HOME/Library/Application Support/Superwhisper Local"
if [[ ! -f "$profile/library.sqlite" && -f "$old/library.sqlite" ]]; then profile="$old"; fi
require_closed_app() {
  if pgrep -u "$(id -u)" -f '/(Superwhisper Local|tess-voice|Tess Voice)\.app/Contents/MacOS/(Superwhisper Local|tess-voice|Tess Voice)( |$)' > /dev/null; then
    echo 'Quit the running local dictation app with Command-Q before installing.'
    exit 1
  fi
}
if [[ -e "$previous" && "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$previous/Contents/Info.plist")" != local.tessvoice.app ]]; then
  echo "Cannot safely update the existing application. Leaving it unchanged."
  exit 1
fi
prior_app() {
  if [[ -e "$previous" ]]; then stat -f '%d:%i:%c' "$previous"; else echo absent; fi
}
prior="$(prior_app)"
# A second launch of this same installer must not replace a working local
# signature. Verify the signed receipt, then reuse the existing application.
export TESS_INSTALL_DIGEST=""
if [[ -z "${TESS_ANE_WORKER:-}${TESS_NO_ANE:-}${TESS_REUSE_DEPS:-}${TESS_BUILD_S1:-}${TESS_BUILD_NANO:-}${TESS_VOICE_MODELS:-}" ]]; then
  TESS_INSTALL_DIGEST="$(shasum -a 256 Resources/trial.tar.gz | cut -d' ' -f1)"
  receipt="$dest/Contents/Resources/installer.sha256"
  if [[ -f "$receipt" && ! -L "$receipt" && "$(cat "$receipt")" == "$TESS_INSTALL_DIGEST" ]] &&
      codesign --verify --deep --strict "$dest"; then
    echo "This build is already installed in $dest."
    /usr/bin/open "$dest"
    exit 0
  fi
fi
if [[ -z "${TESS_UPDATE_STAGE:-}" ]]; then require_closed_app; fi
work="$(mktemp -d "${TMPDIR:-/tmp}/tess-voice-install.XXXXXXXX")"
installed=0
restore_trial() {
  if [[ "$installed" == 0 && -d "$work/previous" ]]; then
    if [[ -d "$dest" ]]; then mv "$dest" "$work/failed" || return 1; fi
    mv "$work/previous" "$previous" || return 1
  fi
  rm -rf -- "$work"
}
trap restore_trial EXIT
export npm_config_cache="$work/cache/npm" CLANG_MODULE_CACHE_PATH="$work/cache/clang"
export SWIFT_MODULECACHE_PATH="$work/cache/swift"
echo 'Preparing Tess Voice for Apple silicon…'
upgrade="$PWD/Resources/signing-upgrade"
tar -xzf Resources/trial.tar.gz -C "$work"
cd "$work"
# Resolve the current key before downloading or building anything. The
# installed, signed bundle is the source of truth on subsequent updates.
# shellcheck source=scripts/mac-signing.sh
source scripts/mac-signing.sh
prior_signer=absent
if [[ -e "$previous" ]]; then
  prior_signer="$(tess_voice_signer "$previous")" || {
    echo 'Could not verify the installed Tess Voice signature. Leaving it unchanged.'
    exit 1
  }
fi
signer="$(tess_resolve_identity "$prior_signer" "${TESS_VOICE_SIGNING_IDENTITY:-}")"
export TESS_VOICE_SIGNING_IDENTITY="$signer"
app="$work/Tess Voice.app"
if [[ "$prior_signer" == adhoc ]] && tess_matches_signing_upgrade "$previous" "$upgrade" "$TESS_INSTALL_DIGEST"; then
  echo 'Keeping your verified build and local models. Updating the app signature…'
  /usr/bin/ditto "$previous" "$app"
  tess_matches_signing_upgrade "$app" "$upgrade" "$TESS_INSTALL_DIGEST"
  printf '%s\n' "$TESS_INSTALL_DIGEST" > "$app/Contents/Resources/installer.sha256"
  tess_sign_host "$app" assets/native-entitlements.plist "$signer"
else
  archive=node-v24.19.0-darwin-arm64
  curl -fsSL --retry 3 "https://nodejs.org/dist/v24.19.0/$archive.tar.gz" -o node.tar.gz
  echo '8294b7aa9b03997481c06babf1e8b270c859358f27da57a11509afe537ac381d  node.tar.gz' | shasum -a 256 -c -
  tar -xzf node.tar.gz
  export PATH="$work/$archive/bin:$PATH"
  bash scripts/stage-native.sh "$app"
  echo 'Verifying local speech and formatting models…'
  node scripts/prepare-pair.mjs "$profile" "${TESS_VOICE_MODELS:-}" --preserve
fi
tess_check_update "$previous" "$app" "$prior_signer" "$signer"
if [[ -n "${TESS_UPDATE_STAGE:-}" ]]; then
  # In-app updates build alongside the running app. Only the separate
  # handoff after an idle check is allowed to replace a live installation.
  [[ -O "$TESS_UPDATE_STAGE" && -d "$TESS_UPDATE_STAGE" && ! -L "$TESS_UPDATE_STAGE" &&
     ! -e "$TESS_UPDATE_STAGE/Tess Voice.app" && -f "$previous/Contents/Info.plist" ]]
  mv "$app" "$TESS_UPDATE_STAGE/Tess Voice.app"
  installed=1
  exit 0
fi
mkdir "$work/tess-test-isolated"
mkdir -p "${dest%/*}"
require_closed_app
saved_dest="$dest"
saved_previous="$previous"
select_tess_voice_install /Applications "$HOME/Applications"
if [[ "$dest" != "$saved_dest" || "$previous" != "$saved_previous" || "$(prior_app)" != "$prior" ]]; then
  echo 'The installed app changed during the build. Leaving it unchanged.'
  exit 1
fi
if [[ -e "$previous" ]]; then mv "$previous" "$work/previous"; fi
mv "$app" "$dest"
echo 'Testing the signed app on generated speech. The microphone stays off.'
if ! codesign --verify --deep --strict "$dest" ||
   ! "$dest/Contents/MacOS/Tess Voice" --self-test "$work/tess-test-isolated" --sample "$work/speech.f32le" --models-at "$profile/models" ||
   ! /usr/bin/open "$dest"; then
  if [[ -d "$dest" ]]; then mv "$dest" "$work/failed"; fi
  exit 1
fi
installed=1
echo "Installed $dest"
if [[ "$prior_signer" == adhoc ]]; then
  echo 'Tess Voice now uses a persistent signature. macOS may ask you to approve access once for this copy.'
fi
echo 'Open Tess Voice → Settings → Shortcuts to check your dictation key and editor access.'
