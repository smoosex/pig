/**
 * Two-layer progress tracker for active Bot-managed background runs:
 * 1) Layer 1 (zero-LLM): classifies live backend session events into safe, ephemeral `BotTaskLiveProgress`
 *    stages for `BotLiveTaskBar` / `BotTaskCard` and enriches `bot_inspect_task`.
 * 2) Layer 2 (low-frequency verbal check-in): while the user waits quietly on the focused Bot page,
 *    schedules tiered-backoff check-ins (60s -> +150s -> +300s, capped at 3 per run) only when
 *    substantive new progress or a long-running step exists, staying completely silent outside BotPage.
 */
import { basename } from 'node:path'
import type {
  BotComposerActivity,
  BotSurface,
  BotTask,
  BotTaskLiveProgress,
  BotTaskLiveStage,
  BotTaskMode
} from '../../shared/bot'
import type { ExternalAgentEvent, ExternalAgentToolCall } from '../../shared/external-agents'
import { isBotTaskActive } from '../../shared/bot'
import { DEFAULT_TYPING_GRACE_MS } from './speaking-timing'
import type { BotProgressCheckinItem } from './prompt'

export const DEFAULT_FIRST_CHECKIN_MS = 60_000
export const DEFAULT_SECOND_CHECKIN_INTERVAL_MS = 150_000
export const DEFAULT_LONG_RUN_CHECKIN_INTERVAL_MS = 300_000
export const DEFAULT_MAX_CHECKINS_PER_RUN = 3
export const DEFAULT_MIN_GLOBAL_GAP_MS = 60_000
export const DEFAULT_IDLE_CONVERSATION_GAP_MS = 45_000
export const DEFAULT_LONG_STEP_THRESHOLD_MS = 90_000
export const DEFAULT_SURFACE_GRACE_MS = 10_000
export const DEFAULT_THINKING_RESET_DELAY_MS = 8_000

const MAX_RECENT_STEPS = 8
const MAX_EDITED_FILES = 20
const MAX_ASSISTANT_NOTE_CHARS = 240
const MAX_DETAIL_CHARS = 40

const TEST_COMMAND_RE =
  /\b(test|vitest|jest|pytest|mocha|ava|rspec|phpunit|unittest|playwright)\b|(?:bun|npm|pnpm|yarn|cargo|go)\s+test\b/i
const BUILD_COMMAND_RE =
  /\b(build|typecheck|tsc|eslint|biome|clippy|compile|lint|vite|webpack|rollup|esbuild)\b/i

export type BotProgressCheckinOutcome = 'delivered' | 'skipped' | 'aborted' | 'deferred'

export interface TrackRunInput {
  taskId: string
  runId: string
  sessionId: string
  projectCwd: string
  title: string
  mode: BotTaskMode
  startedAt: number
}

export interface BackendSessionProgressEvent {
  type: string
  toolCallId?: string
  parentToolCallId?: string
  toolName?: string
  args?: unknown
  isError?: boolean
  message?: {
    role?: string
    content?: unknown
  }
  assistantMessageEvent?: {
    type?: string
  }
}

export interface ClassifiedBackendTool {
  stage: BotTaskLiveStage
  detail?: string
  stepLabel: string
  editedFile?: string
}

export interface RunProgressInspection {
  liveStage: BotTaskLiveStage
  liveDetail?: string
  editedFiles: string[]
  recentSteps: string[]
  activeToolDurationMs?: number
}

interface ActiveToolRecord {
  toolCallId: string
  toolName: string
  stage: BotTaskLiveStage
  detail?: string
  stepIndex: number
  startedAt: number
  isCodemode?: boolean
  sawNestedTool?: boolean
}

interface TrackedRunState {
  taskId: string
  runId: string
  sessionId: string
  projectCwd: string
  title: string
  mode: BotTaskMode
  startedAt: number
  stage: BotTaskLiveStage
  detail?: string
  stageUpdatedAt: number
  lastEmittedKey: string
  activeTool?: ActiveToolRecord
  nestedToolSteps: Map<string, string>
  thinkingResetTimer?: ReturnType<typeof setTimeout>
  toolStepCount: number
  editedFiles: string[]
  recentSteps: string[]
  latestAssistantNote?: string
  externalTextBuffer?: string
  seenExternalTools?: Set<string>
  lastReportedFingerprint?: string
  reportedLongStepToolCallId?: string
  checkinCount: number
  lastCheckinAt?: number
  blockedApproval: boolean
}

export interface BotProgressMonitorOptions {
  firstCheckinMs?: number
  secondCheckinIntervalMs?: number
  longRunCheckinIntervalMs?: number
  maxCheckinsPerRun?: number
  minGlobalGapMs?: number
  idleConversationGapMs?: number
  longStepThresholdMs?: number
  surfaceGraceMs?: number
  typingGraceMs?: number
  thinkingResetDelayMs?: number
  now?: () => number
  isWindowFocused?: () => boolean
  isBotBusy?: () => boolean
  onLiveProgressChanged?: (taskId: string, progress: BotTaskLiveProgress | null) => void
  onTrackedRunStopped?: (taskId: string, runId: string) => void
  deliverCheckin?: (items: BotProgressCheckinItem[]) => Promise<BotProgressCheckinOutcome>
}

function sanitizeBasename(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim().replace(/[\\/]+$/, '')
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return undefined
  const name = basename(trimmed.replace(/\\/g, '/'))
  if (!name || name === '.' || name === '..') return undefined
  return name.length > MAX_DETAIL_CHARS ? `${name.slice(0, MAX_DETAIL_CHARS - 1)}…` : name
}

function readPathArg(args: unknown): string | undefined {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined
  const record = args as Record<string, unknown>
  return sanitizeBasename(record.path ?? record.file_path ?? record.filePath ?? record.target)
}

function readCommandArg(args: unknown): string {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return ''
  const record = args as Record<string, unknown>
  const cmd = record.command ?? record.cmd ?? record.script
  return typeof cmd === 'string' ? cmd : ''
}

/**
 * Classifies a managed backend tool call into a safe live stage + non-sensitive step summary.
 * Raw shell commands and URLs are intentionally never exposed in `detail` or `stepLabel`.
 */
export function classifyBackendTool(toolName: string, args?: unknown): ClassifiedBackendTool {
  const lower = toolName.toLowerCase()
  const fileName = readPathArg(args)

  if (lower === 'read' || lower === 'read_file') {
    return {
      stage: 'reading',
      detail: fileName,
      stepLabel: fileName ? `read ${fileName}` : 'read file'
    }
  }
  if (lower === 'edit' || lower === 'write' || lower === 'multi_edit' || lower === 'patch' || lower === 'edit_file' || lower === 'write_file') {
    return {
      stage: 'editing',
      detail: fileName,
      stepLabel: fileName ? `edited ${fileName}` : 'edited file',
      editedFile: fileName
    }
  }
  if (lower === 'grep' || lower === 'find' || lower === 'ls' || lower === 'glob' || lower === 'ripgrep' || lower === 'search') {
    return {
      stage: 'searching',
      stepLabel: 'searched codebase'
    }
  }
  if (lower === 'bash' || lower === 'powershell' || lower === 'process_run' || lower === 'process_start') {
    const cmd = readCommandArg(args)
    if (TEST_COMMAND_RE.test(cmd)) {
      return { stage: 'testing', stepLabel: 'ran tests' }
    }
    if (BUILD_COMMAND_RE.test(cmd)) {
      return { stage: 'building', stepLabel: 'ran build/typecheck' }
    }
    return { stage: 'running_command', stepLabel: 'ran command' }
  }
  if (lower.startsWith('web_') || lower.startsWith('browser_')) {
    return { stage: 'browsing', stepLabel: 'checked web' }
  }
  if (lower === 'spawn' || lower.startsWith('subagent')) {
    return { stage: 'subagent', stepLabel: 'ran subtask' }
  }
  return { stage: 'running_command', stepLabel: `used ${toolName}` }
}

/**
 * Classifies an external-agent ACP tool call into the same safe `BotTaskLiveStage` vocabulary.
 * Never exposes raw shell commands, URLs, or full paths outside basename.
 */
export function classifyExternalAgentTool(toolCall: ExternalAgentToolCall): ClassifiedBackendTool {
  const fileName = sanitizeBasename(toolCall.locations?.[0]?.path)
  switch (toolCall.kind) {
    case 'read':
      return {
        stage: 'reading',
        detail: fileName,
        stepLabel: fileName ? `read ${fileName}` : 'read file'
      }
    case 'edit':
    case 'delete':
    case 'move':
      return {
        stage: 'editing',
        detail: fileName,
        stepLabel: fileName ? `edited ${fileName}` : 'edited file',
        editedFile: fileName
      }
    case 'search':
      return { stage: 'searching', stepLabel: 'searched codebase' }
    case 'fetch':
      return { stage: 'browsing', stepLabel: 'checked web' }
    case 'think':
      return { stage: 'thinking', stepLabel: 'planned steps' }
    case 'execute': {
      const hint = `${toolCall.title || ''} ${toolCall.inputText || ''}`
      if (TEST_COMMAND_RE.test(hint)) return { stage: 'testing', stepLabel: 'ran tests' }
      if (BUILD_COMMAND_RE.test(hint)) return { stage: 'building', stepLabel: 'ran build/typecheck' }
      return { stage: 'running_command', stepLabel: 'ran command' }
    }
    default:
      return classifyBackendTool(toolCall.name || toolCall.title || 'tool')
  }
}

function extractAssistantNote(content: unknown): string | undefined {
  let raw = ''
  if (typeof content === 'string') {
    raw = content
  } else if (Array.isArray(content)) {
    raw = content
      .filter((block): block is { type: 'text'; text: string } => Boolean(block && typeof block === 'object' && (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string'))
      .map((block) => block.text)
      .join(' ')
  }
  const normalized = raw.replace(/\s+/g, ' ').trim()
  if (normalized.length < 8) return undefined
  return normalized.length > MAX_ASSISTANT_NOTE_CHARS
    ? `${normalized.slice(0, MAX_ASSISTANT_NOTE_CHARS - 1)}…`
    : normalized
}

function runFingerprint(run: TrackedRunState): string {
  return JSON.stringify([
    run.toolStepCount,
    run.stage,
    run.detail ?? '',
    run.editedFiles.length,
    run.latestAssistantNote ?? ''
  ])
}

export class BotProgressMonitor {
  private readonly firstCheckinMs: number
  private readonly secondCheckinIntervalMs: number
  private readonly longRunCheckinIntervalMs: number
  private readonly maxCheckinsPerRun: number
  private readonly minGlobalGapMs: number
  private readonly idleConversationGapMs: number
  private readonly longStepThresholdMs: number
  private readonly surfaceGraceMs: number
  private readonly typingGraceMs: number
  private readonly thinkingResetDelayMs: number
  private readonly now: () => number
  private readonly isWindowFocused: () => boolean
  private readonly isBotBusy: () => boolean
  private readonly onLiveProgressChanged?: (taskId: string, progress: BotTaskLiveProgress | null) => void
  private readonly onTrackedRunStopped?: (taskId: string, runId: string) => void
  private readonly deliverCheckin?: (items: BotProgressCheckinItem[]) => Promise<BotProgressCheckinOutcome>

  private readonly runs = new Map<string, TrackedRunState>()
  private surface: BotSurface = 'workspace'
  private surfaceEnteredAt = 0
  private windowFocused = true
  private focusEnteredAt = 0
  private composerHasDraft = false
  private composerTyping = false
  private lastTypingAt = 0
  private userTurnSeq = 0
  private lastTaskTopicTurnSeq = 0
  private lastConversationActivityAt = 0
  private lastGlobalCheckinAt = 0

  private timer?: ReturnType<typeof setTimeout>
  private delivering = false
  private disposed = false

  constructor(options: BotProgressMonitorOptions = {}) {
    this.firstCheckinMs = options.firstCheckinMs ?? DEFAULT_FIRST_CHECKIN_MS
    this.secondCheckinIntervalMs = options.secondCheckinIntervalMs ?? DEFAULT_SECOND_CHECKIN_INTERVAL_MS
    this.longRunCheckinIntervalMs = options.longRunCheckinIntervalMs ?? DEFAULT_LONG_RUN_CHECKIN_INTERVAL_MS
    this.maxCheckinsPerRun = options.maxCheckinsPerRun ?? DEFAULT_MAX_CHECKINS_PER_RUN
    this.minGlobalGapMs = options.minGlobalGapMs ?? DEFAULT_MIN_GLOBAL_GAP_MS
    this.idleConversationGapMs = options.idleConversationGapMs ?? DEFAULT_IDLE_CONVERSATION_GAP_MS
    this.longStepThresholdMs = options.longStepThresholdMs ?? DEFAULT_LONG_STEP_THRESHOLD_MS
    this.surfaceGraceMs = options.surfaceGraceMs ?? DEFAULT_SURFACE_GRACE_MS
    this.typingGraceMs = options.typingGraceMs ?? DEFAULT_TYPING_GRACE_MS
    this.thinkingResetDelayMs = options.thinkingResetDelayMs ?? DEFAULT_THINKING_RESET_DELAY_MS
    this.now = options.now ?? Date.now
    this.isWindowFocused = options.isWindowFocused ?? (() => this.windowFocused)
    this.isBotBusy = options.isBotBusy ?? (() => false)
    this.onLiveProgressChanged = options.onLiveProgressChanged
    this.onTrackedRunStopped = options.onTrackedRunStopped
    this.deliverCheckin = options.deliverCheckin
  }

  trackRun(input: TrackRunInput): void {
    if (this.disposed) return
    const existing = this.runs.get(input.taskId)
    if (existing) this.clearThinkingResetTimer(existing)
    const now = this.now()
    const state: TrackedRunState = {
      taskId: input.taskId,
      runId: input.runId,
      sessionId: input.sessionId,
      projectCwd: input.projectCwd,
      title: input.title,
      mode: input.mode,
      startedAt: input.startedAt,
      stage: 'thinking',
      stageUpdatedAt: now,
      lastEmittedKey: '',
      nestedToolSteps: new Map(),
      toolStepCount: 0,
      editedFiles: [],
      recentSteps: [],
      checkinCount: 0,
      blockedApproval: false
    }
    this.runs.set(input.taskId, state)
    this.emitLiveProgress(state)
    this.schedule()
  }

  stopTrackingRun(taskId: string, runId: string): void {
    const existing = this.runs.get(taskId)
    if (!existing || existing.runId !== runId) return
    this.clearThinkingResetTimer(existing)
    this.runs.delete(taskId)
    this.onLiveProgressChanged?.(taskId, null)
    this.onTrackedRunStopped?.(taskId, runId)
    this.schedule()
  }

  stopTrackingTask(taskId: string): void {
    const existing = this.runs.get(taskId)
    if (!existing) return
    this.clearThinkingResetTimer(existing)
    this.runs.delete(taskId)
    this.onLiveProgressChanged?.(taskId, null)
    this.onTrackedRunStopped?.(taskId, existing.runId)
    this.schedule()
  }

  syncTasks(tasks: readonly BotTask[]): void {
    const activeByTaskId = new Map<string, BotTask>()
    for (const task of tasks) {
      const activeRun = task.runs.find((run) => run.runId === task.activeRunId)
      if (isBotTaskActive(task.status) && activeRun?.status !== 'stopping') {
        activeByTaskId.set(task.taskId, task)
      }
    }
    for (const [taskId, tracked] of [...this.runs.entries()]) {
      const current = activeByTaskId.get(taskId)
      if (!current || (current.activeRunId && current.activeRunId !== tracked.runId)) {
        this.clearThinkingResetTimer(tracked)
        this.runs.delete(taskId)
        this.onLiveProgressChanged?.(taskId, null)
        this.onTrackedRunStopped?.(taskId, tracked.runId)
      } else {
        tracked.blockedApproval = current.status === 'blocked_approval'
      }
    }
    this.schedule()
  }

  setTaskBlockedApproval(taskId: string, blocked: boolean): void {
    const run = this.runs.get(taskId)
    if (!run || run.blockedApproval === blocked) return
    run.blockedApproval = blocked
    if (blocked) {
      this.onTrackedRunStopped?.(taskId, run.runId)
    }
    this.schedule()
  }

  private recordToolStep(run: TrackedRunState, classified: ClassifiedBackendTool, failed = false): void {
    run.toolStepCount += 1
    if (classified.editedFile && !run.editedFiles.includes(classified.editedFile) && run.editedFiles.length < MAX_EDITED_FILES) {
      run.editedFiles.push(classified.editedFile)
    }
    this.pushRecentStep(run, failed ? `${classified.stepLabel} (failed)` : classified.stepLabel)
  }

  recordSessionEvent(taskId: string, runId: string, event: BackendSessionProgressEvent): void {
    if (this.disposed) return
    const run = this.runs.get(taskId)
    if (!run || run.runId !== runId) return
    const now = this.now()

    if (event.type === 'turn_start') {
      if (!run.activeTool && !run.thinkingResetTimer) {
        this.updateRunStage(run, 'thinking', undefined, now)
      }
      return
    }

    if (event.type === 'message_update' && event.message?.role === 'assistant') {
      if (event.assistantMessageEvent?.type === 'thinking_start' && !run.activeTool && !run.thinkingResetTimer) {
        this.updateRunStage(run, 'thinking', undefined, now)
      }
      return
    }

    if (event.type === 'message_end' && event.message?.role === 'assistant') {
      const note = extractAssistantNote(event.message.content)
      if (note) {
        run.latestAssistantNote = note
        this.schedule()
      }
      return
    }

    if (event.type === 'tool_execution_start') {
      const toolName = typeof event.toolName === 'string' && event.toolName ? event.toolName : 'tool'
      const classified = classifyBackendTool(toolName, event.args)
      this.clearThinkingResetTimer(run)

      if (event.parentToolCallId) {
        // Nested tool calls (e.g. `read`/`edit`/`bash` inside `codemode`) carry the concrete progress.
        if (run.activeTool?.isCodemode && !run.activeTool.sawNestedTool) {
          run.activeTool.sawNestedTool = true
          if (run.recentSteps.at(-1) === 'used codemode') run.recentSteps.pop()
        }
        this.recordToolStep(run, classified)
        if (typeof event.toolCallId === 'string' && event.toolCallId) {
          run.nestedToolSteps.set(event.toolCallId, classified.stepLabel)
        }
        this.updateRunStage(run, classified.stage, classified.detail, now)
        this.schedule()
        return
      }

      const isCodemode = toolName.toLowerCase() === 'codemode'
      this.recordToolStep(run, classified)
      run.nestedToolSteps.clear()
      run.activeTool = {
        toolCallId: typeof event.toolCallId === 'string' && event.toolCallId ? event.toolCallId : `step-${run.toolStepCount}`,
        toolName,
        stage: classified.stage,
        detail: classified.detail,
        stepIndex: run.recentSteps.length - 1,
        startedAt: now,
        isCodemode,
        sawNestedTool: false
      }
      // For codemode, avoid flashing generic "running_command" over a concrete previous stage if nested calls are about to fire.
      if (!isCodemode || run.stage === 'thinking') {
        this.updateRunStage(run, classified.stage, classified.detail, now)
      }
      this.schedule()
      return
    }

    if (event.type === 'tool_execution_end') {
      if (event.parentToolCallId) {
        const label = typeof event.toolCallId === 'string' ? run.nestedToolSteps.get(event.toolCallId) : undefined
        if (typeof event.toolCallId === 'string') {
          run.nestedToolSteps.delete(event.toolCallId)
        }
        if (event.isError && label) {
          this.markRecentStepFailed(run, label)
        }
        return
      }
      if (run.activeTool && (!event.toolCallId || run.activeTool.toolCallId === event.toolCallId)) {
        if (event.isError && !run.activeTool.sawNestedTool && run.recentSteps.length > 0) {
          const lastIdx = run.recentSteps.length - 1
          if (!run.recentSteps[lastIdx].endsWith('(failed)')) {
            run.recentSteps[lastIdx] = `${run.recentSteps[lastIdx]} (failed)`
          }
        }
        run.activeTool = undefined
        run.nestedToolSteps.clear()
        this.armThinkingResetTimer(run)
        this.schedule()
      }
    }
  }

  recordExternalAgentEvent(taskId: string, runId: string, event: ExternalAgentEvent): void {
    if (this.disposed) return
    const run = this.runs.get(taskId)
    if (!run || run.runId !== runId) return
    const now = this.now()

    if (event.kind === 'thought-chunk') {
      if (!run.activeTool && !run.thinkingResetTimer) {
        this.updateRunStage(run, 'thinking', undefined, now)
      }
      return
    }

    if (event.kind === 'text-chunk' && event.text) {
      const combined = `${run.externalTextBuffer ?? ''}${event.text}`.slice(-600)
      run.externalTextBuffer = combined
      const note = extractAssistantNote(combined)
      if (note) {
        run.latestAssistantNote = note
        this.schedule()
      }
      return
    }

    if (event.kind === 'tool-call') {
      const tc = event.toolCall
      const classified = classifyExternalAgentTool(tc)
      run.seenExternalTools ??= new Set()
      const isNew = !run.seenExternalTools.has(tc.id)

      if (tc.status === 'pending' || tc.status === 'in_progress') {
        this.clearThinkingResetTimer(run)
        if (isNew) {
          run.seenExternalTools.add(tc.id)
          this.recordToolStep(run, classified)
        }
        run.activeTool = {
          toolCallId: tc.id,
          toolName: tc.name || tc.kind,
          stage: classified.stage,
          detail: classified.detail,
          stepIndex: Math.max(0, run.recentSteps.length - 1),
          startedAt: isNew ? now : (run.activeTool?.toolCallId === tc.id ? run.activeTool.startedAt : now)
        }
        this.updateRunStage(run, classified.stage, classified.detail, now)
        this.schedule()
        return
      }

      if (tc.status === 'completed' || tc.status === 'failed') {
        if (isNew) {
          run.seenExternalTools.add(tc.id)
          this.recordToolStep(run, classified, tc.status === 'failed')
        } else if (tc.status === 'failed') {
          this.markRecentStepFailed(run, classified.stepLabel)
        }
        if (run.activeTool?.toolCallId === tc.id) {
          run.activeTool = undefined
          this.armThinkingResetTimer(run)
        }
        this.schedule()
      }
      return
    }

    if (event.kind === 'turn-complete') {
      run.activeTool = undefined
      run.externalTextBuffer = undefined
      this.clearThinkingResetTimer(run)
      this.schedule()
    }
  }

  getLiveProgressSnapshot(): Record<string, BotTaskLiveProgress> {
    const snapshot: Record<string, BotTaskLiveProgress> = {}
    for (const [taskId, run] of this.runs.entries()) {
      snapshot[taskId] = {
        taskId: run.taskId,
        runId: run.runId,
        stage: run.stage,
        ...(run.detail ? { detail: run.detail } : {}),
        updatedAt: run.stageUpdatedAt
      }
    }
    return snapshot
  }

  getRunInspection(taskId: string): RunProgressInspection | null {
    const run = this.runs.get(taskId)
    if (!run) return null
    return {
      liveStage: run.stage,
      ...(run.detail ? { liveDetail: run.detail } : {}),
      editedFiles: [...run.editedFiles],
      recentSteps: [...run.recentSteps],
      ...(run.activeTool ? { activeToolDurationMs: Math.max(0, this.now() - run.activeTool.startedAt) } : {})
    }
  }

  hasActiveTargets(targets: readonly { taskId: string; runId: string }[]): boolean {
    if (targets.length === 0) return false
    return targets.some((target) => {
      const run = this.runs.get(target.taskId)
      return Boolean(run && run.runId === target.runId && !run.blockedApproval)
    })
  }

  setSurface(surface: BotSurface): void {
    const changed = this.surface !== surface
    this.surface = surface
    if (surface === 'bot') {
      if (changed) this.surfaceEnteredAt = this.now()
    } else {
      this.composerTyping = false
    }
    this.schedule()
  }

  setWindowFocused(focused: boolean): void {
    const changed = this.windowFocused !== focused
    this.windowFocused = focused
    if (focused && changed) {
      this.focusEnteredAt = this.now()
    }
    this.schedule()
  }

  setComposerActivity(activity: BotComposerActivity): void {
    this.composerHasDraft = activity.hasDraft
    this.composerTyping = activity.typing
    if (activity.typing) {
      this.lastTypingAt = this.now()
    }
    this.schedule()
  }

  onUserTurnStarted(): void {
    this.composerHasDraft = false
    this.composerTyping = false
    this.lastTypingAt = 0
    this.userTurnSeq += 1
    this.lastConversationActivityAt = this.now()
    this.schedule()
  }

  onTaskTopicTouched(): void {
    this.lastTaskTopicTurnSeq = this.userTurnSeq
    this.lastConversationActivityAt = this.now()
    this.schedule()
  }

  onAssistantReply(): void {
    this.lastConversationActivityAt = this.now()
    this.schedule()
  }

  notifyBotIdle(): void {
    this.schedule()
  }

  /** Evaluates whether a check-in is due right now or when the next timer should fire. */
  evaluate(now = this.now()): { action: 'deliver'; items: BotProgressCheckinItem[]; fingerprints: Map<string, { runId: string; fingerprint: string; longStepToolCallId?: string }> } | { action: 'wait'; delayMs: number } | { action: 'none' } {
    if (this.disposed || this.delivering) return { action: 'none' }
    if (this.surface !== 'bot' || !this.windowFocused || !this.isWindowFocused()) {
      return { action: 'none' }
    }
    if (this.composerHasDraft || this.isBotBusy()) {
      return { action: 'none' }
    }

    const activeRuns = [...this.runs.values()].filter((run) => !run.blockedApproval)
    if (activeRuns.length === 0) return { action: 'none' }

    const typingReadyAt = this.composerTyping ? this.lastTypingAt + this.typingGraceMs : 0
    const presenceAnchor = Math.max(this.surfaceEnteredAt, this.focusEnteredAt)
    const presenceReadyAt = presenceAnchor > 0 ? presenceAnchor + this.surfaceGraceMs : 0
    const globalGapReadyAt = this.lastGlobalCheckinAt > 0 ? this.lastGlobalCheckinAt + this.minGlobalGapMs : 0
    const chatIdleReadyAt =
      this.lastConversationActivityAt > 0
        ? this.lastConversationActivityAt + (this.userTurnSeq > this.lastTaskTopicTurnSeq ? this.idleConversationGapMs : this.firstCheckinMs)
        : 0
    const globalReadyAt = Math.max(typingReadyAt, presenceReadyAt, globalGapReadyAt, chatIdleReadyAt)

    const readyRuns: TrackedRunState[] = []
    let nextWaitAt = Infinity

    for (const run of activeRuns) {
      if (run.checkinCount >= this.maxCheckinsPerRun) continue
      const runDueAt =
        run.checkinCount === 0
          ? run.startedAt + this.firstCheckinMs
          : run.checkinCount === 1
            ? (run.lastCheckinAt ?? run.startedAt) + this.secondCheckinIntervalMs
            : (run.lastCheckinAt ?? run.startedAt) + this.longRunCheckinIntervalMs
      const earliestAt = Math.max(globalReadyAt, runDueAt)
      const fingerprint = runFingerprint(run)
      const hasNewProgress =
        run.lastReportedFingerprint === undefined
          ? run.toolStepCount > 0 || Boolean(run.latestAssistantNote)
          : fingerprint !== run.lastReportedFingerprint
      const longStepDueAt =
        run.activeTool && run.reportedLongStepToolCallId !== run.activeTool.toolCallId
          ? run.activeTool.startedAt + this.longStepThresholdMs
          : Infinity

      if (now >= earliestAt) {
        if (hasNewProgress || now >= longStepDueAt) {
          readyRuns.push(run)
        } else if (longStepDueAt < Infinity) {
          nextWaitAt = Math.min(nextWaitAt, Math.max(earliestAt, longStepDueAt))
        }
      } else {
        // Schedule only if this run will have something reportable or an active tool may cross the long-step threshold.
        if (hasNewProgress || longStepDueAt < Infinity) {
          const targetAt = hasNewProgress ? earliestAt : Math.max(earliestAt, longStepDueAt)
          nextWaitAt = Math.min(nextWaitAt, targetAt)
        }
      }
    }

    if (readyRuns.length > 0) {
      const fingerprints = new Map<string, { runId: string; fingerprint: string; longStepToolCallId?: string }>()
      const items: BotProgressCheckinItem[] = activeRuns.map((run) => {
        const fingerprint = runFingerprint(run)
        const isLongStep = Boolean(
          run.activeTool &&
          now - run.activeTool.startedAt >= this.longStepThresholdMs &&
          run.reportedLongStepToolCallId !== run.activeTool.toolCallId
        )
        fingerprints.set(run.taskId, {
          runId: run.runId,
          fingerprint,
          ...(isLongStep && run.activeTool ? { longStepToolCallId: run.activeTool.toolCallId } : {})
        })
        const nextCheckinNumber = run.checkinCount + 1
        return {
          taskId: run.taskId,
          runId: run.runId,
          title: run.title,
          projectCwd: run.projectCwd,
          mode: run.mode,
          elapsedMs: Math.max(0, now - run.startedAt),
          stage: run.stage,
          ...(run.detail ? { detail: run.detail } : {}),
          editedFiles: [...run.editedFiles],
          recentSteps: [...run.recentSteps],
          ...(run.latestAssistantNote ? { latestAssistantNote: run.latestAssistantNote } : {}),
          ...(run.activeTool ? { activeToolDurationMs: Math.max(0, now - run.activeTool.startedAt) } : {}),
          checkinNumber: nextCheckinNumber,
          isFinalCheckin: nextCheckinNumber >= this.maxCheckinsPerRun
        }
      })
      return { action: 'deliver', items, fingerprints }
    }

    if (nextWaitAt < Infinity) {
      return { action: 'wait', delayMs: Math.max(10, nextWaitAt - now) }
    }
    return { action: 'none' }
  }

  /** Runs one evaluation/delivery tick immediately (exposed for deterministic unit tests). */
  async tick(): Promise<BotProgressCheckinOutcome | 'none' | 'waiting'> {
    const decision = this.evaluate(this.now())
    if (decision.action === 'none') {
      this.clearTimer()
      return 'none'
    }
    if (decision.action === 'wait') {
      this.armTimer(decision.delayMs)
      return 'waiting'
    }
    if (!this.deliverCheckin) return 'none'

    this.clearTimer()
    this.delivering = true
    let outcome: BotProgressCheckinOutcome = 'skipped'
    try {
      outcome = await this.deliverCheckin(decision.items)
    } catch {
      outcome = 'skipped'
    } finally {
      this.delivering = false
    }

    const settledAt = this.now()
    if (outcome === 'delivered' || outcome === 'skipped') {
      this.lastGlobalCheckinAt = settledAt
      for (const [taskId, meta] of decision.fingerprints.entries()) {
        const current = this.runs.get(taskId)
        if (!current || current.runId !== meta.runId) continue
        current.lastCheckinAt = settledAt
        current.lastReportedFingerprint = meta.fingerprint
        if (meta.longStepToolCallId) {
          current.reportedLongStepToolCallId = meta.longStepToolCallId
        }
        if (outcome === 'delivered') {
          current.checkinCount += 1
        }
      }
    }
    this.schedule()
    return outcome
  }

  reset(): void {
    this.clearTimer()
    this.composerHasDraft = false
    this.composerTyping = false
    this.lastTypingAt = 0
    this.userTurnSeq = 0
    this.lastTaskTopicTurnSeq = 0
    this.lastConversationActivityAt = 0
    this.lastGlobalCheckinAt = 0
    this.schedule()
  }

  dispose(): void {
    this.disposed = true
    this.clearTimer()
    for (const run of this.runs.values()) {
      this.clearThinkingResetTimer(run)
    }
    this.runs.clear()
  }

  private pushRecentStep(run: TrackedRunState, label: string): void {
    if (run.recentSteps.at(-1) === label) return
    run.recentSteps.push(label)
    if (run.recentSteps.length > MAX_RECENT_STEPS) {
      run.recentSteps.splice(0, run.recentSteps.length - MAX_RECENT_STEPS)
    }
  }

  private markRecentStepFailed(run: TrackedRunState, label: string): void {
    for (let i = run.recentSteps.length - 1; i >= 0; i--) {
      if (run.recentSteps[i] === label) {
        run.recentSteps[i] = `${label} (failed)`
        return
      }
    }
  }

  private clearThinkingResetTimer(run: TrackedRunState): void {
    if (run.thinkingResetTimer) {
      clearTimeout(run.thinkingResetTimer)
      run.thinkingResetTimer = undefined
    }
  }

  /**
   * Hold the last concrete tool stage briefly after a fast tool finishes so rapid read/edit loops
   * stay readable in the live capsule; transition back to `thinking` once pure LLM reasoning persists.
   */
  private armThinkingResetTimer(run: TrackedRunState): void {
    this.clearThinkingResetTimer(run)
    if (this.disposed || run.stage === 'thinking') return
    if (this.thinkingResetDelayMs <= 0) {
      this.updateRunStage(run, 'thinking', undefined, this.now())
      return
    }
    const { taskId, runId } = run
    run.thinkingResetTimer = setTimeout(() => {
      const current = this.runs.get(taskId)
      if (!current || current.runId !== runId) return
      current.thinkingResetTimer = undefined
      if (!current.activeTool) {
        this.updateRunStage(current, 'thinking', undefined, this.now())
      }
    }, this.thinkingResetDelayMs)
  }

  private updateRunStage(run: TrackedRunState, stage: BotTaskLiveStage, detail: string | undefined, now: number): void {
    run.stage = stage
    run.detail = detail
    run.stageUpdatedAt = now
    this.emitLiveProgress(run)
  }

  private emitLiveProgress(run: TrackedRunState): void {
    const key = `${run.runId}\0${run.stage}\0${run.detail ?? ''}`
    if (key === run.lastEmittedKey) return
    run.lastEmittedKey = key
    this.onLiveProgressChanged?.(run.taskId, {
      taskId: run.taskId,
      runId: run.runId,
      stage: run.stage,
      ...(run.detail ? { detail: run.detail } : {}),
      updatedAt: run.stageUpdatedAt
    })
  }

  private schedule(): void {
    if (this.disposed || this.delivering || !this.deliverCheckin) return
    const decision = this.evaluate(this.now())
    if (decision.action === 'none') {
      this.clearTimer()
      return
    }
    if (decision.action === 'deliver') {
      this.armTimer(0)
      return
    }
    this.armTimer(decision.delayMs)
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  private armTimer(delayMs: number): void {
    this.clearTimer()
    if (this.disposed) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.tick()
    }, Math.max(0, Math.round(delayMs)))
  }
}
