import React from 'react'
import { motion, useSpring, useTransform } from 'framer-motion'

interface ProgressRingProps {
  percent: number
  size?: number
  strokeWidth?: number
  color?: string
  label?: string
}

export const ProgressRing: React.FC<ProgressRingProps> = ({
  percent,
  size = 80,
  strokeWidth = 6,
  color = '#3b82f6',
  label,
}) => {
  const clampedPercent = Math.min(100, Math.max(0, percent))
  const radius = (size - strokeWidth) / 2
  const circumference = 2 * Math.PI * radius

  // Spring-animated progress value
  const spring = useSpring(clampedPercent, { stiffness: 80, damping: 20 })
  const dashOffset = useTransform(spring, (v) => circumference - (v / 100) * circumference)

  const isActive = clampedPercent > 0 && clampedPercent < 100
  const glowId = `glow-${Math.random().toString(36).slice(2, 7)}`
  const gradId = `grad-${Math.random().toString(36).slice(2, 7)}`

  // Update spring when percent changes
  React.useEffect(() => {
    spring.set(clampedPercent)
  }, [clampedPercent, spring])

  return (
    <div
      className="relative flex items-center justify-center"
      style={{ width: size, height: size }}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        style={{ transform: 'rotate(-90deg)' }}
      >
        <defs>
          {isActive && (
            <filter id={glowId} x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="3" result="coloredBlur" />
              <feMerge>
                <feMergeNode in="coloredBlur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          )}
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={color} />
            <stop offset="100%" stopColor={color} stopOpacity="0.6" />
          </linearGradient>
        </defs>

        {/* Track */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="rgba(255,255,255,0.06)"
          strokeWidth={strokeWidth}
        />

        {/* Progress arc */}
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={`url(#${gradId})`}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          style={{ strokeDashoffset: dashOffset }}
          filter={isActive ? `url(#${glowId})` : undefined}
        />
      </svg>

      {/* Center label */}
      <div
        className="absolute inset-0 flex flex-col items-center justify-center"
        style={{ fontSize: size * 0.18 }}
      >
        <span
          className="font-bold leading-none tabular-nums"
          style={{ color, fontSize: size * 0.2 }}
        >
          {Math.round(clampedPercent)}%
        </span>
        {label && (
          <span
            className="text-nf-text-dim mt-0.5 leading-none"
            style={{ fontSize: size * 0.12 }}
          >
            {label}
          </span>
        )}
      </div>
    </div>
  )
}

export default ProgressRing
