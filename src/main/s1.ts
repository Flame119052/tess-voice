import { fork } from 'node:child_process'
import type { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import type { Mode } from '../shared/preferences.js'
import { S1_NAME } from '../shared/normalizer.js'
import { workerVerifyScope } from '../recognition/store.js'
import { resolveS1IdleMs, resolveS1UnloadAfterClean } from './s1-config.js'

export type CleanupRequest = { id: string; text: string; style: Mode['style']; root: string }
export type CleanupReply = { id: string; text?: string; error?: string }
type NormalizerWorker = EventEmitter & {
  preverify?(root: string, signal: AbortSignal): void
  send(
    message: CleanupRequest | { prepare: true; root: string },
    done: (error: Error | null) => void,
  ): unknown
  kill(signal: 'SIGKILL'): unknown
}
export interface EnglishNormalizer {
  preverify?(signal: AbortSignal): void
  prepare?(recordingGraceMs?: number): Promise<boolean>
  cancelPreparation?(): void
  releaseMemoryPressure?(): void
  clean(id: string, text: string, style: Mode['style'], signal: AbortSignal): Promise<string>
}

function spawnNormalizer() {
  const source = import.meta.url.endsWith('.ts')
  const url = new URL(source ? './s1-worker.ts' : './s1-worker.js', import.meta.url)
  return fork(fileURLToPath(url), [], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: {
      ...process.env,
      TESS_VERIFY_SCOPE: workerVerifyScope('cleanup'),
      ELECTRON_RUN_AS_NODE: '1',
      NODE_LLAMA_CPP_SKIP_DOWNLOAD: 'true',
    },
    execArgv: source ? ['--import', 'tsx'] : [],
  })
}

// Keep native cleanup independent of the microphone, the STT process and the editor.
// Cancellation drops the process, including any queued, unfinished generation.
export class LocalNormalizer implements EnglishNormalizer {
  private worker?: NormalizerWorker
  private idle?: NodeJS.Timeout
  private pending?: { id: string; fail: (err: Error) => void }
  private preparation?: Promise<boolean>
  private settle?: (ok: boolean) => void
  private unloadOnFinish = false
  private detachWorker?: () => void
  private readonly unloadAfterClean: boolean

  constructor(
    private root: string,
    private createWorker: () => NormalizerWorker = spawnNormalizer,
    public idleMs = resolveS1IdleMs(),
  ) {
    this.unloadAfterClean = resolveS1UnloadAfterClean()
  }

  private acquire() {
    clearTimeout(this.idle)
    if (this.worker) return this.worker
    const worker = (this.worker = this.createWorker())
    const lost = () => {
      if (worker === this.worker && !this.busy) this.unload()
    }
    this.detachWorker = () => {
      worker.off('error', lost)
      worker.off('exit', lost)
    }
    worker.on('error', lost)
    worker.once('exit', lost)
    return worker
  }

  private scheduleUnload(graceMs = 0) {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.releaseIdle(), Math.max(this.idleMs, graceMs))
    this.idle.unref()
  }

  // The native adapter is just an object until prepare or clean. Never
  // launch the fallback Node child to verify a second model during startup.
  preverify(signal: AbortSignal) {
    if (this.worker || this.createWorker === spawnNormalizer || signal.aborted) return
    const worker = this.acquire()
    this.scheduleUnload()
    worker.preverify?.(this.root, signal)
  }

  // Loading the model has no text side effects. An actual request arriving
  // while it loads joins the same promise inside the worker.
  prepare(recordingGraceMs = 0): Promise<boolean> {
    if (this.busy) return Promise.resolve(false)
    const worker = this.acquire()
    if (this.preparation) {
      if (!this.settle) this.scheduleUnload(recordingGraceMs)
      return this.preparation
    }
    this.preparation = new Promise((resolve) => {
      this.settle = resolve
    })
    const result = this.preparation
    const finish = (ok: boolean) => {
      worker.off('message', ready)
      worker.off('exit', failed)
      worker.off('error', failed)
      if (worker !== this.worker) return
      this.settle?.(ok)
      this.settle = undefined
      if (!ok) this.releaseIdle()
      else if (!this.busy) this.scheduleUnload(recordingGraceMs)
    }
    const failed = () => finish(false)
    const ready = (reply: { prepared?: boolean }) => {
      if (typeof reply.prepared === 'boolean') finish(reply.prepared)
    }
    worker.on('message', ready)
    worker.once('exit', failed)
    worker.once('error', failed)
    try {
      worker.send({ prepare: true, root: this.root }, (err) => {
        if (err) finish(false)
      })
    } catch {
      finish(false)
    }
    return result
  }

  releaseIdle() {
    if (!this.pending) this.unload()
  }

  // Skip can arrive while a cold file check is handing off to prepare().
  // Stop that open without evicting an already-ready worker.
  cancelPreparation() {
    if (this.settle) this.releaseIdle()
  }

  // Release idle worker immediately; if a cleanup is in flight, finish it cleanly
  // and unload right after without dropping or corrupting the active dictation.
  releaseMemoryPressure() {
    if (!this.pending) {
      this.unload()
      return
    }
    this.unloadOnFinish = true
  }

  async clean(id: string, text: string, style: Mode['style'], signal: AbortSignal) {
    signal.throwIfAborted()
    if (!text.trim()) return text
    if (this.pending) throw new Error(S1_NAME + ' is already formatting a transcript.')
    const worker = this.acquire()
    const stop = AbortSignal.any([signal, AbortSignal.timeout(90_000)])
    return new Promise<string>((resolve, reject) => {
      const release = () => {
        this.pending = undefined
        stop.removeEventListener('abort', abort)
        worker.off('message', reply)
        worker.off('exit', exited)
        worker.off('error', fail)
      }
      const fail = (err: Error) => {
        if (this.pending?.fail !== fail) return
        release()
        this.unload()
        reject(err)
      }
      const abort = () => fail(stop.reason)
      const exited = () => fail(new Error(S1_NAME + ' stopped unexpectedly.'))
      const reply = (result: CleanupReply) => {
        if (result.id !== id || this.pending?.fail !== fail) return
        if (result.error || typeof result.text !== 'string')
          return fail(new Error(result.error || 'Invalid cleanup result.'))
        release()
        if (this.unloadAfterClean || this.unloadOnFinish) {
          this.unload()
        } else {
          this.scheduleUnload()
        }
        resolve(result.text)
      }
      this.pending = { id, fail }
      worker.on('message', reply)
      worker.once('exit', exited)
      worker.once('error', fail)
      stop.addEventListener('abort', abort, { once: true })
      try {
        worker.send({ id, text, style, root: this.root } satisfies CleanupRequest, (err) => {
          if (err) fail(err)
        })
      } catch (error) {
        fail(error as Error)
      }
    })
  }

  get busy() {
    return !!this.pending
  }

  private unload() {
    clearTimeout(this.idle)
    this.unloadOnFinish = false
    this.settle?.(false)
    this.preparation = undefined
    this.settle = undefined
    this.detachWorker?.()
    this.detachWorker = undefined
    this.worker?.kill('SIGKILL')
    this.worker = undefined
  }

  dispose() {
    this.pending?.fail(new Error('Formatting cancelled.'))
    this.unload()
  }
}
