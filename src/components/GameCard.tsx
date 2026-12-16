import React from 'react'
import { motion } from 'framer-motion'
import { Play, FolderOpen } from 'lucide-react'
import { LibraryGame } from '../store'
import { GameThumbnail } from './GameThumbnail'

interface GameCardProps {
  game: LibraryGame
  onClick: () => void
}

export const GameCard: React.FC<GameCardProps> = ({ game, onClick }) => {
  const isInstalled = game.status === 'Installed'
  const isMissing   = game.status === 'Missing'

  const handlePlay = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (game.exePath) window.api?.library?.launch(game.id)
  }

  const handleFolder = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (game.installPath) window.api?.shell?.openPath(game.installPath)
  }

  return (
    <motion.div
      onClick={onClick}
      className="
        relative rounded-xl overflow-hidden cursor-pointer
        border border-nf-border/60
        bg-nf-surface
        group
      "
      style={{ width: 160, height: 220 }}
      whileHover={{ scale: 1.04 }}
      whileTap={{ scale: 0.97 }}
      transition={{ type: 'spring', stiffness: 300, damping: 24 }}
    >
      {/* Cover art */}
      <div className="absolute inset-0 w-full h-full">
        <GameThumbnail
          coverUrl={game.coverUrl}
          title={game.title}
          className="w-full h-full"
          iconSize={32}
        />
      </div>

      {/* Bottom gradient overlay */}
      <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent" />

      {/* Status badge */}
      <div className="absolute top-2 right-2">
        <span
          className={`
            text-[9px] font-bold px-1.5 py-0.5 rounded-full
            ${isInstalled
              ? 'bg-green-500/90 text-white'
              : isMissing
              ? 'bg-red-500/90 text-white'
              : 'bg-nf-border/80 text-nf-text-dim'
            }
          `}
        >
          {game.status}
        </span>
      </div>

      {/* Title */}
      <div className="absolute bottom-0 left-0 right-0 px-3 pb-3">
        <p className="text-white text-xs font-bold leading-snug line-clamp-2">
          {game.title}
        </p>
      </div>

      {/* Hover action overlay */}
      <motion.div
        className="
          absolute inset-0 flex items-center justify-center gap-3
          bg-black/50 backdrop-blur-sm
        "
        initial={{ opacity: 0 }}
        whileHover={{ opacity: 1 }}
        transition={{ duration: 0.15 }}
      >
        {/* Play */}
        <motion.button
          onClick={handlePlay}
          className={`
            w-10 h-10 rounded-full flex items-center justify-center
            ${isInstalled
              ? 'bg-nf-accent text-white shadow-lg shadow-nf-accent/40 hover:bg-blue-500'
              : 'bg-nf-border/60 text-nf-text-dim cursor-not-allowed'
            }
          `}
          whileTap={{ scale: 0.88 }}
          title="Play"
          disabled={!isInstalled}
        >
          <Play size={16} fill="currentColor" />
        </motion.button>

        {/* Open folder */}
        <motion.button
          onClick={handleFolder}
          className="
            w-10 h-10 rounded-full flex items-center justify-center
            bg-nf-panel/80 text-nf-text hover:bg-nf-panel transition-colors
          "
          whileTap={{ scale: 0.88 }}
          title="Open folder"
        >
          <FolderOpen size={15} />
        </motion.button>
      </motion.div>
    </motion.div>
  )
}

export default GameCard
