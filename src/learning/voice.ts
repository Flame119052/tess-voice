import { z } from 'zod'
import type { Transcript } from '../recognition/index.js'
import { activeFrames, DIMENSIONS, features, type Features } from './acoustics.js'
import { align, confident, identifiers, times, words, type Edit, type Word } from './alignment.js'

export interface TrainingClip {
  transcript: Transcript
  /** Mono 16 kHz Float32. The caller retains ownership. */
  pcm: Float32Array
  reviewed: string
  approved: boolean
}

export interface VoiceOptions {
  modelId: string
  signal?: AbortSignal
}

export interface VoiceChange {
  before: string
  after: string
  /** A classifier score for comparing candidates, not a calibrated probability. */
  score: number
}

const MAX_CLIPS = 24
const MAX_HEADS = 20
const MAX_SAMPLES = 20 * 16_000
const MAX_WORDS = 80
const modelId = z.string().trim().min(1).max(128)
const phrase = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[\p{L}\p{M}\p{N}_.+#'’\-]+(?: [\p{L}\p{M}\p{N}_.+#'’\-]+){0,7}$/u)
const vector = z.array(z.number().min(-20).max(20)).length(DIMENSIONS)
const head = z
  .strictObject({
    before: phrase,
    after: phrase,
    whole: z.boolean(),
    center: vector,
    weights: vector,
    bias: z.number().min(-20).max(20),
    voicedMs: z.number().min(60).max(20_000),
    cues: z.array(z.int().min(0).max(0xffffffff)).max(MAX_CLIPS * 2),
    paired: z.literal(true).optional(),
  })
  .refine(
    ({ before, after, center }) =>
      center.length === DIMENSIONS &&
      before === key(words(before)) &&
      before !== key(words(after)) &&
      Math.abs(Math.hypot(...center) - 1) < 0.001,
  )
const count = z
  .int()
  .min(0)
  .max(MAX_CLIPS * MAX_WORDS)
const profileSchema = z
  .strictObject({
    version: z.literal(1),
    modelId,
    clips: z.int().min(1).max(MAX_CLIPS),
    heads: z.array(head).max(MAX_HEADS),
    metrics: z.strictObject({
      words: count.min(1),
      baselineErrors: count,
      adaptedErrors: count,
      identifiers: count,
      baselineIdentifierErrors: count,
      adaptedIdentifierErrors: count,
    }),
  })
  .refine(
    ({ heads, clips, metrics: m }) =>
      m.adaptedErrors <= m.baselineErrors &&
      m.adaptedIdentifierErrors <= m.baselineIdentifierErrors &&
      (!heads.length || (clips >= 3 && m.adaptedErrors < m.baselineErrors)),
  )
export type VoiceProfile = z.infer<typeof profileSchema>
type Head = z.infer<typeof head>
type Candidate = Pick<Head, 'whole' | 'before' | 'after'>

export function readVoiceProfile(value: unknown): VoiceProfile | undefined {
  return profileSchema.safeParse(value).data
}

function key(tokens: Word[]) {
  return tokens.map((w) => w.key).join(' ')
}

/** A per-call cache. No samples, utterance IDs or per-clip embeddings escape it. */
function utterance(transcript: Transcript, pcm: Float32Array, signal?: AbortSignal) {
  const tokens = words(transcript.text)
  const timing = times(transcript, tokens, pcm.length)
  const invalid =
    !timing && transcript.words?.some((w) => w.startMs !== undefined || w.endMs !== undefined)
  const cache = new Map<string, Features | undefined>()
  function measure(from: number, to: number, whole: boolean) {
    if (invalid || (!whole && !timing)) return
    const span = whole ? undefined : timing?.slice(from, to)
    const start = span?.[0].start ?? 0
    const end = span?.at(-1)?.end ?? pcm.length
    if (end - start > MAX_SAMPLES) return
    const id = start + '/' + end
    if (!cache.has(id)) cache.set(id, features(pcm.subarray(start, end), signal))
    return cache.get(id)
  }
  return { transcript, tokens, timing, invalid, measure }
}
type Utterance = ReturnType<typeof utterance>

function prepare(clip: TrainingClip, earlier: readonly TrainingClip[], signal?: AbortSignal) {
  if (clip.approved !== true) throw new Error('Review and approve each clip before training.')
  const { pcm, transcript, reviewed } = clip
  if (
    !(pcm instanceof Float32Array) ||
    pcm.length > MAX_SAMPLES ||
    !pcm.every(Number.isFinite) ||
    activeFrames(pcm).length < 6
  )
    throw new Error('Use a clear, unclipped recording up to 20 seconds long.')
  if (!transcript.id?.trim() || transcript.text.length > 1000 || reviewed.length > 1000)
    throw new Error('Use a short recording with its original recognition result.')
  const audio = utterance(transcript, pcm, signal)
  const { tokens, timing } = audio
  const truth = words(reviewed)
  if (!tokens.length || !truth.length || tokens.length > MAX_WORDS || truth.length > MAX_WORDS)
    throw new Error('Use a short clip with recognized words and a reviewed transcript.')
  if (
    earlier.some(
      (other) =>
        other.transcript.id === transcript.id ||
        (pcm.length === other.pcm.length && pcm.every((x, j) => x === other.pcm[j])),
    )
  )
    throw new Error('Use separate recordings for each example.')
  const baseline = align(tokens, truth)
  const edits: Edit[] =
    timing || !baseline.errors
      ? baseline.edits
      : [{ from: 0, to: tokens.length, after: truth.map((w) => w.value).join(' ') }]
  return { ...audio, truth, edits, baselineErrors: baseline.errors }
}
type Example = ReturnType<typeof prepare>

/** Check a reviewed recording before adding it to a batch. No audio is retained. */
export function validateTrainingClip(clip: TrainingClip, earlier: readonly TrainingClip[]): void {
  if (earlier.length >= MAX_CLIPS) throw new Error('Use up to 24 reviewed clips.')
  prepare(clip, earlier)
}

function* occurrences(input: Utterance, source: string, whole: boolean) {
  const { tokens, transcript } = input
  const phrase = source.split(' ')
  if (whole && phrase.length !== tokens.length) return
  for (let from = 0; from <= tokens.length - phrase.length; from++) {
    if (!phrase.every((value, i) => value === tokens[from + i].key)) continue
    const to = from + phrase.length
    const start = tokens[from].start,
      end = tokens[to - 1].end
    // Do not swallow interior punctuation, code delimiters or line breaks.
    if (
      transcript.text
        .slice(start, end)
        .replace(/[ \t]+/g, ' ')
        .normalize('NFC')
        .toLowerCase() !== source
    )
      continue
    yield { from, to, start, end }
  }
}

function candidates(examples: Example[]) {
  const choices = new Map<string, { candidate: Candidate; support: Set<Example> } | null>()
  for (const example of examples) {
    const { tokens, edits, timing } = example
    for (const { from, to, after } of edits) {
      const before = key(tokens.slice(from, to))
      if (!phrase.safeParse(before).success || !phrase.safeParse(after).success) continue
      const whole = !timing
      const id = Number(whole) + before
      const prior = choices.get(id)
      if (prior === undefined)
        choices.set(id, { candidate: { before, after, whole }, support: new Set([example]) })
      else if (prior && prior.candidate.after === after) prior.support.add(example)
      else choices.set(id, null)
    }
  }
  // Avoid running the acoustic frontend for one-off errors that cannot pass validation.
  const repeated = [...choices.values()].flatMap((choice) =>
    choice && choice.support.size >= 2 ? [choice.candidate] : [],
  )
  return { repeated, conflict: [...choices.values()].includes(null), eligible: choices.size }
}

interface Observation {
  positive?: Features
  related?: Features
  negative?: Features
  corrected: boolean
  cues?: number[]
  negativeCues?: number[]
}

// Store the two immediate neighbours as a pair, including phrase boundaries.
// The sound of "open test one" can be identical to the beginning of "open
// test one of the files". These indices are private, like the rest of the model.
function neighbours(tokens: Word[], from: number, to: number, paired = true): number[] {
  const index = (s: string) => {
    let value = 2166136261
    for (let i = 0; i < s.length; i++) value = Math.imul(value ^ s.charCodeAt(i), 16777619)
    return value >>> 0 || 1
  }
  if (paired) return [index((tokens[from - 1]?.key ?? '') + '\0' + (tokens[to]?.key ?? ''))]
  // Previously saved profiles stored separate features. Require both present
  // neighbours to be familiar until the next training run replaces the profile.
  const result: number[] = []
  if (from) result.push(index('left/' + tokens[from - 1].key))
  if (to < tokens.length) result.push(index('right/' + tokens[to].key))
  return result.length ? result : [0]
}

function observe(example: Example, candidate: Candidate): Observation {
  const { before, after, whole } = candidate
  const result: Observation = { corrected: false }
  for (const { from, to } of occurrences(example, before, whole)) {
    const sample = example.measure(from, to, whole)
    if (!sample) continue
    if (example.edits.some((e) => e.from === from && e.to === to && e.after === after)) {
      result.positive = sample
      result.corrected = true
      result.cues = neighbours(example.tokens, from, to)
    } else {
      result.negative = sample
      result.negativeCues = neighbours(example.tokens, from, to)
    }
  }
  // An accurately decoded example of the reviewed phrase also describes its sound.
  if (!result.positive) {
    for (const { from, to } of occurrences(example, key(words(after)), whole)) {
      if (!example.edits.some((e) => e.from < to && e.to > from)) {
        result.positive = example.measure(from, to, whole)
        if (result.positive) {
          result.cues = neighbours(example.tokens, from, to)
          break
        }
      }
    }
  }
  // Two different decodings of the same approved name can corroborate its
  // sound. Never transfer their spelling, neighbours or correction counts.
  // Whole-utterance examples must still match in their entirety.
  if (!whole && !result.positive && !result.negative && example.timing) {
    const alternatives = example.edits.filter((e) => e.after === after)
    if (alternatives.length === 1) {
      const { from, to } = alternatives[0]
      const source = key(example.tokens.slice(from, to))
      if (
        source !== before &&
        phrase.safeParse(source).success &&
        !confident(example.transcript, example.timing.slice(from, to))
      )
        result.related = example.measure(from, to, false)
    }
  }
  return result
}

function dot(a: number[], b: number[]) {
  let total = 0
  for (let i = 0; i < DIMENSIONS; i++) total += a[i] * b[i]
  return total
}

function mean(samples: Features[]) {
  const result = Array<number>(DIMENSIONS).fill(0)
  for (const { vector } of samples) {
    for (let i = 0; i < DIMENSIONS; i++) result[i] += vector[i] / samples.length
  }
  return result
}

const compact = (value: number) => Math.round(value * 100_000) / 100_000

/** Shared spherical covariance prevents fitting an unstable 72x72 matrix on a handful of clips.
 * With no unchanged examples the background center is zero, the mean of an isotropic prior.
 */
function fit(candidate: Candidate, observations: Observation[]): Head | undefined {
  const corrected = observations.filter((o) => o.corrected).length
  const positives = observations.flatMap((o) => o.positive ?? [])
  const negatives = observations.filter((o) => o.negative !== undefined)
  if (!corrected) return
  // A held-out fold of a twice-observed variant used to have only one
  // positive left. Borrow a matching sound from *this fold*, never from
  // the held-out clip. The deployed fit still has two direct corrections.
  if (positives.length === 1) {
    const direct = positives[0]
    for (const { related } of observations) {
      if (
        related &&
        related.voicedMs >= direct.voicedMs / 2 &&
        related.voicedMs <= direct.voicedMs * 2 &&
        dot(related.vector, direct.vector) >= 0.8
      )
        positives.push(related)
    }
    if (positives.length < 2) return
  }
  const target = mean(positives)
  const norm = Math.hypot(...target)
  if (norm < 0.7) return
  // Without distinct, reviewed counterexamples the sound of a homophone
  // alone cannot justify changing it in an unfamiliar context.
  const distinct =
    negatives.length >= 2 && negatives.every((o) => dot(target, o.negative!.vector) / norm < 0.7)
  const cues = distinct || candidate.whole ? [] : [...new Set(observations.flatMap((o) => o.cues ?? []))]
  const relevant = negatives.filter(
    (o) => !cues.length || o.negativeCues?.some((value) => cues.includes(value)),
  )
  const background = mean(relevant.map((o) => o.negative!))
  const variance = 0.1
  const prior = Math.log((corrected + 1) / (relevant.length + 1))
  const durations = positives.map((f) => f.voicedMs).sort((a, b) => a - b)
  return {
    ...candidate,
    cues,
    paired: true,
    center: target.map((value) => compact(value / norm)),
    weights: target.map((value, i) => compact((value - background[i]) / variance)),
    bias: compact((dot(background, background) - dot(target, target)) / (2 * variance) + prior),
    voicedMs: durations[Math.floor(durations.length / 2)],
  }
}

function predict(input: Utterance, heads: Head[], signal?: AbortSignal) {
  const { transcript, timing, measure } = input
  const accepted: (VoiceChange & Edit & { start: number; end: number })[] = []
  let reason = transcript.text.includes('`') ? 'code' : 'unfamiliar'
  if (!transcript.text.includes('`')) {
    for (const head of heads) {
      for (const { from, to, start, end } of occurrences(input, head.before, head.whole)) {
        signal?.throwIfAborted()
        if (
          head.cues.length &&
          !neighbours(input.tokens, from, to, head.paired === true).every((value) =>
            head.cues.includes(value),
          )
        ) {
          reason = 'context'
          continue
        }
        if (confident(transcript, timing?.slice(from, to))) {
          reason = 'confidence'
          continue
        }
        if (accepted.some((other) => from < other.to && to > other.from)) continue
        reason = input.invalid || (!head.whole && !timing) ? 'timing' : 'sound'
        const sample = measure(from, to, head.whole)
        if (!sample || sample.voicedMs < head.voicedMs / 2 || sample.voicedMs > head.voicedMs * 2)
          continue
        if (dot(head.center, sample.vector) < 0.75) continue
        const score = 1 / (1 + Math.exp(-dot(head.weights, sample.vector) - head.bias))
        if (score >= 0.8)
          accepted.push({
            before: transcript.text.slice(start, end),
            after: head.after,
            score,
            from,
            to,
            start,
            end,
          })
      }
    }
  }
  let text = ''
  let offset = 0
  for (const change of accepted.sort((a, b) => a.start - b.start)) {
    text += transcript.text.slice(offset, change.start) + change.after
    offset = change.end
  }
  return {
    text: text + transcript.text.slice(offset),
    accepted,
    reason: accepted.length ? 'changed' : reason,
  }
}

/** Refit without an entire recording. A single wrong edit vetoes a proposed head. */
function validate(
  candidate: Candidate,
  examples: Example[],
  blocked: Set<string>,
  signal?: AbortSignal,
) {
  const observations = examples.map((example) => observe(example, candidate))
  if (observations.filter((o) => o.corrected).length < 2) return
  const full = fit(candidate, observations)
  if (!full) return
  const folds: (Head | undefined)[] = []
  let improved = 0
  let retained = 0
  for (const [i, example] of examples.entries()) {
    signal?.throwIfAborted()
    const heldOut = fit(
      candidate,
      observations.filter((_, n) => n !== i),
    )
    folds.push(heldOut)
    for (const model of [heldOut, full]) {
      if (!model) continue
      const { accepted, reason } = predict(example, [model], signal)
      if (model === heldOut && observations[i].corrected && !accepted.length) blocked.add(reason)
      for (const change of accepted) {
        if (
          !example.edits.some(
            (e) => e.from === change.from && e.to === change.to && e.after === change.after,
          )
        ) {
          blocked.add('regression')
          return
        }
      }
      if (accepted.length) {
        if (model === heldOut) improved++
        else retained++
      }
    }
  }
  if (improved >= 2 && retained >= 2) return { full, folds }
}

function score(text: string, example: Example) {
  const tokens = words(text)
  return {
    errors: align(tokens, example.truth).errors,
    identifierErrors: align(identifiers(tokens), identifiers(example.truth)).errors,
  }
}

function worse(a: ReturnType<typeof score>, b: ReturnType<typeof score>) {
  return a.errors > b.errors || a.identifierErrors > b.identifierErrors
}

function diagnosis(
  examples: Example[],
  choices: ReturnType<typeof candidates>,
  blocked: Set<string>,
): string {
  if (!examples.some((e) => e.baselineErrors)) {
    const differentCase = examples.some((e) =>
      e.tokens.some((token, i) => token.value !== e.truth[i].value),
    )
    return differentCase ? 'case' : 'accurate'
  }
  if (choices.conflict) return 'conflict'
  if (blocked.has('regression')) return 'regression'
  if (examples.some((e) => e.invalid && e.baselineErrors)) return 'timing'
  if (!choices.eligible) return 'unsupported'
  if (!choices.repeated.length)
    return examples.some((e) => e.baselineErrors && !e.timing) ? 'whole' : 'oneOff'
  if (blocked.has('confidence')) return 'confidence'
  if (blocked.has('context')) return 'context'
  if (blocked.has('sound')) return 'sound'
  return 'insufficient'
}

/** Only the profile is eligible for storage. The report describes this attempt
 * and its measured edits, without retaining complete examples or utterance IDs.
 */
export function assessVoice(
  clips: readonly TrainingClip[],
  options: VoiceOptions,
  previous?: VoiceProfile,
) {
  const { signal } = options
  signal?.throwIfAborted()
  const id = modelId.parse(options.modelId)
  if (!clips.length || clips.length > MAX_CLIPS) throw new Error('Use between 1 and 24 reviewed clips.')
  const examples = clips.map((clip, i) => {
    signal?.throwIfAborted()
    return prepare(clip, clips.slice(0, i), signal)
  })
  const choices = candidates(examples)
  const blocked = new Set<string>()
  const models = choices.repeated
    .map((candidate) => validate(candidate, examples, blocked, signal))
    .filter((model) => model !== undefined)
    .sort((a, b) => b.full.before.length - a.full.before.length)
    .slice(0, MAX_HEADS)
  const heads = models.map((m) => m.full)
  const metrics = {
    words: 0,
    baselineErrors: 0,
    adaptedErrors: 0,
    identifiers: 0,
    baselineIdentifierErrors: 0,
    adaptedIdentifierErrors: 0,
  }
  const current = previous?.modelId === id && previous.heads.length ? previous : undefined
  const prior = { errors: 0, identifierErrors: 0, regressions: 0 }
  let improved = 0,
    correct = 0,
    regressed = false
  let beatsPrevious = false
  const changes = new Map<string, { before: string; after: string; clips: number }>()
  for (const [i, example] of examples.entries()) {
    const heldOut = models.flatMap((model) => model.folds[i] ?? [])
    const prediction = predict(example, heldOut, signal)
    const baseline = {
      errors: example.baselineErrors,
      identifierErrors: align(identifiers(example.tokens), identifiers(example.truth)).errors,
    }
    const tested = score(prediction.text, example)
    const deployed = score(predict(example, heads, signal).text, example)
    if (worse(tested, baseline) || worse(deployed, baseline)) regressed = true
    if (current && heads.length) {
      // The installed profile is a separate comparison. A better result than
      // the original recognizer can still be worse than today's dictation.
      const saved = score(predict(example, current.heads, signal).text, example)
      prior.errors += saved.errors
      prior.identifierErrors += saved.identifierErrors
      if (worse(tested, saved) || worse(deployed, saved)) prior.regressions++
      if (worse(saved, tested) && worse(saved, deployed)) beatsPrevious = true
    }
    if (!baseline.errors && !baseline.identifierErrors) correct++
    if (worse(baseline, tested)) improved++
    const counted = new Set<string>()
    for (const { before, after } of prediction.accepted) {
      const match = key(words(before)) + '\0' + after
      if (counted.has(match)) continue
      counted.add(match)
      const change = changes.get(match) ?? { before, after, clips: 0 }
      change.clips++
      changes.set(match, change)
    }
    metrics.words += example.truth.length
    metrics.baselineErrors += baseline.errors
    metrics.adaptedErrors += tested.errors
    metrics.identifiers += identifiers(example.truth).length
    metrics.baselineIdentifierErrors += baseline.identifierErrors
    metrics.adaptedIdentifierErrors += tested.identifierErrors
  }
  if (regressed || metrics.adaptedErrors >= metrics.baselineErrors) {
    if (regressed) blocked.add('regression')
    heads.length = 0
    changes.clear()
    improved = 0
    metrics.adaptedErrors = metrics.baselineErrors
    metrics.adaptedIdentifierErrors = metrics.baselineIdentifierErrors
  }
  signal?.throwIfAborted()
  const profile: VoiceProfile = { version: 1, modelId: id, clips: clips.length, heads, metrics }
  const reason = !heads.length
    ? diagnosis(examples, choices, blocked)
    : prior.regressions
      ? 'previousBetter'
      : current && !beatsPrevious
        ? 'current'
        : 'improved'
  const pairs = [...changes.values()].sort((a, b) => b.clips - a.clips)
  const report = {
    clips: clips.length,
    improved,
    correct,
    reason,
    pairs,
    ...(current && heads.length ? { prior } : {}),
  }
  return { profile, report }
}

export function trainVoice(clips: readonly TrainingClip[], options: VoiceOptions): VoiceProfile {
  return assessVoice(clips, options).profile
}

/** A fresh, unscored practice recording can show what a saved profile did. */
export function checkVoice(
  profile: VoiceProfile,
  transcript: Transcript,
  pcm: Float32Array,
  modelId: string,
) {
  if (modelId !== profile.modelId) return { text: transcript.text, reason: 'model' }
  const input = utterance(transcript, pcm)
  const { text, reason } = predict(input, profile.heads)
  const already =
    reason === 'unfamiliar' &&
    profile.heads.some((head) =>
      [...occurrences(input, key(words(head.after)), head.whole)].some(
        ({ start, end }) => text.slice(start, end) === head.after,
      ),
    )
  return { text, reason: already ? 'already' : reason }
}

export function rescoreVoice(
  profile: VoiceProfile,
  transcript: Transcript,
  pcm: Float32Array,
  options: VoiceOptions,
): { text: string; changes: VoiceChange[] } {
  const { signal } = options
  signal?.throwIfAborted()
  if (
    options.modelId !== profile.modelId ||
    !profile.heads.length ||
    !pcm.length ||
    transcript.text.length > 20_000
  )
    return { text: transcript.text, changes: [] }
  const { text, accepted } = predict(utterance(transcript, pcm, signal), profile.heads, signal)
  signal?.throwIfAborted()
  return { text, changes: accepted.map(({ before, after, score }) => ({ before, after, score })) }
}
