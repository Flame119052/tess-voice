// Scheduling test with a no-latency decoder. Times represent consumed audio,
// not elapsed time or the speed of a particular model or microphone.
// First generate fixtures with bench-dictation.mjs --generate DIR.
// Run node scripts/bench-previews.mjs ROOT DIR [MODELS NANO_HELPER [MS ...]].
// Optionally evaluate these prefixes or chosen cut points with the real model.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { mock } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const [, , root, folder, models, helper, ...points] = process.argv
assert.ok(root && folder && !!models === !!helper)
const cuts = points.map((ms) => Number(ms) * 16)
assert.ok(cuts.every((n) => Number.isInteger(n) && n >= 1280 && n <= 16000 * 10))
const load = (name) => import(pathToFileURL(resolve(root, 'dist/src/recognition', name + '.js')))
const { BatchSpeech } = await load('batch')
const { LocalRecognition } = await load('local')
const { COHERE_NANO_ID: modelId } = await load('models')

class PassCounter extends BatchSpeech {
  async model() {
    return {
      capabilities: { languages: ['en'], maxTimestampKind: 'word', supportsStreaming: false },
      accepts: () => false,
      supports: () => false,
      createSession: () => ({
        run: async (samples) => ({
          text: String(samples.length),
          language: 'en',
          segments: [],
          words: [],
          tokens: [],
          timestampKind: 'none',
        }),
        dispose() {},
      }),
    }
  }
  stop() {}
}
const counter = new LocalRecognition(folder, 6000, { modelId, spawn: () => new PassCounter() })
const probes = []
// A CPU quota can suspend this process in the middle of even a no-op decode.
// Only the synthetic pass counter gets a fixed clock. The real Nano probe
// below always measures its own work with the normal monotonic clock.
const clock = mock.method(performance, 'now', () => 0)
try {
  for (const clip of ['quiet', 'noise', 'technical']) {
    const bytes = readFileSync(join(folder, clip + '.f32le'))
    const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
    const passes = []
    const session = counter.start(
      { id: clip, modelId, fastPreview: true, language: 'en', singleThread: true },
      (p) => {
        passes.push(Number(p.tentative))
      },
      (err) => {
        throw err
      },
    )
    assert.ok(await session.ready)
    for (let cursor = 0; cursor < samples.length; cursor += 1024) {
      session.feed(samples.subarray(cursor, cursor + 1024))
      await setImmediate()
    }
    const result = await session.finish()
    assert.equal(Number(result.text), samples.length)
    const at = passes.map((n) => n / 16)
    const end = samples.length / 16
    const longest = Math.max(...[...at, end].map((time, i) => time - (at[i - 1] ?? 0)))
    console.log(JSON.stringify({ clip, sourceMs: end, opportunitiesMs: at, longestGapMs: longest }))
    probes.push({ clip, samples, passes })
  }
} finally {
  clock.mock.restore()
  counter.dispose()
}

if (models) {
  const { NativeNano } = await load('nano')
  const mac = process.platform === 'darwin'
  const libs = resolve(
    'node_modules/@transcribe-cpp',
    mac ? 'darwin-arm64-metal' : 'linux-x64-cpu-vulkan',
  )
  const engine = new LocalRecognition(resolve(models), 60000, {
    modelId,
    usesGGUF: true,
    spawn: () => new NativeNano(resolve(helper), libs, resolve(models), mac ? 'auto' : 'cpu'),
  })
  try {
    for (const { clip, samples, passes } of probes)
      for (const end of cuts.length ? cuts : passes) {
        if (end > samples.length) continue
        const session = engine.start(
          { id: clip + '-' + end, modelId, language: 'en', singleThread: true, realtime: false },
          () => assert.fail('Intermediate pass in an isolated prefix'),
          (err) => {
            throw err
          },
        )
        session.feed(samples.subarray(0, end))
        const result = await session.finish()
        console.log(JSON.stringify({ clip, audioThroughMs: end / 16, text: result.text }))
      }
  } finally {
    engine.dispose()
  }
}
