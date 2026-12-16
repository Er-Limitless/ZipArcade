/**
 * Tests for Streaming RAR5 / RAR4 simultaneous download + extraction,
 * 1x footprint cleanup, solid RAR fallback, and HTTP Range Pause/Resume.
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as http from 'http'
import { AddressInfo } from 'net'

const mockSettingsStore: Record<string, string> = {
  autoResumeInterrupted: 'false',
  autoResumeDelaySeconds: '5',
  maxConcurrent: '2',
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
        return undefined
      },
      run: (...args: any[]) => {
        if (sql.includes('INTO settings')) {
          mockSettingsStore[args[0]] = String(args[1])
        } else if (sql.includes('INTO downloads')) {
          mockJobsStore.set(args[0], {
            id: args[0], url: args[1], destination: args[2], name: args[3], status: args[4]
          })
        } else if (sql.includes('DELETE FROM downloads WHERE id')) {
          mockJobsStore.delete(args[0])
        }
        return { changes: 1 }
      }
    }),
    exec: jest.fn(),
    pragma: jest.fn(),
  }
  return {
    __esModule: true,
    default: () => mockDb,
    getDB: () => mockDb,
    initDB: jest.fn(),
    addHistoryEvent: jest.fn(),
  }
})

import { StreamingRarBatchSession } from '../../electron/engine/rarStreamExtractor'
import { DownloadEngine } from '../../electron/engine/downloader'

function crc32(buf: Buffer): number {
  let c = -1
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let j = 0; j < 8; j++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
    }
  }
  return (c ^ -1) >>> 0
}

function vint(n: number): Buffer {
  const out: number[] = []
  let v = BigInt(n)
  do {
    let b = Number(v & 0x7fn)
    v >>= 7n
    if (v > 0n) b |= 0x80
    out.push(b)
  } while (v > 0n)
  return Buffer.from(out)
}

function rar5Block(body: Buffer): Buffer {
  const s = vint(body.length)
  const f = Buffer.concat([s, body])
  const c = Buffer.alloc(4)
  c.writeUInt32LE(crc32(f), 0)
  return Buffer.concat([c, f])
}

function buildRar5Archive(files: Array<{ name: string; content: Buffer }>, solid = false): Buffer {
  const sig = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00])
  const mainHdr = rar5Block(Buffer.concat([vint(1), vint(0), vint(solid ? 0x0004 : 0)]))
  const blocks: Buffer[] = [sig, mainHdr]

  for (let idx = 0; idx < files.length; idx++) {
    const f = files[idx]
    const fn = Buffer.from(f.name, 'utf8')
    const dc = Buffer.alloc(4)
    dc.writeUInt32LE(crc32(f.content), 0)
    const fh = rar5Block(Buffer.concat([
      vint(2),
      vint(0x02),
      vint(f.content.length),
      vint(0x04),
      vint(f.content.length),
      vint(0x20),
      dc,
      // In RAR5, File 0 starts the dictionary (compInfo solid bit 0); File 1+ sets solid continuation bit 0x40
      vint(solid && idx > 0 ? 0x40 : 0),
      vint(0),
      vint(fn.length),
      fn
    ]))
    blocks.push(fh, f.content)
  }

  blocks.push(rar5Block(Buffer.concat([vint(5), vint(0), vint(0)])))
  return Buffer.concat(blocks)
}

function rar4Block(type: number, flags: number, bodyAfter7: Buffer): Buffer {
  const size = 7 + bodyAfter7.length
  const buf = Buffer.alloc(size)
  buf[2] = type
  buf.writeUInt16LE(flags, 3)
  buf.writeUInt16LE(size, 5)
  bodyAfter7.copy(buf, 7)
  buf.writeUInt16LE(crc32(buf.subarray(2)) & 0xffff, 0)
  return buf
}

function buildRar4Archive(files: Array<{ name: string; content: Buffer }>): Buffer {
  const sig = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00])
  const main = rar4Block(0x73, 0x0000, Buffer.alloc(6))
  const parts: Buffer[] = [sig, main]

  for (const f of files) {
    const fn = Buffer.from(f.name, 'utf8')
    const fb = Buffer.alloc(25 + fn.length)
    fb.writeUInt32LE(f.content.length, 0)
    fb.writeUInt32LE(f.content.length, 4)
    fb[8] = 2
    fb.writeUInt32LE(crc32(f.content), 9)
    fb[17] = 29
    fb[18] = 0x30 // Store
    fb.writeUInt16LE(fn.length, 19)
    fb.writeUInt32LE(0x20, 21)
    fn.copy(fb, 25)
    parts.push(rar4Block(0x74, 0x8000, fb), f.content)
  }

  parts.push(Buffer.from([0xc4, 0x3d, 0x7b, 0x00, 0x40, 0x07, 0x00]))
  return Buffer.concat(parts)
}

async function waitForJobStatus(engine: DownloadEngine, jobId: string, targetStatus: string, timeoutMs = 10000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const job = engine.get(jobId)
    if (job?.status === targetStatus) return
    if (job?.status === 'Error' && targetStatus !== 'Error') {
      throw new Error(`Job entered Error state: ${job.message}`)
    }
    await new Promise(r => setTimeout(r, 30))
  }
  throw new Error(`Timed out waiting for ${targetStatus} (status=${engine.get(jobId)?.status})`)
}

describe('Streaming RAR Extraction (Simultaneous Download + Unpack)', () => {
  let tmpRoot: string

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rar-stream-test-'))
    mockJobsStore.clear()
  })

  afterEach(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
  })

  test('extracts early RAR5 batches to disk WHILE later entries are still streaming and cleans batch temps', async () => {
    const f1 = Buffer.from('Alpha-Payload-'.repeat(300))
    const f2 = Buffer.from('Beta-Payload-'.repeat(300))
    const f3 = Buffer.from('Gamma-Payload-'.repeat(300))
    const archive = buildRar5Archive([
      { name: 'GameDir/alpha.txt', content: f1 },
      { name: 'GameDir/beta.bin', content: f2 },
      { name: 'GameDir/sub/gamma.txt', content: f3 },
    ])

    const dest = path.join(tmpRoot, 'rar5-live')
    const session = new StreamingRarBatchSession({
      destDir: dest,
      batchThresholdBytes: 3000, // Force early batch flush right after f1
    })

    // Feed first ~60% of archive (f1 complete + start of f2, well before f3 arrives!)
    const splitPoint = Math.floor(archive.length * 0.6)
    for (let i = 0; i < splitPoint; i += 257) {
      await session.feedChunk(archive.subarray(i, Math.min(splitPoint, i + 257)))
    }
    // Give tar.exe background extraction a moment while the download is still mid-stream
    await new Promise(r => setTimeout(r, 400))

    // Key check: alpha.txt is ALREADY extracted on disk BEFORE f3 was even sent!
    expect(fs.existsSync(path.join(dest, 'GameDir/alpha.txt'))).toBe(true)
    expect(fs.readFileSync(path.join(dest, 'GameDir/alpha.txt')).equals(f1)).toBe(true)
    expect(fs.existsSync(path.join(dest, 'GameDir/sub/gamma.txt'))).toBe(false)

    // Feed remaining chunks and finalize
    for (let i = splitPoint; i < archive.length; i += 257) {
      await session.feedChunk(archive.subarray(i, Math.min(archive.length, i + 257)))
    }
    await session.finalizeAll()

    expect(fs.readFileSync(path.join(dest, 'GameDir/beta.bin')).equals(f2)).toBe(true)
    expect(fs.readFileSync(path.join(dest, 'GameDir/sub/gamma.txt')).equals(f3)).toBe(true)
    expect(session.extractedFiles).toBe(3)
    expect(fs.existsSync(path.join(dest, '.zadl_rar_dl.part'))).toBe(false)
    expect(fs.existsSync(path.join(dest, '.zadl_rar_ext.rar'))).toBe(false)
    expect(fs.existsSync(path.join(dest, '.zadl_rar_state.json'))).toBe(false)
  })

  test('supports RAR4 streaming extraction with fragmented chunks', async () => {
    const f1 = Buffer.from('RAR4 File One Data '.repeat(120))
    const f2 = Buffer.from('RAR4 File Two Data '.repeat(120))
    const archive = buildRar4Archive([
      { name: 'doc1.txt', content: f1 },
      { name: 'nested/doc2.txt', content: f2 },
    ])

    const dest = path.join(tmpRoot, 'rar4-live')
    const session = new StreamingRarBatchSession({
      destDir: dest,
      batchThresholdBytes: 1500,
    })

    for (let i = 0; i < archive.length; i += 37) {
      await session.feedChunk(archive.subarray(i, Math.min(archive.length, i + 37)))
    }
    await session.finalizeAll()

    expect(fs.readFileSync(path.join(dest, 'doc1.txt')).equals(f1)).toBe(true)
    expect(fs.readFileSync(path.join(dest, 'nested/doc2.txt')).equals(f2)).toBe(true)
  })

  test('Pause & Resume over HTTP Range resumes streaming RAR5 seamlessly and removes archive', async () => {
    const partA = Buffer.alloc(64 * 1024, 'A')
    const partB = Buffer.alloc(64 * 1024, 'B')
    const archive = buildRar5Archive([
      { name: 'MyGame/partA.bin', content: partA },
      { name: 'MyGame/partB.bin', content: partB },
    ])

    let pauseTriggered = false
    const dest = path.join(tmpRoot, 'http-rar-resume')

    const srv = http.createServer((req, res) => {
      const range = req.headers['range']
      if (range) {
        const m = range.match(/bytes=(\d+)-/)
        const start = m ? parseInt(m[1], 10) : 0
        const slice = archive.subarray(start)
        res.writeHead(206, {
          'Content-Type': 'binary/octet-stream',
          'Content-Range': `bytes ${start}-${archive.length - 1}/${archive.length}`,
          'Content-Length': String(slice.length),
          'Content-Disposition': 'attachment; filename="MyGame-AnkerGames.rar"'
        })
        res.end(slice)
      } else {
        res.writeHead(200, {
          'Content-Type': 'binary/octet-stream',
          'Content-Length': String(archive.length),
          'Content-Disposition': 'attachment; filename="MyGame-AnkerGames.rar"'
        })
        // Trickle slowly in two halves so test can pause cleanly mid-stream
        res.write(archive.subarray(0, 48 * 1024))
        const t = setTimeout(() => {
          if (!res.destroyed) res.end(archive.subarray(48 * 1024))
        }, 1200)
        res.on('close', () => clearTimeout(t))
      }
    })

    await new Promise<void>(r => srv.listen(0, '127.0.0.1', r))
    const { port } = srv.address() as AddressInfo

    const engine = new DownloadEngine(() => {}, () => {})
    const job = await engine.addJob(`http://127.0.0.1:${port}/download/ag1.rar`, dest, 'MyGame', {
      status: 'Queued',
      remoteFilename: 'MyGame-AnkerGames.rar',
      downloadBytes: archive.length,
      payloadBytes: partA.length + partB.length,
      estimateNote: 'No ZIP end-of-central-directory record found. This may be a non-ZIP or an unsupported archive format.'
    })

    await engine.startJob(job.id)
    // Wait until .zadl_rar_state.json exists & partial bytes written, then pause
    for (let i = 0; i < 40; i++) {
      if (fs.existsSync(path.join(dest, '.zadl_rar_dl.part')) && fs.statSync(path.join(dest, '.zadl_rar_dl.part')).size > 1000) {
        await engine.pauseJob(job.id)
        pauseTriggered = true
        break
      }
      await new Promise(r => setTimeout(r, 30))
    }

    expect(pauseTriggered).toBe(true)
    await waitForJobStatus(engine, job.id, 'Paused')

    // Now resume from exact partial byte offset via HTTP 206
    await engine.resumeJob(job.id, true)
    await waitForJobStatus(engine, job.id, 'Completed')

    expect(fs.readFileSync(path.join(dest, 'MyGame/partA.bin')).equals(partA)).toBe(true)
    expect(fs.readFileSync(path.join(dest, 'MyGame/partB.bin')).equals(partB)).toBe(true)
    // Verify 1x disk footprint (no .rar or temp files left on disk!)
    expect(fs.existsSync(path.join(dest, 'MyGame-AnkerGames.rar'))).toBe(false)
    expect(fs.existsSync(path.join(dest, '.zadl_rar_dl.part'))).toBe(false)
    expect(fs.existsSync(path.join(dest, '.zadl_rar_state.json'))).toBe(false)

    await new Promise<void>(r => srv.close(() => r()))
  })

  test('falls back smoothly for Solid RAR5 without losing bytes, extracts on completion, and deletes archive', async () => {
    const f1 = Buffer.from('Solid-File-1-'.repeat(200))
    const solidArchive = buildRar5Archive([{ name: 'SolidGame/main.dat', content: f1 }], true)
    const dest = path.join(tmpRoot, 'rar5-solid')

    const srv = http.createServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'binary/octet-stream',
        'Content-Length': String(solidArchive.length),
        'Content-Disposition': 'attachment; filename="SolidGame.rar"'
      })
      res.end(solidArchive)
    })

    await new Promise<void>(r => srv.listen(0, '127.0.0.1', r))
    const { port } = srv.address() as AddressInfo

    const engine = new DownloadEngine(() => {}, () => {})
    const job = await engine.addJob(`http://127.0.0.1:${port}/download/solid`, dest, 'SolidGame', {
      status: 'Queued',
      remoteFilename: 'SolidGame.rar',
      downloadBytes: solidArchive.length,
      payloadBytes: f1.length,
      estimateNote: 'No ZIP end-of-central-directory record found.'
    })

    await engine.startJob(job.id)
    await waitForJobStatus(engine, job.id, 'Completed')

    expect(fs.readFileSync(path.join(dest, 'SolidGame/main.dat')).equals(f1)).toBe(true)
    expect(fs.existsSync(path.join(dest, 'SolidGame.rar'))).toBe(false)

    await new Promise<void>(r => srv.close(() => r()))
  })
})
