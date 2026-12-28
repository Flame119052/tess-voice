// Build first. Example: TESS_REFERENCE=/path/to/Tess node scripts/bench-recognition.mjs /path/to/models moonshine-tiny parakeet
// Synthetic flite clips only. No desktop, microphone, cleanup or editor is involved.
import { generateSample, withNoise } from './practice-fixtures.mjs'
import { score } from './score-voice.mjs'
import { randomUUID } from 'node:crypto'
import { availableParallelism, cpus, loadavg } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { LocalRecognition, DEFAULT_MODEL_ID } from '../dist/src/recognition/index.js'
import { releaseFor } from '../dist/src/recognition/models.js'

const [, , modelDir, ...selections] = process.argv
if (!modelDir) throw new Error('Provide the folder containing previously downloaded models.')
const root = resolve(modelDir)
const rate = 16000
const synth = (text) => {
  const pcm = generateSample(text)
  return new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4)
}

const reference = 'Hello there, I would like to schedule a meeting for tomorrow afternoon.'
const technical = 'Open speech service dot T S on Tess one.'
const quiet = synth(reference)
const cases = [
  { name: 'quiet', samples: quiet, reference },
  { name: 'noisy', samples: withNoise(quiet), reference },
  {
    name: 'technical',
    samples: synth(technical),
    reference: technical,
    identifiers: ['SpeechService.ts', 'tess-1'],
  },
]

function local(modelId) {
  const engine = new LocalRecognition(root)
  return {
    start(onText) {
      return engine.start({ id: randomUUID(), modelId, language: 'en' }, onText, () => {})
    },
    dispose: () => engine.dispose(),
  }
}

// Optional development-only comparator. Use the same process, model weights, PCM and timing.
// No reference checkout is needed to run the app or to benchmark its installed models.
async function tess(checkout) {
  const source = resolve(checkout, 'apps/server/src/speech/native.ts')
  const { loadNativeSpeechModel } = await import(pathToFileURL(source))
  const modelPath = resolve(root, releaseFor('parakeet').filename)
  const controller = new AbortController()
  let model
  return {
    start(onText) {
      let pending = (async () => {
        model ??= await loadNativeSpeechModel(modelPath, controller.signal, undefined, 'cpu')
        await model.begin({ timestamps: 'none' }, false)
      })()
      return {
        feed(pcm) {
          pending = pending.then(async () => {
            const update = await model.feed(pcm)
            if (update.text) onText(update.text)
          })
          void pending.catch(() => {})
        },
        async finish() {
          await pending
          return { text: await model.finish() }
        },
        cancel() {
          controller.abort()
        },
      }
    },
    dispose: () => model?.dispose(),
  }
}

async function replay(engine, clip) {
  const started = performance.now()
  let firstMs = null
  const input = engine.start(({ committed, tentative }) => {
    if (committed || tentative) firstMs ??= Math.round(performance.now() - started)
  })
  for (let cursor = 0; cursor < clip.samples.length; cursor += 640) {
    const end = Math.min(clip.samples.length, cursor + 640)
    await wait(Math.max(0, started + (1000 * end) / rate - performance.now()))
    input.feed(clip.samples.subarray(cursor, end))
  }
  const released = performance.now()
  const { text } = await input.finish()
  const finalMs = Math.round(performance.now() - released)
  return { clip: clip.name, firstMs, finalMs, ...score(clip, text), text }
}

console.log(
  JSON.stringify({
    cpu: cpus()[0]?.model,
    logicalCpus: availableParallelism(),
    load: loadavg()[0],
    platform: process.platform,
    node: process.version,
  }),
)
const ids = selections.length ? selections : [DEFAULT_MODEL_ID]
if (process.env.TESS_REFERENCE) ids.push('tess-parakeet')
for (const modelId of ids) {
  const engine = modelId === 'tess-parakeet' ? await tess(process.env.TESS_REFERENCE) : local(modelId)
  try {
    for (const clip of cases) console.log(JSON.stringify({ modelId, ...(await replay(engine, clip)) }))
    const session = engine.start(() => {})
    session.feed(quiet)
    const result = session.finish()
    await wait(50)
    const start = performance.now()
    session.cancel()
    const rejected = await result.then(
      () => false,
      () => true,
    )
    console.log(
      JSON.stringify({ modelId, cancelMs: rejected ? +(performance.now() - start).toFixed(2) : null }),
    )
  } finally {
    await engine.dispose()
  }
}
