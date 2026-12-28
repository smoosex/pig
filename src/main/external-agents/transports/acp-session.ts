/**
 * Standard Agent Client Protocol (ACP, JSON-RPC 2.0 over stdio) session transport & provider factory.
 * Multiplexes sessions over the shared resident `AcpDaemonPool`, supports fast `session/resume`
 * when a local snapshot matches remote `updatedAt` (or on in-memory daemon carry-over), reduces
 * `session/load` streams in main process, and serves bounded tail windows + on-demand older pages.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  ExternalAgentAccountQuota,
  ExternalAgentArtifact,
  ExternalAgentCapabilities,
  ExternalAgentCommand,
  ExternalAgentCommandCategory,
  ExternalAgentConfigCategory,
  ExternalAgentConfigChoice,
  ExternalAgentConfigOption,
  ExternalAgentEvent,
  ExternalAgentPermissionOption,
  ExternalAgentPermissionRequest,
  ExternalAgentPlanEntry,
  ExternalAgentPromptImage,
  ExternalAgentPromptPayload,
  ExternalAgentProviderId,
  ExternalAgentSessionSnapshot,
  ExternalAgentSessionSummary,
  ExternalAgentTokenTotals,
  ExternalAgentToolCall,
  ExternalAgentToolContent,
  ExternalAgentToolKind,
  ExternalAgentToolLocation,
  ExternalAgentToolStatus,
  ExternalAgentTurn,
  ExternalAgentTurnPage,
  ExternalAgentUsage
} from '../../../shared/external-agents'
import {
  buildTurnsFromReplayEvents,
  coalesceExternalStreamEvent,
  extractExternalArtifacts,
  formatPromptDisplayText,
  reconcileReplayedTurns,
  reduceTurnEvent,
  summarizeExternalTurns
} from '../../../shared/external-agents-reducer'
import { externalAgentTerminalEnv, locateCliBinary, resolveCliBinary, withExternalToolEnv } from '../binary'
import type { ExternalToolSlot } from '../tool-bridge'
import type {
  ExternalAgentCarryOverHistory,
  ExternalAgentGuiCallbacks,
  ExternalAgentGuiHandle,
  ExternalAgentProvider
} from '../types'
import { asRecord, asString, sharedAcpDaemonPool, type AcpDaemon, type AcpDaemonPool, type AcpSessionReceiver } from './acp-daemon'
import { JsonRpcRemoteError } from './jsonrpc-stdio'

const INIT_TIMEOUT_MS = 15_000
const SESSION_TIMEOUT_MS = 25_000
const DEFAULT_FIRST_RESPONSE_TIMEOUT_MS = 90_000
const DEFAULT_STALL_CANCEL_GRACE_MS = 5_000
const MAX_INPUT_PREVIEW_CHARS = 2_000
export const MAX_TOOL_TEXT_CHARS = 64 * 1024
export const MAX_TOOL_DIFF_CHARS = 128 * 1024
const MAX_TOOL_CONTENT_ITEMS = 16
const MAX_TOOL_TOTAL_CHARS = 256 * 1024
const STREAM_COALESCE_MS = 16
export const INITIAL_TAIL_TURNS = 20

const TOOL_KINDS = new Set<ExternalAgentToolKind>([
  'read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'other'
])

const TOOL_STATUSES = new Set<ExternalAgentToolStatus>(['pending', 'in_progress', 'completed', 'failed'])

function normalizeConfigCategory(value: unknown, id: string): ExternalAgentConfigCategory {
  if (value === 'model' || value === 'thought_level' || value === 'mode') return value
  if (id === 'model') return 'model'
  if (id === 'thought_level' || id === 'reasoning_effort' || id === 'effort') return 'thought_level'
  if (id === 'mode') return 'mode'
  return 'other'
}

function toChoice(entry: unknown, valueKey = 'value'): ExternalAgentConfigChoice | null {
  const rec = asRecord(entry)
  const value = asString(rec?.[valueKey])
  if (!rec || !value) return null
  return {
    value,
    name: asString(rec.name) || value,
    ...(typeof rec.description === 'string' ? { description: rec.description } : {})
  }
}

export function normalizeAcpConfigOptions(raw: unknown): ExternalAgentConfigOption[] {
  const record = asRecord(raw)
  const list = Array.isArray(raw) ? raw : Array.isArray(record?.configOptions) ? record.configOptions : null

  if (list && list.length > 0) {
    return list.flatMap((item): ExternalAgentConfigOption[] => {
      const opt = asRecord(item)
      const id = asString(opt?.id)
      if (!opt || !id) return []
      const rawOptions = Array.isArray(opt.options) ? opt.options : []
      // ACP select options may be flat choices or grouped (`{ group, name, options }`).
      const options = rawOptions.flatMap((entry) => {
        const rec = asRecord(entry)
        const group = Array.isArray(rec?.options) ? rec.options : [entry]
        return group.map((choice) => toChoice(choice)).filter((c): c is ExternalAgentConfigChoice => c !== null)
      })
      return [{
        id,
        name: asString(opt.name) || id,
        category: normalizeConfigCategory(opt.category, id),
        currentValue: asString(opt.currentValue),
        options
      }]
    })
  }

  // Fallback for ACP servers exposing only legacy `models` / `modes` fields.
  if (!record) return []
  const result: ExternalAgentConfigOption[] = []
  const models = asRecord(record.models)
  if (models && Array.isArray(models.availableModels) && models.availableModels.length > 0) {
    result.push({
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: asString(models.currentModelId),
      options: models.availableModels
        .map((m) => toChoice(m, 'modelId'))
        .filter((c): c is ExternalAgentConfigChoice => c !== null)
    })
  }
  const modes = asRecord(record.modes)
  if (modes && Array.isArray(modes.availableModes) && modes.availableModes.length > 0) {
    result.push({
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      currentValue: asString(modes.currentModeId),
      options: modes.availableModes
        .map((m) => toChoice(m, 'id'))
        .filter((c): c is ExternalAgentConfigChoice => c !== null)
    })
  }
  return result
}

function extractRawInputLocation(raw: unknown): ExternalAgentToolLocation[] | undefined {
  const rec = asRecord(raw)
  if (!rec) return undefined
  for (const key of ['Path', 'path', 'TargetFile', 'file_path', 'filePath']) {
    const value = rec[key]
    if (typeof value === 'string' && value.trim()) return [{ path: value.trim() }]
  }
  return undefined
}

function normalizeLocations(raw: unknown, rawInput?: unknown): ExternalAgentToolLocation[] | undefined {
  if (Array.isArray(raw)) {
    const out = raw.flatMap((item): ExternalAgentToolLocation[] => {
      const rec = asRecord(item)
      if (!rec || typeof rec.path !== 'string' || !rec.path) return []
      return [{ path: rec.path, ...(typeof rec.line === 'number' && Number.isFinite(rec.line) ? { line: rec.line } : {}) }]
    })
    if (out.length > 0) return out
  }
  return extractRawInputLocation(rawInput)
}

function capToolText(text: string, limit: number, keepTail: boolean): string {
  if (limit <= 0) return ''
  if (text.length <= limit) return text
  const omitted = text.length - limit
  return keepTail
    ? `… (truncated ${omitted} chars)\n${text.slice(-limit)}`
    : `${text.slice(0, limit)}\n… (truncated ${omitted} chars)`
}

export function normalizeToolContent(
  raw: unknown,
  rawOutput?: unknown,
  kind: ExternalAgentToolKind = 'other'
): ExternalAgentToolContent[] {
  const out: ExternalAgentToolContent[] = []
  const keepTail = kind === 'execute'
  let remainingChars = MAX_TOOL_TOTAL_CHARS

  const pushText = (text: string) => {
    if (!text || out.length >= MAX_TOOL_CONTENT_ITEMS || remainingChars <= 0) return
    const budget = Math.min(MAX_TOOL_TEXT_CHARS, remainingChars)
    const bounded = capToolText(text, budget, keepTail)
    remainingChars -= bounded.length
    out.push({ type: 'text', text: bounded })
  }

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (out.length >= MAX_TOOL_CONTENT_ITEMS || remainingChars <= 0) break
      const rec = asRecord(item)
      if (!rec) continue
      if (rec.type === 'diff' && typeof rec.path === 'string' && typeof rec.newText === 'string') {
        const hasOld = typeof rec.oldText === 'string'
        const sideBudget = Math.min(
          MAX_TOOL_DIFF_CHARS,
          hasOld ? Math.floor(remainingChars / 2) : remainingChars
        )
        if (sideBudget <= 0) break
        const oldText = hasOld ? capToolText(rec.oldText as string, sideBudget, false) : undefined
        const newText = capToolText(rec.newText, sideBudget, false)
        remainingChars -= (oldText?.length ?? 0) + newText.length
        out.push({
          type: 'diff',
          path: rec.path,
          ...(oldText !== undefined ? { oldText } : {}),
          newText
        })
      } else if (rec.type === 'content') {
        const inner = asRecord(rec.content)
        if (inner?.type === 'text' && typeof inner.text === 'string' && inner.text) {
          pushText(inner.text)
        }
      } else if (rec.type === 'text' && typeof rec.text === 'string' && rec.text) {
        pushText(rec.text)
      }
    }
  }
  if (out.length === 0 && rawOutput !== undefined && rawOutput !== null) {
    const output = typeof rawOutput === 'string' ? rawOutput : asString(asRecord(rawOutput)?.output)
    if (output.trim()) pushText(output)
  }
  return out
}

function formatInputPreview(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'string') return raw.slice(0, MAX_INPUT_PREVIEW_CHARS)
  try {
    const text = JSON.stringify(raw, null, 2)
    if (!text || text === '{}') return undefined
    return text.length > MAX_INPUT_PREVIEW_CHARS ? `${text.slice(0, MAX_INPUT_PREVIEW_CHARS)}…` : text
  } catch {
    return undefined
  }
}

export function isAcpAuthError(error: unknown): boolean {
  if (error instanceof JsonRpcRemoteError && error.code === -32000) return true
  const msg = error instanceof Error ? error.message : String(error)
  return /auth(?:entication)?\s+(?:required|error|failed)|not\s+(?:authenticated|logged\s+in)|please\s+(?:log\s*in|run\s+\/login)|login\s+required|invalid\s+api\s+key|unauthenticated|unauthorized|codex\s+login|claude\s+auth\s+login/i.test(msg)
}

export function sliceTailTurnPage(
  historyTurns: ExternalAgentTurn[],
  totalTurns: number,
  fullHistoryLoaded: boolean,
  fromResume = false
): ExternalAgentTurnPage {
  const tailCount = fromResume ? historyTurns.length : Math.min(INITIAL_TAIL_TURNS, historyTurns.length)
  const turns = tailCount > 0 ? historyTurns.slice(historyTurns.length - tailCount) : []
  const startIndex = totalTurns - turns.length
  return {
    turns,
    startIndex,
    totalTurns,
    hasMore: startIndex > 0,
    ...(fullHistoryLoaded ? { summary: summarizeExternalTurns(historyTurns) } : {}),
    ...(fromResume ? { fromResume: true } : {})
  }
}

function extractPromptChunk(content: unknown): { text: string; images?: ExternalAgentPromptImage[] } {
  const blocks = Array.isArray(content) ? content : content ? [content] : []
  const texts: string[] = []
  const images: ExternalAgentPromptImage[] = []
  for (const item of blocks) {
    const rec = asRecord(item)
    if (!rec) continue
    if (rec.type === 'text' && typeof rec.text === 'string') texts.push(rec.text)
    else if (rec.type === 'image' && typeof rec.data === 'string' && typeof rec.mimeType === 'string') {
      images.push({ data: rec.data, mimeType: rec.mimeType })
    } else if (rec.type === 'resource_link' && typeof rec.uri === 'string') {
      texts.push(asString(rec.name) || rec.uri)
    }
  }
  return { text: texts.join(''), ...(images.length > 0 ? { images } : {}) }
}

function normalizeCommandCategory(raw: unknown, name: string): ExternalAgentCommandCategory | undefined {
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase()
    if (v === 'skill' || v === 'skills') return 'skill'
    if (v === 'prompt' || v === 'prompts' || v === 'template' || v === 'workflow') return 'prompt'
    if (v === 'command' || v === 'commands' || v === 'builtin' || v === 'slash' || v === 'extension') return 'command'
  }
  if (/^skills?:/i.test(name)) return 'skill'
  return undefined
}

/** Reads open-standard workspace/user skill directories (`.agents/skills`, `.claude/skills`) without touching provider internals. */
export function discoverStandardSkillNames(cwd: string, homeDir = homedir()): Set<string> {
  const dirs = [
    ...(cwd ? [join(cwd, '.agents', 'skills'), join(cwd, '.claude', 'skills')] : []),
    ...(homeDir ? [join(homeDir, '.agents', 'skills'), join(homeDir, '.claude', 'skills')] : [])
  ]
  const names = new Set<string>()
  for (const dir of dirs) {
    if (!existsSync(dir)) continue
    let entries: string[]
    try { entries = readdirSync(dir) } catch { continue }
    for (const entry of entries) {
      const full = join(dir, entry)
      try { if (!statSync(full).isDirectory()) continue } catch { continue }
      const skillMd = join(full, 'SKILL.md')
      if (!existsSync(skillMd)) continue
      names.add(entry)
      try {
        const head = readFileSync(skillMd, 'utf8').slice(0, 512)
        const match = head.match(/^---\r?\n[\s\S]*?^name:\s*["']?([^\r\n"']+)["']?\s*$/m)
        if (match?.[1]) names.add(match[1].trim())
      } catch { /* ignore unreadable frontmatter */ }
    }
  }
  return names
}

export type AcpCommandClassifier = (
  commands: ExternalAgentCommand[],
  context: { cwd: string }
) => ExternalAgentCommand[]

export function normalizeAcpCommands(
  raw: unknown,
  classify?: AcpCommandClassifier,
  cwd = ''
): ExternalAgentCommand[] {
  if (!Array.isArray(raw)) return []
  const parsed: ExternalAgentCommand[] = []
  for (const item of raw) {
    const rec = asRecord(item)
    const name = asString(rec?.name)
    if (!rec || !name) continue
    const hint = asString(asRecord(rec.input)?.hint)
    const meta = asRecord(rec._meta)
    const category = normalizeCommandCategory(
      rec.category ?? rec.source ?? rec.kind ?? rec.type ?? meta?.category ?? meta?.source ?? meta?.kind ?? meta?.type,
      name
    )
    const origin = rec.origin === 'provider' || rec.origin === 'shared' ? rec.origin : undefined
    parsed.push({
      name,
      description: asString(rec.description),
      ...(hint ? { inputHint: hint } : {}),
      ...(category ? { category } : {}),
      ...(origin ? { origin } : {})
    })
  }
  const classified = classify ? classify(parsed, { cwd }) : parsed
  // Deduplicate within the same category so a command and a same-named skill can coexist cleanly.
  const seen = new Set<string>()
  return classified.filter((cmd) => {
    const key = `${cmd.category ?? 'command'}:${cmd.name}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function asNonNegNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

export function extractAcpTurnUsage(raw: unknown): ExternalAgentTokenTotals | null {
  const root = asRecord(raw)
  const metaAg = asRecord(asRecord(root?._meta)?.antigravity)
  const rec = asRecord(root?.usage) ?? asRecord(metaAg?.turnUsage)
  if (!rec) return null
  const input = asNonNegNumber(rec.inputTokens ?? rec.input_tokens)
  const cacheRead = asNonNegNumber(rec.cachedReadTokens ?? rec.cache_read_tokens ?? rec.cacheReadTokens)
  const cacheWrite = asNonNegNumber(rec.cachedWriteTokens ?? rec.cache_write_tokens ?? rec.cacheWriteTokens)
  const output = asNonNegNumber(rec.outputTokens ?? rec.output_tokens)
  const thought = asNonNegNumber(rec.thoughtTokens ?? rec.thinking_tokens ?? rec.thought_tokens)
  const rawTotal = asNonNegNumber(rec.totalTokens ?? rec.total_tokens)
  const total = rawTotal > 0 ? rawTotal : input + cacheRead + cacheWrite + output
  if (total === 0 && input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) return null
  return { input, cacheRead, cacheWrite, output, ...(thought > 0 ? { thought } : {}), total }
}

function addTokenTotals(
  prev: ExternalAgentTokenTotals | undefined,
  delta: ExternalAgentTokenTotals
): ExternalAgentTokenTotals {
  const thought = (prev?.thought ?? 0) + (delta.thought ?? 0)
  return {
    input: (prev?.input ?? 0) + delta.input,
    cacheRead: (prev?.cacheRead ?? 0) + delta.cacheRead,
    cacheWrite: (prev?.cacheWrite ?? 0) + delta.cacheWrite,
    output: (prev?.output ?? 0) + delta.output,
    ...(thought > 0 ? { thought } : {}),
    total: (prev?.total ?? 0) + delta.total
  }
}

function extractAcpTier(raw: unknown): string | undefined {
  const tier = asRecord(asRecord(asRecord(asRecord(raw)?._meta)?.antigravity)?.tier)
  const name = asString(tier?.name).trim()
  return name || undefined
}

export interface CreateAcpGuiSessionParams {
  provider?: ExternalAgentProviderId
  tabId: string
  binaryPath: string
  args: string[]
  cwd: string
  externalSessionId?: string
  forkFrom?: { sessionId: string; messageId?: string }
  appVersion: string
  cachedSnapshot?: ExternalAgentSessionSnapshot | null
  carryOverHistory?: ExternalAgentCarryOverHistory
  allowResume?: boolean
  beforeSessionLoad?: () => Promise<void>
  toolSlotFactory?: () => Promise<ExternalToolSlot | null>
  prepareToolSlot?: (slot: ExternalToolSlot) => { systemPromptAppend?: string }
  firstResponseTimeoutMs?: number
  stallCancelGraceMs?: number
  classifyCommands?: AcpCommandClassifier
  transformConfigOptions?: (options: ExternalAgentConfigOption[]) => ExternalAgentConfigOption[]
  callbacks: ExternalAgentGuiCallbacks
  pool?: AcpDaemonPool
}

export async function createAcpGuiSession(params: CreateAcpGuiSessionParams): Promise<ExternalAgentGuiHandle> {
  const { tabId, binaryPath, args, cwd, appVersion, callbacks } = params
  const provider: ExternalAgentProviderId = params.provider ?? 'agy'
  const pool = params.pool ?? sharedAcpDaemonPool
  let daemon: AcpDaemon
  let dedicatedSlot: ExternalToolSlot | null = null
  let isDedicated = false
  let preparedPromptAppend: string | undefined

  if (params.toolSlotFactory) {
    const claimed = await pool.claimDedicated(binaryPath, args, appVersion, params.toolSlotFactory)
    if (claimed) {
      daemon = claimed.daemon
      dedicatedSlot = claimed.slot
      isDedicated = true
      preparedPromptAppend = params.prepareToolSlot?.(dedicatedSlot)?.systemPromptAppend
    } else {
      daemon = pool.acquire(binaryPath, args, appVersion)
    }
  } else {
    daemon = pool.acquire(binaryPath, args, appVersion)
  }

  const toolCalls = new Map<string, ExternalAgentToolCall>()
  const pendingPermissions = new Map<string, (optionId: string | null) => void>()

  let sessionId = params.externalSessionId ?? ''
  let title = ''
  let configOptions: ExternalAgentConfigOption[] = []
  let commands: ExternalAgentCommand[] = []
  let usage: ExternalAgentUsage | null = params.carryOverHistory?.usage ?? params.cachedSnapshot?.usage ?? null
  let artifacts: ExternalAgentArtifact[] = params.carryOverHistory?.artifacts ?? params.cachedSnapshot?.artifacts ?? []
  let tier: string | undefined = usage?.tier
  let supportsConfigOptions = false
  let closing = false
  let promptInFlight = false
  let userCancelRequested = false
  let onPromptActivity: (() => void) | null = null
  let cancelPromptWatchdog: (() => void) | null = null
  let remoteUpdatedAt: string | undefined
  const firstResponseTimeoutMs = params.firstResponseTimeoutMs ?? DEFAULT_FIRST_RESPONSE_TIMEOUT_MS
  const stallCancelGraceMs = params.stallCancelGraceMs ?? DEFAULT_STALL_CANCEL_GRACE_MS

  let historyTurns: ExternalAgentTurn[] = []
  let baseStartIndex = 0
  let fullHistoryLoaded = true
  let pendingSummary = false
  let initialTurnPage: ExternalAgentTurnPage | undefined
  let replayQueue: ExternalAgentEvent[] | null = null
  let fullLoadPromise: Promise<void> | null = null

  const transformOptions = (options: ExternalAgentConfigOption[]) =>
    params.transformConfigOptions ? params.transformConfigOptions(options) : options

  const sameArtifacts = (a: readonly ExternalAgentArtifact[], b: readonly ExternalAgentArtifact[]): boolean =>
    a.length === b.length && a.every((x, i) => x.path === b[i].path && x.source === b[i].source && x.turnIndex === b[i].turnIndex)

  const syncArtifactsForTurns = (
    notify: boolean,
    turns: readonly ExternalAgentTurn[],
    startIndex: number
  ): void => {
    if (turns.length === 0) return
    const next = extractExternalArtifacts(turns, cwd, startIndex, artifacts)
    if (sameArtifacts(artifacts, next)) return
    artifacts = next
    if (notify) callbacks.onEvent({ tabId, kind: 'artifacts', artifacts })
  }

  const syncArtifacts = (notify: boolean, onlyLastTurn = false): void => {
    if (onlyLastTurn && historyTurns.length > 0) {
      syncArtifactsForTurns(notify, [historyTurns[historyTurns.length - 1]], baseStartIndex + historyTurns.length - 1)
      return
    }
    syncArtifactsForTurns(notify, historyTurns, baseStartIndex)
  }

  // Leading + 16ms trailing coalescer for live streaming deltas and repeated tool_call_update
  // snapshots so high-frequency bursts never flood Electron IPC or starve the renderer.
  let streamQueue: ExternalAgentEvent[] = []
  let streamCooldownTimer: NodeJS.Timeout | null = null

  const clearStreamCooldown = (): void => {
    if (streamCooldownTimer !== null) {
      clearTimeout(streamCooldownTimer)
      streamCooldownTimer = null
    }
  }

  const applyAndDeliver = (event: ExternalAgentEvent): void => {
    const updatedTurns = reduceTurnEvent(historyTurns, event, promptInFlight)
    if (updatedTurns) {
      historyTurns = updatedTurns
      if (event.kind === 'tool-call' && historyTurns.length > 0) {
        const turnIndex = baseStartIndex + historyTurns.length - 1
        syncArtifactsForTurns(
          true,
          [{ id: historyTurns[historyTurns.length - 1].id, userText: '', blocks: [{ kind: 'tool', toolCall: event.toolCall }], streaming: true }],
          turnIndex
        )
      } else if (event.kind === 'turn-complete') {
        syncArtifacts(true, true)
      }
    }
    callbacks.onEvent(event)
  }

  const flushStreamQueue = (): void => {
    clearStreamCooldown()
    if (streamQueue.length === 0) return
    const queued = streamQueue
    streamQueue = []
    for (const item of queued) applyAndDeliver(item)
  }

  const startStreamCooldown = (): void => {
    clearStreamCooldown()
    streamCooldownTimer = setTimeout(() => {
      streamCooldownTimer = null
      if (closing || streamQueue.length === 0) return
      const queued = streamQueue
      streamQueue = []
      for (const item of queued) applyAndDeliver(item)
      if (!closing) startStreamCooldown()
    }, STREAM_COALESCE_MS)
    streamCooldownTimer.unref?.()
  }

  const emitEvent = (event: ExternalAgentEvent) => {
    if (replayQueue) {
      replayQueue.push(event)
      return
    }
    if (closing) return
    const isCoalesceable =
      event.kind === 'thought-chunk' || event.kind === 'text-chunk' || event.kind === 'tool-call'
    if (streamCooldownTimer !== null) {
      if (isCoalesceable && coalesceExternalStreamEvent(streamQueue, event)) return
      flushStreamQueue()
      applyAndDeliver(event)
      return
    }
    applyAndDeliver(event)
    if (isCoalesceable) startStreamCooldown()
  }

  const emitUpdate = (rawParams: unknown) => {
    const update = asRecord(asRecord(rawParams)?.update)
    if (!update) return
    onPromptActivity?.()
    switch (asString(update.sessionUpdate)) {
      case 'user_message_chunk': {
        const chunk = extractPromptChunk(update.content)
        if (chunk.text || chunk.images?.length) {
          emitEvent({ tabId, kind: 'user-chunk', text: chunk.text, ...(chunk.images ? { images: chunk.images } : {}) })
        }
        break
      }
      case 'agent_thought_chunk': {
        const chunk = extractPromptChunk(update.content)
        if (chunk.text) {
          const messageId = typeof update.messageId === 'string' ? update.messageId : undefined
          emitEvent({ tabId, kind: 'thought-chunk', text: chunk.text, ...(messageId ? { messageId } : {}) })
        }
        break
      }
      case 'agent_message_chunk': {
        const chunk = extractPromptChunk(update.content)
        if (chunk.text) {
          const messageId = typeof update.messageId === 'string' ? update.messageId : undefined
          emitEvent({ tabId, kind: 'text-chunk', text: chunk.text, ...(messageId ? { messageId } : {}) })
        }
        break
      }
      case 'tool_call':
      case 'tool_call_update': {
        const toolCallId = asString(update.toolCallId)
        if (!toolCallId) break
        const prev = toolCalls.get(toolCallId)
        const kind = typeof update.kind === 'string' && TOOL_KINDS.has(update.kind as ExternalAgentToolKind)
          ? (update.kind as ExternalAgentToolKind)
          : (prev?.kind ?? 'other')
        const nextContent = normalizeToolContent(update.content, update.rawOutput, kind)
        const nextLocations = normalizeLocations(update.locations, update.rawInput ?? update.args)
        const nextInput = formatInputPreview(update.rawInput ?? update.args)
        const status = typeof update.status === 'string' && TOOL_STATUSES.has(update.status as ExternalAgentToolStatus)
          ? (update.status as ExternalAgentToolStatus)
          : (prev?.status ?? 'pending')
        const merged: ExternalAgentToolCall = {
          id: toolCallId,
          name: asString(update.name) || prev?.name || 'tool',
          title: asString(update.title) || prev?.title || asString(update.name) || 'Tool call',
          kind,
          status,
          ...(nextLocations ? { locations: nextLocations } : prev?.locations ? { locations: prev.locations } : {}),
          ...(nextInput ? { inputText: nextInput } : prev?.inputText ? { inputText: prev.inputText } : {}),
          content: nextContent.length > 0 ? nextContent : (prev?.content ?? [])
        }
        toolCalls.set(toolCallId, merged)
        emitEvent({ tabId, kind: 'tool-call', toolCall: merged })
        break
      }
      case 'plan': {
        if (!Array.isArray(update.entries)) break
        const entries: ExternalAgentPlanEntry[] = update.entries.flatMap((item) => {
          const rec = asRecord(item)
          if (!rec || typeof rec.content !== 'string') return []
          const status = rec.status === 'in_progress' || rec.status === 'completed' ? rec.status : 'pending'
          const priority = rec.priority === 'high' || rec.priority === 'medium' || rec.priority === 'low' ? rec.priority : undefined
          return [{ content: rec.content, status, ...(priority ? { priority } : {}) }]
        })
        emitEvent({ tabId, kind: 'plan', entries })
        break
      }
      case 'available_commands_update': {
        if (!Array.isArray(update.availableCommands)) break
        commands = normalizeAcpCommands(update.availableCommands, params.classifyCommands, cwd)
        emitEvent({ tabId, kind: 'commands', commands })
        break
      }
      case 'config_option_update': {
        const nextOptions = transformOptions(normalizeAcpConfigOptions(update.configOptions))
        if (nextOptions.length > 0) {
          supportsConfigOptions = true
          configOptions = nextOptions
          emitEvent({ tabId, kind: 'config-options', options: configOptions })
        }
        break
      }
      case 'current_mode_update': {
        const modeId = asString(update.currentModeId)
        if (!modeId) break
        configOptions = configOptions.map((opt) => (opt.category === 'mode' ? { ...opt, currentValue: modeId } : opt))
        emitEvent({ tabId, kind: 'config-options', options: configOptions })
        break
      }
      case 'usage_update': {
        if (typeof update.used === 'number' && typeof update.size === 'number' && update.size > 0) {
          usage = {
            ...(usage ?? {}),
            used: update.used,
            size: update.size,
            ...(tier ? { tier } : {})
          }
          emitEvent({ tabId, kind: 'usage', usage })
        }
        break
      }
      case 'session_info_update': {
        const nextTitle = asString(update.title).trim()
        if (nextTitle) {
          title = nextTitle
          emitEvent({ tabId, kind: 'session-meta', title })
        }
        break
      }
    }
  }

  const handlePermissionRequest = async (rawParams: unknown): Promise<unknown> => {
    onPromptActivity?.()
    const rec = asRecord(rawParams) ?? {}
    const toolCall = asRecord(rec.toolCall)
    const options: ExternalAgentPermissionOption[] = (Array.isArray(rec.options) ? rec.options : []).flatMap((item) => {
      const opt = asRecord(item)
      const optionId = asString(opt?.optionId)
      if (!opt || !optionId) return []
      const kind =
        opt.kind === 'allow_once' || opt.kind === 'allow_always' || opt.kind === 'reject_once' || opt.kind === 'reject_always'
          ? opt.kind
          : 'other'
      return [{ optionId, name: asString(opt.name) || optionId, kind }]
    })

    const requestId = randomUUID()
    const toolKind =
      typeof toolCall?.kind === 'string' && TOOL_KINDS.has(toolCall.kind as ExternalAgentToolKind)
        ? (toolCall.kind as ExternalAgentToolKind)
        : undefined
    const request: ExternalAgentPermissionRequest = {
      requestId,
      tabId,
      ...(typeof toolCall?.toolCallId === 'string' ? { toolCallId: toolCall.toolCallId } : {}),
      title: asString(toolCall?.title) || asString(toolCall?.name) || 'Permission required',
      ...(toolKind ? { kind: toolKind } : {}),
      ...(formatInputPreview(toolCall?.rawInput) ? { description: formatInputPreview(toolCall?.rawInput) } : {}),
      ...(normalizeLocations(toolCall?.locations) ? { locations: normalizeLocations(toolCall?.locations) } : {}),
      options
    }

    return new Promise((resolve) => {
      flushStreamQueue()
      pendingPermissions.set(requestId, (optionId) => {
        pendingPermissions.delete(requestId)
        callbacks.onEvent({ tabId, kind: 'permission-cleared', requestId })
        resolve({ outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } })
      })
      callbacks.onEvent({ tabId, kind: 'permission-request', request })
    })
  }

  const cancelAllPermissions = () => {
    for (const [, settle] of [...pendingPermissions]) settle(null)
  }

  const receiver: AcpSessionReceiver = {
    onUpdate: emitUpdate,
    onPermissionRequest: handlePermissionRequest,
    onExit: (reason) => {
      flushStreamQueue()
      cancelAllPermissions()
      if (!closing) callbacks.onExit(reason)
    }
  }

  let systemPromptMeta: Record<string, unknown> | null = null

  const runSessionLoad = async (sid: string): Promise<unknown> => {
    toolCalls.clear()
    replayQueue = []
    try {
      const loadParams: Record<string, unknown> = {
        sessionId: sid,
        cwd,
        mcpServers: [],
        ...(systemPromptMeta ? { _meta: systemPromptMeta } : {})
      }
      const result = await daemon.request('session/load', loadParams, SESSION_TIMEOUT_MS)
      const priorTurns =
        historyTurns.length > 0
          ? historyTurns
          : (params.carryOverHistory?.turns ?? params.cachedSnapshot?.turns ?? [])
      const loaded = buildTurnsFromReplayEvents(replayQueue)
      historyTurns = priorTurns.length > 0 ? reconcileReplayedTurns(priorTurns, loaded) : loaded
      replayQueue = null
      baseStartIndex = 0
      fullHistoryLoaded = true
      syncArtifacts(false)
      return result
    } catch (error) {
      replayQueue = null
      throw error
    }
  }

  const tryResumeWithSeed = async (seed: ExternalAgentCarryOverHistory): Promise<unknown | null> => {
    try {
      const resumeParams: Record<string, unknown> = {
        sessionId,
        cwd,
        mcpServers: [],
        ...(systemPromptMeta ? { _meta: systemPromptMeta } : {})
      }
      const result = await daemon.request('session/resume', resumeParams, SESSION_TIMEOUT_MS)
      historyTurns = seed.turns.map((turn) => ({ ...turn, streaming: false, optimistic: false }))
      const total = Math.max(seed.totalTurns, historyTurns.length)
      baseStartIndex = total - historyTurns.length
      fullHistoryLoaded = seed.fullHistoryLoaded && baseStartIndex === 0
      if (!title && seed.title) title = seed.title
      if (commands.length === 0 && seed.commands.length > 0) {
        commands = normalizeAcpCommands(seed.commands, params.classifyCommands, cwd)
      }
      if (!usage && seed.usage) usage = seed.usage
      if (seed.remoteUpdatedAt) remoteUpdatedAt = seed.remoteUpdatedAt
      if (seed.artifacts?.length && artifacts.length === 0) artifacts = seed.artifacts
      syncArtifacts(false)
      initialTurnPage = sliceTailTurnPage(historyTurns, total, fullHistoryLoaded, true)
      return result
    } catch (error) {
      if (isAcpAuthError(error)) throw error
      return null
    }
  }

  let registered = false
  try {
    const caps = await daemon.ensureInitialized()
    systemPromptMeta =
      caps.supportsSystemPromptAppend && preparedPromptAppend
        ? { antigravity: { systemPrompt: { append: preparedPromptAppend } } }
        : null
    if (params.beforeSessionLoad) await params.beforeSessionLoad()

    let sessionResult: unknown = null
    if (params.forkFrom) {
      if (!caps.supportsFork) throw new Error('External agent does not support forking sessions')
      const forkMeta: Record<string, unknown> = {
        ...(systemPromptMeta ?? {}),
        ...(params.forkFrom.messageId
          ? { jetbrains: { air: { fork: { messageId: params.forkFrom.messageId } } } }
          : {})
      }
      const forkParams: Record<string, unknown> = {
        sessionId: params.forkFrom.sessionId,
        cwd,
        mcpServers: [],
        ...(Object.keys(forkMeta).length > 0 ? { _meta: forkMeta } : {})
      }
      sessionResult = await daemon.request('session/fork', forkParams, SESSION_TIMEOUT_MS)
      const createdId = asString(asRecord(sessionResult)?.sessionId)
      if (!createdId) throw new Error('ACP server did not return a sessionId')
      sessionId = createdId
      daemon.registerSession(sessionId, receiver)
      registered = true
      if (params.carryOverHistory) {
        const seed = params.carryOverHistory
        historyTurns = seed.turns.map((turn) => ({ ...turn, streaming: false, optimistic: false }))
        const total = Math.max(seed.totalTurns, historyTurns.length)
        baseStartIndex = total - historyTurns.length
        fullHistoryLoaded = seed.fullHistoryLoaded && baseStartIndex === 0
        if (!title && seed.title) title = seed.title
        if (commands.length === 0 && seed.commands.length > 0) {
          commands = normalizeAcpCommands(seed.commands, params.classifyCommands, cwd)
        }
        if (!usage && seed.usage) usage = seed.usage
        if (seed.artifacts?.length && artifacts.length === 0) artifacts = seed.artifacts
        syncArtifacts(false)
        initialTurnPage = sliceTailTurnPage(historyTurns, total, fullHistoryLoaded, false)
      } else {
        initialTurnPage = { turns: [], startIndex: 0, totalTurns: 0, hasMore: false, summary: [] }
      }
    } else if (params.externalSessionId) {
      sessionId = params.externalSessionId
      daemon.registerSession(sessionId, receiver)
      registered = true

      if (params.allowResume !== false && caps.supportsResume) {
        if (params.carryOverHistory) {
          sessionResult = await tryResumeWithSeed(params.carryOverHistory)
        } else if (params.cachedSnapshot?.turns.length && params.cachedSnapshot.remoteUpdatedAt) {
          const snap = params.cachedSnapshot
          remoteUpdatedAt = await daemon.getRemoteUpdatedAt(provider, sessionId, cwd)
          if (remoteUpdatedAt && remoteUpdatedAt === snap.remoteUpdatedAt) {
            const total = Math.max(snap.totalTurns ?? snap.turns.length, snap.turns.length)
            sessionResult = await tryResumeWithSeed({
              turns: snap.turns,
              totalTurns: total,
              fullHistoryLoaded: !snap.truncated && total === snap.turns.length,
              commands: snap.commands,
              usage: snap.usage,
              ...(snap.artifacts?.length ? { artifacts: snap.artifacts } : {}),
              remoteUpdatedAt
            })
          }
        }
      }

      if (sessionResult === null) {
        sessionResult = await runSessionLoad(sessionId)
        initialTurnPage = sliceTailTurnPage(historyTurns, historyTurns.length, true, false)
        remoteUpdatedAt ??= daemon.getCachedRemoteUpdatedAt(sessionId, 60_000)
      }
    } else {
      const newParams: Record<string, unknown> = {
        cwd,
        mcpServers: [],
        ...(systemPromptMeta ? { _meta: systemPromptMeta } : {})
      }
      sessionResult = await daemon.request('session/new', newParams, SESSION_TIMEOUT_MS)
      const createdId = asString(asRecord(sessionResult)?.sessionId)
      if (!createdId) throw new Error('ACP server did not return a sessionId')
      sessionId = createdId
      daemon.registerSession(sessionId, receiver)
      registered = true
      initialTurnPage = { turns: [], startIndex: 0, totalTurns: 0, hasMore: false, summary: [] }
    }

    const resultRec = asRecord(sessionResult)
    const detectedTier = extractAcpTier(sessionResult)
    if (detectedTier) {
      tier = detectedTier
      if (usage) usage = { ...usage, tier }
      else usage = { used: 0, size: 0, tier }
    }
    if (Array.isArray(resultRec?.configOptions) && resultRec.configOptions.length > 0) supportsConfigOptions = true
    const parsedConfig = transformOptions(normalizeAcpConfigOptions(sessionResult))
    if (parsedConfig.length > 0) configOptions = parsedConfig
    else if (configOptions.length === 0 && params.cachedSnapshot?.configOptions.length) {
      configOptions = transformOptions(params.cachedSnapshot.configOptions)
    }
  } catch (error) {
    closing = true
    cancelAllPermissions()
    if (registered && sessionId) daemon.unregisterSession(sessionId, receiver)
    if (dedicatedSlot) dedicatedSlot.revoke()
    if (isDedicated) void pool.closeDedicated(daemon).catch(() => {})
    throw error
  }

  return {
    get externalSessionId() { return sessionId },
    get snapshot() {
      return {
        externalSessionId: sessionId,
        title,
        configOptions,
        commands,
        usage,
        ...(artifacts.length > 0 ? { artifacts } : {}),
        ...(initialTurnPage ? { turnPage: initialTurnPage } : {}),
        ...(remoteUpdatedAt ? { remoteUpdatedAt } : {})
      }
    },
    async prompt(payload: ExternalAgentPromptPayload) {
      const blocks: Array<Record<string, unknown>> = []
      const combinedText = formatPromptDisplayText(payload)
      if (combinedText) blocks.push({ type: 'text', text: combinedText })
      for (const img of payload.images ?? []) blocks.push({ type: 'image', data: img.data, mimeType: img.mimeType })
      if (blocks.length === 0) return {}

      promptInFlight = true
      userCancelRequested = false
      historyTurns = [
        ...historyTurns,
        {
          id: `turn-${baseStartIndex + historyTurns.length + 1}`,
          userText: combinedText,
          ...(payload.images?.length ? { userImages: payload.images } : {}),
          optimistic: true,
          blocks: [],
          streaming: true,
          startedAt: Date.now()
        }
      ]
      const runPromptAttempt = (): Promise<{ kind: 'response'; response: unknown } | { kind: 'watchdog_cancelled' }> => {
        let sawActivity = false
        let watchdogFired = false
        let firstTimer: NodeJS.Timeout | null = null
        let graceTimer: NodeJS.Timeout | null = null

        const clearTimers = () => {
          if (firstTimer) { clearTimeout(firstTimer); firstTimer = null }
          if (graceTimer) { clearTimeout(graceTimer); graceTimer = null }
          onPromptActivity = null
          cancelPromptWatchdog = null
        }

        return new Promise((resolve, reject) => {
          let settled = false
          const finish = (fn: () => void) => {
            if (settled) return
            settled = true
            clearTimers()
            fn()
          }
          onPromptActivity = () => {
            sawActivity = true
            clearTimers()
          }
          cancelPromptWatchdog = () => {
            if (firstTimer) { clearTimeout(firstTimer); firstTimer = null }
          }

          const reqPromise = daemon.request('session/prompt', { sessionId, prompt: blocks })

          if (firstResponseTimeoutMs > 0) {
            firstTimer = setTimeout(() => {
              firstTimer = null
              if (settled || sawActivity || closing || userCancelRequested) return
              watchdogFired = true
              daemon.notify('session/cancel', { sessionId })
              graceTimer = setTimeout(() => {
                graceTimer = null
                if (settled || sawActivity) return
                if (isDedicated) void pool.closeDedicated(daemon).catch(() => {})
                const secs = Math.max(1, Math.round(firstResponseTimeoutMs / 1000))
                finish(() =>
                  reject(new Error(`External agent did not start responding within ${secs}s and ignored cancel`))
                )
              }, stallCancelGraceMs)
              graceTimer.unref?.()
            }, firstResponseTimeoutMs)
            firstTimer.unref?.()
          }

          reqPromise.then(
            (response) => {
              if (watchdogFired && !sawActivity) {
                finish(() => resolve({ kind: 'watchdog_cancelled' }))
                return
              }
              finish(() => resolve({ kind: 'response', response }))
            },
            (error) => {
              if (watchdogFired && !sawActivity && daemon.isAlive && !closing && !userCancelRequested) {
                finish(() => resolve({ kind: 'watchdog_cancelled' }))
                return
              }
              finish(() => reject(error))
            }
          )
        })
      }

      try {
        let response: unknown
        for (let attempt = 0; attempt < 2; attempt++) {
          const outcome = await runPromptAttempt()
          if (outcome.kind === 'response') {
            response = outcome.response
            break
          }
          if (userCancelRequested) {
            response = { stopReason: 'cancelled' }
            break
          }
          if (attempt === 1 || closing || !daemon.isAlive) {
            const secs = Math.max(1, Math.round(firstResponseTimeoutMs / 1000))
            throw new Error(`External agent did not start responding within ${secs}s after automatic retry`)
          }
        }
        flushStreamQueue()
        const stopReason = asString(asRecord(response)?.stopReason) || undefined
        const turnUsage = extractAcpTurnUsage(response)
        if (turnUsage) {
          const nextTokens = addTokenTotals(usage?.tokens, turnUsage)
          usage = {
            used: usage?.used ?? turnUsage.total,
            size: usage?.size ?? 0,
            tokens: nextTokens,
            ...(tier ? { tier } : {})
          }
          emitEvent({ tabId, kind: 'usage', usage })
        }
        const settled = reduceTurnEvent(
          historyTurns,
          {
            tabId,
            kind: 'turn-complete',
            ...(stopReason ? { stopReason } : {}),
            ...(turnUsage ? { usage: turnUsage } : {})
          },
          false
        )
        if (settled) {
          historyTurns = settled
          syncArtifacts(true, true)
        }
        return { ...(stopReason ? { stopReason } : {}), ...(turnUsage ? { usage: turnUsage } : {}) }
      } catch (error) {
        flushStreamQueue()
        const settled = reduceTurnEvent(
          historyTurns,
          { tabId, kind: 'turn-complete', error: error instanceof Error ? error.message : String(error) },
          false
        )
        if (settled) historyTurns = settled
        throw error
      } finally {
        promptInFlight = false
      }
    },
    async cancel() {
      userCancelRequested = true
      cancelPromptWatchdog?.()
      cancelAllPermissions()
      daemon.notify('session/cancel', { sessionId })
    },
    async setConfigOption(configId: string, value: string) {
      if (supportsConfigOptions) {
        const response = await daemon.request('session/set_config_option', { sessionId, configId, value }, INIT_TIMEOUT_MS)
        const updated = transformOptions(normalizeAcpConfigOptions(response))
        if (updated.length > 0) {
          configOptions = updated
          callbacks.onEvent({ tabId, kind: 'config-options', options: configOptions })
          return configOptions
        }
      } else if (configId === 'mode') {
        await daemon.request('session/set_mode', { sessionId, modeId: value }, INIT_TIMEOUT_MS)
      } else if (configId === 'model') {
        await daemon.request('session/set_model', { sessionId, modelId: value }, INIT_TIMEOUT_MS)
      }
      configOptions = configOptions.map((opt) => (opt.id === configId ? { ...opt, currentValue: value } : opt))
      callbacks.onEvent({ tabId, kind: 'config-options', options: configOptions })
      return configOptions
    },
    replyPermission(requestId: string, optionId: string | null) {
      pendingPermissions.get(requestId)?.(optionId)
    },
    async ensureFullHistory(): Promise<void> {
      if (fullHistoryLoaded) return
      if (promptInFlight) throw new Error('Wait for the current turn to finish before loading earlier history')
      fullLoadPromise ??= (async () => {
        await runSessionLoad(sessionId)
        syncArtifacts(true)
        pendingSummary = true
      })().finally(() => { fullLoadPromise = null })
      await fullLoadPromise
    },
    async getTurnWindow(from: number, count: number, options?: { consumeSummary?: boolean }): Promise<ExternalAgentTurnPage> {
      const safeCount = Math.max(1, Math.min(200, Math.floor(count)))
      if (!fullHistoryLoaded && from < baseStartIndex) {
        if (promptInFlight) throw new Error('Wait for the current turn to finish before loading earlier history')
        fullLoadPromise ??= (async () => {
          await runSessionLoad(sessionId)
          syncArtifacts(true)
          pendingSummary = true
        })().finally(() => { fullLoadPromise = null })
        await fullLoadPromise
      }
      const totalTurns = baseStartIndex + historyTurns.length
      const clampedFrom = Math.max(baseStartIndex, Math.min(Math.floor(from), totalTurns))
      const clampedEnd = Math.max(clampedFrom, Math.min(clampedFrom + safeCount, totalTurns))
      const includeSummary = pendingSummary && options?.consumeSummary !== false
      if (includeSummary) pendingSummary = false
      return {
        turns: historyTurns.slice(clampedFrom - baseStartIndex, clampedEnd - baseStartIndex),
        startIndex: clampedFrom,
        totalTurns,
        hasMore: clampedFrom > 0,
        ...(includeSummary ? { summary: summarizeExternalTurns(historyTurns) } : {})
      }
    },
    getCachedHistory() {
      flushStreamQueue()
      return {
        turns: historyTurns,
        totalTurns: baseStartIndex + historyTurns.length,
        fullHistoryLoaded,
        ...(remoteUpdatedAt ? { remoteUpdatedAt } : {})
      }
    },
    async refreshRemoteUpdatedAt(): Promise<string | undefined> {
      if (!daemon.isAlive || !sessionId) return remoteUpdatedAt
      const fresh = await daemon.getRemoteUpdatedAt(provider, sessionId, cwd, 0)
      if (fresh) remoteUpdatedAt = fresh
      return remoteUpdatedAt
    },
    async close() {
      if (closing) return
      closing = true
      cancelPromptWatchdog?.()
      clearStreamCooldown()
      streamQueue = []
      cancelAllPermissions()
      daemon.unregisterSession(sessionId, receiver)
      if (daemon.isAlive && sessionId) {
        try { await daemon.request('session/close', { sessionId }, 3_000) } catch { /* ignore */ }
      }
      if (dedicatedSlot) dedicatedSlot.revoke()
      if (isDedicated) await pool.closeDedicated(daemon).catch(() => {})
    }
  }
}

export async function listAcpSessions(params: {
  provider: ExternalAgentProviderId
  binaryPath: string
  args: string[]
  cwd?: string
  appVersion: string
  pool?: AcpDaemonPool
}): Promise<ExternalAgentSessionSummary[]> {
  return (params.pool ?? sharedAcpDaemonPool)
    .acquire(params.binaryPath, params.args, params.appVersion)
    .listSessions(params.provider, params.cwd)
}

export interface AcpProviderSpec {
  id: ExternalAgentProviderId
  name: string
  description: string
  defaultBinaryName: string
  capabilities: ExternalAgentCapabilities
  acpArgs: (skipPermissions?: boolean) => string[]
  terminalArgs: (
    externalSessionId: string,
    options?: { skipPermissions?: boolean; model?: string; thoughtLevel?: string }
  ) => string[]
  loginArgs: string[]
  getAccountQuota?: (binaryPath: string) => Promise<ExternalAgentAccountQuota>
  classifyCommands?: AcpCommandClassifier
  transformConfigOptions?: (options: ExternalAgentConfigOption[]) => ExternalAgentConfigOption[]
}

/** Factory for ACP-native CLI agents (`agy` and future ACP providers) without parameter pass-through boilerplate. */
export function createAcpProvider(spec: AcpProviderSpec): ExternalAgentProvider {
  return {
    id: spec.id,
    name: spec.name,
    description: spec.description,
    defaultBinaryName: spec.defaultBinaryName,
    capabilities: spec.capabilities,
    locateBinary(customPath) {
      const found = locateCliBinary(spec.defaultBinaryName, customPath)
      return { binaryPath: found.path, ...(found.error ? { error: found.error } : {}) }
    },
    resolveBinary(customPath, forceRefresh) {
      return resolveCliBinary(spec.defaultBinaryName, customPath, forceRefresh)
    },
    warm(binaryPath, appVersion, skipPermissions = false, toolSlotFactory) {
      const acpArgs = spec.acpArgs(skipPermissions)
      if (toolSlotFactory) {
        return sharedAcpDaemonPool.warmStandby(spec.id, binaryPath, acpArgs, appVersion, toolSlotFactory)
      }
      return sharedAcpDaemonPool.acquire(binaryPath, acpArgs, appVersion).warm(spec.id)
    },
    drainStaleDaemons(retiredBinaryPath) {
      sharedAcpDaemonPool.drainStale(retiredBinaryPath)
    },
    shutdown() {
      return sharedAcpDaemonPool.closeAll()
    },
    listSessions(binaryPath, appVersion, cwd) {
      return sharedAcpDaemonPool.acquire(binaryPath, spec.acpArgs(false), appVersion).listSessions(spec.id, cwd)
    },
    ...(spec.getAccountQuota ? { getAccountQuota: spec.getAccountQuota } : {}),
    createGuiSession(params) {
      return createAcpGuiSession({
        ...params,
        provider: spec.id,
        args: spec.acpArgs(params.skipPermissions),
        classifyCommands: spec.classifyCommands,
        transformConfigOptions: spec.transformConfigOptions
      })
    },
    terminalLaunchSpec({ binaryPath, externalSessionId, appVersion, skipPermissions, model, thoughtLevel, toolEnv }) {
      return {
        file: binaryPath,
        args: spec.terminalArgs(externalSessionId, {
          ...(skipPermissions ? { skipPermissions: true } : {}),
          ...(model ? { model } : {}),
          ...(thoughtLevel ? { thoughtLevel } : {})
        }),
        env: withExternalToolEnv(externalAgentTerminalEnv(appVersion), toolEnv)
      }
    },
    loginLaunchSpec({ binaryPath, appVersion }) {
      return { file: binaryPath, args: [...spec.loginArgs], env: externalAgentTerminalEnv(appVersion) }
    }
  }
}
