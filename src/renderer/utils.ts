import type { Entry } from '../shared/api.js'

export function errorText(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError')
      return 'Allow microphone access in system settings, then try again.'
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError')
      return 'Microphone not found. Choose an available input in Sound settings.'
    if (error.name === 'NotReadableError')
      return 'This microphone is busy or unavailable. Check your input device.'
  }
  const msg = error instanceof Error ? error.message : String(error)
  return msg.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^Error:\s*/, '')
}

export function duration(seconds: number) {
  const count = Math.max(0, Math.floor(seconds))
  const pad = (n: number) => String(n).padStart(2, '0')
  const min = Math.floor(count / 60)
  return (min >= 60 ? Math.floor(min / 60) + ':' + pad(min % 60) : String(min)) + ':' + pad(count % 60)
}

export function day(timestamp: number) {
  const date = new Date(timestamp)
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  if (date.toDateString() === today.toDateString()) return 'Today'
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return date.toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  })
}

export function when(timestamp: number) {
  const elapsed = Math.max(0, Date.now() - timestamp)
  if (elapsed < 60000) return 'Just now'
  if (elapsed < 3600000) return Math.floor(elapsed / 60000) + ' min ago'
  if (elapsed < 86400000 && day(timestamp) === 'Today') return Math.floor(elapsed / 3600000) + ' hr ago'
  return new Date(timestamp).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

export function countWords(text: string) {
  if (!/[\p{L}\p{N}]/u.test(text)) return 0
  if (/[\p{sc=Han}\p{sc=Thai}\p{sc=Hiragana}]/u.test(text)) {
    let count = 0
    for (const part of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text))
      if (part.isWordLike) count++
    return count
  }
  return text.trim().split(/\s+/).length
}

export function statistics(entries: Entry[]) {
  let words = 0,
    seconds = 0
  for (const e of entries)
    if (e.kind === 'dictation') {
      words += countWords(e.text)
      seconds += e.duration
    }
  return { words, seconds, wpm: seconds ? Math.round((words * 60) / seconds) : 0 }
}

export function groupByDay(entries: Entry[]) {
  return Array.from(Map.groupBy(entries, (e) => day(e.created)))
}

export const fileSize = (bytes: number) => Math.round(bytes / 1e6) + ' MB'

export function keyName(event: KeyboardEvent) {
  const parts: string[] = []
  if (event.ctrlKey) parts.push('Control')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')
  if (event.metaKey) parts.push('Command')
  const key = event.code.replace(/^Key|^Digit/, '')
  if (key !== 'Space' && !/^(?:[0-9A-Z]|F(?:[1-9]|1\d|20))$/.test(key)) return ''
  return parts.length || key.startsWith('F') ? [...parts, key].join('+') : ''
}

export function saveFile(data: BlobPart, type: string, name: string) {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const link = document.createElement('a')
  link.download = name.replace(/[\\/:*?"<>|]+/g, '-')
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
