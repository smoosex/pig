/**
 * IPC boundary for Pig Bot. All endpoints verify the owning Pig UI main frame so guest
 * browser views or untrusted subframes can never invoke Bot controls or read Bot state.
 */
import { BrowserWindow, dialog, ipcMain, nativeTheme, type IpcMainInvokeEvent } from 'electron'
import { isThinkingLevel } from '../../shared/api'
import { isFileMentionShape, type FileMention } from '../../shared/file-mentions'
import type { PermissionMode } from '../../shared/permissions'
import { parseExternalAgentTabId } from '../../shared/tab-ids'
import {
  isBotAvatarId,
  isBotExecutorKind,
  isBotReactionEmoji,
  type BotEvent,
  type BotImageAttachment,
  type BotPreferencesPatch,
  type BotReplyReference,
  type BotSurface,
  type BotTextAttachment
} from '../../shared/bot'
import { assertBrowserSender } from '../features/browser/validation'
import { t } from '../i18n'
import { sendToAllWindows } from './send'
import { windowForEvent } from './window'
import { botService } from '../bot/service'
import { parseDelegateExternalPatch } from '../bot/store'

const VALID_SURFACES = new Set<BotSurface>(['workspace', 'bot'])
const VALID_MODES = new Set<PermissionMode>(['read-only', 'default', 'full-access'])

function sanitizeReplyReference(raw: unknown): BotReplyReference | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  if (typeof record.id !== 'string' || !record.id.trim()) return undefined
  if (record.kind !== 'user' && record.kind !== 'assistant') return undefined
  if (typeof record.excerpt !== 'string') return undefined
  const excerpt = record.excerpt.replace(/\s+/g, ' ').trim().slice(0, 400)
  if (!excerpt) return undefined
  const taskIds = Array.isArray(record.taskIds)
    ? [...new Set(record.taskIds.filter((item): item is string => typeof item === 'string' && item.trim().length > 0))].slice(0, 20)
    : []
  const projectCwds = Array.isArray(record.projectCwds)
    ? [...new Set(record.projectCwds.filter((item): item is string => typeof item === 'string' && item.trim().length > 0))].slice(0, 20)
    : []
  return {
    id: record.id.trim(),
    kind: record.kind,
    excerpt,
    ...(record.partial === true ? { partial: true } : {}),
    ...(taskIds.length > 0 ? { taskIds } : {}),
    ...(projectCwds.length > 0 ? { projectCwds } : {})
  }
}

function assertUiMainFrame(event: IpcMainInvokeEvent): BrowserWindow {
  const win = windowForEvent(event)
  assertBrowserSender(event, win)
  return win
}

function broadcastBotEvent(event: BotEvent): void {
  sendToAllWindows('bot:event', event)
}

export function registerBotIpc(): void {
  let subscribed = false
  const ensureSubscribed = () => {
    if (subscribed) return
    subscribed = true
    botService().subscribe(broadcastBotEvent)
  }

  ipcMain.handle('bot:snapshot', async (event) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    return botService().getSnapshot()
  })

  ipcMain.handle('bot:timeline-page', async (event, rawOptions: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (!rawOptions || typeof rawOptions !== 'object' || Array.isArray(rawOptions)) {
      throw new Error('Invalid bot timeline page options')
    }
    const record = rawOptions as { before?: unknown; limit?: unknown }
    if (typeof record.before !== 'number' || !Number.isInteger(record.before) || record.before < 0) {
      throw new Error('Invalid bot timeline page cursor')
    }
    if (
      record.limit !== undefined &&
      (typeof record.limit !== 'number' || !Number.isInteger(record.limit) || record.limit < 1)
    ) {
      throw new Error('Invalid bot timeline page limit')
    }
    return botService().getTimelinePage({
      before: record.before,
      ...(record.limit !== undefined ? { limit: record.limit } : {})
    })
  })

  ipcMain.handle('bot:set-surface', async (event, surface: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof surface !== 'string' || !VALID_SURFACES.has(surface as BotSurface)) {
      throw new Error('Invalid bot surface')
    }
    return botService().setSurface(surface as BotSurface)
  })

  ipcMain.handle('bot:composer-activity', async (event, rawActivity: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (!rawActivity || typeof rawActivity !== 'object' || Array.isArray(rawActivity)) {
      throw new Error('Invalid bot composer activity')
    }
    const record = rawActivity as { hasDraft?: unknown; typing?: unknown }
    if (typeof record.hasDraft !== 'boolean' || typeof record.typing !== 'boolean') {
      throw new Error('Invalid bot composer activity flags')
    }
    botService().setComposerActivity({ hasDraft: record.hasDraft, typing: record.typing })
  })

  ipcMain.handle('bot:update-preferences', async (event, rawPatch: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
      throw new Error('Invalid bot preferences patch')
    }
    const record = rawPatch as Record<string, unknown>
    const keys = Object.keys(record)
    if (keys.length === 0) throw new Error('Bot preferences patch must not be empty')
    const patch: BotPreferencesPatch = {}
    for (const key of keys) {
      if (key === 'avatar') {
        if (!isBotAvatarId(record.avatar)) throw new Error('Invalid bot avatar')
        patch.avatar = record.avatar
      } else if (key === 'delegateExecutor') {
        if (!isBotExecutorKind(record.delegateExecutor)) throw new Error('Invalid bot delegate executor')
        patch.delegateExecutor = record.delegateExecutor
      } else if (key === 'delegateExternal') {
        patch.delegateExternal = parseDelegateExternalPatch(record.delegateExternal, {
          allowNull: true,
          errorPrefix: 'Invalid bot external executor settings'
        })
      } else if (key === 'delegateModel') {
        const value = record.delegateModel
        if (value === null) {
          patch.delegateModel = null
        } else if (value && typeof value === 'object' && !Array.isArray(value)) {
          const modelRecord = value as Record<string, unknown>
          const modelKeys = Object.keys(modelRecord)
          if (
            modelKeys.some((k) => k !== 'provider' && k !== 'id') ||
            typeof modelRecord.provider !== 'string' || !modelRecord.provider.trim() ||
            typeof modelRecord.id !== 'string' || !modelRecord.id.trim()
          ) {
            throw new Error('Invalid bot delegate model')
          }
          patch.delegateModel = { provider: modelRecord.provider.trim(), id: modelRecord.id.trim() }
        } else {
          throw new Error('Invalid bot delegate model')
        }
      } else if (key === 'delegateThinkingLevel') {
        const value = record.delegateThinkingLevel
        if (value === null) {
          patch.delegateThinkingLevel = null
        } else if (isThinkingLevel(value)) {
          patch.delegateThinkingLevel = value
        } else {
          throw new Error('Invalid bot delegate thinking level')
        }
      } else {
        throw new Error(`Unknown bot preference: ${key}`)
      }
    }
    return botService().updatePreferences(patch)
  })

  ipcMain.handle('bot:send', async (event, input: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (!input || typeof input !== 'object') throw new Error('Invalid bot message payload')
    const payload = input as {
      text?: unknown
      images?: BotImageAttachment[]
      textAttachments?: BotTextAttachment[]
      fileMentions?: FileMention[]
      projectMentions?: string[]
      issueMentions?: number[]
      replyTo?: unknown
    }
    if (typeof payload.text !== 'string') throw new Error('Message text must be a string')
    const replyTo = sanitizeReplyReference(payload.replyTo)
    return botService().sendMessage({
      text: payload.text,
      images: Array.isArray(payload.images) ? payload.images : undefined,
      textAttachments: Array.isArray(payload.textAttachments) ? payload.textAttachments : undefined,
      fileMentions: Array.isArray(payload.fileMentions)
        ? payload.fileMentions.filter(isFileMentionShape).map(({ path, start, end }) => ({ path, start, end }))
        : undefined,
      projectMentions: Array.isArray(payload.projectMentions)
        ? payload.projectMentions.filter((item): item is string => typeof item === 'string')
        : undefined,
      issueMentions: Array.isArray(payload.issueMentions)
        ? payload.issueMentions.filter((item): item is number => typeof item === 'number' && Number.isSafeInteger(item) && item >= 1)
        : undefined,
      ...(replyTo ? { replyTo } : {})
    })
  })

  ipcMain.handle('bot:toggle-reaction', async (event, messageId: unknown, emoji: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof messageId !== 'string' || !messageId.trim()) {
      throw new Error('Timeline message id is required')
    }
    if (!isBotReactionEmoji(emoji)) {
      throw new Error('Invalid bot reaction emoji')
    }
    return botService().toggleUserReaction(messageId.trim(), emoji)
  })

  ipcMain.handle('bot:retry-last', async (event) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    return botService().retryLastMessage()
  })

  ipcMain.handle('bot:abort', async (event) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    await botService().abortCurrentTurn()
  })

  ipcMain.handle('bot:set-permission', async (event, mode: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof mode !== 'string' || !VALID_MODES.has(mode as PermissionMode)) {
      throw new Error('Invalid permission mode')
    }
    return botService().setPermissionMode(mode as PermissionMode)
  })

  ipcMain.handle('bot:set-model', async (event, provider: unknown, id: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof provider !== 'string' || !provider || typeof id !== 'string' || !id) {
      throw new Error('Model provider and id are required')
    }
    return botService().setModel(provider, id)
  })

  ipcMain.handle('bot:set-thinking', async (event, level: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (!isThinkingLevel(level)) {
      throw new Error('Invalid thinking level')
    }
    return botService().setThinking(level)
  })

  ipcMain.handle('bot:export', async (event) => {
    const win = assertUiMainFrame(event)
    ensureSubscribed()
    const result = await dialog.showSaveDialog(win, {
      title: t('sessions.export'),
      defaultPath: 'bot-session.html',
      filters: [
        { name: 'HTML', extensions: ['html'] },
        { name: 'JSONL', extensions: ['jsonl'] }
      ]
    })
    if (result.canceled || !result.filePath) return null
    return {
      path: await botService().exportSession(
        result.filePath,
        nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
      )
    }
  })

  ipcMain.handle('bot:list-tasks', async (event, filter?: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    const status = filter && typeof filter === 'object' && 'status' in filter && typeof (filter as { status?: unknown }).status === 'string'
      ? (filter as { status: 'active' | 'all' | 'completed' | 'failed' | 'stopped' }).status
      : undefined
    return botService().listTasks(status ? { status } : undefined)
  })

  ipcMain.handle('bot:get-task', async (event, taskId: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof taskId !== 'string' || !taskId) throw new Error('Task id is required')
    return botService().getTask(taskId)
  })

  ipcMain.handle('bot:stop-task', async (event, taskId: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof taskId !== 'string' || !taskId) throw new Error('Task id is required')
    return botService().stopTask(taskId)
  })

  ipcMain.handle('bot:takeover-task', async (event, taskId: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof taskId !== 'string' || !taskId) throw new Error('Task id is required')
    return botService().takeOverTask(taskId)
  })

  ipcMain.handle('bot:followup-task', async (event, taskId: unknown, instruction: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof taskId !== 'string' || !taskId || typeof instruction !== 'string' || !instruction.trim()) {
      throw new Error('Task id and instruction are required')
    }
    return botService().followupTask(taskId, instruction.trim())
  })

  ipcMain.handle('bot:check-worktree-cleanup', async (event, taskId: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof taskId !== 'string' || !taskId) throw new Error('Task id is required')
    return botService().checkWorktreeCleanupSafety(taskId)
  })

  ipcMain.handle('bot:cleanup-worktree', async (event, taskId: unknown, confirmation?: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof taskId !== 'string' || !taskId) throw new Error('Task id is required')
    if (confirmation !== undefined && (typeof confirmation !== 'string' || !/^[a-f0-9]{64}$/.test(confirmation))) {
      throw new Error('Invalid worktree confirmation snapshot')
    }
    return botService().cleanupWorktree(taskId, confirmation)
  })

  ipcMain.handle('bot:managed-session', async (event, sessionId: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof sessionId !== 'string' || !sessionId) return null
    return botService().getManagedSessionInfo(sessionId)
  })

  ipcMain.handle('bot:reply-external-approval', async (event, tabId: unknown, requestId: unknown, optionId: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof tabId !== 'string' || !parseExternalAgentTabId(tabId)) {
      throw new Error('Invalid external agent tab id')
    }
    if (typeof requestId !== 'string' || !requestId) {
      throw new Error('Invalid permission request id')
    }
    if (optionId !== null && typeof optionId !== 'string') {
      throw new Error('Invalid permission option')
    }
    await botService().replyExternalApproval(tabId, requestId, optionId)
  })
}
