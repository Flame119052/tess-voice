import type { Mode } from '../shared/preferences.js'

// Model input contract from superwhisper/s1-mini-GGUF, revision 34add00.
// The template and the blank thinking block are part of its training format.
const system =
  'You are a text normalizer for speech-to-text transcripts. The input begins with a control line specifying the styling, structure, and context settings; clean the transcript to match those settings and output only the cleaned text.'

export function s1Prefix(style: Mode['style']) {
  const tone = style === 'message' ? 'semi-casual' : style === 'email' ? 'formal' : 'semi-formal'
  const structure = style === 'list' || style === 'note' ? 'lists' : 'prose'
  const context = style === 'email' ? 'email' : 'general'
  return (
    '<|im_start|>system\n' +
    system +
    '<|im_end|>\n<|im_start|>user\n' +
    '[Styling: ' +
    tone +
    '] [Structure: ' +
    structure +
    '] [Context: ' +
    context +
    ']\n'
  )
}

export const s1Suffix = '<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n'

// Keep each generation within a bounded context on small-memory machines.
// Do not split technical identifiers or Unicode code points to make a chunk fit.
export function* passages(text: string, fits: (part: string) => boolean): Generator<string> {
  if (fits(text)) {
    yield text
    return
  }
  const target = Math.floor(text.length / 2)
  let at = -1
  for (const boundary of [/(?<=[.!?])\s+|\n+/gu, /\s+/gu]) {
    for (const match of text.matchAll(boundary)) {
      if (match.index < 1 || match.index + match[0].length === text.length) continue
      if (at < 0 || Math.abs(target - match.index) < Math.abs(target - at)) at = match.index
    }
    if (at >= text.length / 4 && at <= (text.length * 3) / 4) break
  }
  if (at < 0) throw new Error('The transcript contains a term too long to format safely.')
  yield* passages(text.slice(0, at), fits)
  yield* passages(text.slice(at).trimStart(), fits)
}

export interface TokenizedPassage<TToken = number> {
  text: string
  tokens: TToken[]
}

// Tokenize each accepted passage at most once instead of once inside `fits` and again before inference.
export function tokenizedPassages<TToken = number>(
  text: string,
  tokenize: (part: string) => TToken[],
  maxChars: number,
  maxTokens: number,
): TokenizedPassage<TToken>[] {
  const accepted: TokenizedPassage<TToken>[] = []
  const cache = new Map<string, TToken[]>()
  for (const part of passages(text, (chunk) => {
    if (chunk.length > maxChars) return false
    const tokens = tokenize(chunk)
    if (tokens.length <= maxTokens) {
      cache.set(chunk, tokens)
      return true
    }
    return false
  })) {
    const tokens = cache.get(part) ?? tokenize(part)
    cache.delete(part)
    accepted.push({ text: part, tokens })
  }
  return accepted
}
