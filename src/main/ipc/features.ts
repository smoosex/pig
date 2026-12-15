import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { WebSearchSettingsPatch } from '../../shared/api'
import { assertBrowserSender } from '../features/browser/validation'
import { getReviewSettings, setReviewSettings } from '../features/review/settings'
import { refreshPluginSessions } from '../pi/session-registry'
import { assertProviderSelection, patchWebSearchSettings, webSearchSettingsState } from '../pi/web-search-settings'
import { testWebSearchProvider } from '../pi/web-search-test'
import { replyReviewUI } from '../pi/system-plugin-ui'
import { sendToAllWindows } from './send'
import { windowForEvent } from './window'

function assertUi(event: IpcMainInvokeEvent): void {
  assertBrowserSender(event, windowForEvent(event))
}

function changed(): void {
  sendToAllWindows('plugins:changed')
}

export function registerFeatureIpc(): void {
  ipcMain.handle('review:config-get', (event) => {
    assertUi(event)
    return getReviewSettings()
  })
  ipcMain.handle('review:config-set', async (event, patch: Record<string, string | number | boolean | null>) => {
    assertUi(event)
    const result = await setReviewSettings(patch)
    await refreshPluginSessions(true)
    changed()
    return result
  })
  ipcMain.handle('plugins:web-search-get', (event) => {
    assertUi(event)
    return webSearchSettingsState()
  })
  ipcMain.handle('plugins:web-search-set', async (event, patch: WebSearchSettingsPatch) => {
    assertUi(event)
    if (!patch || typeof patch !== 'object') throw new Error('Invalid web search settings')
    const state = await patchWebSearchSettings(patch)
    // Provider routing and tool registration are cached when the extension loads.
    await refreshPluginSessions(true)
    changed()
    return state
  })
  ipcMain.handle('plugins:web-search-test', async (event, provider: string | null) => {
    assertUi(event)
    if (provider !== null && typeof provider !== 'string') throw new Error('Invalid search provider')
    if (provider) assertProviderSelection(provider)
    return testWebSearchProvider(provider)
  })
  ipcMain.handle('system-plugins:review-reply', async (event, id: string, value: string | null) => {
    assertUi(event)
    if (typeof id !== 'string' || (typeof value !== 'string' && value !== null)) {
      throw new Error('Invalid review response')
    }
    replyReviewUI(event.sender, id, value)
  })
}
