/**
 * Tests for selective download link filtering & Force Resume / Auto-Resume engine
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
        } else if (sql.includes('DELETE FROM downloads WHERE status IN')) {
          for (const [id, j] of Array.from(mockJobsStore.entries())) {
            if (['Completed', 'Cancelled', 'Failed', 'Error'].includes(j.status)) {
              mockJobsStore.delete(id)
            }
          }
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

import { isDirectDownloadUrl } from '../../electron/engine/clipboardMonitor'
import { DownloadEngine } from '../../electron/engine/downloader'
import { extractGameName, cleanFilenameToGameTitle, cleanPageTitleToGameTitle, isTokenOrGibberish } from '../../src/utils/format'

async function waitForJobStatus(engine: DownloadEngine, jobId: string, targetStatus: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const job = engine.get(jobId)
    if (job?.status === targetStatus) return
    if (job?.status === 'Error' && targetStatus !== 'Error') {
      throw new Error(`Job entered Error state while waiting for ${targetStatus}: ${job.message}`)
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`Timed out waiting for job ${jobId} to reach ${targetStatus} (current: ${engine.get(jobId)?.status})`)
}

describe('Selective Download URL Filtering', () => {
  test('rejects AnkerGames, SteamRip, FitGirl, and file-host webpage links', () => {
    expect(isDirectDownloadUrl('https://ankergames.net/')).toBe(false)
    expect(isDirectDownloadUrl('https://ankergames.net/game/elden-ring')).toBe(false)
    expect(isDirectDownloadUrl('https://ankergames.net/games/action?page=2')).toBe(false)
    expect(isDirectDownloadUrl('https://steamrip.com/cyberpunk-2077-free-download/')).toBe(false)
    expect(isDirectDownloadUrl('https://fitgirl-repacks.site/baldurs-gate-3/')).toBe(false)
    expect(isDirectDownloadUrl('https://gofile.io/d/AbCd123')).toBe(false)
    expect(isDirectDownloadUrl('https://pixeldrain.com/u/XyZ789')).toBe(false)
    expect(isDirectDownloadUrl('https://1fichier.com/?abcdef')).toBe(false)
    expect(isDirectDownloadUrl('https://buzzheavier.com/abcdef')).toBe(false)
    expect(isDirectDownloadUrl('https://mediafire.com/file/abcdef/file')).toBe(false)
  })

  test('accepts genuine direct archive and CDN download endpoints', () => {
    expect(isDirectDownloadUrl('https://cdn.example.com/files/Elden.Ring.zip')).toBe(true)
    expect(isDirectDownloadUrl('https://cdn.example.com/files/game.part1.rar?token=abc')).toBe(true)
    expect(isDirectDownloadUrl('https://ankergames.net/uploads/game.acpkg')).toBe(false)
    expect(isDirectDownloadUrl('https://tunnel5.dlproxy.uk/download/A4DRljL3YcU?sig=abc')).toBe(true)
    expect(isDirectDownloadUrl('https://pixeldrain.com/api/file/XyZ789?download')).toBe(true)
  })
})

describe('DownloadEngine Force Resume & Auto-Resume Behavior', () => {
  let tmpDest: string
  let server: http.Server
  let baseUrl: string
  const payload = Buffer.alloc(64 * 1024, 'Z')

  beforeAll(async () => {
    tmpDest = fs.mkdtempSync(path.join(os.tmpdir(), 'ziparcade-dl-test-'))
    server = http.createServer((req, res) => {
      const range = req.headers['range']
      if (range) {
        const m = range.match(/bytes=(\d+)-/)
        const start = m ? parseInt(m[1], 10) : 0
        const chunk = payload.subarray(start)
        res.writeHead(206, {
          'Content-Type': 'application/zip',
          'Content-Range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
          'Content-Length': String(chunk.length)
        })
        res.end(chunk)
      } else {
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': String(payload.length)
        })
        res.end(payload)
      }
    })

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo
        baseUrl = `http://127.0.0.1:${addr.port}`
        resolve()
      })
    })
  })

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
    try { fs.rmSync(tmpDest, { recursive: true, force: true }) } catch {}
  })

  test('force-resumes an Interrupted download from existing partial bytes without space error', async () => {
    mockJobsStore.clear()
    mockSettingsStore.autoResumeInterrupted = 'false'

    const engine = new DownloadEngine(() => {}, () => {})
    const fileUrl = `${baseUrl}/testgame.rar` // uses built-in HTTP range downloader
    const job = await engine.addJob(fileUrl, tmpDest, 'testgame.rar', {
      status: 'Queued',
      downloadBytes: payload.length,
      payloadBytes: payload.length,
      estimateSource: 'test'
    })

    // Simulate partial download already saved (half in legacy .nfdl to test seamless migration too)
    const legacyPartPath = path.join(tmpDest, 'testgame.rar.nfdl')
    const half = Math.floor(payload.length / 2)
    fs.writeFileSync(legacyPartPath, payload.subarray(0, half))

    ;(engine as any)._update(job.id, {
      status: 'Interrupted',
      downloadedBytes: half,
      percent: 50
    })

    await engine.resumeJob(job.id, true)
    await waitForJobStatus(engine, job.id, 'Completed')

    const updated = engine.get(job.id)
    expect(updated?.status).toBe('Completed')
    expect(updated?.percent).toBe(100)
    const finalFile = path.join(tmpDest, 'testgame.rar')
    expect(fs.existsSync(finalFile)).toBe(true)
    expect(fs.readFileSync(finalFile).length).toBe(payload.length)
  })

  test('auto-resume scheduler activates when toggled ON for Interrupted downloads and cancels cleanly when toggled OFF', async () => {
    mockJobsStore.clear()
    mockSettingsStore.autoResumeInterrupted = 'false'
    mockSettingsStore.autoResumeDelaySeconds = '5'

    const engine = new DownloadEngine(() => {}, () => {})
    const job = await engine.addJob(`${baseUrl}/autoresume.rar`, tmpDest, 'autoresume.rar', {
      status: 'Queued',
      downloadBytes: payload.length,
      payloadBytes: payload.length,
      estimateSource: 'test'
    })

    ;(engine as any)._update(job.id, {
      status: 'Interrupted',
      downloadedBytes: 1024,
      percent: 1.5
    })

    // Turn Auto-Resume ON
    mockSettingsStore.autoResumeInterrupted = 'true'
    engine.onAutoResumeSettingChanged(true)
    expect((engine as any).autoResumeTimers.has(job.id)).toBe(true)
    expect(engine.get(job.id)?.message).toContain('Auto-resuming in')

    // Turn Auto-Resume OFF -> should cancel timer cleanly
    mockSettingsStore.autoResumeInterrupted = 'false'
    engine.onAutoResumeSettingChanged(false)
    expect((engine as any).autoResumeTimers.has(job.id)).toBe(false)
  })

  test('watchdog interruption clears frozen speed, notifies UI, and pause/resume recovers from Pausing cleanly', async () => {
    mockJobsStore.clear()
    mockSettingsStore.autoResumeInterrupted = 'false'

    const events: Array<{ channel: string; payload: any }> = []
    const engine = new DownloadEngine(
      (channel, payload) => events.push({ channel, payload }),
      () => {}
    )
    const job = await engine.addJob(`${baseUrl}/stalltest.rar`, tmpDest, 'stalltest.rar', {
      status: 'Queued',
      downloadBytes: payload.length,
      payloadBytes: payload.length,
      estimateSource: 'test'
    })

    // Simulate stalled active download with stale speed
    ;(engine as any)._update(job.id, {
      status: 'Downloading',
      speedMbps: 24.5,
      downloadedBytes: 4096
    })
    ;(engine as any)._handleNetworkInterruption(job.id, 'Download interrupted due to a network issue.')

    const interrupted = engine.get(job.id)
    expect(interrupted?.status).toBe('Interrupted')
    expect(interrupted?.speedMbps).toBe(0)
    expect(interrupted?.message).toContain('network issue')
    expect(events.some(e => e.channel === 'download:interrupted')).toBe(true)

    // Simulate job stuck in 'Pausing' -> pauseJob immediately settles when no handles exist, and resumeJob recovers cleanly
    ;(engine as any)._update(job.id, { status: 'Pausing', pauseRequested: true, speedMbps: 12 })
    await engine.pauseJob(job.id)
    expect(engine.get(job.id)?.status).toBe('Paused')
    expect(engine.get(job.id)?.speedMbps).toBe(0)

    await engine.resumeJob(job.id, true)
    await waitForJobStatus(engine, job.id, 'Completed')
    expect(engine.get(job.id)?.status).toBe('Completed')
  })

  test('rejects long CDN base64/hash tokens and bare domains from becoming game titles and clears Completed/Error downloads permanently', async () => {
    const dlproxyUrl = 'https://tunnel5.dlproxy.uk/download/A4DRljL3YcUzm9Azgc_rl9x8q4j4QxtubQ_hn3ibq4JonblBbiU_SxIH-9ilUO821R52ftJdFItq25yFljleVbfW011l7mz0paaem2H33rEplCR60XS35d53JOYGG7kCGrpATlly882N-aAWQ1jBX28Q0XGWfF1v1knDOFWK2I2CHoVWZ3wpMX3NAauWD3gR_61VTQIIe81Yt1VLRCQ9T5-mnsziLcu0p2m87KXJJcBvaZ8Af0RJClsHs0LivzF7qO3uLzTRYNoICqA-OvQi1QFXOdEecV7mfnIHtZf3Sk_bLBdW1jZJeHQVh27UFUNYMQQiyVl4wQ63Is7ek5LDhGLh7ZYyx4A9c3bPznJJPPJwGW5wTPvQsQKkDZMzhV5ptJEMqd_RnAdwBnIDKBJGP1maKuaSyaUgyBkFi1lYZwE?sig=A6SnJWOj7bb9IHAINTfbHtkbYfYFMQbMTCLsT5LYUuc'
    expect(extractGameName(dlproxyUrl)).toBe('Game Download')
    expect(extractGameName('https://ankergames.net/')).toBe('Game Download')
    expect(cleanFilenameToGameTitle('A4DRljL3YcUzm9Azgc_rl9x8q4j4QxtubQ_hn3ibq4JonblBbiU')).toBe('Game Download')
    expect(cleanFilenameToGameTitle('ankergames.net')).toBe('Game Download')
    expect(cleanPageTitleToGameTitle('Elden Ring Free Download (v1.12) - AnkerGames')).toBe('Elden Ring')
    expect(isTokenOrGibberish('A4DRljL3YcUzm9Azgc_rl9x8q4j4QxtubQ-9ilUO821R')).toBe(true)
    expect(extractGameName('https://cdn.example.com/Elden.Ring.v1.12-AnkerGames.zip')).toBe('Elden Ring')
    expect(extractGameName('https://ankergames.net/game/cyberpunk-2077')).toBe('Cyberpunk 2077')

    mockJobsStore.clear()
    const engine = new DownloadEngine(() => {}, () => {})
    const j1 = await engine.addJob(`${baseUrl}/done.rar`, tmpDest, 'done.rar', { status: 'Completed' })
    const j2 = await engine.addJob(`${baseUrl}/err.rar`, tmpDest, 'err.rar', { status: 'Error' })
    const j3 = await engine.addJob(`${baseUrl}/queued.rar`, tmpDest, 'queued.rar', { status: 'Queued' })

    expect(engine.getAll().length).toBe(3)
    await engine.clearCompleted()
    expect(engine.get(j1.id)).toBeUndefined()
    expect(engine.get(j2.id)).toBeUndefined()
    expect(engine.get(j3.id)?.status).toBe('Queued')
    expect(mockJobsStore.has(j1.id)).toBe(false)
    expect(mockJobsStore.has(j2.id)).toBe(false)
  })

  test('routes extensionless RAR proxy URL directly to HTTP downloader, preserves .rar filename, and never falsifies network interruption', async () => {
    mockJobsStore.clear()
    mockSettingsStore.autoResumeInterrupted = 'false'

    const rarServer = http.createServer((req, res) => {
      if (req.url === '/download/ag1.rar_token') {
        res.writeHead(302, { Location: '/blob/watchdogs2' })
        res.end()
        return
      }
      if (req.url === '/blob/watchdogs2') {
        res.writeHead(200, {
          'Content-Type': 'binary/octet-stream',
          'Content-Length': String(payload.length),
          'Content-Disposition': 'attachment; filename="Watch-Dogs-2-AnkerGames.rar"'
        })
        res.end(payload)
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>(r => rarServer.listen(0, '127.0.0.1', r))
    const { port } = rarServer.address() as AddressInfo

    const engine = new DownloadEngine(() => {}, () => {})
    const startZipSpy = jest.spyOn(engine as any, '_startZipDownload')

    const job = await engine.addJob(`http://127.0.0.1:${port}/download/ag1.rar_token`, tmpDest, 'Watch Dogs 2', {
      status: 'Queued',
      remoteFilename: 'Watch-Dogs-2-AnkerGames.rar',
      downloadBytes: payload.length,
      payloadBytes: Math.round(payload.length * 1.18),
      estimateSource: 'unknown',
      estimateNote: 'No ZIP end-of-central-directory record found. This may be a non-ZIP or an unsupported archive format.'
    })

    await engine.startJob(job.id)
    await waitForJobStatus(engine, job.id, 'Completed')

    expect(startZipSpy).not.toHaveBeenCalled()
    expect(engine.get(job.id)?.status).toBe('Completed')
    const savedRar = path.join(tmpDest, 'Watch-Dogs-2-AnkerGames.rar')
    expect(fs.existsSync(savedRar)).toBe(true)
    expect(fs.statSync(savedRar).size).toBe(payload.length)

    startZipSpy.mockRestore()
    await new Promise<void>(r => rarServer.close(() => r()))
  })

  test('cancelJob deletes all partial files (.zadl and .zadl_rar_*) and prevents post-cancel overwrite', async () => {
    mockJobsStore.clear()
    const cancelDest = fs.mkdtempSync(path.join(os.tmpdir(), 'cancel-clean-'))
    const engine = new DownloadEngine(() => {}, () => {})

    const job = await engine.addJob(`${baseUrl}/cancellable.rar`, cancelDest, 'CancelGame.rar', {
      status: 'Paused',
      downloadedBytes: 2048
    })

    const zadlFile = path.join(cancelDest, 'CancelGame.rar.zadl')
    const rarPart = path.join(cancelDest, '.zadl_rar_dl.part')
    const rarState = path.join(cancelDest, '.zadl_rar_state.json')
    fs.writeFileSync(zadlFile, Buffer.alloc(2048, 'X'))
    fs.writeFileSync(rarPart, Buffer.alloc(1024, 'Y'))
    fs.writeFileSync(rarState, JSON.stringify({ version: 5 }))

    await engine.cancelJob(job.id)
    expect(engine.get(job.id)?.status).toBe('Cancelled')
    expect(engine.get(job.id)?.downloadedBytes).toBe(0)
    expect(fs.existsSync(zadlFile)).toBe(false)
    expect(fs.existsSync(rarPart)).toBe(false)
    expect(fs.existsSync(rarState)).toBe(false)

    // Ensure _handleNetworkInterruption cannot overwrite a Cancelled job back to Interrupted
    ;(engine as any)._handleNetworkInterruption(job.id, 'Late disconnect')
    expect(engine.get(job.id)?.status).toBe('Cancelled')

    try { fs.rmSync(cancelDest, { recursive: true, force: true }) } catch {}
  })
})
