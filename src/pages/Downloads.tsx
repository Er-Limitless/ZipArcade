import React, { useState, useEffect, useRef, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Download,
  Play,
  Pause,
  RotateCw,
  X,
  FolderOpen,
  ArrowUp,
  ArrowDown,
  HardDrive,
  Zap,
  Layers,
  Activity,
  CheckCircle2,
  AlertTriangle,
  Terminal,
  ChevronDown,
  ArrowRight,
  ExternalLink,
  Gamepad2,
  Copy,
  Clock,
  Film,
  Moon,
  Power,
  LogOut,
  Puzzle,
  Check,
} from 'lucide-react'
import { useStore, DownloadJob } from '../store'
import { getJobProgressMetrics } from '../utils/progress'
import {
  formatBytes,
  formatSpeed,
  formatDuration,
  formatDate,
  statusColor,
  statusBg,
  extractDomain,
  extractGameName,
  cleanFilenameToGameTitle,
  cleanPageTitleToGameTitle,
  isTokenOrGibberish,
} from '../utils/format'
import { ProgressRing } from '../components/ProgressRing'
import { GameThumbnail } from '../components/GameThumbnail'
import { BlocksHero } from '../components/BlocksHero'
import { TrailerPlayer } from '../components/TrailerPlayer'

// ---------------------------------------------------------------------------
// Types & Filters
// ---------------------------------------------------------------------------
type FilterTab = 'All' | 'Active' | 'Queued' | 'Completed'

interface AnalysisData {
  url: string
  directUrl: string
  referrer?: string
  title: string
  coverUrl?: string
  backgroundUrl?: string
  trailerUrl?: string
  playtimeMain?: number
  playtimeMainExtra?: number
  playtimeCompletionist?: number
  domain: string
  payloadBytes: number | null
  estimatedPayloadBytes: number | null
  downloadBytes: number | null
  filesCount: number | null
  remoteFilename?: string
  estimateSource: string
  estimateNote: string
  requiresBrowser?: boolean
  message?: string
}

function matchesFilter(job: DownloadJob, tab: FilterTab): boolean {
  switch (tab) {
    case 'All':
      return true
    case 'Active':
      return ['Downloading', 'Starting', 'Extracting', 'Verifying', 'Inspecting', 'Pausing', 'Paused', 'Interrupted'].includes(job.status)
    case 'Queued':
      return job.status === 'Queued'
    case 'Completed':
      return ['Completed', 'Cancelled', 'Failed', 'Error'].includes(job.status)
    default:
      return true
  }
}

// ---------------------------------------------------------------------------
// Blocks.fun Style Download Card
// ---------------------------------------------------------------------------
const DownloadCard: React.FC<{
  job: DownloadJob
  expanded: boolean
  onToggle: () => void
  onMoveUp?: () => void
  onMoveDown?: () => void
  canMoveUp?: boolean
  canMoveDown?: boolean
}> = ({ job, expanded, onToggle, onMoveUp, onMoveDown, canMoveUp, canMoveDown }) => {
  const { addToast, removeDownload, library, settings, updateSetting } = useStore()

  const isActive = ['Downloading', 'Starting', 'Extracting', 'Verifying', 'Inspecting'].includes(job.status)
  const isPausing = job.status === 'Pausing'
  const isPaused = job.status === 'Paused'
  const isInterrupted = job.status === 'Interrupted'
  const isCompleted = job.status === 'Completed'
  const isFailed = job.status === 'Failed' || job.status === 'Error'
  const isCancelled = job.status === 'Cancelled'
  const isQueued = job.status === 'Queued'
  const autoResumeOn = Boolean(settings?.autoResumeInterrupted)
  const [copiedLink, setCopiedLink] = useState(false)

  // Look for registered game in library to see if executable exists
  const libraryGame = library.find(g => g.downloadId === job.id || g.title.toLowerCase() === (job.gameTitle || job.name).toLowerCase())

  const handlePause = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try { await window.api?.downloads?.pause(job.id) } catch {}
  }
  const handleResume = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      const res = await window.api?.downloads?.resume(job.id, isInterrupted || isFailed || isPausing)
      if (!res?.success) {
        addToast({ type: 'error', title: 'Cannot resume', message: res?.error })
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Error', message: err?.message })
    }
  }
  const handleToggleAutoResumeQuick = async (e: React.MouseEvent) => {
    e.stopPropagation()
    const next = !autoResumeOn
    updateSetting('autoResumeInterrupted', next)
    try {
      await window.api?.settings?.set('autoResumeInterrupted', next)
      addToast({
        type: next ? 'success' : 'info',
        title: next ? 'Force Auto-Resume Enabled' : 'Force Auto-Resume Disabled',
        message: next
          ? 'Interrupted downloads will automatically resume after network recovery.'
          : 'Automatic retry on network interruption turned off.',
      })
    } catch {}
  }
  const handleStart = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      const res = await window.api?.downloads?.start(job.id)
      if (!res?.success) {
        addToast({ type: 'error', title: 'Cannot start download', message: res?.error })
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Error', message: err?.message })
    }
  }
  const handleRetry = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      // By default, retry resumes from where it left off
      const res = await window.api?.downloads?.retry(job.id, false)
      if (!res?.success) {
        addToast({ type: 'error', title: 'Cannot resume download', message: res?.error })
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Error', message: err?.message })
    }
  }
  const handleRestartFromScratch = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      // Deletes partial files and restarts from 0
      const res = await window.api?.downloads?.retry(job.id, true)
      if (!res?.success) {
        addToast({ type: 'error', title: 'Cannot restart download', message: res?.error })
      } else {
        addToast({ type: 'info', title: 'Restarting Download', message: 'Cleared old partial files and restarted.' })
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Error', message: err?.message })
    }
  }
  const handleCancel = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      if (isCancelled || isFailed) {
        await window.api?.downloads?.remove(job.id, true)
        removeDownload(job.id)
        return
      }
      const res = await window.api?.downloads?.cancel(job.id)
      if (res && !res.success) {
        addToast({ type: 'error', title: 'Cancel Failed', message: res.error || 'Could not cancel download' })
      } else {
        addToast({
          type: 'info',
          title: 'Download Cancelled',
          message: 'Stopped download and deleted partial files.'
        })
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Cancel Error', message: err?.message || String(err) })
    }
  }
  const handleCopySourceUrl = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      await navigator.clipboard.writeText(job.url)
      setCopiedLink(true)
      addToast({ type: 'info', title: 'Link Copied', message: 'Download URL copied to clipboard.' })
      setTimeout(() => setCopiedLink(false), 2000)
    } catch {}
  }
  const handleRemove = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      await window.api?.downloads?.remove(job.id, false)
      removeDownload(job.id)
    } catch {}
  }
  const handleOpenFolder = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try { await window.api?.shell?.openPath(job.destination) } catch {}
  }
  const handleLaunchGame = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (libraryGame?.id) {
      try {
        const res = await window.api?.library?.launch(libraryGame.id)
        if (res && !res.success) {
          addToast({ type: 'warning', title: 'Launch Executable Missing', message: res.error || 'Please select game executable in My Games' })
        }
      } catch {}
    } else {
      try { await window.api?.shell?.openPath(job.destination) } catch {}
    }
  }

  const metrics = getJobProgressMetrics(job)

  const statusBorder = isActive
    ? 'border-nf-accent/60 shadow-accent'
    : isCompleted
    ? 'border-emerald-500/40'
    : isFailed
    ? 'border-rose-500/40'
    : 'border-nf-border/70 hover:border-nf-border-bright'

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.98 }}
      className={`bg-nf-panel/90 border rounded-2xl overflow-hidden transition-all duration-200 backdrop-blur-md ${statusBorder}`}
    >
      {/* ── MAIN COMPACT ROW ────────────────────────────────────────── */}
      <div
        className="flex items-center gap-4 p-4 cursor-pointer select-none"
        onClick={onToggle}
      >
        {/* Cover / Icon */}
        <div className="relative flex-shrink-0 w-14 h-14 rounded-xl overflow-hidden bg-nf-surface border border-nf-border/60">
          <GameThumbnail
            coverUrl={job.coverUrl}
            title={job.gameTitle ?? job.name}
            className="w-full h-full"
            iconSize={22}
          />
          {isActive && (
            <span className="absolute bottom-1 right-1 w-2.5 h-2.5 rounded-full bg-orange-500 animate-pulse border-2 border-nf-panel" />
          )}
        </div>

        {/* Title, Badge & Progress */}
        <div className="flex-1 min-w-0 space-y-2">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="text-sm font-display font-bold text-white truncate max-w-[280px] sm:max-w-md">
              {job.gameTitle ?? job.name}
            </span>
            <span
              className={`text-[9px] font-display font-bold uppercase tracking-wider px-2 py-0.5 rounded-md border ${
                isActive
                  ? 'bg-nf-accent/15 border-nf-accent/40 text-nf-accent'
                  : isCompleted
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                  : isFailed
                  ? 'bg-rose-500/15 border-rose-500/40 text-rose-400'
                  : isInterrupted
                  ? 'bg-orange-500/15 border-orange-500/40 text-orange-400'
                  : isPaused
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
                  : 'bg-nf-surface border-nf-border text-nf-text-dim'
              }`}
            >
              //{job.status}
            </span>
            {job.sourceDomain && (
              <span className="text-[10px] font-mono text-nf-muted hidden md:inline">
                [{job.sourceDomain}]
              </span>
            )}
          </div>

          {/* Progress Bar (Solid: Verified, Lighter Overlay: Active Unfinished) */}
          <div className="relative h-2 bg-nf-surface rounded-full overflow-hidden border border-nf-border/60">
            {metrics.hasActiveOverlay && (
              <motion.div
                className="absolute inset-y-0 left-0 rounded-full bg-nf-accent/30 border-r border-nf-accent/60"
                animate={{ width: `${metrics.combinedPercent}%` }}
                transition={{ duration: 0.3, ease: 'easeOut' }}
                title={`Active unverified work: ${formatBytes(metrics.activeBytes)}`}
              />
            )}
            <motion.div
              className={`relative z-10 h-full rounded-full ${
                isActive
                  ? 'bg-gradient-to-r from-nf-accent via-nf-orange-glow to-nf-purple'
                  : isCompleted
                  ? 'bg-gradient-to-r from-emerald-500 to-teal-400'
                  : isPaused
                  ? 'bg-amber-500'
                  : isFailed
                  ? 'bg-rose-500'
                  : 'bg-nf-border-bright'
              }`}
              animate={{ width: `${metrics.verifiedPercent}%` }}
              transition={{ duration: 0.3, ease: 'easeOut' }}
            />
          </div>

          {/* Separated Verified / Active / Network Speed Telemetry */}
          {metrics.hasSplitTelemetry && (isActive || isPaused || isPausing || isInterrupted || metrics.verifiedBytes > 0 || metrics.activeBytes > 0) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono text-nf-muted tabular-nums">
              <span className="text-nf-text-dim">
                Verified:{' '}
                <span className="text-white font-semibold">{formatBytes(metrics.verifiedBytes)}</span>
                {metrics.totalBytes > 0 ? ` / ${formatBytes(metrics.totalBytes)}` : ''}
              </span>
              {metrics.activeBytes > 0 && (
                <span className="text-nf-accent/90">
                  Active: <span className="font-semibold">{formatBytes(metrics.activeBytes)}</span> in progress
                </span>
              )}
              {isActive && (
                <span>
                  Network speed:{' '}
                  <span className="text-nf-accent font-semibold">{formatSpeed(job.speedMbps)}</span>
                </span>
              )}
            </div>
          )}

          {/* Live Interruption / Stall / Auto-Reconnect Status Banner */}
          {job.message && (
            isInterrupted ||
            isFailed ||
            isPausing ||
            isPaused ||
            (isActive && /reconnect|stall|restored|resum/i.test(job.message))
          ) && (
            <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] font-mono">
              <span
                className={`truncate ${
                  isFailed
                    ? 'text-rose-400'
                    : isInterrupted
                    ? 'text-orange-300 font-semibold'
                    : /restored/i.test(job.message)
                    ? 'text-emerald-400 font-semibold'
                    : 'text-amber-300'
                }`}
                title={job.message}
              >
                {job.message}
              </span>
              {isInterrupted && !autoResumeOn && (
                <button
                  type="button"
                  onClick={handleToggleAutoResumeQuick}
                  className="shrink-0 px-2 py-0.5 rounded bg-orange-500/15 border border-orange-500/40 text-orange-300 hover:bg-orange-500/25 text-[10px] font-bold transition-colors"
                >
                  Enable Auto-Resume
                </button>
              )}
            </div>
          )}
        </div>

        {/* Real-Time Metrics */}
        <div className="hidden sm:flex flex-col items-end gap-1 flex-shrink-0 min-w-[100px]">
          <span
            className="text-base font-display font-black text-white tabular-nums"
            title={metrics.hasSplitTelemetry ? 'Verified completed progress' : undefined}
          >
            {isCompleted || metrics.verifiedPercent === 0
              ? `${Math.round(metrics.verifiedPercent)}%`
              : `${metrics.verifiedPercent.toFixed(1)}%`}
          </span>
          {isActive && job.speedMbps > 0 && (
            <span className="text-[11px] font-mono font-bold text-nf-accent tabular-nums flex items-center gap-1">
              <Zap size={10} className="fill-current" />
              {formatSpeed(job.speedMbps)}
            </span>
          )}
          {isActive && (
            <span className="text-[10px] font-mono text-nf-muted tabular-nums">
              {job.etaSeconds != null && job.etaSeconds > 0
                ? `ETA ${formatDuration(job.etaSeconds)}`
                : 'ETA —'}
            </span>
          )}
          {isCompleted && (
            <span className="text-[10px] font-mono text-emerald-400 font-semibold">
              Ready to Play
            </span>
          )}
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-1.5 flex-shrink-0" onClick={e => e.stopPropagation()}>
          {/* Queued Action */}
          {isQueued && (
            <div className="flex items-center gap-1">
              {onMoveUp && canMoveUp && (
                <button
                  onClick={onMoveUp}
                  title="Move Up in Queue"
                  className="p-1.5 rounded-lg bg-nf-surface hover:bg-nf-border text-nf-text-dim hover:text-white transition-colors"
                >
                  <ArrowUp size={14} />
                </button>
              )}
              {onMoveDown && canMoveDown && (
                <button
                  onClick={onMoveDown}
                  title="Move Down in Queue"
                  className="p-1.5 rounded-lg bg-nf-surface hover:bg-nf-border text-nf-text-dim hover:text-white transition-colors"
                >
                  <ArrowDown size={14} />
                </button>
              )}
              <button
                onClick={handleStart}
                title="Start Download Now"
                className="px-3 py-1.5 rounded-xl bg-nf-accent text-white font-display font-bold text-xs hover:bg-nf-accent-hover transition-all flex items-center gap-1.5 shadow-accent"
              >
                <Play size={12} className="fill-current" />
                START
              </button>
            </div>
          )}

          {/* Active Download Controls */}
          {isActive && (
            <button
              onClick={handlePause}
              title="Pause Download"
              className="p-2 rounded-xl bg-nf-surface border border-nf-border text-amber-400 hover:bg-amber-500/10 transition-colors"
            >
              <Pause size={14} className="fill-current" />
            </button>
          )}

          {/* Pausing / Paused Controls */}
          {isPausing && (
            <button
              onClick={handleResume}
              title="Force Resume immediately"
              className="px-2.5 py-1.5 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-300 hover:bg-amber-500/25 transition-colors flex items-center gap-1.5 text-[11px] font-bold font-display"
            >
              <RotateCw size={12} className="animate-spin" />
              PAUSING…
            </button>
          )}
          {isPaused && (
            <button
              onClick={handleResume}
              title={job.downloadedBytes > 0 ? `Resume download from ${formatBytes(job.downloadedBytes)}` : "Resume Download"}
              className="p-2 rounded-xl bg-nf-accent text-white hover:bg-nf-accent-hover transition-colors shadow-accent"
            >
              <Play size={14} className="fill-current" />
            </button>
          )}

          {/* Interrupted / Failed Controls (Force Resume + Restart) */}
          {(isInterrupted || isFailed) && (
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleResume}
                title={job.downloadedBytes > 0 ? `Force Resume from ${formatBytes(job.downloadedBytes)}` : 'Force Resume Download'}
                className="px-2.5 py-1.5 rounded-xl bg-nf-accent text-white hover:bg-nf-accent-hover transition-colors shadow-accent flex items-center gap-1.5 text-xs font-bold font-display"
              >
                <Play size={12} className="fill-current" />
                FORCE RESUME
              </button>
              <button
                onClick={handleRestartFromScratch}
                title="Restart download from 0% (Deletes old partial file)"
                className="p-2 rounded-xl bg-nf-surface border border-nf-border text-nf-muted hover:text-rose-400 hover:border-rose-500/30 transition-colors"
              >
                <RotateCw size={13} />
              </button>
            </div>
          )}

          {/* Completed Controls */}
          {isCompleted && (
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleLaunchGame}
                title="Launch Game"
                className="px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-display font-bold text-xs flex items-center gap-1.5 transition-all shadow-lg shadow-emerald-500/20"
              >
                <Play size={12} className="fill-current" />
                PLAY
              </button>
              <button
                onClick={handleOpenFolder}
                title="Open Folder in File Explorer"
                className="p-2 rounded-xl bg-nf-surface border border-nf-border text-nf-text-dim hover:text-white hover:bg-nf-border transition-colors"
              >
                <FolderOpen size={14} />
              </button>
            </div>
          )}

          {/* Cancel / Remove Button */}
          {!isCompleted && (
            <button
              type="button"
              onClick={handleCancel}
              title={isCancelled || isFailed ? 'Remove from list' : 'Cancel download and delete partial files'}
              className="p-2 rounded-xl bg-nf-surface hover:bg-rose-500/10 text-nf-muted hover:text-rose-400 transition-colors"
            >
              <X size={14} />
            </button>
          )}

          {isCompleted && (
            <button
              onClick={handleRemove}
              title="Clear from History"
              className="p-2 rounded-xl bg-nf-surface hover:bg-rose-500/10 text-nf-muted hover:text-rose-400 transition-colors"
            >
              <X size={14} />
            </button>
          )}

          <ChevronDown
            size={16}
            className={`text-nf-muted transition-transform duration-200 ${expanded ? 'rotate-180 text-white' : ''}`}
          />
        </div>
      </div>

      {/* ── EXPANDED LIVE TERMINAL & EXTRACTION METRICS ─────────────── */}
      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25, ease: 'easeInOut' }}
            className="border-t border-nf-border/60 bg-nf-surface/50 p-4 space-y-4"
          >
            {/* Quick Metrics Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
              <div className="bg-nf-panel p-2.5 rounded-xl border border-nf-border/60">
                <span className="text-[10px] text-nf-muted uppercase block">Extracted Payload</span>
                <span className="text-sm font-bold text-nf-accent mt-0.5 block">
                  {formatBytes(job.payloadBytes ?? job.downloadBytes)}
                </span>
              </div>
              <div className="bg-nf-panel p-2.5 rounded-xl border border-nf-border/60">
                <span className="text-[10px] text-nf-muted uppercase block">
                  {metrics.hasSplitTelemetry ? 'Verified Extracted' : 'Downloaded Stream'}
                </span>
                <span className="text-sm font-bold text-white mt-0.5 block">
                  {formatBytes(metrics.verifiedBytes)}
                  {metrics.hasSplitTelemetry && metrics.activeBytes > 0 && (
                    <span className="block text-[10px] font-normal text-nf-accent/90 mt-0.5">
                      +{formatBytes(metrics.activeBytes)} active
                    </span>
                  )}
                </span>
              </div>
              <div className="bg-nf-panel p-2.5 rounded-xl border border-nf-border/60">
                <span className="text-[10px] text-nf-muted uppercase block">Parallel Workers</span>
                <span className="text-sm font-bold text-nf-purple mt-0.5 block">
                  {job.workers} Stream Workers
                </span>
              </div>
              <div className="bg-nf-panel p-2.5 rounded-xl border border-nf-border/60">
                <span className="text-[10px] text-nf-muted uppercase block">Destination Drive</span>
                <span className="text-sm font-bold text-emerald-400 mt-0.5 block truncate" title={job.destination}>
                  {job.destination}
                </span>
              </div>
            </div>

            {/* Source Download Link */}
            <div className="bg-nf-panel p-3 rounded-xl border border-nf-border/60 flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <span className="text-[10px] font-display font-bold text-nf-muted uppercase tracking-wider block mb-0.5">
                  Source Download Link
                </span>
                <p className="text-[11px] font-mono text-nf-text/90 truncate select-text" title={job.url}>
                  {job.url}
                </p>
              </div>
              <button
                type="button"
                onClick={handleCopySourceUrl}
                title="Copy download link"
                className={`px-3 py-1.5 rounded-lg border text-[11px] font-display font-bold transition-all flex items-center gap-1.5 shrink-0 ${
                  copiedLink
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                    : 'bg-nf-surface border-nf-border hover:border-nf-accent/50 text-nf-text-dim hover:text-white'
                }`}
              >
                {copiedLink ? <Check size={12} /> : <Copy size={12} />}
                {copiedLink ? 'COPIED' : 'COPY LINK'}
              </button>
            </div>

            {/* Live Terminal Log Viewer */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-display font-bold text-nf-muted uppercase tracking-wider">
                  <Terminal size={12} className="text-nf-accent" />
                  Live Extraction Stream Output
                </div>
                <span className="text-[10px] font-mono text-nf-muted">
                  {(useStore.getState().logs[job.id] || []).length} log events
                </span>
              </div>
              <div className="bg-[#08090E] border border-nf-border/80 rounded-xl p-3 max-h-40 overflow-y-auto font-mono text-[11px] space-y-1 select-text">
                {(useStore.getState().logs[job.id] || []).length > 0 ? (
                  (useStore.getState().logs[job.id] || []).map((line, idx) => (
                    <div key={idx} className="leading-relaxed">
                      <span className="text-nf-muted select-none">[{idx + 1}] </span>
                      <span className={line.toLowerCase().includes('error') ? 'text-rose-400 font-bold' : line.toLowerCase().includes('done') || line.toLowerCase().includes('complete') ? 'text-emerald-400 font-bold' : 'text-nf-text/90'}>
                        {line}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="text-nf-muted italic text-[11px]">
                    No terminal log events yet. Start the stream to view live extraction events.
                  </div>
                )}
              </div>
            </div>

            {/* Live Steam Mini Trailer (if available) */}
            {job.trailerUrl && (
              <div className="space-y-1.5 pt-2 border-t border-nf-border/60">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-display font-bold text-orange-400 uppercase tracking-wider">
                    <Film size={12} />
                    Steam Gameplay Video Stream
                  </div>
                  <span className="text-[10px] font-mono text-nf-muted">Live 480p/720p Direct Stream</span>
                </div>
                <div className="relative w-full aspect-video rounded-xl overflow-hidden border border-white/10 bg-black shadow-md">
                  <TrailerPlayer
                    src={job.trailerUrl}
                    poster={job.coverUrl}
                    controls
                    autoPlay={true}
                    muted={true}
                    className="w-full h-full"
                  />
                </div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  )
}

// ---------------------------------------------------------------------------
// Unified Downloads & Hub Page
// ---------------------------------------------------------------------------
export default function Downloads() {
  const {
    downloads,
    setDownloads,
    pendingUrl,
    setPendingUrl,
    pendingCatchMeta,
    setPendingCatchMeta,
    addToast,
    settings,
    updateSetting,
    storageInfo,
    library,
    setCurrentPage,
  } = useStore()

  const [activeTab, setActiveTab] = useState<FilterTab>('All')
  const [expandedId, setExpandedId] = useState<string | null>(null)

  // URL Input & Inspection State
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [analysisProgress, setAnalysisProgress] = useState<{
    percent: number
    stage: string
    detail: string
    elapsedSec: number
    completedSteps: string[]
  } | null>(null)
  const analysisRunIdRef = useRef<number>(0)
  const lastTriggeredUrlRef = useRef<string>('')
  const [analysis, setAnalysis] = useState<AnalysisData | null>(null)
  const [title, setTitle] = useState('')
  const [destination, setDestination] = useState('')
  const [destDriveInfo, setDestDriveInfo] = useState<{ free: number; total: number; drive: string } | null>(null)
  const [workers, setWorkers] = useState<number>(16)
  const [isStarting, setIsStarting] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  // Completion action state (nothing | sleep | shutdown | quit)
  const [completionAction, setCompletionAction] = useState<'nothing' | 'sleep' | 'shutdown' | 'quit'>(() => {
    return ((localStorage.getItem('ziparcade_completion_action') || localStorage.getItem('nightfall_completion_action')) as any) || 'nothing'
  })
  const [completionMenuOpen, setCompletionMenuOpen] = useState(false)
  const completionMenuRef = useRef<HTMLDivElement>(null)
  const [shutdownPending, setShutdownPending] = useState(false)
  const prevActiveCountRef = useRef<number>(0)

  useEffect(() => {
    if (!completionMenuOpen) return
    const handleOutsideClick = (e: MouseEvent) => {
      if (completionMenuRef.current && !completionMenuRef.current.contains(e.target as Node)) {
        setCompletionMenuOpen(false)
      }
    }
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCompletionMenuOpen(false)
    }
    document.addEventListener('mousedown', handleOutsideClick)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [completionMenuOpen])

  // First-time user browser extension banner state
  const [showExtensionBanner, setShowExtensionBanner] = useState(() => {
    const val = localStorage.getItem('ziparcade_extension_banner_dismissed') ?? localStorage.getItem('nightfall_extension_banner_dismissed')
    return val !== 'true'
  })
  const [showExtensionModal, setShowExtensionModal] = useState(false)


  // Query free space for the specific drive of the destination folder whenever destination changes
  useEffect(() => {
    if (!destination) return
    let isCurrent = true
    window.api?.storage?.getInfo(destination).then((res: any) => {
      if (isCurrent && res?.success && res.data) {
        setDestDriveInfo({
          free: res.data.free,
          total: res.data.total,
          drive: res.data.drive
        })
      }
    }).catch(() => {})
    return () => { isCurrent = false }
  }, [destination])


  // Auto-analyze pending URL if set from elsewhere (browser extension / paste)
  useEffect(() => {
    const trimmed = pendingUrl.trim()
    if (!trimmed) {
      lastTriggeredUrlRef.current = ''
      return
    }
    if ((trimmed.startsWith('http://') || trimmed.startsWith('https://')) &&
        lastTriggeredUrlRef.current !== trimmed &&
        (!analysis || analysis.url !== trimmed)) {
      lastTriggeredUrlRef.current = trimmed
      runAnalysis(trimmed)
    }
  }, [pendingUrl])


  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText()
      const trimmed = text.trim()
      if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        lastTriggeredUrlRef.current = trimmed
        setPendingUrl(trimmed)
        inputRef.current?.focus()
        runAnalysis(trimmed)
      } else {
        setPendingUrl(trimmed)
        inputRef.current?.focus()
      }
    } catch {
      inputRef.current?.focus()
    }
  }

  const cancelAnalysis = () => {
    analysisRunIdRef.current++
    setIsAnalyzing(false)
    setAnalysisProgress(null)
  }

  const runAnalysis = async (urlToAnalyze?: string) => {
    const rawUrl = (urlToAnalyze || pendingUrl).trim()
    if (!rawUrl) return
    if (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://')) {
      addToast({ type: 'error', title: 'Invalid URL', message: 'Please enter a valid HTTP or HTTPS URL' })
      return
    }

    const runId = ++analysisRunIdRef.current
    const startMs = Date.now()
    setIsAnalyzing(true)
    setAnalysis(null)

    let floorPercent = 12
    let ceilingPercent = 40
    const completedSteps: string[] = []
    let currentStage = 'Connecting to host & resolving download link...'
    let currentDetail = extractDomain(rawUrl)

    setAnalysisProgress({
      percent: floorPercent,
      stage: currentStage,
      detail: currentDetail,
      elapsedSec: 0,
      completedSteps: []
    })

    const progressTimer = setInterval(() => {
      if (analysisRunIdRef.current !== runId) {
        clearInterval(progressTimer)
        return
      }
      setAnalysisProgress((prev) => {
        if (!prev) return prev
        const nextPct = Math.min(ceilingPercent, Math.max(prev.percent, floorPercent) + 1)
        return {
          ...prev,
          percent: nextPct,
          elapsedSec: Math.round(((Date.now() - startMs) / 1000) * 10) / 10
        }
      })
    }, 300)

    interface IpcEnvelope<T> {
      success?: boolean
      data?: T
      error?: string
    }
    interface AdapterResultData {
      directDownloadUrl?: string
      requiresBrowser?: boolean
      isSupported?: boolean
      message?: string
      gameTitle?: string
      domain?: string
      coverUrl?: string
    }
    interface InspectResultData {
      downloadBytes?: number | null
      payloadBytes?: number | null
      estimatedPayloadBytes?: number | null
      filesCount?: number | null
      filename?: string
      source?: string
      note?: string
    }
    interface MetadataResultData {
      title?: string
      coverUrl?: string
      backgroundUrl?: string
      trailerUrl?: string
      playtimeMain?: number
      playtimeMainExtra?: number
      playtimeCompletionist?: number
      steamId?: string
      id?: string
      description?: string
      genres?: string[]
      developer?: string
      releaseDate?: string
    }

    const withStageTimeout = <T, F = null>(promise: Promise<T> | undefined, ms: number, fallback: F): Promise<T | F> =>
      new Promise((resolve) => {
        if (!promise) {
          resolve(fallback)
          return
        }
        const t = setTimeout(() => resolve(fallback), ms)
        promise
          .then((res) => { clearTimeout(t); resolve(res) })
          .catch(() => { clearTimeout(t); resolve(fallback) })
      })

    const pushProgress = (pctFloor: number, pctCeiling: number, stage: string, stepLabel?: string) => {
      if (analysisRunIdRef.current !== runId) return
      floorPercent = Math.max(floorPercent, pctFloor)
      ceilingPercent = Math.max(ceilingPercent, pctCeiling)
      if (stepLabel && !completedSteps.includes(stepLabel)) {
        completedSteps.push(stepLabel)
      }
      currentStage = stage
      setAnalysisProgress((prev) => ({
        percent: Math.max(prev?.percent ?? floorPercent, floorPercent),
        stage,
        detail: currentDetail,
        elapsedSec: Math.round(((Date.now() - startMs) / 1000) * 10) / 10,
        completedSteps: [...completedSteps]
      }))
    }

    try {
      const catchHint = pendingCatchMeta?.url === rawUrl ? pendingCatchMeta : null
      const referrerHint = catchHint?.referrer || catchHint?.pageUrl || ''

      const adapterPromise = withStageTimeout<IpcEnvelope<AdapterResultData>>(
        window.api?.adapters?.resolve(rawUrl),
        8000,
        null
      ).then((res) => {
        pushProgress(32, 68, 'Inspecting archive headers & metadata...', 'Link mirror resolved')
        return res
      })

      const inspectPromise = withStageTimeout<IpcEnvelope<InspectResultData>>(
        window.api?.downloads?.inspect(rawUrl, referrerHint),
        20000,
        null
      ).then((res) => {
        const hintSize = typeof catchHint?.fileSize === 'number' && catchHint.fileSize > 0 ? catchHint.fileSize : null
        const effBytes = res?.success && (res?.data?.downloadBytes || res?.data?.payloadBytes)
          ? (res.data.downloadBytes || res.data.payloadBytes)
          : hintSize
        const sz = effBytes ? formatBytes(effBytes) : 'stream ready'
        pushProgress(60, 84, 'Matching game title & Steam store artwork...', `Archive checked (${sz})`)
        return res
      })

      const recognizePromise = withStageTimeout<IpcEnvelope<MetadataResultData>>(
        window.api?.metadata?.recognize(rawUrl, catchHint ? {
          filename: catchHint.filename,
          pageUrl: catchHint.pageUrl || catchHint.referrer,
          pageTitle: catchHint.pageTitle
        } : undefined),
        22000,
        null
      ).then((res) => {
        const rawMatched = res?.data?.title && !isTokenOrGibberish(res.data.title) ? res.data.title.slice(0, 48) : ''
        const matchedName = rawMatched ? `Matched "${rawMatched}"` : 'Metadata lookup completed'
        pushProgress(78, 92, 'Finalizing drive capacity & configuration...', matchedName)
        return res
      })

      const [adapterRes, inspRes, metaRes] = await Promise.all([
        adapterPromise,
        inspectPromise,
        recognizePromise
      ])

      if (analysisRunIdRef.current !== runId) return

      if (adapterRes?.data?.isSupported === false || inspRes?.data?.source === 'unsupported') {
        const msg = adapterRes?.data?.message || inspRes?.data?.note || 'Unsupported archive format.'
        addToast({ type: 'error', title: 'Unsupported Format', message: msg, duration: 7000 })
        return
      }

      const finalDirectUrl = adapterRes?.data?.directDownloadUrl || rawUrl
      const inspectData = inspRes?.success ? inspRes.data : null
      const hintSize = typeof catchHint?.fileSize === 'number' && catchHint.fileSize > 0 ? catchHint.fileSize : null
      const effectiveDownloadBytes = inspectData?.downloadBytes ?? hintSize ?? null
      const effectiveFilename = inspectData?.filename || catchHint?.filename || undefined
      const fallbackEstimatedPayload =
        inspectData?.payloadBytes == null && effectiveDownloadBytes != null && effectiveDownloadBytes > 0
          ? (
              /\.(iso|exe|msi|bin|img|dmg|vhd|vhdx|pkg)$/i.test(effectiveFilename || rawUrl)
                ? effectiveDownloadBytes
                : Math.round(effectiveDownloadBytes * 1.15)
            )
          : null
      const effectiveEstimatedPayload = inspectData?.estimatedPayloadBytes ?? fallbackEstimatedPayload

      const requiresBrowser = Boolean(adapterRes?.data?.requiresBrowser && !effectiveDownloadBytes)

      const candidateIsUsable = (val?: string | null) =>
        Boolean(val && val.trim() && !isTokenOrGibberish(val) && val.trim().length <= 95 && val.trim() !== 'Game Download')

      let detectedTitle = ''
      if (candidateIsUsable(metaRes?.data?.title)) {
        detectedTitle = metaRes?.data?.title?.trim() || ''
      } else if (candidateIsUsable(adapterRes?.data?.gameTitle)) {
        detectedTitle = adapterRes?.data?.gameTitle?.trim() || ''
      } else if (inspectData?.filename && !isTokenOrGibberish(inspectData.filename)) {
        const fromInsp = cleanFilenameToGameTitle(inspectData.filename)
        if (candidateIsUsable(fromInsp)) detectedTitle = fromInsp
      } else if (catchHint?.filename && !isTokenOrGibberish(catchHint.filename)) {
        const fromCatchFn = cleanFilenameToGameTitle(catchHint.filename)
        if (candidateIsUsable(fromCatchFn)) detectedTitle = fromCatchFn
      }

      if (!detectedTitle && catchHint?.pageTitle) {
        const fromPageTitle = cleanPageTitleToGameTitle(catchHint.pageTitle)
        if (candidateIsUsable(fromPageTitle)) detectedTitle = fromPageTitle
      }

      if (!detectedTitle && catchHint?.pageUrl) {
        const fromPage = extractGameName(catchHint.pageUrl)
        if (candidateIsUsable(fromPage)) detectedTitle = fromPage
      }

      if (!detectedTitle) {
        const fromRawUrl = extractGameName(rawUrl, inspectData?.filename)
        if (candidateIsUsable(fromRawUrl)) detectedTitle = fromRawUrl
      }

      if (!detectedTitle || isTokenOrGibberish(detectedTitle) || detectedTitle.length > 95) {
        detectedTitle = 'Game Download'
      }

      // Metadata enrichment: if recognized metadata didn't have a trailer or cover, search Steam with detectedTitle
      let meta = metaRes?.data || null
      if ((!meta?.trailerUrl || !meta?.coverUrl) && detectedTitle && detectedTitle !== 'Game Download') {
        const safeProgressTitle = detectedTitle.length > 42 ? detectedTitle.slice(0, 42) + '…' : detectedTitle
        pushProgress(85, 96, `Fetching Steam artwork & trailers for "${safeProgressTitle}"...`)
        try {
          const searchRes = await withStageTimeout<IpcEnvelope<MetadataResultData[]>>(
            window.api?.metadata?.search(detectedTitle),
            6000,
            null
          )
          if (searchRes?.data && searchRes.data.length > 0 && analysisRunIdRef.current === runId) {
            const normDetected = detectedTitle.toLowerCase().trim()
            const first =
              searchRes.data.find((r: any) => r.title?.toLowerCase().trim() === normDetected) ||
              searchRes.data.find((r: any) => r.title?.toLowerCase().startsWith(normDetected)) ||
              searchRes.data[0]
            const steamId = first.steamId || first.id
            if (steamId) {
              const detailsRes = await withStageTimeout<IpcEnvelope<MetadataResultData>>(
                window.api?.metadata?.getGame(steamId, 'steam'),
                6000,
                null
              )
              if (detailsRes?.data) {
                meta = { ...detailsRes.data, ...(meta || {}) }
                if (detailsRes.data.trailerUrl) meta.trailerUrl = detailsRes.data.trailerUrl
                if (detailsRes.data.coverUrl) meta.coverUrl = detailsRes.data.coverUrl
                if (detailsRes.data.backgroundUrl) meta.backgroundUrl = detailsRes.data.backgroundUrl
                if (detailsRes.data.playtimeMain) meta.playtimeMain = detailsRes.data.playtimeMain
              }
            }
          }
        } catch {}
      }

      if (analysisRunIdRef.current !== runId) return

      pushProgress(100, 100, 'Analysis complete! Ready to download.')

      const detectedCover = meta?.coverUrl || adapterRes?.data?.coverUrl || meta?.backgroundUrl
      const detectedBg = meta?.backgroundUrl || adapterRes?.data?.coverUrl
      const domain = adapterRes?.data?.domain || extractDomain(rawUrl)

      const safeName = detectedTitle.replace(/[/\\?%*:|"<>]/g, '_').trim() || 'Game'
      const baseDir = settings?.extractDir || settings?.downloadDir || 'C:\\Games'
      const suggestedDest = `${baseDir}\\${safeName}`

      setTitle(detectedTitle)
      setDestination(suggestedDest)
      setWorkers(settings?.defaultWorkers || 16)

      setAnalysis({
        url: rawUrl,
        directUrl: finalDirectUrl,
        referrer: referrerHint || undefined,
        title: detectedTitle,
        coverUrl: detectedCover,
        backgroundUrl: detectedBg,
        trailerUrl: meta?.trailerUrl,
        playtimeMain: meta?.playtimeMain ?? undefined,
        playtimeMainExtra: meta?.playtimeMainExtra ?? undefined,
        playtimeCompletionist: meta?.playtimeCompletionist ?? undefined,
        domain,
        payloadBytes: inspectData?.payloadBytes ?? null,
        estimatedPayloadBytes: effectiveEstimatedPayload,
        downloadBytes: effectiveDownloadBytes,
        filesCount: inspectData?.filesCount ?? null,
        remoteFilename: effectiveFilename,
        estimateSource: inspectData?.source ?? (requiresBrowser ? 'Webpage' : 'Direct Stream'),
        estimateNote: inspectData?.note ?? (adapterRes?.data?.message || 'Ready for stream extraction.'),
        requiresBrowser,
        message: adapterRes?.data?.message
      })
    } catch (err: any) {
      if (analysisRunIdRef.current === runId) {
        addToast({ type: 'error', title: 'Analysis Error', message: err?.message || 'Could not analyze URL' })
      }
    } finally {
      clearInterval(progressTimer)
      if (analysisRunIdRef.current === runId) {
        setIsAnalyzing(false)
        setAnalysisProgress(null)
      }
    }
  }

  const handleStartDownload = async () => {
    if (!analysis) return
    setIsStarting(true)
    try {
      const finalTitle = title.trim() || analysis.title || 'Game'
      const safeName = finalTitle.replace(/[/\\?%*:|"<>]/g, '_').trim() || 'Game'
      let finalDest = destination.trim()
      if (!finalDest) {
        const baseDir = settings?.extractDir || settings?.downloadDir || 'C:\\Games'
        finalDest = `${baseDir}\\${safeName}`
      } else {
        const norm = finalDest.replace(/[/\\]+$/, '')
        const lastPart = norm.split(/[/\\]/).pop()
        if (lastPart?.toLowerCase() !== safeName.toLowerCase()) {
          finalDest = `${norm}\\${safeName}`
        } else {
          finalDest = norm
        }
      }

      const addRes = await window.api?.downloads?.add(analysis.directUrl, finalDest, finalTitle, {
        gameTitle: finalTitle,
        coverUrl: analysis.coverUrl,
        backgroundUrl: analysis.backgroundUrl,
        trailerUrl: analysis.trailerUrl,
        payloadBytes: analysis.payloadBytes ?? analysis.estimatedPayloadBytes,
        downloadBytes: analysis.downloadBytes,
        filesCount: analysis.filesCount,
        remoteFilename: analysis.remoteFilename,
        estimateSource: analysis.estimateSource,
        estimateNote: analysis.estimateNote,
        referrer: analysis.referrer,
        workers,
        status: 'Queued'
      })

      if (!addRes?.success) {
        throw new Error(addRes?.error || 'Failed to add download job')
      }

      const jobId = addRes.data.id
      const startRes = await window.api?.downloads?.start(jobId)
      if (!startRes?.success) {
        throw new Error(startRes?.error || 'Failed to start download')
      }

      addToast({
        type: 'success',
        title: 'Stream Extraction Started',
        message: `Streaming & unpacking "${finalTitle}" with 1x disk footprint`
      })

      setAnalysis(null)
      setPendingUrl('')
      setPendingCatchMeta(null)
      setActiveTab('Active')
    } catch (err: any) {
      addToast({ type: 'error', title: 'Cannot Start Download', message: err?.message || String(err) })
    } finally {
      setIsStarting(false)
    }
  }

  const handleAddToQueue = async () => {
    if (!analysis) return
    try {
      const finalTitle = title.trim() || analysis.title || 'Game'
      const safeName = finalTitle.replace(/[/\\?%*:|"<>]/g, '_').trim() || 'Game'
      let finalDest = destination.trim()
      if (!finalDest) {
        const baseDir = settings?.extractDir || settings?.downloadDir || 'C:\\Games'
        finalDest = `${baseDir}\\${safeName}`
      } else {
        const norm = finalDest.replace(/[/\\]+$/, '')
        const lastPart = norm.split(/[/\\]/).pop()
        if (lastPart?.toLowerCase() !== safeName.toLowerCase()) {
          finalDest = `${norm}\\${safeName}`
        } else {
          finalDest = norm
        }
      }

      const addRes = await window.api?.downloads?.add(analysis.directUrl, finalDest, finalTitle, {
        gameTitle: finalTitle,
        coverUrl: analysis.coverUrl,
        backgroundUrl: analysis.backgroundUrl,
        trailerUrl: analysis.trailerUrl,
        payloadBytes: analysis.payloadBytes ?? analysis.estimatedPayloadBytes,
        downloadBytes: analysis.downloadBytes,
        filesCount: analysis.filesCount,
        remoteFilename: analysis.remoteFilename,
        estimateSource: analysis.estimateSource,
        estimateNote: analysis.estimateNote,
        referrer: analysis.referrer,
        workers,
        status: 'Queued'
      })

      if (addRes?.success) {
        addToast({
          type: 'info',
          title: 'Queued',
          message: `"${finalTitle}" added to sequential queue.`
        })
        setAnalysis(null)
        setPendingUrl('')
        setPendingCatchMeta(null)
        setActiveTab('Queued')
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Error', message: err?.message })
    }
  }

  const handleBrowseDestination = async () => {
    try {
      const selected = await window.api?.dialog?.openDirectory(destination)
      if (selected) {
        const safeTitle = (title.trim() || analysis?.title || 'Game').replace(/[/\\?%*:|"<>]/g, '_').trim() || 'Game'
        const normalized = selected.replace(/[/\\]+$/, '')
        const lastPart = normalized.split(/[/\\]/).pop()
        const finalDest = (lastPart?.toLowerCase() === safeTitle.toLowerCase())
          ? normalized
          : `${normalized}\\${safeTitle}`
        setDestination(finalDest)
      }
    } catch {}
  }

  const handleMoveQueue = async (jobId: string, direction: 'up' | 'down') => {
    try {
      const res = await window.api?.downloads?.reorder(jobId, direction)
      if (res?.success) {
        const allRes = await window.api?.downloads?.getAll()
        if (allRes?.success) setDownloads(allRes.data)
      }
    } catch {}
  }

  const handlePauseAll = async () => {
    const active = downloads.filter(d => ['Downloading', 'Starting', 'Extracting'].includes(d.status))
    await Promise.all(active.map(d => window.api?.downloads?.pause(d.id).catch(() => {})))
  }

  const handleResumeAll = async () => {
    const paused = downloads.filter(d => ['Paused', 'Interrupted'].includes(d.status))
    await Promise.all(paused.map(d => window.api?.downloads?.resume(d.id, d.status === 'Interrupted').catch(() => {})))
  }

  const handleToggleAutoResume = async () => {
    const next = !Boolean(settings?.autoResumeInterrupted)
    updateSetting('autoResumeInterrupted', next)
    try {
      await window.api?.settings?.set('autoResumeInterrupted', next)
      addToast({
        type: next ? 'success' : 'info',
        title: next ? 'Force Auto-Resume ON' : 'Force Auto-Resume OFF',
        message: next
          ? 'Interrupted downloads will automatically retry and resume after network drops.'
          : 'Downloads will stay paused until you click Force Resume manually.',
      })
    } catch {}
  }

  const handleClearCompleted = async () => {
    const completed = downloads.filter(d => ['Completed', 'Cancelled', 'Failed', 'Error'].includes(d.status))
    if (completed.length === 0) return
    try {
      await window.api?.downloads?.clearCompleted()
    } catch {}
    const remaining = downloads.filter(d => !['Completed', 'Cancelled', 'Failed', 'Error'].includes(d.status))
    setDownloads(remaining)
    addToast({ type: 'info', title: 'Cleared', message: `Removed ${completed.length} finished download(s)` })
  }

  const handleSetCompletionAction = (action: 'nothing' | 'sleep' | 'shutdown' | 'quit') => {
    setCompletionAction(action)
    localStorage.setItem('ziparcade_completion_action', action)
    if (action === 'nothing' && shutdownPending) {
      window.api?.power?.cancelShutdown()
      setShutdownPending(false)
    }
  }

  const handleCancelShutdown = async () => {
    try {
      await window.api?.power?.cancelShutdown()
      setShutdownPending(false)
      addToast({
        type: 'info',
        title: 'Shutdown Cancelled',
        message: 'Automatic system shutdown has been aborted.',
      })
    } catch {}
  }

  const handleOpenExtensionFolder = async () => {
    setShowExtensionModal(true)
    try {
      await window.api?.bridge?.openFolder()
    } catch {}
  }

  const handleDismissExtensionBanner = () => {
    localStorage.setItem('ziparcade_extension_banner_dismissed', 'true')
    setShowExtensionBanner(false)
  }


  // Watch queue completion and trigger power action if configured
  useEffect(() => {
    const activeOrQueued = downloads.filter(d =>
      ['Downloading', 'Starting', 'Extracting', 'Verifying', 'Inspecting', 'Queued'].includes(d.status)
    ).length

    if (prevActiveCountRef.current > 0 && activeOrQueued === 0) {
      const hasCompleted = downloads.some(d => d.status === 'Completed')
      if (hasCompleted && completionAction !== 'nothing') {
        if (completionAction === 'shutdown') {
          setShutdownPending(true)
        }
        window.api?.power?.executeAction(completionAction)
        addToast({
          type: 'info',
          title: 'All Downloads Finished',
          message:
            completionAction === 'sleep'
              ? 'Putting PC to sleep in 10 seconds...'
              : completionAction === 'shutdown'
              ? 'Shutting down PC in 30 seconds... (Emergency Cancel button available)'
              : 'Closing Zip Arcade...',
          duration: 10000,
        })
      }
    }

    prevActiveCountRef.current = activeOrQueued
  }, [downloads, completionAction])

  // Key Global Metrics
  const activeDownloads = downloads.filter(d => ['Downloading', 'Starting', 'Extracting'].includes(d.status))
  const queuedDownloads = downloads.filter(d => d.status === 'Queued')
  const completedDownloads = downloads.filter(d => d.status === 'Completed')

  const totalSpeedMbps = activeDownloads.reduce((sum, d) => sum + (d.speedMbps || 0), 0)
  const freeBytes = destDriveInfo?.free ?? storageInfo?.free ?? null
  const currentDrive = destDriveInfo?.drive ?? storageInfo?.drive ?? 'C'
  const payloadBytes = analysis?.payloadBytes ?? null
  const estimatedPayloadBytes = analysis?.estimatedPayloadBytes ?? null
  const downloadBytes = analysis?.downloadBytes ?? null
  const requiredBytes = payloadBytes || estimatedPayloadBytes || downloadBytes || 0
  const reserveBytes = 1024 * 1024 * 1024 // 1 GiB safety reserve
  const recommendedBytes = requiredBytes ? requiredBytes + reserveBytes : null
  const hasSpace = freeBytes != null && requiredBytes > 0 ? freeBytes >= requiredBytes : true

  const filteredJobs = downloads
    .filter(d => matchesFilter(d, activeTab))
    .sort((a, b) => {
      if (activeTab === 'Queued') return a.queuePosition - b.queuePosition
      return b.updatedAt - a.updatedAt
    })

  return (
    <div className="h-full flex flex-col bg-nf-bg overflow-y-auto select-none">
      <div className="max-w-6xl w-full mx-auto px-6 py-6 space-y-6">

        {/* ── 1. BLOCKS.FUN HERO BANNER WITH INTEGRATED URL CONSOLE ───── */}
        <BlocksHero
          url={pendingUrl}
          onUrlChange={setPendingUrl}
          onPaste={handlePaste}
          onAnalyze={() => runAnalysis()}
          isAnalyzing={isAnalyzing}
        />

        {/* ── LIVE LINK ANALYSIS PROGRESS CARD ────────────────────────── */}
        <AnimatePresence>
          {isAnalyzing && analysisProgress && (
            <motion.div
              initial={{ opacity: 0, y: -10, scale: 0.99 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.99 }}
              className="bg-nf-panel/95 border-2 border-orange-500/40 rounded-3xl p-5 shadow-2xl backdrop-blur-xl space-y-3"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <RotateCw size={16} className="text-orange-400 animate-spin shrink-0" />
                  <span className="text-xs font-display font-black uppercase tracking-wider text-orange-400 shrink-0">
                    Analyzing Link
                  </span>
                  <span className="text-[11px] font-mono text-nf-muted truncate">
                    [{analysisProgress.detail}]
                  </span>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-[11px] font-mono text-nf-muted tabular-nums">
                    {analysisProgress.elapsedSec.toFixed(1)}s
                  </span>
                  <span className="text-sm font-display font-black text-white tabular-nums">
                    {Math.round(analysisProgress.percent)}%
                  </span>
                  <button
                    type="button"
                    onClick={cancelAnalysis}
                    title="Cancel Analysis"
                    className="px-2.5 py-1 rounded-lg bg-nf-surface border border-nf-border hover:border-rose-500/50 text-[10px] font-display font-bold text-nf-muted hover:text-rose-400 transition-colors"
                  >
                    CANCEL
                  </button>
                </div>
              </div>

              {/* Real-time animated progress bar */}
              <div className="relative h-2.5 bg-nf-surface rounded-full overflow-hidden border border-nf-border/60">
                <motion.div
                  className="h-full rounded-full bg-gradient-to-r from-orange-500 via-amber-400 to-purple-500"
                  animate={{ width: `${Math.min(100, Math.max(5, analysisProgress.percent))}%` }}
                  transition={{ duration: 0.25, ease: 'easeOut' }}
                />
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] font-mono min-w-0">
                <span className="text-white/90 truncate min-w-0">{analysisProgress.stage}</span>
                {analysisProgress.completedSteps.length > 0 && (
                  <div className="flex items-center gap-2 flex-wrap shrink-0">
                    {analysisProgress.completedSteps.map((step, i) => (
                      <span
                        key={i}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-[10px] max-w-[240px] truncate"
                        title={step}
                      >
                        <CheckCircle2 size={10} className="shrink-0" />
                        <span className="truncate">{step}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ── EMERGENCY SHUTDOWN ALERT BAR ──────────────────────────── */}
        {shutdownPending && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-rose-600/90 border-2 border-rose-400 text-white p-4 rounded-3xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-2xl backdrop-blur-md animate-pulse"
          >
            <div className="flex items-center gap-3">
              <Power size={22} className="text-white shrink-0" />
              <div>
                <div className="text-xs font-display font-black tracking-wide uppercase">
                  AUTOMATIC PC SHUTDOWN IN PROGRESS (30s)
                </div>
                <div className="text-xs text-rose-100">
                  Zip Arcade finished your downloads. Windows will shut down in 30 seconds unless aborted.
                </div>
              </div>
            </div>
            <button
              onClick={handleCancelShutdown}
              className="px-5 py-2 rounded-xl bg-white text-rose-700 hover:bg-rose-50 font-display font-black text-xs uppercase tracking-wider transition-all shadow-lg shrink-0"
            >
              CANCEL SHUTDOWN
            </button>
          </motion.div>
        )}

        {/* ── FIRST-TIME USER BROWSER EXTENSION ONBOARDING BANNER ────── */}
        {showExtensionBanner && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-purple-950/80 via-nf-panel/90 to-blue-950/80 border-2 border-purple-500/40 p-5 shadow-2xl backdrop-blur-xl"
          >
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="flex items-start gap-4">
                <div className="w-12 h-12 rounded-2xl bg-purple-500/20 border border-purple-400/40 flex items-center justify-center shrink-0 text-purple-300 shadow-inner">
                  <Puzzle size={24} />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-display font-black tracking-wider uppercase text-purple-400">
                      // NEW USER SETUP RECOMMENDATION
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-orange-500/20 border border-orange-500/40 text-orange-300 font-mono font-bold">
                      1-CLICK CAPTURE
                    </span>
                  </div>
                  <h3 className="text-base font-display font-black text-white tracking-wide mt-0.5">
                    Enable Automatic Browser Download Interception
                  </h3>
                  <p className="text-xs text-nf-muted mt-1 max-w-2xl leading-relaxed">
                    Install the Zip Arcade Chrome/Edge extension to catch game downloads directly from your browser with 1 click. If Zip Arcade is closed, capturing a download will prompt right on your active tab to launch it!
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2.5 self-end sm:self-center shrink-0">
                <button
                  onClick={handleDismissExtensionBanner}
                  className="px-3.5 py-2 text-xs font-display font-semibold text-nf-muted hover:text-white transition-colors"
                >
                  Dismiss
                </button>
                <button
                  onClick={handleOpenExtensionFolder}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-display font-black text-xs uppercase tracking-wider transition-all shadow-purple flex items-center gap-2"
                >
                  <Puzzle size={14} />
                  Install Extension…
                </button>
              </div>
            </div>
          </motion.div>
        )}

        {/* ── 2. PREFLIGHT SETUP CARD (WHEN URL ANALYZED) ─────────────── */}
        <AnimatePresence>
          {analysis && (
            <motion.div
              initial={{ opacity: 0, y: -12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -12, scale: 0.98 }}
              className="bg-nf-panel/95 border-2 border-nf-accent/50 rounded-3xl p-6 shadow-2xl backdrop-blur-xl relative overflow-hidden"
            >
              {analysis.backgroundUrl && (
                <div
                  className="absolute inset-0 bg-cover bg-center opacity-10 pointer-events-none"
                  style={{ backgroundImage: `url(${analysis.backgroundUrl})` }}
                />
              )}

              <div className="relative z-10 space-y-5">
                {/* Header Tag */}
                <div className="flex items-center justify-between border-b border-nf-border/60 pb-3">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-nf-accent animate-pulse" />
                    <span className="text-xs font-display font-bold uppercase tracking-wider text-nf-accent">
                      // PREFLIGHT ARCHIVE VERIFIED
                    </span>
                    <span className="text-[10px] font-mono text-nf-muted">[{analysis.domain}]</span>
                  </div>
                  <button
                    onClick={() => {
                      setAnalysis(null)
                      setPendingUrl('')
                      setPendingCatchMeta(null)
                    }}
                    className="p-1 rounded-lg text-nf-muted hover:text-white transition-colors"
                  >
                    <X size={16} />
                  </button>
                </div>

                {/* Hero Game Preview */}
                <div className="flex items-start gap-5">
                  <div className="w-24 h-32 rounded-2xl overflow-hidden bg-nf-surface flex-shrink-0 border border-nf-border/80 shadow-card">
                    <GameThumbnail
                      coverUrl={analysis.coverUrl}
                      title={title || analysis.title}
                      className="w-full h-full"
                      iconSize={32}
                    />
                  </div>

                  <div className="flex-1 min-w-0 space-y-3">
                    <div>
                      <label className="text-[10px] font-display font-bold text-nf-muted uppercase tracking-wider block mb-1">
                        Recognized Game Title
                      </label>
                      <input
                        type="text"
                        value={title}
                        onChange={(e) => {
                          const newTitle = e.target.value
                          setTitle(newTitle)
                          const safeName = newTitle.replace(/[/\\?%*:|"<>]/g, '_').trim() || 'Game'
                          setDestination((prev) => {
                            if (!prev) return `C:\\Games\\${safeName}`
                            const norm = prev.replace(/[/\\]+$/, '')
                            const parts = norm.split(/[/\\]/)
                            if (parts.length > 1) {
                              parts.pop()
                              return `${parts.join('\\')}\\${safeName}`
                            }
                            return `${norm}\\${safeName}`
                          })
                        }}
                        className="w-full bg-nf-surface border border-nf-border/80 rounded-xl px-3.5 py-2 text-sm font-display font-bold text-white focus:border-nf-accent outline-none"
                      />
                    </div>

                    {/* Storage Forecast Meters */}
                    <div className="grid grid-cols-3 gap-3">
                      <div className="bg-nf-surface p-2.5 rounded-xl border border-nf-border/60">
                        <span className="text-[10px] text-nf-muted uppercase font-mono block">Extracted Payload</span>
                        <span className="text-sm font-display font-bold text-nf-accent mt-0.5 block">
                          {payloadBytes != null
                            ? formatBytes(payloadBytes)
                            : estimatedPayloadBytes != null
                            ? `~${formatBytes(estimatedPayloadBytes)} (Est.)`
                            : '—'}
                        </span>
                      </div>
                      <div className="bg-nf-surface p-2.5 rounded-xl border border-nf-border/60">
                        <span className="text-[10px] text-nf-muted uppercase font-mono block">Download Stream</span>
                        <span className="text-sm font-display font-bold text-white mt-0.5 block">
                          {formatBytes(downloadBytes)}
                        </span>
                      </div>
                      <div className="bg-nf-surface p-2.5 rounded-xl border border-nf-border/60">
                        <span className="text-[10px] text-nf-muted uppercase font-mono block">
                          Drive {currentDrive}: Free Space
                        </span>
                        <span className={`text-sm font-display font-bold mt-0.5 block ${hasSpace ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {freeBytes != null ? formatBytes(freeBytes) : '—'}
                        </span>
                      </div>
                    </div>

                    {/* HowLongToBeat Playtime Stats */}
                    {(analysis.playtimeMain != null || analysis.playtimeMainExtra != null || analysis.playtimeCompletionist != null) && (
                      <div className="flex items-center gap-2 pt-1 flex-wrap">
                        <span className="text-[10px] font-display font-bold text-orange-400 uppercase tracking-wider flex items-center gap-1">
                          <Clock size={12} />
                          HowLongToBeat:
                        </span>
                        {analysis.playtimeMain != null && (
                          <span className="px-2.5 py-1 rounded-lg bg-orange-500/10 border border-orange-500/30 text-orange-300 font-mono text-xs">
                            Main Story: <strong>{analysis.playtimeMain}h</strong>
                          </span>
                        )}
                        {analysis.playtimeMainExtra != null && (
                          <span className="px-2.5 py-1 rounded-lg bg-purple-500/10 border border-purple-500/30 text-purple-300 font-mono text-xs">
                            Main + Extra: <strong>{analysis.playtimeMainExtra}h</strong>
                          </span>
                        )}
                        {analysis.playtimeCompletionist != null && (
                          <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 font-mono text-xs">
                            Completionist: <strong>{analysis.playtimeCompletionist}h</strong>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Destination & Workers Selector */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-nf-border/60">
                  <div className="sm:col-span-2">
                    <label className="text-[10px] font-display font-bold text-orange-400 uppercase tracking-wider block mb-1">
                      Game Installation & Download Directory
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={destination}
                        onChange={(e) => setDestination(e.target.value)}
                        className="flex-1 bg-nf-surface border border-nf-border/80 rounded-xl px-3 py-2 text-xs font-mono text-white focus:border-nf-accent outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleBrowseDestination}
                        className="px-3 py-2 bg-nf-surface border border-nf-border/80 hover:bg-nf-border text-xs font-display font-bold text-white rounded-xl"
                      >
                        Browse…
                      </button>
                    </div>
                    <p className="text-[10px] text-nf-muted mt-1">
                      Single unified destination for streaming download and live decompression (no duplicate archive saved).
                    </p>
                  </div>

                  <div>
                    <label className="text-[10px] font-display font-bold text-nf-muted uppercase tracking-wider block mb-1 flex items-center justify-between">
                      <span>Stream Workers</span>
                      <span className="text-orange-400 font-mono text-[9px]">// 16x RECOMMENDED</span>
                    </label>
                    <div className="flex gap-1">
                      {[4, 8, 16, 24, 32].map((w) => (
                        <button
                          key={w}
                          type="button"
                          onClick={() => setWorkers(w)}
                          className={`flex-1 py-2 rounded-xl text-xs font-display font-bold transition-all ${
                            workers === w
                              ? 'bg-orange-500 text-black shadow-lg font-extrabold'
                              : 'bg-nf-surface border border-nf-border text-nf-muted hover:text-white'
                          }`}
                        >
                          {w}x{w >= 16 ? '⚡' : ''}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Webpage Warning Notice (when link is a web page rather than direct file) */}
                {analysis.requiresBrowser && (
                  <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-200 text-xs flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <AlertTriangle size={16} className="text-amber-400 shrink-0" />
                      <span>
                        {analysis.message || 'This appears to be a game webpage rather than a direct archive link. Open it in Chrome/Edge and click Download so the extension captures the direct file URL.'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => window.api?.shell?.openExternal(analysis.url)}
                      className="px-3 py-1.5 rounded-lg bg-amber-500 text-black font-display font-bold text-[11px] hover:bg-amber-400 transition-colors shrink-0 flex items-center gap-1"
                    >
                      <ExternalLink size={12} />
                      OPEN PAGE
                    </button>
                  </div>
                )}

                {/* Low Space Warning Alert */}
                {!hasSpace && freeBytes != null && requiredBytes > 0 && (
                  <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2.5">
                    <AlertTriangle size={16} className="text-rose-400 shrink-0" />
                    <div className="flex-1">
                      <span className="font-bold">Insufficient Space on Drive {currentDrive}: </span>
                      {formatBytes(freeBytes)} free, but this game requires at least {formatBytes(requiredBytes)}.
                      Please click <strong>Browse…</strong> above to select a folder on a drive with enough free space.
                    </div>
                  </div>
                )}

                {/* Live Steam Mini Trailer Preview */}
                {analysis.trailerUrl && (
                  <div className="space-y-1.5 pt-2 border-t border-nf-border/60">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-xs font-display font-bold text-orange-400 uppercase tracking-wider">
                        <Film size={13} />
                        Steam Official Gameplay Trailer
                      </div>
                      <span className="text-[10px] font-mono text-nf-muted">Direct High-Quality Stream</span>
                    </div>
                    <div className="relative w-full aspect-video rounded-2xl overflow-hidden border border-white/10 bg-black shadow-2xl">
                      <TrailerPlayer
                        src={analysis.trailerUrl}
                        poster={analysis.coverUrl}
                        controls
                        autoPlay={true}
                        muted={true}
                        className="w-full h-full"
                      />
                    </div>
                  </div>
                )}

                {/* Primary Action Buttons */}
                <div className="flex items-center justify-between pt-3 border-t border-nf-border/60">
                  <button
                    type="button"
                    onClick={() => setAnalysis(null)}
                    className="text-xs font-display font-semibold text-nf-muted hover:text-white"
                  >
                    DISMISS
                  </button>

                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={handleAddToQueue}
                      className="px-5 py-2.5 rounded-xl bg-nf-surface border border-nf-border hover:border-nf-accent text-xs font-display font-bold text-white transition-all"
                    >
                      + ADD TO QUEUE
                    </button>
                    <button
                      type="button"
                      onClick={handleStartDownload}
                      disabled={isStarting}
                      className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-nf-accent to-nf-orange-glow hover:opacity-90 text-white font-display font-black text-xs uppercase tracking-wider transition-all shadow-accent flex items-center gap-2"
                    >
                      <Play size={14} className="fill-current" />
                      START STREAM & EXTRACT
                    </button>
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ── 3. BLOCKS.FUN ICONIC NOTCHED STAT CARDS ────────────────── */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {/* Card 1: STREAM SPEED (Molten Orange Notched) */}
          <div className="relative bg-gradient-to-br from-nf-accent via-nf-orange-glow to-amber-600 rounded-3xl p-6 text-white card-notch shadow-accent overflow-hidden group">
            <div className="absolute top-4 right-5 text-white/40 group-hover:text-white/70 transition-colors">
              <Zap size={28} className="fill-current" />
            </div>
            <span className="text-[10px] font-display font-black uppercase tracking-widest text-white/80 block">
              // STREAM THROUGHPUT
            </span>
            <div className="text-3xl sm:text-4xl font-display font-black tracking-tight mt-1 tabular-nums">
              {totalSpeedMbps > 0 ? formatSpeed(totalSpeedMbps) : '0.0 MB/S'}
            </div>
            <div className="text-[11px] font-mono font-medium text-white/80 mt-2 flex items-center gap-1.5">
              <span className={`w-2 h-2 rounded-full ${totalSpeedMbps > 0 ? 'bg-white animate-ping' : 'bg-white/40'}`} />
              {activeDownloads.length > 0 ? `${activeDownloads.length} active connection(s)` : 'Engine standby'}
            </div>
          </div>

          {/* Card 2: PIPELINE STATUS (Electric Purple Notched) */}
          <div className="relative bg-gradient-to-br from-purple-600 via-nf-purple to-indigo-700 rounded-3xl p-6 text-white card-notch shadow-purple overflow-hidden group">
            <div className="absolute top-4 right-5 text-white/40 group-hover:text-white/70 transition-colors">
              <Layers size={28} />
            </div>
            <span className="text-[10px] font-display font-black uppercase tracking-widest text-white/80 block">
              // PIPELINE STATUS
            </span>
            <div className="text-3xl sm:text-4xl font-display font-black tracking-tight mt-1 tabular-nums">
              {activeDownloads.length} ACTIVE
            </div>
            <div className="text-[11px] font-mono font-medium text-white/80 mt-2 flex items-center gap-1.5">
              <span>{queuedDownloads.length} in queue</span>
              <span>·</span>
              <span>{completedDownloads.length} completed</span>
            </div>
          </div>

          {/* Card 3: STORAGE HEADROOM (Dark Slate Notched) */}
          <div className="relative bg-nf-panel border border-nf-border rounded-3xl p-6 text-white card-notch shadow-card overflow-hidden group">
            <div className="absolute top-4 right-5 text-nf-muted group-hover:text-white transition-colors">
              <HardDrive size={28} />
            </div>
            <span className="text-[10px] font-display font-black uppercase tracking-widest text-nf-muted block">
              // STORAGE CAPACITY{storageInfo?.drive ? ` (${storageInfo.drive}:)` : ''}
            </span>
            <div className="text-3xl sm:text-4xl font-display font-black tracking-tight mt-1 tabular-nums text-white">
              {storageInfo?.free != null ? formatBytes(storageInfo.free) : '—'}
            </div>
            <div className="text-[11px] font-mono font-medium text-emerald-400 mt-2 flex items-center gap-1.5">
              <CheckCircle2 size={12} />
              1x Direct Stream Unpack Ready
            </div>
          </div>
        </div>

        {/* ── 4. UNIFIED DOWNLOAD CENTER & QUEUE ──────────────────────── */}
        <div className="bg-nf-panel/60 border border-nf-border rounded-3xl p-6 space-y-4 backdrop-blur-md">
          {/* Header Controls */}
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-nf-border/60 pb-4">
            {/* Filter Tabs */}
            <div className="flex items-center gap-1.5 bg-nf-surface p-1 rounded-2xl border border-nf-border/60">
              {(['All', 'Active', 'Queued', 'Completed'] as FilterTab[]).map((tab) => {
                const count = downloads.filter(d => matchesFilter(d, tab)).length
                const isActive = activeTab === tab
                return (
                  <button
                    key={tab}
                    onClick={() => setActiveTab(tab)}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-display font-bold uppercase tracking-wider transition-all flex items-center gap-1.5 ${
                      isActive
                        ? 'bg-nf-accent text-white shadow-accent'
                        : 'text-nf-text-dim hover:text-white'
                    }`}
                  >
                    {tab}
                    {count > 0 && (
                      <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono ${isActive ? 'bg-black/20 text-white' : 'bg-nf-panel text-nf-muted'}`}>
                        {count}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>

            {/* Global Actions */}
            <div className="flex flex-wrap items-center gap-2">

              {/* Auto-Resume Interrupted Downloads Toggle */}
              <button
                type="button"
                onClick={handleToggleAutoResume}
                title="When toggled ON, downloads interrupted by network drops automatically wait and resume until complete"
                className={`px-3 py-1.5 rounded-xl border text-xs font-display font-bold transition-all flex items-center gap-2 ${
                  settings?.autoResumeInterrupted
                    ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300 shadow-sm shadow-emerald-500/10'
                    : 'bg-nf-surface border-nf-border text-nf-text-dim hover:text-white hover:border-nf-border-bright'
                }`}
              >
                <RotateCw size={12} className={settings?.autoResumeInterrupted ? 'text-emerald-400' : 'text-nf-muted'} />
                <span>AUTO-RESUME:</span>
                <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded ${
                  settings?.autoResumeInterrupted
                    ? 'bg-emerald-500 text-black font-black'
                    : 'bg-white/10 text-zinc-400'
                }`}>
                  {settings?.autoResumeInterrupted ? 'ON' : 'OFF'}
                </span>
              </button>

              {/* When Finished Power Action Selector */}
              <div ref={completionMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setCompletionMenuOpen((prev) => !prev)}
                  className={`flex items-center gap-2 bg-nf-surface px-3 py-1.5 rounded-xl border text-xs transition-all ${
                    completionMenuOpen
                      ? 'border-nf-accent/70 shadow-accent/20 shadow-lg'
                      : 'border-nf-border hover:border-nf-border-bright'
                  }`}
                >
                  {completionAction === 'sleep' ? (
                    <Moon size={13} className="text-indigo-400 shrink-0" />
                  ) : completionAction === 'shutdown' ? (
                    <Power size={13} className="text-rose-400 shrink-0" />
                  ) : completionAction === 'quit' ? (
                    <LogOut size={13} className="text-amber-400 shrink-0" />
                  ) : (
                    <Power size={13} className="text-nf-muted shrink-0" />
                  )}
                  <span className="text-[10px] font-display font-bold uppercase tracking-wider text-nf-muted">
                    When Finished:
                  </span>
                  <span className="text-xs font-display font-bold text-white">
                    {completionAction === 'sleep'
                      ? 'Put PC to Sleep'
                      : completionAction === 'shutdown'
                      ? 'Shut Down PC'
                      : completionAction === 'quit'
                      ? 'Quit Zip Arcade'
                      : 'Do Nothing'}
                  </span>
                  <ChevronDown
                    size={13}
                    className={`text-nf-muted transition-transform duration-200 ${
                      completionMenuOpen ? 'rotate-180 text-nf-accent' : ''
                    }`}
                  />
                </button>

                <AnimatePresence>
                  {completionMenuOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: -6, scale: 0.97 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -6, scale: 0.97 }}
                      transition={{ duration: 0.16, ease: 'easeOut' }}
                      className="absolute right-0 mt-2 w-52 rounded-2xl bg-nf-panel/95 border border-nf-border-bright shadow-2xl backdrop-blur-xl p-1.5 z-50"
                    >
                      {[
                        {
                          value: 'nothing' as const,
                          label: 'Do Nothing',
                          icon: <Power size={13} className="text-nf-muted" />,
                          activeText: 'text-white',
                        },
                        {
                          value: 'sleep' as const,
                          label: 'Put PC to Sleep',
                          icon: <Moon size={13} className="text-indigo-400" />,
                          activeText: 'text-indigo-300',
                        },
                        {
                          value: 'shutdown' as const,
                          label: 'Shut Down PC',
                          icon: <Power size={13} className="text-rose-400" />,
                          activeText: 'text-rose-300',
                        },
                        {
                          value: 'quit' as const,
                          label: 'Quit Zip Arcade',
                          icon: <LogOut size={13} className="text-amber-400" />,
                          activeText: 'text-amber-300',
                        },
                      ].map((opt) => {
                        const isSelected = completionAction === opt.value
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => {
                              handleSetCompletionAction(opt.value)
                              setCompletionMenuOpen(false)
                            }}
                            className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-display font-semibold transition-colors ${
                              isSelected
                                ? `bg-nf-accent/15 border border-nf-accent/40 ${opt.activeText}`
                                : 'text-nf-text-dim hover:text-white hover:bg-white/5 border border-transparent'
                            }`}
                          >
                            <span className="flex items-center gap-2.5">
                              {opt.icon}
                              <span>{opt.label}</span>
                            </span>
                            {isSelected && <Check size={13} className="text-nf-accent shrink-0" />}
                          </button>
                        )
                      })}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              <button
                onClick={handlePauseAll}
                className="px-3 py-1.5 rounded-xl bg-nf-surface border border-nf-border hover:border-amber-500/50 text-xs font-display font-semibold text-nf-text-dim hover:text-amber-400 transition-all flex items-center gap-1.5"
              >
                <Pause size={12} />
                PAUSE ALL
              </button>
              <button
                onClick={handleResumeAll}
                className="px-3 py-1.5 rounded-xl bg-nf-surface border border-nf-border hover:border-nf-accent text-xs font-display font-semibold text-nf-text-dim hover:text-nf-accent transition-all flex items-center gap-1.5"
              >
                <Play size={12} />
                RESUME ALL
              </button>
              <button
                onClick={handleClearCompleted}
                className="px-3 py-1.5 rounded-xl bg-nf-surface border border-nf-border hover:border-rose-500/50 text-xs font-display font-semibold text-nf-text-dim hover:text-rose-400 transition-all flex items-center gap-1.5"
              >
                <X size={12} />
                CLEAR FINISHED
              </button>
            </div>
          </div>

          {/* Downloads List */}
          <div className="space-y-3">
            <AnimatePresence mode="popLayout">
              {filteredJobs.length > 0 ? (
                filteredJobs.map((job, idx) => (
                  <DownloadCard
                    key={job.id}
                    job={job}
                    expanded={expandedId === job.id}
                    onToggle={() => setExpandedId(prev => (prev === job.id ? null : job.id))}
                    onMoveUp={() => handleMoveQueue(job.id, 'up')}
                    onMoveDown={() => handleMoveQueue(job.id, 'down')}
                    canMoveUp={idx > 0}
                    canMoveDown={idx < filteredJobs.length - 1}
                  />
                ))
              ) : (
                <motion.div
                  key="empty"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="flex flex-col items-center justify-center py-16 text-center"
                >
                  <div className="w-16 h-16 rounded-3xl bg-nf-surface border border-nf-border flex items-center justify-center mb-3 text-nf-muted">
                    <Download size={28} />
                  </div>
                  <p className="font-display font-bold text-white text-base">
                    NO {activeTab.toUpperCase()} DOWNLOADS
                  </p>
                  <p className="text-xs text-nf-muted max-w-sm mt-1">
                    {activeTab === 'All'
                      ? 'Paste an AnkerGames or direct archive link above to begin stream extraction.'
                      : `No downloads matching filter "${activeTab}".`}
                  </p>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* ── BROWSER EXTENSION SETUP GUIDE MODAL ────────────────── */}
        <AnimatePresence>
          {showExtensionModal && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 10 }}
                className="bg-nf-panel border-2 border-purple-500/50 rounded-3xl p-6 max-w-lg w-full shadow-2xl relative space-y-5"
              >
                <div className="flex items-center justify-between border-b border-nf-border/60 pb-3">
                  <div className="flex items-center gap-2">
                    <Puzzle size={18} className="text-purple-400" />
                    <h3 className="text-sm font-display font-black uppercase tracking-wider text-white">
                      Install Browser Extension (Chrome & Edge)
                    </h3>
                  </div>
                  <button
                    onClick={() => setShowExtensionModal(false)}
                    className="p-1 rounded-lg text-nf-muted hover:text-white transition-colors"
                  >
                    <X size={16} />
                  </button>
                </div>

                <div className="space-y-3.5 text-xs">
                  <div className="flex items-start gap-3 bg-nf-surface/80 p-3 rounded-2xl border border-nf-border/60">
                    <span className="w-6 h-6 rounded-full bg-purple-500/20 text-purple-400 font-mono font-bold flex items-center justify-center shrink-0">
                      1
                    </span>
                    <div className="flex-1">
                      <span className="font-bold text-white block">Extension Folder Opened</span>
                      <span className="text-nf-muted text-[11px]">
                        The <code className="text-purple-300 font-mono">browser-extension</code> directory has been opened in Windows Explorer.
                      </span>
                      <button
                        type="button"
                        onClick={() => window.api?.bridge?.openFolder()}
                        className="mt-1.5 text-[11px] text-purple-400 hover:text-purple-300 underline font-mono flex items-center gap-1"
                      >
                        <FolderOpen size={12} /> Re-open folder in Explorer
                      </button>
                    </div>
                  </div>

                  <div className="flex items-start gap-3 bg-nf-surface/80 p-3 rounded-2xl border border-nf-border/60">
                    <span className="w-6 h-6 rounded-full bg-purple-500/20 text-purple-400 font-mono font-bold flex items-center justify-center shrink-0">
                      2
                    </span>
                    <div className="flex-1">
                      <span className="font-bold text-white block">Open Extensions Page</span>
                      <span className="text-nf-muted text-[11px]">
                        In Chrome, Edge, or Brave, open a new tab and paste:
                        <code className="block mt-1 bg-black/60 px-2 py-1 rounded text-orange-400 font-mono text-[10px]">
                          chrome://extensions &nbsp; or &nbsp; edge://extensions
                        </code>
                      </span>
                    </div>
                  </div>

                  <div className="flex items-start gap-3 bg-nf-surface/80 p-3 rounded-2xl border border-nf-border/60">
                    <span className="w-6 h-6 rounded-full bg-purple-500/20 text-purple-400 font-mono font-bold flex items-center justify-center shrink-0">
                      3
                    </span>
                    <div className="flex-1">
                      <span className="font-bold text-white block">Enable Developer Mode & Load Unpacked</span>
                      <span className="text-nf-muted text-[11px]">
                        Switch on the <strong>Developer Mode</strong> toggle (top right corner). Then click <strong>Load unpacked</strong> (top left) and select the <code className="text-purple-300 font-mono">browser-extension</code> folder.
                      </span>
                    </div>
                  </div>

                  <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[11px] flex items-center gap-2">
                    <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
                    <span>
                      Finished! The extension will automatically catch download links and prompt in your active tab to launch Zip Arcade if closed.
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-nf-border/60">
                  <button
                    type="button"
                    onClick={handleDismissExtensionBanner}
                    className="text-[11px] text-nf-muted hover:text-white"
                  >
                    Don't show this reminder again
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowExtensionModal(false)}
                    className="px-5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-display font-bold text-xs uppercase tracking-wider transition-all"
                  >
                    Got It!
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>


      </div>
    </div>
  )
}
