import http from 'http'
import { BrowserWindow, Notification, ipcMain, shell, app } from 'electron'
import path from 'path'
import fs from 'fs'

const DEFAULT_PORT = 48124

export interface BridgeDiagnosticLog {
  timestamp: string
  clientIp: string
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  body?: any
  status: number
  message?: string
}

export interface AutoCaptureSyncState {
  enabled: boolean
  updatedAt: number
}

export interface BrowserBridgeOptions {
  port?: number
  getAutoCaptureState?: () => AutoCaptureSyncState
  setAutoCaptureState?: (enabled: boolean, updatedAt?: number, source?: string) => AutoCaptureSyncState
}

export class BrowserBridge {
  private server: http.Server | null = null
  private port: number = DEFAULT_PORT
  private isRunning: boolean = false
  private getMainWindow: () => BrowserWindow | null
  private getAutoCaptureState: () => AutoCaptureSyncState
  private setAutoCaptureState: (enabled: boolean, updatedAt?: number, source?: string) => AutoCaptureSyncState
  private pendingCatch: {
    url: string
    filename?: string
    pageUrl?: string
    pageTitle?: string
    referrer?: string
    fileSize?: number | null
    source?: string
  } | null = null
  private requestLogs: BridgeDiagnosticLog[] = []
  private startTime: number = Date.now()

  constructor(getMainWindow: () => BrowserWindow | null, options?: BrowserBridgeOptions) {
    this.getMainWindow = getMainWindow
    if (typeof options?.port === 'number') {
      this.port = options.port
    }
    this.getAutoCaptureState = options?.getAutoCaptureState ?? (() => ({ enabled: true, updatedAt: 0 }))
    this.setAutoCaptureState = options?.setAutoCaptureState ?? ((enabled, updatedAt) => ({
      enabled: Boolean(enabled),
      updatedAt: updatedAt ?? Date.now()
    }))
  }

  public getPort(): number {
    return this.port
  }

  private addLog(entry: BridgeDiagnosticLog) {
    this.requestLogs.unshift(entry)
    if (this.requestLogs.length > 100) {
      this.requestLogs.pop()
    }
    console.log(`[BrowserBridge ${entry.method}] ${entry.url} -> ${entry.status} (${entry.message || 'OK'})`)
  }

  public setPendingCatch(data: {
    url: string
    filename?: string
    pageUrl?: string
    pageTitle?: string
    referrer?: string
    fileSize?: number | null
    source?: string
  }) {
    this.pendingCatch = data
  }

  public getPendingCatch() {
    const d = this.pendingCatch
    this.pendingCatch = null
    return d
  }

  public start(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => {
        const clientIp = req.socket.remoteAddress || 'unknown'
        const reqMethod = req.method || 'GET'
        const rawUrl = req.url || '/'

        // Handle CORS & Chrome Private Network Access (PNA)
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Access-Control-Request-Private-Network')
        res.setHeader('Access-Control-Allow-Private-Network', 'true')

        if (reqMethod === 'OPTIONS') {
          this.addLog({
            timestamp: new Date().toISOString(),
            clientIp,
            method: 'OPTIONS',
            url: rawUrl,
            headers: req.headers,
            status: 204,
            message: 'PNA / CORS Preflight OK'
          })
          res.writeHead(204)
          res.end()
          return
        }

        const url = new URL(rawUrl, `http://127.0.0.1:${this.port}`)

        // 1. Health check & Ping
        if (url.pathname === '/ping' || url.pathname === '/status') {
          const captureState = this.getAutoCaptureState()
          this.addLog({
            timestamp: new Date().toISOString(),
            clientIp,
            method: reqMethod,
            url: rawUrl,
            headers: req.headers,
            status: 200,
            message: 'Ping OK'
          })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({
            app: 'Zip Arcade',
            name: 'Zip Arcade Gaming Download Manager',
            version: app?.getVersion?.() || '2.3.1',
            status: 'online',
            port: this.port,
            uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000),
            autoCaptureEnabled: captureState.enabled,
            autoCaptureUpdatedAt: captureState.updatedAt
          }))
          return
        }

        // 1b. Synchronized Auto Capture settings endpoint
        if (url.pathname === '/settings') {
          if (reqMethod === 'GET') {
            const captureState = this.getAutoCaptureState()
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({
              success: true,
              autoCaptureEnabled: captureState.enabled,
              autoCaptureUpdatedAt: captureState.updatedAt
            }))
            return
          }

          if (reqMethod === 'POST') {
            let bodyStr = ''
            req.on('data', chunk => {
              bodyStr += chunk
              if (bodyStr.length > 1024 * 16) req.destroy()
            })
            req.on('end', () => {
              try {
                const data = JSON.parse(bodyStr || '{}')
                if (typeof data.autoCaptureEnabled !== 'boolean') {
                  res.writeHead(400, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ success: false, error: 'Missing boolean autoCaptureEnabled' }))
                  return
                }
                const updatedAt = typeof data.autoCaptureUpdatedAt === 'number' && Number.isFinite(data.autoCaptureUpdatedAt)
                  ? data.autoCaptureUpdatedAt
                  : Date.now()
                const next = this.setAutoCaptureState(data.autoCaptureEnabled, updatedAt, data.source || 'browser-extension')
                this.addLog({
                  timestamp: new Date().toISOString(),
                  clientIp,
                  method: 'POST',
                  url: rawUrl,
                  headers: req.headers,
                  body: { autoCaptureEnabled: next.enabled, autoCaptureUpdatedAt: next.updatedAt },
                  status: 200,
                  message: `Auto Capture synced -> ${next.enabled ? 'ON' : 'OFF'}`
                })
                res.writeHead(200, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({
                  success: true,
                  autoCaptureEnabled: next.enabled,
                  autoCaptureUpdatedAt: next.updatedAt
                }))
              } catch (err: any) {
                res.writeHead(400, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ success: false, error: err?.message || 'Invalid JSON' }))
              }
            })
            return
          }

          res.writeHead(405, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Method Not Allowed' }))
          return
        }

        // 2. Diagnostic Log Inspection via HTTP
        if (url.pathname === '/diag' || url.pathname === '/logs') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({
            app: 'Zip Arcade',
            version: app.getVersion() || '2.2.1',
            port: this.port,
            uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000),
            pendingCatch: this.pendingCatch,
            logs: this.requestLogs
          }, null, 2))
          return
        }

        // 3. Test capture endpoint (for extension test button)
        if (url.pathname === '/catch-test') {
          this.addLog({
            timestamp: new Date().toISOString(),
            clientIp,
            method: reqMethod,
            url: rawUrl,
            headers: req.headers,
            status: 200,
            message: 'Catch Test Handshake Verified'
          })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({
            success: true,
            test: 'verified',
            message: 'Zip Arcade bridge received test payload successfully!',
            serverTime: new Date().toISOString(),
            port: this.port
          }))
          return
        }

        // 3b. Direct extension logging endpoint (persisted directly on desktop server)
        if (url.pathname === '/log') {
          let bodyStr = ''
          req.on('data', chunk => {
            bodyStr += chunk
            if (bodyStr.length > 1024 * 64) req.destroy()
          })
          req.on('end', () => {
            try {
              const data = JSON.parse(bodyStr || '{}')
              this.addLog({
                timestamp: new Date().toISOString(),
                clientIp,
                method: data.level || 'EXT_LOG',
                url: data.tag || '/log',
                headers: req.headers,
                body: data.details,
                status: 200,
                message: `[${data.source || 'Extension'}] ${data.message || ''}`
              })
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ success: true }))
            } catch (err: any) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ error: err?.message }))
            }
          })
          return
        }

        // 4. Download interception endpoint
        if (url.pathname === '/catch' || url.pathname === '/download') {
          if (reqMethod !== 'POST') {
            this.addLog({
              timestamp: new Date().toISOString(),
              clientIp,
              method: reqMethod,
              url: rawUrl,
              headers: req.headers,
              status: 405,
              message: 'Method Not Allowed'
            })
            res.writeHead(405, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: 'Method Not Allowed' }))
            return
          }

          let bodyStr = ''
          req.on('data', chunk => {
            bodyStr += chunk
            if (bodyStr.length > 1024 * 64) req.destroy()
          })

          req.on('end', () => {
            try {
              const data = JSON.parse(bodyStr || '{}')
              const targetUrl = data.url?.trim()
              if (!targetUrl) {
                this.addLog({
                  timestamp: new Date().toISOString(),
                  clientIp,
                  method: 'POST',
                  url: rawUrl,
                  headers: req.headers,
                  body: data,
                  status: 400,
                  message: 'Missing url parameter'
                })
                res.writeHead(400, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ error: 'Missing url parameter' }))
                return
              }

              const captureState = this.getAutoCaptureState()
              if (!data.manual && !captureState.enabled) {
                this.addLog({
                  timestamp: new Date().toISOString(),
                  clientIp,
                  method: 'POST',
                  url: rawUrl,
                  headers: req.headers,
                  body: { url: targetUrl, ignored: true },
                  status: 403,
                  message: 'Ignored automatic capture while Auto Capture is OFF'
                })
                res.writeHead(403, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({
                  success: false,
                  ignored: true,
                  reason: 'auto_capture_disabled',
                  message: 'Auto Capture is currently OFF in Zip Arcade.'
                }))
                return
              }

              // Save pending catch for React initialization
              this.pendingCatch = {
                url: targetUrl,
                filename: data.filename,
                pageUrl: data.pageUrl,
                pageTitle: data.pageTitle,
                referrer: data.referrer,
                fileSize: typeof data.fileSize === 'number' ? data.fileSize : null,
                source: 'browser-extension'
              }

              this.addLog({
                timestamp: new Date().toISOString(),
                clientIp,
                method: 'POST',
                url: rawUrl,
                headers: req.headers,
                body: { url: targetUrl, filename: data.filename, pageUrl: data.pageUrl, pageTitle: data.pageTitle },
                status: 200,
                message: `Captured download: ${data.filename || data.pageTitle || targetUrl}`
              })

              // Focus Zip Arcade Desktop Window
              const win = this.getMainWindow()
              if (win && !win.isDestroyed()) {
                if (win.isMinimized()) win.restore()
                win.show()
                win.setAlwaysOnTop(true)
                win.focus()
                win.setAlwaysOnTop(false)
                win.webContents.send('browser:caught-link', {
                  url: targetUrl,
                  filename: data.filename,
                  pageUrl: data.pageUrl,
                  pageTitle: data.pageTitle,
                  referrer: data.referrer,
                  fileSize: typeof data.fileSize === 'number' ? data.fileSize : null,
                  source: 'browser-extension'
                })
              }

              // Native desktop notification
              if (Notification.isSupported()) {
                const title = data.filename || 'Game Download'
                new Notification({
                  title: 'Zip Arcade Download Captured',
                  body: `Ready to extract: ${title}`,
                }).show()
              }

              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({
                success: true,
                message: 'Download link captured in Zip Arcade',
                url: targetUrl
              }))
            } catch (err: any) {
              this.addLog({
                timestamp: new Date().toISOString(),
                clientIp,
                method: 'POST',
                url: rawUrl,
                headers: req.headers,
                status: 500,
                message: err?.message || 'JSON Parse Error'
              })
              res.writeHead(500, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ error: err?.message || 'Invalid JSON' }))
            }
          })
          return
        }

        this.addLog({
          timestamp: new Date().toISOString(),
          clientIp,
          method: reqMethod,
          url: rawUrl,
          headers: req.headers,
          status: 404,
          message: 'Path Not Found'
        })
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Not Found' }))
      })

      this.server.on('error', (err: any) => {
        if (err.code === 'EADDRINUSE') {
          this.port++
          this.server?.listen(this.port, '0.0.0.0')
        } else {
          console.error('[BrowserBridge] Server error:', err)
          reject(err)
        }
      })

      // Bind to 0.0.0.0 so both 127.0.0.1 (IPv4) and localhost resolve cleanly
      this.server.listen(this.port, '0.0.0.0', () => {
        const addr = this.server?.address()
        if (addr && typeof addr === 'object') {
          this.port = addr.port
        }
        this.isRunning = true
        console.log(`[BrowserBridge] Local catch server listening on port ${this.port} (0.0.0.0)`)
        resolve(this.port)
      })
    })
  }

  public stop(): void {
    if (this.server) {
      this.server.close()
      this.server = null
      this.isRunning = false
    }
  }

  public getStatus() {
    return {
      running: this.isRunning,
      port: this.port,
      uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000),
      requestCount: this.requestLogs.length,
      lastRequest: this.requestLogs[0] || null
    }
  }

  public getDiagnostics() {
    return {
      status: this.getStatus(),
      pendingCatch: this.pendingCatch,
      logs: this.requestLogs
    }
  }

  public registerHandlers(): void {
    ipcMain.handle('bridge:getStatus', () => {
      return { success: true, data: this.getStatus() }
    })

    ipcMain.handle('bridge:getDiagnostics', () => {
      return { success: true, data: this.getDiagnostics() }
    })

    ipcMain.handle('bridge:getPendingCatch', () => {
      return { success: true, data: this.getPendingCatch() }
    })

    ipcMain.handle('bridge:openFolder', async () => {
      try {
        const candidates = [
          path.join(process.resourcesPath || '', 'browser-extension'),
          path.join(app.getAppPath(), 'browser-extension'),
          path.join(__dirname, '..', '..', 'browser-extension'),
          path.join(process.cwd(), 'browser-extension'),
        ]
        for (const dir of candidates) {
          if (dir && fs.existsSync(dir)) {
            await shell.openPath(dir)
            return { success: true, path: dir }
          }
        }
        return { success: false, error: 'Extension directory not found' }
      } catch (err: any) {
        return { success: false, error: err?.message || String(err) }
      }
    })
  }
}
