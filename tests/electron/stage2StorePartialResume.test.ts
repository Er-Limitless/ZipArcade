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

function buildStoreZip(
  entries: Array<{ name: string; content: Buffer; crc32Override?: number }>
): { buffer: Buffer; spans: Array<{ name: string; dataOffset: number; dataEnd: number }> } {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  const spans: Array<{ name: string; dataOffset: number; dataEnd: number }> = []
  let offset = 0

  for (const spec of entries) {
    const fnameBuf = Buffer.from(spec.name, 'utf8')
    const crc = spec.crc32Override !== undefined ? (spec.crc32Override >>> 0) : computeCrc32(spec.content)

    const lfh = Buffer.alloc(30 + fnameBuf.length)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(20, 4)
    lfh.writeUInt16LE(0x0800, 6)
    lfh.writeUInt16LE(0, 8) // Method 0 = Store
    lfh.writeUInt16LE(0, 10)
    lfh.writeUInt16LE(0x5421, 12)
    lfh.writeUInt32LE(crc, 14)
    lfh.writeUInt32LE(spec.content.length >>> 0, 18)
    lfh.writeUInt32LE(spec.content.length >>> 0, 22)
    lfh.writeUInt16LE(fnameBuf.length, 26)
    lfh.writeUInt16LE(0, 28)
    fnameBuf.copy(lfh, 30)

    const cdh = Buffer.alloc(46 + fnameBuf.length)
    cdh.writeUInt32LE(0x02014b50, 0)
    cdh.writeUInt16LE(0x031e, 4)
    cdh.writeUInt16LE(20, 6)
    cdh.writeUInt16LE(0x0800, 8)
    cdh.writeUInt16LE(0, 10) // Method 0 = Store
    cdh.writeUInt16LE(0, 12)
    cdh.writeUInt16LE(0x5421, 14)
    cdh.writeUInt32LE(crc, 16)
    cdh.writeUInt32LE(spec.content.length >>> 0, 20)
    cdh.writeUInt32LE(spec.content.length >>> 0, 24)
    cdh.writeUInt16LE(fnameBuf.length, 28)
    cdh.writeUInt16LE(0, 30)
    cdh.writeUInt16LE(0, 32)
    cdh.writeUInt16LE(0, 34)
    cdh.writeUInt16LE(0, 36)
    cdh.writeUInt32LE((0o100644 << 16) >>> 0, 38)
    cdh.writeUInt32LE(offset >>> 0, 42)
    fnameBuf.copy(cdh, 46)

    const dataOffset = offset + lfh.length
    spans.push({ name: spec.name, dataOffset, dataEnd: dataOffset + spec.content.length - 1 })
    localParts.push(lfh, spec.content)
    cdParts.push(cdh)
    offset += lfh.length + spec.content.length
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

  return { buffer: Buffer.concat([...localParts, cdBuf, eocd]), spans }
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

interface RangeReqRecord {
  session: number
  start: number
  end: number
}

async function createStoreTestServer() {
    let routes = new Map<
      string,
      {
        buf: Buffer
        etag: string
        dripBytes?: number
        dripDelayMs?: number
        dropAfterBytes?: number
        dropRangeStart?: number
        rejectRangeStart?: number
        rejectMidRangeWith?: 'bad-content-range' | 'http-416'
      }
    >()
  let currentSession = 1
  const requests: RangeReqRecord[] = []

  const server = http.createServer(async (req, res) => {
    const reqPath = (req.url || '/').split('?')[0]
    const route = routes.get(reqPath)
    if (!route) {
      res.writeHead(404)
      res.end('Not found')
      return
    }

    const range = req.headers.range
    if (!range) {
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
    requests.push({ session: currentSession, start, end })

    const slice = route.buf.subarray(start, end + 1)

    // Inject invalid Range response strictly when resuming a target offset mid-entry
    if (
      route.rejectMidRangeWith &&
      (route.rejectRangeStart !== undefined ? start === route.rejectRangeStart : start > 100 && slice.length > 64)
    ) {
      if (route.rejectMidRangeWith === 'http-416') {
        res.writeHead(416, { 'Content-Range': `bytes */${route.buf.length}`, ETag: route.etag })
        res.end()
        return
      }
      if (route.rejectMidRangeWith === 'bad-content-range') {
        res.writeHead(206, {
          'Accept-Ranges': 'bytes',
          'Content-Type': 'application/zip',
          'Content-Range': `bytes ${start + 5}-${end}/${route.buf.length}`,
          'Content-Length': String(slice.length),
          ETag: route.etag,
        })
        res.end(slice)
        return
      }
    }

    res.writeHead(206, {
      'Accept-Ranges': 'bytes',
      'Content-Type': 'application/zip',
      'Content-Range': `bytes ${start}-${end}/${route.buf.length}`,
      'Content-Length': String(slice.length),
      ETag: route.etag,
    })

    if (route.dropAfterBytes && slice.length > route.dropAfterBytes && (route.dropRangeStart === undefined || start === route.dropRangeStart)) {
      res.write(slice.subarray(0, route.dropAfterBytes))
      setTimeout(() => res.socket?.destroy(), 25)
      return
    }

    if (route.dripDelayMs && route.dripBytes && slice.length > route.dripBytes) {
      for (let off = 0; off < slice.length; off += route.dripBytes) {
        if (res.destroyed || req.destroyed) return
        res.write(slice.subarray(off, Math.min(slice.length, off + route.dripBytes)))
        await new Promise((r) => setTimeout(r, route.dripDelayMs))
      }
      if (!res.destroyed) res.end()
      return
    }

    res.end(slice)
  })

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    setRoute: (
      p: string,
      buf: Buffer,
      opts?: {
        etag?: string
        dripBytes?: number
        dripDelayMs?: number
        dropAfterBytes?: number
        dropRangeStart?: number
        rejectRangeStart?: number
        rejectMidRangeWith?: 'bad-content-range' | 'http-416'
      }
    ) => {
      routes.set(p, {
        buf,
        etag: opts?.etag ?? '"store-v1"',
        dripBytes: opts?.dripBytes,
        dripDelayMs: opts?.dripDelayMs,
        dropAfterBytes: opts?.dropAfterBytes,
        dropRangeStart: opts?.dropRangeStart,
        rejectRangeStart: opts?.rejectRangeStart,
        rejectMidRangeWith: opts?.rejectMidRangeWith,
      })
    },
    startNewSession: () => {
      currentSession += 1
      return currentSession
    },
    resetRequests: () => {
      requests.length = 0
      currentSession = 1
    },
    getRequests: () => [...requests],
    close: () => new Promise<void>((r) => server.close(() => r())),
  }
}

async function waitForStatus(engine: DownloadEngine, jobId: string, targets: string[], timeoutMs = 10000): Promise<string> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const j = engine.get(jobId)
    if (j && targets.includes(j.status)) return j.status
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`Timeout waiting for job ${jobId} in [${targets.join(', ')}]; actual=${engine.get(jobId)?.status}`)
}

describe('Stage 2 — Store Entry (Method 0) Partial Resume (Strict ~1.0x Disk Space)', () => {
  let srv: Awaited<ReturnType<typeof createStoreTestServer>>
  let tmpRoot = ''

  beforeAll(async () => {
    srv = await createStoreTestServer()
  })

  afterAll(async () => {
    await srv.close()
  })

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'za-stage2-'))
    mockJobsStore.clear()
    srv.resetRequests()
  })

  afterEach(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
  })

  test('pauses and resumes a large Store entry multiple times from exact byte offsets with CRC32 validation and ~1.0x measured peak disk', async () => {
    const bigStorePayload = crypto.randomBytes(512 * 1024)
    const built = buildStoreZip([{ name: 'GameData/large_assets.pak', content: bigStorePayload }])
    const span = built.spans[0]

    const dest = path.join(tmpRoot, 'store-multi-pause')
    const stateFile = path.join(dest, '.zadl_zip_state_store.json')

    let peakDisk = 0
    const sampleDisk = () => {
      const m = measureDirDiskBytes(dest)
      if (m.totalBytes > peakDisk) peakDisk = m.totalBytes
    }

    const targets = [80 * 1024, 240 * 1024, 390 * 1024]
    let prevSavedBytes = 0

    for (let idx = 0; idx < targets.length; idx++) {
      const targetBytes = targets[idx]
      if (idx > 0) srv.startNewSession()

      srv.setRoute('/store-big.zip', built.buffer, {
        etag: '"store-big-v1"',
        dripBytes: 32 * 1024,
        dripDelayMs: 35,
      })

      let pausing = false
      const ex = new ZipStreamExtractor({
        url: `${srv.baseUrl}/store-big.zip`,
        destDir: dest,
        concurrency: 2,
        overwritePolicy: 'overwrite',
        resumeStateFile: stateFile,
        onProgress: (p) => {
          sampleDisk()
          if (!pausing && p.state === 'extracting' && p.extractedBytes >= targetBytes) {
            pausing = true
            void ex.pause()
          }
        },
      })

      try {
        await ex.start()
      } catch (err: any) {
        expect(err?.code).toBe('PAUSED')
      }
      sampleDisk()

      // Verify state recorded partialStoreEntries and preserved the .zippart file on disk!
      expect(fs.existsSync(stateFile)).toBe(true)
      const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      expect(saved.partialStoreEntries).toHaveLength(1)
      const partial = saved.partialStoreEntries[0]
      expect(partial.bytesWritten).toBeGreaterThanOrEqual(prevSavedBytes)
      expect(partial.bytesWritten).toBeLessThan(bigStorePayload.length)
      expect(fs.existsSync(partial.tempPath)).toBe(true)
      expect(fs.statSync(partial.tempPath).size).toBe(partial.bytesWritten)

      if (idx > 0) {
        // Verify this session resumed from exact previously saved offset (NEVER requested byte 0 of data span!)
        const sessionId = idx + 1
        const storeDataReqs = srv.getRequests().filter((r) => r.session === sessionId && r.start >= span.dataOffset && r.end === span.dataEnd)
        expect(storeDataReqs).toHaveLength(1)
        expect(storeDataReqs[0].start).toBe(span.dataOffset + prevSavedBytes)
      }

      prevSavedBytes = partial.bytesWritten
    }

    // Final resume completes remaining bytes only
    const finalSession = srv.startNewSession()
    srv.setRoute('/store-big.zip', built.buffer, { etag: '"store-big-v1"' })

    const exFinal = new ZipStreamExtractor({
      url: `${srv.baseUrl}/store-big.zip`,
      destDir: dest,
      concurrency: 2,
      overwritePolicy: 'overwrite',
      resumeStateFile: stateFile,
      onProgress: () => sampleDisk(),
    })

    const res = await exFinal.start()
    sampleDisk()

    expect(res.extractedFiles).toHaveLength(1)
    expect(fs.existsSync(stateFile)).toBe(false)
    expect(measureDirDiskBytes(dest).fileNames).toEqual([path.join('GameData', 'large_assets.pak')])
    expect(fs.readFileSync(path.join(dest, 'GameData/large_assets.pak'))).toEqual(bigStorePayload)

    // Verify final session requested strictly [dataOffset + prevSavedBytes .. dataEnd]
    const finalStoreReqs = srv.getRequests().filter((r) => r.session === finalSession && r.start >= span.dataOffset && r.end === span.dataEnd)
    expect(finalStoreReqs).toHaveLength(1)
    expect(finalStoreReqs[0].start).toBe(span.dataOffset + prevSavedBytes)

    // Verify peak disk <= final payload + tiny state JSON (~1.0x strict disk!)
    expect(peakDisk).toBeLessThanOrEqual(bigStorePayload.length + 16 * 1024)
  }, 20000)

  test('detects corrupted partial .zippart before appending, restarts cleanly, and rejects remote CRC32 mismatches', async () => {
    const payload = crypto.randomBytes(256 * 1024)
    const built = buildStoreZip([{ name: 'bin/assets.bin', content: payload }])
    const span = built.spans[0]
    const dest = path.join(tmpRoot, 'corrupt-partial')
    const stateFile = path.join(dest, '.zadl_zip_state_corrupt.json')

    srv.setRoute('/corrupt-partial.zip', built.buffer, { dripBytes: 32 * 1024, dripDelayMs: 35 })
    let paused = false
    const ex1 = new ZipStreamExtractor({
      url: `${srv.baseUrl}/corrupt-partial.zip`,
      destDir: dest,
      concurrency: 1,
      overwritePolicy: 'overwrite',
      resumeStateFile: stateFile,
      onProgress: (p) => {
        if (!paused && p.extractedBytes >= 64 * 1024) {
          paused = true
          void ex1.pause()
        }
      },
    })
    await expect(ex1.start()).rejects.toMatchObject({ code: 'PAUSED' })

    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    const partialPath = saved.partialStoreEntries[0].tempPath
    // Tamper with 1 byte inside existing .zippart on disk while paused!
    const fh = fs.openSync(partialPath, 'r+')
    const byteBuf = Buffer.alloc(1)
    fs.readSync(fh, byteBuf, 0, 1, 100)
    byteBuf[0] ^= 0xff
    fs.writeSync(fh, byteBuf, 0, 1, 100)
    fs.closeSync(fh)

    // Resume must detect partial corruption, discard tampered .zippart, restart entry from byte 0, and extract valid output!
    const s2 = srv.startNewSession()
    srv.setRoute('/corrupt-partial.zip', built.buffer)
    const ex2 = new ZipStreamExtractor({
      url: `${srv.baseUrl}/corrupt-partial.zip`,
      destDir: dest,
      concurrency: 1,
      overwritePolicy: 'overwrite',
      resumeStateFile: stateFile,
    })
    const res = await ex2.start()
    expect(res.warnings.some((w) => w.includes('failed CRC/size check'))).toBe(true)
    expect(fs.readFileSync(path.join(dest, 'bin/assets.bin'))).toEqual(payload)

    const s2Reqs = srv.getRequests().filter((r) => r.session === s2 && r.end === span.dataEnd)
    expect(s2Reqs.some((r) => r.start === span.dataOffset)).toBe(true)

    // Also verify remote archive with bad CRC32 fails with CRC_MISMATCH and deletes partial temp
    const badCrcBuilt = buildStoreZip([{ name: 'bad.bin', content: payload, crc32Override: computeCrc32(payload) ^ 0x11111111 }])
    const badDest = path.join(tmpRoot, 'bad-crc')
    srv.setRoute('/bad-crc-store.zip', badCrcBuilt.buffer)
    const exBad = new ZipStreamExtractor({
      url: `${srv.baseUrl}/bad-crc-store.zip`,
      destDir: badDest,
      concurrency: 1,
      overwritePolicy: 'overwrite',
      resumeStateFile: path.join(badDest, '.zadl_zip_state_bad.json'),
    })
    await expect(exBad.start()).rejects.toMatchObject({ code: 'CRC_MISMATCH' })
    expect(measureDirDiskBytes(badDest).fileNames.filter((n) => n.includes('.zippart-') || n === 'bad.bin')).toEqual([])
  }, 15000)

  test('simulates app restart, network interruption, invalid Range restart, and completed-entry preservation for mixed Store entries', async () => {
    const doneEntry = crypto.randomBytes(64 * 1024)
    const bigStore = crypto.randomBytes(384 * 1024)
    const built = buildStoreZip([
      { name: 'small_done.bin', content: doneEntry },
      { name: 'big_store.pak', content: bigStore },
    ])
    const bigSpan = built.spans[1]
    const dest = path.join(tmpRoot, 'restart-store')

    // Inject network drop midway through big_store.pak after small_done.bin completes
    srv.setRoute('/restart-store.zip', built.buffer, { etag: '"rstore-v1"', dripBytes: 32 * 1024, dripDelayMs: 30 })
    const engine1 = new DownloadEngine(() => {}, () => {})
    const job = await engine1.addJob(`${srv.baseUrl}/restart-store.zip`, dest, 'Store Restart', {
      status: 'Queued',
      workers: 1,
      payloadBytes: doneEntry.length + bigStore.length,
      estimateSource: 'ZIP central directory',
    })

    await engine1.startJob(job.id)
    const stateFile = path.join(dest, `.zadl_zip_state_${job.id}.json`)
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      if (fs.existsSync(stateFile)) {
        const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
        if (s.completedEntries?.length === 1) {
          const cur = engine1.get(job.id)
          if (cur && cur.downloadedBytes >= doneEntry.length + 64 * 1024) break
        }
      }
      await new Promise((r) => setTimeout(r, 20))
    }

    await engine1.pauseJob(job.id)
    await waitForStatus(engine1, job.id, ['Paused'])

    // Verify completed small_done.bin AND partial big_store.pak .zippart-* both exist!
    expect(fs.existsSync(path.join(dest, 'small_done.bin'))).toBe(true)
    const doneMtime = fs.statSync(path.join(dest, 'small_done.bin')).mtimeMs
    const pausedState = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    expect(pausedState.completedEntries).toHaveLength(1)
    expect(pausedState.partialStoreEntries).toHaveLength(1)
    const bytesBeforeRestart = pausedState.partialStoreEntries[0].bytesWritten
    expect(bytesBeforeRestart).toBeGreaterThan(0)

    // Simulated app restart (new DownloadEngine) + server drops TCP connection once mid-resume, then invalid Range forces clean restart of big_store.pak only!
    const engine2 = new DownloadEngine(() => {}, () => {})
    expect(engine2.get(job.id)?.status).toBe('Paused')

    const sDrop = srv.startNewSession()
    srv.setRoute('/restart-store.zip', built.buffer, {
      etag: '"rstore-v1"',
      dropRangeStart: bigSpan.dataOffset + bytesBeforeRestart,
      dropAfterBytes: 48 * 1024,
    })
    await engine2.resumeJob(job.id)
    // Wait until sDrop actually hits the targeted partial Store range request & drops once
    const dropWait = Date.now()
    while (
      Date.now() < dropWait + 5000 &&
      !srv.getRequests().some((r) => r.session === sDrop && r.start === bigSpan.dataOffset + bytesBeforeRestart)
    ) {
      await new Promise((r) => setTimeout(r, 15))
    }
    await new Promise((r) => setTimeout(r, 120))

    // Server drops TCP connection once mid-resume, then rejects big_store's partial offset with bad Content-Range -> must restart big_store from 0 (NOT small_done.bin!)
    srv.startNewSession()
    const afterDropState = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : pausedState
    const afterDropBytes = afterDropState.partialStoreEntries?.[0]?.bytesWritten ?? bytesBeforeRestart
    srv.setRoute('/restart-store.zip', built.buffer, {
      etag: '"rstore-v1"',
      rejectRangeStart: bigSpan.dataOffset + afterDropBytes,
      rejectMidRangeWith: 'bad-content-range',
    })
    const logs: string[] = []
    ;(engine2 as any).sender = (ch: string, _id: string, msg: string) => {
      if (ch === 'download:log' && typeof msg === 'string') logs.push(msg)
    }

    const stNow = engine2.get(job.id)!.status
    if (stNow !== 'Completed') {
      if (stNow !== 'Downloading' && stNow !== 'Starting') {
        await engine2.resumeJob(job.id, true)
      }
      const finalSt = await waitForStatus(engine2, job.id, ['Completed', 'Error'], 10000)
      expect(finalSt).toBe('Completed')
    }

    // Completed entry untouched!
    expect(fs.statSync(path.join(dest, 'small_done.bin')).mtimeMs).toBe(doneMtime)
    expect(fs.readFileSync(path.join(dest, 'small_done.bin'))).toEqual(doneEntry)
    expect(fs.readFileSync(path.join(dest, 'big_store.pak'))).toEqual(bigStore)
    expect(fs.existsSync(stateFile)).toBe(false)
    expect(srv.getRequests().some((r) => r.session === sDrop && r.start === bigSpan.dataOffset + bytesBeforeRestart)).toBe(true)
    expect(logs.some((l) => l.includes('restarting entry from byte 0'))).toBe(true)
  }, 20000)

  test('preserves unrelated user files and cleans Store partial temps on cancel', async () => {
    const storeBuf = crypto.randomBytes(256 * 1024)
    const built = buildStoreZip([{ name: 'data/big.bin', content: storeBuf }])
    const dest = path.join(tmpRoot, 'cancel-store')
    fs.mkdirSync(dest, { recursive: true })
    fs.writeFileSync(path.join(dest, 'unrelated.txt'), 'SAFE')

    srv.setRoute('/cancel-store.zip', built.buffer, { dripBytes: 16 * 1024, dripDelayMs: 45 })
    const engine = new DownloadEngine(() => {}, () => {})
    const job = await engine.addJob(`${srv.baseUrl}/cancel-store.zip`, dest, 'Cancel Store', {
      status: 'Queued',
      workers: 1,
      payloadBytes: storeBuf.length,
      estimateSource: 'ZIP central directory',
    })

    await engine.startJob(job.id)
    const stateFile = path.join(dest, `.zadl_zip_state_${job.id}.json`)
    const startWait = Date.now()
    while (Date.now() < startWait + 4000) {
      const m = measureDirDiskBytes(dest)
      if (m.fileNames.some((n) => n.includes('.zippart-')) && m.totalBytes >= 32 * 1024) break
      await new Promise((r) => setTimeout(r, 15))
    }

    await engine.pauseJob(job.id)
    await waitForStatus(engine, job.id, ['Paused'])
    expect(fs.existsSync(stateFile)).toBe(true)

    await engine.cancelJob(job.id)
    expect(engine.get(job.id)?.status).toBe('Cancelled')
    expect(measureDirDiskBytes(dest).fileNames).toEqual(['unrelated.txt'])
    expect(fs.readFileSync(path.join(dest, 'unrelated.txt'), 'utf8')).toBe('SAFE')
  }, 15000)
})
