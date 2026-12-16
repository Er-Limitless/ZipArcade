/**
 * Electron module mock for Jest tests
 * Allows testing Electron code without a full Electron environment
 */

import * as path from 'path'
import * as os from 'os'

export const app = {
  getPath: (name: string) => {
    const paths: Record<string, string> = {
      userData: path.join(os.tmpdir(), 'ziparcade-test'),
      appData: os.tmpdir(),
      home: os.homedir(),
      downloads: path.join(os.homedir(), 'Downloads'),
      temp: os.tmpdir(),
    }
    return paths[name] || path.join(os.tmpdir(), name)
  },
  getVersion: () => '1.0.0-test',
  whenReady: () => Promise.resolve(),
  quit: jest.fn(),
  on: jest.fn(),
}

export const ipcMain = {
  handle: jest.fn(),
  on: jest.fn(),
  removeHandler: jest.fn(),
}

export const dialog = {
  showOpenDialog: jest.fn().mockResolvedValue({ canceled: true, filePaths: [] }),
}

export const shell = {
  openPath: jest.fn().mockResolvedValue(''),
  showItemInFolder: jest.fn(),
  openExternal: jest.fn().mockResolvedValue(undefined),
}

export const clipboard = {
  readText: jest.fn().mockReturnValue(''),
  writeText: jest.fn(),
}

export const BrowserWindow = jest.fn().mockImplementation(() => ({
  loadURL: jest.fn(),
  loadFile: jest.fn(),
  show: jest.fn(),
  on: jest.fn(),
  once: jest.fn(),
  webContents: {
    send: jest.fn(),
    openDevTools: jest.fn(),
    on: jest.fn(),
    setWindowOpenHandler: jest.fn(),
  },
  isMaximized: jest.fn().mockReturnValue(false),
  minimize: jest.fn(),
  maximize: jest.fn(),
  unmaximize: jest.fn(),
}))

export const Notification = {
  isSupported: jest.fn().mockReturnValue(false),
}

export const nativeTheme = {
  themeSource: 'dark',
}

export const session = {
  defaultSession: {
    webRequest: {
      onHeadersReceived: jest.fn(),
    }
  }
}
