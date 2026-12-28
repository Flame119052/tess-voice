#!/bin/bash
# Resolve a single canonical bundle before doing any downloads or moving files.
# The optional personal link is never followed as the destination of a write.
select_tess_voice_install() {
  local shared="$1/Tess Voice.app" personal="$2/Tess Voice.app" legacy="$2/tess-voice.app"
  if [[ -L "$shared" || -L "$legacy" ]] ||
     { [[ -L "$personal" ]] && [[ ! -d "$shared" || ! "$personal" -ef "$shared" ]]; }; then
    echo "An unexpected Tess Voice link was found. Leaving it unchanged." >&2
    return 1
  fi
  if [[ -e "$shared" ]]; then
    if [[ -e "$personal" && ! -L "$personal" ]]; then
      echo "There are two Tess Voice apps. Keep one copy before updating." >&2
      return 1
    fi
    dest="$shared"
  elif [[ -e "$personal" || -e "$legacy" || ! -d "$1" || ! -w "$1" ]]; then
    dest="$personal"
  else
    dest="$shared"
  fi
  previous="$dest"
  if [[ -e "$legacy" ]]; then
    if [[ -e "$dest" ]]; then
      echo "Both tess-voice and Tess Voice are installed. Leaving both unchanged." >&2
      return 1
    fi
    previous="$legacy"
  fi
  if [[ -e "$previous" ]] && [[ ! -d "$previous" || ! -O "$previous" || ! -w "${previous%/*}" ]]; then
    echo "This account cannot update $previous. Leaving it unchanged." >&2
    return 1
  fi
}
