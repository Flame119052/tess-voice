import type { Transcript } from '../recognition/index.js'

export interface Word {
  key: string
  value: string
  start: number
  end: number
}

export function words(text: string): Word[] {
  const result: Word[] = []
  for (const match of text.matchAll(/\S+/gu)) {
    const value = match[0].replace(/^[\[({"“‘«¿¡]+/u, '').replace(/[\])}.,!?;:"”’»…]+$/u, '')
    if (!value) continue
    const start = match.index + match[0].indexOf(value)
    result.push({ key: value.normalize('NFC').toLowerCase(), value, start, end: start + value.length })
  }
  return result
}

export interface Edit {
  from: number
  to: number
  after: string
}

// Levenshtein alignment. Only contiguous, nonempty substitutions can become labels.
// Insertions and deletions still count in the error rate.
export function align(input: Word[], target: Word[]) {
  const rows = Array.from({ length: input.length + 1 }, () => new Uint16Array(target.length + 1))
  for (let i = 0; i <= input.length; i++) rows[i][0] = i
  for (let j = 0; j <= target.length; j++) rows[0][j] = j
  for (let i = 1; i <= input.length; i++) {
    for (let j = 1; j <= target.length; j++) {
      rows[i][j] =
        input[i - 1].key === target[j - 1].key
          ? rows[i - 1][j - 1]
          : 1 + Math.min(rows[i - 1][j], rows[i][j - 1], rows[i - 1][j - 1])
    }
  }

  const edits: Edit[] = []
  let i = input.length,
    j = target.length
  let end = i,
    targetEnd = j
  function flush() {
    if (i < end && j < targetEnd) {
      edits.push({
        from: i,
        to: end,
        after: target
          .slice(j, targetEnd)
          .map((w) => w.value)
          .join(' '),
      })
    }
  }
  while (i || j) {
    if (i && j && input[i - 1].key === target[j - 1].key) {
      flush()
      end = --i
      targetEnd = --j
    } else if (i && j && rows[i][j] === 1 + rows[i - 1][j - 1]) {
      i--
      j--
    } else if (i && rows[i][j] === 1 + rows[i - 1][j]) i--
    else j--
  }
  flush()
  return { errors: rows[input.length][target.length], edits }
}

export function identifiers(tokens: Word[]) {
  return tokens
    .filter(({ value }) => /\p{L}/u.test(value) && /[._/\d-]|\p{Ll}\p{Lu}/u.test(value))
    .map((word) => ({ ...word, key: word.value }))
}

interface Time {
  start: number
  end: number
  confidence?: number
}

/** Use the recognizer's timings only when every lexical word can be placed exactly. */
export function times(transcript: Transcript, input: Word[], samples: number): Time[] | undefined {
  const mapped: Time[] = []
  for (const item of transcript.words ?? []) {
    const lexical = words(item.text)
    if (!lexical.length) continue
    const { startMs, endMs, confidence } = item
    if (
      lexical.length !== 1 ||
      lexical[0].key !== input[mapped.length]?.key ||
      startMs === undefined ||
      endMs === undefined ||
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs)
    )
      return
    const start = Math.round(startMs * 16)
    const end = Math.round(endMs * 16)
    if (start < (mapped.at(-1)?.end ?? 0) || end <= start || end > samples) return
    mapped.push({ start, end, confidence })
  }
  return mapped.length && mapped.length === input.length ? mapped : undefined
}

export function confident(transcript: Transcript, span?: Time[]) {
  const start = span?.[0].start
  const end = span?.at(-1)?.end
  const wordScores = (span ?? transcript.words ?? []).map((word) => word.confidence)
  if (veto(wordScores)) return true
  const scores: (number | undefined)[] = []
  for (const token of transcript.tokens ?? []) {
    if (
      start !== undefined &&
      end !== undefined &&
      token.startMs !== undefined &&
      token.endMs !== undefined &&
      (token.endMs * 16 <= start || token.startMs * 16 >= end)
    )
      continue
    scores.push(token.confidence)
  }
  return veto(scores)
}

function veto(scores: (number | undefined)[]) {
  const supplied = scores.filter((value) => value !== undefined)
  return (
    supplied.some((v) => !Number.isFinite(v) || v < 0 || v > 1) ||
    (supplied.length > 0 && supplied.every((v) => v >= 0.95))
  )
}
