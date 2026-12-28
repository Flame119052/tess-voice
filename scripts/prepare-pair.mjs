// Run with the app closed. Only the two model files and the selected mode
// settings belong in the user's profile. No transcript is created here.
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Library } from '../dist/src/main/library.js'
import { COHERE_NANO_ID, releaseFor } from '../dist/src/recognition/models.js'
import { install } from '../dist/src/recognition/store.js'
import { S1_ID, S1_MODEL } from '../dist/src/shared/normalizer.js'

const profile =
  process.argv[2] ||
  (process.platform === 'darwin' ? join(homedir(), 'Library/Application Support/tess-voice') : undefined)
if (!profile) throw new Error('Provide the target app profile directory.')
const root = join(resolve(profile), 'models')
const local = process.argv[3]
const cohere = releaseFor(COHERE_NANO_ID)
for (const model of [cohere, S1_MODEL]) {
  let last = -1
  await install(
    root,
    model,
    ({ received, total }) => {
      const tenth = Math.floor((received / total) * 10)
      if (tenth > last) console.log(model.name, tenth * 10 + '%')
      last = tenth
    },
    AbortSignal.timeout(30 * 60_000),
    local ? join(local, model.filename) : undefined,
  )
}

if (process.argv.includes('--preserve') && existsSync(join(profile, 'library.sqlite'))) {
  console.log('Keeping existing preferences and history.')
  process.exit(0)
}
const library = new Library(resolve(profile))
try {
  const prefs = library.preferences
  // Keep the user's verbatim code mode, custom modes and retention policy.
  const modeId = prefs.modes.some((m) => m.id === 'default') ? 'default' : 'cohere-s1'
  const modes = prefs.modes.map((m) => {
    if (m.id !== modeId && (!['mail', 'message', 'note'].includes(m.id) || m.languageModel || m.modelId))
      return m
    return {
      ...m,
      modelId: '',
      language: 'en',
      translate: false,
      languageModel: S1_ID,
      cleanup: true,
      style: m.style === 'verbatim' ? 'dictation' : m.style,
    }
  })
  if (!modes.some((m) => m.id === modeId)) {
    const { newMode } = await import('../dist/src/shared/preferences.js')
    modes.unshift({
      ...newMode(modeId, 'Cohere + S1-mini', 'dictation'),
      languageModel: S1_ID,
      language: 'en',
    })
  }
  library.save({ ...prefs, modeId, modelId: COHERE_NANO_ID, modes, lowCPU: true })
  console.log('Selected', cohere.name, 'and', S1_MODEL.name, 'with English cleanup.')
} finally {
  library.close()
}
