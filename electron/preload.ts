import { contextBridge, ipcRenderer } from 'electron'

// Type-safe IPC bridge exposed to the renderer process
const api = {
  // Window controls
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    onMaximized: (cb: (isMax: boolean) => void) => {
      ipcRenderer.on('window:maximized', (_e, v) => cb(v))
    }
  },

  // Download operations
  downloads: {
    add: (url: string, destination: string, gameName?: string, metadata?: any) =>
      ipcRenderer.invoke('downloads:add', url, destination, gameName, metadata),
    start: (jobId: string) => ipcRenderer.invoke('downloads:start', jobId),
    pause: (jobId: string) => ipcRenderer.invoke('downloads:pause', jobId),
    resume: (jobId: string, force?: boolean) => ipcRenderer.invoke('downloads:resume', jobId, force),
    cancel: (jobId: string) => ipcRenderer.invoke('downloads:cancel', jobId),
    remove: (jobId: string, deleteFiles: boolean) =>
      ipcRenderer.invoke('downloads:remove', jobId, deleteFiles),
    retry: (jobId: string, restartFromScratch?: boolean) =>
      ipcRenderer.invoke('downloads:retry', jobId, restartFromScratch),
    reorder: (jobId: string, direction: 'up' | 'down') =>
      ipcRenderer.invoke('downloads:reorder', jobId, direction),
    prioritize: (jobId: string) => ipcRenderer.invoke('downloads:prioritize', jobId),
    getAll: () => ipcRenderer.invoke('downloads:getAll'),
    getActive: () => ipcRenderer.invoke('downloads:getActive'),
    pauseAll: () => ipcRenderer.invoke('downloads:pauseAll'),
    resumeAll: () => ipcRenderer.invoke('downloads:resumeAll'),
    clearCompleted: () => ipcRenderer.invoke('downloads:clearCompleted'),
    openFolder: (jobId: string) => ipcRenderer.invoke('downloads:openFolder', jobId),
    getHash: (jobId: string) => ipcRenderer.invoke('downloads:getHash', jobId),
    inspect: (url: string, referrer?: string) => ipcRenderer.invoke('downloads:inspect', url, referrer),
  },

  // Website Adapters (e.g. AnkerGames)
  adapters: {
    resolve: (url: string) => ipcRenderer.invoke('adapters:resolve', url),
  },

  // Metadata / game recognition
  metadata: {
    recognize: (url: string, hints?: { filename?: string; pageUrl?: string; pageTitle?: string }) =>
      ipcRenderer.invoke('metadata:recognize', url, hints),
    search: (query: string) => ipcRenderer.invoke('metadata:search', query),
    getGame: (id: string, provider: string) =>
      ipcRenderer.invoke('metadata:getGame', id, provider),
    getHltb: (gameName: string) => ipcRenderer.invoke('metadata:getHltb', gameName),
  },

  // Game library
  library: {
    getAll: () => ipcRenderer.invoke('library:getAll'),
    get: (id: string) => ipcRenderer.invoke('library:get', id),
    add: (game: any) => ipcRenderer.invoke('library:add', game),
    update: (id: string, data: any) => ipcRenderer.invoke('library:update', id, data),
    remove: (id: string) => ipcRenderer.invoke('library:remove', id),
    launch: (id: string) => ipcRenderer.invoke('library:launch', id),
    selectExe: (id: string) => ipcRenderer.invoke('library:selectExe', id),
    verifyPath: (id: string) => ipcRenderer.invoke('library:verifyPath', id),
  },

  // Storage
  storage: {
    getInfo: (drivePath?: string) => ipcRenderer.invoke('storage:getInfo', drivePath),
    getDrives: () => ipcRenderer.invoke('storage:getDrives'),
    inspect: (url: string) => ipcRenderer.invoke('storage:inspect', url),
    cleanCache: () => ipcRenderer.invoke('storage:cleanCache'),
  },

  // Settings
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (key: string, value: any) => ipcRenderer.invoke('settings:set', key, value),
    reset: () => ipcRenderer.invoke('settings:reset'),
  },

  // File/shell helpers
  dialog: {
    openDirectory: (defaultPath?: string) =>
      ipcRenderer.invoke('dialog:openDirectory', defaultPath),
    openFile: (filters?: any[]) => ipcRenderer.invoke('dialog:openFile', filters),
  },
  shell: {
    openPath: (p: string) => ipcRenderer.invoke('shell:openPath', p),
    showItemInFolder: (p: string) => ipcRenderer.invoke('shell:showItemInFolder', p),
    openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  },

  // App info
  app: {
    getVersion: () => ipcRenderer.invoke('app:getVersion'),
    getPath: (name: string) => ipcRenderer.invoke('app:getPath', name),
  },

  // Browser Extension Bridge
  bridge: {
    getStatus: () => ipcRenderer.invoke('bridge:getStatus'),
    getDiagnostics: () => ipcRenderer.invoke('bridge:getDiagnostics'),
    openFolder: () => ipcRenderer.invoke('bridge:openFolder'),
    getPendingCatch: () => ipcRenderer.invoke('bridge:getPendingCatch'),
  },

  // Power actions (Sleep, Shutdown, Quit)
  power: {
    executeAction: (action: string) => ipcRenderer.invoke('power:executeAction', action),
    cancelShutdown: () => ipcRenderer.invoke('power:cancelShutdown'),
  },

  // Event subscriptions (main -> renderer push events)
  on: (channel: string, callback: (...args: any[]) => void) => {
    ipcRenderer.on(channel, (_event, ...args) => callback(...args))
  },
  off: (channel: string, callback: (...args: any[]) => void) => {
    ipcRenderer.removeListener(channel, callback)
  },
  once: (channel: string, callback: (...args: any[]) => void) => {
    ipcRenderer.once(channel, (_event, ...args) => callback(...args))
  }
}

contextBridge.exposeInMainWorld('api', api)

export type ZipArcadeAPI = typeof api
