/** Shared cross-process contracts for Pig's single-Bot orchestration, task ledger, notices, and UI timeline. */
import type { SessionControls, ThinkingLevel } from './api'
import {
  EXTERNAL_AGENT_PROVIDERS,
  isExternalAgentProviderId,
  type ExternalAgentPermissionRequest,
  type ExternalAgentProviderId
} from './external-agents'
import type { FileMention } from './file-mentions'
import type { PermissionMode } from './permissions'
import type { PastedTextAttachmentInput } from './pasted-text'
import type { WidgetPendingCard, WidgetTurnCard } from './widgets'

export const BOT_EXECUTOR_KINDS = ['pi', ...EXTERNAL_AGENT_PROVIDERS] as const
export type BotExecutorKind = (typeof BOT_EXECUTOR_KINDS)[number]

export function isBotExecutorKind(value: unknown): value is BotExecutorKind {
  return value === 'pi' || isExternalAgentProviderId(value)
}

export interface BotExternalExecutorDefaults {
  model?: string
  thoughtLevel?: string
}

export interface BotRunExternalMeta {
  provider: ExternalAgentProviderId
  externalSessionId: string
  model?: string
  thoughtLevel?: string
  skipPermissions?: boolean
}

export interface BotImageAttachment {
  mimeType: string
  data: string
}

export type BotTextAttachment = PastedTextAttachmentInput

export type BotTaskMode = 'read' | 'write'

export type BotTaskStatus =
  | 'starting'
  | 'running'
  | 'blocked_approval'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'taken_over'
  | 'interrupted'

export type BotRunStatus =
  | 'starting'
  | 'running'
  | 'stopping'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'interrupted'

export type BotStopOrigin =
  | 'user'
  | 'bot'
  | 'takeover'
  | 'project_removed'
  | 'worktree_deleted'
  | 'session_closed'
  | 'app_shutdown'

export interface BotWorkspace {
  kind: 'worktree' | 'project'
  cwd: string
  branch?: string
  baseHead?: string
  cleanedUpAt?: number
  /** True when a write task intentionally runs directly in the primary project checkout instead of an isolated Bot worktree. */
  inPlace?: boolean
}

export interface BotFileChangeSummary {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'renamed'
  added?: number
  removed?: number
}

export interface BotTaskReceipt {
  summary: string
  changedFiles: BotFileChangeSummary[]
  totalAdded: number
  totalRemoved: number
  artifactPaths?: string[]
  errorCode?: string
  errorMessage?: string
  collectedAt: number
}

export interface BotTaskDelivery {
  state: 'pending' | 'delivered' | 'fallback' | 'failed'
  lastNoticeId?: string
  deliveredAt?: number
  error?: string
}

export interface BotModelOverride {
  provider: string
  id: string
}

/** Avatar styles supported by the bundled `bot-avatars` package. */
export const BOT_AVATAR_TYPES = [
  'clover',
  'flower',
  'triangle',
  'square',
  'blob',
  'ghost',
  'circle',
  'drop',
  'star',
  'droid',
  'mech',
  'alien',
  'hexagon',
  'cat',
  'cloud',
  'pill',
  'pebble',
  'puddle'
] as const

export type BotAvatarId = (typeof BOT_AVATAR_TYPES)[number]

export const DEFAULT_BOT_AVATAR: BotAvatarId = 'clover'

export function isBotAvatarId(value: unknown): value is BotAvatarId {
  return typeof value === 'string' && (BOT_AVATAR_TYPES as readonly string[]).includes(value)
}

/** Curated Tapback emoji set shared by user reactions and Bot `send_message` / `react_message`. */
export const BOT_REACTION_EMOJIS = ['👍', '❤️', '😂', '🔥', '🎉', '🫡', '👀', '🤔'] as const

export type BotReactionEmoji = (typeof BOT_REACTION_EMOJIS)[number]

export function isBotReactionEmoji(value: unknown): value is BotReactionEmoji {
  return typeof value === 'string' && (BOT_REACTION_EMOJIS as readonly string[]).includes(value)
}

export type BotReactionActor = 'user' | 'bot'

export interface BotMessageReaction {
  emoji: BotReactionEmoji
  actor: BotReactionActor
  createdAt: number
}

export interface BotReplyReference {
  id: string
  kind: 'user' | 'assistant'
  excerpt: string
  partial?: boolean
  taskIds?: string[]
  projectCwds?: string[]
}

export interface BotPreferencesPatch {
  avatar?: BotAvatarId
  delegateExecutor?: BotExecutorKind
  delegateModel?: BotModelOverride | null
  delegateThinkingLevel?: ThinkingLevel | null
  delegateExternal?: Partial<Record<ExternalAgentProviderId, {
    model?: string | null
    thoughtLevel?: string | null
  } | null>>
}

export interface BotRun {
  runId: string
  taskId: string
  sessionId?: string
  cwd: string
  sessionTaskId?: string
  status: BotRunStatus
  stopOrigin?: BotStopOrigin
  startedAt: number
  endedAt?: number
  durationMs?: number
  modelOverride?: BotModelOverride
  thinkingOverride?: ThinkingLevel
  externalMeta?: BotRunExternalMeta
}

export interface BotTaskCapabilities {
  browser?: boolean
}

export interface BotTask {
  taskId: string
  title: string
  summary: string
  intent: string
  projectCwd: string
  mode: BotTaskMode
  /** Execution backend bound when the task was created (immutable across follow-ups; defaults to `'pi'`). */
  executor?: BotExecutorKind
  workspace: BotWorkspace
  status: BotTaskStatus
  activeRunId?: string
  runs: BotRun[]
  latestReceipt?: BotTaskReceipt
  delivery: BotTaskDelivery
  capabilities?: BotTaskCapabilities
  createdAt: number
  updatedAt: number
}

export type BotNoticeKind =
  | 'task_completed'
  | 'task_failed'
  | 'task_start_failed'
  | 'task_stopped'
  | 'task_stopped_by_user'
  | 'task_taken_over'
  | 'task_blocked_approval'
  | 'task_interrupted'

export type BotNoticeState = 'pending' | 'delivering' | 'delivered' | 'fallback' | 'failed'

export interface BotNotice {
  noticeId: string
  kind: BotNoticeKind
  taskId: string
  runId: string
  sessionId?: string
  projectCwd: string
  branch?: string
  worktreePath?: string
  stopOrigin?: BotStopOrigin
  summary?: string
  receipt?: BotTaskReceipt
  approvalRequestId?: string
  createdAt: number
  deliveredAt?: number
  state: BotNoticeState
  error?: string
}

export interface BotAttachmentItem {
  path: string
  name: string
  exists: boolean
  size?: number
}

export type BotTimelineItem =
  | {
      id: string
      kind: 'user'
      text: string
      images?: BotImageAttachment[]
      textAttachments?: BotTextAttachment[]
      fileMentions?: FileMention[]
      projectMentions?: string[]
      issueMentions?: number[]
      replyTo?: BotReplyReference
      reactions?: BotMessageReaction[]
      createdAt: number
    }
  | {
      id: string
      kind: 'assistant'
      messageType: 'text' | 'delivery' | 'attachment'
      content: string
      taskIds?: string[]
      attachments?: BotAttachmentItem[]
      reactions?: BotMessageReaction[]
      createdAt: number
    }
  | {
      id: string
      kind: 'system_fallback'
      reason: 'no_message' | 'error' | 'delivery_fallback'
      text: string
      taskIds?: string[]
      retryable?: boolean
      createdAt: number
    }
  | {
      id: string
      kind: 'ui_card'
      card: WidgetTurnCard
      createdAt: number
    }

export type BotSurface = 'workspace' | 'bot'

export interface BotComposerActivity {
  hasDraft: boolean
  typing: boolean
}

export type BotActivityPhase =
  | 'waiting'
  | 'thinking'
  | 'tool_read'
  | 'tool_web'
  | 'tool_memory'
  | 'tool_delegate'
  | 'tool_write'
  | 'tool_ui'

export type BotTaskLiveStage =
  | 'thinking'
  | 'reading'
  | 'searching'
  | 'editing'
  | 'running_command'
  | 'testing'
  | 'building'
  | 'browsing'
  | 'subagent'

export interface BotTaskLiveProgress {
  taskId: string
  runId: string
  stage: BotTaskLiveStage
  /** Safe display basename (e.g. `ImagePreview.tsx`); never carries raw shell commands, URLs, or secrets. */
  detail?: string
  updatedAt: number
}

export interface BotStreamingReply {
  /** Stable ID shared with the persisted `BotTimelineItem` when `send_message` commits. */
  id: string
  toolCallId: string
  messageType: 'text' | 'delivery' | 'attachment'
  content: string
  taskIds?: string[]
  createdAt: number
}

export interface BotArchivedSession {
  sessionId: string
  archivedAt: number
  reason: 'reset'
}

export interface BotState {
  version: 1
  sessionId: string
  cwd: string
  lastSurface: BotSurface
  avatar?: BotAvatarId
  model?: BotModelOverride
  thinkingLevel?: ThinkingLevel
  delegateExecutor?: BotExecutorKind
  delegateModel?: BotModelOverride
  delegateThinkingLevel?: ThinkingLevel
  delegateExternal?: Partial<Record<ExternalAgentProviderId, BotExternalExecutorDefaults>>
  archivedSessions: BotArchivedSession[]
  createdAt: number
  updatedAt: number
}

export interface BotMirroredApproval {
  requestId: string
  sessionId: string
  /** Origin runtime of the pending approval; omitted / `'pi'` uses Pi approvalController, `'external'` uses ACP. */
  source?: 'pi' | 'external'
  externalRequest?: ExternalAgentPermissionRequest
  cwd?: string
  taskId?: string
  taskTitle?: string
  projectCwd?: string
  projectName?: string
  summary: string
  kind?: string
  createdAt: number
}

export interface BotPeekMessage {
  id: string
  kind: 'message' | 'delivery' | 'approval'
  text: string
  statusBadge?: string
  projectName?: string
  taskId?: string
  requestId?: string
  createdAt: number
}

export const BOT_TIMELINE_PAGE_SIZE = 60

export interface BotTimelinePage {
  items: BotTimelineItem[]
  /** Index of `items[0]` in the persisted timeline; 0 when the oldest item is loaded. */
  start: number
  /** Total persisted timeline item count. */
  total: number
}

export interface BotSnapshot {
  eventCursor?: number
  state: BotState
  timeline: BotTimelineItem[]
  /** Index of `timeline[0]` in the persisted timeline; 0 when all history is loaded. */
  timelineStart?: number
  /** Total persisted timeline item count. */
  timelineTotal?: number
  tasks: BotTask[]
  /** Ephemeral in-memory live stage for currently running tasks, keyed by taskId. */
  taskProgress?: Record<string, BotTaskLiveProgress>
  /** Task IDs whose completed outcome is currently held back so active chat/typing is not interrupted. */
  queuedReportTaskIds?: string[]
  streaming: boolean
  activityPhase?: BotActivityPhase
  /** Non-empty while Bot is composing a reply for settled background task notice(s) rather than a fresh user prompt. */
  reportingTaskIds?: string[]
  streamingReply?: BotStreamingReply | null
  streamingUiCard?: WidgetPendingCard | null
  unreadCount: number
  approvals: BotMirroredApproval[]
  controls: SessionControls | null
  permissionMode: PermissionMode
}

export type BotEvent = { cursor?: number } & (
  | { type: 'timeline_item'; item: BotTimelineItem; silent?: boolean }
  | { type: 'timeline_replaced'; timeline: BotTimelineItem[] }
  | { type: 'reaction_updated'; messageId: string; reactions: BotMessageReaction[] }
  | {
      type: 'streaming_changed'
      streaming: boolean
      activityPhase?: BotActivityPhase
      reportingTaskIds?: string[]
    }
  | { type: 'activity_changed'; activityPhase: BotActivityPhase }
  | { type: 'reply_stream'; reply: BotStreamingReply | null }
  | { type: 'ui_card_stream'; card: WidgetPendingCard | null }
  | { type: 'task_updated'; task: BotTask }
  | { type: 'task_progress_changed'; taskId: string; progress: BotTaskLiveProgress | null }
  | { type: 'tasks_replaced'; tasks: BotTask[] }
  | { type: 'queued_reports_changed'; taskIds: string[] }
  | { type: 'approvals_changed'; approvals: BotMirroredApproval[] }
  | { type: 'peek'; message: BotPeekMessage }
  | { type: 'controls_changed'; controls: SessionControls | null }
  | { type: 'permission_changed'; mode: PermissionMode }
  | { type: 'state_changed'; state: BotState }
)

export interface BotNewProjectInput {
  folderName: string
  displayName?: string
  fromWorkspaceSubpath?: string
}

export interface BotDelegateTaskInput {
  projectCwd?: string
  newProject?: BotNewProjectInput
  title: string
  intent: string
  mode: BotTaskMode
  /** Optional per-task executor override (`'pi'` or external provider id). Falls back to Bot default executor setting. */
  executor?: BotExecutorKind
  /** Optional external agent model value (ACP `configOptions` model choice). */
  externalModel?: string
  /** Optional external agent thought-level value (ACP `configOptions` thought_level choice). */
  externalThoughtLevel?: string
  /** Optional per-task/run external agent `--dangerously-skip-permissions` override (elevation requires user confirmation). */
  externalSkipPermissions?: boolean
  /** When true on a write task, run directly in `projectCwd` (e.g. on `main`) instead of creating an isolated Bot worktree. */
  inPlace?: boolean
  slug?: string
  capabilities?: BotTaskCapabilities
  modelOverride?: BotModelOverride
  thinkingOverride?: ThinkingLevel
  confirmSharedNonGitWrite?: boolean
  issueNumbers?: number[]
}

export interface BotDelegateTaskAck {
  taskId: string
  runId: string
  projectCwd: string
  mode: BotTaskMode
  status: 'starting'
}

export interface BotManagedSessionInfo {
  taskId: string
  runId: string
  title: string
  projectCwd: string
  branch?: string
  status: BotTaskStatus
  runStatus: BotRunStatus
}

export interface BotWorktreeCleanupSafety {
  snapshot?: string
  branch?: string
  dirty: boolean
  unmerged: boolean
  needsForceConfirm: boolean
}

export interface BotApi {
  getSnapshot: () => Promise<BotSnapshot>
  getTimelinePage: (options: { before: number; limit?: number }) => Promise<BotTimelinePage>
  setSurface: (surface: BotSurface) => Promise<BotState>
  setComposerActivity: (activity: BotComposerActivity) => Promise<void>
  updatePreferences: (patch: BotPreferencesPatch) => Promise<BotState>
  sendMessage: (input: {
    text: string
    images?: BotImageAttachment[]
    textAttachments?: BotTextAttachment[]
    fileMentions?: FileMention[]
    projectMentions?: string[]
    issueMentions?: number[]
    replyTo?: BotReplyReference
  }) => Promise<BotTimelineItem>
  toggleReaction: (messageId: string, emoji: BotReactionEmoji) => Promise<BotMessageReaction[]>
  retryLastMessage: () => Promise<BotTimelineItem | null>
  abortCurrentTurn: () => Promise<void>
  setPermissionMode: (mode: PermissionMode) => Promise<PermissionMode>
  setModel: (provider: string, id: string) => Promise<SessionControls | null>
  setThinking: (level: ThinkingLevel) => Promise<SessionControls | null>
  exportSession: () => Promise<{ path: string } | null>
  listTasks: (filter?: { status?: 'active' | 'all' | 'completed' | 'failed' | 'stopped' }) => Promise<BotTask[]>
  getTask: (taskId: string) => Promise<BotTask | null>
  stopTask: (taskId: string) => Promise<BotTask>
  takeOverTask: (taskId: string) => Promise<BotTask>
  followupTask: (taskId: string, instruction: string) => Promise<BotDelegateTaskAck>
  checkWorktreeCleanup: (taskId: string) => Promise<BotWorktreeCleanupSafety>
  cleanupWorktree: (taskId: string, confirmation?: string) => Promise<{ cleaned: boolean; branch?: string }>
  getManagedSessionInfo: (sessionId: string) => Promise<BotManagedSessionInfo | null>
  replyExternalApproval: (tabId: string, requestId: string, optionId: string | null) => Promise<void>
  onEvent: (listener: (event: BotEvent) => void) => () => void
}

export function isBotTaskActive(status: BotTaskStatus): boolean {
  return status === 'starting' || status === 'running' || status === 'blocked_approval'
}
