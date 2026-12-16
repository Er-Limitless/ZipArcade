/**
 * Tests for the Archive Inspector (ZIP preflight)
 * 
 * Tests the core ZIP central-directory reading functionality.
 * Uses a local HTTP server with test archives, mirroring the
 * original Python test approach.
 */

import * as http from 'http'
import { EventEmitter } from 'events'
const https = require('https')
import { AddressInfo } from 'net'
import { inspectRemote } from '../../electron/engine/archiveInspector'

// Minimal ZIP builder for tests
function buildZip(files: Array<{ name: string; content: Buffer }>): Buffer {
  const parts: Buffer[] = []
  const centralDir: Buffer[] = []
  let offset = 0

  for (const file of files) {
    const nameBytes = Buffer.from(file.name, 'utf8')
    const content = file.content

    // Local file header
    const localHeader = Buffer.alloc(30 + nameBytes.length)
    localHeader.writeUInt32LE(0x04034b50, 0) // signature
    localHeader.writeUInt16LE(20, 4) // version needed
    localHeader.writeUInt16LE(0, 6) // flags
    localHeader.writeUInt16LE(0, 8) // compression (stored)
    localHeader.writeUInt16LE(0, 10) // mod time
    localHeader.writeUInt16LE(0, 12) // mod date
    localHeader.writeUInt32LE(0, 14) // crc32 (not computed in test)
    localHeader.writeUInt32LE(content.length, 18) // compressed size
    localHeader.writeUInt32LE(content.length, 22) // uncompressed size
    localHeader.writeUInt16LE(nameBytes.length, 26) // name length
    localHeader.writeUInt16LE(0, 28) // extra length
    nameBytes.copy(localHeader, 30)

    // Central directory entry
    const cdEntry = Buffer.alloc(46 + nameBytes.length)
    cdEntry.writeUInt32LE(0x02014b50, 0) // cd signature
    cdEntry.writeUInt16LE(20, 4) // version made by
    cdEntry.writeUInt16LE(20, 6) // version needed
    cdEntry.writeUInt16LE(0, 8) // flags
    cdEntry.writeUInt16LE(0, 10) // compression
    cdEntry.writeUInt16LE(0, 12) // mod time
    cdEntry.writeUInt16LE(0, 14) // mod date
    cdEntry.writeUInt32LE(0, 16) // crc32
    cdEntry.writeUInt32LE(content.length, 20) // compressed size
    cdEntry.writeUInt32LE(content.length, 24) // uncompressed size
    cdEntry.writeUInt16LE(nameBytes.length, 28) // name length
    cdEntry.writeUInt16LE(0, 30) // extra length
    cdEntry.writeUInt16LE(0, 32) // comment length
    cdEntry.writeUInt16LE(0, 34) // disk start
    cdEntry.writeUInt16LE(0, 36) // int attribs
    cdEntry.writeUInt32LE(0, 38) // ext attribs
    cdEntry.writeUInt32LE(offset, 42) // local header offset
    nameBytes.copy(cdEntry, 46)

    centralDir.push(cdEntry)
    parts.push(localHeader, content)
    offset += localHeader.length + content.length
  }

  const cdBuffer = Buffer.concat(centralDir)
  const cdOffset = offset

  // End of central directory record
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0) // signature
  eocd.writeUInt16LE(0, 4) // disk number
  eocd.writeUInt16LE(0, 6) // start disk
  eocd.writeUInt16LE(files.length, 8) // entries on disk
  eocd.writeUInt16LE(files.length, 10) // total entries
  eocd.writeUInt32LE(cdBuffer.length, 12) // cd size
  eocd.writeUInt32LE(cdOffset, 16) // cd offset
  eocd.writeUInt16LE(0, 20) // comment length

  return Buffer.concat([...parts, cdBuffer, eocd])
}

class RangeServer {
  private server: http.Server
  private data: Buffer = Buffer.alloc(0)
  private rangesEnabled = true

  constructor() {
    this.server = http.createServer((req, res) => {
      if (req.url?.endsWith('/manifest.json')) {
        res.writeHead(404)
        res.end()
        return
      }

      const rangeHeader = req.headers['range']
      if (rangeHeader && this.rangesEnabled) {
        const match = rangeHeader.match(/bytes=(\d*)(-(\d*))/)
        if (!match) {
          res.writeHead(400)
          res.end()
          return
        }
        let start: number
        let end: number
        if (!match[1] && match[3]) {
          // bytes=-N suffix form
          start = Math.max(0, this.data.length - parseInt(match[3], 10))
          end = this.data.length - 1
        } else if (match[1] && match[3]) {
          start = parseInt(match[1], 10)
          end = Math.min(parseInt(match[3], 10), this.data.length - 1)
        } else {
          res.writeHead(400); res.end(); return
        }
        const slice = this.data.slice(start, end + 1)
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${this.data.length}`,
          'Content-Length': slice.length,
          'Content-Type': 'application/zip'
        })
        res.end(slice)
        return
      }

      res.writeHead(200, {
        'Content-Length': this.data.length,
        'Content-Type': 'application/zip'
      })
      res.end(this.data)
    })
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    const { port } = this.server.address() as AddressInfo
    return `http://127.0.0.1:${port}`
  }

  stop(): Promise<void> {
    return new Promise((resolve, reject) =>
      this.server.close((err) => err ? reject(err) : resolve())
    )
  }

  setData(data: Buffer) { this.data = data }
  setRangesEnabled(enabled: boolean) { this.rangesEnabled = enabled }
}

describe('Archive Inspector', () => {
  let server: RangeServer
  let baseUrl: string
  const FILES = [
    { name: 'game/data.bin', content: Buffer.alloc(100_000) },
    { name: 'game/readme.txt', content: Buffer.from('hello world') },
  ]
  const EXPECTED_PAYLOAD = 100_000 + 11

  beforeAll(async () => {
    server = new RangeServer()
    baseUrl = await server.start()
    server.setData(buildZip(FILES))
  })

  afterAll(() => server.stop())

  afterEach(() => {
    server.setRangesEnabled(true)
  })

  test('reads exact payload from ZIP central directory', async () => {
    const result = await inspectRemote(`${baseUrl}/game.zip`)
    expect(result.payloadBytes).toBe(EXPECTED_PAYLOAD)
    expect(result.filesCount).toBe(2)
    expect(result.source).toBe('ZIP central directory')
  })

  test('reports download size even when range not supported', async () => {
    server.setRangesEnabled(false)
    const result = await inspectRemote(`${baseUrl}/game.zip`)
    expect(result.payloadBytes).toBeNull()
    expect(result.downloadBytes).toBeGreaterThan(0)
    expect(result.source).toBe('unknown')
  })

  test('returns unknown for non-ZIP content', async () => {
    server.setData(Buffer.from('This is not a ZIP file at all'))
    const result = await inspectRemote(`${baseUrl}/notazip.dat`)
    expect(result.payloadBytes).toBeNull()
    server.setData(buildZip(FILES)) // restore
  })

  test('handles invalid URL gracefully', async () => {
    const result = await inspectRemote('not-a-url')
    expect(result.payloadBytes).toBeNull()
    expect(result.note).toBeTruthy()
  })

  test('handles non-http scheme', async () => {
    const result = await inspectRemote('ftp://example.com/file.zip')
    expect(result.payloadBytes).toBeNull()
  })

  test('does not probe AntiCompress manifest.json and flags .acpkg as unsupported', async () => {
    let manifestProbed = false
    const testServer = http.createServer((req, res) => {
      if (req.url?.includes('manifest.json')) {
        manifestProbed = true
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ total_size: 999_999, files: [{ path: 'a' }] }))
        return
      }
      res.writeHead(404); res.end()
    })
    await new Promise<void>(r => testServer.listen(0, '127.0.0.1', r))
    const { port } = testServer.address() as AddressInfo
    const mUrl = `http://127.0.0.1:${port}`

    const dirRes = await inspectRemote(`${mUrl}/pkg`)
    expect(manifestProbed).toBe(false)
    expect(dirRes.source).toBe('unknown')

    const acpkgRes = await inspectRemote(`${mUrl}/game.acpkg`)
    expect(manifestProbed).toBe(false)
    expect(acpkgRes.source).toBe('unsupported')
    expect(acpkgRes.note).toContain('.acpkg')

    await new Promise<void>((r, j) => testServer.close(e => e ? j(e) : r()))
  })

  test('skips manifest probe on /download/ routes, follows relative redirect, deduplicates concurrent calls, and extracts Content-Disposition', async () => {
    const zipData = buildZip(FILES)
    let tailHits = 0
    let manifestHits = 0

    const cdnServer = http.createServer((req, res) => {
      if (req.url?.includes('/manifest.json')) {
        manifestHits++
        res.writeHead(200, { 'Content-Type': 'binary/octet-stream' })
        res.end(zipData)
        return
      }
      if (req.url === '/download/ag1.token') {
        res.writeHead(302, { Location: '/cdn-blob/file' })
        res.end()
        return
      }
      if (req.url === '/cdn-blob/file') {
        const rangeHeader = req.headers['range']
        if (req.method === 'HEAD') {
          res.writeHead(405)
          res.end()
          return
        }
        if (rangeHeader) {
          tailHits++
          const m = rangeHeader.match(/bytes=(\d*)-(\d*)/)
          let start = 0
          let end = zipData.length - 1
          if (m) {
            if (m[1] === '' && m[2]) {
              start = Math.max(0, zipData.length - parseInt(m[2], 10))
            } else {
              start = m[1] ? parseInt(m[1], 10) : 0
              end = m[2] ? Math.min(zipData.length - 1, parseInt(m[2], 10)) : zipData.length - 1
            }
          }
          const slice = zipData.subarray(start, end + 1)
          res.writeHead(206, {
            'Content-Type': 'binary/octet-stream',
            'Content-Range': `bytes ${start}-${end}/${zipData.length}`,
            'Content-Length': String(slice.length),
            'Content-Disposition': 'attachment; filename="FINAL-FANTASY-VII-AnkerGames.zip"'
          })
          res.end(slice)
          return
        }
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>(r => cdnServer.listen(0, '127.0.0.1', r))
    const { port } = cdnServer.address() as AddressInfo
    const targetUrl = `http://127.0.0.1:${port}/download/ag1.token`

    const [r1, r2] = await Promise.all([
      inspectRemote(targetUrl, 'https://ankergames.net/'),
      inspectRemote(targetUrl, 'https://ankergames.net/')
    ])

    expect(manifestHits).toBe(0)
    // Simultaneous callers should share a single in-flight inspection (2 range requests: tail + CD)
    expect(tailHits).toBe(2)
    expect(r1.filename).toBe('FINAL-FANTASY-VII-AnkerGames.zip')
    expect(r1.downloadBytes).toBe(zipData.length)
    expect(r1.payloadBytes).toBe(FILES.reduce((s, f) => s + f.content.length, 0))
    expect(r2.filename).toBe('FINAL-FANTASY-VII-AnkerGames.zip')
    expect(r2.downloadBytes).toBe(zipData.length)

    await new Promise<void>((r, j) => cdnServer.close(e => e ? j(e) : r()))
  })

  test('falls back to explicit positive range when suffix range is rejected and provides estimatedPayloadBytes for RAR', async () => {
    const zipData = buildZip(FILES)
    const positiveOnlyServer = http.createServer((req, res) => {
      if (req.url === '/pos-zip/file.zip') {
        if (req.method === 'HEAD') {
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Length': String(zipData.length),
            'Content-Disposition': 'attachment; filename="PositiveRange-AnkerGames.zip"'
          })
          res.end()
          return
        }
        const rangeHeader = req.headers['range'] || ''
        if (rangeHeader.startsWith('bytes=-')) {
          res.writeHead(400)
          res.end()
          return
        }
        const m = rangeHeader.match(/bytes=(\d+)-(\d+)/)
        if (m) {
          const start = parseInt(m[1], 10)
          const end = Math.min(zipData.length - 1, parseInt(m[2], 10))
          const slice = zipData.subarray(start, end + 1)
          res.writeHead(206, {
            'Content-Type': 'application/zip',
            'Content-Range': `bytes ${start}-${end}/${zipData.length}`,
            'Content-Length': String(slice.length)
          })
          res.end(slice)
          return
        }
      }
      if (req.url === '/rar/game.rar') {
        const rarBuf = Buffer.from('Rar!\x1a\x07\x01\x00' + 'X'.repeat(1000))
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'Content-Length': String(rarBuf.length) })
          res.end()
          return
        }
        res.writeHead(200, { 'Content-Length': String(rarBuf.length) })
        res.end(rarBuf)
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>(r => positiveOnlyServer.listen(0, '127.0.0.1', r))
    const { port } = positiveOnlyServer.address() as AddressInfo

    const posRes = await inspectRemote(`http://127.0.0.1:${port}/pos-zip/file.zip`)
    expect(posRes.downloadBytes).toBe(zipData.length)
    expect(posRes.payloadBytes).toBe(FILES.reduce((s, f) => s + f.content.length, 0))
    expect(posRes.filename).toBe('PositiveRange-AnkerGames.zip')

    const rarRes = await inspectRemote(`http://127.0.0.1:${port}/rar/game.rar`)
    expect(rarRes.payloadBytes).toBeNull()
    expect(rarRes.downloadBytes).toBe(1008)
    expect(rarRes.estimatedPayloadBytes).toBe(Math.round(1008 * 1.18))

    await new Promise<void>((r, j) => positiveOnlyServer.close(e => e ? j(e) : r()))
  })
})

describe('URL validation', () => {
  test('rejects empty string', async () => {
    const result = await inspectRemote('')
    expect(result.payloadBytes).toBeNull()
  })

  test('accepts valid https url', async () => {
    const spy = jest.spyOn(https, 'request').mockImplementation((...args: any[]) => {
      const cb = typeof args[1] === 'function' ? args[1] : args[2]
      const req: any = new EventEmitter()
      req.end = () => {
        const res: any = new EventEmitter()
        res.statusCode = 404
        res.headers = {}
        res.resume = () => {}
        cb?.(res)
        res.emit('end')
      }
      req.destroy = () => {}
      req.setTimeout = () => {}
      return req
    })
    try {
      const result = await inspectRemote('https://example.com/nonexistent.zip')
      expect(result).toBeDefined()
      expect(typeof result.note).toBe('string')
      expect(spy).toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})

describe('extractGameTitleFromFilename', () => {
  const { extractGameTitleFromFilename } = require('../../electron/engine/archiveInspector')

  test('cleans Townscaper-AnkerGames.zip', () => {
    expect(extractGameTitleFromFilename('Townscaper-AnkerGames.zip')).toBe('Townscaper')
  })

  test('cleans FitGirl and DODI repacks', () => {
    expect(extractGameTitleFromFilename('Cyberpunk.2077.v2.1-FitGirl.rar')).toBe('Cyberpunk 2077')
    expect(extractGameTitleFromFilename('Hogwarts_Legacy_DODI_Repack.7z')).toBe('Hogwarts Legacy')
  })

  test('cleans scene releases with underscores, build numbers, and Roman numerals', () => {
    expect(extractGameTitleFromFilename('Grand_Theft_Auto_V_Build.3095_Portable.zip')).toBe('Grand Theft Auto V')
    expect(extractGameTitleFromFilename('FINAL-FANTASY-VII-AnkerGames.zip')).toBe('Final Fantasy VII')
  })
})

