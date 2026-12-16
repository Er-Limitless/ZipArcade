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
          mockJobsStore.set(args[0], {
            id: args[0], url: args[1], destination: args[2], name: args[3], status: args[4],
            game_id: args[5], game_title: args[6], cover_url: args[7], background_url: args[8], trailer_url: args[9],
            payload_bytes: args[10], download_bytes: args[11], downloaded_bytes: args[12], files_count: args[13],
            estimate_source: args[14], estimate_note: args[15], percent: args[16], speed_mbps: args[17],
            eta_seconds: args[18], message: args[19], pause_requested: args[20], free_space_at_start: args[21],
            workers: args[22], sha256: args[23], source_domain: args[24], queue_position: args[25],
            created_at: args[26], updated_at: args[27], completed_at: args[28],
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

import { ZipConcurrencySample, ZipStreamExtractor } from '../../electron/engine/zipStreamExtractor'
import { DownloadEngine } from '../../electron/engine/downloader'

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

interface CustomArchiveEntrySpec {
  name: string
  content: Buffer
  method?: 0 | 8 | 93
  crc32Override?: number
}

interface BuiltZipArchive {
  buffer: Buffer
  spans: Array<{ name: string; dataOffset: number; dataEnd: number; size: number }>
}

async function buildCustomZip(entries: CustomArchiveEntrySpec[]): Promise<BuiltZipArchive> {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  const spans: BuiltZipArchive['spans'] = []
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
    const crc = spec.crc32Override !== undefined ? (spec.crc32Override >>> 0) : computeCrc32(spec.content)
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

    const dataOffset = offset + lfh.length
    const dataEnd = dataOffset + compressed.length - 1
    spans.push({ name: spec.name, dataOffset, dataEnd, size: compressed.length })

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

  return { buffer: Buffer.concat([...localParts, cdBuf, eocd]), spans }
}

function measureDirDiskBytes(rootDir: string): { totalBytes: number; fileCount: number; fileNames: string[] } {
  let totalBytes = 0
  let fileCount = 0
  const fileNames: string[] = []
  if (!fs.existsSync(rootDir)) return { totalBytes: 0, fileCount: 0, fileNames }
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.isFile()) {
        const st = fs.statSync(full)
        totalBytes += st.size
        fileCount += 1
        fileNames.push(path.relative(rootDir, full).replace(/\\/g, '/'))
      }
    }
  }
  walk(rootDir)
  return { totalBytes, fileCount, fileNames }
}

interface RouteConfig {
  buf: Buffer
  etag: string
  holdChunkMs?: number
  reverseOutOfOrderDelay?: boolean
  dripBytes?: number
  dripDelayMs?: number
  return200AfterProbe?: boolean
  badContentRangeAfterProbe?: boolean
  badContentRangeOnOffset?: number
  switchEtagAfterRequests?: { count: number; newEtag: string }
  dropOnceOnNthChunk?: number
}

interface RequestLog {
  session: number
  method: string
  path: string
  start: number | null
  end: number | null
  status: number
}

function expectBuffersEqual(actual: Buffer, expected: Buffer): void {
  expect(actual.length).toBe(expected.length)
  expect(Buffer.compare(actual, expected)).toBe(0)
}

async function createParallelTestServer() {
  const routes = new Map<string, RouteConfig>()
  const requests: RequestLog[] = []
  let activeRangeSockets = 0
  let peakRangeSockets = 0
  let currentSession = 1
  let totalRangeRequestsThisRoute = 0
  let droppedOnce = false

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
      requests.push({ session: currentSession, method: req.method || 'GET', path: reqPath, start: null, end: null, status: 200 })
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': String(route.buf.length),
        ETag: route.etag,
      })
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
    if (start >= route.buf.length || end < start) {
      res.writeHead(416, { 'Content-Range': `bytes */${route.buf.length}` })
      res.end()
      return
    }

    const isProbeByteZero = start === 0 && end === 0
    if (!isProbeByteZero) {
      totalRangeRequestsThisRoute += 1
    }

    // Optional HTTP 200 rejection after initial probe
    if (!isProbeByteZero && start > 0 && route.return200AfterProbe) {
      requests.push({ session: currentSession, method: 'GET', path: reqPath, start, end, status: 200 })
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': String(route.buf.length),
        ETag: route.etag,
      })
      res.end(route.buf)
      return
    }

    // Optional malformed Content-Range after probe (or on specific offset)
    const shouldBadCR =
      (!isProbeByteZero && start > 0 && route.badContentRangeAfterProbe) ||
      (route.badContentRangeOnOffset !== undefined && start === route.badContentRangeOnOffset)
    if (shouldBadCR) {
      requests.push({ session: currentSession, method: 'GET', path: reqPath, start, end, status: 206 })
      res.writeHead(206, {
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes 0-${end}/${route.buf.length + 1234}`,
        'Content-Length': String(end - start + 1),
        ETag: route.etag,
      })
      res.end(route.buf.subarray(start, end + 1))
      return
    }

    const activeEtag =
      route.switchEtagAfterRequests && totalRangeRequestsThisRoute >= route.switchEtagAfterRequests.count
        ? route.switchEtagAfterRequests.newEtag
        : route.etag

    const slice = route.buf.subarray(start, end + 1)
    requests.push({ session: currentSession, method: 'GET', path: reqPath, start, end, status: 206 })

    const trackSocket = !isProbeByteZero && end - start + 1 >= 1024
    let closed = false
    const dec = () => {
      if (closed || !trackSocket) return
      closed = true
      activeRangeSockets = Math.max(0, activeRangeSockets - 1)
    }
    if (trackSocket) {
      activeRangeSockets += 1
      if (activeRangeSockets > peakRangeSockets) {
        peakRangeSockets = activeRangeSockets
      }
      res.on('close', dec)
      res.on('finish', dec)
    }

    res.writeHead(206, {
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${route.buf.length}`,
      'Content-Length': String(slice.length),
      ETag: activeEtag,
    })

    if (!isProbeByteZero && route.dropOnceOnNthChunk && totalRangeRequestsThisRoute === route.dropOnceOnNthChunk && !droppedOnce) {
      droppedOnce = true
      res.write(slice.subarray(0, Math.max(1, Math.floor(slice.length / 4))))
      setTimeout(() => {
        try { res.socket?.destroy() } catch {}
      }, 20)
      return
    }

    if (!isProbeByteZero && route.holdChunkMs && route.holdChunkMs > 0) {
      // Optionally make earlier byte ranges slower than later byte ranges to force out-of-order completion!
      const delay = route.reverseOutOfOrderDelay
        ? Math.max(20, route.holdChunkMs - Math.floor((start / route.buf.length) * (route.holdChunkMs - 20)))
        : route.holdChunkMs
      await new Promise((r) => setTimeout(r, delay))
      if (res.destroyed || req.destroyed) {
        dec()
        return
      }
    }

    if (!isProbeByteZero && route.dripDelayMs && route.dripBytes && slice.length > route.dripBytes) {
      for (let off = 0; off < slice.length; off += route.dripBytes) {
        if (res.destroyed || req.destroyed) {
          dec()
          return
        }
        res.write(slice.subarray(off, Math.min(slice.length, off + route.dripBytes)))
        await new Promise((r) => setTimeout(r, route.dripDelayMs))
      }
      if (!res.destroyed) res.end()
      dec()
      return
    }

    if (!res.destroyed) res.end(slice)
    dec()
  })

  // Keep high backlog for 32x simultaneous localhost HTTP connections
  server.maxConnections = 200

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    setRoute: (p: string, cfg: RouteConfig) => {
      totalRangeRequestsThisRoute = 0
      droppedOnce = false
      routes.set(p, cfg)
    },
    resetMetrics: () => {
      requests.length = 0
      activeRangeSockets = 0
      peakRangeSockets = 0
      totalRangeRequestsThisRoute = 0
      droppedOnce = false
    },
    startNewSession: () => {
      currentSession += 1
      return currentSession
    },
    getPeakSockets: () => peakRangeSockets,
    getActiveSockets: () => activeRangeSockets,
    getRequests: () => [...requests],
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
  throw new Error(`Timeout waiting for job ${jobId} in [${targets.join(', ')}]; actual=${engine.get(jobId)?.status} msg=${engine.get(jobId)?.message}`)
}

describe('Stage 3 — Intra-entry Parallel HTTP Range Fetching (Bounded RAM & ~1.0x Disk)', () => {
  let srv: Awaited<ReturnType<typeof createParallelTestServer>>
  let tmpRoot = ''

  beforeAll(async () => {
    srv = await createParallelTestServer()
  })

  afterAll(async () => {
    await srv.close()
  })

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'za-stage3-'))
    mockJobsStore.clear()
    srv.resetMetrics()
  })

  afterEach(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
  })

  test('downloads single large Store entry with parallel out-of-order HTTP Ranges, exact byte assembly, CRC32 check, and ~1.0x peak disk', async () => {
    const bigStore = crypto.randomBytes(1024 * 1024) // 1 MiB
    const built = await buildCustomZip([{ name: 'Game/big_assets.pak', content: bigStore, method: 0 }])
    const dest = path.join(tmpRoot, 'single-store-parallel')

    srv.setRoute('/single-store.zip', {
      buf: built.buffer,
      etag: '"s3-single-1"',
      holdChunkMs: 120,
      reverseOutOfOrderDelay: true, // Later ranges complete BEFORE earlier ranges to stress ordered assembly
    })

    let peakDisk = 0
    const samples: ZipConcurrencySample[] = []

    const extractor = new ZipStreamExtractor({
      url: `${srv.baseUrl}/single-store.zip`,
      destDir: dest,
      concurrency: 8,
      overwritePolicy: 'overwrite',
      parallelRange: {
        minEntryBytes: 128 * 1024,
        chunkBytes: 64 * 1024, // 16 chunks
        maxEntryBufferBytes: 1024 * 1024,
      },
      onConcurrencySample: (s) => samples.push(s),
      onProgress: () => {
        const m = measureDirDiskBytes(dest)
        if (m.totalBytes > peakDisk) peakDisk = m.totalBytes
      },
    })

    const res = await extractor.start()
    expect(res.mode).toBe('range')
    expect(res.totalEntries).toBe(1)

    const diskAfter = measureDirDiskBytes(dest)
    if (diskAfter.totalBytes > peakDisk) peakDisk = diskAfter.totalBytes

    // Verify true parallel HTTP Range concurrency on ONE single entry!
    expect(srv.getPeakSockets()).toBeGreaterThanOrEqual(4)
    expect(srv.getPeakSockets()).toBeLessThanOrEqual(8)
    expect(Math.max(...samples.map((s) => s.peakActiveRequests))).toBeLessThanOrEqual(8)

    // Verify bit-identical ordered assembly (not scrambled by out-of-order arrivals)
    const outFile = path.join(dest, 'Game/big_assets.pak')
    expectBuffersEqual(fs.readFileSync(outFile), bigStore)

    // Strict ~1.0x disk objective: no full archive saved, peak disk <= payload + small header/temp delta
    expect(diskAfter.fileNames).toEqual(['Game/big_assets.pak'])
    expect(peakDisk).toBeLessThanOrEqual(bigStore.length + 16 * 1024)

    // Small entry (< minEntryBytes) must NOT be split into parallel intra-entry chunks
    srv.resetMetrics()
    const tinyBuf = crypto.randomBytes(16 * 1024)
    const tinyBuilt = await buildCustomZip([{ name: 'tiny.bin', content: tinyBuf, method: 0 }])
    srv.setRoute('/tiny-store.zip', { buf: tinyBuilt.buffer, etag: '"tiny-1"' })
    const tinyDest = path.join(tmpRoot, 'tiny-store')
    await new ZipStreamExtractor({
      url: `${srv.baseUrl}/tiny-store.zip`,
      destDir: tinyDest,
      concurrency: 8,
      overwritePolicy: 'overwrite',
      parallelRange: { minEntryBytes: 256 * 1024, chunkBytes: 64 * 1024 },
      resumeStateFile: path.join(tinyDest, '.state.json'),
    }).start()
    const tinyRangeReqs = srv.getRequests().filter((r) => r.start !== null && r.end !== 0 && (r.end! - r.start! + 1) >= 1024)
    expect(tinyRangeReqs.length).toBeLessThanOrEqual(2) // Only single entry Range fetch (+ possible directory page)
    expectBuffersEqual(fs.readFileSync(path.join(tinyDest, 'tiny.bin')), tinyBuf)
  }, 20000)

  test('supports all worker settings (4x, 8x, 16x, 24x, 32x) without silent 16x clamping, including via DownloadEngine', async () => {
    const bigStore = crypto.randomBytes(2048 * 1024) // 2 MiB -> 32 chunks @ 64 KiB
    const built = await buildCustomZip([{ name: 'massive.bin', content: bigStore, method: 0 }])

    for (const w of [4, 8, 16, 24, 32]) {
      srv.resetMetrics()
      srv.setRoute(`/worker-${w}.zip`, {
        buf: built.buffer,
        etag: `"w-${w}"`,
        holdChunkMs: 120,
      })

      const dest = path.join(tmpRoot, `w-${w}`)
      const samples: ZipConcurrencySample[] = []
      const res = await new ZipStreamExtractor({
        url: `${srv.baseUrl}/worker-${w}.zip`,
        destDir: dest,
        concurrency: w,
        overwritePolicy: 'overwrite',
        parallelRange: {
          minEntryBytes: 256 * 1024,
          chunkBytes: 64 * 1024, // 32 chunks
          maxEntryBufferBytes: 4 * 1024 * 1024,
          maxGlobalBufferBytes: 8 * 1024 * 1024,
        },
        onConcurrencySample: (s) => samples.push(s),
      }).start()

      expect(res.mode).toBe('range')
      expectBuffersEqual(fs.readFileSync(path.join(dest, 'massive.bin')), bigStore)
      const peak = srv.getPeakSockets()
      expect(peak).toBeLessThanOrEqual(w)
      if (w >= 24) {
        // Must NOT silently clamp 24x or 32x down to 16x!
        expect(peak).toBeGreaterThan(16)
      }
      expect(peak).toBeGreaterThanOrEqual(Math.min(w, 20))
    }

    // Verify DownloadEngine passes 24x/32x workers through without clamping to 16x
    srv.resetMetrics()
    srv.setRoute('/engine-32x.zip', { buf: built.buffer, etag: '"eng-32"', holdChunkMs: 60 })
    const engDest = path.join(tmpRoot, 'eng-32x')
    const engine = new DownloadEngine(() => {}, () => {})
    const job = await engine.addJob(`${srv.baseUrl}/engine-32x.zip`, engDest, 'Game 32x', {
      status: 'Queued',
      workers: 32,
      payloadBytes: bigStore.length,
      estimateSource: 'ZIP central directory',
    })
    expect(job.workers).toBe(32)
    await engine.startJob(job.id)
    const status = await waitForStatus(engine, job.id, ['Completed', 'Error'], 15000)
    expect(status).toBe('Completed')
    expectBuffersEqual(fs.readFileSync(path.join(engDest, 'massive.bin')), bigStore)
  }, 30000)

  test('enforces global worker semaphore across competing large entries (mixed Store + Deflate + Zstd 93)', async () => {
    const fileA = crypto.randomBytes(512 * 1024)
    const fileB = Buffer.concat(Array.from({ length: 128 }, () => Buffer.from('COMPRESSED_ZSTD_PATTERN_0123456789ABCDEF')))
    const fileC = Buffer.concat(Array.from({ length: 128 }, () => Buffer.from('DEFLATE_GAME_ASSET_BLOCK_XYZ_0123456789')))
    const built = await buildCustomZip([
      { name: 'partA.pak', content: fileA, method: 0 },
      { name: 'partB.zst.bin', content: fileB, method: 93 },
      { name: 'partC.deflate.bin', content: fileC, method: 8 },
    ])

    const dest = path.join(tmpRoot, 'competing-entries')
    srv.setRoute('/competing.zip', {
      buf: built.buffer,
      etag: '"comp-8"',
      holdChunkMs: 70,
    })

    let maxReportedActive = 0
    const res = await new ZipStreamExtractor({
      url: `${srv.baseUrl}/competing.zip`,
      destDir: dest,
      concurrency: 8,
      overwritePolicy: 'overwrite',
      parallelRange: {
        minEntryBytes: 8 * 1024, // Force all 3 entries into parallel Range fetching simultaneously
        chunkBytes: 16 * 1024,
        maxEntryBufferBytes: 256 * 1024,
        maxGlobalBufferBytes: 512 * 1024,
      },
      onConcurrencySample: (s) => {
        if (s.activeRequests > maxReportedActive) maxReportedActive = s.activeRequests
      },
    }).start()

    expect(res.mode).toBe('range')
    expect(res.totalEntries).toBe(3)
    expect(srv.getPeakSockets()).toBeLessThanOrEqual(8)
    expect(srv.getPeakSockets()).toBeGreaterThan(3)
    expect(maxReportedActive).toBeLessThanOrEqual(8)

    expectBuffersEqual(fs.readFileSync(path.join(dest, 'partA.pak')), fileA)
    expectBuffersEqual(fs.readFileSync(path.join(dest, 'partB.zst.bin')), fileB)
    expectBuffersEqual(fs.readFileSync(path.join(dest, 'partC.deflate.bin')), fileC)
  }, 20000)

  test('enforces bounded RAM buffering under out-of-order delivery and rejects CRC32 failure cleanly', async () => {
    const bigStore = crypto.randomBytes(1024 * 1024) // 1 MiB = 16 chunks @ 64 KiB
    const built = await buildCustomZip([{ name: 'bounded.pak', content: bigStore, method: 0 }])
    const dest = path.join(tmpRoot, 'bounded-ram')

    srv.setRoute('/bounded-ram.zip', {
      buf: built.buffer,
      etag: '"ram-1"',
      holdChunkMs: 90,
      reverseOutOfOrderDelay: true, // Head chunk arrives slowest while lookahead chunks finish fast
    })

    let peakBuffered = 0
    await new ZipStreamExtractor({
      url: `${srv.baseUrl}/bounded-ram.zip`,
      destDir: dest,
      concurrency: 16,
      overwritePolicy: 'overwrite',
      parallelRange: {
        minEntryBytes: 128 * 1024,
        chunkBytes: 64 * 1024,
        maxEntryBufferBytes: 256 * 1024, // Strictly cap buffer at 4 chunks = 256 KiB!
        maxGlobalBufferBytes: 256 * 1024,
      },
      onConcurrencySample: (s) => {
        if (s.peakBufferedBytes > peakBuffered) peakBuffered = s.peakBufferedBytes
      },
    }).start()

    // Window sliding + SharedBufferBudget strictly cap RAM <= 256 KiB even on a 1 MiB file @ 16x concurrency!
    expect(peakBuffered).toBeGreaterThan(0)
    expect(peakBuffered).toBeLessThanOrEqual(256 * 1024)
    expectBuffersEqual(fs.readFileSync(path.join(dest, 'bounded.pak')), bigStore)

    // Corrupted remote CRC32 must fail cleanly with CRC_MISMATCH and leave zero temp/output files
    const badBuilt = await buildCustomZip([
      { name: 'badcrc.pak', content: bigStore, method: 0, crc32Override: computeCrc32(bigStore) ^ 0xabcdef01 },
    ])
    const badDest = path.join(tmpRoot, 'bad-crc')
    srv.setRoute('/bad-crc-s3.zip', { buf: badBuilt.buffer, etag: '"badcrc"' })
    await expect(
      new ZipStreamExtractor({
        url: `${srv.baseUrl}/bad-crc-s3.zip`,
        destDir: badDest,
        concurrency: 8,
        overwritePolicy: 'overwrite',
        parallelRange: { minEntryBytes: 128 * 1024, chunkBytes: 64 * 1024 },
      }).start()
    ).rejects.toMatchObject({ code: 'CRC_MISMATCH' })
    expect(measureDirDiskBytes(badDest).fileNames).toEqual([])
  }, 20000)

  test('integrates Store parallel pause/resume & cancellation without offset corruption and preserves compressed restart semantics', async () => {
    const uncaught: Error[] = []
    const onUncaught = (err: Error) => uncaught.push(err)
    process.on('uncaughtException', onUncaught)

    try {
      const doneSmall = crypto.randomBytes(32 * 1024)
      const bigStore = crypto.randomBytes(1024 * 1024)
      const bigZstd = crypto.randomBytes(160 * 1024) // High entropy -> compressed > 128 KiB so Zstd also uses parallel Range!
      const built = await buildCustomZip([
        { name: 'done_first.bin', content: doneSmall, method: 0 },
        { name: 'parallel_store.pak', content: bigStore, method: 0 },
        { name: 'parallel_zstd.dat', content: bigZstd, method: 93 },
      ])

      const dest = path.join(tmpRoot, 'pause-resume-s3')
      const stateFile = path.join(dest, '.zadl_zip_state_s3.json')

      srv.setRoute('/pause-s3.zip', {
        buf: built.buffer,
        etag: '"p-s3"',
        holdChunkMs: 110,
        reverseOutOfOrderDelay: true, // Out-of-order chunks finish before chunk 0/1 -> pause MUST NOT append them out of order!
      })

      let maxFlushedBytes = 0
      const ex1 = new ZipStreamExtractor({
        url: `${srv.baseUrl}/pause-s3.zip`,
        destDir: dest,
        concurrency: 8,
        overwritePolicy: 'overwrite',
        resumeStateFile: stateFile,
        parallelRange: { minEntryBytes: 128 * 1024, chunkBytes: 64 * 1024, maxEntryBufferBytes: 512 * 1024 },
        onProgress: (p) => {
          if (p.extractedBytes > maxFlushedBytes) maxFlushedBytes = p.extractedBytes
        },
      })

      const pEx1 = ex1.start()
      const waitPauseDeadline = Date.now() + 8000
      while (Date.now() < waitPauseDeadline) {
        if (fs.existsSync(path.join(dest, 'done_first.bin')) && fs.existsSync(stateFile) && maxFlushedBytes >= doneSmall.length + 128 * 1024) {
          break
        }
        await new Promise((r) => setTimeout(r, 15))
      }
      await ex1.pause()

      await expect(pEx1).rejects.toMatchObject({ code: 'PAUSED' })
      expect(uncaught).toEqual([])
      expect(maxFlushedBytes).toBeGreaterThanOrEqual(doneSmall.length + 128 * 1024)
      expect(fs.existsSync(path.join(dest, 'done_first.bin'))).toBe(true)
      const doneMtime = fs.statSync(path.join(dest, 'done_first.bin')).mtimeMs

      const savedState = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      expect(savedState.completedEntries.some((c: any) => c.filename === 'done_first.bin')).toBe(true)
      const partialEntry = savedState.partialStoreEntries?.find((p: any) => p.filename === 'parallel_store.pak')
      expect(partialEntry).toBeDefined()
      const savedOffset = partialEntry.bytesWritten
      expect(savedOffset).toBeGreaterThan(0)
      expect(savedOffset).toBeLessThan(bigStore.length)

      // Resume in parallel again -> must resume parallel_store from exact offset & restart/complete parallel_zstd cleanly
      srv.resetMetrics()
      srv.setRoute('/pause-s3.zip', { buf: built.buffer, etag: '"p-s3"', holdChunkMs: 25 })
      const ex2 = new ZipStreamExtractor({
        url: `${srv.baseUrl}/pause-s3.zip`,
        destDir: dest,
        concurrency: 8,
        overwritePolicy: 'overwrite',
        resumeStateFile: stateFile,
        parallelRange: { minEntryBytes: 128 * 1024, chunkBytes: 64 * 1024 },
      })

      const finalRes = await ex2.start()
      expect(finalRes.mode).toBe('range')
      expect(fs.statSync(path.join(dest, 'done_first.bin')).mtimeMs).toBe(doneMtime) // Completed file untouched!
      expectBuffersEqual(fs.readFileSync(path.join(dest, 'parallel_store.pak')), bigStore)
      expectBuffersEqual(fs.readFileSync(path.join(dest, 'parallel_zstd.dat')), bigZstd)
      expect(fs.existsSync(stateFile)).toBe(false)

      // Ensure resumed requests started at dataOffset + savedOffset, NOT byte 0 of parallel_store
      const storeSpan = built.spans[1]
      const storeReqs = srv.getRequests().filter((r) => r.start !== null && r.start >= storeSpan.dataOffset && r.start <= storeSpan.dataEnd)
      expect(storeReqs.some((r) => r.start === storeSpan.dataOffset)).toBe(false)
      expect(storeReqs.some((r) => r.start === storeSpan.dataOffset + savedOffset)).toBe(true)

      // Cancellation during 32x parallel fetching leaves zero sockets/temps and preserves unrelated files
      const cancelDest = path.join(tmpRoot, 'cancel-s3')
      fs.mkdirSync(cancelDest, { recursive: true })
      fs.writeFileSync(path.join(cancelDest, 'user_save.txt'), 'KEEP_SAFE')
      srv.resetMetrics()
      srv.setRoute('/cancel-s3.zip', { buf: built.buffer, etag: '"c-s3"', holdChunkMs: 250 })

      const exCancel = new ZipStreamExtractor({
        url: `${srv.baseUrl}/cancel-s3.zip`,
        destDir: cancelDest,
        concurrency: 32,
        overwritePolicy: 'overwrite',
        resumeStateFile: path.join(cancelDest, '.state.json'),
        parallelRange: { minEntryBytes: 128 * 1024, chunkBytes: 64 * 1024 },
      })
      const pCancel = exCancel.start()
      await new Promise((r) => setTimeout(r, 90))
      await exCancel.cancel()
      await expect(pCancel).rejects.toMatchObject({ code: 'CANCELLED' })
      await new Promise((r) => setTimeout(r, 80))

      expect(uncaught).toEqual([])
      expect(measureDirDiskBytes(cancelDest).fileNames).toEqual(['user_save.txt'])
      expect(fs.readFileSync(path.join(cancelDest, 'user_save.txt'), 'utf8')).toBe('KEEP_SAFE')
    } finally {
      process.removeListener('uncaughtException', onUncaught)
    }
  }, 25000)

  test('handles TCP interruption + simulated restart, ETag switch, invalid Content-Range, and HTTP 200 sequential fallback', async () => {
    const smallDone = crypto.randomBytes(24 * 1024)
    const bigStore = crypto.randomBytes(512 * 1024)
    const built = await buildCustomZip([
      { name: 'keep_done.bin', content: smallDone, method: 0 },
      { name: 'store_drop.pak', content: bigStore, method: 0 },
    ])

    // 1. Mid-parallel TCP drop + simulated app restart (new DownloadEngine)
    const destDrop = path.join(tmpRoot, 'drop-restart-s3')
    srv.setRoute('/drop-s3.zip', {
      buf: built.buffer,
      etag: '"drop-v1"',
      dripBytes: 16 * 1024,
      dripDelayMs: 35,
    })

    const engine1 = new DownloadEngine(() => {}, () => {})
    const job = await engine1.addJob(`${srv.baseUrl}/drop-s3.zip`, destDrop, 'Drop S3', {
      status: 'Queued',
      workers: 24,
      payloadBytes: smallDone.length + bigStore.length,
      estimateSource: 'ZIP central directory',
    })
    await engine1.startJob(job.id)
    const statePath = path.join(destDrop, `.zadl_zip_state_${job.id}.json`)
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      if (fs.existsSync(statePath)) {
        const s = JSON.parse(fs.readFileSync(statePath, 'utf8'))
        if (s.completedEntries?.length === 1 && (engine1.get(job.id)?.downloadedBytes ?? 0) >= smallDone.length + 32 * 1024) break
      }
      await new Promise((r) => setTimeout(r, 15))
    }
    await engine1.pauseJob(job.id)
    await waitForStatus(engine1, job.id, ['Paused'])
    const mtimeBefore = fs.statSync(path.join(destDrop, 'keep_done.bin')).mtimeMs

    // Simulated restart: inject one TCP chunk drop, then recover cleanly
    const engine2 = new DownloadEngine(() => {}, () => {})
    srv.setRoute('/drop-s3.zip', {
      buf: built.buffer,
      etag: '"drop-v1"',
      dropOnceOnNthChunk: 3,
    })
    await engine2.resumeJob(job.id, true)
    const finalStatus = await waitForStatus(engine2, job.id, ['Completed', 'Error'], 12000)
    expect(finalStatus).toBe('Completed')
    expect(fs.statSync(path.join(destDrop, 'keep_done.bin')).mtimeMs).toBe(mtimeBefore)
    expectBuffersEqual(fs.readFileSync(path.join(destDrop, 'store_drop.pak')), bigStore)

    // 2. Changed ETag mid-parallel transfer -> fails cleanly with RANGE_MISMATCH (no mixed data!)
    const etagDest = path.join(tmpRoot, 'etag-mid-fail')
    srv.setRoute('/etag-mid.zip', {
      buf: built.buffer,
      etag: '"etag-old"',
      switchEtagAfterRequests: { count: 3, newEtag: '"etag-new"' },
    })
    await expect(
      new ZipStreamExtractor({
        url: `${srv.baseUrl}/etag-mid.zip`,
        destDir: etagDest,
        concurrency: 8,
        overwritePolicy: 'overwrite',
        parallelRange: { minEntryBytes: 128 * 1024, chunkBytes: 64 * 1024 },
      }).start()
    ).rejects.toMatchObject({ code: 'RANGE_MISMATCH' })
    expect(fs.existsSync(path.join(etagDest, 'store_drop.pak'))).toBe(false)

    // 3. Server returning HTTP 200 on entry chunk after 206 probe -> falls back safely to sequential stream extraction
    const fallback200Dest = path.join(tmpRoot, 'fallback-200')
    srv.setRoute('/http200-chunks.zip', {
      buf: built.buffer,
      etag: '"h200"',
      return200AfterProbe: true,
    })
    const res200 = await new ZipStreamExtractor({
      url: `${srv.baseUrl}/http200-chunks.zip`,
      destDir: fallback200Dest,
      concurrency: 16,
      overwritePolicy: 'error',
      parallelRange: { minEntryBytes: 128 * 1024, chunkBytes: 64 * 1024 },
    }).start()
    expect(res200.mode).toBe('stream')
    expectBuffersEqual(fs.readFileSync(path.join(fallback200Dest, 'keep_done.bin')), smallDone)
    expectBuffersEqual(fs.readFileSync(path.join(fallback200Dest, 'store_drop.pak')), bigStore)

    // 4. Server returning invalid Content-Range on chunk -> falls back safely to sequential stream extraction
    const fallbackBadCrDest = path.join(tmpRoot, 'fallback-bad-cr')
    srv.setRoute('/badcr-chunks.zip', {
      buf: built.buffer,
      etag: '"badcr"',
      badContentRangeAfterProbe: true,
    })
    const resBadCr = await new ZipStreamExtractor({
      url: `${srv.baseUrl}/badcr-chunks.zip`,
      destDir: fallbackBadCrDest,
      concurrency: 16,
      overwritePolicy: 'error',
      parallelRange: { minEntryBytes: 128 * 1024, chunkBytes: 64 * 1024 },
    }).start()
    expect(resBadCr.mode).toBe('stream')
    expectBuffersEqual(fs.readFileSync(path.join(fallbackBadCrDest, 'keep_done.bin')), smallDone)
    expectBuffersEqual(fs.readFileSync(path.join(fallbackBadCrDest, 'store_drop.pak')), bigStore)
  }, 25000)
})
