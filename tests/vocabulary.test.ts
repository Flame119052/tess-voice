import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dictionary, readWords, rowsFor, writeWords } from '../src/shared/vocabulary.js'
import { formatTranscript } from '../src/formatting/index.js'
import { applyDictionary } from '../src/formatting/dictionary.js'

test('approved aliases handle the technical Nano replay and S1 digit normalization', () => {
  const vocabulary = dictionary([
    { spoken: 'speech service dot ts', replacement: 'SpeechService.ts' },
    { spoken: 'speech service.ts', replacement: 'SpeechService.ts' },
    { spoken: 'test one', replacement: 'tess-1' },
    { spoken: 'test 1', replacement: 'tess-1' },
  ])
  for (const raw of [
    'Open Speech Service.ts on test one.',
    'Open speech service dot ts on Test 1.',
    'Open SpeechService.ts on tess-1.',
  ]) {
    const expected = 'Open SpeechService.ts on tess-1.'
    assert.equal(applyDictionary(raw, vocabulary, { includeTerms: true }), expected)
    assert.equal(
      formatTranscript(raw, { style: 'dictation', language: 'en', cleanup: true, vocabulary }),
      expected,
    )
  }
  const control = 'Check /speech/service.ts and test 12.'
  assert.equal(applyDictionary(control, vocabulary, { includeTerms: true }), control)
})

test('CSV round-trips literal commas, quotes, standalones and aliases for the same term', () => {
  const rows = [
    { spoken: 'SpeechService.ts', replacement: '' },
    { spoken: 'speech service dot ts', replacement: 'SpeechService.ts' },
    { spoken: 'test one', replacement: 'tess-1' },
    { spoken: 'exact phrase', replacement: 'Hello, "team"' },
  ]
  const words = dictionary(readWords('\uFEFF' + writeWords(rows)))
  assert.deepEqual(rowsFor(words), rows)
  assert.equal(
    formatTranscript('Open speech service dot ts on test one.', {
      style: 'dictation',
      cleanup: true,
      vocabulary: words,
      language: 'en',
    }),
    'Open SpeechService.ts on tess-1.',
  )
})

test('import keeps existing spoken forms and rejects malformed rows', () => {
  assert.deepEqual(rowsFor(dictionary(readWords('alpha\tA\nAlpha\tB\nword'))), [
    { spoken: 'alpha', replacement: 'A' },
    { spoken: 'word', replacement: '' },
  ])
  for (const sample of ['one,two,three', '"unclosed', '  ']) assert.throws(() => readWords(sample))
})
