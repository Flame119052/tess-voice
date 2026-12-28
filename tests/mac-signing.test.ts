import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// No real Keychain, app, privacy prompt or signing operation in these tests.
// The corresponding macOS integration test is tests/native/SigningUpdate.sh.
const bash = { skip: process.platform === 'win32' }
const a = 'AB'.repeat(20)
const b = 'CD'.repeat(20)
function run(script: string, ...args: string[]) {
  const result = spawnSync(
    'bash',
    [
      '--norc',
      '-euc',
      `
        set -o pipefail
        unset TESS_VOICE_SIGNING_KEYCHAIN
        source scripts/mac-signing.sh
        security() { echo "unexpected keychain call" >&2; return 90; }
        codesign() { echo "unexpected signing call" >&2; return 91; }
        tess_create_identity() { echo "unexpected key creation" >&2; return 92; }
        ${script}
      `,
      'test',
      ...args,
    ],
    { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } },
  )
  if (result.error) throw result.error
  return result
}

test('only new and ad hoc installations can request a local signing key', bash, () => {
  const choose = (prior: string, requested = '', available = a, error = '') =>
    run(
      `
        tess_local_identity() { echo "local setup" >&2; echo "${a}"; }
        availableForTest="$3"
        error="$4"
        security() {
          [[ "$*" == "find-identity -p codesigning" ]] || return 1
          printf '  1) %s "Tess Voice Local Signing" %s\\n' "$availableForTest" "$error"
        }
        tess_resolve_identity "$1" "$2"
      `,
      prior,
      requested,
      available,
      error,
    )
  for (const prior of ['absent', 'adhoc']) {
    const first = choose(prior)
    assert.equal(first.status, 0, first.stderr)
    assert.equal(first.stdout.trim(), a)
    assert.match(first.stderr, /local setup/)
    const supplied = choose(prior, b.toLowerCase(), b)
    assert.equal(supplied.status, 0, supplied.stderr)
    assert.equal(supplied.stdout.trim(), b)
    assert.equal(supplied.stderr, '')
  }
  const update = choose(a)
  assert.equal(update.status, 0, update.stderr)
  assert.equal(update.stdout.trim(), a)
  assert.equal(update.stderr, '')
  for (const result of [
    choose(a, '', b),
    choose(a, '', a, '(CSSMERR_TP_CERT_EXPIRED)'),
    choose(a, '', a, '(CSSMERR_TP_CERT_REVOKED)'),
    choose(a, '-'),
    choose(a, 'Tess Voice Local Signing'),
    choose(a, a.slice(0, 39)),
    choose(a, a + '\n' + b),
  ]) {
    assert.notEqual(result.status, 0)
    assert.equal(result.stdout, '')
    assert.doesNotMatch(result.stderr, /local setup/)
  }
})

test('new and old macOS designated requirements must both match before an update', bash, () => {
  const check = (fail: string, prior = a, expected = a) =>
    run(
      `
        fail="$1"
        tess_voice_signer() {
          if [[ "$1" == current ]]; then printf '%s\\n' "${a}"
          elif [[ "$fail" == unsealed ]]; then return 1
          elif [[ "$fail" == downgrade ]]; then echo adhoc
          else printf '%s\\n' "${a}"; fi
        }
        codesign() {
          if [[ "$1" == -d && "$2" == -r- ]]; then
            if [[ "$fail" == missing ]]; then return 0; fi
            if [[ "$fail" == unstable ]]; then echo 'designated => cdhash H"abcd"'; return; fi
            printf 'designated => rule-%s\\n' "$3" >&2
            return
          fi
          [[ "$1" == --verify && "$2" == -R ]] || return 1
          printf '%s %s\\n' "$3" "$4"
          [[ "$4" != "$fail" ]]
        }
        tess_check_update current staged "$2" "$3"
      `,
      fail,
      prior,
      expected,
    )
  const approved = check('')
  assert.equal(approved.status, 0, approved.stderr)
  assert.deepEqual(approved.stdout.trim().split('\n'), ['=rule-current staged', '=rule-staged current'])
  for (const denied of ['staged', 'current', 'unsealed', 'downgrade', 'missing', 'unstable']) {
    assert.notEqual(check(denied).status, 0, denied)
  }
  assert.notEqual(check('', a, b).status, 0, 'candidate has a different signer')
  assert.notEqual(check('', b).status, 0, 'installed signer changed during the build')
})

test('the installer checks the signature before it can move the installed bundle', () => {
  const installer = readFileSync('scripts/install-mac.command', 'utf8')
  const build = readFileSync('scripts/stage-native.sh', 'utf8')
  const archive = readFileSync('scripts/package-mac-trial.sh', 'utf8')
  assert.match(archive, /mac-signing\.sh/)
  assert.match(build, /tess_sign_host "\$app" assets\/native-entitlements\.plist "\$signer"/)
  assert.doesNotMatch(build, /codesign [^\n]*-s - [^\n]*"\$app"/)
  const steps = [
    'This build is already installed',
    'tess_resolve_identity',
    'tess_check_update',
    'mv "$previous"',
  ]
  let last = -1
  for (const step of steps) {
    const index = installer.indexOf(step)
    assert.ok(index > last, step)
    last = index
  }
})

test('a signing-only upgrade requires both receipts and the previously verified code', bash, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'signing upgrade-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const resources = join(dir, 'Contents', 'Resources')
  mkdirSync(resources, { recursive: true })
  const manifest = join(dir, 'signing-upgrade')
  const receipt = join(resources, 'installer.sha256')
  const incoming = 'd'.repeat(64)
  const prior = '2'.repeat(64)
  const hash = 'a'.repeat(40)
  const check = (digest = incoming, signature = 'adhoc', actual = hash) =>
    run(
      `
        signature="$4"
        actual="$5"
        codesign() { printf 'CDHash=%s\\n' "$actual" >&2; }
        tess_voice_signer() { echo "$signature"; }
        tess_matches_signing_upgrade "$1" "$2" "$3"
      `,
      dir,
      manifest,
      digest,
      signature,
      actual,
    )
  writeFileSync(receipt, prior + '\n')
  assert.notEqual(check().status, 0)
  writeFileSync(manifest, [incoming, prior, hash].join(' ') + '\n')
  const matches = check()
  assert.equal(matches.status, 0, matches.stderr)
  assert.notEqual(check(prior).status, 0)
  assert.notEqual(check(incoming, a).status, 0)
  assert.notEqual(check(incoming, 'adhoc', '0'.repeat(40)).status, 0)
  writeFileSync(receipt, incoming + '\n')
  assert.notEqual(check().status, 0)
  rmSync(receipt)
  writeFileSync(join(dir, 'elsewhere'), prior + '\n')
  symlinkSync(join(dir, 'elsewhere'), receipt)
  assert.notEqual(check().status, 0)
})
