import { cleanFillers, cleanRepairs } from './cleanup.js';
import { applyDictionary } from './dictionary.js';
import { convertSpokenNumbers } from './numbers.js';
import { protectBacktickCode, protectTechnicalTokens, TokenVault } from './protect.js';
import {
  applySpokenPunctuation,
  normalizeLanguage,
  normalizeSpacingAndPunctuation,
} from './punctuation.js';
import { applyStyle } from './styles.js';

export type VocabularyEntry = { term: string; aliases: string[] };

export type FormatOptions = {
  cleanup: boolean;
  vocabulary: VocabularyEntry[];
  style: 'verbatim' | 'dictation' | 'message' | 'email' | 'note' | 'list';
  language: string;
};

/**
 * Deterministically formats a raw speech-to-text transcript using local rules:
 * - `style: 'verbatim'` returns `raw` unchanged.
 * - `cleanup: false` preserves `raw` except explicit literal vocabulary aliases.
 * - `cleanup: true` applies dictionary replacements, protected technical tokens,
 *   conservative spoken punctuation, number conversion, filler/stutter/self-correction
 *   cleanup, and style-specific formatting.
 */
export function formatTranscript(raw: string, options: FormatOptions): string {
  if (options.style === 'verbatim') {
    return raw;
  }

  if (!options.cleanup) {
    return applyDictionary(raw, options.vocabulary, { includeTerms: false });
  }

  if (raw.trim().length === 0) {
    return '';
  }

  const lang = normalizeLanguage(options.language);
  const vault = new TokenVault(raw);

  // 1. Protect inline backtick code spans so dictionary/cleanup never alter them.
  let text = protectBacktickCode(raw, vault);

  // 2. Apply literal dictionary aliases and canonical terms at word boundaries.
  text = applyDictionary(text, options.vocabulary, { includeTerms: true, vault });

  // 3. Protect URLs, emails, file paths, filenames, CLI flags, and code identifiers.
  text = protectTechnicalTokens(text, vault);

  // 4. Apply conservative language-sensitive spoken punctuation.
  const punctuationResult = applySpokenPunctuation(text, lang, vault);
  text = punctuationResult.text;

  // 5. Convert spoken numbers to digits (before self-correction so multi-word numbers are atomic).
  text = convertSpokenNumbers(text, lang, vault);

  // 6. Clean pure vocal hesitations and conservative parenthetical fillers.
  text = cleanFillers(text, lang, vault);
  if (text.trim().length === 0) {
    return '';
  }

  // 7. Re-apply dictionary on unprotected text in case a filler interrupted an alias.
  text = applyDictionary(text, options.vocabulary, { includeTerms: true, vault });

  // 8. Remove accidental function-word repeats and unambiguous corrections.
  text = cleanRepairs(text, lang, vault);

  // 9. Normalize spacing and punctuation.
  text = normalizeSpacingAndPunctuation(text, lang);
  if (text.length === 0) {
    return '';
  }

  // 10. Apply style-specific formatting (capitalization, punctuation, layout).
  text = applyStyle(text, {
    style: options.style,
    lang,
    vault,
    explicitTerminalPeriod: punctuationResult.explicitTerminalPeriod,
  });

  // 11. Restore all protected tokens verbatim.
  return vault.restore(text);
}
