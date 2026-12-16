import { ipcMain, app } from 'electron'
import { execSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import getDB from '../db/schema'
import { inspectRemote } from '../engine/archiveInspector'

interface DriveInfo {
  letter: string
  name: string
  free: number
  total: number
}

interface StorageInfo {
  free: number
  total: number
  used: number
  drive: string
}

export function extractWindowsDriveLetter(drivePath: string): string {
  const trimmed = String(drivePath || '').trim()
  const directMatch = /^([A-Za-z]):/.exec(trimmed)
  if (directMatch) {
    return directMatch[1].toUpperCase()
  }
  const resolved = path.resolve(trimmed || process.cwd())
  const resolvedMatch = /^([A-Za-z]):/.exec(resolved)
  return resolvedMatch ? resolvedMatch[1].toUpperCase() : 'C'
}

export function resolveConfiguredStoragePath(
  readSetting: (key: string) => unknown,
  fallbackPath: string,
  overridePath?: string
): string {
  if (typeof overridePath === 'string' && overridePath.trim().length > 0) {
    return overridePath.trim()
  }
  for (const key of ['downloadDir', 'extractDir']) {
    const val = readSetting(key)
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim()
    }
  }
  return fallbackPath
}

function readConfiguredSettingValue(key: string): unknown {
  try {
    const db = getDB()
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
    if (!row?.value) return undefined
    try {
      return JSON.parse(row.value)
    } catch {
      return row.value
    }
  } catch {
    return undefined
  }
}

function getStorageInfoForDrive(drivePath: string): StorageInfo {
  const driveLetter = extractWindowsDriveLetter(drivePath)
  try {
    const raw = execSync(
      `powershell -NoProfile -NonInteractive -Command "Get-PSDrive ${driveLetter} | Select-Object Used,Free | ConvertTo-Json"`,
      { encoding: 'utf8', timeout: 5000 }
    )
    const parsed = JSON.parse(raw.trim())
    const free: number = Number(parsed.Free) || 0
    const used: number = Number(parsed.Used) || 0
    const total = free + used
    return { free, total, used, drive: driveLetter }
  } catch {
    // Fallback using wmic
    try {
      const wmicOut = execSync(
        `wmic logicaldisk where "DeviceID='${driveLetter}:'" get FreeSpace,Size /format:csv`,
        { encoding: 'utf8', timeout: 5000 }
      )
      const lines = wmicOut.trim().split('\n').filter((l) => l.trim() && !l.startsWith('Node'))
      if (lines.length > 0) {
        const parts = lines[0].trim().split(',')
        // CSV format: Node,FreeSpace,Size
        const free = Number(parts[1]) || 0
        const total = Number(parts[2]) || 0
        return { free, total, used: total - free, drive: driveLetter }
      }
    } catch {
      // ignore
    }
    return { free: 0, total: 0, used: 0, drive: driveLetter }
  }
}

function listWindowsDrives(): DriveInfo[] {
  try {
    const raw = execSync(
      `powershell -NoProfile -NonInteractive -Command "Get-PSDrive -PSProvider FileSystem | Select-Object Name,Description,Used,Free | ConvertTo-Json"`,
      { encoding: 'utf8', timeout: 8000 }
    )
    const parsed = JSON.parse(raw.trim())
    const drives = Array.isArray(parsed) ? parsed : [parsed]
    return drives
      .filter((d: any) => d.Name && d.Name.length === 1)
      .map((d: any) => {
        const free = Number(d.Free) || 0
        const used = Number(d.Used) || 0
        return {
          letter: String(d.Name).toUpperCase(),
          name: d.Description || `Local Disk (${d.Name}:)`,
          free,
          total: free + used,
        }
      })
  } catch {
    // Fallback using wmic
    try {
      const wmicOut = execSync(
        `wmic logicaldisk where "DriveType=3" get DeviceID,VolumeName,FreeSpace,Size /format:csv`,
        { encoding: 'utf8', timeout: 8000 }
      )
      const lines = wmicOut.trim().split('\n').filter((l) => l.trim() && !l.startsWith('Node'))
      return lines.map((line) => {
        const parts = line.trim().split(',')
        // CSV format: Node,DeviceID,FreeSpace,Size,VolumeName
        const deviceId = parts[1] || ''
        const free = Number(parts[2]) || 0
        const total = Number(parts[3]) || 0
        const name = parts[4] || `Local Disk (${deviceId})`
        return {
          letter: deviceId.replace(':', '').toUpperCase(),
          name,
          free,
          total,
        }
      })
    } catch {
      return []
    }
  }
}

export function registerStorageHandlers(): void {
  ipcMain.handle('storage:getInfo', async (_event, drivePath?: string) => {
    try {
      const targetPath = resolveConfiguredStoragePath(
        readConfiguredSettingValue,
        app.getPath('home'),
        drivePath
      )
      const data = getStorageInfoForDrive(targetPath)
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('storage:getDrives', async (_event) => {
    try {
      const data = listWindowsDrives()
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('storage:inspect', async (_event, url: string) => {
    try {
      const data = await inspectRemote(url)
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('storage:cleanCache', async (_event) => {
    try {
      const cacheDir = path.join(app.getPath('userData'), 'cache')
      if (!fs.existsSync(cacheDir)) {
        return { success: true, data: { deleted: 0, message: 'Cache directory does not exist' } }
      }

      const entries = fs.readdirSync(cacheDir)
      let deleted = 0
      let errors: string[] = []

      for (const entry of entries) {
        const fullPath = path.join(cacheDir, entry)
        try {
          const stat = fs.statSync(fullPath)
          if (stat.isDirectory()) {
            fs.rmSync(fullPath, { recursive: true, force: true })
          } else {
            fs.unlinkSync(fullPath)
          }
          deleted++
        } catch (e: any) {
          errors.push(`${entry}: ${e?.message}`)
        }
      }

      return {
        success: true,
        data: {
          deleted,
          errors: errors.length > 0 ? errors : undefined,
          message: `Deleted ${deleted} cache item(s)`,
        },
      }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })
}
