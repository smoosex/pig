/**
 * Official Codex CLI (`codex app-server --stdio`) JSON-RPC 2.0 transport & daemon pool.
 * Reuses `JsonRpcStdioClient`, multiplexes threads over a resident daemon (or an isolated
 * 1-slot warm standby daemon when built-in `pig-ctl` browser/terminal tools are enabled),
 * and adapts Codex v2 notifications/approvals into Pig's shared `ExternalAgentGuiHandle`.
 */
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import {
  EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE,
  type ExternalAgentAccountQuota,
  type ExternalAgentCommand,
  type ExternalAgentConfigChoice,
  type ExternalAgentConfigOption,
  type ExternalAgentEvent,
  type ExternalAgentPermissionOption,
  type ExternalAgentPermissionRequest,
  type ExternalAgentPlanEntry,
  type ExternalAgentPromptImage,
  type ExternalAgentPromptPayload,
  type ExternalAgentQuotaBucket,
  type ExternalAgentQuotaGroup,
  type ExternalAgentSessionSnapshot,
  type ExternalAgentSessionSummary,
  type ExternalAgentTokenTotals,
  type ExternalAgentToolCall,
  type ExternalAgentToolContent,
  type ExternalAgentToolKind,
  type ExternalAgentToolLocation,
  type ExternalAgentToolStatus,
  type ExternalAgentTurn,
  type ExternalAgentTurnBlock,
  type ExternalAgentUsage
} from '../../../shared/external-agents'
import {
  coalesceExternalStreamEvent,
  extractExternalArtifacts,
  formatPromptDisplayText,
  reconcileReplayedTurns,
  reduceTurnEvent,
  summarizeExternalTurns
} from '../../../shared/external-agents-reducer'
import { sanitizedExternalEnv, withExternalToolEnv } from '../binary'
import type { ExternalToolEnv, ExternalToolSlot } from '../tool-bridge'
import type {
  ExternalAgentCarryOverHistory,
  ExternalAgentGuiCallbacks,
  ExternalAgentGuiHandle
} from '../types'
import { asRecord, asString, readBinaryStamp } from './acp-daemon'
import {
  discoverStandardSkillNames,
  MAX_TOOL_DIFF_CHARS,
  MAX_TOOL_TEXT_CHARS,
  sliceTailTurnPage
} from './acp-session'
import { JsonRpcStdioClient } from './jsonrpc-stdio'

const INIT_TIMEOUT_MS = 15_000
const RPC_TIMEOUT_MS = 25_000
const IDLE_TTL_MS = 10 * 60 * 1000
const STREAM_COALESCE_MS = 16
const FIRST_RESPONSE_TIMEOUT_MS = 90_000
const STALL_CANCEL_GRACE_MS = 5_000

interface CodexModelCatalogEntry {
  model: string
  displayName: string
  description: string
  efforts: Array<{ value: string; description?: string }>
  defaultEffort: string
  isDefault: boolean
}

interface CodexThreadReceiver {
  onNotification(method: string, params: unknown): void
  onRequest(method: string, params: unknown): Promise<unknown>
  onExit(reason?: Error): void
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n… (truncated)`
}

function unixSecondsToIso(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 1e12 ? value : value * 1000
    return new Date(ms).toISOString()
  }
  return typeof value === 'string' ? value : ''
}

function extractThreadId(params: unknown): string {
  const rec = asRecord(params)
  if (!rec) return ''
  return asString(rec.threadId) || asString(asRecord(rec.thread)?.id)
}

function parseModelCatalog(raw: unknown): CodexModelCatalogEntry[] {
  const data = asRecord(raw)?.data
  if (!Array.isArray(data)) return []
  const out: CodexModelCatalogEntry[] = []
  for (const item of data) {
    const rec = asRecord(item)
    if (!rec || rec.hidden === true) continue
    const model = asString(rec.model) || asString(rec.id)
    if (!model) continue
    const rawEfforts = Array.isArray(rec.supportedReasoningEfforts) ? rec.supportedReasoningEfforts : []
    const efforts = rawEfforts.flatMap((entry) => {
      const er = asRecord(entry)
      const value = asString(er?.reasoningEffort)
      if (!value) return []
      const description = asString(er?.description)
      return [{ value, ...(description ? { description } : {}) }]
    })
    out.push({
      model,
      displayName: asString(rec.displayName) || model,
      description: asString(rec.description),
      efforts,
      defaultEffort: asString(rec.defaultReasoningEffort) || efforts[0]?.value || '',
      isDefault: rec.isDefault === true
    })
  }
  return out
}

function parseSkillsList(raw: unknown, cwd: string): ExternalAgentCommand[] {
  const data = asRecord(raw)?.data
  if (!Array.isArray(data)) return []
  const standardSkills = discoverStandardSkillNames(cwd)
  const seen = new Set<string>()
  const out: ExternalAgentCommand[] = []
  for (const bucket of data) {
    const skills = asRecord(bucket)?.skills
    if (!Array.isArray(skills)) continue
    for (const item of skills) {
      const rec = asRecord(item)
      if (!rec || rec.enabled === false) continue
      const name = asString(rec.name).trim()
      if (!name || seen.has(name)) continue
      seen.add(name)
      out.push({
        name,
        description: asString(rec.shortDescription) || asString(rec.description),
        category: 'skill',
        origin: standardSkills.has(name) ? 'shared' : 'provider'
      })
    }
  }
  return out
}

export function parseCodexRateLimits(raw: unknown): ExternalAgentQuotaGroup[] {
  const root = asRecord(raw)
  const byId = asRecord(root?.rateLimitsByLimitId)
  const snapshots: Array<{ id: string; rec: Record<string, unknown> }> = []
  if (byId) {
    for (const [id, value] of Object.entries(byId)) {
      const rec = asRecord(value)
      if (rec) snapshots.push({ id, rec })
    }
  }
  if (snapshots.length === 0) {
    const fallback = asRecord(root?.rateLimits)
    if (fallback) snapshots.push({ id: asString(fallback.limitId) || 'codex', rec: fallback })
  }

  const formatWindow = (mins: unknown): string | undefined => {
    if (typeof mins !== 'number' || !Number.isFinite(mins) || mins <= 0) return undefined
    if (mins % (60 * 24) === 0) return `${mins / (60 * 24)}d`
    if (mins % 60 === 0) return `${mins / 60}h`
    return `${mins}m`
  }

  const parseWindow = (id: string, name: string, rawWin: unknown): ExternalAgentQuotaBucket | null => {
    const win = asRecord(rawWin)
    if (!win || typeof win.usedPercent !== 'number' || !Number.isFinite(win.usedPercent)) return null
    const remainingFraction = Math.max(0, Math.min(1, 1 - win.usedPercent / 100))
    const windowLabel = formatWindow(win.windowDurationMins)
    const resetTime = unixSecondsToIso(win.resetsAt)
    return {
      id,
      name,
      ...(windowLabel ? { window: windowLabel } : {}),
      remainingFraction,
      ...(resetTime ? { resetTime } : {})
    }
  }

  const groups: ExternalAgentQuotaGroup[] = []
  for (const { id, rec } of snapshots) {
    const buckets: ExternalAgentQuotaBucket[] = []
    const primary = parseWindow(`${id}:primary`, 'Primary window', rec.primary)
    if (primary) buckets.push(primary)
    const secondary = parseWindow(`${id}:secondary`, 'Weekly window', rec.secondary)
    if (secondary) buckets.push(secondary)
    if (buckets.length === 0) continue
    const planType = asString(rec.planType)
    const name = asString(rec.limitName) || (id === 'codex' ? 'Codex' : id)
    groups.push({
      name,
      ...(planType ? { description: `Plan: ${planType}` } : {}),
      buckets
    })
  }
  return groups
}

type CodexPermissionMode = 'default' | 'auto_review'

function buildCodexConfigOptions(
  catalog: readonly CodexModelCatalogEntry[],
  selectedModel: string,
  selectedEffort: string,
  selectedMode: CodexPermissionMode,
  skipPermissions: boolean
): ExternalAgentConfigOption[] {
  const options: ExternalAgentConfigOption[] = []
  const modelChoices: ExternalAgentConfigChoice[] = catalog.map((item) => ({
    value: item.model,
    name: item.displayName,
    ...(item.description ? { description: item.description } : {})
  }))
  if (selectedModel && !modelChoices.some((c) => c.value === selectedModel)) {
    modelChoices.unshift({ value: selectedModel, name: selectedModel })
  }
  if (modelChoices.length > 0) {
    options.push({
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: selectedModel || modelChoices[0]!.value,
      options: modelChoices
    })
  }

  const matchedModel = catalog.find((item) => item.model === selectedModel) ?? catalog.find((item) => item.isDefault) ?? catalog[0]
  const effortChoices: ExternalAgentConfigChoice[] = (matchedModel?.efforts ?? []).map((item) => ({
    value: item.value,
    name: item.value.charAt(0).toUpperCase() + item.value.slice(1),
    ...(item.description ? { description: item.description } : {})
  }))
  if (effortChoices.length > 0) {
    const validEffort = effortChoices.some((c) => c.value === selectedEffort)
      ? selectedEffort
      : (matchedModel?.defaultEffort && effortChoices.some((c) => c.value === matchedModel.defaultEffort)
          ? matchedModel.defaultEffort
          : effortChoices[0]!.value)
    options.push({
      id: 'thought_level',
      name: 'Reasoning effort',
      category: 'thought_level',
      currentValue: validEffort,
      options: effortChoices
    })
  }

  options.push({
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    currentValue: skipPermissions ? EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE : selectedMode,
    options: [
      { value: 'default', name: 'Default', description: 'Ask for approval when needed (workspace-write sandbox)' },
      { value: 'auto_review', name: 'Auto review', description: 'Automatically review approval requests (--approve-for-me)' },
      { value: EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE, name: 'Skip permissions', description: 'Run without approval prompts or sandbox' }
    ]
  })
  return options
}

function mapCodexToolStatus(status: unknown): ExternalAgentToolStatus {
  const s = asString(status)
  if (s === 'completed') return 'completed'
  if (s === 'failed' || s === 'declined') return 'failed'
  if (s === 'inProgress' || s === 'in_progress') return 'in_progress'
  return 'pending'
}

function mapCodexPlanStatus(status: unknown): ExternalAgentPlanEntry['status'] {
  const s = asString(status)
  if (s === 'completed') return 'completed'
  if (s === 'inProgress' || s === 'in_progress') return 'in_progress'
  return 'pending'
}

function mapCodexItemToToolCall(rawItem: unknown): ExternalAgentToolCall | null {
  const item = asRecord(rawItem)
  if (!item) return null
  const id = asString(item.id)
  const type = asString(item.type)
  if (!id || !type) return null

  if (type === 'commandExecution') {
    const command = asString(item.command) || 'Command'
    const output = asString(item.aggregatedOutput)
    const cwd = asString(item.cwd)
    return {
      id,
      name: 'shell',
      title: command,
      kind: 'execute',
      status: mapCodexToolStatus(item.status),
      ...(cwd ? { locations: [{ path: cwd }] } : {}),
      inputText: command,
      content: output ? [{ type: 'text', text: truncateText(output, MAX_TOOL_TEXT_CHARS) }] : []
    }
  }

  if (type === 'fileChange') {
    const rawChanges = Array.isArray(item.changes) ? item.changes : []
    const locations: ExternalAgentToolLocation[] = []
    const content: ExternalAgentToolContent[] = []
    let kind: ExternalAgentToolKind = 'edit'
    for (const ch of rawChanges) {
      const rec = asRecord(ch)
      const path = asString(rec?.path)
      if (!rec || !path) continue
      locations.push({ path })
      const diff = asString(rec.diff)
      if (asString(asRecord(rec.kind)?.type) === 'delete' && rawChanges.length === 1) kind = 'delete'
      if (diff) {
        content.push({ type: 'text', text: truncateText(diff, MAX_TOOL_DIFF_CHARS) })
      }
    }
    const title = locations.length === 1
      ? basename(locations[0]!.path)
      : locations.length > 1
        ? `${locations.length} files`
        : 'File changes'
    return {
      id,
      name: 'file_change',
      title,
      kind,
      status: mapCodexToolStatus(item.status),
      ...(locations.length > 0 ? { locations } : {}),
      content
    }
  }

  if (type === 'mcpToolCall') {
    const server = asString(item.server)
    const tool = asString(item.tool)
    const name = server && tool ? `${server}/${tool}` : tool || server || 'mcp'
    const inputText = item.arguments !== undefined ? truncateText(JSON.stringify(item.arguments, null, 2), 2_000) : undefined
    const content: ExternalAgentToolContent[] = []
    const result = asRecord(item.result)
    if (Array.isArray(result?.content)) {
      for (const block of result.content) {
        const text = asString(asRecord(block)?.text)
        if (text) content.push({ type: 'text', text: truncateText(text, MAX_TOOL_TEXT_CHARS) })
      }
    }
    const errMsg = asString(asRecord(item.error)?.message)
    if (errMsg) content.push({ type: 'text', text: errMsg })
    return {
      id,
      name,
      title: name,
      kind: 'other',
      status: mapCodexToolStatus(item.status),
      ...(inputText ? { inputText } : {}),
      content
    }
  }

  if (type === 'webSearch') {
    const query = asString(item.query) || 'Web search'
    return {
      id,
      name: 'web_search',
      title: query,
      kind: 'fetch',
      status: 'completed',
      inputText: query,
      content: []
    }
  }

  if (type === 'imageView') {
    const path = asString(item.path)
    return {
      id,
      name: 'view_image',
      title: path ? basename(path) : 'View image',
      kind: 'read',
      status: 'completed',
      ...(path ? { locations: [{ path }] } : {}),
      content: []
    }
  }

  if (type === 'collabAgentToolCall') {
    const tool = asString(item.tool) || 'agent'
    const prompt = asString(item.prompt)
    return {
      id,
      name: tool,
      title: prompt ? truncateText(prompt, 120) : tool,
      kind: 'other',
      status: mapCodexToolStatus(item.status),
      ...(prompt ? { inputText: truncateText(prompt, 2_000) } : {}),
      content: []
    }
  }

  return null
}

function parseCodexUserMessage(item: Record<string, unknown>): { text: string; images?: ExternalAgentPromptImage[] } {
  const content = Array.isArray(item.content) ? item.content : []
  const parts: string[] = []
  const images: ExternalAgentPromptImage[] = []
  for (const entry of content) {
    const rec = asRecord(entry)
    if (!rec) continue
    const type = asString(rec.type)
    if (type === 'text') {
      const text = asString(rec.text)
      if (text) parts.push(text)
    } else if (type === 'image') {
      const url = asString(rec.url)
      const match = /^data:([^;]+);base64,(.+)$/i.exec(url)
      if (match) images.push({ mimeType: match[1]!, data: match[2]! })
    }
  }
  return { text: parts.join('\n'), ...(images.length > 0 ? { images } : {}) }
}

export function convertCodexTurnsToExternalTurns(rawTurns: unknown): ExternalAgentTurn[] {
  if (!Array.isArray(rawTurns)) return []
  const turns: ExternalAgentTurn[] = []
  for (const rawTurn of rawTurns) {
    const rec = asRecord(rawTurn)
    if (!rec) continue
    const id = asString(rec.id) || `turn-${turns.length + 1}`
    const items = Array.isArray(rec.items) ? rec.items : []
    let userText = ''
    let userImages: ExternalAgentPromptImage[] | undefined
    const blocks: ExternalAgentTurnBlock[] = []

    for (const rawItem of items) {
      const item = asRecord(rawItem)
      if (!item) continue
      const type = asString(item.type)
      const itemId = asString(item.id) || undefined
      if (type === 'userMessage') {
        const parsed = parseCodexUserMessage(item)
        userText = userText ? `${userText}\n${parsed.text}` : parsed.text
        if (parsed.images?.length) userImages = [...(userImages ?? []), ...parsed.images]
      } else if (type === 'reasoning') {
        const summary = Array.isArray(item.summary) ? item.summary.filter((s): s is string => typeof s === 'string') : []
        const content = Array.isArray(item.content) ? item.content.filter((s): s is string => typeof s === 'string') : []
        const text = (summary.length > 0 ? summary : content).join('\n').trim()
        if (text) blocks.push({ kind: 'thought', text, ...(itemId ? { messageId: itemId } : {}) })
      } else if (type === 'agentMessage') {
        const text = asString(item.text)
        if (text) blocks.push({ kind: 'text', text, ...(itemId ? { messageId: itemId } : {}) })
      } else if (type === 'plan') {
        const text = asString(item.text)
        if (text) blocks.push({ kind: 'text', text, ...(itemId ? { messageId: itemId } : {}) })
      } else {
        const toolCall = mapCodexItemToToolCall(item)
        if (toolCall) blocks.push({ kind: 'tool', toolCall })
      }
    }

    const status = asString(rec.status)
    const errMsg = asString(asRecord(rec.error)?.message)
    turns.push({
      id,
      userText,
      ...(userImages?.length ? { userImages } : {}),
      blocks,
      streaming: status === 'inProgress',
      ...(errMsg ? { error: errMsg } : {})
    })
  }
  return turns
}

function mapCodexUsage(raw: unknown): ExternalAgentUsage | null {
  const tokenUsage = asRecord(asRecord(raw)?.tokenUsage) ?? asRecord(raw)
  if (!tokenUsage) return null
  const total = asRecord(tokenUsage.total)
  const last = asRecord(tokenUsage.last)
  const contextWindow = typeof tokenUsage.modelContextWindow === 'number' && tokenUsage.modelContextWindow > 0
    ? tokenUsage.modelContextWindow
    : 0
  const used = typeof last?.totalTokens === 'number' ? last.totalTokens : 0
  const totals: ExternalAgentTokenTotals | undefined = total
    ? {
        input: typeof total.inputTokens === 'number' ? total.inputTokens : 0,
        cacheRead: typeof total.cachedInputTokens === 'number' ? total.cachedInputTokens : 0,
        cacheWrite: typeof total.cacheWriteInputTokens === 'number' ? total.cacheWriteInputTokens : 0,
        output: typeof total.outputTokens === 'number' ? total.outputTokens : 0,
        ...(typeof total.reasoningOutputTokens === 'number' && total.reasoningOutputTokens > 0
          ? { thought: total.reasoningOutputTokens }
          : {}),
        total: typeof total.totalTokens === 'number' ? total.totalTokens : 0
      }
    : undefined
  if (!used && !contextWindow && !totals?.total) return null
  return {
    used,
    size: contextWindow,
    ...(totals ? { tokens: totals } : {})
  }
}

export class CodexDaemon {
  private readonly client: JsonRpcStdioClient
  private readonly receivers = new Map<string, CodexThreadReceiver>()
  private readonly remoteUpdatedAt = new Map<string, { updatedAt: string; at: number }>()
  private initPromise: Promise<void> | null = null
  private modelCatalogPromise: Promise<CodexModelCatalogEntry[]> | null = null
  private modelCatalog: CodexModelCatalogEntry[] | null = null
  private activeRequests = 0
  private draining = false
  private idleTimer: NodeJS.Timeout | null = null
  private closed = false

  constructor(
    readonly binaryPath: string,
    private readonly appVersion: string,
    private readonly onDispose: () => void,
    readonly binaryStamp = readBinaryStamp(binaryPath),
    extraEnv?: ExternalToolEnv
  ) {
    this.client = new JsonRpcStdioClient({
      file: binaryPath,
      args: ['app-server', '--stdio'],
      cwd: homedir() || process.cwd(),
      env: withExternalToolEnv(sanitizedExternalEnv(), extraEnv),
      onNotification: (method, params) => this.routeNotification(method, params),
      onRequest: (method, params) => this.routeRequest(method, params),
      onExit: ({ code, signal, stderr }) => {
        this.closed = true
        this.clearIdleTimer()
        this.onDispose()
        const detail = stderr.trim().split(/\r?\n/).slice(-3).join(' ')
        const reason = new Error(detail || `Codex app-server exited unexpectedly (${code ?? signal ?? 'unknown'})`)
        const active = [...this.receivers.values()]
        this.receivers.clear()
        for (const receiver of active) receiver.onExit(reason)
      }
    })
  }

  get isAlive(): boolean {
    return !this.closed && this.client.isAlive
  }

  async ensureInitialized(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.client
        .request<unknown>(
          'initialize',
          { clientInfo: { name: 'Pig', version: this.appVersion } },
          INIT_TIMEOUT_MS
        )
        .then(() => {
          this.client.notify('initialized')
        })
        .catch((error) => {
          this.initPromise = null
          throw error
        })
    }
    return this.initPromise
  }

  async request<T = unknown>(method: string, params?: unknown, timeoutMs = RPC_TIMEOUT_MS): Promise<T> {
    this.clearIdleTimer()
    this.activeRequests += 1
    try {
      await this.ensureInitialized()
      return await this.client.request<T>(method, params, timeoutMs)
    } finally {
      this.activeRequests = Math.max(0, this.activeRequests - 1)
      this.scheduleIdleIfEmpty()
    }
  }

  async getModelCatalog(forceRefresh = false): Promise<CodexModelCatalogEntry[]> {
    if (!forceRefresh && this.modelCatalog) return this.modelCatalog
    if (!forceRefresh && this.modelCatalogPromise) return this.modelCatalogPromise
    this.modelCatalogPromise = this.request<unknown>('model/list', {}, INIT_TIMEOUT_MS)
      .then((res) => {
        this.modelCatalog = parseModelCatalog(res)
        return this.modelCatalog
      })
      .finally(() => {
        this.modelCatalogPromise = null
      })
    return this.modelCatalogPromise
  }

  async listSkills(cwd: string): Promise<ExternalAgentCommand[]> {
    try {
      const res = await this.request<unknown>('skills/list', { cwds: [cwd] }, INIT_TIMEOUT_MS)
      return parseSkillsList(res, cwd)
    } catch {
      return []
    }
  }

  async listSessions(cwd?: string): Promise<ExternalAgentSessionSummary[]> {
    const res = await this.request<unknown>(
      'thread/list',
      {
        ...(cwd ? { cwd } : {}),
        limit: 50,
        sortKey: 'updated_at',
        sortDirection: 'desc',
        archived: false
      },
      INIT_TIMEOUT_MS
    )
    const data = asRecord(res)?.data
    if (!Array.isArray(data)) return []
    const now = Date.now()
    const out: ExternalAgentSessionSummary[] = []
    for (const item of data) {
      const rec = asRecord(item)
      const sessionId = asString(rec?.id)
      if (!rec || !sessionId) continue
      const updatedAt = unixSecondsToIso(rec.updatedAt ?? rec.createdAt)
      if (updatedAt) this.remoteUpdatedAt.set(sessionId, { updatedAt, at: now })
      out.push({
        provider: 'codex',
        sessionId,
        cwd: asString(rec.cwd),
        title: asString(rec.name) || asString(rec.preview) || sessionId.slice(0, 8),
        updatedAt
      })
    }
    return out
  }

  async getAccountQuota(): Promise<ExternalAgentAccountQuota> {
    try {
      const res = await this.request<unknown>('account/rateLimits/read', {}, INIT_TIMEOUT_MS)
      return { provider: 'codex', fetchedAt: Date.now(), groups: parseCodexRateLimits(res) }
    } catch (error) {
      return {
        provider: 'codex',
        fetchedAt: Date.now(),
        groups: [],
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  async getRemoteUpdatedAt(threadId: string): Promise<string | undefined> {
    try {
      const res = await this.request<unknown>('thread/read', { threadId, includeTurns: false }, INIT_TIMEOUT_MS)
      const updatedAt = unixSecondsToIso(asRecord(asRecord(res)?.thread)?.updatedAt)
      if (updatedAt) this.remoteUpdatedAt.set(threadId, { updatedAt, at: Date.now() })
      return updatedAt || undefined
    } catch {
      const cached = this.remoteUpdatedAt.get(threadId)
      return cached?.updatedAt
    }
  }

  async warm(): Promise<void> {
    await this.ensureInitialized()
    await this.getModelCatalog().catch(() => {})
  }

  registerThread(threadId: string, receiver: CodexThreadReceiver): void {
    this.clearIdleTimer()
    this.receivers.set(threadId, receiver)
  }

  unregisterThread(threadId: string, receiver: CodexThreadReceiver): void {
    if (this.receivers.get(threadId) === receiver) {
      this.receivers.delete(threadId)
    }
    this.scheduleIdleIfEmpty()
  }

  markDraining(): void {
    this.draining = true
    if (this.receivers.size === 0 && this.activeRequests === 0) void this.close()
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.clearIdleTimer()
    this.onDispose()
    this.receivers.clear()
    await this.client.close()
  }

  private routeNotification(method: string, params: unknown): void {
    const threadId = extractThreadId(params)
    if (!threadId) return
    this.receivers.get(threadId)?.onNotification(method, params)
  }

  private async routeRequest(method: string, params: unknown): Promise<unknown> {
    const threadId = extractThreadId(params)
    const receiver = threadId ? this.receivers.get(threadId) : undefined
    if (!receiver) {
      if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
        return { decision: 'cancel' }
      }
      if (method === 'item/permissions/requestApproval') {
        return { permissions: {}, scope: 'turn' }
      }
      throw new Error(`Unsupported Codex server request: ${method}`)
    }
    return receiver.onRequest(method, params)
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private scheduleIdleIfEmpty(): void {
    if (this.closed || this.receivers.size > 0 || this.activeRequests > 0) return
    if (this.draining) {
      void this.close()
      return
    }
    this.clearIdleTimer()
    this.idleTimer = setTimeout(() => {
      if (this.receivers.size === 0 && this.activeRequests === 0) void this.close()
    }, IDLE_TTL_MS)
    this.idleTimer.unref()
  }
}

interface StandbyCodexEntry {
  daemon: CodexDaemon
  slot: ExternalToolSlot
  binaryStamp: string
}

export class CodexDaemonPool {
  private readonly daemons = new Map<string, CodexDaemon>()
  private readonly dedicated = new Set<CodexDaemon>()
  private readonly standbys = new Map<string, StandbyCodexEntry>()
  private readonly warmingStandbys = new Set<string>()
  private readonly drainingDaemons = new Set<CodexDaemon>()

  acquire(binaryPath: string, appVersion: string): CodexDaemon {
    const existing = this.daemons.get(binaryPath)
    const currentStamp = readBinaryStamp(binaryPath)
    if (existing?.isAlive) {
      if (!existing.binaryStamp || !currentStamp || existing.binaryStamp === currentStamp) {
        return existing
      }
      this.retire(existing, binaryPath)
    }
    const daemon = new CodexDaemon(
      binaryPath,
      appVersion,
      () => {
        if (this.daemons.get(binaryPath) === daemon) this.daemons.delete(binaryPath)
        this.drainingDaemons.delete(daemon)
      },
      currentStamp
    )
    this.daemons.set(binaryPath, daemon)
    return daemon
  }

  async warmStandby(
    binaryPath: string,
    appVersion: string,
    slotFactory: () => Promise<ExternalToolSlot | null>
  ): Promise<void> {
    const existing = this.standbys.get(binaryPath)
    const currentStamp = readBinaryStamp(binaryPath)
    if (existing?.daemon.isAlive && (!existing.binaryStamp || !currentStamp || existing.binaryStamp === currentStamp)) {
      return
    }
    if (this.warmingStandbys.has(binaryPath)) return
    this.warmingStandbys.add(binaryPath)
    try {
      const slot = await slotFactory()
      if (!slot) return
      const daemon = new CodexDaemon(
        binaryPath,
        appVersion,
        () => {
          const cur = this.standbys.get(binaryPath)
          if (cur?.daemon === daemon) {
            this.standbys.delete(binaryPath)
            cur.slot.revoke()
          }
          this.dedicated.delete(daemon)
        },
        currentStamp,
        slot.env
      )
      try {
        await daemon.warm()
      } catch {
        slot.revoke()
        await daemon.close().catch(() => {})
        return
      }
      if (!daemon.isAlive) {
        slot.revoke()
        return
      }
      const prev = this.standbys.get(binaryPath)
      this.standbys.set(binaryPath, { daemon, slot, binaryStamp: currentStamp })
      if (prev) {
        prev.slot.revoke()
        void prev.daemon.close().catch(() => {})
      }
    } finally {
      this.warmingStandbys.delete(binaryPath)
    }
  }

  async claimDedicated(
    binaryPath: string,
    appVersion: string,
    slotFactory: () => Promise<ExternalToolSlot | null>
  ): Promise<{ daemon: CodexDaemon; slot: ExternalToolSlot } | null> {
    const currentStamp = readBinaryStamp(binaryPath)
    const entry = this.standbys.get(binaryPath)
    if (entry) {
      this.standbys.delete(binaryPath)
      if (entry.daemon.isAlive && (!entry.binaryStamp || !currentStamp || entry.binaryStamp === currentStamp)) {
        this.dedicated.add(entry.daemon)
        void this.warmStandby(binaryPath, appVersion, slotFactory).catch(() => {})
        return { daemon: entry.daemon, slot: entry.slot }
      }
      entry.slot.revoke()
      void entry.daemon.close().catch(() => {})
    }
    const slot = await slotFactory()
    if (!slot) return null
    const daemon = new CodexDaemon(
      binaryPath,
      appVersion,
      () => { this.dedicated.delete(daemon) },
      currentStamp,
      slot.env
    )
    this.dedicated.add(daemon)
    void this.warmStandby(binaryPath, appVersion, slotFactory).catch(() => {})
    return { daemon, slot }
  }

  async closeDedicated(daemon: CodexDaemon): Promise<void> {
    this.dedicated.delete(daemon)
    await daemon.close().catch(() => {})
  }

  drainStale(retiredBinaryPath?: string): void {
    for (const [key, daemon] of [...this.daemons.entries()]) {
      if (retiredBinaryPath && daemon.binaryPath === retiredBinaryPath) {
        this.retire(daemon, key)
        continue
      }
      const currentStamp = readBinaryStamp(daemon.binaryPath)
      if (!daemon.isAlive || (daemon.binaryStamp && currentStamp && daemon.binaryStamp !== currentStamp)) {
        this.retire(daemon, key)
      }
    }
    for (const [key, entry] of [...this.standbys.entries()]) {
      const currentStamp = readBinaryStamp(entry.daemon.binaryPath)
      if (
        (retiredBinaryPath && entry.daemon.binaryPath === retiredBinaryPath) ||
        !entry.daemon.isAlive ||
        (entry.binaryStamp && currentStamp && entry.binaryStamp !== currentStamp)
      ) {
        this.standbys.delete(key)
        entry.slot.revoke()
        void entry.daemon.close().catch(() => {})
      }
    }
  }

  async closeAll(): Promise<void> {
    const standbys = [...this.standbys.values()]
    this.standbys.clear()
    for (const entry of standbys) entry.slot.revoke()
    const list = [
      ...this.daemons.values(),
      ...this.drainingDaemons.values(),
      ...this.dedicated.values(),
      ...standbys.map((entry) => entry.daemon)
    ]
    this.daemons.clear()
    this.drainingDaemons.clear()
    this.dedicated.clear()
    await Promise.allSettled(list.map((d) => d.close()))
  }

  private retire(daemon: CodexDaemon, key: string): void {
    if (this.daemons.get(key) === daemon) this.daemons.delete(key)
    this.drainingDaemons.add(daemon)
    daemon.markDraining()
  }
}

export const sharedCodexDaemonPool = new CodexDaemonPool()

export async function probeCodexConfigOptions(
  binaryPath: string,
  appVersion: string,
  pool: CodexDaemonPool = sharedCodexDaemonPool
): Promise<ExternalAgentConfigOption[]> {
  const daemon = pool.acquire(binaryPath, appVersion)
  const catalog = await daemon.getModelCatalog(true)
  const def = catalog.find((item) => item.isDefault) ?? catalog[0]
  return buildCodexConfigOptions(catalog, def?.model ?? '', def?.defaultEffort ?? '', 'default', false)
}

export async function createCodexGuiSession(params: {
  tabId: string
  binaryPath: string
  cwd: string
  externalSessionId?: string
  forkFrom?: { sessionId: string; messageId?: string; turnId?: string }
  appVersion: string
  skipPermissions?: boolean
  cachedSnapshot?: ExternalAgentSessionSnapshot | null
  carryOverHistory?: ExternalAgentCarryOverHistory
  allowResume?: boolean
  beforeSessionLoad?: () => Promise<void>
  toolSlotFactory?: () => Promise<ExternalToolSlot | null>
  prepareToolSlot?: (slot: ExternalToolSlot) => { systemPromptAppend?: string }
  callbacks: ExternalAgentGuiCallbacks
  pool?: CodexDaemonPool
}): Promise<ExternalAgentGuiHandle> {
  const pool = params.pool ?? sharedCodexDaemonPool
  let skipPermissions = Boolean(params.skipPermissions)
  let dedicatedDaemon: CodexDaemon | null = null
  let ownedToolSlot: ExternalToolSlot | null = null
  let daemon: CodexDaemon

  if (params.toolSlotFactory) {
    const claimed = await pool.claimDedicated(params.binaryPath, params.appVersion, params.toolSlotFactory)
    if (claimed) {
      daemon = claimed.daemon
      dedicatedDaemon = claimed.daemon
      ownedToolSlot = claimed.slot
    } else {
      daemon = pool.acquire(params.binaryPath, params.appVersion)
    }
  } else {
    daemon = pool.acquire(params.binaryPath, params.appVersion)
  }

  let developerInstructions: string | undefined
  if (ownedToolSlot && params.prepareToolSlot) {
    try {
      developerInstructions = params.prepareToolSlot(ownedToolSlot).systemPromptAppend
    } catch (error) {
      ownedToolSlot.revoke()
      if (dedicatedDaemon) await pool.closeDedicated(dedicatedDaemon)
      throw error
    }
  }

  const initialApprovalPolicy = skipPermissions ? 'never' : 'on-request'
  const initialSandbox = skipPermissions ? 'danger-full-access' : 'workspace-write'

  try {
    await daemon.ensureInitialized()
    const [catalog, skills] = await Promise.all([
      daemon.getModelCatalog().catch(() => [] as CodexModelCatalogEntry[]),
      daemon.listSkills(params.cwd)
    ])

    let threadId = ''
    let title = ''
    let selectedModel = ''
    let selectedEffort = ''
    let selectedMode: CodexPermissionMode = 'default'
    let historyTurns: ExternalAgentTurn[] = []
    let totalTurns = 0
    let fullHistoryLoaded = false
    let remoteUpdatedAt: string | undefined
    let usage: ExternalAgentUsage | null = params.carryOverHistory?.usage ?? params.cachedSnapshot?.usage ?? null
    let fromResume = false

    const hydrateTurnsFromResponse = async (
      res: Record<string, unknown>,
      tid: string
    ): Promise<ExternalAgentTurn[]> => {
      const thread = asRecord(res.thread)
      let turns = convertCodexTurnsToExternalTurns(thread?.turns)
      if (turns.length === 0 && (asString(res.turnsBackwardsCursor) || asString(thread?.historyMode) === 'paginated')) {
        try {
          const readRes = await daemon.request<unknown>('thread/read', { threadId: tid, includeTurns: true }, RPC_TIMEOUT_MS)
          turns = convertCodexTurnsToExternalTurns(asRecord(asRecord(readRes)?.thread)?.turns)
        } catch {
          // Keep empty turns if paginated hydration fails.
        }
      }
      return turns
    }

    const startFreshThread = async (): Promise<void> => {
      const res = asRecord(
        await daemon.request<unknown>(
          'thread/start',
          {
            cwd: params.cwd,
            approvalPolicy: initialApprovalPolicy,
            ...(!skipPermissions ? { approvalsReviewer: 'user' } : {}),
            sandbox: initialSandbox,
            ...(developerInstructions ? { developerInstructions } : {})
          },
          RPC_TIMEOUT_MS
        )
      )
      const thread = asRecord(res?.thread)
      threadId = asString(thread?.id)
      if (!threadId) throw new Error('Codex thread/start did not return a thread id')
      selectedModel = asString(res?.model) || asString(thread?.model)
      selectedEffort = asString(res?.reasoningEffort) || asString(thread?.reasoningEffort)
      title = asString(thread?.name) || ''
      remoteUpdatedAt = unixSecondsToIso(thread?.updatedAt) || undefined
      historyTurns = []
      totalTurns = 0
      fullHistoryLoaded = true
    }

    const skipEmptyResume = Boolean(
      params.externalSessionId &&
      params.carryOverHistory &&
      params.carryOverHistory.turns.length === 0 &&
      params.carryOverHistory.totalTurns === 0
    )

    if (params.forkFrom) {
      const res = asRecord(
        await daemon.request<unknown>(
          'thread/fork',
          {
            threadId: params.forkFrom.sessionId,
            ...(params.forkFrom.turnId ? { lastTurnId: params.forkFrom.turnId } : {}),
            cwd: params.cwd,
            approvalPolicy: initialApprovalPolicy,
            ...(!skipPermissions ? { approvalsReviewer: 'user' } : {}),
            sandbox: initialSandbox,
            excludeTurns: Boolean(params.carryOverHistory),
            ...(developerInstructions ? { developerInstructions } : {})
          },
          RPC_TIMEOUT_MS
        )
      )
      const thread = asRecord(res?.thread)
      threadId = asString(thread?.id)
      if (!threadId) throw new Error('Codex thread/fork did not return a thread id')
      title = params.carryOverHistory?.title || asString(thread?.name) || asString(thread?.preview) || ''
      selectedModel = asString(res?.model) || asString(thread?.model)
      selectedEffort = asString(res?.reasoningEffort) || asString(thread?.reasoningEffort)
      remoteUpdatedAt = unixSecondsToIso(thread?.updatedAt) || undefined
      if (params.carryOverHistory) {
        historyTurns = [...params.carryOverHistory.turns]
        totalTurns = params.carryOverHistory.totalTurns
        fullHistoryLoaded = params.carryOverHistory.fullHistoryLoaded
        fromResume = true
      } else {
        historyTurns = await hydrateTurnsFromResponse(res ?? {}, threadId)
        totalTurns = historyTurns.length
        fullHistoryLoaded = true
      }
    } else if (params.externalSessionId && !skipEmptyResume) {
      threadId = params.externalSessionId
      let canFastResume = false
      if (params.carryOverHistory) {
        canFastResume = true
      } else if (params.allowResume && params.cachedSnapshot) {
        remoteUpdatedAt = await daemon.getRemoteUpdatedAt(threadId)
        if (remoteUpdatedAt && params.cachedSnapshot.remoteUpdatedAt === remoteUpdatedAt) {
          canFastResume = true
        }
      }

      if (params.beforeSessionLoad) {
        await params.beforeSessionLoad()
      }

      let res: Record<string, unknown> | null = null
      try {
        res = asRecord(
          await daemon.request<unknown>(
            'thread/resume',
            {
              threadId,
              cwd: params.cwd,
              approvalPolicy: initialApprovalPolicy,
              ...(!skipPermissions ? { approvalsReviewer: 'user' } : {}),
              sandbox: initialSandbox,
              excludeTurns: canFastResume,
              ...(developerInstructions ? { developerInstructions } : {})
            },
            RPC_TIMEOUT_MS
          )
        )
      } catch (resumeError) {
        // Codex does not persist a rollout file until the first turn is sent; recover empty threads with `thread/start`.
        const hasRecordedTurns = Boolean(
          params.cachedSnapshot?.turns.length || params.carryOverHistory?.turns.length
        )
        const errMsg = resumeError instanceof Error ? resumeError.message : String(resumeError)
        if (!hasRecordedTurns && /no rollout found/i.test(errMsg)) {
          await startFreshThread()
        } else {
          throw resumeError
        }
      }

      if (res) {
        const thread = asRecord(res.thread)
        selectedModel = asString(res.model) || asString(thread?.model)
        selectedEffort = asString(res.reasoningEffort) || asString(thread?.reasoningEffort)
        title = asString(thread?.name) || asString(thread?.preview) || params.carryOverHistory?.title || ''
        remoteUpdatedAt = unixSecondsToIso(thread?.updatedAt) || remoteUpdatedAt

        if (params.carryOverHistory) {
          historyTurns = [...params.carryOverHistory.turns]
          totalTurns = params.carryOverHistory.totalTurns
          fullHistoryLoaded = params.carryOverHistory.fullHistoryLoaded
          fromResume = true
        } else if (canFastResume && params.cachedSnapshot) {
          historyTurns = [...params.cachedSnapshot.turns]
          totalTurns = Math.max(params.cachedSnapshot.totalTurns ?? historyTurns.length, historyTurns.length)
          fullHistoryLoaded = !params.cachedSnapshot.truncated && historyTurns.length === totalTurns
          fromResume = true
        } else {
          const replayed = await hydrateTurnsFromResponse(res, threadId)
          historyTurns = params.cachedSnapshot
            ? reconcileReplayedTurns(params.cachedSnapshot.turns, replayed)
            : replayed
          totalTurns = historyTurns.length
          fullHistoryLoaded = true
        }
      }
    } else {
      if (params.beforeSessionLoad) {
        await params.beforeSessionLoad()
      }
      await startFreshThread()
    }

    let configOptions = buildCodexConfigOptions(catalog, selectedModel, selectedEffort, selectedMode, skipPermissions)
    const activeModelOpt = configOptions.find((o) => o.category === 'model')
    if (activeModelOpt) selectedModel = activeModelOpt.currentValue
    const activeEffortOpt = configOptions.find((o) => o.category === 'thought_level')
    if (activeEffortOpt) selectedEffort = activeEffortOpt.currentValue

    const initialArtifacts = extractExternalArtifacts(historyTurns, params.cwd)
    const initialTurnPage = sliceTailTurnPage(historyTurns, totalTurns, fullHistoryLoaded, fromResume)
    const snapshot = {
      externalSessionId: threadId,
      title,
      configOptions,
      commands: skills,
      usage,
      ...(initialArtifacts.length > 0 ? { artifacts: initialArtifacts } : {}),
      turnPage: initialTurnPage,
      ...(remoteUpdatedAt ? { remoteUpdatedAt } : {})
    }

    const pendingPermissions = new Map<
      string,
      {
        resolve: (optionId: string | null) => void
        kind: 'command' | 'file' | 'permissions'
        requestedPermissions?: unknown
      }
    >()
    const liveTools = new Map<string, ExternalAgentToolCall>()
    const streamedItemIds = new Set<string>()
    let activeTurnId: string | null = null
    let activePrompt: {
      resolve: (result: { stopReason?: string; usage?: ExternalAgentTokenTotals }) => void
      reject: (error: Error) => void
      sawActivity: boolean
      watchdog?: NodeJS.Timeout
      lastTurnUsage?: ExternalAgentTokenTotals
    } | null = null
    const bufferedEvents: ExternalAgentEvent[] = []
    let flushTimer: NodeJS.Timeout | null = null
    let closed = false

    const emitNow = (event: ExternalAgentEvent) => {
      if (event.kind === 'thought-chunk' || event.kind === 'text-chunk' || event.kind === 'tool-call' || event.kind === 'plan') {
        const next = reduceTurnEvent(historyTurns, event, Boolean(activePrompt))
        if (next) historyTurns = next
      }
      params.callbacks.onEvent(event)
    }

    const flushBuffered = () => {
      if (flushTimer) {
        clearTimeout(flushTimer)
        flushTimer = null
      }
      if (bufferedEvents.length === 0) return
      const batch = bufferedEvents.splice(0, bufferedEvents.length)
      for (const ev of batch) emitNow(ev)
    }

    const emitCoalesced = (event: ExternalAgentEvent) => {
      if (event.kind === 'text-chunk' || event.kind === 'thought-chunk') {
        if (!coalesceExternalStreamEvent(bufferedEvents, event)) bufferedEvents.push(event)
        if (!flushTimer) flushTimer = setTimeout(flushBuffered, STREAM_COALESCE_MS)
        return
      }
      flushBuffered()
      emitNow(event)
    }

    const markActivity = () => {
      if (activePrompt && !activePrompt.sawActivity) {
        activePrompt.sawActivity = true
        if (activePrompt.watchdog) {
          clearTimeout(activePrompt.watchdog)
          activePrompt.watchdog = undefined
        }
      }
    }

    const receiver: CodexThreadReceiver = {
      onNotification(method, rawParams) {
        if (closed) return
        const rec = asRecord(rawParams)
        if (!rec) return
        markActivity()

        if (method === 'turn/started') {
          const tid = asString(asRecord(rec.turn)?.id)
          if (tid) activeTurnId = tid
          return
        }

        if (method === 'item/agentMessage/delta') {
          const delta = asString(rec.delta)
          if (!delta) return
          const itemId = asString(rec.itemId) || undefined
          if (itemId) streamedItemIds.add(itemId)
          emitCoalesced({ tabId: params.tabId, kind: 'text-chunk', text: delta, ...(itemId ? { messageId: itemId } : {}) })
          return
        }

        if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
          const delta = asString(rec.delta)
          if (!delta) return
          const itemId = asString(rec.itemId) || undefined
          if (itemId) streamedItemIds.add(itemId)
          emitCoalesced({ tabId: params.tabId, kind: 'thought-chunk', text: delta, ...(itemId ? { messageId: itemId } : {}) })
          return
        }

        if (method === 'item/reasoning/summaryPartAdded') {
          const summaryIndex = typeof rec.summaryIndex === 'number' ? rec.summaryIndex : 0
          if (summaryIndex > 0) {
            const itemId = asString(rec.itemId) || undefined
            emitCoalesced({ tabId: params.tabId, kind: 'thought-chunk', text: '\n', ...(itemId ? { messageId: itemId } : {}) })
          }
          return
        }

        if (method === 'item/commandExecution/outputDelta') {
          const itemId = asString(rec.itemId)
          const delta = asString(rec.delta)
          if (!itemId || !delta) return
          const existing = liveTools.get(itemId)
          if (!existing) return
          const prevText = existing.content[0]?.type === 'text' ? existing.content[0].text : ''
          const updated: ExternalAgentToolCall = {
            ...existing,
            content: [{ type: 'text', text: truncateText(prevText + delta, MAX_TOOL_TEXT_CHARS) }]
          }
          liveTools.set(itemId, updated)
          flushBuffered()
          emitNow({ tabId: params.tabId, kind: 'tool-call', toolCall: updated })
          return
        }

        if (method === 'item/started' || method === 'item/completed') {
          const item = asRecord(rec.item)
          if (!item) return
          const type = asString(item.type)
          const itemId = asString(item.id)
          if (method === 'item/completed') {
            if (type === 'agentMessage') {
              const text = asString(item.text)
              if (text && (!itemId || !streamedItemIds.has(itemId))) {
                emitCoalesced({ tabId: params.tabId, kind: 'text-chunk', text, ...(itemId ? { messageId: itemId } : {}) })
              }
              return
            }
            if (type === 'reasoning') {
              if (!itemId || !streamedItemIds.has(itemId)) {
                const summary = Array.isArray(item.summary) ? item.summary.filter((s): s is string => typeof s === 'string') : []
                const content = Array.isArray(item.content) ? item.content.filter((s): s is string => typeof s === 'string') : []
                const text = (summary.length > 0 ? summary : content).join('\n').trim()
                if (text) {
                  emitCoalesced({ tabId: params.tabId, kind: 'thought-chunk', text, ...(itemId ? { messageId: itemId } : {}) })
                }
              }
              return
            }
          }
          const toolCall = mapCodexItemToToolCall(item)
          if (toolCall) {
            liveTools.set(toolCall.id, toolCall)
            flushBuffered()
            emitNow({ tabId: params.tabId, kind: 'tool-call', toolCall })
          }
          return
        }

        if (method === 'turn/plan/updated') {
          const rawPlan = Array.isArray(rec.plan) ? rec.plan : []
          const entries: ExternalAgentPlanEntry[] = rawPlan.flatMap((step) => {
            const sr = asRecord(step)
            const content = asString(sr?.step)
            if (!content) return []
            return [{ content, status: mapCodexPlanStatus(sr?.status) }]
          })
          flushBuffered()
          emitNow({ tabId: params.tabId, kind: 'plan', entries })
          return
        }

        if (method === 'thread/tokenUsage/updated') {
          const parsed = mapCodexUsage(rec)
          if (parsed) {
            usage = parsed
            if (activePrompt && parsed.tokens) activePrompt.lastTurnUsage = parsed.tokens
            emitNow({ tabId: params.tabId, kind: 'usage', usage: parsed })
          }
          return
        }

        if (method === 'thread/name/updated') {
          const nextTitle = asString(rec.threadName) || asString(rec.name)
          if (nextTitle) {
            title = nextTitle
            emitNow({ tabId: params.tabId, kind: 'session-meta', title: nextTitle })
          }
          return
        }

        if (method === 'turn/completed') {
          flushBuffered()
          const turn = asRecord(rec.turn)
          const status = asString(turn?.status)
          const errMsg = asString(asRecord(turn?.error)?.message)
          const completedTurnId = asString(turn?.id)
          if (historyTurns.length > 0) {
            const last = historyTurns[historyTurns.length - 1]!
            historyTurns[historyTurns.length - 1] = {
              ...last,
              ...(completedTurnId ? { id: completedTurnId } : {}),
              streaming: false,
              ...(errMsg ? { error: errMsg } : {})
            }
          }
          activeTurnId = null
          liveTools.clear()
          streamedItemIds.clear()
          const pending = activePrompt
          activePrompt = null
          if (pending) {
            if (pending.watchdog) clearTimeout(pending.watchdog)
            if (status === 'failed' && errMsg) {
              pending.reject(new Error(errMsg))
            } else {
              pending.resolve({
                stopReason: status === 'interrupted' ? 'cancelled' : 'end_turn',
                ...(pending.lastTurnUsage ? { usage: pending.lastTurnUsage } : {})
              })
            }
          }
          return
        }

        if (method === 'error') {
          const msg = asString(asRecord(rec.error)?.message) || asString(rec.message)
          if (msg && activePrompt && rec.willRetry !== true) {
            flushBuffered()
            const pending = activePrompt
            activePrompt = null
            if (pending.watchdog) clearTimeout(pending.watchdog)
            pending.reject(new Error(msg))
          }
        }
      },

      async onRequest(method, rawParams) {
        if (closed) {
          if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' }
          return { decision: 'cancel' }
        }
        markActivity()
        const rec = asRecord(rawParams) ?? {}
        const requestId = randomUUID()

        if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
          const isCmd = method === 'item/commandExecution/requestApproval'
          const command = asString(rec.command)
          const reason = asString(rec.reason)
          const locPath = isCmd ? asString(rec.cwd) : asString(rec.grantRoot)
          const options: ExternalAgentPermissionOption[] = [
            { optionId: 'accept', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'acceptForSession', name: 'Allow for session', kind: 'allow_always' },
            { optionId: 'decline', name: 'Reject', kind: 'reject_once' }
          ]
          const request: ExternalAgentPermissionRequest = {
            requestId,
            tabId: params.tabId,
            toolCallId: asString(rec.itemId) || undefined,
            title: isCmd ? (command || reason || 'Run command') : (reason || 'Apply file changes'),
            kind: isCmd ? 'execute' : 'edit',
            ...(reason && isCmd && command ? { description: reason } : {}),
            ...(locPath ? { locations: [{ path: locPath }] } : {}),
            options
          }
          const decisionPromise = new Promise<string | null>((resolve) => {
            pendingPermissions.set(requestId, { resolve, kind: isCmd ? 'command' : 'file' })
          })
          flushBuffered()
          emitNow({ tabId: params.tabId, kind: 'permission-request', request })
          const chosen = await decisionPromise
          return { decision: chosen ?? 'cancel' }
        }

        if (method === 'item/permissions/requestApproval') {
          const reason = asString(rec.reason)
          const options: ExternalAgentPermissionOption[] = [
            { optionId: 'turn', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'session', name: 'Allow for session', kind: 'allow_always' },
            { optionId: 'decline', name: 'Reject', kind: 'reject_once' }
          ]
          const request: ExternalAgentPermissionRequest = {
            requestId,
            tabId: params.tabId,
            toolCallId: asString(rec.itemId) || undefined,
            title: reason || 'Grant additional permissions',
            kind: 'other',
            options
          }
          const decisionPromise = new Promise<string | null>((resolve) => {
            pendingPermissions.set(requestId, { resolve, kind: 'permissions', requestedPermissions: rec.permissions })
          })
          flushBuffered()
          emitNow({ tabId: params.tabId, kind: 'permission-request', request })
          const chosen = await decisionPromise
          if (!chosen || chosen === 'decline') return { permissions: {}, scope: 'turn' }
          return {
            permissions: rec.permissions ?? {},
            scope: chosen === 'session' ? 'session' : 'turn'
          }
        }

        throw new Error(`Unsupported Codex server request: ${method}`)
      },

      onExit(reason) {
        if (closed) return
        closed = true
        flushBuffered()
        for (const [reqId, entry] of pendingPermissions) {
          pendingPermissions.delete(reqId)
          entry.resolve(null)
        }
        if (activePrompt) {
          const pending = activePrompt
          activePrompt = null
          if (pending.watchdog) clearTimeout(pending.watchdog)
          pending.reject(reason ?? new Error('Codex app-server exited'))
        }
        ownedToolSlot?.revoke()
        params.callbacks.onExit(reason)
      }
    }

    daemon.registerThread(threadId, receiver)

    const ensureFullHistory = async (): Promise<void> => {
      if (fullHistoryLoaded) return
      const res = await daemon.request<unknown>('thread/read', { threadId, includeTurns: true }, RPC_TIMEOUT_MS)
      const replayed = convertCodexTurnsToExternalTurns(asRecord(asRecord(res)?.thread)?.turns)
      historyTurns = reconcileReplayedTurns(historyTurns, replayed)
      totalTurns = historyTurns.length
      fullHistoryLoaded = true
    }

    const startSingleTurn = async (payload: ExternalAgentPromptPayload, attempt: number): Promise<{ stopReason?: string; usage?: ExternalAgentTokenTotals }> => {
      const displayText = formatPromptDisplayText(payload)
      const input: Array<Record<string, unknown>> = []
      if (displayText) {
        input.push({ type: 'text', text: displayText, text_elements: [] })
      }
      for (const img of payload.images ?? []) {
        input.push({ type: 'image', url: `data:${img.mimeType};base64,${img.data}` })
      }
      if (input.length === 0) input.push({ type: 'text', text: '', text_elements: [] })

      if (attempt === 0) {
        historyTurns = [
          ...historyTurns,
          {
            id: `turn-${totalTurns + 1}`,
            userText: displayText,
            ...(payload.images?.length ? { userImages: payload.images } : {}),
            blocks: [],
            streaming: true
          }
        ]
        totalTurns += 1
      }

      return new Promise<{ stopReason?: string; usage?: ExternalAgentTokenTotals }>((resolve, reject) => {
        const state = {
          resolve,
          reject,
          sawActivity: false,
          watchdog: undefined as NodeJS.Timeout | undefined,
          lastTurnUsage: undefined as ExternalAgentTokenTotals | undefined
        }
        activePrompt = state

        state.watchdog = setTimeout(() => {
          if (activePrompt !== state || state.sawActivity) return
          const stallTurnId = activeTurnId
          if (stallTurnId) {
            void daemon.request('turn/interrupt', { threadId, turnId: stallTurnId }, STALL_CANCEL_GRACE_MS).catch(() => {})
          }
          setTimeout(() => {
            if (activePrompt !== state) return
            activePrompt = null
            if (attempt === 0 && !closed && daemon.isAlive) {
              void startSingleTurn(payload, 1).then(resolve, reject)
              return
            }
            reject(new Error('Codex did not respond within 90 seconds'))
          }, STALL_CANCEL_GRACE_MS)
        }, FIRST_RESPONSE_TIMEOUT_MS)

        const turnApprovalPolicy = skipPermissions ? 'never' : 'on-request'
        const turnSandboxPolicy = skipPermissions
          ? { type: 'dangerFullAccess' }
          : {
              type: 'workspaceWrite',
              writableRoots: [],
              networkAccess: false,
              excludeTmpdirEnvVar: false,
              excludeSlashTmp: false
            }

        void daemon
          .request<unknown>(
            'turn/start',
            {
              threadId,
              input,
              ...(selectedModel ? { model: selectedModel } : {}),
              ...(selectedEffort ? { effort: selectedEffort } : {}),
              approvalPolicy: turnApprovalPolicy,
              ...(!skipPermissions ? { approvalsReviewer: selectedMode === 'auto_review' ? 'auto_review' : 'user' } : {}),
              sandboxPolicy: turnSandboxPolicy
            },
            RPC_TIMEOUT_MS
          )
          .then((res) => {
            const tid = asString(asRecord(asRecord(res)?.turn)?.id)
            if (tid) activeTurnId = tid
          })
          .catch((error: unknown) => {
            if (activePrompt === state) {
              activePrompt = null
              if (state.watchdog) clearTimeout(state.watchdog)
              reject(error instanceof Error ? error : new Error(String(error)))
            }
          })
      })
    }

    return {
      externalSessionId: threadId,
      snapshot,
      prompt(payload) {
        return startSingleTurn(payload, 0)
      },
      async cancel() {
        for (const [reqId, entry] of pendingPermissions) {
          pendingPermissions.delete(reqId)
          entry.resolve(null)
          emitNow({ tabId: params.tabId, kind: 'permission-cleared', requestId: reqId })
        }
        if (activeTurnId) {
          await daemon.request('turn/interrupt', { threadId, turnId: activeTurnId }, STALL_CANCEL_GRACE_MS).catch(() => {})
        }
      },
      async setConfigOption(configId, value) {
        if (configId === 'model') {
          selectedModel = value
        } else if (configId === 'thought_level') {
          selectedEffort = value
        } else if (configId === 'mode') {
          if (value === EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE) {
            skipPermissions = true
          } else if (value === 'default' || value === 'auto_review') {
            skipPermissions = false
            selectedMode = value
          }
        }
        configOptions = buildCodexConfigOptions(catalog, selectedModel, selectedEffort, selectedMode, skipPermissions)
        snapshot.configOptions = configOptions
        const effortOpt = configOptions.find((o) => o.category === 'thought_level')
        if (effortOpt) selectedEffort = effortOpt.currentValue
        emitNow({ tabId: params.tabId, kind: 'config-options', options: configOptions })
        return configOptions
      },
      replyPermission(requestId, optionId) {
        const entry = pendingPermissions.get(requestId)
        if (!entry) return
        pendingPermissions.delete(requestId)
        emitNow({ tabId: params.tabId, kind: 'permission-cleared', requestId })
        entry.resolve(optionId)
      },
      async getTurnWindow(from, count, options) {
        if (!fullHistoryLoaded) await ensureFullHistory()
        const safeFrom = Math.max(0, Math.min(from, historyTurns.length))
        const safeEnd = Math.max(safeFrom, Math.min(historyTurns.length, safeFrom + Math.max(1, count)))
        return {
          turns: historyTurns.slice(safeFrom, safeEnd),
          startIndex: safeFrom,
          totalTurns: historyTurns.length,
          hasMore: safeFrom > 0,
          ...(options?.consumeSummary ? { summary: summarizeExternalTurns(historyTurns) } : {})
        }
      },
      ensureFullHistory,
      getCachedHistory() {
        return {
          turns: historyTurns,
          totalTurns: Math.max(totalTurns, historyTurns.length),
          fullHistoryLoaded,
          ...(remoteUpdatedAt ? { remoteUpdatedAt } : {})
        }
      },
      async refreshRemoteUpdatedAt() {
        remoteUpdatedAt = (await daemon.getRemoteUpdatedAt(threadId)) ?? remoteUpdatedAt
        return remoteUpdatedAt
      },
      async close() {
        if (closed) return
        closed = true
        flushBuffered()
        for (const [reqId, entry] of pendingPermissions) {
          pendingPermissions.delete(reqId)
          entry.resolve(null)
        }
        if (activePrompt) {
          const pending = activePrompt
          activePrompt = null
          if (pending.watchdog) clearTimeout(pending.watchdog)
          pending.reject(new Error('External agent session closed'))
        }
        daemon.unregisterThread(threadId, receiver)
        await daemon.request('thread/unsubscribe', { threadId }, 3_000).catch(() => {})
        ownedToolSlot?.revoke()
        if (dedicatedDaemon) await pool.closeDedicated(dedicatedDaemon)
      }
    }
  } catch (error) {
    ownedToolSlot?.revoke()
    if (dedicatedDaemon) await pool.closeDedicated(dedicatedDaemon)
    throw error
  }
}
