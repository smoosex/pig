/**
 * Pig Bot host service: owns the single Bot main session (built via createSessionRuntime),
 * persistent task ledger, notice queue, non-blocking dispatcher, approval mirroring,
 * single-timeline reset/archive, and background Managed Overlay session launcher.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { bindBackendSteer, steerBackendSession } from './steer'
import { reserveSessionControl } from '../pi/session-control-lock'
import { listProjectFiles } from '../pi/session-loader'
import { readSessionHeader } from '../pi/session-jsonl'
import { app, BrowserWindow } from 'electron'
import { SessionManager, type AgentSession, type AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import { isThinkingLevel, type SessionControls, type ThinkingLevel } from '../../shared/api'
import type { FileMention } from '../../shared/file-mentions'
import { isInlinePastedTextAttachments, utf8ByteLength } from '../../shared/pasted-text'
import type { PermissionMode } from '../../shared/permissions'
import type { SessionAgentTask } from '../../shared/session-agent'
import {
  BOT_TIMELINE_PAGE_SIZE,
  isBotAvatarId,
  isBotExecutorKind,
  isBotReactionEmoji,
  isBotTaskActive,
  type BotComposerActivity,
  type BotEvent,
  type BotImageAttachment,
  type BotManagedSessionInfo,
  type BotMessageReaction,
  type BotMirroredApproval,
  type BotPeekMessage,
  type BotPreferencesPatch,
  type BotReactionEmoji,
  type BotReplyReference,
  type BotSnapshot,
  type BotState,
  type BotStreamingReply,
  type BotSurface,
  type BotTask,
  type BotTextAttachment,
  type BotTimelineItem,
  type BotTimelinePage
} from '../../shared/bot'
import { t } from '../i18n'
import { pigPath } from '../pig-dir'
import { listOpenedCwds } from '../opened-projects'
import { openProjectDirectory } from '../project-open'
import { isGitProject, resolveGitBranch } from '../worktrees'
import { worktrees as projectWorktrees } from '../project-worktrees'
import { createSessionRuntime } from '../pi/session-runtime'
import { exportSession as exportAgentSession } from '../pi/session-actions'
import { applySessionTools } from '../pi/session-capabilities'
import { botMainFeatureIds } from '../features/registry'
import {
  createPendingSession,
  getLive,
  isNavigatingSessionBranch,
  openSession,
  prepareSession,
  renameSession,
  restoreManagedOverlay,
  setSessionModel
} from '../pi/session-registry'
import { promptSession } from '../pi/session-prompt'
import { isSessionRunActive } from '../pi/event-bridge'
import { managedOverlays } from '../pi/managed-overlay'
import { SessionTaskTracker } from '../pi/session-agent-tasks'
import { manager as subagents } from '../features/subagents/service'
import { restrictPermissionMode } from '../permissions/mode'
import { getSessionAgentController } from '../pi/session-agent'
import { sessionStopCoordinator, stopSessionExecution } from '../pi/session-stop'
import { closeSessionProcesses } from '../features/processes'
import { onPermissionsChanged, saveSessionPermission, sessionPermission } from '../permissions/store'
import { delegateApprovals } from '../permissions/delegation'
import { createExtensionUI, listPendingApprovals, onApprovalLifecycle } from '../extension-ui'
import type { WidgetBotTarget } from '../features/widgets/service'
import { WIDGET_NAMESPACE, WIDGET_TOOL_NAME, extractWidgetPendingFromToolCall, type WidgetPendingCard, type WidgetTurnCard } from '../../shared/widgets'
import {
  startModelRuntime,
  toModelInfo,
  thinkingLevelsFor,
  pickerThinkingLevels,
  modelThinkingFromSettings,
  defaultThinkingFromSettings,
  readDefaultSettings,
  onDefaultSettingsChanged,
  clampThinking
} from '../pi/model-settings'
import { onModelCatalogChanged } from '../pi/model-catalog'
import { indexSessionFile, UnsupportedSessionFile } from '../pi/session-jsonl'
import { fileSettings } from '../pi/session-controls'
import { registerBotRunningCheck, registerBotShutdown, setCurrentBotSessionId } from './lifecycle'
import { applyDelegateExternalPatch, BotStore, parseDelegateExternalPatch } from './store'
import { BotNoticeQueue } from './notice-queue'
import { BotSpeakingTiming } from './speaking-timing'
import { BotProgressMonitor } from './progress-monitor'
import { BotExternalBackend } from './external-backend'
import { BotTaskManager, type BotBackendLaunchParams, type BotBackendLaunchResult } from './task-manager'
import { getRegisteredExternalAgentHost } from '../external-agents/lifecycle'
import { BotDispatcher, BotSteerExpiredError, type BotPromptRequest } from './dispatcher'
import { BOT_MAIN_DISABLED_TOOLS, createBotExtension } from './tools'
import {
  extractTrailingAssistantError,
  projectTimelineItemToPeek,
  stripHiddenBotTags,
  stripStreamingBotTags
} from './projection'
import { awaitCompactionBeforePrompt } from '../features/memory/proactive-compaction'
import { extractIssueMentionNumbers } from '../../shared/kanban'
import { kanban } from '../features/kanban/service'

export class BotService {
  readonly store: BotStore
  readonly noticeQueue: BotNoticeQueue
  readonly speakingTiming: BotSpeakingTiming
  readonly progressMonitor: BotProgressMonitor
  readonly externalBackend: BotExternalBackend
  readonly taskManager: BotTaskManager
  readonly dispatcher: BotDispatcher

  private agentSession: AgentSession | null = null
  private sessionUnsub: (() => void) | null = null
  private sessionInitPromise: Promise<AgentSession> | null = null
  private initialization: Promise<void> | null = null
  private sessionWindow: BrowserWindow | null = null
  private currentSurface: BotSurface = 'workspace'
  private currentDefaultExecutor: NonNullable<BotState['delegateExecutor']> = 'pi'
  private activeTaskIds = new Set<string>()
  private unreadCount = 0
  private listeners = new Set<(event: BotEvent) => void>()
  private cleanups: Array<() => void> = []
  private approvalRoutes = new Map<string, () => void>()
  private progressUnsubs = new Map<string, () => void>()
  private restoringOverlays = new Map<string, Promise<void>>()
  private readonly fallbackTasks = new SessionTaskTracker({
    current: id => getLive(id)?.agentSession,
    children: id => subagents.snapshot(id),
    pendingChildren: id => subagents.hasPendingWork(id),
    busy: id => {
      const agent = getLive(id)?.agentSession
      return !!agent && (isSessionRunActive(agent) || !agent.isIdle || agent.isBashRunning)
    }
  })
  private backendTracker = this.fallbackTasks
  private launchingSessions = new Set<string>()
  private lastUserMessage: {
    text: string
    images?: BotImageAttachment[]
    textAttachments?: BotTextAttachment[]
    fileMentions?: FileMention[]
    projectMentions?: string[]
    issueMentions?: number[]
    replyTo?: BotReplyReference
  } | null = null
  private activeTurnIssues = new Set<number>()
  private lastEmittedControlsKey: string | undefined = undefined
  private notificationLifetime = new AbortController()
  private streamingReplyIds = new Map<string, { id: string; createdAt: number }>()
  private activeStreamingReply: BotStreamingReply | null = null
  private activeStreamingUiCard: WidgetPendingCard | null = null
  private queuedStreamingReply: {
    id: string
    toolCallId: string
    messageType: BotStreamingReply['messageType']
    rawContent: string
    taskIds?: string[]
    createdAt: number
  } | null = null
  private pendingStreamFlush: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly botDir = pigPath('bot'),
    private readonly notifyCompletion?: (
      sessionId: string,
      win: BrowserWindow,
      signal: AbortSignal,
      content: { title: string; reply: string }
    ) => Promise<void>
  ) {
    this.store = new BotStore(this.botDir)
    this.noticeQueue = new BotNoticeQueue(this.store.noticesFilePath)
    this.speakingTiming = new BotSpeakingTiming({
      hasActiveTasks: () => this.activeTaskIds.size > 0
    })
    this.progressMonitor = new BotProgressMonitor({
      isWindowFocused: () => Boolean(BrowserWindow.getFocusedWindow()),
      isBotBusy: () => this.dispatcher.isBusyForProgress() || this.noticeQueue.hasPendingSpeakable(),
      onLiveProgressChanged: (taskId, progress) => {
        this.emit({ type: 'task_progress_changed', taskId, progress })
      },
      onTrackedRunStopped: () => {
        this.dispatcher.abortProgressCheckinIfStale((targets) => this.progressMonitor.hasActiveTargets(targets))
      },
      deliverCheckin: (items) => this.dispatcher.deliverProgressCheckin(items)
    })
    this.externalBackend = new BotExternalBackend({
      getHost: () => getRegisteredExternalAgentHost(),
      getWindow: () => this.notificationWindow(),
      isTaskActiveForSession: async (tabId) => {
        const info = await this.taskManager.getManagedSessionInfo(tabId)
        return Boolean(info && isBotTaskActive(info.status))
      },
      onProgressEvent: (taskId, runId, event) => {
        this.progressMonitor.recordExternalAgentEvent(taskId, runId, event)
      },
      onPermissionCreated: async (taskId, tabId, request) => {
        const summary = request.title || request.description || 'Permission required'
        await this.taskManager.markApprovalBlocked(tabId, request.requestId, summary)
        const approvals = await this.listMirroredApprovals()
        this.emit({ type: 'approvals_changed', approvals })
        const task = await this.taskManager.getTask(taskId)
        const peek: BotPeekMessage = {
          id: `approval-${request.requestId}`,
          kind: 'approval',
          text: summary,
          statusBadge: 'blocked_approval',
          projectName: task ? basename(task.projectCwd) : undefined,
          taskId,
          requestId: request.requestId,
          createdAt: Date.now()
        }
        this.emit({ type: 'peek', message: peek })
      },
      onPermissionCleared: async (_taskId, tabId) => {
        const remaining = getRegisteredExternalAgentHost()?.getPendingPermissions(tabId) ?? []
        if (remaining.length === 0) {
          await this.taskManager.markApprovalResolved(tabId)
        }
        const approvals = await this.listMirroredApprovals()
        this.emit({ type: 'approvals_changed', approvals })
      },
      onRunSettled: async (outcome) => {
        this.progressMonitor.stopTrackingRun(outcome.taskId, outcome.runId)
        await this.taskManager.handleExternalRunOutcome(outcome)
        const approvals = await this.listMirroredApprovals()
        this.emit({ type: 'approvals_changed', approvals })
      },
      onExternalSessionClosed: async (tabId, origin, error) => {
        await this.taskManager.handleExternalSessionClosed(tabId, origin, error)
        const approvals = await this.listMirroredApprovals()
        this.emit({ type: 'approvals_changed', approvals })
      },
      onUserTakeoverInIdleSession: async (tabId) => {
        await this.taskManager.markSessionTakenOverOnUserPrompt(tabId)
      }
    })
    this.taskManager = new BotTaskManager({
      store: this.store,
      noticeQueue: this.noticeQueue,
      listOpenedProjects: listOpenedCwds,
      isAllowedProject: async (cwd) => {
        const { isManagedPigProjectDir } = await import('../project-relocate')
        return isManagedPigProjectDir(cwd)
      },
      reserveNewProject: async (input, check) => {
        const { reserveManagedProjectDirectory } = await import('../project-relocate')
        const reserved = await reserveManagedProjectDirectory(input.folderName, check)
        return { cwd: reserved.cwd, createdTarget: reserved.createdTarget }
      },
      initializeNewProject: async (cwd, input) => {
        const { initializeManagedProjectDirectory } = await import('../project-relocate')
        await initializeManagedProjectDirectory(cwd, {
          fromWorkspaceSubpath: input.fromWorkspaceSubpath,
          botWorkspaceDir: this.workspaceDir,
          initGit: true,
          createdTarget: input.createdTarget
        })
      },
      createWorktree: (projectCwd, options) => projectWorktrees.create(projectCwd, options),
      verifyBotWorktree: (projectCwd, cwd, taskId) => projectWorktrees.verifyBotWorktree(projectCwd, cwd, taskId),
      removeWorktree: async (projectCwd, cwd, { check, ...bot }) => {
        const { closeSessionsForCwd } = await import('../pi/session-registry')
        const { removeProjectSessions } = await import('../pi/session-removal')
        const { removeOpenProjectWorkspaces } = await import('../open-project-sessions')
        await projectWorktrees.remove(
          projectCwd,
          cwd,
          async () => {
            await closeSessionsForCwd(cwd, 'worktree_deleted')
            await getRegisteredExternalAgentHost()?.closeSessionsForCwd(cwd, 'cwd_removed')
          },
          () => removeProjectSessions(cwd),
          { bot, check }
        )
        await removeOpenProjectWorkspaces([cwd]).catch(() => {})
      },
      worktreeDeletionInfo: (projectCwd, cwd) => projectWorktrees.deletionInfo(projectCwd, cwd),
      launchBackendSession: (params) => this.launchBackendSession(params),
      steerBackendSession: (params) => {
        if (params.executor && params.executor !== 'pi') {
          this.externalBackend.steer(params.sessionId, params.instruction, params.behavior ?? 'followUp')
          return
        }
        steerBackendSession(params)
      },
      stopSession: (sessionId, origin, executor) =>
        executor && executor !== 'pi'
          ? this.externalBackend.stop(sessionId)
          : stopSessionExecution(sessionId, origin),
      cleanupSessionProcesses: (sessionId, executor) =>
        executor && executor !== 'pi' ? undefined : closeSessionProcesses(sessionId),
      restoreSessionCapabilities: (sessionId, executor) =>
        executor && executor !== 'pi'
          ? this.externalBackend.releaseOwnership(sessionId)
          : this.restoreManagedSession(sessionId),
      onTaskUpdated: (task) => {
        const activeRun = task.runs.find((run) => run.runId === task.activeRunId)
        if (isBotTaskActive(task.status)) this.activeTaskIds.add(task.taskId)
        else this.activeTaskIds.delete(task.taskId)
        if (!isBotTaskActive(task.status) || activeRun?.status === 'stopping') {
          this.progressMonitor.stopTrackingTask(task.taskId)
        } else {
          this.progressMonitor.setTaskBlockedApproval(task.taskId, task.status === 'blocked_approval')
        }
        this.emit({ type: 'task_updated', task })
        this.noticeQueue.notifyStateChanged()
      },
      onTasksReplaced: (tasks) => {
        this.syncActiveTaskIds(tasks)
        this.progressMonitor.syncTasks(tasks)
        this.emit({ type: 'tasks_replaced', tasks })
        this.noticeQueue.notifyStateChanged()
      }
    })

    this.dispatcher = new BotDispatcher({
      sendPrompt: (req) => this.sendToBotSession(req),
      abortCurrent: async () => {
        await this.agentSession?.abort()
      },
      appendTimeline: (item) => this.appendTimelineAndBroadcast(item),
      onStreamingChanged: (streaming, activityPhase, reportingTaskIds) => {
        if (!streaming) {
          this.clearStreamingReplies(true)
          this.clearStreamingUiCard(true)
        }
        this.emit({
          type: 'streaming_changed',
          streaming,
          activityPhase,
          ...(reportingTaskIds?.length ? { reportingTaskIds } : {})
        })
      },
      onActivityChanged: (activityPhase) => {
        this.emit({ type: 'activity_changed', activityPhase })
      },
      onUserTurnStarted: () => {
        this.speakingTiming.onUserTurnStarted()
        this.progressMonitor.onUserTurnStarted()
      },
      onTaskTopicTouched: () => {
        this.speakingTiming.onTaskTopicTouched()
        this.progressMonitor.onTaskTopicTouched()
      },
      claimPendingNotices: () => this.noticeQueue.claimPendingForUserTurn(),
      settleClaimedNotices: (noticeIds, outcome) => this.noticeQueue.settleClaimedNotices(noticeIds, outcome),
      onUserIdle: () => {
        this.noticeQueue.notifyUserIdle()
        this.progressMonitor.notifyBotIdle()
      },
      onProgressTurnEnded: () => {
        this.clearStreamingReplies(true)
      },
      onDeliveryState: (taskId, runId, state, noticeId, error) =>
        this.taskManager.markDeliveryState(taskId, runId, state, { noticeId, error })
    })

    this.noticeQueue.setDeliverer({
      isUserBusy: () => this.dispatcher.isUserBusy(),
      evaluateTiming: (pending, now) => this.speakingTiming.evaluate(pending, now),
      onQueuedReportTasksChanged: (taskIds) => {
        this.emit({ type: 'queued_reports_changed', taskIds })
      },
      deliverBatch: async (notices) => {
        try {
          return await this.dispatcher.deliverNotices(notices)
        } finally {
          this.progressMonitor.notifyBotIdle()
        }
      }
    })
  }

  private syncActiveTaskIds(tasks: readonly BotTask[]): void {
    this.activeTaskIds.clear()
    for (const task of tasks) {
      if (isBotTaskActive(task.status)) {
        this.activeTaskIds.add(task.taskId)
      }
    }
  }

  private get workspaceDir(): string {
    return join(this.botDir, 'workspace')
  }

  private get sessionsDir(): string {
    return join(this.botDir, 'sessions')
  }

  subscribe(listener: (event: BotEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private static readonly MAX_SNAPSHOT_RETRIES = 5
  private eventCursor = 0
  private snapshotVersion = 0
  private peekVersion = 0

  private emit(event: BotEvent): void {
    const cursor = ++this.eventCursor
    if (event.type === 'peek') {
      this.peekVersion += 1
    } else if (
      event.type !== 'reply_stream' &&
      event.type !== 'ui_card_stream' &&
      event.type !== 'activity_changed' &&
      event.type !== 'streaming_changed' &&
      event.type !== 'permission_changed' &&
      event.type !== 'queued_reports_changed' &&
      event.type !== 'task_progress_changed'
    ) {
      this.snapshotVersion += 1
    }
    event = { ...event, cursor }
    for (const listener of [...this.listeners]) {
      try { listener(event) } catch (error) { console.error('BotService listener error:', error) }
    }
  }

  initialize(): Promise<void> {
    return this.initialization ??= this.initializeOnce().catch((error) => {
      this.initialization = null
      throw error
    })
  }

  private async initializeOnce(): Promise<void> {
    await mkdir(this.workspaceDir, { recursive: true, mode: 0o700 })
    const state = await this.store.ensureState()
    setCurrentBotSessionId(state.sessionId)
    this.currentSurface = state.lastSurface
    this.currentDefaultExecutor = state.delegateExecutor ?? 'pi'
    this.speakingTiming.setSurface(state.lastSurface)
    this.progressMonitor.setSurface(state.lastSurface)
    this.progressMonitor.setWindowFocused(Boolean(BrowserWindow.getFocusedWindow()))
    if (typeof app?.on === 'function') {
      const onWindowFocus = () => this.progressMonitor.setWindowFocused(true)
      const onWindowBlur = () => this.progressMonitor.setWindowFocused(Boolean(BrowserWindow.getFocusedWindow()))
      app.on('browser-window-focus', onWindowFocus)
      app.on('browser-window-blur', onWindowBlur)
      this.cleanups.push(() => {
        app.off?.('browser-window-focus', onWindowFocus)
        app.off?.('browser-window-blur', onWindowBlur)
      })
    }

    // Bot operates in full-access by default; restore full-access if an older override persisted another mode.
    const perm = sessionPermission(state.sessionId)
    if (!perm.overridden || perm.mode !== 'full-access') {
      await saveSessionPermission(state.sessionId, 'full-access')
    }

    await this.taskManager.initialize()
    this.syncActiveTaskIds(await this.taskManager.listTasks())

    // Hook into unified stop coordinator for live Bot-managed sessions.
    this.cleanups.push(
      sessionStopCoordinator.registerParticipant({
        onBeforeStop: async (sessionId, origin) => {
          await Promise.all([
            this.fallbackTasks.markStopping(sessionId, origin),
            this.taskManager.handleBeforeSessionStop(sessionId, origin)
          ])
        },
        onAfterStop: (sessionId) => this.taskManager.handleAfterSessionStop(sessionId)
      })
    )

    // Hook into approval lifecycle to mirror background task approvals into Bot page and peek bubble.
    this.cleanups.push(
      onApprovalLifecycle((event) => {
        void this.handleApprovalLifecycle(event)
      })
    )

    // Hook into permission changes so Bot page updates its mode selector live.
    this.cleanups.push(
      onPermissionsChanged(() => {
        void this.store.readState().then((st) => {
          if (!st) return
          this.emit({ type: 'permission_changed', mode: sessionPermission(st.sessionId).mode })
        }).catch(() => {})
      })
    )

    // Keep Bot's uninitialized/default model controls in sync when global defaults or available models change.
    this.cleanups.push(onDefaultSettingsChanged(() => { void this.syncControls() }))
    this.cleanups.push(onModelCatalogChanged(() => { void this.syncControls() }))

    this.backendTracker = getSessionAgentController()?.tasks ?? this.fallbackTasks
    this.cleanups.push(this.backendTracker.subscribeFinished(task => this.onManagedTaskFinished(task)))
  }

  private async ensureBotSession(): Promise<AgentSession> {
    await this.initialize()
    if (this.agentSession) return this.agentSession
    if (this.sessionInitPromise) return this.sessionInitPromise

    this.sessionInitPromise = (async () => {
      const state = await this.store.ensureState()
      await mkdir(this.workspaceDir, { recursive: true, mode: 0o700 })
      await mkdir(this.sessionsDir, { recursive: true, mode: 0o700 })
      // Resume the persisted Bot session by exact ID when present, otherwise mint a new one with
      // state.sessionId so SessionManager.getSessionId() matches permissions, memory, and persona.
      const existingFile = SessionManager.findById(this.workspaceDir, state.sessionId, this.sessionsDir)
      const sessionManager = existingFile
        ? SessionManager.open(existingFile, this.sessionsDir, this.workspaceDir)
        : SessionManager.create(this.workspaceDir, this.sessionsDir, { id: state.sessionId })

      const botExtension = createBotExtension({
        taskManager: this.taskManager,
        getPermissionMode: () => sessionPermission(state.sessionId).mode,
        onPermissionsChanged,
        getDefaultExecutor: () => this.currentDefaultExecutor,
        listExecutors: (refresh) => this.externalBackend.listExecutors(refresh),
        listOpenedProjects: async () => {
          const { listManagedPigProjects } = await import('../project-relocate')
          const [cwds, managed] = await Promise.all([listOpenedCwds(), listManagedPigProjects()])
          const openedSet = new Set(cwds)
          const allCwds = [...cwds, ...managed.filter((cwd) => !openedSet.has(cwd))]
          return Promise.all(allCwds.map(async (cwd) => {
            const hasGit = await isGitProject(cwd).catch(() => false)
            const branch = hasGit ? await resolveGitBranch(cwd).catch(() => undefined) : undefined
            return {
              cwd,
              name: basename(cwd),
              hasGit,
              ...(branch ? { branch } : {}),
              inSidebar: openedSet.has(cwd)
            }
          }))
        },
        openProject: async (path, check) => {
          const project = await openProjectDirectory(path, check)
          const { sendToAllWindows } = await import('../ipc/send')
          sendToAllWindows('projects:changed', project.cwd)
          return { cwd: project.cwd, name: project.name }
        },
        requestMoveProject: async (input) => {
          const { requestMoveProjectDialog } = await import('../project-relocate')
          const target = await requestMoveProjectDialog(input.projectCwd, {
            suggestedFolderName: input.suggestedFolderName,
            suggestedParentDir: input.suggestedParentDir
          })
          return { cwd: target.cwd, name: target.name, status: 'dialog_opened' as const }
        },
        inspectTaskSession: (task) => this.inspectTaskSession(task),
        confirmAction: async (title, message, ctx, signal) => {
          const win = this.settingsWindow(state.sessionId, ctx?.sessionManager)
          if (!win || !ctx?.hasUI) return false
          const mode = sessionPermission(state.sessionId).mode
          const invalidated = new AbortController()
          const approvalSignal = AbortSignal.any([invalidated.signal, ...(signal ? [signal] : [])])
          const check = () => {
            approvalSignal.throwIfAborted()
            if (this.settingsWindow(state.sessionId, ctx.sessionManager) !== win ||
                restrictPermissionMode(mode, sessionPermission(state.sessionId).mode) !== mode) {
              throw new Error('Bot session or permission mode changed; request the operation again')
            }
          }
          const unwatch = onPermissionsChanged(() => {
            try { check() } catch (error) { invalidated.abort(error) }
          })
          try {
            check()
            const choice = await ctx.ui.select(title, ['Approve', 'Deny'], {
              signal: approvalSignal,
              approval: { message }
            } as unknown as Parameters<typeof ctx.ui.select>[2])
            check()
            return choice === 'Approve'
          } finally {
            unwatch()
          }
        },
        consumeStreamingReplyId: (toolCallId) => {
          const entry = this.streamingReplyIds.get(toolCallId)
          this.streamingReplyIds.delete(toolCallId)
          if (this.pendingStreamFlush && this.queuedStreamingReply?.toolCallId === toolCallId) {
            clearTimeout(this.pendingStreamFlush)
            this.pendingStreamFlush = null
            this.queuedStreamingReply = null
          }
          if (this.activeStreamingReply?.toolCallId === toolCallId) {
            this.activeStreamingReply = null
          }
          return entry?.id
        },
        onSendMessage: async (item) => {
          await this.appendTimelineAndBroadcast(item)
        },
        onReactMessage: async (input) => {
          return this.applyBotReaction(input)
        },
        onSideEffect: (toolName) => {
          this.dispatcher.markSideEffect(toolName)
        },
        onProjectTouched: (projectCwd) => {
          this.dispatcher.recordTurnProject(projectCwd)
        },
        onTaskDelegated: (taskId, explicitIssueNumbers) => {
          const linked = [
            ...new Set([
              ...(explicitIssueNumbers ?? []),
              ...this.activeTurnIssues
            ])
          ]
          if (linked.length > 0) {
            void kanban.linkBotTask(linked, taskId).catch((error) => {
              console.error('Kanban Bot task link failed:', error)
            })
          }
        }
      })

      // Resolve and freeze the target model & thinking level before creating the SDK runtime:
      // Pi SDK appends a default thinking_level_change (medium) to existing JSONL files that lack one,
      // so re-reading history after createSessionRuntime() would mistake that synthetic default for user intent.
      const desiredSelection = await this.resolveBotSelection(null, { ignoreSessionDefaults: true })

      let session: AgentSession | null = null
      try {
        session = await createSessionRuntime(
          this.workspaceDir,
          sessionManager,
          botMainFeatureIds(),
          undefined,
          {
            identity: true,
            isolatedWorkspace: true,
            toolPreferences: { tools: { ...BOT_MAIN_DISABLED_TOOLS }, mcp: {} },
            extraExtensions: [{ name: 'pig-bot', factory: botExtension }]
          }
        )
        await applySessionTools(session, BOT_MAIN_DISABLED_TOOLS, true)

        const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
        if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
          const ui = await createExtensionUI(win, state.sessionId, 'extension')
          await session.bindExtensions({ uiContext: ui })
        }
        this.sessionWindow = win ?? null

        const controls = await this.applyResolvedControlsToSession(session, true, desiredSelection)

        this.sessionUnsub?.()
        this.sessionUnsub = session.subscribe((event) => {
          this.handleBotSessionEvent(session!, event)
        })

        this.agentSession = session
        this.publishControls(controls)
        return session
      } catch (error) {
        this.sessionWindow = null
        this.sessionUnsub?.()
        this.sessionUnsub = null
        if (session && this.agentSession !== session) {
          try { session.dispose() } catch {}
        }
        throw error
      }
    })().finally(() => {
      this.sessionInitPromise = null
    })

    return this.sessionInitPromise
  }

  private static sameTaskIds(a?: string[], b?: string[]): boolean {
    if (a === b) return true
    if (!a || !b || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false
    }
    return true
  }

  private emitStreamingReply(candidate: NonNullable<BotService['queuedStreamingReply']>): void {
    const content = stripStreamingBotTags(candidate.rawContent)
    if (!content) return
    const prev = this.activeStreamingReply
    if (
      prev &&
      prev.id === candidate.id &&
      prev.content === content &&
      prev.messageType === candidate.messageType &&
      BotService.sameTaskIds(prev.taskIds, candidate.taskIds)
    ) {
      return
    }
    const next: BotStreamingReply = {
      id: candidate.id,
      toolCallId: candidate.toolCallId,
      messageType: candidate.messageType,
      content,
      ...(candidate.taskIds?.length ? { taskIds: candidate.taskIds } : {}),
      createdAt: candidate.createdAt
    }
    this.dispatcher.markStreamingReplyVisible()
    this.activeStreamingReply = next
    this.emit({ type: 'reply_stream', reply: next })
  }

  private pushStreamingReply(
    candidate: NonNullable<BotService['queuedStreamingReply']>,
    immediate = false
  ): void {
    // Strip hidden tags only when actually emitting (first frame, 16ms flush, or toolcall_end)
    // instead of running full-string regexes on every raw toolcall_delta token.
    if (!this.activeStreamingReply || this.activeStreamingReply.id !== candidate.id || immediate) {
      if (this.pendingStreamFlush) {
        clearTimeout(this.pendingStreamFlush)
        this.pendingStreamFlush = null
      }
      this.queuedStreamingReply = null
      this.emitStreamingReply(candidate)
      return
    }
    this.queuedStreamingReply = candidate
    if (!this.pendingStreamFlush) {
      this.pendingStreamFlush = setTimeout(() => {
        this.pendingStreamFlush = null
        const pending = this.queuedStreamingReply
        this.queuedStreamingReply = null
        if (pending && this.dispatcher.isTurnActive()) {
          this.emitStreamingReply(pending)
        }
      }, 16)
    }
  }

  private clearSingleStreamingReply(toolCallId: string, emitNull: boolean): void {
    const entry = this.streamingReplyIds.get(toolCallId)
    this.streamingReplyIds.delete(toolCallId)
    if (this.queuedStreamingReply?.toolCallId === toolCallId) {
      if (this.pendingStreamFlush) {
        clearTimeout(this.pendingStreamFlush)
        this.pendingStreamFlush = null
      }
      this.queuedStreamingReply = null
    }
    if (entry && this.activeStreamingReply?.id === entry.id) {
      this.activeStreamingReply = null
      if (emitNull) {
        this.emit({ type: 'reply_stream', reply: null })
      }
    }
  }

  private pushStreamingUiCard(card: WidgetPendingCard): void {
    const prev = this.activeStreamingUiCard
    if (prev && prev.id === card.id && prev.title === card.title && prev.description === card.description && prev.height === card.height && prev.kind === card.kind) return
    const next: WidgetPendingCard = { ...card, createdAt: prev?.id === card.id ? prev.createdAt : Date.now() }
    this.activeStreamingUiCard = next
    this.emit({ type: 'ui_card_stream', card: next })
  }

  private clearStreamingUiCard(emitNull: boolean, toolCallId?: string): void {
    if (!this.activeStreamingUiCard || (toolCallId && this.activeStreamingUiCard.id !== toolCallId)) return
    this.activeStreamingUiCard = null
    if (emitNull) this.emit({ type: 'ui_card_stream', card: null })
  }

  private clearStreamingReplies(emitNull: boolean): void {
    if (this.pendingStreamFlush) {
      clearTimeout(this.pendingStreamFlush)
      this.pendingStreamFlush = null
    }
    this.queuedStreamingReply = null
    this.streamingReplyIds.clear()
    if (this.activeStreamingReply !== null) {
      this.activeStreamingReply = null
      if (emitNull) {
        this.emit({ type: 'reply_stream', reply: null })
      }
    }
  }

  private handleBotSessionEvent(session: AgentSession, event: AgentSessionEvent): void {
    if (event.type === 'message_start' && event.message.role === 'user') {
      this.dispatcher.markSteeredUserMessageStarted()
      return
    }
    if (event.type === 'message_update' && event.message.role === 'assistant') {
      const aEvent = event.assistantMessageEvent
      if (
        aEvent.type === 'thinking_start' ||
        aEvent.type === 'thinking_delta' ||
        aEvent.type === 'text_start' ||
        aEvent.type === 'text_delta'
      ) {
        if (!this.activeStreamingReply) {
          this.dispatcher.markThinkingActivity()
        }
        return
      }
      if (
        aEvent.type === 'toolcall_start' ||
        aEvent.type === 'toolcall_delta' ||
        aEvent.type === 'toolcall_end'
      ) {
        const block = aEvent.type === 'toolcall_end' ? aEvent.toolCall : event.message.content[aEvent.contentIndex]
        if (!block || block.type !== 'toolCall') return
        if (block.name === 'send_message') {
          if (!this.dispatcher.isTurnActive()) return
          const isProgressTurn = this.dispatcher.isProgressCheckinTurn()
          if (isProgressTurn && !this.progressMonitor.hasActiveTargets(this.dispatcher.progressCheckinTargets())) {
            return
          }
          const args = (block.arguments ?? {}) as Record<string, unknown>
          const rawContent = typeof args.content === 'string' ? args.content : ''
          if (!rawContent) return
          let entry = this.streamingReplyIds.get(block.id)
          if (!entry) {
            entry = { id: randomUUID(), createdAt: Date.now() }
            this.streamingReplyIds.set(block.id, entry)
          }
          const messageType = isProgressTurn
            ? 'text'
            : args.type === 'delivery' || args.type === 'attachment'
              ? args.type
              : 'text'
          const taskIds = isProgressTurn
            ? undefined
            : Array.isArray(args.taskIds)
              ? args.taskIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
              : undefined
          this.pushStreamingReply(
            {
              id: entry.id,
              toolCallId: block.id,
              messageType,
              rawContent,
              ...(taskIds?.length ? { taskIds } : {}),
              createdAt: entry.createdAt
            },
            aEvent.type === 'toolcall_end'
          )
          return
        }
        if (aEvent.type === 'toolcall_start') {
          const def = session.getToolDefinition(block.name)
          this.dispatcher.markToolPreparation(block.name, def?.annotations, def?.namespace?.name)
        } else if (aEvent.type === 'toolcall_delta' && block.name === 'codemode' && typeof (block.arguments as Record<string, unknown> | undefined)?.code === 'string' && ((block.arguments as Record<string, unknown>).code as string).includes(`${WIDGET_TOOL_NAME}(`)) {
          this.dispatcher.markToolPreparation(WIDGET_TOOL_NAME, undefined, WIDGET_NAMESPACE)
        }
        if ((block.name === WIDGET_TOOL_NAME || block.name === 'codemode') && this.dispatcher.isTurnActive()) {
          const pendingUi = extractWidgetPendingFromToolCall(block.id, block.name, (block.arguments ?? {}) as Record<string, unknown>)
          if (pendingUi) this.pushStreamingUiCard(pendingUi)
        }
      }
      return
    }
    if (event.type === 'tool_execution_start') {
      const def = session.getToolDefinition(event.toolName)
      this.dispatcher.markToolActivity(event.toolName, def?.annotations, def?.namespace?.name)
      return
    }
    if (event.type === 'tool_execution_end') {
      if (event.toolName === 'send_message' && event.isError) {
        this.clearSingleStreamingReply(event.toolCallId, true)
      }
      this.clearStreamingUiCard(true, event.toolCallId)
      return
    }
    if (event.type === 'agent_end') {
      this.clearStreamingReplies(true)
      this.clearStreamingUiCard(true)
    }
  }

  private async sendToBotSession(req: BotPromptRequest): Promise<void> {
    const session = await this.ensureBotSession()
    if (req.streamingBehavior === 'steer' && !session.isStreaming) {
      throw new BotSteerExpiredError()
    }
    const runtime = await startModelRuntime()
    const hasAvailableModel = Boolean(
      session.model &&
      runtime.getAvailableSnapshot().some(
        (candidate) => candidate.provider === session.model!.provider && candidate.id === session.model!.id
      )
    )
    if (!hasAvailableModel) {
      const controls = await this.applyResolvedControlsToSession(session, true)
      if (this.controlsKey(controls) !== this.lastEmittedControlsKey) {
        this.publishControls(controls)
      }
    }
    const images = req.images?.map((img) => ({
      type: 'image' as const,
      data: img.data,
      mimeType: img.mimeType
    }))
    let text = req.text
    if (req.textAttachments?.length) {
      const normalized = req.textAttachments.map((att) => ({
        ...att,
        byteSize: att.byteSize ?? utf8ByteLength(att.text)
      }))
      if (!isInlinePastedTextAttachments(text, normalized)) {
        const extra = req.textAttachments.map((att) => `\n\n[Attached text]\n${att.text}`).join('')
        text = `${text}${extra}`
      }
    }
    await awaitCompactionBeforePrompt(session.sessionId, session)
    if (req.streamingBehavior === 'steer' && !session.isStreaming) {
      throw new BotSteerExpiredError()
    }
    const prevLastMessage = session.messages.at(-1)
    await session.prompt(text, {
      ...(images?.length ? { images } : {}),
      ...(req.streamingBehavior ? { streamingBehavior: req.streamingBehavior } : {}),
      // Never allow a late steer submission to start an unowned standalone run once the active
      // prompt ends; throwing lets BotDispatcher queue it into the next formal user burst instead.
      ...(req.streamingBehavior === 'steer'
        ? {
            beforeStart: () => {
              throw new BotSteerExpiredError()
            }
          }
        : {})
    })
    if (!req.streamingBehavior) {
      const assistantError = extractTrailingAssistantError(session.messages, prevLastMessage)
      if (assistantError) throw new Error(assistantError)
    }
  }

  private notificationWindow(): BrowserWindow | undefined {
    if (this.sessionWindow && !this.sessionWindow.isDestroyed() && !this.sessionWindow.webContents.isDestroyed()) {
      return this.sessionWindow
    }
    const candidates = [BrowserWindow.getFocusedWindow(), ...BrowserWindow.getAllWindows()]
    return candidates.find((win): win is BrowserWindow => Boolean(win && !win.isDestroyed() && !win.webContents.isDestroyed()))
  }

  private async notifyBotReply(sessionId: string, title: string, reply: string): Promise<void> {
    const win = this.notificationWindow()
    if (!win) return
    const signal = this.notificationLifetime.signal
    if (this.notifyCompletion) {
      await this.notifyCompletion(sessionId, win, signal, { title, reply })
      return
    }
    const { sendCompletionNotification } = await import('../completion-notification')
    await sendCompletionNotification(sessionId, win, signal, { title, reply })
  }

  private async appendTimelineAndBroadcast(item: BotTimelineItem): Promise<void> {
    const isProgressTurn = item.kind === 'assistant' && this.dispatcher.isProgressCheckinTurn()
    if (isProgressTurn) {
      if (!this.progressMonitor.hasActiveTargets(this.dispatcher.progressCheckinTargets())) {
        this.clearStreamingReplies(true)
        return
      }
      const normalized: Extract<BotTimelineItem, { kind: 'assistant' }> = {
        id: item.id,
        kind: 'assistant',
        messageType: 'text',
        content: item.content,
        createdAt: item.createdAt
      }
      await this.store.appendTimelineItem(normalized)
      this.emit({ type: 'timeline_item', item: normalized, silent: true })
      return
    }

    await this.store.appendTimelineItem(item)
    if (item.kind === 'ui_card') this.clearStreamingUiCard(false)
    if (item.kind === 'assistant') {
      this.speakingTiming.onAssistantReply()
      this.progressMonitor.onAssistantReply()
    }
    this.emit({ type: 'timeline_item', item })

    if (item.kind === 'ui_card') {
      if (this.currentSurface !== 'bot') this.unreadCount++
      this.emit({ type: 'peek', message: { id: item.id, kind: 'message', text: item.card.spec.title.slice(0, 240), createdAt: item.createdAt } })
    } else if (item.kind === 'assistant' || item.kind === 'system_fallback') {
      if (this.currentSurface !== 'bot') {
        this.unreadCount++
      }
      let meta: { statusBadge?: string; projectName?: string; taskId?: string } | undefined
      const firstTaskId = item.taskIds?.[0] ?? this.dispatcher.singleNoticeTaskId()
      if (firstTaskId) {
        const task = await this.taskManager.getTask(firstTaskId)
        if (task) {
          meta = {
            taskId: task.taskId,
            projectName: basename(task.projectCwd),
            statusBadge: task.status
          }
        }
      }
      const peek = projectTimelineItemToPeek(item, meta)
      this.emit({ type: 'peek', message: peek })

      if (meta?.statusBadge !== 'taken_over' && !this.dispatcher.isTakeoverOnlyTurn()) {
        const state = await this.store.readState().catch(() => null)
        if (state) {
          const title = meta?.projectName ? `${t('bot.title')} · ${meta.projectName}` : t('bot.title')
          const rawReply = item.kind === 'assistant' ? item.content : item.text
          const reply = stripHiddenBotTags(rawReply) || (item.kind === 'assistant' && item.attachments?.length
            ? item.attachments.map((att) => att.name).join(', ')
            : '')
          void this.notifyBotReply(state.sessionId, title, reply).catch((error: unknown) => {
            console.error('Could not send Bot completion notification:', error)
          })
        }
      }
    }
  }

  private onManagedTaskFinished(task: SessionAgentTask): void {
    void this.taskManager.handleSessionTaskFinished(task).catch((error) => {
      console.error('Bot task finalization error:', error)
    })
  }

  private async launchBackendSession(params: BotBackendLaunchParams): Promise<BotBackendLaunchResult> {
    if (params.executor !== 'pi') {
      const launched = await this.externalBackend.launch({
        task: params.task,
        runId: params.run.runId,
        provider: params.executor,
        cwd: params.cwd,
        prompt: params.prompt,
        callerPermissionMode: params.callerPermissionMode,
        model: params.externalModel,
        thoughtLevel: params.externalThoughtLevel,
        skipPermissionsOverride: params.externalSkipPermissions
      })
      this.progressMonitor.trackRun({
        taskId: params.task.taskId,
        runId: params.run.runId,
        sessionId: launched.tabId,
        projectCwd: params.task.projectCwd,
        title: params.task.title,
        mode: params.task.mode,
        startedAt: params.run.startedAt
      })
      return {
        sessionId: launched.tabId,
        externalMeta: launched.externalMeta,
        afterRegistered: () => {
          launched.startPrompt()
        }
      }
    }
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!win || win.isDestroyed()) {
      throw new Error('An open Pig window is required to run background project sessions')
    }
    const state = await this.store.ensureState()
    // Legacy tasks can have many sessions. A failed launch with no session must not break the chain.
    const previous = params.task.runs.findLast(run => run.sessionId)
    const sessionId = previous?.sessionId ?? createPendingSession(params.cwd, win, { draft: false }).sessionId
    const lease = reserveSessionControl(sessionId)
    this.launchingSessions.add(sessionId)
    try {
      if (previous) {
        if (resolve(previous.cwd) !== resolve(params.cwd)) throw new Error('Task workspace changed')
        await this.resumeManagedSession(sessionId, params.cwd, win)
      }
      return await this.startManagedSession(sessionId, win, state.sessionId, params, lease.token, Boolean(previous))
    } catch (error) {
      if (!previous) await this.restoreManagedSession(sessionId)
      throw error
    } finally {
      lease.release()
      this.launchingSessions.delete(sessionId)
    }
  }

  private async resumeManagedSession(sessionId: string, cwd: string, win: BrowserWindow): Promise<void> {
    if (this.restoringOverlays.has(sessionId) || this.backendTracker.active(sessionId) || isNavigatingSessionBranch(sessionId)) {
      throw new Error('Task session is busy')
    }
    if (!getLive(sessionId)) {
      const paths = (await listProjectFiles(cwd)).filter(path => path.endsWith(`_${sessionId}.jsonl`))
      if (paths.length !== 1) throw new Error('Original Bot session missing or ambiguous; cannot resume')
      const header = readSessionHeader(paths[0]!)
      if (header.sessionId !== sessionId || resolve(header.cwd) !== resolve(cwd)) throw new Error('Original Bot session changed')
      const opened = await openSession(paths[0]!, win)
      if (opened.sessionId !== sessionId || resolve(opened.cwd) !== resolve(cwd)) throw new Error('Original Bot session changed')
    }
    const live = getLive(sessionId)
    if (live && (!managedOverlays.has(sessionId) || resolve(live.cwd) !== resolve(cwd) ||
        !live.agentSession.isIdle || live.agentSession.isBashRunning || isSessionRunActive(live.agentSession))) {
      throw new Error('Original session is busy or no longer Bot-managed')
    }
  }

  private async startManagedSession(sessionId: string, win: BrowserWindow, controllerId: string, params: BotBackendLaunchParams, controlToken: symbol, resuming: boolean): Promise<BotBackendLaunchResult> {
    // Enforce permission ceiling (never escalate above Bot's current mode; read tasks locked to read-only).
    const ceiling = restrictPermissionMode(params.permissionMode, sessionPermission(controllerId).mode)
    const mode = resuming ? restrictPermissionMode(ceiling, sessionPermission(sessionId).mode) : ceiling
    if (params.task.mode === 'write' && mode === 'read-only') throw new Error('Bot is no longer authorized to launch a write task')
    if (!resuming || sessionPermission(sessionId).mode !== mode) await saveSessionPermission(sessionId, mode)

    managedOverlays.set(sessionId, { mode: params.task.mode, browser: params.capabilities?.browser })

    const live = await prepareSession(sessionId)
    if (resolve(live.cwd) !== resolve(params.cwd) || live.agentSession.sessionId !== sessionId) throw new Error('Task session changed')
    if (!resuming) await renameSession(sessionId, `[Bot] ${params.task.title}`).catch(() => {})

    // Model & thinking inheritance: TaskManager resolves per-run override -> Bot settings default -> Pig global default.
    const defaults = resuming && !params.modelOverride ? (await readDefaultSettings()).effective : undefined
    const model = params.modelOverride ?? defaults?.model
    if (model) await setSessionModel(sessionId, model.provider, model.id, controlToken)
    if (params.thinkingOverride) {
      // Apply directly on the managed AgentSession so settings-supported levels (including off/minimal)
      // work without rejecting hidden composer levels or mutating global remembered model preferences.
      const supported = thinkingLevelsFor(live.agentSession.model ?? null)
      if (!supported.includes(params.thinkingOverride)) {
        throw new Error(`Thinking level not supported: ${params.thinkingOverride}`)
      }
      live.agentSession.setThinkingLevel(params.thinkingOverride)
    } else if (defaults?.thinkingLevel) {
      live.agentSession.setThinkingLevel(defaults.thinkingLevel)
    }
    if (getLive(sessionId) !== live || !managedOverlays.has(sessionId)) throw new Error('Task session closed during setup')

    // Notify renderer project tree if this project is pinned in the sidebar.
    if ((await listOpenedCwds()).includes(params.task.projectCwd)) {
      const { canSendToWindow } = await import('../ipc/send')
      if (canSendToWindow(win)) {
        win.webContents.send('projects:changed', params.task.projectCwd)
      }
    }

    // Set up approval delegation so missing permissions mirror cleanly to Bot page.
    this.approvalRoutes.get(sessionId)?.()
    const releaseApprovalRoute = delegateApprovals(sessionId, {
      controllerId,
      sourceTitle: `${basename(params.task.projectCwd)} · ${params.task.title}`,
      check: () => {
        if (getLive(sessionId) !== live) throw new Error('Managed session closed')
      },
      allows: () => false
    })
    this.approvalRoutes.set(sessionId, releaseApprovalRoute)

    const tracker = this.backendTracker
    const releaseProgressSub = () => {
      const unsub = this.progressUnsubs.get(sessionId)
      this.progressUnsubs.delete(sessionId)
      unsub?.()
    }
    let sessionTaskId: string
    try {
      sessionTaskId = tracker.start(controllerId, sessionId, live.agentSession, () => {
        const release = this.approvalRoutes.get(sessionId)
        this.approvalRoutes.delete(sessionId)
        release?.()
        releaseProgressSub()
        this.progressMonitor.stopTrackingRun(params.task.taskId, params.run.runId)
      })
    } catch (error) {
      this.approvalRoutes.delete(sessionId)
      releaseApprovalRoute()
      throw error
    }
    releaseProgressSub()
    this.progressMonitor.trackRun({
      taskId: params.task.taskId,
      runId: params.run.runId,
      sessionId,
      projectCwd: params.task.projectCwd,
      title: params.task.title,
      mode: params.task.mode,
      startedAt: params.run.startedAt
    })
    if (typeof live.agentSession.subscribe === 'function') {
      const unsubProgress = live.agentSession.subscribe((event) => {
        this.progressMonitor.recordSessionEvent(params.task.taskId, params.run.runId, event)
      })
      this.progressUnsubs.set(sessionId, unsubProgress)
    }
    bindBackendSteer(live.agentSession, { tracker, controllerId, sessionTaskId, mode })
    const submission = promptSession(sessionId, { text: params.prompt }, {
      controlToken,
      literal: true,
      beforeSubmit: () => {
        tracker.assertSubmissionActive(sessionTaskId)
        if (getLive(sessionId) !== live || !managedOverlays.has(sessionId)) throw new Error('Task session changed before submission')
        if (sessionPermission(sessionId).mode !== mode || restrictPermissionMode(mode, sessionPermission(controllerId).mode) !== mode) {
          throw new Error('Bot permissions changed before the managed task started')
        }
      }
    })
    tracker.submitted(sessionTaskId, submission)
    return {
      sessionId, sessionTaskId,
      // An immediate rejection may settle before the ledger records this tracker ID.
      afterRegistered: () => {
        const snapshot = tracker.status(controllerId, sessionTaskId)
        if (snapshot.status !== 'running') this.onManagedTaskFinished(snapshot)
      }
    }
  }

  private async restoreManagedSession(sessionId: string): Promise<void> {
    const releaseProgress = this.progressUnsubs.get(sessionId)
    if (releaseProgress) {
      this.progressUnsubs.delete(sessionId)
      releaseProgress()
    }
    const releaseApproval = this.approvalRoutes.get(sessionId)
    if (releaseApproval) {
      this.approvalRoutes.delete(sessionId)
      releaseApproval()
    }
    const existing = this.restoringOverlays.get(sessionId)
    if (existing) return existing
    if (!managedOverlays.has(sessionId)) return
    const restoring = restoreManagedOverlay(sessionId).finally(() => this.restoringOverlays.delete(sessionId))
    this.restoringOverlays.set(sessionId, restoring)
    await restoring
  }

  private async inspectTaskSession(task: BotTask): Promise<{ recentMessages: Array<{ role: string; text: string }>; diffSummary?: string }> {
    const current = await this.taskManager.getTask(task.taskId)
    const activeRun = current && isBotTaskActive(current.status)
      ? current.runs.find(run => run.runId === current.activeRunId)
      : undefined
    const recentMessages: Array<{ role: string; text: string }> = []
    if (activeRun?.sessionId && current?.executor && current.executor !== 'pi') {
      recentMessages.push(...this.externalBackend.inspectMessages(activeRun.sessionId))
    } else if (activeRun?.sessionId && managedOverlays.has(activeRun.sessionId)) {
      const live = getLive(activeRun.sessionId)
      if (live) {
        const entries = live.agentSession.sessionManager.getEntries()
          .filter((e): e is Extract<typeof e, { type: 'message' }> => e.type === 'message')
          .slice(-8)
        for (const entry of entries) {
          const msg = entry.message
          const rawContent = 'content' in msg ? msg.content : undefined
          const text = Array.isArray(rawContent)
            ? rawContent.filter((b): b is { type: 'text'; text: string } => b.type === 'text').map((b) => b.text).join('\n').slice(0, 1500)
            : typeof rawContent === 'string' ? rawContent.slice(0, 1500) : ''
          if (text) recentMessages.push({ role: msg.role, text })
        }
      }
    }
    const liveInspection = this.progressMonitor.getRunInspection(task.taskId)
    return {
      recentMessages,
      ...(liveInspection ?? {}),
      diffSummary: current?.latestReceipt
        ? `${current.latestReceipt.changedFiles.length} files (+${current.latestReceipt.totalAdded}/-${current.latestReceipt.totalRemoved})`
        : undefined
    }
  }

  private async handleApprovalLifecycle(event: { type: 'created'; record: ReturnType<typeof listPendingApprovals>[number] } | { type: 'resolved'; id: string; owner: string }): Promise<void> {
    const state = await this.store.readState().catch(() => null)
    if (!state) return

    if (event.type === 'created') {
      const managed = await this.taskManager.getManagedSessionInfo(event.record.owner)
      if (managed) {
        await this.taskManager.markApprovalBlocked(event.record.owner, event.record.id, event.record.title)
      }
      if (managed || event.record.owner === state.sessionId || event.record.controller === state.sessionId) {
        const approvals = await this.listMirroredApprovals()
        this.emit({ type: 'approvals_changed', approvals })
        const peek: BotPeekMessage = {
          id: `approval-${event.record.id}`,
          kind: 'approval',
          text: event.record.message || event.record.title,
          statusBadge: 'blocked_approval',
          projectName: managed ? basename(managed.projectCwd) : undefined,
          taskId: managed?.taskId,
          requestId: event.record.id,
          createdAt: event.record.createdAt
        }
        this.emit({ type: 'peek', message: peek })
      }
    } else {
      const managed = await this.taskManager.getManagedSessionInfo(event.owner)
      if (managed) {
        await this.taskManager.markApprovalResolved(event.owner)
      }
      const approvals = await this.listMirroredApprovals()
      this.emit({ type: 'approvals_changed', approvals })
    }
  }

  async listMirroredApprovals(): Promise<BotMirroredApproval[]> {
    const state = await this.store.readState().catch(() => null)
    if (!state) return []
    const tasks = await this.taskManager.listTasks()
    const activeBySession = new Map<string, BotTask>()
    for (const task of tasks) {
      if (!task.activeRunId) continue
      const run = task.runs.find((r) => r.runId === task.activeRunId)
      if (run?.sessionId) activeBySession.set(run.sessionId, task)
    }

    const pending = listPendingApprovals()
    const mirrored: BotMirroredApproval[] = []
    for (const item of pending) {
      const task = activeBySession.get(item.owner)
      if (task || item.owner === state.sessionId || item.controller === state.sessionId) {
        mirrored.push({
          requestId: item.id,
          sessionId: item.owner,
          taskId: task?.taskId,
          taskTitle: task?.title,
          projectCwd: task?.projectCwd,
          projectName: task ? basename(task.projectCwd) : undefined,
          summary: item.message || item.title,
          kind: item.title,
          createdAt: item.createdAt
        })
      }
    }
    mirrored.push(...this.externalBackend.listPendingApprovals(tasks))
    return mirrored
  }

  async replyExternalApproval(tabId: string, requestId: string, optionId: string | null): Promise<void> {
    await this.initialize()
    this.externalBackend.replyApproval(tabId, requestId, optionId)
  }

  private controlsKey(controls: SessionControls | null): string {
    if (!controls) return 'null'
    return JSON.stringify([
      controls.model?.provider ?? null,
      controls.model?.id ?? null,
      controls.model?.name ?? null,
      controls.model?.providerName ?? null,
      controls.thinkingLevel,
      controls.modelThinkingLevel,
      controls.thinkingLevels
    ])
  }

  private publishControls(controls: SessionControls | null): void {
    this.lastEmittedControlsKey = this.controlsKey(controls)
    this.emit({ type: 'controls_changed', controls })
  }

  private async syncControls(): Promise<void> {
    try {
      const controls = await this.readBotControls()
      const key = this.controlsKey(controls)
      if (key === this.lastEmittedControlsKey) return
      this.lastEmittedControlsKey = key
      this.emit({ type: 'controls_changed', controls })
    } catch (error) {
      console.error('Failed to refresh Bot model controls:', error)
    }
  }

  private persistedSettingsCache: {
    file: string
    mtimeMs: number
    size: number
    value: { model: { provider: string; modelId: string } | null; thinkingLevel: ThinkingLevel | undefined }
  } | null = null

  private readPersistedSessionSettings(sessionId: string): {
    model: { provider: string; modelId: string } | null
    thinkingLevel: ThinkingLevel | undefined
  } | null {
    const existingFile = SessionManager.findById(this.workspaceDir, sessionId, this.sessionsDir)
    if (!existingFile) return null
    let mtimeMs = -1
    let size = -1
    try {
      const st = statSync(existingFile)
      mtimeMs = st.mtimeMs
      size = st.size
      if (
        this.persistedSettingsCache &&
        this.persistedSettingsCache.file === existingFile &&
        this.persistedSettingsCache.mtimeMs === mtimeMs &&
        this.persistedSettingsCache.size === size
      ) {
        return this.persistedSettingsCache.value
      }
    } catch {
      // Let indexSessionFile / SessionManager surface any real read error.
    }
    try {
      const index = indexSessionFile(existingFile)
      const value = fileSettings({ path: existingFile, index })
      if (size >= 0) this.persistedSettingsCache = { file: existingFile, mtimeMs, size, value }
      return value
    } catch (error) {
      if (!(error instanceof UnsupportedSessionFile)) throw error
      const sm = SessionManager.open(existingFile, this.sessionsDir, this.workspaceDir)
      const context = sm.buildSessionContext()
      const hasThinking = sm.getBranch().some((entry) => entry.type === 'thinking_level_change')
      const value = {
        model: context.model,
        thinkingLevel: hasThinking ? (context.thinkingLevel as ThinkingLevel) : undefined
      }
      if (size >= 0) this.persistedSettingsCache = { file: existingFile, mtimeMs, size, value }
      return value
    }
  }

  /**
   * Single source of truth for Bot model & thinking resolution shared by preview (`readBotControls`)
   * and live session materialization (`ensureBotSession` / `sendToBotSession`).
   * Only falls back when preferences are genuinely absent; read/parse errors propagate explicitly.
   */
  private async resolveBotSelection(
    session?: AgentSession | null,
    options?: { ignoreSessionDefaults?: boolean }
  ): Promise<{
    model: ReturnType<Awaited<ReturnType<typeof startModelRuntime>>['getAvailableSnapshot']>[number] | undefined
    controls: SessionControls | null
  }> {
    const runtime = await startModelRuntime()
    const [state, defaults] = await Promise.all([
      this.store.readState(),
      readDefaultSettings()
    ])
    const available = runtime.getAvailableSnapshot()
    const findAvailable = (provider: string, id: string) =>
      available.find((candidate) => candidate.provider === provider && candidate.id === id)

    const current = session ?? this.agentSession
    const useSession = !options?.ignoreSessionDefaults
    const currentModel = useSession && current?.model
      ? findAvailable(current.model.provider, current.model.id)
      : undefined
    const savedModel = state?.model ? findAvailable(state.model.provider, state.model.id) : undefined
    // Read persisted JSONL history lazily only when not already resolved by a live session or explicit Bot preference.
    const persisted = !currentModel && !savedModel && state?.sessionId
      ? this.readPersistedSessionSettings(state.sessionId)
      : null
    const persistedModel = persisted?.model
      ? findAvailable(persisted.model.provider, persisted.model.modelId)
      : undefined
    const defaultRef = defaults.effective.model
    const defaultModel = defaultRef ? findAvailable(defaultRef.provider, defaultRef.id) : undefined
    const model = currentModel ?? savedModel ?? persistedModel ?? defaultModel ?? available[0]
    if (!model) return { model: undefined, controls: null }

    const modelInfo = toModelInfo(model)
    const modelThinkingLevel = modelThinkingFromSettings(model)
    const supported = thinkingLevelsFor(model)
    const picker = pickerThinkingLevels(supported)
    const defaultThinking = defaultThinkingFromSettings(model)
    const sessionThinking = useSession && currentModel ? current?.thinkingLevel : undefined
    const persistedThinking = !savedModel ? persisted?.thinkingLevel : undefined
    const rawThinking = (
      sessionThinking ??
      state?.thinkingLevel ??
      persistedThinking ??
      modelThinkingLevel ??
      defaultThinking ??
      picker[0] ??
      supported[0] ??
      'off'
    ) as ThinkingLevel
    const thinkingLevel = clampThinking(rawThinking, supported)
    return {
      model,
      controls: {
        model: modelInfo,
        thinkingLevel,
        modelThinkingLevel,
        thinkingLevels: picker,
        contextUsage: null,
        steeringMessages: [],
        followUpMessages: []
      }
    }
  }

  private async applyResolvedControlsToSession(
    session: AgentSession,
    ignoreSessionDefaults: boolean,
    preResolved?: Awaited<ReturnType<BotService['resolveBotSelection']>>
  ): Promise<SessionControls | null> {
    const resolved = preResolved ?? await this.resolveBotSelection(session, { ignoreSessionDefaults })
    if (!resolved.model || !resolved.controls) return null
    if (
      !session.model ||
      session.model.provider !== resolved.model.provider ||
      session.model.id !== resolved.model.id
    ) {
      await session.setModel(resolved.model)
    }
    if (session.thinkingLevel !== resolved.controls.thinkingLevel) {
      session.setThinkingLevel(resolved.controls.thinkingLevel)
    }
    return this.readBotControls(session)
  }

  async readBotControls(session?: AgentSession | null): Promise<SessionControls | null> {
    return (await this.resolveBotSelection(session)).controls
  }

  async getSnapshot(): Promise<BotSnapshot> {
    await this.initialize()
    for (let attempt = 0; ; attempt++) {
      const versionBefore = this.snapshotVersion
      const peekBefore = this.peekVersion
      const cursorBefore = this.eventCursor
      const [state, timelinePage, tasks, approvals, controls] = await Promise.all([
        this.store.ensureState(),
        this.store.readTimelinePage({ limit: BOT_TIMELINE_PAGE_SIZE }),
        this.taskManager.listTasks(),
        this.listMirroredApprovals(),
        this.readBotControls()
      ])
      // Persisted reads may straddle a disk-mutating push; retry until consistent (bounded).
      // Purely in-memory streaming/activity/permission pushes are read synchronously below and
      // never invalidate the disk reads.
      if (versionBefore !== this.snapshotVersion && attempt < BotService.MAX_SNAPSHOT_RETRIES) continue
      const eventCursor =
        versionBefore === this.snapshotVersion && peekBefore === this.peekVersion
          ? this.eventCursor
          : cursorBefore
      return {
        eventCursor,
        state,
        timeline: timelinePage.items,
        timelineStart: timelinePage.start,
        timelineTotal: timelinePage.total,
        tasks,
        taskProgress: this.progressMonitor.getLiveProgressSnapshot(),
        queuedReportTaskIds: this.noticeQueue.queuedReportTaskIds(),
        streaming: this.dispatcher.isStreaming(),
        activityPhase: this.dispatcher.getActivityPhase(),
        reportingTaskIds: this.dispatcher.getReportingTaskIds(),
        streamingReply: this.activeStreamingReply,
        streamingUiCard: this.activeStreamingUiCard,
        unreadCount: this.unreadCount,
        approvals,
        controls,
        permissionMode: sessionPermission(state.sessionId).mode
      }
    }
  }

  async getTimelinePage(options: { before: number; limit?: number }): Promise<BotTimelinePage> {
    await this.initialize()
    return this.store.readTimelinePage(options)
  }

  async setSurface(surface: BotSurface): Promise<BotState> {
    await this.initialize()
    this.currentSurface = surface
    this.speakingTiming.setSurface(surface)
    this.progressMonitor.setSurface(surface)
    if (surface === 'bot') {
      this.progressMonitor.setWindowFocused(Boolean(BrowserWindow.getFocusedWindow()))
      this.unreadCount = 0
    }
    const next = await this.store.updateState((s) => ({ ...s, lastSurface: surface }))
    this.emit({ type: 'state_changed', state: next })
    this.noticeQueue.notifyStateChanged()
    if (surface === 'bot') {
      void this.syncControls()
    }
    return next
  }

  setComposerActivity(activity: BotComposerActivity): void {
    this.speakingTiming.setComposerActivity(activity)
    this.progressMonitor.setComposerActivity(activity)
    this.noticeQueue.notifyStateChanged()
  }

  async getPreferences(): Promise<{
    avatar: BotState['avatar']
    delegateExecutor: BotState['delegateExecutor']
    delegateModel: BotState['delegateModel']
    delegateThinkingLevel: BotState['delegateThinkingLevel']
    delegateExternal: BotState['delegateExternal']
  }> {
    await this.initialize()
    const state = await this.store.readState()
    return {
      avatar: state?.avatar,
      delegateExecutor: state?.delegateExecutor,
      delegateModel: state?.delegateModel,
      delegateThinkingLevel: state?.delegateThinkingLevel,
      delegateExternal: state?.delegateExternal
    }
  }

  async updatePreferences(
    patch: BotPreferencesPatch,
    check?: (current: {
      avatar: BotState['avatar']
      delegateExecutor: BotState['delegateExecutor']
      delegateModel: BotState['delegateModel']
      delegateThinkingLevel: BotState['delegateThinkingLevel']
      delegateExternal: BotState['delegateExternal']
    }) => void
  ): Promise<BotState> {
    await this.initialize()
    if (
      patch.avatar === undefined &&
      patch.delegateExecutor === undefined &&
      patch.delegateModel === undefined &&
      patch.delegateThinkingLevel === undefined &&
      patch.delegateExternal === undefined
    ) {
      throw new Error('Bot preferences update is empty')
    }
    if (patch.avatar !== undefined && !isBotAvatarId(patch.avatar)) {
      throw new Error(`Invalid bot avatar: ${String(patch.avatar)}`)
    }
    if (patch.delegateExecutor !== undefined && !isBotExecutorKind(patch.delegateExecutor)) {
      throw new Error(`Invalid bot executor: ${String(patch.delegateExecutor)}`)
    }
    if (patch.delegateThinkingLevel !== undefined && patch.delegateThinkingLevel !== null && !isThinkingLevel(patch.delegateThinkingLevel)) {
      throw new Error(`Invalid thinking level: ${String(patch.delegateThinkingLevel)}`)
    }
    const validatedDelegateExternal =
      patch.delegateExternal !== undefined
        ? parseDelegateExternalPatch(patch.delegateExternal, {
            allowNull: true,
            errorPrefix: 'Invalid external executor settings'
          })
        : undefined

    const runtime = (patch.delegateModel !== undefined && patch.delegateModel !== null) ||
      (patch.delegateThinkingLevel !== undefined && patch.delegateThinkingLevel !== null)
      ? await startModelRuntime()
      : null

    let validatedDelegateModel: { provider: string; id: string } | null | undefined
    if (patch.delegateModel !== undefined) {
      if (patch.delegateModel === null) {
        if (patch.delegateThinkingLevel !== undefined && patch.delegateThinkingLevel !== null) {
          throw new Error('Cannot set delegate thinking level without a default execution model')
        }
        validatedDelegateModel = null
      } else {
        const provider = patch.delegateModel.provider.trim()
        const id = patch.delegateModel.id.trim()
        if (!provider || !id) {
          throw new Error('Model provider and id are required')
        }
        const model = runtime!.getModel(provider, id)
        if (!model) {
          throw new Error(`Model not found: ${provider}/${id}`)
        }
        const available = runtime!.getAvailableSnapshot().some(
          (candidate) => candidate.provider === model.provider && candidate.id === model.id
        )
        if (!available) {
          throw new Error(`Model not available: ${model.provider}/${model.id}`)
        }
        validatedDelegateModel = { provider: model.provider, id: model.id }
      }
    }

    const next = await this.store.updateState((current) => {
      check?.({
        avatar: current.avatar,
        delegateExecutor: current.delegateExecutor,
        delegateModel: current.delegateModel,
        delegateThinkingLevel: current.delegateThinkingLevel,
        delegateExternal: current.delegateExternal
      })
      const updated: BotState = { ...current }
      if (patch.avatar !== undefined) {
        updated.avatar = patch.avatar
      }
      if (patch.delegateExecutor !== undefined) {
        if (patch.delegateExecutor === 'pi') delete updated.delegateExecutor
        else updated.delegateExecutor = patch.delegateExecutor
      }
      if (validatedDelegateModel === null) {
        delete updated.delegateModel
        delete updated.delegateThinkingLevel
      } else if (validatedDelegateModel !== undefined) {
        updated.delegateModel = validatedDelegateModel
        if (patch.delegateThinkingLevel === undefined && updated.delegateThinkingLevel) {
          const supported = thinkingLevelsFor(validatedDelegateModel)
          if (!supported.includes(updated.delegateThinkingLevel)) {
            delete updated.delegateThinkingLevel
          }
        }
      }
      if (patch.delegateThinkingLevel === null) {
        delete updated.delegateThinkingLevel
      } else if (patch.delegateThinkingLevel !== undefined) {
        const targetModel = updated.delegateModel
        if (!targetModel) {
          throw new Error('A default execution model must be set before choosing a thinking level')
        }
        const resolvedModel = runtime!.getModel(targetModel.provider, targetModel.id)
        if (!resolvedModel) {
          throw new Error(`Model not found: ${targetModel.provider}/${targetModel.id}`)
        }
        const supported = thinkingLevelsFor(resolvedModel)
        if (!supported.includes(patch.delegateThinkingLevel)) {
          throw new Error(`Thinking level not supported: ${patch.delegateThinkingLevel}`)
        }
        updated.delegateThinkingLevel = patch.delegateThinkingLevel
      }
      if (validatedDelegateExternal !== undefined) {
        const mergedExternal = applyDelegateExternalPatch(updated.delegateExternal, validatedDelegateExternal)
        if (mergedExternal) updated.delegateExternal = mergedExternal
        else delete updated.delegateExternal
      }
      return updated
    })
    this.currentDefaultExecutor = next.delegateExecutor ?? 'pi'
    this.emit({ type: 'state_changed', state: next })
    return next
  }

  async sendMessage(input: {
    text: string
    images?: BotImageAttachment[]
    textAttachments?: BotTextAttachment[]
    fileMentions?: FileMention[]
    projectMentions?: string[]
    issueMentions?: number[]
    replyTo?: BotReplyReference
  }): Promise<BotTimelineItem> {
    await this.initialize()
    const combinedIssues = [
      ...new Set([
        ...(input.issueMentions ?? []),
        ...extractIssueMentionNumbers(input.text)
      ])
    ]
    this.activeTurnIssues = new Set(combinedIssues)
    // Auto-include any opened project cwds assigned to referenced issues so Bot knows the target repo immediately.
    let resolvedProjects = input.projectMentions ? [...input.projectMentions] : []
    if (combinedIssues.length > 0) {
      const opened = new Set(await listOpenedCwds().catch(() => [] as string[]))
      for (const num of combinedIssues) {
        const issue = await kanban.getByNumber(num).catch(() => null)
        if (issue?.projectCwd && opened.has(issue.projectCwd) && !resolvedProjects.includes(issue.projectCwd)) {
          resolvedProjects.push(issue.projectCwd)
        }
      }
    }
    const enriched = {
      ...input,
      ...(resolvedProjects.length ? { projectMentions: resolvedProjects } : {}),
      ...(combinedIssues.length ? { issueMentions: combinedIssues } : {})
    }
    this.lastUserMessage = enriched
    return this.dispatcher.handleUserMessage(enriched)
  }

  async toggleUserReaction(messageId: string, emoji: BotReactionEmoji): Promise<BotMessageReaction[]> {
    await this.initialize()
    if (!messageId.trim()) throw new Error('Timeline message id is required')
    if (!isBotReactionEmoji(emoji)) throw new Error(`Invalid bot reaction emoji: ${String(emoji)}`)

    let active = false
    const { item, reactions } = await this.store.mutateMessageReactions(messageId.trim(), (current) => {
      const existingIdx = current.findIndex((entry) => entry.actor === 'user' && entry.emoji === emoji)
      if (existingIdx !== -1) {
        active = false
        return current.filter((_, idx) => idx !== existingIdx)
      }
      active = true
      return [...current, { emoji, actor: 'user', createdAt: Date.now() }]
    })

    const rawText = item.kind === 'assistant' ? stripHiddenBotTags(item.content) : item.text
    const excerpt = rawText.replace(/\s+/g, ' ').trim().slice(0, 80)
    this.dispatcher.recordUserReaction({
      messageId: item.id,
      targetKind: item.kind,
      emoji,
      excerpt,
      active
    })
    this.emit({ type: 'reaction_updated', messageId: item.id, reactions })
    return reactions
  }

  private async applyBotReaction(input: {
    emoji: BotReactionEmoji
    messageId?: string
  }): Promise<{ messageId: string; emoji: BotReactionEmoji } | null> {
    if (!isBotReactionEmoji(input.emoji)) {
      throw new Error(`Invalid bot reaction emoji: ${String(input.emoji)}`)
    }
    let targetId = input.messageId?.trim() || this.dispatcher.getLatestUserMessageId()
    if (!targetId) {
      const timeline = await this.store.readTimeline()
      targetId = timeline.findLast((entry) => entry.kind === 'user')?.id ?? null
    }
    if (!targetId) return null

    let changed = false
    try {
      const { item, reactions } = await this.store.mutateMessageReactions(targetId, (current) => {
        if (current.some((entry) => entry.actor === 'bot' && entry.emoji === input.emoji)) {
          return current
        }
        changed = true
        return [...current, { emoji: input.emoji, actor: 'bot', createdAt: Date.now() }]
      })
      if (changed) {
        this.emit({ type: 'reaction_updated', messageId: item.id, reactions })
      }
      return { messageId: item.id, emoji: input.emoji }
    } catch {
      if (input.messageId) throw new Error(`Timeline message not found: ${input.messageId}`)
      return null
    }
  }

  async retryLastMessage(): Promise<BotTimelineItem | null> {
    if (!this.lastUserMessage) return null
    return this.dispatcher.handleUserMessage(this.lastUserMessage)
  }

  async abortCurrentTurn(): Promise<void> {
    await this.dispatcher.abortActiveTurn()
  }

  async setPermissionMode(mode: PermissionMode): Promise<PermissionMode> {
    const state = await this.store.ensureState()
    await saveSessionPermission(state.sessionId, mode)
    this.emit({ type: 'permission_changed', mode })
    return mode
  }

  async setModel(provider: string, id: string): Promise<SessionControls | null> {
    const session = await this.ensureBotSession()
    const model = (await startModelRuntime()).getModel(provider, id)
    if (!model) throw new Error(`Model not found: ${provider}/${id}`)
    await session.setModel(model)
    const allowed = thinkingLevelsFor(model)
    const clampedThinking = clampThinking(session.thinkingLevel as ThinkingLevel, allowed)
    if (session.thinkingLevel !== clampedThinking) session.setThinkingLevel(clampedThinking)
    await this.store.updateState((s) => ({
      ...s,
      model: { provider: model.provider, id: model.id },
      thinkingLevel: clampedThinking
    }))
    const controls = await this.readBotControls(session)
    this.publishControls(controls)
    return controls
  }

  async setThinking(level: ThinkingLevel): Promise<SessionControls | null> {
    const session = await this.ensureBotSession()
    if (!session.model) {
      await this.applyResolvedControlsToSession(session, true)
    }
    session.setThinkingLevel(level)
    await this.store.updateState((s) => ({ ...s, thinkingLevel: level }))
    const controls = await this.readBotControls(session)
    this.publishControls(controls)
    return controls
  }

  async exportSession(outputPath: string, themeName: 'light' | 'dark'): Promise<string> {
    const session = await this.ensureBotSession()
    return exportAgentSession(session, outputPath, themeName)
  }

  async listTasks(filter?: { status?: 'active' | 'all' | 'completed' | 'failed' | 'stopped' }): Promise<BotTask[]> {
    await this.initialize()
    const all = await this.taskManager.listTasks()
    const status = filter?.status
    if (!status || status === 'all') return all
    if (status === 'active') return all.filter((t) => isBotTaskActive(t.status))
    return all.filter((t) => t.status === status)
  }

  async getTask(taskId: string): Promise<BotTask | null> {
    await this.initialize()
    return this.taskManager.getTask(taskId)
  }

  async stopTask(taskId: string): Promise<BotTask> {
    await this.initialize()
    return this.taskManager.stopTask(taskId, 'user')
  }

  async takeOverTask(taskId: string): Promise<BotTask> {
    await this.initialize()
    return this.taskManager.takeoverTask(taskId)
  }

  async followupTask(taskId: string, instruction: string) {
    await this.initialize()
    const state = await this.store.ensureState()
    const mode = sessionPermission(state.sessionId).mode
    return this.taskManager.followupTask(taskId, instruction, mode)
  }

  async checkWorktreeCleanupSafety(taskId: string) {
    await this.initialize()
    return this.taskManager.checkWorktreeCleanupSafety(taskId)
  }

  async cleanupWorktree(taskId: string, confirmation?: string) {
    await this.initialize()
    return this.taskManager.cleanupWorktree(taskId, confirmation)
  }

  async getManagedSessionInfo(sessionId: string): Promise<BotManagedSessionInfo | null> {
    await this.initialize()
    return this.taskManager.getManagedSessionInfo(sessionId)
  }

  async assertUserInputAvailable(sessionId: string): Promise<void> {
    await this.restoringOverlays.get(sessionId)
    if (!managedOverlays.has(sessionId) && !this.launchingSessions.has(sessionId)) return
    const managed = await this.taskManager.getManagedSessionInfo(sessionId)
    const agent = getLive(sessionId)?.agentSession
    if (managed || this.launchingSessions.has(sessionId) || (agent && isSessionRunActive(agent))) {
      throw new Error('Stop or take over the Bot task before sending input to this session.')
    }
  }

  async handleUserPromptInSession(sessionId: string): Promise<void> {
    await this.assertUserInputAvailable(sessionId)
    await this.taskManager.markSessionTakenOverOnUserPrompt(sessionId)
    if (managedOverlays.has(sessionId) || this.approvalRoutes.has(sessionId)) {
      await this.restoreManagedSession(sessionId)
    }
  }

  settingsWindow(sessionId: string, manager?: object): BrowserWindow | undefined {
    const win = this.sessionWindow
    if (!manager || this.agentSession?.sessionId !== sessionId || this.agentSession.sessionManager !== manager ||
        !win || win.isDestroyed() || win.webContents.isDestroyed()) return undefined
    return win
  }

  widgetTarget(sessionId: string, manager?: object): WidgetBotTarget | undefined {
    const win = this.settingsWindow(sessionId, manager)
    if (!win) return undefined
    return {
      win,
      appendCard: async (card: WidgetTurnCard, options?: { notifyVisible?: boolean }) => {
        if (this.settingsWindow(sessionId, manager) !== win) throw new Error('The requesting Bot session is no longer open in a Pig window')
        await this.appendTimelineAndBroadcast({ id: `ui-${card.id}`, kind: 'ui_card', card, createdAt: Date.now() })
        if (options?.notifyVisible) this.dispatcher.markSideEffect(WIDGET_TOOL_NAME)
      }
    }
  }

  isMainSessionRunning(): boolean {
    return this.dispatcher.isBusyForProgress()
  }

  async shutdown(): Promise<void> {
    this.notificationLifetime.abort()
    this.notificationLifetime = new AbortController()
    setCurrentBotSessionId(null)
    await this.initialization?.catch(() => undefined)
    await this.sessionInitPromise?.catch(() => undefined)
    this.sessionWindow = null
    this.lastEmittedControlsKey = undefined
    this.noticeQueue.dispose()
    this.progressMonitor.dispose()
    this.externalBackend.dispose()
    this.fallbackTasks.dispose()
    for (const cleanup of this.cleanups.splice(0)) cleanup()
    for (const unsub of this.progressUnsubs.values()) unsub()
    this.progressUnsubs.clear()
    for (const release of this.approvalRoutes.values()) release()
    this.approvalRoutes.clear()
    this.sessionUnsub?.()
    this.sessionUnsub = null
    this.clearStreamingReplies(true)
    this.clearStreamingUiCard(true)
    if (this.agentSession) {
      try { await this.agentSession.abort() } catch {}
      try { this.agentSession.dispose() } catch {}
      this.agentSession = null
    }
  }
}

let singleton: BotService | null = null

export function botService(): BotService {
  if (!singleton) {
    singleton = new BotService()
    registerBotShutdown(shutdownBotService)
    registerBotRunningCheck(() => Boolean(singleton?.isMainSessionRunning()))
  }
  return singleton
}

export function liveBotSettingsWindow(sessionId: string, manager?: object): BrowserWindow | undefined {
  return singleton?.settingsWindow(sessionId, manager)
}

export function liveBotWidgetTarget(sessionId: string, manager?: object): WidgetBotTarget | undefined {
  return singleton?.widgetTarget(sessionId, manager)
}

export async function assertBotUserInputAvailable(sessionId: string): Promise<void> {
  await singleton?.assertUserInputAvailable(sessionId)
}

export async function notifyBotUserPromptInSessionIfActive(sessionId: string): Promise<void> {
  if (!singleton && !managedOverlays.has(sessionId) && !existsSync(pigPath('bot', 'tasks.json'))) return
  const service = botService()
  await service.initialize()
  await service.handleUserPromptInSession(sessionId)
}

export async function shutdownBotService(): Promise<void> {
  if (!singleton) return
  await singleton.shutdown()
  singleton = null
}
