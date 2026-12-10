import { ipcMain } from 'electron'
import { assertBrowserSender } from '../features/browser/validation'
import { saveStartupBlueprint } from '../startup-blueprint'
import { loadSidebarPrefs, saveSidebarPrefs, type SidebarPrefs } from '../sidebar-prefs'
import { windowForEvent } from './window'
import {
  loadOpenProjectSessions,
  saveOpenStandaloneTabs,
  saveOpenToolTabs,
  saveOpenSplitLayouts,
  saveOpenProjectChangesTab,
  saveOpenProjectTabOrder,
  selectOpenProjectWorkspace
} from '../open-project-sessions'

export function registerSystemIpc(): void {
  ipcMain.handle('system:get-sidebar-prefs', async () => loadSidebarPrefs())
  ipcMain.handle('system:set-sidebar-prefs', async (_event, patch: Partial<SidebarPrefs>) =>
    saveSidebarPrefs(patch ?? {})
  )
  ipcMain.handle('system:get-open-project-sessions', async () => loadOpenProjectSessions())
  ipcMain.handle(
    'system:select-open-project-workspace',
    async (_event, cwd: string, sessionId: string | null, activeTabId: string | null) =>
      selectOpenProjectWorkspace(cwd, sessionId, activeTabId)
  )
  ipcMain.handle(
    'system:save-open-project-changes-tab',
    async (_event, cwd: string, open: boolean, activeTabId: string | null) =>
      saveOpenProjectChangesTab(cwd, open, activeTabId)
  )
  ipcMain.handle(
    'system:save-open-project-tab-order',
    async (_event, cwd: string, tabIds: string[]) => saveOpenProjectTabOrder(cwd, tabIds)
  )
  ipcMain.handle(
    'system:save-open-standalone-tabs',
    async (_event, tabIds: string[], activeTabId: string | null) =>
      saveOpenStandaloneTabs(tabIds, activeTabId)
  )
  ipcMain.handle('system:save-open-tool-tabs', async (_event, tabs: unknown) =>
    saveOpenToolTabs(tabs as Parameters<typeof saveOpenToolTabs>[0])
  )
  ipcMain.handle('system:save-open-split-layouts', async (_event, layouts: unknown) =>
    saveOpenSplitLayouts(layouts)
  )
  ipcMain.handle('system:save-startup-blueprint', async (event, blueprint: unknown) => {
    assertBrowserSender(event, windowForEvent(event))
    await saveStartupBlueprint(blueprint)
  })
}
