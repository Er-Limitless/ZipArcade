import React, { useState, useMemo } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Clock,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Download,
  Pause,
  Play,
  Trash2,
  Search,
  Filter,
  FolderOpen,
  Calendar,
} from 'lucide-react'
import { useStore, DownloadJob } from '../store'
import { formatBytes, formatDate } from '../utils/format'

type HistoryFilter = 'all' | 'completed' | 'errors' | 'cancelled'

export const HistoryPage: React.FC = () => {
  const { downloads, addToast } = useStore()

  const [filter, setFilter] = useState<HistoryFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')

  // Derive historical events from download jobs and their logs
  const historyItems = useMemo(() => {
    return downloads
      .filter(job => {
        // Search filter
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase()
          if (!job.name.toLowerCase().includes(q) && !job.message?.toLowerCase().includes(q)) {
            return false
          }
        }
        // Category filter
        if (filter === 'completed') return job.status === 'Completed'
        if (filter === 'errors') return job.status === 'Error' || job.status === 'Failed'
        if (filter === 'cancelled') return job.status === 'Cancelled'
        return true
      })
      .sort((a, b) => (b.completedAt || b.updatedAt) - (a.completedAt || a.updatedAt))
  }, [downloads, filter, searchQuery])

  const handleOpenFolder = (job: DownloadJob) => {
    if (job.destination) {
      window.api?.shell?.openPath(job.destination)
    }
  }

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'Completed':
        return <CheckCircle2 size={16} className="text-emerald-400" />
      case 'Error':
      case 'Failed':
        return <AlertTriangle size={16} className="text-rose-400" />
      case 'Cancelled':
        return <XCircle size={16} className="text-slate-400" />
      case 'Downloading':
      case 'Extracting':
        return <Download size={16} className="text-cyan-400 animate-pulse" />
      case 'Paused':
        return <Pause size={16} className="text-amber-400" />
      default:
        return <Clock size={16} className="text-nf-accent" />
    }
  }

  return (
    <div className="flex flex-col h-full bg-nf-bg text-nf-text overflow-y-auto px-8 py-6 select-none">
      {/* Header */}
      <div className="flex items-center justify-between pb-6 border-b border-nf-border/60">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
            <Clock size={22} />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-white">Activity History</h1>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-nf-panel border border-nf-border text-cyan-400">
                {historyItems.length} Events
              </span>
            </div>
            <p className="text-xs text-nf-text-dim mt-0.5">
              Audit timeline of downloads, extractions, pauses, and diagnostics
            </p>
          </div>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="flex items-center justify-between gap-4 my-6">
        <div className="relative flex-1 max-w-md">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-nf-text-dim" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search history by name, error message…"
            className="w-full bg-nf-surface/80 border border-nf-border/60 rounded-xl pl-9 pr-3.5 py-2 text-xs text-white placeholder-nf-muted input-glow transition-all"
          />
        </div>

        {/* Filter Pills */}
        <div className="flex items-center gap-2">
          {(['all', 'completed', 'errors', 'cancelled'] as const).map(tab => (
            <button
              key={tab}
              onClick={() => setFilter(tab)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold uppercase tracking-wider transition-all border ${
                filter === tab
                  ? 'bg-nf-accent text-white border-nf-accent shadow-sm'
                  : 'bg-nf-surface/60 border-nf-border/60 text-nf-text-dim hover:text-white'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {/* Timeline List */}
      {historyItems.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center py-20 text-center">
          <div className="w-16 h-16 rounded-2xl bg-nf-surface/60 border border-nf-border/60 flex items-center justify-center text-nf-text-dim mb-4">
            <Clock size={32} />
          </div>
          <h3 className="text-base font-semibold text-white">No activity records</h3>
          <p className="text-xs text-nf-text-dim max-w-sm mt-1">
            As downloads and extractions run, their timeline and technical diagnostic logs will appear here.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3 pb-12">
          {historyItems.map((job) => {
            const timestamp = job.completedAt || job.updatedAt || job.createdAt
            const isError = job.status === 'Error' || job.status === 'Failed'

            return (
              <motion.div
                key={job.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                className={`
                  p-4 rounded-xl border transition-all flex items-start gap-4
                  ${isError
                    ? 'bg-rose-950/20 border-rose-500/30'
                    : 'bg-nf-surface/50 border-nf-border/60 hover:bg-nf-surface/90'
                  }
                `}
              >
                {/* Event Icon */}
                <div className="w-9 h-9 rounded-lg bg-nf-panel border border-nf-border flex items-center justify-center shrink-0 mt-0.5">
                  {getStatusIcon(job.status)}
                </div>

                {/* Event Info */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-3 mb-1">
                    <span className="text-sm font-bold text-white truncate">{job.name}</span>
                    <span className="text-[11px] font-mono text-nf-text-dim shrink-0">
                      {formatDate(timestamp)}
                    </span>
                  </div>

                  <p className="text-xs text-nf-text-dim mb-2">
                    {job.message || `Download ${job.status.toLowerCase()}`}
                  </p>

                  <div className="flex items-center gap-4 text-[11px] text-nf-muted font-mono flex-wrap">
                    {job.payloadBytes && (
                      <span>Payload: {formatBytes(job.payloadBytes)}</span>
                    )}
                    {job.downloadBytes && (
                      <span>Compressed: {formatBytes(job.downloadBytes)}</span>
                    )}
                    {job.sourceDomain && (
                      <span>Source: {job.sourceDomain}</span>
                    )}
                    {job.sha256 && (
                      <span className="truncate max-w-xs">SHA-256: {job.sha256}</span>
                    )}
                  </div>
                </div>

                {/* Action */}
                <div className="shrink-0 flex items-center gap-2">
                  <button
                    onClick={() => handleOpenFolder(job)}
                    className="p-2 rounded-lg bg-nf-panel hover:bg-nf-border border border-nf-border text-nf-text-dim hover:text-white transition-colors"
                    title="Open destination folder"
                  >
                    <FolderOpen size={14} />
                  </button>
                </div>
              </motion.div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default HistoryPage
