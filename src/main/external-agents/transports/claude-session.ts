/**
 * Official Claude Code CLI bidirectional `stream-json` control transport (`claude -p
 * --input-format stream-json --output-format stream-json --verbose --include-partial-messages
 * --permission-prompt-tool stdio`). Supports live model/effort/permission-mode switching,
 * interactive `can_use_tool` approval cards, context/account usage, image inputs, fork,
 * and read-only JSONL history hydration.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import {
  EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE,
  type ExternalAgentAccountQuota,
  type ExternalAgentCommand,
  type ExternalAgentConfigChoice,
  type ExternalAgentConfigOption,
  type ExternalAgentEvent,
  type ExternalAgentPermissionOption,
  type ExternalAgentPermissionRequest,
  type ExternalAgentPromptPayload,
  type ExternalAgentQuotaBucket,
  type ExternalAgentQuotaGroup,
  type ExternalAgentSessionSnapshot,
  type ExternalAgentTokenTotals,
  type ExternalAgentToolCall,
  type ExternalAgentTurn,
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
import { resolveWindowsTaskkill } from '../../windows-shell'
import { prepareExternalCommand, sanitizedExternalEnv, withExternalToolEnv } from '../binary'
import {
  extractClaudePlanFromTool,
  extractClaudeToolResultText,
  findClaudeSessionFile,
  getClaudeSessionRemoteUpdatedAt,
  mapClaudeToolKind,
  mapClaudeToolUse,
  mapClaudeUsageTotals,
  readClaudeSessionHistory
} from '../providers/claude/history'
import type { ExternalToolSlot } from '../tool-bridge'
import type {
  ExternalAgentCarryOverHistory,
  ExternalAgentGuiCallbacks,
  ExternalAgentGuiHandle
} from '../types'
import { asRecord, asString } from './acp-daemon'
import {
  discoverStandardSkillNames,
  MAX_TOOL_TEXT_CHARS,
  sliceTailTurnPage
} from './acp-session'

const INIT_TIMEOUT_MS = 15_000
const CONTROL_TIMEOUT_MS = 10_000
const KILL_GRACE_MS = 1_000
const MAX_STDERR_CHARS = 4_096
const MAX_LINE_CHARS = 16 * 1024 * 1024
const STREAM_COALESCE_MS = 16
const FIRST_RESPONSE_TIMEOUT_MS = 90_000
const STALL_CANCEL_GRACE_MS = 5_000

const CLAUDE_BUILTIN_COMMANDS = new Set([
  'add-dir', 'agents', 'bug', 'clear', 'compact', 'config', 'context', 'cost', 'doctor',
  'effort', 'exit', 'export', 'fast', 'fork', 'help', 'hooks', 'ide', 'init', 'install-github-app',
  'login', 'logout', 'mcp', 'memory', 'model', 'output-style', 'permissions', 'plan', 'plugin',
  'pr-comments', 'release-notes', 'rename', 'resume', 'review', 'rewind', 'sandbox', 'security-review',
  'settings', 'status', 'statusline', 'tasks', 'terminal-setup', 'theme', 'todos', 'upgrade', 'usage', 'vim'
])

interface ClaudeModelEntry {
  value: string
  displayName: string
  description: string
  supportedEffortLevels: string[]
}

interface PendingControlRequest {
  resolve: (value: Record<string, unknown>) => void
  reject: (error: Error) => void
  timer?: NodeJS.Timeout
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n… (truncated)`
}

function parseClaudeModels(raw: unknown): ClaudeModelEntry[] {
  if (!Array.isArray(raw)) return []
  const out: ClaudeModelEntry[] = []
  for (const item of raw) {
    const rec = asRecord(item)
    const value = asString(rec?.value)
    if (!rec || !value) continue
    const efforts = Array.isArray(rec.supportedEffortLevels)
      ? rec.supportedEffortLevels.filter((e): e is string => typeof e === 'string' && e.length > 0)
      : []
    out.push({
      value,
      displayName: asString(rec.displayName) || value,
      description: asString(rec.description),
      supportedEffortLevels: efforts
    })
  }
  return out
}

function parseClaudeCommands(raw: unknown, cwd: string): ExternalAgentCommand[] {
  if (!Array.isArray(raw)) return []
  const standardSkills = discoverStandardSkillNames(cwd)
  const seen = new Set<string>()
  const out: ExternalAgentCommand[] = []
  for (const item of raw) {
    const rec = asRecord(item)
    const name = asString(rec?.name).trim().replace(/^\//, '')
    if (!rec || !name || seen.has(name)) continue
    seen.add(name)
    const isBuiltin = CLAUDE_BUILTIN_COMMANDS.has(name)
    out.push({
      name,
      description: asString(rec.description),
      ...(asString(rec.argumentHint) ? { inputHint: asString(rec.argumentHint) } : {}),
      category: isBuiltin ? 'command' : 'skill',
      ...(!isBuiltin ? { origin: standardSkills.has(name) ? 'shared' : 'provider' } : {})
    })
  }
  return out
}

function buildClaudeConfigOptions(
  models: readonly ClaudeModelEntry[],
  selectedModel: string,
  selectedEffort: string,
  selectedMode: string,
  skipPermissions: boolean
): ExternalAgentConfigOption[] {
  const options: ExternalAgentConfigOption[] = []

  const modelChoices: ExternalAgentConfigChoice[] = models.map((m) => ({
    value: m.value,
    name: m.displayName,
    ...(m.description ? { description: m.description } : {})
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

  const matched = models.find((m) => m.value === selectedModel) ?? models[0]
  const rawEfforts = matched?.supportedEffortLevels.length
    ? matched.supportedEffortLevels
    : ['low', 'medium', 'high', 'max']
  const effortChoices: ExternalAgentConfigChoice[] = rawEfforts.map((level) => ({
    value: level,
    name: level.charAt(0).toUpperCase() + level.slice(1)
  }))
  if (effortChoices.length > 0) {
    const currentEffort = effortChoices.some((c) => c.value === selectedEffort)
      ? selectedEffort
      : (effortChoices.some((c) => c.value === 'medium') ? 'medium' : effortChoices[0]!.value)
    options.push({
      id: 'thought_level',
      name: 'Effort',
      category: 'thought_level',
      currentValue: currentEffort,
      options: effortChoices
    })
  }

  options.push({
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    currentValue: skipPermissions ? EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE : (selectedMode || 'default'),
    options: [
      { value: 'default', name: 'Default', description: 'Ask before running tools or editing files' },
      { value: 'acceptEdits', name: 'Accept edits', description: 'Auto-approve file edits; ask before running shell commands' },
      { value: 'auto', name: 'Auto', description: 'Automatically approve safe actions and block risky ones' },
      { value: EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE, name: 'Skip permissions', description: 'Bypass all permission checks' }
    ]
  })

  return options
}

export function parseClaudeAccountUsage(raw: unknown): ExternalAgentQuotaGroup[] {
  const rec = asRecord(raw)
  const rateLimits = asRecord(rec?.rate_limits)
  if (!rateLimits) return []

  const buckets: ExternalAgentQuotaBucket[] = []
  for (const [key, value] of Object.entries(rateLimits)) {
    const entry = asRecord(value)
    if (!entry) continue
    let remainingFraction: number | null = null
    if (typeof entry.utilization === 'number' && Number.isFinite(entry.utilization)) {
      const ratio = entry.utilization > 1 ? entry.utilization / 100 : entry.utilization
      remainingFraction = Math.max(0, Math.min(1, 1 - ratio))
    } else if (typeof entry.remaining_fraction === 'number' && Number.isFinite(entry.remaining_fraction)) {
      remainingFraction = Math.max(0, Math.min(1, entry.remaining_fraction))
    }
    if (remainingFraction === null) continue
    const resetRaw = entry.resets_at ?? entry.reset_time ?? entry.resetsAt
    const resetTime =
      typeof resetRaw === 'number' && Number.isFinite(resetRaw)
        ? new Date(resetRaw > 1e12 ? resetRaw : resetRaw * 1000).toISOString()
        : typeof resetRaw === 'string'
          ? resetRaw
          : undefined
    buckets.push({
      id: key,
      name: asString(entry.name) || key.replace(/_/g, ' '),
      ...(asString(entry.window) ? { window: asString(entry.window) } : {}),
      remainingFraction,
      ...(resetTime ? { resetTime } : {})
    })
  }

  if (buckets.length === 0) return []
  const subType = asString(rec?.subscription_type)
  return [{
    name: 'Claude',
    ...(subType ? { description: `Subscription: ${subType}` } : {}),
    buckets
  }]
}

function parseClaudeContextUsage(raw: unknown): { used: number; size: number } | null {
  const rec = asRecord(raw)
  if (!rec) return null
  const used = typeof rec.totalTokens === 'number' ? rec.totalTokens : 0
  const size = typeof rec.maxTokens === 'number' ? rec.maxTokens : typeof rec.rawMaxTokens === 'number' ? rec.rawMaxTokens : 0
  if (!size && !used) return null
  return { used, size }
}

/** Low-level NDJSON line client for Claude Code's bidirectional `stream-json` stdio process. */
class ClaudeStreamClient {
  private readonly child: ChildProcess
  private readonly stdoutDecoder = new StringDecoder('utf8')
  private readonly pendingControl = new Map<string, PendingControlRequest>()
  private readonly exitedPromise: Promise<void>
  private stdoutBuffer = ''
  private droppingOversizedLine = false
  private stderrTail = ''
  private closed = false
  private exited = false

  constructor(private readonly options: {
    file: string
    args: string[]
    cwd: string
    env: Record<string, string>
    onMessage: (msg: Record<string, unknown>) => void
    onExit: (info: { code: number | null; signal: NodeJS.Signals | null; stderr: string }) => void
  }) {
    const prepared = prepareExternalCommand(options.file, options.args, { env: options.env })
    this.child = spawn(prepared.file, prepared.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
      ...(prepared.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {})
    })

    let resolveExited!: () => void
    this.exitedPromise = new Promise<void>((resolve) => { resolveExited = resolve })

    this.child.stdout?.on('data', (chunk: Buffer) => {
      this.consumeStdout(this.stdoutDecoder.write(chunk))
    })
    this.child.stdout?.on('end', () => {
      this.consumeStdout(this.stdoutDecoder.end())
      if (!this.droppingOversizedLine) {
        const trimmed = this.stdoutBuffer.trim()
        if (trimmed) this.handleLine(trimmed)
      }
      this.stdoutBuffer = ''
      this.droppingOversizedLine = false
    })
    this.child.stderr?.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-MAX_STDERR_CHARS)
    })
    this.child.on('error', (error: Error) => this.failPending(error))
    this.child.on('exit', (code, signal) => {
      this.exited = true
      const detail = this.stderrTail.trim().split(/\r?\n/).slice(-3).join(' ')
      const reason = new Error(
        detail
          ? `Claude Code exited (${code ?? signal ?? 'unknown'}): ${detail}`
          : `Claude Code process exited (${code ?? signal ?? 'unknown'})`
      )
      this.failPending(reason)
      resolveExited()
      if (!this.closed) this.options.onExit({ code, signal, stderr: this.stderrTail })
    })
  }

  get isAlive(): boolean {
    return !this.closed && !this.exited
  }

  sendJson(payload: Record<string, unknown>): Promise<void> {
    if (!this.isAlive) return Promise.reject(new Error('Claude Code connection is closed'))
    const stdin = this.child.stdin
    if (!stdin || stdin.destroyed) return Promise.reject(new Error('Claude Code stdin is closed'))
    return new Promise<void>((resolve, reject) => {
      try {
        stdin.write(`${JSON.stringify(payload)}\n`, 'utf8', (err) => {
          if (err) reject(err)
          else resolve()
        })
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  controlRequest(request: Record<string, unknown>, timeoutMs = CONTROL_TIMEOUT_MS): Promise<Record<string, unknown>> {
    if (!this.isAlive) return Promise.reject(new Error('Claude Code connection is closed'))
    const requestId = `ctrl-${randomUUID()}`
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const entry: PendingControlRequest = { resolve, reject }
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pendingControl.delete(requestId)
          reject(new Error(`Claude Code control request timed out: ${String(request.subtype ?? 'unknown')}`))
        }, timeoutMs)
      }
      this.pendingControl.set(requestId, entry)
      void this.sendJson({
        type: 'control_request',
        request_id: requestId,
        request
      }).catch((error: unknown) => {
        if (entry.timer) clearTimeout(entry.timer)
        this.pendingControl.delete(requestId)
        reject(error instanceof Error ? error : new Error(String(error)))
      })
    })
  }

  sendControlResponse(requestId: string, response: Record<string, unknown>): void {
    if (!this.isAlive) return
    void this.sendJson({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response
      }
    }).catch(() => {})
  }

  async close(): Promise<void> {
    if (this.closed) return this.exitedPromise
    this.closed = true
    this.failPending(new Error('Claude Code connection closed'))
    this.stdoutBuffer = ''
    this.droppingOversizedLine = false
    if (this.exited) return
    try { this.child.stdin?.end() } catch { /* ignore */ }
    this.signalTree('SIGTERM')
    const forceTimer = setTimeout(() => {
      if (!this.exited) this.signalTree('SIGKILL')
    }, KILL_GRACE_MS)
    forceTimer.unref()
    await this.exitedPromise
    clearTimeout(forceTimer)
  }

  private signalTree(signal: NodeJS.Signals): void {
    const pid = this.child.pid
    if (!pid) return
    if (process.platform === 'win32') {
      if (signal === 'SIGTERM') {
        execFile(resolveWindowsTaskkill(), ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, (error) => {
          if (error && !this.exited) {
            try { this.child.kill() } catch { /* already gone */ }
          }
        })
      } else if (!this.exited) {
        try { this.child.kill() } catch { /* already gone */ }
      }
      return
    }
    try {
      process.kill(-pid, signal)
    } catch { /* already gone */ }
  }

  private consumeStdout(text: string): void {
    if (!text) return
    let start = 0
    while (start < text.length) {
      const nl = text.indexOf('\n', start)
      if (nl === -1) {
        if (!this.droppingOversizedLine) {
          if (this.stdoutBuffer.length + (text.length - start) > MAX_LINE_CHARS) {
            this.stdoutBuffer = ''
            this.droppingOversizedLine = true
          } else {
            this.stdoutBuffer += text.slice(start)
          }
        }
        return
      }
      if (this.droppingOversizedLine) {
        this.droppingOversizedLine = false
        this.stdoutBuffer = ''
      } else {
        const segment = text.slice(start, nl)
        if (this.stdoutBuffer.length + segment.length > MAX_LINE_CHARS) {
          this.stdoutBuffer = ''
        } else {
          const line = (this.stdoutBuffer + segment).trim()
          this.stdoutBuffer = ''
          if (line) this.handleLine(line)
        }
      }
      start = nl + 1
    }
  }

  private handleLine(line: string): void {
    let parsed: Record<string, unknown> | null
    try {
      parsed = asRecord(JSON.parse(line))
    } catch {
      return
    }
    if (!parsed) return

    if (parsed.type === 'control_response') {
      const resp = asRecord(parsed.response)
      const requestId = asString(resp?.request_id)
      const pending = requestId ? this.pendingControl.get(requestId) : undefined
      if (pending) {
        this.pendingControl.delete(requestId)
        if (pending.timer) clearTimeout(pending.timer)
        if (resp?.subtype === 'error') {
          pending.reject(new Error(asString(resp.error) || 'Claude Code control request failed'))
        } else {
          pending.resolve(asRecord(resp?.response) ?? {})
        }
        return
      }
    }

    this.options.onMessage(parsed)
  }

  private failPending(error: Error): void {
    for (const [id, entry] of this.pendingControl) {
      this.pendingControl.delete(id)
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(error)
    }
  }
}

export async function probeClaudeConfigOptions(binaryPath: string): Promise<ExternalAgentConfigOption[]> {
  const client = new ClaudeStreamClient({
    file: binaryPath,
    args: [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-prompt-tool', 'stdio',
      '--no-session-persistence'
    ],
    cwd: process.cwd(),
    env: sanitizedExternalEnv(),
    onMessage: () => {},
    onExit: () => {}
  })
  try {
    const initResp = await client.controlRequest({ subtype: 'initialize' }, INIT_TIMEOUT_MS)
    const models = parseClaudeModels(initResp.models)
    return buildClaudeConfigOptions(models, models[0]?.value ?? 'default', 'medium', 'default', false)
  } finally {
    await client.close().catch(() => {})
  }
}

export async function fetchClaudeAccountQuota(binaryPath: string): Promise<ExternalAgentAccountQuota> {
  const client = new ClaudeStreamClient({
    file: binaryPath,
    args: [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-prompt-tool', 'stdio',
      '--no-session-persistence'
    ],
    cwd: process.cwd(),
    env: sanitizedExternalEnv(),
    onMessage: () => {},
    onExit: () => {}
  })
  try {
    await client.controlRequest({ subtype: 'initialize' }, INIT_TIMEOUT_MS)
    const usageResp = await client.controlRequest({ subtype: 'get_usage' }, CONTROL_TIMEOUT_MS)
    return { provider: 'claude', fetchedAt: Date.now(), groups: parseClaudeAccountUsage(usageResp) }
  } catch (error) {
    return {
      provider: 'claude',
      fetchedAt: Date.now(),
      groups: [],
      error: error instanceof Error ? error.message : String(error)
    }
  } finally {
    await client.close().catch(() => {})
  }
}

export async function createClaudeGuiSession(params: {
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
  prepareToolSlot?: (slot: ExternalToolSlot) => { systemPromptAppend?: string; allowedDirs?: string[] }
  callbacks: ExternalAgentGuiCallbacks
  claudeProjectsDir?: string
}): Promise<ExternalAgentGuiHandle> {
  const skipPermissions = Boolean(params.skipPermissions)
  let ownedToolSlot: ExternalToolSlot | null = null
  let systemPromptAppend: string | undefined
  let allowedDirs: string[] = []

  if (params.toolSlotFactory) {
    ownedToolSlot = await params.toolSlotFactory()
    if (ownedToolSlot && params.prepareToolSlot) {
      try {
        const prepared = params.prepareToolSlot(ownedToolSlot)
        systemPromptAppend = prepared.systemPromptAppend
        if (prepared.allowedDirs?.length) allowedDirs = prepared.allowedDirs
      } catch (error) {
        ownedToolSlot.revoke()
        throw error
      }
    }
  }

  let sessionId = params.forkFrom
    ? randomUUID()
    : (params.externalSessionId || randomUUID())

  let historyTurns: ExternalAgentTurn[] = []
  let totalTurns = 0
  let fullHistoryLoaded = false
  let title = params.carryOverHistory?.title || ''
  let remoteUpdatedAt: string | undefined = params.carryOverHistory?.remoteUpdatedAt
  let usage: ExternalAgentUsage | null = params.carryOverHistory?.usage ?? params.cachedSnapshot?.usage ?? null
  let fromResume = false
  let restoredModel = params.cachedSnapshot?.savedConfig?.model || ''
  let restoredEffort = params.cachedSnapshot?.savedConfig?.thoughtLevel || ''

  try {
    if (params.forkFrom && (params.forkFrom.messageId || params.forkFrom.turnId)) {
      throw new Error('Claude Code only supports forking from the latest reply')
    }
    let hasPersistedSession = false
    if (params.forkFrom) {
      if (params.carryOverHistory) {
        historyTurns = [...params.carryOverHistory.turns]
        totalTurns = params.carryOverHistory.totalTurns
        fullHistoryLoaded = params.carryOverHistory.fullHistoryLoaded
        fromResume = true
      } else {
        const disk = await readClaudeSessionHistory(params.forkFrom.sessionId, params.cwd, params.claudeProjectsDir)
        if (disk) {
          historyTurns = disk.turns
          totalTurns = historyTurns.length
          fullHistoryLoaded = true
          if (!title && disk.title) title = disk.title
          if (!restoredModel && disk.model) restoredModel = disk.model
          if (!restoredEffort && disk.effort) restoredEffort = disk.effort
        } else {
          fullHistoryLoaded = true
        }
      }
    } else if (params.externalSessionId) {
      if (params.beforeSessionLoad && !params.carryOverHistory) {
        await params.beforeSessionLoad()
      }
      hasPersistedSession = Boolean(await findClaudeSessionFile(sessionId, params.cwd, params.claudeProjectsDir))
      if (params.carryOverHistory) {
        historyTurns = [...params.carryOverHistory.turns]
        totalTurns = params.carryOverHistory.totalTurns
        fullHistoryLoaded = params.carryOverHistory.fullHistoryLoaded
        fromResume = true
      } else {
        const diskMtime = await getClaudeSessionRemoteUpdatedAt(sessionId, params.cwd, params.claudeProjectsDir)
        if (
          params.allowResume &&
          params.cachedSnapshot &&
          (!diskMtime || params.cachedSnapshot.remoteUpdatedAt === diskMtime)
        ) {
          historyTurns = [...params.cachedSnapshot.turns]
          totalTurns = Math.max(params.cachedSnapshot.totalTurns ?? historyTurns.length, historyTurns.length)
          fullHistoryLoaded = !params.cachedSnapshot.truncated && historyTurns.length === totalTurns
          remoteUpdatedAt = diskMtime ?? params.cachedSnapshot.remoteUpdatedAt
          fromResume = true
        } else {
          const disk = await readClaudeSessionHistory(sessionId, params.cwd, params.claudeProjectsDir)
          if (disk) {
            historyTurns = params.cachedSnapshot
              ? reconcileReplayedTurns(params.cachedSnapshot.turns, disk.turns)
              : disk.turns
            totalTurns = historyTurns.length
            fullHistoryLoaded = true
            remoteUpdatedAt = disk.remoteUpdatedAt
            if (disk.title) title = disk.title
            if (!restoredModel && disk.model) restoredModel = disk.model
            if (!restoredEffort && disk.effort) restoredEffort = disk.effort
          } else if (params.cachedSnapshot) {
            historyTurns = [...params.cachedSnapshot.turns]
            totalTurns = Math.max(params.cachedSnapshot.totalTurns ?? historyTurns.length, historyTurns.length)
            fullHistoryLoaded = !params.cachedSnapshot.truncated
            fromResume = true
          } else {
            fullHistoryLoaded = true
          }
        }
      }
    } else {
      fullHistoryLoaded = true
    }

    const args = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-prompt-tool', 'stdio'
    ]
    if (params.forkFrom) {
      args.push('--resume', params.forkFrom.sessionId, '--fork-session', '--session-id', sessionId)
    } else if (params.externalSessionId && (hasPersistedSession || historyTurns.length > 0)) {
      args.push('--resume', sessionId)
    } else {
      args.push('--session-id', sessionId)
    }
    if (skipPermissions) {
      args.push('--dangerously-skip-permissions')
    } else {
      args.push('--permission-mode', 'default')
    }
    for (const dir of allowedDirs) {
      args.push('--add-dir', dir)
    }
    if (systemPromptAppend) {
      args.push('--append-system-prompt', systemPromptAppend)
    }

    const pendingPermissions = new Map<
      string,
      {
        controlRequestId: string
        toolInput: Record<string, unknown>
        suggestions?: unknown
      }
    >()
    const liveTools = new Map<string, ExternalAgentToolCall>()
    const activeStreamBlocks = new Map<
      number,
      { type: 'text' | 'thought' | 'tool'; toolId?: string; toolName?: string; inputJson?: string }
    >()
    const streamedAssistantIds = new Set<string>()
    let currentStreamMessageId: string | undefined
    let activePrompt: {
      resolve: (result: { stopReason?: string; usage?: ExternalAgentTokenTotals }) => void
      reject: (error: Error) => void
      sawActivity: boolean
      watchdog?: NodeJS.Timeout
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

    const handleControlRequest = (msg: Record<string, unknown>) => {
      const controlRequestId = asString(msg.request_id)
      const req = asRecord(msg.request)
      if (!controlRequestId || !req) return
      const subtype = asString(req.subtype)
      if (subtype !== 'can_use_tool') {
        client.sendControlResponse(controlRequestId, { behavior: 'deny', message: `Unsupported request: ${subtype}` })
        return
      }
      markActivity()
      const toolName = asString(req.tool_name) || 'Tool'
      const toolInput = asRecord(req.input) ?? {}
      const toolUseId = asString(req.tool_use_id) || undefined
      const reason = asString(req.decision_reason)
      const rawSuggestions = req.permission_suggestions
      const suggestions = Array.isArray(rawSuggestions) && rawSuggestions.length > 0 ? rawSuggestions : undefined
      const toolPreview = mapClaudeToolUse(toolUseId || controlRequestId, toolName, toolInput, 'pending')

      const requestId = randomUUID()
      const options: ExternalAgentPermissionOption[] = [
        { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
        ...(suggestions ? [{ optionId: 'allow_always', name: 'Allow for session', kind: 'allow_always' as const }] : []),
        { optionId: 'deny', name: 'Reject', kind: 'reject_once' }
      ]
      const request: ExternalAgentPermissionRequest = {
        requestId,
        tabId: params.tabId,
        toolCallId: toolUseId,
        title: toolPreview.title,
        kind: mapClaudeToolKind(toolName),
        ...(reason ? { description: reason } : toolPreview.inputText ? { description: toolPreview.inputText } : {}),
        ...(toolPreview.locations ? { locations: toolPreview.locations } : {}),
        options
      }
      pendingPermissions.set(requestId, { controlRequestId, toolInput, suggestions })
      flushBuffered()
      emitNow({ tabId: params.tabId, kind: 'permission-request', request })
    }

    const handleMessage = (msg: Record<string, unknown>) => {
      if (closed) return
      const type = asString(msg.type)

      if (type === 'control_request') {
        handleControlRequest(msg)
        return
      }

      if (type === 'system') {
        const reportedId = asString(msg.session_id)
        if (reportedId && reportedId !== sessionId) {
          sessionId = reportedId
          emitNow({ tabId: params.tabId, kind: 'session-meta', externalSessionId: sessionId })
        }
        return
      }

      if (type === 'stream_event') {
        markActivity()
        const ev = asRecord(msg.event)
        if (!ev) return
        const evType = asString(ev.type)
        if (evType === 'message_start') {
          currentStreamMessageId = asString(asRecord(ev.message)?.id) || undefined
          if (currentStreamMessageId) streamedAssistantIds.add(currentStreamMessageId)
          activeStreamBlocks.clear()
          return
        }
        if (evType === 'content_block_start') {
          const index = typeof ev.index === 'number' ? ev.index : -1
          const block = asRecord(ev.content_block)
          if (index < 0 || !block) return
          const bType = asString(block.type)
          if (bType === 'thinking') {
            activeStreamBlocks.set(index, { type: 'thought' })
            const initial = asString(block.thinking)
            if (initial) emitCoalesced({ tabId: params.tabId, kind: 'thought-chunk', text: initial, messageId: currentStreamMessageId })
          } else if (bType === 'text') {
            activeStreamBlocks.set(index, { type: 'text' })
            const initial = asString(block.text)
            if (initial) emitCoalesced({ tabId: params.tabId, kind: 'text-chunk', text: initial, messageId: currentStreamMessageId })
          } else if (bType === 'tool_use') {
            const toolId = asString(block.id)
            const toolName = asString(block.name)
            if (!toolId || !toolName) return
            activeStreamBlocks.set(index, { type: 'tool', toolId, toolName, inputJson: '' })
            const toolCall = mapClaudeToolUse(toolId, toolName, block.input, 'in_progress')
            liveTools.set(toolId, toolCall)
            flushBuffered()
            emitNow({ tabId: params.tabId, kind: 'tool-call', toolCall })
          }
          return
        }
        if (evType === 'content_block_delta') {
          const index = typeof ev.index === 'number' ? ev.index : -1
          const delta = asRecord(ev.delta)
          if (index < 0 || !delta) return
          const dType = asString(delta.type)
          if (dType === 'thinking_delta') {
            const text = asString(delta.thinking)
            if (text) emitCoalesced({ tabId: params.tabId, kind: 'thought-chunk', text, messageId: currentStreamMessageId })
          } else if (dType === 'text_delta') {
            const text = asString(delta.text)
            if (text) emitCoalesced({ tabId: params.tabId, kind: 'text-chunk', text, messageId: currentStreamMessageId })
          } else if (dType === 'input_json_delta') {
            const tracked = activeStreamBlocks.get(index)
            if (tracked?.type === 'tool') {
              tracked.inputJson = (tracked.inputJson ?? '') + asString(delta.partial_json)
            }
          }
          return
        }
        if (evType === 'content_block_stop') {
          const index = typeof ev.index === 'number' ? ev.index : -1
          const tracked = activeStreamBlocks.get(index)
          if (tracked?.type === 'tool' && tracked.toolId && tracked.toolName && tracked.inputJson) {
            try {
              const parsedInput = JSON.parse(tracked.inputJson)
              const plan = extractClaudePlanFromTool(tracked.toolName, parsedInput)
              if (plan) {
                flushBuffered()
                emitNow({ tabId: params.tabId, kind: 'plan', entries: plan })
              }
              const updated = mapClaudeToolUse(tracked.toolId, tracked.toolName, parsedInput, 'in_progress')
              liveTools.set(tracked.toolId, updated)
              flushBuffered()
              emitNow({ tabId: params.tabId, kind: 'tool-call', toolCall: updated })
            } catch {
              // Wait for full assistant message if partial JSON wasn't valid.
            }
          }
          activeStreamBlocks.delete(index)
        }
        return
      }

      if (type === 'assistant') {
        markActivity()
        const inner = asRecord(msg.message)
        if (!inner) return
        const msgId = asString(inner.id) || undefined
        const alreadyStreamed = Boolean(msgId && streamedAssistantIds.has(msgId))
        const blocks = Array.isArray(inner.content) ? inner.content : []
        for (const rawBlock of blocks) {
          const block = asRecord(rawBlock)
          if (!block) continue
          const bType = asString(block.type)
          if (bType === 'thinking' && !alreadyStreamed) {
            const text = asString(block.thinking)
            if (text) emitCoalesced({ tabId: params.tabId, kind: 'thought-chunk', text, ...(msgId ? { messageId: msgId } : {}) })
          } else if (bType === 'text' && !alreadyStreamed) {
            const text = asString(block.text)
            if (text) emitCoalesced({ tabId: params.tabId, kind: 'text-chunk', text, ...(msgId ? { messageId: msgId } : {}) })
          } else if (bType === 'tool_use') {
            const toolId = asString(block.id)
            const toolName = asString(block.name)
            if (!toolId || !toolName) continue
            const plan = extractClaudePlanFromTool(toolName, block.input)
            if (plan) {
              flushBuffered()
              emitNow({ tabId: params.tabId, kind: 'plan', entries: plan })
            }
            const existing = liveTools.get(toolId)
            const updated = mapClaudeToolUse(toolId, toolName, block.input, existing?.status ?? 'in_progress')
            liveTools.set(toolId, updated)
            flushBuffered()
            emitNow({ tabId: params.tabId, kind: 'tool-call', toolCall: updated })
          }
        }
        return
      }

      if (type === 'user') {
        markActivity()
        const inner = asRecord(msg.message)
        const blocks = Array.isArray(inner?.content) ? inner.content : []
        for (const rawBlock of blocks) {
          const block = asRecord(rawBlock)
          if (!block || block.type !== 'tool_result') continue
          const toolUseId = asString(block.tool_use_id)
          if (!toolUseId) continue
          const existing = liveTools.get(toolUseId)
          if (!existing) continue
          const text = extractClaudeToolResultText(block.content)
          const updated: ExternalAgentToolCall = {
            ...existing,
            status: block.is_error === true ? 'failed' : 'completed',
            content:
              text && !existing.content.some((c) => c.type === 'diff')
                ? [...existing.content, { type: 'text', text: truncateText(text, MAX_TOOL_TEXT_CHARS) }]
                : existing.content
          }
          liveTools.set(toolUseId, updated)
          flushBuffered()
          emitNow({ tabId: params.tabId, kind: 'tool-call', toolCall: updated })
        }
        return
      }

      if (type === 'result') {
        flushBuffered()
        const isError = msg.is_error === true
        const subtype = asString(msg.subtype)
        const resultText = asString(msg.result)
        const turnUsage = mapClaudeUsageTotals(msg.usage)
        if (historyTurns.length > 0) {
          const last = historyTurns[historyTurns.length - 1]!
          historyTurns[historyTurns.length - 1] = {
            ...last,
            streaming: false,
            ...(turnUsage ? { usage: turnUsage } : {}),
            ...(isError && resultText ? { error: resultText } : {})
          }
        }

        if (turnUsage) {
          const prev = usage?.tokens
          const cumulative: ExternalAgentTokenTotals = prev
            ? {
                input: prev.input + turnUsage.input,
                cacheRead: prev.cacheRead + turnUsage.cacheRead,
                cacheWrite: prev.cacheWrite + turnUsage.cacheWrite,
                output: prev.output + turnUsage.output,
                total: prev.total + turnUsage.total
              }
            : turnUsage
          usage = {
            used: turnUsage.input + turnUsage.cacheRead + turnUsage.cacheWrite,
            size: usage?.size ?? 0,
            tokens: cumulative
          }
          emitNow({ tabId: params.tabId, kind: 'usage', usage })
        }

        void client
          .controlRequest({ subtype: 'get_context_usage' }, 4_000)
          .then((ctx) => {
            if (closed) return
            const parsed = parseClaudeContextUsage(ctx)
            if (parsed) {
              usage = { ...parsed, ...(usage?.tokens ? { tokens: usage.tokens } : {}) }
              emitNow({ tabId: params.tabId, kind: 'usage', usage })
            }
          })
          .catch(() => {})

        liveTools.clear()
        activeStreamBlocks.clear()
        streamedAssistantIds.clear()
        currentStreamMessageId = undefined

        const pending = activePrompt
        activePrompt = null
        if (pending) {
          if (pending.watchdog) clearTimeout(pending.watchdog)
          if (isError) {
            pending.reject(new Error(resultText || `Claude Code turn failed (${subtype || 'error'})`))
          } else {
            pending.resolve({
              stopReason: subtype === 'interrupted' ? 'cancelled' : 'end_turn',
              ...(turnUsage ? { usage: turnUsage } : {})
            })
          }
        }
      }
    }

    const client = new ClaudeStreamClient({
      file: params.binaryPath,
      args,
      cwd: params.cwd,
      env: withExternalToolEnv(sanitizedExternalEnv(), ownedToolSlot?.env),
      onMessage: handleMessage,
      onExit: ({ code, signal, stderr }) => {
        if (closed) return
        closed = true
        flushBuffered()
        pendingPermissions.clear()
        const detail = stderr.trim().split(/\r?\n/).slice(-3).join(' ')
        const reason = new Error(detail || `Claude Code exited unexpectedly (${code ?? signal ?? 'unknown'})`)
        if (activePrompt) {
          const pending = activePrompt
          activePrompt = null
          if (pending.watchdog) clearTimeout(pending.watchdog)
          pending.reject(reason)
        }
        ownedToolSlot?.revoke()
        params.callbacks.onExit(reason)
      }
    })

    let initResp: Record<string, unknown>
    try {
      initResp = await client.controlRequest({ subtype: 'initialize' }, INIT_TIMEOUT_MS)
    } catch (error) {
      await client.close().catch(() => {})
      throw error
    }

    const models = parseClaudeModels(initResp.models)
    const commands = parseClaudeCommands(initResp.commands, params.cwd)
    let selectedModel = restoredModel || models[0]?.value || 'default'
    let selectedEffort = restoredEffort || 'medium'
    let selectedMode = asString(initResp.current_permission_mode) || 'default'
    if (selectedMode !== 'default' && selectedMode !== 'acceptEdits' && selectedMode !== 'auto') {
      selectedMode = 'default'
    }

    const ctxResp = await client.controlRequest({ subtype: 'get_context_usage' }, 4_000).catch(() => null)
    const initialCtx = ctxResp ? parseClaudeContextUsage(ctxResp) : null
    if (initialCtx) {
      usage = { ...initialCtx, ...(usage?.tokens ? { tokens: usage.tokens } : {}) }
    }

    let configOptions = buildClaudeConfigOptions(models, selectedModel, selectedEffort, selectedMode, skipPermissions)
    const activeModelOpt = configOptions.find((o) => o.category === 'model')
    if (activeModelOpt) selectedModel = activeModelOpt.currentValue
    const activeEffortOpt = configOptions.find((o) => o.category === 'thought_level')
    if (activeEffortOpt) selectedEffort = activeEffortOpt.currentValue

    const initialArtifacts = extractExternalArtifacts(historyTurns, params.cwd)
    const initialTurnPage = sliceTailTurnPage(historyTurns, totalTurns, fullHistoryLoaded, fromResume)
    const snapshot = {
      externalSessionId: sessionId,
      title,
      configOptions,
      commands,
      usage,
      ...(initialArtifacts.length > 0 ? { artifacts: initialArtifacts } : {}),
      turnPage: initialTurnPage,
      ...(remoteUpdatedAt ? { remoteUpdatedAt } : {})
    }

    const ensureFullHistory = async (): Promise<void> => {
      if (fullHistoryLoaded) return
      const disk = await readClaudeSessionHistory(sessionId, params.cwd, params.claudeProjectsDir)
      if (disk) {
        historyTurns = reconcileReplayedTurns(historyTurns, disk.turns)
        totalTurns = historyTurns.length
        remoteUpdatedAt = disk.remoteUpdatedAt ?? remoteUpdatedAt
      }
      fullHistoryLoaded = true
    }

    const dispatchPrompt = async (
      payload: ExternalAgentPromptPayload,
      attempt: number
    ): Promise<{ stopReason?: string; usage?: ExternalAgentTokenTotals }> => {
      const displayText = formatPromptDisplayText(payload)
      const content =
        payload.images && payload.images.length > 0
          ? [
              ...payload.images.map((img) => ({
                type: 'image',
                source: { type: 'base64', media_type: img.mimeType, data: img.data }
              })),
              ...(displayText ? [{ type: 'text', text: displayText }] : [])
            ]
          : displayText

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
          watchdog: undefined as NodeJS.Timeout | undefined
        }
        activePrompt = state

        state.watchdog = setTimeout(() => {
          if (activePrompt !== state || state.sawActivity) return
          void client.controlRequest({ subtype: 'interrupt' }, STALL_CANCEL_GRACE_MS).catch(() => {})
          setTimeout(() => {
            if (activePrompt !== state) return
            activePrompt = null
            if (attempt === 0 && !closed && client.isAlive) {
              void dispatchPrompt(payload, 1).then(resolve, reject)
              return
            }
            reject(new Error('Claude Code did not respond within 90 seconds'))
          }, STALL_CANCEL_GRACE_MS)
        }, FIRST_RESPONSE_TIMEOUT_MS)

        void client
          .sendJson({
            type: 'user',
            message: { role: 'user', content },
            parent_tool_use_id: null,
            session_id: sessionId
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
      get externalSessionId() {
        return sessionId
      },
      snapshot,
      prompt(payload) {
        return dispatchPrompt(payload, 0)
      },
      async cancel() {
        for (const [reqId, entry] of pendingPermissions) {
          pendingPermissions.delete(reqId)
          client.sendControlResponse(entry.controlRequestId, {
            behavior: 'deny',
            message: 'Cancelled by user'
          })
          emitNow({ tabId: params.tabId, kind: 'permission-cleared', requestId: reqId })
        }
        await client.controlRequest({ subtype: 'interrupt' }, STALL_CANCEL_GRACE_MS).catch(() => {})
      },
      async setConfigOption(configId, value) {
        if (configId === 'model') {
          await client.controlRequest({ subtype: 'set_model', model: value }, CONTROL_TIMEOUT_MS)
          selectedModel = value
        } else if (configId === 'thought_level') {
          await client.controlRequest(
            { subtype: 'apply_flag_settings', settings: { effortLevel: value } },
            CONTROL_TIMEOUT_MS
          )
          selectedEffort = value
        } else if (configId === 'mode' && value !== EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE) {
          await client.controlRequest({ subtype: 'set_permission_mode', mode: value }, CONTROL_TIMEOUT_MS)
          selectedMode = value
        }
        configOptions = buildClaudeConfigOptions(models, selectedModel, selectedEffort, selectedMode, skipPermissions)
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
        if (optionId === 'allow' || optionId === 'allow_always') {
          client.sendControlResponse(entry.controlRequestId, {
            behavior: 'allow',
            updatedInput: entry.toolInput,
            ...(optionId === 'allow_always' && entry.suggestions
              ? { updatedPermissions: entry.suggestions }
              : {})
          })
        } else {
          client.sendControlResponse(entry.controlRequestId, {
            behavior: 'deny',
            message: 'User rejected permission request'
          })
        }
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
        remoteUpdatedAt =
          (await getClaudeSessionRemoteUpdatedAt(sessionId, params.cwd, params.claudeProjectsDir)) ?? remoteUpdatedAt
        return remoteUpdatedAt
      },
      async close() {
        if (closed) return
        closed = true
        flushBuffered()
        pendingPermissions.clear()
        if (activePrompt) {
          const pending = activePrompt
          activePrompt = null
          if (pending.watchdog) clearTimeout(pending.watchdog)
          pending.reject(new Error('External agent session closed'))
        }
        ownedToolSlot?.revoke()
        await client.close()
      }
    }
  } catch (error) {
    ownedToolSlot?.revoke()
    throw error
  }
}
