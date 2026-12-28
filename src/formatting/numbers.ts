import type { TokenVault } from './protect.js';

type TokKind = 'word' | 'space' | 'punct' | 'vault';

interface Tok {
  readonly kind: TokKind;
  readonly raw: string;
  readonly lower: string;
}

const WORD_CHAR_RE = /[\p{L}\p{M}\p{N}]/u;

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
    if (WORD_CHAR_RE.test(ch)) {
      let end = i + 1;
      while (end < text.length) {
        const c = text[end]!;
        if (WORD_CHAR_RE.test(c)) {
          end += 1;
        } else if ((c === "'" || c === '’') && end + 1 < text.length && WORD_CHAR_RE.test(text[end + 1]!)) {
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
    tokens.push({ kind: 'punct', raw: ch, lower: ch });
    i += 1;
  }
  return tokens;
}

const EN_UNITS: Readonly<Record<string, number>> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
};

const EN_TEENS: Readonly<Record<string, number>> = {
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};

const EN_TENS: Readonly<Record<string, number>> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

const EN_ONE_SAFE_UNITS = new Set([
  'second', 'seconds', 'sec', 'secs', 'ms', 'millisecond', 'milliseconds',
  'minute', 'minutes', 'min', 'mins', 'hour', 'hours', 'hr', 'hrs',
  'px', 'pixel', 'pixels', 'byte', 'bytes', 'kb', 'mb', 'gb', 'tb',
  'hz', 'khz', 'mhz', 'ghz', 'fps', 'rpm', 'cm', 'mm', 'km', 'kg', 'mg',
  'lb', 'lbs', 'oz', 'ft', 'mile', 'miles', 'degree', 'degrees',
  'dollar', 'dollars', 'euro', 'euros', 'pound', 'pounds', 'cent', 'cents',
  'percent',
]);

const EN_SMALL_NUM_UNITS = new Set([
  ...EN_ONE_SAFE_UNITS,
  'day', 'days', 'week', 'weeks', 'month', 'months', 'year', 'years',
  'retry', 'retries', 'attempt', 'attempts', 'item', 'items', 'step', 'steps',
  'file', 'files', 'line', 'lines', 'error', 'errors', 'warning', 'warnings',
  'user', 'users', 'tab', 'tabs', 'window', 'windows', 'thread', 'threads',
  'worker', 'workers', 'node', 'nodes', 'port', 'ports', 'core', 'cores',
]);

const EN_NUMERIC_LABELS = new Set([
  'port', 'step', 'version', 'v', 'line', 'lines', 'page', 'chapter', 'section',
  'item', 'level', 'tier', 'phase', 'stage', 'pr', 'issue', 'number', 'node',
  'room', 'floor', 'gate', 'code', 'status', 'exit', 'timeout', 'retry', 'retries',
  'limit', 'count', 'size', 'index', 'id', 'part', 'option', 'rule', 'test', 'pass',
  'run', 'error', 'build', 'pin', 'ext', 'extension', 'flight', 'channel',
]);

const EN_CODE_LABELS = new Set([
  'port', 'error', 'status', 'code', 'pin', 'ext', 'extension', 'room', 'flight',
  'channel', 'build', 'number',
]);

const EN_LARGE_SCALES = new Set(['million', 'billion', 'trillion']);

const EN_REPAIR_CUES = new Set(['sorry', 'oops', 'whoops', 'actually', 'wait', 'no']);

function nextWordToken(tokens: readonly Tok[], fromIndex: number): { tok: Tok; index: number } | undefined {
  let idx = fromIndex;
  while (idx < tokens.length && tokens[idx]!.kind === 'space') idx += 1;
  const tok = tokens[idx];
  if (tok && tok.kind === 'word') return { tok, index: idx };
  return undefined;
}

function prevWordToken(tokens: readonly Tok[], fromIndex: number): { tok: Tok; index: number } | undefined {
  let idx = fromIndex - 1;
  while (idx >= 0 && tokens[idx]!.kind === 'space') idx -= 1;
  const tok = tokens[idx];
  if (tok && tok.kind === 'word') return { tok, index: idx };
  return undefined;
}

function enSingleWordValue(lower: string): number | undefined {
  if (lower in EN_UNITS) return EN_UNITS[lower];
  if (lower in EN_TEENS) return EN_TEENS[lower];
  if (lower in EN_TENS) return EN_TENS[lower];
  return undefined;
}

function isNextSeparatedBySpaceOrHyphen(tokens: readonly Tok[], idx: number): number {
  if (idx >= tokens.length) return -1;
  const t = tokens[idx]!;
  if (t.kind === 'space') return idx + 1;
  if (t.kind === 'punct' && t.raw === '-') return idx + 1;
  return -1;
}

interface ParsedNumber {
  readonly value: number;
  readonly endIndex: number; // exclusive index in tokens
  readonly wordCount: number;
  readonly hadScaleOrCompound: boolean;
  readonly leadingA: boolean;
}

function parseEnglishCardinal(tokens: readonly Tok[], start: number): ParsedNumber | undefined {
  let idx = start;
  let total = 0;
  let current = 0;
  let wordCount = 0;
  let hadAny = false;
  let hadScaleOrCompound = false;
  let leadingA = false;
  let lastKind: 'none' | 'unit' | 'teen' | 'ten' | 'hundred' | 'thousand' = 'none';

  // Optional "a hundred" / "a thousand"
  if (tokens[idx]?.kind === 'word' && tokens[idx]!.lower === 'a') {
    const afterA = nextWordToken(tokens, idx + 1);
    if (afterA && (afterA.tok.lower === 'hundred' || afterA.tok.lower === 'thousand')) {
      current = 1;
      leadingA = true;
      hadAny = true;
      wordCount = 1;
      lastKind = 'unit';
      idx += 1;
    } else {
      return undefined;
    }
  }

  while (idx < tokens.length) {
    let probe = idx;
    let sawAnd = false;
    if (wordCount > 0) {
      const nextPos = isNextSeparatedBySpaceOrHyphen(tokens, probe);
      if (nextPos === -1) break;
      probe = nextPos;
      // Allow "and" only after hundred or thousand (e.g. "two hundred and fifty", NOT "ten and twenty")
      if (
        tokens[probe]?.kind === 'word' &&
        tokens[probe]!.lower === 'and' &&
        (lastKind === 'hundred' || lastKind === 'thousand')
      ) {
        const afterAnd = nextWordToken(tokens, probe + 1);
        if (!afterAnd) break;
        probe = afterAnd.index;
        sawAnd = true;
      }
    }

    const tok = tokens[probe];
    if (!tok || tok.kind !== 'word') break;
    const lower = tok.lower;

    if (lower in EN_UNITS) {
      const val = EN_UNITS[lower]!;
      if (lastKind === 'unit' || lastKind === 'teen') break;
      if (lastKind === 'ten' && val === 0) break;
      current += val;
      if (lastKind === 'ten' || lastKind === 'hundred' || lastKind === 'thousand') {
        hadScaleOrCompound = true;
      }
      lastKind = 'unit';
      hadAny = true;
      wordCount += 1;
      idx = probe + 1;
      continue;
    }

    if (lower in EN_TEENS) {
      if (lastKind !== 'none' && lastKind !== 'hundred' && lastKind !== 'thousand') break;
      current += EN_TEENS[lower]!;
      if (lastKind !== 'none') hadScaleOrCompound = true;
      lastKind = 'teen';
      hadAny = true;
      wordCount += 1;
      idx = probe + 1;
      continue;
    }

    if (lower in EN_TENS) {
      if (lastKind !== 'none' && lastKind !== 'hundred' && lastKind !== 'thousand') break;
      current += EN_TENS[lower]!;
      if (lastKind !== 'none') hadScaleOrCompound = true;
      lastKind = 'ten';
      hadAny = true;
      wordCount += 1;
      idx = probe + 1;
      continue;
    }

    if (lower === 'hundred' && !sawAnd) {
      if (lastKind === 'none' || lastKind === 'hundred') break;
      if (current === 0) current = 1;
      current *= 100;
      hadScaleOrCompound = true;
      lastKind = 'hundred';
      hadAny = true;
      wordCount += 1;
      idx = probe + 1;
      continue;
    }

    if (lower === 'thousand' && !sawAnd) {
      if (lastKind === 'none' || lastKind === 'thousand') break;
      if (current === 0) current = 1;
      total += current * 1000;
      current = 0;
      hadScaleOrCompound = true;
      lastKind = 'thousand';
      hadAny = true;
      wordCount += 1;
      idx = probe + 1;
      continue;
    }

    break;
  }

  if (!hadAny) return undefined;
  return {
    value: total + current,
    endIndex: idx,
    wordCount,
    hadScaleOrCompound,
    leadingA,
  };
}

function tryParseEnglishDigitSequence(
  tokens: readonly Tok[],
  start: number,
  afterCodeLabel: boolean,
): { formatted: string; endIndex: number } | undefined {
  // Handle "port eighty eighty" -> "port 8080"
  if (afterCodeLabel) {
    const first = tokens[start];
    if (first && first.kind === 'word' && first.lower in EN_TENS) {
      const next = nextWordToken(tokens, start + 1);
      if (next && (next.tok.lower in EN_TENS || next.tok.lower in EN_TEENS)) {
        const v1 = EN_TENS[first.lower]!;
        const v2 = enSingleWordValue(next.tok.lower)!;
        return { formatted: `${v1}${v2}`, endIndex: next.index + 1 };
      }
    }
  }

  const digits: string[] = [];
  let idx = start;
  let hasZero = false;
  while (idx < tokens.length) {
    let probe = idx;
    if (digits.length > 0) {
      if (tokens[probe]?.kind !== 'space') break;
      probe += 1;
    }
    const tok = tokens[probe];
    if (!tok || tok.kind !== 'word') break;
    if (tok.lower in EN_UNITS) {
      const d = EN_UNITS[tok.lower]!;
      if (d === 0) hasZero = true;
      digits.push(String(d));
      idx = probe + 1;
      continue;
    }
    if (tok.lower === 'oh' && digits.length > 0 && afterCodeLabel) {
      hasZero = true;
      digits.push('0');
      idx = probe + 1;
      continue;
    }
    break;
  }

  // Trigger on 3+ spoken digits when either preceded by code label (port/error/status/code)
  // or containing an explicit "zero" (e.g. "four zero four" -> "404", "eight zero eight zero" -> "8080").
  if (digits.length >= 3 && (afterCodeLabel || hasZero)) {
    return { formatted: digits.join(''), endIndex: idx };
  }
  return undefined;
}

function tryParseEnglishYear(
  tokens: readonly Tok[],
  start: number,
): { formatted: string; endIndex: number } | undefined {
  const first = tokens[start];
  if (!first || first.kind !== 'word') return undefined;
  if (first.lower !== 'nineteen' && first.lower !== 'twenty') return undefined;
  const century = first.lower === 'nineteen' ? 19 : 20;

  if (tokens[start + 1]?.kind !== 'space') return undefined;
  const second = tokens[start + 2];
  if (!second || second.kind !== 'word') return undefined;

  // "twenty oh eight" -> 2008
  if (second.lower === 'oh') {
    if (tokens[start + 3]?.kind === 'space' && tokens[start + 4]?.kind === 'word') {
      const unit = EN_UNITS[tokens[start + 4]!.lower];
      if (unit !== undefined && unit >= 1 && unit <= 9) {
        return { formatted: `${century}0${unit}`, endIndex: start + 5 };
      }
    }
    return undefined;
  }

  // "twenty fourteen" -> 2014, "twenty twenty six" -> 2026, "nineteen ninety nine" -> 1999
  if (second.lower in EN_TEENS) {
    const val = EN_TEENS[second.lower]!;
    return { formatted: `${century}${val}`, endIndex: start + 3 };
  }
  if (second.lower in EN_TENS) {
    const tens = EN_TENS[second.lower]!;
    let end = start + 3;
    let val = tens;
    if (tokens[end]?.kind === 'space' || (tokens[end]?.kind === 'punct' && tokens[end]!.raw === '-')) {
      const third = tokens[end + 1];
      if (third && third.kind === 'word' && third.lower in EN_UNITS && EN_UNITS[third.lower]! >= 1) {
        val += EN_UNITS[third.lower]!;
        end += 2;
      }
    }
    // Avoid turning "twenty twenty vision" into "2020 vision"
    const after = nextWordToken(tokens, end);
    if (century === 20 && val === 20 && after?.tok.lower === 'vision') return undefined;
    return { formatted: `${century}${val}`, endIndex: end };
  }

  return undefined;
}

function isAdjacentToRepairNumber(tokens: readonly Tok[], numStart: number, numEnd: number): boolean {
  // Look ahead for ", sorry, <number>" or ", actually <number>"
  let idx = numEnd;
  while (idx < tokens.length && (tokens[idx]!.kind === 'space' || tokens[idx]!.raw === ',')) {
    idx += 1;
  }
  const cue = tokens[idx];
  if (cue && cue.kind === 'word' && EN_REPAIR_CUES.has(cue.lower)) {
    idx += 1;
    while (idx < tokens.length && (tokens[idx]!.kind === 'space' || tokens[idx]!.raw === ',')) {
      idx += 1;
    }
    const next = tokens[idx];
    if (
      next &&
      next.kind === 'word' &&
      (/^\d+$/.test(next.lower) || enSingleWordValue(next.lower) !== undefined)
    ) {
      return true;
    }
  }

  // Look behind for "<number>, sorry, "
  let back = numStart - 1;
  while (back >= 0 && (tokens[back]!.kind === 'space' || tokens[back]!.raw === ',')) {
    back -= 1;
  }
  const prevCue = tokens[back];
  if (prevCue && prevCue.kind === 'word' && EN_REPAIR_CUES.has(prevCue.lower)) {
    back -= 1;
    while (back >= 0 && (tokens[back]!.kind === 'space' || tokens[back]!.raw === ',')) {
      back -= 1;
    }
    const prev = tokens[back];
    if (
      prev &&
      prev.kind === 'word' &&
      (/^\d+$/.test(prev.lower) || enSingleWordValue(prev.lower) !== undefined)
    ) {
      return true;
    }
  }

  return false;
}

function convertEnglishNumbers(tokens: readonly Tok[]): string {
  const out: string[] = [];
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.kind !== 'word') {
      out.push(tok.raw);
      i += 1;
      continue;
    }

    const prev = prevWordToken(tokens, i);
    const afterCodeLabel = prev !== undefined && EN_CODE_LABELS.has(prev.tok.lower);

    // 1. Optional negative prefix ("minus five", "negative ten")
    let sign = '';
    let numStart = i;
    if (tok.lower === 'minus' || tok.lower === 'negative') {
      const next = nextWordToken(tokens, i + 1);
      if (
        next &&
        (next.tok.lower in EN_UNITS ||
          next.tok.lower in EN_TEENS ||
          next.tok.lower in EN_TENS ||
          /^\d+(?:\.\d+)?$/.test(next.tok.lower))
      ) {
        if (/^\d+(?:\.\d+)?$/.test(next.tok.lower)) {
          out.push(`-${next.tok.raw}`);
          i = next.index + 1;
          continue;
        }
        sign = '-';
        numStart = next.index;
      }
    }

    // 2. Spoken digit sequences ("four zero four", "port eight zero eight zero")
    if (sign === '') {
      const digitSeq = tryParseEnglishDigitSequence(tokens, numStart, afterCodeLabel);
      if (digitSeq) {
        out.push(digitSeq.formatted);
        i = digitSeq.endIndex;
        continue;
      }
    }

    // 3. Spoken years ("twenty twenty six" -> "2026", "nineteen ninety nine" -> "1999")
    if (sign === '') {
      const year = tryParseEnglishYear(tokens, numStart);
      if (year) {
        out.push(year.formatted);
        i = year.endIndex;
        continue;
      }
    }

    // 4. Cardinal number
    const parsed = parseEnglishCardinal(tokens, numStart);
    if (!parsed) {
      out.push(tok.raw);
      i += 1;
      continue;
    }

    let formatted = String(parsed.value);
    let endIdx = parsed.endIndex;
    let isDecimal = false;

    // 5. Optional decimal part ("three point one four" -> "3.14", "zero point zero five" -> "0.05")
    const afterNum = nextWordToken(tokens, endIdx);
    if (afterNum && afterNum.tok.lower === 'point' && tokens[endIdx]?.kind === 'space') {
      const fracDigits: string[] = [];
      let fIdx = afterNum.index + 1;
      while (fIdx < tokens.length) {
        const nextF = nextWordToken(tokens, fIdx);
        if (!nextF || tokens[fIdx]?.kind !== 'space') break;
        const lowerF = nextF.tok.lower;
        if (lowerF in EN_UNITS) {
          fracDigits.push(String(EN_UNITS[lowerF]!));
          fIdx = nextF.index + 1;
          continue;
        }
        if (fracDigits.length === 0 && (lowerF in EN_TEENS || lowerF in EN_TENS)) {
          const fracCard = parseEnglishCardinal(tokens, nextF.index);
          if (fracCard && fracCard.value < 1000) {
            fracDigits.push(String(fracCard.value));
            fIdx = fracCard.endIndex;
            break;
          }
        }
        if (fracDigits.length === 0 && /^\d+$/.test(lowerF)) {
          fracDigits.push(lowerF);
          fIdx = nextF.index + 1;
          break;
        }
        break;
      }
      if (fracDigits.length > 0) {
        formatted = `${formatted}.${fracDigits.join('')}`;
        endIdx = fIdx;
        isDecimal = true;
      }
    }

    // 6. Check trailing "percent"
    const afterAll = nextWordToken(tokens, endIdx);
    const hasPercent =
      afterAll !== undefined && afterAll.tok.lower === 'percent' && tokens[endIdx]?.kind === 'space';

    // 7. Decide whether to convert to digits or preserve as words
    const isHyphenatedUnit =
      tokens[endIdx]?.kind === 'punct' &&
      tokens[endIdx]!.raw === '-' &&
      tokens[endIdx + 1]?.kind === 'word' &&
      (parsed.value >= 10
        ? EN_SMALL_NUM_UNITS.has(tokens[endIdx + 1]!.lower)
        : parsed.value >= 2 && EN_ONE_SAFE_UNITS.has(tokens[endIdx + 1]!.lower));

    let shouldConvert = false;
    if (sign !== '' || isDecimal || hasPercent) {
      shouldConvert = true;
    } else if (parsed.leadingA) {
      // "a hundred and fifty" -> 150, "a hundred ms" -> 100 ms; leave bare "a hundred reasons" alone
      shouldConvert =
        parsed.value % 100 !== 0 ||
        (afterAll !== undefined && EN_SMALL_NUM_UNITS.has(afterAll.tok.lower));
    } else if (parsed.value >= 10 || parsed.hadScaleOrCompound) {
      shouldConvert = true;
    } else {
      // Small number 0..9: convert only in unambiguous numeric contexts
      const nextLower = afterAll?.tok.lower;
      const prevLower = prev?.tok.lower;
      const unitMatch =
        nextLower !== undefined &&
        tokens[endIdx]?.kind === 'space' &&
        (parsed.value === 1
          ? EN_ONE_SAFE_UNITS.has(nextLower)
          : EN_SMALL_NUM_UNITS.has(nextLower));
      const labelMatch = prevLower !== undefined && EN_NUMERIC_LABELS.has(prevLower);
      const scaleMatch =
        nextLower !== undefined && tokens[endIdx]?.kind === 'space' && EN_LARGE_SCALES.has(nextLower);
      const timeMatch =
        nextLower !== undefined &&
        tokens[endIdx]?.kind === 'space' &&
        (nextLower === "o'clock" || nextLower === 'am' || nextLower === 'pm');
      const isRangeStart =
        nextLower === 'to' &&
        tokens[endIdx]?.kind === 'space' &&
        (() => {
          const rhs = nextWordToken(tokens, afterAll!.index + 1);
          return (
            rhs !== undefined &&
            (/^\d+$/.test(rhs.tok.lower) || enSingleWordValue(rhs.tok.lower) !== undefined)
          );
        })();
      const isRangeEnd =
        prevLower === 'to' &&
        (() => {
          const lhs = prevWordToken(tokens, prev!.index);
          return (
            lhs !== undefined &&
            (/^\d+$/.test(lhs.tok.lower) || enSingleWordValue(lhs.tok.lower) !== undefined)
          );
        })();
      const repairNeighbor = isAdjacentToRepairNumber(tokens, numStart, endIdx);

      shouldConvert =
        unitMatch ||
        labelMatch ||
        scaleMatch ||
        timeMatch ||
        isRangeStart ||
        isRangeEnd ||
        isHyphenatedUnit ||
        repairNeighbor;
    }

    if (!shouldConvert) {
      out.push(tok.raw);
      i += 1;
      continue;
    }

    if (hasPercent && afterAll) {
      out.push(`${sign}${formatted}%`);
      i = afterAll.index + 1;
      continue;
    }

    out.push(`${sign}${formatted}`);
    i = endIdx;
  }

  return out.join('');
}

// --- French, German, Spanish compact number converters ---

const FR_BASE: Readonly<Record<string, number>> = {
  zéro: 0, zero: 0, un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7,
  huit: 8, neuf: 9, dix: 10, onze: 11, douze: 12, treize: 13, quatorze: 14, quinze: 15,
  seize: 16, vingt: 20, trente: 30, quarante: 40, cinquante: 50, soixante: 60,
  septante: 70, huitante: 80, octante: 80, nonante: 90,
};

const FR_UNITS = new Set([
  'seconde', 'secondes', 'minute', 'minutes', 'heure', 'heures', 'jour', 'jours',
  'semaine', 'semaines', 'mois', 'an', 'ans', 'ms', 'euro', 'euros', 'dollar', 'dollars',
  'px', 'ko', 'mo', 'go', 'hz', 'khz', 'km', 'cm', 'mm', 'kg', 'degrés', 'degré',
]);

function parseFrenchCardinal(tokens: readonly Tok[], start: number): { value: number; endIndex: number; compound: boolean } | undefined {
  let idx = start;
  let total = 0;
  let current = 0;
  let count = 0;
  let compound = false;

  while (idx < tokens.length) {
    let probe = idx;
    if (count > 0) {
      const nextPos = isNextSeparatedBySpaceOrHyphen(tokens, probe);
      if (nextPos === -1) break;
      probe = nextPos;
      if (tokens[probe]?.kind === 'word' && tokens[probe]!.lower === 'et') {
        const afterEt = isNextSeparatedBySpaceOrHyphen(tokens, probe + 1);
        if (afterEt === -1) break;
        probe = afterEt;
      }
    }
    const tok = tokens[probe];
    if (!tok || tok.kind !== 'word') break;
    const w = tok.lower;

    // quatre-vingt(s)
    if (w === 'quatre') {
      const sep1 = isNextSeparatedBySpaceOrHyphen(tokens, probe + 1);
      const nextT = sep1 !== -1 ? tokens[sep1] : undefined;
      if (nextT && nextT.kind === 'word' && (nextT.lower === 'vingt' || nextT.lower === 'vingts')) {
        current += 80;
        compound = true;
        count += 2;
        idx = sep1 + 1;
        continue;
      }
    }

    if (w === 'cent' || w === 'cents') {
      current = (current === 0 ? 1 : current) * 100;
      compound = true;
      count += 1;
      idx = probe + 1;
      continue;
    }
    if (w === 'mille') {
      total += (current === 0 ? 1 : current) * 1000;
      current = 0;
      compound = true;
      count += 1;
      idx = probe + 1;
      continue;
    }

    if (w in FR_BASE) {
      const val = FR_BASE[w]!;
      if (count > 0) {
        // Prevent chaining unrelated numbers like "deux trois"
        if (current % 10 !== 0 && current !== 60 && current !== 80) break;
        if (val >= 20 && current % 100 !== 0) break;
        if (val >= 10 && val <= 19 && current !== 60 && current !== 80 && current % 100 !== 0) break;
        compound = true;
      }
      current += val;
      count += 1;
      idx = probe + 1;
      continue;
    }
    break;
  }

  if (count === 0) return undefined;
  return { value: total + current, endIndex: idx, compound };
}

function convertFrenchNumbers(tokens: readonly Tok[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.kind !== 'word') {
      out.push(tok.raw);
      i += 1;
      continue;
    }
    const parsed = parseFrenchCardinal(tokens, i);
    if (!parsed) {
      out.push(tok.raw);
      i += 1;
      continue;
    }
    let formatted = String(parsed.value);
    let endIdx = parsed.endIndex;
    let isDecimal = false;

    const afterNum = nextWordToken(tokens, endIdx);
    if (afterNum && afterNum.tok.lower === 'virgule' && tokens[endIdx]?.kind === 'space') {
      const frac = nextWordToken(tokens, afterNum.index + 1);
      if (frac && tokens[afterNum.index + 1]?.kind === 'space') {
        const fracParsed = parseFrenchCardinal(tokens, frac.index);
        if (fracParsed && fracParsed.value < 1000) {
          formatted = `${formatted},${fracParsed.value}`;
          endIdx = fracParsed.endIndex;
          isDecimal = true;
        }
      }
    }

    const afterAll = nextWordToken(tokens, endIdx);
    let hasPercent = false;
    let percentEnd = endIdx;
    if (afterAll && afterAll.tok.lower === 'pour' && tokens[endIdx]?.kind === 'space') {
      const afterPour = nextWordToken(tokens, afterAll.index + 1);
      if (afterPour && afterPour.tok.lower === 'cent') {
        hasPercent = true;
        percentEnd = afterPour.index + 1;
      }
    }

    // Never convert bare French indefinite article "un"/"une" unless decimal/percent
    const isBareArticle = (tok.lower === 'un' || tok.lower === 'une') && !parsed.compound;
    const shouldConvert =
      isDecimal ||
      hasPercent ||
      parsed.value >= 10 ||
      parsed.compound ||
      (!isBareArticle && afterAll !== undefined && FR_UNITS.has(afterAll.tok.lower));

    if (!shouldConvert) {
      out.push(tok.raw);
      i += 1;
      continue;
    }
    out.push(hasPercent ? `${formatted}%` : formatted);
    i = hasPercent ? percentEnd : endIdx;
  }
  return out.join('');
}

const DE_SIMPLE: Readonly<Record<string, number>> = {
  null: 0, eins: 1, ein: 1, eine: 1, zwei: 2, zwo: 2, drei: 3, vier: 4, fünf: 5,
  sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwölf: 12,
  dreizehn: 13, vierzehn: 14, fünfzehn: 15, sechzehn: 16, siebzehn: 17,
  achtzehn: 18, neunzehn: 19, zwanzig: 20, dreißig: 30, dreissig: 30,
  vierzig: 40, fünfzig: 50, sechzig: 60, siebzig: 70, achtzig: 80, neunzig: 90,
  hundert: 100, tausend: 1000,
};

const DE_UNITS_STEM: Readonly<Record<string, number>> = {
  ein: 1, eins: 1, zwei: 2, zwo: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9,
};

const DE_TENS_STEM: Readonly<Record<string, number>> = {
  zwanzig: 20, dreißig: 30, dreissig: 30, vierzig: 40, fünfzig: 50,
  sechzig: 60, siebzig: 70, achtzig: 80, neunzig: 90,
};

const DE_MEASURE_UNITS = new Set([
  'sekunde', 'sekunden', 'minute', 'minuten', 'stunde', 'stunden', 'tag', 'tage',
  'tagen', 'woche', 'wochen', 'monat', 'monate', 'jahr', 'jahre', 'jahren', 'ms',
  'euro', 'dollar', 'px', 'kb', 'mb', 'gb', 'hz', 'khz', 'km', 'cm', 'mm', 'kg', 'grad',
]);

function parseGermanWordNumber(word: string): number | undefined {
  if (word in DE_SIMPLE) return DE_SIMPLE[word];
  // Handle compounds like "eintausendzweihundertvierundzwanzig"
  const tausendIdx = word.indexOf('tausend');
  if (tausendIdx !== -1) {
    const left = word.slice(0, tausendIdx);
    const right = word.slice(tausendIdx + 'tausend'.length);
    const mult = left.length === 0 ? 1 : parseGermanWordNumber(left);
    if (mult === undefined || mult >= 1000) return undefined;
    if (right.length === 0) return mult * 1000;
    const rem = parseGermanWordNumber(right);
    return rem !== undefined && rem < 1000 ? mult * 1000 + rem : undefined;
  }
  const hundertIdx = word.indexOf('hundert');
  if (hundertIdx !== -1) {
    const left = word.slice(0, hundertIdx);
    const right = word.slice(hundertIdx + 'hundert'.length);
    const mult = left.length === 0 ? 1 : DE_UNITS_STEM[left];
    if (mult === undefined) return undefined;
    if (right.length === 0) return mult * 100;
    const rem = parseGermanWordNumber(right);
    return rem !== undefined && rem < 100 ? mult * 100 + rem : undefined;
  }
  const undIdx = word.indexOf('und');
  if (undIdx > 0) {
    const left = word.slice(0, undIdx);
    const right = word.slice(undIdx + 3);
    if (left in DE_UNITS_STEM && right in DE_TENS_STEM) {
      return DE_UNITS_STEM[left]! + DE_TENS_STEM[right]!;
    }
  }
  return undefined;
}

function convertGermanNumbers(tokens: readonly Tok[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.kind !== 'word') {
      out.push(tok.raw);
      i += 1;
      continue;
    }
    const val = parseGermanWordNumber(tok.lower);
    if (val === undefined) {
      out.push(tok.raw);
      i += 1;
      continue;
    }
    let formatted = String(val);
    let endIdx = i + 1;
    let isDecimal = false;

    const afterNum = nextWordToken(tokens, endIdx);
    if (afterNum && afterNum.tok.lower === 'komma' && tokens[endIdx]?.kind === 'space') {
      const frac = nextWordToken(tokens, afterNum.index + 1);
      if (frac && tokens[afterNum.index + 1]?.kind === 'space') {
        const fracVal = parseGermanWordNumber(frac.tok.lower);
        if (fracVal !== undefined && fracVal < 1000) {
          formatted = `${formatted},${fracVal}`;
          endIdx = frac.index + 1;
          isDecimal = true;
        }
      }
    }

    const afterAll = nextWordToken(tokens, endIdx);
    const hasPercent =
      afterAll !== undefined && afterAll.tok.lower === 'prozent' && tokens[endIdx]?.kind === 'space';

    const isArticle = tok.lower === 'ein' || tok.lower === 'eine';
    const shouldConvert =
      isDecimal ||
      hasPercent ||
      val >= 10 ||
      (!isArticle && afterAll !== undefined && DE_MEASURE_UNITS.has(afterAll.tok.lower));

    if (!shouldConvert) {
      out.push(tok.raw);
      i += 1;
      continue;
    }
    out.push(hasPercent ? `${formatted}%` : formatted);
    i = hasPercent && afterAll ? afterAll.index + 1 : endIdx;
  }
  return out.join('');
}

const ES_BASE: Readonly<Record<string, number>> = {
  cero: 0, uno: 1, un: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6,
  siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14,
  quince: 15, dieciséis: 16, dieciseis: 16, diecisiete: 17, dieciocho: 18,
  diecinueve: 19, veinte: 20, veintiuno: 21, veintiún: 21, veintiun: 21,
  veintidós: 22, veintidos: 22, veintitrés: 23, veintitres: 23, veinticuatro: 24,
  veinticinco: 25, veintiséis: 26, veintiseis: 26, veintisiete: 27, veintiocho: 28,
  veintinueve: 29, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60,
  setenta: 70, ochenta: 80, noventa: 90, cien: 100, ciento: 100, doscientos: 200,
  trescientos: 300, cuatrocientos: 400, quinientos: 500, seiscientos: 600,
  setecientos: 700, ochocientos: 800, novecientos: 900,
};

const ES_MEASURE_UNITS = new Set([
  'segundo', 'segundos', 'minuto', 'minutos', 'hora', 'horas', 'día', 'días',
  'dia', 'dias', 'semana', 'semanas', 'mes', 'meses', 'año', 'años', 'ms',
  'euro', 'euros', 'dólar', 'dólares', 'px', 'kb', 'mb', 'gb', 'hz', 'khz',
  'km', 'cm', 'mm', 'kg', 'grados',
]);

function parseSpanishCardinal(tokens: readonly Tok[], start: number): { value: number; endIndex: number; compound: boolean } | undefined {
  let idx = start;
  let total = 0;
  let current = 0;
  let count = 0;
  let compound = false;

  while (idx < tokens.length) {
    let probe = idx;
    if (count > 0) {
      if (tokens[probe]?.kind !== 'space') break;
      probe += 1;
      if (tokens[probe]?.kind === 'word' && tokens[probe]!.lower === 'y' && current >= 30 && current % 10 === 0) {
        if (tokens[probe + 1]?.kind !== 'space') break;
        probe += 2;
      }
    }
    const tok = tokens[probe];
    if (!tok || tok.kind !== 'word') break;
    const w = tok.lower;

    if (w === 'mil') {
      total += (current === 0 ? 1 : current) * 1000;
      current = 0;
      compound = true;
      count += 1;
      idx = probe + 1;
      continue;
    }
    if (w in ES_BASE) {
      const val = ES_BASE[w]!;
      if (count > 0) {
        if (current % 10 !== 0) break;
        if (val >= 100) break;
        if (val >= 10 && current % 100 !== 0) break;
        compound = true;
      }
      current += val;
      count += 1;
      idx = probe + 1;
      continue;
    }
    break;
  }

  if (count === 0) return undefined;
  return { value: total + current, endIndex: idx, compound };
}

function convertSpanishNumbers(tokens: readonly Tok[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.kind !== 'word') {
      out.push(tok.raw);
      i += 1;
      continue;
    }
    const parsed = parseSpanishCardinal(tokens, i);
    if (!parsed) {
      out.push(tok.raw);
      i += 1;
      continue;
    }
    let formatted = String(parsed.value);
    let endIdx = parsed.endIndex;
    let isDecimal = false;

    const afterNum = nextWordToken(tokens, endIdx);
    if (
      afterNum &&
      (afterNum.tok.lower === 'coma' || afterNum.tok.lower === 'punto') &&
      tokens[endIdx]?.kind === 'space'
    ) {
      const sep = afterNum.tok.lower === 'coma' ? ',' : '.';
      const frac = nextWordToken(tokens, afterNum.index + 1);
      if (frac && tokens[afterNum.index + 1]?.kind === 'space') {
        const fracParsed = parseSpanishCardinal(tokens, frac.index);
        if (fracParsed && fracParsed.value < 1000) {
          formatted = `${formatted}${sep}${fracParsed.value}`;
          endIdx = fracParsed.endIndex;
          isDecimal = true;
        }
      }
    }

    const afterAll = nextWordToken(tokens, endIdx);
    let hasPercent = false;
    let percentEnd = endIdx;
    if (afterAll && afterAll.tok.lower === 'por' && tokens[endIdx]?.kind === 'space') {
      const afterPor = nextWordToken(tokens, afterAll.index + 1);
      if (afterPor && afterPor.tok.lower === 'ciento') {
        hasPercent = true;
        percentEnd = afterPor.index + 1;
      }
    }

    const isArticle = (tok.lower === 'un' || tok.lower === 'una') && !parsed.compound;
    const shouldConvert =
      isDecimal ||
      hasPercent ||
      parsed.value >= 10 ||
      parsed.compound ||
      (!isArticle && afterAll !== undefined && ES_MEASURE_UNITS.has(afterAll.tok.lower));

    if (!shouldConvert) {
      out.push(tok.raw);
      i += 1;
      continue;
    }
    out.push(hasPercent ? `${formatted}%` : formatted);
    i = hasPercent ? percentEnd : endIdx;
  }
  return out.join('');
}

/**
 * Converts spoken numbers into digits for supported languages while keeping
 * small prose numbers ("one undo", "no one", "un fichier") natural.
 */
export function convertSpokenNumbers(text: string, lang: string, vault: TokenVault): string {
  if (lang !== 'en' && lang !== 'fr' && lang !== 'de' && lang !== 'es') {
    return text;
  }
  const tokens = tokenize(text, vault);
  if (lang === 'en') return convertEnglishNumbers(tokens);
  if (lang === 'fr') return convertFrenchNumbers(tokens);
  if (lang === 'de') return convertGermanNumbers(tokens);
  return convertSpanishNumbers(tokens);
}
