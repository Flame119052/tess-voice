import type { DesktopTarget } from '../desktop/index.js'
import type { API, Completed, EntryKind, Live, Start, SystemInfo } from '../shared/api.js'
import type { Preview } from '../recognition/index.js'
import { activeMode, type Preferences } from '../shared/preferences.js'
import { chime, decodeFile, level, openMicrophone, type Microphone } from './audio.js'
import { bindDraft, type DraftTarget } from './editor.js'
import { errorText } from './utils.js'

type CaptureRequest = {
  kind?: EntryKind
  file?: File
  target?: DesktopTarget | null
  viaShortcut?: boolean
  title?: string
}
type Dependencies = {
  info: () => SystemInfo
  changed: (live: Live | null) => void
  modelRequired: (id: string) => void
  completed: (result: Completed, review: boolean) => void
  failed: (message: string, retry: () => void) => void
  open?: typeof openMicrophone
  bind?: typeof bindDraft
  meetingNotes?: () => string
}

interface Recording {
  id: string
  state: Live
  settings: Preferences
  source: Start
  controller: AbortController
  mic?: Microphone
  draft: DraftTarget | null
  viaShortcut: boolean
  show: Preferences['overlay']
  shortcutAt: number
  revision: number
  samples: number
  lastMeter: number
  file?: File
  closing?: Promise<void>
}

export class Capture {
  private active?: Recording
  constructor(
    private api: API,
    private deps: Dependencies,
  ) {}
  get live() {
    return this.active?.state ?? null
  }

  private update(rec: Recording, change: Partial<Live>) {
    if (this.active !== rec) return
    rec.state = { ...rec.state, ...change }
    this.deps.changed(rec.state)
    this.api.overlay(rec.state, rec.show)
  }

  private close(rec: Recording) {
    if (this.active !== rec) return
    this.active = undefined
    rec.mic?.discard()
    rec.controller.abort()
    rec.draft?.release()
    this.api.overlay(null, 'none')
    this.deps.changed(null)
  }

  cancel() {
    const rec = this.active
    if (!rec) return
    this.close(rec)
    this.api.cancel(rec.id)
    if (rec.source.target) this.api.release(rec.source.target.token)
  }

  private fail(rec: Recording, error: unknown) {
    if (this.active !== rec) return
    const { file, source } = rec
    this.cancel()
    this.deps.failed(
      errorText(error),
      () => void this.start({ kind: source.kind, file, title: source.title }),
    )
  }

  failure(id: string, message: string) {
    if (this.active?.id === id) this.fail(this.active, message)
  }

  preview(preview: Preview) {
    const rec = this.active
    if (
      !rec ||
      rec.state.phase === 'cleaning' ||
      preview.id !== rec.id ||
      preview.revision <= rec.revision
    )
      return
    rec.revision = preview.revision
    // Both live views only show the last few lines. Keep long meetings out of
    // repeated meter messages. The complete transcript comes from finish().
    this.update(rec, {
      committed: preview.committed.slice(-1200),
      tentative: preview.tentative.slice(-1200),
    })
  }

  cleaning(id: string, draft?: string) {
    if (this.active?.id === id)
      this.update(this.active, {
        phase: 'cleaning',
        ...(draft ? { committed: draft.slice(-1200), tentative: '' } : {}),
      })
  }

  skip() {
    if (this.active?.state.phase === 'cleaning') this.api.skip(this.active.id)
  }

  display(show: Preferences['overlay']) {
    if (!this.active) return
    this.active.show = show
    this.update(this.active, {})
  }

  shortcutDown(target: DesktopTarget | null) {
    const rec = this.active
    if (rec) {
      if (target && target.token !== rec.source.target?.token) this.api.release(target.token)
      if (!rec.source.imported && (!rec.viaShortcut || rec.settings.trigger !== 'hold')) void this.stop()
      return
    }
    void this.start({ target, viaShortcut: true })
  }

  shortcutUp() {
    const rec = this.active
    if (!rec?.viaShortcut || rec.settings.trigger === 'toggle') return
    if (rec.settings.trigger === 'auto' && performance.now() - rec.shortcutAt < 300) return
    void this.stop()
  }

  async start(request: CaptureRequest = {}) {
    const { file, target, viaShortcut = false, title = '', kind = file ? 'file' : 'dictation' } = request
    if (this.active) {
      if (target) this.api.release(target.token)
      return
    }
    const { models, preferences: settings } = this.deps.info()
    const mode = activeMode(settings, target?.app)
    const modelId = mode.modelId || settings.modelId
    const model = models.find((m) => m.id === modelId)
    if (!model?.installed) {
      if (target) this.api.release(target.token)
      this.deps.modelRequired(modelId)
      return
    }
    const id = crypto.randomUUID()
    const source: Start = {
      id,
      modeId: mode.id,
      target: target ?? null,
      kind,
      imported: !!file,
      title: title || file?.name || '',
    }
    const rec: Recording = {
      id,
      source,
      settings,
      viaShortcut,
      file,
      samples: 0,
      lastMeter: 0,
      revision: -1,
      shortcutAt: performance.now(),
      show: file ? 'none' : settings.overlay,
      controller: new AbortController(),
      draft: !target && kind === 'dictation' ? (this.deps.bind || bindDraft)() : null,
      state: {
        id,
        imported: !!file,
        phase: file ? 'importing' : 'preparing',
        kind,
        mode: mode.name,
        model: model.name,
        formatter: mode.cleanup ? mode.languageModel : '',
        elapsed: 0,
        level: 0,
        paused: false,
        committed: '',
        tentative: '',
        progress: 0,
      },
    }
    this.active = rec
    this.update(rec, {})
    try {
      await this.api.begin(source)
      if (this.active !== rec) return
      if (file) await this.importAudio(rec, file)
      else await this.open(rec)
    } catch (error) {
      this.fail(rec, error)
    }
  }

  private async open(rec: Recording) {
    if (rec.settings.soundEffects) chime(true)
    const mic = await (this.deps.open || openMicrophone)(
      rec.settings,
      rec.controller.signal,
      (pcm) => {
        if (this.active !== rec) return
        const remaining = 16000 * 3600 - rec.samples
        if (remaining <= 0) return
        const chunk = pcm.subarray(0, remaining)
        rec.samples += chunk.length
        this.api.feed(rec.id, chunk)
        const now = performance.now()
        if (now - rec.lastMeter >= 80) {
          rec.lastMeter = now
          this.update(rec, { elapsed: rec.samples / 16000, level: level(chunk) })
        }
        if (rec.samples >= 16000 * 3600) void this.stop()
      },
      (message) => this.fail(rec, message),
    )
    if (this.active !== rec) {
      mic.discard()
      return
    }
    rec.mic = mic
    this.update(rec, { phase: 'recording', paused: false })
  }

  async pause() {
    const rec = this.active
    if (!rec || rec.state.phase !== 'recording') return
    try {
      if (!rec.state.paused) {
        rec.closing = rec.mic?.stop()
        rec.mic = undefined
        this.update(rec, { paused: true, level: 0 })
      } else {
        this.update(rec, { phase: 'preparing' })
        await rec.closing
        if (this.active === rec) await this.open(rec)
      }
    } catch (error) {
      this.fail(rec, error)
    }
  }

  private async importAudio(rec: Recording, file: File) {
    const pcm = await decodeFile(file, rec.controller.signal)
    const window = 16000 * 4
    for (let i = 0; i < pcm.length; i += window) {
      if (this.active !== rec) return
      await this.api.importChunk(rec.id, pcm.slice(i, i + window))
      this.update(rec, { progress: Math.min(1, (i + window) / pcm.length), elapsed: pcm.length / 16000 })
    }
    if (this.active === rec) await this.finalize(rec)
  }

  async stop() {
    const rec = this.active
    if (!rec || rec.file || rec.state.phase === 'transcribing' || rec.state.phase === 'cleaning') return
    if (rec.state.phase === 'preparing') {
      this.cancel()
      return
    }
    await this.finalize(rec)
  }

  private async finalize(rec: Recording) {
    try {
      const closed = rec.mic?.stop() || rec.closing
      this.update(rec, { phase: 'transcribing', level: 0, paused: false })
      if (!rec.file && rec.settings.soundEffects) chime(false)
      await closed
      if (this.active !== rec) return
      const notes = rec.source.kind === 'meeting' && !rec.file ? this.deps.meetingNotes?.() : undefined
      const result = { ...(await this.api.finish(rec.id, notes)) }
      if (this.active !== rec) return
      const now = this.deps.info().preferences
      const enabled = (p: Preferences) =>
        p.autoPaste && p.modes.some((m) => m.id === rec.source.modeId && m.autoPaste)
      if (rec.draft && !result.warning && enabled(rec.settings) && enabled(now)) {
        result.inserted = rec.draft.insert(result.entry.text)
        if (!result.inserted)
          result.warning = 'Your draft or selection changed. The original text was left alone.'
      }
      this.close(rec)
      this.deps.completed(
        result,
        !!result.warning || (!result.inserted && (rec.viaShortcut || !!rec.draft)),
      )
    } catch (error) {
      this.fail(rec, error)
    }
  }
}
