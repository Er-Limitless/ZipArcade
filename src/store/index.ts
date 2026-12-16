import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'

// Types
export type DownloadStatus =
  | 'Queued' | 'Inspecting' | 'Starting' | 'Downloading'
  | 'Pausing' | 'Paused' | 'Interrupted' | 'Extracting'
  | 'Verifying' | 'Completed' | 'Cancelled' | 'Failed' | 'Error'

export interface DownloadJob {
  id: string
  url: string
  destination: string
  name: string
  status: DownloadStatus
  gameId?: string
  gameTitle?: string
  coverUrl?: string
  backgroundUrl?: string
  trailerUrl?: string
  payloadBytes?: number
  downloadBytes?: number
  downloadedBytes: number
  verifiedBytes?: number
  activeBytes?: number
  filesCount?: number
  estimateSource: string
  estimateNote: string
  percent: number
  speedMbps: number
  etaSeconds?: number
  etaReliable?: boolean
  message: string
  pauseRequested: boolean
  freeSpaceAtStart?: number
  workers: number
  sha256?: string
  sourceDomain?: string
  queuePosition: number
  createdAt: number
  updatedAt: number
  completedAt?: number
}

export interface GameMetadata {
  id: string
  provider: string
  title: string
  coverUrl?: string
  backgroundUrl?: string
  trailerUrl?: string
  screenshots?: string[]
  description?: string
  shortDescription?: string
  genres?: string[]
  developer?: string
  publisher?: string
  releaseDate?: string
  platforms?: string[]
  playtimeMain?: number
  playtimeMainExtra?: number
  playtimeCompletionist?: number
  steamId?: string
  rawgId?: string
  websiteUrl?: string
}

export interface LibraryGame {
  id: string
  title: string
  coverUrl?: string
  backgroundUrl?: string
  trailerUrl?: string
  screenshots?: string[]
  description?: string
  shortDescription?: string
  genres?: string[]
  developer?: string
  publisher?: string
  releaseDate?: string
  platforms?: string[]
  installPath?: string
  exePath?: string
  version?: string
  status: string
  downloadId?: string
  playtimeMain?: number
  playtimeMainExtra?: number
  playtimeCompletionist?: number
  totalPlayedSeconds: number
  playtimeSeconds?: number
  lastPlayed?: number
  installSize?: number
  sizeBytes?: number
  tags?: string[]
  customNotes?: string
  addedAt: number
  updatedAt: number
}

export interface AppSettings {
  downloadDir: string
  extractDir: string
  maxConcurrent: number
  bandwidthLimit: number
  defaultWorkers: number
  keepArchive: boolean
  autoExtract: boolean
  resumeOnStartup: boolean
  autoResumeInterrupted: boolean
  autoResumeDelaySeconds: number
  autoCaptureEnabled: boolean
  autoCaptureUpdatedAt?: number
  notificationsEnabled: boolean
  soundEnabled: boolean
  theme: string
  accentColor: string
  animationLevel: 'full' | 'reduced' | 'none'
  artworkQuality: 'high' | 'medium' | 'low'
  lowSpaceWarningGB: number
  hashVerification: boolean
  rawgApiKey: string
  cacheDir: string
  tempDir: string
}

export interface Toast {
  id: string
  type: 'success' | 'error' | 'warning' | 'info'
  title: string
  message?: string
  duration?: number
}

export interface StorageInfo {
  free: number
  total: number
  used: number
  drive: string
}

export interface ZipArcadeState {
  // Navigation
  currentPage: string
  setCurrentPage: (page: string) => void

  // Downloads
  downloads: DownloadJob[]
  activeDownloadId: string | null
  setDownloads: (jobs: DownloadJob[]) => void
  updateDownload: (job: DownloadJob) => void
  removeDownload: (id: string) => void

  // Selected download (for detail view)
  selectedDownloadId: string | null
  setSelectedDownloadId: (id: string | null) => void

  // Library
  library: LibraryGame[]
  setLibrary: (games: LibraryGame[]) => void
  updateLibraryGame: (game: LibraryGame) => void
  removeLibraryGame: (id: string) => void

  // Selected library game
  selectedGameId: string | null
  setSelectedGameId: (id: string | null) => void

  // Settings
  settings: AppSettings | null
  setSettings: (settings: AppSettings) => void
  updateSetting: (key: keyof AppSettings, value: any) => void

  // Storage
  storageInfo: StorageInfo | null
  setStorageInfo: (info: StorageInfo) => void

  // URL being inspected (home page)
  pendingUrl: string
  setPendingUrl: (url: string) => void
  pendingMetadata: GameMetadata | null
  setPendingMetadata: (meta: GameMetadata | null) => void
  pendingCatchMeta: {
    url: string
    filename?: string
    pageUrl?: string
    pageTitle?: string
    referrer?: string
    fileSize?: number | null
  } | null
  setPendingCatchMeta: (meta: {
    url: string
    filename?: string
    pageUrl?: string
    pageTitle?: string
    referrer?: string
    fileSize?: number | null
  } | null) => void

  // Toasts
  toasts: Toast[]
  addToast: (toast: Omit<Toast, 'id'>) => void
  removeToast: (id: string) => void

  // Log messages per download
  logs: Record<string, string[]>
  appendLog: (jobId: string, line: string) => void
}

export const useStore = create<ZipArcadeState>()(
  immer((set) => ({
    // Navigation
    currentPage: 'home',
    setCurrentPage: (page) => set({ currentPage: page }),

    // Downloads
    downloads: [],
    activeDownloadId: null,
    setDownloads: (jobs) => set({ downloads: jobs }),
    updateDownload: (job) => set((state) => {
      const idx = state.downloads.findIndex(d => d.id === job.id)
      if (idx >= 0) {
        state.downloads[idx] = job
      } else {
        state.downloads.unshift(job)
      }
      // Track active download
      const active = state.downloads.find(d =>
        d.status === 'Downloading' || d.status === 'Extracting'
      )
      state.activeDownloadId = active?.id ?? null
    }),
    removeDownload: (id) => set((state) => {
      state.downloads = state.downloads.filter(d => d.id !== id)
    }),

    // Selected download
    selectedDownloadId: null,
    setSelectedDownloadId: (id) => set({ selectedDownloadId: id }),

    // Library
    library: [],
    setLibrary: (games) => set({ library: games }),
    updateLibraryGame: (game) => set((state) => {
      const idx = state.library.findIndex(g => g.id === game.id)
      if (idx >= 0) state.library[idx] = game
      else state.library.unshift(game)
    }),
    removeLibraryGame: (id) => set((state) => {
      state.library = state.library.filter(g => g.id !== id)
    }),

    // Selected game
    selectedGameId: null,
    setSelectedGameId: (id) => set({ selectedGameId: id }),

    // Settings
    settings: null,
    setSettings: (settings) => set({ settings }),
    updateSetting: (key, value) => set((state) => {
      if (state.settings) {
        (state.settings as any)[key] = value
      }
    }),

    // Storage
    storageInfo: null,
    setStorageInfo: (info) => set({ storageInfo: info }),

    // URL inspection
    pendingUrl: '',
    setPendingUrl: (url) => set({ pendingUrl: url }),
    pendingMetadata: null,
    setPendingMetadata: (meta) => set({ pendingMetadata: meta }),
    pendingCatchMeta: null,
    setPendingCatchMeta: (meta) => set({ pendingCatchMeta: meta }),

    // Toasts
    toasts: [],
    addToast: (toast) => set((state) => {
      const id = Math.random().toString(36).slice(2)
      state.toasts.push({ ...toast, id })
    }),
    removeToast: (id) => set((state) => {
      state.toasts = state.toasts.filter(t => t.id !== id)
    }),

    // Logs
    logs: {},
    appendLog: (jobId, line) => set((state) => {
      if (!state.logs[jobId]) state.logs[jobId] = []
      state.logs[jobId].push(line)
      // Keep max 200 lines per job
      if (state.logs[jobId].length > 200) {
        state.logs[jobId] = state.logs[jobId].slice(-180)
      }
    })
  }))
)
