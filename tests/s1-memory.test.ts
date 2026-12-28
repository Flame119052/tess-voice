import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import type { ChildProcess } from 'node:child_process'
import { LocalNormalizer, type CleanupRequest } from '../src/main/s1.js'
import {
  alignContextSize,
  kvCacheTypeOptions,
  requiredContextSize,
  resolveS1Config,
  selectContextSize,
  S1_DEFAULT_BATCH_SIZE,
  S1_DEFAULT_CONTEXT_SIZE,
  S1_DEFAULT_IDLE_MS,
  S1_MAX_CONTEXT_SIZE,
} from '../src/main/s1-config.js'
import { tokenizedPassages } from '../src/main/s1-prompt.js'

const MODEL_DIR = process.env.SUPERWHISPER_TEST_MODELS || ''
const MODEL_FILE = `${MODEL_DIR}/s1-mini-q4_k_m.gguf`

function fakeWorkerFactory() {
  const workers: Array<
    EventEmitter & { killed: boolean; sent: Array<CleanupRequest | { prepare: true; root: string }> }
  > = []
  const create = () => {
    const worker = Object.assign(new EventEmitter(), {
      killed: false,
      sent: [] as Array<CleanupRequest | { prepare: true; root: string }>,
      send(message: CleanupRequest | { prepare: true; root: string }, cb?: (err: Error | null) => void) {
        this.sent.push(message)
        cb?.(null)
      },
      kill() {
        this.killed = true
      },
    })
    workers.push(worker)
    return worker as unknown as ChildProcess
  }
  return { workers, create }
}

test('resolveS1Config uses the compact context and original cache precision by default', () => {
  const linux = resolveS1Config({}, 'linux', 'x64')
  assert.deepEqual(linux, {
    gpu: false,
    useMmap: true,
    lazyMode: false,
    flashAttention: 'auto',
    contextSize: S1_DEFAULT_CONTEXT_SIZE,
    maxContextSize: S1_MAX_CONTEXT_SIZE,
    batchSize: S1_DEFAULT_BATCH_SIZE,
    kvType: 'f16',
    prefixCache: false,
    idleMs: S1_DEFAULT_IDLE_MS,
    unloadAfterClean: false,
  })
  assert.equal(resolveS1Config({}, 'darwin', 'arm64').gpu, 'auto')
  assert.deepEqual(kvCacheTypeOptions('f16'), {})
})

test('resolveS1Config parses opt-in env flags and rejects out-of-range values', () => {
  const cfg = resolveS1Config(
    {
      TESS_S1_CONTEXT_SIZE: '768',
      TESS_S1_BATCH_SIZE: '64',
      TESS_S1_GPU: 'metal',
      TESS_S1_MMAP: 'false',
      TESS_S1_LAZY_MODE: 'true',
      TESS_S1_KV_TYPE: 'q8_0',
      TESS_S1_IDLE_MS: '0',
      TESS_S1_UNLOAD_AFTER_CLEAN: '1',
      TESS_S1_PREFIX_CACHE: '1',
    },
    'darwin',
    'arm64',
  )
  assert.equal(cfg.contextSize, 768)
  assert.equal(cfg.batchSize, 64)
  assert.equal(cfg.gpu, 'metal')
  assert.equal(cfg.useMmap, false)
  assert.equal(cfg.lazyMode, true)
  assert.equal(cfg.kvType, 'q8_0')
  assert.equal(cfg.flashAttention, true)
  assert.equal(cfg.idleMs, 0)
  assert.equal(cfg.unloadAfterClean, true)
  assert.equal(cfg.prefixCache, true)
  assert.deepEqual(kvCacheTypeOptions('q8_0'), {
    experimentalKvCacheKeyType: 'Q8_0',
    experimentalKvCacheValueType: 'Q8_0',
  })

  // Metal is disabled on non-darwin platforms; explicit false flashAttention is respected.
  const nonDarwin = resolveS1Config(
    { TESS_S1_GPU: 'metal', TESS_S1_FLASH_ATTENTION: 'false' },
    'linux',
    'x64',
  )
  assert.equal(nonDarwin.gpu, false)
  assert.equal(nonDarwin.flashAttention, false)

  // Unaligned context rounds up to a 256-token boundary.
  assert.equal(resolveS1Config({ TESS_S1_CONTEXT_SIZE: '600' }, 'linux', 'x64').contextSize, 768)

  // Invalid or out-of-range values fall back safely.
  const invalid = resolveS1Config(
    {
      TESS_S1_CONTEXT_SIZE: '256',
      TESS_S1_BATCH_SIZE: '1024',
      TESS_S1_IDLE_MS: '-5',
      TESS_S1_MMAP: 'maybe',
      TESS_S1_KV_TYPE: 'q4_0',
      TESS_S1_GPU: 'invalid',
    },
    'linux',
    'x64',
  )
  assert.equal(invalid.contextSize, 512)
  assert.equal(invalid.batchSize, 128)
  assert.equal(invalid.idleMs, 30_000)
  assert.equal(invalid.useMmap, true)
  assert.equal(invalid.kvType, 'f16')
  assert.equal(invalid.gpu, false)
})

test('context sizing keeps typical dictations compact and escalates long passages safely', () => {
  assert.equal(alignContextSize(10), 512)
  assert.equal(alignContextSize(512), 512)
  assert.equal(alignContextSize(513), 768)
  assert.equal(alignContextSize(1975), 2048)

  const shortNeed = requiredContextSize(69, 25, 9) // 69+25+9 + (50+96) + 1 = 250
  assert.deepEqual(selectContextSize(shortNeed, 512), { contextSize: 512, escalated: false })

  const mediumNeed = requiredContextSize(69, 150, 9) // 228 + 396 + 1 = 625
  assert.deepEqual(selectContextSize(mediumNeed, 512), { contextSize: 768, escalated: true })

  const longNeed = requiredContextSize(69, 600, 9) // 678 + 1296 + 1 = 1975
  assert.deepEqual(selectContextSize(longNeed, 512), { contextSize: 2048, escalated: true })

  // Capped at maxContextSize (2048)
  assert.deepEqual(selectContextSize(3000, 512), { contextSize: 2048, escalated: true })
})

test('tokenizedPassages avoids double-tokenizing accepted chunks', () => {
  const calls = new Map<string, number>()
  const tokenize = (part: string) => {
    calls.set(part, (calls.get(part) ?? 0) + 1)
    return part.split(/\s+/).filter(Boolean)
  }
  const text = 'Alpha beta gamma delta. Epsilon zeta eta theta. Iota kappa lambda mu.'
  const chunks = tokenizedPassages(text, tokenize, 30, 5)
  assert.equal(chunks.map((c) => c.text).join(' '), text)
  for (const chunk of chunks) {
    assert.equal(calls.get(chunk.text), 1, `expected single tokenize for "${chunk.text}"`)
    assert.deepEqual(chunk.tokens, chunk.text.split(/\s+/).filter(Boolean))
  }
})

test('empty and whitespace-only transcripts short-circuit without spawning a worker', async (t) => {
  const { workers, create } = fakeWorkerFactory()
  const formatter = new LocalNormalizer(MODEL_DIR, create)
  t.after(() => formatter.dispose())
  const signal = new AbortController().signal
  assert.equal(await formatter.clean('e1', '', 'dictation', signal), '')
  assert.equal(await formatter.clean('e2', '   \n\t  ', 'dictation', signal), '   \n\t  ')
  assert.equal(workers.length, 0)
  assert.equal(formatter.busy, false)

  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(formatter.clean('e3', '   ', 'dictation', aborted.signal), /abort/i)
  assert.equal(workers.length, 0)
})

test('unloadAfterClean and releaseMemoryPressure respect active work and cancellation', async (t) => {
  const prevUnload = process.env.TESS_S1_UNLOAD_AFTER_CLEAN
  t.after(() => {
    if (prevUnload === undefined) delete process.env.TESS_S1_UNLOAD_AFTER_CLEAN
    else process.env.TESS_S1_UNLOAD_AFTER_CLEAN = prevUnload
  })

  // Case 1: TESS_S1_UNLOAD_AFTER_CLEAN=1 unloads immediately after clean finishes.
  process.env.TESS_S1_UNLOAD_AFTER_CLEAN = '1'
  const f1 = fakeWorkerFactory()
  const autoUnload = new LocalNormalizer(MODEL_DIR, f1.create)
  t.after(() => autoUnload.dispose())
  const p1 = autoUnload.clean('u1', 'hello world', 'dictation', new AbortController().signal)
  assert.equal(f1.workers.length, 1)
  f1.workers[0].emit('message', { id: 'u1', text: 'Hello world.' })
  assert.equal(await p1, 'Hello world.')
  assert.equal(f1.workers[0].killed, true)
  assert.equal(autoUnload.busy, false)

  // Case 2: releaseMemoryPressure unloads idle immediately, and defers while busy.
  delete process.env.TESS_S1_UNLOAD_AFTER_CLEAN
  const f2 = fakeWorkerFactory()
  const normalizer = new LocalNormalizer(MODEL_DIR, f2.create)
  t.after(() => normalizer.dispose())

  // Idle prepare then releaseMemoryPressure -> killed immediately.
  const prep = normalizer.prepare()
  f2.workers[0].emit('message', { prepared: true })
  assert.equal(await prep, true)
  assert.equal(f2.workers[0].killed, false)
  normalizer.releaseMemoryPressure?.()
  assert.equal(f2.workers[0].killed, true)

  // Busy clean -> releaseMemoryPressure waits for completion, then unloads immediately.
  const p2 = normalizer.clean('m1', 'keep this', 'dictation', new AbortController().signal)
  assert.equal(f2.workers.length, 2)
  normalizer.releaseMemoryPressure?.()
  assert.equal(f2.workers[1].killed, false)
  f2.workers[1].emit('message', { id: 'm1', text: 'Keep this.' })
  assert.equal(await p2, 'Keep this.')
  assert.equal(f2.workers[1].killed, true)

  // Cancelled clean with pending memory pressure -> aborts immediately and ignores late reply.
  const stop = new AbortController()
  const p3 = normalizer.clean('m2', 'drop this', 'dictation', stop.signal)
  normalizer.releaseMemoryPressure?.()
  stop.abort()
  await assert.rejects(p3, /abort/i)
  assert.equal(f2.workers[2].killed, true)
  f2.workers[2].emit('message', { id: 'm2', text: 'late' })
  assert.equal(normalizer.busy, false)
})

test('failed prepare recovers and removes worker listeners cleanly', async (t) => {
  const { workers, create } = fakeWorkerFactory()
  const formatter = new LocalNormalizer(MODEL_DIR, create)
  t.after(() => formatter.dispose())

  const p1 = formatter.prepare()
  assert.equal(workers[0].listenerCount('message'), 1)
  workers[0].emit('message', { prepared: false })
  assert.equal(await p1, false)
  assert.equal(workers[0].killed, true)
  assert.equal(workers[0].listenerCount('message'), 0)
  assert.equal(workers[0].listenerCount('exit'), 0)
  assert.equal(workers[0].listenerCount('error'), 0)

  // Subsequent prepare starts a fresh worker and recovers cleanly.
  const p2 = formatter.prepare()
  assert.equal(workers.length, 2)
  workers[1].emit('exit', 1)
  assert.equal(await p2, false)
  assert.equal(workers[1].listenerCount('message'), 0)
  assert.equal(workers[1].killed, true)

  const p3 = formatter.prepare()
  assert.equal(workers.length, 3)
  workers[2].emit('message', { prepared: true })
  assert.equal(await p3, true)
  assert.equal(workers[2].listenerCount('message'), 0)
})

test('skipping during a cold load stops preparation without evicting a ready worker', async (t) => {
  const { workers, create } = fakeWorkerFactory()
  const formatter = new LocalNormalizer(MODEL_DIR, create)
  t.after(() => formatter.dispose())
  const cold = formatter.prepare()
  formatter.cancelPreparation()
  assert.equal(await cold, false)
  assert.equal(workers[0].killed, true)
  const next = formatter.prepare()
  workers[0].emit('message', { prepared: true })
  workers[1].emit('message', { prepared: true })
  assert.equal(await next, true)
  formatter.cancelPreparation()
  assert.equal(workers[1].killed, false)
})

test(
  'real S1-mini worker produces exact baseline output on synthetic suite',
  { skip: !MODEL_DIR || !existsSync(MODEL_FILE) },
  async (t) => {
    const formatter = new LocalNormalizer(MODEL_DIR)
    t.after(() => formatter.dispose())
    assert.equal(await formatter.prepare(), true)
    const signal = new AbortController().signal

    assert.equal(
      await formatter.clean(
        'case-a',
        'Hello there. I would like to schedule a meeting for tomorrow afternoon.',
        'dictation',
        signal,
      ),
      'Hello there. I would like to schedule a meeting for tomorrow afternoon.',
    )
    assert.equal(
      await formatter.clean(
        'case-b',
        'um please send the the report on friday wait actually on thursday',
        'dictation',
        signal,
      ),
      'Please send the report on Thursday.',
    )
    assert.equal(
      await formatter.clean(
        'case-c',
        'open SpeechService.ts on tess-1 and check s1-worker.ts',
        'dictation',
        signal,
      ),
      'Open SpeechService.ts on tess-1 and check s1-worker.ts.',
    )
    assert.equal(
      await formatter.clean(
        'case-d',
        'hi team please review the pull request by five pm thanks',
        'email',
        signal,
      ),
      'Hi Team,\n\nPlease review the pull request by 5pm,\n\nThanks,',
    )
    assert.equal(
      await formatter.clean(
        'case-e',
        'first check memory second check latency third verify cancellation',
        'list',
        signal,
      ),
      '1. Check memory.\n2. Check latency.\n3. Verify cancellation.',
    )
  },
)
