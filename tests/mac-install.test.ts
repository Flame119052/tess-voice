import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test(
  'Mac installer updates the single real copy and leaves unknown links alone',
  {
    skip: process.platform === 'win32',
  },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), 'tess voice installer-'))
    t.after(() => rmSync(root, { force: true, recursive: true }))
    const shared = join(root, 'Applications')
    const home = join(root, 'Home', 'Applications')
    const app = join(shared, 'Tess Voice.app')
    const personal = join(home, 'Tess Voice.app')
    const legacy = join(home, 'tess-voice.app')
    const resolve = () => {
      const r = spawnSync(
        'bash',
        [
          '-euc',
          [
            'source scripts/mac-install-location.sh',
            'select_tess_voice_install "$1" "$2"',
            'printf "%s\\n" "$dest" "$previous"',
          ].join('\n'),
          'test',
          shared,
          home,
        ],
        { encoding: 'utf8' },
      )
      if (r.error) throw r.error
      return r.status === 0 ? r.stdout.trimEnd().split('\n') : 'refused'
    }
    mkdirSync(home, { recursive: true })
    assert.deepEqual(resolve(), [personal, personal])
    mkdirSync(shared)
    assert.deepEqual(resolve(), [app, app])
    mkdirSync(legacy)
    assert.deepEqual(resolve(), [personal, legacy])
    renameSync(legacy, personal)
    assert.deepEqual(resolve(), [personal, personal])
    mkdirSync(app)
    assert.equal(resolve(), 'refused')
    rmSync(personal, { recursive: true })
    assert.deepEqual(resolve(), [app, app])
    symlinkSync(app, personal, 'dir')
    assert.deepEqual(resolve(), [app, app])
    renameSync(app, join(root, 'backup'))
    assert.equal(resolve(), 'refused')
    mkdirSync(app)
    assert.deepEqual(resolve(), [app, app])
    unlinkSync(personal)
    symlinkSync(join(root, 'backup'), personal, 'dir')
    assert.equal(resolve(), 'refused')
    unlinkSync(personal)
    rmSync(app, { recursive: true })
    symlinkSync(join(root, 'backup'), app, 'dir')
    assert.equal(resolve(), 'refused')
  },
)
