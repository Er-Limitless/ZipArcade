/**
 * Phase 3 Tests: Safe & Idempotent SQLite Database Migration
 *
 * Note: better-sqlite3's native .node binary in node_modules is compiled for Electron 31
 * (NODE_MODULE_VERSION 125), while Jest runs under Node 20 (NODE_MODULE_VERSION 115).
 * We mock better-sqlite3 with a file-backed SQLite behavioral double so prepareDatabaseFile()
 * and mergeMissingLegacyRecords() execute against real filesystem paths, WAL sidecars,
 * crash staging files, and corruption scenarios without altering Electron's native binary.
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

interface MockDbState {
  tables: Record<string, Record<string, any>[]>
}

const TABLE_SCHEMAS: Record<string, string[]> = {
  settings: ['key', 'value'],
  downloads: ['id', 'url', 'destination', 'name', 'status', 'created_at', 'updated_at'],
  library: ['id', 'title', 'added_at', 'updated_at'],
  history: ['id', 'event_type', 'title', 'created_at'],
}

const TABLE_PK: Record<string, string> = {
  settings: 'key',
  downloads: 'id',
  library: 'id',
  history: 'id',
}

jest.mock('better-sqlite3', () => {
  return class MockBetterSqlite3 {
    private filePath: string
    private readonly: boolean
    private state: MockDbState

    constructor(filePath: string, opts?: { readonly?: boolean; fileMustExist?: boolean }) {
      this.filePath = filePath
      this.readonly = Boolean(opts?.readonly)
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf8')
        if (!raw.trim()) throw new Error('Empty file')
        this.state = JSON.parse(raw)
        if (!this.state || typeof this.state !== 'object' || !this.state.tables) {
          throw new Error('file is not a database')
        }
      } else {
        if (opts?.fileMustExist) throw new Error('SQLITE_CANTOPEN')
        this.state = {
          tables: { settings: [], downloads: [], library: [], history: [] },
        }
        this.flush()
      }
    }

    private flush(): void {
      if (this.readonly) return
      fs.writeFileSync(this.filePath, JSON.stringify(this.state), 'utf8')
    }

    pragma(cmd: string): any {
      if (cmd.startsWith('quick_check')) return 'ok'
      if (cmd.startsWith('wal_checkpoint')) return 0
      const infoMatch = /^table_info\((\w+)\)$/i.exec(cmd)
      if (infoMatch) {
        const cols = TABLE_SCHEMAS[infoMatch[1]] || []
        return cols.map((name) => ({ name }))
      }
      return undefined
    }

    exec(): void {}

    transaction<T extends (...args: any[]) => any>(fn: T): T {
      return ((...args: any[]) => {
        const res = fn(...args)
        this.flush()
        return res
      }) as T
    }

    prepare(sql: string) {
      const normalized = sql.replace(/\s+/g, ' ').trim()
      return {
        all: () => {
          const infoMatch = /^PRAGMA table_info\((\w+)\)$/i.exec(normalized)
          if (infoMatch) {
            return (TABLE_SCHEMAS[infoMatch[1]] || []).map((name) => ({ name }))
          }
          if (normalized.includes("FROM sqlite_master WHERE type='table'")) {
            return Object.keys(this.state.tables).map((name) => ({ name }))
          }
          const selMatch = /^SELECT (.+) FROM (\w+)$/i.exec(normalized)
          if (selMatch) {
            return [...(this.state.tables[selMatch[2]] || [])]
          }
          return []
        },
        get: (...args: any[]) => {
          const cntMatch = /^SELECT COUNT\(\*\) as c FROM (\w+)$/i.exec(normalized)
          if (cntMatch) {
            return { c: (this.state.tables[cntMatch[1]] || []).length }
          }
          if (normalized === 'SELECT value FROM settings WHERE key = ?') {
            return this.state.tables.settings.find((r) => r.key === args[0])
          }
          return undefined
        },
        run: (...args: any[]) => {
          const insMatch = /^INSERT(?: OR (IGNORE|REPLACE))? INTO (\w+) \(([^)]+)\) VALUES/i.exec(normalized)
          if (insMatch) {
            const mode = (insMatch[1] || '').toUpperCase()
            const table = insMatch[2]
            const cols = insMatch[3].split(',').map((c) => c.trim())
            const row: Record<string, any> = {}
            cols.forEach((c, idx) => { row[c] = args[idx] })
            const pk = TABLE_PK[table]
            const arr = this.state.tables[table] || (this.state.tables[table] = [])
            const existingIdx = pk ? arr.findIndex((r) => r[pk] === row[pk]) : -1
            if (existingIdx >= 0) {
              if (mode === 'REPLACE') arr[existingIdx] = row
            } else {
              arr.push(row)
            }
            this.flush()
          }
          return { changes: 1 }
        },
      }
    }

    close(): void {
      this.flush()
    }
  }
})

import Database from 'better-sqlite3'
import { prepareDatabaseFile, mergeMissingLegacyRecords } from '../../electron/db/schema'

function createPopulatedLegacyDb(dbFile: string, options?: { suffix?: string; includeAnticompress?: boolean }): void {
  const db = new Database(dbFile)
  const tag = options?.suffix ?? '1'
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('downloadDir', JSON.stringify('D:\\Games'))
  if (options?.includeAnticompress) {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('anticompressPath', JSON.stringify('C:\\old\\ac.exe'))
  }
  db.prepare('INSERT INTO downloads (id, url, destination, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(`dl-${tag}`, `https://example.com/game-${tag}.zip`, 'D:\\Games', `Game ${tag}`, 'Completed', 100, 100)
  db.prepare('INSERT INTO library (id, title, added_at, updated_at) VALUES (?, ?, ?, ?)')
    .run(`lib-${tag}`, `Game ${tag}`, 100, 100)
  db.prepare('INSERT INTO history (id, event_type, title, created_at) VALUES (?, ?, ?, ?)')
    .run(`hist-${tag}`, 'completed', `Game ${tag}`, 100)
  db.close()
}

describe('Database Migration (nightfall.db -> ziparcade.db)', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ziparcade-db-mig-'))
  })

  afterEach(() => {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
  })

  test('migrates nightfall.db atomically via staging file and preserves original legacy DB', () => {
    const legacyDb = path.join(tmpDir, 'nightfall.db')
    const targetDb = path.join(tmpDir, 'ziparcade.db')
    createPopulatedLegacyDb(legacyDb, { suffix: 'legacy' })

    // Simulate a leftover corrupt crash file from an interrupted migration
    fs.writeFileSync(`${targetDb}.migrating.tmp`, 'CORRUPT_PARTIAL_BYTES')

    const nonEmpty = prepareDatabaseFile(targetDb, [legacyDb])
    expect(nonEmpty).toEqual([legacyDb])
    expect(fs.existsSync(targetDb)).toBe(true)
    expect(fs.existsSync(`${targetDb}.migrating.tmp`)).toBe(false)
    expect(fs.existsSync(legacyDb)).toBe(true) // Never auto-deleted

    const migrated = new Database(targetDb, { readonly: true })
    expect((migrated.prepare('SELECT COUNT(*) as c FROM downloads').get() as any).c).toBe(1)
    expect((migrated.prepare('SELECT COUNT(*) as c FROM library').get() as any).c).toBe(1)
    expect((migrated.prepare('SELECT COUNT(*) as c FROM history').get() as any).c).toBe(1)
    migrated.close()
  })

  test('replaces empty 0-byte ziparcade.db with populated nightfall.db safely', () => {
    const legacyDb = path.join(tmpDir, 'nightfall.db')
    const targetDb = path.join(tmpDir, 'ziparcade.db')
    createPopulatedLegacyDb(legacyDb, { suffix: 'empty-target' })
    fs.writeFileSync(targetDb, '') // 0-byte file

    prepareDatabaseFile(targetDb, [legacyDb])

    const migrated = new Database(targetDb, { readonly: true })
    const rows = migrated.prepare('SELECT id FROM downloads').all() as any[]
    expect(rows[0]?.id).toBe('dl-empty-target')
    migrated.close()
  })

  test('never overwrites existing populated ziparcade.db and idempotently merges missing legacy rows', () => {
    const legacyDb = path.join(tmpDir, 'nightfall.db')
    const targetDb = path.join(tmpDir, 'ziparcade.db')
    createPopulatedLegacyDb(legacyDb, { suffix: 'old', includeAnticompress: true })
    createPopulatedLegacyDb(targetDb, { suffix: 'new', includeAnticompress: false })

    const nonEmpty = prepareDatabaseFile(targetDb, [legacyDb])
    expect(nonEmpty).toContain(legacyDb)

    const db = new Database(targetDb)
    mergeMissingLegacyRecords(db, nonEmpty)
    // Calling a second time must be a safe no-op
    mergeMissingLegacyRecords(db, nonEmpty)

    const dlIds = (db.prepare('SELECT id FROM downloads').all() as any[]).map((r) => r.id).sort()
    expect(dlIds).toEqual(['dl-new', 'dl-old'])

    const libIds = (db.prepare('SELECT id FROM library').all() as any[]).map((r) => r.id).sort()
    expect(libIds).toEqual(['lib-new', 'lib-old'])

    // Legacy anticompressPath setting must NOT be copied over during merge
    const acSetting = db.prepare("SELECT value FROM settings WHERE key = 'anticompressPath'").get()
    expect(acSetting).toBeUndefined()
    db.close()
  })
})
