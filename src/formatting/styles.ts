import type { FormatOptions } from './index.js';
import type { TokenVault } from './protect.js';
import { isCjkLanguage } from './punctuation.js';

export interface StyleContext {
  readonly style: Exclude<FormatOptions['style'], 'verbatim'>;
  readonly lang: string;
  readonly vault: TokenVault;
  readonly explicitTerminalPeriod: boolean;
}

const ABBREVIATIONS = new Set([
  'e.g', 'i.e', 'etc', 'vs', 'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr',
  'st', 'no', 'fig', 'approx', 'dept', 'inc', 'ltd', 'corp', 'jan', 'feb',
  'mar', 'apr', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'mme', 'mlle',
  'bzw', 'usw', 'ca', 'nr', 'srta', 'ud', 'uds',
]);

const LEADING_OPENERS = new Set(['"', "'", '“', '‘', '(', '[', '{', '¿', '¡']);
const TRAILING_CLOSERS = new Set(['"', "'", '”', '’', ')', ']', '}']);

function capitalizeFirstChar(word: string): string {
  if (word.length === 0) return word;
  const cp = word.codePointAt(0);
  if (cp === undefined) return word;
  const first = String.fromCodePoint(cp);
  return first.toLocaleUpperCase() + word.slice(first.length);
}

function capitalizeEnglishPronounI(text: string, vault: TokenVault): string {
  // Replace standalone "i" and "i'm"/"i'll"/"i've"/"i'd" outside vault placeholders.
  let out = '';
  let cursor = 0;
  const replaceSegment = (seg: string): string =>
    seg.replace(
      /(?<![\p{L}\p{N}_'’.-])i(?=(?:['’](?:m|ll|ve|d))?(?![\p{L}\p{N}_'’]))/gu,
      'I',
    );

  if (!vault.containsPlaceholder(text)) return replaceSegment(text);
  while (cursor < text.length) {
    const openIdx = text.indexOf(vault.open, cursor);
    if (openIdx === -1) {
      out += replaceSegment(text.slice(cursor));
      break;
    }
    if (openIdx > cursor) out += replaceSegment(text.slice(cursor, openIdx));
    const closeIdx = text.indexOf(vault.close, openIdx + 1);
    if (closeIdx === -1) {
      out += replaceSegment(text.slice(openIdx));
      break;
    }
    out += text.slice(openIdx, closeIdx + 1);
    cursor = closeIdx + 1;
  }
  return out;
}

function isAbbreviationBeforeDot(text: string, dotIndex: number): boolean {
  let start = dotIndex - 1;
  while (start >= 0 && /[\p{L}.]/u.test(text[start]!)) {
    start -= 1;
  }
  const word = text.slice(start + 1, dotIndex).toLowerCase();
  if (ABBREVIATIONS.has(word)) return true;
  // Single-letter initials like "J. K." or "e.g."
  if (/^[a-z](?:\.[a-z])?$/.test(word)) return true;
  return false;
}

/**
 * Capitalizes sentence starts and English "I" while preserving vault tokens,
 * abbreviations, existing capitals (proper nouns / German nouns), and CJK scripts.
 */
export function capitalizeSentences(text: string, lang: string, vault: TokenVault): string {
  if (text.length === 0 || isCjkLanguage(lang) || lang === 'ko') return text;

  const prepared = lang === 'en' ? capitalizeEnglishPronounI(text, vault) : text;
  let out = '';
  let capNext = true;
  let i = 0;

  while (i < prepared.length) {
    // Vault placeholders are atomic and never altered by sentence capitalization.
    if (prepared[i] === vault.open) {
      const closeIdx = prepared.indexOf(vault.close, i + 1);
      if (closeIdx !== -1) {
        out += prepared.slice(i, closeIdx + 1);
        capNext = false;
        i = closeIdx + 1;
        continue;
      }
    }

    const cp = prepared.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const step = ch.length;

    if (ch === '\n') {
      out += ch;
      capNext = true;
      i += step;
      continue;
    }

    if (capNext) {
      if (ch === ' ' || ch === '\t' || LEADING_OPENERS.has(ch)) {
        out += ch;
        i += step;
        continue;
      }
      if (/\p{Ll}/u.test(ch)) {
        out += ch.toLocaleUpperCase();
        capNext = false;
        i += step;
        continue;
      }
      if (/[\p{Lu}\p{N}\p{Co}]/u.test(ch)) {
        out += ch;
        capNext = false;
        i += step;
        continue;
      }
    }

    out += ch;

    if (ch === '!' || ch === '?') {
      capNext = true;
    } else if (ch === '.') {
      const isEllipsis = prepared[i + 1] === '.' || (i > 0 && prepared[i - 1] === '.');
      const isDecimal = i > 0 && /\d/.test(prepared[i - 1]!) && i + 1 < prepared.length && /\d/.test(prepared[i + 1]!);
      if (!isEllipsis && !isDecimal && !isAbbreviationBeforeDot(prepared, i)) {
        const next = prepared[i + 1];
        if (next === undefined || /[\s\n)"'”’\]}]/.test(next)) {
          capNext = true;
        }
      }
    }

    i += step;
  }

  return out;
}

// --- Conservative Question Detection ---

const EN_WH_WORDS = new Set(['what', 'who', 'where', 'when', 'why', 'how', 'which']);
const EN_WH_CONTRACTIONS = new Set([
  "what's", "who's", "where's", "when's", "why's", "how's",
  "what're", "where're", "who're", "what'd", "where'd", "how'd", "what'll", "who'll",
]);
const EN_AUX_WORDS = new Set([
  'is', 'are', 'was', 'were', 'do', 'does', 'did', 'can', 'could', 'will', 'would',
  'should', 'shall', 'may', 'might', 'have', 'has', 'had',
  "isn't", "aren't", "wasn't", "weren't", "don't", "doesn't", "didn't",
  "can't", "won't", "wouldn't", "shouldn't", "haven't", "hasn't", "hadn't",
]);
const EN_AUX_INITIAL = new Set([
  'can', 'could', 'would', 'should', 'will', 'shall', 'did', 'does',
  'is', 'are', 'was', 'were', "isn't", "aren't", "wasn't", "weren't",
  "didn't", "doesn't", "can't", "won't", "wouldn't", "shouldn't",
  "haven't", "hasn't", "hadn't",
]);
const EN_DO_SUBJECTS = new Set(['i', 'you', 'we', 'they']);
const EN_HAVE_SUBJECTS = new Set(['i', 'you', 'we', 'they', 'he', 'she', 'it', 'the', 'anyone', 'everyone', 'someone']);
const EN_GENERAL_SUBJECTS = new Set([
  'i', 'you', 'we', 'they', 'he', 'she', 'it', 'there', 'this', 'that', 'these', 'those',
  'the', 'my', 'our', 'your', 'his', 'her', 'their', 'anyone', 'everyone', 'someone',
  'anybody', 'everybody', 'somebody', 'all', 'both',
]);

function extractLastSentence(line: string): string {
  // Find the last sentence break (. ! ?) followed by space
  let lastBreak = -1;
  for (let i = 0; i < line.length - 1; i += 1) {
    const ch = line[i]!;
    if ((ch === '!' || ch === '?') && line[i + 1] === ' ') {
      lastBreak = i + 1;
    } else if (ch === '.' && line[i + 1] === ' ') {
      const isEllipsis = i > 0 && line[i - 1] === '.';
      if (!isEllipsis && !isAbbreviationBeforeDot(line, i)) {
        lastBreak = i + 1;
      }
    }
  }
  return line.slice(lastBreak + 1).trim();
}

function looksLikeQuestion(line: string, lang: string, vault: TokenVault): boolean {
  const sentence = extractLastSentence(line);
  if (sentence.length === 0) return false;

  if (sentence.startsWith('¿')) return true;

  // Strip leading quotes/parens
  let s = sentence;
  while (s.length > 0 && LEADING_OPENERS.has(s[0]!)) {
    s = s.slice(1).trimStart();
  }
  if (s.length === 0) return false;

  // For greeting + comma + question (e.g. "Hey Kris, can you check tess-1")
  const commaIdx = s.indexOf(',');
  if (commaIdx > 0 && commaIdx < 24) {
    const beforeComma = s.slice(0, commaIdx).trim().toLowerCase();
    if (/^(?:hi|hey|hello|ok|okay|so|wait|btw|bonjour|salut|hallo|hola)\b/.test(beforeComma)) {
      s = s.slice(commaIdx + 1).trim();
    }
  }

  const rawWords = s.split(/\s+/).filter((w) => w.length > 0);
  if (rawWords.length < 2) return false;

  const cleanWord = (w: string) => w.replace(/^[("'“‘]+|[.,;:!?)"'”’]+$/g, '');
  const w0Raw = cleanWord(rawWords[0]!);
  const w1Raw = cleanWord(rawWords[1]!);
  const w0 = w0Raw.replaceAll('’', "'").toLowerCase();
  const w1 = w1Raw.replaceAll('’', "'").toLowerCase();
  const w2 = rawWords[2] ? cleanWord(rawWords[2]).replaceAll('’', "'").toLowerCase() : '';

  if (lang === 'en') {
    if (EN_WH_CONTRACTIONS.has(w0)) {
      if (w0 === "what's" && w1 === 'more') return false;
      return true;
    }
    if (EN_WH_WORDS.has(w0)) {
      if (EN_AUX_WORDS.has(w1)) return true;
      if (w0 === 'how' && (w1 === 'about' || w1 === 'many' || w1 === 'much' || w1 === 'long' || w1 === 'often' || w1 === 'far')) {
        return true;
      }
      if (w0 === 'which' && (EN_AUX_WORDS.has(w2) || w1 === 'one')) return true;
      return false;
    }
    if (w0 === 'do' || w0 === "don't") {
      return EN_DO_SUBJECTS.has(w1);
    }
    if (w0 === 'have' || w0 === 'has' || w0 === 'had') {
      return EN_HAVE_SUBJECTS.has(w1) || vault.isPlaceholder(w1Raw);
    }
    if (EN_AUX_INITIAL.has(w0)) {
      return (
        EN_GENERAL_SUBJECTS.has(w1) ||
        vault.isPlaceholder(w1Raw) ||
        /^\p{Lu}/u.test(w1Raw)
      );
    }
    return false;
  }

  if (lang === 'fr') {
    if (w0 === 'est-ce' && (w1 === 'que' || w1.startsWith("qu'"))) return true;
    if (
      w0 === 'pourquoi' ||
      w0 === 'combien' ||
      w0 === 'où' ||
      w0 === 'comment' ||
      w0 === 'peux-tu' ||
      w0 === 'pouvez-vous' ||
      w0 === 'as-tu' ||
      w0 === 'avez-vous' ||
      w0 === 'est-il' ||
      w0 === 'est-elle' ||
      w0 === 'sont-ils' ||
      w0 === 'sont-elles'
    ) {
      return true;
    }
    if ((w0 === 'quel' || w0 === 'quelle' || w0 === 'quels' || w0 === 'quelles' || w0 === 'qui') && (w1 === 'est' || w1 === 'sont')) {
      return true;
    }
    return false;
  }

  if (lang === 'de') {
    if (w0 === 'warum' || w0 === 'wieso' || w0 === 'weshalb') return true;
    if ((w0 === 'kannst' || w0 === 'hast' || w0 === 'bist' || w0 === 'willst') && w1 === 'du') return true;
    if ((w0 === 'können' || w0 === 'haben' || w0 === 'sind') && (w1 === 'wir' || w1 === 'sie')) return true;
    if (w0 === 'ist' && (w1 === 'das' || w1 === 'es' || w1 === 'der' || w1 === 'die' || vault.isPlaceholder(w1Raw))) return true;
    if ((w0 === 'wie' || w0 === 'was' || w0 === 'wo' || w0 === 'wann') && (w1 === 'ist' || w1 === 'sind' || w1 === 'geht' || w1 === 'kann' || w1 === 'kannst' || w1 === 'viele' || w1 === 'lange')) {
      return true;
    }
    return false;
  }

  if (lang === 'es') {
    if (w0 === 'por' && w1 === 'qué') return true;
    if (w0 === 'qué' || w0 === 'quién' || w0 === 'dónde' || w0 === 'cuándo' || w0 === 'cómo' || w0 === 'cuánto' || w0 === 'cuántos' || w0 === 'puedes') {
      return true;
    }
    return false;
  }

  return false;
}

function endsWithTerminalPunct(line: string): boolean {
  let end = line.length;
  while (end > 0 && TRAILING_CLOSERS.has(line[end - 1]!)) {
    end -= 1;
  }
  if (end === 0) return true;
  const last = line[end - 1]!;
  return '.!?…:;。！？：'.includes(last);
}

function ensureTerminalPunctuation(line: string, lang: string, vault: TokenVault): string {
  const trimmed = line.trim();
  if (trimmed.length === 0) return '';

  // Strip dangling trailing comma before adding terminal punctuation
  const base = trimmed.endsWith(',') ? trimmed.slice(0, -1).trimEnd() : trimmed;
  if (base.length === 0) return '';

  if (endsWithTerminalPunct(base)) return base;

  const isCjk = isCjkLanguage(lang);
  if (base.startsWith('¡')) {
    return `${base}!`;
  }
  if (looksLikeQuestion(base, lang, vault)) {
    return `${base}${isCjk ? '？' : '?'}`;
  }
  return `${base}${isCjk ? '。' : '.'}`;
}

function formatProseParagraphs(text: string, lang: string, vault: TokenVault): string {
  const capitalized = capitalizeSentences(text, lang, vault);
  const lines = capitalized.split('\n');
  return lines
    .map((line) => (line.trim().length === 0 ? '' : ensureTerminalPunctuation(line, lang, vault)))
    .join('\n');
}

// --- Message Style ---

function isSingleSentence(text: string): boolean {
  if (text.includes('\n')) return false;
  for (let i = 0; i < text.length - 1; i += 1) {
    const ch = text[i]!;
    if ((ch === '!' || ch === '?') && text[i + 1] === ' ') return false;
    if (ch === '.' && text[i + 1] === ' ') {
      const isEllipsis = i > 0 && text[i - 1] === '.';
      if (!isEllipsis && !isAbbreviationBeforeDot(text, i)) return false;
    }
  }
  return true;
}

const MSG_GREETING_RE = /^(hi|hey|hello|yo)\s+([\p{L}][\p{L}'’-]*)\s+(can|could|would|will|are|is|do|did|have|just|please|we|i|you|let's|lets|here|thanks|thank|quick|fyi|sorry|check|open|set|send|update|run)\b/iu;

function formatMessage(text: string, ctx: StyleContext): string {
  let s = text;
  if (ctx.lang === 'en') {
    const m = MSG_GREETING_RE.exec(s);
    if (m) {
      const greet = capitalizeFirstChar(m[1]!);
      const name = capitalizeFirstChar(m[2]!);
      const rest = s.slice(m[1]!.length + 1 + m[2]!.length).trimStart();
      s = `${greet} ${name}, ${rest}`;
    }
  }

  s = capitalizeSentences(s, ctx.lang, ctx.vault);
  if (!isSingleSentence(s)) {
    return formatProseParagraphs(s, ctx.lang, ctx.vault);
  }

  const trimmed = s.trim();
  if (trimmed.length === 0) return '';
  const base = trimmed.endsWith(',') ? trimmed.slice(0, -1).trimEnd() : trimmed;

  // Keep explicit ? ! ... …
  if (/[!?…？！]$/.test(base) || base.endsWith('...')) {
    return base;
  }
  if (base.startsWith('¡')) return `${base}!`;
  if (looksLikeQuestion(base, ctx.lang, ctx.vault)) {
    return `${base}${isCjkLanguage(ctx.lang) ? '？' : '?'}`;
  }

  // In message style, drop a single trailing period on a single sentence unless the speaker
  // explicitly dictated "period" / "full stop" (or it ends with an abbreviation).
  if (base.endsWith('.') && !ctx.explicitTerminalPeriod) {
    const dotIdx = base.length - 1;
    if (!isAbbreviationBeforeDot(base, dotIdx) && base[dotIdx - 1] !== '.') {
      return base.slice(0, -1);
    }
  }
  if (base.endsWith('。') && !ctx.explicitTerminalPeriod) {
    return base.slice(0, -1);
  }

  return base;
}

// --- Email Style ---

const EMAIL_GREETINGS: Readonly<Record<string, readonly string[]>> = {
  en: ['good morning', 'good afternoon', 'good evening', 'dear', 'hello', 'hi', 'hey'],
  fr: ['bonjour', 'bonsoir', 'salut', 'cher', 'chère', 'chers', 'chères'],
  de: ['guten morgen', 'guten tag', 'guten abend', 'hallo', 'liebe', 'lieber'],
  es: ['buenos días', 'buenos dias', 'buenas tardes', 'buenas noches', 'estimado', 'estimada', 'hola'],
};

const EMAIL_BODY_STARTERS = new Set([
  'i', "i'm", "i've", "i'll", "i'd", 'we', "we're", "we've", 'you', 'please',
  'can', 'could', 'would', 'will', 'just', 'here', 'this', 'the', 'our', 'my',
  'thanks', 'thank', 'hope', 'wanted', 'quick', 'following', 'fyi', 'let', "let's",
  'je', 'nous', 'vous', 'merci', 'voici', 'pouvez', 'ich', 'wir', 'bitte', 'hier',
  'danke', 'kannst', 'können', 'hola', 'te', 'les', 'por', 'aquí', 'gracias', 'puedes',
]);

const EMAIL_MULTI_CLOSINGS: Readonly<Record<string, readonly string[]>> = {
  en: ['best regards', 'kind regards', 'warm regards', 'many thanks', 'thanks again', 'all the best', 'talk soon', 'see you soon', 'take care', 'thank you'],
  fr: ['bien cordialement', 'merci beaucoup', 'à bientôt', 'bonne journée', 'bonne soirée'],
  de: ['mit freundlichen grüßen', 'mit freundlichen gruessen', 'viele grüße', 'viele gruesse', 'beste grüße', 'beste gruesse', 'liebe grüße', 'liebe gruesse', 'vielen dank'],
  es: ['muchas gracias', 'un saludo', 'un abrazo', 'saludos cordiales'],
};

const EMAIL_SINGLE_CLOSINGS: Readonly<Record<string, readonly string[]>> = {
  en: ['best', 'regards', 'thanks', 'cheers', 'sincerely'],
  fr: ['cordialement', 'merci', 'amitiés'],
  de: ['danke', 'grüße'],
  es: ['saludos', 'gracias', 'atentamente'],
};

const CLOSING_BODY_CONTINUATION = new Set([
  'for', 'to', 'that', 'about', 'so', 'very', 'in', 'on', 'of', 'with', 'because',
  'if', 'when', 'as', 'from', 'by', 'at', 'is', 'are', 'was', 'were', 'a', 'an', 'the',
  'pour', 'de', 'du', 'des', 'que', 'für', 'dass', 'por', 'para',
]);

const GREETING_AUDIENCE_WORDS = new Set([
  'team', 'everyone', 'all', 'folks', 'everybody', 'guys', 'there', 'tous', 'alle', 'todos',
]);

function extractEmailGreeting(
  text: string,
  lang: string,
  vault: TokenVault,
): { greeting?: string; rest: string } {
  const greetings = EMAIL_GREETINGS[lang] ?? EMAIL_GREETINGS.en!;
  const lower = text.toLowerCase();

  for (const phrase of greetings) {
    if (!lower.startsWith(phrase)) continue;
    const afterPhraseIdx = phrase.length;
    if (afterPhraseIdx < text.length && !/[\s,!.\n]/.test(text[afterPhraseIdx]!)) continue;

    // Look for an explicit delimiter (, ! . \n) within the first ~35 chars after greeting
    const windowEnd = Math.min(text.length, afterPhraseIdx + 36);
    const windowStr = text.slice(afterPhraseIdx, windowEnd);
    const delimMatch = /^((?:\s+[^\s,!.\n]+){0,3})\s*([,!\n]|\.(?=\s))/.exec(windowStr);
    if (delimMatch) {
      const namePart = delimMatch[1]!.trim();
      const delim = delimMatch[2]!;
      const bodyStart = afterPhraseIdx + delimMatch[0].length;
      const rest = text.slice(bodyStart).trim();
      if (rest.length === 0) return { rest: text };
      // Guard: namePart shouldn't contain verbs like "is" ("Hello world is...")
      const nameWords = namePart.length > 0 ? namePart.split(/\s+/) : [];
      if (nameWords.some((w) => ['is', 'are', 'was', 'were', 'has', 'have', 'can', 'will'].includes(w.toLowerCase()))) {
        continue;
      }
      const formattedName = nameWords
        .map((w) =>
          vault.isPlaceholder(w) || GREETING_AUDIENCE_WORDS.has(w.toLowerCase())
            ? w
            : capitalizeFirstChar(w),
        )
        .join(' ');
      const endMark = delim === '!' ? '!' : ',';
      const greetingLine = `${capitalizeFirstChar(phrase)}${formattedName ? ` ${formattedName}` : ''}${endMark}`;
      return { greeting: greetingLine, rest };
    }

    // No punctuation delimiter: split only if followed by 0..2 name/audience words and then a clear body starter
    const wordsAfter = text.slice(afterPhraseIdx).trim().split(/\s+/);
    if (wordsAfter.length >= 3) {
      for (let nameCount = 0; nameCount <= 2 && nameCount < wordsAfter.length - 1; nameCount += 1) {
        const candidateStarter = wordsAfter[nameCount]!.replace(/[.,!?;:]+$/, '').toLowerCase();
        if (!EMAIL_BODY_STARTERS.has(candidateStarter)) continue;
        // Require at least 1 name word if greeting is single-word "hi/hey/hello/dear"
        if (nameCount === 0 && !phrase.includes(' ')) continue;
        const nameSlice = wordsAfter.slice(0, nameCount);
        if (nameSlice.some((w) => EMAIL_BODY_STARTERS.has(w.toLowerCase()))) continue;
        const formattedName = nameSlice
          .map((w) =>
            vault.isPlaceholder(w) || GREETING_AUDIENCE_WORDS.has(w.toLowerCase())
              ? w
              : capitalizeFirstChar(w),
          )
          .join(' ');
        const body = wordsAfter.slice(nameCount).join(' ');
        const greetingLine = `${capitalizeFirstChar(phrase)}${formattedName ? ` ${formattedName}` : ''},`;
        return { greeting: greetingLine, rest: body };
      }
    }
  }

  return { rest: text };
}

function formatSignatureName(rawSig: string, vault: TokenVault): string {
  const cleaned = rawSig.replace(/^[,\s]+|[.\s]+$/g, '').trim();
  if (cleaned.length === 0) return '';
  return cleaned
    .split(/\s+/)
    .map((w) => (vault.isPlaceholder(w) ? w : capitalizeFirstChar(w)))
    .join(' ');
}

function extractEmailClosing(
  text: string,
  lang: string,
  vault: TokenVault,
): { body: string; closing?: string } {
  const multiClosings = EMAIL_MULTI_CLOSINGS[lang] ?? EMAIL_MULTI_CLOSINGS.en!;
  const singleClosings = EMAIL_SINGLE_CLOSINGS[lang] ?? EMAIL_SINGLE_CLOSINGS.en!;

  const lower = text.toLowerCase();

  const tryClosingList = (phrases: readonly string[], requirePrevBoundary: boolean): { body: string; closing?: string } | undefined => {
    for (const phrase of phrases) {
      // Find last occurrence of `phrase` in the tail of the email (within last 80 chars)
      const searchFrom = Math.max(0, lower.length - 80);
      const idx = lower.lastIndexOf(phrase);
      if (idx < searchFrom || idx === 0) continue;

      // Ensure phrase starts on a word boundary
      if (idx > 0 && /[\p{L}\p{N}_]/u.test(text[idx - 1]!)) continue;
      const afterIdx = idx + phrase.length;
      if (afterIdx < text.length && /[\p{L}\p{N}_]/u.test(text[afterIdx]!)) continue;

      // Check preceding boundary
      const beforeText = text.slice(0, idx).trimEnd();
      if (beforeText.length === 0) continue;
      const prevChar = beforeText[beforeText.length - 1]!;
      const hasPrevBoundary = '.!?\n,'.includes(prevChar);
      if (requirePrevBoundary && !hasPrevBoundary) continue;

      // Inspect trailing text (potential signature)
      const tailRaw = text.slice(afterIdx).trim();
      const tailHasExclaim = tailRaw.startsWith('!');
      const afterPunct = tailRaw.replace(/^[,!.:\n\s]+/, '').trim();

      if (afterPunct.length === 0) {
        // Closing without signature name
        const bodyClean = beforeText.endsWith(',') ? beforeText.slice(0, -1).trimEnd() : beforeText;
        const capClosing = capitalizeFirstChar(phrase);
        const endMark = tailHasExclaim ? '!' : '.';
        return { body: bodyClean, closing: `${capClosing}${endMark}` };
      }

      // Check if tail is a valid 1-3 word signature name (not a body clause like "for the update")
      const sigWords = afterPunct.replace(/[.!?]+$/, '').trim().split(/\s+/).filter((w) => w.length > 0);
      if (sigWords.length === 0 || sigWords.length > 3) continue;
      if (CLOSING_BODY_CONTINUATION.has(sigWords[0]!.toLowerCase())) continue;
      if (sigWords.some((w) => /[?!;]/.test(w))) continue;
      // Avoid splitting mid-sentence phrases without punctuation between closing and 3 random words
      const hasClosingSep = /^[,!\n]/.test(tailRaw) || sigWords.length <= 2;
      if (!hasClosingSep) continue;

      const bodyClean = beforeText.endsWith(',') ? beforeText.slice(0, -1).trimEnd() : beforeText;
      const capClosing = capitalizeFirstChar(phrase);
      const signature = formatSignatureName(afterPunct, vault);
      if (signature.length === 0) continue;
      return { body: bodyClean, closing: `${capClosing},\n${signature}` };
    }
    return undefined;
  };

  return (
    tryClosingList(multiClosings, false) ??
    tryClosingList(singleClosings, true) ?? { body: text }
  );
}

function formatEmail(text: string, ctx: StyleContext): string {
  const { greeting, rest } = extractEmailGreeting(text, ctx.lang, ctx.vault);
  const { body, closing } = extractEmailClosing(rest, ctx.lang, ctx.vault);

  const formattedBody = formatProseParagraphs(body, ctx.lang, ctx.vault);
  const sections: string[] = [];
  if (greeting) sections.push(greeting);
  if (formattedBody.length > 0) sections.push(formattedBody);
  if (closing) sections.push(closing);
  return sections.join('\n\n');
}

// --- List & Note Styles ---

const LIST_ORDINAL_PATTERNS: Readonly<Record<string, RegExp>> = {
  en: /(?:^|(?:[,.;:!?]|\s)+)(?:(?:number\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)|item\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|lastly|finally))(?:\s*[:,.-])?\s+)/gi,
  fr: /(?:^|(?:[,.;:!?]|\s)+)(?:(?:premièrement|deuxièmement|troisièmement|quatrièmement|cinquièmement|enfin|numéro\s+\d+)(?:\s*[:,.-])?\s+)/gi,
  de: /(?:^|(?:[,.;:!?]|\s)+)(?:(?:erstens|zweitens|drittens|viertens|fünftens|schließlich|nummer\s+\d+)(?:\s*[:,.-])?\s+)/gi,
  es: /(?:^|(?:[,.;:!?]|\s)+)(?:(?:primero|segundo|tercero|cuarto|quinto|finalmente|número\s+\d+)(?:\s*[:,.-])?\s+)/gi,
};

const LIST_BULLET_CUE_RE = /(?:^|(?:[,.;:!?]|\s)+)(?:bullet(?:\s+point)?|next\s+item|new\s+item)(?:\s*[:,.-])?\s+/gi;

const LEADING_CONJUNCTION_RE: Readonly<Record<string, RegExp>> = {
  en: /^(?:and|or)\s+/i,
  fr: /^(?:et|ou)\s+/i,
  de: /^(?:und|oder)\s+/i,
  es: /^(?:y|e|o)\s+/i,
};

const SUBORDINATOR_START_RE = /^(?:if|when|while|after|before|because|although|though|since|unless|however|once|until|whereas)\b/i;

function splitColonHeader(text: string): { header?: string; body: string } {
  // Handle already-formatted multi-line "Header:\n- item"
  const newlineIdx = text.indexOf('\n');
  if (newlineIdx !== -1) {
    const firstLine = text.slice(0, newlineIdx).trim();
    const rest = text.slice(newlineIdx + 1).trim();
    if (firstLine.endsWith(':') && firstLine.length <= 60 && rest.length > 0 && !firstLine.includes('://')) {
      return { header: firstLine, body: rest };
    }
  }

  // Handle single-line "Shopping list: apples, bananas, and pears"
  const colonIdx = text.indexOf(':');
  if (colonIdx > 0 && colonIdx <= 48 && text[colonIdx + 1] === ' ') {
    const prefix = text.slice(0, colonIdx).trim();
    const suffix = text.slice(colonIdx + 1).trim();
    if (prefix.length > 0 && suffix.length > 0 && !/[.!?]/.test(prefix) && prefix.split(/\s+/).length <= 6) {
      return { header: `${prefix}:`, body: suffix };
    }
  }
  return { body: text };
}

interface ExtractedList {
  readonly items: string[];
  readonly ordered: boolean;
  readonly explicit: boolean;
}

function extractListItems(body: string, lang: string, hasHeader: boolean): ExtractedList {
  // 1. Existing newline-separated lines
  if (body.includes('\n')) {
    const rawLines = body.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
    if (rawLines.length >= 2 || rawLines.every((l) => /^(?:[-*•]|\d+[.)])\s+/.test(l))) {
      const ordered = rawLines.length > 0 && rawLines.every((l) => /^\d+[.)]\s+/.test(l));
      const items = rawLines.map((l) => l.replace(/^(?:[-*•]|\d+[.)])\s+/, '').trim()).filter((l) => l.length > 0);
      if (items.length > 0) return { items, ordered, explicit: true };
    }
  }

  // 2. Spoken bullet cues ("bullet apples bullet bananas")
  const bulletMatches = [...body.matchAll(LIST_BULLET_CUE_RE)];
  if (bulletMatches.length >= 2 || (bulletMatches.length === 1 && bulletMatches[0]!.index === 0)) {
    const items: string[] = [];
    for (let i = 0; i < bulletMatches.length; i += 1) {
      const start = bulletMatches[i]!.index + bulletMatches[i]![0].length;
      const end = i + 1 < bulletMatches.length ? bulletMatches[i + 1]!.index : body.length;
      const item = body.slice(start, end).trim();
      if (item.length > 0) items.push(item);
    }
    if (items.length > 0) return { items, ordered: false, explicit: true };
  }

  // 3. Spoken ordinal / numbered cues ("first check logs, second fix bug, third deploy")
  const ordPattern = LIST_ORDINAL_PATTERNS[lang] ?? LIST_ORDINAL_PATTERNS.en!;
  const ordMatches = [...body.matchAll(ordPattern)];
  if (ordMatches.length >= 2) {
    const items: string[] = [];
    for (let i = 0; i < ordMatches.length; i += 1) {
      const start = ordMatches[i]!.index + ordMatches[i]![0].length;
      const end = i + 1 < ordMatches.length ? ordMatches[i + 1]!.index : body.length;
      const item = body.slice(start, end).trim();
      if (item.length > 0) items.push(item);
    }
    if (items.length >= 2) return { items, ordered: true, explicit: true };
  }

  // 4. Semicolon-separated list
  if (body.includes(';')) {
    const parts = body.split(';').map((p) => p.trim()).filter((p) => p.length > 0);
    if (parts.length >= 2) return { items: parts, ordered: false, explicit: false };
  }

  // 5. Comma-separated enumeration (avoiding splitting decimal commas like 3,5)
  const commaParts = body.split(/,\s+/).map((p) => p.trim()).filter((p) => p.length > 0);
  if (commaParts.length >= 2) {
    const conjRe = LEADING_CONJUNCTION_RE[lang] ?? LEADING_CONJUNCTION_RE.en!;
    const lastHasConj = conjRe.test(commaParts[commaParts.length - 1]!);
    const shouldSplitCommas =
      commaParts.length >= 3 ||
      hasHeader ||
      lastHasConj ||
      (commaParts.every((p) => p.split(/\s+/).length <= 4) && !SUBORDINATOR_START_RE.test(commaParts[0]!));

    if (shouldSplitCommas) {
      const cleaned = commaParts.map((part, idx) =>
        idx === commaParts.length - 1 ? part.replace(conjRe, '').trim() : part,
      ).filter((p) => p.length > 0);
      if (cleaned.length >= 2) {
        return { items: cleaned, ordered: false, explicit: false };
      }
    }
  }

  // 6. Multi-sentence split
  const sentences: string[] = [];
  let start = 0;
  for (let i = 0; i < body.length - 1; i += 1) {
    const ch = body[i]!;
    if ((ch === '.' || ch === '!' || ch === '?') && body[i + 1] === ' ') {
      const isEllipsis = ch === '.' && i > 0 && body[i - 1] === '.';
      if (ch !== '.' || (!isEllipsis && !isAbbreviationBeforeDot(body, i))) {
        const seg = body.slice(start, i + 1).trim();
        if (seg.length > 0) sentences.push(seg);
        start = i + 2;
      }
    }
  }
  const tail = body.slice(start).trim();
  if (tail.length > 0) sentences.push(tail);
  if (sentences.length >= 2) {
    return { items: sentences, ordered: false, explicit: false };
  }

  return { items: [body.trim()].filter((x) => x.length > 0), ordered: false, explicit: false };
}

function formatListItemText(item: string, lang: string, vault: TokenVault): string {
  let s = item.replace(/[,;:\s]+$/, '').trim();
  if (s.endsWith('.') && !s.endsWith('...') && !isAbbreviationBeforeDot(s, s.length - 1)) {
    s = s.slice(0, -1).trimEnd();
  }
  if (s.endsWith('。')) {
    s = s.slice(0, -1).trimEnd();
  }
  return capitalizeSentences(s, lang, vault);
}

function renderList(
  header: string | undefined,
  extracted: ExtractedList,
  lang: string,
  vault: TokenVault,
): string {
  const lines: string[] = [];
  if (header) {
    lines.push(capitalizeSentences(header, lang, vault));
  }
  extracted.items.forEach((rawItem, idx) => {
    const formatted = formatListItemText(rawItem, lang, vault);
    if (formatted.length === 0) return;
    lines.push(extracted.ordered ? `${idx + 1}. ${formatted}` : `- ${formatted}`);
  });
  return lines.join('\n');
}

function formatList(text: string, ctx: StyleContext): string {
  const { header, body } = splitColonHeader(text);
  const extracted = extractListItems(body, ctx.lang, header !== undefined);
  return renderList(header, extracted, ctx.lang, ctx.vault);
}

function formatNote(text: string, ctx: StyleContext): string {
  const { header, body } = splitColonHeader(text);
  const extracted = extractListItems(body, ctx.lang, header !== undefined);

  // Format as structured list in note mode when explicit bullet/ordinal markers are used,
  // or when a colon header introduces multiple enumerated items.
  if (extracted.explicit || (header !== undefined && extracted.items.length >= 2)) {
    return renderList(header, extracted, ctx.lang, ctx.vault);
  }

  // Otherwise preserve clean structured prose paragraphs.
  return formatProseParagraphs(text, ctx.lang, ctx.vault);
}

/**
 * Applies natural formatting for the selected non-verbatim dictation style.
 */
export function applyStyle(text: string, ctx: StyleContext): string {
  if (text.trim().length === 0) return '';
  switch (ctx.style) {
    case 'dictation':
      return formatProseParagraphs(text, ctx.lang, ctx.vault);
    case 'message':
      return formatMessage(text, ctx);
    case 'email':
      return formatEmail(text, ctx);
    case 'note':
      return formatNote(text, ctx);
    case 'list':
      return formatList(text, ctx);
  }
}
