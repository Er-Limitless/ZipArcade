import React, { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Download,
  Gamepad2,
  Settings,
  Zap,
} from 'lucide-react'
import { useStore } from '../store'
import { ZipArcadeLogo } from './ZipArcadeLogo'

interface NavItem {
  key: string
  label: string
  tag: string
  icon: React.ReactNode
}

const NAV_ITEMS: NavItem[] = [
  { key: 'downloads', label: 'DOWNLOADS', tag: '01', icon: <Download size={20} /> },
  { key: 'library',   label: 'MY GAMES',  tag: '02', icon: <Gamepad2  size={20} /> },
  { key: 'settings',  label: 'SETTINGS',  tag: '03', icon: <Settings  size={20} /> },
]

export const Sidebar: React.FC = () => {
  const currentPage = useStore(s => s.currentPage)
  const setCurrentPage = useStore(s => s.setCurrentPage)
  const downloads = useStore(s => s.downloads)
  const [appVersion, setAppVersion] = useState('2.3.1')

  useEffect(() => {
    window.api?.app?.getVersion?.().then((v: string) => {
      if (v) setAppVersion(v)
    }).catch(() => {})
  }, [])

  const activeCount = downloads.filter(d => ['Downloading', 'Starting', 'Extracting'].includes(d.status)).length

  // Map legacy sub-pages to the 3 main tabs
  const activeTab = (currentPage === 'home' || currentPage === 'queue' || currentPage === 'history')
    ? 'downloads'
    : (currentPage === 'game-detail' ? 'library' : currentPage)

  return (
    <aside
      className="
        flex flex-col
        bg-nf-bg border-r border-nf-border
        w-[80px] min-h-full shrink-0
        py-3.5 gap-2 select-none
      "
    >
      {/* ── TOP LOGO BRAND ── */}
      <div className="flex flex-col items-center justify-center pb-3 border-b border-nf-border/60">
        <button
          type="button"
          onClick={() => setCurrentPage('downloads')}
          title="Zip Arcade Gaming Engine"
          className="transition-transform duration-200 hover:scale-110 active:scale-95 cursor-pointer"
        >
          <ZipArcadeLogo size={36} />
        </button>
        <span className="text-[9px] font-display font-black uppercase tracking-widest text-orange-400 mt-1.5">
          V{appVersion}
        </span>
      </div>

      {/* ── 3 FOCUSED NAV TABS ── */}
      <nav className="flex-1 flex flex-col gap-2 px-2 pt-1">
        {NAV_ITEMS.map(item => {
          const isActive = activeTab === item.key
          return (
            <motion.button
              key={item.key}
              onClick={() => setCurrentPage(item.key)}
              className={`
                relative flex flex-col items-center justify-center
                w-full rounded-xl py-3 gap-1.5 cursor-pointer
                transition-all duration-150 outline-none
                ${isActive
                  ? 'bg-nf-accent/15 border border-nf-accent/40 text-nf-accent shadow-accent'
                  : 'border border-transparent text-nf-text-dim hover:text-white hover:bg-nf-surface/80 hover:border-nf-border'
                }
              `}
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.97 }}
              title={item.label}
            >
              {/* Icon with active badge */}
              <div className="relative">
                <span className={isActive ? 'text-nf-accent' : 'text-nf-text-dim'}>
                  {item.icon}
                </span>
                {item.key === 'downloads' && activeCount > 0 && (
                  <span className="absolute -top-1.5 -right-2 w-4 h-4 rounded-full bg-nf-accent text-[9px] font-black text-white flex items-center justify-center animate-pulse">
                    {activeCount}
                  </span>
                )}
              </div>

              {/* Label */}
              <span
                className={`
                  text-[9px] font-display font-bold tracking-tight leading-none uppercase
                  ${isActive ? 'text-white' : 'text-nf-text-dim'}
                `}
              >
                {item.label}
              </span>

              {/* Micro tag */}
              <span className={`text-[8px] font-mono leading-none ${isActive ? 'text-nf-accent' : 'text-nf-muted'}`}>
                //{item.tag}
              </span>
            </motion.button>
          )
        })}
      </nav>

      {/* ── BOTTOM ENGINE STATUS PILL ── */}
      <div className="flex flex-col items-center justify-center px-1.5 pt-2 border-t border-nf-border/60">
        <div
          className="w-full py-1.5 px-1 rounded-lg text-center flex flex-col items-center gap-0.5 border bg-emerald-500/10 border-emerald-500/30 text-emerald-400"
          title="Built-in Streaming Extraction Engine Online"
        >
          <div className="flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            <span className="text-[8px] font-display font-bold uppercase tracking-wider">
              1X STREAM
            </span>
          </div>
          <span className="text-[7px] font-mono text-nf-muted">ENGINE READY</span>
        </div>
      </div>
    </aside>
  )
}

export default Sidebar
