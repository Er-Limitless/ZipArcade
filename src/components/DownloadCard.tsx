import React, { useState, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Pause, Play, X, ChevronDown, ChevronUp,
  FolderOpen, RefreshCw, Hash, AlertCircle,
  CheckCircle, Clock, Zap, HardDrive, Package,
} from 'lucide-react'
import { DownloadJob } from '../store'
import { getJobProgressMetrics } from '../utils/progress'
import {
  formatBytes,
  formatDuration,
  formatSpeed,
  extractDomain,
  statusColor,
  statusBg,
} from '../utils/format'
import { GameThumbnail } from './GameThumbnail'

interface DownloadCardProps {
  job: DownloadJob
  expanded?: boolean
  onToggle?: () => void
}

/* ── Helper: animated pulse dot for Downloading state ── */
const PulseDot: React.FC = () => (
  <span className="relative flex h-2 w-2">
    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
    <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-500" />
  </span>
)

/* ── Status badge ── */
const StatusBadge: React.FC<{ status: string }> = ({ status }) => {
  const isDownloading = status === 'Downloading'
  return (
    <span
      className={`
        inline-flex items-center gap-1 text-[10px] font-semibold
        px-2 py-0.5 rounded-full
        ${statusColor(status)} ${statusBg(status)}
      `}
    >
      {isDownloading && <PulseDot />}
      {status}
    </span>
  )
}

/* ── Progress bar ── */
const ProgressBar: React.FC<{ percent: number; activePercent?: number; status: string }> = ({
  percent,
  activePercent = 0,
  status,
}) => {
  const isDownloading = status === 'Downloading'
  const isExtracting  = status === 'Extracting'
  const clampedVerified = Math.min(100, Math.max(0, percent))
  const clampedActive = Math.min(100, Math.max(clampedVerified, activePercent))

  return (
    <div className="relative h-1.5 bg-nf-border/50 rounded-full overflow-hidden w-full">
      {clampedActive > clampedVerified && (
        <motion.div
          className="absolute inset-y-0 left-0 rounded-full bg-blue-400/30"
          animate={{ width: `${clampedActive}%` }}
          transition={{ type: 'spring', stiffness: 60, damping: 20 }}
        />
      )}
      <motion.div
        className={`
          relative z-10 h-full rounded-full
          ${isDownloading
            ? 'bg-gradient-to-r from-blue-600 via-blue-400 to-blue-500'
            : isExtracting
            ? 'bg-gradient-to-r from-cyan-600 to-cyan-400'
            : status === 'Completed'
            ? 'bg-green-500'
            : status === 'Error' || status === 'Failed'
            ? 'bg-red-500'
            : status === 'Paused' || status === 'Interrupted'
            ? 'bg-yellow-500'
            : 'bg-nf-border'
          }
        `}
        animate={{ width: `${clampedVerified}%` }}
        transition={{ type: 'spring', stiffness: 60, damping: 20 }}
      />
    </div>
  )
}

/* ── Hash row (SHA-256) ── */
const HashSection: React.FC<{ job: DownloadJob }> = ({ job }) => {
  const [computing, setComputing] = useState(false)
  const [hash, setHash] = useState<string | null>(job.sha256 ?? null)
  const [error, setError] = useState<string | null>(null)

  const compute = useCallback(async () => {
    if (computing || hash) return
    setComputing(true)
    setError(null)
    try {
      const result = await window.api?.downloads?.computeHash?.(job.id)
      setHash(result ?? null)
    } catch (err: any) {
      setError(err?.message ?? 'Hash computation failed')
    } finally {
      setComputing(false)
    }
  }, [computing, hash, job.id])

  const copyHash = () => {
    if (hash) navigator.clipboard.writeText(hash)
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-nf-text-dim text-xs font-medium flex items-center gap-1">
          <Hash size={11} /> SHA-256
        </span>
        {!hash && (
          <button
            onClick={compute}
            disabled={computing}
            className="
              text-[10px] px-2 py-0.5 rounded
              bg-nf-border/60 text-nf-text-dim
              hover:bg-nf-accent/20 hover:text-nf-accent
              disabled:opacity-50 transition-colors
            "
          >
            {computing ? 'Computing…' : 'Compute'}
          </button>
        )}
      </div>
      {hash && (
        <button
          onClick={copyHash}
          title="Click to copy"
          className="
            text-[9px] font-mono text-nf-text-dim
            bg-nf-bg/60 border border-nf-border/40
            rounded px-2 py-1 text-left truncate
            hover:text-nf-text transition-colors
          "
        >
          {hash}
        </button>
      )}
      {error && (
        <span className="text-red-400 text-[10px]">{error}</span>
      )}
    </div>
  )
}

/* ── Main component ── */
export const DownloadCard: React.FC<DownloadCardProps> = ({ job, expanded = false, onToggle }) => {
  const domain = job.sourceDomain || extractDomain(job.url)
  const title  = job.gameTitle   || job.name

  const canPause  = job.status === 'Downloading' || job.status === 'Starting'
  const canResume = job.status === 'Paused' || job.status === 'Interrupted' || (['Failed', 'Error'].includes(job.status) && job.downloadedBytes > 0)
  const canCancel = !['Completed', 'Cancelled', 'Failed', 'Error'].includes(job.status)
  const canRetry  = ['Failed', 'Error', 'Cancelled'].includes(job.status)
  const isError   = job.status === 'Error'      || job.status === 'Failed'

  const handlePause  = () => window.api?.downloads?.pause(job.id)
  const handleResume = () => window.api?.downloads?.resume(job.id, ['Interrupted', 'Failed', 'Error'].includes(job.status))
  const handleCancel = () => window.api?.downloads?.cancel(job.id)
  const handleRetry  = () => window.api?.downloads?.retry(job.id, false)
  const handleOpenFolder = () => window.api?.shell?.openPath(job.destination)

  // Cover art / placeholder
  const hasCover = Boolean(job.coverUrl)
  const initials = title.charAt(0).toUpperCase()
  const gradients = [
    'from-purple-700 to-indigo-900',
    'from-blue-700 to-cyan-900',
    'from-emerald-700 to-teal-900',
    'from-red-700 to-rose-900',
    'from-amber-700 to-orange-900',
  ]
  const metrics = getJobProgressMetrics(job)
  const gIdx = job.id.split('').reduce((a, c) => a + c.charCodeAt(0), 0) % gradients.length

  return (
    <motion.div
      layout
      className="
        bg-nf-panel border border-nf-border
        rounded-xl overflow-hidden
        hover:border-nf-border/80 transition-colors
      "
    >
      {/* ── Compact row ── */}
      <div
        className="flex items-center gap-3 px-4 py-3 cursor-pointer"
        onClick={onToggle}
      >
        {/* Cover art */}
        <div className="shrink-0 w-12 h-12 rounded-lg overflow-hidden border border-nf-border/60">
          <GameThumbnail
            coverUrl={job.coverUrl}
            title={title}
            className="w-full h-full"
            iconSize={20}
          />
        </div>

        {/* Title + domain */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <span className="text-nf-text text-sm font-bold truncate">{title}</span>
            <StatusBadge status={job.status} />
          </div>
          <span className="text-nf-text-dim text-[10px] truncate block">{domain}</span>
          <div className="mt-1.5">
            <ProgressBar
              percent={metrics.verifiedPercent}
              activePercent={metrics.hasActiveOverlay ? metrics.combinedPercent : undefined}
              status={job.status}
            />
          </div>
          {metrics.hasSplitTelemetry && (job.status === 'Downloading' || job.status === 'Paused' || job.status === 'Interrupted' || metrics.verifiedBytes > 0 || metrics.activeBytes > 0) && (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 mt-1 text-[10px] font-mono text-nf-text-dim tabular-nums">
              <span>
                Verified: {formatBytes(metrics.verifiedBytes)}
                {metrics.totalBytes > 0 ? ` / ${formatBytes(metrics.totalBytes)}` : ''}
              </span>
              {metrics.activeBytes > 0 && (
                <span className="text-blue-400">Active: {formatBytes(metrics.activeBytes)} in progress</span>
              )}
            </div>
          )}
        </div>

        {/* Speed + ETA */}
        <div className="shrink-0 text-right hidden sm:block min-w-[80px]">
          {job.speedMbps > 0 && (
            <p className="text-nf-accent text-xs font-semibold tabular-nums">
              {formatSpeed(job.speedMbps)}
            </p>
          )}
          {job.status === 'Downloading' && (
            <p className="text-nf-text-dim text-[10px] tabular-nums">
              {job.etaSeconds != null && job.etaSeconds > 0 ? formatDuration(job.etaSeconds) : 'ETA —'}
            </p>
          )}
          {metrics.verifiedPercent > 0 && (
            <p className="text-nf-text-dim text-[10px] tabular-nums">
              {metrics.verifiedPercent.toFixed(1)}%
            </p>
          )}
        </div>

        {/* Action buttons */}
        <div
          className="flex items-center gap-1 shrink-0"
          onClick={e => e.stopPropagation()}
        >
          {canPause && (
            <motion.button
              onClick={handlePause}
              whileTap={{ scale: 0.88 }}
              className="
                w-7 h-7 flex items-center justify-center rounded
                text-nf-text-dim hover:text-yellow-400
                hover:bg-yellow-400/10 transition-colors
              "
              title="Pause"
            >
              <Pause size={13} fill="currentColor" />
            </motion.button>
          )}
          {canResume && (
            <motion.button
              onClick={handleResume}
              whileTap={{ scale: 0.88 }}
              className="
                w-7 h-7 flex items-center justify-center rounded
                text-nf-text-dim hover:text-blue-400
                hover:bg-blue-400/10 transition-colors
              "
              title={['Interrupted', 'Failed', 'Error'].includes(job.status) ? 'Force Resume' : 'Resume'}
            >
              <Play size={13} fill="currentColor" />
            </motion.button>
          )}
          {canCancel && (
            <motion.button
              onClick={handleCancel}
              whileTap={{ scale: 0.88 }}
              className="
                w-7 h-7 flex items-center justify-center rounded
                text-nf-text-dim hover:text-red-400
                hover:bg-red-400/10 transition-colors
              "
              title="Cancel"
            >
              <X size={13} />
            </motion.button>
          )}

          {/* Expand chevron */}
          <span className="text-nf-text-dim ml-1">
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </span>
        </div>
      </div>

      {/* ── Expanded section ── */}
      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 200, damping: 28 }}
            className="overflow-hidden"
          >
            <div className="px-4 pb-4 flex flex-col gap-4 border-t border-nf-border/60 pt-3">

              {/* Size info */}
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-nf-bg/60 rounded-lg p-3 flex flex-col gap-1">
                  <span className="text-nf-text-dim text-[10px] font-medium flex items-center gap-1">
                    <Package size={10} /> Archive Size
                  </span>
                  <span className="text-nf-text text-sm font-bold">
                    {formatBytes(job.downloadBytes ?? job.payloadBytes)}
                  </span>
                </div>
                <div className="bg-nf-bg/60 rounded-lg p-3 flex flex-col gap-1">
                  <span className="text-nf-text-dim text-[10px] font-medium flex items-center gap-1">
                    <HardDrive size={10} /> {metrics.hasSplitTelemetry ? 'Verified Extracted' : 'Downloaded'}
                  </span>
                  <span className="text-nf-text text-sm font-bold">
                    {formatBytes(metrics.verifiedBytes)}
                    {metrics.hasSplitTelemetry && metrics.activeBytes > 0 && (
                      <span className="block text-[10px] font-normal text-blue-400">
                        Active: {formatBytes(metrics.activeBytes)} in progress
                      </span>
                    )}
                  </span>
                </div>
              </div>

              {/* Storage forecast */}
              {(job.payloadBytes != null || job.freeSpaceAtStart != null) && (
                <div className="bg-nf-bg/60 rounded-lg p-3 flex flex-col gap-2">
                  <span className="text-nf-text-dim text-[10px] font-medium flex items-center gap-1">
                    <Zap size={10} /> Storage Forecast
                  </span>
                  <div className="flex justify-between text-xs">
                    {job.freeSpaceAtStart != null && (
                      <span className="text-nf-text-dim">
                        Free at start:{' '}
                        <span className="text-nf-text font-semibold">
                          {formatBytes(job.freeSpaceAtStart)}
                        </span>
                      </span>
                    )}
                    {job.payloadBytes != null && (
                      <span className="text-nf-text-dim">
                        Required:{' '}
                        <span className="text-nf-text font-semibold">
                          {formatBytes(job.payloadBytes)}
                        </span>
                      </span>
                    )}
                  </div>
                  {job.freeSpaceAtStart != null &&
                    job.payloadBytes != null &&
                    job.freeSpaceAtStart < job.payloadBytes && (
                      <div className="flex items-center gap-1.5 text-red-400 text-xs mt-1">
                        <AlertCircle size={12} />
                        <span>Insufficient space at download start</span>
                      </div>
                    )}
                </div>
              )}

              {/* SHA-256 */}
              {job.status === 'Completed' && (
                <div className="bg-nf-bg/60 rounded-lg p-3">
                  <HashSection job={job} />
                </div>
              )}

              {/* Extraction info */}
              {(job.status === 'Extracting' || job.status === 'Completed') && (
                <div className="bg-nf-bg/60 rounded-lg p-3 flex items-center gap-2">
                  <CheckCircle size={14} className="text-green-400 shrink-0" />
                  <span className="text-nf-text-dim text-xs">
                    {job.status === 'Extracting'
                      ? 'Extracting archive…'
                      : 'Extraction complete'}
                  </span>
                </div>
              )}

              {/* Estimate note */}
              {job.estimateNote && (
                <div className="bg-nf-bg/60 rounded-lg p-3 flex items-start gap-2">
                  <Clock size={12} className="text-nf-text-dim shrink-0 mt-0.5" />
                  <span className="text-nf-text-dim text-[10px] leading-relaxed">
                    {job.estimateNote}
                  </span>
                </div>
              )}

              {/* Error / message */}
              {job.message && (
                <div
                  className={`
                    rounded-lg p-3 flex items-start gap-2
                    ${isError
                      ? 'bg-red-500/10 border border-red-500/30'
                      : 'bg-nf-bg/60'
                    }
                  `}
                >
                  {isError
                    ? <AlertCircle size={13} className="text-red-400 shrink-0 mt-0.5" />
                    : <CheckCircle size={13} className="text-nf-text-dim shrink-0 mt-0.5" />
                  }
                  <span
                    className={`text-xs leading-relaxed ${isError ? 'text-red-300' : 'text-nf-text-dim'}`}
                  >
                    {job.message}
                  </span>
                </div>
              )}

              {/* Workers info */}
              <div className="flex items-center gap-2 text-[10px] text-nf-text-dim">
                <span>Workers: <span className="text-nf-text font-semibold">{job.workers}</span></span>
                {job.filesCount != null && (
                  <span>Files: <span className="text-nf-text font-semibold">{job.filesCount}</span></span>
                )}
                {job.queuePosition > 0 && job.status === 'Queued' && (
                  <span>Queue #<span className="text-nf-text font-semibold">{job.queuePosition}</span></span>
                )}
              </div>

              {/* Footer actions */}
              <div className="flex items-center gap-2 pt-1">
                {job.status === 'Completed' && (
                  <motion.button
                    onClick={handleOpenFolder}
                    whileTap={{ scale: 0.95 }}
                    className="
                      flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg
                      bg-nf-accent/20 text-nf-accent border border-nf-accent/30
                      hover:bg-nf-accent/30 transition-colors font-semibold
                    "
                  >
                    <FolderOpen size={13} />
                    Open Folder
                  </motion.button>
                )}
                {canRetry && (
                  <motion.button
                    onClick={handleRetry}
                    whileTap={{ scale: 0.95 }}
                    className="
                      flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg
                      bg-nf-surface text-nf-text border border-nf-border
                      hover:bg-nf-panel transition-colors font-semibold
                    "
                  >
                    <RefreshCw size={13} />
                    Retry
                  </motion.button>
                )}
              </div>

            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  )
}

export default DownloadCard
