import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyLessons,
  assessVoice,
  checkVoice,
  learnLesson,
  readLessons,
  readVoiceProfile,
  rescoreVoice,
  trainVoice,
  validateTrainingClip,
  type TrainingClip,
} from '../src/learning/index.js'
import type { Transcript } from '../src/recognition/index.js'

const options = { modelId: 'synthetic-v1' }

// Synthetic sounds only. Vary frequency, phase and gain independently of the text.
function tones(seed: number, frequencies: number[], gain = 0.1) {
  return Float32Array.from({ length: frequencies.length * 3200 }, (_, i) => {
    const f = frequencies[Math.floor(i / 3200)] + seed * 0.5
    const phase = (2 * Math.PI * f * i) / 16_000 + seed
    return gain * (Math.sin(phase) + 0.4 * Math.cos(2 * phase))
  })
}

function transcript(id: string, text = 'Open test one.'): Transcript {
  return {
    id,
    text,
    words: text.split(' ').map((word, i) => ({
      text: word,
      startMs: 200 * i,
      endMs: 200 * (i + 1),
      confidence: 0.62,
      alternatives: ['other'],
    })),
  }
}

function clip(seed: number, corrected = true): TrainingClip {
  return {
    approved: true,
    transcript: transcript('review-' + seed),
    pcm: tones(seed, corrected ? [180, 400, 900] : [180, 1700, 2300]),
    reviewed: corrected ? 'Open tess-1.' : 'Open test one.',
  }
}

const ten = Array.from({ length: 10 }, (_, n) => clip(n, n < 5))
const profile = trainVoice(ten, options)

test('ten approved clips teach a compact acoustic discriminant, evaluated by recording', () => {
  assert.equal(profile.clips, 10)
  assert.equal(profile.heads.length, 1)
  assert.deepEqual(profile.metrics, {
    words: 25,
    baselineErrors: 10,
    adaptedErrors: 0,
    identifiers: 5,
    baselineIdentifierErrors: 5,
    adaptedIdentifierErrors: 0,
  })
  const head = profile.heads[0]
  assert.equal(head.before, 'test one')
  assert.equal(head.after, 'tess-1')
  assert.equal(head.weights.length, 72)
  assert.ok(head.weights.some((weight) => Math.abs(weight) > 0.1))
  const json = JSON.stringify(profile)
  assert.ok(json.length < 2500)
  assert.doesNotMatch(json, /review-|Open|pcm|transcript|alternatives/i)
  assert.deepEqual(readVoiceProfile(JSON.parse(json)), profile)
  assert.equal(readVoiceProfile({ ...profile, pcm: [1, 2] }), undefined)
  assert.equal(readVoiceProfile({ ...profile, version: 2 }), undefined)
  assert.equal(readVoiceProfile({ ...profile, heads: [{ ...head, weights: [NaN] }] }), undefined)
})

test('identical decoder text yields different decisions from the sound and preserves native evidence', () => {
  const spoken = transcript('held-out', 'Please open test one, thanks.')
  const original = structuredClone(spoken)
  const pcm = tones(12, [210, 210, 400, 900, 260], 0.02)
  const result = rescoreVoice(profile, spoken, pcm, options)
  assert.equal(result.text, 'Please open tess-1, thanks.')
  assert.equal(result.changes.length, 1)
  assert.equal(result.changes[0].before, 'test one')
  assert.ok(result.changes[0].score >= 0.8)
  assert.deepEqual(spoken, original)
  for (const audio of [
    tones(13, [210, 210, 1700, 2300, 260]),
    tones(12, [210, 210, 900, 400, 260]),
    tones(13, [210, 210, 3300, 4400, 260]),
    new Float32Array(pcm.length),
    new Float32Array(pcm.length).fill(1),
  ]) {
    assert.deepEqual(rescoreVoice(profile, spoken, audio, options), { text: spoken.text, changes: [] })
  }
})

test('a repeated homophone without distinct negative audio needs its full immediate context', () => {
  const familiar = trainVoice([clip(0), clip(1), clip(2), clip(3)], options)
  assert.equal(familiar.heads.length, 1)
  const audio = tones(7, [210, 180, 400, 900])
  const fresh = transcript('new', 'Please open test one.')
  assert.equal(rescoreVoice(familiar, fresh, audio, options).text, 'Please open tess-1.')
  const unrelated = transcript('control', 'Please run test one.')
  assert.equal(rescoreVoice(familiar, unrelated, audio, options).text, unrelated.text)
  const other = transcript('control-2', 'Please test one of the files.')
  const extended = tones(7, [210, 400, 900, 260, 280, 300])
  assert.equal(rescoreVoice(familiar, other, extended, options).text, other.text)
  const continuation = transcript('control-3', 'Open test one of the files.')
  assert.equal(rescoreVoice(familiar, continuation, extended, options).text, continuation.text)
  assert.doesNotMatch(JSON.stringify(familiar), /Open|Please|control/i)
  const unrelatedClips = ['Show', 'Close', 'Identify', 'Run'].map((verb, i) => ({
    ...clip(i),
    transcript: transcript('distinct-' + i, verb + ' test one.'),
    reviewed: verb + ' tess-1.',
  }))
  assert.equal(trainVoice(unrelatedClips, options).heads.length, 0)
})

test('each occurrence uses its own acoustic interval in the original utterance', () => {
  const spoken = transcript('repeated', 'test one near test one.')
  const left = tones(12, [400, 900, 260, 1700, 2300])
  const right = tones(13, [1700, 2300, 260, 400, 900])
  const both = tones(14, [400, 900, 260, 400, 900])
  assert.equal(rescoreVoice(profile, spoken, left, options).text, 'tess-1 near test one.')
  assert.equal(rescoreVoice(profile, spoken, right, options).text, 'test one near tess-1.')
  assert.equal(rescoreVoice(profile, spoken, both, options).text, 'tess-1 near tess-1.')
})

test('abstains for model mismatch, out-of-range or missing timings, unsupported text and high confidence', () => {
  const audio = clip(12).pcm
  const confident = transcript('strong')
  confident.words?.forEach((word) => (word.confidence = 0.99))
  confident.tokens = [{ text: 'one', confidence: 0.01 }]
  const malformed = transcript('bad-time')
  malformed.words![2].endMs = 800
  const wrongText = transcript('bad-words')
  wrongText.words![1].text = 'best'
  const highTokens = transcript('high-tokens')
  highTokens.words?.forEach((word) => delete word.confidence)
  highTokens.tokens = highTokens.words?.map((word) => ({ ...word, confidence: 0.97 }))
  const plain = { id: 'plain', text: 'Open test one.' }
  for (const input of [
    confident,
    malformed,
    wrongText,
    plain,
    highTokens,
    transcript('other', 'Open best one.'),
    transcript('code', 'Open `test one`.'),
    transcript('punctuation', 'Open test. One!'),
  ]) {
    assert.deepEqual(rescoreVoice(profile, input, audio, options), { text: input.text, changes: [] })
  }
  assert.equal(rescoreVoice(profile, transcript('next'), audio, { modelId: 'other' }).changes.length, 0)
})

test('a correctly recognized target can supply acoustic support without creating a new confusion', () => {
  const correct = clip(3)
  correct.transcript = transcript('exact', correct.reviewed)
  correct.transcript.words![1].endMs = 600
  const model = trainVoice([clip(0), clip(1), correct], options)
  assert.equal(model.heads.length, 1)
  assert.equal(model.metrics.baselineErrors, 4)
  assert.equal(model.metrics.adaptedErrors, 0)
  assert.deepEqual(rescoreVoice(model, correct.transcript, correct.pcm, options), {
    text: correct.reviewed,
    changes: [],
  })
  assert.equal(checkVoice(model, correct.transcript, correct.pcm, options.modelId).reason, 'already')
  const other = transcript('different-context', 'Run test one.')
  assert.equal(checkVoice(model, other, clip(4).pcm, options.modelId).reason, 'context')
  assert.equal(checkVoice(model, clip(4).transcript, clip(4, false).pcm, options.modelId).reason, 'sound')

  // Add deterministic background noise and vary volume without changing the order of sounds.
  const fresh = clip(13)
  let state = 17
  for (let i = 0; i < fresh.pcm.length; i++) {
    state = (state * 16807) % 2147483647
    fresh.pcm[i] = fresh.pcm[i] * 0.65 + 0.004 * (state / 2147483647 - 0.5)
  }
  assert.equal(rescoreVoice(model, fresh.transcript, fresh.pcm, options).text, fresh.reviewed)
})

test('ten recordings support split spellings without teaching unseen sounds, phrases or contexts', () => {
  const variants = ['test one', 'Tess one', 'test 1', 'Tess 1']
  const set = Array.from({ length: 8 }, (_, n) => {
    const verb = n < 4 ? 'Open' : 'Update'
    return {
      ...clip(n),
      transcript: transcript('variant-' + n, verb + ' ' + variants[n >> 1] + '.'),
      reviewed: verb + ' tess-1.',
    }
  })
  for (const [i, text] of ['Run test one.', 'Begin Tess one.'].entries())
    set.push({ ...clip(8 + i), transcript: transcript('control-' + i, text), reviewed: text })

  const { profile, report } = assessVoice(set, options)
  assert.equal(report.reason, 'improved')
  assert.equal(report.improved, 8)
  assert.equal(report.correct, 2)
  assert.deepEqual(report.pairs.map((entry) => entry.clips), [2, 2, 2, 2])
  assert.equal(profile.heads.length, 4)
  assert.deepEqual(profile.metrics, {
    words: 22,
    baselineErrors: 16,
    adaptedErrors: 0,
    identifiers: 8,
    baselineIdentifierErrors: 8,
    adaptedIdentifierErrors: 0,
  })
  assert.doesNotMatch(JSON.stringify(profile), /control-|variant-|Run|Open|reviewed|pairs/)
  const fresh = tones(12, [210, 180, 400, 900])
  for (const [i, source] of variants.entries()) {
    const verb = i < 2 ? 'open' : 'update'
    const text = 'Please ' + verb + ' ' + source + '.'
    const probe = transcript('fresh', text)
    const expected = 'Please ' + verb + ' tess-1.'
    assert.equal(rescoreVoice(profile, probe, fresh, options).text, expected)
    assert.deepEqual(checkVoice(profile, probe, fresh, options.modelId), {
      text: expected,
      reason: 'changed',
    })
    for (const other of [
      'Please run ' + source + '.',
      'Please ' + (verb === 'open' ? 'update' : 'open') + ' ' + source + '.',
      'Please ' + verb + ' best one.',
    ]) {
      assert.equal(rescoreVoice(profile, transcript('other', other), fresh, options).text, other)
    }
    const noise = tones(12, [210, 180, 1700, 2300])
    assert.equal(rescoreVoice(profile, probe, noise, options).text, text)
  }
  // Two direct examples are still insufficient on their own. An unrelated
  // sound labelled with the same spelling cannot supply the missing support.
  assert.equal(trainVoice(set.slice(0, 2), options).heads.length, 0)
  const unrelated = { ...set[2], pcm: tones(13, [210, 1700, 2300]) }
  assert.equal(trainVoice([...set.slice(0, 2), unrelated], options).heads.length, 0)
  // A corroborating clip may validate a repeated variant. Its own one-off
  // recognition error never becomes an authorized correction.
  assert.equal(trainVoice(set.slice(0, 3), options).heads.length, 1)
  const unsafe = { ...clip(12), reviewed: 'Open test one.' }
  const safe = trainVoice([...set, unsafe], options)
  assert.equal(safe.heads.some((head) => head.before === 'test one'), false)
})

test('reports explain a failed check and do not claim a saved profile was beaten on a tie', () => {
  const accurate = ten.slice(5)
  assert.equal(assessVoice(accurate, options).report.reason, 'accurate')
  const one = [clip(0), ...accurate]
  assert.equal(assessVoice(one, options).report.reason, 'oneOff')
  const conflicting = [...ten, { ...clip(21), reviewed: 'Open test-1.' }]
  assert.equal(assessVoice(conflicting, options).report.reason, 'conflict')
  const overlaps = [...ten, { ...clip(21), reviewed: 'Open best one.' }]
  assert.equal(assessVoice(overlaps, options).report.reason, 'regression')
  const strong = ten.map((clip) => structuredClone(clip))
  for (const { transcript } of strong) transcript.words!.forEach((word) => (word.confidence = 0.99))
  assert.equal(assessVoice(strong, options).report.reason, 'confidence')
  const tied = assessVoice(ten, options, profile)
  assert.equal(tied.report.reason, 'current')
  assert.deepEqual(tied.report.prior, { errors: 0, identifierErrors: 0, regressions: 0 })
  const caseOnly = accurate.map((sample) => ({ ...sample, reviewed: 'Open Test One.' }))
  assert.equal(assessVoice(caseOnly, options).report.reason, 'case')
  const otherModel = { ...profile, modelId: 'other' }
  assert.equal(assessVoice(ten, options, otherModel).report.reason, 'improved')
})

test('insufficient, conflicting or acoustically ambiguous evidence never authorizes an edit', () => {
  const unchanged = { ...clip(5), reviewed: 'Open test one.' }
  const conflict = { ...clip(5), reviewed: 'Open Tess One.' }
  for (const set of [
    [clip(1), clip(2)],
    [clip(1), clip(2), clip(3), unchanged],
    [clip(1), clip(2), clip(3), conflict],
    [clip(1, false), clip(2, false), clip(3, false)],
  ]) {
    const result = trainVoice(set, options)
    assert.equal(result.heads.length, 0)
    assert.equal(result.metrics.baselineErrors, result.metrics.adaptedErrors)
  }
})

test('without word times only an entire approved, repeated phrase can change', () => {
  const clips = [1, 2, 3].map((n) => ({
    ...clip(n),
    transcript: { id: 'whole-' + n, text: 'Open test one.' },
  }))
  const whole = trainVoice(clips, options)
  assert.equal(whole.heads[0].whole, true)
  const audio = clip(21).pcm
  const matching = { id: 'new', text: 'Open test one!' }
  const other = { id: 'another', text: 'Please open test one!' }
  assert.equal(rescoreVoice(whole, matching, audio, options).text, 'Open tess-1!')
  assert.equal(rescoreVoice(whole, other, audio, options).text, other.text)
})

test('approval, distinct recordings, input checks and abort signals guard training and rescoring', () => {
  const first = clip(1)
  assert.doesNotThrow(() => validateTrainingClip(first, []))
  assert.throws(() => validateTrainingClip({ ...clip(2), pcm: first.pcm.slice() }, [first]), /separate/)
  assert.throws(() => validateTrainingClip({ ...first, approved: false }, []), /approve/)
  assert.throws(() => trainVoice([{ ...first, approved: false }], options), /approve/)
  assert.throws(() => trainVoice([first, { ...clip(2), pcm: first.pcm.slice() }], options), /separate/)
  assert.throws(
    () => trainVoice([first, { ...clip(2), transcript: first.transcript }], options),
    /separate/,
  )
  for (const pcm of [
    new Float32Array(0),
    new Float32Array(1600),
    new Float32Array(1600).fill(0.3),
    new Float32Array(1600).fill(NaN),
    new Float32Array(320_001),
  ])
    assert.throws(() => trainVoice([{ ...first, pcm }], options), /recording/)
  const cancelled = { ...options, signal: AbortSignal.abort() }
  assert.throws(() => trainVoice(ten, cancelled), { name: 'AbortError' })
  assert.throws(() => rescoreVoice(profile, first.transcript, first.pcm, cancelled), {
    name: 'AbortError',
  })
})

test('lessons are opt-in, stage-specific, editable, literal and reversible without cascading', () => {
  const input = { stage: 's2' as const, before: 'team lead', after: 'owner', approved: true }
  assert.throws(() => learnLesson([], { ...input, approved: false }), /approve/)
  const first = learnLesson([], input)
  const revised = learnLesson(first, { ...input, before: 'Team Lead', after: 'maintainer' })
  assert.equal(revised.length, 1)
  assert.equal(revised[0].id, first[0].id)
  assert.equal(first[0].after, 'owner')
  const more = learnLesson(revised, { ...input, before: 'maintainer', after: 'manager' })
  const original = 'Our team lead and maintainer. `team lead` team leadership.'
  assert.equal(
    applyLessons(more, 's2', original),
    'Our maintainer and manager. `team lead` team leadership.',
  )
  assert.equal(applyLessons(more, 's1', original), original)
  const s1 = learnLesson(more, { ...input, stage: 's1' })
  assert.equal(applyLessons(s1, 's1', 'team lead'), 'owner')
  assert.equal(
    applyLessons(
      s1.filter(({ stage }) => stage !== 's2'),
      's2',
      original,
    ),
    original,
  )
  assert.deepEqual(readLessons(JSON.parse(JSON.stringify(s1))), s1)
  assert.deepEqual(readLessons([first[0], first[0]]), [])
  assert.deepEqual(readLessons([{ ...first[0], stage: 'any' }]), [])
})
