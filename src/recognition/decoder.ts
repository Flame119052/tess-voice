import { availableParallelism, loadavg } from 'node:os'
import type {
  Session,
  Stream,
  StreamOptions,
  TranscribeModel,
  Transcript as NativeTranscript,
  TranscriptionResult,
} from 'transcribe-cpp'
import type { Preview, RecognitionOptions, Transcript, TranscriptItem } from './index.js'
import { OPENING_CHECKS, RATE } from './protocol.js'
import { COHERE_COMPACT_ID, COHERE_NANO_ID } from './models.js'

const CJK_END = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]$/u
const CJK_OR_PUNCT_START = /^[\p{P}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u
const VOICE_ENERGY_SQ = 0.0015 ** 2
const EMPTY_WINDOW = new Float32Array(0)
const INITIAL_WINDOW = RATE / 2
const RETAIN_WINDOW = RATE * 4
const MAX_WINDOW = RATE * 24
const LEAD_IN = RATE / 5
const [FIRST_LOOK, , NOISY_OPENING, NEXT_WORD] = OPENING_CHECKS

function appendText(previous: string, next: string) {
  const part = next.trim()
  if (!previous || !part) return previous || part
  const space = CJK_END.test(previous) || CJK_OR_PUNCT_START.test(part) ? '' : ' '
  return previous + space + part
}

/** Preserve native timing and probability data without estimating missing word boundaries. */
export function appendTranscript(result: Transcript, part: NativeTranscript, offsetMs: number) {
  result.text = appendText(result.text, part.text)
  if (part.language && !result.language) result.language = part.language
  const probabilities = part.tokens.some((token) => token.p > 0 && token.p <= 1)
  for (const key of ['segments', 'words', 'tokens'] as const) {
    for (const item of part[key]) {
      const entry: TranscriptItem = { text: item.text }
      if (part.timestampKind !== 'none' && item.t0Ms >= 0 && item.t1Ms > item.t0Ms) {
        entry.startMs = item.t0Ms + offsetMs
        entry.endMs = item.t1Ms + offsetMs
      }
      if (probabilities && 'p' in item && item.p >= 0 && item.p <= 1) entry.confidence = item.p
      ;(result[key] ??= []).push(entry)
    }
  }
}

function recognitionOptions(model: TranscribeModel, options: RecognitionOptions): StreamOptions {
  const language = options.language
  const advertised = model.capabilities.languages
  const hint =
    !language || language === 'auto'
      ? undefined
      : (advertised.find((lang) => lang === language) ??
        advertised.find((lang) => lang.toLowerCase().split(/[-_]/)[0] === language))
  if (language && language !== 'auto' && !hint) {
    throw new Error('The voice model does not support this language.')
  }
  const opts: StreamOptions = {}
  if (
    (options.modelId === COHERE_NANO_ID || options.modelId === COHERE_COMPACT_ID) &&
    model.capabilities.maxTimestampKind === 'word'
  ) {
    opts.timestamps = 'word'
  }
  if (hint) opts.language = hint
  if (options.translateToEnglish) {
    opts.task = 'translate'
    opts.targetLanguage = 'en'
  }
  if (options.vocabulary?.length && model.supports('vocabulary')) {
    opts.vocabulary = options.vocabulary
      .slice(0, 100)
      .map((term) => term.trim().slice(0, 100))
      .filter(Boolean)
  }
  if (model.accepts({ kind: 'moonshine' })) opts.family = { kind: 'moonshine', minDecodeIntervalMs: 300 }
  return opts
}

export class Decoder {
  readonly result: Transcript
  private readonly session: Session
  private readonly options: StreamOptions
  private readonly streaming: boolean
  private readonly realtime: boolean
  private readonly quick: boolean
  private previewCost = 0
  private previewVoiced = 0
  private quietest = Infinity
  private loudest = 0
  // Bound memory even for a long meeting. Grow lazily and prefer a break between phrases near the window edge.
  private window = EMPTY_WINDOW
  private length = 0
  private offset = 0
  private sent = 0
  private quiet = 0
  private voiced = 0
  private stream?: Stream
  private speculative?: TranscriptionResult
  private revision = 0
  private committed = ''
  private tentative = ''
  private lastPreview = ''
  private lastCommitted = ''

  constructor(model: TranscribeModel, request: RecognitionOptions) {
    this.result = { id: request.id, text: '' }
    this.options = recognitionOptions(model, request)
    this.streaming = model.capabilities.supportsStreaming
    this.realtime = request.realtime !== false
    this.quick =
      !!request.fastPreview &&
      (request.modelId === COHERE_NANO_ID || request.modelId === COHERE_COMPACT_ID)
    // Native compute threads spin at barriers. Leave room for capture on a busy machine.
    const free = availableParallelism() - Math.max(1, Math.floor(loadavg()[0]))
    this.session = model.createSession({
      nThreads: request.singleThread ? 1 : Math.max(1, Math.min(4, free)),
    })
  }

  get bufferedCapacityBytes(): number {
    return this.window.byteLength
  }

  private readyForPreview() {
    if (!this.quick) return this.length >= (this.sent ? this.sent + 3 * RATE : 1.5 * RATE)
    if (!this.sent) {
      // Avoid showing a guessed word from a sliver of a syllable. A nearly
      // constant first 100 ms above the silence floor usually means room
      // noise. Give the first word extra context in that case. These checks
      // have no effect on the input, phrase boundaries or final recognition.
      const steady = this.quietest > VOICE_ENERGY_SQ && this.loudest <= 2 * this.quietest
      if (this.length < (steady ? NOISY_OPENING : FIRST_LOOK)) return false
      return this.voiced >= RATE * 0.2 || this.quiet >= RATE * 0.18
    }
    if (this.voiced === this.previewVoiced) return false
    // Batch models revisit the entire current phrase. Start with about two
    // updates per second, then back off for longer phrases and slow devices.
    // A cold load must not strand a blank first syllable for several seconds.
    // A cold open can put the first reply immediately before the next
    // checkpoint. A few new samples do not warrant repeating a full pass.
    if (this.sent < NEXT_WORD && this.previewCost < 0.12) {
      return this.length >= NEXT_WORD && this.length - this.sent >= 0.18 * RATE
    }
    const earlyRetry = !this.tentative.trim() && this.sent < RATE * 1.5
    const cadence =
      this.sent < 1.6 * RATE ? 0.48 : this.sent < 6 * RATE ? 0.92 : this.sent < 12 * RATE ? 1.5 : 3
    const interval = Math.max(earlyRetry ? 0.4 : cadence, this.previewCost * 8)
    return this.length - this.sent >= interval * RATE
  }

  private ensureCapacity(required: number) {
    if (required <= this.window.length) return
    let nextCapacity = this.window.length || INITIAL_WINDOW
    while (nextCapacity < required) nextCapacity *= 2
    nextCapacity = Math.min(MAX_WINDOW, nextCapacity)
    const next = new Float32Array(nextCapacity)
    if (this.length > 0) {
      next.set(this.window.subarray(0, this.length))
      this.window.fill(0, 0, this.length)
    }
    this.window = next
  }

  async push(pcm: Float32Array, final: boolean, skipPreview = false): Promise<Preview | undefined> {
    for (let cursor = 0; cursor < pcm.length;) {
      const count = Math.min(320, pcm.length - cursor, MAX_WINDOW - this.length)
      const base = this.length
      this.ensureCapacity(base + count)
      const window = this.window
      let energy = 0
      for (let i = 0; i < count; i++) {
        const sample = pcm[cursor + i]
        window[base + i] = sample
        energy += sample * sample
      }
      this.length = base + count
      cursor += count
      if (this.quick && base < RATE / 10 && count >= 160) {
        this.quietest = Math.min(this.quietest, energy / count)
        this.loudest = Math.max(this.loudest, energy / count)
      }
      if (energy > count * VOICE_ENERGY_SQ) {
        this.voiced += count
        this.quiet = 0
      } else {
        this.quiet += count
      }
      if (!this.voiced && this.length >= RATE / 2) {
        // Keep a little lead-in for soft consonants without decoding long stretches of silence.
        const oldLength = this.length
        const discard = oldLength - LEAD_IN
        window.copyWithin(0, discard, oldLength)
        this.length = LEAD_IN
        window.fill(0, LEAD_IN, oldLength)
        this.offset += discard
        this.quiet = this.length
      }
      const pause = this.length >= 18 * RATE ? RATE / 5 : RATE
      if (this.length === MAX_WINDOW || (this.voiced && this.quiet >= pause)) {
        await this.decode(true)
        this.reset()
      }
    }
    // Full audio, pause commits and the hard memory bound still apply
    // while catching up. Only an uncommitted extra pass may be skipped.
    if (skipPreview && !final && !this.streaming) return
    await this.decode(final)
    if (final || !this.realtime) return
    const full = appendText(this.result.text, this.committed + this.tentative)
    const committed = appendText(this.result.text, this.committed)
    if (full === this.lastPreview && committed === this.lastCommitted) return
    this.lastPreview = full
    this.lastCommitted = committed
    return {
      id: this.result.id,
      revision: ++this.revision,
      committed,
      tentative: full.slice(committed.length),
    }
  }

  private async decode(end: boolean) {
    if (this.voiced < RATE * 0.08 || (!end && !this.realtime)) return
    if (this.streaming) {
      this.stream ??= await this.session.stream(this.options)
      if (this.sent < this.length) {
        await this.stream.feed(this.window.subarray(this.sent, this.length))
        this.sent = this.length
      }
      if (end) {
        await this.stream.finalize()
        appendTranscript(this.result, this.stream.snapshot, this.offset / 16)
      } else {
        const { full, committed } = this.stream.text
        this.committed = full.startsWith(committed) ? committed : ''
        this.tentative = full.slice(this.committed.length)
      }
    } else {
      if (!end && !this.readyForPreview()) return
      if (!this.speculative || this.sent !== this.length) {
        this.sent = this.length
        this.previewVoiced = this.voiced
        const early = !end && this.length < RATE * 1.5
        const started = performance.now()
        try {
          this.speculative = await this.session.run(this.window.subarray(0, this.length), this.options)
        } catch (error) {
          // A backend may reject a fragment this short. Never lose a live
          // recording to an optional preview, or suppress a final error.
          if (!early) throw error
          this.speculative = undefined
          return
        } finally {
          if (!end) this.previewCost = (performance.now() - started) / 1000
        }
        if (
          early &&
          (this.speculative.aborted || this.speculative.truncated || !this.speculative.text.trim())
        ) {
          this.speculative = undefined
          return
        }
      }
      if (this.speculative.truncated || this.speculative.aborted) {
        throw new Error('The voice model could not finish this recording.')
      }
      if (end) {
        appendTranscript(this.result, this.speculative, this.offset / 16)
        this.speculative = undefined
      } else {
        this.tentative = this.speculative.text
      }
    }
  }

  private reset() {
    this.stream?.reset()
    this.stream = undefined
    this.speculative = undefined
    if (this.length > 0) this.window.fill(0, 0, this.length)
    if (this.window.length > RETAIN_WINDOW) this.window = EMPTY_WINDOW
    this.offset += this.length
    this.length = this.sent = this.voiced = this.quiet = 0
    this.previewVoiced = this.previewCost = 0
    this.quietest = Infinity
    this.loudest = 0
    this.committed = this.tentative = ''
  }

  dispose() {
    this.reset()
    this.window = EMPTY_WINDOW
    this.session.dispose()
  }
}
