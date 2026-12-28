import type { VocabularyEntry } from '../formatting/index.js'

export type Word = { spoken: string; replacement: string }
export function rowsFor(vocabulary: VocabularyEntry[]): Word[] {
  return vocabulary.flatMap((entry) =>
    entry.aliases.length
      ? entry.aliases.map((alias) => ({ spoken: alias, replacement: entry.term }))
      : [{ spoken: entry.term, replacement: '' }],
  )
}

export function dictionary(rows: Word[]) {
  const values = new Map<string, VocabularyEntry>()
  const existing = new Set<string>()
  for (const row of rows) {
    const spoken = row.spoken.trim()
    const term = row.replacement.trim() || spoken
    if (!spoken) continue
    if (term.length > 120 || spoken.length > 120)
      throw new Error('Use up to 120 characters per word or replacement.')
    const key = spoken.toLowerCase()
    if (existing.has(key)) continue
    existing.add(key)
    // A standalone spelling and an alias that expands to it are independently editable.
    const group = (row.replacement.trim() ? 'alias:' : 'word:') + term
    const entry = values.get(group) || { term, aliases: [] as string[] }
    if (row.replacement.trim()) entry.aliases.push(spoken)
    values.set(group, entry)
    if (entry.aliases.length > 100 || values.size > 5000)
      throw new Error('Use up to 5,000 terms and 100 aliases per term.')
  }
  return [...values.values()]
}

export function readWords(file: string) {
  const rows: Word[] = []
  for (const line of file.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const parts: string[] = []
    let field = '',
      quoted = false
    for (let i = 0; i < line.length; i++) {
      const c = line[i]
      if (c === '"' && quoted && line[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') quoted = !quoted
      else if (!quoted && (c === ',' || c === '\t')) {
        parts.push(field.trim())
        field = ''
      } else field += c
    }
    if (quoted || parts.length > 1)
      throw new Error('Use one word per line, or two CSV columns for spoken and replacement text.')
    parts.push(field.trim())
    const [spoken, replacement = ''] = parts
    if (
      !spoken ||
      (!rows.length &&
        /^(spoken|word|phrase)$/i.test(spoken) &&
        /^replace(ment| with)$/i.test(replacement))
    )
      continue
    rows.push({ spoken, replacement })
  }
  if (!rows.length) throw new Error('No words were found in this file.')
  return rows
}

export function writeWords(rows: Word[]) {
  const field = (s: string) => '"' + s.replaceAll('"', '""') + '"'
  return [
    'Spoken,Replacement',
    ...rows.map((w) => [field(w.spoken), field(w.replacement)].join(',')),
  ].join('\r\n')
}
