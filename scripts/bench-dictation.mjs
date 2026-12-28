// Compare two compiled trees with exactly the same helpers, model files and
// Flite inputs. No device, UI, selected text or persistent app profile is used.
// node scripts/bench-dictation.mjs --generate DIR
// node scripts/bench-dictation.mjs ROOT DIR MODELS HELPERS [baseline.jsonl] [core|tail]
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { generateSample, withNoise } from './practice-fixtures.mjs'
import { score } from './score-voice.mjs'

const [, , root, folder, weights, helpers, baseline, suite = 'all'] = process.argv
const sentence = 'Hello there. I would like to schedule a meeting for tomorrow afternoon.'
const technical = 'Open speech service dot T S on Tess one.'
const clips = [
  { name: 'quiet', reference: sentence },
  { name: 'noise', reference: sentence },
  { name: 'technical', reference: technical, identifiers: ['SpeechService.ts', 'tess-1'] },
  { name: 'pause', reference: sentence },
  { name: 'repeat', reference: sentence },
]
const path = (name) => join(folder, name + '.f32le')
assert.ok(root && folder)
if (root === '--generate') {
  mkdirSync(folder, { mode: 0o700 })
  const quiet = generateSample(sentence)
  const noisy = withNoise(new Float32Array(quiet.buffer, quiet.byteOffset, quiet.byteLength / 4))
  for (const [name, bytes] of Object.entries({
    quiet,
    noise: Buffer.from(noisy.buffer),
    technical: generateSample(technical),
  }))
    writeFileSync(path(name), bytes, { mode: 0o600, flag: 'wx' })
  process.exit(0)
}
assert.ok(weights && helpers)
assert.ok(['core', 'tail', 'all'].includes(suite))
const previous =
  baseline &&
  baseline !== '-' &&
  readFileSync(baseline, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
const load = (name) => import(pathToFileURL(resolve(root, 'dist/src', name + '.js')))
const { Dictation } = await load('main/dictation')
const { Library } = await load('main/library')
const { LocalRecognition } = await load('recognition/local')
const { NativeNano } = await load('recognition/nano')
const { LocalNormalizer } = await load('main/s1')
const { NativeS1 } = await load('main/s1-native')
const { S1_ID } = await load('shared/normalizer')
const { COHERE_NANO_ID: modelId } = await load('recognition/models')
const mac = process.platform === 'darwin'
const nanoDir = resolve(
  'node_modules/@transcribe-cpp',
  mac ? 'darwin-arm64-metal' : 'linux-x64-cpu-vulkan',
)
const lib = mac ? 'mac-arm64-metal' : 'linux-x64'
const s1Dir = resolve('node_modules/@node-llama-cpp', lib, 'bins', lib)
const models = resolve(weights)
const engine = new LocalRecognition(models, 6000, {
  modelId,
  usesGGUF: true,
  spawn: () => new NativeNano(resolve(helpers, 'tess-nano'), nanoDir, models, mac ? 'auto' : 'cpu'),
})
const formatter = new LocalNormalizer(
  models,
  () => new NativeS1(resolve(helpers, 'tess-s1'), s1Dir, mac ? 'metal' : 'cpu', 256),
  6000,
)
const profile = mkdtempSync(join(tmpdir(), 'tess-test-bench-'))
const library = new Library(profile, 'darwin')
const elapsed = (start) => Math.round(performance.now() - start)
let active, failure
const speech = {
  start: (options, ...args) => engine.start({ ...options, fastPreview: true }, ...args),
  releaseIdle: () => engine.releaseIdle(),
}
const editor = {
  setActive() {},
  release() {},
  insert() {
    assert.fail('Unexpected editor access')
  },
}
const app = new Dictation(
  speech,
  library,
  editor,
  (event) => {
    if (event.type === 'failure') failure = Error(event.error)
    if (event.type === 'preview') {
      if (!active || active.id !== event.preview.id) {
        failure = Error('Late preview')
        return
      }
      const text = event.preview.committed + event.preview.tentative
      if (text.trim()) active.updates.push({ ms: elapsed(active.start), text })
    }
  },
  formatter,
  undefined,
  () => true,
  true,
)
async function run(clip, cancel = false) {
  const pcm =
    clip.name === 'pause'
      ? Buffer.concat([readFileSync(path('quiet')), Buffer.alloc(64000 * 0.55)])
      : readFileSync(path(['repeat', 'after-cancel'].includes(clip.name) ? 'quiet' : clip.name))
  assert.ok(pcm.length > 0 && pcm.length < 64000 * 10 && pcm.length % 4 === 0)
  const id = randomUUID()
  const start = performance.now()
  active = { id, start, updates: [] }
  app.begin({ id, kind: 'dictation', target: null, title: '', modeId: 'default', imported: false })
  const total = cancel ? Math.min(pcm.length, 4096 * 6) : pcm.length
  for (let cursor = 0; cursor < total; cursor += 4096) {
    const next = Math.min(total, cursor + 4096)
    const delay = start + next / 64 - performance.now()
    if (delay > 0) await wait(delay)
    if (failure) throw failure
    app.feed(id, new Float32Array(pcm.buffer, pcm.byteOffset + cursor, (next - cursor) / 4))
  }
  const release = performance.now()
  if (cancel) {
    app.cancel(id)
    formatter.releaseIdle()
    active = undefined
    const cancelMs = elapsed(release)
    assert.ok(!library.summaries(80, 0, false, '').some((item) => item.id === id))
    console.log(JSON.stringify({ clip: 'cancel', cancelMs }))
    return
  }
  const { entry, inserted, warning } = await app.finish(id)
  const releaseMs = elapsed(release)
  const updates = active.updates
  active = undefined
  assert.ok(!warning && entry.formatter?.includes('S1') && !entry.audio && !inserted && entry.id === id)
  const { id: resultID, ...evidence } = library.details(id)
  assert.equal(resultID, id)
  const hash = (data) => createHash('sha256').update(data).digest('hex')
  const result = {
    clip: clip.name,
    pcm: hash(pcm),
    firstMs: updates[0]?.ms ?? null,
    updates,
    releaseMs,
    asrMs: entry.voiceMs,
    cleanupMs: entry.cleanupMs,
    raw: entry.raw,
    text: entry.text,
    wordData: hash(JSON.stringify(evidence)),
    ...score(clip, entry.raw),
  }
  console.log(JSON.stringify(result))
  if (previous) {
    const reference = previous.find((row) => row.clip === clip.name)
    for (const key of ['pcm', 'raw', 'text', 'wordData'])
      assert.equal(result[key], reference[key], clip.name + ' ' + key)
  }
}
try {
  const p = library.preferences
  const modes = p.modes.map((m) =>
    m.id === 'default' ? { ...m, language: 'en', cleanup: true, languageModel: S1_ID, modelId: '' } : m,
  )
  library.save({
    ...p,
    modes,
    modeId: 'default',
    modelId,
    lowCPU: true,
    accelerator: 'metal',
    keepReady: true,
    realtime: true,
    autoPaste: false,
    keepAudio: false,
  })
  if (suite !== 'tail') for (const clip of clips.slice(0, 3)) await run(clip)
  if (suite !== 'core') {
    for (const clip of clips.slice(3)) await run(clip)
    await run(clips[0], true)
    await run({ ...clips[0], name: 'after-cancel' })
  }
  if (failure) throw failure
} finally {
  app.cancel()
  engine.dispose()
  formatter.dispose()
  library.close()
  rmSync(profile, { recursive: true, force: true })
}
