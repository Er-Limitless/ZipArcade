import * as crypto from 'crypto'
import * as fs from 'fs'
import * as http from 'http'
import * as os from 'os'
import * as path from 'path'
import * as zlib from 'zlib'
import { AddressInfo } from 'net'

const mockSettingsStore: Record<string, string> = {
  autoResumeInterrupted: 'false',
  autoResumeDelaySeconds: '1',
  maxConcurrent: '2',
  keepArchive: 'false',
}
const mockJobsStore: Map<string, any> = new Map()
let dbSaveCount = 0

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
        if (sql.includes('FROM downloads')) return mockJobsStore.get(args[0])
        return undefined
      },
      run: (...args: any[]) => {
        if (sql.includes('INTO settings')) {
          mockSettingsStore[args[0]] = String(args[1])
        } else if (sql.includes('INTO downloads')) {
          dbSaveCount += 1
          mockJobsStore.set(args[0], {
            id: args[0], url: args[1], destination: args[2], name: args[3], status: args[4],
            game_id: args[5], game_title: args[6], cover_url: args[7], background_url: args[8], trailer_url: args[9],
            payload_bytes: args[10], download_bytes: args[11], downloaded_bytes: args[12], files_count: args[13],
            estimate_source: args[14], estimate_note: args[15], percent: args[16], speed_mbps: args[17],
            eta_seconds: args[18], message: args[19], pause_requested: args[20], free_space_at_start: args[21],
            workers: args[22], sha256: args[23], source_domain: args[24], queue_position: args[25],
            created_at: args[26], updated_at: args[27], completed_at: args[28],
            verified_bytes: args[29] ?? 0, active_bytes: args[30] ?? 0,
          })
        } else if (sql.includes('DELETE FROM downloads WHERE id')) {
          mockJobsStore.delete(args[0])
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
    addHistoryEvent: jest.fn(),
  }
})

import { RollingSpeedTracker, ZipExtractionProgress, ZipStreamExtractor } from '../../electron/engine/zipStreamExtractor'
import { DownloadEngine } from '../../electron/engine/downloader'
import { getJobProgressMetrics } from '../../src/utils/progress'
import type { DownloadJob } from '../../src/store'

let zstdSimplePromise: Promise<any> | null = null
function compressWithZstd(input: Buffer): Promise<Buffer> {
  if (!zstdSimplePromise) {
    const { ZstdCodec } = require('zstd-codec')
    zstdSimplePromise = new Promise((resolve) => {
      ZstdCodec.run((zstd: any) => resolve(new zstd.Simple()))
    })
  }
  return zstdSimplePromise.then((simple) => Buffer.from(simple.compress(input)))
}

function computeCrc32(buf: Buffer): number {
  if (typeof (zlib as any).crc32 === 'function') {
    return (zlib as any).crc32(buf) >>> 0
  }
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]
    for (let b = 0; b < 8; b++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

async function buildZip(entries: Array<{ name: string; content: Buffer; method?: 0 | 8 | 93 }>): Promise<Buffer> {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  let offset = 0

  for (const spec of entries) {
    const fnameBuf = Buffer.from(spec.name, 'utf8')
    const method = spec.method ?? 0
    const compressed =
      method === 93
        ? await compressWithZstd(spec.content)
        : method === 8
          ? zlib.deflateRawSync(spec.content)
          : spec.content
    const crc = computeCrc32(spec.content)
    const versionNeeded = method === 93 ? 63 : 20

    const lfh = Buffer.alloc(30 + fnameBuf.length)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(versionNeeded, 4)
    lfh.writeUInt16LE(0x0800, 6)
    lfh.writeUInt16LE(method, 8)
    lfh.writeUInt16LE(0, 10)
    lfh.writeUInt16LE(0x5421, 12)
    lfh.writeUInt32LE(crc, 14)
    lfh.writeUInt32LE(compressed.length >>> 0, 18)
    lfh.writeUInt32LE(spec.content.length >>> 0, 22)
    lfh.writeUInt16LE(fnameBuf.length, 26)
    lfh.writeUInt16LE(0, 28)
    fnameBuf.copy(lfh, 30)

    localParts.push(lfh, compressed)

    const cdh = Buffer.alloc(46 + fnameBuf.length)
    cdh.writeUInt32LE(0x02014b50, 0)
    cdh.writeUInt16LE(versionNeeded, 4)
    cdh.writeUInt16LE(versionNeeded, 6)
    cdh.writeUInt16LE(0x0800, 8)
    cdh.writeUInt16LE(method, 10)
    cdh.writeUInt16LE(0, 12)
    cdh.writeUInt16LE(0x5421, 14)
    cdh.writeUInt32LE(crc, 16)
    cdh.writeUInt32LE(compressed.length >>> 0, 20)
    cdh.writeUInt32LE(spec.content.length >>> 0, 24)
    cdh.writeUInt16LE(fnameBuf.length, 28)
    cdh.writeUInt16LE(0, 30)
    cdh.writeUInt16LE(0, 32)
    cdh.writeUInt16LE(0, 34)
    cdh.writeUInt16LE(0, 36)
    cdh.writeUInt32LE(0, 38)
    cdh.writeUInt32LE(offset >>> 0, 42)
    fnameBuf.copy(cdh, 46)
    cdParts.push(cdh)

    offset += lfh.length + compressed.length
  }

  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length >>> 0, 12)
  eocd.writeUInt32LE(offset >>> 0, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, cdBuf, eocd])
}

async function createStage4Server() {
  const routes = new Map<string, { buf: Buffer; etag: string; dripBytes?: number; dripDelayMs?: number; holdChunkMs?: number }>()

  const server = http.createServer(async (req, res) => {
    const reqPath = (req.url || '/').split('?')[0]
    const route = routes.get(reqPath)
    if (!route) {
      res.writeHead(404)
      res.end()
      return
    }
    const range = req.headers.range
    if (!range) {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(route.buf.length), ETag: route.etag })
      res.end(route.buf)
      return
    }
    const m = /^bytes=(\d+)-(\d*)$/i.exec(String(range))
    if (!m) {
      res.writeHead(416)
      res.end()
      return
    }
    const start = Number(m[1])
    const end = Math.min(m[2] ? Number(m[2]) : route.buf.length - 1, route.buf.length - 1)
    const slice = route.buf.subarray(start, end + 1)
    const isProbe = start === 0 && end === 0
    res.writeHead(206, {
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${route.buf.length}`,
      'Content-Length': String(slice.length),
      ETag: route.etag,
    })
    if (!isProbe && route.holdChunkMs) {
      await new Promise((r) => setTimeout(r, route.holdChunkMs))
      if (res.destroyed || req.destroyed) return
    }
    if (!isProbe && route.dripBytes && route.dripDelayMs && slice.length > route.dripBytes) {
      for (let off = 0; off < slice.length; off += route.dripBytes) {
        if (res.destroyed || req.destroyed) return
        res.write(slice.subarray(off, Math.min(slice.length, off + route.dripBytes)))
        await new Promise((r) => setTimeout(r, route.dripDelayMs))
      }
      if (!res.destroyed) res.end()
      return
    }
    if (!res.destroyed) res.end(slice)
  })
  server.maxConnections = 200
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    setRoute: (p: string, cfg: { buf: Buffer; etag?: string; dripBytes?: number; dripDelayMs?: number; holdChunkMs?: number }) => {
      routes.set(p, { etag: '"s4-v1"', ...cfg })
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  }
}

async function waitForStatus(engine: DownloadEngine, jobId: string, targets: string[], timeoutMs = 15000): Promise<string> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const j = engine.get(jobId)
    if (j && targets.includes(j.status)) return j.status
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`Timeout waiting for [${targets.join(',')}]; actual=${engine.get(jobId)?.status} msg=${engine.get(jobId)?.message}`)
}

describe('Stage 4 — Separated Verified / Active / Network Progress & UI Metrics', () => {
  let srv: Awaited<ReturnType<typeof createStage4Server>>
  let tmpRoot = ''

  beforeAll(async () => {
    srv = await createStage4Server()
  })

  afterAll(async () => {
    await srv.close()
  })

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'za-stage4-'))
    mockJobsStore.clear()
    dbSaveCount = 0
  })

  afterEach(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
  })

  test('UI helper separates verified solid progress from lighter active overlay without overstating completion percentage', () => {
    const MB = 1024 * 1024
    const job: DownloadJob = {
      id: 'ui-1',
      url: 'https://cdn.example.com/game.zip',
      destination: 'D:\\Games\\Test',
      name: 'game.zip',
      status: 'Downloading',
      payloadBytes: 800 * MB,
      downloadedBytes: 485 * MB,
      verifiedBytes: 420 * MB,
      activeBytes: 65 * MB,
      estimateSource: 'ZIP central directory',
      estimateNote: 'Exact',
      percent: 52.5,
      speedMbps: 12,
      etaSeconds: 30,
      etaReliable: true,
      message: 'Streaming',
      pauseRequested: false,
      workers: 16,
      queuePosition: 1,
      createdAt: 1,
      updatedAt: 2,
    }

    const m = getJobProgressMetrics(job)
    expect(m.verifiedBytes).toBe(420 * MB)
    expect(m.activeBytes).toBe(65 * MB)
    expect(m.totalBytes).toBe(800 * MB)
    expect(m.verifiedPercent).toBeCloseTo(52.5, 2) // MUST NOT be 60.6%!
    expect(m.combinedPercent).toBeCloseTo(60.625, 2)
    expect(m.hasActiveOverlay).toBe(true)
    expect(m.hasSplitTelemetry).toBe(true)

    const doneMetrics = getJobProgressMetrics({ ...job, status: 'Completed', percent: 100, verifiedBytes: 800 * MB, activeBytes: 0 })
    expect(doneMetrics.verifiedPercent).toBe(100)
    expect(doneMetrics.hasActiveOverlay).toBe(false)

    const cancelMetrics = getJobProgressMetrics({ ...job, status: 'Cancelled' })
    expect(cancelMetrics.verifiedBytes).toBe(0)
    expect(cancelMetrics.activeBytes).toBe(0)
    expect(cancelMetrics.verifiedPercent).toBe(0)
  })

  test('RollingSpeedTracker measures network wire speed over rolling window and never inflates from extracted bytes', async () => {
    const tracker = new RollingSpeedTracker(2000, 1500)
    tracker.reset(1000)
    // Early burst of 10 MB in 1s -> 10 MB/s
    tracker.record(5 * 1024 * 1024, 1500)
    tracker.record(10 * 1024 * 1024, 2000)
    expect(tracker.getSpeedBps(2000)).toBeCloseTo(10 * 1024 * 1024, -4)

    // Slow down to 2 MB/s during window [2000..4500]
    tracker.record(12 * 1024 * 1024, 3000)
    tracker.record(14 * 1024 * 1024, 4000)
    tracker.record(15 * 1024 * 1024, 4500)
    const rolling = tracker.getSpeedBps(4500)
    // Must reflect recent ~2-2.5 MB/s window rather than stale 10 MB/s burst!
    expect(rolling).toBeLessThan(4 * 1024 * 1024)
    expect(rolling).toBeGreaterThan(1.5 * 1024 * 1024)

    // Stale/idle connection for > 1500ms decays cleanly to 0
    expect(tracker.getSpeedBps(6500)).toBe(0)

    // Live highly compressible Zstd extraction (256 KiB plain text -> < 2 KiB wire compressed):
    // Verify reported speedBps is bounded by wire bytes/dt, NOT 256 KiB/dt extracted payload!
    const compressible = Buffer.from('A'.repeat(256 * 1024), 'utf8')
    const zstdZip = await buildZip([{ name: 'text.dat', content: compressible, method: 93 }])
    srv.setRoute('/zstd-ratio.zip', { buf: zstdZip, etag: '"zratio"', holdChunkMs: 60 })
    const progressEvents: ZipExtractionProgress[] = []
    await new ZipStreamExtractor({
      url: `${srv.baseUrl}/zstd-ratio.zip`,
      destDir: path.join(tmpRoot, 'zstd-ratio'),
      concurrency: 1,
      overwritePolicy: 'overwrite',
      onProgress: (p) => progressEvents.push(p),
    }).start()

    const maxSpeedBps = Math.max(...progressEvents.map((e) => e.speedBps))
    // Wire transfer was ~2 KiB -> speedBps/0.25 floor is at most ~20 KiB/s, nowhere near 1 MiB/s from 256 KiB extracted!
    expect(maxSpeedBps).toBeLessThan(64 * 1024)
    expect(progressEvents[progressEvents.length - 1].verifiedBytes).toBe(compressible.length)
    expect(progressEvents[progressEvents.length - 1].activeBytes).toBe(0)
  })

  test('tracks monotonic verifiedBytes, resets compressed activeBytes on pause/restart, and reconstructs without double counting', async () => {
    const file1 = crypto.randomBytes(64 * 1024)
    const file2Compressed = crypto.randomBytes(1024 * 1024) // 1 MiB -> multiple 256 KiB reads before completion
    const built = await buildZip([
      { name: '01_small.bin', content: file1, method: 0 },
      { name: '02_comp.zst', content: file2Compressed, method: 93 },
    ])
    const totalPayload = file1.length + file2Compressed.length
    const dest = path.join(tmpRoot, 'comp-restart')

    srv.setRoute('/comp-restart.zip', { buf: built, etag: '"cr-1"', dripBytes: 32 * 1024, dripDelayMs: 65 })

    const engine1 = new DownloadEngine(() => {}, () => {})
    const emittedUpdates: Array<{ verified: number; active: number; pct: number }> = []
    let pauseRequestedByTest = false
    ;(engine1 as any).sender = (ch: string, data: any) => {
      if (ch === 'download:update' && data && typeof data.verifiedBytes === 'number') {
        emittedUpdates.push({ verified: data.verifiedBytes, active: data.activeBytes ?? 0, pct: data.percent })
        if (!pauseRequestedByTest && data.verifiedBytes === file1.length && (data.activeBytes ?? 0) > 0) {
          pauseRequestedByTest = true
          void engine1.pauseJob(job.id)
        }
      }
    }

    const job = await engine1.addJob(`${srv.baseUrl}/comp-restart.zip`, dest, 'Comp Restart', {
      status: 'Queued',
      workers: 1,
      payloadBytes: totalPayload,
      estimateSource: 'ZIP central directory',
    })
    await engine1.startJob(job.id)

    await waitForStatus(engine1, job.id, ['Paused'], 12000)
    // Verify active compressed bytes grew while verified stayed at 64 KiB and percent did NOT jump prematurely
    const midSample = emittedUpdates.find((u) => u.verified >= file1.length && u.active > 0)!
    expect(midSample).toBeDefined()
    expect(midSample.verified).toBe(file1.length)
    expect(midSample.pct).toBeCloseTo((file1.length / totalPayload) * 100, 0)

    const pausedJob = engine1.get(job.id)!
    // Compressed unfinished temp was discarded cleanly -> activeBytes reset to 0, verifiedBytes preserved monotonically!
    expect(pausedJob.verifiedBytes).toBe(file1.length)
    expect(pausedJob.activeBytes).toBe(0)
    expect(pausedJob.percent).toBeCloseTo((file1.length / totalPayload) * 100, 0)
    expect(pausedJob.speedMbps).toBe(0)
    expect(pausedJob.etaSeconds).toBeUndefined()

    // Simulate app restart with stale zero DB fields -> _loadFromDB must reconstruct accurately from checkpoint!
    const storedRow = mockJobsStore.get(job.id)
    storedRow.verified_bytes = 0
    storedRow.active_bytes = 999999
    storedRow.percent = 0
    const engineRestarted = new DownloadEngine(() => {}, () => {})
    const reloaded = engineRestarted.get(job.id)!
    expect(reloaded.verifiedBytes).toBe(file1.length)
    expect(reloaded.activeBytes).toBe(0)
    expect(reloaded.percent).toBeCloseTo((file1.length / totalPayload) * 100, 0)

    // Resume to completion & confirm NO double counting of file1!
    srv.setRoute('/comp-restart.zip', { buf: built, etag: '"cr-1"' })
    await engineRestarted.resumeJob(job.id)
    const doneStatus = await waitForStatus(engineRestarted, job.id, ['Completed', 'Error'], 10000)
    expect(doneStatus).toBe('Completed')

    const doneJob = engineRestarted.get(job.id)!
    expect(doneJob.verifiedBytes).toBe(totalPayload)
    expect(doneJob.activeBytes).toBe(0)
    expect(doneJob.percent).toBe(100)
    expect(doneJob.speedMbps).toBe(0)
  }, 20000)

  test('preserves Stage 2 Store partial activeBytes cleanly without inflating verifiedPercent and resets all state on Cancel', async () => {
    const doneEntry = crypto.randomBytes(64 * 1024)
    const bigStore = crypto.randomBytes(512 * 1024)
    const built = await buildZip([
      { name: 'done.bin', content: doneEntry, method: 0 },
      { name: 'store_big.pak', content: bigStore, method: 0 },
    ])
    const totalPayload = doneEntry.length + bigStore.length
    const dest = path.join(tmpRoot, 'store-s4')

    srv.setRoute('/store-s4.zip', { buf: built, etag: '"ss4"', dripBytes: 32 * 1024, dripDelayMs: 45 })
    const engine = new DownloadEngine(() => {}, () => {})
    const job = await engine.addJob(`${srv.baseUrl}/store-s4.zip`, dest, 'Store S4', {
      status: 'Queued',
      workers: 1,
      payloadBytes: totalPayload,
      estimateSource: 'ZIP central directory',
    })

    await engine.startJob(job.id)
    const waitDeadline = Date.now() + 8000
    while (Date.now() < waitDeadline) {
      const cur = engine.get(job.id)
      if (cur && (cur.verifiedBytes ?? 0) >= doneEntry.length && (cur.activeBytes ?? 0) >= 64 * 1024) break
      await new Promise((r) => setTimeout(r, 15))
    }

    await engine.pauseJob(job.id)
    await waitForStatus(engine, job.id, ['Paused'])

    const paused = engine.get(job.id)!
    expect(paused.verifiedBytes).toBe(doneEntry.length)
    expect(paused.activeBytes).toBeGreaterThan(0)
    expect(paused.activeBytes!).toBeLessThan(bigStore.length)
    // Percent must reflect strictly Verified (doneEntry / totalPayload ~ 11.1%), NOT verified + partial Store active!
    expect(paused.percent).toBeLessThan(20)
    expect(paused.percent).toBeCloseTo((doneEntry.length / totalPayload) * 100, 0)

    // Resume on fast route & verify final verifiedBytes == totalPayload and activeBytes == 0
    srv.setRoute('/store-s4.zip', { buf: built, etag: '"ss4"' })
    await engine.resumeJob(job.id)
    expect(await waitForStatus(engine, job.id, ['Completed', 'Error'], 10000)).toBe('Completed')
    const done = engine.get(job.id)!
    expect(done.verifiedBytes).toBe(totalPayload)
    expect(done.activeBytes).toBe(0)
    expect(done.percent).toBe(100)

    // Also test Cancel clears verifiedBytes, activeBytes, downloadedBytes, percent and deletes temp/checkpoint files
    const cancelDest = path.join(tmpRoot, 'cancel-s4')
    srv.setRoute('/cancel-s4.zip', { buf: built, etag: '"cs4"', dripBytes: 16 * 1024, dripDelayMs: 60 })
    const cancelJob = await engine.addJob(`${srv.baseUrl}/cancel-s4.zip`, cancelDest, 'Cancel S4', {
      status: 'Queued',
      workers: 1,
      payloadBytes: totalPayload,
      estimateSource: 'ZIP central directory',
    })
    await engine.startJob(cancelJob.id)
    const cWait = Date.now() + 5000
    while (Date.now() < cWait && (engine.get(cancelJob.id)?.downloadedBytes ?? 0) === 0) {
      await new Promise((r) => setTimeout(r, 15))
    }
    await engine.cancelJob(cancelJob.id)
    const cancelled = engine.get(cancelJob.id)!
    expect(cancelled.status).toBe('Cancelled')
    expect(cancelled.verifiedBytes).toBe(0)
    expect(cancelled.activeBytes).toBe(0)
    expect(cancelled.downloadedBytes).toBe(0)
    expect(cancelled.percent).toBe(0)
    if (fs.existsSync(cancelDest)) {
      const temps = fs.readdirSync(cancelDest).filter((n) => n.includes('.zippart-') || n.includes('.zadl_zip_state_'))
      expect(temps).toEqual([])
    }
  }, 20000)

  test('maintains progress consistency and throttles SQLite writes cleanly under 24x and 32x workers', async () => {
    const bigStore = crypto.randomBytes(2048 * 1024) // 2 MiB -> 32 chunks @ 64 KiB
    const built = await buildZip([{ name: 'highworker.bin', content: bigStore, method: 0 }])

    for (const w of [24, 32]) {
      dbSaveCount = 0
      srv.setRoute(`/hw-${w}.zip`, { buf: built, etag: `"hw-${w}"`, holdChunkMs: 35 })
      const dest = path.join(tmpRoot, `hw-${w}`)
      const engine = new DownloadEngine(() => {}, () => {})
      const verifiedSeq: number[] = []
      ;(engine as any).sender = (ch: string, data: any) => {
        if (ch === 'download:update' && data && typeof data.verifiedBytes === 'number') {
          verifiedSeq.push(data.verifiedBytes)
        }
      }

      const job = await engine.addJob(`${srv.baseUrl}/hw-${w}.zip`, dest, `HW ${w}x`, {
        status: 'Queued',
        workers: w,
        payloadBytes: bigStore.length,
        estimateSource: 'ZIP central directory',
      })
      await engine.startJob(job.id)
      const finalSt = await waitForStatus(engine, job.id, ['Completed', 'Error'], 15000)
      expect(finalSt).toBe('Completed')

      const done = engine.get(job.id)!
      expect(done.verifiedBytes).toBe(bigStore.length)
      expect(done.activeBytes).toBe(0)
      expect(done.percent).toBe(100)

      // Monotonic verifiedBytes sequence
      for (let i = 1; i < verifiedSeq.length; i++) {
        expect(verifiedSeq[i]).toBeGreaterThanOrEqual(verifiedSeq[i - 1])
      }
      // DB saves must remain tightly bounded cleanly rather than writing on every sub-chunk
      expect(dbSaveCount).toBeLessThan(20)
    }
  }, 25000)
})
