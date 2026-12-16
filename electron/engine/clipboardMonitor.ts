import { clipboard, BrowserWindow, Notification } from 'electron'

const DIRECT_ARCHIVE_EXTS = [
  '.zip', '.rar', '.7z', '.iso', '.bin', '.tar', '.gz', '.tgz', '.xz', '.txz',
  '.exe', '.msi', '.pkg', '.dmg', '.vhd', '.vhdx'
]

export function isDirectDownloadUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl)
    if (!['http:', 'https:'].includes(u.protocol)) return false

    const host = u.hostname.toLowerCase()
    const pathLower = u.pathname.toLowerCase()
    const fullLower = rawUrl.toLowerCase()

    // 1. Direct archive or package extension
    const isArchiveExt =
      DIRECT_ARCHIVE_EXTS.some(ext => pathLower.endsWith(ext)) ||
      /\.part\d+\.rar$/i.test(pathLower) ||
      /\.(zip|7z|rar)\.\d{3}$/i.test(pathLower) ||
      /\.r\d{2}$/i.test(pathLower)

    if (isArchiveExt) return true

    // 2. Explicit direct-download proxy/CDN endpoints (strictly download routes, never article pages)
    if ((host.endsWith('dlproxy.uk') || host.includes('dlproxy.')) && (pathLower.startsWith('/download/') || pathLower.startsWith('/dl/'))) {
      return true
    }
    if (host.includes('pixeldrain.com') && pathLower.startsWith('/api/file/')) {
      return true
    }
    if ((fullLower.includes('response-content-disposition=attachment') || pathLower.startsWith('/download/')) &&
      (fullLower.includes('?sig=') || fullLower.includes('&sig=') || fullLower.includes('?token='))) {
      return true
    }

    return false
  } catch {
    return false
  }
}

export interface ClipboardMonitorOptions {
  readClipboardText?: () => string
  notify?: (title: string, body: string) => void
  initialEnabled?: boolean
}

export class ClipboardMonitor {
  private lastClipboardText = ''
  private intervalId: NodeJS.Timeout | null = null
  private pollIntervalMs = 700
  private hasStarted = false
  private getMainWindow: () => BrowserWindow | null
  private enabled = true
  private readonly readClipboardTextFn: () => string
  private readonly notifyFn: (title: string, body: string) => void

  constructor(getMainWindow: () => BrowserWindow | null, options?: ClipboardMonitorOptions) {
    this.getMainWindow = getMainWindow
    this.enabled = options?.initialEnabled ?? true
    this.readClipboardTextFn = options?.readClipboardText ?? (() => clipboard.readText())
    this.notifyFn = options?.notify ?? ((title, body) => {
      if (Notification.isSupported()) {
        new Notification({ title, body }).show()
      }
    })
  }

  private readClipboardSafe(): string {
    try {
      return (this.readClipboardTextFn() || '').trim()
    } catch {
      return ''
    }
  }

  private startPolling() {
    if (this.intervalId) return
    // Snapshot current clipboard so links copied while disabled are never retroactively captured
    this.lastClipboardText = this.readClipboardSafe()
    this.intervalId = setInterval(() => {
      this.checkClipboard()
    }, this.pollIntervalMs)
    console.log('[ClipboardMonitor] Started clipboard link monitoring')
  }

  public start(pollIntervalMs = 700) {
    this.hasStarted = true
    this.pollIntervalMs = pollIntervalMs

    if (!this.enabled) {
      this.stop()
      console.log('[ClipboardMonitor] Clipboard monitoring paused (Auto Capture is OFF)')
      return
    }

    this.startPolling()
  }

  public stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId)
      this.intervalId = null
    }
  }

  public isEnabled(): boolean {
    return this.enabled
  }

  public isPolling(): boolean {
    return this.intervalId !== null
  }

  public setEnabled(val: boolean) {
    const next = Boolean(val)
    this.enabled = next

    if (!next) {
      this.stop()
      // Refresh snapshot so disabling clears pending triggers too
      this.lastClipboardText = this.readClipboardSafe()
      console.log('[ClipboardMonitor] Clipboard monitoring disabled (Auto Capture is OFF)')
      return
    }

    // Re-enabling: snapshot current clipboard first so previously copied URLs are ignored
    this.lastClipboardText = this.readClipboardSafe()
    if (this.hasStarted) {
      this.startPolling()
    }
  }

  public checkClipboard() {
    if (!this.enabled) return

    try {
      const currentText = this.readClipboardSafe()
      if (!currentText || currentText === this.lastClipboardText) return

      this.lastClipboardText = currentText

      if (!currentText.startsWith('http://') && !currentText.startsWith('https://')) {
        return
      }

      if (isDirectDownloadUrl(currentText)) {
        console.log('[ClipboardMonitor] Detected direct download link on clipboard:', currentText)

        const win = this.getMainWindow()
        if (win && !win.isDestroyed()) {
          if (win.isMinimized()) win.restore()
          win.show()
          win.setAlwaysOnTop(true)
          win.focus()
          win.setAlwaysOnTop(false)

          win.webContents.send('browser:caught-link', {
            url: currentText,
            source: 'clipboard-monitor'
          })
        }

        this.notifyFn(
          'Zip Arcade Download Link Detected',
          `Captured direct download link: ${currentText.substring(0, 60)}...`
        )
      }
    } catch { }
  }
}
