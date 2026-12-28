export interface DraftTarget {
  insert(text: string): boolean
  release(): void
}

/** A local draft is eligible only while the original selection, value and focus stay untouched. */
export function bindDraft(): DraftTarget | null {
  const field = document.activeElement
  if (
    !(field instanceof HTMLTextAreaElement) ||
    !field.hasAttribute('data-dictation-target') ||
    !document.hasFocus()
  )
    return null
  const value = field.value
  const start = field.selectionStart
  const end = field.selectionEnd
  const events = new AbortController()
  const invalidate = () => events.abort()
  const valid = () =>
    !events.signal.aborted &&
    field.isConnected &&
    document.activeElement === field &&
    document.hasFocus() &&
    field.value === value &&
    field.selectionStart === start &&
    field.selectionEnd === end
  const check = () => {
    if (!valid()) invalidate()
  }
  window.addEventListener('blur', invalidate, { signal: events.signal })
  field.addEventListener('blur', invalidate, { signal: events.signal })
  field.addEventListener('input', invalidate, { signal: events.signal })
  field.addEventListener('selectionchange', check, { signal: events.signal })
  return {
    release: invalidate,
    insert(text) {
      if (!valid()) return false
      invalidate()
      // Chromium records a single edit in its native undo stack.
      return document.execCommand('insertText', false, text)
    },
  }
}
