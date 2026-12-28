// Run the actual packaged service with disposable storage and generated speech.
// No microphone, editor, real library, network requests or app windows.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { practiceSet, generateSample } from './practice-fixtures.mjs'
import { COHERE_NANO_ID } from '../dist/src/recognition/models.js'
import { S1_ID } from '../dist/src/shared/normalizer.js'

const [, , command, folder, weights] = process.argv
const { examples, tests } = practiceSet()
const checks = [tests[0], tests[1], tests[5], tests[10]]
const all = [...examples, ...checks]
if (!command || !folder)
  throw Error(
    'Use --generate and a new directory, or an app path, fixtures directory and model directory.',
  )
const path = (index) => join(folder, 'clip-' + index + '.f32le')
if (command === '--generate') {
  mkdirSync(folder, { mode: 0o700 })
  for (const [i, [spoken]] of all.entries())
    writeFileSync(path(i), generateSample(spoken), { mode: 0o600, flag: 'wx' })
  console.log('Generated ' + all.length + ' synthetic practice inputs.')
  process.exit(0)
}
if (!weights) throw Error('Provide a directory containing the two installed models.')
const local = command === '--checkout'
const root = local ? resolve('.') : resolve(command, 'Contents/Resources')
const engine = local ? process.execPath : resolve(command, 'Contents/Helpers/tess-engine')
const profile = mkdtempSync(join(tmpdir(), 'tess-test-practice-'))
const service = spawn(
  engine,
  [
    '--no-warnings',
    '--max-semi-space-size=4',
    join(root, 'dist/src/main/mac-service.js'),
    profile,
    resolve(weights),
  ],
  {
    cwd: root,
    env: { ...process.env, NODE_LLAMA_CPP_SKIP_DOWNLOAD: 'true', OMP_NUM_THREADS: '1' },
    stdio: ['pipe', 'pipe', 'inherit'],
  },
)
const closed = once(service, 'close')
const lines = createInterface({ input: service.stdout })[Symbol.asyncIterator]()
let serial = 0
async function call(op, body = {}) {
  const requestId = ++serial
  service.stdin.write(JSON.stringify({ requestId, op, body }) + '\n')
  for (;;) {
    const line = await lines.next()
    if (line.done) throw Error('Engine stopped unexpectedly.')
    const reply = JSON.parse(line.value)
    if (reply.event) {
      if (reply.event.type === 'failure') throw Error(reply.event.error)
      continue
    }
    assert.equal(reply.requestId, requestId)
    if (reply.error) throw Error(reply.error)
    return reply.result
  }
}
async function take(index, training) {
  const id = randomUUID()
  const pcm = readFileSync(path(index))
  assert.ok(pcm.length > 0 && pcm.length < 20 * 64000 && pcm.length % 4 === 0)
  await call('begin', { id, kind: 'dictation', training })
  for (let offset = 0; offset < pcm.length; offset += 64000) {
    await call('feed', { id, pcm: pcm.subarray(offset, offset + 64000).toString('base64') })
  }
  const done = await call('finish', { id })
  assert.equal(done.token, null)
  assert.equal(done.entry.id, id)
  assert.equal(done.entry.audio, false)
  return done
}
try {
  const { preferences: p, s1Installed, metalInstalled } = await call('init')
  assert.ok(s1Installed && metalInstalled)
  const modes = p.modes.map((m) =>
    m.id === 'default' ? { ...m, language: 'en', cleanup: true, languageModel: S1_ID, modelId: '' } : m,
  )
  await call('save', {
    patch: {
      modelId: COHERE_NANO_ID,
      modeId: 'default',
      modes,
      lowCPU: true,
      keepReady: true,
      accelerator: 'metal',
      realtime: false,
      keepAudio: false,
      autoPaste: false,
    },
  })
  for (const [i, [spoken, target = spoken]] of examples.entries()) {
    const { entry } = await take(i, true)
    assert.equal(entry.text, entry.raw)
    assert.ok(!entry.formatter)
    const result = await call('approve', { id: entry.id, reviewed: target, approved: true })
    assert.equal(result.approved, i + 1)
  }
  assert.deepEqual(await call('list'), [])
  const start = performance.now()
  const trained = await call('train')
  console.log(
    JSON.stringify({ training: trained.result, trainMs: Math.round(performance.now() - start) }),
  )
  assert.equal(trained.approved, 0)
  assert.ok(trained.result.accepted)
  const lesson = await call('teach', { before: 'project atlas', after: 'Atlas', approved: true })
  const first = lesson.lessons.find((t) => t.stage === 's1')
  assert.ok(first && lesson.lessons.some((t) => t.stage === 's2'))
  const forgotten = await call('unteach', { id: first.id, approved: true })
  assert.deepEqual(forgotten.lessons, [])
  assert.ok(forgotten.profile.heads)
  for (const [i, [spoken, target]] of checks.entries()) {
    const { entry, warning } = await take(i + examples.length, false)
    const required = !!target
    console.log(
      JSON.stringify({ spoken, raw: entry.raw, text: entry.text, formatter: entry.formatter, warning }),
    )
    assert.equal(entry.text.includes('tess-1'), required)
    if (!required) assert.ok(entry.formatter?.includes('S1'))
    if (warning) assert.match(warning, /learned name/)
  }
  assert.equal((await call('list')).length, checks.length)
  assert.equal((await call('forget')).profile, null)
  console.log(
    'Ten clips, invisible practice history, profile acceptance, paired lesson removal, two new names, two controls and reset passed.',
  )
} finally {
  service.stdin.end()
  const timer = setTimeout(() => service.kill('SIGKILL'), 3000)
  try {
    await closed
  } finally {
    clearTimeout(timer)
    rmSync(profile, { recursive: true, force: true })
  }
}
