import type { VocabularyEntry } from './index.js';
import type { TokenVault } from './protect.js';

interface CompiledRule {
  readonly pattern: string;
  readonly parts: readonly string[];
  readonly term: string;
  readonly length: number;
}

const WORD_CHAR_RE = /[\p{L}\p{M}\p{N}_]/u;
const LETTER_RE = /[\p{L}\p{M}]/u;
const ALNUM_START_RE = /^[\p{L}\p{M}\p{N}]+/u;
const HORIZONTAL_SPACE_RE = /[ \t\u00A0]/;

function foldKey(value: string): string {
  return value.replaceAll('’', "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

function normalizeTerm(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function headKey(folded: string): string {
  const match = ALNUM_START_RE.exec(folded);
  if (match) return match[0];
  return folded[0] ?? '';
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD_CHAR_RE.test(ch);
}

function isLetter(ch: string | undefined): boolean {
  return ch !== undefined && LETTER_RE.test(ch);
}

function codePointBefore(text: string, index: number): string | undefined {
  if (index <= 0) return undefined;
  if (index >= 2) {
    const cp = text.codePointAt(index - 2);
    if (cp !== undefined && cp > 0xffff) {
      return String.fromCodePoint(cp);
    }
  }
  return text[index - 1];
}

function codePointAt(text: string, index: number): string | undefined {
  if (index < 0 || index >= text.length) return undefined;
  const cp = text.codePointAt(index);
  return cp === undefined ? undefined : String.fromCodePoint(cp);
}

/**
 * Checks whether `index` is a valid literal word/token start boundary.
 * Rejects positions inside words, paths, URLs, flags, identifiers, or contractions.
 */
function isLeftBoundary(text: string, index: number): boolean {
  if (index === 0) return true;
  const prev = codePointBefore(text, index);
  if (prev === undefined) return true;
  if (isWordChar(prev)) return false;
  if (
    prev === '-' ||
    prev === '/' ||
    prev === '\\' ||
    prev === '@' ||
    prev === '.' ||
    prev === '=' ||
    prev === '&' ||
    prev === '#' ||
    prev === '~'
  ) {
    return false;
  }
  if (prev === ':' || prev === '?' || prev === "'" || prev === '’') {
    const beforePrev = codePointBefore(text, index - prev.length);
    if (isWordChar(beforePrev)) return false;
  }
  return true;
}

/**
 * Checks whether `end` is a valid literal word/token end boundary.
 * Allows sentence-final periods/colons while rejecting extensions, paths, flags, and contractions.
 */
function isRightBoundary(text: string, end: number): boolean {
  if (end >= text.length) return true;
  const next = codePointAt(text, end);
  if (next === undefined) return true;
  if (isWordChar(next)) return false;
  if (next === '-' || next === '/' || next === '\\' || next === '@' || next === '=') {
    return false;
  }
  if (next === '.') {
    const afterNext = codePointAt(text, end + 1);
    if (isWordChar(afterNext)) return false;
  }
  if (next === ':') {
    const afterNext = codePointAt(text, end + 1);
    if (isWordChar(afterNext) || afterNext === '/') return false;
  }
  if (next === "'" || next === '’') {
    const afterNext = codePointAt(text, end + 1);
    if (isLetter(afterNext)) return false;
  }
  return true;
}

function matchPartsAt(text: string, start: number, parts: readonly string[]): number {
  let cursor = start;
  for (let p = 0; p < parts.length; p += 1) {
    const part = parts[p]!;
    if (p > 0) {
      const wsStart = cursor;
      while (cursor < text.length && HORIZONTAL_SPACE_RE.test(text[cursor]!)) {
        cursor += 1;
      }
      if (cursor === wsStart) return -1;
    }
    if (cursor + part.length > text.length) return -1;
    const slice = text.slice(cursor, cursor + part.length);
    if (slice.replaceAll('’', "'").toLowerCase() !== part) {
      return -1;
    }
    cursor += part.length;
  }
  return cursor;
}

function compileDictionary(
  vocabulary: readonly VocabularyEntry[],
  includeTerms: boolean,
): Map<string, CompiledRule[]> {
  // null indicates an ambiguous conflict where the same key maps to two distinct terms.
  const keyToTerm = new Map<string, string | null>();
  const register = (rawKey: string, term: string) => {
    const key = foldKey(rawKey);
    if (key.length === 0) return;
    const existing = keyToTerm.get(key);
    if (existing === undefined) {
      keyToTerm.set(key, term);
    } else if (existing !== term) {
      keyToTerm.set(key, null);
    }
  };

  for (const entry of vocabulary) {
    const term = normalizeTerm(entry.term);
    if (term.length === 0) continue;

    for (const rawAlias of entry.aliases) {
      const alias = normalizeTerm(rawAlias);
      if (alias.length === 0) continue;
      register(alias, term);
    }

    if (includeTerms) {
      // Avoid rewriting standalone single-letter words via bare term matching.
      const isSingleLetter = [...term].length === 1 && LETTER_RE.test(term);
      if (!isSingleLetter) {
        register(term, term);
      }
    }
  }

  const byHead = new Map<string, CompiledRule[]>();
  for (const [pattern, term] of keyToTerm.entries()) {
    if (term === null) continue;
    const head = headKey(pattern);
    if (head.length === 0) continue;
    const rule: CompiledRule = {
      pattern,
      parts: pattern.split(' '),
      term,
      length: pattern.length,
    };
    let bucket = byHead.get(head);
    if (!bucket) {
      bucket = [];
      byHead.set(head, bucket);
    }
    bucket.push(rule);
  }

  for (const bucket of byHead.values()) {
    bucket.sort((a, b) => b.length - a.length);
  }

  return byHead;
}

export interface DictionaryOptions {
  readonly includeTerms: boolean;
  readonly vault?: TokenVault;
}

/**
 * Applies literal word-boundary dictionary replacements.
 * - Never matches substrings inside words, paths, URLs, flags, or contractions.
 * - Skips ambiguous aliases that map to different terms.
 * - Skips inline backtick spans and already-protected vault placeholders.
 */
export function applyDictionary(
  text: string,
  vocabulary: readonly VocabularyEntry[],
  options: DictionaryOptions,
): string {
  if (text.length === 0 || vocabulary.length === 0) return text;
  const byHead = compileDictionary(vocabulary, options.includeTerms);
  if (byHead.size === 0) return text;

  const vault = options.vault;
  let out = '';
  let i = 0;

  while (i < text.length) {
    // Skip existing vault placeholders untouched.
    if (vault && text[i] === vault.open) {
      const closeIdx = text.indexOf(vault.close, i + 1);
      if (closeIdx !== -1) {
        out += text.slice(i, closeIdx + 1);
        i = closeIdx + 1;
        continue;
      }
    }

    // Skip raw inline backtick code spans when running without vault (cleanup: false).
    if (!vault && text[i] === '`') {
      const closeTick = text.indexOf('`', i + 1);
      if (closeTick !== -1 && !text.slice(i + 1, closeTick).includes('\n')) {
        out += text.slice(i, closeTick + 1);
        i = closeTick + 1;
        continue;
      }
    }

    if (isLeftBoundary(text, i)) {
      const rest = text.slice(i, i + 64).replaceAll('’', "'").toLowerCase();
      const head = headKey(rest);
      const bucket = head.length > 0 ? byHead.get(head) : undefined;
      if (bucket) {
        let matched = false;
        for (const rule of bucket) {
          const end = matchPartsAt(text, i, rule.parts);
          if (end !== -1 && isRightBoundary(text, end)) {
            out += vault ? vault.store(rule.term, 'vocab') : rule.term;
            i = end;
            matched = true;
            break;
          }
        }
        if (matched) continue;
      }
    }

    const cp = text.codePointAt(i);
    const step = cp !== undefined && cp > 0xffff ? 2 : 1;
    out += text.slice(i, i + step);
    i += step;
  }

  return out;
}
