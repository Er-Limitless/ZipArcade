import { ipcMain, app, Notification } from 'electron'
import { exec } from 'child_process'

export type CompletionAction = 'nothing' | 'sleep' | 'shutdown' | 'quit'

let shutdownTimer: NodeJS.Timeout | null = null

export function executeCompletionAction(action: CompletionAction): void {
  if (action === 'nothing') return

  if (action === 'quit') {
    if (Notification.isSupported()) {
      new Notification({
        title: 'Zip Arcade Downloads Finished',
        body: 'All downloads complete. Closing Zip Arcade.',
      }).show()
    }
    setTimeout(() => {
      app.quit()
    }, 2000)
    return
  }

  if (action === 'sleep') {
    if (Notification.isSupported()) {
      new Notification({
        title: 'Zip Arcade Downloads Finished',
        body: 'All downloads complete. Putting PC to sleep in 10 seconds...',
      }).show()
    }
    setTimeout(() => {
      exec('rundll32.exe powrprof.dll,SetSuspendState 0,1,0', (err) => {
        if (err) {
          // PowerShell fallback
          exec('powershell -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState([System.Windows.Forms.PowerState]::Suspend, $false, $false)"')
        }
      })
    }, 10000)
    return
  }

  if (action === 'shutdown') {
    // 30-second graceful shutdown with cancel ability
    exec('shutdown.exe /s /t 30 /c "Zip Arcade finished downloading your games. Shutting down in 30 seconds..."')
    if (Notification.isSupported()) {
      new Notification({
        title: 'Zip Arcade Downloads Finished',
        body: 'Shutting down PC in 30 seconds. You can cancel from the notification or prompt.',
      }).show()
    }
  }
}

export function registerPowerHandlers(): void {
  ipcMain.handle('power:executeAction', async (_event, action: CompletionAction) => {
    try {
      executeCompletionAction(action)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) }
    }
  })

  ipcMain.handle('power:cancelShutdown', async () => {
    try {
      exec('shutdown.exe /a')
      if (shutdownTimer) {
        clearTimeout(shutdownTimer)
        shutdownTimer = null
      }
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) }
    }
  })
}
