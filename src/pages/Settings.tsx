import React, { useState, useEffect } from 'react'
import { motion } from 'framer-motion'
import {
  Settings as SettingsIcon,
  Palette,
  Download,
  Archive,
  HardDrive,
  Key,
  ShieldCheck,
  Bell,
  Info,
  FolderOpen,
  CheckCircle2,
  RotateCcw,
  Sparkles,
  Globe,
} from 'lucide-react'
import { useStore, AppSettings } from '../store'
import { ZipArcadeLogo } from '../components/ZipArcadeLogo'

type SettingsTab =
  | 'appearance'
  | 'downloads'
  | 'extraction'
  | 'storage'
  | 'metadata'
  | 'security'
  | 'notifications'
  | 'about'

export const SettingsPage: React.FC = () => {
  const {
    settings,
    setSettings,
    updateSetting,
    addToast,
  } = useStore()

  const [activeTab, setActiveTab] = useState<SettingsTab>('appearance')
  const [saveIndicator, setSaveIndicator] = useState(false)
  const [appVersion, setAppVersion] = useState('2.3.1')

  useEffect(() => {
    window.api?.app?.getVersion?.().then((v: string) => {
      if (v) setAppVersion(v)
    }).catch(() => {})
  }, [])

  // Local copy to edit
  const currentSettings = settings || {
    downloadDir: '',
    extractDir: '',
    maxConcurrent: 2,
    bandwidthLimit: 0,
    defaultWorkers: 8,
    keepArchive: false,
    autoExtract: true,
    resumeOnStartup: true,
    autoResumeInterrupted: false,
    autoResumeDelaySeconds: 15,
    autoCaptureEnabled: true,
    notificationsEnabled: true,
    soundEnabled: false,
    theme: 'dark',
    accentColor: '#4F8EF7',
    animationLevel: 'full',
    artworkQuality: 'high',
    lowSpaceWarningGB: 5,
    hashVerification: false,
    rawgApiKey: '',
    cacheDir: '',
    tempDir: '',
  }

  const handleUpdate = async <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    updateSetting(key, value)
    try {
      await window.api?.settings?.set(key, value)
      setSaveIndicator(true)
      setTimeout(() => setSaveIndicator(false), 1500)
    } catch {}
  }

  const handleBrowseDownloadDir = async () => {
    try {
      const folder = await window.api?.dialog?.openDirectory(currentSettings.downloadDir || currentSettings.extractDir)
      if (folder) {
        handleUpdate('downloadDir', folder)
        handleUpdate('extractDir', folder)
      }
    } catch {}
  }

  const handleBrowseExtractDir = async () => {
    try {
      const folder = await window.api?.dialog?.openDirectory(currentSettings.extractDir || currentSettings.downloadDir)
      if (folder) {
        handleUpdate('downloadDir', folder)
        handleUpdate('extractDir', folder)
      }
    } catch {}
  }

  const handleClearCache = async () => {
    try {
      const res = await window.api?.storage?.cleanCache()
      if (res?.success) {
        addToast({ type: 'success', title: 'Cache cleared successfully' })
      }
    } catch {}
  }

  const handleResetSettings = async () => {
    if (confirm('Reset all settings to default configuration?')) {
      try {
        const res = await window.api?.settings?.reset()
        if (res?.success && res.data) {
          setSettings(res.data)
          addToast({ type: 'info', title: 'Settings reset to defaults' })
        }
      } catch {}
    }
  }

  const tabs = [
    { id: 'appearance', label: 'Appearance', icon: Palette },
    { id: 'downloads', label: 'Downloads', icon: Download },
    { id: 'extraction', label: 'Extraction Engine', icon: Archive },
    { id: 'storage', label: 'Storage', icon: HardDrive },
    { id: 'metadata', label: 'Game Metadata', icon: Key },
    { id: 'security', label: 'Security & Integrity', icon: ShieldCheck },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'about', label: 'About & Diagnostics', icon: Info },
  ] as const

  return (
    <div className="flex h-full bg-[#0a0a0c] text-white overflow-hidden select-none">
      {/* Settings Navigation Sidebar */}
      <div className="w-60 bg-[#0d0d12] border-r border-white/10 p-4 flex flex-col gap-1.5 shrink-0">
        <div className="px-3 py-2 mb-2">
          <div className="text-[10px] font-mono text-orange-400 mb-1">// CONFIG PROTOCOL 03</div>
          <h2 className="text-lg font-display font-black text-white tracking-wider uppercase">
            SETTINGS
          </h2>
        </div>

        {tabs.map(t => {
          const Icon = t.icon
          const isActive = activeTab === t.id
          return (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              className={`flex items-center gap-2.5 px-3 py-2.5 text-xs font-mono font-bold tracking-wider uppercase transition-all text-left ${
                isActive
                  ? 'bg-orange-500 text-black card-notch-sm font-extrabold shadow-md shadow-orange-500/20'
                  : 'text-zinc-400 hover:text-white hover:bg-white/5 rounded'
              }`}
            >
              <Icon size={14} className={isActive ? 'text-black' : 'text-zinc-400'} />
              {t.label}
            </button>
          )
        })}

        {/* Saved status */}
        <div className="mt-auto pt-4 px-3 text-[10px] text-zinc-500 font-mono flex items-center gap-1.5 border-t border-white/5">
          {saveIndicator ? (
            <>
              <CheckCircle2 size={13} className="text-emerald-400" />
              <span className="text-emerald-400 font-bold uppercase">CHANGES SAVED</span>
            </>
          ) : (
            <span className="uppercase tracking-widest text-[9px] text-zinc-600">// AUTO-PERSIST ACTIVE</span>
          )}
        </div>
      </div>

      {/* Main Settings Panel */}
      <div className="flex-1 overflow-y-auto px-8 py-6">
        {/* Tab: Appearance */}
        {activeTab === 'appearance' && (
          <div className="flex flex-col gap-6 max-w-2xl">
            <div>
              <h3 className="text-base font-bold text-white mb-1">Appearance & Visual Effects</h3>
              <p className="text-xs text-nf-text-dim">
                Customize the visual style, accent hues, and animation performance.
              </p>
            </div>

            <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-5 flex flex-col gap-5">
              <div>
                <label className="block text-xs font-semibold text-white mb-2">Accent Color</label>
                <div className="flex items-center gap-3">
                  {[
                    { color: '#4F8EF7', label: 'Electric Blue' },
                    { color: '#06B6D4', label: 'Cyan' },
                    { color: '#8B5CF6', label: 'Violet' },
                    { color: '#22C55E', label: 'Emerald' },
                    { color: '#F59E0B', label: 'Amber' },
                    { color: '#EF4444', label: 'Crimson' },
                  ].map(c => (
                    <button
                      key={c.color}
                      onClick={() => handleUpdate('accentColor', c.color)}
                      style={{ backgroundColor: c.color }}
                      className={`w-7 h-7 rounded-full border-2 transition-all ${
                        currentSettings.accentColor === c.color
                          ? 'border-white scale-110 shadow-lg'
                          : 'border-transparent opacity-70 hover:opacity-100'
                      }`}
                      title={c.label}
                    />
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-white mb-2">Animation Intensity</label>
                <div className="grid grid-cols-3 gap-2.5">
                  {(['full', 'reduced', 'none'] as const).map(lvl => (
                    <button
                      key={lvl}
                      onClick={() => handleUpdate('animationLevel', lvl)}
                      className={`px-3 py-2 rounded-xl text-xs font-semibold capitalize border transition-all ${
                        currentSettings.animationLevel === lvl
                          ? 'bg-nf-accent text-white border-nf-accent'
                          : 'bg-nf-panel border-nf-border/80 text-nf-text-dim hover:text-white'
                      }`}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
                <span className="text-[10px] text-nf-muted block mt-1.5">
                  Choose Reduced or None on lower-spec hardware to conserve GPU and CPU overhead.
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Tab: Downloads */}
        {activeTab === 'downloads' && (
          <div className="flex flex-col gap-6 max-w-2xl">
            <div>
              <h3 className="text-base font-bold text-white mb-1">Download Management</h3>
              <p className="text-xs text-nf-text-dim">
                Configure concurrency limits, default destinations, and network behavior.
              </p>
            </div>

            <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-5 flex flex-col gap-5">
              <div>
                <label className="block text-xs font-semibold text-white mb-1.5">
                  Game Installation & Download Location
                </label>
                <p className="text-[11px] text-nf-muted mb-2">
                  Single primary location for streaming downloads and decompressing games. Zip Arcade downloads and extracts directly into this folder with zero duplicate archives.
                </p>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={currentSettings.downloadDir || currentSettings.extractDir}
                    onChange={(e) => {
                      handleUpdate('downloadDir', e.target.value)
                      handleUpdate('extractDir', e.target.value)
                    }}
                    className="flex-1 bg-nf-panel border border-nf-border/80 rounded-xl px-3.5 py-2 text-xs font-mono text-white input-glow"
                  />
                  <button
                    onClick={handleBrowseDownloadDir}
                    className="px-3.5 py-2 bg-nf-panel border border-nf-border/80 hover:bg-nf-border text-xs text-nf-text font-medium rounded-xl transition-colors"
                  >
                    Browse…
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-white mb-1.5">
                    Max Concurrent Downloads
                  </label>
                  <select
                    value={currentSettings.maxConcurrent}
                    onChange={(e) => handleUpdate('maxConcurrent', parseInt(e.target.value, 10))}
                    className="w-full bg-nf-panel border border-nf-border/80 rounded-xl px-3 py-2 text-xs text-white outline-none cursor-pointer"
                  >
                    {[1, 2, 3, 4, 5].map(n => (
                      <option key={n} value={n}>
                        {n} {n === 1 ? 'download' : 'simultaneous downloads'}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-white mb-1.5 flex items-center justify-between">
                    <span>Default Stream Workers</span>
                    <span className="text-orange-400 font-mono text-[10px]">SPEED BOOST</span>
                  </label>
                  <select
                    value={currentSettings.defaultWorkers}
                    onChange={(e) => handleUpdate('defaultWorkers', parseInt(e.target.value, 10))}
                    className="w-full bg-[#16161f] border border-white/10 rounded-xl px-3 py-2 text-xs font-mono text-white outline-none cursor-pointer"
                  >
                    {[
                      { n: 4, label: '4 workers (Conservative)' },
                      { n: 8, label: '8 workers (Balanced)' },
                      { n: 16, label: '16 workers (Turbo — Recommended)' },
                      { n: 24, label: '24 workers (High-Speed Broadband)' },
                      { n: 32, label: '32 workers (Extreme / Gigafast)' },
                    ].map(opt => (
                      <option key={opt.n} value={opt.n}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-nf-border/40">
                <div>
                  <span className="text-xs font-semibold text-white block">
                    Resume Interrupted Downloads on Startup
                  </span>
                  <span className="text-[10px] text-nf-muted">
                    Automatically recover in-progress downloads after unexpected system shutdown.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={currentSettings.resumeOnStartup}
                  onChange={(e) => handleUpdate('resumeOnStartup', e.target.checked)}
                  className="w-4 h-4 rounded bg-nf-panel border-nf-border text-nf-accent cursor-pointer"
                />
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-nf-border/40 gap-4">
                <div>
                  <span className="text-xs font-semibold text-white block flex items-center gap-2">
                    Force Auto-Resume Interrupted Downloads
                    <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 uppercase">
                      Network Recovery
                    </span>
                  </span>
                  <span className="text-[10px] text-nf-muted">
                    When toggled on, downloads interrupted by internet dropouts automatically wait and resume until finished.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(currentSettings.autoResumeInterrupted)}
                  onChange={(e) => handleUpdate('autoResumeInterrupted', e.target.checked)}
                  className="w-4 h-4 rounded bg-nf-panel border-nf-border text-nf-accent cursor-pointer shrink-0"
                />
              </div>

              {currentSettings.autoResumeInterrupted && (
                <div className="flex items-center justify-between pt-2 border-t border-nf-border/30 gap-4">
                  <div>
                    <span className="text-xs font-semibold text-white block">
                      Auto-Resume Retry Cooldown
                    </span>
                    <span className="text-[10px] text-nf-muted">
                      How long Zip Arcade waits after a drop before rechecking connectivity and resuming.
                    </span>
                  </div>
                  <select
                    value={currentSettings.autoResumeDelaySeconds || 15}
                    onChange={(e) => handleUpdate('autoResumeDelaySeconds', parseInt(e.target.value, 10))}
                    className="bg-nf-panel border border-nf-border/80 rounded-xl px-3 py-1.5 text-xs font-mono text-white outline-none cursor-pointer shrink-0"
                  >
                    <option value={10}>10 seconds (Fast)</option>
                    <option value={15}>15 seconds (Recommended)</option>
                    <option value={30}>30 seconds (Moderate)</option>
                    <option value={60}>60 seconds (Conservative)</option>
                  </select>
                </div>
              )}
            </div>

            {/* Browser Extension Companion Card */}
            <div className="bg-gradient-to-br from-nf-surface/80 to-[#120f24] border border-orange-500/30 rounded-2xl p-5 flex flex-col gap-4 shadow-xl">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-orange-500/10 border border-orange-500/30 flex items-center justify-center text-orange-400">
                    <Globe size={20} />
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-white flex items-center gap-2">
                      Browser Download Interceptor
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 text-[10px] font-mono font-bold">
                        BRIDGE ACTIVE
                      </span>
                    </h4>
                    <p className="text-[11px] text-nf-muted">
                      Automatically catches downloads from Chrome, Edge, Brave, and Opera without copying or pasting.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={async () => {
                    const res = await window.api?.bridge?.openFolder()
                    if (!res?.success) {
                      addToast({ type: 'info', title: 'Extension Folder', message: 'Opening browser extension folder...' })
                    }
                  }}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 hover:opacity-90 text-white font-display font-bold text-xs flex items-center gap-2 transition-all cursor-pointer shadow-lg shadow-orange-500/20"
                >
                  <FolderOpen size={14} />
                  Install Browser Extension
                </button>
              </div>

              <div className="bg-black/40 rounded-xl p-3 border border-white/5 text-[11px] text-zinc-300 space-y-1.5">
                <span className="font-bold text-orange-400 uppercase tracking-wider block text-[10px]">
                  1-Minute Quick Setup for Chrome, Edge & Brave:
                </span>
                <ol className="list-decimal list-inside space-y-1 text-zinc-400">
                  <li>Click <strong>Install Browser Extension</strong> above to reveal the extension files.</li>
                  <li>In your browser, go to <code className="text-white bg-white/10 px-1 py-0.5 rounded">chrome://extensions</code> or <code className="text-white bg-white/10 px-1 py-0.5 rounded">edge://extensions</code> and turn on <strong>Developer mode</strong>.</li>
                  <li>Click <strong>Load unpacked</strong> and select the opened <code className="text-orange-300">browser-extension</code> folder.</li>
                </ol>
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-white/10 gap-4">
                <div>
                  <span className="text-xs font-semibold text-white block">
                    Auto Capture Download Links (Extension &amp; Clipboard)
                  </span>
                  <span className="text-[10px] text-nf-muted">
                    Synchronized with the Chrome extension toggle. Turn off to disable automatic clipboard and browser link interception while keeping manual URL paste available.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={currentSettings.autoCaptureEnabled !== false}
                  onChange={(e) => handleUpdate('autoCaptureEnabled', e.target.checked)}
                  className="w-4 h-4 rounded bg-nf-panel border-nf-border text-nf-accent cursor-pointer shrink-0"
                />
              </div>
            </div>
          </div>
        )}

        {/* Tab: Extraction Engine */}
        {activeTab === 'extraction' && (
          <div className="flex flex-col gap-6 max-w-2xl">
            <div>
              <h3 className="text-base font-bold text-white mb-1">Streaming Extraction Engine</h3>
              <p className="text-xs text-nf-text-dim">
                Built-in native streaming extraction unpacks ZIP, ZIP64, and RAR downloads directly with zero redundant duplicate archive copies.
              </p>
            </div>

            {/* Engine Status Banner */}
            <div className="p-4 rounded-2xl border flex items-center justify-between gap-4 bg-emerald-950/20 border-emerald-500/30">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 bg-emerald-500/10 text-emerald-400">
                  <CheckCircle2 size={20} />
                </div>
                <div>
                  <span className="text-xs font-bold text-white block">
                    Built-in ZIP/ZIP64 & RAR Extraction Ready
                  </span>
                  <span className="text-[11px] font-mono text-nf-text-dim block">
                    Self-contained streaming extraction active (no external CLI required)
                  </span>
                </div>
              </div>
            </div>

            <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-5 flex flex-col gap-5">
              <div>
                <label className="block text-xs font-semibold text-white mb-1.5">
                  Game Installation & Extraction Location
                </label>
                <p className="text-[11px] text-nf-muted mb-2">
                  Synchronized with your download location for seamless 1-step installation. All game files decompress directly into this single folder.
                </p>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={currentSettings.extractDir || currentSettings.downloadDir}
                    onChange={(e) => {
                      handleUpdate('extractDir', e.target.value)
                      handleUpdate('downloadDir', e.target.value)
                    }}
                    className="flex-1 bg-nf-panel border border-nf-border/80 rounded-xl px-3.5 py-2 text-xs font-mono text-white input-glow"
                  />
                  <button
                    onClick={handleBrowseExtractDir}
                    className="px-3.5 py-2 bg-nf-panel border border-nf-border/80 hover:bg-nf-border text-xs text-nf-text font-medium rounded-xl transition-colors"
                  >
                    Browse…
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-nf-border/40">
                <div>
                  <span className="text-xs font-semibold text-white block">
                    Delete Archive After Extraction
                  </span>
                  <span className="text-[10px] text-nf-muted">
                    When using direct HTTP download, remove temporary .zip/.rar files once extraction succeeds.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={currentSettings.keepArchive === false}
                  onChange={(e) => handleUpdate('keepArchive', !e.target.checked)}
                  className="w-4 h-4 rounded bg-nf-panel border-nf-border text-nf-accent cursor-pointer"
                />
              </div>
            </div>
          </div>
        )}

        {/* Tab: Storage */}
        {activeTab === 'storage' && (
          <div className="flex flex-col gap-6 max-w-2xl">
            <div>
              <h3 className="text-base font-bold text-white mb-1">Storage & Cleanup</h3>
              <p className="text-xs text-nf-text-dim">
                Manage temporary cache files, disk space reserve thresholds, and cleaning routines.
              </p>
            </div>

            <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-5 flex flex-col gap-5">
              <div>
                <label className="block text-xs font-semibold text-white mb-1.5">
                  Low Space Warning Threshold (GB)
                </label>
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={currentSettings.lowSpaceWarningGB}
                  onChange={(e) => handleUpdate('lowSpaceWarningGB', parseInt(e.target.value, 10))}
                  className="w-32 bg-nf-panel border border-nf-border/80 rounded-xl px-3 py-2 text-xs font-mono text-white input-glow"
                />
                <span className="text-[10px] text-nf-muted block mt-1">
                  Warn if remaining free space drops below this amount prior to starting an extraction.
                </span>
              </div>

              <div className="flex items-center justify-between pt-4 border-t border-nf-border/40">
                <div>
                  <span className="text-xs font-semibold text-white block">Application Cache</span>
                  <span className="text-[10px] text-nf-muted">
                    Safely clear cached cover artwork, temporary manifests, and partial inspection headers.
                  </span>
                </div>
                <button
                  onClick={handleClearCache}
                  className="px-3.5 py-2 rounded-xl bg-nf-panel border border-nf-border hover:bg-nf-border text-xs text-nf-text font-semibold transition-colors"
                >
                  Clear Cache
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Tab: Metadata */}
        {activeTab === 'metadata' && (
          <div className="flex flex-col gap-6 max-w-2xl">
            <div>
              <h3 className="text-base font-bold text-white mb-1">Game Recognition & Artwork Providers</h3>
              <p className="text-xs text-nf-text-dim">
                Configure commercial game databases for posters, backdrops, and playtime completion stats.
              </p>
            </div>

            <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-5 flex flex-col gap-5">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-white">RAWG Video Games Database API Key</label>
                  <a
                    href="https://rawg.io/apidocs"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[10px] text-nf-accent hover:underline flex items-center gap-1"
                  >
                    Get Free Key
                  </a>
                </div>
                <input
                  type="password"
                  value={currentSettings.rawgApiKey || ''}
                  onChange={(e) => handleUpdate('rawgApiKey', e.target.value)}
                  placeholder="Paste your 32-character RAWG API key"
                  className="w-full bg-nf-panel border border-nf-border/80 rounded-xl px-3.5 py-2 text-xs font-mono text-white input-glow"
                />
                <span className="text-[10px] text-nf-muted block mt-1.5">
                  Enables HD posters, backdrop artwork, and gameplay completion estimations.
                </span>
              </div>

              <div className="pt-3 border-t border-nf-border/40">
                <span className="text-xs font-semibold text-white block mb-1">
                  Steam Store Provider (Built-in Fallback)
                </span>
                <span className="text-xs text-nf-text-dim block leading-relaxed">
                  Zip Arcade queries public Steam Store headers without needing authentication whenever a RAWG key is not provided.
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Tab: Security */}
        {activeTab === 'security' && (
          <div className="flex flex-col gap-6 max-w-2xl">
            <div>
              <h3 className="text-base font-bold text-white mb-1">Security & File Integrity</h3>
              <p className="text-xs text-nf-text-dim">
                All downloaded game archives are treated as untrusted files.
              </p>
            </div>

            <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-5 flex flex-col gap-5">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-xs font-semibold text-white block">
                    Automatic SHA-256 Checksum Computation
                  </span>
                  <span className="text-[10px] text-nf-muted">
                    Calculate full SHA-256 hash automatically when a download completes.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={currentSettings.hashVerification}
                  onChange={(e) => handleUpdate('hashVerification', e.target.checked)}
                  className="w-4 h-4 rounded bg-nf-panel border-nf-border text-nf-accent cursor-pointer"
                />
              </div>

              <div className="p-4 rounded-xl bg-nf-panel border border-nf-border/60 text-xs text-nf-text-dim leading-relaxed">
                <div className="flex items-center gap-2 text-amber-400 font-bold mb-1.5">
                  <ShieldCheck size={16} /> Security Architecture Notice
                </div>
                Zip Arcade enforces strict path sanitization, symlink blocking, and CRC32 checks to prevent archive path-traversal attacks.
                Files are never automatically executed upon download completion.
              </div>
            </div>
          </div>
        )}

        {/* Tab: Notifications */}
        {activeTab === 'notifications' && (
          <div className="flex flex-col gap-6 max-w-2xl">
            <div>
              <h3 className="text-base font-bold text-white mb-1">Notifications & Alerts</h3>
              <p className="text-xs text-nf-text-dim">
                Configure native Windows 10/11 system notifications.
              </p>
            </div>

            <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-5 flex flex-col gap-5">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-xs font-semibold text-white block">
                    Windows Native Notifications
                  </span>
                  <span className="text-[10px] text-nf-muted">
                    Display toast notifications when downloads complete or require attention.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={currentSettings.notificationsEnabled}
                  onChange={(e) => handleUpdate('notificationsEnabled', e.target.checked)}
                  className="w-4 h-4 rounded bg-nf-panel border-nf-border text-nf-accent cursor-pointer"
                />
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-nf-border/40">
                <div>
                  <span className="text-xs font-semibold text-white block">Audio Sound Chime</span>
                  <span className="text-[10px] text-nf-muted">
                    Play a discreet audio tone on completed extraction.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={currentSettings.soundEnabled}
                  onChange={(e) => handleUpdate('soundEnabled', e.target.checked)}
                  className="w-4 h-4 rounded bg-nf-panel border-nf-border text-nf-accent cursor-pointer"
                />
              </div>
            </div>
          </div>
        )}

        {/* Tab: About */}
        {activeTab === 'about' && (
          <div className="flex flex-col gap-6 max-w-2xl">
            <div>
              <h3 className="text-base font-bold text-white mb-1">About Zip Arcade</h3>
              <p className="text-xs text-nf-text-dim">
                Engine diagnostics, version information, and configuration resets.
              </p>
            </div>

            <div className="bg-nf-surface/50 border border-nf-border/60 rounded-2xl p-5 flex flex-col gap-4">
              <div className="flex items-center gap-3.5 pb-4 border-b border-nf-border/40">
                <ZipArcadeLogo size={44} />
                <div>
                  <h4 className="text-base font-bold text-white">Zip Arcade Download Manager</h4>
                  <p className="text-xs text-nf-text-dim font-mono">v{appVersion} (Windows 10/11 64-bit)</p>
                </div>
              </div>

              <div className="text-xs text-nf-text-dim space-y-1.5 font-mono">
                <div>Backend Engine: Electron 31 + Node.js 20</div>
                <div>Storage: Embedded SQLite with WAL mode</div>
                <div>Archive Streamer: Built-in independent ZIP/ZIP64 + RAR streaming extractor</div>
              </div>

              <div className="pt-4 border-t border-nf-border/40 flex items-center justify-between">
                <span className="text-xs font-semibold text-rose-400">Reset Application</span>
                <button
                  onClick={handleResetSettings}
                  className="px-3.5 py-1.5 rounded-xl bg-rose-500/10 border border-rose-500/30 hover:bg-rose-500/20 text-rose-400 text-xs font-semibold transition-colors flex items-center gap-1.5"
                >
                  <RotateCcw size={13} /> Reset All Settings
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default SettingsPage
