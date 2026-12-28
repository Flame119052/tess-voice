import {
  app,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  powerMonitor,
  Tray,
} from 'electron'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { z } from 'zod'
import { MacDesktop, type DesktopEvent, type DesktopStatus } from '../desktop/index.js'
import { LinuxDesktop } from '../linux/index.js'
import { LocalRecognition } from '../recognition/index.js'
import { releaseFor } from '../recognition/models.js'
import { install, installed } from '../recognition/store.js'
import { S1_ID, S1_MODEL } from '../shared/normalizer.js'
import { LocalNormalizer } from './s1.js'
import type { Action, AppEvent, Live, Start } from '../shared/api.js'
import { type Preferences } from '../shared/preferences.js'
import { Dictation } from './dictation.js'
import { Library } from './library.js'
import { listLanguageModels } from './language.js'
import { createWindows, asset } from './windows.js'

const mac = process.platform === 'darwin'
const linux = process.platform === 'linux'
app.setName('Tess Voice')
if (!app.commandLine.hasSwitch('user-data-dir')) {
  // Keep the profile location independent of the display name.
  const profile = join(app.getPath('appData'), 'tess-voice')
  const oldPath = join(app.getPath('appData'), 'Superwhisper Local')
  const useOld = !existsSync(join(profile, 'library.sqlite')) && existsSync(join(oldPath, 'library.sqlite'))
  app.setPath('userData', useOld ? oldPath : profile)
}
if (!app.requestSingleInstanceLock()) app.quit()
else app.whenReady().then(startApp)

function startApp() {
  const directory = app.getPath('userData')
  const library = new Library(directory)
  const modelRoot = join(directory, 'models')
  const recognition = new LocalRecognition(modelRoot)
  const normalizer = new LocalNormalizer(modelRoot)
  const { main, panel, overlay } = createWindows(library.preferences)
  const controllers = new Map<string, AbortController>()
  let quitting = false
  let ready = false
  let suspended = false
  let live: Live | null = null
  let status: DesktopStatus = { available: false, accessibility: false, shortcut: false }
  const notify = (event: AppEvent) => {
    if (ready && !main.isDestroyed()) main.webContents.send('event', event)
  }
  const show = () => {
    if (main.isMinimized()) main.restore()
    main.show()
    main.focus()
  }
  function perform(action: Action) {
    if (
      [
        'settings',
        'home',
        'meetings',
        'start-meeting',
        'import',
        'dictate',
        'vocabulary',
        'modes',
        'scratchpad',
      ].includes(action)
    )
      show()
    if (action === 'cancel') dictation.cancel()
    notify({ type: 'action', action })
  }
  const desktopEvent = (event: DesktopEvent) => {
    if (event.type === 'escape' || event.type === 'interrupted') dictation.cancel()
    if (event.type === 'down' && event.target && (!ready || suspended || main.isFocused())) {
      desktop.release(event.target.token)
      if (ready && !suspended) notify({ type: 'down', target: null })
      return
    }
    if (event.type === 'interrupted') {
      status = { ...status, shortcut: false }
      notify({ type: 'desktop', desktop: status })
    }
    notify(event)
  }
  const Desktop = linux ? LinuxDesktop : MacDesktop
  const nativePath = app.isPackaged
    ? join(process.resourcesPath, 'native')
    : join(app.getAppPath(), linux ? 'src/linux' : 'build/native')
  const desktop = new Desktop(nativePath, desktopEvent)
  const dictation = new Dictation(recognition, library, desktop, notify, normalizer)

  async function configure() {
    const key = suspended ? null : library.preferences.shortcut
    status = await desktop.configure(key || null)
    if (process.platform === 'win32') {
      globalShortcut.unregisterAll()
      if (key && library.preferences.trigger === 'toggle') {
        try {
          status.shortcut = globalShortcut.register(key, () => perform('record'))
        } catch {
          status.shortcut = false
        }
      }
    }
    notify({ type: 'desktop', desktop: status })
    return status
  }

  const trayIcon = (active: boolean) => {
    const icon = nativeImage.createFromPath(
      asset(active ? 'tray-live.png' : mac ? 'trayTemplate.png' : 'tray.png'),
    )
    if (mac && !active) icon.setTemplateImage(true)
    return icon.resize({ width: mac ? 19 : 24, height: mac ? 19 : 24 })
  }
  let tray: Tray | undefined
  try {
    tray = new Tray(trayIcon(false))
  } catch {
    /* No system tray in some window managers. */
  }
  function refreshMenu() {
    const p = library.preferences
    const active = live?.phase === 'recording'
    tray?.setImage(trayIcon(!!active && !live?.paused))
    tray?.setToolTip(active && !live?.paused ? 'Tess Voice — Microphone on' : 'Tess Voice')
    if (mac && app.dock) {
      if (active && !live?.paused) app.dock.setBadge('●')
      else app.dock.setBadge('')
    }
    const items: Electron.MenuItemConstructorOptions[] = [
      {
        label: live ? (active ? 'Stop recording' : 'Cancel') : 'Start recording',
        click: () => perform(live ? (active ? 'stop' : 'cancel') : 'record'),
      },
      ...(live
        ? [
            { label: 'Show recorder', click: () => perform('expand') },
            { label: 'Discard', click: () => perform('cancel') },
          ]
        : []),
      { label: 'New meeting', enabled: !live, click: () => perform('start-meeting') },
      { label: 'Transcribe file…', enabled: !live, click: () => perform('import') },
      { type: 'separator' },
      {
        label: 'Mode',
        submenu: p.modes.map((m) => ({
          label: m.name,
          type: 'radio',
          checked: p.modeId === m.id,
          enabled: !live,
          click: () => {
            const preferences = library.save({ ...library.preferences, modeId: m.id })
            notify({ type: 'preferences', preferences })
            refreshMenu()
          },
        })),
      },
      { label: 'History…', click: () => perform('home') },
      { label: 'Settings…', click: () => perform('settings') },
      { type: 'separator' },
      { label: 'Quit Tess Voice', click: () => app.quit() },
    ]
    if (mac || linux) tray?.setContextMenu(Menu.buildFromTemplate(items))
    else if (tray) {
      tray.removeAllListeners('right-click')
      tray.on('right-click', () => tray?.popUpContextMenu(Menu.buildFromTemplate(items)))
    }
  }
  tray?.on('click', show)
  refreshMenu()
  if (mac && !library.preferences.dock && tray) app.dock?.hide()
  Menu.setApplicationMenu(
    mac
      ? Menu.buildFromTemplate([
          {
            label: 'Tess Voice',
            submenu: [
              { role: 'about' },
              { label: 'Settings…', accelerator: 'Cmd+,', click: () => perform('settings') },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'quit' },
            ],
          },
          {
            label: 'File',
            submenu: [
              { label: 'Transcribe file…', accelerator: 'Cmd+O', click: () => perform('import') },
              { label: 'New draft', accelerator: 'Cmd+N', click: () => perform('scratchpad') },
              { role: 'close' },
            ],
          },
          { role: 'editMenu' },
          { role: 'windowMenu' },
        ])
      : null,
  )

  const save = async (input: Preferences) => {
    const before = library.preferences
    const prefs = library.save(input)
    if (before.theme !== prefs.theme)
      nativeTheme.themeSource = prefs.theme === 'auto' ? 'system' : prefs.theme
    if (before.dock !== prefs.dock && app.dock && tray) {
      if (prefs.dock) void app.dock.show()
      else app.dock.hide()
    }
    if (before.launchAtLogin !== prefs.launchAtLogin && !linux)
      app.setLoginItemSettings({ openAtLogin: prefs.launchAtLogin })
    if (before.shortcut !== prefs.shortcut || before.trigger !== prefs.trigger) await configure()
    if (
      before.modeId !== prefs.modeId ||
      before.modes.length !== prefs.modes.length ||
      before.modes.some(
        (mode, index) => mode.name !== prefs.modes[index].name || mode.id !== prefs.modes[index].id,
      )
    ) {
      refreshMenu()
    }
    return prefs
  }

  function handle<T extends unknown[]>(name: string, fn: (...args: T) => unknown) {
    ipcMain.handle(name, (event, ...args) => {
      if (event.sender !== main.webContents || event.senderFrame !== main.webContents.mainFrame)
        throw new Error('Invalid source.')
      return fn(...(args as T))
    })
  }
  function hear<T extends unknown[]>(name: string, fn: (...args: T) => void) {
    ipcMain.on(name, (event, ...args) => {
      if (event.sender === main.webContents && event.senderFrame === main.webContents.mainFrame)
        fn(...(args as T))
    })
  }
  handle('init', async () => {
    ready = true
    return {
      platform: process.platform,
      version: app.getVersion(),
      desktop: await configure(),
      preferences: library.preferences,
      models: await recognition.list(),
      s1Installed: await installed(modelRoot, S1_MODEL),
    }
  })
  handle('save', save)
  handle('access', async (prompt: boolean) => {
    if (prompt) await desktop.status(true)
    if (dictation.active) return status
    return configure()
  })
  handle('suspendShortcut', async (flag: boolean) => {
    suspended = flag
    await configure()
  })
  handle('models', () => recognition.list())
  const installModel = async (id: string, file?: string) => {
    if (controllers.has(id)) throw new Error('Already downloading this model.')
    const controller = new AbortController()
    controllers.set(id, controller)
    try {
      if (id === S1_ID) {
        await install(
          modelRoot,
          S1_MODEL,
          (progress) => notify({ type: 'progress', progress }),
          controller.signal,
          file,
        )
        return
      }
      await recognition.installModel(
        id,
        file,
        (progress) => notify({ type: 'progress', progress }),
        controller.signal,
      )
    } finally {
      controllers.delete(id)
    }
  }
  handle('download', (id: string) => installModel(id))
  handle('importModel', async (id: string) => {
    const model = id === S1_ID ? S1_MODEL : releaseFor(id)
    const selected = await dialog.showOpenDialog(main, {
      title: 'Choose ' + model.filename,
      properties: ['openFile'],
      filters: [{ name: model.name, extensions: ['gguf'] }],
    })
    if (selected.canceled || !selected.filePaths[0]) return false
    await installModel(id, selected.filePaths[0])
    return true
  })
  hear('stopDownload', (id: string) => controllers.get(id)?.abort())
  handle('removeModel', async (id: string) => {
    if (id !== S1_ID) return recognition.remove(id)
    if (normalizer.busy || dictation.active || controllers.has(id))
      throw new Error('Wait for the current operation to finish.')
    normalizer.dispose()
    await rm(join(modelRoot, S1_MODEL.filename), { force: true })
    const prefs = library.preferences
    const modes = prefs.modes.map((m) => (m.languageModel === S1_ID ? { ...m, languageModel: '' } : m))
    notify({ type: 'preferences', preferences: library.save({ ...prefs, modes }) })
  })
  handle('listLanguageModels', listLanguageModels)
  handle('begin', (source: Start) => dictation.begin(source))
  hear('feed', (id: string, pcm: Float32Array) => {
    void dictation.feed(id, pcm)
  })
  handle('importChunk', (id: string, pcm: Float32Array) => dictation.feed(id, pcm, true))
  handle('finish', (id: string, notes?: string) => dictation.finish(id, notes))
  hear('skip', (id: string) => dictation.skip(id))
  hear('cancel', (id: string) => dictation.cancel(id))
  hear('release', (token: string) => desktop.release(token))
  hear('overlay', (next: Live | null, display: Preferences['overlay']) => {
    const changed = next?.phase !== live?.phase || next?.paused !== live?.paused
    live = next
    if (changed) refreshMenu()
    overlay(next, display, library.preferences.shortcut)
  })
  ipcMain.on('action', (event, action: Action) => {
    if (
      event.sender === panel.webContents &&
      ['stop', 'cancel', 'hide', 'mini', 'expand', 'skip', 'toggle-pause'].includes(action)
    )
      perform(action)
    else if (event.sender === main.webContents) perform(action)
  })
  handle('history', () => library.list())
  handle('delete', (ids: string[]) => library.delete(z.array(z.uuid()).parse(ids)))
  handle('details', (id: string) => library.details(id))
  handle('audio', (id: string) => library.audio(id))
  handle('deleteAudio', () => library.deleteAudio())
  handle('edit', (id: string, input: unknown) => library.edit(id, input))
  handle('reprocess', (id: string, mode: string) => dictation.reprocess(id, mode))
  handle('copy', (text: string) => clipboard.writeText(z.string().max(500_000).parse(text)))
  hear('window', (command: string) => {
    switch (command) {
      case 'show':
        show()
        break
      case 'hide':
        main.close()
        break
      case 'minimize':
        main.minimize()
        break
      case 'zoom':
        main.isMaximized() ? main.unmaximize() : main.maximize()
        break
      case 'quit':
        app.quit()
    }
  })
  main.on('close', (event) => {
    if (quitting) return
    if (live || dictation.active) {
      event.preventDefault()
      perform('cancel')
    } else if (mac || (tray && !linux)) {
      event.preventDefault()
      main.hide()
    } else app.quit()
  })
  main.webContents.on('render-process-gone', () => {
    ready = false
    dictation.cancel()
    live = null
    overlay(null, 'none', '')
    refreshMenu()
    if (!quitting) main.reload()
  })
  app.on('activate', show)
  app.on('second-instance', show)
  const interrupt = () => {
    if (dictation.active || live) desktopEvent({ type: 'interrupted' })
  }
  powerMonitor.on('suspend', interrupt)
  powerMonitor.on('lock-screen', interrupt)
  function reconnect() {
    if (ready && !suspended && !dictation.active) void configure()
  }
  powerMonitor.on('resume', reconnect)
  powerMonitor.on('unlock-screen', reconnect)
  app.on('before-quit', () => {
    if (quitting) return
    quitting = true
    ready = false
    dictation.cancel()
    desktop.dispose()
    recognition.dispose()
    normalizer.dispose()
    for (const ctrl of controllers.values()) ctrl.abort()
    globalShortcut.unregisterAll()
    tray?.destroy()
    library.close()
  })
}
