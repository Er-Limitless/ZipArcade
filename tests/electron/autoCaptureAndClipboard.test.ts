import * as fs from 'fs'
import * as http from 'http'
import * as os from 'os'
import * as path from 'path'

const mockSettingsStore: Record<string, string> = {}
const mockJobsStore: Map<string, any> = new Map()

jest.mock('../../electron/db/schema', () => {
  const mockDb = {
    prepare: (sql: string) => ({
      all: () => {
        if (sql.includes('FROM downloads')) return Array.from(mockJobsStore.values())
        if (sql.includes('FROM settings')) {
          return Object.entries(mockSettingsStore).map(([key, value]) => ({ key, value }))
        }
        return []
      },
      get: (...args: any[]) => {
        if (sql.includes('FROM settings')) {
          const val = mockSettingsStore[args[0]]
          return val !== undefined ? { value: val } : undefined
        }
        if (sql.includes('FROM downloads')) {
          return mockJobsStore.get(args[0])
        }
        return undefined
      },
      run: (...args: any[]) => {
        if (sql.includes('DELETE FROM settings')) {
          for (const k of Object.keys(mockSettingsStore)) delete mockSettingsStore[k]
        } else if (sql.includes('INSERT OR IGNORE INTO settings')) {
          if (mockSettingsStore[args[0]] === undefined) {
            mockSettingsStore[args[0]] = String(args[1])
          }
        } else if (sql.includes('INTO settings')) {
          mockSettingsStore[args[0]] = String(args[1])
        } else if (sql.includes('INTO downloads')) {
          mockJobsStore.set(args[0], {
            id: args[0],
            url: args[1],
            destination: args[2],
            name: args[3],
            status: args[4],
            workers: 4,
            keep_archive: 0,
            auto_extract: 1,
          })
        }
        return { changes: 1 }
      },
    }),
    transaction: (fn: (entries: any) => void) => (entries: any) => fn(entries),
    exec: jest.fn(),
    pragma: jest.fn(),
  }
  return {
    __esModule: true,
    default: () => mockDb,
    getDB: () => mockDb,
    addHistoryEvent: jest.fn(),
  }
})

import { ClipboardMonitor } from '../../electron/engine/clipboardMonitor'
import { BrowserBridge } from '../../electron/engine/browserBridge'
import { readAutoCaptureState, writeAutoCaptureState } from '../../electron/ipc/settings'
import { DownloadEngine } from '../../electron/engine/downloader'

function httpJsonRequest(
  port: number,
  method: 'GET' | 'POST',
  route: string,
  body?: unknown
): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: route,
        method,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : {},
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(Buffer.from(c)))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          try {
            resolve({ status: res.statusCode || 0, data: JSON.parse(text) })
          } catch {
            resolve({ status: res.statusCode || 0, data: text })
          }
        })
      }
    )
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function createFakeWindow() {
  return {
    isDestroyed: () => false,
    isMinimized: () => false,
    restore: jest.fn(),
    show: jest.fn(),
    focus: jest.fn(),
    setAlwaysOnTop: jest.fn(),
    webContents: {
      send: jest.fn(),
    },
  } as any
}

describe('Auto Capture ON/OFF — ClipboardMonitor, BrowserBridge & Extension Sync', () => {
  const bridges: BrowserBridge[] = []
  const monitors: ClipboardMonitor[] = []
  let tmpRoot = ''

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'za-autocapture-'))
    for (const k of Object.keys(mockSettingsStore)) delete mockSettingsStore[k]
    mockJobsStore.clear()
  })

  afterEach(() => {
    for (const m of monitors) m.stop()
    monitors.length = 0
    for (const b of bridges) b.stop()
    bridges.length = 0
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  test('ClipboardMonitor captures direct download URL when Auto Capture is ON', () => {
    let currentClip = ''
    const win = createFakeWindow()
    const notify = jest.fn()

    const monitor = new ClipboardMonitor(() => win, {
      initialEnabled: true,
      readClipboardText: () => currentClip,
      notify,
    })
    monitors.push(monitor)
    monitor.start(1000)

    expect(monitor.isEnabled()).toBe(true)
    expect(monitor.isPolling()).toBe(true)

    currentClip = 'https://tunnel5.dlproxy.uk/download/token.zip'
    monitor.checkClipboard()

    expect(win.webContents.send).toHaveBeenCalledTimes(1)
    expect(win.webContents.send).toHaveBeenCalledWith('browser:caught-link', {
      url: currentClip,
      source: 'clipboard-monitor',
    })
    expect(notify).toHaveBeenCalledTimes(1)
  })

  test('ClipboardMonitor stops polling and ignores copied/pasted URLs when Auto Capture is OFF', () => {
    let currentClip = ''
    const win = createFakeWindow()
    const notify = jest.fn()

    const monitor = new ClipboardMonitor(() => win, {
      initialEnabled: false,
      readClipboardText: () => currentClip,
      notify,
    })
    monitors.push(monitor)
    monitor.start(1000)

    // Starting while disabled must not start background polling
    expect(monitor.isEnabled()).toBe(false)
    expect(monitor.isPolling()).toBe(false)

    // Simulate user copying/pasting supported URL into editor/chat/address bar
    currentClip = 'https://tunnel5.dlproxy.uk/download/secret_game.zip'
    monitor.checkClipboard()

    expect(win.webContents.send).not.toHaveBeenCalled()
    expect(win.show).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()

    // Re-enabling must NOT retroactively capture the link copied while OFF
    monitor.setEnabled(true)
    expect(monitor.isPolling()).toBe(true)
    monitor.checkClipboard()
    expect(win.webContents.send).not.toHaveBeenCalled()

    // Disabling again halts polling cleanly
    monitor.setEnabled(false)
    expect(monitor.isPolling()).toBe(false)
  })

  test('Auto Capture setting persists in SQLite across simulated desktop restarts', () => {
    writeAutoCaptureState(false, 1700000123456)
    const persisted = readAutoCaptureState()
    expect(persisted).toEqual({ enabled: false, updatedAt: 1700000123456 })

    // Simulate restart creating a fresh ClipboardMonitor from persisted settings
    let currentClip = 'https://ankergames.net/file.zip'
    const win = createFakeWindow()
    const restartedMonitor = new ClipboardMonitor(() => win, {
      initialEnabled: persisted.enabled,
      readClipboardText: () => currentClip,
    })
    monitors.push(restartedMonitor)
    restartedMonitor.start(1000)

    expect(restartedMonitor.isEnabled()).toBe(false)
    expect(restartedMonitor.isPolling()).toBe(false)
    restartedMonitor.checkClipboard()
    expect(win.webContents.send).not.toHaveBeenCalled()
  })

  test('BrowserBridge enforces Auto Capture OFF on /catch and synchronizes /settings + ClipboardMonitor', async () => {
    const win = createFakeWindow()
    const monitor = new ClipboardMonitor(() => win, {
      initialEnabled: true,
      readClipboardText: () => '',
    })
    monitors.push(monitor)
    monitor.start(1000)

    writeAutoCaptureState(true, 1000)

    const bridge = new BrowserBridge(() => win, {
      port: 0,
      getAutoCaptureState: () => readAutoCaptureState(),
      setAutoCaptureState: (enabled, updatedAt) => {
        const next = writeAutoCaptureState(enabled, updatedAt)
        monitor.setEnabled(next.enabled)
        return next
      },
    })
    bridges.push(bridge)
    const port = await bridge.start()

    // Toggle OFF via extension POST /settings
    const toggleOffRes = await httpJsonRequest(port, 'POST', '/settings', {
      autoCaptureEnabled: false,
      autoCaptureUpdatedAt: 2000,
    })
    expect(toggleOffRes.status).toBe(200)
    expect(toggleOffRes.data.autoCaptureEnabled).toBe(false)
    expect(monitor.isEnabled()).toBe(false)
    expect(monitor.isPolling()).toBe(false)

    // /ping exposes synced disabled state
    const pingRes = await httpJsonRequest(port, 'GET', '/ping')
    expect(pingRes.status).toBe(200)
    expect(pingRes.data.autoCaptureEnabled).toBe(false)
    expect(pingRes.data.autoCaptureUpdatedAt).toBe(2000)

    // Passive /catch from extension while OFF must be blocked with 403 and must NOT capture or focus
    const catchRes = await httpJsonRequest(port, 'POST', '/catch', {
      url: 'https://tunnel5.dlproxy.uk/download/blocked.zip',
      filename: 'blocked.zip',
    })
    expect(catchRes.status).toBe(403)
    expect(catchRes.data.ignored).toBe(true)
    expect(bridge.getPendingCatch()).toBeNull()
    expect(win.webContents.send).not.toHaveBeenCalled()
  })

  test('Chrome extension background.js blocks capture during cold start / OFF state and syncs disabled state safely offline & on reconnect', async () => {
    // Load background.js in isolated Chrome mock globals
    let storageData: Record<string, any> = { enabled: false, updatedAt: 5000 }
    let storageCallback: ((items: any) => void) | null = null
    let tabsCreated = 0
    const fetchMock = jest.fn()

    ;(global as any).chrome = {
      storage: {
        local: {
          get: jest.fn((_defaults: any, cb: (res: any) => void) => {
            // Defer storage resolution to test cold-start async race protection
            storageCallback = cb
          }),
          set: jest.fn((patch: Record<string, any>, cb?: () => void) => {
            storageData = { ...storageData, ...patch }
            cb?.()
          }),
        },
        onChanged: { addListener: jest.fn() },
      },
      downloads: {
        onCreated: { addListener: jest.fn() },
        onDeterminingFilename: { addListener: jest.fn() },
        cancel: jest.fn(),
        erase: jest.fn(),
      },
      runtime: {
        onMessage: { addListener: jest.fn() },
        onInstalled: { addListener: jest.fn() },
      },
      tabs: {
        query: jest.fn().mockResolvedValue([]),
        create: jest.fn(() => {
          tabsCreated += 1
        }),
      },
      action: {
        setBadgeText: jest.fn(),
        setBadgeBackgroundColor: jest.fn(),
        setTitle: jest.fn(),
      },
      contextMenus: {
        onClicked: { addListener: jest.fn() },
      },
    }
    ;(global as any).fetch = fetchMock

    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const bg = require('../../browser-extension/background.js')

      // Before chrome.storage.local resolves (cold start), shouldInterceptDownload must fail-closed!
      expect(bg.shouldInterceptDownload('https://tunnel5.dlproxy.uk/download/test.zip')).toBe(false)

      // Complete storage load with enabled: false (persisted across Chrome restart)
      storageCallback?.(storageData)
      expect(bg.shouldInterceptDownload('https://tunnel5.dlproxy.uk/download/test.zip')).toBe(false)
    })

    // Test disconnected / reconnect reconciliation when offline extension disabled state (updatedAt=5000)
    // reconnects to freshly started desktop (updatedAt=0, enabled=true):
    storageData = { enabled: false, updatedAt: 5000 }
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) })
    let bgModule: any
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      bgModule = require('../../browser-extension/background.js')
    })
    storageCallback?.(storageData)

    // sendToZipArcade with Auto Capture OFF must return disabled WITHOUT hitting fetch or protocol fallback!
    const sendRes = await bgModule.sendToZipArcade('https://tunnel5.dlproxy.uk/download/test.zip')
    expect(sendRes).toEqual({ ok: false, method: 'disabled' })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(tabsCreated).toBe(0)

    // Reconnect reconciliation: extension localTs (5000) > desktop remoteTs (0) => pushes disabled state to desktop!
    const synced = await bgModule.reconcileAutoCaptureWithDesktop(true, 0)
    expect(synced.enabled).toBe(false)
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:48124/settings',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"autoCaptureEnabled":false'),
      })
    )

    // Now test reverse sync: desktop turned OFF later (updatedAt=9000), extension catches up on reconnect
    bgModule.__setConfigForTest({ enabled: true, updatedAt: 5000 })
    const desktopWins = await bgModule.reconcileAutoCaptureWithDesktop(false, 9000)
    expect(desktopWins).toEqual({ enabled: false, updatedAt: 9000 })

    delete (global as any).chrome
    delete (global as any).fetch
  })

  test('Manual URL entry and download initiation still work cleanly when Auto Capture is OFF', async () => {
    writeAutoCaptureState(false, Date.now())
    const win = createFakeWindow()
    const monitor = new ClipboardMonitor(() => win, {
      initialEnabled: readAutoCaptureState().enabled,
      readClipboardText: () => 'https://tunnel5.dlproxy.uk/download/copied-link.zip',
    })
    monitors.push(monitor)
    monitor.start(1000)

    // Clipboard stays silent
    monitor.checkClipboard()
    expect(win.webContents.send).not.toHaveBeenCalled()

    // Host a tiny local archive/file server for manual download test
    const filePayload = Buffer.from('Manual download payload while Auto Capture is OFF')
    const srv = http.createServer((req, res) => {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(filePayload.length),
      })
      if (req.method !== 'HEAD') res.end(filePayload)
      else res.end()
    })
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()))
    const srvPort = (srv.address() as any).port
    const manualUrl = `http://127.0.0.1:${srvPort}/manual-game.bin`

    try {
      const updates: any[] = []
      const engine = new DownloadEngine((ch, data) => {
        if (ch === 'download:update') updates.push(data)
      }, jest.fn())

      const job = await engine.addJob(manualUrl, tmpRoot, 'Manual Game Test', {
        workers: 1,
        status: 'Queued',
        payloadBytes: filePayload.length,
        archiveFormat: 'unknown',
      })
      expect(job.id).toBeTruthy()
      expect(job.url).toBe(manualUrl)
      expect(job.destination).toBe(tmpRoot)

      await engine.startJob(job.id)
      const deadline = Date.now() + 3000
      let finished: any
      while (Date.now() < deadline) {
        finished = [...updates].reverse().find((j) => j.id === job.id && j.status === 'Completed')
        if (finished) break
        await new Promise((r) => setTimeout(r, 50))
      }
      expect(finished).toBeDefined()
      expect(finished.status).toBe('Completed')
      expect(fs.readFileSync(path.join(tmpRoot, 'manual-game.bin'))).toEqual(filePayload)
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  })
})
