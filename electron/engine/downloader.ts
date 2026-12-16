/**
 * Zip Arcade Download Engine
 *
 * Manages all downloads: built-in independent ZIP/ZIP64 streaming extractor
 * (with HTTP Range & sequential stream support), simultaneous RAR streaming,
 * and built-in HTTP Range download engine for other binary/archive files.
 *
 * Features:
 * - ZIP central-directory preflight via HTTP Range
 * - Independent streaming ZIP/ZIP64 extraction with pause/resume/cancel & CRC32 check
 * - Storage estimation accounting for existing partial downloads
 * - Auto-reconnect & Force Auto-Resume scheduler on network interruptions
 */

import { EventEmitter } from 'events'
import * as fs from 'fs'
import * as path from 'path'
import * as https from 'https'
import * as http from 'http'
import * as crypto from 'crypto'
import * as dns from 'dns'
import * as net from 'net'
import { app } from 'electron'
import { getDB, addHistoryEvent } from '../db/schema'
import { inspectRemote } from './archiveInspector'
import {
  ZipStreamExtractor,
  ZipExtractionError,
  ZipExtractionProgress,
  extractLocalZipFile,
  cleanupZipTempFiles
} from './zipStreamExtractor'
import {
  StreamingRarBatchSession,
  RAR4_SIG,
  RAR5_SIG,
  extractRarArchiveFile,
  cleanupRarTempFiles
} from './rarStreamExtractor'

export type DownloadStatus =
  | 'Queued'
  | 'Inspecting'
  | 'Starting'
  | 'Downloading'
  | 'Pausing'
  | 'Paused'
  | 'Interrupted'
  | 'Extracting'
  | 'Verifying'
  | 'Completed'
  | 'Cancelled'
  | 'Failed'
  | 'Error'

export interface DownloadJob {
  id: string
  url: string
  destination: string
  name: string
  status: DownloadStatus
  gameId?: string
  gameTitle?: string
  coverUrl?: string
  backgroundUrl?: string
  trailerUrl?: string
  payloadBytes?: number
  downloadBytes?: number
  downloadedBytes: number
  verifiedBytes?: number
  activeBytes?: number
  filesCount?: number
  estimateSource: string
  estimateNote: string
  percent: number
  speedMbps: number
  etaSeconds?: number
  etaReliable?: boolean
  message: string
  pauseRequested: boolean
  freeSpaceAtStart?: number
  workers: number
  sha256?: string
  sourceDomain?: string
  referrer?: string
  remoteFilename?: string
  queuePosition: number
  createdAt: number
  updatedAt: number
  completedAt?: number
  // Runtime-only (not persisted)
  _zipExtractor?: ZipStreamExtractor
  _abortController?: AbortController
  _pausePromise?: Promise<void>
  _partialPath?: string
  _resumeOffset?: number
  _interruptedByWatchdog?: boolean
  _httpFallbackAttempted?: boolean
  _cancelRequested?: boolean
}

type Sender = (channel: string, ...args: unknown[]) => void
type NotifFn = (title: string, body: string) => void

const DEFAULT_MAX_ACTIVE = 2

export class DownloadEngine extends EventEmitter {
  private jobs: Map<string, DownloadJob> = new Map()
  private sender: Sender
  private notif: NotifFn
  private autoResumeTimers: Map<string, NodeJS.Timeout> = new Map()
  private autoResumeAttempts: Map<string, number> = new Map()
  private lastActivityAt: Map<string, number> = new Map()
  private stallCheckInFlight: Set<string> = new Set()
  private stallWatcherId: NodeJS.Timeout | null = null
  private pauseForceTimers: Map<string, NodeJS.Timeout> = new Map()
  private notifiedDropIds: Set<string> = new Set()

  constructor(sender: Sender, notif: NotifFn) {
    super()
    this.sender = sender
    this.notif = notif
    this._loadFromDB()
  }

  // ── Persistence ──────────────────────────────────────────────────────────

  private _loadFromDB(): void {
    try {
      const db = getDB()
      const rows = db.prepare('SELECT * FROM downloads ORDER BY queue_position ASC, created_at DESC').all() as any[]
      for (const row of rows) {
        const job = this._rowToJob(row)
        this._reconstructZipProgressFromState(job)
        this.jobs.set(job.id, job)
      }
    } catch (e) {
      console.error('[Engine] Failed to load jobs from DB:', e)
    }
  }

  private _rowToJob(row: any): DownloadJob {
    return {
      id: row.id,
      url: row.url,
      destination: row.destination,
      name: row.name,
      status: row.status as DownloadStatus,
      gameId: row.game_id || undefined,
      gameTitle: row.game_title || undefined,
      coverUrl: row.cover_url || undefined,
      backgroundUrl: row.background_url || undefined,
      trailerUrl: row.trailer_url || undefined,
      payloadBytes: row.payload_bytes ?? undefined,
      downloadBytes: row.download_bytes ?? undefined,
      downloadedBytes: row.downloaded_bytes ?? 0,
      verifiedBytes: row.verified_bytes ?? 0,
      activeBytes: row.active_bytes ?? 0,
      filesCount: row.files_count ?? undefined,
      estimateSource: row.estimate_source ?? 'unknown',
      estimateNote: row.estimate_note ?? '',
      percent: row.percent ?? 0,
      speedMbps: row.speed_mbps ?? 0,
      etaSeconds: row.eta_seconds ?? undefined,
      message: row.message ?? '',
      pauseRequested: !!row.pause_requested,
      freeSpaceAtStart: row.free_space_at_start ?? undefined,
      workers: row.workers ?? 16,
      sha256: row.sha256 || undefined,
      sourceDomain: row.source_domain || undefined,
      queuePosition: row.queue_position ?? 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at ?? undefined
    }
  }

  private _saveJob(job: DownloadJob): void {
    try {
      const db = getDB()
      db.prepare(`
        INSERT OR REPLACE INTO downloads (
          id, url, destination, name, status, game_id, game_title,
          cover_url, background_url, trailer_url, payload_bytes, download_bytes,
          downloaded_bytes, files_count, estimate_source, estimate_note,
          percent, speed_mbps, eta_seconds, message, pause_requested,
          free_space_at_start, workers, sha256, source_domain,
          queue_position, created_at, updated_at, completed_at,
          verified_bytes, active_bytes
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        )
      `).run(
        job.id, job.url, job.destination, job.name, job.status,
        job.gameId || null, job.gameTitle || null, job.coverUrl || null,
        job.backgroundUrl || null, job.trailerUrl || null, job.payloadBytes ?? null,
        job.downloadBytes ?? null, job.downloadedBytes, job.filesCount ?? null,
        job.estimateSource, job.estimateNote, job.percent, job.speedMbps,
        job.etaSeconds ?? null, job.message, job.pauseRequested ? 1 : 0,
        job.freeSpaceAtStart ?? null, job.workers, job.sha256 || null,
        job.sourceDomain || null, job.queuePosition,
        job.createdAt, job.updatedAt, job.completedAt ?? null,
        job.verifiedBytes ?? 0, job.activeBytes ?? 0
      )
    } catch (e) {
      console.error('[Engine] Failed to save job:', e)
    }
  }

  private _update(jobId: string, updates: Partial<DownloadJob>, persistToDb: boolean = true): void {
    const job = this.jobs.get(jobId)
    if (!job) return
    Object.assign(job, updates, { updatedAt: Date.now() / 1000 })
    if (persistToDb) {
      this._saveJob(job)
    }
    this._emit(job)
  }

  private _emit(job: DownloadJob): void {
    const safe = {
      ...job,
      _zipExtractor: undefined,
      _abortController: undefined,
      _pausePromise: undefined,
      _interruptedByWatchdog: undefined,
      _cancelRequested: undefined
    }
    this.sender('download:update', safe)
  }

  private _emitAll(): void {
    const jobs = this.getAll()
    this.sender('download:all', jobs)
  }

  // ── Public API ────────────────────────────────────────────────────────────

  getAll(): DownloadJob[] {
    return Array.from(this.jobs.values()).sort((a, b) => {
      if (a.queuePosition !== b.queuePosition) return a.queuePosition - b.queuePosition
      return b.createdAt - a.createdAt
    })
  }

  getActive(): DownloadJob[] {
    return this.getAll().filter(j => j.status === 'Downloading' || j.status === 'Extracting')
  }

  get(jobId: string): DownloadJob | undefined {
    return this.jobs.get(jobId)
  }

  async addJob(
    url: string,
    destination: string,
    name: string,
    metadata?: Partial<DownloadJob>
  ): Promise<DownloadJob> {
    // Validate URL
    let parsedUrl: URL
    try {
      parsedUrl = new URL(url)
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
        throw new Error('Only HTTP and HTTPS URLs are supported')
      }
    } catch {
      throw new Error(`Invalid URL: ${url}`)
    }

    if (this._isAcpkgUrl(url)) {
      throw new Error(
        'Unsupported format: .acpkg packages are proprietary and no longer supported. Please use a standard .zip or .rar download link.'
      )
    }

    // Prevent duplicate active downloads
    for (const job of this.jobs.values()) {
      if (job.url === url && !['Completed', 'Cancelled', 'Failed', 'Error'].includes(job.status)) {
        throw new Error('This URL is already in the queue.')
      }
    }

    const maxPos = Math.max(0, ...Array.from(this.jobs.values()).map(j => j.queuePosition))
    const now = Date.now() / 1000

    const initialStatus: DownloadStatus = metadata?.status || (metadata?.payloadBytes ? 'Queued' : 'Inspecting')

    const job: DownloadJob = {
      id: crypto.randomUUID(),
      url,
      destination: path.resolve(destination),
      name: name || this._extractName(url),
      status: initialStatus,
      estimateSource: metadata?.estimateSource || 'unknown',
      estimateNote: metadata?.estimateNote || 'Inspecting remote archive metadata…',
      downloadedBytes: 0,
      verifiedBytes: 0,
      activeBytes: 0,
      percent: 0,
      speedMbps: 0,
      message: metadata?.message ?? '',
      pauseRequested: false,
      workers: metadata?.workers ?? 16,
      queuePosition: maxPos + 1,
      sourceDomain: parsedUrl.hostname,
      createdAt: now,
      updatedAt: now,
      ...metadata
    }

    this.jobs.set(job.id, job)
    this._saveJob(job)
    this._emit(job)

    // Run preflight inspection in background if payload is not already known
    if (!job.payloadBytes) {
      this._runInspection(job.id, url)
    }

    return job
  }

  private async _runInspection(jobId: string, url: string): Promise<void> {
    try {
      const existing = this.jobs.get(jobId)
      const result = await inspectRemote(url, existing?.referrer)
      const job = this.jobs.get(jobId)
      if (!job) return

      if (['Queued', 'Inspecting'].includes(job.status)) {
        this._update(jobId, {
          status: 'Queued',
          payloadBytes: job.payloadBytes ?? result.payloadBytes ?? result.estimatedPayloadBytes ?? undefined,
          downloadBytes: job.downloadBytes ?? result.downloadBytes ?? undefined,
          filesCount: job.filesCount ?? result.filesCount ?? undefined,
          remoteFilename: job.remoteFilename ?? result.filename ?? undefined,
          estimateSource: result.source,
          estimateNote: result.note,
        })
      }
    } catch (e) {
      console.error('[Engine] Inspection failed:', e)
      const job = this.jobs.get(jobId)
      if (job && ['Queued', 'Inspecting'].includes(job.status)) {
        this._update(jobId, {
          status: 'Queued',
          estimateNote: 'Archive metadata inspection failed. Size unknown.'
        })
      }
    }
  }

  async startJob(jobId: string, force: boolean = false): Promise<void> {
    const job = this.jobs.get(jobId)
    if (!job) throw new Error('Job not found')

    if (this._isAcpkgUrl(job.url)) {
      const msg =
        'Unsupported format: .acpkg packages are proprietary and no longer supported. Please use a standard .zip or .rar download link.'
      this._update(jobId, {
        status: 'Error',
        speedMbps: 0,
        etaSeconds: undefined,
        message: msg
      })
      addHistoryEvent('error', job.name, msg, jobId)
      throw new Error(msg)
    }

    this._cancelAutoResume(jobId)

    const hasLiveHandle = Boolean(job._zipExtractor || job._abortController)
    if (['Downloading', 'Extracting'].includes(job.status) && (!force || hasLiveHandle)) {
      throw new Error('Download already running')
    }

    const maxActive = this._getMaxConcurrent()
    const activeCount = this.getActive().filter(j => j.id !== jobId).length
    if (activeCount >= maxActive) {
      throw new Error(`Maximum ${maxActive} concurrent downloads reached. Pause one first.`)
    }

    // Check free space (accounting for already downloaded partial files or resumed ZIP entries)
    try {
      fs.mkdirSync(job.destination, { recursive: true })
    } catch (e) {
      throw new Error(`Cannot create destination folder: ${e}`)
    }

    const partPath = this._getPartPath(job)
    let alreadyOnDisk = job.downloadedBytes || 0
    if (fs.existsSync(partPath)) {
      try {
        alreadyOnDisk = Math.max(alreadyOnDisk, fs.statSync(partPath).size)
      } catch {}
    }
    alreadyOnDisk = Math.max(alreadyOnDisk, this._getZipResumedDiskBytes(job))
    try {
      const rarStatePath = path.join(job.destination, '.zadl_rar_state.json')
      const rarPartPath = path.join(job.destination, '.zadl_rar_dl.part')
      if (fs.existsSync(rarStatePath)) {
        const st = JSON.parse(fs.readFileSync(rarStatePath, 'utf8'))
        const partBytes = fs.existsSync(rarPartPath) ? fs.statSync(rarPartPath).size : 0
        const prefixLen = st?.prefixHex ? Buffer.from(st.prefixHex, 'hex').length : 0
        const rarResumedBytes = (st?.batchStartOffset || 0) + Math.max(0, partBytes - prefixLen)
        alreadyOnDisk = Math.max(alreadyOnDisk, rarResumedBytes)
      }
    } catch {}

    const totalExpected = job.payloadBytes || job.downloadBytes || 0
    const remainingNeeded = Math.max(0, totalExpected - alreadyOnDisk)
    const freeBytes = this._getFreeSpace(job.destination)

    if (remainingNeeded > 0 && freeBytes !== null && freeBytes < remainingNeeded) {
      const deficit = remainingNeeded - freeBytes
      throw new Error(
        `Insufficient disk space. Need ${this._formatBytes(deficit)} more on destination drive (${this._formatBytes(freeBytes)} free, ${this._formatBytes(remainingNeeded)} remaining).`
      )
    }

    const jobRef = this.jobs.get(jobId)!
    jobRef._interruptedByWatchdog = false
    jobRef._httpFallbackAttempted = false
    jobRef._cancelRequested = false
    this.lastActivityAt.set(jobId, Date.now())
    this._ensureStallWatcher()

    this._update(jobId, {
      status: 'Starting',
      pauseRequested: false,
      message: this.autoResumeAttempts.has(jobId) ? 'Network restored! Resuming download...' : '',
      freeSpaceAtStart: freeBytes ?? undefined
    })

    // Route confirmed .zip / ZIP64 URLs through the independent ZipStreamExtractor engine;
    // route .rar / other binaries / uninspected proxy URLs through the HTTP download engine.
    const nonStreamable = this._isNonStreamable(job)
    const isZip = this._isZipJob(job)

    if (isZip && !nonStreamable) {
      void this._startZipDownload(job).catch((err) => {
        console.error('[Downloader] Unhandled ZIP stream error:', err)
      })
    } else {
      void this._startHttpDownload(job).catch((err) => {
        console.error('[Downloader] Unhandled HTTP stream error:', err)
      })
    }
  }

  private _isAcpkgUrl(url: string): boolean {
    if (!url) return false
    try {
      const u = new URL(url)
      if (/\.acpkg$/i.test(u.pathname)) return true
    } catch {}
    return /\.acpkg(?:[?#]|$)/i.test(url.trim())
  }

  private _isZipJob(job: DownloadJob): boolean {
    if ((job.estimateSource || '').toLowerCase() === 'zip central directory') {
      return true
    }
    const candidates = [job.remoteFilename, job.name].filter(Boolean) as string[]
    if (candidates.some(c => c.trim().toLowerCase().endsWith('.zip'))) {
      return true
    }
    try {
      const u = new URL(job.url)
      if (u.pathname.toLowerCase().endsWith('.zip')) {
        return true
      }
    } catch {}
    return false
  }

  private _getZipStateFilePath(job: DownloadJob): string {
    return path.join(job.destination, `.zadl_zip_state_${job.id}.json`)
  }

  private _getZipResumedStateSummary(job: DownloadJob): {
    verifiedBytes: number
    activeBytes: number
    hasStateFile: boolean
  } {
    try {
      const statePath = this._getZipStateFilePath(job)
      if (!fs.existsSync(statePath)) {
        return { verifiedBytes: 0, activeBytes: 0, hasStateFile: false }
      }
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'))
      const seenFiles = new Set<string>()
      let verifiedBytes = 0
      if (Array.isArray(parsed?.completedEntries)) {
        for (const ent of parsed.completedEntries) {
          if (!ent?.filename || seenFiles.has(ent.filename)) continue
          const diskSize = typeof ent?.diskSize === 'number' && ent.diskSize > 0 ? ent.diskSize : 0
          if (diskSize <= 0) continue
          const relClean = String(ent.filename).replace(/\\/g, '/').replace(/^\/+/, '')
          const fullTarget = path.resolve(job.destination, relClean)
          try {
            const st = fs.lstatSync(fullTarget)
            if (st.isFile() && !st.isSymbolicLink() && st.size === diskSize) {
              seenFiles.add(ent.filename)
              verifiedBytes += diskSize
            }
          } catch {}
        }
      }

      let activeBytes = 0
      if (Array.isArray(parsed?.partialStoreEntries)) {
        for (const p of parsed.partialStoreEntries) {
          if (!p?.filename || seenFiles.has(p.filename) || !p.tempPath) continue
          try {
            const st = fs.lstatSync(p.tempPath)
            if (st.isFile() && !st.isSymbolicLink() && st.size > 0 && st.size <= (p.uncompressedSize || Number.MAX_SAFE_INTEGER)) {
              activeBytes += st.size
            }
          } catch {}
        }
      }
      return { verifiedBytes, activeBytes, hasStateFile: true }
    } catch {
      return { verifiedBytes: 0, activeBytes: 0, hasStateFile: false }
    }
  }

  private _getZipResumedDiskBytes(job: DownloadJob): number {
    return this._getZipResumedStateSummary(job).verifiedBytes
  }

  private _reconstructJobFromCheckpointsOrReset(job: DownloadJob): void {
    this._reconstructZipProgressFromState(job)
  }

  private _reconstructZipProgressFromState(job: DownloadJob): void {
    if (!['Paused', 'Interrupted', 'Error', 'Failed', 'Queued'].includes(job.status)) return
    const summary = this._getZipResumedStateSummary(job)
    if (!summary.hasStateFile) {
      if (job.status === 'Paused' || job.status === 'Interrupted') {
        job.speedMbps = 0
        job.etaSeconds = undefined
      }
      return
    }
    const denom = job.payloadBytes || job.downloadBytes || 0
    job.verifiedBytes = summary.verifiedBytes
    job.activeBytes = summary.activeBytes
    job.downloadedBytes = summary.verifiedBytes + summary.activeBytes
    job.percent = denom > 0 ? Math.max(0, Math.min(99.9, Math.round((summary.verifiedBytes / denom) * 1000) / 10)) : 0
    job.speedMbps = 0
    job.etaSeconds = undefined
  }

  private _isNonStreamable(job: DownloadJob): boolean {
    const hints = [job.url, job.remoteFilename, job.name].filter(Boolean).join(' ').toLowerCase()
    if (/\.(rar|7z|iso|exe|msi|bin|tar\.gz|tgz|tar\.xz|txz|dmg|vhd|vhdx)(?:[?#\s]|$)/i.test(hints)) {
      return true
    }
    const note = (job.estimateNote || '').toLowerCase()
    if (note.includes('non-zip') || note.includes('does not support range') || note.includes('unsupported archive')) {
      return true
    }
    return false
  }

  // ── Independent ZIP / ZIP64 Streaming Engine ─────────────────────────────

  private async _startZipDownload(job: DownloadJob): Promise<void> {
    if (job._pausePromise) {
      await job._pausePromise.catch(() => {})
    }
    this._update(job.id, { status: 'Downloading', message: 'Connecting to ZIP archive stream...' })
    this.sender('download:log', job.id, `[ZIP Engine] Starting independent stream extraction: ${job.name}`)
    this.sender('download:log', job.id, `[ZIP Engine] Destination: ${job.destination}`)

    try {
      fs.mkdirSync(job.destination, { recursive: true })
    } catch {}

    const stateFilePath = this._getZipStateFilePath(job)
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept': '*/*'
    }
    if (job.referrer && /^https?:\/\//i.test(job.referrer)) {
      headers['Referer'] = job.referrer
    }

    const MAX_RETRIES = 3
    let retriesLeft = MAX_RETRIES

    while (true) {
      const latestBefore = this.jobs.get(job.id)
      if (!latestBefore || latestBefore._cancelRequested || latestBefore.status === 'Cancelled') {
        this._cleanupPartialFilesForJob(latestBefore || job)
        this.lastActivityAt.delete(job.id)
        this._stopStallWatcherIfIdle()
        return
      }
      if (latestBefore.pauseRequested || latestBefore.status === 'Paused' || latestBefore.status === 'Pausing') {
        this._clearPauseForceTimer(job.id)
        this.lastActivityAt.delete(job.id)
        this._stopStallWatcherIfIdle()
        const summary = this._getZipResumedStateSummary(latestBefore)
        const pauseDenom = latestBefore.payloadBytes || latestBefore.downloadBytes || 0
        const pausedUpdate: Partial<DownloadJob> = {
          status: 'Paused',
          pauseRequested: false,
          speedMbps: 0,
          etaSeconds: undefined,
          etaReliable: false,
          message: summary.verifiedBytes > 0
            ? `Paused (${this._formatBytes(summary.verifiedBytes)} verified on disk). Resume to continue.`
            : 'Paused. Resume from the same destination to continue.'
        }
        if (summary.hasStateFile || summary.verifiedBytes > 0 || summary.activeBytes > 0) {
          pausedUpdate.verifiedBytes = summary.verifiedBytes
          pausedUpdate.activeBytes = summary.activeBytes
          pausedUpdate.downloadedBytes = summary.verifiedBytes + summary.activeBytes
          if (pauseDenom > 0) {
            pausedUpdate.percent = Math.max(0, Math.min(99.9, Math.round((summary.verifiedBytes / pauseDenom) * 1000) / 10))
          }
        }
        this._update(job.id, pausedUpdate)
        return
      }

      const sleepController = new AbortController()
      let lastUpdateAt = 0
      let lastDbSaveAt = 0
      let lastSavedVerifiedBytes = latestBefore.verifiedBytes || 0
      let prevActivityBytes = latestBefore.downloadedBytes || 0
      let prevCompletedEntries = 0
      let lastState = ''
      let lastLoggedWarning = ''
      let resumeLogged = false
      let committedBytesSnapshot: { verifiedBytes: number; activeBytes: number; totalBytes: number } | null = null

      const extractor = new ZipStreamExtractor({
        url: job.url,
        destDir: job.destination,
        headers,
        concurrency: Math.max(1, Math.min(32, job.workers || 8)),
        overwritePolicy: 'overwrite',
        checkCrc32: true,
        resumeStateFile: stateFilePath,
        onProgress: (p: ZipExtractionProgress) => {
          const curJob = this.jobs.get(job.id)
          if (!curJob || curJob._cancelRequested || curJob.status === 'Cancelled') {
            return
          }

          if (p.warning && p.warning !== lastLoggedWarning) {
            lastLoggedWarning = p.warning
            this.sender('download:log', job.id, `[ZIP Engine] ${p.warning}`)
          }

          if (p.state === 'paused') {
            committedBytesSnapshot = {
              verifiedBytes: p.verifiedBytes ?? p.extractedBytes,
              activeBytes: p.activeBytes ?? 0,
              totalBytes: p.totalBytes,
            }
            return
          }

          if (curJob.pauseRequested) {
            return
          }

          const verifiedBytes =
            typeof p.verifiedBytes === 'number'
              ? p.verifiedBytes
              : (p.mode === 'range' ? (curJob.verifiedBytes ?? 0) : 0)
          const activeBytes =
            typeof p.activeBytes === 'number'
              ? p.activeBytes
              : Math.max(0, p.extractedBytes - verifiedBytes)
          const progressBytes = p.mode === 'range'
            ? (verifiedBytes + activeBytes)
            : Math.max(verifiedBytes + activeBytes, p.downloadedBytes)

          if (
            progressBytes > prevActivityBytes ||
            p.downloadedBytes > prevActivityBytes ||
            p.completedEntries > prevCompletedEntries ||
            p.speedBps > 0
          ) {
            prevActivityBytes = Math.max(progressBytes, p.downloadedBytes)
            prevCompletedEntries = p.completedEntries
            this.lastActivityAt.set(job.id, Date.now())
            this.autoResumeAttempts.delete(job.id)
            this.notifiedDropIds.delete(job.id)
          }

          const now = Date.now()
          const isStateTransition = p.state !== lastState
          const verifiedAdvanced = verifiedBytes !== lastSavedVerifiedBytes
          const activeAppeared = (curJob.activeBytes ?? 0) === 0 && activeBytes > 0
          if (!isStateTransition && !verifiedAdvanced && !activeAppeared && now - lastUpdateAt < 250) {
            return
          }
          lastState = p.state
          lastUpdateAt = now

          const updates: Partial<DownloadJob> = {}
          if (p.totalEntries > 0 && !curJob.filesCount) {
            updates.filesCount = p.totalEntries
          }
          if (p.mode === 'range' && p.totalBytes > 0) {
            updates.payloadBytes = p.totalBytes
          }
          if (p.networkTotalBytes && p.networkTotalBytes > 0 && !curJob.downloadBytes) {
            updates.downloadBytes = p.networkTotalBytes
          } else if (p.mode === 'stream' && p.totalBytes > 0 && !curJob.downloadBytes) {
            updates.downloadBytes = p.totalBytes
          }

          if (p.state === 'probing') {
            updates.status = 'Downloading'
            updates.message = 'Probing remote ZIP server capabilities...'
          } else if (p.state === 'reading_directory') {
            updates.status = 'Downloading'
            updates.message = 'Reading ZIP central directory...'
          } else if (p.state === 'extracting') {
            if (!resumeLogged && p.mode === 'range' && typeof p.resumedBytes === 'number' && p.resumedBytes > 0) {
              resumeLogged = true
              this.sender(
                'download:log',
                job.id,
                `[ZIP Engine] Resuming from ${this._formatBytes(p.resumedBytes)} verified on disk (${p.resumedFromEntries || p.completedEntries} completed file(s)).`
              )
            }
            updates.status = 'Downloading'
            updates.verifiedBytes = verifiedBytes
            updates.activeBytes = activeBytes
            updates.downloadedBytes = progressBytes
            const denom = p.totalBytes > 0 ? p.totalBytes : (curJob.payloadBytes || curJob.downloadBytes || 0)
            const verifiedPct = denom > 0
              ? (verifiedBytes / denom) * 100
              : (p.totalEntries > 0 ? (p.completedEntries / p.totalEntries) * 100 : curJob.percent)
            updates.percent = Math.max(0, Math.min(99.9, Math.round(verifiedPct * 10) / 10))
            updates.speedMbps = Math.round((p.speedBps / (1024 * 1024)) * 100) / 100
            updates.etaSeconds = p.etaSeconds
            updates.etaReliable = p.etaReliable
            const entrySuffix = p.currentEntry ? ` — ${path.posix.basename(p.currentEntry)}` : ''
            updates.message = p.totalEntries > 0
              ? `Streaming & extracting (${p.completedEntries}/${p.totalEntries} files)${entrySuffix}`
              : 'Streaming & extracting archive...'
          }

          if (Object.keys(updates).length > 0) {
            const persistToDb = isStateTransition || verifiedAdvanced || (now - lastDbSaveAt >= 1000)
            if (persistToDb) {
              lastDbSaveAt = now
              lastSavedVerifiedBytes = verifiedBytes
            }
            this._update(job.id, updates, persistToDb)
          }
        }
      })

      latestBefore._zipExtractor = extractor
      latestBefore._abortController = sleepController
      this.lastActivityAt.set(job.id, Date.now())

      try {
        const result = await extractor.start()

        const currentJob = this.jobs.get(job.id)
        if (!currentJob) return
        delete currentJob._zipExtractor
        delete currentJob._abortController
        this._clearPauseForceTimer(job.id)
        this.lastActivityAt.delete(job.id)
        this._stopStallWatcherIfIdle()

        if (currentJob._cancelRequested || currentJob.status === 'Cancelled') {
          this._cleanupPartialFilesForJob(currentJob)
          return
        }
        if (currentJob._interruptedByWatchdog || currentJob.status === 'Interrupted') {
          currentJob._interruptedByWatchdog = false
          return
        }
        if (currentJob.pauseRequested || currentJob.status === 'Pausing' || currentJob.status === 'Paused') {
          this._update(job.id, {
            status: 'Paused',
            pauseRequested: false,
            speedMbps: 0,
            etaSeconds: undefined,
            message: 'Paused. Resume from the same destination to continue.'
          })
          return
        }

        for (const w of result.warnings) {
          this.sender('download:log', job.id, `[ZIP Engine] Note: ${w}`)
        }

        this.autoResumeAttempts.delete(job.id)
        this.notifiedDropIds.delete(job.id)

        const finalDownloadedBytes =
          result.totalExtractedBytes > 0 ? result.totalExtractedBytes : result.totalDownloadedBytes
        const modeLabel = result.mode === 'range' ? 'parallel ZIP range' : 'sequential ZIP stream'

        this._update(job.id, {
          status: 'Completed',
          percent: 100,
          verifiedBytes: finalDownloadedBytes || currentJob.payloadBytes || currentJob.downloadedBytes,
          activeBytes: 0,
          downloadedBytes: finalDownloadedBytes || currentJob.downloadedBytes,
          payloadBytes: currentJob.payloadBytes ?? (result.totalExtractedBytes > 0 ? result.totalExtractedBytes : undefined),
          downloadBytes: currentJob.downloadBytes ?? (result.totalDownloadedBytes > 0 ? result.totalDownloadedBytes : undefined),
          filesCount: result.totalEntries || currentJob.filesCount,
          speedMbps: 0,
          etaSeconds: 0,
          etaReliable: true,
          completedAt: Date.now() / 1000,
          message: `Download and extraction completed (${result.totalEntries} file${result.totalEntries === 1 ? '' : 's'} via ${modeLabel}).`
        })
        this.sender(
          'download:log',
          job.id,
          `[ZIP Engine] Completed: ${result.extractedFiles.length} extracted, ${result.skippedFiles.length} skipped.`
        )
        addHistoryEvent('completed', currentJob.name, 'Download and ZIP extraction completed successfully.', job.id)
        this.notif('Download Complete', `${currentJob.gameTitle || currentJob.name} finished extracting.`)
        this._autoAddToLibrary(currentJob)
        return
      } catch (err: any) {
        const currentJob = this.jobs.get(job.id)
        if (currentJob) {
          delete currentJob._zipExtractor
          delete currentJob._abortController
        }
        this._clearPauseForceTimer(job.id)

        if (!currentJob || currentJob._cancelRequested || currentJob.status === 'Cancelled' || err?.code === 'CANCELLED') {
          this.lastActivityAt.delete(job.id)
          this._stopStallWatcherIfIdle()
          if (currentJob) {
            this._cleanupPartialFilesForJob(currentJob)
          }
          return
        }

        if (currentJob._interruptedByWatchdog || currentJob.status === 'Interrupted') {
          currentJob._interruptedByWatchdog = false
          this.lastActivityAt.delete(job.id)
          this._stopStallWatcherIfIdle()
          return
        }

        if (err?.code === 'PAUSED' || currentJob.pauseRequested || currentJob.status === 'Pausing' || currentJob.status === 'Paused') {
          this.lastActivityAt.delete(job.id)
          this._stopStallWatcherIfIdle()
          if (currentJob.status !== 'Paused') {
            const snap = committedBytesSnapshot as { verifiedBytes: number; activeBytes: number; totalBytes: number } | null
            const summary = this._getZipResumedStateSummary(currentJob)
            const verifiedBytes = summary.hasStateFile ? summary.verifiedBytes : (snap ? snap.verifiedBytes : 0)
            const activeBytes = summary.hasStateFile ? summary.activeBytes : (snap ? snap.activeBytes : 0)
            const denom = (snap?.totalBytes && snap.totalBytes > 0)
              ? snap.totalBytes
              : (currentJob.payloadBytes || currentJob.downloadBytes || 0)
            const pauseUpdate: Partial<DownloadJob> = {
              status: 'Paused',
              pauseRequested: false,
              speedMbps: 0,
              etaSeconds: undefined,
              etaReliable: false,
              message: verifiedBytes > 0
                ? `Paused at ${this._formatBytes(verifiedBytes)} verified on disk. Resume to continue.`
                : 'Paused. Resume from the same destination to continue.'
            }
            if (summary.hasStateFile || verifiedBytes > 0 || activeBytes > 0) {
              pauseUpdate.verifiedBytes = verifiedBytes
              pauseUpdate.activeBytes = activeBytes
              pauseUpdate.downloadedBytes = verifiedBytes + activeBytes
              if (denom > 0) {
                pauseUpdate.percent = Math.max(0, Math.min(99.9, Math.round((verifiedBytes / denom) * 1000) / 10))
              }
            }
            this._update(job.id, pauseUpdate)
          }
          return
        }

        const fatalCodes = new Set([
          'CRC_MISMATCH',
          'INVALID_ARCHIVE',
          'PATH_TRAVERSAL',
          'SYMLINK_FORBIDDEN',
          'ENCRYPTED_UNSUPPORTED',
          'UNSUPPORTED_COMPRESSION',
          'ZIP_BOMB',
          'OVERWRITE_CONFLICT',
          'IO_ERROR'
        ])
        const isPermanentHttp = err?.httpStatus && [401, 403, 404, 410].includes(err.httpStatus)
        if ((err instanceof ZipExtractionError && fatalCodes.has(err.code)) || isPermanentHttp) {
          this.autoResumeAttempts.delete(job.id)
          this.lastActivityAt.delete(job.id)
          this._stopStallWatcherIfIdle()
          const msg = isPermanentHttp
            ? `Server rejected download (${err.message}). Link may have expired — capture a fresh download link or click Force Resume.`
            : err.message
          this.sender('download:log', job.id, `[ZIP Engine ERROR] ${msg}`)
          this._update(job.id, {
            status: 'Error',
            speedMbps: 0,
            etaSeconds: undefined,
            message: msg
          })
          addHistoryEvent('error', currentJob.name, msg, job.id)
          return
        }

        // Transient HTTP / network failure: retry briefly or transition cleanly to Interrupted
        if (retriesLeft > 0) {
          retriesLeft--
          const attempt = MAX_RETRIES - retriesLeft
          const backoffMs = Math.min(5000, 2000 * attempt)
          const backoffSec = Math.round(backoffMs / 1000)

          this.sender(
            'download:log',
            job.id,
            `[ZIP Engine] Transient error (${err?.message || err}); retrying in ${backoffSec}s (${attempt}/${MAX_RETRIES})...`
          )
          this._update(job.id, {
            status: 'Downloading',
            speedMbps: 0,
            etaSeconds: undefined,
            message: `Connection interrupted (${err?.message || 'network issue'}). Reconnecting in ${backoffSec}s (${attempt}/${MAX_RETRIES})...`
          })
          this.lastActivityAt.set(job.id, Date.now())

          try {
            await this._sleepAbortable(backoffMs, sleepController.signal)
          } catch {
            const afterAbort = this.jobs.get(job.id)
            if (afterAbort?._cancelRequested || afterAbort?.status === 'Cancelled') {
              this._cleanupPartialFilesForJob(afterAbort)
              this.lastActivityAt.delete(job.id)
              this._stopStallWatcherIfIdle()
              return
            }
            if (afterAbort && (afterAbort.pauseRequested || afterAbort.status === 'Pausing')) {
              this._clearPauseForceTimer(job.id)
              this._update(job.id, {
                status: 'Paused',
                pauseRequested: false,
                speedMbps: 0,
                etaSeconds: undefined,
                message: 'Paused. Resume from the same destination to continue.'
              })
              this.lastActivityAt.delete(job.id)
              this._stopStallWatcherIfIdle()
              return
            }
            this.lastActivityAt.delete(job.id)
            this._stopStallWatcherIfIdle()
            return
          }

          continue
        }

        this.lastActivityAt.delete(job.id)
        this._stopStallWatcherIfIdle()
        this._handleNetworkInterruption(
          job.id,
          `Download interrupted due to a network issue (${err?.message || 'connection lost'}).`
        )
        return
      }
    }
  }

  // ── HTTP Download Engine ─────────────────────────────────────────────────

  private async _startHttpDownload(job: DownloadJob): Promise<void> {
    this._update(job.id, { status: 'Downloading', message: 'Connecting to download server...' })
    this.sender('download:log', job.id, `[HTTP] Starting direct stream: ${job.name}`)

    const controller = new AbortController()
    const jobRef = this.jobs.get(job.id)!
    jobRef._abortController = controller
    this.lastActivityAt.set(job.id, Date.now())
    this._ensureStallWatcher()

    const destDir = job.destination
    fs.mkdirSync(destDir, { recursive: true })
    
    const filename = this._resolveFilename(job)
    const filePath = path.join(destDir, filename)
    const partPath = this._getPartPath(job)
    jobRef._partialPath = partPath

    const isMultiPartName = /\.part\d+\.rar$/i.test(filename) || /\.r\d{2}$/i.test(filename)
    let useRarStreaming =
      process.platform === 'win32' &&
      !isMultiPartName &&
      !fs.existsSync(partPath) &&
      (
        filename.toLowerCase().endsWith('.rar') ||
        (job.remoteFilename || '').toLowerCase().endsWith('.rar') ||
        job.url.toLowerCase().includes('.rar') ||
        (job.estimateNote || '').toLowerCase().includes('non-zip') ||
        fs.existsSync(path.join(destDir, '.zadl_rar_state.json'))
      )

    const MAX_RETRIES = 6
    let retriesLeft = MAX_RETRIES
    let isCompleted = false
    let total = job.downloadBytes || job.payloadBytes || 0
    let activeRarSession: StreamingRarBatchSession | null = null
    let completedExtractedFiles = 0
    let usedStreamingRar = false
    let detectedZipMagic = false
    let dynamicFilename = filename

    while (!isCompleted) {
      let fileStream: fs.WriteStream | null = null
      let rarSession: StreamingRarBatchSession | null = null

      try {
        let resumeFrom = 0
        if (useRarStreaming && !fs.existsSync(partPath)) {
          rarSession = new StreamingRarBatchSession({
            destDir,
            totalBytesHint: total || undefined,
            onLog: (line) => this.sender('download:log', job.id, line),
            onEntryExtracted: (_entry, count) => {
              completedExtractedFiles = count
            }
          })
          const resInfo = await rarSession.prepareResume()
          if (rarSession.fallbackMode !== 'none') {
            rarSession = null
            useRarStreaming = false
          } else {
            resumeFrom = resInfo.resumeOffset
            activeRarSession = rarSession
          }
        }

        if (!rarSession && fs.existsSync(partPath)) {
          const stat = fs.statSync(partPath)
          resumeFrom = stat.size
        }

        if (resumeFrom > 0) {
          const initialPct = total > 0 ? Math.min(99.9, Math.round(((resumeFrom / total) * 100) * 10) / 10) : jobRef.percent
          this._update(job.id, { downloadedBytes: resumeFrom, percent: initialPct })
        }
        jobRef._resumeOffset = resumeFrom

        // If archive already reached expected end
        if (total > 0 && resumeFrom >= total) {
          if (rarSession) {
            await rarSession.finalizeAll()
            completedExtractedFiles = rarSession.extractedFiles
            usedStreamingRar = true
            rarSession = null
            activeRarSession = null
          }
          isCompleted = true
          break
        }

        const headers: Record<string, string> = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept': '*/*'
        }
        if (job.referrer && /^https?:\/\//i.test(job.referrer)) {
          headers['Referer'] = job.referrer
        }
        if (resumeFrom > 0) {
          headers['Range'] = `bytes=${resumeFrom}-`
        }

        const response = await this._fetch(job.url, { headers, signal: controller.signal })
        this.lastActivityAt.set(job.id, Date.now())

        if (response.status === 416) {
          this._safeDestroyStream(response.body)
          // Check Content-Range total; if already fully on disk, complete! Otherwise reset and retry from 0
          const cr = response.headers['content-range'] || ''
          const crMatch = cr.match(/\/(\d+)$/)
          const serverTotal = crMatch ? parseInt(crMatch[1], 10) : 0
          if (serverTotal > 0 && resumeFrom >= serverTotal) {
            if (rarSession) {
              await rarSession.finalizeAll()
              completedExtractedFiles = rarSession.extractedFiles
              usedStreamingRar = true
              rarSession = null
              activeRarSession = null
            }
            total = serverTotal
            isCompleted = true
            break
          }
          if (rarSession) {
            await rarSession.pauseGracefully()
            rarSession = null
            activeRarSession = null
          }
          cleanupRarTempFiles(destDir)
          try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath) } catch {}
          this._update(job.id, { downloadedBytes: 0, percent: 0, message: 'Server reset partial range; restarting stream...' })
          continue
        }

        if (response.status >= 400) {
          this._safeDestroyStream(response.body)
          if (rarSession) {
            await rarSession.pauseGracefully()
            rarSession = null
            activeRarSession = null
          }
          const httpErr: any = new Error(`HTTP ${response.status}`)
          httpErr.httpStatus = response.status
          throw httpErr
        }

        const canResume = response.status === 206
        const totalFromHeader = parseInt(response.headers['content-length'] || '0', 10)

        if (canResume) {
          total = resumeFrom + (totalFromHeader || 0)
        } else if (response.status === 200) {
          total = totalFromHeader || 0
          if (resumeFrom > 0) {
            // Server does not support Range header; must restart from 0
            if (rarSession) {
              await rarSession.pauseGracefully()
              rarSession = null
              activeRarSession = null
              cleanupRarTempFiles(destDir)
              if (useRarStreaming) {
                rarSession = new StreamingRarBatchSession({
                  destDir,
                  totalBytesHint: total || undefined,
                  onLog: (line) => this.sender('download:log', job.id, line),
                  onEntryExtracted: (_entry, count) => {
                    completedExtractedFiles = count
                  }
                })
                activeRarSession = rarSession
              }
            }
            try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath) } catch {}
            resumeFrom = 0
            this._update(job.id, { downloadedBytes: 0, percent: 0, estimateNote: 'Server does not support partial resume; streaming from start.' })
          }
        }

        if (total > 0) {
          this._update(job.id, { downloadBytes: total })
        }

        if (resumeFrom === 0) {
          const cdRaw = String(response.headers['content-disposition'] || '')
          const starMatch = cdRaw.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i)
          const cdMatch = starMatch || cdRaw.match(/filename\s*=\s*"?([^";\r\n]+)"?/i)
          let cdFileName = ''
          if (cdMatch && cdMatch[1]) {
            cdFileName = cdMatch[1].replace(/["']/g, '').trim()
            try { cdFileName = decodeURIComponent(cdFileName) } catch {}
          }
          const ct = String(response.headers['content-type'] || '').toLowerCase()
          const isExplicitNonZip = this._isNonStreamable(jobRef)
          const isZipResponse =
            !isExplicitNonZip &&
            (cdFileName.toLowerCase().endsWith('.zip') ||
              ct.includes('application/zip') ||
              ct.includes('application/x-zip'))
          const supportsRangeHeader = String(response.headers['accept-ranges'] || '').toLowerCase() === 'bytes'

          if (cdFileName && cdFileName.length <= 120) {
            dynamicFilename = cdFileName.replace(/[/\\?%*:|"<>]/g, '_').trim()
            if (!jobRef.remoteFilename) {
              this._update(job.id, { remoteFilename: cdFileName })
            }
          }

          if (isZipResponse && supportsRangeHeader && !jobRef._httpFallbackAttempted && !useRarStreaming) {
            this._safeDestroyStream(response.body)
            jobRef._httpFallbackAttempted = true
            delete jobRef._abortController
            this.lastActivityAt.delete(job.id)
            this.sender('download:log', job.id, '[ZIP Engine] Server reported ZIP archive with Range support; switching to independent streaming ZIP extractor.')
            await this._startZipDownload(jobRef)
            return
          }
        }

        if (!rarSession && !useRarStreaming && resumeFrom === 0 && !isMultiPartName && process.platform === 'win32') {
          const cd = String(response.headers['content-disposition'] || '').toLowerCase()
          if (cd.includes('.rar')) {
            useRarStreaming = true
            rarSession = new StreamingRarBatchSession({
              destDir,
              totalBytesHint: total || undefined,
              onLog: (line) => this.sender('download:log', job.id, line),
              onEntryExtracted: (_entry, count) => {
                completedExtractedFiles = count
              }
            })
            activeRarSession = rarSession
          }
        }

        if (!rarSession) {
          fileStream = fs.createWriteStream(partPath, {
            flags: resumeFrom > 0 ? 'a' : 'w'
          })
        }

        let downloaded = resumeFrom
        let lastUpdate = Date.now()
        let lastBytes = downloaded
        let magicChecked = resumeFrom > 0

        this._update(job.id, {
          status: 'Downloading',
          message: resumeFrom > 0
            ? (rarSession ? `Resuming stream extraction from ${this._formatBytes(resumeFrom)}...` : `Resumed from ${this._formatBytes(resumeFrom)}...`)
            : (rarSession ? 'Streaming & extracting RAR archive...' : 'Downloading...')
        })

        const onBodyAbort = () => {
          this._safeDestroyStream(response.body)
        }
        controller.signal.addEventListener('abort', onBodyAbort, { once: true })

        try {
        for await (const rawChunk of response.body as any) {
          const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
          if (controller.signal.aborted) {
            if (rarSession) {
              if (this.jobs.get(job.id)?._cancelRequested || this.jobs.get(job.id)?.status === 'Cancelled') {
                await rarSession.pauseGracefully()
                cleanupRarTempFiles(destDir)
              } else {
                await rarSession.pauseGracefully()
              }
              rarSession = null
              activeRarSession = null
            }
            if (fileStream) fileStream.close()
            const checkJob = this.jobs.get(job.id)
            if (checkJob?._cancelRequested || checkJob?.status === 'Cancelled') {
              this._cleanupPartialFilesForJob(checkJob)
              return
            }
            if (checkJob && (checkJob.pauseRequested || checkJob.status === 'Pausing')) {
              this._clearPauseForceTimer(job.id)
              this._update(job.id, {
                status: 'Paused',
                pauseRequested: false,
                speedMbps: 0,
                etaSeconds: undefined,
                message: 'Paused. Click Resume to continue.'
              })
            }
            return
          }

          const currentJob = this.jobs.get(job.id)
          if (!currentJob || currentJob.pauseRequested) {
            if (rarSession) {
              await rarSession.pauseGracefully()
              rarSession = null
              activeRarSession = null
            }
            if (fileStream) fileStream.close()
            controller.abort()
            this._clearPauseForceTimer(job.id)
            this._update(job.id, {
              status: 'Paused',
              pauseRequested: false,
              speedMbps: 0,
              etaSeconds: undefined,
              message: 'Paused. Click Resume to continue.'
            })
            return
          }

          // Inspect first bytes on byte 0 (handles extensionless RAR & ZIP URLs)
          if (!rarSession && !magicChecked && !isMultiPartName) {
            magicChecked = true
            if (chunk.length >= 4 && chunk[0] === 0x50 && chunk[1] === 0x4b && chunk[2] === 0x03 && chunk[3] === 0x04) {
              detectedZipMagic = true
            }
            const isRarMagic =
              process.platform === 'win32' &&
              ((chunk.length >= 7 && chunk.subarray(0, 7).equals(RAR4_SIG)) ||
                (chunk.length >= 8 && chunk.subarray(0, 8).equals(RAR5_SIG)))
            if (isRarMagic) {
              if (fileStream) {
                const old = fileStream
                fileStream = null
                await new Promise<void>((r) => { try { old.end(() => r()) } catch { r() } })
                try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath) } catch {}
              }
              useRarStreaming = true
              rarSession = new StreamingRarBatchSession({
                destDir,
                totalBytesHint: total || undefined,
                onLog: (line) => this.sender('download:log', job.id, line),
                onEntryExtracted: (_entry, count) => {
                  completedExtractedFiles = count
                }
              })
              activeRarSession = rarSession
            }
          }
          magicChecked = true

          if (rarSession) {
            const feedRes = await rarSession.feedChunk(chunk)
            if (rarSession.fallbackMode !== 'none') {
              const mode = rarSession.fallbackMode
              const batchesDone = rarSession.extractedBatches
              const readyPath = feedRes.fallbackReadyFile
              rarSession = null
              activeRarSession = null
              useRarStreaming = false

              if (mode === 'invalid') {
                // First bytes were not actually RAR; write accumulated leading bytes (handles <8B fragmented packet) + chunk
                cleanupRarTempFiles(destDir)
                fileStream = fs.createWriteStream(partPath, { flags: 'w' })
                fileStream.write(feedRes.invalidFullBuffer && feedRes.invalidFullBuffer.length > 0 ? feedRes.invalidFullBuffer : chunk)
              } else if (batchesDone === 0 && readyPath && fs.existsSync(readyPath)) {
                // Solid / multi-volume / encrypted detected early: promote buffered file seamlessly into .zadl
                if (fs.existsSync(partPath)) { try { fs.unlinkSync(partPath) } catch {} }
                fs.renameSync(readyPath, partPath)
                try {
                  const stPath = path.join(destDir, '.zadl_rar_state.json')
                  if (fs.existsSync(stPath)) fs.unlinkSync(stPath)
                } catch {}
                fileStream = fs.createWriteStream(partPath, { flags: 'a' })
              } else {
                cleanupRarTempFiles(destDir)
                fileStream = fs.createWriteStream(partPath, { flags: 'a' })
              }
            }
          } else if (fileStream) {
            if (!fileStream.write(chunk)) {
              await new Promise<void>((resolve) => {
                if (!fileStream || !fileStream.writableNeedDrain) { resolve(); return }
                fileStream.once('drain', resolve)
              })
            }
          }

          downloaded += chunk.length

          // Track active byte arrival for stall watchdog & reset retry/drop state
          this.lastActivityAt.set(job.id, Date.now())
          this.autoResumeAttempts.delete(job.id)
          this.notifiedDropIds.delete(job.id)
          if (retriesLeft < MAX_RETRIES) {
            retriesLeft = MAX_RETRIES
          }

          const now = Date.now()
          const elapsed = (now - lastUpdate) / 1000
          if (elapsed >= 0.5) {
            const speed = (downloaded - lastBytes) / elapsed / (1024 * 1024)
            const percent = total > 0 ? (downloaded / total) * 100 : 0
            const remaining = speed > 0 && total > 0
              ? Math.round((total - downloaded) / (speed * 1024 * 1024))
              : undefined

            const statusMsg = rarSession
              ? (completedExtractedFiles > 0
                  ? `Streaming & extracting RAR (${completedExtractedFiles} file${completedExtractedFiles === 1 ? '' : 's'} unpacked)...`
                  : 'Streaming & unpacking RAR archive...')
              : 'Downloading...'

            this._update(job.id, {
              downloadedBytes: downloaded,
              speedMbps: Math.round(speed * 100) / 100,
              percent: Math.min(99.9, percent),
              etaSeconds: remaining,
              message: statusMsg
            })

            lastUpdate = now
            lastBytes = downloaded
          }
        }
        } finally {
          controller.signal.removeEventListener('abort', onBodyAbort)
          if (controller.signal.aborted) {
            this._safeDestroyStream(response.body)
          }
        }

        if (total > 0 && downloaded < total) {
          throw new Error(`Stream ended prematurely at ${downloaded}/${total} bytes`)
        }

        if (rarSession) {
          this._update(job.id, {
            status: 'Extracting',
            percent: 99.9,
            speedMbps: 0,
            etaSeconds: 0,
            downloadedBytes: total > 0 ? total : downloaded,
            message: 'Finalizing simultaneous RAR extraction...'
          })
          await rarSession.finalizeAll()
          completedExtractedFiles = rarSession.extractedFiles
          usedStreamingRar = true
          rarSession = null
          activeRarSession = null
        }

        if (fileStream) {
          await new Promise<void>((resolve, reject) => {
            if (!fileStream) return resolve()
            fileStream.end((err: any) => err ? reject(err) : resolve())
          })
        }

        isCompleted = true
      } catch (err: any) {
        if (rarSession) {
          try { await rarSession.pauseGracefully() } catch {}
          rarSession = null
          activeRarSession = null
        }
        if (fileStream) {
          try { fileStream.close() } catch {}
        }

        const currentJob = this.jobs.get(job.id)
        if (!currentJob || currentJob._cancelRequested || currentJob.status === 'Cancelled') {
          this.lastActivityAt.delete(job.id)
          this._stopStallWatcherIfIdle()
          if (currentJob) this._cleanupPartialFilesForJob(currentJob)
          return
        }

        // Handle Stall Watchdog interruption cleanly without double-processing
        if (currentJob._interruptedByWatchdog || currentJob.status === 'Interrupted') {
          currentJob._interruptedByWatchdog = false
          this.lastActivityAt.delete(job.id)
          this._stopStallWatcherIfIdle()
          return
        }

        // Handle explicit user Pause cleanly (never remain stuck at 'Pausing')
        if (currentJob.pauseRequested || currentJob.status === 'Pausing' || currentJob.status === 'Paused') {
          this._clearPauseForceTimer(job.id)
          this.lastActivityAt.delete(job.id)
          this._stopStallWatcherIfIdle()
          if (currentJob.status !== 'Paused') {
            this._update(job.id, {
              status: 'Paused',
              pauseRequested: false,
              speedMbps: 0,
              etaSeconds: undefined,
              message: 'Paused. Click Resume to continue.'
            })
          }
          return
        }

        if (err?.name === 'AbortError' || controller.signal.aborted) {
          this.lastActivityAt.delete(job.id)
          this._stopStallWatcherIfIdle()
          return
        }

        // Permanent 4xx link errors (except 408 Request Timeout & 429 Too Many Requests) shouldn't spin indefinitely
        if (err?.httpStatus && [401, 403, 404, 410].includes(err.httpStatus)) {
          this.autoResumeAttempts.delete(job.id)
          this.lastActivityAt.delete(job.id)
          this._stopStallWatcherIfIdle()
          this._update(job.id, {
            status: 'Error',
            message: `Server rejected download (${err.message}). Link may have expired — capture a fresh download link or click Force Resume.`,
            speedMbps: 0,
            etaSeconds: undefined
          })
          addHistoryEvent('error', job.name, `HTTP ${err.httpStatus} from download server.`, job.id)
          return
        }

        // Auto-reconnect on transient drops (short blips)
        if (retriesLeft > 0) {
          retriesLeft--
          const attempt = MAX_RETRIES - retriesLeft
          const backoffMs = Math.min(8000, 2000 * Math.pow(1.25, attempt - 1))
          const backoffSec = Math.round(backoffMs / 1000)

          console.warn(`[Downloader] Network dropped (${err?.message}). Auto-resuming in ${backoffSec}s (Attempt ${attempt}/${MAX_RETRIES})...`)
          this.lastActivityAt.set(job.id, Date.now())

          this._update(job.id, {
            status: 'Downloading',
            speedMbps: 0,
            etaSeconds: undefined,
            message: `Connection interrupted (${err?.message || 'network issue'}). Reconnecting in ${backoffSec}s (${attempt}/${MAX_RETRIES})...`
          })

          try {
            await this._sleepAbortable(backoffMs, controller.signal)
          } catch {
            const afterAbort = this.jobs.get(job.id)
            if (afterAbort && (afterAbort.pauseRequested || afterAbort.status === 'Pausing')) {
              this._clearPauseForceTimer(job.id)
              this._update(job.id, {
                status: 'Paused',
                pauseRequested: false,
                speedMbps: 0,
                etaSeconds: undefined,
                message: 'Paused. Click Resume to continue.'
              })
            }
            this.lastActivityAt.delete(job.id)
            this._stopStallWatcherIfIdle()
            return
          }

          const afterJob = this.jobs.get(job.id)
          if (!afterJob || afterJob.status === 'Paused' || afterJob.status === 'Pausing' || afterJob.pauseRequested || controller.signal.aborted) {
            if (afterJob && (afterJob.pauseRequested || afterJob.status === 'Pausing')) {
              this._clearPauseForceTimer(job.id)
              this._update(job.id, { status: 'Paused', pauseRequested: false, speedMbps: 0, etaSeconds: undefined, message: 'Paused. Click Resume to continue.' })
            }
            this.lastActivityAt.delete(job.id)
            this._stopStallWatcherIfIdle()
            return
          }

          this.lastActivityAt.set(job.id, Date.now())
          continue // Try again from current bytes!
        } else {
          this.lastActivityAt.delete(job.id)
          this._stopStallWatcherIfIdle()
          this._handleNetworkInterruption(job.id, `Download interrupted due to a network issue (${err?.message || 'connection lost'}).`)
          return
        }
      }
    }

    this.lastActivityAt.delete(job.id)
    this._stopStallWatcherIfIdle()

    const currentJob = this.jobs.get(job.id)
    if (!currentJob || currentJob._cancelRequested || currentJob.status === 'Cancelled' || currentJob.status === 'Paused' || currentJob.status === 'Pausing') {
      if (currentJob && (currentJob._cancelRequested || currentJob.status === 'Cancelled')) {
        this._cleanupPartialFilesForJob(currentJob)
      }
      return
    }

    const finalFilename = dynamicFilename || filename
    const finalFilePath = path.join(destDir, finalFilename)

    // Move completed file from partial path to final destination (for non-streaming / solid fallback)
    if (fs.existsSync(partPath)) {
      try {
        if (fs.existsSync(finalFilePath)) {
          try { fs.unlinkSync(finalFilePath) } catch {}
        }
        fs.renameSync(partPath, finalFilePath)
        delete jobRef._partialPath
      } catch (renameErr) {
        console.error('[Downloader] Error finalizing completed file:', renameErr)
      }
    }

    // Automatically unpack .zip or solid fallback .rar archives using built-in independent extractors
    let completionMsg = usedStreamingRar
      ? `Download & simultaneous extraction completed (${completedExtractedFiles} file${completedExtractedFiles === 1 ? '' : 's'}).`
      : `Download complete: ${finalFilename}`

    const keepArchive = this._getSetting<boolean>('keepArchive', false)

    if (!usedStreamingRar && (finalFilename.toLowerCase().endsWith('.zip') || detectedZipMagic) && fs.existsSync(finalFilePath)) {
      this._update(job.id, {
        status: 'Extracting',
        percent: 99.9,
        speedMbps: 0,
        etaSeconds: 0,
        message: `Extracting ${finalFilename}...`
      })
      this.sender('download:log', job.id, `[ZIP Engine] Unpacking ${finalFilename} in ${destDir}...`)
      try {
        const zipExtRes = await extractLocalZipFile(finalFilePath, destDir, {
          overwritePolicy: 'overwrite',
          checkCrc32: true,
          concurrency: Math.max(1, Math.min(32, currentJob.workers || 8))
        })
        if (!keepArchive) {
          try { fs.unlinkSync(finalFilePath) } catch {}
        }
        completionMsg = `Download and extraction completed (${zipExtRes.totalEntries} file${zipExtRes.totalEntries === 1 ? '' : 's'}).`
        this.sender('download:log', job.id, `[ZIP Engine] Done: extracted ${zipExtRes.extractedFiles.length} file(s) to ${destDir}`)
      } catch (zipErr: any) {
        const errMsg = zipErr?.message || `ZIP extraction failed for ${finalFilename}`
        this.sender('download:log', job.id, `[ZIP Engine ERROR] ${errMsg}`)
        this._update(job.id, {
          status: 'Error',
          speedMbps: 0,
          etaSeconds: undefined,
          message: errMsg
        })
        addHistoryEvent('error', currentJob.name, errMsg, job.id)
        return
      }
    } else if (!usedStreamingRar && !isMultiPartName && finalFilename.toLowerCase().endsWith('.rar') && fs.existsSync(finalFilePath)) {
      this._update(job.id, {
        status: 'Extracting',
        percent: 99.9,
        speedMbps: 0,
        etaSeconds: 0,
        message: `Extracting ${finalFilename}...`
      })
      this.sender('download:log', job.id, `[Extract] Unpacking ${finalFilename} in ${destDir}...`)
      const rarExtRes = await extractRarArchiveFile(finalFilePath, destDir)
      if (rarExtRes.ok) {
        if (!keepArchive) {
          try { fs.unlinkSync(finalFilePath) } catch {}
        }
        completionMsg = 'Download and extraction completed successfully.'
        this.sender('download:log', job.id, `[Extract] Done: extracted to ${destDir}`)
      } else {
        this.sender('download:log', job.id, `[Extract] Kept ${finalFilename} (${rarExtRes.error})`)
        completionMsg = `Download complete: ${finalFilename} (saved in folder — extract manually if password-protected)`
      }
    }

    this.autoResumeAttempts.delete(job.id)
    this.notifiedDropIds.delete(job.id)
    const finalHttpBytes = total > 0 ? total : job.downloadedBytes
    this._update(job.id, {
      status: 'Completed',
      percent: 100,
      verifiedBytes: finalHttpBytes,
      activeBytes: 0,
      downloadedBytes: finalHttpBytes,
      speedMbps: 0,
      etaSeconds: 0,
      etaReliable: true,
      completedAt: Date.now() / 1000,
      message: completionMsg
    })

    addHistoryEvent('completed', job.name, `File saved to ${destDir}`, job.id)
    this.notif('Download Complete', `${job.name || finalFilename} finished downloading.`)
    this._autoAddToLibrary(job)
  }

  private _safeDestroyStream(stream: any): void {
    if (!stream) return
    try {
      if (typeof stream.listenerCount === 'function' && stream.listenerCount('error') === 0) {
        stream.on?.('error', () => {})
      }
      if (!stream.destroyed && typeof stream.destroy === 'function') {
        stream.destroy()
      }
    } catch {}
  }

  private _fetch(
    url: string,
    options: { headers?: Record<string, string>; signal?: AbortSignal },
    redirectCount = 0
  ): Promise<{ status: number; headers: Record<string, string>; body: NodeJS.ReadableStream }> {
    return new Promise((resolve, reject) => {
      if (redirectCount > 8) {
        reject(new Error('Too many redirects'))
        return
      }
      if (options.signal?.aborted) {
        const abortErr: any = new Error('AbortError')
        abortErr.name = 'AbortError'
        reject(abortErr)
        return
      }
      let parsedUrl: URL
      try {
        parsedUrl = new URL(url)
      } catch (err) {
        reject(err)
        return
      }
      const lib = parsedUrl.protocol === 'https:' ? https : http
      let settled = false
      let onAbort: (() => void) | null = null
      const cleanupAbort = () => {
        if (onAbort && options.signal) {
          try { options.signal.removeEventListener('abort', onAbort) } catch {}
          onAbort = null
        }
      }

      const req = lib.request(
        url,
        {
          method: 'GET',
          headers: options.headers,
        },
        (res) => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.on('error', () => {})
            res.resume()
            settled = true
            cleanupAbort()
            try {
              const nextUrl = new URL(res.headers.location, url).toString()
              this._fetch(nextUrl, options, redirectCount + 1).then(resolve).catch(reject)
            } catch (err) {
              reject(err)
            }
            return
          }
          settled = true
          cleanupAbort()
          resolve({
            status: res.statusCode || 200,
            headers: res.headers as Record<string, string>,
            body: res
          })
        }
      )
      req.setTimeout(20000, () => {
        if (settled) return
        cleanupAbort()
        try { req.destroy(new Error('Connection timeout')) } catch {}
      })
      // Keep error listener attached so async TLSSocket 'socket hang up' / ECONNRESET never becomes uncaught
      req.on('error', (err) => {
        if (settled) return
        settled = true
        cleanupAbort()
        if (options.signal?.aborted) {
          const abortErr: any = new Error('AbortError')
          abortErr.name = 'AbortError'
          reject(abortErr)
          return
        }
        reject(err)
      })
      onAbort = () => {
        if (settled) return
        settled = true
        cleanupAbort()
        try { req.destroy() } catch {}
        const abortErr: any = new Error('AbortError')
        abortErr.name = 'AbortError'
        reject(abortErr)
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      req.end()
    })
  }

  // ── Pause / Resume ───────────────────────────────────────────────────────

  async pauseJob(jobId: string): Promise<void> {
    this._cancelAutoResume(jobId)
    this.autoResumeAttempts.delete(jobId)
    this.notifiedDropIds.delete(jobId)
    this.lastActivityAt.delete(jobId)

    const job = this.jobs.get(jobId)
    if (!job || !['Downloading', 'Starting', 'Extracting', 'Pausing'].includes(job.status)) return

    job._interruptedByWatchdog = false
    this._update(jobId, {
      status: 'Pausing',
      pauseRequested: true,
      speedMbps: 0,
      etaSeconds: undefined,
      message: 'Pausing download...'
    })

    // Safety timer: if a hung stream/socket doesn't close within 3.5s, force-clean & transition to Paused
    this._clearPauseForceTimer(jobId)
    const forceTimer = setTimeout(() => {
      this.pauseForceTimers.delete(jobId)
      const current = this.jobs.get(jobId)
      if (!current) return
      if (current.status === 'Pausing' || current.pauseRequested) {
        if (current._zipExtractor) {
          void current._zipExtractor.pause().catch(() => {})
          delete current._zipExtractor
        }
        if (current._abortController) {
          try { current._abortController.abort() } catch {}
          delete current._abortController
        }
        this.lastActivityAt.delete(jobId)
        this._stopStallWatcherIfIdle()
        this._update(jobId, {
          status: 'Paused',
          pauseRequested: false,
          speedMbps: 0,
          etaSeconds: undefined,
          message: 'Paused. Click Resume to continue.'
        })
      }
    }, 3500)
    this.pauseForceTimers.set(jobId, forceTimer)

    // Pause HTTP downloads / sleep waits via abort controller
    if (job._abortController) {
      try { job._abortController.abort() } catch {}
    }

    // Pause independent ZIP stream extractor gracefully (awaits socket close & checkpoint flush)
    if (job._zipExtractor) {
      const pauseWork = job._zipExtractor.pause()
        .catch(() => {})
        .finally(() => {
          if (job._pausePromise === pauseWork) {
            delete job._pausePromise
          }
        })
      job._pausePromise = pauseWork
      await pauseWork
    }

    // If neither handle existed, finalize immediately
    const latest = this.jobs.get(jobId)
    if (latest && latest.status === 'Pausing' && !latest._zipExtractor && !latest._abortController) {
      this._clearPauseForceTimer(jobId)
      this._stopStallWatcherIfIdle()
      this._update(jobId, {
        status: 'Paused',
        pauseRequested: false,
        speedMbps: 0,
        etaSeconds: undefined,
        message: 'Paused. Click Resume to continue.'
      })
    }
  }

  async resumeJob(jobId: string, force: boolean = false, fromAutoResume: boolean = false): Promise<void> {
    this._cancelAutoResume(jobId)
    this._clearPauseForceTimer(jobId)
    const job = this.jobs.get(jobId)
    if (!job) throw new Error('Job not found')

    const allowed = ['Paused', 'Pausing', 'Interrupted', 'Error', 'Failed', 'Cancelled']
    const isStaleActive = force && ['Starting', 'Downloading'].includes(job.status) && !job._zipExtractor && !job._abortController
    if (!allowed.includes(job.status) && !isStaleActive) {
      throw new Error(`Cannot resume a job with status: ${job.status}`)
    }

    if (job._pausePromise) {
      await job._pausePromise.catch(() => {})
    }

    if (force || job.status === 'Pausing') {
      if (!fromAutoResume) {
        this.autoResumeAttempts.delete(jobId)
        this.notifiedDropIds.delete(jobId)
      }
      if (job._zipExtractor) {
        const pauseWork = job._zipExtractor.pause()
          .catch(() => {})
          .finally(() => {
            if (job._pausePromise === pauseWork) {
              delete job._pausePromise
            }
          })
        job._pausePromise = pauseWork
        await pauseWork
        delete job._zipExtractor
      }
      if (job._abortController) {
        try { job._abortController.abort() } catch {}
        delete job._abortController
      }
    }

    job._interruptedByWatchdog = false
    this._update(jobId, { pauseRequested: false })
    await this.startJob(jobId, force || job.status === 'Pausing')
  }

  private _cleanupPartialFilesForJob(job: DownloadJob): void {
    try {
      const partPath = this._getPartPath(job)
      const legacyNfdl = path.join(job.destination, this._resolveFilename(job) + '.nfdl')
      const candidates = new Set<string>([
        partPath,
        legacyNfdl,
        ...(job._partialPath ? [job._partialPath] : [])
      ])
      for (const p of candidates) {
        if (p && fs.existsSync(p)) {
          try { fs.unlinkSync(p) } catch {}
        }
      }
      cleanupRarTempFiles(job.destination)
      cleanupZipTempFiles(job.destination, job.id)
    } catch {}
  }

  async cancelJob(jobId: string): Promise<void> {
    this._cancelAutoResume(jobId)
    this._clearPauseForceTimer(jobId)
    this.autoResumeAttempts.delete(jobId)
    this.notifiedDropIds.delete(jobId)
    this.lastActivityAt.delete(jobId)

    const job = this.jobs.get(jobId)
    if (!job) throw new Error('Job not found')

    job._cancelRequested = true
    job._interruptedByWatchdog = false

    if (job._abortController) {
      try { job._abortController.abort() } catch {}
      delete job._abortController
    }
    if (job._zipExtractor) {
      const ex = job._zipExtractor
      delete job._zipExtractor
      await ex.cancel().catch(() => {})
    }
    this._stopStallWatcherIfIdle()

    this._cleanupPartialFilesForJob(job)
    // Retry cleanup briefly in case Windows file handles from closed streams take a few ms to unlock
    setTimeout(() => this._cleanupPartialFilesForJob(job), 250).unref?.()
    setTimeout(() => this._cleanupPartialFilesForJob(job), 900).unref?.()

    this._update(jobId, {
      status: 'Cancelled',
      pauseRequested: false,
      verifiedBytes: 0,
      activeBytes: 0,
      downloadedBytes: 0,
      percent: 0,
      message: 'Download cancelled and partial files deleted.',
      speedMbps: 0,
      etaSeconds: undefined,
      etaReliable: false,
    })
    addHistoryEvent('cancelled', job.name, 'Download cancelled by user and partial files deleted.', jobId)
  }

  async retryJob(jobId: string, restartFromScratch: boolean = false): Promise<void> {
    this._cancelAutoResume(jobId)
    this.autoResumeAttempts.delete(jobId)

    const job = this.jobs.get(jobId)
    if (!job) throw new Error('Job not found')

    const partPath = this._getPartPath(job)

    if (restartFromScratch) {
      // User explicitly wants to delete partial download and restart from 0
      if (fs.existsSync(partPath)) {
        try { fs.unlinkSync(partPath) } catch {}
      }
      cleanupRarTempFiles(job.destination)
      cleanupZipTempFiles(job.destination, job.id)
      this._update(jobId, {
        status: 'Queued',
        percent: 0,
        verifiedBytes: 0,
        activeBytes: 0,
        downloadedBytes: 0,
        speedMbps: 0,
        etaSeconds: undefined,
        etaReliable: false,
        message: 'Restarting download from beginning...',
        pauseRequested: false
      })
    } else {
      // Intelligently resume from where it left off!
      const summary = this._getZipResumedStateSummary(job)
      if (summary.hasStateFile) {
        const total = job.payloadBytes || job.downloadBytes || 0
        const pct = total > 0 ? Math.min(99.9, Math.round((summary.verifiedBytes / total) * 1000) / 10) : job.percent
        this._update(jobId, {
          status: 'Queued',
          percent: pct,
          verifiedBytes: summary.verifiedBytes,
          activeBytes: summary.activeBytes,
          downloadedBytes: summary.verifiedBytes + summary.activeBytes,
          speedMbps: 0,
          etaSeconds: undefined,
          etaReliable: false,
          message: summary.verifiedBytes > 0 ? `Resuming from ${this._formatBytes(summary.verifiedBytes)} verified...` : '',
          pauseRequested: false
        })
        return
      }
      let existingBytes = job.downloadedBytes || 0
      if (fs.existsSync(partPath)) {
        try {
          existingBytes = Math.max(existingBytes, fs.statSync(partPath).size)
        } catch {}
      }

      const total = job.payloadBytes || job.downloadBytes || 0
      const pct = total > 0 ? Math.min(99.9, (existingBytes / total) * 100) : job.percent

      this._update(jobId, {
        status: 'Queued',
        percent: pct,
        downloadedBytes: existingBytes,
        speedMbps: 0,
        etaSeconds: undefined,
        message: existingBytes > 0 ? `Resuming from ${this._formatBytes(existingBytes)}...` : '',
        pauseRequested: false
      })
    }
  }

  async removeJob(jobId: string, deleteFiles: boolean): Promise<void> {
    this._cancelAutoResume(jobId)
    this._clearPauseForceTimer(jobId)
    this.autoResumeAttempts.delete(jobId)
    this.notifiedDropIds.delete(jobId)
    this.lastActivityAt.delete(jobId)

    const job = this.jobs.get(jobId)
    if (!job) return

    if (job._abortController) job._abortController.abort()
    if (job._zipExtractor) {
      const ex = job._zipExtractor
      delete job._zipExtractor
      await (deleteFiles ? ex.cancel() : ex.pause()).catch(() => {})
    }
    this._stopStallWatcherIfIdle()

    if (deleteFiles) {
      if (job._partialPath && fs.existsSync(job._partialPath)) {
        try { fs.unlinkSync(job._partialPath) } catch {}
      }
      cleanupRarTempFiles(job.destination)
      cleanupZipTempFiles(job.destination, job.id)
    }

    this.jobs.delete(jobId)
    try {
      const db = getDB()
      db.prepare('UPDATE library SET download_id = NULL WHERE download_id = ?').run(jobId)
      db.prepare('DELETE FROM downloads WHERE id = ?').run(jobId)
    } catch (e) {
      console.error('[Engine] Failed to delete job from DB:', e)
    }
    this.sender('download:removed', jobId)
  }

  async clearCompleted(): Promise<void> {
    const finishedStatuses = ['Completed', 'Cancelled', 'Failed', 'Error']
    const toRemove = Array.from(this.jobs.values())
      .filter(j => finishedStatuses.includes(j.status))
    for (const job of toRemove) {
      this._cancelAutoResume(job.id)
      this._clearPauseForceTimer(job.id)
      this.autoResumeAttempts.delete(job.id)
      this.notifiedDropIds.delete(job.id)
      this.lastActivityAt.delete(job.id)
      this.jobs.delete(job.id)
    }
    try {
      const db = getDB()
      db.prepare(
        "UPDATE library SET download_id = NULL WHERE download_id IN (SELECT id FROM downloads WHERE status IN ('Completed', 'Cancelled', 'Failed', 'Error'))"
      ).run()
      db.prepare(
        "DELETE FROM downloads WHERE status IN ('Completed', 'Cancelled', 'Failed', 'Error')"
      ).run()
    } catch (e) {
      console.error('[Engine] Failed to clear completed jobs from DB:', e)
    }
    this._emitAll()
  }

  async pauseAll(): Promise<void> {
    const active = this.getActive()
    await Promise.all(active.map(j => this.pauseJob(j.id)))
  }

  async resumeAll(): Promise<void> {
    const paused = this.getAll().filter(j => j.status === 'Paused' || j.status === 'Interrupted')
    for (const j of paused) {
      await this.resumeJob(j.id, j.status === 'Interrupted')
    }
  }

  pauseAllForShutdown(): void {
    // Cancel pending auto-resume timers and stall watchers cleanly on shutdown
    for (const jobId of this.autoResumeTimers.keys()) {
      this._cancelAutoResume(jobId)
    }
    for (const jobId of this.pauseForceTimers.keys()) {
      this._clearPauseForceTimer(jobId)
    }
    if (this.stallWatcherId) {
      clearInterval(this.stallWatcherId)
      this.stallWatcherId = null
    }
    // Synchronously signal all active downloads to pause
    for (const job of this.jobs.values()) {
      if (['Downloading', 'Starting', 'Extracting', 'Pausing'].includes(job.status)) {
        job.pauseRequested = true
        if (job._abortController) job._abortController.abort()
        if (job._zipExtractor) {
          void job._zipExtractor.pause().catch(() => {})
        }
        const summary = this._getZipResumedStateSummary(job)
        const denom = job.payloadBytes || job.downloadBytes || 0
        const patch: Partial<DownloadJob> = {
          status: 'Interrupted',
          pauseRequested: false,
          speedMbps: 0,
          etaSeconds: undefined,
          etaReliable: false,
          message: 'App closed while downloading. Resume to continue.',
          updatedAt: Date.now() / 1000
        }
        if (summary.hasStateFile || summary.verifiedBytes > 0 || summary.activeBytes > 0) {
          patch.verifiedBytes = summary.verifiedBytes
          patch.activeBytes = summary.activeBytes
          patch.downloadedBytes = summary.verifiedBytes + summary.activeBytes
          if (denom > 0) {
            patch.percent = Math.max(0, Math.min(99.9, Math.round((summary.verifiedBytes / denom) * 1000) / 10))
          }
        }
        Object.assign(job, patch)
        this._saveJob(job)
      }
    }
  }

  recoverInterruptedDownloads(): void {
    const autoResumeOn = this._getSetting<boolean>('autoResumeInterrupted', false)
    for (const job of this.jobs.values()) {
      if (job.status === 'Interrupted') {
        this.sender('download:update', { ...job, _zipExtractor: undefined, _abortController: undefined })
        if (autoResumeOn) {
          this._scheduleAutoResume(job.id, 5000)
        }
      }
    }
  }

  public onAutoResumeSettingChanged(enabled: boolean): void {
    if (enabled) {
      for (const job of this.jobs.values()) {
        if (job.status === 'Interrupted' && !job.pauseRequested) {
          this._scheduleAutoResume(job.id, 3000)
        }
      }
    } else {
      for (const jobId of Array.from(this.autoResumeTimers.keys())) {
        this._cancelAutoResume(jobId)
        this.autoResumeAttempts.delete(jobId)
        const job = this.jobs.get(jobId)
        if (job && job.status === 'Interrupted') {
          this._update(jobId, {
            message: 'Connection interrupted. Click Force Resume to continue or toggle Auto-Resume ON.'
          })
        }
      }
    }
  }

  reorderJob(jobId: string, direction: 'up' | 'down'): void {
    const sorted = this.getAll()
    const idx = sorted.findIndex(j => j.id === jobId)
    if (idx < 0) return
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1
    if (swapIdx < 0 || swapIdx >= sorted.length) return
    
    const posA = sorted[idx].queuePosition
    const posB = sorted[swapIdx].queuePosition
    this._update(sorted[idx].id, { queuePosition: posB })
    this._update(sorted[swapIdx].id, { queuePosition: posA })
    this._emitAll()
  }

  prioritizeJob(jobId: string): void {
    this._update(jobId, { queuePosition: -1 })
    this._emitAll()
  }

  // ── Hash Verification ────────────────────────────────────────────────────

  async computeHash(jobId: string): Promise<string> {
    const job = this.jobs.get(jobId)
    if (!job) throw new Error('Job not found')

    const filename = this._extractFilename(job.url)
    const filePath = path.join(job.destination, filename)
    
    if (!fs.existsSync(filePath)) {
      throw new Error(`File not found: ${filePath}`)
    }

    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256')
      const stream = fs.createReadStream(filePath)
      stream.on('data', chunk => hash.update(chunk))
      stream.on('end', () => {
        const digest = hash.digest('hex')
        this._update(jobId, { sha256: digest })
        resolve(digest)
      })
      stream.on('error', reject)
    })
  }

  // ── Helpers & Auto-Resume Scheduler ──────────────────────────────────────

  private _getSetting<T>(key: string, fallback: T): T {
    try {
      const db = getDB()
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
      if (row && row.value !== undefined) {
        return JSON.parse(row.value) as T
      }
    } catch {}
    return fallback
  }

  private _getMaxConcurrent(): number {
    const val = Number(this._getSetting<number>('maxConcurrent', DEFAULT_MAX_ACTIVE))
    if (isNaN(val) || val < 1) return DEFAULT_MAX_ACTIVE
    return Math.min(5, Math.floor(val))
  }

  private _getPartPath(job: DownloadJob): string {
    const filename = this._resolveFilename(job)
    const zadlPath = path.join(job.destination, filename + '.zadl')
    const legacyNfdlPath = path.join(job.destination, filename + '.nfdl')
    if (!fs.existsSync(zadlPath) && fs.existsSync(legacyNfdlPath)) {
      try {
        fs.renameSync(legacyNfdlPath, zadlPath)
      } catch {
        return legacyNfdlPath
      }
    }
    return zadlPath
  }

  private _cancelAutoResume(jobId: string): void {
    const existing = this.autoResumeTimers.get(jobId)
    if (existing) {
      clearInterval(existing as any)
      clearTimeout(existing as any)
      this.autoResumeTimers.delete(jobId)
    }
  }

  private _clearPauseForceTimer(jobId: string): void {
    const existing = this.pauseForceTimers.get(jobId)
    if (existing) {
      clearTimeout(existing)
      this.pauseForceTimers.delete(jobId)
    }
  }

  private _sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        const err: any = new Error('AbortError')
        err.name = 'AbortError'
        reject(err)
        return
      }
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      const onAbort = () => {
        clearTimeout(timer)
        const err: any = new Error('AbortError')
        err.name = 'AbortError'
        reject(err)
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  private _ensureStallWatcher(): void {
    if (this.stallWatcherId) return
    this.stallWatcherId = setInterval(() => {
      const now = Date.now()
      const activeJobs = Array.from(this.jobs.values()).filter(j =>
        ['Downloading', 'Starting'].includes(j.status)
      )

      if (activeJobs.length === 0) {
        this._stopStallWatcherIfIdle()
        return
      }

      for (const job of activeJobs) {
        if (job.pauseRequested || job._interruptedByWatchdog || this.stallCheckInFlight.has(job.id)) {
          continue
        }
        const lastAt = this.lastActivityAt.get(job.id) ?? now
        const stalledMs = now - lastAt
        const isInitializing = (job.downloadedBytes || 0) === 0

        // Allow generous handshake window before declaring a stall while 0 bytes have arrived yet
        const warnAfterMs = isInitializing ? 12000 : 4000
        const checkAfterMs = isInitializing ? 16000 : 7000

        if (stalledMs >= warnAfterMs && stalledMs < checkAfterMs) {
          if (job.speedMbps > 0 || !job.message.toLowerCase().includes('stalled')) {
            this._update(job.id, {
              speedMbps: 0,
              etaSeconds: undefined,
              message: isInitializing ? 'Connecting to stream mirror...' : 'Connection stalled (0 B/s) — checking network...'
            })
          }
        }

        if (stalledMs >= checkAfterMs) {
          this.stallCheckInFlight.add(job.id)
          this._checkConnectivity(job.url).then(({ internetUp, hostUp }) => {
            this.stallCheckInFlight.delete(job.id)
            const latest = this.jobs.get(job.id)
            if (!latest || !['Downloading', 'Starting'].includes(latest.status)) return
            if (latest.pauseRequested || latest._interruptedByWatchdog) return

            const currentStallMs = Date.now() - (this.lastActivityAt.get(job.id) ?? 0)
            if (currentStallMs < checkAfterMs) return // Data resumed while probing!

            // Only flag network interruption immediately if internet is genuinely unreachable
            if (!internetUp) {
              this._handleNetworkInterruption(job.id, 'Download interrupted due to a network issue (connection lost).')
              return
            }

            const timeoutLimitMs = isInitializing ? 45000 : 30000
            if (currentStallMs >= timeoutLimitMs) {
              const reason = !hostUp
                ? 'Download server is not responding (connection timed out).'
                : 'Stream stalled for too long (server timed out).'
              this._handleNetworkInterruption(job.id, reason)
            }
          }).catch(() => {
            this.stallCheckInFlight.delete(job.id)
          })
        }
      }
    }, 1000)
    this.stallWatcherId.unref?.()
  }

  private _stopStallWatcherIfIdle(): void {
    const hasActive = Array.from(this.jobs.values()).some(j =>
      ['Downloading', 'Starting'].includes(j.status)
    )
    if (!hasActive && this.stallWatcherId) {
      clearInterval(this.stallWatcherId)
      this.stallWatcherId = null
    }
  }

  private _handleNetworkInterruption(jobId: string, reason: string): void {
    const job = this.jobs.get(jobId)
    if (!job || job._cancelRequested || job.pauseRequested || job.status === 'Paused' || job.status === 'Cancelled') return
    if (job.status === 'Interrupted' && this.autoResumeTimers.has(jobId)) return

    job._interruptedByWatchdog = true
    this._clearPauseForceTimer(jobId)
    this.lastActivityAt.delete(jobId)

    if (job._zipExtractor) {
      const ex = job._zipExtractor
      delete job._zipExtractor
      void ex.pause().catch(() => {})
    }
    if (job._abortController) {
      try { job._abortController.abort() } catch {}
      delete job._abortController
    }
    this._stopStallWatcherIfIdle()

    const autoResumeOn = this._getSetting<boolean>('autoResumeInterrupted', false)
    const savedBytes = this._formatBytes(job.downloadedBytes || 0)
    const msg = autoResumeOn
      ? `${reason} Auto-Resume active…`
      : `${reason} Saved at ${savedBytes}. Click Force Resume or enable Auto-Resume.`

    const summary = this._getZipResumedStateSummary(job)
    const denom = job.payloadBytes || job.downloadBytes || 0
    const interruptUpdate: Partial<DownloadJob> = {
      status: 'Interrupted',
      speedMbps: 0,
      etaSeconds: undefined,
      etaReliable: false,
      message: msg
    }
    if (summary.hasStateFile) {
      interruptUpdate.verifiedBytes = summary.verifiedBytes
      interruptUpdate.activeBytes = summary.activeBytes
      interruptUpdate.downloadedBytes = summary.verifiedBytes + summary.activeBytes
      if (denom > 0) {
        interruptUpdate.percent = Math.max(0, Math.min(99.9, Math.round((summary.verifiedBytes / denom) * 1000) / 10))
      }
    }
    this._update(jobId, interruptUpdate)

    if (!this.notifiedDropIds.has(jobId)) {
      this.notifiedDropIds.add(jobId)
      addHistoryEvent('error', job.name, reason, jobId)
      this.notif('Download Interrupted (Network Issue)', `${job.name}: ${reason}`)
      this.sender('download:interrupted', {
        id: job.id,
        name: job.gameTitle || job.name,
        reason,
        autoResumeOn,
        downloadedBytes: job.downloadedBytes || 0
      })
    }

    if (autoResumeOn) {
      this._scheduleAutoResume(jobId)
    }
  }

  private _probeTcp(host: string, port: number, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const sock = net.createConnection({ host, port, autoSelectFamily: true, timeout: timeoutMs }, () => {
          sock.destroy()
          resolve(true)
        })
        sock.on('timeout', () => { sock.destroy(); resolve(false) })
        sock.on('error', () => { sock.destroy(); resolve(false) })
      } catch {
        resolve(false)
      }
    })
  }

  private async _checkConnectivity(rawUrl: string): Promise<{ internetUp: boolean; hostUp: boolean }> {
    let host = ''
    let port = 443
    try {
      const u = new URL(rawUrl)
      host = u.hostname
      port = u.port ? parseInt(u.port, 10) : (u.protocol === 'https:' ? 443 : 80)
    } catch {
      return { internetUp: false, hostUp: false }
    }

    const hostUp = await this._probeTcp(host, port, 4000)
    if (hostUp) {
      return { internetUp: true, hostUp: true }
    }

    // Target host may reject bare TCP or use an unreachable IPv6 route; verify general internet connectivity
    const [cfOk, dnsOk] = await Promise.all([
      this._probeTcp('1.1.1.1', 443, 3000),
      new Promise<boolean>((resolve) => {
        dns.lookup(host, { family: 4 }, (err) => resolve(!err))
      })
    ])
    return { internetUp: cfOk || dnsOk, hostUp: false }
  }

  private async _hasHostConnectivity(rawUrl: string): Promise<boolean> {
    const { internetUp } = await this._checkConnectivity(rawUrl)
    return internetUp
  }

  private _scheduleAutoResume(jobId: string, overrideDelayMs?: number): void {
    if (!this._getSetting<boolean>('autoResumeInterrupted', false)) return

    const job = this.jobs.get(jobId)
    if (!job || job.status !== 'Interrupted' || job.pauseRequested) return

    this._cancelAutoResume(jobId)

    const attempt = (this.autoResumeAttempts.get(jobId) || 0) + 1
    this.autoResumeAttempts.set(jobId, attempt)

    const configuredSec = Math.max(5, Math.min(300, Number(this._getSetting<number>('autoResumeDelaySeconds', 15)) || 15))
    const initialSec = overrideDelayMs != null
      ? Math.max(1, Math.round(overrideDelayMs / 1000))
      : (attempt === 1 ? configuredSec : Math.min(10, configuredSec))

    let remainingSec = initialSec

    const formatCountdownMsg = (sec: number) =>
      attempt === 1
        ? `Interrupted due to a network issue. Auto-resuming in ${sec}s (Attempt #${attempt})…`
        : `Waiting for network connection… Next check in ${sec}s (Attempt #${attempt})…`

    this._update(jobId, {
      speedMbps: 0,
      etaSeconds: undefined,
      message: formatCountdownMsg(remainingSec)
    })

    const tryAutoResumeNow = async () => {
      this._cancelAutoResume(jobId)

      const currentJob = this.jobs.get(jobId)
      if (!currentJob || currentJob.status !== 'Interrupted' || currentJob.pauseRequested) return
      if (!this._getSetting<boolean>('autoResumeInterrupted', false)) return

      if (this.getActive().length >= this._getMaxConcurrent()) {
        this._update(jobId, {
          message: 'Auto-Resume waiting for an active download slot…'
        })
        this._scheduleAutoResume(jobId, 6000)
        return
      }

      this._update(jobId, {
        message: `Checking internet connection (Attempt #${attempt})…`
      })

      const reachable = await this._hasHostConnectivity(currentJob.url)
      if (!reachable) {
        // Re-schedule short 5s check while internet is offline so recovery happens right when network returns
        this._scheduleAutoResume(jobId, 5000)
        return
      }

      const resumeMsg = currentJob.downloadedBytes > 0
        ? `Network restored! Automatically resuming from ${this._formatBytes(currentJob.downloadedBytes)}…`
        : 'Network restored! Automatically resuming download…'

      this._update(jobId, { message: resumeMsg })
      this.sender('download:auto-resumed', {
        id: currentJob.id,
        name: currentJob.gameTitle || currentJob.name,
        downloadedBytes: currentJob.downloadedBytes || 0
      })
      this.notif('Network Restored — Auto-Resuming', `Automatically resuming ${currentJob.gameTitle || currentJob.name}.`)

      try {
        await this.resumeJob(jobId, true, true)
      } catch (err: any) {
        const msg = err?.message || String(err)
        if (msg.toLowerCase().includes('insufficient disk space')) {
          this.autoResumeAttempts.delete(jobId)
          this._update(jobId, { status: 'Error', message: msg })
        } else {
          const latest = this.jobs.get(jobId)
          if (latest && latest.status === 'Interrupted' && this._getSetting<boolean>('autoResumeInterrupted', false)) {
            this._scheduleAutoResume(jobId, 5000)
          }
        }
      }
    }

    const interval = setInterval(() => {
      const currentJob = this.jobs.get(jobId)
      if (!currentJob || currentJob.status !== 'Interrupted' || currentJob.pauseRequested || !this._getSetting<boolean>('autoResumeInterrupted', false)) {
        this._cancelAutoResume(jobId)
        return
      }

      remainingSec--
      if (remainingSec > 0) {
        // Emit lightweight countdown update without disk churn
        currentJob.message = formatCountdownMsg(remainingSec)
        this._emit(currentJob)
      } else {
        void tryAutoResumeNow()
      }
    }, 1000)
    ;(interval as any).unref?.()

    this.autoResumeTimers.set(jobId, interval as any)
  }

  private _resolveFilename(job: DownloadJob): string {
    const remoteRaw = (job.remoteFilename || '').trim()
    const raw = (job.name || '').trim()
    const exts = ['.zip', '.rar', '.7z', '.iso', '.bin', '.tar', '.gz', '.exe', '.pkg', '.apk']
    const sanitize = (s: string) => s.replace(/[/\\?%*:|"<>]/g, '_').trim().slice(0, 120)

    if (remoteRaw && exts.some(e => remoteRaw.toLowerCase().endsWith(e)) && remoteRaw.length <= 120) {
      return sanitize(remoteRaw)
    }
    const hasExt = exts.some(e => raw.toLowerCase().endsWith(e))
    if (hasExt && raw.length <= 120) {
      return sanitize(raw)
    }
    const fromUrl = this._extractFilename(job.url)
    const urlHasExt = exts.some(e => fromUrl.toLowerCase().endsWith(e))
    if (urlHasExt && fromUrl.length <= 120) {
      return sanitize(fromUrl)
    }
    if (raw && raw !== 'Game Download' && raw !== 'Download' && raw.length <= 100) {
      return sanitize(raw) + '.zip'
    }
    return sanitize(fromUrl)
  }

  private _extractName(url: string): string {
    try {
      const u = new URL(url)
      const parts = u.pathname.split('/').filter(Boolean)
      const leaf = parts[parts.length - 1] || u.hostname
      let decoded = leaf
      try { decoded = decodeURIComponent(leaf) } catch {}
      if (decoded.length > 60 && !decoded.includes(' ') && !/\.(zip|rar|7z|iso|exe)$/i.test(decoded)) {
        return 'Game Download'
      }
      return decoded.slice(0, 80)
    } catch {
      return 'Download'
    }
  }

  private _extractFilename(url: string): string {
    try {
      const u = new URL(url)
      const parts = u.pathname.split('/').filter(Boolean)
      let leaf = parts[parts.length - 1] || 'download'
      try { leaf = decodeURIComponent(leaf) } catch {}
      if (leaf.length > 80 && !/\.(zip|rar|7z|iso|exe|bin|tar|gz)$/i.test(leaf)) {
        const shortHash = crypto.createHash('sha1').update(url).digest('hex').slice(0, 8)
        return `download_${shortHash}.zip`
      }
      return leaf.slice(0, 100)
    } catch {
      return 'download.zip'
    }
  }

  private _formatBytes(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    let val = bytes
    for (const unit of units) {
      if (val < 1024 || unit === 'TB') return `${val.toFixed(1)} ${unit}`
      val /= 1024
    }
    return `${val.toFixed(1)} TB`
  }

  private _getFreeSpace(dirPath: string): number | null {
    try {
      // Use df on Windows via statvfs equivalent
      const { execSync } = require('child_process')
      const drive = path.parse(dirPath).root || 'C:\\'
      const result = execSync(
        `powershell -Command "Get-PSDrive ${drive.charAt(0)} | Select-Object -ExpandProperty Free"`,
        { encoding: 'utf8', timeout: 3000 }
      ).trim()
      const bytes = parseInt(result, 10)
      return isNaN(bytes) ? null : bytes
    } catch {
      try {
        // Fallback: check fs.statSync on existing path ancestor
        let p = dirPath
        while (p && !fs.existsSync(p)) {
          p = path.dirname(p)
        }
        // Node doesn't expose free space natively, return null gracefully
        return null
      } catch {
        return null
      }
    }
  }

  private _autoAddToLibrary(job: DownloadJob): void {
    try {
      const db = getDB()
      const title = job.gameTitle || job.name || 'Game'
      const existing = db.prepare('SELECT id FROM library WHERE download_id = ? OR title = ?').get(job.id, title)
      if (existing) return

      let foundExe = ''
      try {
        if (fs.existsSync(job.destination)) {
          const files = fs.readdirSync(job.destination)
          const exeFile = files.find(f => f.toLowerCase().endsWith('.exe') && !f.toLowerCase().includes('unins'))
          if (exeFile) {
            foundExe = path.join(job.destination, exeFile)
          } else {
            for (const f of files) {
              const subPath = path.join(job.destination, f)
              if (fs.statSync(subPath).isDirectory()) {
                const subFiles = fs.readdirSync(subPath)
                const subExe = subFiles.find(sf => sf.toLowerCase().endsWith('.exe') && !sf.toLowerCase().includes('unins'))
                if (subExe) {
                  foundExe = path.join(subPath, subExe)
                  break
                }
              }
            }
          }
        }
      } catch {}

      const now = Math.floor(Date.now() / 1000)
      const id = crypto.randomUUID()
      const installSize = job.payloadBytes || job.downloadBytes || 0

      db.prepare(`
        INSERT INTO library (
          id, title, cover_url, background_url, trailer_url, screenshots, description,
          install_path, exe_path, version, status, download_id,
          size_bytes, install_size, playtime_seconds, total_played_seconds, last_played,
          provider, added_at, updated_at
        ) VALUES (
          @id, @title, @cover_url, @background_url, @trailer_url, '[]', '',
          @install_path, @exe_path, '1.0', 'installed', @download_id,
          @size_bytes, @install_size, 0, 0, null,
          'download', @added_at, @updated_at
        )
      `).run({
        id,
        title,
        cover_url: job.coverUrl || null,
        background_url: job.backgroundUrl || null,
        trailer_url: job.trailerUrl || null,
        install_path: job.destination,
        exe_path: foundExe || null,
        download_id: job.id,
        size_bytes: installSize,
        install_size: installSize,
        added_at: now,
        updated_at: now,
      })

      this.sender('library:refresh')
    } catch (e) {
      console.warn('[Engine] Auto-add to library failed:', e)
    }
  }
}
