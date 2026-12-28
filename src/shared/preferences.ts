import { z } from 'zod'
import { DEFAULT_MODEL_ID } from '../recognition/models.js'

export const styles = ['dictation', 'message', 'email', 'note', 'list', 'verbatim'] as const
const id = z.string().min(1).max(64)
const text = z.string().trim().min(1).max(120)
const modeSchema = z.object({
  id,
  name: text,
  style: z.enum(styles),
  cleanup: z.boolean(),
  modelId: z.string().max(64),
  language: z.string().regex(/^[a-z]{2,4}$/),
  translate: z.boolean(),
  autoPaste: z.boolean(),
  apps: z.array(text).max(64),
  prompt: z.string().max(4000),
  languageModel: z.string().trim().max(128),
})
export type Mode = z.infer<typeof modeSchema>

export const preferencesSchema = z
  .object({
    theme: z.enum(['auto', 'light', 'dark']),
    overlay: z.enum(['classic', 'mini', 'none']),
    microphone: z.string().max(512),
    shortcut: z.string().max(96),
    trigger: z.enum(['hold', 'toggle', 'auto']),
    autoPaste: z.boolean(),
    soundEffects: z.boolean(),
    noiseSuppression: z.boolean(),
    keepAudio: z.boolean(),
    retention: z.enum(['session', '1', '7', '30', 'forever']),
    modeId: id,
    modelId: id,
    modes: z.array(modeSchema).min(1).max(100),
    vocabulary: z.array(z.object({ term: text, aliases: z.array(text).max(100) })).max(5000),
    launchAtLogin: z.boolean(),
    dock: z.boolean(),
    realtime: z.boolean(),
    lowCPU: z.boolean(),
    keepReady: z.boolean().default(true),
    accelerator: z.enum(['auto', 'neural', 'metal']).default('auto'),
    draw: z.boolean().default(true),
    keepDrawings: z.boolean().default(false),
    favorites: z.array(id).max(100),
    seenTips: z.array(id).max(100),
  })
  .refine(
    (p) =>
      p.modes.some((m) => m.id === p.modeId) &&
      new Set(p.modes.map((m) => m.id)).size === p.modes.length,
  )

export type Preferences = z.infer<typeof preferencesSchema>
export function newMode(id: string, name: string, style: Mode['style'], apps: string[] = []): Mode {
  return {
    id,
    name,
    style,
    cleanup: style !== 'verbatim',
    modelId: '',
    language: 'auto',
    translate: false,
    autoPaste: true,
    apps,
    prompt: '',
    languageModel: '',
  }
}
export function defaultPreferences(platform: string): Preferences {
  return {
    theme: platform === 'darwin' ? 'auto' : 'dark',
    overlay: platform === 'darwin' ? 'mini' : 'classic',
    microphone: '',
    shortcut: platform === 'darwin' ? 'Alt+Space' : 'Control+Shift+Space',
    trigger: 'hold',
    autoPaste: true,
    soundEffects: false,
    noiseSuppression: true,
    keepAudio: false,
    retention: '30',
    modeId: 'default',
    modelId: DEFAULT_MODEL_ID,
    modes: [
      newMode('default', 'Default', 'dictation'),
      newMode('mail', 'Mail', 'email', ['Mail', 'Outlook']),
      newMode('message', 'Message', 'message', ['Messages', 'Slack', 'WhatsApp']),
      newMode('note', 'Note', 'note', ['Notes', 'Notion']),
      newMode('code', 'Code prompt', 'verbatim', ['Visual Studio Code', 'Cursor', 'Xcode']),
    ],
    vocabulary: [],
    launchAtLogin: false,
    dock: true,
    realtime: true,
    lowCPU: false,
    keepReady: platform === 'darwin',
    accelerator: 'auto',
    draw: true,
    keepDrawings: false,
    favorites: [],
    seenTips: [],
  }
}

export function activeMode(p: Preferences, app?: string) {
  const match =
    app && p.modes.find((m) => m.apps.some((name) => name.toLowerCase() === app.toLowerCase()))
  return match || p.modes.find((m) => m.id === p.modeId) || p.modes[0]
}
