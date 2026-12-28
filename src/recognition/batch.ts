import { EventEmitter } from 'node:events'
import type { TranscribeModel } from 'transcribe-cpp'
import { Decoder } from './decoder.js'
import type { Ready, Reply, Request } from './protocol.js'
import type { WorkerPort } from './local.js'

// Both native backends leave windowing, speculative previews, confidence,
// utterance identity and cancellation with the shared recognizer.
export abstract class BatchSpeech extends EventEmitter implements WorkerPort {
  protected closed = false
  private decoder?: Decoder
  protected abstract model(): Promise<TranscribeModel>
  protected abstract stop(): void

  kill() {
    if (this.closed) return
    this.closed = true
    this.decoder?.dispose()
    this.decoder = undefined
    this.stop()
    this.emit('exit')
  }
  private reply(message: Reply | Ready) {
    if (!this.closed) this.emit('message', message)
  }
  send(request: Request, done: (error: Error | null) => void) {
    if (this.closed) return done(Error('Local speech worker closed.'))
    void this.process(request)
    done(null)
  }
  private async process(request: Request) {
    if (request.kind === 'prepare') {
      const ok = await this.model().then(
        () => true,
        () => false,
      )
      this.reply({ kind: 'prepared', ok })
      return
    }
    const id = request.kind === 'begin' ? request.options.id : request.id
    try {
      if (request.kind === 'begin') {
        const model = await this.model()
        if (this.closed) return
        this.decoder = new Decoder(model, request.options)
        return this.reply({ kind: 'ack', id })
      }
      const decoder = this.decoder
      if (!decoder || decoder.result.id !== id) throw Error('Expired dictation.')
      const preview = await decoder.push(request.pcm, request.final, request.skipPreview)
      if (this.closed || this.decoder !== decoder) return
      if (request.final) {
        const { result } = decoder
        decoder.dispose()
        this.decoder = undefined
        this.reply({ kind: 'final', id, result })
      } else this.reply({ kind: 'ack', id, preview })
    } catch (error) {
      this.reply({
        kind: 'error',
        id,
        message: error instanceof Error ? error.message : 'Local recognition failed.',
      })
    }
  }
}
