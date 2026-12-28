// Exercise the real models in isolation. Use a generated clip, never a microphone.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.argv[2]
if (!root) throw new Error('Provide a directory containing both model files.')
const app = resolve(process.env.SUPERWHISPER_APP_ROOT || '.')
const load = (name) => import(pathToFileURL(resolve(app, 'dist/src', name + '.js')).href)
const { LocalRecognition } = await load('recognition/index')
const { COHERE_NANO_ID } = await load('recognition/models')
const { LocalNormalizer } = await load('main/s1')
const { finishFormat } = await load('main/language')
const { defaultPreferences } = await load('shared/preferences')
const { S1_ID, S1_NAME } = await load('shared/normalizer')
const bytes = process.argv[3]
  ? await readFile(process.argv[3])
  : execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      "flite=text='Hello there. I would like to schedule a meeting for tomorrow afternoon.':voice=slt",
      '-ar',
      '16000',
      '-ac',
      '1',
      '-f',
      'f32le',
      '-',
    ])
const speech = new LocalRecognition(resolve(root))
const normalizer = new LocalNormalizer(resolve(root))
try {
  const id = crypto.randomUUID()
  const start = performance.now()
  const session = speech.start(
    { id, modelId: COHERE_NANO_ID, language: 'en', singleThread: true, realtime: false },
    () => {},
    () => {},
  )
  session.feed(
    new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
  )
  const result = await session.finish()
  assert.equal(result.id, id)
  console.log('Cohere Transcribe 2 Nano', result.text, Math.round(performance.now() - start), 'ms')
  assert.match(result.text, /meeting for tomorrow afternoon/i)
  assert.ok(result.words?.some((word) => word.endMs > word.startMs))
  const prefs = defaultPreferences(process.platform)
  const mode = { ...prefs.modes[0], languageModel: S1_ID }
  const cleanup = performance.now()
  const text = await finishFormat(
    id,
    result.text,
    mode,
    prefs,
    'en',
    AbortSignal.timeout(90_000),
    normalizer,
  )
  console.log(S1_NAME, text, Math.round(performance.now() - cleanup), 'ms')
  assert.match(text, /meeting for tomorrow afternoon/i)
  const repair = await normalizer.clean(
    crypto.randomUUID(),
    'um please send the the report on friday wait actually on thursday',
    'dictation',
    AbortSignal.timeout(90_000),
  )
  console.log('Spoken correction', repair)
  assert.match(repair, /thursday/i)
  assert.doesNotMatch(repair, /friday|<think>|im_start/i)
} finally {
  normalizer.dispose()
  speech.dispose()
}
