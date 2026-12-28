import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalRecognition } from '../src/recognition/local.js'
import { NativeNano, readNanoResult } from '../src/recognition/nano.js'
import { COHERE_NANO_ID as modelId } from '../src/recognition/models.js'

function number(i: number) {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(i >>> 0)
  return b
}
function field(text: string) {
  const bytes = Buffer.from(text)
  return Buffer.concat([number(bytes.length), bytes])
}
function fixture() {
  const score = Buffer.alloc(4)
  score.writeFloatLE(0.75)
  return Buffer.concat([
    number(3),
    number(0),
    number(0),
    field('de'),
    field('Grüße, Zoë.'),
    number(1),
    field('Grüße, Zoë.'),
    number(0),
    number(840),
    number(2),
    field('Grüße,'),
    number(0),
    number(380),
    field('Zoë.'),
    number(420),
    number(840),
    number(1),
    field('ë'),
    number(-1),
    number(-1),
    score,
  ])
}

test('the direct speech worker preserves UTF-8, real timings, missing intervals and probability', () => {
  const bytes = fixture()
  assert.deepEqual(readNanoResult(bytes), {
    timestampKind: 'word',
    aborted: false,
    truncated: false,
    language: 'de',
    text: 'Grüße, Zoë.',
    segments: [{ text: 'Grüße, Zoë.', t0Ms: 0, t1Ms: 840 }],
    words: [
      { text: 'Grüße,', t0Ms: 0, t1Ms: 380 },
      { text: 'Zoë.', t0Ms: 420, t1Ms: 840 },
    ],
    tokens: [{ text: 'ë', t0Ms: -1, t1Ms: -1, p: 0.75 }],
  })
  bytes.writeUInt32LE(1, 8)
  assert.equal(readNanoResult(bytes).truncated, true)
  bytes.writeUInt32LE(1, 4)
  assert.equal(readNanoResult(bytes).aborted, true)
})

test('incomplete, excessive, unexpected and failed speech replies cannot become final text', () => {
  const message = fixture()
  for (let n = 0; n < message.length; n++) assert.throws(() => readNanoResult(message.subarray(0, n)))
  assert.throws(() => readNanoResult(Buffer.concat([message, number(0)])), /Unexpected/)
  assert.throws(() => readNanoResult(Buffer.concat([number(-1), field('short window')])), /short window/)
  message.writeUInt32LE(0xffffffff, 12)
  assert.throws(() => readNanoResult(message), /Invalid/)
  message.writeUInt32LE(99, 0)
  assert.throws(() => readNanoResult(message), /timestamp/)
})

test('a bundled helper never counts as installed weights and cancelled preparation releases it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'tess-nano-'))
  let launched = 0
  const recognition = new LocalRecognition(root, 60000, {
    modelId,
    usesGGUF: true,
    spawn: () => {
      launched++
      return new NativeNano(join(root, 'nonexistent'), root, root, 'cpu')
    },
  })
  t.after(async () => {
    recognition.dispose()
    await rm(root, { recursive: true, force: true })
  })
  assert.equal((await recognition.list()).find((m) => m.id === modelId)?.installed, false)
  const pending = recognition.prepare(modelId)
  recognition.releaseIdle()
  assert.equal(await pending, false)
  assert.equal(await recognition.prepare(modelId), false)
  assert.equal(launched, 2)
  const session = recognition.start(
    { modelId, id: 'cold' },
    () => assert.fail(),
    () => assert.fail(),
  )
  session.cancel()
  assert.equal(await session.verified, false)
  assert.equal(await session.ready, false)
})
