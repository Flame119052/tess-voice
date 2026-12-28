/** Local speech recognition. All audio input is 16 kHz mono float PCM. */
export { LocalRecognition } from './local.js'
export { MODELS, DEFAULT_MODEL_ID } from './models.js'

export interface ModelInfo {
  id: string
  name: string
  description: string
  size: number
  languages: readonly string[]
  streaming: boolean
  translate: boolean
}

export interface ModelStatus extends ModelInfo {
  installed: boolean
}

export interface DownloadProgress {
  id: string
  received: number
  total: number
}

export interface RecognitionOptions {
  id: string
  modelId: string
  /** ISO language code, defaults to auto. */
  language?: string
  translateToEnglish?: boolean
  vocabulary?: readonly string[]
  /** Disable speculative decoding while importing a recording. */
  realtime?: boolean
  /** Request early, cost-limited updates for interactive dictation. */
  fastPreview?: boolean
  /** Restrict this session to a single native inference thread. */
  singleThread?: boolean
}

export interface Preview {
  id: string
  revision: number
  committed: string
  tentative: string
}

export interface TranscriptItem {
  text: string
  startMs?: number
  endMs?: number
  confidence?: number
  alternatives?: string[]
}

export interface Transcript {
  id: string
  text: string
  language?: string
  segments?: TranscriptItem[]
  words?: TranscriptItem[]
  tokens?: TranscriptItem[]
}

export interface RecognitionSession {
  readonly id: string
  /** Acknowledged audio cursor, in samples. This is not a word timestamp. */
  readonly processedSamples?: number
  /** Optional cold-start milestone. Weights verified, native model still opening. */
  readonly verified?: Promise<boolean>
  /** Resolves on the first worker acknowledgement. False if loading was cancelled or failed. */
  readonly ready?: Promise<boolean>
  feed(pcm: Float32Array): void
  /** For file import. Wait until less than two seconds of audio remains queued. */
  drain(): Promise<void>
  finish(): Promise<Transcript>
  cancel(): void
}
