import type { TokenVault } from './protect.js';

const PURE_FILLERS: Readonly<Record<string, ReadonlySet<string>>> = {
  en: new Set(['um', 'umm', 'ummm', 'uh', 'uhh', 'uhhh', 'uhm', 'erm', 'er']),
  fr: new Set(['euh', 'euhh', 'euhhh', 'heu', 'heuu', 'heuuu']),
  de: new Set(['äh', 'ähh', 'ähm', 'ähmm', 'öh', 'öhm']),
  es: new Set(['eh', 'ehh', 'ehm', 'em', 'emm']),
};

const REPAIR_START_WORDS: Readonly<Record<string, ReadonlySet<string>>> = {
  en: new Set(['sorry', 'oops', 'whoops', 'actually', 'wait', 'no', 'i', 'my', 'or']),
  fr: new Set(['pardon', 'désolé', 'désolée', 'enfin', 'en', 'je', 'ou', 'non']),
  de: new Set(['entschuldigung', 'sorry', 'ups', 'eigentlich', 'ich', 'oder', 'nein']),
  es: new Set(['perdón', 'perdona', 'perdone', 'quiero', 'mejor', 'o', 'en', 'no']),
};

const EN_LIKE_PREV_GUARD = new Set([
  'something', 'anything', 'nothing', 'things', 'stuff', 'looks', 'look', 'looked',
  'feels', 'feel', 'felt', 'sounds', 'sound', 'seems', 'seem', 'acts', 'more',
  'less', 'much', 'not', 'just', 'rather', 'quite',
]);

type TokKind = 'word' | 'space' | 'newline' | 'punct' | 'vault';

interface Tok {
  readonly kind: TokKind;
  readonly raw: string;
  readonly lower: string;
}

const WORD_PART_RE = /[\p{L}\p{M}\p{N}]/u;

function tokenize(text: string, vault: TokenVault): Tok[] {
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
    if (ch === '\n') {
      tokens.push({ kind: 'newline', raw: '\n', lower: '\n' });
      i += 1;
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
    if (WORD_PART_RE.test(ch) || (ch === '-' && i + 1 < text.length && /\d/.test(text[i + 1]!))) {
      let end = i + 1;
      while (end < text.length) {
        const c = text[end]!;
        if (WORD_PART_RE.test(c)) {
          end += 1;
        } else if (
          (c === "'" || c === '’') &&
          end + 1 < text.length &&
          WORD_PART_RE.test(text[end + 1]!)
        ) {
          end += 1;
        } else if (
          (c === '.' || c === ',' || c === ':') &&
          /\d/.test(text[end - 1]!) &&
          end + 1 < text.length &&
          /\d/.test(text[end + 1]!)
        ) {
          end += 1;
        } else if (c === '%' && /\d/.test(text[end - 1]!)) {
          end += 1;
          break;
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

function prevNonSpaceIdx(tokens: readonly Tok[], from: number): number {
  for (let i = from - 1; i >= 0; i -= 1) {
    if (tokens[i]!.kind !== 'space') return i;
  }
  return -1;
}

function nextNonSpaceIdx(tokens: readonly Tok[], from: number): number {
  for (let i = from; i < tokens.length; i += 1) {
    if (tokens[i]!.kind !== 'space') return i;
  }
  return -1;
}

function prevWord(tokens: readonly Tok[], from: number): Tok | undefined {
  for (let i = from - 1; i >= 0; i -= 1) {
    const t = tokens[i]!;
    if (t.kind === 'space' || (t.kind === 'punct' && t.raw === ',')) continue;
    return t.kind === 'word' ? t : undefined;
  }
  return undefined;
}

/**
 * Removes unambiguous vocal hesitations ("um", "uh", "erm", "euh", "ähm", "eh")
 * and conservative comma-bounded English parenthetical fillers (", you know,", ", like,").
 * Preserves "uh-huh", "uh-oh", "uh-uh", "ER", negation, and real verbs ("I like").
 */
export function cleanFillers(text: string, lang: string, vault: TokenVault): string {
  const fillers = PURE_FILLERS[lang];
  if (!fillers) return text;

  const repairStarts = REPAIR_START_WORDS[lang] ?? new Set<string>();
  const tokens = tokenize(text, vault);
  const out: Tok[] = [];

  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i]!;

    // Check English comma-bounded parenthetical fillers: ", you know," and ", like,"
    if (lang === 'en' && tok.kind === 'punct' && tok.raw === ',') {
      const n1 = nextNonSpaceIdx(tokens, i + 1);
      if (n1 !== -1 && tokens[n1]!.kind === 'word') {
        const w1 = tokens[n1]!.lower;
        // ", you know,"
        if (w1 === 'you') {
          const n2 = nextNonSpaceIdx(tokens, n1 + 1);
          const n3 = n2 !== -1 ? nextNonSpaceIdx(tokens, n2 + 1) : -1;
          if (
            n2 !== -1 &&
            tokens[n2]!.kind === 'word' &&
            tokens[n2]!.lower === 'know' &&
            n3 !== -1 &&
            tokens[n3]!.kind === 'punct' &&
            tokens[n3]!.raw === ','
          ) {
            i = n3 + 1;
            continue;
          }
        }
        // ", like,"
        if (w1 === 'like') {
          const n2 = nextNonSpaceIdx(tokens, n1 + 1);
          const prevW = prevWord(tokens, i);
          if (
            n2 !== -1 &&
            tokens[n2]!.kind === 'punct' &&
            tokens[n2]!.raw === ',' &&
            !(prevW && EN_LIKE_PREV_GUARD.has(prevW.lower))
          ) {
            i = n2 + 1;
            continue;
          }
        }
      }
    }

    if (tok.kind === 'word' && fillers.has(tok.lower)) {
      // Preserve all-caps acronym "ER"
      if (tok.raw === 'ER') {
        out.push(tok);
        i += 1;
        continue;
      }
      // Preserve hyphenated expressions ("uh-huh", "uh-oh", "uh-uh")
      const prevRaw = i > 0 ? tokens[i - 1] : undefined;
      const nextRaw = i + 1 < tokens.length ? tokens[i + 1] : undefined;
      if (
        (prevRaw?.kind === 'punct' && prevRaw.raw === '-') ||
        (nextRaw?.kind === 'punct' && nextRaw.raw === '-')
      ) {
        out.push(tok);
        i += 1;
        continue;
      }

      const prevOutIdx = prevNonSpaceIdx(out, out.length);
      const nextInIdx = nextNonSpaceIdx(tokens, i + 1);
      const hasCommaBefore = prevOutIdx !== -1 && out[prevOutIdx]!.kind === 'punct' && out[prevOutIdx]!.raw === ',';
      const hasCommaAfter = nextInIdx !== -1 && tokens[nextInIdx]!.kind === 'punct' && tokens[nextInIdx]!.raw === ',';
      const atSentenceStart =
        prevOutIdx === -1 ||
        out[prevOutIdx]!.kind === 'newline' ||
        (out[prevOutIdx]!.kind === 'punct' && '.!?'.includes(out[prevOutIdx]!.raw));

      if (hasCommaBefore && hasCommaAfter) {
        // Keep one comma only if followed by a repair cue (e.g. "40, um, sorry, 14" -> "40, sorry, 14")
        const afterCommaIdx = nextNonSpaceIdx(tokens, nextInIdx + 1);
        const afterCommaTok = afterCommaIdx !== -1 ? tokens[afterCommaIdx] : undefined;
        const keepComma =
          afterCommaTok !== undefined &&
          afterCommaTok.kind === 'word' &&
          repairStarts.has(afterCommaTok.lower);
        if (!keepComma) {
          out.splice(prevOutIdx, out.length - prevOutIdx);
          if (out.length > 0 && out[out.length - 1]!.kind !== 'space') {
            out.push({ kind: 'space', raw: ' ', lower: ' ' });
          }
        }
        i = nextInIdx + 1;
        continue;
      }

      if (atSentenceStart && hasCommaAfter) {
        i = nextInIdx + 1;
        while (i < tokens.length && tokens[i]!.kind === 'space') i += 1;
        continue;
      }

      if (hasCommaBefore) {
        // E.g. "hello, um." or "hello, um world"
        out.splice(prevOutIdx, out.length - prevOutIdx);
        i += 1;
        continue;
      }

      if (hasCommaAfter) {
        // E.g. "hello um, world"
        i = nextInIdx + 1;
        continue;
      }

      // Bare hesitation between words
      i += 1;
      if (out.length > 0 && out[out.length - 1]!.kind === 'space') {
        while (i < tokens.length && tokens[i]!.kind === 'space') i += 1;
      }
      continue;
    }

    out.push(tok);
    i += 1;
  }

  // If only punctuation/whitespace remains after stripping fillers, return empty string.
  const hasRealContent = out.some((t) => t.kind === 'word' || t.kind === 'vault');
  if (!hasRealContent) return '';

  return out.map((t) => t.raw).join('');
}

const STUTTER_WORDS: Readonly<Record<string, ReadonlySet<string>>> = {
  en: new Set([
    'the', 'a', 'an', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'as',
    'and', 'or', 'but', 'if', 'i', 'we', 'you', 'he', 'she', 'it', 'they', 'my', 'our',
    'your', 'their', 'his', 'her', 'this', 'these', 'those', 'was', 'were', 'are', 'am',
    'will', 'would', 'should', 'could', 'has', 'have', 'been',
  ]),
  fr: new Set([
    'le', 'la', 'les', 'un', 'une', 'des', 'de', 'du', 'au', 'aux', 'à', 'et', 'ou',
    'mais', 'je', 'tu', 'il', 'elle', 'on', 'nous', 'vous', 'ils', 'elles', 'ce',
    'cette', 'ces', 'en', 'dans', 'sur', 'pour', 'par', 'avec',
  ]),
  de: new Set([
    'der', 'die', 'das', 'ein', 'eine', 'und', 'oder', 'aber', 'ich', 'du', 'er',
    'sie', 'es', 'wir', 'ihr', 'in', 'im', 'an', 'am', 'auf', 'für', 'mit', 'von',
    'zu', 'zum', 'zur',
  ]),
  es: new Set([
    'el', 'la', 'los', 'las', 'un', 'una', 'de', 'del', 'al', 'y', 'o', 'pero',
    'en', 'con', 'por', 'para', 'yo', 'tú', 'él', 'ella', 'nosotros', 'ellos',
    'que', 'se', 'me', 'te', 'le',
  ]),
};

/**
 * Cleans accidental unpunctuated repeats of function words ("the the", "I I", "we we")
 * while preserving repeated emphasis ("very very", "really, really", "no, no, no")
 * and grammatical doubles ("that that", "had had", "is is").
 */
function cleanStutters(tokens: Tok[], lang: string): Tok[] {
  const stutterSet = STUTTER_WORDS[lang];
  if (!stutterSet) return tokens;

  const out: Tok[] = [];
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.kind === 'word' && stutterSet.has(tok.lower)) {
      out.push(tok);
      let next = i + 1;
      while (
        next + 1 < tokens.length &&
        tokens[next]!.kind === 'space' &&
        tokens[next + 1]!.kind === 'word' &&
        tokens[next + 1]!.lower === tok.lower
      ) {
        next += 2;
      }
      i = next;
      continue;
    }
    out.push(tok);
    i += 1;
  }

  return out;
}

// --- Self-Correction Cleanup ---

interface RepairCueDef {
  readonly words: readonly string[];
  readonly strength: 'strong' | 'moderate' | 'comma-same-cat';
  readonly kind: 'apology' | 'mean' | 'actually' | 'other';
}

const REPAIR_CUES: Readonly<Record<string, readonly RepairCueDef[]>> = {
  en: [
    { words: ['no', 'sorry'], strength: 'strong', kind: 'apology' },
    { words: ['sorry', 'no'], strength: 'strong', kind: 'apology' },
    { words: ['no', 'wait'], strength: 'strong', kind: 'other' },
    { words: ['wait', 'no'], strength: 'strong', kind: 'other' },
    { words: ['my', 'bad'], strength: 'strong', kind: 'apology' },
    { words: ['or', 'rather'], strength: 'strong', kind: 'other' },
    { words: ['i', 'mean'], strength: 'strong', kind: 'mean' },
    { words: ['no', 'actually'], strength: 'moderate', kind: 'actually' },
    { words: ['actually', 'no'], strength: 'moderate', kind: 'actually' },
    { words: ['sorry'], strength: 'strong', kind: 'apology' },
    { words: ['oops'], strength: 'strong', kind: 'other' },
    { words: ['whoops'], strength: 'strong', kind: 'other' },
    { words: ['actually'], strength: 'moderate', kind: 'actually' },
    { words: ['wait'], strength: 'comma-same-cat', kind: 'other' },
    { words: ['no'], strength: 'comma-same-cat', kind: 'other' },
  ],
  fr: [
    { words: ['je', 'veux', 'dire'], strength: 'strong', kind: 'mean' },
    { words: ['ou', 'plutôt'], strength: 'strong', kind: 'other' },
    { words: ['non', 'pardon'], strength: 'strong', kind: 'apology' },
    { words: ['non', 'plutôt'], strength: 'strong', kind: 'other' },
    { words: ['en', 'fait'], strength: 'moderate', kind: 'actually' },
    { words: ['pardon'], strength: 'strong', kind: 'apology' },
    { words: ['désolé'], strength: 'strong', kind: 'apology' },
    { words: ['désolée'], strength: 'strong', kind: 'apology' },
    { words: ['non'], strength: 'comma-same-cat', kind: 'other' },
  ],
  de: [
    { words: ['ich', 'meine'], strength: 'strong', kind: 'mean' },
    { words: ['oder', 'besser'], strength: 'strong', kind: 'other' },
    { words: ['nein', 'warte'], strength: 'strong', kind: 'other' },
    { words: ['entschuldigung'], strength: 'strong', kind: 'apology' },
    { words: ['sorry'], strength: 'strong', kind: 'apology' },
    { words: ['ups'], strength: 'strong', kind: 'other' },
    { words: ['eigentlich'], strength: 'moderate', kind: 'actually' },
    { words: ['nein'], strength: 'comma-same-cat', kind: 'other' },
  ],
  es: [
    { words: ['quiero', 'decir'], strength: 'strong', kind: 'mean' },
    { words: ['mejor', 'dicho'], strength: 'strong', kind: 'other' },
    { words: ['o', 'mejor'], strength: 'strong', kind: 'other' },
    { words: ['no', 'espera'], strength: 'strong', kind: 'other' },
    { words: ['en', 'realidad'], strength: 'moderate', kind: 'actually' },
    { words: ['perdón'], strength: 'strong', kind: 'apology' },
    { words: ['perdona'], strength: 'strong', kind: 'apology' },
    { words: ['perdone'], strength: 'strong', kind: 'apology' },
    { words: ['no'], strength: 'comma-same-cat', kind: 'other' },
  ],
};

const APOLOGY_PREV_GUARD = new Set([
  "i'm", 'am', 'is', 'are', 'was', 'were', 'be', 'feel', 'felt', 'feeling',
  'so', 'very', 'really', 'truly', 'deeply', 'not', 'never', 'say', 'said',
  'tell', 'told', 'suis', 'bin', 'mir', 'estoy', 'lo', 'siento',
]);

const APOLOGY_NEXT_GUARD = new Set([
  'for', 'about', 'to', 'that', 'if', 'i', 'we', 'you', 'he', 'she', 'they',
  'pour', 'de', 'für', 'por', 'que',
]);

const MEAN_PREV_GUARD = new Set([
  'do', 'did', 'does', 'what', "didn't", "don't", 'if', 'when', 'que', 'was',
]);

const MEAN_NEXT_GUARD = new Set(['it', 'that', 'to', 'nothing', 'well', 'business']);

const NEGATION_WORDS = new Set([
  'not', 'no', 'never', "don't", "doesn't", "didn't", "isn't", "aren't",
  "wasn't", "weren't", "can't", "cannot", "won't", "wouldn't", "shouldn't",
  'non', 'ne', 'pas', 'jamais', 'nein', 'nicht', 'nie', 'nunca',
]);

const NON_REPLACEABLE_WORDS = new Set([
  ...NEGATION_WORDS,
  'the', 'a', 'an', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'by',
  'and', 'or', 'but', 'if', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'le', 'la', 'les', 'un', 'une', 'de', 'du', 'au', 'et', 'ou',
  'der', 'die', 'das', 'ein', 'eine', 'und', 'oder',
  'el', 'la', 'los', 'las', 'un', 'una', 'y', 'o',
]);

const ANCHOR_WORDS = new Set([
  'to', 'on', 'in', 'at', 'for', 'with', 'from', 'by', 'of', 'into', 'about',
  'the', 'a', 'an', 'my', 'our', 'your', 'this', 'that', 'these', 'those',
  'set', 'use', 'open', 'send', 'check', 'meet', 'call', 'make', 'run', 'put',
  'à', 'de', 'sur', 'dans', 'pour', 'avec', 'le', 'la', 'les', 'au',
  'auf', 'mit', 'für', 'am', 'im', 'an', 'zu', 'der', 'die', 'das',
  'en', 'con', 'para', 'por', 'el', 'la', 'los', 'las', 'al',
]);

const DAYS = new Set([
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche',
  'montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag', 'sonntag',
  'lunes', 'martes', 'miércoles', 'miercoles', 'jueves', 'viernes', 'sábado', 'sabado', 'domingo',
]);

const MONTHS = new Set([
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
  'september', 'october', 'november', 'december',
  'janvier', 'février', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet',
  'août', 'aout', 'septembre', 'octobre', 'novembre', 'décembre', 'decembre',
  'januar', 'februar', 'märz', 'maerz', 'juni', 'juli', 'oktober', 'dezember',
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
  'septiembre', 'octubre', 'noviembre', 'diciembre',
]);

const SMALL_NUMBER_WORDS: Readonly<Record<string, string>> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  zéro: '0', deux: '2', trois: '3', quatre: '4', cinq: '5', sept: '7', huit: '8', neuf: '9',
  null: '0', eins: '1', zwei: '2', drei: '3', vier: '4', fünf: '5', sechs: '6', sieben: '7', acht: '8', neun: '9',
  cero: '0', uno: '1', dos: '2', tres: '3', cuatro: '4', cinco: '5', seis: '6', siete: '7', ocho: '8', nueve: '9',
};

type SemanticCategory = 'number' | 'day' | 'month' | 'protected' | 'proper';

function classifyToken(tok: Tok, isClauseStart: boolean, vault: TokenVault): SemanticCategory | undefined {
  if (tok.kind === 'vault') {
    const entry = vault.get(tok.raw);
    return entry ? 'protected' : undefined;
  }
  if (tok.kind !== 'word') return undefined;
  if (/^-?\d+(?:[.,:]\d+)?%?$/.test(tok.raw)) return 'number';
  if (tok.lower in SMALL_NUMBER_WORDS) return 'number';
  if (DAYS.has(tok.lower)) return 'day';
  if (MONTHS.has(tok.lower)) return 'month';
  if (!isClauseStart && /^\p{Lu}\p{Ll}+$/u.test(tok.raw)) return 'proper';
  return undefined;
}

function isSentenceBoundaryPunct(tok: Tok): boolean {
  if (tok.kind === 'newline') return true;
  if (tok.kind !== 'punct') return false;
  return tok.raw === '.' || tok.raw === '!' || tok.raw === '?' || tok.raw === ';' || tok.raw === ':' || tok.raw === '...' || tok.raw === '…';
}

function matchCueWords(tokens: readonly Tok[], startIdx: number, words: readonly string[]): number {
  let idx = startIdx;
  for (let w = 0; w < words.length; w += 1) {
    if (w > 0) {
      if (idx >= tokens.length) return -1;
      if (tokens[idx]!.kind === 'space') {
        idx += 1;
      } else if (tokens[idx]!.kind === 'punct' && tokens[idx]!.raw === ',') {
        idx += 1;
        while (idx < tokens.length && tokens[idx]!.kind === 'space') idx += 1;
      } else {
        return -1;
      }
    }
    const t = tokens[idx];
    if (!t || t.kind !== 'word' || t.lower !== words[w]) return -1;
    idx += 1;
  }
  return idx;
}

function collectClauseWordIndices(tokens: readonly Tok[], from: number, direction: -1 | 1, limit: number): number[] {
  const result: number[] = [];
  let i = from;
  while (i >= 0 && i < tokens.length && result.length < limit) {
    const t = tokens[i]!;
    if (isSentenceBoundaryPunct(t)) break;
    if (t.kind === 'word' || t.kind === 'vault') {
      result.push(i);
    }
    i += direction;
  }
  if (direction === -1) result.reverse();
  return result;
}

/**
 * Cleans conservative local self-corrections such as:
 * - "Set the timeout to 40, sorry, 14 seconds" -> "Set the timeout to 14 seconds"
 * - "Meet on Monday, actually Tuesday" -> "Meet on Tuesday"
 * - "Send it to Dell, sorry, to Kris" -> "Send it to Kris"
 * Never deletes apologies ("I'm sorry"), negation ("Do not delete"), or unanchored clauses.
 */
export function cleanRepairs(text: string, lang: string, vault: TokenVault): string {
  const cueDefs = REPAIR_CUES[lang];
  if (!cueDefs) return text;

  // Read each cue once. Corrections can revise the last few words in the output
  // without rescanning or copying the rest of a long meeting after every edit.
  const tokens = cleanStutters(tokenize(text, vault), lang);
  const out: Tok[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    out.push(tokens[i]!);
    if (tokens[i]!.kind !== 'word') continue;

    let matchedCue: RepairCueDef | undefined;
    let cueEnd = -1;
    for (const def of cueDefs) {
      const end = matchCueWords(tokens, i, def.words);
      if (end !== -1) {
        matchedCue = def;
        cueEnd = end;
        break;
      }
    }
    if (!matchedCue || cueEnd === -1) continue;

    // Inspect tokens immediately before and after the cue (skipping spaces and commas)
    const prevIdx = prevNonSpaceIdx(out, out.length - 1);
    const hasCommaBefore = prevIdx !== -1 && out[prevIdx]!.kind === 'punct' && out[prevIdx]!.raw === ',';
    const beforeSearchStart = hasCommaBefore ? prevIdx - 1 : out.length - 2;
    const beforeWords = collectClauseWordIndices(out, beforeSearchStart, -1, 6);
    if (beforeWords.length === 0) continue;

    const nextIdx = nextNonSpaceIdx(tokens, cueEnd);
    const hasCommaAfter = nextIdx !== -1 && tokens[nextIdx]!.kind === 'punct' && tokens[nextIdx]!.raw === ',';
    const afterSearchStart = hasCommaAfter ? nextIdx + 1 : cueEnd;
    const afterWords = collectClauseWordIndices(tokens, afterSearchStart, 1, 6);
    if (afterWords.length === 0) continue;

    // Both searches stop at sentence boundaries and the cue can contain only words, spaces and commas.
    const lastBeforeIdx = beforeWords[beforeWords.length - 1]!;
    const firstAfterIdx = afterWords[0]!;
    const lastBeforeTok = out[lastBeforeIdx]!;
    const firstAfterTok = tokens[firstAfterIdx]!;

    // Apply guards specific to cue kind
    if (matchedCue.kind === 'apology') {
      if (lastBeforeTok.kind === 'word' && APOLOGY_PREV_GUARD.has(lastBeforeTok.lower)) continue;
      const repeatedAnchor = hasCommaBefore && hasCommaAfter && beforeWords.length >= 2 &&
        out[beforeWords.at(-2)!]!.lower === firstAfterTok.lower && ANCHOR_WORDS.has(firstAfterTok.lower);
      if (!repeatedAnchor && firstAfterTok.kind === 'word' && APOLOGY_NEXT_GUARD.has(firstAfterTok.lower)) continue;
    }
    if (matchedCue.kind === 'mean') {
      if (lastBeforeTok.kind === 'word' && MEAN_PREV_GUARD.has(lastBeforeTok.lower)) continue;
      if (firstAfterTok.kind === 'word' && MEAN_NEXT_GUARD.has(firstAfterTok.lower)) continue;
      if (!hasCommaBefore) continue;
    }
    if (matchedCue.kind === 'actually') {
      if (lastBeforeTok.kind === 'word' && NEGATION_WORDS.has(lastBeforeTok.lower)) continue;
    }

    // Check clause start for proper-noun classification
    const firstBeforeClauseStart =
      beforeWords.length === 1 &&
      (prevNonSpaceIdx(out, lastBeforeIdx) === -1 ||
        isSentenceBoundaryPunct(out[prevNonSpaceIdx(out, lastBeforeIdx)]!));

    const catBefore = classifyToken(lastBeforeTok, firstBeforeClauseStart, vault);
    const catAfter = classifyToken(firstAfterTok, false, vault);

    // Strategy 1: Repeated-anchor restart (e.g. "to Dell, sorry, to Kris", "on Monday, actually on Tuesday")
    if (matchedCue.strength !== 'comma-same-cat' && (hasCommaBefore || matchedCue.strength === 'strong')) {
      let anchorReplaceFrom = -1;
      // Try multi-word anchor (length 3, 2) then single-word grammatical anchor (length 1)
      for (let anchorLen = Math.min(3, beforeWords.length, afterWords.length); anchorLen >= 1; anchorLen -= 1) {
        for (let bPos = beforeWords.length - anchorLen; bPos >= 0; bPos -= 1) {
          let allMatch = true;
          for (let m = 0; m < anchorLen; m += 1) {
            const bt = out[beforeWords[bPos + m]!]!;
            const at = tokens[afterWords[m]!]!;
            if (bt.kind !== at.kind || bt.lower !== at.lower) {
              allMatch = false;
              break;
            }
          }
          if (!allMatch) continue;
          // Must actually replace something between the anchor and the cue
          const replacedCount = beforeWords.length - (bPos + anchorLen);
          if (replacedCount === 0 || beforeWords.slice(bPos).some(pos => NEGATION_WORDS.has(out[pos]!.lower))) continue;
          if (anchorLen === 1) {
            const anchorTok = out[beforeWords[bPos]!]!;
            if (anchorTok.kind !== 'word' || !ANCHOR_WORDS.has(anchorTok.lower)) continue;
            if (afterWords.length < 2) continue;
          }
          anchorReplaceFrom = beforeWords[bPos]!;
          break;
        }
        if (anchorReplaceFrom !== -1) break;
      }

      if (anchorReplaceFrom !== -1) {
        // Preserve initial capitalization if we replaced the very start of a sentence
        const replacedFirst = out[anchorReplaceFrom]!;
        if (
          replacedFirst.kind === 'word' &&
          /^\p{Lu}/u.test(replacedFirst.raw) &&
          tokens[firstAfterIdx]?.kind === 'word' &&
          /^\p{Ll}/u.test(tokens[firstAfterIdx]!.raw)
        ) {
          const firstRaw = tokens[firstAfterIdx]!.raw;
          const cap = firstRaw[0]!.toUpperCase() + firstRaw.slice(1);
          tokens[firstAfterIdx] = { kind: 'word', raw: cap, lower: tokens[firstAfterIdx]!.lower };
        }
        out.length = anchorReplaceFrom;
        i = firstAfterIdx - 1;
        continue;
      }
    }

    // Strategy 2: Same-category local token replacement ("40, sorry, 14", "Monday, actually Tuesday", "5, no, 10")
    const commaSameCatOk =
      matchedCue.strength !== 'comma-same-cat' || (hasCommaBefore && hasCommaAfter);
    const moderatePauseOk =
      matchedCue.strength !== 'moderate' || hasCommaBefore || (catBefore === 'number' && catAfter === 'number');

    if (catBefore !== undefined && catBefore === catAfter && commaSameCatOk && moderatePauseOk) {
      // If replacing a digit number with a small number word ("14, sorry, five"), format as digit ("5")
      if (
        catBefore === 'number' &&
        /^-?\d/.test(lastBeforeTok.raw) &&
        firstAfterTok.kind === 'word' &&
        firstAfterTok.lower in SMALL_NUMBER_WORDS
      ) {
        const digitStr = SMALL_NUMBER_WORDS[firstAfterTok.lower]!;
        tokens[firstAfterIdx] = { kind: 'word', raw: digitStr, lower: digitStr };
      }
      out.length = lastBeforeIdx;
      i = firstAfterIdx - 1;
      continue;
    }

    // Strategy 3: Strong-cue single-word fallback when comma-paused ("green, sorry, blue")
    if (
      matchedCue.strength === 'strong' &&
      hasCommaBefore &&
      (lastBeforeTok.kind === 'word' || lastBeforeTok.kind === 'vault') &&
      (firstAfterTok.kind === 'word' || firstAfterTok.kind === 'vault') &&
      !(lastBeforeTok.kind === 'word' && NON_REPLACEABLE_WORDS.has(lastBeforeTok.lower)) &&
      !(firstAfterTok.kind === 'word' && NON_REPLACEABLE_WORDS.has(firstAfterTok.lower))
    ) {
      // Avoid replacing across a verb phrase if the token right after looks like a new subject+verb clause
      if (
        firstAfterTok.kind === 'word' &&
        (firstAfterTok.lower === 'i' || firstAfterTok.lower === 'we' || firstAfterTok.lower === 'it')
      ) {
        continue;
      }
      out.length = lastBeforeIdx;
      i = firstAfterIdx - 1;
    }
  }
  return out.map((t) => t.raw).join('');
}
