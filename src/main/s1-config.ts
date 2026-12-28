export type S1GpuOption = 'auto' | 'metal' | false
export type S1TriState = 'auto' | boolean
export type S1KvType = 'f16' | 'q8_0'

export interface S1Config {
  gpu: S1GpuOption
  useMmap: S1TriState
  lazyMode: S1TriState
  flashAttention: S1TriState
  contextSize: number
  maxContextSize: number
  batchSize: number
  kvType: S1KvType
  prefixCache: boolean
  idleMs: number
  unloadAfterClean: boolean
}

export const S1_CONTEXT_PAD = 256
export const S1_MIN_CONTEXT_SIZE = 512
export const S1_DEFAULT_CONTEXT_SIZE = 512
export const S1_MAX_CONTEXT_SIZE = 2048
export const S1_MIN_BATCH_SIZE = 16
export const S1_DEFAULT_BATCH_SIZE = 128
export const S1_MAX_BATCH_SIZE = 512
export const S1_DEFAULT_IDLE_MS = 30_000
export const S1_MAX_PASSAGE_CHARS = 3600
export const S1_MAX_PASSAGE_TOKENS = 600

function parseIntInRange(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw == null || raw.trim() === '') return fallback
  const n = Number(raw.trim())
  if (!Number.isInteger(n) || n < min || n > max) return fallback
  return n
}

function parseTriState(raw: string | undefined, fallback: S1TriState): S1TriState {
  if (raw == null || raw.trim() === '') return fallback
  const v = raw.trim().toLowerCase()
  if (v === 'auto') return 'auto'
  if (v === 'true' || v === '1') return true
  if (v === 'false' || v === '0') return false
  return fallback
}

function parseBoolFlag(raw: string | undefined, fallback: boolean): boolean {
  if (raw == null || raw.trim() === '') return fallback
  const v = raw.trim().toLowerCase()
  if (v === '1' || v === 'true') return true
  if (v === '0' || v === 'false') return false
  return fallback
}

function parseGpu(raw: string | undefined, platform: NodeJS.Platform, arch: string): S1GpuOption {
  const fallback: S1GpuOption = platform === 'darwin' && arch === 'arm64' ? 'auto' : false
  if (raw == null || raw.trim() === '') return fallback
  const v = raw.trim().toLowerCase()
  if (v === 'auto') return 'auto'
  if (v === 'metal') return platform === 'darwin' ? 'metal' : false
  if (v === 'false' || v === '0' || v === 'cpu' || v === 'off') return false
  return fallback
}

function parseKvType(raw: string | undefined): S1KvType {
  if (raw == null || raw.trim() === '') return 'f16'
  const v = raw.trim().toLowerCase()
  if (v === 'q8_0') return 'q8_0'
  if (v === 'f16') return 'f16'
  return 'f16'
}

export function resolveS1IdleMs(env: NodeJS.ProcessEnv = process.env): number {
  return parseIntInRange(env.TESS_S1_IDLE_MS, S1_DEFAULT_IDLE_MS, 0, Number.MAX_SAFE_INTEGER)
}

export function resolveS1UnloadAfterClean(env: NodeJS.ProcessEnv = process.env): boolean {
  return parseBoolFlag(env.TESS_S1_UNLOAD_AFTER_CLEAN, false)
}

// The defaults matched five generated examples on Linux. See docs/accelerators.md.
// - useMmap: true prevents node-llama-cpp "auto" from silently disabling mmap (+254.7 MiB anon).
// - contextSize: 512 (with adaptive transient escalation up to 2048) saves ~169 MiB anon KV cache.
// - batchSize: 128 preserves exact baseline prefill parity (64/32 save 0 MiB and alter Case D).
// - flashAttention: "auto" (resolves to FA on Qwen3-0.6B; false is 15% slower and alters Case D).
// - kvType: "f16" (opt-in "q8_0" saves ~25 MiB more at 512 ctx, +12% slower on Linux CPU).
// - prefixCache: false (opt-in "1" cuts repeated-dictation latency ~32%, alters Case D comma->period).
export function resolveS1Config(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): S1Config {
  const rawContextSize = parseIntInRange(
    env.TESS_S1_CONTEXT_SIZE,
    S1_DEFAULT_CONTEXT_SIZE,
    S1_MIN_CONTEXT_SIZE,
    S1_MAX_CONTEXT_SIZE,
  )
  const contextSize = Math.min(S1_MAX_CONTEXT_SIZE, alignContextSize(rawContextSize))
  const batchSize = parseIntInRange(
    env.TESS_S1_BATCH_SIZE,
    S1_DEFAULT_BATCH_SIZE,
    S1_MIN_BATCH_SIZE,
    S1_MAX_BATCH_SIZE,
  )
  const kvType = parseKvType(env.TESS_S1_KV_TYPE)
  const rawFlash = parseTriState(env.TESS_S1_FLASH_ATTENTION, 'auto')
  // Quantized KV caches in llama.cpp require Flash Attention.
  const flashAttention: S1TriState = kvType === 'q8_0' && rawFlash === 'auto' ? true : rawFlash
  return {
    gpu: parseGpu(env.TESS_S1_GPU, platform, arch),
    useMmap: parseTriState(env.TESS_S1_MMAP, true),
    lazyMode: parseTriState(env.TESS_S1_LAZY_MODE, false),
    flashAttention,
    contextSize,
    maxContextSize: S1_MAX_CONTEXT_SIZE,
    batchSize,
    kvType,
    prefixCache: parseBoolFlag(env.TESS_S1_PREFIX_CACHE, false),
    idleMs: resolveS1IdleMs(env),
    unloadAfterClean: resolveS1UnloadAfterClean(env),
  }
}

export function alignContextSize(tokens: number): number {
  const safe = Math.max(S1_MIN_CONTEXT_SIZE, Math.ceil(tokens))
  return Math.ceil(safe / S1_CONTEXT_PAD) * S1_CONTEXT_PAD
}

export function requiredContextSize(
  prefixTokens: number,
  inputTokens: number,
  suffixTokens: number,
): number {
  const promptTokens = prefixTokens + inputTokens + suffixTokens
  const maxOutputTokens = inputTokens * 2 + 96
  return promptTokens + maxOutputTokens + 1
}

export function selectContextSize(
  requiredTokens: number,
  baseContextSize: number,
  maxContextSize = S1_MAX_CONTEXT_SIZE,
): { contextSize: number; escalated: boolean } {
  if (requiredTokens <= baseContextSize) {
    return { contextSize: baseContextSize, escalated: false }
  }
  const contextSize = Math.min(
    maxContextSize,
    Math.max(baseContextSize, alignContextSize(requiredTokens)),
  )
  return { contextSize, escalated: contextSize > baseContextSize }
}

export function kvCacheTypeOptions(kvType: S1KvType):
  | {
      experimentalKvCacheKeyType: 'Q8_0'
      experimentalKvCacheValueType: 'Q8_0'
    }
  | Record<string, never> {
  if (kvType === 'q8_0') {
    return {
      experimentalKvCacheKeyType: 'Q8_0',
      experimentalKvCacheValueType: 'Q8_0',
    }
  }
  return {}
}
