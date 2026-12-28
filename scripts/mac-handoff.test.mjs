// An isolated user Applications directory and stand-ins for macOS commands.
// The live host, clipboard, Keychain and LaunchServices are never touched.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'voice update '))
  t.after(() => rmSync(home, { force: true, recursive: true }))
  const stage = join(home, 'tess-voice-update-' + randomUUID())
  const dest = join(home, 'Applications/Tess Voice.app')
  const bundle = join(stage, 'Tess Voice.app')
  const scripts = join(stage, 'source/scripts')
  for (const dir of [scripts, dest, bundle]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(dest, 'version'), 'old')
  writeFileSync(join(bundle, 'version'), 'new')
  writeFileSync(join(stage, 'base'), 'original\n')
  writeFileSync(
    join(scripts, 'mac-signing.sh'),
    [
      'pgrep() { [[ "$CASE" == running ]]; }',
      'codesign() { if [[ "$1" == -d ]]; then echo "CDHash=original"; else [[ "$CASE" != verify ]]; fi; }',
      'tess_voice_signer() { echo original-key; }',
      'tess_check_update() { [[ "$CASE" != identity && "$3" == original-key && "$4" == original-key ]]; }',
      'open() { echo "$(cat "$2/version")" >> "$HOME/launch"; [[ "$CASE" != launch || "$(cat "$2/version")" == old ]]; }',
    ].join('\n'),
  )
  return {
    stage,
    dest,
    run(scenario) {
      const r = spawnSync('/bin/bash', ['scripts/finish-update.sh', dest, stage, '2147483646'], {
        env: { HOME: home, CASE: scenario },
        encoding: 'utf8',
        timeout: 4000,
      })
      assert.ifError(r.error)
      const log = join(home, 'launch')
      return {
        code: r.status,
        installed: readFileSync(join(dest, 'version'), 'utf8'),
        opened: existsSync(log) ? readFileSync(log, 'utf8').trim() : '',
      }
    },
  }
}
test('handoff installs once after the old host exits', (t) => {
  const f = fixture(t)
  assert.deepEqual(f.run('ok'), { code: 0, installed: 'new', opened: 'new' })
  assert.equal(existsSync(f.stage), false)
})
for (const scenario of ['running', 'changed', 'identity', 'verify', 'launch']) {
  test('handoff preserves the original app on ' + scenario, (t) => {
    const f = fixture(t)
    if (scenario === 'changed') writeFileSync(join(f.stage, 'base'), 'different')
    const result = f.run(scenario)
    assert.notEqual(result.code, 0)
    assert.equal(result.installed, 'old')
    assert.equal(result.opened, scenario === 'launch' ? 'new\nold' : 'old')
  })
}
