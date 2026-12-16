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

import { ZipStreamExtractor } from '../../electron/engine/zipStreamExtractor'
import { DownloadEngine } from '../../electron/engine/downloader'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ZstdCodec } = require('zstd-codec')

let zstdSimplePromise: Promise<{ compress(data: Uint8Array): Uint8Array }> | null = null
function compressWithZstd(input: Buffer): Promise<Buffer> {
  if (!zstdSimplePromise) {
    zstdSimplePromise = new Promise((resolve) => {
      ZstdCodec.run((zstd: any) => resolve(new zstd.Simple()))
    })
  }
  return zstdSimplePromise.then((simple) => Buffer.from(simple.compress(input)))
}

function buildDeflate64StoredBlock(plain: Buffer): Buffer {
  const chunks: Buffer[] = []
  const maxBlock = 65535
  for (let off = 0; off < plain.length || (plain.length === 0 && off === 0); off += maxBlock) {
    const end = Math.min(plain.length, off + maxBlock)
    const slice = plain.subarray(off, end)
    const isFinal = end >= plain.length ? 1 : 0
    const len = slice.length
    const nlen = (~len) & 0xffff
    chunks.push(Buffer.from([isFinal, len & 0xff, (len >> 8) & 0xff, nlen & 0xff, (nlen >> 8) & 0xff]))
    chunks.push(slice)
    if (plain.length === 0) break
  }
  return Buffer.concat(chunks)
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

interface CustomArchiveBuildResult {
  buffer: Buffer
  entrySpans: Array<{ name: string; localOffset: number; localEnd: number; dataStart: number; dataEnd: number; size: number }>
}

async function buildMixedMethodZip(
  entries: Array<{ name: string; content?: Buffer; directory?: boolean; method?: 0 | 8 | 9 | 93 }>
): Promise<CustomArchiveBuildResult> {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  const entrySpans: CustomArchiveBuildResult['entrySpans'] = []
  let offset = 0

  for (const spec of entries) {
    const fnameBuf = Buffer.from(spec.name, 'utf8')
    const isDir = Boolean(spec.directory)
    const plain = isDir ? Buffer.alloc(0) : (spec.content ?? Buffer.alloc(0))
    const method = isDir ? 0 : (spec.method ?? 93)

    let compressedPayload: Buffer
    if (isDir) compressedPayload = Buffer.alloc(0)
    else if (method === 93) compressedPayload = await compressWithZstd(plain)
    else if (method === 8) compressedPayload = zlib.deflateRawSync(plain)
    else if (method === 9) compressedPayload = buildDeflate64StoredBlock(plain)
    else compressedPayload = plain

    const crc = computeCrc32(plain)
    const versionNeeded = method === 93 ? 63 : 20

    const lfh = Buffer.alloc(30 + fnameBuf.length)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(versionNeeded, 4)
    lfh.writeUInt16LE(0x0800, 6)
    lfh.writeUInt16LE(method, 8)
    lfh.writeUInt16LE(0, 10)
    lfh.writeUInt16LE(0x5421, 12)
    lfh.writeUInt32LE(crc, 14)
    lfh.writeUInt32LE(compressedPayload.length >>> 0, 18)
    lfh.writeUInt32LE(plain.length >>> 0, 22)
    lfh.writeUInt16LE(fnameBuf.length, 26)
    lfh.writeUInt16LE(0, 28)
    fnameBuf.copy(lfh, 30)

    const cdh = Buffer.alloc(46 + fnameBuf.length)
    cdh.writeUInt32LE(0x02014b50, 0)
    cdh.writeUInt16LE(0x031e, 4)
    cdh.writeUInt16LE(versionNeeded, 6)
    cdh.writeUInt16LE(0x0800, 8)
    cdh.writeUInt16LE(method, 10)
    cdh.writeUInt16LE(0, 12)
    cdh.writeUInt16LE(0x5421, 14)
    cdh.writeUInt32LE(crc, 16)
    cdh.writeUInt32LE(compressedPayload.length >>> 0, 20)
    cdh.writeUInt32LE(plain.length >>> 0, 24)
    cdh.writeUInt16LE(fnameBuf.length, 28)
    cdh.writeUInt16LE(0, 30)
    cdh.writeUInt16LE(0, 32)
    cdh.writeUInt16LE(0, 34)
    cdh.writeUInt16LE(0, 36)
    cdh.writeUInt32LE(isDir ? ((0o040755 << 16) >>> 0) : ((0o100644 << 16) >>> 0), 38)
    cdh.writeUInt32LE(offset >>> 0, 42)
    fnameBuf.copy(cdh, 46)

    const dataStart = offset + lfh.length
    const dataEnd = dataStart + compressedPayload.length
    if (!isDir) {
      entrySpans.push({ name: spec.name, localOffset: offset, localEnd: dataEnd - 1, dataStart, dataEnd: dataEnd - 1, size: plain.length })
    }

    localParts.push(lfh, compressedPayload)
    cdParts.push(cdh)
    offset += lfh.length + compressedPayload.length
  }

  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return {
    buffer: Buffer.concat([...localParts, cdBuf, eocd]),
    entrySpans,
  }
}

function measureDirDiskBytes(dir: string): { totalBytes: number; fileNames: string[] } {
  let totalBytes = 0
  const fileNames: string[] = []
  if (!fs.existsSync(dir)) return { totalBytes: 0, fileNames: [] }
  const walk = (d: string) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.isFile()) {
        totalBytes += fs.statSync(full).size
        fileNames.push(path.relative(dir, full))
      }
    }
  }
  walk(dir)
  return { totalBytes, fileNames }
}

interface RangeLogEntry {
  sessionId: number
  start: number
  end: number
}

async function createTrackedRangeServer() {
  const routes = new Map<string, { buf: Buffer; etag: string; delayMs: number; dropOnNthRange?: number }>()
  let currentSession = 1
  const rangeRequests: RangeLogEntry[] = []
  let reqCounter = 0

  const server = http.createServer(async (req, res) => {
    const reqPath = (req.url || '/').split('?')[0]
    const route = routes.get(reqPath)
    if (!route) {
      res.writeHead(404)
      res.end('Not found')
      return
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
      const end = Math.min(m[2] ? Number(m[2]) : route.buf.length - 1, route.buf.length - 1)
      rangeRequests.push({ sessionId: currentSession, start, end })
      reqCounter += 1

      if (route.dropOnNthRange && reqCounter === route.dropOnNthRange) {
        res.writeHead(206, {
          'Accept-Ranges': 'bytes',
          'Content-Type': 'application/zip',
          'Content-Range': `bytes ${start}-${end}/${route.buf.length}`,
          'Content-Length': String(end - start + 1),
          ETag: route.etag,
        })
        res.write(route.buf.subarray(start, Math.min(end + 1, start + 16)))
        setTimeout(() => res.socket?.destroy(), 20)
        return
      }

      const slice = route.buf.subarray(start, end + 1)
      res.writeHead(206, {
        'Accept-Ranges': 'bytes',
        'Content-Type': 'application/zip',
        'Content-Range': `bytes ${start}-${end}/${route.buf.length}`,
        'Content-Length': String(slice.length),
        ETag: route.etag,
      })

      if (route.delayMs > 0 && slice.length > 1) {
        const mid = Math.floor(slice.length / 2)
        res.write(slice.subarray(0, mid))
        await new Promise((r) => setTimeout(r, route.delayMs))
        if (!res.destroyed) res.end(slice.subarray(mid))
      } else {
        res.end(slice)
      }
      return
    }

    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Length': String(route.buf.length),
      ETag: route.etag,
    })
    res.end(route.buf)
  })

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    setRoute: (p: string, buf: Buffer, opts?: { etag?: string; delayMs?: number; dropOnNthRange?: number }) => {
      routes.set(p, {
        buf,
        etag: opts?.etag ?? '"stage1-v1"',
        delayMs: opts?.delayMs ?? 0,
        dropOnNthRange: opts?.dropOnNthRange,
      })
    },
    startNewSession: () => {
      currentSession += 1
      return currentSession
    },
    resetLogs: () => {
      rangeRequests.length = 0
      reqCounter = 0
      currentSession = 1
    },
    getRangeRequests: () => [...rangeRequests],
    close: () => new Promise<void>((r) => server.close(() => r())),
  }
}

async function waitForJobStatus(engine: DownloadEngine, jobId: string, targets: string[], timeoutMs = 10000): Promise<string> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const j = engine.get(jobId)
    if (j && targets.includes(j.status)) return j.status
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`Timeout waiting for job ${jobId} in [${targets.join(', ')}]; actual=${engine.get(jobId)?.status}`)
}

describe('Stage 1 — Core Pause/Resume Reliability (Strict ~1.0x Disk Space)', () => {
  let srv: Awaited<ReturnType<typeof createTrackedRangeServer>>
  let tmpRoot = ''

  beforeAll(async () => {
    srv = await createTrackedRangeServer()
  })

  afterAll(async () => {
    await srv.close()
  })

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'za-stage1-'))
    mockJobsStore.clear()
    srv.resetLogs()
  })

  afterEach(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
  })

  test('pauses and resumes cleanly across 1%, 6%, 25%, 50%, 90% with mixed Zstd/Deflate/Deflate64, ~1.0x measured peak disk, and zero re-extraction of completed files', async () => {
    // 10 entries of ~100 KB each (~1.0 MB total payload) with unique incompressible + compressible payloads
    const rawPayloads = [
      { name: 'dirA/file01.zst.bin', content: crypto.randomBytes(15 * 1024), method: 93 as const },   // ~1.5%
      { name: 'dirA/file02.def.bin', content: crypto.randomBytes(45 * 1024), method: 8 as const },    // ~6% cumulative
      { name: 'dirA/file03.d64.bin', content: crypto.randomBytes(60 * 1024), method: 9 as const },
      { name: 'dirB/sub/file04.zst.bin', content: crypto.randomBytes(140 * 1024), method: 93 as const }, // ~26%
      { name: 'dirB/sub/file05.def.bin', content: crypto.randomBytes(120 * 1024), method: 8 as const },
      { name: 'dirB/file06.zst.bin', content: crypto.randomBytes(130 * 1024), method: 93 as const },   // ~51%
      { name: 'dirC/데이터_07.d64.bin', content: crypto.randomBytes(130 * 1024), method: 9 as const },
      { name: 'dirC/file08.zst.bin', content: crypto.randomBytes(130 * 1024), method: 93 as const },
      { name: 'dirC/file09.zst.bin', content: crypto.randomBytes(130 * 1024), method: 93 as const },   // ~90%
      { name: 'dirC/file10.def.bin', content: crypto.randomBytes(100 * 1024), method: 8 as const },   // 100%
    ]

    const built = await buildMixedMethodZip(rawPayloads)
    const totalPayload = rawPayloads.reduce((s, e) => s + e.content.length, 0)
    const dest = path.join(tmpRoot, 'multi-stage-game')
    const stateFile = path.join(dest, '.zadl_zip_state_stage1.json')

    let peakDiskBytes = 0
    const recordDiskSample = () => {
      const m = measureDirDiskBytes(dest)
      if (m.totalBytes > peakDiskBytes) peakDiskBytes = m.totalBytes
    }

    const pauseThresholdsPct = [1, 6, 25, 50, 90]
    const committedSnapshots: Map<string, { mtimeMs: number; size: number }> = new Map()
    let prevCompletedBytes = 0

    for (const thresholdPct of pauseThresholdsPct) {
      srv.setRoute('/stage1-multi.zip', built.buffer, { etag: '"s1-multi"', delayMs: 65 })
      let pauseRequested = false

      const ex = new ZipStreamExtractor({
        url: `${srv.baseUrl}/stage1-multi.zip`,
        destDir: dest,
        concurrency: 3,
        overwritePolicy: 'overwrite',
        resumeStateFile: stateFile,
        onProgress: (p) => {
          recordDiskSample()
          const pct = totalPayload > 0 ? (p.extractedBytes / totalPayload) * 100 : 0
          if (!pauseRequested && p.state === 'extracting' && pct >= thresholdPct && p.completedEntries < rawPayloads.length) {
            pauseRequested = true
            void ex.pause()
          }
        },
      })

      const sessionNum = thresholdPct === 1 ? 1 : srv.startNewSession()
      if (sessionNum > 1) {
        // Every completed file committed before previous pause must NEVER be rewritten or re-extracted
        for (const [rel, snap] of committedSnapshots.entries()) {
          const full = path.join(dest, rel)
          expect(fs.existsSync(full)).toBe(true)
          const st = fs.statSync(full)
          expect(st.size).toBe(snap.size)
          expect(st.mtimeMs).toBe(snap.mtimeMs)
        }
      }

      try {
        await ex.start()
        break // Finished completely if threshold crossed right on final entry
      } catch (err: any) {
        expect(err?.code).toBe('PAUSED')
      }

      recordDiskSample()

      // Verify zero unfinished .zippart-* temp files remain while paused & zero .zip archive stored
      const afterPause = measureDirDiskBytes(dest)
      expect(afterPause.fileNames.filter((n) => n.includes('.zippart-'))).toEqual([])
      expect(afterPause.fileNames.some((n) => n.endsWith('.zip'))).toBe(false)

      // Record newly completed files' mtime/size and check their byte spans aren't fetched in future sessions
      if (fs.existsSync(stateFile)) {
        const parsedState = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
        const committedNow = (parsedState.completedEntries || []).reduce((s: number, c: any) => s + c.diskSize, 0)
        expect(committedNow).toBeGreaterThanOrEqual(prevCompletedBytes)
        prevCompletedBytes = committedNow

        for (const ent of parsedState.completedEntries || []) {
          const full = path.join(dest, ent.filename)
          const st = fs.statSync(full)
          if (!committedSnapshots.has(ent.filename)) {
            committedSnapshots.set(ent.filename, { mtimeMs: st.mtimeMs, size: st.size })
          } else {
            expect(st.mtimeMs).toBe(committedSnapshots.get(ent.filename)!.mtimeMs)
          }
        }
      }
    }

    // Final resume at full speed to finish 100%
    const preFinalSession = srv.startNewSession()
    srv.setRoute('/stage1-multi.zip', built.buffer, { etag: '"s1-multi"', delayMs: 0 })

    // Verify completed entries from prior pauses have untouched mtimes and their data spans aren't refetched
    const finalEx = new ZipStreamExtractor({
      url: `${srv.baseUrl}/stage1-multi.zip`,
      destDir: dest,
      concurrency: 4,
      overwritePolicy: 'overwrite',
      resumeStateFile: stateFile,
      onProgress: () => recordDiskSample(),
    })

    const finalRes = await finalEx.start()
    recordDiskSample()

    expect(finalRes.extractedFiles).toHaveLength(rawPayloads.length)
    expect(fs.existsSync(stateFile)).toBe(false)

    // Verify byte contents, unchanged mtimes for previously committed files, and no completed-entry payload redownload
    for (const item of rawPayloads) {
      const outPath = path.join(dest, item.name)
      expect(fs.readFileSync(outPath)).toEqual(item.content)
      if (committedSnapshots.has(item.name)) {
        expect(fs.statSync(outPath).mtimeMs).toBe(committedSnapshots.get(item.name)!.mtimeMs)

        // Any entry committed BEFORE preFinalSession (whose span > 64KB directory read) must NOT have its payload range re-requested
        const span = built.entrySpans.find((s) => s.name === item.name)!
        if (span.dataEnd - span.dataStart > 65536) {
          const finalRanges = srv.getRangeRequests().filter((r) => r.sessionId === preFinalSession)
          const refetchedEntryData = finalRanges.some((r) => r.start >= span.dataStart && r.end <= span.dataEnd)
          expect(refetchedEntryData).toBe(false)
        }
      }
    }

    // CRITICAL DISK SPACE CHECK: measured peak disk usage must remain strictly <= payload + tiny metadata (<1.02x)
    expect(peakDiskBytes).toBeLessThanOrEqual(totalPayload + 64 * 1024)
    expect(measureDirDiskBytes(dest).totalBytes).toBe(totalPayload)
  }, 30000)

  test('single huge Zstandard (93) entry discards incomplete .zippart cleanly on pause (~1.0x disk) and extracts 100% on resume', async () => {
    const singleBig = crypto.randomBytes(640 * 1024)
    const built = await buildMixedMethodZip([{ name: 'Game/giant.pak', content: singleBig, method: 93 }])
    const dest = path.join(tmpRoot, 'single-big-zstd')
    const stateFile = path.join(dest, '.zadl_zip_state_single.json')

    let peakDisk = 0
    const sampleDisk = () => {
      const m = measureDirDiskBytes(dest)
      if (m.totalBytes > peakDisk) peakDisk = m.totalBytes
    }

    srv.setRoute('/giant-zstd.zip', built.buffer, { etag: '"zstd-big"', delayMs: 80 })
    let paused = false
    const ex1 = new ZipStreamExtractor({
      url: `${srv.baseUrl}/giant-zstd.zip`,
      destDir: dest,
      concurrency: 4,
      overwritePolicy: 'overwrite',
      resumeStateFile: stateFile,
      onProgress: (p) => {
        sampleDisk()
        if (!paused && p.extractedBytes > 128 * 1024) {
          paused = true
          void ex1.pause()
        }
      },
    })

    await expect(ex1.start()).rejects.toMatchObject({ code: 'PAUSED' })
    sampleDisk()
    expect(measureDirDiskBytes(dest).fileNames).toEqual([]) // Unfinished .zippart cleanly discarded, 0 archive stored

    srv.setRoute('/giant-zstd.zip', built.buffer, { etag: '"zstd-big"', delayMs: 0 })
    const ex2 = new ZipStreamExtractor({
      url: `${srv.baseUrl}/giant-zstd.zip`,
      destDir: dest,
      concurrency: 4,
      overwritePolicy: 'overwrite',
      resumeStateFile: stateFile,
      onProgress: () => sampleDisk(),
    })

    const res = await ex2.start()
    sampleDisk()
    expect(res.extractedFiles).toHaveLength(1)
    expect(fs.readFileSync(path.join(dest, 'Game/giant.pak'))).toEqual(singleBig)
    expect(peakDisk).toBeLessThanOrEqual(singleBig.length + 16 * 1024)
  }, 15000)

  test('persists across simulated application restart, network interruption recovery, and cleans up on cancel without losing unrelated files', async () => {
    const fileA = crypto.randomBytes(64 * 1024)
    const fileB = crypto.randomBytes(220 * 1024)
    const fileC = crypto.randomBytes(220 * 1024)
    const built = await buildMixedMethodZip([
      { name: 'pak/partA.bin', content: fileA, method: 93 },
      { name: 'pak/partB.bin', content: fileB, method: 93 },
      { name: 'pak/partC.bin', content: fileC, method: 93 },
    ])

    const dest = path.join(tmpRoot, 'restart-test')
    srv.setRoute('/restart-game.zip', built.buffer, { etag: '"restart-v1"', delayMs: 75 })

    // 1. Session 1: Start via DownloadEngine, wait until first file checkpoints, then simulate app shutdown!
    const engine1 = new DownloadEngine(() => {}, () => {})
    const job = await engine1.addJob(`${srv.baseUrl}/restart-game.zip`, dest, 'Restart Game', {
      status: 'Queued',
      workers: 1,
      payloadBytes: fileA.length + fileB.length + fileC.length,
      estimateSource: 'ZIP central directory',
    })

    await engine1.startJob(job.id)
    const statePath = path.join(dest, `.zadl_zip_state_${job.id}.json`)
    const deadline = Date.now() + 8000
    while (Date.now() < deadline && !fs.existsSync(statePath)) {
      await new Promise((r) => setTimeout(r, 15))
    }
    expect(fs.existsSync(statePath)).toBe(true)

    engine1.pauseAllForShutdown()
    await new Promise((r) => setTimeout(r, 120))
    const savedAfterShutdown = mockJobsStore.get(job.id)
    expect(savedAfterShutdown.status).toBe('Interrupted')

    const mtimeA = fs.statSync(path.join(dest, 'pak/partA.bin')).mtimeMs

    // 2. Session 2 (Brand new DownloadEngine instance = app restart!): force network drop mid-transfer once, then recover!
    const engine2 = new DownloadEngine(() => {}, () => {})
    const reloaded = engine2.get(job.id)!
    expect(reloaded).toBeDefined()
    expect(reloaded.status).toBe('Interrupted')

    // Simulate a dropped connection on the 3rd Range request of session 2
    srv.resetLogs()
    srv.setRoute('/restart-game.zip', built.buffer, { etag: '"restart-v1"', delayMs: 40, dropOnNthRange: 3 })
    await engine2.resumeJob(job.id)
    await new Promise((r) => setTimeout(r, 250))

    // Restore stable connection and finish cleanly
    srv.setRoute('/restart-game.zip', built.buffer, { etag: '"restart-v1"', delayMs: 0 })
    const curStatus = engine2.get(job.id)!.status
    if (curStatus !== 'Completed') {
      if (curStatus !== 'Downloading' && curStatus !== 'Starting') {
        await engine2.resumeJob(job.id, true)
      }
      const done = await waitForJobStatus(engine2, job.id, ['Completed', 'Error'], 10000)
      expect(done).toBe('Completed')
    }

    // partA.bin committed before restart stayed untouched!
    expect(fs.statSync(path.join(dest, 'pak/partA.bin')).mtimeMs).toBe(mtimeA)
    expect(fs.readFileSync(path.join(dest, 'pak/partA.bin'))).toEqual(fileA)
    expect(fs.readFileSync(path.join(dest, 'pak/partB.bin'))).toEqual(fileB)
    expect(fs.readFileSync(path.join(dest, 'pak/partC.bin'))).toEqual(fileC)
    expect(fs.existsSync(statePath)).toBe(false)

    // 3. Cancellation cleanup after pause + restart must remove all temps and keep unrelated files
    const destCancel = path.join(tmpRoot, 'cancel-after-pause')
    fs.mkdirSync(destCancel, { recursive: true })
    fs.writeFileSync(path.join(destCancel, 'user-save.txt'), 'DO_NOT_DELETE')
    srv.setRoute('/cancel-s1.zip', built.buffer, { etag: '"cancel-v1"', delayMs: 90 })

    const engine3 = new DownloadEngine(() => {}, () => {})
    const jobC = await engine3.addJob(`${srv.baseUrl}/cancel-s1.zip`, destCancel, 'Cancel Game', {
      status: 'Queued',
      workers: 2,
      payloadBytes: fileA.length + fileB.length + fileC.length,
      estimateSource: 'ZIP central directory',
    })
    await engine3.startJob(jobC.id)
    const cancelWait = Date.now()
    while (Date.now() < cancelWait + 5000 && (engine3.get(jobC.id)?.downloadedBytes || 0) === 0) {
      await new Promise((r) => setTimeout(r, 15))
    }
    await engine3.pauseJob(jobC.id)
    await waitForJobStatus(engine3, jobC.id, ['Paused'])

    // Recreate engine (restart while Paused) then cancel
    const engine4 = new DownloadEngine(() => {}, () => {})
    await engine4.cancelJob(jobC.id)
    expect(engine4.get(jobC.id)?.status).toBe('Cancelled')

    const leftovers = measureDirDiskBytes(destCancel).fileNames.filter(
      (n) => n.includes('.zippart-') || n.includes('.zadl_zip_state_')
    )
    expect(leftovers).toEqual([])
    expect(fs.readFileSync(path.join(destCancel, 'user-save.txt'), 'utf8')).toBe('DO_NOT_DELETE')
  }, 20000)
})
