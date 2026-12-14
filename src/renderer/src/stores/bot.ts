/**
 * Zustand store for Pig Bot UI: owns Bot page open/close state, single-timeline items,
 * background task ledger projection, anti-stacking peek bubble queue, and radial-reveal coordination.
 */
import { create } from 'zustand'
import type { SessionControls, ThinkingLevel } from '../../../shared/api'
import type { WidgetPendingCard } from '../../../shared/widgets'
import type { PermissionMode } from '../../../shared/permissions'
import {
  BOT_TIMELINE_PAGE_SIZE,
  isBotTaskActive,
  type BotActivityPhase,
  type BotEvent,
  type BotImageAttachment,
  type BotMessageReaction,
  type BotMirroredApproval,
  type BotPeekMessage,
  type BotPreferencesPatch,
  type BotReactionEmoji,
  type BotReplyReference,
  type BotSnapshot,
  type BotState,
  type BotStreamingReply,
  type BotTask,
  type BotTaskLiveProgress,
  type BotTextAttachment,
  type BotTimelineItem
} from '../../../shared/bot'
import type { FileMention } from '../../../shared/file-mentions'
import { api } from '../ipc/api'
import { failureMessage } from '../lib/ipc-error'
import {
  elementCenterOrigin,
  getStageAnchor,
  registerStageAnchor,
  requestStageReveal
} from '../lib/radial-reveal'

export interface BotPeekState {
  message: BotPeekMessage
  extraCount: number
}

const LIVE_STATUS_PRIORITY: Record<string, number> = {
  blocked_approval: 0,
  starting: 1,
  running: 2
}

/** Sort active tasks for the live task strip: approval > starting > running, newest first within rank. */
export function sortLiveBotTasks(tasks: readonly BotTask[]): BotTask[] {
  return tasks
    .filter((t) => isBotTaskActive(t.status))
    .sort((a, b) => {
      const pa = LIVE_STATUS_PRIORITY[a.status] ?? 9
      const pb = LIVE_STATUS_PRIORITY[b.status] ?? 9
      if (pa !== pb) return pa - pb
      return b.updatedAt - a.updatedAt
    })
}

export interface BotStoreState {
  loaded: boolean
  loading: boolean
  error: string | null
  open: boolean
  drawerOpen: boolean
  focusedTaskId: string | null
  state: BotState | null
  timeline: BotTimelineItem[]
  /** Index of `timeline[0]` in the persisted timeline; 0 when all older history is loaded. */
  timelineStart: number
  loadingOlderTimeline: boolean
  loadOlderTimelineError: string | null
  tasks: BotTask[]
  taskProgress: Record<string, BotTaskLiveProgress>
  queuedReportTaskIds: string[]
  streaming: boolean
  activityPhase: BotActivityPhase
  reportingTaskIds: string[]
  streamingReply: BotStreamingReply | null
  streamingUiCard: WidgetPendingCard | null
  unreadCount: number
  approvals: BotMirroredApproval[]
  controls: SessionControls | null
  permissionMode: PermissionMode
  peek: BotPeekState | null
  stoppingTaskIds: Record<string, boolean>
  draftInput: string
  draftProjectMentions: string[]
  draftIssueMentions: number[]
  draftRevision: number
  replyTarget: BotReplyReference | null
  replyFocusSeq: number

  init: (options?: { restoreSurface?: boolean }) => Promise<void>
  loadOlderTimeline: () => Promise<void>
  applySnapshot: (snapshot: BotSnapshot, restoreSurface?: boolean) => void
  applyEvent: (event: BotEvent) => void
  openBot: (originEl?: Element | null) => void
  closeBot: (originEl?: Element | null, options?: { silent?: boolean }) => void
  toggleBot: (originEl?: Element | null) => void
  setDrawerOpen: (open: boolean, focusTaskId?: string | null) => void
  toggleDrawer: () => void
  dismissPeek: () => void
  setDraftInput: (value: string) => void
  setDraftProjectMentions: (cwds: string[]) => void
  setDraftIssueMentions: (numbers: number[]) => void
  addDraftIssueMention: (number: number) => void
  setReplyTarget: (target: BotReplyReference | null) => void
  clearReplyTarget: () => void

  sendMessage: (input: {
    text: string
    images?: BotImageAttachment[]
    textAttachments?: BotTextAttachment[]
    fileMentions?: FileMention[]
    projectMentions?: string[]
    issueMentions?: number[]
    replyTo?: BotReplyReference
  }) => Promise<void>
  toggleReaction: (messageId: string, emoji: BotReactionEmoji) => Promise<void>
  retryLastMessage: () => Promise<void>
  abortCurrentTurn: () => Promise<void>
  setPermissionMode: (mode: PermissionMode) => Promise<void>
  setModel: (provider: string, id: string) => Promise<void>
  setThinking: (level: ThinkingLevel) => Promise<void>
  updatePreferences: (patch: BotPreferencesPatch) => Promise<BotState>
  stopTask: (taskId: string) => Promise<void>
  takeOverTask: (taskId: string) => Promise<BotTask>
  followupTask: (taskId: string, instruction: string) => Promise<void>
  cleanupWorktree: (taskId: string, confirmation?: string) => Promise<void>
}

let unsubscribeBotEvents: (() => void) | null = null
let initPromise: Promise<void> | null = null
let initializingEvents: BotEvent[] | null = null
let surfaceRevision = 0
let timelineEpoch = 0
let kanbanStageBridge: { isOpen: () => boolean; closeSilent: () => void } | null = null

export function registerBotOrbAnchor(element: HTMLElement | null): void {
  registerStageAnchor('bot', element)
}

export function getBotOrbAnchor(): HTMLElement | null {
  return getStageAnchor('bot')
}

export function registerKanbanStageBridge(
  bridge: { isOpen: () => boolean; closeSilent: () => void } | null
): void {
  kanbanStageBridge = bridge
}

function upsertTimeline(list: BotTimelineItem[], item: BotTimelineItem): BotTimelineItem[] {
  if (list.some((existing) => existing.id === item.id)) return list
  return [...list, item]
}

function setItemReactions(
  list: BotTimelineItem[],
  messageId: string,
  reactions: BotMessageReaction[]
): BotTimelineItem[] {
  const idx = list.findIndex((item) => item.id === messageId)
  if (idx === -1) return list
  const target = list[idx]
  if (target.kind !== 'user' && target.kind !== 'assistant') return list
  const next = list.slice()
  if (reactions.length > 0) {
    next[idx] = { ...target, reactions }
  } else {
    const clone = { ...target }
    delete clone.reactions
    next[idx] = clone
  }
  return next
}

function upsertTask(list: BotTask[], task: BotTask): BotTask[] {
  const idx = list.findIndex((t) => t.taskId === task.taskId)
  if (idx === -1) return [task, ...list]
  const next = list.slice()
  next[idx] = task
  return next
}

export const useBotStore = create<BotStoreState>((set, get) => ({
  loaded: false,
  loading: false,
  error: null,
  open: false,
  drawerOpen: false,
  focusedTaskId: null,
  state: null,
  timeline: [],
  timelineStart: 0,
  loadingOlderTimeline: false,
  loadOlderTimelineError: null,
  tasks: [],
  taskProgress: {},
  queuedReportTaskIds: [],
  streaming: false,
  activityPhase: 'waiting',
  reportingTaskIds: [],
  streamingReply: null,
  streamingUiCard: null,
  unreadCount: 0,
  approvals: [],
  controls: null,
  permissionMode: 'full-access',
  peek: null,
  stoppingTaskIds: {},
  draftInput: '',
  draftProjectMentions: [],
  draftIssueMentions: [],
  draftRevision: 0,
  replyTarget: null,
  replyFocusSeq: 0,

  init: async (options) => {
    if (get().loaded) return
    if (!api?.bot) return
    if (initPromise) return initPromise
    const shouldRestoreSurface = options?.restoreSurface ?? true
    const startSurfaceRevision = surfaceRevision
    set({ loading: true, error: null })
    initializingEvents = []
    initPromise = (async () => {
      try {
        unsubscribeBotEvents ??= api.bot.onEvent((event) => {
          if (initializingEvents) initializingEvents.push(event)
          else get().applyEvent(event)
        })
        const snapshot = await api.bot.getSnapshot()
        get().applySnapshot(snapshot, shouldRestoreSurface && surfaceRevision === startSurfaceRevision)
        for (const event of initializingEvents ?? []) {
          if (event.cursor === undefined || event.cursor > (snapshot.eventCursor ?? -1)) get().applyEvent(event)
        }
      } catch (error) {
        set({ loading: false, error: failureMessage(error) })
      } finally {
        initializingEvents = null
        initPromise = null
      }
    })()
    return initPromise
  },

  loadOlderTimeline: async () => {
    const { loadingOlderTimeline, timelineStart } = get()
    if (loadingOlderTimeline || timelineStart <= 0 || !api?.bot?.getTimelinePage) return
    const epoch = timelineEpoch
    const before = timelineStart
    set({ loadingOlderTimeline: true, loadOlderTimelineError: null })
    try {
      const page = await api.bot.getTimelinePage({ before, limit: BOT_TIMELINE_PAGE_SIZE })
      if (timelineEpoch !== epoch || get().timelineStart !== before) return
      set((prev) => {
        const existingIds = new Set(prev.timeline.map((item) => item.id))
        const older = page.items.filter((item) => !existingIds.has(item.id))
        return {
          timeline: older.length > 0 ? [...older, ...prev.timeline] : prev.timeline,
          timelineStart: page.start,
          loadingOlderTimeline: false,
          loadOlderTimelineError: null
        }
      })
    } catch (error) {
      if (timelineEpoch !== epoch) return
      set({ loadingOlderTimeline: false, loadOlderTimelineError: failureMessage(error) })
    }
  },

  applySnapshot: (snapshot, restoreSurface = false) => {
    timelineEpoch += 1
    set((prev) => {
      const open = restoreSurface ? snapshot.state.lastSurface === 'bot' : prev.open
      return {
        loaded: true,
        loading: false,
        error: null,
        open,
        state: snapshot.state,
        timeline: snapshot.timeline,
        timelineStart: snapshot.timelineStart ?? 0,
        loadingOlderTimeline: false,
        loadOlderTimelineError: null,
        tasks: snapshot.tasks,
        taskProgress: snapshot.taskProgress ?? {},
        queuedReportTaskIds: snapshot.queuedReportTaskIds ?? [],
        streaming: snapshot.streaming,
        activityPhase: snapshot.activityPhase ?? 'waiting',
        reportingTaskIds: snapshot.streaming ? (snapshot.reportingTaskIds ?? []) : [],
        streamingReply: snapshot.streamingReply ?? null,
        streamingUiCard: snapshot.streamingUiCard ?? null,
        unreadCount: open ? 0 : snapshot.unreadCount,
        approvals: snapshot.approvals,
        controls: snapshot.controls,
        permissionMode: snapshot.permissionMode,
        peek: open ? null : prev.peek
      }
    })
  },

  applyEvent: (event) => {
    set((prev) => {
      switch (event.type) {
        case 'timeline_item': {
          const isAssistantOrFallback = event.item.kind !== 'user'
          const nextStreamingReply =
            event.item.kind === 'assistant' && prev.streamingReply?.id === event.item.id
              ? null
              : prev.streamingReply
          const nextStreamingUiCard = event.item.kind === 'ui_card' ? null : prev.streamingUiCard
          return {
            timeline: upsertTimeline(prev.timeline, event.item),
            streamingReply: nextStreamingReply,
            streamingUiCard: nextStreamingUiCard,
            unreadCount: !prev.open && !event.silent && isAssistantOrFallback && !prev.timeline.some((item) => item.id === event.item.id) ? prev.unreadCount + 1 : prev.unreadCount
          }
        }
        case 'timeline_replaced':
          timelineEpoch += 1
          return {
            timeline: event.timeline,
            timelineStart: 0,
            loadingOlderTimeline: false,
            loadOlderTimelineError: null,
            streamingReply: null,
            streamingUiCard: null,
            reportingTaskIds: [],
            activityPhase: 'waiting',
            replyTarget: null
          }
        case 'reaction_updated':
          return {
            timeline: setItemReactions(prev.timeline, event.messageId, event.reactions)
          }
        case 'streaming_changed':
          return {
            streaming: event.streaming,
            activityPhase: event.streaming ? (event.activityPhase ?? 'waiting') : 'waiting',
            reportingTaskIds: event.streaming ? (event.reportingTaskIds ?? []) : [],
            ...(event.streaming ? {} : { streamingReply: null, streamingUiCard: null })
          }
        case 'activity_changed':
          return { activityPhase: event.activityPhase }
        case 'reply_stream': {
          if (event.reply && prev.timeline.some((item) => item.id === event.reply!.id)) {
            return { streamingReply: null }
          }
          return { streamingReply: event.reply }
        }
        case 'ui_card_stream':
          return { streamingUiCard: event.card }
        case 'task_updated': {
          const stopping = { ...prev.stoppingTaskIds }
          const nextProgress = { ...prev.taskProgress }
          if (!isBotTaskActive(event.task.status)) {
            delete stopping[event.task.taskId]
            delete nextProgress[event.task.taskId]
          }
          return {
            tasks: upsertTask(prev.tasks, event.task),
            taskProgress: nextProgress,
            stoppingTaskIds: stopping
          }
        }
        case 'task_progress_changed': {
          const nextProgress = { ...prev.taskProgress }
          if (event.progress) nextProgress[event.taskId] = event.progress
          else delete nextProgress[event.taskId]
          return { taskProgress: nextProgress }
        }
        case 'tasks_replaced': {
          const activeIds = new Set(event.tasks.filter((item) => isBotTaskActive(item.status)).map((item) => item.taskId))
          const nextProgress: Record<string, BotTaskLiveProgress> = {}
          for (const [taskId, entry] of Object.entries(prev.taskProgress)) {
            if (activeIds.has(taskId)) nextProgress[taskId] = entry
          }
          return { tasks: event.tasks, taskProgress: nextProgress }
        }
        case 'queued_reports_changed':
          return { queuedReportTaskIds: event.taskIds }
        case 'approvals_changed': {
          // If the currently shown approval peek was resolved, dismiss it cleanly.
          let peek = prev.peek
          if (peek?.message.kind === 'approval' && peek.message.requestId) {
            const stillPending = event.approvals.some((a) => a.requestId === peek!.message.requestId)
            if (!stillPending) peek = null
          }
          return { approvals: event.approvals, peek }
        }
        case 'peek': {
          if (prev.open) return prev
          const extraCount = prev.peek ? prev.peek.extraCount + 1 : 0
          return {
            peek: { message: event.message, extraCount }
          }
        }
        case 'controls_changed':
          return { controls: event.controls }
        case 'permission_changed':
          return { permissionMode: event.mode }
        case 'state_changed':
          return { state: event.state }
        default:
          return prev
      }
    })
  },

  openBot: (originEl) => {
    if (get().open) return
    surfaceRevision += 1
    const fromKanban = kanbanStageBridge?.isOpen() ?? false
    const origin = elementCenterOrigin(originEl ?? getStageAnchor('bot'))
    if (fromKanban) kanbanStageBridge?.closeSilent()
    set({ open: true, unreadCount: 0, peek: null })
    requestStageReveal(fromKanban ? 'kanban' : 'workspace', 'bot', origin)
    if (!get().loaded) void get().init({ restoreSurface: false })
    void api.bot.setSurface('bot').catch((error) => {
      console.error('Could not persist bot surface:', error)
    })
  },

  closeBot: (originEl, options) => {
    if (!get().open) return
    surfaceRevision += 1
    const origin = elementCenterOrigin(originEl ?? getStageAnchor('bot'))
    set({ open: false, drawerOpen: false, focusedTaskId: null })
    if (!options?.silent) requestStageReveal('bot', 'workspace', origin)
    void api.bot.setSurface('workspace').catch((error) => {
      console.error('Could not persist workspace surface:', error)
    })
  },

  toggleBot: (originEl) => {
    if (get().open) get().closeBot(originEl)
    else get().openBot(originEl)
  },

  setDrawerOpen: (drawerOpen, focusTaskId = null) => {
    set({ drawerOpen, focusedTaskId: drawerOpen ? focusTaskId : null })
  },

  toggleDrawer: () => {
    set((prev) => ({
      drawerOpen: !prev.drawerOpen,
      focusedTaskId: prev.drawerOpen ? null : prev.focusedTaskId
    }))
  },

  dismissPeek: () => set({ peek: null }),

  setDraftInput: (draftInput) => set((prev) => ({ draftInput, draftRevision: prev.draftRevision + 1 })),
  setDraftProjectMentions: (draftProjectMentions) => set((prev) => ({
    draftProjectMentions,
    draftRevision: prev.draftRevision + 1
  })),
  setDraftIssueMentions: (draftIssueMentions) => set((prev) => ({
    draftIssueMentions,
    draftRevision: prev.draftRevision + 1
  })),
  addDraftIssueMention: (number) => set((prev) => ({
    draftIssueMentions: prev.draftIssueMentions.includes(number)
      ? prev.draftIssueMentions
      : [...prev.draftIssueMentions, number],
    draftRevision: prev.draftRevision + 1
  })),
  setReplyTarget: (replyTarget) => set((prev) => ({
    replyTarget,
    replyFocusSeq: replyTarget ? prev.replyFocusSeq + 1 : prev.replyFocusSeq
  })),
  clearReplyTarget: () => set({ replyTarget: null }),

  sendMessage: async (input) => {
    try {
      const landed = await api.bot.sendMessage(input)
      set((prev) => ({
        timeline: upsertTimeline(prev.timeline, landed),
        error: null
      }))
    } catch (error) {
      set({ error: failureMessage(error) })
      throw error
    }
  },

  toggleReaction: async (messageId, emoji) => {
    const target = get().timeline.find((item) => item.id === messageId)
    if (!target || (target.kind !== 'user' && target.kind !== 'assistant')) return
    const previousReactions = target.reactions ?? []
    const hasExisting = previousReactions.some((entry) => entry.actor === 'user' && entry.emoji === emoji)
    const optimistic: BotMessageReaction[] = hasExisting
      ? previousReactions.filter((entry) => !(entry.actor === 'user' && entry.emoji === emoji))
      : [...previousReactions, { emoji, actor: 'user', createdAt: Date.now() }]
    set((prev) => ({
      timeline: setItemReactions(prev.timeline, messageId, optimistic)
    }))
    try {
      const confirmed = await api.bot.toggleReaction(messageId, emoji)
      set((prev) => ({
        timeline: setItemReactions(prev.timeline, messageId, confirmed),
        error: null
      }))
    } catch (error) {
      set((prev) => ({
        timeline: setItemReactions(prev.timeline, messageId, previousReactions),
        error: failureMessage(error)
      }))
      throw error
    }
  },

  retryLastMessage: async () => {
    try {
      const landed = await api.bot.retryLastMessage()
      if (landed) {
        set((prev) => ({ timeline: upsertTimeline(prev.timeline, landed), error: null }))
      }
    } catch (error) {
      set({ error: failureMessage(error) })
    }
  },

  abortCurrentTurn: async () => {
    await api.bot.abortCurrentTurn().catch((error) => {
      set({ error: failureMessage(error) })
    })
  },

  setPermissionMode: async (mode) => {
    const next = await api.bot.setPermissionMode(mode)
    set({ permissionMode: next })
  },

  setModel: async (provider, id) => {
    const controls = await api.bot.setModel(provider, id)
    if (controls) set({ controls })
  },

  setThinking: async (level) => {
    const controls = await api.bot.setThinking(level)
    if (controls) set({ controls })
  },

  updatePreferences: async (patch) => {
    try {
      const next = await api.bot.updatePreferences(patch)
      set({ state: next, error: null })
      return next
    } catch (error) {
      set({ error: failureMessage(error) })
      throw error
    }
  },

  stopTask: async (taskId) => {
    set((prev) => ({ stoppingTaskIds: { ...prev.stoppingTaskIds, [taskId]: true } }))
    try {
      const task = await api.bot.stopTask(taskId)
      set((prev) => {
        const stopping = { ...prev.stoppingTaskIds }
        delete stopping[taskId]
        return { tasks: upsertTask(prev.tasks, task), stoppingTaskIds: stopping }
      })
    } catch (error) {
      set((prev) => {
        const stopping = { ...prev.stoppingTaskIds }
        delete stopping[taskId]
        return { stoppingTaskIds: stopping, error: failureMessage(error) }
      })
      throw error
    }
  },

  takeOverTask: async (taskId) => {
    set((prev) => ({ stoppingTaskIds: { ...prev.stoppingTaskIds, [taskId]: true } }))
    try {
      const task = await api.bot.takeOverTask(taskId)
      set((prev) => {
        const stopping = { ...prev.stoppingTaskIds }
        delete stopping[taskId]
        return { tasks: upsertTask(prev.tasks, task), stoppingTaskIds: stopping }
      })
      return task
    } catch (error) {
      set((prev) => {
        const stopping = { ...prev.stoppingTaskIds }
        delete stopping[taskId]
        return { stoppingTaskIds: stopping, error: failureMessage(error) }
      })
      throw error
    }
  },

  followupTask: async (taskId, instruction) => {
    await api.bot.followupTask(taskId, instruction)
    const tasks = await api.bot.listTasks({ status: 'all' })
    set({ tasks })
  },

  cleanupWorktree: async (taskId, confirmation) => {
    await api.bot.cleanupWorktree(taskId, confirmation)
    const tasks = await api.bot.listTasks({ status: 'all' })
    set({ tasks })
  }
}))
