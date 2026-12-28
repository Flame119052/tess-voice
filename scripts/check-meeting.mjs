// Accelerated one-hour import. The only speech is generated here. Use --retain
// to exercise playback and disk reclamation in the disposable library.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Dictation } from '../dist/src/main/dictation.js'
import { Library } from '../dist/src/main/library.js'
import { LocalRecognition } from '../dist/src/recognition/index.js'
import { COHERE_NANO_ID } from '../dist/src/recognition/models.js'
import { generateSample } from './practice-fixtures.mjs'

const [, , models, flag] = process.argv
if (!models || models.startsWith('-') || (flag && flag !== '--retain'))
  throw Error('Provide the folder with Nano Q8, optionally followed by --retain.')
const keepAudio = flag === '--retain'
const rate = 16000
const seconds = 3600
const reference = 'Hello there. I would like to schedule a meeting for tomorrow afternoon.'
const sample = generateSample(reference)
const phrase = new Float32Array(sample.buffer, sample.byteOffset, sample.length / 4)
const silence = new Float32Array(rate)
const tokenize = (text) => text.toLowerCase().match(/[a-z]+/g)
const id = randomUUID()
const notes = 'Private notes stay separate.'
const root = mkdtempSync(join(tmpdir(), 'tess-meeting-test-'))
const bytes = () => statSync(join(root, 'library.sqlite')).size
const speech = new LocalRecognition(resolve(models), 0)
let library
let capture
try {
  library = new Library(root)
  const prefs = library.preferences
  library.save({
    ...prefs,
    keepAudio,
    lowCPU: true,
    modelId: COHERE_NANO_ID,
    modes: prefs.modes.map((mode) => ({ ...mode, language: 'en', cleanup: false })),
  })
  const events = []
  const unexpected = () => assert.fail('A meeting attempted to use an editor.')
  capture = new Dictation(
    speech,
    library,
    { setActive() {}, insert: unexpected, release: unexpected },
    (event) => events.push(event),
  )
  capture.begin({
    id,
    kind: 'meeting',
    modeId: prefs.modeId,
    title: 'Generated one-hour check',
    target: null,
    imported: true,
  })
  // Each await uses the regular file-import backpressure path. Never make an
  // hour-long array, even when keeping a recording for the playback check.
  await capture.feed(id, phrase, true)
  for (let remain = seconds * rate - 2 * phrase.length; remain > 0; remain -= rate) {
    await capture.feed(id, silence.subarray(0, Math.min(rate, remain)), true)
    assert.equal(capture.active, id, events[0]?.error)
  }
  await capture.feed(id, phrase, true)
  const { entry, inserted, warning } = await capture.finish(id, notes)
  assert.deepEqual(events, [])
  assert.equal(inserted, false)
  assert.equal(warning, undefined)
  assert.equal(entry.duration, seconds)
  assert.equal(entry.audio, keepAudio)
  assert.deepEqual(tokenize(entry.raw), tokenize(reference + ' ' + reference))
  library.close()
  library = new Library(root)
  const words = library.details(id).words
  assert.ok(words[0].startMs < 1000)
  assert.ok(words.at(-1).startMs > 3595000 && words.at(-1).endMs <= seconds * 1000)
  const storedBytes = bytes()
  if (keepAudio) {
    const read = (index) => Buffer.from(library.audioBlock(id, index).pcm, 'base64')
    assert.ok(read(0).some(Boolean))
    assert.ok(read(900).every((v) => v === 0))
    assert.ok(read(1799).some(Boolean))
    assert.equal(library.audioBlock(id, 1799).last, true)
    library.deleteAudio()
    for (let i = 0; i < 300 && bytes() > 524288; i++) await wait(100)
  }
  assert.ok(bytes() <= 524288)
  assert.throws(() => library.audioBlock(id, 0), /no saved recording/)
  assert.equal(library.get(id).raw, entry.raw)
  assert.equal(library.get(id).notes, notes)
  assert.equal(library.get(id).audio, false)
  console.log(
    JSON.stringify({
      keepAudio,
      seconds,
      words: words.length,
      lastWordMs: words.at(-1).startMs,
      storedBytes,
      finalBytes: bytes(),
    }),
  )
} finally {
  capture?.cancel()
  speech.dispose()
  library?.close()
  rmSync(root, { force: true, recursive: true })
}
