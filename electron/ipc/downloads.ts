import { ipcMain, shell } from 'electron'
import path from 'path'
import { DownloadEngine } from '../engine/downloader'
import { inspectRemote } from '../engine/archiveInspector'

export function registerDownloadHandlers(engine: DownloadEngine): void {
  ipcMain.handle('downloads:add', async (_event, url: string, destination: string, gameName: string, metadata?: any) => {
    try {
      const data = await engine.addJob(url, destination, gameName, metadata)
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:start', async (_event, jobId: string) => {
    try {
      await engine.startJob(jobId)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:pause', async (_event, jobId: string) => {
    try {
      await engine.pauseJob(jobId)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:resume', async (_event, jobId: string, force?: boolean) => {
    try {
      await engine.resumeJob(jobId, Boolean(force))
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:cancel', async (_event, jobId: string) => {
    try {
      await engine.cancelJob(jobId)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:remove', async (_event, jobId: string, deleteFiles: boolean) => {
    try {
      await engine.removeJob(jobId, deleteFiles)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:retry', async (_event, jobId: string, restartFromScratch?: boolean) => {
    try {
      await engine.retryJob(jobId, restartFromScratch)
      await engine.startJob(jobId)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:reorder', async (_event, jobId: string, direction: 'up' | 'down') => {
    try {
      await engine.reorderJob(jobId, direction)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:prioritize', async (_event, jobId: string) => {
    try {
      await engine.prioritizeJob(jobId)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:getAll', async (_event) => {
    try {
      const jobs = engine.getAll()
      const data = jobs.map((job: any) => {
        const { _zipExtractor, _abortController, _interruptedByWatchdog, ...rest } = job
        return rest
      })
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:getActive', async (_event) => {
    try {
      const data = engine.getActive()
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:pauseAll', async (_event) => {
    try {
      await engine.pauseAll()
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:resumeAll', async (_event) => {
    try {
      await engine.resumeAll()
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:clearCompleted', async (_event) => {
    try {
      await engine.clearCompleted()
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:openFolder', async (_event, jobId: string) => {
    try {
      const jobs = engine.getAll()
      const job = jobs.find((j: any) => j.id === jobId)
      if (!job) {
        return { success: false, error: 'Job not found' }
      }
      const destination: string = job.destination
      const fs = require('fs')
      if (fs.existsSync(destination)) {
        await shell.openPath(destination)
      } else {
        await shell.openPath(path.dirname(destination))
      }
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:getHash', async (_event, jobId: string) => {
    try {
      const data = await engine.computeHash(jobId)
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })

  ipcMain.handle('downloads:inspect', async (_event, url: string, referrer?: string) => {
    try {
      const data = await inspectRemote(url, referrer)
      return { success: true, data }
    } catch (err: any) {
      return { success: false, error: err?.message ?? String(err) }
    }
  })
}
