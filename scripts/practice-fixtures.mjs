// Hardcoded Flite examples only. Never read or reuse personal recordings.
import { execFileSync } from 'node:child_process'
export function practiceSet(varied = false) {
  const verbs = [
    'Open',
    'Use',
    'Check',
    'Restart',
    'Update',
    'Select',
    'Inspect',
    'Try',
    'Show',
    'Visit',
  ]
  // Varying every adjacent word checks that we abstain on unsupported contexts.
  // The guided set follows the same instructions as Teach my voice.

  const prompts = varied
    ? verbs
    : ['Open', 'Go open', 'Now open', 'First open', 'Try to open', 'Update', 'Now update', 'Then update']
  const examples = prompts.map((verb) => [verb + ' Tess one.', verb + ' tess-1.'])
  if (!varied) examples.push(['Begin test one.'], ['This is test one.'])
  const tests = [
    ['Please open Tess one.', 'Please open tess-1.'],
    ['We have to update Tess one.', 'We have to update tess-1.'],
    ['Please open the calendar.'],
    ['Please test one of the files.'],
    ['I would like to schedule a meeting for tomorrow afternoon.'],
    ['Please run test one.'],
    ['Can you open Tess one.', 'Can you open tess-1.'],
    ['Can you test one more sample.'],
    ['This time update Tess one.', 'This time update tess-1.'],
    ['We should run test one.'],
    ['Open test one of the files.'],
    ['Update test two.'],
    ['Go to test one.'],
    ['Please update test one of those files.'],
  ]

  return { examples, tests }
}

// Keep this evaluation vocabulary separate from both the app prompts and the
// development examples above. The first four examples should use the name.
export function challengeSet() {
  const checks = [
    ['Tomorrow we can open Tess one.', 'Tomorrow we can open tess-1.'],
    ['It is time to update Tess one.', 'It is time to update tess-1.'],
    ['Could you open Tess one.', 'Could you open tess-1.'],
    ['Come back later and update Tess one.', 'Come back later and update tess-1.'],
    ['I want to open test one of the new files.'],
    ['Let us update test one more time.'],
    ['The result of test one is ready.'],
    ['Please repeat test one.'],
    ['Please open the first document.'],
    ['Tomorrow we can open test two.'],
  ]
  return [
    { name: 'quiet', checks },
    { name: 'noise-12dB', checks, noisy: true },
    { name: 'other-voice', checks, voice: 'rms' },
  ]
}

export function withNoise(samples) {
  // Seeded white noise at a 12 dB signal-to-noise ratio.
  const power = samples.reduce((sum, value) => sum + value * value, 0) / samples.length
  const amplitude = Math.sqrt((3 * power) / 10 ** 1.2)
  let seed = 42
  return samples.map((value) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.max(-1, Math.min(1, value + amplitude * ((2 * seed) / 2 ** 32 - 1)))
  })
}

export function generateSample(spoken, voice = 'slt') {
  if (!['slt', 'rms'].includes(voice)) throw Error('Use a fixed synthetic test voice.')
  return execFileSync('ffmpeg', [
    '-v',
    'error',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-f',
    'lavfi',
    '-i',
    "flite=text='" + spoken + "':voice=" + voice,
    '-ar',
    '16000',
    '-ac',
    '1',
    '-f',
    'f32le',
    '-',
  ])
}
