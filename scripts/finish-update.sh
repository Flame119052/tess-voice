#!/bin/bash
# Final handoff. The current app exits only after the new copy has passed
# its private test. Keep the previous bundle until LaunchServices accepts it.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
dest="$1"
stage="$2"
pid="$3"
[[ "$pid" =~ ^[0-9]+$ && "$stage" == /*/tess-voice-update-????????-????-????-????-???????????? &&
   -O "$stage" && ! -L "$stage" && -O "$dest" && ! -L "$dest" ]]
[[ "$dest" == '/Applications/Tess Voice.app' || "$dest" == "$HOME/Applications/Tess Voice.app" ]]
cd "$stage"
[[ -f base && -d 'Tess Voice.app' && ! -e previous && ! -L previous ]]
# shellcheck source=scripts/mac-signing.sh
source source/scripts/mac-signing.sh
for ((i=0;i<200;i++)); do
  if ! kill -0 "$pid" 2>/dev/null; then break; fi
  sleep 0.1
done
if kill -0 "$pid" 2>/dev/null; then exit 1; fi
app="$stage/Tess Voice.app"
previous="$stage/previous"
installed=0
restore() {
  if [[ "$installed" == 0 ]]; then
    if [[ -d "$previous" ]]; then
      if [[ -d "$dest" ]]; then mv "$dest" "$stage/rejected" || return 1; fi
      mv "$previous" "$dest" || return 1
    fi
    open -g "$dest" || true
  fi
  cd /
  rm -rf -- "$stage"
}
trap restore EXIT
if pgrep -u "$(id -u)" -f '/Tess Voice\.app/Contents/MacOS/Tess Voice( |$)' >/dev/null; then exit 1; fi
details="$(codesign -d --verbose=4 "$dest" 2>&1)"
grep -Fxq "CDHash=$(cat base)" <<< "$details"
signer="$(tess_voice_signer "$dest")"
tess_check_update "$dest" "$app" "$signer" "$signer"
mv "$dest" "$previous"
mv "$app" "$dest"
codesign --verify --deep --strict "$dest"
open -g "$dest"
installed=1
