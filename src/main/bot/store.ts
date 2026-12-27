/**
 * Atomic JSON / JSONL persistence for Pig Bot state, task ledger, timeline, and crash recovery.
 * Parse or I/O errors fail fast and never overwrite damaged files with defaults.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, appendFile, chmod } from 'node:fs/promises'
import { join } from 'node:path'
import { isThinkingLevel } from '../../shared/api'
import { parseWidgetTurnCard } from '../../shared/widgets'
import { isExternalAgentProviderId, type ExternalAgentProviderId } from '../../shared/external-agents'
import {
  BOT_TIMELINE_PAGE_SIZE,
  isBotAvatarId,
  isBotExecutorKind,
  isBotReactionEmoji,
  type BotExternalExecutorDefaults,
  type BotMessageReaction,
  type BotPreferencesPatch,
  type BotState,
  type BotSurface,
  type BotTask,
  type BotTimelineItem,
  type BotTimelinePage
} from '../../shared/bot'
import { writeFileAtomic } from '../atomic-write'

export type DelegateExternalPatch = NonNullable<BotPreferencesPatch['delegateExternal']>

/** Validates a `delegateExternal` map from disk (`allowNull: false`) or IPC/service patch (`allowNull: true`). */
export function parseDelegateExternalPatch(raw: unknown, options: { allowNull: boolean; errorPrefix: string }): DelegateExternalPatch {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(options.errorPrefix)
  const result: DelegateExternalPatch = {}
  for (const [provider, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!isExternalAgentProviderId(provider)) throw new Error(options.errorPrefix)
    if (entry === null) {
      if (!options.allowNull) throw new Error(options.errorPrefix)
      result[provider] = null
      continue
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(options.errorPrefix)
    const rec = entry as Record<string, unknown>
    const clean: { model?: string | null; thoughtLevel?: string | null } = {}
    for (const [key, val] of Object.entries(rec)) {
      if (key !== 'model' && key !== 'thoughtLevel') throw new Error(options.errorPrefix)
      if (val === null) {
        if (!options.allowNull) throw new Error(options.errorPrefix)
        clean[key] = null
      } else if (typeof val === 'string' && val.trim()) {
        clean[key] = val.trim()
      } else {
        throw new Error(options.errorPrefix)
      }
    }
    result[provider] = clean
  }
  return result
}

export function applyDelegateExternalPatch(
  current: BotState['delegateExternal'],
  patch: DelegateExternalPatch
): BotState['delegateExternal'] {
  const next: Partial<Record<ExternalAgentProviderId, BotExternalExecutorDefaults>> = { ...(current ?? {}) }
  for (const [key, entry] of Object.entries(patch)) {
    const provider = key as ExternalAgentProviderId
    if (entry === null) {
      delete next[provider]
      continue
    }
    if (!entry) continue
    const merged: BotExternalExecutorDefaults = { ...(next[provider] ?? {}) }
    if (entry.model === null) delete merged.model
    else if (entry.model !== undefined) merged.model = entry.model
    if (entry.thoughtLevel === null) delete merged.thoughtLevel
    else if (entry.thoughtLevel !== undefined) merged.thoughtLevel = entry.thoughtLevel
    if (merged.model || merged.thoughtLevel) next[provider] = merged
    else delete next[provider]
  }
  return Object.keys(next).length > 0 ? next : undefined
}

interface TasksFile {
  version: 1
  tasks: BotTask[]
}

interface ReactionsFile {
  version: 1
  reactions: Record<string, BotMessageReaction[]>
}

export class BotStore {
  private lock: Promise<unknown> = Promise.resolve()
  private readonly statePath: string
  private readonly tasksPath: string
  private readonly timelinePath: string
  private readonly reactionsPath: string
  private readonly noticesPath: string
  private timelineCache: BotTimelineItem[] | null = null
  private reactionsCache: Record<string, BotMessageReaction[]> | null = null

  constructor(readonly dir: string) {
    this.statePath = join(dir, 'state.json')
    this.tasksPath = join(dir, 'tasks.json')
    this.timelinePath = join(dir, 'timeline.jsonl')
    this.reactionsPath = join(dir, 'reactions.json')
    this.noticesPath = join(dir, 'notices.jsonl')
  }

  get noticesFilePath(): string {
    return this.noticesPath
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.lock.then(fn)
    this.lock = task.catch(() => {})
    return task
  }

  private async ensureDir(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
  }

  async readState(): Promise<BotState | null> {
    try {
      const raw = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<BotState>
      if (!raw || typeof raw !== 'object' || raw.version !== 1 || typeof raw.sessionId !== 'string' || !raw.sessionId) {
        throw new Error('Invalid bot state.json')
      }
      const lastSurface: BotSurface = raw.lastSurface === 'bot' ? 'bot' : 'workspace'
      const archivedSessions = Array.isArray(raw.archivedSessions) ? raw.archivedSessions : []
      if (raw.avatar !== undefined && !isBotAvatarId(raw.avatar)) {
        throw new Error('Invalid bot state.json')
      }
      if (raw.delegateModel !== undefined) {
        const dm = raw.delegateModel as unknown
        if (
          !dm || typeof dm !== 'object' || Array.isArray(dm) ||
          typeof (dm as { provider?: unknown }).provider !== 'string' || !(dm as { provider: string }).provider.trim() ||
          typeof (dm as { id?: unknown }).id !== 'string' || !(dm as { id: string }).id.trim()
        ) {
          throw new Error('Invalid bot state.json')
        }
      }
      if (raw.delegateThinkingLevel !== undefined && !isThinkingLevel(raw.delegateThinkingLevel)) {
        throw new Error('Invalid bot state.json')
      }
      if (raw.delegateExecutor !== undefined && !isBotExecutorKind(raw.delegateExecutor)) {
        throw new Error('Invalid bot state.json')
      }
      const delegateExternal =
        raw.delegateExternal !== undefined
          ? applyDelegateExternalPatch(
              undefined,
              parseDelegateExternalPatch(raw.delegateExternal, { allowNull: false, errorPrefix: 'Invalid bot state.json' })
            )
          : undefined
      return {
        version: 1,
        sessionId: raw.sessionId,
        cwd: typeof raw.cwd === 'string' && raw.cwd ? raw.cwd : this.dir,
        lastSurface,
        ...(raw.avatar !== undefined ? { avatar: raw.avatar } : {}),
        ...(raw.model && typeof raw.model.provider === 'string' && typeof raw.model.id === 'string'
          ? { model: { provider: raw.model.provider, id: raw.model.id } }
          : {}),
        ...(typeof raw.thinkingLevel === 'string' ? { thinkingLevel: raw.thinkingLevel } : {}),
        ...(raw.delegateExecutor !== undefined ? { delegateExecutor: raw.delegateExecutor } : {}),
        ...(raw.delegateModel
          ? { delegateModel: { provider: raw.delegateModel.provider, id: raw.delegateModel.id } }
          : {}),
        ...(raw.delegateThinkingLevel !== undefined ? { delegateThinkingLevel: raw.delegateThinkingLevel } : {}),
        ...(delegateExternal ? { delegateExternal } : {}),
        archivedSessions,
        createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now()
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  async ensureState(initialSessionId?: string): Promise<BotState> {
    return this.serialize(async () => {
      const existing = await this.readState()
      if (existing) return existing
      await this.ensureDir()
      const now = Date.now()
      const state: BotState = {
        version: 1,
        sessionId: initialSessionId || `bot-${randomUUID()}`,
        cwd: this.dir,
        lastSurface: 'workspace',
        archivedSessions: [],
        createdAt: now,
        updatedAt: now
      }
      await writeFileAtomic(this.statePath, `${JSON.stringify(state, null, 2)}\n`)
      return state
    })
  }

  async updateState(mutate: (current: BotState) => BotState): Promise<BotState> {
    return this.serialize(async () => {
      const existing = await this.readState()
      const now = Date.now()
      const base: BotState = existing ?? {
        version: 1,
        sessionId: `bot-${randomUUID()}`,
        cwd: this.dir,
        lastSurface: 'workspace',
        archivedSessions: [],
        createdAt: now,
        updatedAt: now
      }
      const next = { ...mutate(structuredClone(base)), version: 1 as const, updatedAt: Date.now() }
      await this.ensureDir()
      await writeFileAtomic(this.statePath, `${JSON.stringify(next, null, 2)}\n`)
      return next
    })
  }

  async readTasks(): Promise<BotTask[]> {
    try {
      const raw = JSON.parse(await readFile(this.tasksPath, 'utf8')) as Partial<TasksFile>
      if (!raw || typeof raw !== 'object' || raw.version !== 1 || !Array.isArray(raw.tasks)) {
        throw new Error('Invalid bot tasks.json')
      }
      return raw.tasks
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  async updateTasks<T>(mutate: (tasks: BotTask[]) => { tasks: BotTask[]; result: T }): Promise<T> {
    return this.serialize(async () => {
      const current = await this.readTasks()
      const { tasks, result } = mutate(structuredClone(current))
      await this.ensureDir()
      const payload: TasksFile = { version: 1, tasks }
      await writeFileAtomic(this.tasksPath, `${JSON.stringify(payload, null, 2)}\n`)
      return result
    })
  }

  /**
   * Mark any starting/running/stopping runs left behind by a crash as interrupted.
   * Never masquerades crashed runs as completed.
   */
  async recoverInterruptedRuns(): Promise<BotTask[]> {
    const recovered: BotTask[] = []
    await this.serialize(async () => {
      const current = await this.readTasks()
      if (current.length === 0) return
      const tasks = structuredClone(current)
      let dirty = false
      const now = Date.now()
      for (const task of tasks) {
        const wasTaskActive =
          task.status === 'starting' ||
          task.status === 'running' ||
          task.status === 'blocked_approval' ||
          Boolean(task.activeRunId)
        for (const run of task.runs) {
          if (run.status === 'starting' || run.status === 'running' || run.status === 'stopping') {
            // Only active tasks become interrupted on crash recovery; historical stale runs on already
            // terminal tasks (e.g. legacy takeover runs) are finalized silently without clobbering task.status.
            run.status = !wasTaskActive && run.stopOrigin ? 'stopped' : 'interrupted'
            run.endedAt = now
            run.durationMs = Math.max(0, now - run.startedAt)
            dirty = true
          }
        }
        if (wasTaskActive) {
          task.status = 'interrupted'
          task.activeRunId = undefined
          task.updatedAt = now
          task.latestReceipt ??= {
            summary: 'Run was interrupted when Pig exited unexpectedly.',
            changedFiles: [],
            totalAdded: 0,
            totalRemoved: 0,
            errorCode: 'INTERRUPTED',
            collectedAt: now
          }
          recovered.push(structuredClone(task))
          dirty = true
        }
      }
      if (!dirty) return
      await this.ensureDir()
      const payload: TasksFile = { version: 1, tasks }
      await writeFileAtomic(this.tasksPath, `${JSON.stringify(payload, null, 2)}\n`)
    })
    return recovered
  }

  private async readRawTimeline(): Promise<BotTimelineItem[]> {
    if (this.timelineCache !== null) return this.timelineCache
    try {
      const content = await readFile(this.timelinePath, 'utf8')
      const items: BotTimelineItem[] = []
      for (const line of content.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        const parsed = JSON.parse(trimmed) as BotTimelineItem
        if (parsed.kind === 'ui_card') {
          const validCard = parseWidgetTurnCard(parsed.card)
          if (validCard) items.push({ ...parsed, card: validCard })
          continue
        }
        items.push(parsed)
      }
      this.timelineCache = items
      return items
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.timelineCache = []
        return this.timelineCache
      }
      throw error
    }
  }

  private async readReactionsMap(): Promise<Record<string, BotMessageReaction[]>> {
    if (this.reactionsCache !== null) return this.reactionsCache
    try {
      const raw = JSON.parse(await readFile(this.reactionsPath, 'utf8')) as Partial<ReactionsFile>
      if (
        !raw ||
        typeof raw !== 'object' ||
        Array.isArray(raw) ||
        raw.version !== 1 ||
        !raw.reactions ||
        typeof raw.reactions !== 'object' ||
        Array.isArray(raw.reactions)
      ) {
        throw new Error('Invalid bot reactions.json')
      }
      const normalized: Record<string, BotMessageReaction[]> = {}
      for (const [messageId, entries] of Object.entries(raw.reactions)) {
        if (!messageId.trim() || !Array.isArray(entries)) {
          throw new Error('Invalid bot reactions.json')
        }
        const validated: BotMessageReaction[] = []
        for (const entry of entries) {
          if (
            !entry ||
            typeof entry !== 'object' ||
            !isBotReactionEmoji(entry.emoji) ||
            (entry.actor !== 'user' && entry.actor !== 'bot') ||
            typeof entry.createdAt !== 'number' ||
            !Number.isFinite(entry.createdAt)
          ) {
            throw new Error('Invalid bot reactions.json')
          }
          validated.push({ emoji: entry.emoji, actor: entry.actor, createdAt: entry.createdAt })
        }
        if (validated.length > 0) {
          normalized[messageId] = validated
        }
      }
      this.reactionsCache = normalized
      return normalized
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.reactionsCache = {}
        return this.reactionsCache
      }
      throw error
    }
  }

  private attachReactions(
    items: readonly BotTimelineItem[],
    reactionsMap: Record<string, BotMessageReaction[]>
  ): BotTimelineItem[] {
    return items.map((item) => {
      if (item.kind !== 'user' && item.kind !== 'assistant') return item
      const reactions = reactionsMap[item.id]
      if (reactions?.length) {
        return { ...item, reactions: reactions.map((entry) => ({ ...entry })) }
      }
      if ('reactions' in item && item.reactions !== undefined) {
        const clone = { ...item }
        delete clone.reactions
        return clone
      }
      return item
    })
  }

  async readTimeline(): Promise<BotTimelineItem[]> {
    const [raw, reactionsMap] = await Promise.all([this.readRawTimeline(), this.readReactionsMap()])
    return this.attachReactions(raw, reactionsMap)
  }

  async readTimelinePage(options?: { before?: number; limit?: number }): Promise<BotTimelinePage> {
    const all = await this.readTimeline()
    const limit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? BOT_TIMELINE_PAGE_SIZE)))
    const end =
      options?.before === undefined
        ? all.length
        : Math.max(0, Math.min(all.length, Math.floor(options.before)))
    const start = Math.max(0, end - limit)
    return {
      items: all.slice(start, end),
      start,
      total: all.length
    }
  }

  async appendTimelineItem(item: BotTimelineItem): Promise<void> {
    await this.serialize(async () => {
      await this.ensureDir()
      let persisted = item
      if ((persisted.kind === 'user' || persisted.kind === 'assistant') && 'reactions' in persisted) {
        const clone = { ...persisted }
        delete clone.reactions
        persisted = clone
      }
      await appendFile(this.timelinePath, `${JSON.stringify(persisted)}\n`, { encoding: 'utf8', mode: 0o600 })
      await chmod(this.timelinePath, 0o600).catch(() => {})
      if (this.timelineCache !== null) this.timelineCache.push(persisted)
    })
  }

  async mutateMessageReactions(
    messageId: string,
    mutate: (
      current: BotMessageReaction[],
      item: Extract<BotTimelineItem, { kind: 'user' | 'assistant' }>
    ) => BotMessageReaction[]
  ): Promise<{
    item: Extract<BotTimelineItem, { kind: 'user' | 'assistant' }>
    reactions: BotMessageReaction[]
  }> {
    return this.serialize(async () => {
      const [rawTimeline, currentMap] = await Promise.all([
        this.readRawTimeline(),
        this.readReactionsMap()
      ])
      const target = rawTimeline.find((entry) => entry.id === messageId)
      if (!target || (target.kind !== 'user' && target.kind !== 'assistant')) {
        throw new Error(`Bot timeline message not found: ${messageId}`)
      }
      const current = currentMap[messageId] ?? []
      const next = mutate(structuredClone(current), target)
      const nextMap = structuredClone(currentMap)
      if (next.length > 0) {
        nextMap[messageId] = next
      } else {
        delete nextMap[messageId]
      }
      await this.ensureDir()
      const payload: ReactionsFile = { version: 1, reactions: nextMap }
      await writeFileAtomic(this.reactionsPath, `${JSON.stringify(payload, null, 2)}\n`)
      this.reactionsCache = nextMap
      return {
        item: target,
        reactions: structuredClone(next)
      }
    })
  }
}
