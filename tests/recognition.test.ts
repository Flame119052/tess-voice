import assert from 'node:assert/strict'
import { execFileSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Transcript as NativeTranscript } from 'transcribe-cpp'
import { appendTranscript } from '../src/recognition/decoder.js'
import {
  DEFAULT_MODEL_ID,
  LocalRecognition,
  MODELS,
  type Preview,
  type Transcript,
} from '../src/recognition/index.js'
import { releaseFor } from '../src/recognition/models.js'
import { RATE, type Request } from '../src/recognition/protocol.js'
import { Session } from '../src/recognition/session.js'
import { install, verify } from '../src/recognition/store.js'

async function tempDir(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'recognition-test-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  return root
}

const bytes = Buffer.from('synthetic voice model')
const release = {
  ...releaseFor(DEFAULT_MODEL_ID),
  size: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex'),
}

test('the model catalog pins every file and rejects paths not in the catalog', async (t) => {
  const root = await tempDir(t)
  const engine = new LocalRecognition(root)
  t.after(() => engine.dispose())
  assert.equal(new Set(MODELS.map((m) => m.id)).size, MODELS.length)
  for (const info of MODELS) {
    const model = releaseFor(info.id)
    assert.match(model.sha256, /^[0-9a-f]{64}$/)
    assert.match(
      model.url,
      /^https:\/\/huggingface\.co\/handy-computer\/[\w.-]+\/resolve\/[0-9a-f]{40}\/[\w.-]+\.gguf$/,
    )
  }
  assert.ok((await engine.list()).every((m) => !m.installed))
  await assert.rejects(engine.download('../bad'), /Unknown/)
  await assert.rejects(engine.remove('../bad'), /Unknown/)
  await writeFile(join(root, release.filename), bytes)
  assert.ok(!(await engine.list()).find((m) => m.id === release.id)?.installed)
  await engine.remove(release.id)
  assert.deepEqual(await readdir(root), [])
})

test('the installer streams, validates, then atomically publishes a model and reuses it offline', async (t) => {
  const root = await tempDir(t)
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(bytes))
  const progress: number[] = []
  const signal = new AbortController().signal
  await install(root, release, (event) => progress.push(event.received), signal)
  assert.equal(progress[0], 0)
  assert.equal(progress.at(-1), bytes.length)
  assert.deepEqual(await readdir(root), [release.filename])
  assert.deepEqual(await readFile(join(root, release.filename)), bytes)
  assert.ok(await verify(root, release))
  await install(root, release, undefined, signal)
  assert.equal(request.mock.callCount(), 1)
})

test('local model import checks the pinned digest without contacting the network', async (t) => {
  const root = await tempDir(t)
  const source = join(root, 'existing.gguf')
  const request = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'))
  const signal = new AbortController().signal
  await writeFile(source, 'short')
  await assert.rejects(install(root, release, undefined, signal, source), /matching/)
  await writeFile(source, Buffer.alloc(bytes.length))
  await assert.rejects(install(root, release, undefined, signal, source), /damaged/)
  assert.deepEqual(await readdir(root), ['existing.gguf'])
  await writeFile(source, bytes)
  await install(root, release, undefined, signal, source)
  assert.ok(await verify(root, release))
  assert.deepEqual(await readFile(source), bytes)
  assert.equal(request.mock.callCount(), 0)
})

test('a failed or aborted model transfer never replaces the existing file', async (t) => {
  const root = await tempDir(t)
  const path = join(root, release.filename)
  await writeFile(path, 'old')
  const download = () => install(root, release, undefined, new AbortController().signal)
  let response = new Response('short')
  t.mock.method(globalThis, 'fetch', async () => response)
  await assert.rejects(download(), /incomplete/)
  response = new Response(Buffer.alloc(bytes.length))
  await assert.rejects(download(), /damaged/)
  response = new Response(Buffer.alloc(bytes.length + 1))
  await assert.rejects(download(), /exceeds/)
  response = new Response('failed', { status: 503 })
  await assert.rejects(download(), /503/)
  response = new Response(bytes)
  const controller = new AbortController()
  await assert.rejects(
    install(root, release, () => controller.abort(), controller.signal),
    { name: 'AbortError' },
  )
  assert.deepEqual(await readdir(root), [release.filename])
  assert.equal(await readFile(path, 'utf8'), 'old')
})

function fakeSession(options: { fastPreview?: boolean; realtime?: boolean } = {}) {
  const sent: Request[] = []
  const seen: Preview[] = []
  const errors: Error[] = []
  const kept: boolean[] = []
  const worker = { send: (msg: Request) => sent.push(msg) } as unknown as ChildProcess
  const session = new Session(
    worker,
    { id: 'one', modelId: DEFAULT_MODEL_ID, ...options },
    (p) => seen.push(p),
    (error) => errors.push(error),
    (keep) => kept.push(keep),
  )
  session.begin('/unused')
  return { session, sent, seen, errors, kept }
}

test('a responsive take handles a late first syllable and release under backpressure', async () => {
  const { session, sent } = fakeSession({ fastPreview: true })
  session.reply({ kind: 'ack', id: 'one' })
  for (let i = 0; i < 4; i++) session.feed(new Float32Array(1024).fill(i / 10))
  assert.equal(sent.length, 2)
  const first = sent[1]
  assert.equal(first.kind, 'audio')
  assert.equal(first.pcm.length, 4096)
  session.feed(new Float32Array(3072).fill(0.5))
  assert.equal(sent.length, 2)
  session.reply({ kind: 'ack', id: 'one' })
  const next = sent[2]
  assert.equal(next.kind, 'audio')
  assert.equal(next.pcm.length, 3072)
  session.feed(new Float32Array(384).fill(0.75))
  const done = session.finish()
  session.reply({ kind: 'ack', id: 'one' })
  const end = sent[3]
  assert.equal(end.kind, 'audio')
  assert.equal(end.final, true)
  assert.deepEqual(end.pcm, new Float32Array(384).fill(0.75))
  session.reply({ kind: 'final', id: 'one', result: { id: 'one', text: 'Hi' } })
  assert.equal((await done).text, 'Hi')
  const off = fakeSession({ fastPreview: true, realtime: false })
  off.session.reply({ kind: 'ack', id: 'one' })
  off.session.feed(new Float32Array(8000))
  assert.equal(off.sent.length, 1)
  off.session.cancel()
})

test('a capture burst is copied, coalesced and held until the worker acknowledges audio', async () => {
  const { session, sent, seen, kept } = fakeSession()
  const block = new Float32Array(RATE).fill(0.25)
  session.feed(block)
  block.fill(0)
  for (let i = 0; i < 4; i++) session.feed(block)
  const drained = session.drain()
  assert.equal(sent.length, 1)
  session.reply({ kind: 'ack', id: 'other' })
  assert.equal(sent.length, 1)
  session.reply({ kind: 'ack', id: 'one' })
  assert.equal(await session.ready, true)
  const frame = sent[1]
  assert.equal(frame.kind, 'audio')
  assert.equal(frame.pcm.length, RATE * 4)
  assert.equal(frame.skipPreview, true)
  assert.equal(frame.pcm[0], 0.25)
  assert.equal(frame.pcm[RATE], 0)
  const done = session.finish()
  const preview = { id: 'one', revision: 1, committed: '', tentative: 'test one' }
  session.reply({ kind: 'ack', id: 'one', preview })
  await drained
  assert.deepEqual(seen, [preview])
  assert.equal(sent.length, 3)
  assert.equal(sent[2].kind, 'audio')
  assert.equal(sent[2].final, true)
  const result = { id: 'one', text: 'tess-1' }
  session.reply({ kind: 'final', id: 'one', result })
  assert.deepEqual(await done, result)
  assert.equal(session.finish(), done)
  assert.deepEqual(kept, [true])
})

test('release during model load skips even a one-sample backlog without dropping it', async () => {
  const { session, sent } = fakeSession({ fastPreview: true })
  const samples = new Float32Array(RATE * 4 + 1)
  samples[samples.length - 1] = 0.5
  session.feed(samples)
  const done = session.finish()
  session.reply({ kind: 'ack', id: 'one' })
  const frame = sent[1]
  assert.equal(frame.kind, 'audio')
  assert.equal(frame.skipPreview, true)
  assert.equal(frame.final, false)
  assert.equal(session.processedSamples, 0)
  session.reply({ kind: 'ack', id: 'one' })
  assert.equal(session.processedSamples, 4 * RATE)
  const last = sent[2]
  assert.equal(last.kind, 'audio')
  assert.equal(last.final, true)
  assert.deepEqual(last.pcm, Float32Array.of(0.5))
  session.reply({ kind: 'final', id: 'one', result: { id: 'one', text: 'Hi' } })
  assert.equal((await done).text, 'Hi')
})

test('Escape rejects outstanding waits immediately and ignores late replies', async () => {
  const { session, seen, errors, kept } = fakeSession()
  session.feed(new Float32Array(RATE * 4))
  const drained = session.drain()
  const done = session.finish()
  session.cancel()
  session.cancel()
  assert.equal(await session.ready, false)
  session.reply({ kind: 'final', id: 'one', result: { id: 'one', text: 'late' } })
  await Promise.all([
    assert.rejects(done, { name: 'AbortError' }),
    assert.rejects(drained, { name: 'AbortError' }),
  ])
  assert.deepEqual(kept, [false])
  assert.deepEqual(seen, [])
  assert.deepEqual(errors, [])
})

test('invalid input fails live recording exactly once', async () => {
  const { session, errors, kept } = fakeSession()
  session.feed(new Float32Array([NaN]))
  session.feed(new Float32Array([Infinity]))
  assert.equal(errors.length, 1)
  await assert.rejects(session.finish(), /Invalid microphone samples/)
  assert.deepEqual(kept, [false])
})

test('timings stay tied to their real audio offset and missing metadata stays absent', () => {
  const transcript: Transcript = { id: 'speech', text: '' }
  const native: NativeTranscript = {
    rawText: 'hello',
    speakerSegments: [],
    timings: { loadMs: 0, melMs: 0, encodeMs: 0, decodeMs: 0 },
    text: 'hello',
    language: 'en',
    timestampKind: 'token',
    words: [{ text: 'hello', segIndex: 0, firstToken: 0, nTokens: 1, t0Ms: 120, t1Ms: 240 }],
    segments: [],
    tokens: [{ text: 'hello', id: 1, segIndex: 0, wordIndex: 0, p: 0.95, t0Ms: 120, t1Ms: 240 }],
  }
  appendTranscript(transcript, native, 800)
  appendTranscript(
    transcript,
    {
      ...native,
      text: 'world',
      timestampKind: 'none',
      words: [],
      tokens: [{ ...native.tokens[0], text: ' world', p: 0, t0Ms: 0, t1Ms: 0 }],
    },
    1300,
  )
  assert.equal(transcript.text, 'hello world')
  assert.deepEqual(transcript.words, [{ text: 'hello', startMs: 920, endMs: 1040 }])
  assert.deepEqual(transcript.tokens, [
    { text: 'hello', startMs: 920, endMs: 1040, confidence: 0.95 },
    { text: ' world' },
  ])
})

test('a newer session supersedes the first, and a missing model fails during capture', async (t) => {
  const root = await tempDir(t)
  const engine = new LocalRecognition(root)
  t.after(() => engine.dispose())
  const options = { modelId: DEFAULT_MODEL_ID, id: 'first' }
  const errors: Error[] = []
  const first = engine.start(
    options,
    () => assert.fail(),
    (e) => errors.push(e),
  )
  const failed = Promise.withResolvers<Error>()
  const second = engine.start({ ...options, id: 'new' }, () => assert.fail(), failed.resolve)
  await assert.rejects(first.finish(), { name: 'AbortError' })
  assert.match((await failed.promise).message, /Download/)
  assert.deepEqual(errors, [])
  await assert.rejects(second.finish(), /Download/)
  assert.deepEqual(await readdir(root), [])
})

const modelRoot = process.env.SUPERWHISPER_TEST_MODELS
test('real local speech, warm model reuse and silence', { skip: !modelRoot }, async (t) => {
  const engine = new LocalRecognition(modelRoot!)
  t.after(() => engine.dispose())
  const pcm = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    "flite=text='Hello there. I would like to schedule a meeting for tomorrow afternoon.':voice=slt",
    '-ar',
    String(RATE),
    '-ac',
    '1',
    '-f',
    'f32le',
    '-',
  ])
  const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4)
  const options = { modelId: DEFAULT_MODEL_ID, id: 'clip' }
  const seen: Preview[] = []
  const speech = engine.start(options, (p) => seen.push(p), assert.fail)
  speech.feed(samples.subarray(0, 3 * RATE))
  await speech.drain()
  assert.ok(seen.length && seen.every((p) => p.id === 'clip'))
  speech.feed(samples.subarray(3 * RATE))
  const result = await speech.finish()
  assert.match(result.text, /meeting for tomorrow afternoon/i)
  const silence = engine.start({ ...options, id: 'silence' }, () => assert.fail(), assert.fail)
  silence.feed(new Float32Array(RATE * 4))
  assert.deepEqual(await silence.finish(), { id: 'silence', text: '' })
})
