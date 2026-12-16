import React, { useEffect } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useStore } from './store'
import Sidebar from './components/Sidebar'
import TopBar from './components/TopBar'
import ToastContainer from './components/ToastContainer'
import HomePage from './pages/Home'
import DownloadsPage from './pages/Downloads'
import QueuePage from './pages/Queue'
import LibraryPage from './pages/Library'
import GameDetailPage from './pages/GameDetail'
import HistoryPage from './pages/History'
import SettingsPage from './pages/Settings'

declare global {
  interface Window {
    api: any
  }
}

const pages: Record<string, React.ComponentType> = {
  home: DownloadsPage,
  downloads: DownloadsPage,
  queue: DownloadsPage,
  history: DownloadsPage,
  library: LibraryPage,
  'game-detail': GameDetailPage,
  settings: SettingsPage,
}

export default function App() {
  const {
    currentPage,
    setDownloads,
    updateDownload,
    removeDownload,
    setLibrary,
    setSettings,
    setStorageInfo,
    settings,
    addToast,
    appendLog,
    downloads,
  } = useStore()

  // Initialize app data
  useEffect(() => {
    const api = window.api
    if (!api) return

    // Load initial data
    Promise.all([
      api.downloads.getAll(),
      api.library.getAll(),
      api.settings.get(),
      api.storage.getInfo(),
    ]).then(([dlResult, libResult, settingsResult, storageResult]: any[]) => {
      if (dlResult?.success) setDownloads(dlResult.data || [])
      if (libResult?.success) setLibrary(libResult.data || [])
      if (settingsResult?.success) {
        setSettings(settingsResult.data)
        const targetDir = settingsResult.data?.downloadDir || settingsResult.data?.extractDir
        if (targetDir) {
          api.storage.getInfo(targetDir).then((res: any) => {
            if (res?.success) setStorageInfo(res.data)
          }).catch(() => {})
        }
      }
      if (storageResult?.success) setStorageInfo(storageResult.data)
    }).catch(console.error)

    // Check if app was launched with a pending download link
    api.bridge?.getPendingCatch?.().then((res: any) => {
      const url = res?.data?.url?.trim()
      if (url) {
        useStore.getState().setPendingCatchMeta({
          url,
          filename: res?.data?.filename,
          pageUrl: res?.data?.pageUrl || res?.data?.referrer,
          pageTitle: res?.data?.pageTitle,
          referrer: res?.data?.referrer,
          fileSize: res?.data?.fileSize ?? null
        })
        useStore.getState().setCurrentPage('downloads')
        useStore.getState().setPendingUrl(url)
      }
    }).catch(() => {})

    // Subscribe to real-time events from main process
    api.on('download:update', (job: any) => updateDownload(job))
    api.on('download:all', (jobs: any[]) => setDownloads(jobs))
    api.on('download:removed', (id: string) => removeDownload(id))
    api.on('settings:updated', (patch: any) => {
      if (patch && typeof patch.autoCaptureEnabled === 'boolean') {
        useStore.getState().updateSetting('autoCaptureEnabled', patch.autoCaptureEnabled)
        if (typeof patch.autoCaptureUpdatedAt === 'number') {
          useStore.getState().updateSetting('autoCaptureUpdatedAt', patch.autoCaptureUpdatedAt)
        }
      }
    })
    api.on('download:log', (jobId: string, line: string) => appendLog(jobId, line))
    api.on('download:interrupted', (data: any) => {
      addToast({
        type: 'warning',
        title: 'Download Interrupted (Network Issue)',
        message: data?.autoResumeOn
          ? `${data.name || 'Download'} paused due to a network drop. Auto-Resume will restore it automatically.`
          : `${data?.name || 'Download'} was interrupted by a network drop. Click Force Resume to continue.`,
        duration: 6000
      })
    })
    api.on('download:auto-resumed', (data: any) => {
      addToast({
        type: 'success',
        title: 'Network Reconnected — Auto-Resuming',
        message: `Automatically resuming ${data?.name || 'download'} from where it left off.`,
        duration: 5000
      })
    })
    api.on('library:refresh', async () => {
      try {
        const libResult = await api.library.getAll()
        if (libResult?.success) setLibrary(libResult.data || [])
      } catch {}
    })

    // Browser extension integration
    api.on('browser:caught-link', (data: any) => {
      const url = data?.url?.trim()
      if (url) {
        useStore.getState().setPendingCatchMeta({
          url,
          filename: data?.filename,
          pageUrl: data?.pageUrl || data?.referrer,
          pageTitle: data?.pageTitle,
          referrer: data?.referrer,
          fileSize: data?.fileSize ?? null
        })
        useStore.getState().setCurrentPage('downloads')
        useStore.getState().setPendingUrl(url)
        addToast({
          type: 'info',
          title: 'Download Caught from Browser',
          message: `Analyzing: ${data.filename || data.pageTitle || 'Game package'}`,
          duration: 4000
        })
      }
    })

    // Keyboard shortcuts
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) {
        if (e.key === 'v') {
          // Paste URL shortcut handled by URLInput component
        }
      }
      if (e.key === 'Escape') {
        // Close modals
      }
    }
    window.addEventListener('keydown', handleKeyDown)

    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [])

  const targetStorageDir = settings?.downloadDir || settings?.extractDir

  useEffect(() => {
    const api = window.api
    if (!api?.storage?.getInfo) return

    const refreshStorage = async () => {
      try {
        const result = await api.storage.getInfo(targetStorageDir)
        if (result?.success) setStorageInfo(result.data)
      } catch {}
    }

    refreshStorage()
    const storageInterval = setInterval(refreshStorage, 10000)
    return () => clearInterval(storageInterval)
  }, [targetStorageDir, setStorageInfo])

  const CurrentPage = pages[currentPage] || HomePage

  return (
    <div className="flex flex-col h-screen bg-nf-bg overflow-hidden">
      {/* Custom titlebar / top bar */}
      <TopBar />
      
      <div className="flex flex-1 overflow-hidden">
        {/* Persistent sidebar */}
        <Sidebar />

        {/* Main content area */}
        <main className="flex-1 overflow-hidden relative">
          <AnimatePresence mode="wait">
            <motion.div
              key={currentPage}
              initial={{ opacity: 0, x: 12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -12 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className="h-full overflow-hidden"
            >
              <CurrentPage />
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      {/* Toast notifications */}
      <ToastContainer />
    </div>
  )
}
