/**
 * Durable JSONL notice queue feeding background task transitions into the Bot session.
 * Classifies notices into urgent / normal / silent tiers, yields to active conversation & composer
 * typing, coalesces multi-task completions, and allows user turns to piggyback pending notices.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { BotNotice, BotNoticeKind, BotNoticeState, BotStopOrigin, BotTaskReceipt } from '../../shared/bot'
import { writeFileAtomic } from '../atomic-write'

export type BotNoticeUrgency = 'urgent' | 'normal' | 'silent'

export function classifyNoticeUrgency(kind: BotNoticeKind): BotNoticeUrgency {
  if (kind === 'task_failed' || kind === 'task_start_failed') return 'urgent'
  if (
    kind === 'task_blocked_approval' ||
    kind === 'task_taken_over' ||
    kind === 'task_stopped_by_user'
  ) {
    return 'silent'
  }
  return 'normal'
}

export function isSilentNoticeKind(kind: BotNoticeKind): boolean {
  return classifyNoticeUrgency(kind) === 'silent'
}

export interface EnqueueNoticeInput {
  noticeId?: string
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
}

export interface NoticeTimingDecision {
  /** `0` = deliver now; `> 0` = re-evaluate after `delayMs`; `< 0` = hold until nudged by state change. */
  delayMs: number
  /** True when normal completion notices are intentionally held back so active chat/typing is not interrupted. */
  heldForConversation?: boolean
}

export interface NoticeDeliverer {
  isUserBusy(): boolean
  evaluateTiming?(pending: readonly BotNotice[], now: number): NoticeTimingDecision
  onQueuedReportTasksChanged?(taskIds: string[]): void
  deliverBatch(notices: BotNotice[]): Promise<{ state: 'delivered' | 'fallback' | 'failed' | 'deferred'; error?: string }>
}

const MAX_SPEAKABLE_BATCH = 10

export class BotNoticeQueue {
  private notices: BotNotice[] = []
  private loaded = false
  private draining = false
  private persistLock: Promise<unknown> = Promise.resolve()
  private retryTimer?: ReturnType<typeof setTimeout>
  private deliverer?: NoticeDeliverer
  private disposed = false
  private heldTaskIds: string[] = []
  private lastHeldKey = ''

  constructor(
    private readonly filePath: string,
    private readonly retryDelayMs = 150,
    private readonly now: () => number = Date.now
  ) {}

  setDeliverer(deliverer: NoticeDeliverer): void {
    this.deliverer = deliverer
    this.scheduleDrain(0)
  }

  private updateHeldTaskIds(next: string[]): void {
    const key = next.join('\0')
    if (key === this.lastHeldKey) return
    this.lastHeldKey = key
    this.heldTaskIds = next
    this.deliverer?.onQueuedReportTasksChanged?.([...next])
  }

  queuedReportTaskIds(): string[] {
    return [...this.heldTaskIds]
  }

  async load(): Promise<BotNotice[]> {
    if (this.loaded) return structuredClone(this.notices)
    try {
      const raw = await readFile(this.filePath, 'utf8')
      const parsed: BotNotice[] = []
      for (const line of raw.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        const item = JSON.parse(trimmed) as BotNotice
        // Recover in-flight deliveries left behind by a crash back to pending.
        if (item.state === 'delivering') item.state = 'pending'
        parsed.push(item)
      }
      this.notices = parsed
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.notices = []
    }
    this.loaded = true
    return structuredClone(this.notices)
  }

  private async persist(): Promise<void> {
    const snapshot = this.notices.map((n) => JSON.stringify(n)).join('\n')
    const data = snapshot ? `${snapshot}\n` : ''
    const task = this.persistLock.then(async () => {
      await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 })
      await writeFileAtomic(this.filePath, data)
    })
    this.persistLock = task.catch(() => {})
    await task
  }

  async enqueue(input: EnqueueNoticeInput): Promise<BotNotice> {
    await this.load()
    const noticeId = input.noticeId ?? randomUUID()
    const existing = this.notices.find((n) => n.noticeId === noticeId)
    if (existing) return structuredClone(existing)

    const now = this.now()
    // Once a run settles, any earlier pending `task_blocked_approval` breadcrumb for that task is obsolete.
    if (input.kind !== 'task_blocked_approval') {
      for (const prev of this.notices) {
        if (prev.state === 'pending' && prev.taskId === input.taskId && prev.kind === 'task_blocked_approval') {
          prev.state = 'delivered'
          prev.deliveredAt = now
        }
      }
    }

    const notice: BotNotice = {
      noticeId,
      kind: input.kind,
      taskId: input.taskId,
      runId: input.runId,
      sessionId: input.sessionId,
      projectCwd: input.projectCwd,
      branch: input.branch,
      worktreePath: input.worktreePath,
      stopOrigin: input.stopOrigin,
      summary: input.summary,
      receipt: input.receipt,
      approvalRequestId: input.approvalRequestId,
      createdAt: now,
      state: 'pending'
    }
    this.notices.push(notice)
    // Retain at most 500 historical delivered notices to keep file bounded.
    if (this.notices.length > 500) {
      const pending = this.notices.filter((n) => n.state === 'pending' || n.state === 'delivering')
      const settled = this.notices.filter((n) => n.state !== 'pending' && n.state !== 'delivering').slice(-400)
      this.notices = [...settled, ...pending]
    }
    await this.persist()
    if (!isSilentNoticeKind(notice.kind)) {
      this.scheduleDrain(0)
    }
    return structuredClone(notice)
  }

  /**
   * Atomically claims pending notices so an incoming user turn can address the user's message and
   * smoothly mention settled outcomes (plus absorb silent stop/takeover awareness) in a single turn.
   */
  async claimPendingForUserTurn(limit = MAX_SPEAKABLE_BATCH): Promise<BotNotice[]> {
    await this.load()
    const claimed: BotNotice[] = []
    let speakableClaimed = 0
    for (const item of this.notices) {
      if (item.state !== 'pending') continue
      if (isSilentNoticeKind(item.kind)) {
        item.state = 'delivering'
        claimed.push(item)
      } else if (speakableClaimed < limit) {
        item.state = 'delivering'
        speakableClaimed++
        claimed.push(item)
      }
    }
    if (claimed.length === 0) return []
    const remainingSpeakable = this.notices.filter(
      (n) => n.state === 'pending' && !isSilentNoticeKind(n.kind)
    )
    if (remainingSpeakable.length === 0) {
      this.clearTimer()
      this.updateHeldTaskIds([])
    }
    await this.persist()
    return structuredClone(claimed)
  }

  async settleClaimedNotices(
    noticeIds: readonly string[],
    outcome: { state: 'delivered' | 'fallback' | 'failed' | 'deferred'; error?: string }
  ): Promise<void> {
    if (noticeIds.length === 0) return
    await this.load()
    const targetIds = new Set(noticeIds)
    const now = this.now()
    const finalState: BotNoticeState = outcome.state === 'deferred' ? 'pending' : outcome.state
    let mutated = false
    for (const item of this.notices) {
      if (!targetIds.has(item.noticeId)) continue
      item.state = finalState
      item.deliveredAt = finalState === 'delivered' || finalState === 'fallback' ? now : undefined
      item.error = outcome.state === 'deferred' ? undefined : outcome.error
      mutated = true
    }
    if (mutated) {
      await this.persist()
    }
    if (!this.disposed && this.hasPendingSpeakable()) {
      this.scheduleDrain(outcome.state === 'deferred' ? this.retryDelayMs : 0)
    }
  }

  async dismissPendingSilentNotices(filter?: {
    sessionId?: string
    taskId?: string
    kinds?: readonly BotNoticeKind[]
  }): Promise<void> {
    await this.load()
    const now = this.now()
    const allowedKinds = filter?.kinds ? new Set(filter.kinds) : null
    let mutated = false
    for (const item of this.notices) {
      if (item.state !== 'pending' || !isSilentNoticeKind(item.kind)) continue
      if (filter?.sessionId && item.sessionId !== filter.sessionId) continue
      if (filter?.taskId && item.taskId !== filter.taskId) continue
      if (allowedKinds && !allowedKinds.has(item.kind)) continue
      item.state = 'delivered'
      item.deliveredAt = now
      mutated = true
    }
    if (mutated) {
      await this.persist()
    }
  }

  pendingCount(): number {
    return this.notices.filter((n) => n.state === 'pending' || n.state === 'delivering').length
  }

  hasPendingSpeakable(): boolean {
    return this.notices.some(
      (n) => (n.state === 'pending' || n.state === 'delivering') && !isSilentNoticeKind(n.kind)
    )
  }

  list(): BotNotice[] {
    return structuredClone(this.notices)
  }

  notifyUserIdle(): void {
    this.scheduleDrain(0)
  }

  notifyStateChanged(): void {
    this.scheduleDrain(0)
  }

  private clearTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
  }

  private scheduleDrain(delayMs: number): void {
    if (this.disposed || !this.deliverer) return
    this.clearTimer()
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      void this.drain()
    }, Math.max(0, delayMs))
    this.retryTimer.unref?.()
  }

  async drain(): Promise<void> {
    if (this.disposed || this.draining || !this.deliverer) return
    await this.load()
    if (this.disposed || this.draining) return

    const speakable = this.notices.filter((n) => n.state === 'pending' && !isSilentNoticeKind(n.kind))
    if (speakable.length === 0) {
      this.updateHeldTaskIds([])
      return
    }

    const now = this.now()
    const decision = this.deliverer.evaluateTiming?.(speakable, now)
    const normalTaskIds = decision?.heldForConversation
      ? [...new Set(speakable.filter((n) => classifyNoticeUrgency(n.kind) === 'normal').map((n) => n.taskId))]
      : []

    // Always yield to active user conversation turns so notices never hijack live banter.
    if (this.deliverer.isUserBusy()) {
      if (decision?.heldForConversation) {
        this.updateHeldTaskIds(normalTaskIds)
      }
      this.scheduleDrain(this.retryDelayMs)
      return
    }

    if (decision) {
      if (decision.delayMs < 0) {
        this.clearTimer()
        this.updateHeldTaskIds(normalTaskIds)
        return
      }
      if (decision.delayMs > 0) {
        this.updateHeldTaskIds(normalTaskIds)
        this.scheduleDrain(decision.delayMs)
        return
      }
    }

    this.updateHeldTaskIds([])
    this.draining = true
    const batch = speakable.slice(0, MAX_SPEAKABLE_BATCH)
    let deferred = false
    try {
      for (const item of batch) item.state = 'delivering'
      await this.persist()

      const result = await this.deliverer.deliverBatch(structuredClone(batch))
      const deliveredAt = this.now()
      deferred = result.state === 'deferred'
      const finalState: BotNoticeState = result.state === 'deferred' ? 'pending' : result.state
      for (const item of batch) {
        item.state = finalState
        item.deliveredAt = finalState === 'delivered' || finalState === 'fallback' ? deliveredAt : undefined
        item.error = result.error
      }
      await this.persist()
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      for (const item of batch) {
        item.state = 'failed'
        item.error = msg
      }
      await this.persist()
    } finally {
      this.draining = false
      if (!this.disposed && this.hasPendingSpeakable()) {
        this.scheduleDrain(deferred ? this.retryDelayMs : 0)
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.clearTimer()
  }
}
