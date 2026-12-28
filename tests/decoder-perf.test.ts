import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type {
  StreamOptions,
  TranscribeModel,
  Transcript as NativeTranscript,
  TranscriptionResult,
} from 'transcribe-cpp'
import { Decoder } from '../src/recognition/decoder.js'
import { BatchSpeech } from '../src/recognition/batch.js'
import { LocalRecognition } from '../src/recognition/local.js'
import { COHERE_COMPACT_ID, COHERE_NANO_ID, DEFAULT_MODEL_ID } from '../src/recognition/models.js'
import { RATE } from '../src/recognition/protocol.js'

interface RunCall {
  samples: Float32Array
  buffer: Float32Array
  options: StreamOptions | undefined
}

interface StreamFeedCall {
  samples: Float32Array
  buffer: Float32Array
}

function makeNativeTranscript(text: string, overrides?: Partial<NativeTranscript>): NativeTranscript {
  return {
    text,
    rawText: text,
    language: 'en',
    timestampKind: 'word',
    segments: [],
    speakerSegments: [],
    words: [
      {
        text: text.trim() || 'word',
        t0Ms: 100,
        t1Ms: 300,
        segIndex: 0,
        firstToken: 0,
        nTokens: 1,
      },
    ],
    tokens: [],
    timings: { loadMs: 0, melMs: 0, encodeMs: 0, decodeMs: 0 },
    ...overrides,
  }
}

function makeBatchModel(options?: {
  onRun?: (call: RunCall, index: number) => Partial<TranscriptionResult>
  maxTimestampKind?: 'none' | 'word'
}) {
  const runs: RunCall[] = []
  let disposed = false
  const model = {
    capabilities: {
      nativeSampleRate: RATE,
      languages: ['en', 'fr'],
      translateTargetLanguages: [],
      maxTimestampKind: options?.maxTimestampKind ?? 'word',
      supportsLanguageDetect: true,
      supportsTranslate: false,
      supportsStreaming: false,
      supportsSpecDecode: false,
      maxAudioMs: 30_000,
    },
    supports: (feature: string) => feature === 'vocabulary',
    accepts: () => false,
    createSession: () => ({
      async run(pcm: Float32Array, opts?: StreamOptions): Promise<TranscriptionResult> {
        const call: RunCall = {
          samples: new Float32Array(pcm),
          buffer: new Float32Array(pcm.buffer, 0, pcm.buffer.byteLength / 4),
          options: opts,
        }
        runs.push(call)
        const extra = options?.onRun?.(call, runs.length - 1) ?? {}
        return {
          ...makeNativeTranscript(`seg-${runs.length}`),
          aborted: false,
          truncated: false,
          ...extra,
        }
      },
      async stream() {
        throw new Error('unexpected stream')
      },
      dispose() {
        disposed = true
      },
    }),
  } as unknown as TranscribeModel
  return { model, runs, isDisposed: () => disposed }
}

function makeStreamingModel(steps: Array<{ full: string; committed: string }>) {
  const feeds: StreamFeedCall[] = []
  const streamOptions: StreamOptions[] = []
  let finalized = 0
  let resets = 0
  let disposed = false
  let stepIndex = 0
  let current = { full: '', committed: '' }
  let snapshot = makeNativeTranscript('')

  const model = {
    capabilities: {
      nativeSampleRate: RATE,
      languages: ['en'],
      translateTargetLanguages: [],
      maxTimestampKind: 'token',
      supportsLanguageDetect: false,
      supportsTranslate: false,
      supportsStreaming: true,
      supportsSpecDecode: false,
      maxAudioMs: 0,
    },
    supports: () => false,
    accepts: (family: { kind: string }) => family.kind === 'moonshine',
    createSession: () => ({
      async run() {
        throw new Error('unexpected run')
      },
      async stream(opts?: StreamOptions) {
        streamOptions.push(opts ?? {})
        return {
          async feed(pcm: Float32Array) {
            feeds.push({
              samples: new Float32Array(pcm),
              buffer: new Float32Array(pcm.buffer, 0, pcm.buffer.byteLength / 4),
            })
            current = steps[Math.min(stepIndex, steps.length - 1)] ?? current
            stepIndex++
          },
          async finalize() {
            finalized++
            snapshot = makeNativeTranscript(current.full || 'final')
          },
          get text() {
            return current
          },
          get snapshot() {
            return snapshot
          },
          reset() {
            resets++
            current = { full: '', committed: '' }
          },
        }
      },
      dispose() {
        disposed = true
      },
    }),
  } as unknown as TranscribeModel

  return {
    model,
    feeds,
    streamOptions,
    stats: () => ({ finalized, resets, disposed }),
  }
}

function tone(samples: number, amplitude = 0.1): Float32Array {
  const out = new Float32Array(samples)
  for (let i = 0; i < samples; i++) out[i] = amplitude * Math.sin(i * 0.1)
  return out
}

function constant(samples: number, value: number): Float32Array {
  return new Float32Array(samples).fill(value)
}

test('lazy allocation keeps fresh Decoder empty, silence <= 64 KiB, and 4.1 s <= 512 KiB', async () => {
  const { model, runs, isDisposed } = makeBatchModel()
  const decoder = new Decoder(model, { id: 'mem', modelId: COHERE_NANO_ID, language: 'en' })
  assert.equal(decoder.bufferedCapacityBytes, 0)

  // Pure silence: 5 seconds in 100 ms chunks triggers repeated lead-in discards without growing past 64 KiB.
  const silence = new Float32Array(1600)
  for (let i = 0; i < 50; i++) {
    const preview = await decoder.push(silence, false)
    assert.equal(preview, undefined)
    assert.ok(
      decoder.bufferedCapacityBytes <= 64 * 1024,
      `expected silence buffer <= 64 KiB, got ${decoder.bufferedCapacityBytes}`,
    )
  }
  assert.equal(runs.length, 0)

  // 4.1 s voiced utterance (plus retained 0.2 s lead-in) stays <= 512 KiB (down from eager 1,536,000 B).
  const utterance = tone(Math.round(RATE * 4.1))
  await decoder.push(utterance, true)
  assert.equal(runs.length, 1)
  assert.equal(runs[0].samples.length, RATE / 5 + utterance.length)
  assert.deepEqual(runs[0].options?.timestamps, 'word')
  assert.equal(runs[0].options?.language, 'en')
  assert.ok(
    decoder.bufferedCapacityBytes <= 512 * 1024,
    `expected 4.1 s buffer <= 512 KiB, got ${decoder.bufferedCapacityBytes}`,
  )

  decoder.dispose()
  assert.equal(decoder.bufferedCapacityBytes, 0)
  assert.ok(isDisposed())
})

test('word timestamps option applies identically for both Cohere model IDs', async () => {
  for (const modelId of [COHERE_NANO_ID, COHERE_COMPACT_ID]) {
    const { model, runs } = makeBatchModel()
    const decoder = new Decoder(model, { id: modelId, modelId })
    await decoder.push(tone(RATE), true)
    assert.equal(runs[0].options?.timestamps, 'word')
    decoder.dispose()
  }
  const { model, runs } = makeBatchModel()
  const decoder = new Decoder(model, { id: 'other', modelId: DEFAULT_MODEL_ID })
  await decoder.push(tone(RATE), true)
  assert.equal(runs[0].options?.timestamps, undefined)
  decoder.dispose()
})

test('exact lead-in discard offset and energy threshold equivalence', async () => {
  // Energy threshold check: Float32 rounds 0.0014 below 0.0015 (unvoiced) and 0.0015 slightly above (voiced),
  // confirming bit-identical IEEE-754 Float32->Float64 energy accumulation with the original loop.
  const borderlineLow = makeBatchModel()
  const dLow = new Decoder(borderlineLow.model, { id: 'bl', modelId: COHERE_NANO_ID })
  await dLow.push(constant(RATE * 2, 0.0014), true)
  assert.equal(borderlineLow.runs.length, 0)
  dLow.dispose()

  const borderlineHigh = makeBatchModel()
  const dHigh = new Decoder(borderlineHigh.model, { id: 'bh', modelId: COHERE_NANO_ID })
  await dHigh.push(constant(RATE * 2, 0.0015), true)
  assert.equal(borderlineHigh.runs.length, 1)
  dHigh.dispose()

  // Slightly above threshold triggers voice detection and preserves lead-in offset math.
  const voicedLead = makeBatchModel()
  const dLead = new Decoder(voicedLead.model, { id: 'l', modelId: COHERE_NANO_ID })
  // 2.0 s of silence -> discards at 0.5 s (+0.3), 0.8 s (+0.3), 1.1 s (+0.3), 1.4 s (+0.3), 1.7 s (+0.3), 2.0 s (+0.3) = 1.8 s discarded, 0.2 s kept.
  await dLead.push(new Float32Array(RATE * 2), false)
  const speech = constant(RATE, 0.002)
  await dLead.push(speech, true)
  assert.equal(voicedLead.runs.length, 1)
  assert.equal(voicedLead.runs[0].samples.length, Math.round(RATE * 1.2))
  // First 3200 samples are retained silence lead-in; remaining 16000 are speech.
  assert.equal(voicedLead.runs[0].samples[3199], 0)
  assert.equal(voicedLead.runs[0].samples[3200], speech[0])
  // 28800 discarded samples = 1800 ms offset -> word [100, 300] shifts to [1900, 2100].
  assert.deepEqual(dLead.result.words?.[0], { text: 'seg-1', startMs: 1900, endMs: 2100 })
  dLead.dispose()
})

test('pause flushes (< 18 s uses 1 s pause, >= 18 s uses 0.2 s pause) and 24 s hard flush release buffer', async () => {
  // Case 1: < 18 s requires full 1 s quiet to flush.
  const shortPause = makeBatchModel()
  const dShort = new Decoder(shortPause.model, { id: 'sp', modelId: COHERE_NANO_ID, realtime: false })
  await dShort.push(tone(RATE * 2), false)
  // 0.8 s quiet must NOT flush yet.
  await dShort.push(new Float32Array(Math.round(RATE * 0.8)), false)
  assert.equal(shortPause.runs.length, 0)
  // Additional 0.2 s quiet reaches 1.0 s pause and flushes.
  await dShort.push(new Float32Array(Math.round(RATE * 0.2)), false)
  assert.equal(shortPause.runs.length, 1)
  assert.equal(shortPause.runs[0].samples.length, RATE * 3)
  assert.equal(dShort.bufferedCapacityBytes, RATE * 4 * 4)
  // Because 3 s needed 64,000 samples (<= RETAIN_WINDOW 64,000), it is retained until dispose().
  dShort.dispose()
  assert.equal(dShort.bufferedCapacityBytes, 0)

  // Case 2: >= 18 s switches pause threshold to 0.2 s (RATE / 5).
  const longPause = makeBatchModel()
  const dLong = new Decoder(longPause.model, { id: 'lp', modelId: COHERE_NANO_ID, realtime: false })
  await dLong.push(tone(RATE * 18), false)
  assert.equal(longPause.runs.length, 0)
  // 0.2 s quiet triggers early flush at 18.2 s.
  await dLong.push(new Float32Array(RATE / 5), false)
  assert.equal(longPause.runs.length, 1)
  assert.equal(longPause.runs[0].samples.length, Math.round(RATE * 18.2))
  // After reset from 18.2 s (> 4 s retain limit), backing buffer MUST be released to 0 bytes.
  assert.equal(dLong.bufferedCapacityBytes, 0)
  // Subsequent utterance gets exact 18,200 ms offset.
  await dLong.push(tone(RATE), true)
  assert.equal(longPause.runs.length, 2)
  assert.deepEqual(dLong.result.words?.[1], { text: 'seg-2', startMs: 18_300, endMs: 18_500 })
  dLong.dispose()

  // Case 3: Hard 24 s window flush.
  const hard = makeBatchModel()
  const dHard = new Decoder(hard.model, { id: 'h', modelId: COHERE_NANO_ID, realtime: false })
  // Feed 24 s in deterministic 370-sample (non-320-aligned) chunks to stress growth & boundary slicing.
  const full = tone(RATE * 24)
  for (let i = 0; i < full.length; i += 370) {
    await dHard.push(full.subarray(i, Math.min(full.length, i + 370)), false)
  }
  assert.equal(hard.runs.length, 1)
  assert.equal(hard.runs[0].samples.length, RATE * 24)
  assert.equal(dHard.bufferedCapacityBytes, 0)
  // Ensure growth and reset zeroed old backing buffers (no stale audio left in captured view).
  assert.ok(hard.runs[0].buffer.every((v) => v === 0))
  dHard.dispose()
})

test('streaming preview revisions, realtime false vs true, and privacy zeroing on growth/dispose', async () => {
  const s = makeStreamingModel([
    { full: 'hello', committed: '' },
    { full: 'hello world', committed: 'hello' },
    { full: 'hello world', committed: 'hello' },
  ])
  const decoder = new Decoder(s.model, { id: 'st', modelId: DEFAULT_MODEL_ID, realtime: true })

  // Non-320 chunk spanning growth boundaries (0 -> 8000 -> 16000 -> 32000).
  const p1 = await decoder.push(tone(RATE * 0.6), false)
  assert.deepEqual(p1, { id: 'st', revision: 1, committed: '', tentative: 'hello' })
  const p2 = await decoder.push(tone(RATE * 0.5), false)
  assert.deepEqual(p2, { id: 'st', revision: 2, committed: 'hello', tentative: ' world' })
  // Identical text emits no duplicate revision.
  const p3 = await decoder.push(tone(RATE * 0.2), false)
  assert.equal(p3, undefined)
  assert.deepEqual(s.streamOptions[0]?.family, { kind: 'moonshine', minDecodeIntervalMs: 300 })

  const pFinal = await decoder.push(new Float32Array(0), true)
  assert.equal(pFinal, undefined)
  assert.equal(decoder.result.text, 'hello world')
  assert.equal(s.stats().finalized, 1)

  // Every previous backing buffer replaced during growth was zeroed on its written prefix.
  const earlierBuffer = s.feeds[0].buffer
  assert.ok(earlierBuffer.subarray(0, s.feeds[0].samples.length).every((v) => v === 0))

  decoder.dispose()
  assert.equal(decoder.bufferedCapacityBytes, 0)
  assert.equal(s.stats().disposed, true)
  assert.ok(s.feeds.at(-1)!.buffer.every((v) => v === 0))

  // realtime: false skips intermediate decode passes entirely.
  const nonRt = makeStreamingModel([{ full: 'done', committed: 'done' }])
  const dNonRt = new Decoder(nonRt.model, { id: 'nrt', modelId: DEFAULT_MODEL_ID, realtime: false })
  assert.equal(await dNonRt.push(tone(RATE * 2), false), undefined)
  assert.equal(nonRt.feeds.length, 0)
  assert.equal(await dNonRt.push(tone(RATE), true), undefined)
  assert.equal(nonRt.feeds.length, 1)
  assert.equal(dNonRt.result.text, 'done')
  dNonRt.dispose()
})

test('batch realtime interim interval and speculative cleanup on finalization', async () => {
  const { model, runs } = makeBatchModel({
    onRun: (_call, i) => makeNativeTranscript(i === 0 ? 'interim one' : 'final one'),
  })
  const decoder = new Decoder(model, { id: 'brt', modelId: COHERE_NANO_ID, realtime: true })

  // Below 1.5 s: no interim run.
  assert.equal(await decoder.push(tone(RATE), false), undefined)
  assert.equal(runs.length, 0)
  // Reaching 1.5 s triggers first interim run.
  const p1 = await decoder.push(tone(RATE / 2), false)
  assert.deepEqual(p1, { id: 'brt', revision: 1, committed: '', tentative: 'interim one' })
  assert.equal(runs.length, 1)
  // Less than 3 s since previous run: no second interim run.
  assert.equal(await decoder.push(tone(RATE), false), undefined)
  assert.equal(runs.length, 1)
  // Final runs once and clears speculative result immediately.
  assert.equal(await decoder.push(tone(RATE / 2), true), undefined)
  assert.equal(runs.length, 2)
  assert.equal(decoder.result.text, 'final one')
  assert.ok((decoder as unknown as { speculative?: unknown }).speculative === undefined)
  decoder.dispose()
})

test('a short first Nano preview is revisable and never shortens the final waveform', async () => {
  const { model, runs } = makeBatchModel({
    onRun: (_call, i) => makeNativeTranscript(i === 0 ? 'Hell' : 'Hello.'),
  })
  const decoder = new Decoder(model, { id: 'quick', modelId: COHERE_NANO_ID, fastPreview: true })
  assert.equal(await decoder.push(new Float32Array(640), false), undefined)
  assert.equal(await decoder.push(tone(2880), false), undefined)
  const preview = await decoder.push(tone(320), false)
  assert.equal(preview?.tentative, 'Hell')
  assert.equal(decoder.result.text, '')
  assert.equal(runs.length, 1)
  await decoder.push(tone(16000 - 3840), true)
  assert.equal(decoder.result.text, 'Hello.')
  assert.equal(runs.length, 2)
  decoder.dispose()
})

test('a later syllable and a steady noise floor each get extra context for the first word', async () => {
  for (const noisy of [true, false]) {
    const { model, runs } = makeBatchModel()
    const decoder = new Decoder(model, { id: 'onset', modelId: COHERE_NANO_ID, fastPreview: true })
    const source = tone(16000)
    if (!noisy) source.fill(0, 0, 3200)
    for (let cursor = 0; cursor < 12 * 1024; cursor += 1024)
      await decoder.push(source.subarray(cursor, cursor + 1024), false)
    assert.deepEqual(
      runs.map((r) => r.samples.length),
      [noisy ? 9216 : 7168],
    )
    await decoder.push(source.subarray(12 * 1024), true)
    assert.deepEqual(runs[1]?.samples, source)
    decoder.dispose()
  }
})

test('a blank or unsupported early preview retries within one second and preserves the whole take', async (t) => {
  t.mock.method(performance, 'now', () => 0)
  for (const kind of ['empty', 'error', 'truncated', 'aborted']) {
    const { model, runs } = makeBatchModel({
      onRun: (_call, i) => {
        if (i > 0) return makeNativeTranscript(i === 1 ? 'A phrase' : 'A phrase here.')
        if (kind === 'error') throw Error('More audio needed')
        return kind === 'empty' ? makeNativeTranscript('') : { [kind]: true }
      },
    })
    const d = new Decoder(model, { id: kind, modelId: COHERE_NANO_ID, fastPreview: true })
    assert.equal(await d.push(new Float32Array(1280), false), undefined)
    assert.equal(await d.push(tone(5120), false), undefined)
    assert.equal(await d.push(tone(6399), false), undefined)
    assert.equal(runs.length, 1)
    assert.equal((await d.push(tone(1), false))?.tentative, 'A phrase')
    assert.equal(await d.push(tone(5000), false), undefined)
    await d.push(tone(3 * RATE - 12800 - 5000), true)
    assert.deepEqual(
      runs.map((r) => r.samples.length),
      [6400, 12800, 3 * RATE],
    )
    assert.equal(d.result.text, 'A phrase here.')
    d.dispose()
  }
})

test('short dictations revise often, throttle long phrases and never rerun silence', async (t) => {
  t.mock.method(performance, 'now', () => 0)
  const { model, runs } = makeBatchModel()
  const decoder = new Decoder(model, { id: 'real-time', modelId: COHERE_NANO_ID, fastPreview: true })
  const updates: number[] = []
  for (let n = 0; n < 16 * RATE; n += 1280) {
    if (await decoder.push(tone(1280), false)) updates.push(n + 1280)
  }
  assert.equal(updates[0], 8960)
  assert.ok(updates.filter((time) => time <= 4 * RATE).length >= 5)
  assert.ok(updates.filter((time) => time > 12 * RATE).length <= 2)
  const count = runs.length
  await decoder.push(new Float32Array(0.94 * RATE), false)
  assert.equal(runs.length, count)
  await decoder.push(new Float32Array(0), true)
  assert.equal(runs.at(-1)?.samples.length, 16 * RATE + 15040)
  decoder.dispose()
})

test('one audio packet after a late model open cannot trigger another full pass', async () => {
  const { model, runs } = makeBatchModel()
  const decoder = new Decoder(model, { id: 'late-open', modelId: COHERE_NANO_ID, fastPreview: true })
  await decoder.push(tone(12799), false)
  await decoder.push(tone(1), false)
  assert.equal(runs.length, 1)
  await decoder.push(tone(512), true)
  assert.deepEqual(
    runs.map((r) => r.samples.length),
    [12799, 13312],
  )
  decoder.dispose()
})

test('a slow speculative pass backs off even on a blank reply, without delaying a final decode', async (t) => {
  let time = 0
  t.mock.method(performance, 'now', () => time)
  const { model, runs } = makeBatchModel({
    onRun: (_call, index) => {
      time += 260
      return index ? {} : { text: '' }
    },
  })
  const decoder = new Decoder(model, { id: 'cost', modelId: COHERE_NANO_ID, fastPreview: true })
  await decoder.push(tone(8960), false)
  await decoder.push(tone(1.5 * RATE), false)
  assert.equal(runs.length, 1)
  await decoder.push(tone(100), true)
  assert.equal(runs.length, 2)
  assert.equal(runs[1]?.samples.length, 8960 + 1.5 * RATE + 100)
  decoder.dispose()
})

test('catching up skips speculative work but preserves pauses, offsets and the final PCM', async () => {
  const { model, runs } = makeBatchModel()
  const decoder = new Decoder(model, { id: 'backlog', modelId: COHERE_NANO_ID, fastPreview: true })
  await decoder.push(tone(4 * RATE), false, true)
  assert.equal(runs.length, 0)
  await decoder.push(new Float32Array(RATE), false, true)
  assert.equal(runs.length, 1)
  await decoder.push(tone(2 * RATE), false, true)
  assert.equal(runs.length, 1)
  await decoder.push(tone(100), true, true)
  assert.deepEqual(
    runs.map((r) => r.samples.length),
    [5 * RATE, 2 * RATE + 100],
  )
  assert.equal(decoder.result.words?.[1].startMs, 5100)
  decoder.dispose()
})

test('a same-turn Nano burst runs once on Stop, never on Escape, and still previews live speech', async (t) => {
  t.mock.method(performance, 'now', () => 0)
  const { model, runs } = makeBatchModel()
  class Probe extends BatchSpeech {
    protected async model() {
      return model
    }
    protected stop() {}
  }
  const modelId = COHERE_NANO_ID
  const engine = new LocalRecognition('/unused', 6000, { modelId, spawn: () => new Probe() })
  t.after(() => engine.dispose())
  // 40 ms of lead-in, then enough sound to trigger a pass at 256 ms.
  const pcm = tone(RATE).fill(0, 0, 640)
  for (const id of ['released', 'cancelled', 'live', 'paced']) {
    const revisions: string[] = []
    const speech = engine.start(
      { id, modelId, fastPreview: true },
      (p) => revisions.push(p.tentative),
      assert.fail,
    )
    assert.ok(await speech.ready)
    for (let at = 0; at < pcm.length; at += 1024) {
      speech.feed(pcm.subarray(at, at + 1024))
      if (id === 'paced') await setImmediate()
    }
    if (id === 'cancelled') speech.cancel()
    else {
      if (id === 'live') await setImmediate()
      assert.equal((await speech.finish()).text, id === 'paced' ? 'seg-3' : 'seg-1')
    }
    await setImmediate()
    if (id === 'paced') {
      assert.deepEqual(revisions, ['seg-1', 'seg-2'])
      assert.deepEqual(
        runs.map((r) => r.samples.length / 16),
        [256, 832, 1000],
      )
    } else {
      assert.deepEqual(revisions, id === 'live' ? ['seg-1'] : [])
      assert.equal(runs.length, Number(id !== 'cancelled'))
    }
    if (runs.length) assert.deepEqual(runs.at(-1)!.samples, pcm)
    runs.length = 0
  }
})

test('truncated and aborted batch results throw the expected error', async () => {
  for (const flag of ['truncated', 'aborted'] as const) {
    const { model } = makeBatchModel({
      onRun: () => ({ [flag]: true }),
    })
    const decoder = new Decoder(model, { id: flag, modelId: COHERE_NANO_ID })
    await assert.rejects(decoder.push(tone(RATE), true), /could not finish this recording/)
    decoder.dispose()
  }
})

test('subarray view input reads accurately and zeroes retained buffer on reset', async () => {
  const { model, runs } = makeBatchModel()
  const decoder = new Decoder(model, { id: 'view', modelId: COHERE_NANO_ID, realtime: false })
  const backing = tone(RATE * 6, 0.25)
  const slice = backing.subarray(RATE, RATE * 6)
  await decoder.push(slice, false)
  assert.ok(decoder.bufferedCapacityBytes > 4 * RATE * 4)
  await decoder.push(new Float32Array(RATE), false)
  assert.equal(runs.length, 1)
  assert.equal(runs[0].samples[0], backing[RATE])
  assert.equal(decoder.bufferedCapacityBytes, 0)
  assert.ok(runs[0].buffer.every((v) => v === 0))
  decoder.dispose()
})
