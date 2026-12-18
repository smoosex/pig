/**
 * UI-main-frame IPC endpoints and lifecycle hooks for Pig's in-app updater.
 */
import { app, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { assertBrowserSender } from '../features/browser/validation'
import { confirmQuit, needsQuitConfirmation } from '../quit-confirmation'
import { AppUpdaterService } from '../updater/service'
import { createMainWindow } from '../window'
import { sendToAllWindows } from './send'
import { windowForEvent } from './window'

let updaterService: AppUpdaterService | null = null

function getOrCreateUpdater(): AppUpdaterService {
  if (updaterService) return updaterService
  updaterService = new AppUpdaterService({
    currentVersion: app.getVersion(),
    openExternal: (url) => shell.openExternal(url),
    confirmQuitForUpdate: async () => {
      if (!needsQuitConfirmation()) return true
      return confirmQuit(() => { createMainWindow() })
    },
    requestAppQuit: () => app.quit(),
    onStateChanged: (state) => sendToAllWindows('updater:state-changed', state)
  })
  return updaterService
}

function assertUi(event: IpcMainInvokeEvent): void {
  assertBrowserSender(event, windowForEvent(event))
}

export function registerUpdaterIpc(): void {
  const updater = getOrCreateUpdater()
  ipcMain.handle('updater:get-state', (event) => {
    assertUi(event)
    return updater.getState()
  })
  ipcMain.handle('updater:check', (event, manual?: unknown) => {
    assertUi(event)
    return updater.check(manual === true)
  })
  ipcMain.handle('updater:download', (event) => {
    assertUi(event)
    return updater.download()
  })
  ipcMain.handle('updater:cancel-download', (event) => {
    assertUi(event)
    return updater.cancelDownload()
  })
  ipcMain.handle('updater:install', (event) => {
    assertUi(event)
    return updater.install()
  })
  ipcMain.handle('updater:open-release-page', (event) => {
    assertUi(event)
    return updater.openReleasePage()
  })
  ipcMain.handle('updater:set-auto-check', (event, enabled: unknown) => {
    assertUi(event)
    if (typeof enabled !== 'boolean') throw new Error('Invalid auto-check setting')
    return updater.setAutoCheck(enabled)
  })
  ipcMain.handle('updater:skip-version', (event, version: unknown) => {
    assertUi(event)
    if (version !== null && typeof version !== 'string') throw new Error('Invalid version')
    return updater.skipVersion(version)
  })
}

export function startAutoUpdateChecks(): void {
  if (!app.isPackaged) return
  getOrCreateUpdater().startBackgroundChecks()
}

export function shutdownUpdater(): void {
  updaterService?.shutdown()
}

export function launchPendingUpdateInstaller(): boolean {
  return updaterService?.launchPendingInstaller() ?? false
}
