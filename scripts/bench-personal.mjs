// Real Cohere Nano Q8 recognition on generated speech only. This exercises the
// in-app model separately from the optional offline Transformers trainer.
import { practiceSet, generateSample, challengeSet, withNoise } from './practice-fixtures.mjs'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { LocalRecognition } from '../dist/src/recognition/index.js'
import { COHERE_NANO_ID as modelId } from '../dist/src/recognition/models.js'
import { PersonalVoice } from '../dist/src/main/personal.js'
import { align, identifiers, times, words } from '../dist/src/learning/alignment.js'
import assert from 'node:assert/strict'

const directory = process.argv[2]
if (!directory) throw Error('Provide the folder with the verified Cohere Nano Q8 model.')
const speech = new LocalRecognition(resolve(directory))
const saved = new Map()
const store = {
  readPersonal: (name) => saved.get(name),
  writePersonal: (name, value) => saved.set(name, structuredClone(value)),
}
const learner = new PersonalVoice(store)
const { examples, tests } = practiceSet(process.argv.includes('--varied'))

async function example([spoken, reviewed = spoken], { voice, noisy } = {}) {
  const pcm = generateSample(spoken, voice)
  const signal = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4)
  const samples = noisy ? withNoise(signal) : signal
  const session = speech.start(
    { id: randomUUID(), modelId, language: 'en', realtime: false, singleThread: true },
    () => {},
    () => {},
  )
  for (let i = 0; i < samples.length; i += 16000) session.feed(samples.subarray(i, i + 16000))
  return { transcript: await session.finish(), samples, reviewed }
}
function score(text, target) {
  const ref = words(target),
    actual = words(text)
  return [align(actual, ref).errors, align(identifiers(actual), identifiers(ref)).errors]
}
try {
  for (const pair of examples) {
    const { transcript, samples, reviewed } = await example(pair)
    const timing = times(transcript, words(transcript.text), samples.length)
    console.log(
      JSON.stringify({
        reference: reviewed,
        base: transcript.text,
        aligned: !!timing,
        ...(process.env.VERBOSE ? { words: transcript.words, tokens: transcript.tokens } : {}),
      }),
    )
    learner.stage(transcript, samples, modelId, 'en')
    learner.approve(transcript.id, reviewed, '', true)
  }
  const start = performance.now()
  const { result } = learner.train()
  console.log(
    JSON.stringify({
      modelId,
      ...result,
      ms: Math.round(performance.now() - start),
      profileBytes: Buffer.byteLength(JSON.stringify(saved.get('voice') ?? null)),
    }),
  )
  const applied = new PersonalVoice(store)
  assert.equal(applied.applies(modelId), result.accepted)
  const sets = process.argv.includes('--challenge')
    ? challengeSet()
    : [{ name: 'practice', checks: tests }]
  const results = []
  for (const condition of sets) {
    let changedControls = 0
    let regressions = 0
    let controls = 0
    let referenceWords = 0
    let referenceIdentifiers = 0
    let wordErrors = 0,
      afterWordErrors = 0,
      idErrors = 0,
      afterIdErrors = 0
    for (const pair of condition.checks) {
      const { transcript, samples, reviewed } = await example(pair, condition)
      const adapted = applied.adapt(transcript, samples, modelId, new AbortController().signal)
      const before = score(transcript.text, reviewed),
        after = score(adapted, reviewed)
      wordErrors += before[0]
      afterWordErrors += after[0]
      idErrors += before[1]
      afterIdErrors += after[1]
      referenceWords += words(reviewed).length
      referenceIdentifiers += identifiers(words(reviewed)).length
      if (after[0] > before[0] || after[1] > before[1]) regressions++
      if (pair.length === 1) {
        controls++
        if (adapted !== transcript.text) changedControls++
      }
      console.log(
        JSON.stringify({
          condition: condition.name,
          reference: reviewed,
          base: transcript.text,
          adapted,
          before,
          after,
          ...(process.env.VERBOSE ? { words: transcript.words, tokens: transcript.tokens } : {}),
        }),
      )
    }
    const report = {
      condition: condition.name,
      fresh: condition.checks.length,
      referenceWords,
      referenceIdentifiers,
      wordErrors,
      afterWordErrors,
      idErrors,
      afterIdErrors,
      controls,
      changedControls,
      regressions,
    }
    results.push(report)
    console.log(JSON.stringify(report))
  }
  for (const report of results) {
    assert.equal(report.changedControls, 0, 'Unexpected change in ' + report.condition)
    assert.equal(report.regressions, 0, 'Individual phrase regressed in ' + report.condition)
  }
} finally {
  speech.dispose()
  learner.clear()
}
