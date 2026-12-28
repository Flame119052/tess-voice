import type { Preview, RecognitionOptions, RecognitionSession, Transcript } from './index.js'
import { COHERE_NANO_ID } from './models.js'
import { OPENING_CHECKS, RATE, type Reply, type Request } from './protocol.js'

export interface SpeechTransport {
  readonly verified?: Promise<boolean>
  send(request: Request, done: (error: Error | null) => void): unknown
}

/** One request at a time prevents capture from filling the native worker's IPC queue. */
export class Session implements RecognitionSession {
  readonly id: string
  private readonly worker: SpeechTransport
  private readonly options: RecognitionOptions
  private readonly onPreview: (preview: Preview) => void
  private readonly onError: (error: Error) => void
  private readonly release: (keepWarm: boolean) => void
  private readonly result = Promise.withResolvers<Transcript>()
  private startup?: (ok: boolean) => void
  readonly ready = new Promise<boolean>((resolve) => {
    this.startup = resolve
  })
  private draining?: ReturnType<typeof Promise.withResolvers<void>>
  private deadline?: NodeJS.Timeout
  private previewPump?: NodeJS.Immediate
  private closed = false
  private finishing = false
  private pending = false
  private inFlight = 0
  private queued = 0
  private received = 0
  private blocks: Float32Array[] = []

  constructor(
    worker: SpeechTransport,
    options: RecognitionOptions,
    onPreview: (preview: Preview) => void,
    onError: (error: Error) => void,
    release: (keepWarm: boolean) => void,
  ) {
    this.id = options.id
    this.worker = worker
    this.options = options
    this.onPreview = onPreview
    this.onError = onError
    this.release = release
    // A microphone error can cancel before the application ever calls finish.
    void this.result.promise.catch(() => {})
  }

  begin(root: string) {
    this.send({ kind: 'begin', root, options: this.options })
  }

  get verified() {
    return this.worker.verified
  }

  get processedSamples() {
    return this.received - this.queued - this.inFlight
  }

  feed(pcm: Float32Array) {
    if (this.closed || this.finishing) return
    if (!(pcm instanceof Float32Array)) return this.fail(new Error('Expected mono Float32 audio.'))
    if (!pcm.length) return
    if (pcm.length + this.received > RATE * 3600)
      return this.fail(new Error('The recording exceeds one hour.'))
    if (pcm.length + this.queued > RATE * 120) {
      return this.fail(new Error('The recognizer fell behind. Try a smaller voice model.'))
    }
    const block = new Float32Array(pcm.length)
    for (let i = 0; i < pcm.length; i++) {
      const sample = pcm[i]!
      if (!Number.isFinite(sample)) return this.fail(new Error('Invalid microphone samples.'))
      block[i] = Math.max(-1, Math.min(1, sample))
    }
    this.blocks.push(block)
    this.queued += block.length
    this.received += block.length
    this.pump()
  }

  drain(): Promise<void> {
    if (this.closed) return this.result.promise.then(() => {})
    if (this.queued + this.inFlight < RATE * 2) return Promise.resolve()
    this.draining ??= Promise.withResolvers<void>()
    return this.draining.promise
  }

  finish() {
    this.finishing = true
    clearImmediate(this.previewPump)
    this.pump()
    return this.result.promise
  }

  cancel() {
    this.fail(new DOMException('Dictation was cancelled.', 'AbortError'), false)
  }

  fail(error: Error, notify = true) {
    if (this.closed) return
    this.close(false)
    this.draining?.reject(error)
    this.result.reject(error)
    if (notify) this.onError(error)
  }

  private close(keepWarm: boolean) {
    this.startup?.(false)
    this.startup = undefined
    clearTimeout(this.deadline)
    clearImmediate(this.previewPump)
    this.closed = true
    this.blocks.length = 0
    this.release(keepWarm)
  }

  reply(message: Reply) {
    if (this.closed || message.id !== this.id) return
    clearTimeout(this.deadline)
    this.pending = false
    this.inFlight = 0
    if (message.kind === 'error') return this.fail(new Error(message.message))
    this.startup?.(true)
    this.startup = undefined
    if (message.kind === 'final') {
      this.close(true)
      this.draining?.resolve()
      this.result.resolve(message.result)
      return
    }
    if (this.queued < RATE * 2) {
      this.draining?.resolve()
      this.draining = undefined
    }
    if (message.preview) this.onPreview(message.preview)
    this.pump()
  }

  private send(request: Request) {
    this.pending = true
    this.deadline = setTimeout(() => this.fail(new Error('The local recognizer timed out.')), 180_000)
    try {
      this.worker.send(request, (error) => {
        if (error) this.fail(new Error('Could not send audio to the local recognizer.'))
      })
    } catch {
      this.fail(new Error('Could not reach the local recognizer.'))
    }
  }

  private packetSize() {
    if (this.options.realtime === false) return RATE
    const sent = this.received - this.queued
    if (this.options.fastPreview) {
      for (const point of OPENING_CHECKS) if (point > sent) return point - sent
    }
    return sent ? 7680 : 5120
  }

  private pump(flush = false) {
    if (this.closed || this.pending) return
    const minimum = this.packetSize()
    if (!this.finishing && this.queued < minimum) return
    // The host can deliver a burst of audio and Stop in a single pipe read.
    // Let that read finish before starting a speculative, non-interruptible
    // Nano pass. Stop dispatches the full final immediately, Escape drops it.
    if (
      !flush &&
      !this.finishing &&
      this.options.fastPreview &&
      this.options.realtime !== false &&
      this.options.modelId === COHERE_NANO_ID
    ) {
      this.previewPump ??= setImmediate(() => {
        this.previewPump = undefined
        this.pump(true)
      })
      return
    }
    const size = Math.min(this.queued, 4 * RATE)
    const pcm = new Float32Array(size)
    for (let offset = 0; offset < size;) {
      const block = this.blocks[0]!
      const n = Math.min(size - offset, block.length)
      pcm.set(block.subarray(0, n), offset)
      offset += n
      if (n === block.length) this.blocks.shift()
      else this.blocks[0] = block.subarray(n)
    }
    this.queued -= size
    this.inFlight = size
    // A cold worker can wake up with multiple packets queued after release.
    // Do not pay for an obsolete batch preview before the final packet.
    const final = this.finishing && this.queued === 0
    const behind = this.finishing || this.queued >= minimum
    this.send({
      kind: 'audio',
      id: this.id,
      pcm,
      final,
      ...(!final && behind ? { skipPreview: true } : {}),
    })
  }
}
