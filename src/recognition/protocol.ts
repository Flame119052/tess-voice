import type { Preview, RecognitionOptions, Transcript } from './index.js'

export const RATE = 16_000
// Sample positions for an immediate voice, a short lead-in, a noisy lead-in
// and the next word. These are cheap opportunities, not mandatory decodes.
export const OPENING_CHECKS = [240, 430, 560, 800].map((ms) => (RATE * ms) / 1000)

export type Request =
  | { kind: 'prepare'; modelId: string; root: string }
  | { kind: 'begin'; options: RecognitionOptions; root: string }
  | { kind: 'audio'; id: string; pcm: Float32Array; final: boolean; skipPreview?: boolean }

export type Reply =
  | { kind: 'ack'; id: string; preview?: Preview }
  | { kind: 'final'; id: string; result: Transcript }
  | { kind: 'error'; id: string; message: string }

export type Ready = { kind: 'prepared'; ok: boolean }
