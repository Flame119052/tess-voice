import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { LocalNormalizer } from '../src/main/s1.js'
import { NativeS1 } from '../src/main/s1-native.js'

test('native formatting refuses missing weights and releases a cancelled cold load', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tess-s1-'))
  const formatter = new LocalNormalizer(dir, () => new NativeS1(join(dir, 'absent'), dir, 'cpu'))
  t.after(async () => {
    formatter.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  const cancel = new AbortController()
  formatter.preverify(cancel.signal)
  assert.equal(formatter.busy, false)
  const pending = formatter.clean('a', 'cancel this', 'dictation', cancel.signal)
  cancel.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(formatter.busy, false)
  assert.equal(await formatter.prepare(), false)
  await assert.rejects(
    formatter.clean('b', 'verify before starting', 'dictation', new AbortController().signal),
    /Verify S1-mini/,
  )
  assert.equal(formatter.busy, false)
})

const helper = process.env.TESS_TEST_S1_WORKER
const models = process.env.SUPERWHISPER_TEST_MODELS
test(
  'the standalone S1 helper uses the same prompt and refuses indivisible long inputs',
  { skip: !helper || !models },
  async (t) => {
    const mac = process.platform === 'darwin'
    const libs = mac ? 'mac-arm64-metal' : 'linux-x64'
    const backends = resolve('node_modules/@node-llama-cpp', libs, 'bins', libs)
    const formatter = new LocalNormalizer(
      models!,
      () => new NativeS1(resolve(helper!), backends, mac ? 'metal' : 'cpu'),
    )
    t.after(() => formatter.dispose())
    const signal = new AbortController().signal
    const ready = formatter.prepare()
    const result = formatter.clean(
      'a',
      'Hello there. I would like to schedule a meeting for tomorrow afternoon.',
      'dictation',
      signal,
    )
    assert.equal(await ready, true)
    assert.equal(await result, 'Hello there. I would like to schedule a meeting for tomorrow afternoon.')
    await assert.rejects(formatter.clean('b', 'test/'.repeat(650), 'dictation', signal), /too long/)
    assert.equal(formatter.busy, false)
  },
)
