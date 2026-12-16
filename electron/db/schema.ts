import Database from 'better-sqlite3'
import path from 'path'
import { app } from 'electron'
import fs from 'fs'
import os from 'os'
import crypto from 'crypto'

let db: Database.Database

export function getDB(): Database.Database {
  if (!db) throw new Error('Database not initialized. Call initDB() first.')
  return db
}

interface SqliteInspection {
  valid: boolean
  hasUserData: boolean
  totalRows: number
}

function inspectSqliteFile(filePath: string): SqliteInspection {
  if (!fs.existsSync(filePath)) {
    return { valid: false, hasUserData: false, totalRows: 0 }
  }
  try {
    const stat = fs.statSync(filePath)
    if (stat.size === 0) {
      return { valid: false, hasUserData: false, totalRows: 0 }
    }
  } catch {
    return { valid: false, hasUserData: false, totalRows: 0 }
  }

  let ro: Database.Database | null = null
  let snapshotPath: string | null = null
  try {
    const walPath = `${filePath}-wal`
    const hasWalData = fs.existsSync(walPath) && fs.statSync(walPath).size > 0
    if (hasWalData) {
      // Snapshot DB + WAL/SHM to temp so uncheckpointed WAL frames are safely readable without modifying source
      snapshotPath = path.join(os.tmpdir(), `za-inspect-${crypto.randomUUID()}.db`)
      fs.copyFileSync(filePath, snapshotPath)
      for (const suffix of ['-wal', '-shm']) {
        const sc = `${filePath}${suffix}`
        if (fs.existsSync(sc)) fs.copyFileSync(sc, `${snapshotPath}${suffix}`)
      }
      const snapDb = new Database(snapshotPath)
      try {
        snapDb.pragma('wal_checkpoint(TRUNCATE)')
      } finally {
        snapDb.close()
      }
      ro = new Database(snapshotPath, { readonly: true, fileMustExist: true })
    } else {
      ro = new Database(filePath, { readonly: true, fileMustExist: true })
    }
    const quick = ro.pragma('quick_check', { simple: true }) as string
    if (String(quick).toLowerCase() !== 'ok') {
      return { valid: false, hasUserData: false, totalRows: 0 }
    }
    const tables = ro
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r: any) => String(r.name))

    let downloadsCount = 0
    let libraryCount = 0
    let historyCount = 0
    let settingsCount = 0

    if (tables.includes('downloads')) {
      downloadsCount = (ro.prepare('SELECT COUNT(*) as c FROM downloads').get() as any)?.c ?? 0
    }
    if (tables.includes('library')) {
      libraryCount = (ro.prepare('SELECT COUNT(*) as c FROM library').get() as any)?.c ?? 0
    }
    if (tables.includes('history')) {
      historyCount = (ro.prepare('SELECT COUNT(*) as c FROM history').get() as any)?.c ?? 0
    }
    if (tables.includes('settings')) {
      settingsCount = (ro.prepare('SELECT COUNT(*) as c FROM settings').get() as any)?.c ?? 0
    }

    const totalRows = downloadsCount + libraryCount + historyCount + settingsCount
    const hasUserData = downloadsCount > 0 || libraryCount > 0 || historyCount > 0
    return { valid: true, hasUserData, totalRows }
  } catch {
    return { valid: false, hasUserData: false, totalRows: 0 }
  } finally {
    try { ro?.close() } catch {}
    if (snapshotPath) cleanupTempMigrationFiles(snapshotPath)
  }
}

function cleanupTempMigrationFiles(tmpPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${tmpPath}${suffix}`
    if (fs.existsSync(p)) {
      try { fs.unlinkSync(p) } catch {}
    }
  }
}

/**
 * Safely migrates legacy Nightfall / ZipArchive SQLite databases to `dbPath`.
 * - Atomic staging copy + WAL checkpoint + PRAGMA quick_check prevents corruption on crash.
 * - Never overwrites an existing database containing user data.
 * - Preserves original legacy database files until verified.
 */
export function prepareDatabaseFile(dbPath: string, legacyCandidates: string[]): string[] {
  const tmpPath = `${dbPath}.migrating.tmp`
  cleanupTempMigrationFiles(tmpPath)

  const currentStatus = inspectSqliteFile(dbPath)
  const resolvedDest = path.resolve(dbPath).toLowerCase()

  const seenCandidates = new Set<string>()
  const uniqueLegacyCandidates = legacyCandidates.filter((p) => {
    const resolved = path.resolve(p)
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved
    if (key === resolvedDest || seenCandidates.has(key)) return false
    seenCandidates.add(key)
    return true
  })

  const validLegacy = uniqueLegacyCandidates
    .map((p) => ({ path: p, info: inspectSqliteFile(p) }))
    .filter((item) => item.info.valid && item.info.totalRows > 0)

  // Sort candidates prioritizing those with actual user data (downloads/library/history)
  validLegacy.sort((a, b) => {
    if (a.info.hasUserData !== b.info.hasUserData) return a.info.hasUserData ? -1 : 1
    return b.info.totalRows - a.info.totalRows
  })

  // Only copy-replace if target DB is missing, corrupt, or has zero user data
  if (!currentStatus.valid || (!currentStatus.hasUserData && currentStatus.totalRows === 0)) {
    for (const candidate of validLegacy) {
      try {
        fs.copyFileSync(candidate.path, tmpPath)
        for (const suffix of ['-wal', '-shm']) {
          const sidecar = `${candidate.path}${suffix}`
          if (fs.existsSync(sidecar)) {
            fs.copyFileSync(sidecar, `${tmpPath}${suffix}`)
          }
        }

        // Consolidate WAL frames and verify integrity before committing
        const checkDb = new Database(tmpPath)
        try {
          checkDb.pragma('wal_checkpoint(TRUNCATE)')
          const check = checkDb.pragma('quick_check', { simple: true }) as string
          if (String(check).toLowerCase() !== 'ok') {
            throw new Error(`Integrity check failed: ${check}`)
          }
        } finally {
          checkDb.close()
        }

        for (const suffix of ['-wal', '-shm']) {
          const p = `${tmpPath}${suffix}`
          if (fs.existsSync(p)) {
            try { fs.unlinkSync(p) } catch {}
          }
        }

        if (fs.existsSync(dbPath)) {
          const backupEmpty = `${dbPath}.empty.bak`
          try {
            if (fs.existsSync(backupEmpty)) fs.unlinkSync(backupEmpty)
            fs.renameSync(dbPath, backupEmpty)
          } catch {}
        }

        fs.renameSync(tmpPath, dbPath)
        console.log(`[DB] Migrated legacy database from: ${candidate.path}`)
        break
      } catch (err) {
        console.warn(`[DB] Failed migrating candidate ${candidate.path}:`, err)
        cleanupTempMigrationFiles(tmpPath)
      }
    }
  }

  return validLegacy.filter((v) => v.info.hasUserData).map((v) => v.path)
}

/**
 * Merges any missing records from legacy databases if both old and new DBs existed independently.
 * Idempotent: tracks merged legacy files in the `settings` table.
 */
export function mergeMissingLegacyRecords(targetDb: Database.Database, legacyPaths: string[]): void {
  const mergeTables = ['settings', 'downloads', 'library', 'history'] as const

  for (const legacyPath of legacyPaths) {
    if (!fs.existsSync(legacyPath)) continue
    const markerKey = `legacy_db_merged_${crypto.createHash('sha1').update(path.resolve(legacyPath)).digest('hex').slice(0, 12)}`
    const already = targetDb.prepare('SELECT value FROM settings WHERE key = ?').get(markerKey)
    if (already) continue

    let src: Database.Database | null = null
    let mergeSnap: string | null = null
    try {
      const walPath = `${legacyPath}-wal`
      if (fs.existsSync(walPath) && fs.statSync(walPath).size > 0) {
        mergeSnap = path.join(os.tmpdir(), `za-merge-${crypto.randomUUID()}.db`)
        fs.copyFileSync(legacyPath, mergeSnap)
        for (const suffix of ['-wal', '-shm']) {
          const sc = `${legacyPath}${suffix}`
          if (fs.existsSync(sc)) fs.copyFileSync(sc, `${mergeSnap}${suffix}`)
        }
        const snapDb = new Database(mergeSnap)
        try {
          snapDb.pragma('wal_checkpoint(TRUNCATE)')
        } finally {
          snapDb.close()
        }
        src = new Database(mergeSnap, { readonly: true, fileMustExist: true })
      } else {
        src = new Database(legacyPath, { readonly: true, fileMustExist: true })
      }
      const srcTables = new Set(
        src.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => String(r.name))
      )

      const runMerge = targetDb.transaction(() => {
        for (const table of mergeTables) {
          if (!srcTables.has(table)) continue
          const targetCols = (targetDb.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => String(c.name))
          const srcCols = new Set((src!.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => String(c.name)))
          const commonCols = targetCols.filter((c) => srcCols.has(c))
          if (commonCols.length === 0) continue

          const colList = commonCols.join(', ')
          const placeholders = commonCols.map(() => '?').join(', ')
          const insertStmt = targetDb.prepare(`INSERT OR IGNORE INTO ${table} (${colList}) VALUES (${placeholders})`)
          const rows = src!.prepare(`SELECT ${colList} FROM ${table}`).all() as Record<string, any>[]
          for (const row of rows) {
            if (table === 'settings' && row.key === 'anticompressPath') continue
            insertStmt.run(...commonCols.map((c) => row[c]))
          }
        }
        targetDb.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(markerKey, JSON.stringify(true))
      })

      runMerge()
      console.log(`[DB] Merged missing legacy rows from: ${legacyPath}`)
    } catch (err) {
      console.warn(`[DB] Skipping non-critical legacy merge from ${legacyPath}:`, err)
    } finally {
      try { src?.close() } catch {}
      if (mergeSnap) cleanupTempMigrationFiles(mergeSnap)
    }
  }
}

export function initDB(): void {
  const dataDir = app.getPath('userData')
  const appDataDir = app.getPath('appData')
  fs.mkdirSync(dataDir, { recursive: true })
  const dbPath = path.join(dataDir, 'ziparcade.db')

  const legacyCandidates = [
    path.join(dataDir, 'nightfall.db'),
    path.join(appDataDir, 'zip-arcade', 'ziparcade.db'),
    path.join(appDataDir, 'nightfall', 'nightfall.db'),
    path.join(appDataDir, 'Nightfall', 'nightfall.db'),
    path.join(appDataDir, 'ZipArchive', 'ziparchive.db'),
  ]

  const nonEmptyLegacy = prepareDatabaseFile(dbPath, legacyCandidates)

  db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('synchronous = NORMAL')

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS downloads (
      id TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      destination TEXT NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Queued',
      game_id TEXT,
      game_title TEXT,
      cover_url TEXT,
      background_url TEXT,
      payload_bytes INTEGER,
      download_bytes INTEGER,
      downloaded_bytes INTEGER DEFAULT 0,
      verified_bytes INTEGER DEFAULT 0,
      active_bytes INTEGER DEFAULT 0,
      files_count INTEGER,
      estimate_source TEXT DEFAULT 'unknown',
      estimate_note TEXT DEFAULT '',
      percent REAL DEFAULT 0.0,
      speed_mbps REAL DEFAULT 0.0,
      eta_seconds INTEGER,
      message TEXT DEFAULT '',
      pause_requested INTEGER DEFAULT 0,
      free_space_at_start INTEGER,
      workers INTEGER DEFAULT 8,
      sha256 TEXT,
      source_domain TEXT,
      queue_position INTEGER DEFAULT 0,
      created_at REAL NOT NULL,
      updated_at REAL NOT NULL,
      completed_at REAL
    );

    CREATE INDEX IF NOT EXISTS idx_downloads_status ON downloads(status);
    CREATE INDEX IF NOT EXISTS idx_downloads_queue_position ON downloads(queue_position);
    CREATE INDEX IF NOT EXISTS idx_downloads_created_at ON downloads(created_at DESC);

    CREATE TABLE IF NOT EXISTS library (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      cover_url TEXT,
      background_url TEXT,
      icon_url TEXT,
      screenshots TEXT,
      description TEXT,
      short_description TEXT,
      genres TEXT,
      developer TEXT,
      publisher TEXT,
      release_date TEXT,
      platforms TEXT,
      install_path TEXT,
      exe_path TEXT,
      version TEXT,
      status TEXT DEFAULT 'installed',
      download_id TEXT,
      igdb_id TEXT,
      steam_id TEXT,
      rawg_id TEXT,
      playtime_main REAL,
      playtime_main_extra REAL,
      playtime_completionist REAL,
      total_played_seconds INTEGER DEFAULT 0,
      playtime_seconds INTEGER DEFAULT 0,
      last_played REAL,
      install_size INTEGER DEFAULT 0,
      size_bytes INTEGER DEFAULT 0,
      metadata_source TEXT,
      provider TEXT DEFAULT 'manual',
      website_url TEXT,
      tags TEXT,
      custom_notes TEXT,
      added_at REAL NOT NULL,
      updated_at REAL NOT NULL,
      FOREIGN KEY (download_id) REFERENCES downloads(id)
    );

    CREATE INDEX IF NOT EXISTS idx_library_title ON library(title);
    CREATE INDEX IF NOT EXISTS idx_library_last_played ON library(last_played DESC);
    CREATE INDEX IF NOT EXISTS idx_library_added_at ON library(added_at DESC);

    CREATE TABLE IF NOT EXISTS history (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      download_id TEXT,
      library_id TEXT,
      title TEXT NOT NULL,
      message TEXT,
      details TEXT,
      created_at REAL NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_history_created_at ON history(created_at DESC);
    
    CREATE TABLE IF NOT EXISTS metadata_cache (
      cache_key TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      data TEXT NOT NULL,
      cached_at REAL NOT NULL,
      expires_at REAL NOT NULL
    );
  `)

  // Safe migrations for existing SQLite databases
  const migrations = [
    'ALTER TABLE library ADD COLUMN size_bytes INTEGER DEFAULT 0',
    'ALTER TABLE library ADD COLUMN playtime_seconds INTEGER DEFAULT 0',
    'ALTER TABLE library ADD COLUMN website_url TEXT',
    'ALTER TABLE library ADD COLUMN provider TEXT DEFAULT "manual"',
    'ALTER TABLE library ADD COLUMN install_size INTEGER DEFAULT 0',
    'ALTER TABLE library ADD COLUMN total_played_seconds INTEGER DEFAULT 0',
    'ALTER TABLE library ADD COLUMN trailer_url TEXT',
    'ALTER TABLE downloads ADD COLUMN files_count INTEGER',
    'ALTER TABLE downloads ADD COLUMN sha256 TEXT',
    'ALTER TABLE downloads ADD COLUMN trailer_url TEXT',
    'ALTER TABLE downloads ADD COLUMN verified_bytes INTEGER DEFAULT 0',
    'ALTER TABLE downloads ADD COLUMN active_bytes INTEGER DEFAULT 0',
  ]
  for (const sql of migrations) {
    try {
      db.exec(sql)
    } catch {}
  }

  if (nonEmptyLegacy.length > 0) {
    mergeMissingLegacyRecords(db, nonEmptyLegacy)
  }

  // Migrate interrupted downloads
  db.prepare(`
    UPDATE downloads 
    SET status = 'Interrupted', 
        message = 'App was closed while this download was active. Resume to continue.',
        updated_at = ?
    WHERE status IN ('Downloading', 'Pausing', 'Inspecting', 'Starting')
  `).run(Date.now() / 1000)
  
  console.log('[DB] Initialized at:', dbPath)
}

export function addHistoryEvent(
  eventType: string,
  title: string,
  message: string,
  downloadId?: string,
  libraryId?: string,
  details?: object
): void {
  try {
    const db = getDB()
    db.prepare(`
      INSERT INTO history (id, event_type, download_id, library_id, title, message, details, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      eventType,
      downloadId || null,
      libraryId || null,
      title,
      message,
      details ? JSON.stringify(details) : null,
      Date.now() / 1000
    )
  } catch (e) {
    console.error('[DB] Failed to add history event:', e)
  }
}

export default getDB

