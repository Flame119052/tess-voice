import type { API, RecorderAPI } from '../shared/api.js'

declare global {
  interface Window {
    whisper: API
    recorder: RecorderAPI
  }
}
