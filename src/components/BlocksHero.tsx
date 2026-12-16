import React from 'react'
import { motion } from 'framer-motion'
import { ShieldCheck, Zap, Copy, RotateCw, X } from 'lucide-react'

interface BlocksHeroProps {
  url: string
  onUrlChange: (value: string) => void
  onPaste: () => void
  onAnalyze: () => void
  isAnalyzing: boolean
}

export const BlocksHero: React.FC<BlocksHeroProps> = ({
  url,
  onUrlChange,
  onPaste,
  onAnalyze,
  isAnalyzing,
}) => {
  return (
    <div className="relative rounded-3xl bg-[#09090c] border border-white/10 overflow-hidden px-6 pt-10 pb-8 select-none shadow-2xl">
      {/* ── BACKGROUND: SUBTLE PIXEL CLUSTERS & VECTORS ── */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        {/* Ambient Glows */}
        <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-purple-600/10 rounded-full blur-[100px]" />
        <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-orange-600/10 rounded-full blur-[100px]" />

        {/* Subtle Pixel Art Clover / Cross Pattern (matches user screenshot) */}
        <svg
          className="absolute inset-0 w-full h-full opacity-[0.06] pointer-events-none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <pattern id="pixel-cross-pattern" width="120" height="120" patternUnits="userSpaceOnUse">
              {/* Pixel cluster 1 */}
              <rect x="20" y="20" width="12" height="12" rx="3" fill="#ffffff" />
              <rect x="8" y="20" width="12" height="12" rx="3" fill="#ffffff" />
              <rect x="32" y="20" width="12" height="12" rx="3" fill="#ffffff" />
              <rect x="20" y="8" width="12" height="12" rx="3" fill="#ffffff" />
              <rect x="20" y="32" width="12" height="12" rx="3" fill="#ffffff" />

              {/* Pixel cluster 2 */}
              <rect x="80" y="70" width="10" height="10" rx="2" fill="#ffffff" />
              <rect x="70" y="70" width="10" height="10" rx="2" fill="#ffffff" />
              <rect x="90" y="70" width="10" height="10" rx="2" fill="#ffffff" />
              <rect x="80" y="60" width="10" height="10" rx="2" fill="#ffffff" />
              <rect x="80" y="80" width="10" height="10" rx="2" fill="#ffffff" />

              {/* Small accent pixel */}
              <rect x="100" y="25" width="6" height="6" rx="1" fill="#FF5500" />
              <rect x="15" y="90" width="6" height="6" rx="1" fill="#8B5CF6" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#pixel-cross-pattern)" />
        </svg>

        {/* Scattered Background Pixel Blobs */}
        <div className="absolute top-12 left-10 w-20 h-20 opacity-[0.08] pointer-events-none">
          <svg viewBox="0 0 100 100" fill="white">
            <path d="M30 10 h40 v20 h-10 v20 h20 v20 h-20 v10 h-40 v-20 h-10 v-20 h10 z" />
          </svg>
        </div>
        <div className="absolute bottom-16 right-12 w-28 h-28 opacity-[0.07] pointer-events-none">
          <svg viewBox="0 0 100 100" fill="white">
            <path d="M40 0 h20 v40 h40 v20 h-40 v40 h-20 v-40 h-40 v-20 h40 z" />
          </svg>
        </div>
      </div>

      {/* ── FLOATING 3D ISOMETRIC BLOCKS (MATCHING BLOCKS.FUN) ── */}

      {/* Left Block 1: Purple / Orange "+1.47" Cube */}
      <motion.div
        className="hidden md:block absolute left-8 top-12 pointer-events-none z-10"
        animate={{ y: [0, -10, 0], rotate: [-2, 2, -2] }}
        transition={{ duration: 4.5, repeat: Infinity, ease: 'easeInOut' }}
      >
        <svg width="84" height="84" viewBox="0 0 100 100" className="drop-shadow-2xl">
          {/* Top Face (Neon Orange) */}
          <polygon points="50,15 88,35 50,55 12,35" fill="#FF5500" />
          <circle cx="50" cy="35" r="8" fill="none" stroke="#FFFFFF" strokeWidth="3" />

          {/* Left Face (Vivid Purple) */}
          <polygon points="12,35 50,55 50,95 12,75" fill="#8B5CF6" />
          <text x="31" y="68" fill="#FFFFFF" fontSize="13" fontWeight="900" fontFamily="sans-serif" textAnchor="middle" transform="skewY(20)">
            +1.47
          </text>

          {/* Right Face (Deep Violet Shading) */}
          <polygon points="50,55 88,35 88,75 50,95" fill="#5B21B6" />
        </svg>
      </motion.div>

      {/* Left Block 2: Orange Checked "+0.18" Cube */}
      <motion.div
        className="hidden md:block absolute left-20 bottom-16 pointer-events-none z-10"
        animate={{ y: [0, 8, 0], rotate: [2, -2, 2] }}
        transition={{ duration: 3.8, repeat: Infinity, ease: 'easeInOut', delay: 0.8 }}
      >
        <svg width="76" height="76" viewBox="0 0 100 100" className="drop-shadow-xl">
          {/* Top Face (White with orange tick) */}
          <polygon points="50,15 88,35 50,55 12,35" fill="#FFFFFF" />
          <path d="M42 36 L48 42 L60 28" fill="none" stroke="#FF5500" strokeWidth="4" strokeLinecap="round" />

          {/* Left Face (Neon Orange) */}
          <polygon points="12,35 50,55 50,95 12,75" fill="#FF5500" />
          <text x="31" y="68" fill="#FFFFFF" fontSize="12" fontWeight="900" fontFamily="sans-serif" textAnchor="middle" transform="skewY(20)">
            +0.18
          </text>

          {/* Right Face (Darker Orange Shade) */}
          <polygon points="50,55 88,35 88,75 50,95" fill="#C2410C" />
        </svg>
      </motion.div>

      {/* Right Block 1: Purple Wave Chart Cube */}
      <motion.div
        className="hidden md:block absolute right-12 top-10 pointer-events-none z-10"
        animate={{ y: [0, -12, 0], rotate: [2, -1, 2] }}
        transition={{ duration: 5.2, repeat: Infinity, ease: 'easeInOut', delay: 0.3 }}
      >
        <svg width="86" height="86" viewBox="0 0 100 100" className="drop-shadow-2xl">
          {/* Top Face (White with Purple Wave) */}
          <polygon points="50,15 88,35 50,55 12,35" fill="#FFFFFF" />
          <path d="M25 38 Q38 24 50 35 T75 30" fill="none" stroke="#8B5CF6" strokeWidth="3.5" strokeLinecap="round" />

          {/* Left Face (Purple) */}
          <polygon points="12,35 50,55 50,95 12,75" fill="#8B5CF6" />
          <circle cx="31" cy="70" r="5" fill="#FF5500" />

          {/* Right Face (Dark Purple) */}
          <polygon points="50,55 88,35 88,75 50,95" fill="#4C1D95" />
        </svg>
      </motion.div>

      {/* Right Block 2: White Speed Striped Solana/Stream Cube */}
      <motion.div
        className="hidden md:block absolute right-24 bottom-16 pointer-events-none z-10"
        animate={{ y: [0, 9, 0], rotate: [-2, 2, -2] }}
        transition={{ duration: 4.2, repeat: Infinity, ease: 'easeInOut', delay: 1.2 }}
      >
        <svg width="78" height="78" viewBox="0 0 100 100" className="drop-shadow-xl">
          {/* Top Face (Clean White) */}
          <polygon points="50,15 88,35 50,55 12,35" fill="#F8FAFC" />

          {/* Left Face (White with 3 Orange Speed Slashes) */}
          <polygon points="12,35 50,55 50,95 12,75" fill="#FFFFFF" />
          <line x1="22" y1="58" x2="38" y2="52" stroke="#FF5500" strokeWidth="3" strokeLinecap="round" />
          <line x1="22" y1="66" x2="38" y2="60" stroke="#FF5500" strokeWidth="3" strokeLinecap="round" />
          <line x1="22" y1="74" x2="38" y2="68" stroke="#FF5500" strokeWidth="3" strokeLinecap="round" />

          {/* Right Face (Light Slate Shading) */}
          <polygon points="50,55 88,35 88,75 50,95" fill="#CBD5E1" />
        </svg>
      </motion.div>

      {/* ── CENTER HERO CONTENT ── */}
      <div className="relative z-10 flex flex-col items-center text-center space-y-4 max-w-2xl mx-auto">
        {/* Top Monospace Tag with Orange Square Indicator */}
        <div className="inline-flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-sm bg-orange-500 shadow-sm shadow-orange-500/50" />
          <span className="text-[11px] font-mono font-bold tracking-[0.25em] text-zinc-300 uppercase">
            STREAM AND PLAY
          </span>
        </div>

        {/* Massive Headline (Directly matching reference typography) */}
        <h1 className="text-5xl sm:text-7xl font-display font-black text-white tracking-tighter uppercase leading-[0.92] text-center drop-shadow-2xl">
          GRIND YOUR<br />DOWNLOADS
        </h1>

        {/* Subtitle */}
        <p className="text-xs sm:text-sm text-zinc-400 max-w-xl mx-auto text-center leading-relaxed font-sans">
          Decompress PC game archives in real-time straight to your drive. Zero duplicate archive storage, instant library cataloging, and verified CRC-32 integrity.
        </p>

        {/* ── MAIN URL PASTING BOX (Replaces the two action buttons) ── */}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            onAnalyze()
          }}
          className="w-full max-w-xl pt-2 flex items-center gap-2 relative z-20"
        >
          <div className="relative flex-1">
            <input
              type="text"
              value={url}
              onChange={(e) => onUrlChange(e.target.value)}
              placeholder="Paste game link (AnkerGames, direct ZIP, RAR)..."
              className="w-full bg-[#111116]/90 border border-white/15 focus:border-orange-500 rounded-xl px-4 py-3.5 text-xs text-white placeholder-zinc-500 outline-none transition-all shadow-inner font-mono input-glow"
            />
            {url && (
              <button
                type="button"
                onClick={() => onUrlChange('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-zinc-500 hover:text-white"
              >
                <X size={14} />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onPaste}
            className="px-4 py-3.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 hover:border-white/20 text-xs font-display font-bold text-white transition-all flex items-center gap-1.5 whitespace-nowrap cursor-pointer active:scale-95"
          >
            <Copy size={14} />
            PASTE
          </button>

          <button
            type="submit"
            disabled={isAnalyzing || !url.trim()}
            className="px-6 py-3.5 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 disabled:opacity-50 text-white font-display font-black text-xs tracking-wider uppercase transition-all shadow-lg shadow-orange-500/30 flex items-center gap-2 whitespace-nowrap cursor-pointer active:scale-95"
          >
            {isAnalyzing ? (
              <>
                <RotateCw size={14} className="animate-spin" />
                ANALYZING…
              </>
            ) : (
              <>
                <Zap size={14} className="fill-current" />
                ANALYZE STREAM
              </>
            )}
          </button>
        </form>

        {/* Trust & Footprint Security Badge */}
        <div className="flex items-center justify-center gap-1.5 text-[11px] font-mono text-zinc-500 pt-1">
          <ShieldCheck size={14} className="text-emerald-400" />
          <span>All extractions verified with 1x disk footprint & CRC32 stream safety</span>
        </div>

        {/* Partner & Engine Marquee Bar (Monochromatic matching screenshot) */}
        <div className="pt-6 border-t border-white/5 w-full flex items-center justify-center gap-6 sm:gap-10 text-[11px] font-display font-black uppercase tracking-widest text-zinc-600 flex-wrap">
          <span className="hover:text-zinc-400 transition-colors">ZIP64 STREAM</span>
          <span className="hover:text-zinc-400 transition-colors">STEAM ENGINE</span>
          <span className="hover:text-zinc-400 transition-colors">DIRECT-X 12</span>
          <span className="hover:text-zinc-400 transition-colors">VULKAN</span>
          <span className="hover:text-zinc-400 transition-colors">UNREAL</span>
          <span className="hover:text-zinc-400 transition-colors text-orange-400/80">HOWLONGTOBEAT</span>
        </div>
      </div>
    </div>
  )
}

export default BlocksHero
