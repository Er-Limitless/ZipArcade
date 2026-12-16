import { ipcMain, shell, dialog } from 'electron'
import fs from 'fs'
import crypto from 'crypto'
import getDB from '../db/schema'

export function registerLibraryHandlers(): void {
  ipcMain.handle('library:getAll', async (_event) => {
    try {
      const db = getDB()
      const rows = db.prepare('SELECT * FROM library ORDER BY added_at DESC').all() as any[]
      const data = rows.map((row) => ({
        ...row,
        coverUrl: row.cover_url,
        backgroundUrl: row.background_url,
        shortDescription: row.short_description,
        releaseDate: row.release_date,
        installPath: row.install_path,
        exePath: row.exe_path,
        installSize: row.install_size || row.size_bytes || 0,
        sizeBytes: row.size_bytes || row.install_size || 0,
        totalPlayedSeconds: row.total_played_seconds || row.playtime_seconds || 0,
        lastPlayed: row.last_played,
        addedAt: row.added_at,
        updatedAt: row.updated_at,
        screenshots: row.screenshots ? JSON.parse(row.screenshots) : [],
        genres: row.genres ? JSON.parse(row.genres) : [],
        platforms: row.platforms ? JSON.parse(row.platforms) : [],
        tags: row.tags ? JSON.parse(row.tags) : [],
      }))
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('library:get', async (_event, id: string) => {
    try {
      const db = getDB()
      const row = db.prepare('SELECT * FROM library WHERE id = ?').get(id) as any
      if (!row) return { success: false, error: 'Game not found' }
      const data = {
        ...row,
        coverUrl: row.cover_url,
        backgroundUrl: row.background_url,
        shortDescription: row.short_description,
        releaseDate: row.release_date,
        installPath: row.install_path,
        exePath: row.exe_path,
        installSize: row.install_size || row.size_bytes || 0,
        sizeBytes: row.size_bytes || row.install_size || 0,
        totalPlayedSeconds: row.total_played_seconds || row.playtime_seconds || 0,
        lastPlayed: row.last_played,
        addedAt: row.added_at,
        updatedAt: row.updated_at,
        screenshots: row.screenshots ? JSON.parse(row.screenshots) : [],
        genres: row.genres ? JSON.parse(row.genres) : [],
        platforms: row.platforms ? JSON.parse(row.platforms) : [],
        tags: row.tags ? JSON.parse(row.tags) : [],
      }
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('library:add', async (_event, game: Record<string, any>) => {
    try {
      const db = getDB()
      const id = game.id || crypto.randomUUID()
      const now = Math.floor(Date.now() / 1000)

      const entry = {
        id,
        title: game.title ?? '',
        cover_url: game.cover_url ?? game.coverUrl ?? null,
        background_url: game.background_url ?? game.backgroundUrl ?? null,
        screenshots: JSON.stringify(Array.isArray(game.screenshots) ? game.screenshots : []),
        description: game.description ?? null,
        short_description: game.short_description ?? game.shortDescription ?? null,
        genres: JSON.stringify(Array.isArray(game.genres) ? game.genres : []),
        developer: game.developer ?? null,
        publisher: game.publisher ?? null,
        release_date: game.release_date ?? game.releaseDate ?? null,
        platforms: JSON.stringify(Array.isArray(game.platforms) ? game.platforms : []),
        tags: JSON.stringify(Array.isArray(game.tags) ? game.tags : []),
        install_path: game.install_path ?? game.installPath ?? null,
        exe_path: game.exe_path ?? game.exePath ?? null,
        version: game.version ?? '1.0',
        status: game.status ?? 'installed',
        download_id: game.download_id ?? game.downloadId ?? null,
        size_bytes: game.size_bytes ?? game.install_size ?? game.installSize ?? 0,
        install_size: game.install_size ?? game.installSize ?? game.size_bytes ?? 0,
        playtime_seconds: game.playtime_seconds ?? game.total_played_seconds ?? game.totalPlayedSeconds ?? 0,
        total_played_seconds: game.total_played_seconds ?? game.totalPlayedSeconds ?? game.playtime_seconds ?? 0,
        last_played: game.last_played ?? game.lastPlayed ?? null,
        steam_id: game.steam_id ?? game.steamId ?? null,
        rawg_id: game.rawg_id ?? game.rawgId ?? null,
        igdb_id: game.igdb_id ?? game.igdbId ?? null,
        website_url: game.website_url ?? game.websiteUrl ?? null,
        provider: game.provider ?? 'manual',
        added_at: now,
        updated_at: now,
      }

      db.prepare(`
        INSERT INTO library (
          id, title, cover_url, background_url, screenshots, description, short_description,
          genres, developer, publisher, release_date, platforms, tags,
          install_path, exe_path, version, status, download_id,
          size_bytes, install_size, playtime_seconds, total_played_seconds, last_played,
          steam_id, rawg_id, igdb_id, website_url, provider, added_at, updated_at
        ) VALUES (
          @id, @title, @cover_url, @background_url, @screenshots, @description, @short_description,
          @genres, @developer, @publisher, @release_date, @platforms, @tags,
          @install_path, @exe_path, @version, @status, @download_id,
          @size_bytes, @install_size, @playtime_seconds, @total_played_seconds, @last_played,
          @steam_id, @rawg_id, @igdb_id, @website_url, @provider, @added_at, @updated_at
        )
      `).run(entry)

      return { success: true, data: { id } }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('library:update', async (_event, id: string, data: Record<string, any>) => {
    try {
      const db = getDB()
      const now = Math.floor(Date.now() / 1000)

      const safeData: Record<string, any> = {}
      const colMap: Record<string, string> = {
        exePath: 'exe_path',
        installPath: 'install_path',
        coverUrl: 'cover_url',
        backgroundUrl: 'background_url',
        shortDescription: 'short_description',
        releaseDate: 'release_date',
        installSize: 'install_size',
        sizeBytes: 'size_bytes',
        totalPlayedSeconds: 'total_played_seconds',
        lastPlayed: 'last_played',
      }
      for (const [k, v] of Object.entries(data)) {
        const dbCol = colMap[k] || k
        if (['screenshots', 'genres', 'platforms', 'tags'].includes(dbCol)) {
          safeData[dbCol] = Array.isArray(v) ? JSON.stringify(v) : v
        } else {
          safeData[dbCol] = v
        }
      }
      safeData.updated_at = now

      const setClauses = Object.keys(safeData)
        .map((k) => `${k} = @${k}`)
        .join(', ')

      db.prepare(`UPDATE library SET ${setClauses} WHERE id = @id`).run({ ...safeData, id })

      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('library:remove', async (_event, id: string) => {
    try {
      const db = getDB()
      db.prepare('DELETE FROM library WHERE id = ?').run(id)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('library:launch', async (_event, id: string) => {
    try {
      const db = getDB()
      const game = db.prepare('SELECT * FROM library WHERE id = ?').get(id) as any
      if (!game) return { success: false, error: 'Game not found' }
      if (!game.exe_path) return { success: false, error: 'No executable path set for this game' }
      if (!fs.existsSync(game.exe_path)) {
        return { success: false, error: `Executable not found: ${game.exe_path}` }
      }

      const errMsg = await shell.openPath(game.exe_path)
      if (errMsg) return { success: false, error: errMsg }

      const now = Math.floor(Date.now() / 1000)
      db.prepare('UPDATE library SET last_played = @last_played, updated_at = @updated_at WHERE id = @id').run({
        last_played: now,
        updated_at: now,
        id,
      })

      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('library:selectExe', async (_event, id: string) => {
    try {
      const db = getDB()
      const game = db.prepare('SELECT * FROM library WHERE id = ?').get(id) as any
      if (!game) return { success: false, error: 'Game not found' }

      const result = await dialog.showOpenDialog({
        title: 'Select Game Executable',
        defaultPath: game.install_path ?? undefined,
        filters: [{ name: 'Executables', extensions: ['exe'] }],
        properties: ['openFile'],
      })

      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, error: 'Cancelled' }
      }

      const exePath = result.filePaths[0]
      const now = Math.floor(Date.now() / 1000)
      db.prepare('UPDATE library SET exe_path = @exe_path, updated_at = @updated_at WHERE id = @id').run({
        exe_path: exePath,
        updated_at: now,
        id,
      })

      return { success: true, data: { exe_path: exePath } }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('library:verifyPath', async (_event, id: string) => {
    try {
      const db = getDB()
      const game = db.prepare('SELECT * FROM library WHERE id = ?').get(id) as any
      if (!game) return { success: false, error: 'Game not found' }

      const installExists = game.install_path ? fs.existsSync(game.install_path) : false
      const exeExists = game.exe_path ? fs.existsSync(game.exe_path) : false

      return { success: true, data: { installExists, exeExists } }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })
}
