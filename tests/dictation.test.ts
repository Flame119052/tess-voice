import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { libraryDirectory } from './library-directory.js'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Library } from '../src/main/library.js'
import { Dictation } from '../src/main/dictation.js'
import type { EnglishNormalizer } from '../src/main/s1.js'
import { S1_ID, S1_NAME } from '../src/shared/normalizer.js'
import { COHERE_NANO_ID } from '../src/recognition/models.js'
import type { AppEvent, Start } from '../src/shared/api.js'
import type { LocalRecognition, Preview, Transcript } from '../src/recognition/index.js'

function setup(
  t: TestContext,
  normalizer?: EnglishNormalizer,
  canPreload?: () => boolean,
  ready?: Promise<boolean>,
  responsive = false,
  verified?: Promise<boolean>,
) {
  const dir = libraryDirectory('voice-library-')
  const library = new Library(dir)
  t.after(() => {
    library.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const events: AppEvent[] = []
  const insertions: string[][] = []
  const releases: string[] = []
  const activity: boolean[] = []
  const result = Promise.withResolvers<Transcript>()
  const insert = Promise.withResolvers<boolean>()
  let preview: (preview: Preview) => void
  let fail: (error: Error) => void
  const releaseIdle = t.mock.fn(() => {})
  let processedSamples = 0
  const recognition: Pick<LocalRecognition, 'start' | 'releaseIdle'> = {
    releaseIdle,
    start(options, partial, onError) {
      preview = partial
      fail = onError
      return {
        id: options.id,
        ready,
        verified,
        get processedSamples() {
          return processedSamples
        },
        feed(pcm) {
          processedSamples += pcm.length
        },
        drain: async () => {},
        finish: () => result.promise,
        cancel() {},
      }
    },
  }
  const dictation = new Dictation(
    recognition,
    library,
    {
      setActive: (value) => activity.push(value),
      release: (token) => releases.push(token),
      insert: async (token, text) => {
        insertions.push([token, text])
        return insert.promise
      },
    },
    (event) => events.push(event),
    normalizer,
    undefined,
    canPreload,
    responsive,
  )
  const id = crypto.randomUUID()
  const target = { token: 'target', app: 'Editor' }
  function start(change: Partial<Start> = {}) {
    const source: Start = {
      id,
      target,
      modeId: 'default',
      title: '',
      kind: 'dictation',
      imported: false,
      ...change,
    }
    dictation.begin(source)
    dictation.feed(source.id, Float32Array.of(0, 0.5, -1, 1), source.imported)
  }
  return {
    dir,
    releaseIdle,
    library,
    dictation,
    id,
    events,
    activity,
    insertions,
    releases,
    result,
    insert,
    start,
    partial: (text = 'Set the timeout to forty') =>
      preview({ id, revision: 1, committed: '', tentative: text }),
    fail: (message: string) => fail(new Error(message)),
  }
}

test('one final insert, a reversible correction and exact recognition details without audio', async (t) => {
  const h = setup(t)
  h.start()
  h.partial()
  assert.equal(h.events[0].type, 'preview')
  assert.deepEqual(h.insertions, [])
  const raw = {
    id: h.id,
    text: 'Set the timeout to forty, sorry, fourteen seconds',
    words: [{ text: 'fourteen', startMs: 820, endMs: 1100, confidence: 0.91, alternatives: ['forty'] }],
  }
  h.result.resolve(raw)
  h.insert.resolve(true)
  const { entry, inserted } = await h.dictation.finish(h.id)
  assert.equal(inserted, true)
  assert.equal(entry.language, 'en')
  assert.equal(entry.text, 'Set the timeout to 14 seconds.')
  assert.equal(entry.raw, raw.text)
  assert.deepEqual(h.insertions, [['target', entry.text]])
  assert.deepEqual(h.activity, [true, false])
  assert.deepEqual(h.releases, ['target'])
  assert.deepEqual(h.library.details(h.id), raw)
  assert.equal(h.library.get(h.id).audio, false)
  assert.throws(() => h.library.audio(h.id), /no saved recording/)
  await assert.rejects(h.dictation.finish(h.id), /no longer active/)
  assert.equal(h.insertions.length, 1)
  h.library.edit(h.id, { text: 'My own wording' })
  assert.equal(h.library.get(h.id).raw, raw.text)
  assert.equal((await h.dictation.reprocess(h.id, 'code')).text, raw.text)
  assert.equal(h.insertions.length, 1)
})

test('Cohere and S1-mini use one identity, send only raw words locally and keep the original', async (t) => {
  const raw = 'um open speech service dot ts on test one'
  const calls: unknown[] = []
  const h = setup(t, {
    async clean(id, text, style) {
      calls.push({ id, text, style })
      return 'Open speech service dot ts on test one.'
    },
  })
  const network = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('No requests allowed')
  })
  const prefs = h.library.preferences
  h.library.save({
    ...prefs,
    modelId: COHERE_NANO_ID,
    modes: prefs.modes.map((m) => ({ ...m, language: 'en', languageModel: S1_ID })),
    vocabulary: [
      { term: 'SpeechService.ts', aliases: ['speech service dot ts'] },
      { term: 'tess-1', aliases: ['test one'] },
    ],
  })
  h.start()
  h.result.resolve({ id: h.id, text: raw, language: 'en' })
  h.insert.resolve(true)
  const { entry } = await h.dictation.finish(h.id)
  assert.deepEqual(calls, [{ id: h.id, text: raw, style: 'dictation' }])
  assert.equal(entry.model, 'Cohere Transcribe 2 Nano')
  assert.equal(entry.formatter, S1_NAME)
  assert.equal(entry.raw, raw)
  assert.equal(entry.text, 'Open SpeechService.ts on tess-1.')
  assert.deepEqual(h.insertions, [['target', entry.text]])
  assert.equal((await h.dictation.reprocess(h.id, 'code')).text, raw)
  assert.equal(h.library.get(h.id).formatter, undefined)
  assert.equal(network.mock.callCount(), 0)
})

test('only prewarm for live dictation and release speech before cleanup under pressure', async (t) => {
  for (const kind of ['dictation', 'meeting', 'file'] as const) {
    const prepare = t.mock.fn(async () => true)
    const releaseMemoryPressure = t.mock.fn(() => {})
    let quick = true
    const h = setup(
      t,
      {
        prepare,
        releaseMemoryPressure,
        async clean(_id, text) {
          assert.equal(h.releaseIdle.mock.callCount(), 1)
          return text + '.'
        },
      },
      () => quick,
    )
    const prefs = h.library.preferences
    h.library.save({
      ...prefs,
      keepReady: true,
      modelId: COHERE_NANO_ID,
      modes: prefs.modes.map((m) => ({ ...m, language: 'en', languageModel: S1_ID })),
    })
    h.start({ kind, imported: kind === 'file', target: null })
    assert.equal(prepare.mock.callCount(), Number(kind === 'dictation'))
    assert.equal(releaseMemoryPressure.mock.callCount(), Number(kind !== 'dictation'))
    assert.equal(h.releaseIdle.mock.callCount(), 0)
    if (kind === 'dictation') quick = false
    h.result.resolve({ id: h.id, text: 'Keep my words', language: 'en' })
    const result = await h.dictation.finish(h.id)
    assert.equal(result.entry.formatter, S1_NAME)
    assert.equal(result.entry.text, 'Keep my words.')
    assert.equal(h.releaseIdle.mock.callCount(), 1)
  }
})

test('a late speech startup cannot launch cleanup for a cancelled or constrained take', async (t) => {
  for (const phase of ['recording', 'cancelled', 'pressure'] as const) {
    const ack = Promise.withResolvers<boolean>()
    const prepare = t.mock.fn(async () => true)
    let quick = true
    const h = setup(t, { prepare, clean: async () => 'unused' }, () => quick, ack.promise)
    const prefs = h.library.preferences
    h.library.save({
      ...prefs,
      keepReady: true,
      modes: prefs.modes.map((m) => ({ ...m, language: 'en', languageModel: S1_ID })),
    })
    h.start()
    assert.equal(prepare.mock.callCount(), 0)
    if (phase === 'cancelled') h.dictation.cancel(h.id)
    if (phase === 'pressure') quick = false
    ack.resolve(true)
    await ack.promise
    assert.equal(prepare.mock.callCount(), Number(phase === 'recording'))
    h.dictation.cancel(h.id)
    assert.equal(h.insertions.length, 0)
    assert.equal(h.library.list().length, 0)
  }
})

test('only the S1 file check can run between Nano verification and its ready signal', async (t) => {
  for (const action of ['ready', 'escape', 'skip', 'pressure', 'failed', 'meeting', 'sequential']) {
    let quick = true
    const verified = Promise.withResolvers<boolean>()
    const ready = Promise.withResolvers<boolean>()
    const calls: AbortSignal[] = []
    const prepare = t.mock.fn(async () => true)
    const h = setup(
      t,
      { preverify: (signal) => calls.push(signal), prepare, clean: async () => assert.fail() },
      () => quick,
      ready.promise,
      true,
      verified.promise,
    )
    const prefs = h.library.preferences
    h.library.save({
      ...prefs,
      keepReady: action !== 'sequential',
      modelId: COHERE_NANO_ID,
      modes: prefs.modes.map((m) => ({ ...m, language: 'en', languageModel: S1_ID })),
    })
    h.start({ kind: action === 'meeting' ? 'meeting' : 'dictation' })
    assert.equal(calls.length, 0)
    if (action === 'pressure') quick = false
    verified.resolve(action !== 'failed')
    await verified.promise
    assert.equal(calls.length, Number(['ready', 'escape', 'skip'].includes(action)), action)
    assert.equal(prepare.mock.callCount(), 0)
    if (action === 'escape') h.dictation.cancel(h.id)
    if (action === 'skip') h.dictation.skip(h.id)
    if (calls.length) assert.equal(calls[0].aborted, action !== 'ready')
    ready.resolve(action !== 'failed')
    await ready.promise
    assert.equal(prepare.mock.callCount(), Number(action === 'ready'), action)
    h.dictation.cancel()
  }
})

test('a late S1-mini result after Escape cannot insert or write history', async (t) => {
  const pending = Promise.withResolvers<string>()
  const started = Promise.withResolvers<AbortSignal>()
  const h = setup(t, {
    clean(_id, _text, _style, signal) {
      started.resolve(signal)
      return pending.promise
    },
  })
  const prefs = h.library.preferences
  h.library.save({ ...prefs, modes: prefs.modes.map((m) => ({ ...m, languageModel: S1_ID })) })
  h.start()
  h.result.resolve({ id: h.id, text: 'unfinished', language: 'en' })
  const finishing = h.dictation.finish(h.id)
  const stop = await started.promise
  assert.deepEqual(h.events.at(-1), { type: 'cleaning', id: h.id, draft: 'unfinished' })
  assert.deepEqual(h.insertions, [])
  h.dictation.cancel(h.id)
  assert.equal(stop.aborted, true)
  pending.resolve('Too late')
  await assert.rejects(finishing, /cancelled/)
  assert.deepEqual(h.library.list(), [])
  assert.deepEqual(h.insertions, [])
})

test('a short release can warm S1 during final recognition, unless skipped or revoked', async (t) => {
  for (const action of ['release', 'skip', 'revoke']) {
    const ack = Promise.withResolvers<boolean>()
    const prepare = t.mock.fn(async () => true)
    const h = setup(t, { prepare, clean: async (_id, text) => text }, () => true, ack.promise, true)
    const p = h.library.preferences
    h.library.save({
      ...p,
      keepReady: true,
      modes: p.modes.map((m) => ({ ...m, language: 'en', languageModel: S1_ID })),
    })
    h.start({ target: null })
    const done = h.dictation.finish(h.id)
    if (action === 'skip') h.dictation.skip(h.id)
    if (action === 'revoke') h.library.save(p)
    ack.resolve(true)
    await ack.promise
    assert.equal(prepare.mock.callCount(), Number(action === 'release'))
    h.result.resolve({ id: h.id, text: 'Thanks.', language: 'en' })
    assert.equal((await done).entry.text, 'Thanks.')
  }
})

test('only show a bounded speech result while formatting and respect disabled preview', async (t) => {
  for (const realtime of [true, false]) {
    const h = setup(t, { clean: async () => 'Finished.' })
    const prefs = h.library.preferences
    h.library.save({
      ...prefs,
      realtime,
      modes: prefs.modes.map((m) => ({ ...m, languageModel: S1_ID })),
    })
    const text = 'Term 🎙' + 'x'.repeat(2399)
    h.start({ target: null })
    h.result.resolve({ id: h.id, text, language: 'en' })
    const { entry } = await h.dictation.finish(h.id)
    const event = h.events.find((e) => e.type === 'cleaning')
    assert.ok(event)
    assert.equal(event.draft, realtime ? 'x'.repeat(2399) : undefined)
    assert.equal(entry.raw, text)
    assert.equal(entry.text, 'Finished.')
  }
})

test('an unverifiable external selection offers review without trying a second method', async (t) => {
  const h = setup(t)
  h.start()
  h.result.resolve({ id: h.id, text: 'delete that' })
  h.insert.resolve(false)
  const completed = await h.dictation.finish(h.id)
  assert.equal(completed.inserted, false)
  assert.match(completed.warning || '', /confirm insertion/)
  assert.deepEqual(h.insertions, [['target', 'Delete that.']])
  assert.equal(h.library.get(h.id).raw, 'delete that')
})

test('Escape before a late final cannot save, insert, or interfere with a new utterance', async (t) => {
  const h = setup(t)
  h.start()
  const pending = h.dictation.finish(h.id)
  h.dictation.cancel(h.id)
  const second = crypto.randomUUID()
  h.start({ id: second, target: null })
  h.result.resolve({ id: h.id, text: 'obsolete' })
  await assert.rejects(pending, /cancelled/)
  assert.deepEqual(h.library.list(), [])
  assert.deepEqual(h.insertions, [])
  assert.equal(h.dictation.active, second)
  h.dictation.cancel(second)
})

test('cancelling while waiting for the editor discards the unconfirmed result', async (t) => {
  const h = setup(t)
  h.start()
  h.result.resolve({ id: h.id, text: 'I changed the selection' })
  const done = h.dictation.finish(h.id)
  await Promise.resolve()
  assert.equal(h.insertions.length, 1)
  h.dictation.cancel()
  h.insert.resolve(false)
  await assert.rejects(done, /cancelled/)
  assert.deepEqual(h.library.list(), [])
  assert.deepEqual(h.releases, ['target'])
})

test('recognition failure immediately deactivates the editor and releases the target', (t) => {
  const h = setup(t)
  h.start()
  h.fail('No microphone')
  assert.equal(h.dictation.active, undefined)
  assert.deepEqual(h.events, [{ type: 'failure', id: h.id, error: 'No microphone' }])
  assert.deepEqual(h.activity, [true, false])
  assert.deepEqual(h.releases, ['target'])
})

test('consent withdrawn before the final prevents both Ollama and paste', async (t) => {
  const h = setup(t)
  const prefs = h.library.preferences
  const requests = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 500 }))
  h.library.save({ ...prefs, modes: prefs.modes.map((m) => ({ ...m, languageModel: 'local-model' })) })
  h.start()
  h.library.save({ ...prefs, autoPaste: false })
  h.result.resolve({ id: h.id, text: 'private phrase' })
  const { entry } = await h.dictation.finish(h.id)
  assert.equal(entry.text, 'Private phrase.')
  assert.equal(requests.mock.callCount(), 0)
  assert.deepEqual(h.insertions, [])
})

test('an unavailable cleanup service falls back to original text for review without rerouting', async (t) => {
  const h = setup(t)
  const prefs = h.library.preferences
  h.library.save({ ...prefs, modes: prefs.modes.map((m) => ({ ...m, languageModel: 'example' })) })
  const urls: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: URL | string | Request) => {
    urls.push(String(input))
    throw new Error('offline')
  })
  h.start()
  h.result.resolve({ id: h.id, text: 'only here' })
  const { entry, warning } = await h.dictation.finish(h.id)
  assert.equal(entry.text, entry.raw)
  assert.match(warning || '', /Ollama/)
  assert.deepEqual(urls, ['http://127.0.0.1:11434/api/tags'])
  assert.deepEqual(h.insertions, [])
})

test('live meeting notes stay separate from the transcript and any cleanup request', async (t) => {
  const h = setup(t)
  const prefs = h.library.preferences
  h.library.save({ ...prefs, modes: prefs.modes.map((m) => ({ ...m, languageModel: 'example' })) })
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    if (!init.body) return Response.json({ models: [{ name: 'example' }] })
    requests.push(String(init.body))
    return Response.json({ message: { content: 'Edited transcript' } })
  })
  h.start({ kind: 'meeting' })
  h.result.resolve({ id: h.id, text: 'Meeting transcript' })
  const { entry } = await h.dictation.finish(h.id, 'My private notes')
  assert.equal(entry.notes, 'My private notes')
  assert.equal(h.library.get(h.id).notes, entry.notes)
  assert.equal(entry.text, 'Edited transcript')
  assert.equal(requests.length, 1)
  assert.ok(!requests[0].includes(entry.notes))
  assert.deepEqual(h.insertions, [])
})

test('a meeting never pastes, and optional playback can be removed separately from notes', async (t) => {
  const h = setup(t)
  h.library.save({ ...h.library.preferences, keepAudio: true })
  h.start({ kind: 'meeting', imported: true, title: 'Meeting' })
  h.result.resolve({ id: h.id, text: 'We should follow up' })
  const { entry } = await h.dictation.finish(h.id)
  assert.deepEqual(h.insertions, [])
  assert.equal(entry.app, '')
  assert.equal(entry.audio, true)
  const wave = Buffer.from(h.library.audio(h.id))
  assert.equal(wave.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wave.readUInt32LE(24), 16000)
  assert.equal(wave.readUInt32LE(40), 8)
  assert.equal(wave.readInt16LE(48), -32768)
  h.library.edit(h.id, { notes: 'Private notes' })
  h.library.deleteAudio()
  assert.equal(h.library.get(h.id).audio, false)
  assert.throws(() => h.library.audio(h.id))
  assert.equal(h.library.list()[0].notes, 'Private notes')
  h.library.delete([h.id])
  assert.deepEqual(h.library.list(), [])
  assert.throws(() => h.library.details(h.id))
})

test('session-only history cannot persist text, metadata or audio to SQLite', async (t) => {
  const h = setup(t)
  h.library.save({ ...h.library.preferences, retention: 'session', keepAudio: true })
  h.start({ kind: 'file', imported: true })
  const text = 'synthetic confidential note'
  h.result.resolve({ id: h.id, text })
  await h.dictation.finish(h.id)
  assert.equal(h.library.get(h.id).audio, false)
  assert.equal(h.library.details(h.id).text, text)
  assert.equal(readFileSync(join(h.dir, 'library.sqlite')).includes(text), false)
  const another = new Library(h.dir)
  try {
    assert.deepEqual(another.list(), [])
    assert.equal(another.preferences.retention, 'session')
  } finally {
    another.close()
  }
})

async function warmTake(
  t: TestContext,
  clean: EnglishNormalizer['clean'],
  ready: boolean | Promise<boolean> = true,
  canPreload = () => true,
) {
  const h = setup(t, { prepare: () => Promise.resolve(ready), clean }, canPreload, undefined, true)
  const p = h.library.preferences
  h.library.save({
    ...p,
    keepReady: true,
    modelId: COHERE_NANO_ID,
    realtime: true,
    modes: p.modes.map((m) => ({ ...m, language: 'en', languageModel: S1_ID })),
  })
  h.start()
  await Promise.resolve()
  h.dictation.feed(h.id, new Float32Array(16000).fill(0.5))
  h.partial('Meet at two.')
  return h
}

test('a pause during formatter startup can overlap final recognition without committing a guess', async (t) => {
  for (const phase of ['recording', 'released', 'late preview']) {
    const ready = Promise.withResolvers<boolean>()
    const clean = t.mock.fn(async (_id: string, text: string) => text.replace('two', '2'))
    const h = await warmTake(t, clean, ready.promise)
    if (phase === 'late preview') h.partial('Meet at')
    h.dictation.feed(h.id, new Float32Array(phase === 'recording' ? 3840 : 1280))
    const done = phase === 'recording' ? undefined : h.dictation.finish(h.id)
    assert.equal(clean.mock.callCount(), 0)
    ready.resolve(true)
    await ready.promise
    if (phase === 'late preview') {
      assert.equal(clean.mock.callCount(), 0)
      h.partial('Meet at two.')
    }
    assert.equal(clean.mock.callCount(), 1, phase)
    assert.deepEqual(h.insertions, [])
    assert.deepEqual(h.library.list(), [])
    h.result.resolve({ id: h.id, text: 'Meet at two.', language: 'en' })
    h.insert.resolve(true)
    const { entry } = await (done ?? h.dictation.finish(h.id))
    assert.equal(entry.text, 'Meet at 2.')
    assert.equal(clean.mock.callCount(), 1)
  }
})

test('late formatter readiness cannot restart a completed, cancelled or skipped job', async (t) => {
  for (const action of ['cancel', 'skip', 'final', 'pressure']) {
    let quick = true
    const ready = Promise.withResolvers<boolean>()
    const clean = t.mock.fn(async (_id: string, text: string) => text.replace('two', '2'))
    const h = await warmTake(t, clean, ready.promise, () => quick)
    h.dictation.feed(h.id, new Float32Array(3840))
    const done = h.dictation.finish(h.id)
    if (action === 'cancel') h.dictation.cancel(h.id)
    if (action === 'skip') h.dictation.skip(h.id)
    if (action === 'pressure') quick = false
    if (action === 'final') h.result.resolve({ id: h.id, text: 'Meet at three.', language: 'en' })
    ready.resolve(true)
    await ready.promise
    assert.equal(clean.mock.callCount(), Number(action === 'final'))
    h.result.resolve({ id: h.id, text: 'Meet at three.', language: 'en' })
    h.insert.resolve(true)
    if (action === 'cancel') await assert.rejects(done, /cancelled/)
    else assert.equal((await done).entry.text, 'Meet at three.')
    assert.equal(clean.mock.callCount(), Number(action === 'final' || action === 'pressure'))
  }
})

test('a corrected preview stops a stale local job before the final pass', async (t) => {
  const signals: AbortSignal[] = []
  const h = await warmTake(t, async (_id, text, _style, signal) => {
    signals.push(signal)
    return text.replace('three', '3')
  })
  h.dictation.feed(h.id, new Float32Array(3840))
  assert.equal(signals.length, 1)
  h.partial('Meet at three.')
  assert.ok(signals[0].aborted)
  h.dictation.feed(h.id, new Float32Array(3840))
  assert.equal(signals.length, 1)
  h.result.resolve({ id: h.id, text: 'Meet at three.', language: 'en' })
  h.insert.resolve(true)
  assert.equal((await h.dictation.finish(h.id)).entry.text, 'Meet at 3.')
  assert.equal(signals.length, 2)
})

test('a quiet pause overlaps one local cleanup, never inserting or saving a provisional phrase', async (t) => {
  const clean = t.mock.fn(async (_id: string, text: string) => text.replace('two', '2'))
  const h = await warmTake(t, clean)
  h.dictation.feed(h.id, new Float32Array(3800))
  assert.equal(clean.mock.callCount(), 0)
  h.dictation.feed(h.id, new Float32Array(40))
  assert.equal(clean.mock.callCount(), 1)
  h.dictation.feed(h.id, new Float32Array(8000))
  assert.deepEqual(h.insertions, [])
  assert.deepEqual(h.library.list(), [])
  assert.ok(!h.events.some((event) => event.type === 'cleaning'))
  await new Promise<void>((done) => setImmediate(done))
  h.result.resolve({ id: h.id, text: 'Meet at two.', language: 'en' })
  h.insert.resolve(true)
  const { entry } = await h.dictation.finish(h.id)
  assert.equal(entry.raw, 'Meet at two.')
  assert.equal(entry.text, 'Meet at 2.')
  assert.ok(!h.events.some((event) => event.type === 'cleaning'))
  assert.equal(clean.mock.callCount(), 1)
  assert.deepEqual(h.insertions, [['target', 'Meet at 2.']])
})

test('release can overlap a short quiet tail and a revised final cancels the obsolete request', async (t) => {
  const stopped: AbortSignal[] = []
  const calls: string[] = []
  const h = await warmTake(t, async (_id, text, _style, signal) => {
    calls.push(text)
    stopped.push(signal)
    if (calls.length === 1)
      return new Promise<string>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    return text.toUpperCase()
  })
  h.dictation.feed(h.id, new Float32Array(1600))
  assert.deepEqual(calls, [])
  const done = h.dictation.finish(h.id)
  assert.deepEqual(calls, ['Meet at two.'])
  assert.deepEqual(h.insertions, [])
  h.result.resolve({ id: h.id, text: 'Meet at two?', language: 'en' })
  h.insert.resolve(true)
  const { entry } = await done
  assert.ok(stopped[0].aborted)
  assert.deepEqual(calls, ['Meet at two.', 'Meet at two?'])
  assert.equal(entry.text, 'MEET AT TWO?')
  assert.deepEqual(h.insertions, [['target', 'MEET AT TWO?']])
})

test('skipping, Escape and failed speculation cannot leak early text', async (t) => {
  for (const end of ['skip', 'escape', 'failed']) {
    const signals: AbortSignal[] = []
    const h = await warmTake(t, async (_id, text, _style, signal) => {
      signals.push(signal)
      if (end === 'failed' && signals.length === 1) throw Error('A speculative request failed')
      return text.toUpperCase()
    })
    h.dictation.feed(h.id, new Float32Array(4100))
    assert.equal(signals.length, 1)
    if (end === 'escape') {
      h.dictation.cancel(h.id)
      assert.ok(signals[0].aborted)
      h.partial('Stale.')
      assert.deepEqual(h.insertions, [])
      assert.deepEqual(h.library.list(), [])
      continue
    }
    if (end === 'skip') h.dictation.skip(h.id)
    h.result.resolve({ id: h.id, text: 'Meet at two.', language: 'en' })
    h.insert.resolve(true)
    const result = await h.dictation.finish(h.id)
    assert.equal(result.warning, undefined)
    assert.equal(result.entry.text, end === 'skip' ? 'Meet at two.' : 'MEET AT TWO.')
    assert.equal(signals.length, end === 'skip' ? 1 : 2)
  }
})

test('pressure, a cold worker, a stale draft and withdrawn cleanup each suppress provisional work', async (t) => {
  for (const reason of ['pressure', 'cold', 'stale', 'disabled', 'long', 'fragment']) {
    const clean = t.mock.fn(async () => 'Should not happen')
    let allowed = true
    const h = await warmTake(t, clean, reason !== 'cold', () => allowed)
    if (reason === 'pressure') allowed = false
    if (reason === 'disabled') {
      const p = h.library.preferences
      h.library.save({ ...p, modes: p.modes.map((m) => ({ ...m, cleanup: false })) })
    }
    if (reason === 'stale') h.dictation.feed(h.id, new Float32Array(3200).fill(0.5))
    if (reason === 'fragment') h.partial('Meet at')
    if (reason === 'long') {
      for (let i = 0; i < 12; i++) h.dictation.feed(h.id, new Float32Array(16000).fill(0.5))
      h.partial('Still speaking.')
    }
    h.dictation.feed(h.id, new Float32Array(8192))
    assert.equal(clean.mock.callCount(), 0, reason)
    h.dictation.cancel()
  }
})
