import { dialog, ipcMain, nativeTheme } from 'electron'
import { t } from '../i18n'
import { setVisibleNotificationSessions } from '../completion-visibility'
import {
  activateSession,
  closeSession,
  createPendingSession,
  discardDraftSession,
  exportSession,
  forkSessionFromMessage,
  getSessionControls,
  getSessionCapabilities,
  setSessionCapability,
  getSessionTokenStats,
  getSessionTrees,
  listSessionCommands,
  openSession,
  prepareSession,
  promoteDraftSession,
  renameSession,
  setSessionLabel,
  setSessionModel,
  setSessionThinking,
  setSessionModelThinkingPreference,
  isNavigatingSessionBranch,
  abortSessionBranchSummary,
  updateFollowUpMessage,
  viewSessionBranch,
  type SessionThinkingLevel,
  type SessionTreeView
} from '../pi/session-registry'
import { getDisplayTurns, getSessionFileChanges, getTurnFileChanges, getTurnMessages, getTurnWindow } from '../pi/session-display'
import { removeSession } from '../pi/session-removal'
import { forgetOpenProjectSession, rememberOpenProjectSession } from '../open-project-sessions'
import { promptSession } from '../pi/session-prompt'
import { guardedShellOperations } from '../sandbox/shell'
import { isWindowsBashAvailable, POWERSHELL_UTF8_PREFIX, resolveWindowsFallbackShellConfig } from '../windows-shell'
import { assertSessionControlAvailable } from '../pi/session-control-lock'
import { stopSessionExecution } from '../pi/session-stop'
import { windowForEvent } from './window'

/** One window request never reads more than this, however the caller phrases it. */
const MAX_WINDOW_TURNS = 200

export function registerSessionIpc(): void {
  ipcMain.handle('notification:set-visible-sessions', (event, sessionIds: string[]) => {
    const win = windowForEvent(event)
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Only the host UI main frame can report visible sessions')
    }
    if (!Array.isArray(sessionIds) || sessionIds.some((id) => typeof id !== 'string')) {
      throw new Error('Visible session IDs must be strings')
    }
    setVisibleNotificationSessions(win, sessionIds)
  })
  ipcMain.handle('session:capabilities', (_event, sessionId: string) => getSessionCapabilities(sessionId))
  ipcMain.handle('session:set-capability', (_event, sessionId, group, id, enabled) => setSessionCapability(sessionId, group, id, enabled))
  ipcMain.handle('session:create', async (event, cwd: string, sessionId?: string) => {
    const win = windowForEvent(event)
    const session = createPendingSession(cwd, win, { id: sessionId })
    return { sessionId: session.sessionId, cwd: session.cwd }
  })

  ipcMain.handle('session:promote', async (_event, sessionId: string) => {
    const cwd = promoteDraftSession(sessionId)
    void rememberOpenProjectSession(cwd, sessionId).catch((error) => {
      console.error('Failed to remember open session:', error)
    })
  })

  ipcMain.handle('session:discard-draft', async (_event, sessionId: string) => {
    await discardDraftSession(sessionId)
  })

  ipcMain.handle('session:open', async (event, path: string) => {
    const win = windowForEvent(event)
    const session = await openSession(path, win)
    void rememberOpenProjectSession(session.cwd, session.sessionId).catch((error) => {
      console.error('Failed to remember open session:', error)
    })
    return session
  })

  ipcMain.handle('session:prepare', async (_event, sessionId: string) => {
    const { session, created } = await activateSession(sessionId)
    return { sessionId: session.sessionId, cwd: session.cwd, created }
  })

  ipcMain.handle('session:close', async (_event, sessionId: string) => {
    await closeSession(sessionId)
    await forgetOpenProjectSession(sessionId)
  })

  ipcMain.handle(
    'session:delete',
    async (_event, sessionId: string, path: string, cwd: string) => {
      if (!sessionId || !path || !cwd) throw new Error('Session id, path, and cwd are required')
      await closeSession(sessionId)
      // Loaded on demand: the manager pulls in the SDK runner, which IPC tests do not mock.
      const { removeSubagents } = await import('../features/subagents/service')
      await removeSubagents(sessionId)
      await removeSession(path)
      await forgetOpenProjectSession(sessionId)
    }
  )

  ipcMain.handle(
    'session:rename',
    async (_event, sessionId: string, name: string, path?: string) => {
      if (!sessionId || typeof name !== 'string') throw new Error('Session id and name are required')
      await renameSession(sessionId, name, typeof path === 'string' ? path : undefined)
    }
  )

  ipcMain.handle(
    'session:set-label',
    async (_event, sessionId: string, targetId: string, label: string, path?: string) => {
      if (
        typeof sessionId !== 'string' ||
        !sessionId ||
        typeof targetId !== 'string' ||
        typeof label !== 'string'
      ) {
        throw new Error('Session id, target id and label are required')
      }
      await setSessionLabel(sessionId, targetId, label, typeof path === 'string' ? path : undefined)
    }
  )

  ipcMain.handle(
    'session:prompt',
    async (_event, sessionId: string, text: unknown, images?: unknown, textAttachments?: unknown, streamingBehavior?: unknown, fileMentions?: unknown, skillMentions?: unknown) => {
      const { notifyBotUserPromptInSessionIfActive } = await import('../bot/service')
      await notifyBotUserPromptInSessionIfActive(sessionId)
      await promptSession(sessionId, { text, images, textAttachments, fileMentions, skillMentions, streamingBehavior })
    }
  )

  ipcMain.handle('session:abort', async (_event, sessionId: string) => {
    if (!sessionId) throw new Error('Session id is required')
    await stopSessionExecution(sessionId, 'user', { prepare: true })
  })

  ipcMain.handle('session:execute-bash', async (_event, sessionId: string, command: string, id: string) => {
    if (!sessionId || typeof command !== 'string' || !command.trim() || typeof id !== 'string' || !id) {
      throw new Error('Session id, command and execution id are required')
    }
    const { assertBotUserInputAvailable } = await import('../bot/service')
    await assertBotUserInputAvailable(sessionId)
    assertSessionControlAvailable(sessionId)
    if (isNavigatingSessionBranch(sessionId)) throw new Error('Session tree navigation is in progress')
    const { agentSession } = (await activateSession(sessionId)).session
    assertSessionControlAvailable(sessionId)
    if (isNavigatingSessionBranch(sessionId) || agentSession.isStreaming || agentSession.isBashRunning) throw new Error('Session is busy')
    const shellPath = agentSession.settingsManager.getShellPath?.()
    const operations = isWindowsBashAvailable(shellPath)
      ? undefined
      : (() => {
          const resolved = resolveWindowsFallbackShellConfig()
          const fallback = guardedShellOperations(undefined, { check() {}, dispose() {} }, () => resolved)
          return {
            exec: (cmd: string, cwd: string, execOptions: Parameters<typeof fallback.exec>[2]) =>
              fallback.exec(resolved.kind === 'powershell' ? `${POWERSHELL_UTF8_PREFIX}${cmd}` : cmd, cwd, execOptions)
          }
        })()
    return agentSession.executeBash(command, undefined, { id, ...(operations ? { operations } : {}) })
  })

  ipcMain.handle('session:abort-bash', async (_event, sessionId: string) => {
    if (!sessionId) throw new Error('Session id is required')
    const { agentSession } = await prepareSession(sessionId)
    agentSession.abortBash()
  })

  ipcMain.handle('session:abort-compaction', async (_event, sessionId: string) => {
    if (!sessionId) throw new Error('Session id is required')
    const { agentSession } = await prepareSession(sessionId)
    agentSession.abortCompaction()
  })

  ipcMain.handle('session:abort-branch-summary', async (_event, sessionId: string) => {
    if (!sessionId) throw new Error('Session id is required')
    abortSessionBranchSummary(sessionId)
  })

  ipcMain.handle('session:compact', async (_event, sessionId: string, instructions?: unknown) => {
    if (!sessionId) throw new Error('Session id is required')
    assertSessionControlAvailable(sessionId)
    if (isNavigatingSessionBranch(sessionId)) throw new Error('Session tree navigation is in progress')
    const { agentSession } = await prepareSession(sessionId)
    assertSessionControlAvailable(sessionId)
    const customInstructions = typeof instructions === 'string' ? instructions.trim() : ''
    // `compaction_end` carries the message the user needs, and the CLI drops this rejection the same way.
    await agentSession.compact(customInstructions || undefined).catch(() => {})
  })

  ipcMain.handle('session:get-display-turns', async (_event, sessionId: string) => {
    return getDisplayTurns(sessionId)
  })

  ipcMain.handle(
    'session:get-turn-window',
    async (_event, sessionId: string, start: number, count: number) => {
      if (!Number.isInteger(start) || start < 0) throw new Error('Turn window start must be a non-negative integer')
      if (!Number.isFinite(count)) throw new Error('Turn window count must be a number')
      return getTurnWindow(sessionId, start, Math.min(Math.max(1, Math.trunc(count)), MAX_WINDOW_TURNS))
    }
  )

  ipcMain.handle('session:get-turn-messages', async (_event, sessionId: string, turnId: string) => {
    if (!sessionId || !turnId) throw new Error('Session id and turn id are required')
    return getTurnMessages(sessionId, turnId)
  })

  ipcMain.handle('session:file-changes', async (_event, sessionId: string) => {
    if (!sessionId) throw new Error('Session id is required')
    return getSessionFileChanges(sessionId)
  })

  ipcMain.handle('session:turn-file-changes', async (_event, sessionId: string, turnId: string) => {
    if (!sessionId || !turnId) throw new Error('Session id and turn id are required')
    return getTurnFileChanges(sessionId, turnId)
  })

  ipcMain.handle('session:get-trees', async (_event, sessionId: string, views?: SessionTreeView[]) => {
    return getSessionTrees(sessionId, views)
  })

  ipcMain.handle('session:view-branch', async (_event, sessionId: string, tipId: string, options?: Parameters<typeof viewSessionBranch>[2]) => {
    if (!sessionId || !tipId) throw new Error('Session id and tip id are required')
    const branch = await viewSessionBranch(sessionId, tipId, options)
    return { ...await getDisplayTurns(sessionId), ...branch }
  })

  ipcMain.handle('session:fork', async (event, sessionId: string, entryId: string, position: unknown) => {
    if (!sessionId || !entryId) throw new Error('Session id and entry id are required')
    if (position !== 'before' && position !== 'at') throw new Error('Invalid fork position')
    const forked = await forkSessionFromMessage(sessionId, entryId, position, windowForEvent(event))
    if (forked) {
      await rememberOpenProjectSession(forked.cwd, forked.sessionId)
    }
    return forked
  })

  ipcMain.handle('session:get-controls', async (_event, sessionId: string) => {
    return getSessionControls(sessionId)
  })

  ipcMain.handle('session:get-token-stats', async (_event, sessionId: string) => {
    if (!sessionId) throw new Error('Session id is required')
    return getSessionTokenStats(sessionId)
  })

  ipcMain.handle('session:get-commands', async (_event, sessionId: string) => {
    if (!sessionId) throw new Error('Session id is required')
    return listSessionCommands(sessionId)
  })

  ipcMain.handle('session:export', async (event, sessionId: string) => {
    if (!sessionId) throw new Error('Session id is required')
    const win = windowForEvent(event)
    const result = await dialog.showSaveDialog(win, {
      title: t('sessions.export'),
      defaultPath: 'session.html',
      filters: [
        { name: 'HTML', extensions: ['html'] },
        { name: 'JSONL', extensions: ['jsonl'] }
      ]
    })
    if (result.canceled || !result.filePath) return null
    return { path: await exportSession(sessionId, result.filePath, nativeTheme.shouldUseDarkColors ? 'dark' : 'light') }
  })

  ipcMain.handle(
    'session:set-model',
    async (_event, sessionId: string, provider: string, id: string) => {
      return setSessionModel(sessionId, provider, id)
    }
  )

  ipcMain.handle(
    'session:set-thinking',
    async (_event, sessionId: string, level: SessionThinkingLevel) => {
      return setSessionThinking(sessionId, level)
    }
  )

  ipcMain.handle('session:set-model-thinking-preference', async (_event, sessionId: string, remember: boolean) =>
    setSessionModelThinkingPreference(sessionId, remember)
  )

  ipcMain.handle(
    'session:follow-up-action',
    async (_event, sessionId: string, index: number, action: Parameters<typeof updateFollowUpMessage>[2], mode?: Parameters<typeof updateFollowUpMessage>[3]) => {
      return updateFollowUpMessage(sessionId, index, action, mode)
    }
  )
}
