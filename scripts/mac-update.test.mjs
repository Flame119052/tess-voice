import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hash, decision, checkPackage } from './mac-update.mjs'

const keys = generateKeyPairSync('ed25519')
const data = Buffer.from('fixture')
const candidate = {
  version: '0.3.0-beta.5',
  build: 5,
  channel: 'beta',
  components: hash('native engines'),
  bytes: data.length,
  sha256: hash(data),
}
function envelope(patch = {}) {
  const message = JSON.stringify({ ...candidate, ...patch })
  return { message, signature: sign(null, Buffer.from(message), keys.privateKey).toString('base64') }
}
function check(packet, installed = { build: 3, components: candidate.components }) {
  return decision(packet, 'beta', installed, keys.publicKey)
}
test('only a new compatible small update can take the quick startup path', () => {
  assert.equal(check(envelope()).quick, true)
  assert.equal(check(envelope({ bytes: 4 * 1024 * 1024 })).quick, false)
  assert.equal(check(envelope({ components: hash('new engine') })).quick, false)
  assert.equal(check(envelope({ build: 3 })), null)
  assert.equal(check(envelope({ build: 2 })), null)
  assert.throws(() => check(envelope({ channel: 'stable' })))
  const stable = decision(
    envelope({ channel: 'stable', version: '0.3.0' }),
    'stable',
    { build: 4 },
    keys.publicKey,
  )
  assert.equal(stable.version, '0.3.0')
})
test('untrusted, changed, malformed or oversized releases stop before staging', () => {
  const packet = envelope()
  assert.throws(() => decision(packet, 'beta', { build: 3 }))
  assert.throws(() => check({ ...packet, message: packet.message + ' ' }))
  for (const patch of [
    { bytes: 33 * 1024 * 1024 },
    { bytes: -1 },
    { version: '../wrong' },
    { build: 3.5 },
    { sha256: 'malformed' },
  ]) {
    assert.throws(() => check(envelope(patch)))
  }
  checkPackage(data, candidate)
  assert.throws(() => checkPackage(Buffer.from('FIXTURE'), candidate))
  assert.throws(() => checkPackage(data.subarray(1), candidate))
})
test('host changes keep compatibility while dependency changes require opt-in', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'voice compatibility '))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  mkdirSync(join(dir, 'assets'))
  mkdirSync(join(dir, 'src/mac/app'), { recursive: true })
  const plist = readFileSync('assets/native-info.plist', 'utf8')
  writeFileSync(join(dir, 'assets/native-info.plist'), plist)
  writeFileSync(join(dir, 'src/mac/app/App.swift'), 'v1')
  function stamp(channel) {
    execFileSync(process.execPath, ['scripts/mac-release.mjs', 'stamp', dir], {
      env: { ...process.env, TESS_CHANNEL: channel },
    })
    return JSON.parse(readFileSync(join(dir, 'update.json')))
  }
  const first = stamp('beta')
  assert.equal(first.channel, 'beta')
  writeFileSync(join(dir, 'src/mac/app/App.swift'), 'v2')
  const second = stamp('stable')
  assert.equal(second.channel, 'stable')
  assert.equal(first.components, second.components)
  writeFileSync(join(dir, 'package-lock.json'), '{}')
  assert.notEqual(stamp('beta').components, first.components)
})
