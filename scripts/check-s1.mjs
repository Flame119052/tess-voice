// Compare the packaged helper against the same pinned model through the
// reference worker. Inputs are fixed synthetic strings. No app profile is used.
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { LocalNormalizer } from '../dist/src/main/s1.js'
import { NativeS1 } from '../dist/src/main/s1-native.js'

const [, , models, worker, ...variants] = process.argv
if (
  !models ||
  !worker ||
  !variants.length ||
  variants.some((v) => !/^(?:cpu|metal)-(?:256|512)$/.test(v))
)
  throw Error(
    'Provide models directory, tess-s1 executable, and one or more variants such as metal-512.',
  )
const libs = process.platform === 'darwin' ? 'mac-arm64-metal' : 'linux-x64'
const backends = resolve('node_modules/@node-llama-cpp', libs, 'bins', libs)
const cases = [
  ['dictation', 'Hello there. I would like to schedule a meeting for tomorrow afternoon.'],
  ['dictation', 'um please send the the report on friday wait actually on thursday'],
  ['dictation', 'open SpeechService.ts on tess-1 and check s1-worker.ts'],
  ['email', 'hi team please review the pull request by five pm thanks'],
  ['list', 'first check memory second check latency third verify cancellation'],
  ['dictation', 'keep the user’s notes private and don’t change the name Zoë'],
  [
    'dictation',
    'we are meeting on Monday to review the design for the new voice recorder. please bring the notes from Friday. the first item is microphone quality in a noisy room. the second item is the speed of the local speech model. after the demo we should test an email and one short technical message. make sure that closing the recorder leaves the draft unchanged.',
  ],
  ['dictation', 'the title is more than one sentence. '.repeat(9).trim()],
]

const results = []
for (const variant of ['reference', ...variants]) {
  const [backend, capacity] = variant.split('-')
  const normalizer = new LocalNormalizer(
    resolve(models),
    variant === 'reference'
      ? undefined
      : () => new NativeS1(resolve(worker), backends, backend, Number(capacity)),
    300_000,
  )
  const signal = new AbortController().signal
  try {
    const start = performance.now()
    assert.equal(await normalizer.prepare(), true, variant + ' failed to load')
    const loadMs = Math.round(performance.now() - start)
    let matches = 0
    const timings = []
    const differences = []
    for (const [i, [style, text]] of cases.entries()) {
      const t = performance.now()
      let answer
      try {
        answer = await normalizer.clean(variant + '-' + i, text, style, signal)
        assert.ok(answer.trim())
      } catch (error) {
        // A repetitive final fixture can hit the generation limit. Count
        // only an explicit refusal to truncate, never a timeout or crash.
        if (i !== cases.length - 1 || !/could not complete this transcript/.test(error.message))
          throw error
        answer = null
      }
      timings.push(Math.round(performance.now() - t))
      if (variant === 'reference') results.push(answer)
      if (answer === results[i]) matches++
      else differences.push({ case: i + 1, expected: results[i], actual: answer })
    }
    const exact = matches === cases.length
    console.log(
      JSON.stringify({
        variant,
        loadMs,
        timings,
        matches,
        total: cases.length,
        differences,
        referenceDeclinedRepeat: results.at(-1) === null,
      }),
    )
    if (!exact) process.exitCode = 1
  } finally {
    normalizer.dispose()
  }
}
