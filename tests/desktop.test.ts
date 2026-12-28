import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DesktopBridge } from '../src/desktop/bridge.js'
import { parseShortcut, type DesktopEvent } from '../src/desktop/index.js'

test('Mac shortcuts accept physical trigger keys and reject partial or unsafe matches', () => {
  assert.deepEqual(parseShortcut('Alt+Space'), { key: 49, modifiers: 1 << 19, modifierOnly: false })
  assert.deepEqual(parseShortcut('Control+Shift+D'), { key: 2, modifiers: 0x60000, modifierOnly: false })
  assert.deepEqual(parseShortcut('Fn'), { key: 63, modifiers: 1 << 23, modifierOnly: true })
  assert.deepEqual(parseShortcut('Right Command'), { key: 54, modifiers: 1 << 20, modifierOnly: true })
  assert.deepEqual(parseShortcut('Option+Space'), parseShortcut('Alt+Space'))
  assert.deepEqual(parseShortcut('CommandOrControl+.'), parseShortcut('Cmd+.'))
  assert.equal(parseShortcut('F12')?.key, 111)
  for (const bad of [
    '',
    'A',
    'Shift+A',
    'Alt',
    'Space',
    'Escape',
    'Control+Escape',
    'Option+Alt+V',
    'F21',
    'Control+Alt+Unknown',
    'Shift++D',
    'RightOption+D',
    'Alt+Space+Cmd',
  ]) {
    assert.equal(parseShortcut(bad), null, bad)
  }
})

test('native key state emits one down, one up and never intercepts unrelated typing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dictation-key-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const program = join(dir, 'keys')
  const include = fileURLToPath(new URL('../src/desktop/', import.meta.url))
  const build = spawnSync(
    'cc',
    ['-std=c11', '-Wall', '-Werror', '-I', include, '-x', 'c', '-', '-o', program],
    {
      input: `
      #include <assert.h>
      #include "Hotkey.h"
      #include "../mac/app/PenGesture.h"
      int main(void) {
        Shortcut altSpace = {49, 1 << 19, false};
        KeyState s = {0};
        unsigned alt = altSpace.modifiers;
        assert(handleKey(&s, altSpace, KeyDown, 49, 0, false, false) == Pass);
        assert(handleKey(&s, altSpace, KeyDown, 49, alt|0x100000, false, false) == Pass);
        assert(handleKey(&s, altSpace, KeyDown, 49, alt, false, false) == (Pressed | Swallow));
        assert(handleKey(&s, altSpace, KeyDown, 49, alt, true, true) == Swallow);
        assert(handleKey(&s, altSpace, KeyDown, 41, alt, false, true) == Pass);
        assert(handleKey(&s, altSpace, FlagsChanged, 58, 0, false, true) == Released);
        assert(handleKey(&s, altSpace, KeyDown, 49, 0, true, true) == Swallow);
        assert(handleKey(&s, altSpace, KeyUp, 49, 0, false, true) == Swallow);
        assert(handleKey(&s, altSpace, KeyDown, 49, alt, false, false) == (Pressed | Swallow));
        assert(handleKey(&s, altSpace, KeyUp, 49, alt, false, true) == (Released | Swallow));
        assert(handleKey(&s, altSpace, KeyDown, 53, 0, false, false) == Pass);
        assert(handleKey(&s, altSpace, KeyDown, 53, 0, false, true) == (Cancel | Swallow));
        assert(handleKey(&s, altSpace, KeyDown, 53, 0, true, false) == Swallow);
        assert(handleKey(&s, altSpace, KeyUp, 53, 0, false, false) == Swallow);
        Shortcut fn = {63, FunctionFlag, true};
        assert(handleKey(&s, fn, FlagsChanged, 63, FunctionFlag, false, false) == (Pressed | Swallow));
        assert(handleKey(&s, fn, FlagsChanged, 63, 0, false, true) == (Released | Swallow));
        assert(handleKey(&s, fn, FlagsChanged, 63, FunctionFlag, false, false) == (Pressed | Swallow));
        assert(handleKey(&s, fn, KeyDown, 53, 0, false, false) == (Cancel | Swallow));
        assert(handleKey(&s, fn, FlagsChanged, 63, 0, false, false) == Pass);
        assert(handleKey(&s, fn, KeyUp, 53, 0, false, false) == Swallow);
        assert(!s.held);
        assert(handleRegisteredKey(&s, true) == Pressed);
        assert(handleRegisteredKey(&s, true) == Pass);
        assert(handleRegisteredKey(&s, false) == Released);
        assert(handleRegisteredKey(&s, false) == Pass);
        assert(handleRegisteredKey(&s, true) == Pressed);
        assert(handleKey(&s, altSpace, KeyDown, 53, alt, false, true) == (Cancel | Swallow));
        assert(handleRegisteredKey(&s, true) == Pass);
        assert(handleRegisteredKey(&s, false) == Pass);
        assert(!s.held && !s.reserved);
        assert(handleKey(&s, altSpace, KeyUp, 53, 0, false, false) == Swallow);
        assert(handleRegisteredKey(&s, true) == Pressed);
        assert(handleKey(&s, altSpace, FlagsChanged, 58, 0, false, true) == Released);
        assert(handleRegisteredKey(&s, false) == Pass);
        Shortcut rightAlt = {61, alt, true};
        assert(handleKey(&s, rightAlt, FlagsChanged, 58, alt, false, false) == Pass);
        assert(handleKey(&s, rightAlt, FlagsChanged, 61, alt, false, false) == (Pressed | Swallow));
        assert(handleKey(&s, rightAlt, FlagsChanged, 61, 0, false, true) == (Released | Swallow));
        Shortcut leftAlt = {58, alt, true};
        for (int shift = 56; shift <= 60; shift += 4) {
          PenGesture pen = {0};
          assert(penPointer(&pen, PenDown, PenShift, 0, false) == PenPass);
          assert(handleKey(&s, leftAlt, FlagsChanged, 58, alt, false, false) == (Pressed | Swallow));
          assert(handleKey(&s, leftAlt, FlagsChanged, shift, alt|PenShift, false, true) == Pass && s.held);
          assert(penPointer(&pen, PenDrag, alt|PenShift, alt, true) == PenPass);
          assert(penPointer(&pen, PenDown, alt|PenShift, alt, true) == (PenBegin|PenConsume));
          assert(penPointer(&pen, PenDrag, alt|PenShift, alt, true) == (PenContinue|PenConsume));
          assert(penPointer(&pen, PenUp, alt|PenShift, alt, true) == (PenContinue|PenConsume));
          assert(pen.drawing && !pen.dragging);
          assert(penPointer(&pen, PenDown, alt|PenShift, alt, true) == (PenBegin|PenConsume));
          assert(handleKey(&s, leftAlt, FlagsChanged, shift, alt, false, true) == Pass && s.held);
          assert(penRelease(&pen) == PenFinish);
          assert(penRelease(&pen) == PenPass);
          assert(penPointer(&pen, PenUp, alt, alt, true) == PenConsume);
          assert(penPointer(&pen, PenDown, alt, alt, true) == PenPass);
          assert(penPointer(&pen, PenDown, alt|PenShift|0x100000, alt, true) == PenPass);
          assert(handleKey(&s, leftAlt, FlagsChanged, 58, 0, false, true) == (Released | Swallow));
          assert(!pen.drawing && !s.held);
        }
        PenGesture plain = {0};
        assert(penPointer(&plain, PenDown, PenShift, 0, true) == (PenBegin|PenConsume));
        assert(penPointer(&plain, PenDrag, 0, 0, true) == (PenFinish|PenConsume));
        assert(penPointer(&plain, PenUp, 0, 0, true) == PenConsume);
        assert(penPointer(&plain, PenDown, 0, 0, true) == PenPass);
        return 0;
      }
    `,
      encoding: 'utf8',
    },
  )
  if ((build.error as NodeJS.ErrnoException)?.code === 'ENOENT') return t.skip('No C compiler installed')
  assert.equal(build.status, 0, build.stderr)
  const run = spawnSync(program, [], { encoding: 'utf8', cwd: dir })
  assert.equal(run.status, 0, run.stderr)
})

// A real pipe exercises process teardown, duplicate key events, late replies and
// split UTF-8 data without accessing a user's microphone, keyboard or desktop.
const fixture = `
  import { createInterface } from 'node:readline'
  const scenario = process.argv[1]
  function emit(message) { console.log(JSON.stringify(message)) }
  const status = { available:true, shortcut:true, accessibility:scenario !== 'review' }
  const target = { token:'opaque', app:'Synthetic Editor' }
  for await (const line of createInterface({ input:process.stdin })) {
    const {id, op, active, token, text, deadline} = JSON.parse(line)
    if (op === 'configure') {
      if (scenario === 'invalid') { console.log('not json'); continue }
      if (scenario === 'toggle') {
        emit({ event:'down', target })
        emit({ event:'down', target })
        emit({ event:'up' })
        emit({ event:'up' })
      }
      emit({id, result:status})
    } else if (op === 'active' && active) {
      if (scenario === 'toggle') {
        emit({event:'down',target:null})
        emit({event:'up'})
      }
      if (scenario === 'escape') emit({event:'escape'})
    } else if (op === 'status') {
      if (scenario === 'crash') process.exit(1)
      emit({id, result:status})
    } else if (op === 'capture') {
      emit({id, result:{ ...target, token:String(id) }})
    } else if (op === 'insert') {
      if (scenario === 'blocked') continue
      emit({id, result:scenario !== 'stale' && text === 'Set it to 14 seconds.' &&
        typeof token === 'string' && deadline > Date.now() })
    }
  }
`
function start(t: TestContext, scenario: string) {
  const events: DesktopEvent[] = []
  const bridge = new DesktopBridge(
    process.execPath,
    (event) => events.push(event),
    ['--input-type=module', '--eval', fixture, scenario],
    scenario === 'blocked' ? 1000 : 4000,
  )
  t.after(() => bridge.dispose())
  return { bridge, events }
}

const unavailable = { available: false, accessibility: false, shortcut: false }
const final = 'Set it to 14 seconds.'

test('missing helper and absent platform fail closed', async (t) => {
  for (const path of [null, join(tmpdir(), 'missing-native-helper-abc', 'DictationBridge')]) {
    const bridge = new DesktopBridge(path, () => assert.fail('Unexpected key event'))
    t.after(() => bridge.dispose())
    assert.deepEqual(await bridge.configure(null), unavailable)
    assert.equal(await bridge.capture(), null)
    assert.equal(await bridge.insert('stale', final), false)
  }
})

test('a toggle stop preserves the first target and duplicate replies cannot insert twice', async (t) => {
  const { bridge, events } = start(t, 'toggle')
  await bridge.configure(parseShortcut('Alt+Space'))
  assert.deepEqual(events, [
    { type: 'down', target: { token: 'opaque', app: 'Synthetic Editor' } },
    { type: 'up' },
  ])
  bridge.setActive(true)
  await bridge.status(false)
  assert.deepEqual(events.slice(2), [{ type: 'down', target: null }, { type: 'up' }])
  const first = bridge.insert('opaque', final)
  assert.equal(await bridge.insert('opaque', final), false)
  assert.equal(await first, true)
})

test('a newer capture supersedes the first and a late release cannot revoke it', async (t) => {
  const { bridge } = start(t, 'new')
  const first = await bridge.capture()
  const second = await bridge.capture()
  assert.ok(first && second)
  bridge.release(first.token)
  assert.equal(await bridge.insert(first.token, final), false)
  assert.equal(await bridge.insert(second.token, final), true)
})

test('Escape discards the reservation before a late final', async (t) => {
  const { bridge, events } = start(t, 'escape')
  const original = await bridge.capture()
  assert.ok(original)
  bridge.setActive(true)
  await bridge.status(false)
  assert.deepEqual(events, [{ type: 'escape' }])
  assert.equal(await bridge.insert(original.token, final), false)
})

test('a rejected write or a blank transcript consumes the reservation', async (t) => {
  const { bridge } = start(t, 'stale')
  const changed = await bridge.capture()
  assert.ok(changed)
  assert.equal(await bridge.insert(changed.token, final), false)
  const blank = await bridge.capture()
  assert.ok(blank)
  assert.equal(await bridge.insert(blank.token, '  '), false)
  assert.equal(await bridge.insert(blank.token, final), false)
})

test('unavailable accessibility does not disable a separately functioning shortcut', async (t) => {
  const { bridge } = start(t, 'review')
  assert.deepEqual(await bridge.status(false), { available: true, accessibility: false, shortcut: true })
})

test('invalid input or a dead helper settles pending calls and interrupts active capture', async (t) => {
  const malformed = start(t, 'invalid')
  assert.deepEqual(await malformed.bridge.configure(null), unavailable)
  const { bridge, events } = start(t, 'crash')
  const target = await bridge.capture()
  assert.ok(target)
  bridge.setActive(true)
  assert.deepEqual(await bridge.status(false), unavailable)
  assert.deepEqual(events, [{ type: 'interrupted' }])
  assert.equal(await bridge.insert(target.token, final), false)
})

test('insertion timeout expires the token and allows review instead of cancelling the completed recording', async (t) => {
  const { bridge, events } = start(t, 'blocked')
  const target = await bridge.capture()
  assert.ok(target)
  bridge.setActive(true)
  assert.equal(await bridge.insert(target.token, final), false)
  assert.deepEqual(events, [])
  assert.equal(await bridge.insert(target.token, final), false)
})
