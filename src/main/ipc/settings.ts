import { dialog, ipcMain } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { windowForEvent } from './window'
import { assertBrowserSender } from '../features/browser/validation'
import { createSettingsRuntime, type SettingsSessions } from '../settings'
import { writeFileAtomic } from '../atomic-write'
import type { CustomPaletteId, LocaleSetting, OnboardingPatch, SendShortcut, SettingsLoginResult, ThemePrefs } from '../../shared/api'
import { MAX_THEME_JSON_BYTES } from '../../shared/themes'
import {
  cancelProviderLogin,
  listProviders,
  loginProvider,
  LoginCancelledError,
  logoutProvider,
  resolveAuthPrompt,
  type ProviderAuthType
} from '../pi/providers'
import type { SessionThinkingLevel } from '../pi/model-settings'

export function registerSettingsIpc(sessions?: SettingsSessions): void {
  const { service, surface, undoAgentUpdate } = createSettingsRuntime(sessions)
  ipcMain.handle('settings:get', async (event) => {
    if (event.sender) {
      const win = windowForEvent(event)
      assertBrowserSender(event, win)
      surface.watch(win)
    }
    const [settings, providers] = await Promise.all([service.getUi(), listProviders()])
    return { ...settings, providers }
  })

  ipcMain.handle('settings:surface-reply', (event, requestId: string, error?: string) => {
    const win = windowForEvent(event)
    assertBrowserSender(event, win)
    if (typeof requestId !== 'string' || (error !== undefined && typeof error !== 'string')) throw new Error('Invalid settings surface reply')
    surface.reply(win, requestId, error?.slice(0, 500))
  })

  ipcMain.handle('settings:undo-agent-update', (event, undoId: unknown) => {
    const win = windowForEvent(event)
    assertBrowserSender(event, win)
    if (typeof undoId !== 'string' || !undoId.trim()) throw new Error('Invalid undo token')
    return undoAgentUpdate(win, undoId)
  })

  ipcMain.handle('settings:set-send-shortcut', (_event, shortcut: SendShortcut) =>
    service.updateUi('shortcuts', { sendShortcut: shortcut }))
  ipcMain.handle('settings:set-shortcuts', (_event, patch: unknown) =>
    service.updateUi('shortcuts', { bindings: patch }))
  ipcMain.handle('settings:set-completion-notifications', (_event, enabled: boolean) =>
    service.updateUi('notifications', { completionNotifications: enabled }))
  ipcMain.handle('settings:set-approval-notifications', (_event, enabled: boolean) =>
    service.updateUi('notifications', { approvalNotifications: enabled }))
  ipcMain.handle('settings:set-locale', (_event, locale: LocaleSetting) => service.updateUi('general', { locale }))
  ipcMain.handle('settings:set-theme', (_event, patch: Partial<ThemePrefs>) => service.updateUi('theme', patch))
  ipcMain.handle('settings:set-onboarding', (event, patch: unknown) => {
    const win = windowForEvent(event)
    assertBrowserSender(event, win)
    return service.updateOnboarding(patch as OnboardingPatch)
  })

  ipcMain.handle('settings:import-theme', (event, json: unknown, options?: { replace?: boolean }) => {
    const win = windowForEvent(event)
    assertBrowserSender(event, win)
    if (typeof json !== 'string') throw new Error('Theme JSON must be a string')
    if (options !== undefined && (typeof options !== 'object' || options === null || Array.isArray(options))) {
      throw new Error('Invalid theme import options')
    }
    return service.importCustomTheme(json, options?.replace === true ? { replace: true } : undefined)
  })

  ipcMain.handle('settings:delete-theme', (event, id: unknown) => {
    const win = windowForEvent(event)
    assertBrowserSender(event, win)
    if (typeof id !== 'string') throw new Error('Theme id must be a string')
    return service.deleteCustomTheme(id as CustomPaletteId)
  })

  ipcMain.handle('settings:pick-theme-file', async (event) => {
    const win = windowForEvent(event)
    assertBrowserSender(event, win)
    const picked = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Pig Theme JSON', extensions: ['json'] }]
    })
    const filePath = picked.canceled ? undefined : picked.filePaths[0]
    if (!filePath) return null
    const info = await stat(filePath)
    if (info.size > MAX_THEME_JSON_BYTES) throw new Error('Theme file exceeds the 256 KB size limit')
    const content = await readFile(filePath, 'utf8')
    return { name: basename(filePath), content }
  })

  ipcMain.handle('settings:export-theme-file', async (event, defaultFileName: unknown, json: unknown) => {
    const win = windowForEvent(event)
    assertBrowserSender(event, win)
    if (typeof defaultFileName !== 'string' || typeof json !== 'string') {
      throw new Error('Invalid theme export parameters')
    }
    if (Buffer.byteLength(json, 'utf8') > MAX_THEME_JSON_BYTES) {
      throw new Error('Theme JSON exceeds the 256 KB size limit')
    }
    JSON.parse(json)
    const rawName = basename(defaultFileName).replace(/[^a-zA-Z0-9._-]/g, '-')
    const safeName = rawName.endsWith('.json') ? rawName : `${rawName || 'pig-theme'}.json`
    const saved = await dialog.showSaveDialog(win, {
      defaultPath: safeName,
      filters: [{ name: 'Pig Theme JSON', extensions: ['json'] }]
    })
    if (saved.canceled || !saved.filePath) return null
    await writeFileAtomic(saved.filePath, json.endsWith('\n') ? json : `${json}\n`)
    return { path: saved.filePath }
  })

  const defaultsReply = async (patch: { model?: { provider: string; id: string }; thinkingLevel?: SessionThinkingLevel }) => {
    const next = await service.updateUi('defaults', patch)
    return { model: next.defaultModel, thinkingLevel: next.defaultThinkingLevel, thinkingLevels: next.thinkingLevels, settingsRevision: next.settingsRevision }
  }
  ipcMain.handle('settings:set-default-model', (_event, provider: string, id: string) => defaultsReply({ model: { provider, id } }))
  ipcMain.handle('settings:set-default-thinking', (_event, level: SessionThinkingLevel) => defaultsReply({ thinkingLevel: level }))

  ipcMain.handle('settings:list-providers', async () => listProviders())

  ipcMain.handle(
    'settings:login',
    async (event, providerId: string, authType: ProviderAuthType): Promise<SettingsLoginResult> => {
      if (!providerId) throw new Error('Provider id is required')
      const win = windowForEvent(event)
      try {
        await loginProvider(win, providerId, authType)
      } catch (error) {
        // A cancelled login reads as a normal outcome in the renderer, not as a failure to display.
        if (error instanceof LoginCancelledError) return { cancelled: true }
        throw error
      }
      return { cancelled: false, providers: await listProviders() }
    }
  )

  ipcMain.handle('settings:logout', async (_event, providerId: string) => {
    if (!providerId) throw new Error('Provider id is required')
    await logoutProvider(providerId)
    return listProviders()
  })

  ipcMain.handle('settings:auth-reply', async (_event, id: string, value: string | null) => {
    if (!id) throw new Error('Prompt id is required')
    resolveAuthPrompt(id, value)
  })

  ipcMain.handle('settings:cancel-login', async () => {
    cancelProviderLogin()
  })
}
