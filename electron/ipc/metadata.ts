import { ipcMain } from 'electron'
import { recognizeFromUrl, searchGames, getGameDetails } from '../engine/metadata/index'
import { adapters } from '../engine/adapters'

export function registerMetadataHandlers(): void {
  ipcMain.handle('adapters:resolve', async (_event, url: string) => {
    try {
      const data = await adapters.resolveUrl(url)
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('metadata:recognize', async (_event, url: string, hints?: { filename?: string; pageUrl?: string; pageTitle?: string }) => {
    try {
      const data = await recognizeFromUrl(url, hints)
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('metadata:search', async (_event, query: string) => {
    try {
      const data = await searchGames(query)
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('metadata:getGame', async (_event, id: string, provider: string) => {
    try {
      const data = await getGameDetails(id, provider)
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('metadata:getHltb', async (_event, gameName: string) => {
    try {
      const { getGameHltb } = await import('../engine/metadata/index')
      const data = await getGameHltb(gameName)
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })
}
