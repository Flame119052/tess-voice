import { fork } from 'node:child_process'
import type { EventEmitter } from 'node:events'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  DownloadProgress,
  ModelStatus,
  Preview,
  RecognitionOptions,
  RecognitionSession,
} from './index.js'
import { MODELS, releaseFor } from './models.js'
import { install, installed, workerVerifyScope } from './store.js'
import { Session, type SpeechTransport } from './session.js'
import type { Ready, Reply } from './protocol.js'

function spawnWorker() {
  const source = import.meta.url.endsWith('.ts')
  // The bundled Mac service lives in main/ while this module lives in recognition/.
  const url = new URL(source ? '../recognition/worker.ts' : '../recognition/worker.js', import.meta.url)
  return fork(fileURLToPath(url), [], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    serialization: 'advanced',
    env: {
      ...process.env,
      TESS_VERIFY_SCOPE: workerVerifyScope('speech'),
      ELECTRON_RUN_AS_NODE: '1',
      ...(process.platform === 'darwin' && process.arch === 'arm64'
        ? {}
        : { TRANSCRIBE_BACKENDS: 'cpu' }),
    },
    execArgv: source ? ['--import', 'tsx'] : [],
  })
}

export type WorkerPort = SpeechTransport & EventEmitter & { kill(signal: 'SIGKILL'): unknown }
type AlternateWorker = { modelId: string; spawn: () => WorkerPort; usesGGUF?: boolean }
export class LocalRecognition {
  private readonly transfers = new Map<string, AbortController>()
  private readonly root: string
  private worker?: WorkerPort
  private modelId?: string
  private current?: Session
  private unloadTimer?: NodeJS.Timeout
  private preparation?: Promise<boolean>
  private finishPreparation?: (ready: boolean) => void
  private disposed = false

  constructor(
    rootDirectory: string,
    public idleMs = 60_000,
    private alternate?: AlternateWorker,
  ) {
    this.root = rootDirectory
  }

  setAlternate(alternate?: AlternateWorker) {
    if (this.current) throw new Error('Finish recording before switching accelerators.')
    this.unload()
    this.alternate = alternate
  }

  list(): Promise<ModelStatus[]> {
    return Promise.all(
      MODELS.map(async (model) => ({
        ...model,
        installed:
          (this.alternate?.modelId === model.id && !this.alternate.usesGGUF) ||
          (await installed(this.root, releaseFor(model.id))),
      })),
    )
  }

  async download(
    modelId: string,
    onProgress?: (progress: DownloadProgress) => void,
    signal?: AbortSignal,
  ) {
    return this.installModel(modelId, undefined, onProgress, signal)
  }

  async installModel(
    modelId: string,
    sourceFile: string | undefined,
    onProgress?: (progress: DownloadProgress) => void,
    signal?: AbortSignal,
  ) {
    const model = releaseFor(modelId)
    if (this.disposed) throw new Error('Recognition is closed.')
    if (this.transfers.has(modelId)) throw new Error('That voice model is already being updated.')
    const cancel = new AbortController()
    this.transfers.set(modelId, cancel)
    try {
      await install(
        this.root,
        model,
        onProgress,
        signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal,
        sourceFile,
      )
    } finally {
      this.transfers.delete(modelId)
    }
  }

  async remove(modelId: string) {
    const model = releaseFor(modelId)
    if (this.disposed) throw new Error('Recognition is closed.')
    if (this.transfers.has(modelId)) throw new Error('Cancel the download before removing this model.')
    if (this.modelId === modelId && this.current) throw new Error('This voice model is in use.')
    this.transfers.set(modelId, new AbortController())
    try {
      if (this.modelId === modelId) this.unload()
      await rm(join(this.root, model.filename), { force: true, maxRetries: 3, retryDelay: 100 })
    } finally {
      this.transfers.delete(modelId)
    }
  }

  start(
    options: RecognitionOptions,
    onPreview: (preview: Preview) => void,
    onError: (error: Error) => void,
  ): RecognitionSession {
    if (this.disposed) throw new Error('Recognition is closed.')
    const model = releaseFor(options.modelId)
    if (typeof options.id !== 'string' || !options.id.trim())
      throw new Error('An utterance ID is required.')
    if (this.transfers.has(model.id)) throw new Error('Wait for the voice model to finish updating.')
    if (options.translateToEnglish && !model.translate)
      throw new Error('Select a voice model that supports English translation.')
    const language = options.language?.toLowerCase().split(/[-_]/)[0] || 'auto'
    if (language !== 'auto' && !model.languages.includes(language)) {
      throw new Error(`${model.name} does not support the selected language.`)
    }

    this.current?.cancel()
    const session = new Session(
      this.forModel(model.id),
      { ...options, language },
      onPreview,
      onError,
      (keepWarm) => {
        if (this.current !== session) return
        this.current = undefined
        if (!keepWarm) {
          this.unload()
          return
        }
        this.scheduleUnload()
      },
    )
    this.current = session
    session.begin(this.root)
    return session
  }

  private forModel(modelId: string) {
    clearTimeout(this.unloadTimer)
    if (this.modelId !== modelId) this.unload()
    if (this.worker) return this.worker
    const worker: WorkerPort =
      this.alternate?.modelId === modelId ? this.alternate.spawn() : spawnWorker()
    this.worker = worker
    this.modelId = modelId
    const unavailable = () => {
      if (this.worker !== worker) return
      if (this.current)
        this.current.fail(new Error('The local recognizer stopped unexpectedly. Please try again.'))
      else this.unload()
    }
    worker.once('exit', unavailable)
    worker.on('error', unavailable)
    worker.on('message', (message: Reply | Ready) => {
      if (this.worker !== worker) return
      if (message.kind === 'prepared') {
        this.finishPreparation?.(message.ok)
        this.finishPreparation = undefined
        if (!message.ok) this.releaseIdle()
      } else this.current?.reply(message)
    })
    return worker
  }

  /** Loads weights without taking the microphone or creating an utterance. */
  prepare(modelId: string): Promise<boolean> {
    if (this.disposed || this.current || this.transfers.has(modelId)) return Promise.resolve(false)
    releaseFor(modelId)
    const worker = this.forModel(modelId)
    this.scheduleUnload()
    if (this.preparation) return this.preparation
    this.preparation = new Promise((resolve) => {
      this.finishPreparation = resolve
    })
    const result = this.preparation
    worker.send({ kind: 'prepare', modelId, root: this.root }, (error) => {
      if (error && worker === this.worker) {
        this.finishPreparation?.(false)
        this.releaseIdle()
      }
    })
    return result
  }

  private scheduleUnload() {
    clearTimeout(this.unloadTimer)
    this.unloadTimer = setTimeout(() => this.releaseIdle(), this.idleMs)
    this.unloadTimer.unref()
  }

  releaseIdle() {
    if (!this.current) this.unload()
  }

  private unload() {
    clearTimeout(this.unloadTimer)
    this.finishPreparation?.(false)
    this.finishPreparation = undefined
    this.preparation = undefined
    const worker = this.worker
    this.worker = undefined
    this.modelId = undefined
    worker?.kill('SIGKILL')
  }

  dispose() {
    this.disposed = true
    for (const transfer of this.transfers.values()) transfer.abort()
    this.current?.cancel()
    this.unload()
  }
}
