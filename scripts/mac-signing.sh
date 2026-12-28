#!/bin/bash
# Sourced by the installer and the native staging script. Keep the system
# signing tools separate from the Node toolchain added to PATH by the build.

tess_signing_error() {
  printf 'Tess Voice: %s\n' "$*" >&2
  return 1
}

# codesign and security use a 40-hex certificate identifier to select a
# Keychain identity. The actual continuity check uses both macOS requirements.
tess_certificate_id() {
  [[ "${1:-}" =~ ^[0-9A-Fa-f]{40}$ ]] || return 1
  printf '%s\n' "$1" | tr '[:lower:]' '[:upper:]'
}

# Only the user's login keychain (or an explicitly selected test keychain)
# is eligible. Never change trust settings, the keychain search list, or the
# access lists of existing keys. The first codesign may ask for permission.
tess_local_identity() (
  set -euo pipefail
  local PATH=/usr/bin:/bin:/usr/sbin:/sbin
  local label='Tess Voice Local Signing' keychain listing result fingerprints
  keychain="${TESS_VOICE_SIGNING_KEYCHAIN:-}"
  if [[ -z "$keychain" ]]; then
    result="$(security login-keychain)" || exit 1
    keychain="$(sed -n 's/^[[:space:]]*"\(.*\)"[[:space:]]*$/\1/p' <<< "$result")"
  fi
  # security -i takes one line of quoted arguments. Reject paths that could
  # escape the quotes or add arguments to the import command.
  if [[ "$keychain" != /* || ! -f "$keychain" || "$keychain" == *\"* ||
        "$keychain" == *\\* || "$keychain" == *[[:cntrl:]]* ]]; then
    tess_signing_error "Cannot locate the login Keychain."
    exit 1
  fi
  if listing="$(security find-certificate -a -Z -c "$label" "$keychain" 2>/dev/null)"; then
    fingerprints="$(awk '/^SHA-1 hash: / {print $3}' <<< "$listing")"
    if [[ -n "$listing" ]]; then
      tess_certificate_id "$fingerprints" || {
        tess_signing_error "Expected one Tess Voice signing certificate in the login Keychain."
        exit 1
      }
      exit 0
    fi
  else
    result=$?
    if [[ "$result" != 44 ]]; then
      tess_signing_error "Could not check the login Keychain for an existing certificate."
      exit 1
    fi
  fi
  tess_create_identity "$keychain" "$label"
)

# Generate a local, code-signing-only leaf. Both temporary key files are
# encrypted. The random passphrases travel only through pipes, never argv,
# the environment, a log, the application or the installer archive.
tess_create_identity() (
  set +x
  set -euo pipefail
  umask 077
  local PATH=/usr/bin:/bin:/usr/sbin:/sbin
  local keychain="$1" label="$2" dir pem_pass wrap_pass fingerprint
  dir="$(mktemp -d "${TMPDIR:-/tmp}/tess-voice-sign.XXXXXXXX")" || exit 1
  trap 'rm -rf -- "$dir"' EXIT
  cd "$dir" || exit 1
  echo 'Creating a local signing key for Tess Voice in your Keychain…' >&2
  pem_pass="$(openssl rand -hex 32)" || exit 1
  wrap_pass="$(openssl rand -hex 32)" || exit 1
  printf '[req]\nprompt=no\ndistinguished_name=name\n[name]\nCN=%s\n' "$label" > request.cnf
  printf '%s\n' "$pem_pass" | openssl req -new -x509 -newkey rsa:3072 -batch \
    -sha256 -days 3650 -config request.cnf -keyout private.pem -out public.crt \
    -passout stdin -addext basicConstraints=critical,CA:FALSE \
    -addext keyUsage=critical,digitalSignature -addext extendedKeyUsage=critical,codeSigning || exit 1
  printf '%s\n%s\n' "$pem_pass" "$wrap_pass" | openssl pkcs12 -export -in public.crt \
    -inkey private.pem -name "$label" -out identity.p12 -passin stdin -passout stdin || exit 1
  fingerprint="$(openssl x509 -in public.crt -outform DER | shasum -a 1 | cut -d' ' -f1)" || exit 1
  # -x makes the imported key non-exportable. Only codesign is preauthorized.
  if ! printf 'import identity.p12 -k "%s" -f pkcs12 -x -T /usr/bin/codesign -P %s\n' "$keychain" "$wrap_pass" |
      security -i -q >/dev/null 2>&1; then
    tess_signing_error "Could not add the signing key. Unlock the login Keychain and try again."
    exit 1
  fi
  tess_certificate_id "$fingerprint"
)

# Use the existing app's leaf by default, even if another key with the same
# name is available. Only a new install or the transition from ad hoc signing
# may create a key. An explicitly selected replacement also has to pass the
# two-way designated requirement check before a signed app can be updated.
tess_resolve_identity() {
  local PATH=/usr/bin:/bin:/usr/sbin:/sbin
  local prior="$1" choice="$2" identity available
  local keychains=()
  if [[ -n "${TESS_VOICE_SIGNING_KEYCHAIN:-}" ]]; then
    keychains=("$TESS_VOICE_SIGNING_KEYCHAIN")
  fi
  if [[ -z "$choice" ]]; then
    case "$prior" in
      absent|adhoc) choice="$(tess_local_identity)" || return 1 ;;
      *) choice="$prior" ;;
    esac
  fi
  identity="$(tess_certificate_id "$choice")" || {
    tess_signing_error "Use the full 40-digit signing certificate fingerprint."
    return 1
  }
  available="$(security find-identity -p codesigning ${keychains[@]+"${keychains[@]}"})" || return 1
  if ! awk -v id="$identity" '
      $1 ~ /^[0-9]+\)$/ && toupper($2) == id && !/CSSMERR_TP_CERT_(EXPIRED|REVOKED|NOT_VALID_YET)/ { found = 1 }
      END { exit !found }
    ' <<< "$available"; then
    tess_signing_error "The signing key is unavailable. Unlock the original Keychain and try again. No app was replaced."
    return 1
  fi
  printf '%s\n' "$identity"
}

tess_voice_signer() (
  set -euo pipefail
  local PATH=/usr/bin:/bin:/usr/sbin:/sbin
  local app="$1" details dir fingerprint
  codesign --verify --deep --strict "$app" || exit 1
  details="$(codesign -dv "$app" 2>&1)" || exit 1
  if ! grep -Fxq 'Identifier=local.tessvoice.app' <<< "$details"; then
    tess_signing_error "Unexpected signing identifier. The installed app was left alone."
    exit 1
  fi
  if grep -Fxq 'Signature=adhoc' <<< "$details"; then
    printf 'adhoc\n'
    exit 0
  fi
  dir="$(mktemp -d "${TMPDIR:-/tmp}/tess-voice-leaf.XXXXXXXX")" || exit 1
  trap 'rm -rf -- "$dir"' EXIT
  codesign -d --extract-certificates="$dir/leaf" "$app" >/dev/null 2>&1 || exit 1
  [[ -s "$dir/leaf0" ]] || exit 1
  fingerprint="$(shasum -a 1 < "$dir/leaf0" | cut -d' ' -f1)" || exit 1
  tess_certificate_id "$fingerprint"
)

tess_voice_requirement() {
  local PATH=/usr/bin:/bin:/usr/sbin:/sbin
  local output requirement
  output="$(codesign -d -r- "$1" 2>&1)" || return 1
  requirement="$(sed -n 's/^designated => //p' <<< "$output")"
  [[ -n "$requirement" && "$requirement" != *$'\n'* && "$requirement" != *cdhash* ]] || return 1
  printf '%s\n' "$requirement"
}

# A signing-only release can name one previously verified ad hoc build.
# Neither its receipt alone nor the app's self-declared identifier is enough.
# Check the code directory and signed resources before reusing any code.
tess_matches_signing_upgrade() {
  local PATH=/usr/bin:/bin:/usr/sbin:/sbin
  local app="$1" manifest="$2" digest="$3" receipt details
  local incoming base expected extra
  [[ -f "$manifest" && ! -L "$manifest" ]] || return 1
  read -r incoming base expected extra < "$manifest" || return 1
  [[ -z "$extra" && "$digest" =~ ^[a-f0-9]{64}$ && "$digest" == "$incoming" &&
     "$base" =~ ^[a-f0-9]{64}$ && "$expected" =~ ^[a-f0-9]{40}$ ]] || return 1
  receipt="$app/Contents/Resources/installer.sha256"
  [[ -f "$receipt" && ! -L "$receipt" && "$(cat "$receipt")" == "$base" ]] || return 1
  details="$(codesign -d --verbose=4 "$app" 2>&1)" || return 1
  grep -Fxq "CDHash=$expected" <<< "$details" &&
    [[ "$(tess_voice_signer "$app")" == adhoc ]]
}

# The first upgrade from ad hoc signing needs approval once. Thereafter an
# update must pass the same check in both directions, including after renewal
# of a developer certificate. Do not copy or override either app's requirement.
tess_check_update() {
  local PATH=/usr/bin:/bin:/usr/sbin:/sbin
  local previous="$1" candidate="$2" prior="$3" requested="$4" signer old_rule new_rule
  signer="$(tess_voice_signer "$candidate")" || return 1
  if [[ "$signer" == adhoc || "$signer" != "$requested" ]]; then
    tess_signing_error "The update was signed by an unexpected identity."
    return 1
  fi
  new_rule="$(tess_voice_requirement "$candidate")" || return 1
  if [[ "$prior" == absent ]]; then
    [[ ! -e "$previous" && ! -L "$previous" ]]
    return
  fi
  [[ "$(tess_voice_signer "$previous")" == "$prior" ]] || return 1
  if [[ "$prior" == adhoc ]]; then return 0; fi
  old_rule="$(tess_voice_requirement "$previous")" || return 1
  if ! codesign --verify -R "=$old_rule" "$candidate" ||
     ! codesign --verify -R "=$new_rule" "$previous"; then
    tess_signing_error "The update would change the app’s privacy identity. Keeping the current version."
    return 1
  fi
}

tess_sign_host() {
  local PATH=/usr/bin:/bin:/usr/sbin:/sbin
  local app="$1" entitlements="$2" identity
  identity="$(tess_certificate_id "$3")" || {
    tess_signing_error "A persistent signing identity is required for the native app."
    return 1
  }
  local options=()
  if [[ -n "${TESS_VOICE_SIGNING_KEYCHAIN:-}" ]]; then
    options=(--keychain "$TESS_VOICE_SIGNING_KEYCHAIN")
  fi
  codesign --force --sign "$identity" --timestamp=none ${options[@]+"${options[@]}"} \
    --entitlements "$entitlements" "$app"
}
