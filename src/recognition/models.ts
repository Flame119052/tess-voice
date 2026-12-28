import type { ModelInfo } from './index.js'

export const DEFAULT_MODEL_ID = 'moonshine-tiny'
export const COHERE_NANO_ID = 'cohere-transcribe-2.0-nano'
export const COHERE_COMPACT_ID = 'cohere-transcribe-2.0-nano-q4'

// Quantized GGUF releases from @handy-computer/models 0.5.0 for transcribe-cpp 0.6.0.
// Pin both the repository revision and the digest so a moving branch cannot replace a model.
const whisperLanguages = (
  'af am ar as az ba be bg bn bo br bs ca cs cy da de el en es et eu fa fi fo fr gl gu haw ' +
  'ha he hi hr ht hu hy id is it ja jw ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ' +
  'ms mt my ne nl nn no oc pa pl ps pt ro ru sa sd si sk sl sn so sq sr su sv sw ta te tg ' +
  'th tk tl tr tt uk ur uz vi yi yo zh'
).split(' ')

interface Release extends ModelInfo {
  slug: string
  quantization?: 'Q4_K_M'
  revision: string
  sha256: string
}

const whisper = { languages: whisperLanguages, streaming: false, translate: true }
const releases: readonly Release[] = [
  {
    id: DEFAULT_MODEL_ID,
    name: 'Moonshine Tiny',
    description: 'Lightweight English dictation with live text.',
    languages: ['en'],
    streaming: true,
    translate: false,
    slug: 'moonshine-streaming-tiny',
    revision: '85ddff612fa3a2cf40b2f745abcfa90ef82f293b',
    sha256: '930e4622ad3a24158b91406c30c977fa6a26b34cb32d6ac3e57cfb23383a869e',
    size: 50_462_816,
  },
  {
    id: COHERE_COMPACT_ID,
    name: 'Cohere Transcribe 2 Nano · Compact',
    description: 'Smaller Q4 model with the same 14 languages and word timings.',
    languages: 'en fr de it es pt el nl pl zh ja ko vi ar'.split(' '),
    streaming: false,
    translate: false,
    slug: COHERE_NANO_ID,
    revision: 'e964315c3683c5c767418452ccce0819f455ac11',
    quantization: 'Q4_K_M',
    sha256: '96685bb54510d43e6cd7c729d02931a232466721cc4de3cec5d5d4f3438bcf81',
    size: 334_728_224,
  },
  {
    id: COHERE_NANO_ID,
    name: 'Cohere Transcribe 2 Nano',
    description: 'Multilingual dictation with automatic language detection and word timings.',
    languages: 'en fr de it es pt el nl pl zh ja ko vi ar'.split(' '),
    streaming: false,
    translate: false,
    slug: COHERE_NANO_ID,
    revision: 'e964315c3683c5c767418452ccce0819f455ac11',
    sha256: '2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89',
    size: 527_797_280,
  },
  {
    id: 'parakeet',
    name: 'Parakeet Unified',
    description: 'English dictation with live text and token timing.',
    languages: ['en'],
    streaming: true,
    translate: false,
    slug: 'parakeet-unified-en-0.6b',
    revision: '7e948f21b7bdbac698d3318db9d350f1096f3b6c',
    sha256: '4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795',
    size: 731_357_568,
  },
  {
    id: 'nemotron',
    name: 'Nemotron Streaming 3.5',
    description: 'Live dictation across 28 languages.',
    languages:
      'en es fr it pt nl de tr ru ar hi ja ko vi uk pl sv cs nb da bg fi hr sk zh hu ro et'.split(' '),
    streaming: true,
    translate: false,
    slug: 'nemotron-3.5-asr-streaming-0.6b',
    revision: '6d44e540bc31b0de1dbe174a3cea87f53a7f22fb',
    sha256: 'b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c',
    size: 751_094_240,
  },
  {
    ...whisper,
    id: 'whisper-tiny',
    name: 'Whisper Tiny',
    description: 'Compact multilingual dictation and English translation.',
    slug: 'whisper-tiny',
    revision: '6687f30c99641ee265df421e582354adbc8848fc',
    sha256: '325b9c7997cd1eff81ef709d55766565e71be696130cc3a3d444713798706834',
    size: 45_981_088,
  },
  {
    ...whisper,
    id: 'whisper-base',
    name: 'Whisper Base',
    description: 'Multilingual dictation with a small memory footprint.',
    slug: 'whisper-base',
    revision: 'e0f69524f648720eca44c024d1d0dbb7027d1fa0',
    sha256: '81c069428bc8a24551a8169cf31cf09bcfd9d4cf50389ae281323c9aa9648c81',
    size: 84_962_880,
  },
  {
    ...whisper,
    id: 'whisper-small',
    name: 'Whisper Small',
    description: 'Higher accuracy multilingual dictation and English translation.',
    slug: 'whisper-small',
    revision: 'c0214bd34be9296695486f838e0142f900803159',
    sha256: '9b9c8811bbcc82a7766f0fb0925614bdacb0923b2cc630daeac17108b655b860',
    size: 269_751_136,
  },
  {
    id: 'whisper-turbo',
    name: 'Whisper Large v3 Turbo',
    description: 'Detailed multilingual transcription, including Cantonese.',
    languages: [...whisperLanguages, 'yue'],
    streaming: false,
    translate: false,
    slug: 'whisper-large-v3-turbo',
    revision: '18ada752005f5fddef499256f9a458d0b37a203a',
    sha256: '257aa7ec9121c22c167d5e2c49e3e76b4ba0e6e27ebc13074eba0a80f8190220',
    size: 886_381_728,
  },
]

export const MODELS: readonly ModelInfo[] = releases.map(
  ({ slug, revision, sha256, quantization, ...info }) => info,
)

export function releaseFor(id: string) {
  const release = releases.find((item) => item.id === id)
  if (!release) throw new Error('Unknown voice model.')
  const { slug, revision } = release
  const filename = `${slug}-${release.quantization ?? 'Q8_0'}.gguf`
  const url = `https://huggingface.co/handy-computer/${slug}-gguf/resolve/${revision}/${filename}`
  return { ...release, filename, url }
}
