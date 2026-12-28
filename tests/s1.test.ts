import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { LocalNormalizer, type CleanupRequest } from '../src/main/s1.js'
import { passages, s1Prefix, s1Suffix } from '../src/main/s1-prompt.js'
import { defaultPreferences } from '../src/shared/preferences.js'
import { S1_ID } from '../src/shared/normalizer.js'
import { finishFormat } from '../src/main/language.js'

test('S1-mini uses the prescribed control line and a non-thinking assistant turn', () => {
  assert.match(
    s1Prefix('message'),
    /\[Styling: semi-casual\] \[Structure: prose\] \[Context: general\]\n$/,
  )
  assert.match(s1Prefix('list'), /\[Structure: lists\]/)
  assert.match(s1Prefix('email'), /\[Styling: formal\].*\[Context: email\]/)
  assert.equal(s1Suffix, '<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n')
})

test('long passages retain all words and never split an identifier', () => {
  const original = 'Hello 💬. Please look at SpeechService.ts on tess-1. '.repeat(400).trim()
  const chunks = [...passages(original, (text) => text.length <= 135)]
  assert.ok(chunks.every((text) => text.length <= 135))
  assert.equal(chunks.join(' '), original)
  assert.throws(() => [...passages('z'.repeat(5000), (text) => text.length < 50)], /too long/)
})

test('a cancelled cleanup terminates its worker and ignores late replies', async (t) => {
  const workers: Array<EventEmitter & { killed: boolean; sent: CleanupRequest[] }> = []
  const formatter = new LocalNormalizer('/models', () => {
    const worker = Object.assign(new EventEmitter(), {
      killed: false,
      sent: [] as CleanupRequest[],
      send(message: CleanupRequest) {
        this.sent.push(message)
      },
      kill() {
        this.killed = true
      },
    })
    workers.push(worker)
    return worker as unknown as ChildProcess
  })
  t.after(() => formatter.dispose())
  const stop = new AbortController()
  const first = formatter.clean('a', 'cancel this', 'dictation', stop.signal)
  stop.abort()
  await assert.rejects(first, /abort/i)
  assert.equal(workers[0].killed, true)
  const second = formatter.clean('b', 'next', 'dictation', new AbortController().signal)
  workers[0].emit('message', { id: 'a', text: 'late' })
  workers[1].emit('message', { id: 'a', text: 'wrong session' })
  assert.equal(formatter.busy, true)
  workers[1].emit('message', { id: 'b', text: 'Next.' })
  assert.equal(await second, 'Next.')
  assert.equal(formatter.busy, false)
})

test('non-English, verbatim and disabled cleanup never invoke S1-mini or a service', async (t) => {
  const prefs = defaultPreferences('darwin')
  const mode = { ...prefs.modes[0], languageModel: S1_ID }
  const signal = new AbortController().signal
  const network = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('Unexpected request')
  })
  assert.match(await finishFormat('a', 'Bonjour le monde.', mode, prefs, 'fr', signal), /Bonjour/)
  assert.equal(
    await finishFormat('b', 'test one', { ...mode, cleanup: false }, prefs, 'en', signal),
    'test one',
  )
  assert.equal(
    await finishFormat('c', 'test one', { ...mode, style: 'verbatim' }, prefs, 'en', signal),
    'test one',
  )
  assert.equal(network.mock.callCount(), 0)
})
