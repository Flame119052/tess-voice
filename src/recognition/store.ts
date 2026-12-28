import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, unlinkSync, type Stats } from 'node:fs'
import { lstat, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { DownloadProgress } from './index.js'
import type { releaseFor } from './models.js'

type Release = Pick<
  ReturnType<typeof releaseFor>,
  'id' | 'name' | 'filename' | 'url' | 'sha256' | 'size'
>

export interface VerifyOptions {
  forceFullHash?: boolean
  signal?: AbortSignal
}

interface ReceiptEntry {
  sha256: string
  size: string
  dev: string
  ino: string
  mtimeNs: string
  ctimeNs: string
  sampleHash: string
}

type ReceiptMap = Record<string, ReceiptEntry>

const HASH_HIGH_WATER_MARK = 256 * 1024
const SAMPLE_BYTES = 64 * 1024
const FULL_SAMPLE_LIMIT = SAMPLE_BYTES * 3
const memCache = new Map<string, Map<string, ReceiptEntry>>()
const sessions = new Map<'speech' | 'cleanup', string>()

/** Separate the two writers and expire their receipts with the owning service.
 * A recycled PID must never count as a previous successful verification. */
export function workerVerifyScope(role: 'speech' | 'cleanup') {
  const existing = sessions.get(role)
  if (existing) return existing
  const scope = randomUUID()
  sessions.set(role, scope)
  const path = receiptPath(scope)
  process.once('exit', () => {
    try {
      unlinkSync(path)
    } catch {
      /* No receipt was written, or the OS expired it. */
    }
  })
  return scope
}

function currentScope() {
  return process.env.TESS_VERIFY_SCOPE || ''
}

function cacheDir() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'user'
  return join(tmpdir(), `tess-voice-verify-${uid}`)
}

function receiptPath(scope: string) {
  const scopeHash = createHash('sha256').update(scope).digest('hex').slice(0, 32)
  return join(cacheDir(), `scope-${scopeHash}.json`)
}

function isSafePrivateDir(st: Stats) {
  if (!st.isDirectory()) return false
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return false
  if ((st.mode & 0o077) !== 0) return false
  return true
}

async function ensurePrivateCacheDir(): Promise<string | undefined> {
  const dir = cacheDir()
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const st = await lstat(dir)
    if (!isSafePrivateDir(st)) return undefined
    return dir
  } catch {
    return undefined
  }
}

function isReceiptEntry(value: unknown): value is ReceiptEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const e = value as Record<string, unknown>
  return (
    typeof e.sha256 === 'string' &&
    typeof e.size === 'string' &&
    typeof e.dev === 'string' &&
    typeof e.ino === 'string' &&
    typeof e.mtimeNs === 'string' &&
    typeof e.ctimeNs === 'string' &&
    typeof e.sampleHash === 'string'
  )
}

async function readReceipt(scope: string): Promise<ReceiptMap | undefined> {
  if (!scope) return
  const dir = cacheDir()
  try {
    const dirStat = await lstat(dir)
    if (!isSafePrivateDir(dirStat)) return undefined
    const file = receiptPath(scope)
    const fileStat = await lstat(file)
    if (!fileStat.isFile() || fileStat.size > 128 * 1024) return undefined
    if (typeof process.getuid === 'function' && fileStat.uid !== process.getuid()) return undefined
    if ((fileStat.mode & 0o077) !== 0) return undefined
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const clean: ReceiptMap = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (isReceiptEntry(v)) clean[k] = v
    }
    return clean
  } catch {
    return undefined
  }
}

async function writeReceipt(scope: string, update: (map: ReceiptMap) => void) {
  if (!scope) return
  const dir = await ensurePrivateCacheDir()
  if (!dir) return
  const map: ReceiptMap = (await readReceipt(scope)) ?? {}
  update(map)
  const target = receiptPath(scope)
  const temp = join(dir, `.tmp-${randomUUID()}.json`)
  try {
    await writeFile(temp, JSON.stringify(map), { flag: 'wx', mode: 0o600 })
    await rename(temp, target)
  } catch {
    await rm(temp, { force: true }).catch(() => {})
  }
}

async function readExactAt(
  handle: Awaited<ReturnType<typeof open>>,
  buffer: Buffer,
  offset: number,
  length: number,
) {
  let done = 0
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, offset + done)
    if (bytesRead === 0) throw new Error('Unexpected EOF while sampling model file.')
    done += bytesRead
  }
  return buffer.subarray(0, length)
}

async function computeSampleHash(filePath: string, size: number): Promise<string> {
  const hash = createHash('sha256')
  if (size <= 0) return hash.digest('hex')
  const handle = await open(filePath, 'r')
  try {
    if (size <= FULL_SAMPLE_LIMIT) {
      const buf = Buffer.allocUnsafe(size)
      hash.update(await readExactAt(handle, buf, 0, size))
    } else {
      const buf = Buffer.allocUnsafe(SAMPLE_BYTES)
      hash.update(await readExactAt(handle, buf, 0, SAMPLE_BYTES))
      const mid = Math.floor((size - SAMPLE_BYTES) / 2)
      hash.update(await readExactAt(handle, buf, mid, SAMPLE_BYTES))
      hash.update(await readExactAt(handle, buf, size - SAMPLE_BYTES, SAMPLE_BYTES))
    }
    return hash.digest('hex')
  } finally {
    await handle.close()
  }
}

function statMatchesEntry(
  entry: ReceiptEntry,
  sha256: string,
  st: Awaited<ReturnType<typeof lstat>> & {
    size: bigint
    dev: bigint
    ino: bigint
    mtimeNs: bigint
    ctimeNs: bigint
  },
) {
  return (
    entry.sha256 === sha256 &&
    entry.size === String(st.size) &&
    entry.dev === String(st.dev) &&
    entry.ino === String(st.ino) &&
    entry.mtimeNs === String(st.mtimeNs) &&
    entry.ctimeNs === String(st.ctimeNs)
  )
}

function sameBigIntStat(
  a: { size: bigint; dev: bigint; ino: bigint; mtimeNs: bigint; ctimeNs: bigint },
  b: { size: bigint; dev: bigint; ino: bigint; mtimeNs: bigint; ctimeNs: bigint },
) {
  return (
    a.size === b.size &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  )
}

async function recordReceipt(
  scope: string,
  filePath: string,
  sha256: string,
  expectedStat?: { size: bigint; dev: bigint; ino: bigint; mtimeNs: bigint; ctimeNs: bigint },
) {
  try {
    const st = await lstat(filePath, { bigint: true })
    if (!st.isFile()) return
    if (expectedStat && !sameBigIntStat(st, expectedStat)) return
    const sampleHash = await computeSampleHash(filePath, Number(st.size))
    if (!sameBigIntStat(st, await lstat(filePath, { bigint: true }))) return
    const entry: ReceiptEntry = {
      sha256,
      size: String(st.size),
      dev: String(st.dev),
      ino: String(st.ino),
      mtimeNs: String(st.mtimeNs),
      ctimeNs: String(st.ctimeNs),
      sampleHash,
    }
    let scopeMem = memCache.get(scope)
    if (!scopeMem) {
      scopeMem = new Map()
      memCache.set(scope, scopeMem)
    }
    scopeMem.set(filePath, entry)
    await writeReceipt(scope, (map) => {
      map[filePath] = entry
    })
  } catch {
    // Verification succeeded; caching is best-effort only.
  }
}

export async function invalidateVerifyCache(filePath: string) {
  const resolved = resolve(filePath)
  const scope = currentScope()
  memCache.get(scope)?.delete(resolved)
  const existing = await readReceipt(scope)
  if (!existing || !(resolved in existing)) return
  await writeReceipt(scope, (map) => {
    delete map[resolved]
  })
}

export async function installed(root: string, model: Release) {
  try {
    const stat = await lstat(join(root, model.filename))
    return stat.isFile() && stat.size === model.size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** Check on cold load too, including files installed separately from the app. */
export async function verify(root: string, model: Release, options?: VerifyOptions) {
  options?.signal?.throwIfAborted()
  const filePath = resolve(join(root, model.filename))
  let st: Awaited<ReturnType<typeof lstat>> & {
    size: bigint
    dev: bigint
    ino: bigint
    mtimeNs: bigint
    ctimeNs: bigint
  }
  try {
    st = await lstat(filePath, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  if (!st.isFile() || Number(st.size) !== model.size) return false

  const scope = currentScope()
  const useCache = !options?.forceFullHash && process.env.TESS_VERIFY_FULL !== '1'
  if (useCache) {
    const memEntry = memCache.get(scope)?.get(filePath)
    let candidate = memEntry && statMatchesEntry(memEntry, model.sha256, st) ? memEntry : undefined
    let fromDisk = false
    if (!candidate) {
      const diskMap = await readReceipt(scope)
      const diskEntry = diskMap?.[filePath]
      if (diskEntry && statMatchesEntry(diskEntry, model.sha256, st)) {
        candidate = diskEntry
        fromDisk = true
      }
    }
    if (candidate) {
      try {
        const sampleHash = await computeSampleHash(filePath, Number(st.size))
        if (
          sampleHash === candidate.sampleHash &&
          sameBigIntStat(st, await lstat(filePath, { bigint: true }))
        ) {
          if (fromDisk) {
            let scopeMem = memCache.get(scope)
            if (!scopeMem) {
              scopeMem = new Map()
              memCache.set(scope, scopeMem)
            }
            scopeMem.set(filePath, candidate)
          }
          return true
        }
      } catch {
        // Fall through to full streaming SHA-256 verification.
      }
    }
  }

  // createReadStream allocates a fresh buffer for every read. A 500 MB model
  // could leave 64 MB of external allocations pending GC in each cold worker.
  const handle = await open(filePath, 'r')
  const hash = createHash('sha256')
  try {
    if (!sameBigIntStat(st, await handle.stat({ bigint: true }))) return false
    const buffer = Buffer.allocUnsafe(HASH_HIGH_WATER_MARK)
    for (let offset = 0; offset < model.size;) {
      options?.signal?.throwIfAborted()
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, model.size - offset),
        offset,
      )
      if (!bytesRead) return false
      hash.update(buffer.subarray(0, bytesRead))
      offset += bytesRead
    }
  } finally {
    await handle.close()
  }
  const ok =
    hash.digest('hex') === model.sha256 && sameBigIntStat(st, await lstat(filePath, { bigint: true }))
  if (ok) {
    await recordReceipt(scope, filePath, model.sha256, st)
  } else {
    await invalidateVerifyCache(filePath)
  }
  return ok
}

export async function install(
  root: string,
  model: Release,
  onProgress: ((event: DownloadProgress) => void) | undefined,
  signal: AbortSignal,
  sourceFile?: string,
) {
  signal.throwIfAborted()
  const progress = (received: number) => onProgress?.({ id: model.id, received, total: model.size })
  if (await verify(root, model, { forceFullHash: true })) {
    signal.throwIfAborted()
    progress(model.size)
    return
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const file = join(root, model.filename)
  const temp = `${file}.${randomUUID()}.part`
  const timeout = new AbortController()
  const stop = AbortSignal.any([signal, timeout.signal])
  const timer = setTimeout(() => timeout.abort(), 60_000)
  let received = 0
  let nextUpdate = 0
  const hash = createHash('sha256')

  async function* source(): AsyncGenerator<Uint8Array> {
    if (sourceFile !== undefined) {
      const selected = await stat(sourceFile)
      if (!selected.isFile() || selected.size !== model.size) {
        throw new Error(`Choose the matching ${model.filename} file.`)
      }
      yield* createReadStream(sourceFile, { signal: stop, highWaterMark: HASH_HIGH_WATER_MARK })
      return
    }
    const response = await fetch(model.url, { signal: stop })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error(`Could not download ${model.name} (HTTP ${response.status}).`)
    }
    const reader = response.body.getReader()
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      yield value
    }
  }

  try {
    progress(0)
    async function* chunks() {
      for await (const value of source()) {
        timer.refresh()
        received += value.byteLength
        if (received > model.size) throw new Error('Model download exceeds its expected size.')
        hash.update(value)
        if (received < model.size && performance.now() >= nextUpdate) {
          progress(received)
          nextUpdate = performance.now() + 100
        }
        yield value
      }
    }
    await pipeline(
      chunks(),
      createWriteStream(temp, { flags: 'wx', mode: 0o600, highWaterMark: HASH_HIGH_WATER_MARK }),
      { signal: stop },
    )
    if (received !== model.size || hash.digest('hex') !== model.sha256) {
      throw new Error(`The file for ${model.name} was incomplete or damaged. Please try again.`)
    }
    stop.throwIfAborted()
    await invalidateVerifyCache(file)
    await rename(temp, file)
    await recordReceipt(currentScope(), resolve(file), model.sha256)
    progress(received)
  } catch (error) {
    signal.throwIfAborted()
    if (timeout.signal.aborted) throw new Error('Model installation timed out. Please try again.')
    throw error
  } finally {
    clearTimeout(timer)
    timeout.abort()
    await rm(temp, { force: true })
  }
}
