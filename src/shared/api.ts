import type { DesktopEvent, DesktopStatus, DesktopTarget } from '../desktop/index.js'
import type { DownloadProgress, ModelStatus, Preview, Transcript } from '../recognition/index.js'
import type { Preferences } from './preferences.js'

export type EntryKind = 'dictation' | 'meeting' | 'file'
export type Entry = {
  id: string
  kind: EntryKind
  created: number
  duration: number
  app: string
  title: string
  raw: string
  text: string
  formatter?: string
  notes: string
  mode: string
  model: string
  language: string
  audio: boolean
  voiceMs: number
  cleanupMs: number
}
export type Start = {
  id: string
  training?: boolean
  destinationName?: string
  kind: EntryKind
  modeId: string
  target: DesktopTarget | null
  title: string
  imported: boolean
}
export type Completed = {
  entry: Entry
  inserted: boolean
  warning?: string
}
export type SystemInfo = {
  platform: string
  version: string
  desktop: DesktopStatus
  preferences: Preferences
  models: ModelStatus[]
  s1Installed?: boolean
}
export type Live = {
  id: string
  imported: boolean
  phase: 'preparing' | 'recording' | 'transcribing' | 'cleaning' | 'importing'
  kind: EntryKind
  mode: string
  model: string
  committed: string
  formatter: string
  tentative: string
  elapsed: number
  level: number
  progress: number
  paused: boolean
}
export type Action =
  | 'stop'
  | 'cancel'
  | 'toggle-pause'
  | 'skip'
  | 'hide'
  | 'expand'
  | 'mini'
  | 'home'
  | 'meetings'
  | 'settings'
  | 'import'
  | 'dictate'
  | 'start-meeting'
  | 'record'
  | 'modes'
  | 'vocabulary'
  | 'scratchpad'
export type AppEvent =
  | DesktopEvent
  | { type: 'preview'; preview: Preview }
  | { type: 'failure'; id: string; error: string }
  | { type: 'cleaning'; id: string; draft?: string }
  | { type: 'progress'; progress: DownloadProgress }
  | { type: 'action'; action: Action }
  | { type: 'preferences'; preferences: Preferences }
  | { type: 'desktop'; desktop: DesktopStatus }

export interface RecorderAPI {
  mac: boolean
  action(action: Action): void
  onLive(fn: (live: Live | null, mini: boolean, shortcut: string) => void): () => void
}
export interface API extends RecorderAPI {
  init(): Promise<SystemInfo>
  save(preferences: Preferences): Promise<Preferences>
  models(): Promise<ModelStatus[]>
  download(id: string): Promise<void>
  importModel(id: string): Promise<boolean>
  stopDownload(id: string): void
  removeModel(id: string): Promise<void>
  access(prompt: boolean): Promise<DesktopStatus>
  suspendShortcut(suspend: boolean): Promise<void>
  begin(input: Start): Promise<void>
  feed(id: string, pcm: Float32Array): void
  importChunk(id: string, pcm: Float32Array): Promise<void>
  finish(id: string, notes?: string): Promise<Completed>
  skip(id: string): void
  cancel(id: string): void
  release(token: string): void
  overlay(live: Live | null, display: 'classic' | 'mini' | 'none'): void
  history(): Promise<Entry[]>
  delete(ids: string[]): Promise<void>
  edit(id: string, change: Partial<Pick<Entry, 'title' | 'text' | 'notes'>>): Promise<Entry>
  reprocess(id: string, mode: string): Promise<Entry>
  audio(id: string): Promise<Uint8Array>
  details(id: string): Promise<Transcript>
  deleteAudio(): Promise<void>
  listLanguageModels(): Promise<string[]>
  window(command: 'show' | 'hide' | 'minimize' | 'zoom' | 'quit'): void
  copy(text: string): Promise<void>
  onEvent(fn: (event: AppEvent) => void): () => void
}
