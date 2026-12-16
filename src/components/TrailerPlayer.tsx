import React, { useEffect, useRef, useState } from 'react'
import Hls from 'hls.js'
import { Play, Pause, Volume2, VolumeX, AlertCircle } from 'lucide-react'

interface TrailerPlayerProps {
  src: string
  poster?: string
  className?: string
  autoPlay?: boolean
  loop?: boolean
  muted?: boolean
  controls?: boolean
  playsInline?: boolean
  showAudioToggle?: boolean
}

export const TrailerPlayer: React.FC<TrailerPlayerProps> = ({
  src,
  poster,
  className = '',
  autoPlay = true,
  loop = true,
  muted = true,
  controls = true,
  playsInline = true,
  showAudioToggle = true,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null)
  const hlsRef = useRef<Hls | null>(null)
  const [isPlaying, setIsPlaying] = useState(autoPlay)
  const [isMuted, setIsMuted] = useState(muted)
  const [hasError, setHasError] = useState(false)
  const [isLoaded, setIsLoaded] = useState(false)

  useEffect(() => {
    const video = videoRef.current
    if (!video || !src) return

    setHasError(false)
    setIsLoaded(false)

    // Clean up previous HLS instance if any
    if (hlsRef.current) {
      hlsRef.current.destroy()
      hlsRef.current = null
    }

    const isHls = src.includes('.m3u8') || src.includes('store_trailers') || src.includes('hls_264')

    if (isHls && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 30,
      })
      hlsRef.current = hls

      hls.loadSource(src)
      hls.attachMedia(video)

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setIsLoaded(true)
        if (autoPlay) {
          video.play().catch(() => {
            // Browser autoplay restrictions may require muted
            video.muted = true
            setIsMuted(true)
            video.play().catch(() => setIsPlaying(false))
          })
        }
      })

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          switch (data.type) {
            case Hls.ErrorTypes.NETWORK_ERROR:
              hls.startLoad()
              break
            case Hls.ErrorTypes.MEDIA_ERROR:
              hls.recoverMediaError()
              break
            default:
              hls.destroy()
              setHasError(true)
              break
          }
        }
      })
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      // Native Safari / Apple HLS
      video.src = src
      if (autoPlay) {
        video.play().catch(() => {
          video.muted = true
          setIsMuted(true)
          video.play().catch(() => setIsPlaying(false))
        })
      }
    } else {
      // Standard MP4 / WebM progressive video
      video.src = src
      video.muted = isMuted
      const handleCanPlay = () => {
        setIsLoaded(true)
        if (autoPlay) {
          video.muted = true
          setIsMuted(true)
          video.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false))
        }
      }
      video.addEventListener('canplay', handleCanPlay, { once: true })
      if (autoPlay) {
        video.muted = true
        setIsMuted(true)
        video.play().then(() => setIsPlaying(true)).catch(() => {})
      }
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy()
        hlsRef.current = null
      }
    }
  }, [src, autoPlay])

  const togglePlay = () => {
    const video = videoRef.current
    if (!video) return
    if (video.paused) {
      video.play().then(() => setIsPlaying(true)).catch(() => {})
    } else {
      video.pause()
      setIsPlaying(false)
    }
  }

  const toggleMute = () => {
    const video = videoRef.current
    if (!video) return
    const nextMuted = !video.muted
    video.muted = nextMuted
    setIsMuted(nextMuted)
  }

  if (hasError) {
    return (
      <div className={`relative flex items-center justify-center bg-black/80 rounded-2xl overflow-hidden border border-white/10 ${className}`}>
        {poster && (
          <img src={poster} alt="" className="absolute inset-0 w-full h-full object-cover opacity-30" />
        )}
        <div className="relative z-10 flex flex-col items-center gap-1.5 p-4 text-center">
          <AlertCircle size={20} className="text-amber-400" />
          <span className="text-[11px] font-mono text-zinc-300">Preview Stream Temporarily Unavailable</span>
        </div>
      </div>
    )
  }

  return (
    <div className={`relative group overflow-hidden bg-black select-none ${className}`}>
      <video
        ref={videoRef}
        poster={poster}
        loop={loop}
        muted={isMuted}
        controls={controls}
        playsInline={playsInline}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        className="w-full h-full object-cover"
      />

      {/* Floating Audio Toggle Overlay (if not using native controls or if background preview) */}
      {showAudioToggle && !controls && (
        <button
          type="button"
          onClick={toggleMute}
          className="absolute bottom-3 right-3 p-2 rounded-xl bg-black/60 hover:bg-black/90 border border-white/15 text-white shadow-lg transition-transform active:scale-95 cursor-pointer z-20 backdrop-blur-md"
          title={isMuted ? 'Unmute Audio' : 'Mute Audio'}
        >
          {isMuted ? <VolumeX size={14} className="text-zinc-400" /> : <Volume2 size={14} className="text-orange-400" />}
        </button>
      )}
    </div>
  )
}

export default TrailerPlayer
