/**
 * Non-blocking Bot conversation dispatcher:
 * - Immediate bubble-landing on send (zero queued-message bar)
 * - Side-effect-free thinking preemption + context merge on rapid follow-ups
 * - Automatic `steer` injection once a side effect (send_message / delegation / write) has occurred
 * - Grok-Bot-style 3-layer send_message safeguard: unified per-request style reminder + tool rule,
 *   at most 1 reprompt on zero-message completion, and final system fallback card / delivery card without re-running tasks.
 */
import { randomUUID } from 'node:crypto'
import type { PromptStreamingBehavior } from '../../shared/api'
import type {
  BotActivityPhase,
  BotImageAttachment,
  BotNotice,
  BotReplyReference,
  BotTextAttachment,
  BotTimelineItem
} from '../../shared/bot'
import { isFileMentionAt, isFileMentionShape, rangesAreDisjoint, type FileMention } from '../../shared/file-mentions'
import { WIDGET_TOOL_NAME } from '../../shared/widgets'
import { isInlinePastedTextAttachments, utf8ByteLength } from '../../shared/pasted-text'
import { classifyBotToolPhase, type BotToolHintAttributes } from './projection'
import { isSilentNoticeKind } from './notice-queue'
import {
  BOT_REPROMPT_NO_MESSAGE,
  formatNoticesPrompt,
  formatProgressCheckinPrompt,
  formatUserTurnWithFocusPrompt,
  type BotPendingUserReaction,
  type BotProgressCheckinItem
} from './prompt'
import type { BotProgressCheckinOutcome } from './progress-monitor'

/** Thrown by `sendPrompt` when a `steer` arrives after the underlying SDK run has already stopped streaming. */
export class BotSteerExpiredError extends Error {
  constructor() {
    super('Bot session is no longer streaming for steer injection')
    this.name = 'BotSteerExpiredError'
  }
}

export interface BotPromptRequest {
  text: string
  images?: BotImageAttachment[]
  textAttachments?: BotTextAttachment[]
  streamingBehavior?: PromptStreamingBehavior
}

export interface BotDispatcherDeps {
  sendPrompt: (req: BotPromptRequest) => Promise<void>
  abortCurrent: () => Promise<void>
  appendTimeline: (item: BotTimelineItem) => Promise<void>
  onStreamingChanged: (streaming: boolean, activityPhase: BotActivityPhase, reportingTaskIds?: string[]) => void
  onActivityChanged?: (activityPhase: BotActivityPhase) => void
  onUserIdle: () => void
  onProgressTurnEnded?: () => void
  onUserTurnStarted?: () => void
  onTaskTopicTouched?: () => void
  claimPendingNotices?: () => Promise<BotNotice[]>
  settleClaimedNotices?: (
    noticeIds: readonly string[],
    outcome: { state: 'delivered' | 'fallback' | 'failed' | 'deferred'; error?: string }
  ) => Promise<void>
  onDeliveryState?: (taskId: string, runId: string, state: 'delivered' | 'fallback' | 'failed', noticeId?: string, error?: string) => Promise<void>
}

interface ActiveTurn {
  id: number
  kind: 'user' | 'notice' | 'progress'
  /** Original user texts in this merged burst so preemption can re-send them together cleanly. */
  userTexts: string[]
  images: BotImageAttachment[]
  textAttachments: BotTextAttachment[]
  explicitProjects: string[]
  touchedProjects: string[]
  notices: BotNotice[]
  progressTargets?: Array<{ taskId: string; runId: string }>
  hasSideEffect: boolean
  sentMessageCount: number
  repliedSinceLastInput: boolean
  /** Steered inputs submitted to the active prompt that have not yet been consumed by the agent loop. */
  pendingSteerCount: number
  /** Whether a user-visible reply already landed before still-unconsumed steer inputs arrived. */
  repliedBeforePendingSteer: boolean
  /** True once the current `sendPrompt` call has returned and can no longer accept `steer` injections. */
  promptSettled: boolean
  /** Steer submissions still awaiting delivery; settled before post-prompt fallback/drain checks run. */
  inFlightSteers: Set<Promise<void>>
  preempted: boolean
}

const TERMINAL_NOTICE_KINDS = new Set<BotNotice['kind']>([
  'task_completed',
  'task_failed',
  'task_start_failed',
  'task_stopped',
  'task_stopped_by_user',
  'task_taken_over',
  'task_interrupted'
])

const BOT_TASK_TOPIC_TOOLS = new Set<string>([
  'bot_start_task',
  'bot_followup_task',
  'bot_list_tasks',
  'bot_get_task',
  'bot_inspect_task',
  'bot_stop_task',
  'bot_cleanup_worktree'
])

function formatUserInputText(
  text: string,
  projectMentions?: string[],
  issueMentions?: number[],
  replyTo?: BotReplyReference
): string {
  const prefixes: string[] = []
  if (replyTo) {
    const targetWho = replyTo.kind === 'assistant' ? 'your earlier message' : "the user's earlier message"
    const scopeTag = replyTo.partial ? ' (selected excerpt)' : ''
    const taskTag = replyTo.taskIds?.length ? ` [related taskIds: ${replyTo.taskIds.join(', ')}]` : ''
    const projectTag = replyTo.projectCwds?.length ? ` [related projects: ${replyTo.projectCwds.join(', ')}]` : ''
    const excerpt = replyTo.excerpt.replace(/\s+/g, ' ').trim()
    if (excerpt) {
      prefixes.push(`[Replying to ${targetWho}${scopeTag}${taskTag}${projectTag}: "${excerpt}"]`)
    }
  }
  if (projectMentions?.length) {
    const uniqueProjects = [...new Set(projectMentions.filter(Boolean))]
    if (uniqueProjects.length > 0) {
      prefixes.push(`[Referenced projects: ${uniqueProjects.join(', ')}]`)
    }
  }
  if (issueMentions?.length) {
    const uniqueIssues = [...new Set(issueMentions.filter((n) => Number.isSafeInteger(n) && n >= 1))]
    if (uniqueIssues.length > 0) {
      prefixes.push(`[Referenced issues: ${uniqueIssues.map((n) => `@[issue:${n}]`).join(', ')}]`)
    }
  }
  if (prefixes.length === 0) return text
  const header = prefixes.join('\n')
  return text ? `${header}\n${text}` : header
}

export class BotDispatcher {
  private activeTurn: ActiveTurn | null = null
  private visibleStreaming = false
  private activityPhase: BotActivityPhase = 'waiting'
  private lastReportingKey = ''
  private turnSeq = 0
  private pendingPreemptInputs: Array<{
    text: string
    images?: BotImageAttachment[]
    textAttachments?: BotTextAttachment[]
    projectMentions?: string[]
  }> = []
  private runPromise: Promise<void> | null = null
  private noticePromise: Promise<unknown> | null = null
  private progressPromise: Promise<unknown> | null = null
  private activeChatProjects: string[] = []
  private interjectedReportProjects: string[] = []
  private latestUserMessageId: string | null = null
  private pendingUserReactions: BotPendingUserReaction[] = []

  constructor(private readonly deps: BotDispatcherDeps) {}

  private setActivityPhase(next: BotActivityPhase): void {
    if (this.activityPhase === next) return
    this.activityPhase = next
    if (this.visibleStreaming) {
      this.deps.onActivityChanged?.(next)
    }
  }

  private computeReportingTaskIds(): string[] {
    if (!this.activeTurn || this.activeTurn.kind !== 'notice') return []
    return [...new Set(this.activeTurn.notices.map((n) => n.taskId).filter(Boolean))]
  }

  private setVisibleStreaming(next: boolean, phase?: BotActivityPhase): void {
    if (!next) {
      if (!this.visibleStreaming) {
        this.activityPhase = 'waiting'
        this.lastReportingKey = ''
        return
      }
      this.visibleStreaming = false
      this.activityPhase = 'waiting'
      this.lastReportingKey = ''
      this.deps.onStreamingChanged(false, 'waiting')
      return
    }
    const reportingIds = this.computeReportingTaskIds()
    const reportingKey = reportingIds.join('\0')
    if (!this.visibleStreaming) {
      this.visibleStreaming = true
      this.activityPhase = phase ?? 'waiting'
      this.lastReportingKey = reportingKey
      this.deps.onStreamingChanged(
        true,
        this.activityPhase,
        reportingIds.length > 0 ? reportingIds : undefined
      )
      return
    }
    if (reportingKey !== this.lastReportingKey) {
      this.lastReportingKey = reportingKey
      if (phase !== undefined) {
        this.activityPhase = phase
      }
      this.deps.onStreamingChanged(
        true,
        this.activityPhase,
        reportingIds.length > 0 ? reportingIds : undefined
      )
      return
    }
    if (phase !== undefined && this.activityPhase !== phase) {
      this.activityPhase = phase
      this.deps.onActivityChanged?.(phase)
    }
  }

  isUserBusy(): boolean {
    return (this.activeTurn !== null && this.activeTurn.kind === 'user') || this.pendingPreemptInputs.length > 0
  }

  isStreaming(): boolean {
    return this.visibleStreaming
  }

  getActivityPhase(): BotActivityPhase {
    return this.activityPhase
  }

  getReportingTaskIds(): string[] {
    return this.visibleStreaming ? this.computeReportingTaskIds() : []
  }

  isTurnActive(): boolean {
    return Boolean(this.activeTurn && !this.activeTurn.preempted)
  }

  isBusyForProgress(): boolean {
    return this.activeTurn !== null || this.pendingPreemptInputs.length > 0
  }

  isProgressCheckinTurn(): boolean {
    return Boolean(this.activeTurn && !this.activeTurn.preempted && this.activeTurn.kind === 'progress')
  }

  progressCheckinTargets(): ReadonlyArray<{ taskId: string; runId: string }> {
    return this.activeTurn?.kind === 'progress' ? (this.activeTurn.progressTargets ?? []) : []
  }

  /** Aborts an in-flight side-effect-free progress check-in when its target run stops or a real notice arrives. */
  abortProgressCheckinIfStale(isStillValid?: (targets: ReadonlyArray<{ taskId: string; runId: string }>) => boolean): void {
    const turn = this.activeTurn
    if (!turn || turn.kind !== 'progress' || turn.preempted || turn.hasSideEffect) return
    if (!isStillValid || !isStillValid(turn.progressTargets ?? [])) {
      turn.preempted = true
      void this.deps.abortCurrent().catch(() => {})
    }
  }

  /** Records a project directory touched by a tool during the active user turn for deictic disambiguation. */
  recordTurnProject(projectCwd: string): void {
    if (!projectCwd || !this.activeTurn || this.activeTurn.preempted || this.activeTurn.kind !== 'user') return
    if (!this.activeTurn.touchedProjects.includes(projectCwd)) {
      this.activeTurn.touchedProjects.push(projectCwd)
    }
  }

  resetProjectFocus(): void {
    this.activeChatProjects = []
    this.interjectedReportProjects = []
  }

  getLatestUserMessageId(): string | null {
    return this.latestUserMessageId
  }

  /**
   * Queues (or cancels when toggled off) a user emoji reaction so the next user turn folds it into
   * `<system_reminder>` without waking the LLM immediately on click.
   */
  recordUserReaction(entry: BotPendingUserReaction & { active: boolean }): void {
    this.pendingUserReactions = this.pendingUserReactions.filter(
      (item) => !(item.messageId === entry.messageId && item.emoji === entry.emoji)
    )
    if (!entry.active) return
    this.pendingUserReactions.push({
      messageId: entry.messageId,
      targetKind: entry.targetKind,
      emoji: entry.emoji,
      excerpt: entry.excerpt
    })
    if (this.pendingUserReactions.length > 8) {
      this.pendingUserReactions.splice(0, this.pendingUserReactions.length - 8)
    }
  }

  /** Marks that a `send_message` call has streamed user-visible text, preventing burst-preemption from wiping it. */
  markStreamingReplyVisible(): void {
    if (!this.activeTurn || this.activeTurn.preempted) return
    this.activeTurn.hasSideEffect = true
  }

  /** Called when the model emits reasoning (`thinking_*` or hidden pre-reply text) while visibly active. */
  markThinkingActivity(): void {
    if (!this.activeTurn || this.activeTurn.preempted || !this.visibleStreaming) return
    this.setActivityPhase('thinking')
  }

  /** Called on `toolcall_start`; re-shows working state for substantive post-reply tools while keeping delegations/check-ins quiet. */
  markToolPreparation(toolName: string, annotations?: BotToolHintAttributes, namespace?: string): void {
    if (!this.activeTurn || this.activeTurn.preempted || toolName === 'send_message' || toolName === 'react_message') {
      return
    }
    if (this.activeTurn.kind === 'user' && BOT_TASK_TOPIC_TOOLS.has(toolName)) {
      this.deps.onTaskTopicTouched?.()
    }
    if (this.activeTurn.kind === 'progress' || this.isTakeoverOnlyTurn()) return
    const phase = classifyBotToolPhase(toolName, annotations, namespace)
    if (toolName === 'bot_start_task' || toolName === 'bot_followup_task') {
      if (this.visibleStreaming) this.setActivityPhase(phase)
      return
    }
    this.setVisibleStreaming(true, phase)
  }

  /** Called when the SDK agent loop consumes a queued steered user message (`message_start` with role `user`). */
  markSteeredUserMessageStarted(): void {
    if (!this.activeTurn || this.activeTurn.preempted) return
    if (this.activeTurn.pendingSteerCount > 0) {
      this.activeTurn.pendingSteerCount--
      this.activeTurn.repliedBeforePendingSteer = false
      this.activeTurn.repliedSinceLastInput = false
      this.setVisibleStreaming(true, 'waiting')
    }
  }

  /** Called by Bot tools whenever a visible message, delegation, or write tool executes. */
  markSideEffect(toolName: string): void {
    if (!this.activeTurn) return
    this.activeTurn.hasSideEffect = true
    if (this.activeTurn.kind === 'user' && !this.activeTurn.preempted && BOT_TASK_TOPIC_TOOLS.has(toolName)) {
      this.deps.onTaskTopicTouched?.()
    }
    const hasPendingUserInput = this.activeTurn.pendingSteerCount > 0 || this.pendingPreemptInputs.length > 0
    if (toolName === 'send_message') {
      this.activeTurn.sentMessageCount++
      if (!hasPendingUserInput) {
        this.activeTurn.repliedSinceLastInput = true
        // Once the user-visible reply lands, hide the thinking indicator immediately so post-tool
        // end-of-turn wind-down never flashes a ghost "Thinking…" state below the reply.
        this.setVisibleStreaming(false)
      } else {
        // This send_message answered the prior prompt while a newer user message is still queued;
        // keep the waiting/thinking indicator active for the incoming reply instead of dropping streaming.
        this.activeTurn.repliedBeforePendingSteer = true
        this.setVisibleStreaming(true, 'waiting')
      }
    } else if ((toolName === 'react_message' || toolName === WIDGET_TOOL_NAME) && this.activeTurn.kind === 'user') {
      const hasReportableNotices = this.activeTurn.notices.some((n) => !isSilentNoticeKind(n.kind))
      if (!hasReportableNotices) {
        if (toolName === WIDGET_TOOL_NAME) this.activeTurn.sentMessageCount++
        if (!hasPendingUserInput) {
          this.activeTurn.repliedSinceLastInput = true
          this.setVisibleStreaming(false)
        } else {
          this.activeTurn.repliedBeforePendingSteer = true
          this.setVisibleStreaming(true, 'waiting')
        }
      }
    }
  }

  isTakeoverOnlyTurn(): boolean {
    return Boolean(
      this.activeTurn?.kind === 'notice' &&
      this.activeTurn.notices.length > 0 &&
      this.activeTurn.notices.every((n) => n.kind === 'task_taken_over')
    )
  }

  singleNoticeTaskId(): string | undefined {
    if (this.activeTurn?.kind !== 'notice') return undefined
    const ids = [...new Set(this.activeTurn.notices.map((n) => n.taskId))]
    return ids.length === 1 ? ids[0] : undefined
  }

  /**
   * Called when the Bot main session begins executing a tool. Re-shows the thinking indicator only
   * if the model genuinely starts substantive post-reply tool work (not send_message or fast-ack delegation),
   * and updates the categorized tool phase according to the tool's attributes.
   */
  markToolActivity(toolName: string, annotations?: BotToolHintAttributes, namespace?: string): void {
    if (!this.activeTurn || this.activeTurn.preempted || toolName === 'send_message' || toolName === 'react_message') {
      return
    }
    if (this.activeTurn.kind === 'user' && BOT_TASK_TOPIC_TOOLS.has(toolName)) {
      this.deps.onTaskTopicTouched?.()
    }
    if (this.activeTurn.kind === 'progress') return
    const phase = classifyBotToolPhase(toolName, annotations, namespace)
    if (toolName === 'bot_start_task' || toolName === 'bot_followup_task') {
      if (this.visibleStreaming) this.setActivityPhase(phase)
      return
    }
    this.setVisibleStreaming(true, phase)
  }

  /**
   * Handle a user message from the Bot page:
   * 1. Immediately lands as a formal user bubble in the timeline.
   * 2. If idle: starts a new turn.
   * 3. If thinking with NO side effects: preemptively aborts and merges the burst into a fresh turn.
   * 4. If a side effect already occurred: injects via `streamingBehavior: 'steer'` without restarting.
   */
  async handleUserMessage(input: {
    text: string
    images?: BotImageAttachment[]
    textAttachments?: BotTextAttachment[]
    fileMentions?: FileMention[]
    projectMentions?: string[]
    issueMentions?: number[]
    replyTo?: BotReplyReference
  }): Promise<BotTimelineItem> {
    const normalizedAttachments = input.textAttachments?.map((att) => ({
      ...att,
      byteSize: att.byteSize ?? utf8ByteLength(att.text)
    }))
    const inlineAttachments =
      normalizedAttachments?.length && isInlinePastedTextAttachments(input.text, normalizedAttachments)
        ? normalizedAttachments
        : undefined
    const candidateMentions = (input.fileMentions ?? []).filter(
      (mention) => isFileMentionShape(mention) && isFileMentionAt(input.text, mention)
    )
    const validMentions =
      candidateMentions.length > 0 &&
      rangesAreDisjoint([...(inlineAttachments ?? []), ...candidateMentions])
        ? candidateMentions
        : []
    const hasInlineRanges = Boolean(inlineAttachments || validMentions.length > 0)
    const cleanText = hasInlineRanges ? input.text : input.text.trim()
    if (!cleanText.trim() && !input.images?.length && !input.textAttachments?.length && !input.issueMentions?.length) {
      throw new Error('Message cannot be empty')
    }

    const userItem: Extract<BotTimelineItem, { kind: 'user' }> = {
      id: randomUUID(),
      kind: 'user',
      text: cleanText,
      ...(input.images?.length ? { images: input.images } : {}),
      ...(input.textAttachments?.length ? { textAttachments: input.textAttachments } : {}),
      ...(validMentions.length ? { fileMentions: validMentions } : {}),
      ...(input.projectMentions?.length ? { projectMentions: input.projectMentions } : {}),
      ...(input.issueMentions?.length ? { issueMentions: input.issueMentions } : {}),
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
      createdAt: Date.now()
    }
    this.latestUserMessageId = userItem.id
    await this.deps.appendTimeline(userItem)
    this.deps.onUserTurnStarted?.()
    const normalizedProjects = input.projectMentions
      ? [...new Set(input.projectMentions.filter(Boolean))]
      : []
    const effectiveProjects =
      normalizedProjects.length > 0
        ? normalizedProjects
        : input.replyTo?.projectCwds
          ? [...new Set(input.replyTo.projectCwds.filter(Boolean))]
          : []
    const promptText = formatUserInputText(cleanText, normalizedProjects, input.issueMentions, input.replyTo)
    // Inline composer attachments already live inside `cleanText`; omit them from prompt attachments so
    // `sendToBotSession` never appends `[Attached text]` a second time after header formatting or burst merges.
    const promptAttachments = inlineAttachments ? undefined : input.textAttachments

    if (this.activeTurn) {
      if ((this.activeTurn.kind === 'user' || this.activeTurn.kind === 'progress') && !this.activeTurn.hasSideEffect) {
        const wasProgress = this.activeTurn.kind === 'progress'
        // Side-effect-free thinking preemption: abort silently and merge/run user input immediately.
        this.activeTurn.preempted = true
        if (wasProgress) {
          this.setVisibleStreaming(true, 'waiting')
        }
        this.pendingPreemptInputs.push({
          text: promptText,
          images: input.images,
          textAttachments: promptAttachments,
          projectMentions: effectiveProjects
        })
        void this.deps.abortCurrent().catch(() => {})
        return userItem
      }
      if (this.activeTurn.kind === 'user' && this.activeTurn.hasSideEffect && !this.activeTurn.promptSettled) {
        const turn = this.activeTurn
        // Side effect already landed: steer seamlessly without duplicating tool calls or bubbles.
        for (const cwd of effectiveProjects) {
          if (!turn.explicitProjects.includes(cwd)) {
            turn.explicitProjects.push(cwd)
          }
        }
        if (turn.pendingSteerCount === 0) {
          turn.repliedBeforePendingSteer = turn.repliedSinceLastInput
        }
        turn.pendingSteerCount++
        turn.repliedSinceLastInput = false
        this.setVisibleStreaming(true, 'waiting')
        const steerPromise = this.deps.sendPrompt({
          text: promptText,
          images: input.images,
          textAttachments: promptAttachments,
          streamingBehavior: 'steer'
        }).catch((error) => {
          if (!(error instanceof BotSteerExpiredError)) {
            console.error('Bot steer prompt failed; queueing follow-up burst:', error)
          }
          if (turn.pendingSteerCount > 0) {
            turn.pendingSteerCount--
            if (turn.pendingSteerCount === 0 && turn.repliedBeforePendingSteer) {
              turn.repliedSinceLastInput = true
            }
          }
          const fallbackInput = {
            text: promptText,
            images: input.images,
            textAttachments: promptAttachments,
            projectMentions: effectiveProjects
          }
          if (this.activeTurn) {
            this.pendingPreemptInputs.push(fallbackInput)
            this.setVisibleStreaming(true, 'waiting')
          } else {
            this.runPromise = this.runUserBurst(
              [fallbackInput.text],
              fallbackInput.images ? [...fallbackInput.images] : [],
              fallbackInput.textAttachments ? [...fallbackInput.textAttachments] : [],
              effectiveProjects
            )
          }
        })
        turn.inFlightSteers.add(steerPromise)
        void steerPromise.finally(() => {
          turn.inFlightSteers.delete(steerPromise)
        })
        return userItem
      }
      // Active notice turn or settling user turn: let the current prompt wrap cleanly, then run the
      // queued user burst immediately after without starting an unowned orphan run.
      this.setVisibleStreaming(true, 'waiting')
      this.pendingPreemptInputs.push({
        text: promptText,
        images: input.images,
        textAttachments: promptAttachments,
        projectMentions: effectiveProjects
      })
      return userItem
    }

    const work = this.runUserBurst(
      [promptText],
      input.images ? [...input.images] : [],
      promptAttachments ? [...promptAttachments] : [],
      effectiveProjects
    )
    this.runPromise = work
    return userItem
  }

  /** Wait until current active turn (and any merged preemption follow-up) finishes (useful in tests). */
  async waitForIdle(): Promise<void> {
    while (this.noticePromise || this.progressPromise || this.runPromise) {
      await (this.noticePromise ?? this.progressPromise ?? this.runPromise)
    }
  }

  async abortActiveTurn(): Promise<void> {
    if (!this.activeTurn) return
    this.activeTurn.preempted = true
    this.pendingPreemptInputs = []
    await this.deps.abortCurrent().catch(() => {})
  }

  private async runUserBurst(
    texts: string[],
    images: BotImageAttachment[],
    textAttachments: BotTextAttachment[],
    explicitProjects: string[] = []
  ): Promise<void> {
    let currentTexts = [...texts]
    let currentImages = [...images]
    let currentAttachments = [...textAttachments]
    let currentExplicitProjects = [...new Set(explicitProjects)]
    let carriedNotices: BotNotice[] = []
    let carriedReactions: BotPendingUserReaction[] = []

    const deferCarriedNotices = async (error?: string) => {
      if (carriedNotices.length === 0) return
      const ids = carriedNotices.map((n) => n.noticeId)
      carriedNotices = []
      await this.deps.settleClaimedNotices?.(ids, { state: 'deferred', error })
    }

    const restoreCarriedReactions = () => {
      if (carriedReactions.length === 0) return
      const merged = [...carriedReactions]
      for (const item of this.pendingUserReactions) {
        if (!merged.some((existing) => existing.messageId === item.messageId && existing.emoji === item.emoji)) {
          merged.push(item)
        }
      }
      this.pendingUserReactions = merged.slice(-8)
      carriedReactions = []
    }

    this.setVisibleStreaming(true)
    try {
      while (true) {
        const newlyClaimed = (await this.deps.claimPendingNotices?.()) ?? []
        if (newlyClaimed.length > 0) {
          const seen = new Set(carriedNotices.map((n) => n.noticeId))
          for (const item of newlyClaimed) {
            if (!seen.has(item.noticeId)) {
              seen.add(item.noticeId)
              carriedNotices.push(item)
            }
          }
        }
        if (this.pendingUserReactions.length > 0) {
          for (const item of this.pendingUserReactions.splice(0)) {
            const idx = carriedReactions.findIndex(
              (existing) => existing.messageId === item.messageId && existing.emoji === item.emoji
            )
            if (idx === -1) carriedReactions.push(item)
            else carriedReactions[idx] = item
          }
        }

        const turn: ActiveTurn = {
          id: ++this.turnSeq,
          kind: 'user',
          userTexts: currentTexts,
          images: currentImages,
          textAttachments: currentAttachments,
          explicitProjects: currentExplicitProjects,
          touchedProjects: [],
          notices: carriedNotices,
          hasSideEffect: false,
          sentMessageCount: 0,
          repliedSinceLastInput: false,
          pendingSteerCount: 0,
          repliedBeforePendingSteer: false,
          promptSettled: false,
          inFlightSteers: new Set(),
          preempted: false
        }
        this.activeTurn = turn
        this.setVisibleStreaming(true, 'waiting')
        const mergedText = currentTexts.filter(Boolean).join('\n\n')
        const promptWithNotices = formatUserTurnWithFocusPrompt(
          mergedText,
          carriedNotices,
          {
            hasExplicitMention: currentExplicitProjects.length > 0,
            priorChatProjects: this.activeChatProjects,
            interjectedProjects: this.interjectedReportProjects
          },
          carriedReactions
        )

        let runError: string | null = null
        try {
          await this.deps.sendPrompt({
            text: promptWithNotices,
            images: currentImages.length ? currentImages : undefined,
            textAttachments: currentAttachments.length ? currentAttachments : undefined
          })
        } catch (error) {
          if (!turn.preempted) {
            runError = error instanceof Error ? error.message : String(error)
          }
        } finally {
          turn.promptSettled = true
        }
        while (turn.inFlightSteers.size > 0) {
          await Promise.allSettled([...turn.inFlightSteers])
        }

        // If user sent follow-ups while thinking with zero side effects, merge and re-run cleanly.
        if (turn.preempted && this.pendingPreemptInputs.length > 0) {
          const drained = this.pendingPreemptInputs.splice(0)
          currentTexts = [...currentTexts, ...drained.map((d) => d.text)]
          for (const d of drained) {
            if (d.images?.length) currentImages.push(...d.images)
            if (d.textAttachments?.length) currentAttachments.push(...d.textAttachments)
            for (const cwd of d.projectMentions ?? []) {
              if (!currentExplicitProjects.includes(cwd)) currentExplicitProjects.push(cwd)
            }
          }
          continue
        }

        if (turn.preempted) {
          await deferCarriedNotices()
          restoreCarriedReactions()
          break
        }

        // Layer 2 safeguard: at most 1 internal reprompt if model finished without sending a visible reply.
        if (!runError && !turn.repliedSinceLastInput) {
          turn.promptSettled = false
          this.setVisibleStreaming(true, 'waiting')
          try {
            await this.deps.sendPrompt({ text: BOT_REPROMPT_NO_MESSAGE })
          } catch (error) {
            runError = error instanceof Error ? error.message : String(error)
          } finally {
            turn.promptSettled = true
          }
          while (turn.inFlightSteers.size > 0) {
            await Promise.allSettled([...turn.inFlightSteers])
          }
        }

        // Check if another user input arrived during reprompt with no side effects.
        if (turn.preempted && this.pendingPreemptInputs.length > 0) {
          const drained = this.pendingPreemptInputs.splice(0)
          for (const input of drained) {
            currentTexts.push(input.text)
            currentImages.push(...(input.images ?? []))
            currentAttachments.push(...(input.textAttachments ?? []))
            for (const cwd of input.projectMentions ?? []) {
              if (!currentExplicitProjects.includes(cwd)) currentExplicitProjects.push(cwd)
            }
          }
          continue
        }

        if (turn.preempted) {
          await deferCarriedNotices()
          restoreCarriedReactions()
          break
        }

        if (carriedNotices.length > 0) {
          if (turn.repliedSinceLastInput) {
            const settled = carriedNotices.splice(0)
            await this.deps.settleClaimedNotices?.(
              settled.map((n) => n.noticeId),
              { state: 'delivered' }
            )
            for (const notice of settled) {
              if (!isSilentNoticeKind(notice.kind)) {
                await this.deps.onDeliveryState?.(notice.taskId, notice.runId, 'delivered', notice.noticeId)
              }
            }
          } else {
            await deferCarriedNotices(runError ?? undefined)
          }
        }

        if (turn.repliedSinceLastInput) {
          carriedReactions = []
          if (turn.explicitProjects.length > 0) {
            this.activeChatProjects = [...turn.explicitProjects]
          } else if (turn.touchedProjects.length > 0) {
            this.activeChatProjects = [...turn.touchedProjects]
          }
          this.interjectedReportProjects = []
        } else {
          restoreCarriedReactions()
        }

        // Layer 3 safeguard: explicit system fallback card — never leak raw internal reasoning.
        if (!turn.preempted && !turn.repliedSinceLastInput) {
          const fallback: Extract<BotTimelineItem, { kind: 'system_fallback' }> = {
            id: randomUUID(),
            kind: 'system_fallback',
            reason: runError ? 'error' : 'no_message',
            text: runError
              ? `Model request failed: ${runError}`
              : 'Bot completed this turn without sending a visible reply.',
            retryable: true,
            createdAt: Date.now()
          }
          await this.deps.appendTimeline(fallback)
        }

        // Drain any follow-up user messages queued after a side-effected turn.
        if (this.pendingPreemptInputs.length > 0) {
          const drained = this.pendingPreemptInputs.splice(0)
          currentTexts = drained.map((d) => d.text)
          currentImages = drained.flatMap((d) => d.images ?? [])
          currentAttachments = drained.flatMap((d) => d.textAttachments ?? [])
          currentExplicitProjects = [...new Set(drained.flatMap((d) => d.projectMentions ?? []))]
          continue
        }
        break
      }
    } finally {
      if (carriedNotices.length > 0) {
        await deferCarriedNotices().catch(() => {})
      }
      if (carriedReactions.length > 0) {
        restoreCarriedReactions()
      }
      this.activeTurn = null
      this.runPromise = null
      this.setVisibleStreaming(false)
      this.deps.onUserIdle()
    }
  }

  /**
   * Deliver a batch of background task notices to the Bot session.
   * Applies the same 3-layer send_message safeguard and emits a lightweight system delivery card
   * (delivery.state = 'fallback') for terminal notices if the model fails or stays silent — never re-running tasks.
   */
  async deliverNotices(notices: BotNotice[]): Promise<{ state: 'delivered' | 'fallback' | 'failed' | 'deferred'; error?: string }> {
    if (notices.length === 0) return { state: 'delivered' }
    if (this.activeTurn) {
      if (this.activeTurn.kind === 'progress' && !this.activeTurn.hasSideEffect && !this.activeTurn.preempted) {
        this.activeTurn.preempted = true
        void this.deps.abortCurrent().catch(() => {})
      }
      return { state: 'deferred' }
    }

    const turn: ActiveTurn = {
      id: ++this.turnSeq,
      kind: 'notice',
      userTexts: [],
      images: [],
      textAttachments: [],
      explicitProjects: [],
      touchedProjects: [],
      notices,
      hasSideEffect: false,
      sentMessageCount: 0,
      repliedSinceLastInput: false,
      pendingSteerCount: 0,
      repliedBeforePendingSteer: false,
      promptSettled: false,
      inFlightSteers: new Set(),
      preempted: false
    }
    this.activeTurn = turn
    this.setVisibleStreaming(true)

    let runError: string | null = null
    const work = (async (): Promise<{ state: 'delivered' | 'fallback' | 'failed' | 'deferred'; error?: string }> => {
      try {
        await this.deps.sendPrompt({ text: formatNoticesPrompt(notices) })

        if (!turn.preempted && turn.sentMessageCount === 0) {
          this.setVisibleStreaming(true)
          try {
            await this.deps.sendPrompt({ text: BOT_REPROMPT_NO_MESSAGE })
          } catch (error) {
            if (!turn.preempted) {
              runError = error instanceof Error ? error.message : String(error)
            }
          }
        }
      } catch (error) {
        if (!turn.preempted) {
          runError = error instanceof Error ? error.message : String(error)
        }
      } finally {
        this.activeTurn = null
        if (this.pendingPreemptInputs.length === 0) {
          this.setVisibleStreaming(false)
        }
      }

      // If user sent messages during notice handling, kick off the queued user burst immediately.
      const recordInterjectedProjects = () => {
        for (const notice of notices) {
          if (notice.projectCwd && !this.interjectedReportProjects.includes(notice.projectCwd)) {
            this.interjectedReportProjects.push(notice.projectCwd)
          }
        }
      }
      if (turn.sentMessageCount > 0) {
        recordInterjectedProjects()
      }

      if (this.pendingPreemptInputs.length > 0) {
        const drained = this.pendingPreemptInputs.splice(0)
        this.runPromise = this.runUserBurst(
          drained.map((d) => d.text),
          drained.flatMap((d) => d.images ?? []),
          drained.flatMap((d) => d.textAttachments ?? []),
          [...new Set(drained.flatMap((d) => d.projectMentions ?? []))]
        )
      }

      if (turn.sentMessageCount > 0) {
        for (const notice of notices) {
          await this.deps.onDeliveryState?.(notice.taskId, notice.runId, 'delivered', notice.noticeId)
        }
        return { state: 'delivered' }
      }

      // Never mistake an explicit stop/reset abort (`turn.preempted`) for model silence — defer back to queue.
      if (turn.preempted) {
        return { state: 'deferred' }
      }

      // Layer 3 final fallback for terminal notices: emit lightweight system delivery card without retrying background task.
      const terminal = notices.filter((n) => TERMINAL_NOTICE_KINDS.has(n.kind))
      if (terminal.length > 0) {
        const summaryLines = terminal.map((n) => {
          const label =
            n.kind === 'task_completed' ? 'Completed'
              : n.kind === 'task_stopped_by_user' ? 'Stopped by user'
                : n.kind === 'task_stopped' ? 'Stopped'
                  : n.kind === 'task_taken_over' ? 'Taken over'
                    : n.kind === 'task_interrupted' ? 'Interrupted'
                      : 'Failed'
          return `[${label}] ${n.summary || n.taskId}`
        })
        const joinedSummary = summaryLines.join('\n\n')
        const fallbackCard: Extract<BotTimelineItem, { kind: 'system_fallback' }> = {
          id: randomUUID(),
          kind: 'system_fallback',
          reason: 'delivery_fallback',
          text: runError
            ? `${joinedSummary}\n\n(Bot reply error: ${runError})`
            : joinedSummary,
          taskIds: [...new Set(terminal.map((n) => n.taskId))],
          createdAt: Date.now()
        }
        await this.deps.appendTimeline(fallbackCard)
        recordInterjectedProjects()
        for (const notice of notices) {
          await this.deps.onDeliveryState?.(notice.taskId, notice.runId, 'fallback', notice.noticeId, runError ?? undefined)
        }
        return { state: 'fallback', error: runError ?? undefined }
      }

      for (const notice of notices) {
        await this.deps.onDeliveryState?.(notice.taskId, notice.runId, runError ? 'failed' : 'delivered', notice.noticeId, runError ?? undefined)
      }
      return runError ? { state: 'failed', error: runError } : { state: 'delivered' }
    })()

    const tracked = work.finally(() => {
      if (this.noticePromise === tracked) this.noticePromise = null
    })
    this.noticePromise = tracked
    return work
  }

  /**
   * Deliver an ephemeral quiet-wait progress check-in while background tasks are still running.
   * Never flashes WaitLine before `send_message`, never reprompts or emits a fallback card on silence/error,
   * and immediately yields if the user sends a message or a real task notice arrives.
   */
  async deliverProgressCheckin(items: BotProgressCheckinItem[]): Promise<BotProgressCheckinOutcome> {
    if (items.length === 0) return 'skipped'
    if (this.activeTurn || this.pendingPreemptInputs.length > 0) {
      return 'deferred'
    }

    const turn: ActiveTurn = {
      id: ++this.turnSeq,
      kind: 'progress',
      userTexts: [],
      images: [],
      textAttachments: [],
      explicitProjects: [],
      touchedProjects: [],
      notices: [],
      progressTargets: items.map((item) => ({ taskId: item.taskId, runId: item.runId })),
      hasSideEffect: false,
      sentMessageCount: 0,
      repliedSinceLastInput: false,
      pendingSteerCount: 0,
      repliedBeforePendingSteer: false,
      promptSettled: false,
      inFlightSteers: new Set(),
      preempted: false
    }
    this.activeTurn = turn

    const work = (async (): Promise<BotProgressCheckinOutcome> => {
      try {
        await this.deps.sendPrompt({ text: formatProgressCheckinPrompt(items) })
      } catch {
        // Ephemeral progress check-ins silently skip on errors without inserting fallback error cards.
      } finally {
        turn.promptSettled = true
        this.activeTurn = null
        this.deps.onProgressTurnEnded?.()
      }

      if (this.pendingPreemptInputs.length > 0) {
        const drained = this.pendingPreemptInputs.splice(0)
        this.runPromise = this.runUserBurst(
          drained.map((d) => d.text),
          drained.flatMap((d) => d.images ?? []),
          drained.flatMap((d) => d.textAttachments ?? []),
          [...new Set(drained.flatMap((d) => d.projectMentions ?? []))]
        )
        return turn.sentMessageCount > 0 ? 'delivered' : 'aborted'
      }

      this.deps.onUserIdle()
      if (turn.sentMessageCount > 0) return 'delivered'
      return turn.preempted ? 'aborted' : 'skipped'
    })()

    const tracked = work.finally(() => {
      if (this.progressPromise === tracked) this.progressPromise = null
    })
    this.progressPromise = tracked
    return work
  }
}
