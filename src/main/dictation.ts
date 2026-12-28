import { z } from 'zod'
import type { MacDesktop } from '../desktop/index.js'
import type { LocalRecognition, RecognitionSession, ModelInfo } from '../recognition/index.js'
import { COHERE_NANO_ID, MODELS } from '../recognition/models.js'
import type { AppEvent, Completed, Entry, Start } from '../shared/api.js'
import type { Mode, Preferences } from '../shared/preferences.js'
import { WaveRecording } from './audio.js'
import { localFormat, finishFormat, useS1 } from './language.js'
import { formatterName, S1_ID, S1_NAME } from '../shared/normalizer.js'
import type { EnglishNormalizer } from './s1.js'
import type { Library } from './library.js'
import type { PersonalVoice } from './personal.js'
import { PauseCleanup } from './pause-cleanup.js'

const schema = z.object({
  id: z.uuid(),
  kind: z.enum(['dictation', 'meeting', 'file']),
  modeId: z.string().max(64),
  target: z.object({ token: z.string().min(1).max(128), app: z.string().max(512) }).nullable(),
  title: z.string().max(512),
  imported: z.boolean(),
  training: z.boolean().optional(),
  destinationName: z.string().max(512).optional(),
})

type Operation = {
  source: Start
  prefs: Preferences
  mode: Mode
  model: ModelInfo
  session: RecognitionSession
  samples: number
  created: number
  audio?: WaveRecording
  voice?: Float32Array
  cleanup: AbortController
  early?: PauseCleanup
  finishing: boolean
  skipped: boolean
}
type Editor = Pick<MacDesktop, 'setActive' | 'insert' | 'release'>
type LibraryPort = Pick<Library, 'preferences' | 'add' | 'get' | 'reprocess'> &
  Partial<Pick<Library, 'captureAudio'>>
type Speech = Pick<LocalRecognition, 'start'> & Partial<Pick<LocalRecognition, 'releaseIdle'>>

// Keep a long meeting's current paragraph visible without transferring and
// laying out the entire transcript on every revision. Never split a surrogate.
function previewTail(value: string) {
  if (value.length <= 2400) return value
  let start = value.length - 2400
  const first = value.charCodeAt(start)
  if (first >= 0xdc00 && first <= 0xdfff) start++
  return value.slice(start)
}

export class Dictation {
  private current?: Operation

  constructor(
    private recognition: Speech,
    private library: LibraryPort,
    private desktop: Editor,
    private notify: (event: AppEvent) => void,
    private normalizer?: EnglishNormalizer,
    private personal?: PersonalVoice,
    private mayPrepare: () => boolean = () => true,
    private responsive = process.platform === 'darwin',
  ) {}

  get active() {
    return this.current?.source.id
  }

  begin(input: Start) {
    const source = schema.parse(input)
    if (this.current) throw new Error('Another recording is still active.')
    if (source.training && (!this.personal || source.imported || source.kind !== 'dictation'))
      throw new Error('Voice training requires a new dictation sample.')
    if (source.imported || source.kind !== 'dictation' || source.training) source.target = null
    const prefs = this.library.preferences
    const mode = prefs.modes.find((m) => m.id === source.modeId)
    if (!mode) throw new Error('Choose a dictation mode.')
    const model = MODELS.find((m) => m.id === (mode.modelId || prefs.modelId))
    if (!model) throw new Error('Choose a voice model.')
    const session = this.recognition.start(
      {
        id: source.id,
        modelId: model.id,
        language: model.languages.includes(mode.language) ? mode.language : 'auto',
        translateToEnglish: mode.translate && model.translate,
        realtime: !source.imported && !source.training && prefs.realtime,
        fastPreview: this.responsive && source.kind === 'dictation',
        singleThread: prefs.lowCPU,
        vocabulary: prefs.vocabulary.slice(0, 100).map((v) => v.term),
      },
      (preview) => {
        const op = this.current
        if (op?.source.id === preview.id && prefs.realtime && !source.training && !source.imported) {
          this.notify({
            type: 'preview',
            preview: {
              ...preview,
              committed: previewTail(preview.committed),
              tentative: previewTail(preview.tentative),
            },
          })
          op.early?.preview(preview, op.session.processedSamples ?? 0)
        }
      },
      (error) => this.fail(source.id, error),
    )
    this.current = {
      session,
      prefs,
      source,
      mode,
      model,
      created: Date.now(),
      samples: 0,
      finishing: false,
      cleanup: new AbortController(),
      skipped: false,
      audio:
        !source.training && prefs.keepAudio && prefs.retention !== 'session'
          ? (this.library.captureAudio?.(source.id) ?? new WaveRecording())
          : undefined,
      voice:
        source.training ||
        (source.kind === 'dictation' && mode.cleanup && this.personal?.applies(model.id))
          ? new Float32Array(20 * 16000)
          : undefined,
    }
    // Prefetch only for a short live dictation. A meeting, import or practice
    // clip shouldn't carry the formatter while it waits for a final transcript.
    if (source.training || source.kind !== 'dictation' || source.imported || !this.mayPrepare()) {
      this.normalizer?.releaseMemoryPressure?.()
    } else if (mode.cleanup && useS1(mode, mode.language) && prefs.keepReady) {
      void this.prepareCleanup(this.current).catch(() => {})
    }
    this.desktop.setActive(true)
  }

  private mayWarm(op: Operation, withPreview = false) {
    if (this.current !== op || op.skipped || !this.mayPrepare()) return false
    const active = this.library.preferences
    const mode = active.modes.find((m) => m.id === op.mode.id)
    return (
      active.keepReady &&
      (!withPreview || active.realtime) &&
      !!mode?.cleanup &&
      useS1(mode, mode.language)
    )
  }

  private async prepareCleanup(op: Operation) {
    // Avoid two simultaneous model opens. A short dictation can end before
    // Nano is ready. In that case S1 can load during final recognition.
    const { session, mode, prefs, model, source } = op
    if (
      this.responsive &&
      prefs.realtime &&
      model.id === COHERE_NANO_ID &&
      mode.language === 'en' &&
      !op.voice &&
      this.normalizer?.prepare
    ) {
      op.early = new PauseCleanup(
        () => this.mayWarm(op, true),
        (raw, signal) => finishFormat(source.id, raw, mode, prefs, 'en', signal, this.normalizer),
      )
    }
    // Nano has finished reading its weights. Its helper can now initialize
    // while the service verifies S1. Keep the two native opens sequential.
    if (
      this.responsive &&
      session.verified &&
      this.normalizer?.preverify &&
      (await session.verified) &&
      this.mayWarm(op)
    )
      this.normalizer.preverify(op.cleanup.signal)
    if (session.ready && !(await session.ready)) return
    if ((!this.responsive && op.finishing) || !this.mayWarm(op)) return
    if (await this.normalizer?.prepare?.(20_000)) op.early?.ready()
  }

  private fail(id: string, error: unknown) {
    if (this.active !== id) return
    this.cancel(id)
    this.notify({
      type: 'failure',
      id,
      error: error instanceof Error ? error.message : 'Transcription failed.',
    })
  }

  feed(id: string, pcm: Float32Array, imported = false) {
    const op = this.current
    if (!op || op.source.id !== id || op.finishing || op.source.imported !== imported) return
    try {
      if (
        !(pcm instanceof Float32Array) ||
        pcm.length > (imported ? 160000 : 16000) ||
        op.samples + pcm.length > 3600 * 16000
      ) {
        throw new Error('Use audio up to one hour long.')
      }
      if (op.voice && op.samples + pcm.length > op.voice.length) {
        op.voice.fill(0)
        op.voice = undefined
        if (op.source.training) throw new Error('Use a practice clip of 20 seconds or less.')
      }
      op.voice?.set(pcm, op.samples)
      op.session.feed(pcm)
      op.samples += pcm.length
      op.early?.feed(pcm, op.samples)
      op.audio?.append(pcm)
      if (imported) return op.session.drain()
    } catch (error) {
      this.fail(id, error)
    }
  }

  cancel(id?: string) {
    const op = this.current
    if (!op || (id && id !== op.source.id)) return
    this.clear(op)
    op.cleanup.abort()
    this.normalizer?.cancelPreparation?.()
    op.session.cancel()
  }

  private clear(op: Operation) {
    if (this.current !== op) return
    this.current = undefined
    op.early?.cancel()
    op.voice?.fill(0)
    op.audio?.discard()
    if (op.source.target) this.desktop.release(op.source.target.token)
    this.desktop.setActive(false)
  }

  skip(id: string) {
    if (this.current?.source.id !== id) return
    this.current.skipped = true
    this.current.early?.cancel()
    this.current.cleanup.abort()
    this.normalizer?.cancelPreparation?.()
  }

  private check(op: Operation) {
    if (this.current !== op) throw new Error('Recording cancelled.')
  }

  async finish(id: string, meetingNotes?: string): Promise<Completed> {
    const op = this.current
    if (!op || op.source.id !== id || op.finishing) throw new Error('Recording is no longer active.')
    op.finishing = true
    const { mode, source, prefs } = op
    const released = performance.now()
    try {
      // Private notes go straight to the library. Neither model receives them.
      const notes =
        source.kind === 'meeting'
          ? z
              .string()
              .max(500_000)
              .parse(meetingNotes ?? '')
          : ''
      if (!op.samples) throw new Error('No audio captured. Hold the shortcut while you speak.')
      op.early?.release()
      const result = await op.session.finish()
      this.check(op)
      // The final belongs to this utterance. Under pressure, drop its now-idle
      // recognizer before starting the formatter, without changing either model.
      if (!this.mayPrepare() || source.kind !== 'dictation' || source.imported)
        this.recognition.releaseIdle?.()
      if (result.id !== id) throw new Error('Unexpected transcript. Please record again.')
      if (!result.text.trim())
        throw new Error('No speech detected. Check your microphone and try again.')
      const recognized = performance.now()
      const language =
        mode.translate && op.model.translate
          ? 'en'
          : result.language || (op.model.languages.length === 1 ? op.model.languages[0] : mode.language)
      let text: string
      let formatter: string | undefined
      let warning: string | undefined
      const currentMode = this.library.preferences.modes.find((m) => m.id === mode.id)
      const adapted =
        !source.training && !op.skipped && op.voice && this.personal && currentMode?.cleanup
          ? this.personal.adapt(result, op.voice.subarray(0, op.samples), op.model.id, op.cleanup.signal)
          : result.text
      if (source.training) {
        this.personal!.stage(result, op.voice!.subarray(0, op.samples), op.model.id, language)
        text = result.text
      } else if (
        mode.cleanup &&
        mode.languageModel &&
        (mode.languageModel !== S1_ID || useS1(mode, language)) &&
        !op.skipped &&
        currentMode?.cleanup &&
        currentMode.languageModel === mode.languageModel
      ) {
        try {
          const prepared = op.early?.resultFor(adapted)
          if (typeof prepared !== 'string') {
            this.notify({
              type: 'cleaning',
              id,
              ...(prefs.realtime && !source.imported ? { draft: previewTail(result.text) } : {}),
            })
          }
          const early = prepared instanceof Promise ? await prepared : prepared
          this.check(op)
          text = op.skipped
            ? result.text
            : (early ??
              (await finishFormat(
                id,
                adapted,
                mode,
                prefs,
                language,
                op.cleanup.signal,
                this.normalizer,
              )))
          formatter = formatterName(mode.languageModel)
          if (mode.languageModel === S1_ID && this.personal) {
            if (!this.personal.keepsLearnedNames(result.text, adapted, text)) {
              text = adapted
              formatter = undefined
              warning = 'Cleanup changed a learned name. Review the corrected transcript before copying.'
            }
            text = this.personal.finish(text)
          }
        } catch {
          this.check(op)
          const provider = mode.languageModel === S1_ID ? S1_NAME : 'Ollama'
          if (!op.skipped) warning = provider + ' couldn’t finish. Review the original transcript.'
          text = result.text
        }
      } else {
        op.early?.cancel()
        text = localFormat(adapted, mode, prefs, language)
      }
      this.check(op)
      if (op.skipped) {
        text = result.text
        formatter = undefined
      }
      if (!text.trim()) text = result.text
      const item: Entry = {
        id,
        kind: source.kind,
        created: op.created,
        duration: op.samples / 16000,
        app: source.target?.app || source.destinationName || '',
        title: source.title,
        raw: result.text,
        text,
        notes,
        mode: mode.name,
        model: op.model.name,
        formatter,
        language,
        audio: false,
        voiceMs: Math.round(recognized - released),
        cleanupMs: Math.round(performance.now() - recognized),
      }
      if (source.training) return { entry: item, inserted: false }
      let inserted = false
      if (
        source.target &&
        prefs.autoPaste &&
        mode.autoPaste &&
        !warning &&
        this.library.preferences.autoPaste &&
        this.library.preferences.modes.some((m) => m.id === mode.id && m.autoPaste)
      ) {
        inserted = await this.desktop.insert(source.target.token, text).catch(() => false)
        this.check(op)
        if (!inserted) warning = 'Couldn’t confirm insertion. Check the original editor before copying.'
      }
      let entry = item
      try {
        entry = this.library.add(item, result, op.audio?.finish())
      } catch {
        warning = inserted
          ? 'Text inserted. Couldn’t save this transcript in History.'
          : 'Couldn’t save this transcript. Copy it before closing.'
      }
      return { entry, inserted, warning }
    } catch (error) {
      if (this.current === op) this.cancel(id)
      throw error
    } finally {
      this.clear(op)
    }
  }

  async reprocess(id: string, modeId: string) {
    const prefs = this.library.preferences
    const mode = prefs.modes.find((m) => m.id === modeId)
    if (!mode) throw new Error('Choose a mode.')
    const before = this.library.get(id)
    const start = performance.now()
    let text = await finishFormat(
      id,
      before.raw,
      mode,
      prefs,
      before.language,
      AbortSignal.timeout(90_000),
      this.normalizer,
    )
    const formatted =
      mode.cleanup &&
      mode.languageModel &&
      (mode.languageModel !== S1_ID || useS1(mode, before.language))
    if (formatted && mode.languageModel === S1_ID && this.personal) text = this.personal.finish(text)
    if (this.library.get(id).text !== before.text)
      throw new Error('The transcript was edited. Please try again.')
    return this.library.reprocess(
      id,
      text || before.raw,
      mode.name,
      Math.round(performance.now() - start),
      formatted ? formatterName(mode.languageModel) : undefined,
    )
  }
}
