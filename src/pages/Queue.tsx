import React, { useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  ListOrdered,
  Play,
  Pause,
  XCircle,
  Trash2,
  ChevronUp,
  ChevronDown,
  Flame,
  FolderOpen,
  HardDrive,
  Clock,
  Zap,
} from 'lucide-react'
import { useStore, DownloadJob } from '../store'
import { getJobProgressMetrics } from '../utils/progress'
import { formatBytes, formatSpeed, formatDuration, statusColor, statusBg } from '../utils/format'

export const QueuePage: React.FC = () => {
  const {
    downloads,
    settings,
    setCurrentPage,
    addToast,
    removeDownload,
    setSelectedDownloadId,
  } = useStore()

  // Filter for items in queue or ongoing
  const queueItems = downloads
    .slice()
    .sort((a, b) => a.queuePosition - b.queuePosition)

  const activeCount = queueItems.filter(j =>
    ['Downloading', 'Starting', 'Extracting', 'Verifying', 'Inspecting'].includes(j.status)
  ).length

  const pendingBytes = queueItems
    .filter(j => !['Completed', 'Cancelled'].includes(j.status))
    .reduce((acc, j) => acc + (j.payloadBytes ?? j.downloadBytes ?? 0), 0)

  // Handlers
  const handleStart = async (jobId: string) => {
    try {
      const res = await window.api?.downloads?.start(jobId)
      if (!res?.success) {
        addToast({ type: 'error', title: 'Cannot start download', message: res?.error })
      }
    } catch (e: any) {
      addToast({ type: 'error', title: 'Error', message: e?.message })
    }
  }

  const handlePause = async (jobId: string) => {
    try {
      await window.api?.downloads?.pause(jobId)
    } catch {}
  }

  const handleCancel = async (jobId: string) => {
    try {
      await window.api?.downloads?.cancel(jobId)
    } catch {}
  }

  const handleRemove = async (jobId: string) => {
    try {
      await window.api?.downloads?.remove(jobId, false)
      removeDownload(jobId)
    } catch {}
  }

  const handleReorder = async (jobId: string, direction: 'up' | 'down') => {
    try {
      await window.api?.downloads?.reorder(jobId, direction)
    } catch {}
  }

  const handlePrioritize = async (jobId: string) => {
    try {
      await window.api?.downloads?.prioritize(jobId)
      addToast({ type: 'info', title: 'Queue Priority', message: 'Item moved to top of queue' })
    } catch {}
  }

  const handlePauseAll = async () => {
    try {
      await window.api?.downloads?.pauseAll()
      addToast({ type: 'info', title: 'Queue', message: 'All active downloads paused' })
    } catch {}
  }

  const handleResumeAll = async () => {
    try {
      await window.api?.downloads?.resumeAll()
      addToast({ type: 'info', title: 'Queue', message: 'Resuming paused downloads' })
    } catch {}
  }

  const handleClearCompleted = async () => {
    try {
      await window.api?.downloads?.clearCompleted()
      addToast({ type: 'info', title: 'Queue Cleaned', message: 'Completed items cleared from queue' })
    } catch {}
  }

  const handleOpenFolder = (job: DownloadJob) => {
    if (job.destination) {
      window.api?.shell?.openPath(job.destination)
    }
  }

  return (
    <div className="flex flex-col h-full bg-nf-bg text-nf-text overflow-y-auto px-8 py-6 select-none">
      {/* Header */}
      <div className="flex items-center justify-between pb-6 border-b border-nf-border/60">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-nf-accent/10 border border-nf-accent/30 flex items-center justify-center text-nf-accent shadow-accent">
            <ListOrdered size={22} />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-white">Download Queue</h1>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-nf-panel border border-nf-border text-nf-accent">
                {queueItems.length} {queueItems.length === 1 ? 'Item' : 'Items'}
              </span>
            </div>
            <p className="text-xs text-nf-text-dim mt-0.5">
              Sequential download order · Max concurrent:{' '}
              <span className="text-nf-text font-medium">{settings?.maxConcurrent ?? 2}</span>
            </p>
          </div>
        </div>

        {/* Global actions */}
        <div className="flex items-center gap-2">
          <button
            onClick={handleResumeAll}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-nf-panel hover:bg-nf-border text-xs font-medium text-nf-text transition-colors border border-nf-border/80"
          >
            <Play size={13} className="text-emerald-400" />
            Resume All
          </button>
          <button
            onClick={handlePauseAll}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-nf-panel hover:bg-nf-border text-xs font-medium text-nf-text transition-colors border border-nf-border/80"
          >
            <Pause size={13} className="text-amber-400" />
            Pause All
          </button>
          <button
            onClick={handleClearCompleted}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-nf-panel hover:bg-nf-border text-xs font-medium text-nf-text-dim hover:text-nf-text transition-colors border border-nf-border/80"
          >
            Clear Completed
          </button>
        </div>
      </div>

      {/* Overview Stat Cards */}
      <div className="grid grid-cols-3 gap-4 my-6">
        <div className="bg-nf-surface/60 border border-nf-border/60 rounded-xl p-4 flex items-center gap-3.5">
          <div className="w-9 h-9 rounded-lg bg-nf-accent/10 border border-nf-accent/20 flex items-center justify-center text-nf-accent">
            <Zap size={18} />
          </div>
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-nf-text-dim">Active Now</div>
            <div className="text-lg font-bold text-white mt-0.5">
              {activeCount} <span className="text-xs font-normal text-nf-text-dim">/ {settings?.maxConcurrent ?? 2} slots</span>
            </div>
          </div>
        </div>

        <div className="bg-nf-surface/60 border border-nf-border/60 rounded-xl p-4 flex items-center gap-3.5">
          <div className="w-9 h-9 rounded-lg bg-violet-500/10 border border-violet-500/20 flex items-center justify-center text-violet-400">
            <HardDrive size={18} />
          </div>
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-nf-text-dim">Pending Data</div>
            <div className="text-lg font-bold text-white mt-0.5">{formatBytes(pendingBytes)}</div>
          </div>
        </div>

        <div className="bg-nf-surface/60 border border-nf-border/60 rounded-xl p-4 flex items-center gap-3.5">
          <div className="w-9 h-9 rounded-lg bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400">
            <Clock size={18} />
          </div>
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-nf-text-dim">In Queue</div>
            <div className="text-lg font-bold text-white mt-0.5">
              {queueItems.filter(j => j.status === 'Queued').length}{' '}
              <span className="text-xs font-normal text-nf-text-dim">waiting</span>
            </div>
          </div>
        </div>
      </div>

      {/* Queue List */}
      {queueItems.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center py-20 text-center">
          <div className="w-16 h-16 rounded-2xl bg-nf-surface/60 border border-nf-border/60 flex items-center justify-center text-nf-text-dim mb-4">
            <ListOrdered size={32} />
          </div>
          <h3 className="text-base font-semibold text-white">Your queue is empty</h3>
          <p className="text-xs text-nf-text-dim max-w-sm mt-1 mb-5">
            Add game links on the home page or from downloads to sequence and manage your download operations.
          </p>
          <button
            onClick={() => setCurrentPage('home')}
            className="px-4 py-2 rounded-xl bg-nf-accent hover:bg-nf-accent-glow text-white text-xs font-semibold shadow-accent transition-all"
          >
            Add New Download
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5 pb-12">
          <AnimatePresence>
            {queueItems.map((job, idx) => {
              const isRunning = ['Downloading', 'Starting', 'Extracting', 'Verifying', 'Inspecting'].includes(job.status)
              const isPaused = ['Paused', 'Pausing', 'Interrupted'].includes(job.status)
              const isDone = ['Completed'].includes(job.status)

              return (
                <motion.div
                  key={job.id}
                  layout
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95 }}
                  transition={{ duration: 0.18 }}
                  className={`
                    group relative rounded-xl border transition-all p-3.5 flex items-center gap-4
                    ${isRunning
                      ? 'bg-nf-panel/90 border-nf-accent/40 shadow-card'
                      : 'bg-nf-surface/50 hover:bg-nf-surface/90 border-nf-border/60'
                    }
                  `}
                >
                  {/* Position number & Reorder controls */}
                  <div className="flex flex-col items-center gap-0.5 text-nf-text-dim shrink-0">
                    <button
                      onClick={() => handleReorder(job.id, 'up')}
                      disabled={idx === 0}
                      className="p-0.5 rounded hover:bg-nf-border disabled:opacity-20 disabled:hover:bg-transparent transition-colors"
                      title="Move up in queue"
                    >
                      <ChevronUp size={14} />
                    </button>
                    <span className="text-xs font-mono font-bold text-nf-text px-1">
                      #{(idx + 1).toString().padStart(2, '0')}
                    </span>
                    <button
                      onClick={() => handleReorder(job.id, 'down')}
                      disabled={idx === queueItems.length - 1}
                      className="p-0.5 rounded hover:bg-nf-border disabled:opacity-20 disabled:hover:bg-transparent transition-colors"
                      title="Move down in queue"
                    >
                      <ChevronDown size={14} />
                    </button>
                  </div>

                  {/* Thumbnail / Cover */}
                  <div className="w-12 h-12 rounded-lg bg-nf-panel border border-nf-border/80 overflow-hidden shrink-0 flex items-center justify-center relative">
                    {job.coverUrl ? (
                      <img
                        src={job.coverUrl}
                        alt={job.name}
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          ;(e.target as HTMLElement).style.display = 'none'
                        }}
                      />
                    ) : (
                      <span className="text-sm font-bold text-nf-accent">
                        {job.name.slice(0, 2).toUpperCase()}
                      </span>
                    )}
                  </div>

                  {/* Details & Progress */}
                  <div className="flex-1 min-w-0 flex flex-col justify-center gap-1.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 truncate">
                        <span className="text-sm font-semibold text-white truncate">{job.name}</span>
                        {job.sourceDomain && (
                          <span className="text-[10px] text-nf-text-dim font-mono bg-nf-bg px-2 py-0.5 rounded border border-nf-border/50 shrink-0">
                            {job.sourceDomain}
                          </span>
                        )}
                      </div>

                      {/* Status badge */}
                      <span
                        className={`
                          text-[10px] font-semibold px-2.5 py-0.5 rounded-full border shrink-0
                          ${statusBg(job.status)} ${statusColor(job.status)}
                        `}
                      >
                        {job.status}
                      </span>
                    </div>

                    {/* Progress bar */}
                    {(() => {
                      const m = getJobProgressMetrics(job)
                      return (
                        <>
                          <div className="relative w-full bg-nf-bg rounded-full h-1.5 overflow-hidden border border-nf-border/30">
                            {m.hasActiveOverlay && (
                              <motion.div
                                className="absolute inset-y-0 left-0 rounded-full bg-nf-accent/30"
                                initial={false}
                                animate={{ width: `${m.combinedPercent}%` }}
                                transition={{ duration: 0.3 }}
                              />
                            )}
                            <motion.div
                              className={`relative z-10 h-full rounded-full ${
                                isRunning
                                  ? 'bg-gradient-to-r from-nf-accent to-cyan-400'
                                  : isDone
                                  ? 'bg-emerald-500'
                                  : isPaused
                                  ? 'bg-amber-400'
                                  : 'bg-nf-muted'
                              }`}
                              initial={false}
                              animate={{ width: `${m.verifiedPercent}%` }}
                              transition={{ duration: 0.3 }}
                            />
                          </div>

                          {/* Bottom telemetry */}
                          <div className="flex items-center justify-between text-[11px] text-nf-text-dim font-mono flex-wrap gap-2">
                            <span>
                              {m.verifiedPercent.toFixed(1)}% · Verified: {formatBytes(m.verifiedBytes)}
                              {m.totalBytes > 0 ? ` / ${formatBytes(m.totalBytes)}` : ''}
                              {m.activeBytes > 0 ? ` · Active: ${formatBytes(m.activeBytes)} in progress` : ''}
                            </span>
                            <div className="flex items-center gap-3">
                              {job.speedMbps > 0 && (
                                <span className="text-nf-accent font-semibold">{formatSpeed(job.speedMbps)}</span>
                              )}
                              {isRunning && (
                                <span>
                                  {job.etaSeconds != null && job.etaSeconds > 0
                                    ? `ETA ${formatDuration(job.etaSeconds)}`
                                    : 'ETA —'}
                                </span>
                              )}
                            </div>
                          </div>
                        </>
                      )
                    })()}
                  </div>

                  {/* Item Actions */}
                  <div className="flex items-center gap-1 shrink-0 pl-2 border-l border-nf-border/40">
                    <button
                      onClick={() => handlePrioritize(job.id)}
                      className="p-1.5 rounded-lg text-nf-text-dim hover:text-amber-400 hover:bg-amber-400/10 transition-colors"
                      title="Prioritize (Move to Top)"
                    >
                      <Flame size={15} />
                    </button>

                    {isRunning ? (
                      <button
                        onClick={() => handlePause(job.id)}
                        className="p-1.5 rounded-lg text-nf-text-dim hover:text-amber-400 hover:bg-amber-400/10 transition-colors"
                        title="Pause"
                      >
                        <Pause size={15} />
                      </button>
                    ) : (
                      <button
                        onClick={() => handleStart(job.id)}
                        className="p-1.5 rounded-lg text-nf-text-dim hover:text-emerald-400 hover:bg-emerald-400/10 transition-colors"
                        title="Start / Resume"
                      >
                        <Play size={15} />
                      </button>
                    )}

                    <button
                      onClick={() => handleOpenFolder(job)}
                      className="p-1.5 rounded-lg text-nf-text-dim hover:text-cyan-400 hover:bg-cyan-400/10 transition-colors"
                      title="Open Destination Folder"
                    >
                      <FolderOpen size={15} />
                    </button>

                    {isRunning && (
                      <button
                        onClick={() => handleCancel(job.id)}
                        className="p-1.5 rounded-lg text-nf-text-dim hover:text-rose-400 hover:bg-rose-400/10 transition-colors"
                        title="Cancel"
                      >
                        <XCircle size={15} />
                      </button>
                    )}

                    <button
                      onClick={() => handleRemove(job.id)}
                      className="p-1.5 rounded-lg text-nf-text-dim hover:text-rose-500 hover:bg-rose-500/10 transition-colors"
                      title="Remove from queue"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </motion.div>
              )
            })}
          </AnimatePresence>
        </div>
      )}
    </div>
  )
}

export default QueuePage
