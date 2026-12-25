/** Main-frame-gated window helpers and custom window-control IPC for non-macOS titlebars. */
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { WindowState } from '../../shared/api'
import { assertBrowserSender } from '../features/browser/validation'

export function windowForEvent(event: IpcMainInvokeEvent): BrowserWindow {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win) throw new Error('No window attached to sender')
  return win
}

function ownedWindow(event: IpcMainInvokeEvent): BrowserWindow {
  const win = windowForEvent(event)
  assertBrowserSender(event, win)
  return win
}

export function registerWindowIpc(): void {
  ipcMain.handle('window:get-state', (event): WindowState => ({
    maximized: ownedWindow(event).isMaximized()
  }))
  ipcMain.handle('window:minimize', (event): void => {
    ownedWindow(event).minimize()
  })
  ipcMain.handle('window:toggle-maximize', (event): WindowState => {
    const win = ownedWindow(event)
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
    return { maximized: win.isMaximized() }
  })
  ipcMain.handle('window:close', (event): void => {
    ownedWindow(event).close()
  })
}
