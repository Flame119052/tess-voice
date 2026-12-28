import { WaveRecording } from '../src/main/audio.js'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { Library } from '../src/main/library.js'
import { PersonalVoice } from '../src/main/personal.js'
import { Dictation } from '../src/main/dictation.js'
import { COHERE_NANO_ID } from '../src/recognition/models.js'
import { S1_ID } from '../src/shared/normalizer.js'
import type { Entry } from '../src/shared/api.js'

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'tess-voice-tests-'))
  const library = new Library(dir, 'darwin')
  const personal = new PersonalVoice(library)
  t.after(() => {
    personal.clear()
    library.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, library, personal }
}
const result = (id = crypto.randomUUID()) => ({
  id,
  text: 'Open test one.',
  language: 'en',
  words: ['Open', 'test', 'one.'].map((text, index) => ({
    text,
    startMs: index * 200,
    endMs: (index + 1) * 200,
    confidence: 0.62,
  })),
})
function pcm(n: number) {
  const bands = n < 5 ? [180, 400, 900] : [180, 1700, 2300]
  return Float32Array.from({ length: 9600 }, (_, i) => {
    const phase = (2 * Math.PI * (bands[Math.floor(i / 3200)] + n / 2) * i) / 16000 + n
    return 0.1 * (Math.sin(phase) + 0.4 * Math.cos(2 * phase))
  })
}
test('ten short reviews train a persistent gated profile without retaining recordings or examples', (t) => {
  const { library, personal, dir } = setup(t)
  for (let n = 0; n < 10; n++) {
    const clip = result()
    personal.stage(clip, pcm(n), COHERE_NANO_ID, 'en')
    assert.throws(() => personal.approve(clip.id, 'Open tess-1.', '', false))
    assert.throws(() => personal.approve(crypto.randomUUID(), 'Open tess-1.', '', true))
    const { approved } = personal.approve(clip.id, n < 5 ? 'Open tess-1.' : clip.text, '', true)
    assert.equal(approved, n + 1)
    if (!n) {
      const repeat = result()
      personal.stage(repeat, pcm(0), COHERE_NANO_ID, 'en')
      assert.throws(() => personal.approve(repeat.id, 'Open tess-1.', '', true))
    }
  }
  assert.throws(() => personal.stage(result(), pcm(11), COHERE_NANO_ID, 'en'))
  const metrics = personal.train()
  assert.equal(metrics.result.accepted, true)
  assert.equal(metrics.approved, 0)
  const restored = new PersonalVoice(library)
  assert.equal(restored.applies(COHERE_NANO_ID), true)
  assert.equal(restored.applies('other'), false)
  const data = restored.adapt(result(), pcm(2), COHERE_NANO_ID, new AbortController().signal)
  assert.equal(data, 'Open tess-1.')
  assert.deepEqual(library.list(), [])
  assert.deepEqual(readdirSync(dir), ['library.sqlite'])
  const saved = JSON.stringify(library.readPersonal('voice'))
  assert.ok(saved.length < 3000)
  assert.doesNotMatch(saved, /transcript|pcm|Open test one/i)
  for (let n = 0; n < 3; n++) {
    const clip = result()
    personal.stage(clip, pcm(n), COHERE_NANO_ID, 'en')
    personal.approve(clip.id, clip.text, '', true)
  }
  assert.equal(personal.train().result.accepted, false)
  assert.equal(JSON.stringify(library.readPersonal('voice')), saved)
  restored.reset()
  assert.equal(library.readPersonal('voice'), undefined)
})
test('training is a private raw-only capture even with editor, retained audio and S1 active', async (t) => {
  const { personal, library, dir } = setup(t)
  const p = library.preferences
  library.save({ ...p, keepAudio: true, modes: p.modes.map((m) => ({ ...m, languageModel: S1_ID })) })
  const sample = result()
  let warm = 0,
    clean = 0,
    insert = 0
  const dictation = new Dictation(
    {
      start(options) {
        return {
          id: options.id,
          feed() {},
          drain: async () => {},
          finish: async () => sample,
          cancel() {},
        }
      },
    },
    library,
    {
      release() {},
      setActive() {},
      insert: async () => {
        insert++
        return true
      },
    },
    () => {},
    {
      prepare: async () => {
        warm++
        return true
      },
      clean: async () => {
        clean++
        return 'other'
      },
    },
    personal,
  )
  const source = {
    id: sample.id,
    kind: 'dictation' as const,
    modeId: 'default',
    title: '',
    target: { token: 'never', app: 'Draft' },
    imported: false,
    training: true,
  }
  dictation.begin(source)
  dictation.feed(sample.id, pcm(0))
  const finished = await dictation.finish(sample.id)
  assert.equal(finished.entry.text, sample.text)
  assert.equal(finished.inserted, false)
  assert.deepEqual([clean, warm, insert], [0, 0, 0])
  assert.deepEqual(library.list(), [])
  assert.equal(readFileSync(join(dir, 'library.sqlite')).includes(Buffer.from(sample.text)), false)
  const approved = personal.approve(sample.id, 'Open tess-1.', 'Open tess-1.', true)
  assert.equal(approved.approved, 1)
  await assert.rejects(personal.exportClips(dir, false))
  assert.throws(() => personal.teach('test one', 'tess-1', false))
  personal.teach('test one', 'tess-1', true)
  assert.equal(personal.finish(sample.text), 'Open tess-1.')
  const destination = await personal.exportClips(dir, true)
  const example = JSON.parse(readFileSync(join(destination, 'lessons.jsonl'), 'utf8').trim())
  assert.equal(example.reviewed, true)
  assert.deepEqual(example.identifiers, ['tess-1'])
  assert.equal(example.audio, 'clip-01.wav')
  const file = join(destination, example.audio)
  assert.equal(readFileSync(file).toString('ascii', 0, 4), 'RIFF')
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  const lessons = JSON.parse(readFileSync(join(destination, 's2-lessons.json'), 'utf8'))
  assert.deepEqual(
    lessons.map((l: { stage: string }) => l.stage),
    ['s2'],
  )
  personal.clear()
  assert.equal(personal.state().approved, 0)
  assert.equal(personal.state().lessons.length, 2)
  assert.equal(new PersonalVoice(library).finish(sample.text), 'Open tess-1.')
  personal.reset()
  assert.equal(personal.finish(sample.text), sample.text)
})
test('one wording lesson can be removed from S1 and S2 without deleting the others', (t) => {
  const { personal, library } = setup(t)
  const first = personal.teach('test one', 'tess-1', true)
  const { id } = first.lessons.find((item) => item.stage === 's1')!
  personal.teach('team lead', 'owner', true)
  assert.throws(() => personal.unteach(id, false))
  assert.throws(() => personal.unteach(crypto.randomUUID(), true))
  assert.equal(personal.finish('test one and team lead'), 'tess-1 and owner')
  const result = personal.unteach(id, true)
  assert.equal(result.lessons.length, 2)
  assert.ok(result.lessons.every((item) => item.before === 'team lead'))
  assert.equal(new PersonalVoice(library).finish('test one and team lead'), 'test one and owner')
})

test('retry and undo are bound to a single take and a cancelled late result cannot be approved', (t) => {
  const { personal, library } = setup(t)
  const first = result(),
    next = result(),
    pending = result()
  personal.stage(first, pcm(0), COHERE_NANO_ID, 'en')
  assert.equal(personal.approve(first.id, 'Open tess-1.', '', true).adjusted, 1)
  personal.stage(next, pcm(1), COHERE_NANO_ID, 'en')
  assert.throws(() => personal.discard(first.id))
  assert.equal(personal.discard(next.id).approved, 1)
  assert.throws(() => personal.approve(next.id, next.text, '', true))
  personal.stage(pending, pcm(2), COHERE_NANO_ID, 'en')
  personal.cancelPending(next.id)
  assert.equal(personal.approve(pending.id, pending.text, '', true).approved, 2)
  assert.throws(() => personal.discard(first.id))
  assert.equal(personal.discard(pending.id).approved, 1)
  const late = result()
  personal.stage(late, pcm(3), COHERE_NANO_ID, 'en')
  personal.cancelPending(late.id)
  assert.throws(() => personal.approve(late.id, late.text, '', true))
  assert.equal(personal.discard(first.id).approved, 0)
  assert.deepEqual(library.list(), [])
  assert.equal(library.readPersonal('voice'), undefined)
})

test('thirty minutes of inactivity expire pending and approved clips without writing a profile', (t) => {
  const { personal, library } = setup(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const first = result(),
    next = result()
  personal.stage(first, pcm(0), COHERE_NANO_ID, 'en')
  personal.approve(first.id, 'Open tess-1.', '', true)
  t.mock.timers.tick(29 * 60_000)
  personal.stage(next, pcm(1), COHERE_NANO_ID, 'en')
  t.mock.timers.tick(29 * 60_000)
  assert.equal(personal.state().approved, 1)
  t.mock.timers.tick(60_000)
  assert.equal(personal.state().approved, 0)
  assert.throws(() => personal.approve(next.id, next.text, '', true))
  assert.equal(library.readPersonal('voice'), undefined)
  assert.deepEqual(library.list(), [])
})

test('a fresh private check shows guarded output, clears the clip and can erase only the profile', (t) => {
  const { personal, library } = setup(t)
  for (let n = 0; n < 4; n++) {
    const take = result()
    personal.stage(take, pcm(n), COHERE_NANO_ID, 'en')
    personal.approve(take.id, 'Open tess-1.', '', true)
  }
  const { result: report } = personal.train()
  assert.equal(report.reason, 'improved')
  assert.deepEqual(report.pairs, [{ before: 'test one', after: 'tess-1', clips: 4 }])
  const saved = library.readPersonal('voice')
  assert.doesNotMatch(JSON.stringify(saved), /reason|pairs|improved/)
  const fresh = result()
  personal.stage(fresh, pcm(4), COHERE_NANO_ID, 'en')
  assert.throws(() => personal.check(crypto.randomUUID()))
  assert.deepEqual(personal.check(fresh.id), {
    before: fresh.text,
    after: 'Open tess-1.',
    reason: 'changed',
  })
  assert.throws(() => personal.check(fresh.id))
  assert.throws(() => personal.approve(fresh.id, fresh.text, '', true))
  const strong = result()
  strong.words.forEach((word) => (word.confidence = 0.99))
  personal.stage(strong, pcm(2), COHERE_NANO_ID, 'en')
  assert.equal(personal.check(strong.id).reason, 'confidence')
  const other = result()
  personal.stage(other, pcm(2), 'other-model', 'en')
  assert.equal(personal.check(other.id).reason, 'model')
  assert.equal(personal.state().approved, 0)
  assert.deepEqual(library.list(), [])
  assert.deepEqual(library.readPersonal('voice'), saved)
  personal.teach('team lead', 'owner', true)
  const practice = result()
  personal.stage(practice, pcm(1), COHERE_NANO_ID, 'en')
  personal.approve(practice.id, practice.text, '', true)
  const erased = personal.forgetVoice()
  assert.equal(erased.approved, 1)
  assert.equal(erased.profile, null)
  assert.equal(erased.lessons.length, 2)
  assert.equal(new PersonalVoice(library).applies(COHERE_NANO_ID), false)
  assert.equal(new PersonalVoice(library).finish('team lead'), 'owner')
})

test('approved mishearings guide a control and S1 cannot undo a learned personal name', (t) => {
  const { personal, library } = setup(t)
  for (let i = 0; i < 4; i++) {
    const take = { id: crypto.randomUUID(), text: 'Call Chris.' }
    personal.stage(take, pcm(i), COHERE_NANO_ID, 'en')
    const approval = personal.approve(take.id, 'Call Trish.', '', true)
    assert.equal(approval.whole, true)
    assert.equal(approval.contrast, i ? 'Chris' : '')
    assert.equal('contrast' in personal.state(), false)
    assert.equal(library.readPersonal('voice'), undefined)
  }
  assert.equal(personal.train().result.accepted, true)
  const restored = new PersonalVoice(library)
  assert.equal(restored.state().profile?.pairs[0].whole, true)
  const sample = { id: crypto.randomUUID(), text: 'Call Chris.' }
  const adapted = restored.adapt(sample, pcm(4), COHERE_NANO_ID, new AbortController().signal)
  assert.equal(adapted, 'Call Trish.')
  assert.equal(restored.keepsLearnedNames(sample.text, adapted, 'Call Chris.'), false)
  assert.equal(restored.keepsLearnedNames(sample.text, adapted, 'Call Trish and Trish.'), false)
  assert.equal(restored.keepsLearnedNames(sample.text, adapted, 'Please call Trish.'), true)
  assert.equal(restored.keepsLearnedNames('Trish', 'Ask Trish.', 'Ask Chris.'), true)
})

test('a better score against raw speech cannot replace a profile that already fixes another clip', (t) => {
  const { personal, library } = setup(t)
  const add = (n: number, variant: boolean) => {
    const take = result()
    if (variant) {
      take.text = 'Open test 1.'
      take.words[2].text = '1.'
    }
    personal.stage(take, pcm(n), COHERE_NANO_ID, 'en')
    personal.approve(take.id, 'Open tess-1.', '', true)
  }
  for (let n = 0; n < 4; n++) add(n, false)
  assert.ok(personal.train().result.accepted)
  const original = library.readPersonal('voice')
  for (let n = 0; n < 5; n++) add(n, n > 0)
  const review = personal.train().result
  assert.ok(review.metrics.adaptedErrors < review.metrics.baselineErrors)
  assert.equal(review.accepted, false)
  assert.equal(review.reason, 'previousBetter')
  assert.deepEqual(review.prior, { errors: 8, identifierErrors: 4, regressions: 1 })
  assert.deepEqual(library.readPersonal('voice'), original)
  assert.equal(personal.state().approved, 0)
})
test('a formatter that drops or repeats a learned identifier leaves the corrected draft for review', async (t) => {
  const { library, personal } = setup(t)
  const prefs = library.preferences
  library.save({
    ...prefs,
    modelId: COHERE_NANO_ID,
    autoPaste: true,
    modes: prefs.modes.map((m) => ({
      ...m,
      modelId: '',
      language: 'en',
      languageModel: S1_ID,
      cleanup: true,
      autoPaste: true,
    })),
  })
  for (let n = 0; n < 5; n++) {
    const example = result()
    personal.stage(example, pcm(n), COHERE_NANO_ID, 'en')
    personal.approve(example.id, 'Open tess-1.', '', true)
  }
  assert.equal(personal.train().result.accepted, true)
  assert.equal(
    personal.keepsLearnedNames('Open test one.', 'Open tess-1.', 'Open tess-1, tess-1.'),
    false,
  )
  assert.equal(personal.keepsLearnedNames('Open test one.', 'Open tess-1.', 'Please open tess-1.'), true)
  const sample = result()
  let inserted = false
  let sent = ''
  const dictation = new Dictation(
    {
      start(options) {
        return {
          id: options.id,
          feed() {},
          drain: async () => {},
          finish: async () => sample,
          cancel() {},
        }
      },
    },
    library,
    {
      release() {},
      setActive() {},
      insert: async () => {
        inserted = true
        return true
      },
    },
    () => {},
    {
      clean: async (_id, raw) => {
        sent = raw
        return 'Open Test 1.'
      },
    },
    personal,
  )
  dictation.begin({
    id: sample.id,
    kind: 'dictation',
    modeId: 'default',
    title: '',
    target: { token: 'token', app: 'Draft' },
    imported: false,
  })
  dictation.feed(sample.id, pcm(2))
  const done = await dictation.finish(sample.id)
  assert.equal(sent, 'Open tess-1.')
  assert.equal(done.entry.raw, 'Open test one.')
  assert.equal(done.entry.text, 'Open tess-1.')
  assert.match(done.warning ?? '', /learned name/)
  assert.equal(inserted, false)
})
test('training never accepts a late result after Escape, invalid audio or a long clip', async (t) => {
  const { personal, library } = setup(t)
  const sample = result()
  const pending = Promise.withResolvers<typeof sample>()
  const dictation = new Dictation(
    {
      start(options) {
        return {
          id: options.id,
          feed() {},
          drain: async () => {},
          finish: () => pending.promise,
          cancel() {},
        }
      },
    },
    library,
    { release() {}, setActive() {}, insert: async () => false },
    () => {},
    undefined,
    personal,
  )
  const source = {
    id: sample.id,
    kind: 'dictation' as const,
    modeId: 'default',
    title: '',
    target: null,
    imported: false,
    training: true,
  }
  assert.throws(() => dictation.begin({ ...source, imported: true }))
  dictation.begin(source)
  dictation.feed(sample.id, pcm(1))
  const finished = dictation.finish(sample.id)
  dictation.cancel(sample.id)
  pending.resolve(sample)
  await assert.rejects(finished, /cancel/)
  assert.throws(() => personal.approve(sample.id, 'Open tess-1.', '', true))
  assert.throws(() => personal.stage(sample, new Float32Array(320001), COHERE_NANO_ID, 'en'))
  dictation.begin(source)
  for (let n = 0; n < 21; n++) dictation.feed(sample.id, new Float32Array(16000))
  assert.equal(dictation.active, undefined)
  assert.deepEqual(library.list(), [])
})
function item(kind: Entry['kind']): Entry {
  return {
    id: crypto.randomUUID(),
    title: 'Example',
    app: '',
    kind,
    duration: 1,
    mode: 'Default',
    model: 'Test',
    created: Date.now(),
    language: 'en',
    notes: kind === 'meeting' ? 'private agenda' : '',
    audio: false,
    raw: 'example',
    text: 'example '.repeat(60),
    voiceMs: 20,
    cleanupMs: 0,
  }
}
test('private thumbnail storage is opt-in, atomic, ordered, removable and follows retention', (t) => {
  const { library } = setup(t)
  const entry = item('dictation'),
    meeting = item('meeting')
  for (const s of [entry, meeting]) library.add(s, { id: s.id, text: s.raw })
  const one = { offsetMs: 0, jpeg: Buffer.from([255, 216, 1, 2, 3, 255, 217]).toString('base64') }
  const two = { ...one, offsetMs: 134 }
  assert.equal(library.saveDrawings(entry.id, [one]), false)
  library.save({ ...library.preferences, keepDrawings: true })
  assert.equal(library.saveDrawings(entry.id, [one, two]), true)
  assert.throws(() => library.saveDrawings(entry.id, [one, { ...two, jpeg: 'broken' }]))
  assert.deepEqual(library.drawings(entry.id), [one, two])
  library.saveDrawings(entry.id, [two])
  assert.deepEqual(library.drawings(entry.id), [two])
  assert.equal(library.summaries().length, 1)
  assert.equal(String(library.summaries()[0].text).length, 160)
  assert.equal(library.summaries(2, 0, true, 'agenda')[0].id, meeting.id)
  library.delete([entry.id])
  assert.deepEqual(library.drawings(entry.id), [])
  library.save({ ...library.preferences, retention: 'session' })
  assert.deepEqual(library.list(), [])
  library.add(entry, { id: entry.id, text: entry.raw })
  assert.equal(library.saveDrawings(entry.id, [one]), false)
  assert.equal(library.summaries()[0].id, entry.id)
})

test('deleting large audio releases disk pages without deleting meeting notes or preferences', async (t) => {
  const { dir, library } = setup(t)
  const file = join(dir, 'library.sqlite')
  const entry = item('meeting')
  library.save({ ...library.preferences, keepAudio: true })
  library.add(entry, { id: entry.id, text: entry.raw }, Buffer.alloc(10 * 1024 * 1024, 17))
  assert.ok(statSync(file).size >= 10 * 1024 * 1024)
  library.deleteAudio()
  for (let i = 0; i < 80 && statSync(file).size > 512 * 1024; i++) await wait(100)
  assert.ok(statSync(file).size < 512 * 1024)
  assert.equal(library.get(entry.id).notes, entry.notes)
  assert.equal(library.get(entry.id).audio, false)
  assert.equal(library.preferences.keepAudio, true)
})
test('the first large manual deletion on an old database enables incremental compaction', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tess-legacy-'))
  const file = join(dir, 'library.sqlite')
  const db = new DatabaseSync(file)
  db.exec('PRAGMA auto_vacuum=NONE;CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  db.close()
  const library = new Library(dir, 'darwin')
  t.after(() => {
    library.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const entry = item('meeting')
  library.save({ ...library.preferences, keepAudio: true })
  library.add(entry, { id: entry.id, text: entry.raw }, Buffer.alloc(2 * 1024 * 1024, 13))
  library.deleteAudio()
  assert.ok(statSync(file).size < 512 * 1024)
  assert.equal(library.get(entry.id).notes, entry.notes)
  const reader = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(reader.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum, 2)
  } finally {
    reader.close()
  }
})
test('two-second audio blocks reconstruct the same WAV, support legacy playback and cascade on deletion', (t) => {
  const { library } = setup(t)
  const entry = item('meeting')
  assert.equal(library.captureAudio(entry.id), undefined)
  library.save({ ...library.preferences, keepAudio: true })
  const recording = library.captureAudio(entry.id)!
  const pcm = Float32Array.from({ length: 75679 }, (_, i) => Math.sin(i / 50))
  const expected = new WaveRecording()
  for (let n = 0; n < pcm.length; n += 2345) {
    const block = pcm.subarray(n, n + 2345)
    recording.append(block)
    expected.append(block)
  }
  const header = recording.finish()
  const wave = expected.finish()
  assert.equal(header.length, 44)
  assert.equal(header.readUInt32LE(40), pcm.length * 2)
  library.add(entry, { id: entry.id, text: entry.text }, header)
  recording.discard()
  assert.deepEqual(Buffer.from(library.audio(entry.id)), wave)
  const older = item('dictation')
  library.add(older, { id: older.id, text: older.text }, wave)
  for (const id of [entry.id, older.id]) {
    const chunks = [0, 1, 2].map((n) => library.audioBlock(id, n))
    assert.deepEqual(
      chunks.map((part) => part.last),
      [false, false, true],
    )
    assert.deepEqual(
      Buffer.concat(chunks.map((part) => Buffer.from(part.pcm, 'base64'))),
      wave.subarray(44),
    )
    assert.throws(() => library.audioBlock(id, -1))
    assert.throws(() => library.audioBlock(id, 3))
  }
  library.delete([entry.id])
  assert.throws(() => library.audioBlock(entry.id, 0))
  const abandoned = library.captureAudio(entry.id)!
  abandoned.append(pcm)
  abandoned.discard()
  assert.throws(() => library.add(entry, { id: entry.id, text: entry.text }, header))
  assert.throws(() => library.get(entry.id))
  library.deleteAudio()
  assert.throws(() => library.audioBlock(older.id, 0))
})
