import React, { useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { CheckCircle, XCircle, AlertTriangle, Info, X } from 'lucide-react'
import { useStore, Toast } from '../store'

const TOAST_ICONS: Record<Toast['type'], React.ReactNode> = {
  success: <CheckCircle  size={16} className="text-green-400 shrink-0" />,
  error:   <XCircle     size={16} className="text-red-400   shrink-0" />,
  warning: <AlertTriangle size={16} className="text-yellow-400 shrink-0" />,
  info:    <Info         size={16} className="text-blue-400  shrink-0" />,
}

const TOAST_BORDER: Record<Toast['type'], string> = {
  success: 'border-green-500/40',
  error:   'border-red-500/40',
  warning: 'border-yellow-500/40',
  info:    'border-blue-500/40',
}

const TOAST_GLOW: Record<Toast['type'], string> = {
  success: 'shadow-green-500/10',
  error:   'shadow-red-500/10',
  warning: 'shadow-yellow-500/10',
  info:    'shadow-blue-500/10',
}

const MAX_VISIBLE = 5

/* Individual toast with auto-dismiss */
const ToastItem: React.FC<{ toast: Toast; onRemove: (id: string) => void }> = ({
  toast,
  onRemove,
}) => {
  const duration = toast.duration ?? 4000

  useEffect(() => {
    const timer = setTimeout(() => onRemove(toast.id), duration)
    return () => clearTimeout(timer)
  }, [toast.id, duration, onRemove])

  return (
    <motion.div
      layout
      key={toast.id}
      initial={{ opacity: 0, x: 80, scale: 0.92 }}
      animate={{ opacity: 1, x: 0, scale: 1 }}
      exit={{ opacity: 0, x: 80, scale: 0.88, transition: { duration: 0.2 } }}
      transition={{ type: 'spring', stiffness: 320, damping: 28 }}
      className={`
        flex items-start gap-2.5
        bg-nf-panel border ${TOAST_BORDER[toast.type]}
        rounded-xl px-3.5 py-3
        shadow-xl ${TOAST_GLOW[toast.type]}
        max-w-sm w-full pointer-events-auto
      `}
    >
      {/* Icon */}
      <span className="mt-0.5">{TOAST_ICONS[toast.type]}</span>

      {/* Content */}
      <div className="flex-1 min-w-0">
        <p className="text-nf-text text-sm font-semibold leading-tight">
          {toast.title}
        </p>
        {toast.message && (
          <p className="text-nf-text-dim text-xs mt-0.5 leading-snug break-words">
            {toast.message}
          </p>
        )}
      </div>

      {/* Dismiss button */}
      <button
        onClick={() => onRemove(toast.id)}
        className="shrink-0 mt-0.5 text-nf-text-dim hover:text-nf-text transition-colors"
      >
        <X size={13} />
      </button>
    </motion.div>
  )
}

export const ToastContainer: React.FC = () => {
  const toasts     = useStore(s => s.toasts)
  const removeToast = useStore(s => s.removeToast)

  // Enforce max visible — drop oldest when over limit
  const visible = toasts.slice(-MAX_VISIBLE)

  return (
    <div
      className="
        fixed bottom-5 right-5
        flex flex-col-reverse gap-2.5
        z-[9999] pointer-events-none
      "
      aria-live="polite"
    >
      <AnimatePresence mode="popLayout">
        {visible.map(toast => (
          <ToastItem
            key={toast.id}
            toast={toast}
            onRemove={removeToast}
          />
        ))}
      </AnimatePresence>
    </div>
  )
}

export default ToastContainer
