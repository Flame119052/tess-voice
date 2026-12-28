import { contextBridge, ipcRenderer } from 'electron'
import type { API, RecorderAPI } from './shared/api.js'

function listen<T extends unknown[]>(channel: string, fn: (...args: T) => void) {
  const handler = (_event: Electron.IpcRendererEvent, ...args: T) => fn(...args)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}
const recorder: RecorderAPI = {
  mac: process.platform === 'darwin',
  action: (action) => ipcRenderer.send('action', action),
  onLive: (fn) => listen('live', fn),
}
if (location.hash === '#recorder') {
  contextBridge.exposeInMainWorld('recorder', recorder)
} else {
  const api: API = {
    ...recorder,
    init: () => ipcRenderer.invoke('init'),
    save: (p) => ipcRenderer.invoke('save', p),
    models: () => ipcRenderer.invoke('models'),
    download: (id) => ipcRenderer.invoke('download', id),
    importModel: (id) => ipcRenderer.invoke('importModel', id),
    stopDownload: (id) => ipcRenderer.send('stopDownload', id),
    removeModel: (id) => ipcRenderer.invoke('removeModel', id),
    access: (prompt) => ipcRenderer.invoke('access', prompt),
    suspendShortcut: (suspend) => ipcRenderer.invoke('suspendShortcut', suspend),
    begin: (input) => ipcRenderer.invoke('begin', input),
    feed: (id, pcm) => ipcRenderer.send('feed', id, pcm),
    importChunk: (id, pcm) => ipcRenderer.invoke('importChunk', id, pcm),
    finish: (id, notes) => ipcRenderer.invoke('finish', id, notes),
    skip: (id) => ipcRenderer.send('skip', id),
    cancel: (id) => ipcRenderer.send('cancel', id),
    release: (token) => ipcRenderer.send('release', token),
    overlay: (live, display) => ipcRenderer.send('overlay', live, display),
    history: () => ipcRenderer.invoke('history'),
    delete: (ids) => ipcRenderer.invoke('delete', ids),
    edit: (id, patch) => ipcRenderer.invoke('edit', id, patch),
    reprocess: (id, mode) => ipcRenderer.invoke('reprocess', id, mode),
    audio: (id) => ipcRenderer.invoke('audio', id),
    details: (id) => ipcRenderer.invoke('details', id),
    deleteAudio: () => ipcRenderer.invoke('deleteAudio'),
    listLanguageModels: () => ipcRenderer.invoke('listLanguageModels'),
    window: (command) => ipcRenderer.send('window', command),
    copy: (text) => ipcRenderer.invoke('copy', text),
    onEvent: (fn) => listen('event', fn),
  }
  contextBridge.exposeInMainWorld('whisper', api)
}
