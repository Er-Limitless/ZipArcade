import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  Notification,
  nativeTheme,
  session,
  Tray,
  Menu
} from 'electron'
import path from 'path'
import fs from 'fs'
import { execFileSync, execFile } from 'child_process'
import { initDB } from './db/schema'
import { registerDownloadHandlers } from './ipc/downloads'
import { registerMetadataHandlers } from './ipc/metadata'
import { registerLibraryHandlers } from './ipc/library'
import { registerStorageHandlers } from './ipc/storage'
import { registerSettingsHandlers, readAutoCaptureState, writeAutoCaptureState } from './ipc/settings'
import { DownloadEngine } from './engine/downloader'
import { BrowserBridge } from './engine/browserBridge'
import { registerPowerHandlers } from './ipc/power'
import { ClipboardMonitor } from './engine/clipboardMonitor'

const isDev = process.env.NODE_ENV === 'development'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
export let downloadEngine: DownloadEngine
export let browserBridge: BrowserBridge
export let clipboardMonitor: ClipboardMonitor

// Ensure official Zip Arcade identity and consistent userData directory on Windows taskbar, notifications & protocols
app.setName('Zip Arcade')
app.setPath('userData', path.join(app.getPath('appData'), 'Zip Arcade'))
if (process.platform === 'win32') {
  app.setAppUserModelId('com.ziparcade.app')
}

function registerZipArcadeProtocol() {
  const isPackagedExe = !process.defaultApp
  const exePath = process.execPath
  const exeName = path.basename(exePath)

  // Always avoid overwriting an existing packaged Zip Arcade installation when running in dev mode
  if (!isPackagedExe && process.platform === 'win32') {
    try {
      const existing = execFileSync(
        'reg.exe',
        ['query', 'HKCU\\Software\\Classes\\ziparcade\\shell\\open\\command', '/ve'],
        { encoding: 'utf8', windowsHide: true }
      )
      const match = existing.match(/"([^"]+\.exe)"/i)
      if (match && match[1] && !match[1].toLowerCase().endsWith('electron.exe') && fs.existsSync(match[1])) {
        return
      }
    } catch {}
  }

  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient('ziparcade', exePath, [path.resolve(process.argv[1])])
    }
  } else {
    app.setAsDefaultProtocolClient('ziparcade')
  }

  // Write friendly Windows protocol & Application metadata so Chrome shows "Open Zip Arcade?" instead of "Electron"
  if (process.platform === 'win32') {
    const commandValue = process.defaultApp && process.argv.length >= 2
      ? `"${exePath}" "${path.resolve(process.argv[1])}" "%1"`
      : `"${exePath}" "%1"`

    const regCommands: string[][] = [
      ['add', 'HKCU\\Software\\Classes\\ziparcade', '/ve', '/d', 'URL:Zip Arcade', '/f'],
      ['add', 'HKCU\\Software\\Classes\\ziparcade', '/v', 'URL Protocol', '/d', '', '/f'],
      ['add', 'HKCU\\Software\\Classes\\ziparcade', '/v', 'FriendlyTypeName', '/d', 'Zip Arcade', '/f'],
      ['add', 'HKCU\\Software\\Classes\\ziparcade\\DefaultIcon', '/ve', '/d', `"${exePath}",0`, '/f'],
      ['add', 'HKCU\\Software\\Classes\\ziparcade\\Application', '/v', 'ApplicationName', '/d', 'Zip Arcade', '/f'],
      ['add', 'HKCU\\Software\\Classes\\ziparcade\\Application', '/v', 'ApplicationDescription', '/d', 'Zip Arcade — Gaming Download Manager', '/f'],
      ['add', 'HKCU\\Software\\Classes\\ziparcade\\Application', '/v', 'ApplicationCompany', '/d', 'Zip Arcade', '/f'],
      ['add', 'HKCU\\Software\\Classes\\ziparcade\\Application', '/v', 'ApplicationIcon', '/d', `"${exePath}",0`, '/f'],
      ['add', 'HKCU\\Software\\Classes\\ziparcade\\shell\\open\\command', '/ve', '/d', commandValue, '/f'],
    ]

    if (isPackagedExe) {
      regCommands.push(
        ['add', `HKCU\\Software\\Classes\\Applications\\${exeName}`, '/v', 'FriendlyAppName', '/d', 'Zip Arcade', '/f'],
        ['add', `HKCU\\Software\\Classes\\Applications\\${exeName}\\shell\\open\\command`, '/ve', '/d', commandValue, '/f']
      )
    }

    for (const args of regCommands) {
      execFile('reg.exe', args, { windowsHide: true }, () => {})
    }
  }
}

registerZipArcadeProtocol()

function handleProtocolUrl(argv: string[]) {
  for (const arg of argv) {
    if (arg && (arg.startsWith('ziparcade://') || arg.startsWith('nightfall://'))) {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore()
          mainWindow.show()
          mainWindow.focus()
        }

        const parsed = new URL(arg)
        const urlParam = parsed.searchParams.get('url')
        const filename = parsed.searchParams.get('filename') || ''
        const pageUrl = parsed.searchParams.get('pageUrl') || parsed.searchParams.get('referrer') || ''
        const pageTitle = parsed.searchParams.get('pageTitle') || ''
        const referrer = parsed.searchParams.get('referrer') || ''
        const fileSizeRaw = parsed.searchParams.get('fileSize')
        const fileSize = fileSizeRaw && /^\d+$/.test(fileSizeRaw) ? parseInt(fileSizeRaw, 10) : null
        if (urlParam) {
          browserBridge?.setPendingCatch({
            url: urlParam,
            filename,
            pageUrl,
            pageTitle,
            referrer,
            fileSize,
            source: 'protocol'
          })
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('browser:caught-link', {
              url: urlParam,
              filename,
              pageUrl,
              pageTitle,
              referrer,
              fileSize,
              source: 'protocol'
            })
          }
        }
      } catch (e) {
        console.error('[Protocol] Error parsing ziparcade URL:', e)
      }
    }
  }
}

function createTray() {
  try {
    if (tray) return
    const iconPath = [
      path.join(process.resourcesPath || '', 'icon.ico'),
      path.join(process.resourcesPath || '', 'resources/icon.ico'),
      path.join(__dirname, '../public/icon.ico'),
      path.join(__dirname, '../resources/icon.ico'),
      path.join(process.resourcesPath || '', 'icon.png'),
      path.join(__dirname, '../public/icon.png'),
    ].find(p => fs.existsSync(p))

    if (!iconPath) return

    tray = new Tray(iconPath)
    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Open Zip Arcade',
        click: () => {
          if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore()
            mainWindow.show()
            mainWindow.focus()
          }
        }
      },
      { type: 'separator' },
      {
        label: 'Pause All Downloads',
        click: () => downloadEngine?.pauseAll()
      },
      {
        label: 'Resume All Downloads',
        click: () => downloadEngine?.resumeAll()
      },
      { type: 'separator' },
      {
        label: 'Exit Zip Arcade',
        click: () => {
          isQuitting = true
          if (downloadEngine) {
            downloadEngine.pauseAllForShutdown()
          }
          app.quit()
        }
      }
    ])

    tray.setToolTip('Zip Arcade Gaming Download Manager (Active in Background)')
    tray.setContextMenu(contextMenu)
    tray.on('double-click', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        mainWindow.focus()
      }
    })
  } catch (err) {
    console.warn('[Tray] Could not create system tray icon, continuing without tray:', err)
  }
}

const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, commandLine) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
      handleProtocolUrl(commandLine)
    }
  })
}

async function createWindow() {
  const iconPath = [
    path.join(process.resourcesPath || '', 'icon.ico'),
    path.join(process.resourcesPath || '', 'icon.png'),
    path.join(__dirname, '../public/icon.ico'),
    path.join(__dirname, '../public/icon.png'),
    path.join(__dirname, '../resources/icon.ico'),
    path.join(__dirname, '../resources/icon.png'),
  ].find(p => fs.existsSync(p))

  mainWindow = new BrowserWindow({
    title: 'Zip Arcade',
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#080D18',
    show: false,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: !isDev
    }
  })

  // Force dark mode
  nativeTheme.themeSource = 'dark'

  // Allow loading game cover images and video trailers from external URLs
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; " +
          "script-src 'self' 'unsafe-inline'; " +
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
          "font-src 'self' https://fonts.gstatic.com; " +
          "img-src 'self' data: https: blob:; " +
          "media-src 'self' https: blob: data:; " +
          "connect-src 'self' https: blob: data:;"
        ]
      }
    })
  })

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173')
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow!.show()
    handleProtocolUrl(process.argv)
  })

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      mainWindow?.hide()
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // Custom window controls
  ipcMain.on('window:minimize', () => mainWindow?.minimize())
  ipcMain.on('window:maximize', () => {
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize()
    } else {
      mainWindow?.maximize()
    }
  })
  ipcMain.on('window:close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.hide()
    }
  })
  ipcMain.handle('window:isMaximized', () => mainWindow?.isMaximized())
  
  mainWindow.on('maximize', () => mainWindow?.webContents.send('window:maximized', true))
  mainWindow.on('unmaximize', () => mainWindow?.webContents.send('window:maximized', false))

  // Open external links in default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  return mainWindow
}

export function sendToRenderer(channel: string, ...args: unknown[]) {
  mainWindow?.webContents.send(channel, ...args)
}

export function showNativeNotification(title: string, body: string) {
  if (Notification.isSupported()) {
    new Notification({ title, body, silent: false }).show()
  }
}

async function main() {
  await app.whenReady()
  
  // Initialize database
  initDB()
  
  // Initialize download engine
  downloadEngine = new DownloadEngine(sendToRenderer, showNativeNotification)
  downloadEngine.recoverInterruptedDownloads()
  
  // Register all IPC handlers
  registerDownloadHandlers(downloadEngine)
  registerMetadataHandlers()
  registerLibraryHandlers()
  registerStorageHandlers()
  const applyAutoCaptureState = (enabled: boolean, updatedAt?: number) => {
    const current = readAutoCaptureState()
    if (
      typeof updatedAt === 'number' &&
      updatedAt > 0 &&
      current.updatedAt > 0 &&
      updatedAt < current.updatedAt
    ) {
      return current
    }
    const next = writeAutoCaptureState(enabled, updatedAt ?? Date.now())
    clipboardMonitor?.setEnabled(next.enabled)
    sendToRenderer('settings:updated', {
      autoCaptureEnabled: next.enabled,
      autoCaptureUpdatedAt: next.updatedAt,
    })
    return next
  }

  registerSettingsHandlers(downloadEngine, {
    onAutoCaptureChanged: (state) => {
      clipboardMonitor?.setEnabled(state.enabled)
      sendToRenderer('settings:updated', {
        autoCaptureEnabled: state.enabled,
        autoCaptureUpdatedAt: state.updatedAt,
      })
    },
  })
  registerPowerHandlers()
  
  // Start System Clipboard Auto-Monitor with persisted Auto Capture preference
  const initialAutoCapture = readAutoCaptureState()
  clipboardMonitor = new ClipboardMonitor(() => mainWindow, {
    initialEnabled: initialAutoCapture.enabled,
  })
  clipboardMonitor.start()

  // Start Browser Catch Bridge with synchronized Auto Capture state
  browserBridge = new BrowserBridge(() => mainWindow, {
    getAutoCaptureState: () => readAutoCaptureState(),
    setAutoCaptureState: (enabled, updatedAt) => applyAutoCaptureState(enabled, updatedAt),
  })
  browserBridge.registerHandlers()
  browserBridge.start().catch((err) => console.error('[BrowserBridge] Start error:', err))

  // File dialog handlers
  ipcMain.handle('dialog:openDirectory', async (_, defaultPath?: string) => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: defaultPath || app.getPath('downloads')
    })
    return result.canceled ? null : result.filePaths[0]
  })
  
  ipcMain.handle('dialog:openFile', async (_, filters?: Electron.FileFilter[]) => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: filters || [{ name: 'Executables', extensions: ['exe'] }]
    })
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle('shell:openPath', async (_, filePath: string) => {
    await shell.openPath(filePath)
  })

  ipcMain.handle('shell:showItemInFolder', async (_, filePath: string) => {
    shell.showItemInFolder(filePath)
  })

  ipcMain.handle('shell:openExternal', async (_, url: string) => {
    await shell.openExternal(url)
  })
  
  ipcMain.handle('app:getVersion', () => app.getVersion())
  ipcMain.handle('app:getPath', (_, name: string) => app.getPath(name as any))

  await createWindow()
  createTray()
  handleProtocolUrl(process.argv)

  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createWindow()
    } else if (mainWindow) {
      mainWindow.show()
      mainWindow.focus()
    }
  })
}

app.on('before-quit', () => {
  isQuitting = true
})

app.on('window-all-closed', () => {
  if (isQuitting) {
    if (downloadEngine) {
      downloadEngine.pauseAllForShutdown()
    }
    app.quit()
  }
  // Otherwise, Zip Arcade remains active in the system tray so the local catch server is always ready
})

main().catch(console.error)
