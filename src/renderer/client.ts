import { useSyncExternalStore } from 'react'
import type { Action, API, AppEvent, Completed, Entry, Live, SystemInfo } from '../shared/api.js'
import type { DownloadProgress } from '../recognition/index.js'
import type { Preferences } from '../shared/preferences.js'
import { activeMode } from '../shared/preferences.js'
import { S1_ID, S1_MODEL } from '../shared/normalizer.js'
import { Capture } from './capture.js'
import { errorText, keyName } from './utils.js'

export type Screen = 'home' | 'dictate' | 'meetings' | 'vocabulary'
export type SettingsTab = 'Appearance' | 'Sound' | 'Shortcuts' | 'Application' | 'Models' | 'Text input'
export type Dialog =
  | 'settings'
  | 'help'
  | 'whats-new'
  | 'stats'
  | 'review'
  | 'draft'
  | 'modes'
  | 'meeting'
  | 'error'
  | 'microphone'
  | 'confirm'
  | null

type View = SystemInfo & {
  screen: Screen
  settings: SettingsTab
  dialog: Dialog
  previous: Dialog
  confirmation?: { title: string; message: string; label: string; action: () => void; danger: boolean }
  error?: { message: string; retry?: () => void }
  toast: string
  entries: Entry[]
  selected?: string
  review?: Completed
  downloads: Record<string, DownloadProgress>
  devices: MediaDeviceInfo[]
  selectedModel?: string
  searching: boolean
}
export class Client {
  readonly capture: Capture
  state: View
  fileInput?: HTMLInputElement
  private listeners = new Set<() => void>()
  private toastTimer?: ReturnType<typeof setTimeout>
  private recordingKey?: string
  private liveListeners = new Set<() => void>()
  private pendingSave: Promise<unknown> = Promise.resolve()
  private pausedShortcut = false
  private pendingImportMeeting = false
  meetingNotes = ''
  live: Live | null = null

  constructor(
    readonly api: API,
    system: SystemInfo,
    entries: Entry[],
  ) {
    this.state = {
      ...system,
      screen: 'home',
      settings: 'Appearance',
      dialog: null,
      previous: null,
      toast: '',
      entries,
      downloads: {},
      devices: [],
      searching: false,
    }
    this.capture = new Capture(api, {
      info: () => this.state,
      meetingNotes: () => this.meetingNotes,
      changed: (live) => {
        const update =
          !!live !== !!this.live ||
          live?.phase !== this.live?.phase ||
          live?.paused !== this.live?.paused
        this.live = live
        if (update) this.patch({})
        this.liveListeners.forEach((fn) => fn())
      },
      modelRequired: (id) => {
        this.api.window('show')
        this.settings('Models', id)
        this.toast('Download a voice model to start dictating.')
      },
      completed: (review, needsReview) => {
        const { entry } = review
        if (entry.kind === 'meeting' && this.meetingNotes === entry.notes) this.meetingNotes = ''
        this.patch({ entries: [entry, ...this.state.entries], selected: entry.id })
        if (needsReview) {
          this.api.window('show')
          if (this.state.dialog === 'draft') this.patch({ previous: 'draft' })
          else this.patch({ previous: null })
          this.patch({ dialog: 'review', review })
        } else if (!review.inserted) {
          this.api.window('show')
          this.patch({ dialog: null, screen: entry.kind === 'meeting' ? 'meetings' : 'home' })
        } else this.toast('Inserted')
      },
      failed: (message, retry) => {
        this.api.window('show')
        this.error(message, retry)
      },
    })
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  subscribeLive = (fn: () => void) => {
    this.liveListeners.add(fn)
    return () => {
      this.liveListeners.delete(fn)
    }
  }
  patch(change: Partial<View>) {
    this.state = { ...this.state, ...change }
    this.listeners.forEach((fn) => fn())
  }
  open(dialog: Dialog) {
    this.patch({ dialog, previous: null, selectedModel: undefined, error: undefined })
  }
  dismiss() {
    const { dialog, previous } = this.state
    if (dialog === 'review' || dialog === 'error' || dialog === 'confirm') {
      this.patch({
        dialog: previous,
        previous: null,
        review: undefined,
        error: undefined,
        confirmation: undefined,
      })
    } else this.open(null)
  }
  settings(tab: SettingsTab = 'Appearance', selectedModel?: string) {
    this.patch({ dialog: 'settings', settings: tab, selectedModel, previous: null })
  }
  screen(screen: Screen) {
    this.patch({ screen, dialog: null, selected: undefined, searching: false })
  }
  confirm(title: string, message: string, label: string, action: () => void, danger = true) {
    this.patch({
      dialog: 'confirm',
      previous: this.state.dialog,
      confirmation: { title, message, label, action, danger },
    })
  }
  error(message: unknown, retry?: () => void) {
    this.patch({
      dialog: 'error',
      previous: this.state.dialog === 'error' ? this.state.previous : this.state.dialog,
      error: { message: errorText(message), retry },
    })
  }
  toast(toast: string) {
    clearTimeout(this.toastTimer)
    this.patch({ toast })
    this.toastTimer = setTimeout(() => this.patch({ toast: '' }), 2600)
  }
  async copy(text: string) {
    try {
      await this.api.copy(text)
      this.toast('Copied to clipboard')
      return true
    } catch (error) {
      this.error(error)
      return false
    }
  }
  get activeModel() {
    const p = this.state.preferences
    return this.state.models.find((m) => m.id === (activeMode(p).modelId || p.modelId))!
  }

  update(patch: Partial<Preferences>) {
    const previous = this.state.preferences
    const next = { ...previous, ...patch }
    if (next.retention === 'session') next.keepAudio = false
    this.patch({ preferences: next })
    this.pendingSave = this.pendingSave.then(async () => {
      try {
        const saved = await this.api.save(next)
        if (this.state.preferences === next) this.patch({ preferences: saved })
        if (previous.retention !== saved.retention) await this.refresh()
      } catch (error) {
        if (this.state.preferences === next) this.patch({ preferences: previous })
        this.error(error)
      }
    })
    return this.pendingSave
  }
  setMode(modeId: string) {
    void this.update({ modeId })
  }
  async download(id: string, use = false, fromFile = false) {
    if (this.state.downloads[id]) return false
    const model = id === S1_ID ? S1_MODEL : this.state.models.find((m) => m.id === id)!
    this.patch({ downloads: { ...this.state.downloads, [id]: { id, received: 0, total: model.size } } })
    try {
      if (fromFile) {
        if (!(await this.api.importModel(id))) return false
      } else await this.api.download(id)
      if (id === S1_ID) this.patch({ s1Installed: true })
      else {
        this.patch({ models: await this.api.models() })
        if (use) this.useModel(id)
      }
      this.toast(model.name + ' is ready')
      return true
    } catch (error) {
      if (!/abort|cancel/i.test(errorText(error)))
        this.error(
          (fromFile ? 'Import failed. ' : 'Download failed. ') + errorText(error),
          () => void this.download(id, use, fromFile),
        )
      return false
    } finally {
      const downloads = { ...this.state.downloads }
      delete downloads[id]
      this.patch({ downloads })
    }
  }
  useModel(id: string) {
    const p = this.state.preferences
    const model = this.state.models.find((m) => m.id === id)!
    const modes = p.modes.map((m) => {
      if (m.id !== p.modeId && m.modelId) return m
      return {
        ...m,
        modelId: '',
        language: model.languages.includes(m.language) ? m.language : 'auto',
        translate: m.translate && model.translate,
      }
    })
    void this.update({ modelId: id, modes })
  }
  async removeModel(id: string) {
    try {
      await this.api.removeModel(id)
      if (id === S1_ID) {
        this.patch({ s1Installed: false })
        this.toast('Language model removed')
        return
      }
      this.patch({ models: await this.api.models() })
      this.toast('Voice model removed')
    } catch (error) {
      this.error(error)
    }
  }

  async devices() {
    try {
      const all = await navigator.mediaDevices.enumerateDevices()
      this.patch({
        devices: all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications'),
      })
    } catch {
      this.patch({ devices: [] })
    }
  }
  async refresh() {
    this.patch({ entries: await this.api.history() })
  }
  async remove(ids: string[]) {
    try {
      await this.api.delete(ids)
      if (ids.includes(this.state.selected || '')) this.patch({ selected: undefined })
      await this.refresh()
    } catch (error) {
      this.error(error)
    }
  }
  async edit(id: string, change: Partial<Pick<Entry, 'title' | 'text' | 'notes'>>) {
    try {
      const next = await this.api.edit(id, change)
      this.replace(next)
      return true
    } catch (error) {
      this.error(error)
      return false
    }
  }
  replace(entry: Entry) {
    this.patch({ entries: this.state.entries.map((item) => (item.id === entry.id ? entry : item)) })
  }
  chooseFile(meeting = false) {
    if (this.live) return
    this.pendingImportMeeting = meeting
    this.fileInput?.click()
  }
  import(file: File, meeting = this.pendingImportMeeting) {
    this.pendingImportMeeting = false
    this.screen(meeting ? 'meetings' : 'home')
    void this.capture.start({ file, kind: meeting ? 'meeting' : 'file' })
  }
  async access(prompt = false) {
    try {
      this.patch({ desktop: await this.api.access(prompt) })
    } catch (error) {
      this.error(error)
    }
  }
  suspendShortcut(suspend: boolean) {
    this.pausedShortcut = suspend
    void this.api.suspendShortcut(suspend).catch((error) => this.error(error))
  }

  action(action: Action) {
    switch (action) {
      case 'stop':
        void this.capture.stop()
        break
      case 'cancel':
        this.capture.cancel()
        break
      case 'toggle-pause':
        void this.capture.pause()
        break
      case 'skip':
        this.capture.skip()
        break
      case 'hide':
        this.capture.display('none')
        break
      case 'expand':
        this.capture.display('classic')
        break
      case 'mini':
        this.capture.display('mini')
        break
      case 'settings':
        this.settings()
        break
      case 'record':
        if (this.live) void this.capture.stop()
        else void this.capture.start()
        break
      case 'start-meeting':
        this.screen('meetings')
        this.open('meeting')
        break
      case 'scratchpad':
        this.open('draft')
        break
      case 'modes':
        this.open('modes')
        break
      case 'import':
        this.chooseFile()
        break
      default:
        this.screen(action)
    }
  }

  private event = (e: AppEvent) => {
    switch (e.type) {
      case 'down':
        if (!this.pausedShortcut) this.capture.shortcutDown(e.target)
        break
      case 'up':
        this.capture.shortcutUp()
        break
      case 'escape':
        this.capture.cancel()
        break
      case 'interrupted':
        if (this.live)
          this.capture.failure(
            this.live.id,
            'Recording interrupted. Check your shortcut and microphone.',
          )
        break
      case 'action':
        this.action(e.action)
        break
      case 'failure':
        this.capture.failure(e.id, e.error)
        break
      case 'preview':
        this.capture.preview(e.preview)
        break
      case 'cleaning':
        this.capture.cleaning(e.id, e.draft)
        break
      case 'desktop':
        this.patch({ desktop: e.desktop })
        break
      case 'progress':
        this.patch({ downloads: { ...this.state.downloads, [e.progress.id]: e.progress } })
        break
      case 'preferences':
        this.patch({ preferences: e.preferences })
        break
    }
  }

  private keyDown = (e: KeyboardEvent) => {
    if (this.pausedShortcut || e.isComposing) return
    const { preferences: p, desktop } = this.state
    if (e.key === 'Escape') {
      if (this.live) {
        e.preventDefault()
        e.stopImmediatePropagation()
        this.capture.cancel()
      } else if (this.state.dialog) {
        e.preventDefault()
        this.dismiss()
      } else if (this.state.searching) this.patch({ searching: false })
      else if (this.state.selected) this.patch({ selected: undefined })
      return
    }
    if (!desktop.shortcut && p.shortcut && keyName(e) === p.shortcut) {
      e.preventDefault()
      if (!e.repeat && !this.recordingKey) {
        this.recordingKey = e.code
        this.capture.shortcutDown(null)
      }
      return
    }
    if (e.altKey && e.shiftKey && e.code === 'KeyK') {
      e.preventDefault()
      this.open('modes')
      return
    }
    if (!e.metaKey && !e.ctrlKey) return
    const key = e.key.toLowerCase()
    if (key === ',') {
      e.preventDefault()
      this.settings()
    }
    if (key === 'o' && this.state.platform !== 'darwin') {
      e.preventDefault()
      this.chooseFile()
    }
    if (key === 'n' && this.state.platform !== 'darwin') {
      e.preventDefault()
      this.open('draft')
    }
    if (key === 'f' && !this.state.dialog) {
      e.preventDefault()
      if (this.state.screen === 'dictate') this.open('modes')
      else this.patch({ searching: true })
    }
  }
  private keyUp = (e: KeyboardEvent) => {
    if (this.recordingKey === e.code) {
      this.recordingKey = undefined
      this.capture.shortcutUp()
    }
  }
  start() {
    this.api.onEvent(this.event)
    void this.devices()
    window.addEventListener('keydown', this.keyDown, true)
    window.addEventListener('keyup', this.keyUp, true)
    window.addEventListener('blur', () => {
      if (this.recordingKey) {
        this.recordingKey = undefined
        this.capture.shortcutUp()
      }
    })
    window.addEventListener('beforeunload', () => this.capture.cancel())
    window.addEventListener('focus', () => {
      if (
        this.state.platform === 'darwin' &&
        !this.state.desktop.shortcut &&
        !this.live &&
        !this.pausedShortcut
      )
        void this.access(false)
      void this.devices()
    })
    navigator.mediaDevices?.addEventListener('devicechange', () => void this.devices())
  }
}

export let client: Client
export async function connect() {
  const api = window.whisper
  const [system, entries] = await Promise.all([api.init(), api.history()])
  client = new Client(api, system, entries)
  client.start()
}

export const useView = () => useSyncExternalStore(client.subscribe, () => client.state)
export const useLive = () => useSyncExternalStore(client.subscribeLive, () => client.live)
