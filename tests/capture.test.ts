import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Capture } from '../src/renderer/capture.js'
import type { Microphone, openMicrophone } from '../src/renderer/audio.js'
import type { API, Completed, Live, Start, SystemInfo } from '../src/shared/api.js'
import { defaultPreferences } from '../src/shared/preferences.js'
import { MODELS } from '../src/recognition/models.js'

function harness() {
  const system: SystemInfo = {
    platform: 'linux',
    version: 'test',
    preferences: defaultPreferences('linux'),
    desktop: { available: false, accessibility: false, shortcut: false },
    models: MODELS.map((m) => ({ ...m, installed: true })),
  }
  const done = Promise.withResolvers<Completed>()
  const opened = Promise.withResolvers<Microphone>()
  let delayed = false
  const completed: { result: Completed; review: boolean }[] = []
  const events: string[] = []
  const inserts: string[] = []
  const releases: string[] = []
  const errors: string[] = []
  const sources: Start[] = []
  const overlays: (Live | null)[] = []
  const activeInputs = new Set<number>()
  let valid = true
  let interrupted: Parameters<typeof openMicrophone>[3]
  let send: Parameters<typeof openMicrophone>[2]
  let device = 0
  const api: Partial<API> = {
    begin: async (source) => {
      sources.push(source)
    },
    feed: (_, pcm) => events.push('packet ' + pcm.length),
    overlay: (live, kind) => {
      overlays.push(kind === 'none' ? null : live)
    },
    finish: async () => {
      events.push('finish')
      return done.promise
    },
    release: (token) => {
      releases.push(token)
    },
    cancel: () => events.push('cancel'),
    skip: () => events.push('skip'),
  }
  const capture = new Capture(api as API, {
    info: () => system,
    bind: () => ({
      insert: (text) => {
        if (valid) inserts.push(text)
        return valid
      },
      release: () => events.push('unbind'),
    }),
    open: async (_settings, signal, onSamples, lost) => {
      interrupted = lost
      send = onSamples
      const id = ++device
      activeInputs.add(id)
      const close = () => {
        if (activeInputs.delete(id)) events.push('mic off')
      }
      signal.addEventListener('abort', close, { once: true })
      const mic = { stop: async () => close(), discard: close }
      if (delayed) {
        opened.resolve(mic)
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        )
      }
      return mic
    },
    changed: () => {},
    completed: (result, review) => completed.push({ result, review }),
    failed: (message) => errors.push(message),
    modelRequired: (id) => events.push('missing ' + id),
  })
  function finish(id: string) {
    // contextBridge values can be frozen.
    done.resolve(
      Object.freeze({
        entry: { id, text: 'Send it to Dell… actually, just show me what would happen.' },
        inserted: false,
      }) as Completed,
    )
  }
  return {
    capture,
    system,
    finish,
    errors,
    events,
    inserts,
    completed,
    sources,
    overlays,
    activeInputs,
    releases,
    lose: () => interrupted('Microphone lost'),
    feed: () => send(new Float32Array(512)),
    invalidate: () => {
      valid = false
    },
    delayDevice: () => {
      delayed = true
      return opened.promise
    },
  }
}

test('revisable text never enters the draft, hiding leaves capture active and Stop is synchronous', async () => {
  const h = harness()
  await h.capture.start()
  const id = h.sources[0].id
  h.capture.preview({ id, revision: 1, committed: 'Send it ', tentative: 'to Dell' })
  h.capture.preview({ id, revision: 2, committed: 'Send it to Dell… ', tentative: 'actually' })
  h.capture.preview({ id, revision: 1, committed: '', tentative: 'stale' })
  assert.equal(h.capture.live?.tentative, 'actually')
  assert.deepEqual(h.inserts, [])
  h.capture.display('none')
  assert.equal(h.overlays.at(-1), null)
  assert.equal(h.activeInputs.size, 1)
  h.feed()
  const stopped = h.capture.stop()
  assert.equal(h.activeInputs.size, 0)
  assert.deepEqual(h.events, ['packet 512', 'mic off'])
  await h.capture.stop()
  assert.equal(h.events.filter((item) => item === 'finish').length, 1)
  h.capture.cleaning(id, 'The speech model has finished.')
  h.capture.preview({ id, revision: 3, committed: 'late', tentative: 'words' })
  assert.equal(h.capture.live?.committed, 'The speech model has finished.')
  assert.equal(h.capture.live?.tentative, '')
  assert.deepEqual(h.inserts, [])
  h.finish(id)
  await stopped
  assert.deepEqual(h.inserts, ['Send it to Dell… actually, just show me what would happen.'])
  assert.equal(h.completed[0].review, false)
  assert.equal(h.capture.live, null)
})

test('Escape during slow recognition leaves a newer session and its draft alone', async () => {
  const h = harness()
  await h.capture.start()
  const old = h.sources[0].id
  const pending = h.capture.stop()
  await Promise.resolve()
  h.capture.cancel()
  await h.capture.start()
  const current = h.sources[1].id
  assert.notEqual(current, old)
  h.capture.preview({ id: old, revision: 3, tentative: 'obsolete', committed: '' })
  h.capture.cleaning(old, 'Stale speech result')
  h.capture.failure(old, 'late failure')
  h.finish(old)
  await pending
  assert.equal(h.capture.live?.id, current)
  assert.equal(h.capture.live?.committed, '')
  assert.equal(h.capture.live?.tentative, '')
  assert.equal(h.activeInputs.size, 1)
  assert.deepEqual([h.inserts, h.completed, h.errors], [[], [], []])
  h.capture.cancel()
  assert.equal(h.activeInputs.size, 0)
})

test('cancellation before microphone startup finishes does not resurrect capture', async () => {
  const h = harness()
  const opening = h.delayDevice()
  const starting = h.capture.start({ viaShortcut: true })
  await opening
  h.capture.shortcutUp()
  await starting
  assert.equal(h.capture.live, null)
  assert.equal(h.activeInputs.size, 0)
  assert.deepEqual(h.events, ['mic off', 'unbind', 'cancel'])
})

test('a paused microphone is released and a lost replacement cannot yield a transcript', async () => {
  const h = harness()
  await h.capture.start()
  await h.capture.pause()
  assert.equal(h.activeInputs.size, 0)
  assert.equal(h.capture.live?.paused, true)
  await h.capture.pause()
  assert.equal(h.activeInputs.size, 1)
  h.lose()
  assert.equal(h.activeInputs.size, 0)
  h.feed()
  assert.equal(h.events.at(-1), 'cancel')
  assert.deepEqual(h.errors, ['Microphone lost'])
  assert.equal(h.completed.length, 0)
})

test('moving the selection or revoking paste at any point keeps the draft intact and offers review', async () => {
  for (const change of ['selection', 'global', 'mode', 'disabled at start']) {
    const h = harness()
    if (change === 'disabled at start') h.system.preferences.autoPaste = false
    await h.capture.start()
    const p = h.system.preferences
    if (change === 'selection') h.invalidate()
    if (change === 'global' || change === 'disabled at start')
      h.system.preferences = { ...p, autoPaste: !p.autoPaste }
    if (change === 'mode')
      h.system.preferences = { ...p, modes: p.modes.map((m) => ({ ...m, autoPaste: false })) }
    const pending = h.capture.stop()
    h.finish(h.sources[0].id)
    await pending
    assert.deepEqual(h.inserts, [], change)
    assert.equal(h.completed[0].review, true, change)
  }
})

test('a missing model releases the editor token without asking for the mic', async () => {
  const h = harness()
  h.system.models.forEach((m) => {
    m.installed = false
  })
  await h.capture.start({ target: { app: 'Mail', token: 'once' } })
  assert.deepEqual(h.releases, ['once'])
  assert.equal(h.activeInputs.size, 0)
  assert.equal(h.sources.length, 0)
  assert.match(h.events[0], /^missing /)
})
