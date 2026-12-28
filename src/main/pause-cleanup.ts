import type { Preview } from '../recognition/index.js'
import { RATE } from '../recognition/protocol.js'

// A short, local S1 job may overlap a real pause or the final Nano pass.
// Nothing here commits speech, drops audio, inserts text or stores a transcript.
// Only one guess is permitted per take. Recognition always processes the tail.
export class PauseCleanup {
  private text = ''
  private through = 0
  private samples = 0
  private lastSound = 0
  private prepared = false
  private released = false
  private guess?: Promise<string | undefined>
  private finished?: string
  private stop = new AbortController()

  constructor(
    private eligible: () => boolean,
    private format: (raw: string, signal: AbortSignal) => Promise<string>,
  ) {}

  // Keep the latest preview and pause timing while the formatter opens.
  // No PCM is retained and no provisional job can launch until it is ready.
  ready() {
    this.prepared = true
    this.start()
  }

  release() {
    this.released = true
    this.start()
  }

  preview(preview: Preview, through: number) {
    if (this.stop.signal.aborted || !through || through < this.through) return
    const text = preview.committed + preview.tentative
    if (this.guess) {
      if (text !== this.text) this.cancel()
      return
    }
    this.through = through
    this.text = text.length <= 144 ? text : ''
    this.start()
  }

  feed(pcm: Float32Array, total: number) {
    if (this.stop.signal.aborted) return
    this.samples = total
    if (this.guess || total > 12 * RATE) return
    // Scan backwards only as far as the last voiced 20 ms. A quiet tail
    // is a scheduling hint, never a reason to clip or finalize the audio.
    for (let end = pcm.length; end > 0; end -= 320) {
      const start = Math.max(0, end - 320)
      let energy = 0
      for (let i = start; i < end; i++) energy += pcm[i]! ** 2
      if (energy > (end - start) * 0.0015 ** 2) {
        this.lastSound = total - pcm.length + end
        break
      }
    }
    this.start()
  }

  private start() {
    if (!this.prepared || this.guess || !this.lastSound || this.stop.signal.aborted) return
    const quiet = this.samples - this.lastSound
    if (
      quiet < (this.released ? 0.08 : 0.24) * RATE ||
      this.lastSound - this.through > 0.12 * RATE ||
      this.through < RATE * 0.7 ||
      this.samples > RATE * 12 ||
      !/[a-z][.!?]["’”']?$/iu.test(this.text) ||
      !this.eligible()
    )
      return
    this.guess = this.format(this.text, this.stop.signal).then(
      (text) => {
        if (this.stop.signal.aborted) return
        this.finished = text
        return text
      },
      () => undefined,
    )
  }

  resultFor(raw: string) {
    if (this.stop.signal.aborted) return
    // Aborting a single-flight LocalNormalizer releases its pending request
    // synchronously. A correction never queues behind the obsolete phrase.
    if (!this.guess || raw !== this.text) {
      this.cancel()
      return
    }
    // A completed exact match can go straight to the editor without a
    // one-frame transition to Formatting and back.
    return this.finished ?? this.guess
  }

  cancel() {
    this.stop.abort()
    this.text = ''
    this.finished = undefined
    this.guess = undefined
  }
}
