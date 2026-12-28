import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NeuralSpeech } from '../src/recognition/neural.js'
import { LocalRecognition } from '../src/recognition/local.js'
import { COHERE_NANO_ID } from '../src/recognition/models.js'
import { S1_ID, S1_NAME } from '../src/shared/normalizer.js'
import type { Preferences } from '../src/shared/preferences.js'

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'tess-test-service-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function openService(t: TestContext, models?: string) {
  const dir = workspace(t)
  const service = spawn(
    process.execPath,
    ['--import', 'tsx', 'src/main/mac-service.ts', dir, ...(models ? [models] : [])],
    {
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  t.after(() => {
    if (service.exitCode === null) service.kill()
  })
  const lines = createInterface({ input: service.stdout })[Symbol.asyncIterator]()
  let serial = 0
  async function send(op: string, body: object = {}) {
    const requestId = ++serial
    service.stdin.write(JSON.stringify({ op, body, requestId }) + '\n')
    for (;;) {
      const line = await lines.next()
      if (line.done) throw Error('Local service exited early')
      const msg = JSON.parse(line.value)
      if (msg.event) continue
      assert.equal(msg.requestId, requestId)
      if (msg.error) throw Error(msg.error)
      return msg.result
    }
  }
  return { send, service }
}

test('the private service accepts only known operations, controls memory and never grants insert on cancellation', async (t) => {
  const { send, service } = openService(t)
  const startup = await send('init')
  const preferences = startup.preferences as Preferences
  assert.ok(preferences.draw)
  assert.equal(preferences.overlay, 'mini')
  assert.ok(preferences.keepReady)
  assert.ok(!preferences.keepDrawings && !preferences.keepAudio)
  assert.equal(startup.shortcut.key, 49)
  assert.equal(startup.shortcutKeyNames['49'], 'Space')
  assert.equal(startup.shortcutKeyNames['36'], 'Return')
  for (const [code, name] of Object.entries(startup.shortcutKeyNames)) {
    const binding = await send('shortcut', { value: 'Control+Alt+' + name })
    assert.deepEqual(binding, { key: Number(code), modifiers: 0xc0000, modifierOnly: false })
  }
  await assert.rejects(send('shortcut', { value: 'A' }), /different shortcut/)
  assert.equal((await send('init')).preferences.shortcut, 'Alt+Space')
  assert.equal((await send('save', { patch: { shortcut: 'RightCommand' } })).shortcut.key, 54)
  assert.equal((await send('save', { patch: { shortcut: '' } })).shortcut, null)
  assert.equal((await send('save', { patch: { shortcut: 'Alt+Space' } })).shortcut.key, 49)
  await assert.rejects(send('post'), /Unknown local command/)
  await assert.rejects(send('save', { patch: { shortcut: 'X' } }), /Unsupported/)
  await assert.rejects(send('save', { patch: { accelerator: 'neural' } }), /Install Core ML/)
  assert.equal((await send('save', { patch: { keepReady: false } })).preferences.keepReady, false)
  await send('memory', { pressure: true })
  const id = crypto.randomUUID()
  const started = await send('begin', { id, app: 'Mail', token: 'reserved', kind: 'dictation' })
  assert.equal(started.mode, 'Mail')
  assert.equal(started.autoPaste, true)
  await send('cancel', { id })
  await assert.rejects(send('finish', { id }), /no longer active/)
  await send('releaseIdle')
  assert.deepEqual(await send('list'), [])
  assert.deepEqual(await send('list', { meetings: true }), [])
  const exit = once(service, 'exit')
  service.stdin.end()
  assert.equal((await exit)[0], 0)
})

// Feed the installer’s synthetic speech through the actual recognizer. The
// native editor remains the only component allowed to act on a returned token.
test(
  'the Mac host may paste text alongside a sketch, never after cancel, for meetings or when disabled',
  {
    skip: !process.env.TESS_PASTE_MODELS || !process.env.TESS_PASTE_FIXTURE,
    timeout: 300_000,
  },
  async (t) => {
    const { send, service } = openService(t, process.env.TESS_PASTE_MODELS)
    const pcm = readFileSync(process.env.TESS_PASTE_FIXTURE!)
    const preferences = (await send('init')).preferences as Preferences
    const modes = preferences.modes.map((mode) => ({ ...mode, language: 'en', cleanup: false }))
    await send('save', {
      patch: {
        modelId: COHERE_NANO_ID,
        modes,
        shortcut: 'LeftAlt',
        lowCPU: true,
        draw: true,
        realtime: false,
      },
    })
    async function record(
      kind: 'meeting' | 'dictation',
      expected: 'paste' | 'review' | 'cancel',
      app = 'Notes',
      withCleanup = false,
    ) {
      const id = crypto.randomUUID()
      const token = crypto.randomUUID()
      const start = await send('begin', { token, id, kind, app })
      assert.equal(start.cleanup, withCleanup)
      for (let offset = 0; offset < pcm.length; offset += 4096) {
        await send('feed', { id, pcm: pcm.subarray(offset, offset + 4096).toString('base64') })
      }
      if (expected === 'cancel') await send('cancel', { id })
      else {
        const result = await send('finish', { id, illustrated: true })
        assert.equal(result.entry.id, id)
        assert.equal(result.entry.app, app)
        assert.ok(result.entry.text.trim())
        assert.equal(result.warning, undefined)
        if (withCleanup) assert.equal(result.entry.formatter, S1_NAME)
        assert.equal(result.token, expected === 'paste' ? token : null)
      }
      await assert.rejects(send('finish', { id }), /no longer active/)
    }
    await record('dictation', 'paste')
    await record('dictation', 'cancel')
    await record('dictation', 'paste')
    await send('save', { patch: { autoPaste: false } })
    await record('dictation', 'review')
    await send('save', {
      patch: { autoPaste: true, modes: modes.map((m) => ({ ...m, autoPaste: false })) },
    })
    await record('dictation', 'review')
    await send('save', { patch: { modes } })
    await record('meeting', 'review')
    if (process.env.TESS_PASTE_S1 === '1') {
      // These destination labels exercise mode selection. No editor is opened.
      await send('save', {
        patch: { modes: modes.map((m) => ({ ...m, cleanup: true, languageModel: S1_ID })) },
      })
      await record('dictation', 'paste', 'T3 Code', true)
    }
    const done = once(service, 'exit')
    service.stdin.end()
    assert.equal((await done)[0], 0)
  },
)

test('the native inference port maps real timestamps, reloads on release and ignores a late cancelled result', async (t) => {
  const dir = workspace(t)
  const script = join(dir, 'worker.cjs')
  writeFileSync(
    script,
    [
      "const send=p=>process.stdout.write(JSON.stringify(p)+'\\n')",
      "send({id:'', device:'cpuAndNeuralEngine'})",
      "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{",
      'const {id,pcm,language}=JSON.parse(line)',
      "if(language!=='en'||Buffer.from(pcm,'base64').length===0)process.exit(2)",
      "setTimeout(()=>send({id,text:'Test.',words:[{text:'Test.',startMs:40,endMs:280,confidence:0.87}]}),10)",
      '})',
    ].join('\n'),
  )
  let count = 0
  const alternate = {
    modelId: COHERE_NANO_ID,
    spawn: () => {
      count++
      return new NeuralSpeech(process.execPath, script)
    },
  }
  const recognizer = new LocalRecognition(dir, 20_000, alternate)
  t.after(() => recognizer.dispose())
  assert.equal(await recognizer.prepare(COHERE_NANO_ID), true)
  const installed = (await recognizer.list()).find((m) => m.id === COHERE_NANO_ID)
  assert.equal(installed?.installed, true)
  const run = () => {
    const session = recognizer.start(
      { id: crypto.randomUUID(), modelId: COHERE_NANO_ID, language: 'en', realtime: false },
      () => {},
      () => {},
    )
    session.feed(new Float32Array(9600).fill(0.5))
    return session
  }
  const first = run()
  assert.throws(() => recognizer.setAlternate(), /Finish recording/)
  const transcript = await first.finish()
  assert.equal(transcript.text, 'Test.')
  assert.deepEqual(transcript.words, [{ text: 'Test.', startMs: 40, endMs: 280, confidence: 0.87 }])
  assert.equal(count, 1)
  const next = run()
  const pending = next.finish()
  next.cancel()
  await assert.rejects(pending, /cancel/)
  const last = run()
  assert.equal((await last.finish()).id, last.id)
  assert.equal(count, 2)
  recognizer.releaseIdle()
  recognizer.setAlternate()
  assert.equal((await recognizer.list()).find((m) => m.id === COHERE_NANO_ID)?.installed, false)
})
