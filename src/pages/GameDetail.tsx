import React, { useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  ArrowLeft,
  Play,
  FolderOpen,
  Settings,
  Trash2,
  Clock,
  HardDrive,
  Calendar,
  Building,
  Monitor,
  Tag,
  CheckCircle2,
  AlertTriangle,
  FileCheck,
  ExternalLink,
  Info,
  Film,
} from 'lucide-react'
import { useStore, LibraryGame } from '../store'
import { formatBytes, formatDate } from '../utils/format'
import { GameThumbnail } from '../components/GameThumbnail'
import { TrailerPlayer } from '../components/TrailerPlayer'

export const GameDetailPage: React.FC = () => {
  const {
    library,
    selectedGameId,
    setCurrentPage,
    updateLibraryGame,
    removeLibraryGame,
    addToast,
  } = useStore()

  const [activeTab, setActiveTab] = useState<'overview' | 'screenshots' | 'system'>('overview')
  const [selectedScreenshot, setSelectedScreenshot] = useState<string | null>(null)

  const game = library.find(g => g.id === selectedGameId)

  if (!game) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-center px-6">
        <div className="w-16 h-16 rounded-2xl bg-nf-surface/60 border border-nf-border flex items-center justify-center text-nf-text-dim mb-4">
          <Info size={30} />
        </div>
        <h2 className="text-lg font-bold text-white mb-2">No Game Selected</h2>
        <p className="text-xs text-nf-text-dim max-w-sm mb-6">
          Please select a game from your library to view its details, playtime, and launch options.
        </p>
        <button
          onClick={() => setCurrentPage('library')}
          className="px-4 py-2 rounded-xl bg-nf-accent hover:bg-nf-accent-glow text-white text-xs font-semibold shadow-accent transition-all flex items-center gap-2"
        >
          <ArrowLeft size={14} /> Back to My Games
        </button>
      </div>
    )
  }

  const isInstalled = game.status === 'Installed'
  const isMissing = game.status === 'Missing'

  const handleLaunch = async () => {
    if (!game.exePath) {
      addToast({
        type: 'warning',
        title: 'No executable set',
        message: 'Please choose the main game executable (.exe) first.',
      })
      handleSelectExe()
      return
    }
    try {
      const res = await window.api?.library?.launch(game.id)
      if (res?.success) {
        addToast({ type: 'success', title: 'Launching game', message: game.title })
        // Update local state with latest last_played
        updateLibraryGame({ ...game, lastPlayed: Date.now() / 1000 })
      } else {
        addToast({ type: 'error', title: 'Failed to launch', message: res?.error })
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Error', message: err?.message })
    }
  }

  const handleOpenFolder = () => {
    if (game.installPath) {
      window.api?.shell?.openPath(game.installPath)
    } else {
      addToast({ type: 'warning', title: 'Install folder unknown' })
    }
  }

  const handleSelectExe = async () => {
    try {
      const res = await window.api?.library?.selectExe(game.id)
      if (res?.success && res.data) {
        updateLibraryGame({ ...game, exePath: res.data, status: 'Installed' })
        addToast({ type: 'success', title: 'Executable updated', message: res.data })
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Error', message: err?.message })
    }
  }

  const handleVerify = async () => {
    try {
      const res = await window.api?.library?.verifyPath(game.id)
      if (res?.success) {
        const { installExists, exeExists } = res.data
        if (installExists && exeExists) {
          updateLibraryGame({ ...game, status: 'Installed' })
          addToast({ type: 'success', title: 'Game verified', message: 'All paths are valid.' })
        } else {
          updateLibraryGame({ ...game, status: 'Missing' })
          addToast({
            type: 'error',
            title: 'Verification failed',
            message: `Install folder: ${installExists ? 'OK' : 'Missing'} · Executable: ${exeExists ? 'OK' : 'Missing'}`,
          })
        }
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Verification error', message: err?.message })
    }
  }

  const handleRemove = async () => {
    if (confirm(`Remove "${game.title}" from your library? (Game files will not be deleted)`)) {
      try {
        await window.api?.library?.remove(game.id)
        removeLibraryGame(game.id)
        addToast({ type: 'info', title: 'Game removed', message: game.title })
        setCurrentPage('library')
      } catch {}
    }
  }

  return (
    <div className="relative flex flex-col h-full bg-nf-bg text-nf-text overflow-y-auto select-none">
      {/* Cinematic Hero Backdrop */}
      <div className="relative w-full h-[360px] shrink-0 overflow-hidden">
        {game.backgroundUrl ? (
          <img
            src={game.backgroundUrl}
            alt={game.title}
            className="w-full h-full object-cover object-top filter brightness-[0.4] saturate-[1.2]"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-nf-panel via-nf-surface to-nf-bg" />
        )}

        {/* Gradient overlay to dark background */}
        <div className="absolute inset-0 bg-gradient-to-t from-nf-bg via-nf-bg/70 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-r from-nf-bg via-transparent to-transparent" />

        {/* Top bar over backdrop */}
        <div className="absolute top-6 left-8 z-10">
          <button
            onClick={() => setCurrentPage('library')}
            className="flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-black/40 hover:bg-black/60 backdrop-blur-md border border-white/10 text-white text-xs font-semibold transition-all"
          >
            <ArrowLeft size={14} /> Back to Library
          </button>
        </div>

        {/* Hero content */}
        <div className="absolute bottom-6 left-8 right-8 flex items-end gap-6 z-10">
          {/* Cover Art Poster */}
          <div className="w-[140px] h-[190px] rounded-2xl bg-nf-panel border-2 border-white/10 shadow-card-hover overflow-hidden shrink-0 flex items-center justify-center">
            <GameThumbnail
              coverUrl={game.coverUrl}
              title={game.title}
              className="w-full h-full"
              iconSize={40}
            />
          </div>

          {/* Title & Metadata */}
          <div className="flex-1 min-w-0 pb-1">
            <div className="flex items-center gap-2.5 mb-1.5 flex-wrap">
              <span
                className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                  isInstalled
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                    : 'bg-rose-500/20 text-rose-300 border-rose-500/30'
                }`}
              >
                {game.status}
              </span>
              {game.version && (
                <span className="text-[10px] font-mono text-nf-text-dim bg-white/5 border border-white/10 px-2 py-0.5 rounded">
                  v{game.version}
                </span>
              )}
            </div>

            <h1 className="text-3xl font-black tracking-tight text-white mb-2 leading-tight">
              {game.title}
            </h1>

            <div className="flex items-center gap-4 text-xs text-nf-text-dim flex-wrap">
              {game.developer && (
                <span className="flex items-center gap-1.5">
                  <Building size={13} className="text-nf-muted" />
                  {game.developer}
                </span>
              )}
              {game.releaseDate && (
                <span className="flex items-center gap-1.5">
                  <Calendar size={13} className="text-nf-muted" />
                  {game.releaseDate}
                </span>
              )}
              {game.installSize && (
                <span className="flex items-center gap-1.5 font-mono">
                  <HardDrive size={13} className="text-nf-muted" />
                  {formatBytes(game.installSize)}
                </span>
              )}
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-2.5 shrink-0 pb-1">
            <button
              onClick={handleLaunch}
              className="flex items-center gap-2 px-5 py-3 rounded-xl bg-nf-accent hover:bg-nf-accent-glow text-white text-xs font-bold shadow-accent transition-all"
            >
              <Play size={16} fill="white" />
              Play Game
            </button>
            <button
              onClick={handleOpenFolder}
              className="p-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white text-xs font-semibold transition-colors"
              title="Open Game Folder"
            >
              <FolderOpen size={16} />
            </button>
            <button
              onClick={handleSelectExe}
              className="p-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white text-xs font-semibold transition-colors"
              title="Set Executable Path (.exe)"
            >
              <Settings size={16} />
            </button>
            <button
              onClick={handleVerify}
              className="p-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white text-xs font-semibold transition-colors"
              title="Verify Files"
            >
              <FileCheck size={16} />
            </button>
            <button
              onClick={handleRemove}
              className="p-3 rounded-xl bg-white/5 hover:bg-rose-500/20 border border-white/10 hover:border-rose-500/30 text-rose-400 text-xs font-semibold transition-colors"
              title="Remove from Library"
            >
              <Trash2 size={16} />
            </button>
          </div>
        </div>
      </div>

      {/* Main Details Body */}
      <div className="flex-1 px-8 py-6 max-w-6xl w-full mx-auto flex flex-col gap-6">
        {/* Playtime Metrics Banner (HowLongToBeat Style) */}
        <div className="grid grid-cols-4 gap-4">
          <div className="bg-nf-surface/60 border border-nf-border/60 rounded-xl p-4 flex flex-col justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-nf-text-dim">
              Main Story
            </span>
            <div className="text-xl font-black text-white mt-2">
              {game.playtimeMain ? `${game.playtimeMain} Hours` : '—'}
            </div>
            <span className="text-[10px] text-nf-muted mt-1">Average campaign playthrough</span>
          </div>

          <div className="bg-nf-surface/60 border border-nf-border/60 rounded-xl p-4 flex flex-col justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-nf-text-dim">
              Main + Extra
            </span>
            <div className="text-xl font-black text-white mt-2">
              {game.playtimeMainExtra ? `${game.playtimeMainExtra} Hours` : '—'}
            </div>
            <span className="text-[10px] text-nf-muted mt-1">Story plus side quests</span>
          </div>

          <div className="bg-nf-surface/60 border border-nf-border/60 rounded-xl p-4 flex flex-col justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-nf-text-dim">
              Completionist
            </span>
            <div className="text-xl font-black text-white mt-2">
              {game.playtimeCompletionist ? `${game.playtimeCompletionist} Hours` : '—'}
            </div>
            <span className="text-[10px] text-nf-muted mt-1">100% achievements & exploration</span>
          </div>

          <div className="bg-nf-surface/60 border border-nf-border/60 rounded-xl p-4 flex flex-col justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-nf-text-dim">
              Time In-Game
            </span>
            <div className="text-xl font-black text-nf-accent mt-2">
              {game.totalPlayedSeconds
                ? `${(game.totalPlayedSeconds / 3600).toFixed(1)} Hours`
                : '0.0 Hours'}
            </div>
            <span className="text-[10px] text-nf-muted mt-1">
              Last played: {game.lastPlayed ? formatDate(game.lastPlayed) : 'Never'}
            </span>
          </div>
        </div>

        {/* Content Navigation Tabs */}
        <div className="flex items-center gap-4 border-b border-nf-border/60">
          {(['overview', 'screenshots', 'system'] as const).map(tab => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`pb-3 text-xs font-bold uppercase tracking-wider transition-colors relative ${
                activeTab === tab ? 'text-nf-accent' : 'text-nf-text-dim hover:text-white'
              }`}
            >
              {tab}
              {activeTab === tab && (
                <motion.div
                  layoutId="activeTabIndicator"
                  className="absolute bottom-0 left-0 right-0 h-0.5 bg-nf-accent"
                />
              )}
            </button>
          ))}
        </div>

        {/* Tab 1: Overview */}
        {activeTab === 'overview' && (
          <div className="grid grid-cols-3 gap-6 pb-12">
            {/* Description & Details */}
            <div className="col-span-2 flex flex-col gap-5">
              {game.trailerUrl && (
                <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-6 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-orange-400">
                    <Film size={14} />
                    Official Gameplay Trailer
                  </div>
                  <div className="relative rounded-xl overflow-hidden border border-white/10 bg-black aspect-video max-h-80 shadow-xl">
                    <TrailerPlayer
                      src={game.trailerUrl}
                      poster={game.coverUrl}
                      controls
                      autoPlay={false}
                      className="w-full h-full"
                    />
                  </div>
                </div>
              )}

              <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-6">
                <h3 className="text-sm font-bold text-white mb-3">About the Game</h3>
                <p className="text-xs text-nf-text-dim leading-relaxed whitespace-pre-line">
                  {game.description ||
                    game.shortDescription ||
                    'No detailed description is available for this title.'}
                </p>
              </div>

              {/* Genres & Tags */}
              <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-6">
                <h3 className="text-sm font-bold text-white mb-3">Genres & Tags</h3>
                <div className="flex flex-wrap gap-2">
                  {game.genres && game.genres.length > 0 ? (
                    game.genres.map(g => (
                      <span
                        key={g}
                        className="px-3 py-1 rounded-lg bg-nf-panel border border-nf-border text-xs text-nf-text font-medium"
                      >
                        {g}
                      </span>
                    ))
                  ) : (
                    <span className="text-xs text-nf-muted">No genres specified</span>
                  )}
                </div>
              </div>
            </div>

            {/* Sidebar Details Panel */}
            <div className="flex flex-col gap-4">
              <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-5 flex flex-col gap-3.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-white">
                  Installation Info
                </h3>

                <div>
                  <span className="text-[10px] text-nf-text-dim block">Installation Path</span>
                  <span className="text-xs font-mono text-white break-all">
                    {game.installPath || 'Not set'}
                  </span>
                </div>

                <div>
                  <span className="text-[10px] text-nf-text-dim block">Executable</span>
                  <span className="text-xs font-mono text-white break-all">
                    {game.exePath ? game.exePath.split('\\').pop() : 'Not configured'}
                  </span>
                </div>

                <div>
                  <span className="text-[10px] text-nf-text-dim block">Date Added</span>
                  <span className="text-xs text-white">{formatDate(game.addedAt)}</span>
                </div>

                {game.publisher && (
                  <div>
                    <span className="text-[10px] text-nf-text-dim block">Publisher</span>
                    <span className="text-xs text-white">{game.publisher}</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: Screenshots */}
        {activeTab === 'screenshots' && (
          <div className="pb-12">
            {game.screenshots && game.screenshots.length > 0 ? (
              <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                {game.screenshots.map((ss, idx) => (
                  <motion.div
                    key={idx}
                    whileHover={{ scale: 1.02 }}
                    onClick={() => setSelectedScreenshot(ss)}
                    className="aspect-video rounded-xl overflow-hidden border border-nf-border/60 cursor-pointer bg-nf-surface"
                  >
                    <img src={ss} alt={`Screenshot ${idx + 1}`} className="w-full h-full object-cover" />
                  </motion.div>
                ))}
              </div>
            ) : (
              <div className="py-16 text-center text-xs text-nf-text-dim">
                No screenshots found for this game.
              </div>
            )}
          </div>
        )}

        {/* Tab 3: System Requirements & Platforms */}
        {activeTab === 'system' && (
          <div className="grid grid-cols-2 gap-6 pb-12">
            <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-6">
              <h3 className="text-sm font-bold text-white mb-3">Supported Platforms</h3>
              <div className="flex flex-wrap gap-2">
                {game.platforms && game.platforms.length > 0 ? (
                  game.platforms.map(p => (
                    <span
                      key={p}
                      className="px-3 py-1 rounded-lg bg-nf-panel border border-nf-border text-xs text-nf-text font-medium flex items-center gap-1.5"
                    >
                      <Monitor size={12} className="text-nf-accent" />
                      {p}
                    </span>
                  ))
                ) : (
                  <span className="text-xs text-nf-muted">Windows 10 / 11 (64-bit)</span>
                )}
              </div>
            </div>

            <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-6">
              <h3 className="text-sm font-bold text-white mb-3">Safety & Verification</h3>
              <p className="text-xs text-nf-text-dim leading-relaxed mb-4">
                Zip Arcade enforces path safety and checks for directory traversal exploits, symlinks, and CRC32 mismatches.
                Always inspect unknown executables before launching.
              </p>
              <button
                onClick={handleVerify}
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-nf-panel border border-nf-border hover:bg-nf-border text-xs text-nf-text transition-colors"
              >
                <CheckCircle2 size={13} className="text-emerald-400" />
                Run Filesystem Integrity Check
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Screenshot Lightbox Modal */}
      <AnimatePresence>
        {selectedScreenshot && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/80 backdrop-blur-md cursor-pointer"
            onClick={() => setSelectedScreenshot(null)}
          >
            <motion.img
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              src={selectedScreenshot}
              alt="Screenshot preview"
              className="max-w-5xl max-h-[85vh] rounded-2xl border border-white/20 shadow-2xl object-contain"
            />
          </div>
        )}
      </AnimatePresence>
    </div>
  )
}

export default GameDetailPage
