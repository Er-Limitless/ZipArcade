import React, { useEffect, useRef, useCallback, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useStore, DownloadJob } from '../store'
import { formatBytes, formatDate, statusColor, statusBg, extractDomain, extractGameName, cleanFilenameToGameTitle } from '../utils/format'

// ---------------------------------------------------------------------------
// Particle canvas
// ---------------------------------------------------------------------------
interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  r: number
  alpha: number
}

const ParticleCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const animRef = useRef<number>(0)
  const particles = useRef<Particle[]>([])

  const initParticles = useCallback((w: number, h: number) => {
    particles.current = Array.from({ length: 60 }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.3,
      vy: (Math.random() - 0.5) * 0.3,
      r: Math.random() * 1.8 + 0.4,
      alpha: Math.random() * 0.5 + 0.1,
    }))
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const resize = () => {
      canvas.width = canvas.offsetWidth
      canvas.height = canvas.offsetHeight
      initParticles(canvas.width, canvas.height)
    }
    resize()

    const ro = new ResizeObserver(resize)
    ro.observe(canvas)

    const draw = () => {
      const { width: w, height: h } = canvas
      ctx.clearRect(0, 0, w, h)

      for (const p of particles.current) {
        p.x += p.vx
        p.y += p.vy
        if (p.x < 0) p.x = w
        if (p.x > w) p.x = 0
        if (p.y < 0) p.y = h
        if (p.y > h) p.y = 0

        ctx.beginPath()
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
        ctx.fillStyle = `rgba(79, 142, 247, ${p.alpha})`
        ctx.fill()
      }

      animRef.current = requestAnimationFrame(draw)
    }
    draw()

    return () => {
      cancelAnimationFrame(animRef.current)
      ro.disconnect()
    }
  }, [initParticles])

  return (
    <canvas
      ref={canvasRef}
      className="particle-canvas"
      style={{ width: '100%', height: '100%' }}
    />
  )
}

// ---------------------------------------------------------------------------
// URL Input & Stream-Extraction Setup Card
// ---------------------------------------------------------------------------
interface AnalysisData {
  url: string
  directUrl: string
  title: string
  coverUrl?: string
  backgroundUrl?: string
  domain: string
  payloadBytes: number | null
  downloadBytes: number | null
  filesCount: number | null
  estimateSource: string
  estimateNote: string
  requiresBrowser?: boolean
  message?: string
}

const URLInput: React.FC = () => {
  const { pendingUrl, setPendingUrl, setCurrentPage, addToast, settings, storageInfo } = useStore()
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [analysis, setAnalysis] = useState<AnalysisData | null>(null)
  const [title, setTitle] = useState('')
  const [destination, setDestination] = useState('')
  const [workers, setWorkers] = useState<number>(8)
  const [isStarting, setIsStarting] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText()
      const trimmed = text.trim()
      setPendingUrl(trimmed)
      inputRef.current?.focus()
      if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        runAnalysis(trimmed)
      }
    } catch {
      inputRef.current?.focus()
    }
  }

  const runAnalysis = async (urlToAnalyze?: string) => {
    const rawUrl = (urlToAnalyze || pendingUrl).trim()
    if (!rawUrl) return
    if (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://')) {
      addToast({ type: 'error', title: 'Invalid URL', message: 'Please enter a valid http(s) URL' })
      return
    }

    setIsAnalyzing(true)
    setAnalysis(null)

    try {
      // 1. Run domain adapter, metadata recognition, and archive inspection concurrently
      const [adapterRes, metaRes, inspRes] = await Promise.all([
        window.api?.adapters?.resolve(rawUrl).catch(() => null),
        window.api?.metadata?.recognize(rawUrl).catch(() => null),
        window.api?.downloads?.inspect(rawUrl).catch(() => null)
      ])

      const finalDirectUrl = adapterRes?.data?.directDownloadUrl || rawUrl
      const inspectData = inspRes?.success ? inspRes.data : null

      if (adapterRes?.data?.isSupported === false || inspectData?.source === 'unsupported') {
        addToast({
          type: 'error',
          title: 'Unsupported Format',
          message: adapterRes?.data?.message || inspectData?.note || 'Unsupported archive format.'
        })
        return
      }

      // If preflight inspection succeeded with downloadBytes, it is definitely a valid direct stream
      const requiresBrowser = Boolean(adapterRes?.data?.requiresBrowser && !inspectData?.downloadBytes)

      // Derive clean game title:
      // 1) Metadata provider (Steam / RAWG)
      // 2) Adapter title
      // 3) Inspected filename from Content-Disposition
      // 4) Cleaned URL path
      let detectedTitle = metaRes?.data?.title || adapterRes?.data?.gameTitle || ''
      if (!detectedTitle && inspectData?.filename) {
        detectedTitle = cleanFilenameToGameTitle(inspectData.filename)
      }
      if (!detectedTitle || (detectedTitle.length > 25 && !detectedTitle.includes(' '))) {
        detectedTitle = extractGameName(rawUrl, inspectData?.filename)
      }
      if (!detectedTitle || detectedTitle === 'Game Download') {
        if (inspectData?.filename) {
          detectedTitle = cleanFilenameToGameTitle(inspectData.filename)
        } else {
          detectedTitle = 'Game Download'
        }
      }

      const detectedCover = metaRes?.data?.coverUrl || adapterRes?.data?.coverUrl || metaRes?.data?.backgroundUrl
      const detectedBg = metaRes?.data?.backgroundUrl || adapterRes?.data?.coverUrl
      const domain = adapterRes?.data?.domain || extractDomain(rawUrl)

      const safeName = detectedTitle.replace(/[/\\?%*:|"<>]/g, '_').trim() || 'Game'
      const baseDir = settings?.extractDir || settings?.downloadDir || 'C:\\Games'
      const suggestedDest = `${baseDir}\\${safeName}`

      setTitle(detectedTitle)
      setDestination(suggestedDest)
      setWorkers(settings?.defaultWorkers || 8)

      setAnalysis({
        url: rawUrl,
        directUrl: finalDirectUrl,
        title: detectedTitle,
        coverUrl: detectedCover,
        backgroundUrl: detectedBg,
        domain,
        payloadBytes: inspectData?.payloadBytes ?? null,
        downloadBytes: inspectData?.downloadBytes ?? null,
        filesCount: inspectData?.filesCount ?? null,
        estimateSource: inspectData?.source ?? (requiresBrowser ? 'Webpage' : 'Direct Stream'),
        estimateNote: inspectData?.note ?? (adapterRes?.data?.message || 'Ready for stream extraction.'),
        requiresBrowser,
        message: adapterRes?.data?.message
      })
    } catch (err: any) {
      addToast({ type: 'error', title: 'Analysis Error', message: err?.message || 'Could not analyze URL' })
    } finally {
      setIsAnalyzing(false)
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    runAnalysis()
  }

  const handleBrowseDestination = async () => {
    try {
      const selected = await window.api?.dialog?.openDirectory(destination)
      if (selected) {
        setDestination(selected)
      }
    } catch {}
  }

  const handleStartDownload = async () => {
    if (!analysis) return
    setIsStarting(true)
    try {
      const finalTitle = title.trim() || analysis.title
      const finalDest = destination.trim() || `C:\\Games\\${finalTitle}`

      // 1. Add download
      const addRes = await window.api?.downloads?.add(analysis.directUrl, finalDest, finalTitle, {
        gameTitle: finalTitle,
        coverUrl: analysis.coverUrl,
        backgroundUrl: analysis.backgroundUrl,
        payloadBytes: analysis.payloadBytes,
        downloadBytes: analysis.downloadBytes,
        filesCount: analysis.filesCount,
        estimateSource: analysis.estimateSource,
        estimateNote: analysis.estimateNote,
        workers,
        status: 'Queued'
      })

      if (!addRes?.success) {
        throw new Error(addRes?.error || 'Failed to add download job')
      }

      const jobId = addRes.data.id

      // 2. Immediately start download!
      const startRes = await window.api?.downloads?.start(jobId)
      if (!startRes?.success) {
        throw new Error(startRes?.error || 'Failed to start download')
      }

      addToast({
        type: 'success',
        title: 'Download Started',
        message: `Streaming & extracting "${finalTitle}" with native stream extractor`
      })

      // Reset setup card & transition to Downloads
      setAnalysis(null)
      setPendingUrl('')
      setCurrentPage('downloads')
    } catch (err: any) {
      addToast({ type: 'error', title: 'Cannot Start Download', message: err?.message || String(err) })
    } finally {
      setIsStarting(false)
    }
  }

  const handleAddToQueue = async () => {
    if (!analysis) return
    try {
      const finalTitle = title.trim() || analysis.title
      const finalDest = destination.trim() || `C:\\Games\\${finalTitle}`

      const addRes = await window.api?.downloads?.add(analysis.directUrl, finalDest, finalTitle, {
        gameTitle: finalTitle,
        coverUrl: analysis.coverUrl,
        backgroundUrl: analysis.backgroundUrl,
        payloadBytes: analysis.payloadBytes,
        downloadBytes: analysis.downloadBytes,
        filesCount: analysis.filesCount,
        estimateSource: analysis.estimateSource,
        estimateNote: analysis.estimateNote,
        workers,
        status: 'Queued'
      })

      if (addRes?.success) {
        addToast({
          type: 'info',
          title: 'Queued',
          message: `"${finalTitle}" added to download queue.`
        })
        setAnalysis(null)
        setPendingUrl('')
      } else {
        throw new Error(addRes?.error || 'Failed to queue')
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Error', message: err?.message })
    }
  }

  const handleOpenBrowser = () => {
    if (analysis?.url) {
      window.api?.shell?.openExternal(analysis.url)
    }
  }

  const freeBytes = storageInfo?.free ?? null
  const payloadBytes = analysis?.payloadBytes ?? null
  const downloadBytes = analysis?.downloadBytes ?? null
  const reserveBytes = 1024 * 1024 * 1024 // 1 GiB headroom reserve
  const recommendedBytes = payloadBytes ? payloadBytes + reserveBytes : null
  const hasSpace = freeBytes != null && payloadBytes != null ? freeBytes >= recommendedBytes! : true

  return (
    <div className="w-full max-w-2xl mx-auto space-y-4">
      {/* ── URL INPUT BAR ────────────────────────────────────────── */}
      <form onSubmit={handleSubmit} className="w-full">
        <div className="relative flex items-center gap-2">
          <div className="flex-1 relative">
            <div className="absolute left-4 top-1/2 -translate-y-1/2 text-nf-muted">
              {isAnalyzing ? (
                <svg className="animate-spin text-nf-accent" width="16" height="16" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                </svg>
              ) : (
                <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71" />
                  <path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71" />
                </svg>
              )}
            </div>
            <input
              ref={inputRef}
              type="url"
              value={pendingUrl}
              onChange={(e) => setPendingUrl(e.target.value)}
              placeholder="Paste game link or direct download URL (AnkerGames, ZIP, RAR)…"
              className="w-full bg-nf-surface/80 border border-nf-border/60 rounded-xl pl-11 pr-4 py-3.5
                         text-nf-text placeholder:text-nf-muted/60 text-sm
                         focus:outline-none focus:border-nf-accent/60 focus:bg-nf-surface
                         backdrop-blur-sm transition-all duration-200 input-glow"
            />
          </div>
          <button
            type="button"
            onClick={handlePaste}
            className="px-3.5 py-3.5 rounded-xl bg-nf-panel border border-nf-border/60
                       text-nf-muted hover:text-nf-text hover:border-nf-accent/40 transition-all duration-200 text-xs flex items-center gap-1.5"
            title="Paste from clipboard"
          >
            <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <rect x="9" y="9" width="13" height="13" rx="2" />
              <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
            </svg>
            <span className="hidden sm:inline">Paste</span>
          </button>
          <button
            type="submit"
            disabled={!pendingUrl.trim() || isAnalyzing}
            className="px-6 py-3.5 rounded-xl bg-nf-accent text-white font-semibold text-sm
                       hover:bg-nf-accent-glow disabled:opacity-40 disabled:cursor-not-allowed
                       transition-all duration-200 shadow-accent whitespace-nowrap flex items-center gap-2"
          >
            {isAnalyzing ? (
              <>
                <svg className="animate-spin" width="14" height="14" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                </svg>
                <span>Analyzing…</span>
              </>
            ) : (
              <span>Analyze</span>
            )}
          </button>
        </div>
      </form>

      {/* ── ANALYZING SPINNER CARD ─────────────────────────────────── */}
      <AnimatePresence>
        {isAnalyzing && (
          <motion.div
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            className="bg-nf-panel/90 border border-nf-accent/30 rounded-2xl p-6 text-center shadow-2xl backdrop-blur-md"
          >
            <div className="w-10 h-10 mx-auto rounded-full bg-nf-accent/10 border border-nf-accent/30 flex items-center justify-center text-nf-accent mb-3 animate-pulse">
              <svg className="animate-spin" width="20" height="20" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
              </svg>
            </div>
            <p className="text-sm font-semibold text-nf-text">Inspecting game & archive payload…</p>
            <p className="text-xs text-nf-muted mt-1">Reading HTTP range headers, ZIP central directory, and game metadata</p>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── BROWSER DELEGATION CARD (FOR WEBPAGE / CAPTCHA LINKS) ──── */}
      <AnimatePresence>
        {analysis?.requiresBrowser && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="bg-nf-panel/95 border border-amber-500/40 rounded-2xl p-5 shadow-2xl backdrop-blur-md"
          >
            <div className="flex items-start gap-4">
              <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400 flex-shrink-0 mt-0.5">
                <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                </svg>
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-sm font-bold text-white">Webpage / Protection Detected</span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30">
                    {analysis.domain}
                  </span>
                </div>
                <p className="text-xs text-nf-text-dim mb-3">
                  {analysis.message || 'This URL is a website page rather than a direct archive stream. Open the page in your browser, copy the direct download link, and paste it here.'}
                </p>
                <div className="flex items-center gap-3">
                  <button
                    onClick={handleOpenBrowser}
                    className="px-4 py-2 rounded-xl bg-amber-500/20 text-amber-300 border border-amber-500/40 text-xs font-semibold hover:bg-amber-500/30 transition-all flex items-center gap-2"
                  >
                    <svg width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                      <path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6" />
                      <polyline points="15 3 21 3 21 9" />
                      <line x1="10" y1="14" x2="21" y2="3" />
                    </svg>
                    Open Page in Browser
                  </button>
                  <button
                    onClick={() => {
                      if (analysis) {
                        setAnalysis({ ...analysis, requiresBrowser: false })
                      }
                    }}
                    className="px-4 py-2 rounded-xl bg-nf-accent text-white text-xs font-semibold hover:bg-nf-accent-hover transition-all flex items-center gap-2 shadow-accent"
                  >
                    <svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24">
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                    Download & Stream-Extract Anyway
                  </button>
                  <button
                    onClick={() => setAnalysis(null)}
                    className="px-3 py-2 text-xs text-nf-muted hover:text-nf-text transition-colors"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── CINEMATIC DOWNLOAD & STREAM-EXTRACT SETUP CARD ──────────── */}
      <AnimatePresence>
        {analysis && !analysis.requiresBrowser && (
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.98 }}
            className="bg-[#0C1322]/95 border border-nf-accent/40 rounded-2xl p-5 shadow-2xl backdrop-blur-xl relative overflow-hidden"
          >
            {/* Top ambient glow */}
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-nf-accent via-nf-cyan to-nf-accent" />

            {/* Header: Cover + Title + Badges */}
            <div className="flex items-start gap-4 pb-4 border-b border-nf-border/60">
              <div className="w-16 h-20 rounded-xl bg-nf-surface border border-nf-border/60 overflow-hidden flex-shrink-0 shadow-lg relative group">
                {analysis.coverUrl ? (
                  <img src={analysis.coverUrl} alt={title} className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-nf-muted bg-gradient-to-br from-nf-panel to-nf-surface">
                    <svg width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24">
                      <rect x="2" y="3" width="20" height="14" rx="2" />
                      <path d="M8 21h8M12 17v4" />
                    </svg>
                  </div>
                )}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                  <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-nf-accent/15 text-nf-accent border border-nf-accent/30">
                    Native 1x Disk Stream
                  </span>
                  <span className="text-[10px] font-medium px-2 py-0.5 rounded bg-nf-panel text-nf-text-dim border border-nf-border">
                    {analysis.domain}
                  </span>
                  {analysis.filesCount != null && (
                    <span className="text-[10px] font-medium px-2 py-0.5 rounded bg-nf-panel text-nf-cyan border border-nf-border">
                      {analysis.filesCount.toLocaleString()} files
                    </span>
                  )}
                </div>

                <div className="relative">
                  <label className="text-[10px] font-bold text-nf-muted uppercase tracking-wider block mb-0.5">Game Title</label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full bg-nf-surface/90 border border-nf-border rounded-lg px-2.5 py-1.5 text-sm font-bold text-white focus:outline-none focus:border-nf-accent transition-all"
                  />
                </div>
              </div>
            </div>

            {/* Storage Forecast */}
            <div className="py-4 border-b border-nf-border/60">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-1.5">
                  <svg width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" className="text-nf-cyan" viewBox="0 0 24 24">
                    <path d="M22 12A10 10 0 1112 2" />
                    <path d="M22 2L12 12" />
                  </svg>
                  <span className="text-xs font-bold uppercase tracking-wider text-white">Storage Forecast</span>
                </div>
                <span className="text-[10px] text-nf-muted font-medium">+1 GiB Safety Headroom Reserve</span>
              </div>

              <div className="grid grid-cols-3 gap-2.5 mb-2.5">
                <div className="bg-nf-panel/80 border border-nf-border/60 rounded-xl p-2.5">
                  <span className="text-[10px] text-nf-muted uppercase tracking-wider block">Extracted Payload</span>
                  <span className="text-base font-black text-nf-accent tabular-nums mt-0.5 block">
                    {formatBytes(payloadBytes)}
                  </span>
                </div>
                <div className="bg-nf-panel/80 border border-nf-border/60 rounded-xl p-2.5">
                  <span className="text-[10px] text-nf-muted uppercase tracking-wider block">Download Stream</span>
                  <span className="text-base font-black text-nf-cyan tabular-nums mt-0.5 block">
                    {formatBytes(downloadBytes)}
                  </span>
                </div>
                <div className="bg-nf-panel/80 border border-nf-border/60 rounded-xl p-2.5">
                  <span className="text-[10px] text-nf-muted uppercase tracking-wider block">Drive Free Space</span>
                  <span className={`text-base font-black tabular-nums mt-0.5 block ${hasSpace ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {freeBytes != null ? formatBytes(freeBytes) : '—'}
                  </span>
                </div>
              </div>

              {/* Status Alert Badge */}
              <div className={`rounded-xl px-3 py-2 text-xs flex items-center gap-2 border ${
                hasSpace
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
              }`}>
                {hasSpace ? (
                  <>
                    <svg width="14" height="14" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                    </svg>
                    <span className="font-medium">
                      Capacity Verified: Archive will stream & unpack directly without storing redundant duplicate archives.
                    </span>
                  </>
                ) : (
                  <>
                    <svg width="14" height="14" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                    </svg>
                    <span className="font-semibold">
                      Low Space Warning: Destination drive has less free space than the required {formatBytes(recommendedBytes)}!
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Destination Folder & Workers */}
            <div className="py-3.5 space-y-3 border-b border-nf-border/60">
              <div>
                <label className="text-[10px] font-bold text-nf-muted uppercase tracking-wider block mb-1">
                  Extraction Destination Folder
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={destination}
                    onChange={(e) => setDestination(e.target.value)}
                    className="flex-1 bg-nf-surface/80 border border-nf-border/70 rounded-xl px-3 py-2 text-xs font-mono text-nf-text focus:outline-none focus:border-nf-accent transition-all"
                  />
                  <button
                    type="button"
                    onClick={handleBrowseDestination}
                    className="px-3.5 py-2 rounded-xl bg-nf-panel border border-nf-border text-xs font-semibold text-nf-text hover:border-nf-accent transition-all whitespace-nowrap"
                  >
                    Browse…
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-bold text-nf-muted uppercase tracking-wider block">Chunk Connections</span>
                  <span className="text-[11px] text-nf-text-dim">Parallel extraction streams</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 4, 8, 16].map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setWorkers(w)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                        workers === w
                          ? 'bg-nf-accent text-white shadow-accent'
                          : 'bg-nf-surface border border-nf-border text-nf-muted hover:text-white'
                      }`}
                    >
                      {w}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="pt-3.5 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setAnalysis(null)}
                className="px-4 py-2.5 rounded-xl text-xs font-semibold text-nf-muted hover:text-nf-text transition-colors"
              >
                Dismiss
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleAddToQueue}
                  className="px-4 py-2.5 rounded-xl bg-nf-panel border border-nf-border text-xs font-semibold text-nf-text hover:border-nf-accent/40 transition-all"
                >
                  + Add to Queue
                </button>
                <button
                  type="button"
                  onClick={handleStartDownload}
                  disabled={isStarting}
                  className="px-6 py-2.5 rounded-xl bg-nf-accent text-white text-xs font-bold hover:bg-nf-accent-glow transition-all shadow-accent flex items-center gap-2 disabled:opacity-50"
                >
                  {isStarting ? (
                    <>
                      <svg className="animate-spin" width="14" height="14" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                      </svg>
                      <span>Starting…</span>
                    </>
                  ) : (
                    <>
                      <svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24">
                        <polygon points="5 3 19 12 5 21 5 3" />
                      </svg>
                      <span>Start Download & Stream-Extract</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Status badge
// ---------------------------------------------------------------------------
const StatusBadge: React.FC<{ status: string }> = ({ status }) => (
  <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${statusBg(status)} ${statusColor(status)}`}>
    {status}
  </span>
)

// ---------------------------------------------------------------------------
// Active download mini card
// ---------------------------------------------------------------------------
const ActiveDownloadStrip: React.FC = () => {
  const { downloads, activeDownloadId, setCurrentPage } = useStore()
  const job = downloads.find(d => d.id === activeDownloadId)
  if (!job) return null

  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      className="mx-6 mb-4 bg-nf-panel border border-nf-accent/20 rounded-xl p-3 flex items-center gap-3
                 cursor-pointer hover:border-nf-accent/40 transition-all duration-200"
      onClick={() => setCurrentPage('downloads')}
    >
      {/* Cover */}
      <div className="w-10 h-10 rounded-lg bg-nf-surface overflow-hidden flex-shrink-0">
        {job.coverUrl ? (
          <img src={job.coverUrl} alt={job.gameTitle ?? job.name} className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-nf-muted">
            <svg width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24">
              <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
            </svg>
          </div>
        )}
      </div>

      {/* Info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1">
          <span className="text-sm font-semibold text-nf-text truncate">
            {job.gameTitle ?? job.name}
          </span>
          <StatusBadge status={job.status} />
        </div>
        {/* Progress bar */}
        <div className="h-1.5 bg-nf-border rounded-full overflow-hidden">
          <motion.div
            className="h-full bg-nf-accent rounded-full progress-glow"
            animate={{ width: `${Math.min(100, job.percent)}%` }}
            transition={{ duration: 0.4, ease: 'easeOut' }}
          />
        </div>
      </div>

      {/* Percent */}
      <span className="text-sm font-bold text-nf-accent tabular-nums flex-shrink-0">
        {Math.round(job.percent)}%
      </span>

      {/* Arrow */}
      <svg width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2"
           className="text-nf-muted flex-shrink-0" viewBox="0 0 24 24">
        <path d="M9 18l6-6-6-6" />
      </svg>
    </motion.div>
  )
}

// ---------------------------------------------------------------------------
// Recent download card
// ---------------------------------------------------------------------------
const RecentCard: React.FC<{ job: DownloadJob }> = ({ job }) => {
  const { setCurrentPage } = useStore()
  return (
    <motion.div
      whileHover={{ y: -2, scale: 1.01 }}
      transition={{ duration: 0.15 }}
      className="bg-nf-panel border border-nf-border/60 rounded-xl overflow-hidden cursor-pointer
                 hover:border-nf-accent/30 transition-all duration-200 card-hover"
      onClick={() => setCurrentPage('downloads')}
    >
      {/* Cover art */}
      <div className="aspect-video bg-nf-surface relative overflow-hidden">
        {job.coverUrl ? (
          <img src={job.coverUrl} alt={job.gameTitle ?? job.name} className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            <svg width="32" height="32" fill="none" stroke="currentColor" strokeWidth="1.2"
                 className="text-nf-border" viewBox="0 0 24 24">
              <rect x="2" y="3" width="20" height="14" rx="2" />
              <path d="M8 21h8M12 17v4" />
            </svg>
          </div>
        )}
        <div className="absolute bottom-1.5 right-1.5">
          <StatusBadge status={job.status} />
        </div>
      </div>
      {/* Info */}
      <div className="p-2.5">
        <p className="text-xs font-semibold text-nf-text truncate">{job.gameTitle ?? job.name}</p>
        <p className="text-[10px] text-nf-muted mt-0.5">{formatDate(job.completedAt ?? job.updatedAt)}</p>
      </div>
    </motion.div>
  )
}

// ---------------------------------------------------------------------------
// Quick stat box
// ---------------------------------------------------------------------------
const StatBox: React.FC<{ label: string; value: string; icon: React.ReactNode; color?: string }> = ({
  label, value, icon, color = 'text-nf-accent',
}) => (
  <div className="bg-nf-panel border border-nf-border/60 rounded-xl p-4 flex items-center gap-3">
    <div className={`${color} flex-shrink-0`}>{icon}</div>
    <div className="min-w-0">
      <p className="text-xs text-nf-muted mb-0.5">{label}</p>
      <p className="text-sm font-bold text-nf-text truncate">{value}</p>
    </div>
  </div>
)

// ---------------------------------------------------------------------------
// Home page
// ---------------------------------------------------------------------------
export default function Home() {
  const { downloads, activeDownloadId, library, storageInfo } = useStore()

  const activeJob = downloads.find(d => d.id === activeDownloadId)
  const heroBg = activeJob?.coverUrl ?? null

  // Recent: last 6 non-active downloads
  const recent = [...downloads]
    .filter(d => d.status !== 'Queued' && d.status !== 'Inspecting')
    .sort((a, b) => (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt))
    .slice(0, 6)

  // Stats
  const totalGames = library.length
  const activeCount = downloads.filter(d =>
    d.status === 'Downloading' || d.status === 'Starting' || d.status === 'Queued' || d.status === 'Extracting'
  ).length
  const totalDownloaded = downloads
    .filter(d => d.status === 'Completed')
    .reduce((sum, d) => sum + (d.payloadBytes ?? d.downloadedBytes ?? 0), 0)
  const freeSpace = storageInfo?.free ?? null

  return (
    <div className="h-full overflow-y-auto bg-nf-bg">

      {/* ── HERO ─────────────────────────────────────────────────────────── */}
      <div className="relative min-h-[460px] py-12 flex-shrink-0">
        {/* Background */}
        {heroBg ? (
          <>
            <img
              src={heroBg}
              alt=""
              className="absolute inset-0 w-full h-full object-cover"
              style={{ filter: 'blur(32px)', transform: 'scale(1.15)' }}
            />
            <div className="absolute inset-0 bg-gradient-to-b from-nf-bg/60 via-nf-bg/80 to-nf-bg" />
          </>
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-[#080D18] via-[#0A1228] to-[#0E1B35]" />
        )}

        {/* Particles */}
        <ParticleCanvas />

        {/* Radial glow */}
        <div className="absolute inset-0 pointer-events-none"
             style={{ background: 'radial-gradient(ellipse 60% 50% at 50% 60%, rgba(79,142,247,0.08) 0%, transparent 70%)' }} />

        {/* Hero content */}
        <div className="relative z-10 flex flex-col items-center justify-center px-6 gap-6">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, ease: 'easeOut' }}
            className="text-center"
          >
            <h1 className="text-5xl font-black tracking-[0.15em] text-white"
                style={{ textShadow: '0 0 60px rgba(79,142,247,0.5)' }}>
              ZIP ARCADE
            </h1>
            <p className="mt-2 text-sm text-nf-text-dim tracking-widest font-medium uppercase">
              Your Premium Gaming Download Manager
            </p>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.15, ease: 'easeOut' }}
            className="w-full max-w-2xl"
          >
            <URLInput />
          </motion.div>
        </div>
      </div>

      {/* ── ACTIVE DOWNLOAD STRIP ──────────────────────────────────────── */}
      <div className="mt-4">
        <AnimatePresence>
          {activeDownloadId && <ActiveDownloadStrip key="strip" />}
        </AnimatePresence>
      </div>

      {/* ── RECENT DOWNLOADS ──────────────────────────────────────────── */}
      <section className="px-6 mt-2 mb-6">
        <h2 className="text-xs font-semibold text-nf-muted uppercase tracking-widest mb-3">
          Recent Downloads
        </h2>

        {recent.length > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {recent.map((job, i) => (
              <motion.div
                key={job.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.05, duration: 0.3 }}
              >
                <RecentCard job={job} />
              </motion.div>
            ))}
          </div>
        ) : (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="flex flex-col items-center justify-center py-12 text-center"
          >
            <div className="w-14 h-14 rounded-2xl bg-nf-panel border border-nf-border/50 flex items-center justify-center mb-3">
              <svg width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.4"
                   className="text-nf-muted" viewBox="0 0 24 24">
                <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            </div>
            <p className="text-nf-text-dim text-sm font-medium">No downloads yet</p>
            <p className="text-nf-muted text-xs mt-1">Get started by pasting a URL above</p>
          </motion.div>
        )}
      </section>

      {/* ── QUICK STATS ───────────────────────────────────────────────── */}
      <section className="px-6 pb-8">
        <h2 className="text-xs font-semibold text-nf-muted uppercase tracking-widest mb-3">
          Quick Stats
        </h2>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <StatBox
            label="Games in Library"
            value={String(totalGames)}
            color="text-nf-accent"
            icon={
              <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                <path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z" />
              </svg>
            }
          />
          <StatBox
            label="Active Downloads"
            value={String(activeCount)}
            color="text-nf-cyan"
            icon={
              <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                <polyline points="23 6 13.5 15.5 8.5 10.5 1 18" />
                <polyline points="17 6 23 6 23 12" />
              </svg>
            }
          />
          <StatBox
            label="Total Downloaded"
            value={formatBytes(totalDownloaded)}
            color="text-nf-green"
            icon={
              <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            }
          />
          <StatBox
            label="Free Space"
            value={freeSpace != null ? formatBytes(freeSpace) : '—'}
            color="text-nf-yellow"
            icon={
              <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                <path d="M22 12A10 10 0 1112 2" />
                <path d="M22 2L12 12" />
                <path d="M22 8V2h-6" />
              </svg>
            }
          />
        </div>
      </section>
    </div>
  )
}
