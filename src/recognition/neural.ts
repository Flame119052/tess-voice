import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { StreamOptions, TranscribeModel } from 'transcribe-cpp'
import { BatchSpeech } from './batch.js'
import { COHERE_NANO_ID, releaseFor } from './models.js'

type Word = { text: string; startMs: number; endMs: number; confidence?: number }
type Frame = { id: string; text?: string; words?: Word[]; error?: string; device?: string }

// The same utterance queue, silence handling, bounded windows and time offsets
// as the GGUF engine. There is only one native inference process on this path.
export class NeuralSpeech extends BatchSpeech {
  private child: ChildProcessWithoutNullStreams
  private ready = Promise.withResolvers<void>()
  private pending?: { id: string; result: ReturnType<typeof Promise.withResolvers<Frame>> }

  constructor(executable: string, root: string) {
    super()
    this.child = spawn(executable, [root], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.child.stderr.resume()
    void this.ready.promise.catch(() => {})
    this.child.on('error', () => this.kill())
    this.child.stdin.on('error', () => this.kill())
    this.child.once('exit', () => this.kill())
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      try {
        const response = JSON.parse(line) as Frame
        if (response.id === '') {
          if (response.error || response.device !== 'cpuAndNeuralEngine')
            this.ready.reject(new Error(response.error || 'Neural Engine not available.'))
          else this.ready.resolve()
        } else if (this.pending?.id === response.id) {
          this.pending.result.resolve(response)
          this.pending = undefined
        }
      } catch {
        this.kill()
      }
    })
  }
  protected stop() {
    const err = new Error('The Core ML worker stopped.')
    this.ready.reject(err)
    this.pending?.result.reject(err)
    this.pending = undefined
    if (this.child.exitCode === null && !this.child.killed) this.child.kill('SIGKILL')
  }
  private async run(pcm: Float32Array, opts: StreamOptions) {
    if (this.pending || this.closed) throw Error('Cohere is busy.')
    const result = Promise.withResolvers<Frame>()
    const id = crypto.randomUUID()
    this.pending = { id, result }
    const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64')
    this.child.stdin.write(JSON.stringify({ id, language: opts.language, pcm: data }) + '\n')
    const frame = await result.promise
    if (frame.error || typeof frame.text !== 'string')
      throw Error(frame.error || 'No transcript from Core ML.')
    const words = (frame.words || []).map((word) => ({
      text: word.text,
      t0Ms: word.startMs,
      t1Ms: word.endMs,
      ...(word.confidence == null ? {} : { p: word.confidence }),
    }))
    return {
      text: frame.text,
      language: opts.language,
      timestampKind: 'word',
      words,
      segments: [],
      tokens: words.filter((w) => w.p != null),
      truncated: false,
      aborted: false,
    }
  }
  protected async model(): Promise<TranscribeModel> {
    await this.ready.promise
    return {
      capabilities: {
        languages: releaseFor(COHERE_NANO_ID).languages,
        maxTimestampKind: 'word',
        supportsStreaming: false,
      },
      accepts: () => false,
      supports: () => false,
      createSession: () => ({ run: this.run.bind(this), dispose: () => {} }),
    } as unknown as TranscribeModel
  }
}
