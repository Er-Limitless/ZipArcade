import React, { useState } from 'react'
import { Gamepad2 } from 'lucide-react'

interface GameThumbnailProps {
  coverUrl?: string | null
  title: string
  className?: string
  iconSize?: number
}

// Generate consistent gradient index from game title
function getGradient(title: string): string {
  const gradients = [
    'from-orange-600/40 via-zinc-900 to-black',
    'from-purple-600/40 via-zinc-900 to-black',
    'from-amber-600/40 via-zinc-900 to-black',
    'from-blue-600/40 via-zinc-900 to-black',
    'from-rose-600/40 via-zinc-900 to-black',
    'from-emerald-600/40 via-zinc-900 to-black',
  ]
  const sum = (title || 'Game').split('').reduce((acc, char) => acc + char.charCodeAt(0), 0)
  return gradients[sum % gradients.length]
}

export const GameThumbnail: React.FC<GameThumbnailProps> = ({
  coverUrl,
  title,
  className = 'w-full h-full',
  iconSize = 22,
}) => {
  const [hasError, setHasError] = useState(false)
  const [retryWithHeader, setRetryWithHeader] = useState(false)

  const initial = (title || 'G').trim().charAt(0).toUpperCase()
  const gradient = getGradient(title)

  // Try fallback to Steam header if library_600x900 fails
  const handleError = () => {
    if (coverUrl && coverUrl.includes('library_600x900.jpg') && !retryWithHeader) {
      setRetryWithHeader(true)
      return
    }
    setHasError(true)
  }

  const effectiveUrl = retryWithHeader && coverUrl
    ? coverUrl.replace('library_600x900.jpg', 'header.jpg')
    : coverUrl

  if (!effectiveUrl || hasError) {
    return (
      <div
        className={`${className} flex flex-col items-center justify-center bg-gradient-to-br ${gradient} border border-white/10 relative overflow-hidden select-none`}
      >
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_40%,rgba(255,85,0,0.15),transparent_70%)]" />
        <span className="text-white/20 font-display font-black text-2xl select-none leading-none absolute top-1.5 left-2">
          {initial}
        </span>
        <Gamepad2 size={iconSize} className="text-orange-400/80 relative z-10 drop-shadow" />
        <span className="text-[9px] font-mono font-bold text-zinc-400 mt-1 max-w-[85%] truncate relative z-10 px-1 text-center">
          {title.slice(0, 10).toUpperCase()}
        </span>
      </div>
    )
  }

  return (
    <img
      src={effectiveUrl}
      alt={title}
      onError={handleError}
      className={`${className} object-cover`}
      draggable={false}
    />
  )
}

export default GameThumbnail
