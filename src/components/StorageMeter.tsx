import React from 'react'
import { motion } from 'framer-motion'
import { HardDrive, AlertTriangle } from 'lucide-react'
import { StorageInfo } from '../store'
import { formatBytes } from '../utils/format'

interface StorageMeterProps {
  info: StorageInfo | null
}

export const StorageMeter: React.FC<StorageMeterProps> = ({ info }) => {
  if (!info) {
    return (
      <div className="flex items-center gap-2 text-nf-text-dim text-sm">
        <HardDrive size={14} />
        <span>Loading storage…</span>
      </div>
    )
  }

  const usedPercent = info.total > 0 ? (info.used / info.total) * 100 : 0
  const freeGB = info.free / (1024 * 1024 * 1024)
  const isLow = freeGB < 10

  const barColor = isLow
    ? 'from-red-500 to-red-400'
    : usedPercent > 80
    ? 'from-yellow-500 to-yellow-400'
    : 'from-nf-accent to-blue-400'

  return (
    <div className="bg-nf-panel border border-nf-border rounded-xl p-4 flex flex-col gap-3">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <HardDrive size={16} className="text-nf-text-dim" />
          <span className="text-nf-text-dim text-xs font-medium uppercase tracking-wider">
            Storage
          </span>
          <span className="text-nf-text text-xs font-bold">
            {info.drive}
          </span>
        </div>
        {isLow && (
          <div className="flex items-center gap-1 bg-red-500/20 text-red-400 px-2 py-0.5 rounded-full text-xs font-semibold">
            <AlertTriangle size={10} />
            Low Space
          </div>
        )}
      </div>

      {/* Free space display */}
      <div className="flex items-end gap-1.5">
        <span
          className={`text-2xl font-bold leading-none ${
            isLow ? 'text-red-400' : 'text-nf-text'
          }`}
        >
          {formatBytes(info.free)}
        </span>
        <span className="text-nf-text-dim text-xs mb-0.5">free</span>
      </div>

      {/* Usage bar */}
      <div className="relative h-2 bg-nf-border/60 rounded-full overflow-hidden">
        <motion.div
          className={`absolute inset-y-0 left-0 rounded-full bg-gradient-to-r ${barColor}`}
          initial={{ width: 0 }}
          animate={{ width: `${usedPercent}%` }}
          transition={{ duration: 0.8, ease: 'easeOut' }}
        />
      </div>

      {/* Capacity breakdown */}
      <div className="flex justify-between text-xs text-nf-text-dim">
        <span>
          {formatBytes(info.used)} used
        </span>
        <span>
          {formatBytes(info.total)} total
        </span>
      </div>

      {/* Percentage indicator */}
      <div className="flex items-center gap-1.5">
        <div className="flex-1 h-px bg-nf-border/40" />
        <span className="text-nf-text-dim text-xs tabular-nums">
          {usedPercent.toFixed(1)}% used
        </span>
      </div>
    </div>
  )
}

export default StorageMeter
