export type TokenKind =
  | 'code'
  | 'vocab'
  | 'url'
  | 'email'
  | 'path'
  | 'flag'
  | 'identifier'
  | 'tech';

export interface ProtectedToken {
  readonly value: string;
  readonly kind: TokenKind;
}

/**
 * Stores protected spans using Private Use Area sentinels guaranteed absent
 * from the source string so downstream passes never corrupt protected tokens.
 */
export class TokenVault {
  readonly open: string;
  readonly close: string;
  private readonly tokens: ProtectedToken[] = [];

  constructor(source: string) {
    let openCode = 0xe000;
    let closeCode = 0xe001;
    while (
      (source.includes(String.fromCharCode(openCode)) ||
        source.includes(String.fromCharCode(closeCode))) &&
      closeCode < 0xf8ff
    ) {
      openCode += 2;
      closeCode += 2;
    }
    this.open = String.fromCharCode(openCode);
    this.close = String.fromCharCode(closeCode);
  }

  store(value: string, kind: TokenKind): string {
    const id = this.tokens.length;
    this.tokens.push({ value, kind });
    return `${this.open}${id}${this.close}`;
  }

  get(placeholder: string): ProtectedToken | undefined {
    if (
      placeholder.length < 3 ||
      placeholder[0] !== this.open ||
      placeholder[placeholder.length - 1] !== this.close
    ) {
      return undefined;
    }
    const idStr = placeholder.slice(1, -1);
    if (!/^\d+$/.test(idStr)) return undefined;
    return this.tokens[Number(idStr)];
  }

  isPlaceholder(text: string): boolean {
    return this.get(text) !== undefined;
  }

  containsPlaceholder(text: string): boolean {
    return text.includes(this.open);
  }

  restore(text: string): string {
    if (this.tokens.length === 0 || !text.includes(this.open)) return text;
    let out = '';
    let i = 0;
    while (i < text.length) {
      if (text[i] === this.open) {
        const end = text.indexOf(this.close, i + 1);
        if (end !== -1) {
          const entry = this.get(text.slice(i, end + 1));
          if (entry !== undefined) {
            out += entry.value;
            i = end + 1;
            continue;
          }
        }
      }
      out += text[i];
      i += 1;
    }
    return out;
  }
}

const KNOWN_EXTENSIONS = new Set([
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonc',
  'md', 'mdx', 'txt', 'py', 'rs', 'go', 'java', 'c', 'cc', 'cpp', 'h', 'hpp',
  'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'fish', 'yml', 'yaml', 'toml',
  'ini', 'env', 'cfg', 'conf', 'xml', 'html', 'htm', 'css', 'scss', 'sass',
  'less', 'svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'pdf', 'sql',
  'csv', 'tsv', 'log', 'lock', 'wav', 'mp3', 'ogg', 'flac', 'm4a', 'mp4',
  'webm', 'wasm', 'swift', 'kt', 'kts', 'ex', 'exs', 'vue', 'svelte', 'astro',
  'prisma', 'proto', 'graphql', 'gql', 'tf', 'hcl', 'nix', 'zig', 'lua',
  'dart', 'pl', 'pm', 'bat', 'ps1', 'dockerfile', 'makefile',
]);

const KNOWN_DOTFILES = new Set([
  '.env',
  '.gitignore',
  '.gitattributes',
  '.gitmodules',
  '.npmrc',
  '.nvmrc',
  '.eslintrc',
  '.prettierrc',
  '.editorconfig',
  '.dockerignore',
  '.bashrc',
  '.zshrc',
  '.profile',
]);

const TRAILING_STRIP = new Set(['.', ',', ';', ':', '!', '?', '"', "'", '”', '’', '…']);

function trimTrailingPunctuation(raw: string): { core: string; suffix: string } {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1]!;
    if (TRAILING_STRIP.has(ch)) {
      end -= 1;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const opener = ch === ')' ? '(' : ch === ']' ? '[' : '{';
      let opens = 0;
      let closes = 0;
      for (let i = 0; i < end; i += 1) {
        if (raw[i] === opener) opens += 1;
        else if (raw[i] === ch) closes += 1;
      }
      if (closes > opens) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return { core: raw.slice(0, end), suffix: raw.slice(end) };
}

/**
 * Protects single-line inline backtick code spans (e.g., `SpeechService.ts`).
 */
export function protectBacktickCode(text: string, vault: TokenVault): string {
  if (!text.includes('`')) return text;
  return text.replace(/`[^`\r\n]+`/g, (match) => vault.store(match, 'code'));
}

function replaceOutsideVault(
  text: string,
  vault: TokenVault,
  transform: (segment: string) => string,
): string {
  if (!vault.containsPlaceholder(text)) return transform(text);
  let out = '';
  let cursor = 0;
  while (cursor < text.length) {
    const openIdx = text.indexOf(vault.open, cursor);
    if (openIdx === -1) {
      out += transform(text.slice(cursor));
      break;
    }
    if (openIdx > cursor) {
      out += transform(text.slice(cursor, openIdx));
    }
    const closeIdx = text.indexOf(vault.close, openIdx + 1);
    if (closeIdx === -1) {
      out += transform(text.slice(openIdx));
      break;
    }
    out += text.slice(openIdx, closeIdx + 1);
    cursor = closeIdx + 1;
  }
  return out;
}

function looksLikePath(token: string): boolean {
  if (token.startsWith('./') || token.startsWith('../') || token.startsWith('~/')) {
    return token.length > 2 && /[A-Za-z0-9_.-]/.test(token[token.indexOf('/') + 1] ?? '');
  }
  if (token.startsWith('/')) {
    return /^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\/?$/.test(token);
  }
  if (/^[A-Za-z]:\\[^\s]+$/.test(token)) {
    return true;
  }
  if (!token.includes('/')) return false;
  const parts = token.split('/').filter((part) => part.length > 0);
  if (parts.length < 2) return false;
  // Multi-segment relative path like src/formatting/index.ts
  if (parts.length >= 3 && parts.every((p) => /^[A-Za-z0-9._@-]+$/.test(p))) {
    return true;
  }
  // 2-segment path: avoid plain prose slashes like "and/or", "yes/no", "read/write"
  const last = parts[parts.length - 1]!;
  if (looksLikeFilename(last)) return true;
  if (parts.some((p) => /[_0-9]/.test(p) || /[a-z][A-Z]/.test(p) || p.startsWith('.'))) {
    return parts.every((p) => /^[A-Za-z0-9._@-]+$/.test(p));
  }
  return false;
}

function looksLikeFilename(token: string): boolean {
  const lower = token.toLowerCase();
  if (KNOWN_DOTFILES.has(lower) || /^\.env\.[a-z0-9._-]+$/.test(lower)) {
    return true;
  }
  const dotIdx = token.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return false;
  const base = token.slice(0, dotIdx);
  const ext = token.slice(dotIdx + 1).toLowerCase();
  if (!KNOWN_EXTENSIONS.has(ext)) return false;
  return /^[A-Za-z0-9_.-]+$/.test(base) && /[A-Za-z0-9]/.test(base);
}

function looksLikeIdentifierOrTech(token: string): boolean {
  // Scoped npm package or namespace: @scope/pkg, node:test, std::vector
  if (/^@[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(token)) return true;
  if (/^(?:node|file|urn|data):[A-Za-z0-9_./-]+$/.test(token)) return true;
  if (/^[A-Za-z_][A-Za-z0-9_]*::[A-Za-z0-9_:]+$/.test(token)) return true;

  // Function call or method call: foo(), console.log(), arr[0]
  if (/^[A-Za-z_][A-Za-z0-9_.]*\(\)$/.test(token)) return true;
  if (/^[A-Za-z_][A-Za-z0-9_]*\[[A-Za-z0-9_'"-]+\]$/.test(token)) return true;

  // Keep dotted member names and hostnames together through sentence normalization.
  if (/^(?:[a-z]\.)+[a-z]$/i.test(token)) return false;
  if (/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/.test(token)) return true;

  // snake_case / SCREAMING_SNAKE_CASE / leading underscore
  if (/^[A-Za-z0-9]*_[A-Za-z0-9_]+$/.test(token) && /[A-Za-z0-9]/.test(token)) return true;

  // camelCase / PascalCase / mixed internal uppercase (e.g. formatTranscript, SpeechService, iOS, HTTPServer)
  if (/^[a-z]+[A-Z][A-Za-z0-9]*$/.test(token)) return true;
  if (/^[A-Z][a-z]+[A-Z][A-Za-z0-9]*$/.test(token)) return true;
  if (/^[A-Z]{2,}[a-z]+[A-Za-z0-9]*$/.test(token)) return true;

  // Hostname / technical hyphenated token with digits (e.g. tess-1, utf-8, sha-256, gpt-4o)
  if (/^[A-Za-z][A-Za-z0-9]*-[0-9][A-Za-z0-9-]*$/.test(token)) return true;
  if (/^[A-Za-z][A-Za-z0-9-]*-[A-Za-z0-9]*[0-9][A-Za-z0-9-]*$/.test(token)) return true;

  // Hex literals, semver, IPv4, alphanumeric tech codes (e.g. 0x1f, v1.2.3, 127.0.0.1, ES2023, PCM16, 16kHz)
  if (/^0x[0-9a-fA-F]+$/.test(token)) return true;
  if (/^v\d+(?:\.\d+)+$/i.test(token)) return true;
  if (/^\d+(?:\.\d+){2,}(?:-[A-Za-z0-9.-]+)?$/.test(token)) return true;
  if (/^[A-Za-z]+\d+[A-Za-z0-9]*$/.test(token)) return true;

  return false;
}

function classifyTechnicalToken(core: string): TokenKind | undefined {
  if (core.length === 0) return undefined;

  // URLs
  if (/^(?:https?|ftp|file|wss?|ssh):\/\/[^\s]+$/i.test(core) || /^mailto:[^\s@]+@[^\s@]+$/i.test(core)) {
    return 'url';
  }

  // Emails
  if (/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(core)) {
    return 'email';
  }

  // CLI flags: --timeout, --dry-run, --timeout=14, -v, -rf, -p=8080
  if (/^--[A-Za-z][A-Za-z0-9_-]*(?:=[^\s]+)?$/.test(core)) {
    return 'flag';
  }
  if (/^-[A-Za-z]{1,2}(?:=[^\s]+)?$/.test(core)) {
    return 'flag';
  }

  // Paths
  if (looksLikePath(core)) {
    return 'path';
  }

  // Filenames & dotfiles
  if (looksLikeFilename(core)) {
    return 'path';
  }

  // Code identifiers & technical tokens
  if (looksLikeIdentifierOrTech(core)) {
    return 'identifier';
  }

  return undefined;
}

/**
 * Protects URLs, emails, paths, filenames, CLI flags, and code identifiers
 * from downstream cleanup, number conversion, and capitalization passes.
 */
export function protectTechnicalTokens(text: string, vault: TokenVault): string {
  return replaceOutsideVault(text, vault, (segment) => {
    // Scan whitespace-delimited chunks linearly (no unbounded regex).
    let out = '';
    let i = 0;
    while (i < segment.length) {
      if (/\s/.test(segment[i]!)) {
        out += segment[i];
        i += 1;
        continue;
      }
      let end = i;
      while (end < segment.length && !/\s/.test(segment[end]!)) {
        end += 1;
      }
      const chunk = segment.slice(i, end);
      out += protectChunk(chunk, vault);
      i = end;
    }
    return out;
  });
}

const LEADING_WRAP = new Set(['(', '[', '{', '"', "'", '“', '‘', '¿', '¡']);

function protectChunk(chunk: string, vault: TokenVault): string {
  let leadEnd = 0;
  while (leadEnd < chunk.length && LEADING_WRAP.has(chunk[leadEnd]!)) {
    leadEnd += 1;
  }
  const prefix = chunk.slice(0, leadEnd);
  const rest = chunk.slice(leadEnd);
  if (rest.length === 0) return chunk;

  const { core, suffix } = trimTrailingPunctuation(rest);
  if (core.length === 0) return chunk;

  const kind = classifyTechnicalToken(core);
  if (kind !== undefined) {
    return prefix + vault.store(core, kind) + suffix;
  }

  // Check if core ends with possessive 's on a protected token (e.g. SpeechService.ts's or tess-1's)
  if ((core.endsWith("'s") || core.endsWith('’s')) && core.length > 3) {
    const stem = core.slice(0, -2);
    const stemKind = classifyTechnicalToken(stem);
    if (stemKind !== undefined) {
      return prefix + vault.store(stem, stemKind) + core.slice(-2) + suffix;
    }
  }

  return chunk;
}
