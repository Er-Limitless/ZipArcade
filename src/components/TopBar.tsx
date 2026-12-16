import React, { useState, useEffect } from 'react'
import { motion } from 'framer-motion'
import { Moon, Minus, Square, X, HardDrive } from 'lucide-react'
import { useStore } from '../store'
import { formatBytes, formatSpeed } from '../utils/format'
import { ZipArcadeLogo } from './ZipArcadeLogo'

export const TopBar: React.FC = () => {
  const downloads = useStore(s => s.downloads)
  const activeDownloadId = useStore(s => s.activeDownloadId)
  const storageInfo = useStore(s => s.storageInfo)
  const [appVersion, setAppVersion] = useState('2.2.1')

  useEffect(() => {
    window.api?.app?.getVersion?.().then((v: string) => {
      if (v) setAppVersion(v)
    }).catch(() => {})
  }, [])

  const activeJob = activeDownloadId
    ? downloads.find(d => d.id === activeDownloadId) ?? null
    : null

  const handleMinimize = () => window.api?.window?.minimize()
  const handleMaximize = () => window.api?.window?.maximize()
  const handleClose   = () => window.api?.window?.close()

  return (
    <header
      className="
        h-10 shrink-0 flex items-center
        bg-nf-bg border-b border-nf-border
        px-3 gap-3 select-none
      "
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      {/* ── Left: Logo ── */}
      <div className="flex items-center gap-2 shrink-0">
        <ZipArcadeLogo size={20} />
        <span className="font-display font-black text-xs tracking-wider uppercase text-white">
          ZIP ARCADE <span className="text-orange-500 font-mono text-[10px]">// V{appVersion}</span>
        </span>
      </div>

      {/* ── Center: Active download OR tagline ── */}
      <div className="flex-1 flex items-center justify-center min-w-0">
        {activeJob ? (
          <motion.div
            key={activeJob.id}
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            className="flex items-center gap-3 min-w-0 max-w-lg w-full"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          >
            {/* Game title */}
            <span className="text-white text-xs font-display font-bold truncate shrink-0 max-w-[180px]">
              {activeJob.gameTitle || activeJob.name}
            </span>

            {/* Progress bar */}
            <div className="flex-1 h-1.5 bg-white/10 rounded-full overflow-hidden">
              <motion.div
                className="h-full rounded-full bg-gradient-to-r from-orange-500 to-amber-400"
                animate={{ width: `${activeJob.percent}%` }}
                transition={{ type: 'spring', stiffness: 60, damping: 20 }}
              />
            </div>

            {/* Percent */}
            <span className="text-zinc-400 font-mono text-[10px] tabular-nums shrink-0">
              {activeJob.percent.toFixed(1)}%
            </span>

            {/* Speed */}
            {activeJob.speedMbps > 0 && (
              <span className="text-orange-400 font-mono text-[10px] font-bold tabular-nums shrink-0">
                {formatSpeed(activeJob.speedMbps)}
              </span>
            )}
          </motion.div>
        ) : (
          <span className="text-zinc-500 font-mono text-[10px] uppercase tracking-widest">
            // PC GAMING STREAM & ARCHIVE PROTOCOL READY
          </span>
        )}
      </div>

      {/* ── Right: Storage + Window controls ── */}
      <div
        className="flex items-center gap-3 shrink-0"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        {/* Storage info */}
        {storageInfo && (
          <div className="flex items-center gap-1.5 text-nf-text-dim">
            <HardDrive size={12} />
            <span className="text-[10px] tabular-nums">
              {formatBytes(storageInfo.free)} free
            </span>
          </div>
        )}

        {/* Window controls */}
        <div className="flex items-center gap-0.5">
          <motion.button
            onClick={handleMinimize}
            className="w-7 h-7 flex items-center justify-center rounded hover:bg-nf-surface text-nf-text-dim hover:text-nf-text transition-colors"
            whileTap={{ scale: 0.9 }}
            title="Minimize"
          >
            <Minus size={12} />
          </motion.button>
          <motion.button
            onClick={handleMaximize}
            className="w-7 h-7 flex items-center justify-center rounded hover:bg-nf-surface text-nf-text-dim hover:text-nf-text transition-colors"
            whileTap={{ scale: 0.9 }}
            title="Maximize"
          >
            <Square size={10} />
          </motion.button>
          <motion.button
            onClick={handleClose}
            className="w-7 h-7 flex items-center justify-center rounded hover:bg-red-500/80 text-nf-text-dim hover:text-white transition-colors"
            whileTap={{ scale: 0.9 }}
            title="Close"
          >
            <X size={12} />
          </motion.button>
        </div>
      </div>
    </header>
  )
}

export default TopBar
