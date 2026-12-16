import React, { useState, useMemo } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Gamepad2,
  Search,
  LayoutGrid,
  List,
  Filter,
  ArrowUpDown,
  Plus,
  Play,
  FolderOpen,
  AlertCircle,
  Clock,
  HardDrive,
  Trash2,
  Sparkles,
  ExternalLink,
  X,
  FileCheck,
  CheckCircle2,
  ShieldCheck,
  ChevronRight,
  Crosshair,
  Flame,
} from 'lucide-react'
import { useStore, LibraryGame } from '../store'
import { formatBytes, formatDate } from '../utils/format'
import { GameThumbnail } from '../components/GameThumbnail'

type SortOption = 'recent' | 'title' | 'last_played' | 'size'
type FilterOption = 'all' | 'installed' | 'missing'

export const LibraryPage: React.FC = () => {
  const {
    library,
    setLibrary,
    removeLibraryGame,
    updateLibraryGame,
    setSelectedGameId,
    setCurrentPage,
    addToast,
  } = useStore()

  const [searchQuery, setSearchQuery] = useState('')
  const [selectedGenre, setSelectedGenre] = useState<string>('all')
  const [filterStatus, setFilterStatus] = useState<FilterOption>('all')
  const [sortBy, setSortBy] = useState<SortOption>('recent')
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')

  // Modals & Drawers
  const [isImportModalOpen, setIsImportModalOpen] = useState(false)
  const [importTitle, setImportTitle] = useState('')
  const [importFolder, setImportFolder] = useState('')
  const [importExe, setImportExe] = useState('')
  const [isSearchingMeta, setIsSearchingMeta] = useState(false)
  const [metaPreview, setMetaPreview] = useState<any>(null)

  // Active game drawer
  const [detailGame, setDetailGame] = useState<LibraryGame | null>(null)

  // Derive unique genres
  const allGenres = useMemo(() => {
    const set = new Set<string>()
    library.forEach(g => {
      g.genres?.forEach(genre => set.add(genre))
    })
    return Array.from(set).sort()
  }, [library])

  // Derive total library size
  const totalLibrarySize = useMemo(() => {
    return library.reduce((acc, g) => acc + (g.installSize || g.sizeBytes || 0), 0)
  }, [library])

  // Most recently played game
  const mostRecentGame = useMemo(() => {
    if (!library.length) return null
    return [...library].sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0))[0]
  }, [library])

  // Filter and sort games
  const filteredGames = useMemo(() => {
    return library
      .filter(game => {
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase()
          const matchTitle = game.title.toLowerCase().includes(q)
          const matchDev = game.developer?.toLowerCase().includes(q)
          if (!matchTitle && !matchDev) return false
        }
        if (selectedGenre !== 'all') {
          if (!game.genres?.includes(selectedGenre)) return false
        }
        if (filterStatus === 'installed' && game.status !== 'Installed') return false
        if (filterStatus === 'missing' && game.status !== 'Missing') return false

        return true
      })
      .sort((a, b) => {
        switch (sortBy) {
          case 'title':
            return a.title.localeCompare(b.title)
          case 'last_played':
            return (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0)
          case 'size':
            return (b.installSize ?? b.sizeBytes ?? 0) - (a.installSize ?? a.sizeBytes ?? 0)
          case 'recent':
          default:
            return b.addedAt - a.addedAt
        }
      })
  }, [library, searchQuery, selectedGenre, filterStatus, sortBy])

  const handleLaunch = async (e: React.MouseEvent, game: LibraryGame) => {
    e.stopPropagation()
    if (!game.exePath) {
      addToast({
        type: 'warning',
        title: 'Executable not configured',
        message: 'Open game details to locate the game executable (.exe).',
      })
      setDetailGame(game)
      return
    }
    try {
      const res = await window.api?.library?.launch(game.id)
      if (res?.success) {
        addToast({ type: 'success', title: 'Launching executable', message: game.title })
        updateLibraryGame({ ...game, lastPlayed: Date.now() / 1000 })
      } else {
        addToast({ type: 'error', title: 'Launch failed', message: res?.error })
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Error', message: err?.message })
    }
  }

  const handleOpenFolder = (e: React.MouseEvent, path?: string) => {
    e.stopPropagation()
    if (path) {
      window.api?.shell?.openPath(path)
    } else {
      addToast({ type: 'warning', title: 'Folder path unknown' })
    }
  }

  const handleBrowseFolder = async () => {
    try {
      const folder = await window.api?.dialog?.openDirectory()
      if (folder) setImportFolder(folder)
    } catch {}
  }

  const handleBrowseExe = async () => {
    try {
      const file = await window.api?.dialog?.openFile([
        { name: 'Game Executables (*.exe)', extensions: ['exe'] },
      ])
      if (file) setImportExe(file)
    } catch {}
  }

  const handleTitleBlur = async () => {
    if (!importTitle.trim() || metaPreview) return
    setIsSearchingMeta(true)
    try {
      const searchRes = await window.api?.metadata?.search(importTitle.trim())
      if (searchRes?.success && searchRes.data?.length > 0) {
        setMetaPreview(searchRes.data[0])
      }
    } catch {}
    setIsSearchingMeta(false)
  }

  const handleSaveImport = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!importTitle.trim()) {
      addToast({ type: 'error', title: 'Game title is required' })
      return
    }

    try {
      const newGame: Partial<LibraryGame> = {
        title: importTitle.trim(),
        installPath: importFolder || undefined,
        exePath: importExe || undefined,
        status: importExe ? 'Installed' : 'Installed',
        coverUrl: metaPreview?.coverUrl,
        backgroundUrl: metaPreview?.backgroundUrl,
        description: metaPreview?.description || metaPreview?.shortDescription,
        genres: metaPreview?.genres || ['Action'],
        developer: metaPreview?.developer || 'Unknown',
        publisher: metaPreview?.publisher,
        releaseDate: metaPreview?.releaseDate,
        platforms: metaPreview?.platforms || ['PC (Windows)'],
        sizeBytes: 0,
        installSize: 0,
        playtimeSeconds: 0,
        totalPlayedSeconds: 0,
      }

      const res = await window.api?.library?.add(newGame)
      if (res?.success) {
        addToast({ type: 'success', title: 'Game registered', message: importTitle })
        const updated = await window.api?.library?.getAll()
        if (updated?.success) setLibrary(updated.data)
        setIsImportModalOpen(false)
        setImportTitle('')
        setImportFolder('')
        setImportExe('')
        setMetaPreview(null)
      } else {
        addToast({ type: 'error', title: 'Failed to add game', message: res?.error })
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Registration error', message: err?.message })
    }
  }

  const handleSelectExeForDetail = async (game: LibraryGame) => {
    try {
      const res = await window.api?.library?.selectExe(game.id)
      if (res?.success && res.data) {
        const updated = { ...game, exePath: res.data, status: 'Installed' as const }
        updateLibraryGame(updated)
        setDetailGame(updated)
        addToast({ type: 'success', title: 'Executable linked', message: res.data })
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Error selecting executable', message: err?.message })
    }
  }

  const handleDeleteGame = async (game: LibraryGame) => {
    if (!confirm(`Remove "${game.title}" from your library? (Files will remain intact)`)) return
    try {
      const res = await window.api?.library?.remove(game.id)
      if (res?.success) {
        removeLibraryGame(game.id)
        if (detailGame?.id === game.id) setDetailGame(null)
        addToast({ type: 'info', title: 'Game removed from library', message: game.title })
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Error', message: err?.message })
    }
  }

  return (
    <div className="flex flex-col h-full bg-[#0a0a0c] text-white overflow-y-auto px-8 py-6 select-none relative">
      {/* Header Protocol Badge & Title */}
      <div className="flex items-center justify-between pb-6 border-b border-white/10">
        <div>
          <div className="inline-flex items-center gap-2 px-2.5 py-0.5 rounded text-[10px] font-mono tracking-wider bg-orange-500/10 border border-orange-500/30 text-orange-400 mb-2">
            <span className="w-1.5 h-1.5 rounded-full bg-orange-500 animate-pulse" />
            // ARCHIVE PROTOCOL 02
          </div>
          <div className="flex items-center gap-3">
            <h1 className="text-3xl font-extrabold font-display tracking-wider text-white uppercase">
              GAME VAULT
            </h1>
            <span className="px-3 py-1 rounded bg-[#16161c] border border-orange-500/30 text-xs font-mono font-bold text-orange-400">
              {library.length} {library.length === 1 ? 'TITLE' : 'TITLES'}
            </span>
          </div>
          <p className="text-xs text-zinc-400 mt-1 font-mono">
            VERIFIED PC ARCHIVES · AUTOMATIC STREAM INTEGRATION · ZERO-LATENCY DIRECT LAUNCH
          </p>
        </div>

        {/* Action Button: Add Game */}
        <button
          onClick={() => {
            setMetaPreview(null)
            setIsImportModalOpen(true)
          }}
          className="card-notch-sm flex items-center gap-2 px-5 py-2.5 bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-black font-display font-extrabold text-xs uppercase tracking-wider shadow-lg shadow-orange-500/20 transition-all cursor-pointer active:scale-95"
        >
          <Plus size={16} className="stroke-[3]" />
          REGISTER GAME
        </button>
      </div>

      {/* ── Blocks.fun Notched Metric Cards ── */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 my-6">
        {/* Card 1: Total Titles */}
        <div className="card-notch relative bg-[#121218] border border-white/10 p-5 overflow-hidden group hover:border-orange-500/40 transition-all">
          <div className="absolute top-0 right-0 w-24 h-24 bg-orange-500/5 rounded-full blur-2xl pointer-events-none" />
          <div className="flex items-center justify-between mb-2">
            <span className="text-[10px] font-mono font-bold text-zinc-500 uppercase tracking-widest">
              // REPOSITORY STATUS
            </span>
            <Gamepad2 size={16} className="text-orange-400" />
          </div>
          <div className="text-3xl font-display font-extrabold text-white tracking-tight">
            {library.length} <span className="text-xs font-mono text-zinc-400 font-normal">TITLES</span>
          </div>
          <div className="mt-2 text-[11px] font-mono text-zinc-400 flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            ALL SYSTEMS READY FOR EXECUTION
          </div>
        </div>

        {/* Card 2: Disk Footprint */}
        <div className="card-notch relative bg-[#121218] border border-white/10 p-5 overflow-hidden group hover:border-purple-500/40 transition-all">
          <div className="absolute top-0 right-0 w-24 h-24 bg-purple-500/5 rounded-full blur-2xl pointer-events-none" />
          <div className="flex items-center justify-between mb-2">
            <span className="text-[10px] font-mono font-bold text-zinc-500 uppercase tracking-widest">
              // DISK FOOTPRINT
            </span>
            <HardDrive size={16} className="text-purple-400" />
          </div>
          <div className="text-3xl font-display font-extrabold text-white tracking-tight">
            {formatBytes(totalLibrarySize) || '0 GB'}
          </div>
          <div className="mt-2 text-[11px] font-mono text-zinc-400 flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
            DEDICATED LOCAL STORAGE CONSUMED
          </div>
        </div>

        {/* Card 3: Recent Activity */}
        <div className="card-notch relative bg-[#121218] border border-white/10 p-5 overflow-hidden group hover:border-amber-500/40 transition-all">
          <div className="absolute top-0 right-0 w-24 h-24 bg-amber-500/5 rounded-full blur-2xl pointer-events-none" />
          <div className="flex items-center justify-between mb-2">
            <span className="text-[10px] font-mono font-bold text-zinc-500 uppercase tracking-widest">
              // RECENT CAMPAIGN
            </span>
            <Flame size={16} className="text-amber-400" />
          </div>
          <div className="text-lg font-display font-extrabold text-white truncate tracking-tight">
            {mostRecentGame ? mostRecentGame.title : 'NO ACTIVITY YET'}
          </div>
          <div className="mt-2 text-[11px] font-mono text-zinc-400 flex items-center gap-1.5">
            <Clock size={12} className="text-amber-400" />
            {mostRecentGame?.lastPlayed
              ? `LAST PLAYED ${formatDate(mostRecentGame.lastPlayed)}`
              : 'READY FOR LAUNCH'}
          </div>
        </div>
      </div>

      {/* ── Toolbar: Search, Genres, Status, Mode ── */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6 bg-[#121218]/80 border border-white/10 p-3 card-notch-sm">
        {/* Search */}
        <div className="relative flex-1 min-w-[240px] max-w-md">
          <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="SEARCH TITLE, DEVELOPER OR GENRE..."
            className="w-full bg-[#0a0a0c] border border-white/10 rounded px-9 py-2 text-xs font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-orange-500/60 transition-all"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
            >
              <X size={13} />
            </button>
          )}
        </div>

        {/* Filters */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Status buttons */}
          <div className="flex items-center bg-[#0a0a0c] border border-white/10 p-0.5 rounded">
            {(['all', 'installed', 'missing'] as FilterOption[]).map(status => (
              <button
                key={status}
                onClick={() => setFilterStatus(status)}
                className={`px-3 py-1.5 text-[10px] font-mono font-bold uppercase transition-all rounded ${
                  filterStatus === status
                    ? 'bg-orange-500 text-black'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                {status}
              </button>
            ))}
          </div>

          {/* Genre Dropdown */}
          {allGenres.length > 0 && (
            <select
              value={selectedGenre}
              onChange={e => setSelectedGenre(e.target.value)}
              className="bg-[#0a0a0c] border border-white/10 rounded px-3 py-2 text-[11px] font-mono text-zinc-300 focus:outline-none focus:border-orange-500/60 cursor-pointer"
            >
              <option value="all">ALL GENRES</option>
              {allGenres.map(g => (
                <option key={g} value={g}>
                  {g.toUpperCase()}
                </option>
              ))}
            </select>
          )}

          {/* Sort By */}
          <select
            value={sortBy}
            onChange={e => setSortBy(e.target.value as SortOption)}
            className="bg-[#0a0a0c] border border-white/10 rounded px-3 py-2 text-[11px] font-mono text-zinc-300 focus:outline-none focus:border-orange-500/60 cursor-pointer"
          >
            <option value="recent">RECENTLY ADDED</option>
            <option value="title">TITLE (A-Z)</option>
            <option value="last_played">LAST PLAYED</option>
            <option value="size">INSTALL SIZE</option>
          </select>

          {/* View Mode Toggle */}
          <div className="flex items-center bg-[#0a0a0c] border border-white/10 p-0.5 rounded">
            <button
              onClick={() => setViewMode('grid')}
              className={`p-1.5 rounded transition-all ${
                viewMode === 'grid' ? 'bg-zinc-800 text-orange-400' : 'text-zinc-500 hover:text-white'
              }`}
              title="Grid View"
            >
              <LayoutGrid size={15} />
            </button>
            <button
              onClick={() => setViewMode('list')}
              className={`p-1.5 rounded transition-all ${
                viewMode === 'list' ? 'bg-zinc-800 text-orange-400' : 'text-zinc-500 hover:text-white'
              }`}
              title="List View"
            >
              <List size={15} />
            </button>
          </div>
        </div>
      </div>

      {/* ── Main Games Display ── */}
      {filteredGames.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center py-20 text-center border border-dashed border-white/10 card-notch bg-[#121218]/40">
          <Gamepad2 size={44} className="text-zinc-600 mb-3" />
          <h3 className="text-lg font-display font-bold uppercase tracking-wider text-zinc-300">
            NO GAMES MATCH CRITERIA
          </h3>
          <p className="text-xs font-mono text-zinc-500 max-w-sm mt-1">
            {library.length === 0
              ? 'Your library is empty. Completed game downloads are automatically registered here, or you can register a game manually.'
              : 'Try clearing your search query or selecting a different genre.'}
          </p>
          {library.length === 0 && (
            <button
              onClick={() => setIsImportModalOpen(true)}
              className="mt-5 card-notch-sm px-4 py-2 bg-orange-500 hover:bg-orange-600 text-black font-display font-extrabold text-xs uppercase tracking-wider transition-all"
            >
              + ADD YOUR FIRST GAME
            </button>
          )}
        </div>
      ) : viewMode === 'grid' ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 pb-12">
          {filteredGames.map(game => {
            const isInstalled = game.status === 'Installed'
            return (
              <div
                key={game.id}
                onClick={() => setDetailGame(game)}
                className="card-notch relative group cursor-pointer bg-[#121218] border border-white/10 hover:border-orange-500/60 overflow-hidden flex flex-col transition-all duration-200 hover:-translate-y-1 hover:shadow-xl hover:shadow-orange-500/10"
                style={{ minHeight: '260px' }}
              >
                {/* Artwork */}
                <div className="relative w-full aspect-[3/4] bg-zinc-900 overflow-hidden">
                  <GameThumbnail
                    coverUrl={game.coverUrl}
                    title={game.title}
                    className="w-full h-full"
                    iconSize={32}
                  />

                  {/* Gradient bottom overlay */}
                  <div className="absolute inset-0 bg-gradient-to-t from-[#121218] via-transparent to-transparent opacity-90" />

                  {/* Status Pill */}
                  <div className="absolute top-2 right-2">
                    <span
                      className={`text-[9px] font-mono font-bold px-2 py-0.5 rounded shadow ${
                        isInstalled
                          ? 'bg-emerald-500/90 text-black'
                          : 'bg-amber-500/90 text-black'
                      }`}
                    >
                      {game.status ? game.status.toUpperCase() : 'READY'}
                    </span>
                  </div>

                  {/* Quick Action Overlay on Hover */}
                  <div className="absolute inset-0 bg-black/75 opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center gap-2 p-3 transition-opacity">
                    <button
                      onClick={e => handleLaunch(e, game)}
                      className="card-notch-sm w-full py-2 bg-orange-500 hover:bg-orange-600 text-black font-display font-extrabold text-xs uppercase flex items-center justify-center gap-1.5 shadow-lg shadow-orange-500/30"
                    >
                      <Play size={13} fill="currentColor" />
                      LAUNCH
                    </button>
                    {game.installPath && (
                      <button
                        onClick={e => handleOpenFolder(e, game.installPath)}
                        className="w-full py-1.5 bg-white/10 hover:bg-white/20 text-white font-mono text-[10px] rounded flex items-center justify-center gap-1"
                      >
                        <FolderOpen size={12} />
                        FOLDER
                      </button>
                    )}
                    <button
                      onClick={e => {
                        e.stopPropagation()
                        setDetailGame(game)
                      }}
                      className="text-[10px] font-mono text-orange-400 hover:underline mt-1"
                    >
                      DETAILS & SPECS →
                    </button>
                  </div>
                </div>

                {/* Card Footer */}
                <div className="p-3 flex-1 flex flex-col justify-between">
                  <div>
                    <h4 className="text-xs font-display font-bold text-white line-clamp-1 group-hover:text-orange-400 transition-colors">
                      {game.title}
                    </h4>
                    <p className="text-[10px] font-mono text-zinc-500 truncate mt-0.5">
                      {game.developer || game.publisher || 'Verified Archive'}
                    </p>
                  </div>
                  <div className="flex items-center justify-between mt-2 pt-2 border-t border-white/5 text-[9px] font-mono text-zinc-400">
                    <span>
                      {game.installSize || game.sizeBytes
                        ? formatBytes(game.installSize || game.sizeBytes)
                        : 'LOCAL'}
                    </span>
                    <span className="text-zinc-600">
                      {game.genres?.[0] ? game.genres[0].toUpperCase() : 'PC'}
                    </span>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        /* List View */
        <div className="card-notch bg-[#121218] border border-white/10 overflow-hidden mb-12">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-white/10 text-[10px] font-mono text-zinc-400 uppercase bg-[#0d0d12]">
                <th className="py-3 px-4">GAME TITLE</th>
                <th className="py-3 px-4">STATUS</th>
                <th className="py-3 px-4">DEVELOPER</th>
                <th className="py-3 px-4">GENRES</th>
                <th className="py-3 px-4">SIZE</th>
                <th className="py-3 px-4 text-right">ACTIONS</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-xs font-mono">
              {filteredGames.map(game => (
                <tr
                  key={game.id}
                  onClick={() => setDetailGame(game)}
                  className="hover:bg-white/[0.03] cursor-pointer transition-colors"
                >
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-12 bg-zinc-800 rounded overflow-hidden shrink-0">
                        <GameThumbnail
                          coverUrl={game.coverUrl}
                          title={game.title}
                          className="w-full h-full"
                          iconSize={16}
                        />
                      </div>
                      <div>
                        <div className="font-display font-bold text-white hover:text-orange-400">
                          {game.title}
                        </div>
                        <div className="text-[10px] text-zinc-500 truncate max-w-xs">
                          {game.exePath || game.installPath || 'Location configured'}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    <span
                      className={`text-[9px] px-2 py-0.5 rounded font-bold ${
                        game.status === 'Installed'
                          ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                          : 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                      }`}
                    >
                      {game.status ? game.status.toUpperCase() : 'READY'}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-zinc-400">{game.developer || '—'}</td>
                  <td className="py-3 px-4 text-zinc-400">
                    {game.genres?.slice(0, 2).join(', ') || 'PC'}
                  </td>
                  <td className="py-3 px-4 text-zinc-400">
                    {game.installSize || game.sizeBytes
                      ? formatBytes(game.installSize || game.sizeBytes)
                      : '—'}
                  </td>
                  <td className="py-3 px-4 text-right">
                    <div className="flex items-center justify-end gap-2" onClick={e => e.stopPropagation()}>
                      <button
                        onClick={e => handleLaunch(e, game)}
                        className="card-notch-sm px-3 py-1 bg-orange-500 hover:bg-orange-600 text-black font-display font-extrabold text-[10px] uppercase flex items-center gap-1"
                      >
                        <Play size={11} fill="currentColor" />
                        PLAY
                      </button>
                      {game.installPath && (
                        <button
                          onClick={e => handleOpenFolder(e, game.installPath)}
                          className="p-1.5 rounded bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white"
                          title="Open Folder"
                        >
                          <FolderOpen size={13} />
                        </button>
                      )}
                      <button
                        onClick={e => {
                          e.stopPropagation()
                          handleDeleteGame(game)
                        }}
                        className="p-1.5 rounded bg-white/5 hover:bg-red-500/20 text-zinc-500 hover:text-red-400"
                        title="Delete from Library"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Slide-in Game Details Drawer / Modal ── */}
      <AnimatePresence>
        {detailGame && (
          <div className="fixed inset-0 z-50 flex items-center justify-end bg-black/70 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, x: 400 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 400 }}
              transition={{ type: 'spring', damping: 25, stiffness: 200 }}
              className="w-full max-w-xl h-full bg-[#101015] border-l border-white/10 flex flex-col overflow-y-auto shadow-2xl relative"
            >
              {/* Drawer Hero Banner */}
              <div className="relative w-full h-56 bg-zinc-900 shrink-0 overflow-hidden">
                {detailGame.backgroundUrl || detailGame.coverUrl ? (
                  <img
                    src={detailGame.backgroundUrl || detailGame.coverUrl}
                    alt=""
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-zinc-800 to-black flex items-center justify-center">
                    <Gamepad2 size={64} className="text-zinc-700" />
                  </div>
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-[#101015] via-[#101015]/60 to-transparent" />

                {/* Close Button */}
                <button
                  onClick={() => setDetailGame(null)}
                  className="absolute top-4 right-4 p-2 rounded-full bg-black/60 hover:bg-black/90 text-white transition-all"
                >
                  <X size={18} />
                </button>

                {/* Header Information */}
                <div className="absolute bottom-4 left-6 right-6">
                  <div className="inline-block px-2 py-0.5 rounded text-[10px] font-mono bg-orange-500/20 text-orange-400 border border-orange-500/30 mb-1.5">
                    // EXECUTABLE PROTOCOL
                  </div>
                  <h2 className="text-2xl font-display font-extrabold text-white leading-tight uppercase">
                    {detailGame.title}
                  </h2>
                  <p className="text-xs font-mono text-zinc-400 mt-0.5">
                    {detailGame.developer ? `DEV: ${detailGame.developer.toUpperCase()}` : 'PC ARCHIVE'}
                    {detailGame.releaseDate ? ` · RELEASE: ${detailGame.releaseDate}` : ''}
                  </p>
                </div>
              </div>

              {/* Drawer Body */}
              <div className="p-6 flex-1 flex flex-col gap-6">
                {/* Primary Action Buttons */}
                <div className="grid grid-cols-2 gap-3">
                  <button
                    onClick={e => handleLaunch(e, detailGame)}
                    className="card-notch-sm py-3 bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-black font-display font-extrabold text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-orange-500/20"
                  >
                    <Play size={16} fill="currentColor" />
                    PLAY NOW
                  </button>
                  <button
                    onClick={() => handleOpenFolder(null as any, detailGame.installPath)}
                    className="card-notch-sm py-3 bg-[#181822] hover:bg-[#20202e] border border-white/10 text-white font-mono text-xs uppercase flex items-center justify-center gap-2"
                  >
                    <FolderOpen size={15} />
                    OPEN DIRECTORY
                  </button>
                </div>

                {/* Executable Path Section */}
                <div className="bg-[#16161f] border border-white/10 p-4 card-notch-sm">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[10px] font-mono font-bold text-zinc-400 uppercase">
                      TARGET EXECUTABLE (.EXE)
                    </span>
                    <button
                      onClick={() => handleSelectExeForDetail(detailGame)}
                      className="text-[10px] font-mono text-orange-400 hover:text-orange-300 underline"
                    >
                      BROWSE EXE
                    </button>
                  </div>
                  <div className="bg-[#0a0a0c] border border-white/5 rounded p-2 text-xs font-mono text-zinc-300 break-all select-all">
                    {detailGame.exePath || (
                      <span className="text-amber-500/80 italic">
                        No executable mapped yet. Click 'Browse Exe' to link your game .exe.
                      </span>
                    )}
                  </div>
                </div>

                {/* Storage & Metadata Specs */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-[#16161f] border border-white/10 p-3 card-notch-sm">
                    <span className="text-[10px] font-mono text-zinc-500 block mb-1">
                      LOCAL ARCHIVE SIZE
                    </span>
                    <span className="text-sm font-mono font-bold text-white">
                      {detailGame.installSize || detailGame.sizeBytes
                        ? formatBytes(detailGame.installSize || detailGame.sizeBytes)
                        : 'N/A'}
                    </span>
                  </div>
                  <div className="bg-[#16161f] border border-white/10 p-3 card-notch-sm">
                    <span className="text-[10px] font-mono text-zinc-500 block mb-1">
                      LAST EXECUTED
                    </span>
                    <span className="text-sm font-mono font-bold text-white">
                      {detailGame.lastPlayed ? formatDate(detailGame.lastPlayed) : 'NEVER'}
                    </span>
                  </div>
                </div>

                {/* Description */}
                {detailGame.description && (
                  <div>
                    <h5 className="text-[10px] font-mono font-bold text-zinc-400 uppercase mb-2">
                      BRIEFING & OVERVIEW
                    </h5>
                    <p className="text-xs text-zinc-300 leading-relaxed font-sans bg-[#16161f] border border-white/10 p-4 rounded max-h-40 overflow-y-auto">
                      {detailGame.description}
                    </p>
                  </div>
                )}

                {/* Genres */}
                {detailGame.genres && detailGame.genres.length > 0 && (
                  <div>
                    <h5 className="text-[10px] font-mono font-bold text-zinc-400 uppercase mb-2">
                      CLASSIFICATION
                    </h5>
                    <div className="flex flex-wrap gap-1.5">
                      {detailGame.genres.map(g => (
                        <span
                          key={g}
                          className="px-2.5 py-1 rounded bg-zinc-800/80 border border-white/5 text-[10px] font-mono text-zinc-300"
                        >
                          {g}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Danger Zone */}
                <div className="mt-auto pt-6 border-t border-white/10 flex justify-between items-center">
                  <button
                    onClick={() => handleDeleteGame(detailGame)}
                    className="flex items-center gap-1.5 text-xs font-mono text-red-400 hover:text-red-300 hover:underline"
                  >
                    <Trash2 size={13} />
                    REMOVE FROM ZIP ARCADE VAULT
                  </button>
                  <span className="text-[10px] font-mono text-zinc-600">
                    ID: {detailGame.id.slice(0, 8)}
                  </span>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ── Add Game Manually Modal ── */}
      <AnimatePresence>
        {isImportModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-lg bg-[#121218] border border-orange-500/30 card-notch shadow-2xl p-6 relative"
            >
              <div className="flex items-center justify-between pb-4 border-b border-white/10">
                <div>
                  <div className="text-[10px] font-mono text-orange-400">// MANUAL REGISTRATION</div>
                  <h3 className="text-xl font-display font-extrabold uppercase text-white tracking-wider">
                    REGISTER PC GAME
                  </h3>
                </div>
                <button
                  onClick={() => setIsImportModalOpen(false)}
                  className="p-1 rounded text-zinc-400 hover:text-white"
                >
                  <X size={18} />
                </button>
              </div>

              <form onSubmit={handleSaveImport} className="mt-5 space-y-4">
                {/* Title */}
                <div>
                  <label className="block text-[10px] font-mono font-bold text-zinc-400 uppercase mb-1">
                    GAME TITLE *
                  </label>
                  <input
                    type="text"
                    required
                    value={importTitle}
                    onChange={e => setImportTitle(e.target.value)}
                    onBlur={handleTitleBlur}
                    placeholder="e.g. Cyberpunk 2077, Elden Ring..."
                    className="w-full bg-[#0a0a0c] border border-white/10 rounded px-3 py-2 text-xs font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-orange-500/80"
                  />
                  {isSearchingMeta && (
                    <span className="text-[10px] font-mono text-orange-400 animate-pulse mt-1 inline-block">
                      Searching Steam/RAWG metadata database...
                    </span>
                  )}
                </div>

                {/* Metadata Preview Card if matched */}
                {metaPreview && (
                  <div className="bg-orange-500/10 border border-orange-500/30 rounded p-3 flex items-center gap-3">
                    <div className="w-10 h-14 rounded overflow-hidden shadow shrink-0">
                      <GameThumbnail
                        coverUrl={metaPreview.coverUrl}
                        title={metaPreview.title}
                        className="w-full h-full"
                        iconSize={16}
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-display font-bold text-white truncate">
                        {metaPreview.title}
                      </div>
                      <div className="text-[10px] font-mono text-orange-300">
                        {metaPreview.developer || 'Artwork & metadata matched!'}
                      </div>
                    </div>
                  </div>
                )}

                {/* Install Folder */}
                <div>
                  <label className="block text-[10px] font-mono font-bold text-zinc-400 uppercase mb-1">
                    INSTALLATION FOLDER
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={importFolder}
                      onChange={e => setImportFolder(e.target.value)}
                      placeholder="e.g. C:\Games\Cyberpunk 2077"
                      className="flex-1 bg-[#0a0a0c] border border-white/10 rounded px-3 py-2 text-xs font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-orange-500/80"
                    />
                    <button
                      type="button"
                      onClick={handleBrowseFolder}
                      className="px-3 py-2 bg-zinc-800 hover:bg-zinc-700 text-xs font-mono rounded text-zinc-300"
                    >
                      BROWSE
                    </button>
                  </div>
                </div>

                {/* Executable */}
                <div>
                  <label className="block text-[10px] font-mono font-bold text-zinc-400 uppercase mb-1">
                    GAME EXECUTABLE (.EXE)
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={importExe}
                      onChange={e => setImportExe(e.target.value)}
                      placeholder="e.g. C:\Games\Cyberpunk 2077\bin\x64\Cyberpunk2077.exe"
                      className="flex-1 bg-[#0a0a0c] border border-white/10 rounded px-3 py-2 text-xs font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-orange-500/80"
                    />
                    <button
                      type="button"
                      onClick={handleBrowseExe}
                      className="px-3 py-2 bg-zinc-800 hover:bg-zinc-700 text-xs font-mono rounded text-zinc-300"
                    >
                      SELECT .EXE
                    </button>
                  </div>
                </div>

                <div className="pt-4 border-t border-white/10 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setIsImportModalOpen(false)}
                    className="px-4 py-2 text-xs font-mono text-zinc-400 hover:text-white"
                  >
                    CANCEL
                  </button>
                  <button
                    type="submit"
                    className="card-notch-sm px-5 py-2 bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-black font-display font-extrabold text-xs uppercase tracking-wider shadow-lg shadow-orange-500/20"
                  >
                    SAVE TO VAULT
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  )
}

export default LibraryPage
