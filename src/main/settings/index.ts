/** Electron integration for the shared configuration service, undo ledger, and session-bound Agent bridge. */
import { randomUUID } from 'node:crypto'
import { BrowserWindow, nativeTheme, type BrowserWindow as Window } from 'electron'
import type { SettingsAgentUpdatedEvent, SettingsGroup, SettingsGroupSnapshot } from '../../shared/settings'
import { registerSettingsAgentHost } from './host'
import { applyLocaleSetting } from '../i18n'
import { applyShortcutOverrides } from '../shortcuts'
import { applyWindowSurfaceStyle, syncWindowTitleBarOverlay } from '../window-surface'
import { refreshToolSessions } from '../pi/session-registry'
import { emitToolSettingsChanged } from '../mcp/events'
import { shutdownDream } from '../features/memory/dream/lifecycle'
import { buildSettingsUndoPatch, formatAgentUpdatedToast } from './format'
import { SettingsService } from './service'
import { SettingsSurfaceCoordinator } from './surface'

export interface SettingsSessions {
  sessionWindow(sessionId: string): Window | undefined
  isSessionLive(sessionId: string): boolean
}

interface UndoEntry { group: SettingsGroup; patch: Record<string, unknown>; expectedRevision: string }
interface StoredUndo { windowId: number; expiresAt: number; entries: UndoEntry[] }

const MAX_UNDO_ENTRIES = 10
const UNDO_TTL_MS = 5 * 60 * 1000

const broadcast = (channel: string, ...args: unknown[]) => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) win.webContents.send(channel, ...args)
  }
}

export function createSettingsRuntime(sessions?: SettingsSessions) {
  const surface = new SettingsSurfaceCoordinator()
  const undoStore = new Map<string, StoredUndo>()
  const watchedWindows = new Set<number>()

  const pruneUndo = () => {
    const now = Date.now()
    for (const [id, entry] of undoStore) if (entry.expiresAt <= now) undoStore.delete(id)
    while (undoStore.size > MAX_UNDO_ENTRIES) undoStore.delete(undoStore.keys().next().value!)
  }

  const notifyAgentUpdate = (
    win: Window,
    changed: Array<{ group: SettingsGroup; patch: Record<string, unknown>; before: SettingsGroupSnapshot; after: SettingsGroupSnapshot }>,
    partialFailure: boolean
  ) => {
    if (!changed.length || win.isDestroyed() || win.webContents.isDestroyed()) return
    pruneUndo()
    const entries = changed.map((item) => {
      const patch = buildSettingsUndoPatch(item.group, item.patch, item.before.values)
      return patch ? { group: item.group, patch, expectedRevision: item.after.revision } : null
    })
    let undoId: string | undefined
    if (entries.every((item): item is UndoEntry => item !== null)) {
      if (!watchedWindows.has(win.id)) {
        watchedWindows.add(win.id)
        win.once('closed', () => {
          watchedWindows.delete(win.id)
          for (const [token, entry] of undoStore) if (entry.windowId === win.id) undoStore.delete(token)
        })
      }
      undoId = randomUUID()
      undoStore.set(undoId, { windowId: win.id, expiresAt: Date.now() + UNDO_TTL_MS, entries })
      pruneUndo()
    }
    const payload: SettingsAgentUpdatedEvent = {
      ...(undoId ? { undoId } : {}),
      ...formatAgentUpdatedToast(changed, partialFailure)
    }
    win.webContents.send('settings:agent-updated', payload)
  }

  const service = new SettingsService({
    prepareSolid: (signal) => surface.prepare(signal),
    applyTheme: (theme) => {
      nativeTheme.themeSource = theme.appearance
      applyWindowSurfaceStyle(theme.surfaceStyle)
      syncWindowTitleBarOverlay()
    },
    applyLocale: applyLocaleSetting,
    applyShortcuts: applyShortcutOverrides,
    isDark: () => nativeTheme.shouldUseDarkColors,
    mcpChanged: async () => { await refreshToolSessions(); emitToolSettingsChanged() },
    skillsChanged: async () => { broadcast('skills:changed'); await refreshToolSessions() },
    memoryDisabled: () => shutdownDream(true),
    publish: (event) => broadcast('settings:changed', event)
  })

  if (sessions) {
    const authorize = async (sessionId: string, instance?: object) => {
      const ordinary = sessions.isSessionLive(sessionId)
      const liveBotSettingsWindow = !ordinary && instance ? (await import('../bot/service')).liveBotSettingsWindow : undefined
      const getWindow = ordinary
        ? () => sessions.isSessionLive(sessionId) ? sessions.sessionWindow(sessionId) : undefined
        : () => liveBotSettingsWindow?.(sessionId, instance)
      const win = getWindow()
      const check = () => {
        if (!win || win.isDestroyed() || win.webContents.isDestroyed() || getWindow() !== win) {
          throw new Error('The requesting session is no longer open in a Pig window')
        }
      }
      check()
      return { win: win!, check }
    }

    registerSettingsAgentHost({
      async list(sessionId, options, instance) {
        const { check } = await authorize(sessionId, instance)
        const result = await service.list(options)
        check()
        return result
      },
      async get(sessionId, groups, instance) {
        const { check } = await authorize(sessionId, instance)
        const result = await service.getMany(groups)
        check()
        return result
      },
      async update(sessionId, request, signal, instance) {
        const { win, check } = await authorize(sessionId, instance)
        const result = await service.update(request, signal, check)
        if (result.changed) {
          notifyAgentUpdate(win, [{ group: request.group, patch: request.patch as Record<string, unknown>, before: result.before, after: result.after }], !result.ok)
        }
        return result
      },
      async updateBatch(sessionId, request, signal, instance) {
        const { win, check } = await authorize(sessionId, instance)
        const result = await service.updateBatch(request, signal, check)
        const patchByGroup = new Map(request.updates.map((item) => [item.group, item.patch as Record<string, unknown>]))
        const changed = result.results
          .filter((item): item is typeof item & { before: SettingsGroupSnapshot; after: SettingsGroupSnapshot } =>
            item.changed && Boolean(item.before) && Boolean(item.after)
          )
          .map((item) => ({ group: item.group, patch: patchByGroup.get(item.group) ?? {}, before: item.before, after: item.after }))
        notifyAgentUpdate(win, changed, !result.ok)
        return result
      }
    })
  }

  const undoAgentUpdate = async (win: Window, undoId: string): Promise<{ ok: boolean; error?: string }> => {
    pruneUndo()
    const record = undoStore.get(undoId)
    if (!record || record.windowId !== win.id) return { ok: false, error: 'Undo window expired or already used' }
    undoStore.delete(undoId)
    return service.undoBatch(record.entries)
  }

  return { service, surface, undoAgentUpdate }
}
