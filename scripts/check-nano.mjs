// Compare the native helper to the packaged transcribe.cpp bindings. Pass
// only generated 16 kHz mono float fixtures. No profile or microphone needed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { LocalRecognition } from '../dist/src/recognition/local.js'
import { COHERE_NANO_ID as modelId } from '../dist/src/recognition/models.js'
import { NativeNano } from '../dist/src/recognition/nano.js'

const [, , models, worker, ...fixtures] = process.argv
if (!models || !worker || !fixtures.length)
  throw Error('Provide models, tess-nano, then synthetic .f32le files.')
const darwin = process.platform === 'darwin'
const backend = darwin ? 'auto' : 'cpu'
const libs = resolve(
  'node_modules/@transcribe-cpp',
  darwin ? 'darwin-arm64-metal' : 'linux-x64-cpu-vulkan',
)
const root = resolve(models)
const native = {
  modelId,
  usesGGUF: true,
  spawn: () => new NativeNano(resolve(worker), libs, root, backend),
}
const reference = []
for (const useHelper of [false, true]) {
  const recognition = new LocalRecognition(root, 180_000, useHelper ? native : undefined)
  const workerName = useHelper ? 'native' : 'reference'
  try {
    const started = performance.now()
    const ready = await recognition.prepare(modelId)
    assert.equal(ready, true, workerName + ' failed to start')
    console.log(JSON.stringify({ worker: workerName, loadMs: Math.round(performance.now() - started) }))
    for (const [i, file] of fixtures.entries()) {
      const bytes = readFileSync(file)
      assert.ok(bytes.length > 0 && bytes.length % 4 === 0)
      const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
      const start = performance.now()
      const session = recognition.start(
        {
          id: 'synthetic-' + i,
          modelId,
          language: i === 1 ? 'auto' : 'en',
          realtime: false,
          singleThread: true,
          vocabulary: ['tess-1', 'SpeechService.ts'],
        },
        () => {},
        () => {},
      )
      for (let pos = 0; pos < pcm.length; pos += 16000) session.feed(pcm.subarray(pos, pos + 16000))
      const result = await session.finish()
      assert.ok(result.text.length && result.words?.length, 'Missing text or words')
      const timed = result.words.filter((word) => word.startMs != null && word.endMs > word.startMs)
      assert.ok(timed.length, 'Missing word timings')
      console.log(
        JSON.stringify({
          worker: workerName,
          case: i + 1,
          text: result.text,
          words: result.words.length,
          timed: timed.length,
          tokens: result.tokens?.length ?? 0,
          probabilities: result.tokens?.filter((item) => item.confidence != null).length ?? 0,
          ms: Math.round(performance.now() - start),
        }),
      )
      if (!useHelper) reference.push(result)
      else assert.deepEqual(result, reference[i])
    }
  } finally {
    recognition.dispose()
  }
}
console.log(
  'All returned fields matched. A zero count means the model supplied no evidence for that field.',
)
