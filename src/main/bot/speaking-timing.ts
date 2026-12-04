/**
 * Deterministic speaking-timing coordinator for Pig Bot:
 * - Urgent failures (`task_failed`, `task_start_failed`) speak immediately once active keystrokes settle.
 * - Normal completions (`task_completed`, `task_interrupted`, `task_stopped`) distinguish:
 *   1) Direct-Expectation (no unrelated user turn since task delegation/inspection): coalesces sibling runs
 *      briefly (2.5s while siblings run, 250ms once all settle) and reports right away.
 *   2) Hot-Chat / Composer-Busy (user is typing/holding a draft on BotPage, or actively chatting on another
 *      topic within the 15s quiet-lull window): holds notices quietly until either the user's next turn
 *      piggybacks them or a 15s quiet lull releases them in one consolidated batch.
 */
import type { BotComposerActivity, BotNotice, BotSurface } from '../../shared/bot'
import { classifyNoticeUrgency, type NoticeTimingDecision } from './notice-queue'

export const DEFAULT_TYPING_GRACE_MS = 6_000
export const DEFAULT_QUIET_LULL_MS = 15_000
export const DEFAULT_SIBLING_COALESCE_MS = 2_500
export const DEFAULT_SETTLED_COALESCE_MS = 250

export interface BotSpeakingTimingOptions {
  typingGraceMs?: number
  quietLullMs?: number
  siblingCoalesceMs?: number
  settledCoalesceMs?: number
  hasActiveTasks?: () => boolean
}

export class BotSpeakingTiming {
  private readonly typingGraceMs: number
  private readonly quietLullMs: number
  private readonly siblingCoalesceMs: number
  private readonly settledCoalesceMs: number
  private readonly hasActiveTasks: () => boolean

  private surface: BotSurface = 'workspace'
  private composerHasDraft = false
  private composerTyping = false
  private lastTypingAt = 0
  private userTurnSeq = 0
  private lastTaskTopicTurnSeq = 0
  private lastConversationActivityAt = 0

  constructor(options: BotSpeakingTimingOptions = {}) {
    this.typingGraceMs = options.typingGraceMs ?? DEFAULT_TYPING_GRACE_MS
    this.quietLullMs = options.quietLullMs ?? DEFAULT_QUIET_LULL_MS
    this.siblingCoalesceMs = options.siblingCoalesceMs ?? DEFAULT_SIBLING_COALESCE_MS
    this.settledCoalesceMs = options.settledCoalesceMs ?? DEFAULT_SETTLED_COALESCE_MS
    this.hasActiveTasks = options.hasActiveTasks ?? (() => false)
  }

  setSurface(surface: BotSurface): void {
    this.surface = surface
    if (surface !== 'bot') {
      this.composerTyping = false
    }
  }

  setComposerActivity(activity: BotComposerActivity, now = Date.now()): void {
    this.composerHasDraft = activity.hasDraft
    this.composerTyping = activity.typing
    if (activity.typing) {
      this.lastTypingAt = now
    }
  }

  onUserTurnStarted(now = Date.now()): void {
    this.composerHasDraft = false
    this.composerTyping = false
    this.lastTypingAt = 0
    this.userTurnSeq += 1
    this.lastConversationActivityAt = now
  }

  onTaskTopicTouched(now = Date.now()): void {
    this.lastTaskTopicTurnSeq = this.userTurnSeq
    this.lastConversationActivityAt = now
  }

  onAssistantReply(now = Date.now()): void {
    this.lastConversationActivityAt = now
  }

  reset(): void {
    this.composerHasDraft = false
    this.composerTyping = false
    this.lastTypingAt = 0
    this.userTurnSeq = 0
    this.lastTaskTopicTurnSeq = 0
    this.lastConversationActivityAt = 0
  }

  evaluate(pendingSpeakable: readonly BotNotice[], now: number): NoticeTimingDecision {
    if (pendingSpeakable.length === 0) {
      return { delayMs: -1, heldForConversation: false }
    }

    const typingRemaining =
      this.surface === 'bot' && this.composerTyping
        ? Math.max(0, this.lastTypingAt + this.typingGraceMs - now)
        : 0

    const hasUrgent = pendingSpeakable.some((n) => classifyNoticeUrgency(n.kind) === 'urgent')
    if (hasUrgent) {
      if (typingRemaining > 0) {
        return { delayMs: typingRemaining, heldForConversation: false }
      }
      return { delayMs: 0, heldForConversation: false }
    }

    if (typingRemaining > 0) {
      return { delayMs: typingRemaining, heldForConversation: true }
    }

    if (this.surface === 'bot' && this.composerHasDraft) {
      return { delayMs: -1, heldForConversation: true }
    }

    if (this.userTurnSeq > this.lastTaskTopicTurnSeq && this.lastConversationActivityAt > 0) {
      const lullRemaining = this.lastConversationActivityAt + this.quietLullMs - now
      if (lullRemaining > 0) {
        return { delayMs: lullRemaining, heldForConversation: true }
      }
    }

    let earliestAt = Infinity
    let newestAt = 0
    for (const item of pendingSpeakable) {
      if (item.createdAt < earliestAt) earliestAt = item.createdAt
      if (item.createdAt > newestAt) newestAt = item.createdAt
    }

    if (this.hasActiveTasks()) {
      const waitSibling = earliestAt + this.siblingCoalesceMs - now
      if (waitSibling > 0) {
        return { delayMs: waitSibling, heldForConversation: false }
      }
      return { delayMs: 0, heldForConversation: false }
    }

    const waitMicro = newestAt + this.settledCoalesceMs - now
    if (waitMicro > 0) {
      return { delayMs: waitMicro, heldForConversation: false }
    }
    return { delayMs: 0, heldForConversation: false }
  }
}
