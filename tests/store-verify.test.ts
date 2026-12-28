import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { DEFAULT_MODEL_ID } from '../src/recognition/index.js'
import { releaseFor } from '../src/recognition/models.js'
import { install, invalidateVerifyCache, verify, workerVerifyScope } from '../src/recognition/store.js'

const MODEL_BYTES = 1024 * 1024 // 1 MiB (> 512 KiB so start/middle/end are distinct)

function cacheDir() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'user'
  return join(tmpdir(), `tess-voice-verify-${uid}`)
}

function receiptPathForScope(scope: string) {
  const scopeHash = createHash('sha256').update(scope).digest('hex').slice(0, 32)
  return join(cacheDir(), `scope-${scopeHash}.json`)
}

function makeSyntheticModel(content: Buffer, filename = 'synthetic-model.gguf') {
  return {
    ...releaseFor(DEFAULT_MODEL_ID),
    filename,
    size: content.length,
    sha256: createHash('sha256').update(content).digest('hex'),
  }
}

const hasProcIO = existsSync('/proc/self/io')
function readRchar(): number {
  if (!hasProcIO) return 0
  const text = readFileSync('/proc/self/io', 'utf8')
  const match = /^rchar:\s*(\d+)/m.exec(text)
  return match ? Number(match[1]) : -1
}

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'store-verify-test-'))
  const scope = `test-scope-${randomUUID()}`
  const prevScope = process.env.TESS_VERIFY_SCOPE
  const prevFull = process.env.TESS_VERIFY_FULL
  process.env.TESS_VERIFY_SCOPE = scope
  delete process.env.TESS_VERIFY_FULL
  t.after(async () => {
    if (prevScope === undefined) delete process.env.TESS_VERIFY_SCOPE
    else process.env.TESS_VERIFY_SCOPE = prevScope
    if (prevFull === undefined) delete process.env.TESS_VERIFY_FULL
    else process.env.TESS_VERIFY_FULL = prevFull
    await rm(receiptPathForScope(scope), { force: true })
    await rm(root, { recursive: true, force: true })
  })
  const content = Buffer.alloc(MODEL_BYTES)
  for (let i = 0; i < content.length; i += 4) {
    content.writeUInt32LE((i * 2654435761) >>> 0, i)
  }
  const model = makeSyntheticModel(content)
  const filePath = join(root, model.filename)
  await writeFile(filePath, content)
  return { root, scope, content, model, filePath }
}

test('cancelling formatter startup prevents a disk read or a new verification receipt', async (t) => {
  const { root, model, scope } = await setup(t)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(verify(root, model, { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(existsSync(receiptPathForScope(scope)), false)
  assert.equal(await verify(root, model), true)
  await assert.rejects(verify(root, model, { signal: controller.signal }), { name: 'AbortError' })
})

function runChildVerify(
  root: string,
  model: ReturnType<typeof makeSyntheticModel>,
  scope: string,
  extraEnv: Record<string, string> = {},
) {
  const script = `
    import { existsSync, readFileSync } from 'node:fs';
    import { verify } from './src/recognition/store.ts';
    const rchar = () => !existsSync('/proc/self/io') ? 0 : Number(/^rchar:\\s*(\\d+)/m.exec(readFileSync('/proc/self/io', 'utf8'))[1]);
    const before = rchar();
    const ok = await verify(process.argv[1], JSON.parse(process.argv[2]));
    const after = rchar();
    console.log(JSON.stringify({ ok, deltaRchar: after - before }));
  `
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', script, root, JSON.stringify(model)],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        TESS_VERIFY_SCOPE: scope,
        TESS_VERIFY_FULL: '',
        ...extraEnv,
      },
    },
  )
  return JSON.parse(out.trim()) as { ok: boolean; deltaRchar: number }
}

test('cold verify hashes full file, repeated verify uses fast path, and root has no sidecars', async (t) => {
  const { root, scope, model } = await setup(t)
  const beforeCold = readRchar()
  assert.equal(await verify(root, model), true)
  const coldDelta = readRchar() - beforeCold
  if (hasProcIO)
    assert.ok(coldDelta >= model.size, `expected cold read >= ${model.size}, got ${coldDelta}`)

  // Ensure zero sidecar files inside root.
  assert.deepEqual(await readdir(root), [model.filename])

  // Receipt exists in private temp dir with 0o600 permissions inside 0o700 dir.
  const dirStat = await lstat(cacheDir())
  assert.equal(dirStat.mode & 0o777, 0o700)
  const recPath = receiptPathForScope(scope)
  const recStat = await lstat(recPath)
  assert.equal(recStat.mode & 0o777, 0o600)
  const receipt = JSON.parse(await readFile(recPath, 'utf8'))
  assert.ok(receipt[resolve(join(root, model.filename))])

  // Repeated verify in same scope takes fast path (< 256 KiB read).
  const beforeWarm = readRchar()
  assert.equal(await verify(root, model), true)
  const warmDelta = readRchar() - beforeWarm
  if (hasProcIO) assert.ok(warmDelta < 256 * 1024, `expected warm read < 256 KiB, got ${warmDelta}`)
})

test('shared TESS_VERIFY_SCOPE lets sibling child hit fast path while another scope hashes fully', async (t) => {
  const { root, scope, model } = await setup(t)
  const otherScope = `other-scope-${randomUUID()}`
  t.after(() => rm(receiptPathForScope(otherScope), { force: true }))

  // Child 1: cold full hash in scope.
  const child1 = runChildVerify(root, model, scope)
  assert.equal(child1.ok, true)
  if (hasProcIO) assert.ok(child1.deltaRchar >= model.size, `child1 deltaRchar=${child1.deltaRchar}`)

  // Child 2: same scope -> fast path (only samples <= 192 KiB + tiny receipt).
  const child2 = runChildVerify(root, model, scope)
  assert.equal(child2.ok, true)
  if (hasProcIO) assert.ok(child2.deltaRchar < 300 * 1024, `child2 deltaRchar=${child2.deltaRchar}`)

  // Child 3: different scope -> must run full SHA-256.
  const child3 = runChildVerify(root, model, otherScope)
  assert.equal(child3.ok, true)
  if (hasProcIO) assert.ok(child3.deltaRchar >= model.size, `child3 deltaRchar=${child3.deltaRchar}`)

  assert.deepEqual(await readdir(root), [model.filename])
})

test('tampering at start, middle, or end (even with restored mtime) rejects and returns false', async (t) => {
  const offsets = [
    { name: 'start', offset: 16 },
    { name: 'middle', offset: Math.floor((MODEL_BYTES - 65536) / 2) + 128 },
    { name: 'end', offset: MODEL_BYTES - 32 },
  ]
  for (const { name, offset } of offsets) {
    await t.test(`tamper at ${name}`, async (st) => {
      const { root, model, filePath } = await setup(st)
      assert.equal(await verify(root, model), true)
      const orig = await stat(filePath)
      const fh = await open(filePath, 'r+')
      const byte = Buffer.alloc(1)
      await fh.read(byte, 0, 1, offset)
      byte[0] ^= 0xff
      await fh.write(byte, 0, 1, offset)
      await fh.close()
      // Attempt to hide modification by restoring atime/mtime.
      await utimes(filePath, orig.atime, orig.mtime)

      assert.equal(await verify(root, model), false)
      assert.deepEqual(await readdir(root), [model.filename])
    })
  }
})

test('replacing file, changing size, or changing expected sha256 all invalidate fast path', async (t) => {
  const { root, content, model, filePath } = await setup(t)
  assert.equal(await verify(root, model), true)

  // Different expected sha256 must fail.
  const wrongHash = { ...model, sha256: '0'.repeat(64) }
  assert.equal(await verify(root, wrongHash), false)

  // Different size (truncated) must fail.
  await writeFile(filePath, content.subarray(0, content.length - 1))
  assert.equal(await verify(root, model), false)

  // Restore exact bytes via a new file (new inode).
  const alt = join(root, 'replacement.tmp')
  await writeFile(alt, content)
  await rm(filePath)
  const { rename } = await import('node:fs/promises')
  await rename(alt, filePath)
  // Full hash verifies valid replacement and updates receipt.
  assert.equal(await verify(root, model), true)

  // Replace with same-size corrupt bytes (new inode).
  const corrupt = Buffer.from(content)
  corrupt[4096] ^= 0xaa
  await writeFile(filePath, corrupt)
  assert.equal(await verify(root, model), false)
})

test('forceFullHash option and TESS_VERIFY_FULL=1 bypass session cache', async (t) => {
  const { root, scope, model } = await setup(t)
  assert.equal(await verify(root, model), true)

  const beforeOpt = readRchar()
  assert.equal(await verify(root, model, { forceFullHash: true }), true)
  const optDelta = readRchar() - beforeOpt
  if (hasProcIO) assert.ok(optDelta >= model.size, `forceFullHash read ${optDelta} < ${model.size}`)

  const childEnv = runChildVerify(root, model, scope, { TESS_VERIFY_FULL: '1' })
  assert.equal(childEnv.ok, true)
  if (hasProcIO)
    assert.ok(childEnv.deltaRchar >= model.size, `TESS_VERIFY_FULL read ${childEnv.deltaRchar}`)
})

test('corrupt cache JSON degrades gracefully to full SHA-256 and recovers', async (t) => {
  const { root, scope, model } = await setup(t)
  await mkdir(cacheDir(), { recursive: true, mode: 0o700 })
  await chmod(cacheDir(), 0o700)
  const recPath = receiptPathForScope(scope)
  await writeFile(recPath, '{corrupt json!!!', { mode: 0o600 })

  const before = readRchar()
  assert.equal(await verify(root, model), true)
  const delta = readRchar() - before
  if (hasProcIO)
    assert.ok(delta >= model.size, `expected full fallback read >= ${model.size}, got ${delta}`)

  // Receipt should now be valid JSON again.
  const recovered = JSON.parse(await readFile(recPath, 'utf8'))
  assert.ok(recovered[resolve(join(root, model.filename))])
})

test('invalidateVerifyCache clears entry and install always verifies full SHA-256', async (t) => {
  const { root, scope, content, model, filePath } = await setup(t)
  assert.equal(await verify(root, model), true)
  await invalidateVerifyCache(filePath)
  const rec = JSON.parse(await readFile(receiptPathForScope(scope), 'utf8'))
  assert.equal(rec[resolve(filePath)], undefined)

  // Re-verify populates cache; install fast-skip still runs full SHA-256 without network.
  assert.equal(await verify(root, model), true)
  const beforeInstall = readRchar()
  await install(root, model, undefined, new AbortController().signal)
  const installDelta = readRchar() - beforeInstall
  if (hasProcIO)
    assert.ok(installDelta >= model.size, `install fast-skip read ${installDelta} < ${model.size}`)

  // Verify small file (<= 192 KiB) full-sample branch also works and catches tampering.
  const smallBytes = Buffer.from(content.subarray(0, 100_000))
  const smallModel = makeSyntheticModel(smallBytes, 'small.gguf')
  const smallPath = join(root, smallModel.filename)
  await writeFile(smallPath, smallBytes)
  assert.equal(await verify(root, smallModel), true)
  assert.equal(await verify(root, smallModel), true)
  smallBytes[50_000] ^= 0xff
  await writeFile(smallPath, smallBytes)
  assert.equal(await verify(root, smallModel), false)
})

test('each model worker role reuses exactly its own random scope', () => {
  const a = workerVerifyScope('speech')
  const b = workerVerifyScope('cleanup')
  assert.notEqual(a, b)
  assert.equal(workerVerifyScope('speech'), a)
  assert.equal(workerVerifyScope('cleanup'), b)
  assert.match(a, /^[0-9a-f-]{36}$/)
})
