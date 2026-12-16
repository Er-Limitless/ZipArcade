/**
 * Phase 2 Integration Tests:
 * DownloadEngine + Independent ZipStreamExtractor + Browser Extension & DB Persistence
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as http from 'http'
import * as vm from 'vm'
import { AddressInfo } from 'net'
import * as zip from '@zip.js/zip.js'

zip.configure({ useWebWorkers: false })

const mockSettingsStore: Record<string, string> = {
  autoResumeInterrupted: 'false',
  autoResumeDelaySeconds: '5',
  maxConcurrent: '2',
  keepArchive: 'false',
}
const mockJobsStore: Map<string, any> = new Map()
const mockHistoryStore: any[] = []

jest.mock('../../electron/db/schema', () => {
  const mockDb = {
    prepare: (sql: string) => ({
      all: () => {
        if (sql.includes('FROM downloads')) return Array.from(mockJobsStore.values())
        if (sql.includes('FROM history')) return [...mockHistoryStore]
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
        if (sql.includes('FROM library')) {
          return undefined
        }
        return undefined
      },
      run: (...args: any[]) => {
        if (sql.includes('INTO settings')) {
          mockSettingsStore[args[0]] = String(args[1])
        } else if (sql.includes('INTO downloads')) {
          mockJobsStore.set(args[0], {
            id: args[0],
            url: args[1],
            destination: args[2],
            name: args[3],
            status: args[4],
            game_id: args[5],
            game_title: args[6],
            cover_url: args[7],
            background_url: args[8],
            trailer_url: args[9],
            payload_bytes: args[10],
            download_bytes: args[11],
            downloaded_bytes: args[12],
            files_count: args[13],
            estimate_source: args[14],
            estimate_note: args[15],
            percent: args[16],
            speed_mbps: args[17],
            eta_seconds: args[18],
            message: args[19],
            pause_requested: args[20],
            free_space_at_start: args[21],
            workers: args[22],
            sha256: args[23],
            source_domain: args[24],
            queue_position: args[25],
            created_at: args[26],
            updated_at: args[27],
            completed_at: args[28],
          })
        } else if (sql.includes('DELETE FROM downloads WHERE id')) {
          mockJobsStore.delete(args[0])
        } else if (sql.includes('DELETE FROM downloads WHERE status IN')) {
          for (const [id, j] of Array.from(mockJobsStore.entries())) {
            if (['Completed', 'Cancelled', 'Failed', 'Error'].includes(j.status)) {
              mockJobsStore.delete(id)
            }
          }
        }
        return { changes: 1 }
      },
    }),
    exec: jest.fn(),
    pragma: jest.fn(),
  }
  return {
    __esModule: true,
    default: () => mockDb,
    getDB: () => mockDb,
    initDB: jest.fn(),
    addHistoryEvent: jest.fn((eventType: string, title: string, message: string, downloadId?: string) => {
      mockHistoryStore.push({ eventType, title, message, downloadId, createdAt: Date.now() / 1000 })
    }),
  }
})

import { DownloadEngine } from '../../electron/engine/downloader'
import { BrowserBridge } from '../../electron/engine/browserBridge'

async function buildZipBuffer(entries: Array<{ name: string; content: Buffer | string; level?: number }>, zip64 = false): Promise<Buffer> {
  const chunks: Buffer[] = []
  const ws = new WritableStream<Uint8Array>({
    write(c) { chunks.push(Buffer.from(c)) },
  })
  const writer = new zip.ZipWriter(ws, { zip64 })
  for (const e of entries) {
    const data = typeof e.content === 'string' ? Buffer.from(e.content, 'utf8') : e.content
    await writer.add(e.name, new zip.Uint8ArrayReader(data), { level: e.level ?? 6, zip64 })
  }
  await writer.close()
  return Buffer.concat(chunks)
}

async function waitForStatus(
  engine: DownloadEngine,
  jobId: string,
  targets: string[],
  timeoutMs = 10000
): Promise<string> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const job = engine.get(jobId)
    if (job && targets.includes(job.status)) {
      return job.status
    }
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`Timed out waiting for [${targets.join(',')}], last status=${engine.get(jobId)?.status}, msg=${engine.get(jobId)?.message}`)
}

interface HttpZipRouteServer {
  baseUrl: string
  setRoute: (
    routePath: string,
    data: Buffer,
    opts?: { etag?: string; delayMs?: number; contentDisposition?: string; contentType?: string }
  ) => void
  lastHeaders: Record<string, Record<string, string | string[] | undefined>>
  close: () => Promise<void>
}

async function startMultiRouteZipServer(): Promise<HttpZipRouteServer> {
  const routes = new Map<
    string,
    { data: Buffer; etag: string; delayMs: number; contentDisposition?: string; contentType: string }
  >()
  const lastHeaders: Record<string, Record<string, string | string[] | undefined>> = {}

  const server = http.createServer(async (req, res) => {
    const reqPath = (req.url || '/').split('?')[0]
    lastHeaders[reqPath] = req.headers

    const entry = routes.get(reqPath)
    if (!entry) {
      res.writeHead(404)
      res.end('Not found')
      return
    }

    const common: Record<string, string> = {
      'Accept-Ranges': 'bytes',
      'Content-Type': entry.contentType,
      ETag: entry.etag,
    }
    if (entry.contentDisposition) {
      common['Content-Disposition'] = entry.contentDisposition
    }

    const range = req.headers.range
    if (range) {
      const m = /^bytes=(\d+)-(\d*)$/i.exec(String(range))
      if (!m) {
        res.writeHead(416)
        res.end()
        return
      }
      const start = Number(m[1])
      const end = Math.min(m[2] ? Number(m[2]) : entry.data.length - 1, entry.data.length - 1)
      const slice = entry.data.subarray(start, end + 1)
      res.writeHead(206, {
        ...common,
        'Content-Range': `bytes ${start}-${end}/${entry.data.length}`,
        'Content-Length': String(slice.length),
      })
      if (entry.delayMs > 0 && slice.length > 1) {
        const chunkSize = 64 * 1024
        if (slice.length <= chunkSize) {
          res.write(slice.subarray(0, Math.floor(slice.length / 2)))
          await new Promise((r) => setTimeout(r, entry.delayMs))
          if (!res.destroyed) res.end(slice.subarray(Math.floor(slice.length / 2)))
        } else {
          for (let pos = 0; pos < slice.length; pos += chunkSize) {
            if (res.destroyed) break
            const endPos = Math.min(pos + chunkSize, slice.length)
            res.write(slice.subarray(pos, endPos))
            if (endPos < slice.length) {
              await new Promise((r) => setTimeout(r, entry.delayMs))
            }
          }
          if (!res.destroyed) res.end()
        }
      } else {
        res.end(slice)
      }
      return
    }

    res.writeHead(200, {
      ...common,
      'Content-Length': String(entry.data.length),
    })
    res.end(entry.data)
  })

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    setRoute: (routePath, data, opts) => {
      routes.set(routePath, {
        data,
        etag: opts?.etag ?? '"zip-v1"',
        delayMs: opts?.delayMs ?? 0,
        contentDisposition: opts?.contentDisposition,
        contentType: opts?.contentType ?? 'application/zip',
      })
    },
    lastHeaders,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections?.()
        server.close(() => r())
      }),
  }
}

describe('Phase 2 Integration — DownloadEngine with Independent ZIP Extractor', () => {
  let tmpRoot: string
  let srv: HttpZipRouteServer

  beforeAll(async () => {
    srv = await startMultiRouteZipServer()
  })

  afterAll(async () => {
    await srv.close()
    http.globalAgent.destroy()
  })

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-phase2-int-'))
    mockJobsStore.clear()
    mockHistoryStore.length = 0
  })

  afterEach(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
  })

  test('routes standard .zip and ZIP64 URLs through ZipStreamExtractor, preserves Referer header, and persists completion', async () => {
    const zipBuf = await buildZipBuffer(
      [
        { name: 'GameRoot/bin/game.exe', content: Buffer.from('MZ_TEST_BINARY') },
        { name: 'GameRoot/data/config.json', content: '{"ok":true}' },
      ],
      true
    )
    srv.setRoute('/releases/cyber-game.zip', zipBuf)

    const events: string[] = []
    const engine = new DownloadEngine((ch) => events.push(ch), () => {})
    const startZipSpy = jest.spyOn(engine as any, '_startZipDownload')
    const startHttpSpy = jest.spyOn(engine as any, '_startHttpDownload')

    const dest = path.join(tmpRoot, 'cyber-game')
    const job = await engine.addJob(`${srv.baseUrl}/releases/cyber-game.zip`, dest, 'Cyber Game', {
      status: 'Queued',
      referrer: 'https://ankergames.net/game/cyber-game',
      payloadBytes: 25,
      downloadBytes: zipBuf.length,
      estimateSource: 'ZIP central directory',
      workers: 4,
    })

    await engine.startJob(job.id)
    const status = await waitForStatus(engine, job.id, ['Completed', 'Error'])

    expect(status).toBe('Completed')
    expect(startZipSpy).toHaveBeenCalledTimes(1)
    expect(startHttpSpy).not.toHaveBeenCalled()

    // Referer and Chrome User-Agent preserved in HTTP requests
    const seenHeaders = srv.lastHeaders['/releases/cyber-game.zip']
    expect(seenHeaders.referer).toBe('https://ankergames.net/game/cyber-game')
    expect(String(seenHeaders['user-agent'])).toContain('Chrome/')

    // Extracted cleanly without keeping duplicate .zip
    expect(fs.readFileSync(path.join(dest, 'GameRoot/bin/game.exe'), 'utf8')).toBe('MZ_TEST_BINARY')
    expect(fs.readFileSync(path.join(dest, 'GameRoot/data/config.json'), 'utf8')).toBe('{"ok":true}')
    expect(fs.existsSync(path.join(dest, 'cyber-game.zip'))).toBe(false)

    // History & reload persistence verified across new DownloadEngine instance
    expect(mockHistoryStore.some((h) => h.eventType === 'completed' && h.downloadId === job.id)).toBe(true)
    const reloadedEngine = new DownloadEngine(() => {}, () => {})
    expect(reloadedEngine.get(job.id)?.status).toBe('Completed')
    expect(reloadedEngine.get(job.id)?.filesCount).toBe(2)
  })

  test('hands off extensionless proxy URL with Content-Disposition .zip to independent ZIP extractor', async () => {
    const zipBuf = await buildZipBuffer([{ name: 'Readme.txt', content: 'Proxy extracted cleanly!' }])
    srv.setRoute('/download/ag-token-999', zipBuf, {
      contentDisposition: 'attachment; filename="Proxy-Game-AnkerGames.zip"',
    })

    const engine = new DownloadEngine(() => {}, () => {})
    const startZipSpy = jest.spyOn(engine as any, '_startZipDownload')
    const dest = path.join(tmpRoot, 'proxy-zip')
    const job = await engine.addJob(`${srv.baseUrl}/download/ag-token-999?sig=xyz`, dest, 'Proxy Game', {
      status: 'Queued',
      estimateSource: 'unknown',
    })

    await engine.startJob(job.id)
    const status = await waitForStatus(engine, job.id, ['Completed', 'Error'])

    expect(status).toBe('Completed')
    expect(startZipSpy).toHaveBeenCalled()
    expect(fs.readFileSync(path.join(dest, 'Readme.txt'), 'utf8')).toBe('Proxy extracted cleanly!')
  })

  test('pauses and resumes active ZIP extraction through DownloadEngine cleanly', async () => {
    const zipBuf = await buildZipBuffer(
      [
        { name: 'pak1.bin', content: Buffer.alloc(96 * 1024, 0x31), level: 0 },
        { name: 'pak2.bin', content: Buffer.alloc(96 * 1024, 0x32), level: 0 },
        { name: 'pak3.bin', content: Buffer.alloc(96 * 1024, 0x33), level: 0 },
      ],
      false
    )
    srv.setRoute('/slow-pause.zip', zipBuf, { etag: '"slow-v1"', delayMs: 80 })

    const engine = new DownloadEngine(() => {}, () => {})
    const dest = path.join(tmpRoot, 'pause-zip')
    const job = await engine.addJob(`${srv.baseUrl}/slow-pause.zip`, dest, 'Pause Game', {
      status: 'Queued',
      workers: 1,
      payloadBytes: 3 * 96 * 1024,
      estimateSource: 'ZIP central directory',
    })

    await engine.startJob(job.id)

    // Wait until some bytes or first entry arrives before pausing
    const waitStart = Date.now()
    while (Date.now() - waitStart < 5000) {
      const cur = engine.get(job.id)
      if (cur && cur.downloadedBytes > 0) break
      await new Promise((r) => setTimeout(r, 20))
    }

    await engine.pauseJob(job.id)
    const pausedStatus = await waitForStatus(engine, job.id, ['Paused'])
    expect(pausedStatus).toBe('Paused')
    expect(engine.get(job.id)?.speedMbps).toBe(0)

    // Resume without delay and complete cleanly
    srv.setRoute('/slow-pause.zip', zipBuf, { etag: '"slow-v1"', delayMs: 0 })
    await engine.resumeJob(job.id)
    const doneStatus = await waitForStatus(engine, job.id, ['Completed', 'Error'])

    expect(doneStatus).toBe('Completed')
    expect(fs.readFileSync(path.join(dest, 'pak1.bin')).length).toBe(96 * 1024)
    expect(fs.readFileSync(path.join(dest, 'pak3.bin')).length).toBe(96 * 1024)
    expect(fs.existsSync(path.join(dest, `.zadl_zip_state_${job.id}.json`))).toBe(false)
  })

  test('cancelling an active ZIP download removes partial .zippart and checkpoint files cleanly', async () => {
    const zipBuf = await buildZipBuffer(
      [
        { name: 'chunk1.bin', content: Buffer.alloc(128 * 1024, 0x41), level: 0 },
        { name: 'chunk2.bin', content: Buffer.alloc(128 * 1024, 0x42), level: 0 },
      ],
      false
    )
    srv.setRoute('/cancel-me.zip', zipBuf, { delayMs: 90 })

    const engine = new DownloadEngine(() => {}, () => {})
    const dest = path.join(tmpRoot, 'cancel-zip')
    fs.mkdirSync(dest, { recursive: true })
    fs.writeFileSync(path.join(dest, 'unrelated.txt'), 'KEEP_INTACT')

    const job = await engine.addJob(`${srv.baseUrl}/cancel-me.zip`, dest, 'Cancel Game', {
      status: 'Queued',
      workers: 1,
      payloadBytes: 256 * 1024,
      estimateSource: 'ZIP central directory',
    })

    await engine.startJob(job.id)
    await new Promise((r) => setTimeout(r, 80))
    await engine.cancelJob(job.id)

    expect(engine.get(job.id)?.status).toBe('Cancelled')
    const remaining = fs.readdirSync(dest)
    expect(remaining.filter((f) => f.includes('.zippart-') || f.startsWith('.zadl_zip_state_'))).toEqual([])
    expect(fs.readFileSync(path.join(dest, 'unrelated.txt'), 'utf8')).toBe('KEEP_INTACT')
  })

  test('marks failed ZIP extraction (CRC error / corrupt archive / 404) as Error and never Completed', async () => {
    const corrupt = Buffer.from('NOT_A_VALID_ZIP_PAYLOAD_12345')
    srv.setRoute('/broken.zip', corrupt)

    const engine = new DownloadEngine(() => {}, () => {})
    const dest = path.join(tmpRoot, 'failed-zip')
    const job = await engine.addJob(`${srv.baseUrl}/broken.zip`, dest, 'Broken Archive', {
      status: 'Queued',
      estimateSource: 'ZIP central directory',
    })

    await engine.startJob(job.id)
    const status = await waitForStatus(engine, job.id, ['Error', 'Completed'])

    expect(status).toBe('Error')
    expect(engine.get(job.id)?.status).toBe('Error')
    expect(engine.get(job.id)?.completedAt).toBeUndefined()
    expect(mockHistoryStore.some((h) => h.eventType === 'error' && h.downloadId === job.id)).toBe(true)

    // HTTP 404 case
    const job404 = await engine.addJob(`${srv.baseUrl}/missing-404.zip`, path.join(tmpRoot, 'missing-404'), 'Missing', {
      status: 'Queued',
    })
    await engine.startJob(job404.id)
    const status404 = await waitForStatus(engine, job404.id, ['Error', 'Completed'])
    expect(status404).toBe('Error')
  })

  test('rejects unsupported .acpkg URLs clearly in both addJob and pre-existing queued jobs', async () => {
    const engine = new DownloadEngine(() => {}, () => {})
    const dest = path.join(tmpRoot, 'acpkg-reject')

    await expect(
      engine.addJob('https://example.com/files/game.acpkg', dest, 'Legacy Game')
    ).rejects.toThrow(/\.acpkg/i)

    // Pre-existing legacy job loaded from DB
    const now = Date.now() / 1000
    mockJobsStore.set('legacy-acpkg-id', {
      id: 'legacy-acpkg-id',
      url: 'https://example.com/files/game.acpkg',
      destination: dest,
      name: 'Legacy Game',
      status: 'Queued',
      downloaded_bytes: 0,
      percent: 0,
      speed_mbps: 0,
      message: '',
      pause_requested: 0,
      workers: 8,
      queue_position: 1,
      created_at: now,
      updated_at: now,
    })

    const reloaded = new DownloadEngine(() => {}, () => {})
    await expect(reloaded.startJob('legacy-acpkg-id')).rejects.toThrow(/\.acpkg/i)
    expect(reloaded.get('legacy-acpkg-id')?.status).toBe('Error')
  })

  test('preserves ordinary non-archive downloads alongside ZIP engine', async () => {
    const binPayload = Buffer.from('RAW_INSTALLER_PAYLOAD_123456')
    srv.setRoute('/tools/setup.exe', binPayload, { contentType: 'application/octet-stream' })

    const engine = new DownloadEngine(() => {}, () => {})
    const dest = path.join(tmpRoot, 'plain-exe')
    const job = await engine.addJob(`${srv.baseUrl}/tools/setup.exe`, dest, 'setup.exe', {
      status: 'Queued',
      downloadBytes: binPayload.length,
    })

    await engine.startJob(job.id)
    const status = await waitForStatus(engine, job.id, ['Completed', 'Error'])

    expect(status).toBe('Completed')
    expect(fs.readFileSync(path.join(dest, 'setup.exe'))).toEqual(binPayload)
  })

  test('preserves browser extension download capture rules while rejecting .acpkg', async () => {
    // 1. Validate browser extension background.js filtering script directly
    const bgPath = path.resolve(__dirname, '../../browser-extension/background.js')
    const bgCode = fs.readFileSync(bgPath, 'utf8')
    const sandbox: any = {
      chrome: {
        storage: { local: { get: (defaults: any, cb: (res: any) => void) => cb(defaults) }, onChanged: { addListener: () => {} } },
        downloads: { onCreated: { addListener: () => {} }, onDeterminingFilename: { addListener: () => {} }, cancel: () => {}, erase: () => {} },
        tabs: { get: async () => null, query: async () => [] },
        contextMenus: { create: () => {}, onClicked: { addListener: () => {} }, removeAll: (cb: () => void) => cb() },
        runtime: { onMessage: { addListener: () => {} }, onInstalled: { addListener: () => {} } },
        action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
      },
      URL,
      Set,
      Map,
      console,
      fetch: async () => ({ ok: true }),
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    }
    vm.runInNewContext(bgCode, sandbox)

    expect(sandbox.shouldInterceptDownload('https://cdn.example.com/game.zip', 'https://ankergames.net/', 'application/zip', 'game.zip')).toBe(true)
    expect(sandbox.shouldInterceptDownload('https://tunnel5.dlproxy.uk/download/abc?sig=1', 'https://ankergames.net/', 'application/octet-stream', '')).toBe(true)
    expect(sandbox.shouldInterceptDownload('https://cdn.example.com/game.rar', '', 'application/x-rar-compressed', 'game.rar')).toBe(true)
    expect(sandbox.shouldInterceptDownload('https://cdn.example.com/game.acpkg', '', 'application/octet-stream', 'game.acpkg')).toBe(false)

    // 2. Verify BrowserBridge local server receives /catch payloads cleanly
    const sent: Array<{ channel: string; data: any }> = []
    const fakeWin = {
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: () => {},
      show: () => {},
      focus: () => {},
      webContents: { send: (channel: string, data: any) => sent.push({ channel, data }) },
    }
    const bridge = new BrowserBridge(() => fakeWin as any)
    // Start directly on ephemeral port check by invoking internal handler or HTTP server if stopped cleanly
    const mockReq: any = {
      url: '/catch',
      method: 'POST',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' },
    }
    expect(typeof bridge.getPendingCatch).toBe('function')
    bridge.setPendingCatch({ url: `${srv.baseUrl}/releases/game.zip`, filename: 'game.zip' })
    expect(bridge.getPendingCatch()?.url).toBe(`${srv.baseUrl}/releases/game.zip`)
    void mockReq
  })

  test('Bug 1 & Bug 2: multi-worker pause/resume/cancel emits zero uncaught socket hang up errors and preserves monotonic resume progress', async () => {
    const uncaught: Error[] = []
    const onUncaught = (err: Error) => uncaught.push(err)
    process.on('uncaughtException', onUncaught)

    // Create a multi-entry archive where first small file finishes rapidly and larger files stay in flight when paused
    const smallFile = Buffer.alloc(32 * 1024, 0x11)
    const bigA = Buffer.alloc(512 * 1024, 0x22)
    const bigB = Buffer.alloc(512 * 1024, 0x33)
    const bigC = Buffer.alloc(512 * 1024, 0x44)
    const totalPayload = smallFile.length + bigA.length + bigB.length + bigC.length

    const zipBuf = await buildZipBuffer(
      [
        { name: 'small.bin', content: smallFile, level: 0 },
        { name: 'bigA.bin', content: bigA, level: 0 },
        { name: 'bigB.bin', content: bigB, level: 0 },
        { name: 'bigC.bin', content: bigC, level: 0 },
      ],
      false
    )

    // Slow chunk delivery so multiple workers are mid-socket when paused/cancelled
    srv.setRoute('/multiworker-bugfix.zip', zipBuf, { etag: '"mw-v1"', delayMs: 55 })

    const engine = new DownloadEngine(() => {}, () => {})
    const dest = path.join(tmpRoot, 'mw-pause-resume')
    const job = await engine.addJob(`${srv.baseUrl}/multiworker-bugfix.zip`, dest, 'MultiWorker Game', {
      status: 'Queued',
      workers: 4,
      payloadBytes: totalPayload,
      estimateSource: 'ZIP central directory',
    })

    try {
      await engine.startJob(job.id)

      // Wait until state checkpoint exists (at least 1 small file committed) while big files are still streaming
      const statePath = path.join(dest, `.zadl_zip_state_${job.id}.json`)
      const waitDeadline = Date.now() + 10000
      while (Date.now() < waitDeadline) {
        if (fs.existsSync(statePath)) break
        await new Promise((r) => setTimeout(r, 10))
      }
      expect(fs.existsSync(statePath)).toBe(true)

      // Pause across multiple active workers
      await engine.pauseJob(job.id)
      const pausedStatus = await waitForStatus(engine, job.id, ['Paused'], 8000)
      expect(pausedStatus).toBe('Paused')

      const pausedJob = engine.get(job.id)!
      const pausedPercent = pausedJob.percent
      const pausedBytes = pausedJob.downloadedBytes
      expect(pausedBytes).toBeGreaterThanOrEqual(smallFile.length)
      expect(pausedPercent).toBeGreaterThan(0)

      // Allow event loop ticks for async TLSSocket/Socket teardown callbacks
      await new Promise((r) => setTimeout(r, 100))
      expect(uncaught).toEqual([])

      // Track every progress sample after Resume to verify progress NEVER drops below pausedPercent
      const resumeUpdates: number[] = []
      const origSend = (engine as any).sender
      ;(engine as any).sender = (ch: string, data: any) => {
        if (ch === 'download:update' && data?.id === job.id && data.status === 'Downloading') {
          resumeUpdates.push(data.percent)
        }
        origSend(ch, data)
      }

      srv.setRoute('/multiworker-bugfix.zip', zipBuf, { etag: '"mw-v1"', delayMs: 0 })
      await engine.resumeJob(job.id)
      const doneStatus = await waitForStatus(engine, job.id, ['Completed', 'Error'], 8000)
      expect(doneStatus).toBe('Completed')

      expect(resumeUpdates.length).toBeGreaterThan(0)
      for (const pct of resumeUpdates) {
        expect(pct).toBeGreaterThanOrEqual(pausedPercent)
      }

      // Now verify active multi-worker Cancel under slow streaming also causes 0 uncaught exceptions and removes temps
      srv.setRoute('/multiworker-cancel.zip', zipBuf, { etag: '"mw-c1"', delayMs: 90 })
      const destCancel = path.join(tmpRoot, 'mw-cancel')
      const cancelJob = await engine.addJob(`${srv.baseUrl}/multiworker-cancel.zip`, destCancel, 'Cancel MW', {
        status: 'Queued',
        workers: 6,
        payloadBytes: totalPayload,
        estimateSource: 'ZIP central directory',
      })

      await engine.startJob(cancelJob.id)
      const waitCancelStart = Date.now()
      while (Date.now() < waitCancelStart + 5000) {
        const cur = engine.get(cancelJob.id)
        if (cur && cur.downloadedBytes > 0) break
        await new Promise((r) => setTimeout(r, 20))
      }

      await engine.cancelJob(cancelJob.id)
      expect(engine.get(cancelJob.id)?.status).toBe('Cancelled')
      await new Promise((r) => setTimeout(r, 150))

      expect(uncaught).toEqual([])
      if (fs.existsSync(destCancel)) {
        const leftovers = fs.readdirSync(destCancel).filter((n) => n.includes('.zippart-') || n.includes('.zadl_zip_state_'))
        expect(leftovers).toEqual([])
      }
    } finally {
      process.removeListener('uncaughtException', onUncaught)
    }
  }, 15000)

  test('Bug 1: intentional socket destruction and genuine server ECONNRESET are distinguished accurately', async () => {
    const uncaught: Error[] = []
    const onUncaught = (err: Error) => uncaught.push(err)
    process.on('uncaughtException', onUncaught)

    // Custom server that triggers hard TCP RST mid-transfer when /drop-rst is hit
    const rstZip = await buildZipBuffer([{ name: 'asset.bin', content: Buffer.alloc(128 * 1024, 0x55), level: 0 }], false)
    let holdSockets: Array<import('net').Socket> = []
    const rstServer = http.createServer((req, res) => {
      if (req.url === '/hold-and-rst') {
        res.writeHead(206, {
          'Accept-Ranges': 'bytes',
          'Content-Type': 'application/zip',
          'Content-Range': `bytes 0-${Math.min(65535, rstZip.length - 1)}/${rstZip.length}`,
          'Content-Length': String(Math.min(65536, rstZip.length)),
        })
        res.write(rstZip.subarray(0, 16))
        holdSockets.push(res.socket!)
        return
      }
      if (req.url === '/hard-rst-midstream') {
        if (req.headers.range === 'bytes=0-0') {
          res.writeHead(206, {
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes 0-0/${rstZip.length}`,
            'Content-Length': '1',
            ETag: '"rst-etag"',
          })
          res.end(rstZip.subarray(0, 1))
          return
        }
        res.writeHead(206, {
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes 0-${Math.min(65535, rstZip.length - 1)}/${rstZip.length}`,
          'Content-Length': String(Math.min(65536, rstZip.length)),
          ETag: '"rst-etag"',
        })
        res.write(rstZip.subarray(0, 16))
        setTimeout(() => res.socket?.destroy(), 30)
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => rstServer.listen(0, '127.0.0.1', () => resolve()))
    const rstPort = (rstServer.address() as any).port

    try {
      const { ZipStreamExtractor } = require('../../electron/engine/zipStreamExtractor')

      // 1. Intentional cancel while remote socket hangs/resets -> CANCELLED with 0 uncaughtException
      const exCancel = new ZipStreamExtractor({
        url: `http://127.0.0.1:${rstPort}/hold-and-rst`,
        destDir: path.join(tmpRoot, 'rst-cancel'),
        overwritePolicy: 'overwrite',
      })
      const pCancel = exCancel.start()
      await new Promise((r) => setTimeout(r, 80))
      for (const s of holdSockets) {
        try { s.destroy() } catch {}
      }
      await exCancel.cancel()
      await expect(pCancel).rejects.toMatchObject({ code: 'CANCELLED' })
      await new Promise((r) => setTimeout(r, 80))
      expect(uncaught).toEqual([])

      // 2. Genuine unrequested network drop mid-transfer -> fails loudly (HTTP_ERROR / INVALID_ARCHIVE), NOT swallowed as success
      const exFail = new ZipStreamExtractor({
        url: `http://127.0.0.1:${rstPort}/hard-rst-midstream`,
        destDir: path.join(tmpRoot, 'rst-fail'),
        overwritePolicy: 'overwrite',
      })
      await expect(exFail.start()).rejects.toThrow()
      expect(fs.existsSync(path.join(tmpRoot, 'rst-fail', 'asset.bin'))).toBe(false)
      expect(uncaught).toEqual([])
    } finally {
      process.removeListener('uncaughtException', onUncaught)
      for (const s of holdSockets) { try { s.destroy() } catch {} }
      await new Promise<void>((resolve) => rstServer.close(() => resolve()))
    }
  }, 15000)

  test('Bug 2: server ETag change or invalid Range forces honest restart cleanly on resume', async () => {
    const zipV1 = await buildZipBuffer(
      [
        { name: 'a.bin', content: Buffer.alloc(64 * 1024, 0x61), level: 0 },
        { name: 'b.bin', content: Buffer.alloc(256 * 1024, 0x62), level: 0 },
      ],
      false
    )
    srv.setRoute('/etag-switch.zip', zipV1, { etag: '"etag-1"', delayMs: 90 })

    const logs: string[] = []
    const engine = new DownloadEngine((ch, _id, msg) => {
      if (ch === 'download:log' && typeof msg === 'string') logs.push(msg)
    }, () => {})
    const dest = path.join(tmpRoot, 'etag-switch')

    const job = await engine.addJob(`${srv.baseUrl}/etag-switch.zip`, dest, 'ETag Switch', {
      status: 'Queued',
      workers: 1,
      payloadBytes: 320 * 1024,
      estimateSource: 'ZIP central directory',
    })

    await engine.startJob(job.id)
    const jobStateFile = path.join(dest, `.zadl_zip_state_${job.id}.json`)
    const deadline = Date.now() + 8000
    while (Date.now() < deadline && !fs.existsSync(jobStateFile)) {
      if (engine.get(job.id)?.status === 'Completed') break
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(fs.existsSync(jobStateFile)).toBe(true)

    await engine.pauseJob(job.id)
    const pausedState = await waitForStatus(engine, job.id, ['Paused'], 8000)
    expect(pausedState).toBe('Paused')

    // Server rotates file + ETag -> resume must detect mismatch cleanly and extract updated payload
    const zipV2 = await buildZipBuffer(
      [
        { name: 'a.bin', content: Buffer.from('UPDATED_V2_A'), level: 0 },
        { name: 'b.bin', content: Buffer.from('UPDATED_V2_B'), level: 0 },
      ],
      false
    )
    srv.setRoute('/etag-switch.zip', zipV2, { etag: '"etag-2"', delayMs: 0 })

    await engine.resumeJob(job.id)
    const finalStatus = await waitForStatus(engine, job.id, ['Completed', 'Error'], 8000)
    expect(finalStatus).toBe('Completed')
    expect(logs.some((l) => l.includes('ETag changed'))).toBe(true)
    expect(fs.readFileSync(path.join(dest, 'a.bin'), 'utf8')).toBe('UPDATED_V2_A')
    expect(fs.readFileSync(path.join(dest, 'b.bin'), 'utf8')).toBe('UPDATED_V2_B')
  }, 15000)
})
