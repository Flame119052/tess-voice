import { app, BrowserWindow, nativeTheme, screen, session } from 'electron'
import { join } from 'node:path'
import type { Live } from '../shared/api.js'
import type { Preferences } from '../shared/preferences.js'

export const asset = (file: string) => join(app.getAppPath(), 'assets', file)
const renderer = () => join(app.getAppPath(), 'dist/ui/index.html')
const mac = process.platform === 'darwin'
const options = () => ({
  preload: join(app.getAppPath(), 'dist/preload.cjs'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  backgroundThrottling: false,
  spellcheck: false,
  autoplayPolicy: 'no-user-gesture-required' as const,
})
function confine(window: BrowserWindow) {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
}

export function createWindows(prefs: Preferences) {
  nativeTheme.themeSource = prefs.theme === 'auto' ? 'system' : prefs.theme
  const main = new BrowserWindow({
    title: 'Tess Voice',
    width: 756,
    height: 604,
    minWidth: 685,
    minHeight: 500,
    show: false,
    frame: mac,
    titleBarStyle: mac ? 'hiddenInset' : undefined,
    trafficLightPosition: mac ? { x: 18, y: 17 } : undefined,
    vibrancy: mac ? 'under-window' : undefined,
    visualEffectState: 'active',
    backgroundColor: mac ? '#00000000' : nativeTheme.shouldUseDarkColors ? '#18191d' : '#f6f7fa',
    icon: asset('app.png'),
    webPreferences: options(),
  })
  const panel = new BrowserWindow({
    title: 'Recording',
    width: 434,
    height: 160,
    show: false,
    frame: false,
    resizable: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    fullscreenable: false,
    hasShadow: false,
    type: mac ? 'panel' : undefined,
    webPreferences: options(),
  })
  panel.setAlwaysOnTop(true, 'floating')
  panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  confine(main)
  confine(panel)
  session.defaultSession.setPermissionCheckHandler(
    (contents, permission, _origin, details) =>
      contents === main.webContents && permission === 'media' && details.mediaType !== 'video',
  )
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(
      contents === main.webContents &&
        permission === 'media' &&
        'mediaTypes' in details &&
        details.mediaTypes?.every((type) => type === 'audio') === true,
    )
  })
  main.once('ready-to-show', () => main.show())
  void main.loadFile(renderer())
  void panel.loadFile(renderer(), { hash: 'recorder' })

  let previous = ''
  let position = { x: 0, y: 0 }
  let lastBounds: Electron.Rectangle | undefined
  function overlay(live: Live | null, display: Preferences['overlay'], shortcut: string) {
    if (panel.isDestroyed()) return
    if (!live || display === 'none') {
      if (previous) {
        panel.hide()
        panel.webContents.send('live', null, false, '')
      }
      previous = ''
      return
    }
    const mini = display === 'mini'
    const width = mini ? 210 : 434
    const height = mini ? 68 : live.committed || live.tentative ? 198 : 148
    const key = [live.id, width, height].join('-')
    if (key !== previous) {
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
      if (!previous) position = { x: area.x + Math.round(area.width / 2), y: area.y + area.height - 44 }
      else if (lastBounds) {
        const actual = panel.getBounds()
        position.x += actual.x - lastBounds.x
        position.y += actual.y - lastBounds.y
      }
      lastBounds = { width, height, x: position.x - Math.round(width / 2), y: position.y - height }
      panel.setBounds(lastBounds)
      previous = key
    }
    panel.webContents.send('live', live, mini, shortcut)
    if (!panel.isVisible()) panel.showInactive()
  }
  return { main, panel, overlay }
}
