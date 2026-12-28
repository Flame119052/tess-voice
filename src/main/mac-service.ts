// Private newline-delimited IPC with the native AppKit host only. No listener,
// agent account, network service, microphone, window or editor in this process.
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { rm, mkdir, mkdtemp, rename } from 'node:fs/promises'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { Library } from './library.js'
import { PersonalVoice } from './personal.js'
import { Dictation } from './dictation.js'
import { LocalRecognition } from '../recognition/index.js'
import { COHERE_NANO_ID, releaseFor } from '../recognition/models.js'
import { NeuralSpeech } from '../recognition/neural.js'
import { NativeNano } from '../recognition/nano.js'
import { LocalNormalizer } from './s1.js'
import { NativeS1 } from './s1-native.js'
import { installed, install } from '../recognition/store.js'
import { S1_ID, S1_MODEL } from '../shared/normalizer.js'
import { activeMode, preferencesSchema } from '../shared/preferences.js'
import { parseShortcut, shortcutKeyNames } from '../desktop/shortcut.js'
import { listLanguageModels } from './language.js'
import type { Start } from '../shared/api.js'

if (!process.argv[2]) throw Error('A private profile directory is required.')
const profile = resolve(process.argv[2])
const models =
  process.argv[3] && profile.split('/').at(-1)?.startsWith('tess-test-')
    ? resolve(process.argv[3])
    : join(profile, 'models')
const library = new Library(profile, 'darwin')
const personal = new PersonalVoice(library)
const neuralDir = join(models, 'cohere-ane-q8')
const neuralBinary = join(process.execPath, '..', 'tess-ane')
const neuralSupported =
  process.platform === 'darwin' && process.arch === 'arm64' && existsSync(neuralBinary)
const neuralInstalled = () => neuralSupported && existsSync(join(neuralDir, 'verified-v3-v5'))
const neural = () => neuralInstalled() && library.preferences.accelerator !== 'metal'
const nativeNano = join(process.execPath, '..', 'tess-nano')
const nanoBackends = resolve(
  process.execPath,
  '../../Resources/node_modules/@transcribe-cpp/darwin-arm64-metal',
)
const speech = new LocalRecognition(models)
function acceleration() {
  if (neural()) {
    speech.setAlternate({
      modelId: COHERE_NANO_ID,
      spawn: () => new NeuralSpeech(neuralBinary, neuralDir),
    })
  } else if (
    process.platform === 'darwin' &&
    process.env.TESS_NANO_NATIVE !== '0' &&
    existsSync(nativeNano)
  ) {
    speech.setAlternate({
      modelId: COHERE_NANO_ID,
      usesGGUF: true,
      spawn: () =>
        new NativeNano(nativeNano, nanoBackends, models, process.env.TESS_RECOGNITION_BACKEND),
    })
  } else speech.setAlternate()
}
acceleration()
async function installNeural(signal: AbortSignal, progress: (p: object) => void) {
  if (!neuralSupported) throw Error('This Mac build does not include Core ML.')
  if (neuralInstalled()) return
  if (existsSync(neuralDir))
    throw Error('An existing Core ML folder is incomplete. Check your model directory.')
  await mkdir(models, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(models, '.install-ane-'))
  try {
    const script = fileURLToPath(new URL('../../../scripts/ane-model.mjs', import.meta.url))
    await new Promise<void>((resolve, reject) => {
      const child = fork(script, [stage, '--activate'], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        execArgv: [],
      })
      const stop = () => {
        child.kill('SIGTERM')
      }
      signal.addEventListener('abort', stop, { once: true })
      if (signal.aborted) stop()
      child.on('message', (p: { received: number }) =>
        progress({ id: 'cohere-ane-q8', received: p.received, total: 585271929 }),
      )
      child.once('error', reject)
      child.once('exit', (code) => {
        signal.removeEventListener('abort', stop)
        if (signal.aborted) reject(Error('Download cancelled.'))
        else if (code !== 0)
          reject(Error('The Core ML download or file verification failed. Try again.'))
        else resolve()
      })
    })
    signal.throwIfAborted()
    await rename(stage, neuralDir)
    if (!speechApp.active) acceleration()
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
const nativeS1 = join(process.execPath, '..', 'tess-s1')
const nativeBackends = resolve(
  process.execPath,
  '../../Resources/node_modules/@node-llama-cpp/mac-arm64-metal/bins/mac-arm64-metal',
)
const normalizer = new LocalNormalizer(
  models,
  process.platform === 'darwin' && process.env.TESS_S1_NATIVE !== '0' && existsSync(nativeS1)
    ? () =>
        new NativeS1(
          nativeS1,
          nativeBackends,
          process.env.TESS_S1_GPU === 'cpu' ? 'cpu' : 'metal',
          process.env.TESS_S1_CONTEXT_SIZE === '512' ? 512 : 256,
        )
    : undefined,
)
let constrained = false
function standby() {
  const quick = library.preferences.keepReady && !constrained
  speech.idleMs = normalizer.idleMs = quick ? 6_000 : 1
  if (!quick) {
    speech.releaseIdle()
    normalizer.releaseMemoryPressure()
  }
}
standby()
const send = (obj: object) => process.stdout.write(JSON.stringify(obj) + '\n')
const event = (event: object) => send({ event })
const transfers = new Map<string, AbortController>()
const speechApp = new Dictation(
  speech,
  library,
  {
    // The host alone owns the AX reservation and performs the last focus check.
    // This port only returns text, never an editor operation.
    setActive: () => {},
    release: () => {},
    insert: async () => false,
  },
  event,
  normalizer,
  personal,
  () => !constrained && library.preferences.keepReady,
)
let nextInsert: { token: string; id: string; modeId: string; allowed: boolean } | undefined
const string = z.string().max(4096).parse
const uuid = z.uuid().parse
const settings = async () => {
  const [inventory, s1Installed, metalInstalled] = await Promise.all([
    speech.list(),
    installed(models, S1_MODEL),
    installed(models, releaseFor(COHERE_NANO_ID)),
  ])
  const p = library.preferences
  const coreML = neuralInstalled()
  const accelerated = coreML && p.accelerator !== 'metal'
  return {
    preferences: p,
    shortcut: parseShortcut(p.shortcut),
    shortcutKeyNames,
    models: inventory,
    s1Installed,
    personal: personal.state(),
    neuralInstalled: coreML,
    neuralSupported,
    accelerated,
    metalInstalled,
    engine: accelerated ? 'Core ML · CPU + Neural Engine' : 'Metal',
  }
}

function begin(input: Record<string, unknown>) {
  const p = library.preferences
  const mode = activeMode(p, string(input.app ?? ''))
  const source: Start = {
    id: uuid(input.id),
    modeId: mode.id,
    target: null,
    destinationName: string(input.app ?? ''),
    kind: z.enum(['dictation', 'meeting', 'file']).parse(input.kind),
    title: z
      .string()
      .max(512)
      .parse(input.title ?? ''),
    imported: input.imported === true,
    training: input.training === true,
  }
  const token = string(input.token ?? '')
  speechApp.begin(source)
  nextInsert = {
    token,
    id: source.id,
    modeId: mode.id,
    allowed:
      !!token &&
      source.kind === 'dictation' &&
      !source.training &&
      !source.imported &&
      mode.autoPaste &&
      p.autoPaste,
  }
  const selected = releaseFor(mode.modelId || p.modelId)
  return {
    autoPaste: p.autoPaste && mode.autoPaste,
    mode: mode.name,
    model: selected.name,
    language: mode.language,
    cleanup: mode.cleanup && mode.languageModel === S1_ID,
  }
}
async function finish(id: string, notes: string, title: string) {
  const slot = nextInsert
  const result = await speechApp.finish(id, notes)
  if (result.entry.kind === 'meeting' && result.entry.title !== title && !result.warning) {
    result.entry = library.edit(id, { title })
  }
  const p = library.preferences
  // Drawings are attachments owned by the host. This one-use authorization
  // applies only to the final plain text for the reserved editor.
  const canInsert =
    nextInsert === slot &&
    slot?.id === id &&
    result.entry.id === id &&
    result.entry.kind === 'dictation' &&
    !!result.entry.text.trim() &&
    slot.allowed &&
    !result.warning &&
    p.autoPaste &&
    p.modes.some((m) => m.id === slot.modeId && m.autoPaste)
  if (nextInsert === slot) nextInsert = undefined
  return { ...result, token: canInsert ? slot?.token : null }
}

const shortcuts = (p: typeof library.preferences) => {
  if (p.shortcut && !parseShortcut(p.shortcut)) throw Error('Unsupported shortcut.')
  return p
}
async function call(op: string, p: Record<string, unknown>) {
  switch (op) {
    case 'init':
      return settings()
    case 'shortcut': {
      const parsed = parseShortcut(string(p.value))
      if (!parsed) throw Error('Try a different shortcut.')
      return parsed
    }
    case 'save': {
      const current = library.preferences
      const next = shortcuts(
        preferencesSchema.parse({ ...current, ...z.record(z.string(), z.unknown()).parse(p.patch) }),
      )
      if (
        speechApp.active &&
        (current.modelId !== next.modelId ||
          current.modeId !== next.modeId ||
          current.accelerator !== next.accelerator)
      )
        throw Error('Finish recording before switching models.')
      if (next.accelerator === 'neural' && !neuralInstalled())
        throw Error('Install Core ML in Models first.')
      if (
        next.accelerator === 'metal' &&
        next.modelId === COHERE_NANO_ID &&
        !(await installed(models, releaseFor(COHERE_NANO_ID)))
      )
        throw Error('Install the Metal version of Cohere first.')
      if (next.modelId !== current.modelId) speech.releaseIdle()
      library.save(next)
      if (next.accelerator !== current.accelerator) acceleration()
      standby()
      return settings()
    }
    case 'memory':
      constrained = p.pressure === true
      standby()
      return
    case 'releaseIdle':
      speech.releaseIdle()
      normalizer.releaseIdle()
      return
    case 'begin':
      return begin(p)
    case 'feed':
    case 'importChunk': {
      // Only a UUID validated by begin can be active. A late packet never
      // gets decoded, and the hot path needs no per-frame schema allocation.
      if (typeof p.id !== 'string' || p.id !== speechApp.active || typeof p.pcm !== 'string') return
      if (p.pcm.length > 860000) throw Error('Oversized audio frame.')
      const b = Buffer.from(p.pcm, 'base64')
      if (b.length % 4) throw Error('Invalid audio frame.')
      const pcm = new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4)
      return speechApp.feed(p.id, pcm, op === 'importChunk')
    }
    case 'finish':
      return finish(
        uuid(p.id),
        z
          .string()
          .max(500000)
          .parse(p.notes ?? ''),
        z
          .string()
          .max(512)
          .parse(p.title ?? ''),
      )
    case 'cancel': {
      const id = uuid(p.id)
      if (nextInsert?.id === p.id) nextInsert = undefined
      speechApp.cancel(id)
      personal.cancelPending(id)
      if (!speechApp.active) normalizer.releaseIdle()
      return
    }
    case 'skip':
      speechApp.skip(uuid(p.id))
      return
    case 'list':
      return library.summaries(
        80,
        z
          .int()
          .min(0)
          .parse(p.offset ?? 0),
        p.meetings === true,
        string(p.query ?? ''),
      )
    case 'entry':
      return { entry: library.get(uuid(p.id)), drawings: library.drawings(uuid(p.id)) }
    case 'words':
      return library.details(uuid(p.id)).words ?? []
    case 'edit':
      return library.edit(uuid(p.id), p.change)
    case 'reprocess':
      return speechApp.reprocess(uuid(p.id), string(p.mode))
    case 'delete':
      library.delete(z.array(z.uuid()).parse(p.ids))
      return
    case 'audioBlock':
      return library.audioBlock(uuid(p.id), z.int().min(0).parse(p.slot))
    case 'deleteAudio':
      library.deleteAudio()
      return
    case 'removeDrawings':
      library.deleteDrawings(uuid(p.id))
      return
    case 'saveDrawings':
      return library.saveDrawings(
        uuid(p.id),
        z
          .array(z.object({ offsetMs: z.int().min(0), jpeg: z.string().max(2000000) }))
          .max(8)
          .parse(p.drawings),
      )
    case 'personal':
      return personal.state()
    case 'discardClip':
      return personal.discard(uuid(p.id))
    case 'checkVoice':
      return personal.check(uuid(p.id))
    case 'forgetVoice':
      return personal.forgetVoice()
    case 'approve':
      return personal.approve(
        uuid(p.id),
        string(p.reviewed),
        string(p.corrected ?? ''),
        p.approved === true,
      )
    case 'train':
      return personal.train()
    case 'teach':
      return personal.teach(string(p.before), string(p.after), p.approved === true)
    case 'unteach':
      return personal.unteach(uuid(p.id), p.approved === true)
    case 'clearTraining':
      return personal.clear()
    case 'forget':
      return personal.reset()
    case 'exportTraining':
      return personal.exportClips(string(p.directory), p.approved === true)
    case 'languages':
      return listLanguageModels()
    case 'download': {
      const id = string(p.id)
      if (transfers.has(id)) throw Error('Already installing this model.')
      const controller = new AbortController()
      transfers.set(id, controller)
      const progress = (progress: object) => event({ type: 'progress', progress })
      try {
        const file = p.file ? string(p.file) : undefined
        if (id === S1_ID) await install(models, S1_MODEL, progress, controller.signal, file)
        else if (id === 'cohere-ane-q8') await installNeural(controller.signal, progress)
        else await speech.installModel(id, file, progress, controller.signal)
        return settings()
      } finally {
        transfers.delete(id)
      }
    }
    case 'stopDownload':
      transfers.get(string(p.id))?.abort()
      return
    case 'removeNeural': {
      if (speechApp.active || transfers.size) throw Error('Finish recording and model downloads first.')
      if (!neuralInstalled()) throw Error('Core ML is not installed.')
      if (
        !(await installed(models, releaseFor(COHERE_NANO_ID))) &&
        library.preferences.modelId === COHERE_NANO_ID
      )
        throw Error('Restore the standard version of Cohere before removing Core ML.')
      speech.releaseIdle()
      await rm(neuralDir, { recursive: true })
      library.save({ ...library.preferences, accelerator: 'auto' })
      acceleration()
      return settings()
    }
    case 'removeModel': {
      const prefs = library.preferences
      const id = string(p.id)
      if (
        speechApp.active ||
        prefs.modelId === id ||
        prefs.modes.some((m) => m.modelId === id || m.languageModel === id) ||
        transfers.has(id)
      )
        throw Error('Select another model for all modes before removing this one.')
      if (id === S1_ID) {
        normalizer.releaseIdle()
        await (await import('node:fs/promises')).rm(join(models, S1_MODEL.filename), { force: true })
      } else await speech.remove(id)
      return settings()
    }
    default:
      throw Error('Unknown local command.')
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', (line) => {
  let request
  try {
    request = JSON.parse(line)
  } catch {
    return
  }
  const { requestId, op, body } = request
  const payload = body ?? {}
  void call(op, payload).then(
    (result) => {
      if (requestId != null) send({ requestId, result: result ?? null })
    },
    (err) => {
      const error = err instanceof Error ? err.message : 'Local operation failed.'
      if (requestId != null) send({ requestId, error })
      else if (op === 'feed') {
        speechApp.cancel(payload.id)
        event({ type: 'failure', id: payload.id, error })
      }
    },
  )
})
let closed = false
function close() {
  if (closed) return
  closed = true
  for (const controller of transfers.values()) controller.abort()
  speechApp.cancel()
  personal.clear()
  speech.dispose()
  normalizer.dispose()
  library.close()
  process.exit(0)
}
input.once('close', close)
process.once('SIGTERM', close)
process.stdout.on('error', close)
