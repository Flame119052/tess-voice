import type { TokenVault } from './protect.js';

export function normalizeLanguage(language: string): string {
  const trimmed = language.trim().toLowerCase();
  if (trimmed.length === 0) return '';
  const sepIdx = trimmed.search(/[-_]/);
  return sepIdx === -1 ? trimmed : trimmed.slice(0, sepIdx);
}

export function isCjkLanguage(lang: string): boolean {
  return lang === 'ja' || lang === 'zh';
}

export interface SpokenPunctuationResult {
  readonly text: string;
  readonly explicitTerminalPeriod: boolean;
}

type TokKind = 'word' | 'space' | 'newline' | 'punct' | 'vault';

interface Tok {
  kind: TokKind;
  raw: string;
  lower: string;
}

const WORD_PART_RE = /[\p{L}\p{M}\p{N}]/u;

function tokenizeForPunctuation(text: string, vault: TokenVault): Tok[] {
  const tokens: Tok[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === vault.open) {
      const closeIdx = text.indexOf(vault.close, i + 1);
      if (closeIdx !== -1) {
        const raw = text.slice(i, closeIdx + 1);
        tokens.push({ kind: 'vault', raw, lower: raw });
        i = closeIdx + 1;
        continue;
      }
    }
    const ch = text[i]!;
    if (ch === '\r' || ch === '\n') {
      const raw = ch === '\r' && text[i + 1] === '\n' ? '\r\n' : ch;
      tokens.push({ kind: 'newline', raw: '\n', lower: '\n' });
      i += raw.length;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\u00A0') {
      let end = i + 1;
      while (end < text.length && (text[end] === ' ' || text[end] === '\t' || text[end] === '\u00A0')) {
        end += 1;
      }
      const raw = text.slice(i, end);
      tokens.push({ kind: 'space', raw, lower: raw });
      i = end;
      continue;
    }
    if (WORD_PART_RE.test(ch)) {
      let end = i + 1;
      while (end < text.length) {
        const c = text[end]!;
        if (WORD_PART_RE.test(c)) {
          end += 1;
        } else if ((c === "'" || c === '’') && end + 1 < text.length && WORD_PART_RE.test(text[end + 1]!)) {
          end += 1;
        } else {
          break;
        }
      }
      const raw = text.slice(i, end);
      tokens.push({ kind: 'word', raw, lower: raw.replaceAll('’', "'").toLowerCase() });
      i = end;
      continue;
    }
    if (ch === '.' && text[i + 1] === '.' && text[i + 2] === '.') {
      tokens.push({ kind: 'punct', raw: '...', lower: '...' });
      i += 3;
      continue;
    }
    tokens.push({ kind: 'punct', raw: ch, lower: ch });
    i += 1;
  }
  return tokens;
}

const EN_DET_GUARD = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'one', 'no', 'any', 'some',
  'each', 'every', 'my', 'our', 'your', 'his', 'her', 'their', 'with', 'without',
  'missing', 'extra', 'add', 'adding', 'insert', 'inserting', 'use', 'using',
  'put', 'putting', 'type', 'typing', 'has', 'have', 'need', 'needs', 'called',
  'named', 'literal', 'single', 'double', 'trailing', 'leading', 'another',
]);

const EN_NEWLINE_EXTRA_GUARD = new Set([
  'in', 'of', 'on', 'to', 'into', 'for', 'from', 'about', 'see', 'read', 'write',
  'start', 'starting', 'begin', 'beginning', 'draw', 'cross', 'hold', 'bottom',
  'top', 'first', 'last', 'second', 'third', 'entire', 'whole', 'same',
]);

const EN_COMMA_EXTRA_GUARD = new Set([
  'oxford', 'serial', 'after', 'before', 'between', 'as', 'like', 'is', 'was', 'be',
]);

const EN_COMMA_NEXT_GUARD = new Set([
  'separated', 'delimited', 'splice', 'splices', 'is', 'was', 'are', 'were',
  'here', 'there', 'after', 'before', 'in', 'at', 'on', 'to',
]);

const EN_COLON_EXTRA_GUARD = new Set([
  'semi', 'ascending', 'descending', 'transverse', 'sigmoid', 'human', 'after', 'before',
]);

const EN_COLON_NEXT_GUARD = new Set([
  'cancer', 'surgery', 'health', 'screening', 'is', 'was', 'are', 'were',
  'in', 'of', 'to', 'for', 'at', 'on', 'with', 'and', 'or',
]);

const EN_PERIOD_PREV_GUARD = new Set([
  ...EN_DET_GUARD,
  'grace', 'trial', 'billing', 'time', 'waiting', 'notice', 'probation', 'retention',
  'cooling', 'quiet', 'long', 'short', 'brief', 'extended', 'fixed', 'pay',
  'reporting', 'accounting', 'tax', 'audit', 'study', 'test', 'warmup', 'cooldown',
  'initial', 'final', 'current', 'previous', 'next', 'last', 'first', 'second',
  'third', 'same', 'whole', 'entire', 'day', 'days', 'week', 'weeks', 'month',
  'months', 'year', 'years', 'hour', 'hours', 'minute', 'minutes', 'seconds',
  'busy', 'rough', 'tough', 'hard', 'good', 'bad', 'best', 'worst', 'dark',
  'golden', 'modern', 'early', 'late', 'medieval', 'classical', 'holiday', 'peak',
  'off', 'transition', 'lockup', 'vesting', 'blackout', 'embargo', 'review',
  'comment', 'public', 'open', 'closed', 'enrollment', 'return', 'refund',
  'warranty', 'lookback', 'settlement', 'maturation', 'incubation', 'orbital',
  'rotation', 'half', 'full', 'two', 'three', 'four', 'five', 'six', 'seven',
  'eight', 'nine', 'ten', 'thirty', 'sixty', 'ninety', 'free', 'new', 'old',
  'in', 'during', 'over', 'for', 'of', 'at', 'by', 'per',
]);

const EN_PERIOD_NEXT_GUARD = new Set([
  'of', 'in', 'for', 'is', 'was', 'are', 'were', 'has', 'had', 'will', 'would',
  'ends', 'ended', 'ending', 'starts', 'started', 'starting', 'lasts', 'lasted',
  'from', 'to', 'between', 'when', 'where', 'that', 'which', 'piece', 'pieces',
  'drama', 'dramas',
]);

const FR_DET_GUARD = new Set([
  'un', 'une', 'le', 'la', 'les', 'ce', 'cet', 'cette', 'ces', 'mon', 'ma', 'mes',
  'ton', 'ta', 'tes', 'son', 'sa', 'ses', 'notre', 'votre', 'leur', 'du', 'au',
  'aux', 'sans', 'avec', 'entre', 'sur', 'dans', 'pour', 'par', 'de', 'des',
  'ajouter', 'mettre', 'utiliser',
]);

const FR_POINT_GUARD = new Set([
  ...FR_DET_GUARD,
  'bon', 'mauvais', 'dernier', 'premier', 'grand', 'petit', 'vrai', 'faux',
  'même', 'autre', 'quel', 'chaque', 'tout', 'seul', 'principal', 'important',
]);

const DE_DET_GUARD = new Set([
  'ein', 'eine', 'einen', 'einem', 'einer', 'der', 'die', 'das', 'den', 'dem',
  'des', 'dieser', 'diese', 'dieses', 'kein', 'keine', 'mein', 'dein', 'sein',
  'ihr', 'unser', 'mit', 'ohne', 'für', 'von', 'am', 'im', 'zum', 'zur', 'auf',
  'jede', 'jeder', 'jedes',
]);

const DE_PUNKT_GUARD = new Set([
  ...DE_DET_GUARD,
  'guter', 'guten', 'wichtiger', 'wichtigen', 'erster', 'ersten', 'zweiter',
  'zweiten', 'letzter', 'letzten', 'nächster', 'nächsten', 'kritischer', 'zentraler',
]);

const ES_DET_GUARD = new Set([
  'un', 'una', 'el', 'la', 'los', 'las', 'este', 'esta', 'estos', 'estas', 'ese',
  'esa', 'esos', 'esas', 'mi', 'tu', 'su', 'sin', 'con', 'entre', 'en', 'hasta',
  'al', 'del', 'por', 'para', 'de', 'cada', 'otro', 'otra', 'poner', 'usar',
]);

const ES_PUNTO_GUARD = new Set([
  ...ES_DET_GUARD,
  'buen', 'mal', 'primer', 'segundo', 'tercer', 'último', 'siguiente', 'mismo',
  'gran', 'cierto', 'algún', 'ningún', 'único', 'alto', 'bajo',
]);

const FR_NUMBER_LIKE = new Set([
  'zéro', 'un', 'une', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit',
  'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize', 'vingt',
  'trente', 'quarante', 'cinquante', 'soixante', 'septante', 'huitante', 'nonante',
  'cent', 'cents', 'mille',
]);

const DE_NUMBER_LIKE = new Set([
  'null', 'eins', 'ein', 'eine', 'zwei', 'zwo', 'drei', 'vier', 'fünf', 'sechs',
  'sieben', 'acht', 'neun', 'zehn', 'elf', 'zwölf', 'dreizehn', 'vierzehn',
  'fünfzehn', 'sechzehn', 'siebzehn', 'achtzehn', 'neunzehn', 'zwanzig', 'dreißig',
  'dreissig', 'vierzig', 'fünfzig', 'sechzig', 'siebzig', 'achtzig', 'neunzig',
  'hundert', 'tausend',
]);

const ES_NUMBER_LIKE = new Set([
  'cero', 'uno', 'un', 'una', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete',
  'ocho', 'nueve', 'diez', 'once', 'doce', 'trece', 'catorce', 'quince',
  'dieciséis', 'dieciseis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte',
  'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa',
  'cien', 'ciento', 'mil',
]);

function isNumericTokenForLang(tok: Tok | undefined, lang: string): boolean {
  if (!tok || tok.kind !== 'word') return false;
  if (/^\d+$/.test(tok.lower)) return true;
  if (lang === 'fr') return FR_NUMBER_LIKE.has(tok.lower);
  if (lang === 'de') return DE_NUMBER_LIKE.has(tok.lower);
  if (lang === 'es') return ES_NUMBER_LIKE.has(tok.lower);
  return false;
}

function findPrevContentIndex(tokens: readonly Tok[], fromIndex: number): number {
  for (let i = fromIndex - 1; i >= 0; i -= 1) {
    const t = tokens[i]!;
    if (t.kind === 'space') continue;
    return i;
  }
  return -1;
}

function findPrevWord(tokens: readonly Tok[], fromIndex: number): Tok | undefined {
  for (let i = fromIndex - 1; i >= 0; i -= 1) {
    const t = tokens[i]!;
    if (t.kind === 'space') continue;
    if (t.kind === 'word') return t;
    if (t.kind === 'punct' && t.raw === '-') continue;
    return undefined;
  }
  return undefined;
}

function findNextContentIndex(tokens: readonly Tok[], fromIndex: number): number {
  for (let i = fromIndex; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    if (t.kind === 'space') continue;
    return i;
  }
  return -1;
}

function findNextWord(tokens: readonly Tok[], fromIndex: number): Tok | undefined {
  const idx = findNextContentIndex(tokens, fromIndex);
  if (idx === -1) return undefined;
  const t = tokens[idx]!;
  return t.kind === 'word' ? t : undefined;
}

function hasAnyContentAfter(tokens: readonly Tok[], fromIndex: number): boolean {
  for (let i = fromIndex; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    if (t.kind === 'word' || t.kind === 'vault') return true;
  }
  return false;
}

function matchPhrase(
  tokens: readonly Tok[],
  startIndex: number,
  words: readonly string[],
  allowHyphen = false,
): number {
  let idx = startIndex;
  for (let w = 0; w < words.length; w += 1) {
    if (w > 0) {
      if (idx >= tokens.length) return -1;
      const sep = tokens[idx]!;
      if (sep.kind === 'space') {
        idx += 1;
      } else if (allowHyphen && sep.kind === 'punct' && sep.raw === '-') {
        idx += 1;
      } else {
        return -1;
      }
    }
    const tok = tokens[idx];
    if (!tok || tok.kind !== 'word' || tok.lower !== words[w]) {
      return -1;
    }
    idx += 1;
  }
  return idx;
}

function isFollowedByNewlineCue(tokens: readonly Tok[], fromIndex: number, lang: string): boolean {
  const nextIdx = findNextContentIndex(tokens, fromIndex);
  if (nextIdx === -1) return true;
  const next = tokens[nextIdx]!;
  if (next.kind === 'newline') return true;
  if (lang === 'en') {
    return (
      matchPhrase(tokens, nextIdx, ['new', 'line']) !== -1 ||
      matchPhrase(tokens, nextIdx, ['next', 'line']) !== -1 ||
      matchPhrase(tokens, nextIdx, ['new', 'paragraph']) !== -1 ||
      matchPhrase(tokens, nextIdx, ['next', 'paragraph']) !== -1
    );
  }
  if (lang === 'fr') {
    return (
      matchPhrase(tokens, nextIdx, ['à', 'la', 'ligne']) !== -1 ||
      matchPhrase(tokens, nextIdx, ['nouveau', 'paragraphe']) !== -1
    );
  }
  if (lang === 'de') {
    return (
      matchPhrase(tokens, nextIdx, ['neue', 'zeile']) !== -1 ||
      matchPhrase(tokens, nextIdx, ['neuer', 'absatz']) !== -1
    );
  }
  if (lang === 'es') {
    return (
      matchPhrase(tokens, nextIdx, ['nueva', 'línea']) !== -1 ||
      matchPhrase(tokens, nextIdx, ['nueva', 'linea']) !== -1 ||
      matchPhrase(tokens, nextIdx, ['nuevo', 'párrafo']) !== -1 ||
      matchPhrase(tokens, nextIdx, ['nuevo', 'parrafo']) !== -1
    );
  }
  return false;
}

function isSurroundedByPauseCommas(tokens: readonly Tok[], start: number, end: number): boolean {
  const prevIdx = findPrevContentIndex(tokens, start);
  if (prevIdx === -1 || tokens[prevIdx]!.raw !== ',') return false;
  const nextIdx = findNextContentIndex(tokens, end);
  if (nextIdx === -1) return true;
  return tokens[nextIdx]!.raw === ',' || tokens[nextIdx]!.kind === 'newline';
}

function trimPauseCommaBefore(out: Tok[]): void {
  let k = out.length - 1;
  while (k >= 0 && out[k]!.kind === 'space') k -= 1;
  if (k >= 0 && out[k]!.kind === 'punct' && out[k]!.raw === ',') {
    out.splice(k, out.length - k);
  }
}

function trimTrailingSpaces(out: Tok[]): void {
  while (out.length > 0 && out[out.length - 1]!.kind === 'space') {
    out.pop();
  }
}

function skipPauseCommaAfter(tokens: readonly Tok[], end: number): number {
  let idx = end;
  while (idx < tokens.length && tokens[idx]!.kind === 'space') idx += 1;
  if (idx < tokens.length && tokens[idx]!.kind === 'punct' && tokens[idx]!.raw === ',') {
    return idx + 1;
  }
  return end;
}

function hasClosingQuoteInParagraph(tokens: readonly Tok[], fromIndex: number): boolean {
  for (let i = fromIndex; i < tokens.length; i += 1) {
    if (tokens[i]!.kind === 'newline') return false;
    if (
      matchPhrase(tokens, i, ['close', 'quote']) !== -1 ||
      matchPhrase(tokens, i, ['end', 'quote']) !== -1
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Applies conservative, language-sensitive spoken punctuation rules.
 * Guards against converting ordinary words ("grace period", "a question mark",
 * "trailing comma", "new line of code", decimal "virgule"/"Komma"/"coma").
 */
const englishMarkers = new Set([
  'question', 'exclamation', 'full', 'new', 'next', 'open', 'left', 'close', 'right',
  'semi', 'semicolon', 'em', 'dot', 'ellipsis', 'begin', 'end', 'comma', 'colon', 'period',
]);

export function applySpokenPunctuation(
  text: string,
  lang: string,
  vault: TokenVault,
): SpokenPunctuationResult {
  if (lang !== 'en' && lang !== 'fr' && lang !== 'de' && lang !== 'es') {
    return { text, explicitTerminalPeriod: false };
  }

  const tokens = tokenizeForPunctuation(text, vault);
  const out: Tok[] = [];
  let explicitTerminalPeriod = false;
  let openQuoteDepth = 0;

  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.kind !== 'word' || (lang === 'en' && !englishMarkers.has(tok.lower))) {
      out.push(tok);
      i += 1;
      continue;
    }

    const prevWord = findPrevWord(tokens, i);
    const prevContentIdx = findPrevContentIndex(tokens, i);
    const hasPrevContent = prevContentIdx !== -1 && tokens[prevContentIdx]!.kind !== 'newline';

    if (lang === 'en') {
      const detGuarded = prevWord !== undefined && EN_DET_GUARD.has(prevWord.lower);

      // Multi-word unambiguous spoken punctuation
      const tryMulti = (
        phrases: readonly (readonly string[])[],
        replacement: string,
        opts?: {
          extraGuard?: ReadonlySet<string>;
          nextGuard?: ReadonlySet<string>;
          attachLeft?: boolean;
          newline?: boolean;
          isPeriod?: boolean;
          allowHyphen?: boolean;
        },
      ): boolean => {
        if (detGuarded) return false;
        if (opts?.extraGuard && prevWord && opts.extraGuard.has(prevWord.lower)) return false;
        for (const phrase of phrases) {
          const end = matchPhrase(tokens, i, phrase, opts?.allowHyphen);
          if (end === -1) continue;
          const nextWord = findNextWord(tokens, end);
          if (opts?.nextGuard && nextWord && opts.nextGuard.has(nextWord.lower)) return false;

          if (opts?.attachLeft) {
            trimPauseCommaBefore(out);
            trimTrailingSpaces(out);
          } else if (opts?.newline) {
            trimTrailingSpaces(out);
          }

          out.push({
            kind: opts?.newline ? 'newline' : 'punct',
            raw: replacement,
            lower: replacement,
          });

          const afterEnd = opts?.attachLeft ? skipPauseCommaAfter(tokens, end) : end;
          if (opts?.isPeriod && !hasAnyContentAfter(tokens, afterEnd)) {
            explicitTerminalPeriod = true;
          }
          i = afterEnd;
          if (opts?.newline) {
            while (i < tokens.length && tokens[i]!.kind === 'space') i += 1;
          }
          return true;
        }
        return false;
      };

      if (
        tryMulti([['question', 'mark']], '?', { attachLeft: true }) ||
        tryMulti([['exclamation', 'mark'], ['exclamation', 'point']], '!', { attachLeft: true }) ||
        tryMulti([['full', 'stop']], '.', {
          attachLeft: true,
          isPeriod: true,
          extraGuard: new Set(['to', 'at', 'into', 'from']),
        }) ||
        tryMulti([['new', 'paragraph'], ['next', 'paragraph']], '\n\n', {
          newline: true,
          extraGuard: EN_NEWLINE_EXTRA_GUARD,
          nextGuard: new Set(['of']),
        }) ||
        tryMulti([['new', 'line'], ['next', 'line']], '\n', {
          newline: true,
          extraGuard: EN_NEWLINE_EXTRA_GUARD,
          nextGuard: new Set(['of']),
        }) ||
        tryMulti([['open', 'parenthesis'], ['left', 'parenthesis'], ['open', 'paren']], '(') ||
        tryMulti([['close', 'parenthesis'], ['right', 'parenthesis'], ['close', 'paren']], ')', {
          attachLeft: true,
        }) ||
        tryMulti([['semi', 'colon'], ['semicolon']], ';', {
          attachLeft: true,
          allowHyphen: true,
        }) ||
        tryMulti([['em', 'dash']], ' — ', { allowHyphen: true }) ||
        tryMulti([['dot', 'dot', 'dot'], ['ellipsis']], '...', { attachLeft: true })
      ) {
        continue;
      }

      // Paired open quote ... close quote
      if (!detGuarded) {
        const openEnd =
          matchPhrase(tokens, i, ['open', 'quote']) !== -1
            ? matchPhrase(tokens, i, ['open', 'quote'])
            : matchPhrase(tokens, i, ['begin', 'quote']);
        if (openEnd !== -1 && hasClosingQuoteInParagraph(tokens, openEnd)) {
          openQuoteDepth += 1;
          out.push({ kind: 'punct', raw: '"', lower: '"' });
          i = openEnd;
          while (i < tokens.length && tokens[i]!.kind === 'space') i += 1;
          continue;
        }
        if (openQuoteDepth > 0) {
          const closeEnd =
            matchPhrase(tokens, i, ['close', 'quote']) !== -1
              ? matchPhrase(tokens, i, ['close', 'quote'])
              : matchPhrase(tokens, i, ['end', 'quote']);
          if (closeEnd !== -1) {
            openQuoteDepth -= 1;
            trimTrailingSpaces(out);
            out.push({ kind: 'punct', raw: '"', lower: '"' });
            i = closeEnd;
            continue;
          }
        }
      }

      // Single-word conservative English punctuation: comma, colon, period
      if (tok.lower === 'comma' && hasPrevContent && !detGuarded) {
        const nextWord = findNextWord(tokens, i + 1);
        const blockedPrev = prevWord !== undefined && EN_COMMA_EXTRA_GUARD.has(prevWord.lower);
        const blockedNext = nextWord !== undefined && EN_COMMA_NEXT_GUARD.has(nextWord.lower);
        if (!blockedPrev && !blockedNext) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: ',', lower: ',' });
          i = skipPauseCommaAfter(tokens, i + 1);
          continue;
        }
      }

      if (tok.lower === 'colon' && hasPrevContent && !detGuarded) {
        const nextWord = findNextWord(tokens, i + 1);
        const blockedPrev = prevWord !== undefined && EN_COLON_EXTRA_GUARD.has(prevWord.lower);
        const blockedNext = nextWord !== undefined && EN_COLON_NEXT_GUARD.has(nextWord.lower);
        if (!blockedPrev && !blockedNext) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: ':', lower: ':' });
          i = skipPauseCommaAfter(tokens, i + 1);
          continue;
        }
      }

      if (tok.lower === 'period' && hasPrevContent) {
        const nextWord = findNextWord(tokens, i + 1);
        const blockedPrev = prevWord !== undefined && EN_PERIOD_PREV_GUARD.has(prevWord.lower);
        const blockedNext = nextWord !== undefined && EN_PERIOD_NEXT_GUARD.has(nextWord.lower);
        const atEndOrBreak =
          !hasAnyContentAfter(tokens, i + 1) ||
          isFollowedByNewlineCue(tokens, i + 1, lang) ||
          isSurroundedByPauseCommas(tokens, i, i + 1);
        if (!blockedPrev && !blockedNext && atEndOrBreak) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: '.', lower: '.' });
          const afterEnd = skipPauseCommaAfter(tokens, i + 1);
          if (!hasAnyContentAfter(tokens, afterEnd)) {
            explicitTerminalPeriod = true;
          }
          i = afterEnd;
          continue;
        }
      }
    } else if (lang === 'fr') {
      const guarded = prevWord !== undefined && FR_DET_GUARD.has(prevWord.lower);
      if (!guarded) {
        const qi = matchPhrase(tokens, i, ['point', "d'interrogation"]);
        if (qi !== -1) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: '?', lower: '?' });
          i = skipPauseCommaAfter(tokens, qi);
          continue;
        }
        const ex = matchPhrase(tokens, i, ['point', "d'exclamation"]);
        if (ex !== -1) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: '!', lower: '!' });
          i = skipPauseCommaAfter(tokens, ex);
          continue;
        }
        const sc = matchPhrase(tokens, i, ['point', 'virgule'], true);
        if (sc !== -1) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: ';', lower: ';' });
          i = skipPauseCommaAfter(tokens, sc);
          continue;
        }
        const col = matchPhrase(tokens, i, ['deux', 'points'], true);
        if (col !== -1 && hasPrevContent) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: ':', lower: ':' });
          i = skipPauseCommaAfter(tokens, col);
          continue;
        }
        const np = matchPhrase(tokens, i, ['nouveau', 'paragraphe']);
        if (np !== -1) {
          trimTrailingSpaces(out);
          out.push({ kind: 'newline', raw: '\n\n', lower: '\n\n' });
          i = np;
          while (i < tokens.length && tokens[i]!.kind === 'space') i += 1;
          continue;
        }
        const nl =
          matchPhrase(tokens, i, ['retour', 'à', 'la', 'ligne']) !== -1
            ? matchPhrase(tokens, i, ['retour', 'à', 'la', 'ligne'])
            : matchPhrase(tokens, i, ['à', 'la', 'ligne']);
        if (nl !== -1) {
          trimTrailingSpaces(out);
          out.push({ kind: 'newline', raw: '\n', lower: '\n' });
          i = nl;
          while (i < tokens.length && tokens[i]!.kind === 'space') i += 1;
          continue;
        }
        if (tok.lower === 'virgule' && hasPrevContent) {
          const nextWord = findNextWord(tokens, i + 1);
          // Preserve decimal separator in e.g. "trois virgule cinq"
          const isDecimal =
            isNumericTokenForLang(prevWord, 'fr') && isNumericTokenForLang(nextWord, 'fr');
          if (!isDecimal) {
            trimPauseCommaBefore(out);
            trimTrailingSpaces(out);
            out.push({ kind: 'punct', raw: ',', lower: ',' });
            i = skipPauseCommaAfter(tokens, i + 1);
            continue;
          }
        }
      }
      if (tok.lower === 'point' && hasPrevContent) {
        const nextWord = findNextWord(tokens, i + 1);
        const blockedPrev = prevWord !== undefined && FR_POINT_GUARD.has(prevWord.lower);
        const blockedNext =
          nextWord !== undefined &&
          (nextWord.lower === 'de' ||
            nextWord.lower.startsWith("d'") ||
            nextWord.lower === 'sur' ||
            nextWord.lower === 'en' ||
            nextWord.lower === 'est' ||
            nextWord.lower === 'était');
        const atEndOrBreak =
          !hasAnyContentAfter(tokens, i + 1) ||
          isFollowedByNewlineCue(tokens, i + 1, 'fr') ||
          isSurroundedByPauseCommas(tokens, i, i + 1);
        if (!blockedPrev && !blockedNext && atEndOrBreak) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: '.', lower: '.' });
          const afterEnd = skipPauseCommaAfter(tokens, i + 1);
          if (!hasAnyContentAfter(tokens, afterEnd)) {
            explicitTerminalPeriod = true;
          }
          i = afterEnd;
          continue;
        }
      }
    } else if (lang === 'de') {
      const guarded = prevWord !== undefined && DE_DET_GUARD.has(prevWord.lower);
      if (!guarded) {
        if (tok.lower === 'fragezeichen' && hasPrevContent) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: '?', lower: '?' });
          i = skipPauseCommaAfter(tokens, i + 1);
          continue;
        }
        if (tok.lower === 'ausrufezeichen' && hasPrevContent) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: '!', lower: '!' });
          i = skipPauseCommaAfter(tokens, i + 1);
          continue;
        }
        if (tok.lower === 'semikolon' && hasPrevContent) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: ';', lower: ';' });
          i = skipPauseCommaAfter(tokens, i + 1);
          continue;
        }
        if (tok.lower === 'doppelpunkt' && hasPrevContent) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: ':', lower: ':' });
          i = skipPauseCommaAfter(tokens, i + 1);
          continue;
        }
        const np = matchPhrase(tokens, i, ['neuer', 'absatz']);
        if (np !== -1) {
          trimTrailingSpaces(out);
          out.push({ kind: 'newline', raw: '\n\n', lower: '\n\n' });
          i = np;
          while (i < tokens.length && tokens[i]!.kind === 'space') i += 1;
          continue;
        }
        const nl = matchPhrase(tokens, i, ['neue', 'zeile']);
        if (nl !== -1) {
          trimTrailingSpaces(out);
          out.push({ kind: 'newline', raw: '\n', lower: '\n' });
          i = nl;
          while (i < tokens.length && tokens[i]!.kind === 'space') i += 1;
          continue;
        }
        if (tok.lower === 'komma' && hasPrevContent) {
          const nextWord = findNextWord(tokens, i + 1);
          const isDecimal =
            isNumericTokenForLang(prevWord, 'de') && isNumericTokenForLang(nextWord, 'de');
          if (!isDecimal) {
            trimPauseCommaBefore(out);
            trimTrailingSpaces(out);
            out.push({ kind: 'punct', raw: ',', lower: ',' });
            i = skipPauseCommaAfter(tokens, i + 1);
            continue;
          }
        }
      }
      if (tok.lower === 'punkt' && hasPrevContent) {
        const blockedPrev = prevWord !== undefined && DE_PUNKT_GUARD.has(prevWord.lower);
        const atEndOrBreak =
          !hasAnyContentAfter(tokens, i + 1) ||
          isFollowedByNewlineCue(tokens, i + 1, 'de') ||
          isSurroundedByPauseCommas(tokens, i, i + 1);
        if (!blockedPrev && atEndOrBreak) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: '.', lower: '.' });
          const afterEnd = skipPauseCommaAfter(tokens, i + 1);
          if (!hasAnyContentAfter(tokens, afterEnd)) {
            explicitTerminalPeriod = true;
          }
          i = afterEnd;
          continue;
        }
      }
    } else if (lang === 'es') {
      const guarded = prevWord !== undefined && ES_DET_GUARD.has(prevWord.lower);
      if (!guarded) {
        const qi =
          matchPhrase(tokens, i, ['signo', 'de', 'interrogación']) !== -1
            ? matchPhrase(tokens, i, ['signo', 'de', 'interrogación'])
            : matchPhrase(tokens, i, ['signo', 'de', 'interrogacion']);
        if (qi !== -1) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: '?', lower: '?' });
          i = skipPauseCommaAfter(tokens, qi);
          continue;
        }
        const ex =
          matchPhrase(tokens, i, ['signo', 'de', 'exclamación']) !== -1
            ? matchPhrase(tokens, i, ['signo', 'de', 'exclamación'])
            : matchPhrase(tokens, i, ['signo', 'de', 'exclamacion']);
        if (ex !== -1) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: '!', lower: '!' });
          i = skipPauseCommaAfter(tokens, ex);
          continue;
        }
        const sc = matchPhrase(tokens, i, ['punto', 'y', 'coma']);
        if (sc !== -1 && hasPrevContent) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: ';', lower: ';' });
          i = skipPauseCommaAfter(tokens, sc);
          continue;
        }
        const col = matchPhrase(tokens, i, ['dos', 'puntos']);
        if (col !== -1 && hasPrevContent) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: ':', lower: ':' });
          i = skipPauseCommaAfter(tokens, col);
          continue;
        }
        const np =
          matchPhrase(tokens, i, ['nuevo', 'párrafo']) !== -1
            ? matchPhrase(tokens, i, ['nuevo', 'párrafo'])
            : matchPhrase(tokens, i, ['nuevo', 'parrafo']);
        if (np !== -1) {
          trimTrailingSpaces(out);
          out.push({ kind: 'newline', raw: '\n\n', lower: '\n\n' });
          i = np;
          while (i < tokens.length && tokens[i]!.kind === 'space') i += 1;
          continue;
        }
        const nl =
          matchPhrase(tokens, i, ['nueva', 'línea']) !== -1
            ? matchPhrase(tokens, i, ['nueva', 'línea'])
            : matchPhrase(tokens, i, ['nueva', 'linea']) !== -1
              ? matchPhrase(tokens, i, ['nueva', 'linea'])
              : matchPhrase(tokens, i, ['salto', 'de', 'línea']);
        if (nl !== -1) {
          trimTrailingSpaces(out);
          out.push({ kind: 'newline', raw: '\n', lower: '\n' });
          i = nl;
          while (i < tokens.length && tokens[i]!.kind === 'space') i += 1;
          continue;
        }
        if (tok.lower === 'coma' && hasPrevContent) {
          const nextWord = findNextWord(tokens, i + 1);
          const isDecimal =
            isNumericTokenForLang(prevWord, 'es') && isNumericTokenForLang(nextWord, 'es');
          if (!isDecimal) {
            trimPauseCommaBefore(out);
            trimTrailingSpaces(out);
            out.push({ kind: 'punct', raw: ',', lower: ',' });
            i = skipPauseCommaAfter(tokens, i + 1);
            continue;
          }
        }
      }
      if (tok.lower === 'punto' && hasPrevContent) {
        const nextWord = findNextWord(tokens, i + 1);
        const blockedPrev = prevWord !== undefined && ES_PUNTO_GUARD.has(prevWord.lower);
        const blockedNext =
          nextWord !== undefined &&
          (nextWord.lower === 'de' ||
            nextWord.lower === 'en' ||
            nextWord.lower === 'es' ||
            isNumericTokenForLang(nextWord, 'es'));
        const atEndOrBreak =
          !hasAnyContentAfter(tokens, i + 1) ||
          isFollowedByNewlineCue(tokens, i + 1, 'es') ||
          isSurroundedByPauseCommas(tokens, i, i + 1);
        if (!blockedPrev && !blockedNext && atEndOrBreak) {
          trimPauseCommaBefore(out);
          trimTrailingSpaces(out);
          out.push({ kind: 'punct', raw: '.', lower: '.' });
          const afterEnd = skipPauseCommaAfter(tokens, i + 1);
          if (!hasAnyContentAfter(tokens, afterEnd)) {
            explicitTerminalPeriod = true;
          }
          i = afterEnd;
          continue;
        }
      }
    }

    out.push(tok);
    i += 1;
  }

  return {
    text: out.map((t) => t.raw).join(''),
    explicitTerminalPeriod,
  };
}

/**
 * Normalizes spacing around punctuation and line breaks while preserving
 * ellipses, decimals, times, quotes, parentheses, and CJK typography.
 */
export function normalizeSpacingAndPunctuation(text: string, lang: string): string {
  // Normalize CRLF -> LF
  let s = text.replace(/\r\n?/g, '\n');

  // Collapse horizontal whitespace on each line and trim line edges
  const lines = s.split('\n').map((line) => line.replace(/[ \t\u00A0]+/g, ' ').trim());
  s = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (s.length === 0) return '';

  // Remove space before closing/attaching punctuation
  s = s.replace(/ +([,.;:?!)\]}])/g, '$1');
  // Remove space immediately after opening brackets / Spanish inverted marks
  s = s.replace(/([(\[{¿¡]) +/g, '$1');

  // Clean accidental duplicate punctuation (preserve ... and …)
  s = s.replace(/,([.!?;:])/g, '$1');
  s = s.replace(/,,+/g, ',');
  s = s.replace(/([?!])\./g, '$1');
  s = s.replace(/(?<!\.)\.\.(?!\.)/g, '.');

  if (isCjkLanguage(lang)) {
    // Strip stray ASCII spaces around fullwidth CJK punctuation
    s = s.replace(/ *([。、？！：；，]) */g, '$1');
    return s;
  }

  // Ensure a space after comma/semicolon/colon/question/exclamation when followed by a letter or vault char
  // Preserve decimals (3,5 / 3.5) and times (10:30).
  s = s.replace(/([,;:?!])([\p{L}\uE000-\uF8FF])/gu, '$1 $2');
  // Space after comma/semicolon before digit ONLY if not a decimal comma between digits (e.g. "1, 2" already has space, "3,5" has no space)
  s = s.replace(/([;?!])(\d)/g, '$1 $2');
  // Space after sentence period before a letter (skip decimals like 3.5 and ellipses ...)
  s = s.replace(/(?<!\.)\.([\p{L}\uE000-\uF8FF])/gu, (match, next: string, offset: number, full: string) => {
    // Don't split abbreviations like e.g. or i.e. or domain-like lowercase.lowercase
    const before = offset > 0 ? full[offset - 1] : '';
    const before2 = offset > 1 ? full[offset - 2] : '';
    if (before && /[a-z]/i.test(before) && (before2 === '.' || before2 === ' ' || offset === 1)) {
      if (next.toLowerCase() === 'g' || next.toLowerCase() === 'e' || next.toLowerCase() === 'm') {
        const after = full[offset + 2];
        if (after === '.') return match;
      }
    }
    return `. ${next}`;
  });

  // Normalize spaces around em-dash
  s = s.replace(/ *— */g, ' — ');

  return s.replace(/[ \t]{2,}/g, ' ').trim();
}
