import { ipcMain, app } from 'electron'
import path from 'path'
import getDB from '../db/schema'
import type { DownloadEngine } from '../engine/downloader'

const defaultGameDir = path.join(app.getPath('home'), 'Games')

const DEFAULTS: Record<string, any> = {
  downloadDir: defaultGameDir,
  extractDir: defaultGameDir,
  maxConcurrent: 2,
  bandwidthLimit: 0,
  defaultWorkers: 16,
  keepArchive: false,
  autoExtract: true,
  resumeOnStartup: true,
  autoResumeInterrupted: false,
  autoResumeDelaySeconds: 15,
  autoCaptureEnabled: true,
  autoCaptureUpdatedAt: 0,
  notificationsEnabled: true,
  soundEnabled: false,
  theme: 'dark',
  accentColor: '#4F8EF7',
  animationLevel: 'full',
  artworkQuality: 'high',
  lowSpaceWarningGB: 5,
  hashVerification: false,
  rawgApiKey: '',
  cacheDir: path.join(app.getPath('userData'), 'cache'),
  tempDir: path.join(app.getPath('userData'), 'temp'),
}

export interface AutoCaptureState {
  enabled: boolean
  updatedAt: number
}

export interface SettingsHandlerOptions {
  onAutoCaptureChanged?: (state: AutoCaptureState) => void
}

export function readAutoCaptureState(): AutoCaptureState {
  try {
    const db = getDB()
    const enabledRow = db.prepare('SELECT value FROM settings WHERE key = ?').get('autoCaptureEnabled') as { value: string } | undefined
    const tsRow = db.prepare('SELECT value FROM settings WHERE key = ?').get('autoCaptureUpdatedAt') as { value: string } | undefined
    const enabled = enabledRow ? Boolean(JSON.parse(enabledRow.value)) : DEFAULTS.autoCaptureEnabled
    const updatedAt = tsRow ? Number(JSON.parse(tsRow.value)) || 0 : 0
    return { enabled, updatedAt }
  } catch {
    return { enabled: true, updatedAt: 0 }
  }
}

export function writeAutoCaptureState(enabled: boolean, updatedAt?: number): AutoCaptureState {
  const normalizedEnabled = Boolean(enabled)
  const ts = typeof updatedAt === 'number' && Number.isFinite(updatedAt) && updatedAt > 0
    ? updatedAt
    : Date.now()
  const db = getDB()
  const stmt = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
  stmt.run('autoCaptureEnabled', JSON.stringify(normalizedEnabled))
  stmt.run('autoCaptureUpdatedAt', JSON.stringify(ts))
  return { enabled: normalizedEnabled, updatedAt: ts }
}

function readAllSettings(): Record<string, any> {
  const db = getDB()
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]
  const stored: Record<string, any> = {}
  for (const row of rows) {
    if (row.key === 'anticompressPath') continue
    try {
      stored[row.key] = JSON.parse(row.value)
    } catch {
      stored[row.key] = row.value
    }
  }
  return { ...DEFAULTS, ...stored }
}

function insertDefaults(): void {
  const db = getDB()
  const insert = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
  const insertMany = db.transaction((entries: [string, any][]) => {
    for (const [key, value] of entries) {
      insert.run(key, JSON.stringify(value))
    }
  })
  insertMany(Object.entries(DEFAULTS))
}

export function registerSettingsHandlers(engine?: DownloadEngine, options?: SettingsHandlerOptions): void {
  ipcMain.handle('settings:get', async (_event) => {
    try {
      const data = readAllSettings()
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('settings:set', async (_event, key: string, value: any) => {
    try {
      const db = getDB()
      if (key === 'autoCaptureEnabled') {
        const next = writeAutoCaptureState(Boolean(value), Date.now())
        options?.onAutoCaptureChanged?.(next)
        return { success: true }
      }

      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value))
      if (key === 'downloadDir') {
        db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('extractDir', JSON.stringify(value))
      } else if (key === 'extractDir') {
        db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('downloadDir', JSON.stringify(value))
      }

      if (engine && (key === 'autoResumeInterrupted' || key === 'autoResumeDelaySeconds')) {
        engine.onAutoResumeSettingChanged(readAllSettings().autoResumeInterrupted)
      }

      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('settings:reset', async (_event) => {
    try {
      const db = getDB()
      db.prepare('DELETE FROM settings').run()
      insertDefaults()
      const resetCapture = writeAutoCaptureState(DEFAULTS.autoCaptureEnabled, Date.now())
      const data = readAllSettings()
      if (engine) {
        engine.onAutoResumeSettingChanged(data.autoResumeInterrupted)
      }
      options?.onAutoCaptureChanged?.(resetCapture)
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })
}
