/**
 * Shared resident multiplexed ACP subprocess pool (`agy acp` and future ACP providers).
 * Amortizes the ~2.4s runtime/MCP cold-start tax to once per app run, routes `session/update`
 * notifications and permission requests by `sessionId`, and exposes idempotent pre-warming and
 * short-lived `updatedAt` lookup for `session/resume` freshness validation.
 */
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import type { ExternalAgentProviderId, ExternalAgentSessionSummary } from '../../../shared/external-agents'
import { sanitizedExternalEnv, withExternalToolEnv } from '../binary'
import type { ExternalToolEnv, ExternalToolSlot } from '../tool-bridge'
import { JsonRpcStdioClient } from './jsonrpc-stdio'

export function readBinaryStamp(binaryPath: string): string {
  try {
    const st = statSync(binaryPath)
    return `${st.ino}:${st.mtimeMs}:${st.size}`
  } catch {
    return ''
  }
}

const INIT_TIMEOUT_MS = 15_000
const LIST_TIMEOUT_MS = 15_000
const IDLE_TTL_MS = 10 * 60 * 1000
const MAX_PENDING_EARLY_NOTIFS_PER_SESSION = 16
const MAX_PENDING_EARLY_SESSIONS = 16
const DEFAULT_UPDATED_AT_CACHE_MS = 10_000

export interface AcpCapabilities {
  supportsResume: boolean
  supportsList: boolean
  supportsFork: boolean
  supportsSystemPromptAppend: boolean
}

export interface AcpSessionReceiver {
  onUpdate(rawParams: unknown): void
  onPermissionRequest(rawParams: unknown): Promise<unknown>
  onExit(reason?: Error): void
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function extractSessionId(rawParams: unknown): string {
  return asString(asRecord(rawParams)?.sessionId)
}

export class AcpDaemon {
  private readonly client: JsonRpcStdioClient
  private readonly receivers = new Map<string, AcpSessionReceiver>()
  private readonly pendingEarlyUpdates = new Map<string, unknown[]>()
  private readonly remoteUpdatedAt = new Map<string, { updatedAt: string; at: number }>()
  private initPromise: Promise<AcpCapabilities> | null = null
  private capabilities: AcpCapabilities | null = null
  private warmPromise: Promise<void> | null = null
  private inFlightList: Promise<ExternalAgentSessionSummary[]> | null = null
  private activeRequests = 0
  private warmed = false
  private draining = false
  private idleTimer: NodeJS.Timeout | null = null
  private closed = false

  constructor(
    readonly binaryPath: string,
    readonly args: readonly string[],
    private readonly appVersion: string,
    private readonly onDispose: () => void,
    readonly binaryStamp = readBinaryStamp(binaryPath),
    extraEnv?: ExternalToolEnv
  ) {
    this.client = new JsonRpcStdioClient({
      file: binaryPath,
      args: [...args],
      cwd: homedir() || process.cwd(),
      env: withExternalToolEnv(sanitizedExternalEnv(), extraEnv),
      onNotification: (method, params) => {
        if (method === 'session/update') this.routeUpdate(params)
      },
      onRequest: (method, params) => this.routeRequest(method, params),
      onExit: ({ code, signal, stderr }) => {
        this.closed = true
        this.clearIdleTimer()
        this.onDispose()
        const detail = stderr.trim().split(/\r?\n/).slice(-3).join(' ')
        const reason = new Error(detail || `ACP process exited unexpectedly (${code ?? signal ?? 'unknown'})`)
        const active = [...this.receivers.values()]
        this.receivers.clear()
        this.pendingEarlyUpdates.clear()
        for (const receiver of active) receiver.onExit(reason)
      }
    })
  }

  get isAlive(): boolean {
    return !this.closed && this.client.isAlive
  }

  async ensureInitialized(): Promise<AcpCapabilities> {
    if (this.capabilities) return this.capabilities
    if (!this.initPromise) {
      this.initPromise = this.client
        .request<unknown>(
          'initialize',
          {
            protocolVersion: 1,
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false
            },
            clientInfo: { name: 'Pig', version: this.appVersion }
          },
          INIT_TIMEOUT_MS
        )
        .then((res) => {
          const agentCaps = asRecord(asRecord(res)?.agentCapabilities)
          const sessionCaps =
            asRecord(agentCaps?.sessionCapabilities) ?? asRecord(agentCaps?.session_capabilities)
          const antigravityMeta = asRecord(asRecord(agentCaps?._meta)?.antigravity)
          const systemPromptMeta = asRecord(antigravityMeta?.systemPrompt)
          const caps: AcpCapabilities = {
            supportsResume: Boolean(sessionCaps && 'resume' in sessionCaps && sessionCaps.resume !== false),
            supportsList: Boolean(sessionCaps && 'list' in sessionCaps && sessionCaps.list !== false),
            supportsFork: Boolean(sessionCaps && 'fork' in sessionCaps && sessionCaps.fork !== false),
            supportsSystemPromptAppend: systemPromptMeta?.append === true
          }
          this.capabilities = caps
          return caps
        })
        .catch((error) => {
          this.initPromise = null
          throw error
        })
    }
    return this.initPromise
  }

  async request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    this.clearIdleTimer()
    this.activeRequests += 1
    try {
      await this.ensureInitialized()
      const result = await this.client.request<T>(method, params, timeoutMs)
      if (method.startsWith('session/')) this.warmed = true
      return result
    } finally {
      this.activeRequests = Math.max(0, this.activeRequests - 1)
      this.scheduleIdleIfEmpty()
    }
  }

  notify(method: string, params?: unknown): void {
    this.client.notify(method, params)
  }

  registerSession(sessionId: string, receiver: AcpSessionReceiver): void {
    this.clearIdleTimer()
    this.receivers.set(sessionId, receiver)
    const buffered = this.pendingEarlyUpdates.get(sessionId)
    if (buffered && buffered.length > 0) {
      this.pendingEarlyUpdates.delete(sessionId)
      for (const item of buffered) receiver.onUpdate(item)
    }
  }

  unregisterSession(sessionId: string, receiver: AcpSessionReceiver): void {
    if (this.receivers.get(sessionId) === receiver) {
      this.receivers.delete(sessionId)
    }
    this.pendingEarlyUpdates.delete(sessionId)
    this.scheduleIdleIfEmpty()
  }

  async listSessions(provider: ExternalAgentProviderId, cwd?: string): Promise<ExternalAgentSessionSummary[]> {
    if (!cwd && this.inFlightList) return this.inFlightList
    const run = (async () => {
      const response = await this.request<unknown>('session/list', cwd ? { cwd } : {}, LIST_TIMEOUT_MS)
      const sessions = asRecord(response)?.sessions
      if (!Array.isArray(sessions)) return []
      const now = Date.now()
      const out: ExternalAgentSessionSummary[] = []
      for (const item of sessions) {
        const rec = asRecord(item)
        if (!rec) continue
        const sessionId = asString(rec.sessionId)
        if (!sessionId) continue
        const updatedAt = asString(rec.updatedAt)
        if (updatedAt) this.remoteUpdatedAt.set(sessionId, { updatedAt, at: now })
        out.push({
          provider,
          sessionId,
          cwd: asString(rec.cwd),
          title: asString(rec.title) || sessionId.slice(0, 8),
          updatedAt
        })
      }
      return out
    })()
    if (!cwd) {
      this.inFlightList = run.finally(() => {
        if (this.inFlightList === run) this.inFlightList = null
      })
      return this.inFlightList
    }
    return run
  }

  getCachedRemoteUpdatedAt(sessionId: string, maxAgeMs = DEFAULT_UPDATED_AT_CACHE_MS): string | undefined {
    const cached = this.remoteUpdatedAt.get(sessionId)
    return cached && Date.now() - cached.at <= maxAgeMs ? cached.updatedAt : undefined
  }

  /**
   * Returns the remote session's exact ISO `updatedAt` timestamp (reusing a recent or in-flight
   * `session/list` entry when available, otherwise issuing a fast `session/list` on this daemon).
   */
  async getRemoteUpdatedAt(
    provider: ExternalAgentProviderId,
    sessionId: string,
    cwd?: string,
    maxAgeMs = DEFAULT_UPDATED_AT_CACHE_MS
  ): Promise<string | undefined> {
    const cached = this.getCachedRemoteUpdatedAt(sessionId, maxAgeMs)
    if (cached) return cached
    const pending = this.warmPromise ?? this.inFlightList
    if (pending) {
      await pending.catch(() => {})
      const afterPending = this.getCachedRemoteUpdatedAt(sessionId, maxAgeMs)
      if (afterPending) return afterPending
    }
    try {
      const items = await this.listSessions(provider, cwd)
      return items.find((item) => item.sessionId === sessionId)?.updatedAt || undefined
    } catch {
      return undefined
    }
  }

  /**
   * Idempotent background pre-warm: completes `initialize` and triggers one lightweight
   * `session/list` so subsequent session opens skip the ~2.4s runtime/MCP cold-start tax.
   */
  async warm(provider: ExternalAgentProviderId): Promise<void> {
    if (this.warmed) return
    if (!this.warmPromise) {
      this.warmPromise = (async () => {
        try {
          await this.ensureInitialized()
          await this.listSessions(provider)
        } catch {
          // Best-effort pre-warm; auth or transient errors surface when the user opens a session.
        } finally {
          this.warmPromise = null
        }
      })()
    }
    await this.warmPromise
  }

  /**
   * Stops accepting new sessions on this daemon (e.g. after the underlying CLI binary was upgraded).
   * Closes immediately when idle, or as soon as all active sessions & in-flight requests finish.
   */
  markDraining(): void {
    if (this.closed || this.draining) return
    this.draining = true
    this.clearIdleTimer()
    if (this.receivers.size === 0 && this.activeRequests === 0) {
      void this.close()
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.clearIdleTimer()
    this.onDispose()
    this.receivers.clear()
    this.pendingEarlyUpdates.clear()
    await this.client.close()
  }

  private routeUpdate(rawParams: unknown): void {
    const sid = extractSessionId(rawParams)
    if (sid) {
      const receiver = this.receivers.get(sid)
      if (receiver) {
        receiver.onUpdate(rawParams)
        return
      }
      // Buffer metadata updates arriving immediately before `session/new` returns its sessionId.
      let queue = this.pendingEarlyUpdates.get(sid)
      if (!queue) {
        if (this.pendingEarlyUpdates.size >= MAX_PENDING_EARLY_SESSIONS) {
          const oldest = this.pendingEarlyUpdates.keys().next().value
          if (oldest !== undefined) this.pendingEarlyUpdates.delete(oldest)
        }
        queue = []
        this.pendingEarlyUpdates.set(sid, queue)
      }
      if (queue.length < MAX_PENDING_EARLY_NOTIFS_PER_SESSION) queue.push(rawParams)
      return
    }
    if (this.receivers.size === 1) {
      const sole = this.receivers.values().next().value
      sole?.onUpdate(rawParams)
    }
  }

  private async routeRequest(method: string, rawParams: unknown): Promise<unknown> {
    if (method !== 'session/request_permission') {
      throw new Error(`Unsupported ACP client method: ${method}`)
    }
    const sid = extractSessionId(rawParams)
    const receiver =
      (sid ? this.receivers.get(sid) : undefined) ??
      (this.receivers.size === 1 ? this.receivers.values().next().value : undefined)
    if (!receiver) {
      return { outcome: { outcome: 'cancelled' } }
    }
    return receiver.onPermissionRequest(rawParams)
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
    if (this.idleTimer) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.receivers.size === 0 && this.activeRequests === 0) void this.close()
    }, IDLE_TTL_MS)
    this.idleTimer.unref()
  }
}

interface StandbyEntry {
  daemon: AcpDaemon
  slot: ExternalToolSlot
}

export class AcpDaemonPool {
  private readonly daemons = new Map<string, AcpDaemon>()
  private readonly drainingDaemons = new Set<AcpDaemon>()
  /** Single pre-warmed isolated daemon per `(binary, args)` carrying its own `pig-ctl` env slot. */
  private readonly standbys = new Map<string, StandbyEntry>()
  private readonly standbyInFlight = new Map<string, Promise<void>>()
  private readonly dedicated = new Set<AcpDaemon>()
  private generation = 0

  private keyOf(binaryPath: string, args: readonly string[]): string {
    return `${binaryPath}\0${args.join('\0')}`
  }

  private isStampCurrent(daemon: AcpDaemon): boolean {
    const currentStamp = readBinaryStamp(daemon.binaryPath)
    return !currentStamp || !daemon.binaryStamp || daemon.binaryStamp === currentStamp
  }

  private retireDaemon(key: string, daemon: AcpDaemon): void {
    if (this.daemons.get(key) === daemon) this.daemons.delete(key)
    if (!daemon.isAlive) return
    this.drainingDaemons.add(daemon)
    daemon.markDraining()
  }

  private discardStandby(key: string, entry: StandbyEntry): void {
    if (this.standbys.get(key) === entry) this.standbys.delete(key)
    entry.slot.revoke()
    void entry.daemon.close().catch(() => {})
  }

  acquire(binaryPath: string, args: readonly string[], appVersion: string): AcpDaemon {
    const key = this.keyOf(binaryPath, args)
    const existing = this.daemons.get(key)
    if (existing && existing.isAlive) {
      if (this.isStampCurrent(existing)) return existing
      this.retireDaemon(key, existing)
    }
    const currentStamp = readBinaryStamp(binaryPath)
    const daemon = new AcpDaemon(
      binaryPath,
      args,
      appVersion,
      () => {
        if (this.daemons.get(key) === daemon) this.daemons.delete(key)
        this.drainingDaemons.delete(daemon)
      },
      currentStamp
    )
    this.daemons.set(key, daemon)
    return daemon
  }

  /** Pre-warms at most one idle isolated daemon with a standby tool slot so the next GUI session opens at ~0ms. */
  async warmStandby(
    provider: ExternalAgentProviderId,
    binaryPath: string,
    args: readonly string[],
    appVersion: string,
    createSlot: () => Promise<ExternalToolSlot | null>
  ): Promise<void> {
    const key = this.keyOf(binaryPath, args)
    const existing = this.standbys.get(key)
    if (existing && existing.daemon.isAlive && this.isStampCurrent(existing.daemon)) return
    if (existing) this.discardStandby(key, existing)
    const inFlight = this.standbyInFlight.get(key)
    if (inFlight) return inFlight

    const gen = this.generation
    const run = (async () => {
      const slot = await createSlot()
      if (!slot) return
      if (this.generation !== gen) {
        slot.revoke()
        return
      }
      const currentStamp = readBinaryStamp(binaryPath)
      const entry: StandbyEntry = {
        slot,
        daemon: new AcpDaemon(
          binaryPath,
          args,
          appVersion,
          () => {
            this.dedicated.delete(entry.daemon)
            if (this.standbys.get(key) === entry) {
              this.standbys.delete(key)
              slot.revoke()
            }
          },
          currentStamp,
          slot.env
        )
      }
      try {
        await entry.daemon.warm(provider)
      } catch {
        // Best-effort pre-warm; publish below only if the daemon stayed alive.
      }
      if (this.generation !== gen || !entry.daemon.isAlive) {
        slot.revoke()
        void entry.daemon.close().catch(() => {})
        return
      }
      const prev = this.standbys.get(key)
      if (prev) this.discardStandby(key, prev)
      this.standbys.set(key, entry)
    })().finally(() => {
      if (this.standbyInFlight.get(key) === run) this.standbyInFlight.delete(key)
    })
    this.standbyInFlight.set(key, run)
    return run
  }

  /** Claims the warm standby daemon for exclusive single-session use, or spawns a fresh isolated daemon. */
  async claimDedicated(
    binaryPath: string,
    args: readonly string[],
    appVersion: string,
    createSlot: () => Promise<ExternalToolSlot | null>
  ): Promise<{ daemon: AcpDaemon; slot: ExternalToolSlot } | null> {
    const key = this.keyOf(binaryPath, args)
    const standby = this.standbys.get(key)
    if (standby) {
      this.standbys.delete(key)
      if (standby.daemon.isAlive && this.isStampCurrent(standby.daemon)) {
        this.dedicated.add(standby.daemon)
        return standby
      }
      standby.slot.revoke()
      void standby.daemon.close().catch(() => {})
    }
    const slot = await createSlot()
    if (!slot) return null
    const currentStamp = readBinaryStamp(binaryPath)
    const daemon = new AcpDaemon(
      binaryPath,
      args,
      appVersion,
      () => {
        this.dedicated.delete(daemon)
      },
      currentStamp,
      slot.env
    )
    this.dedicated.add(daemon)
    return { daemon, slot }
  }

  async closeDedicated(daemon: AcpDaemon): Promise<void> {
    this.dedicated.delete(daemon)
    await daemon.close()
  }

  /**
   * Retires daemons whose on-disk binary has changed (or disappeared), plus any daemons bound to a
   * retired custom binary path. Active sessions finish undisturbed; idle/standby daemons close immediately.
   */
  drainStale(retiredBinaryPath?: string): void {
    for (const [key, daemon] of [...this.daemons.entries()]) {
      if (!daemon.isAlive) {
        this.daemons.delete(key)
        continue
      }
      const pathRetired = Boolean(retiredBinaryPath && daemon.binaryPath === retiredBinaryPath)
      if (pathRetired || !this.isStampCurrent(daemon)) {
        this.retireDaemon(key, daemon)
      }
    }
    for (const [key, entry] of [...this.standbys.entries()]) {
      const pathRetired = Boolean(retiredBinaryPath && entry.daemon.binaryPath === retiredBinaryPath)
      if (!entry.daemon.isAlive || pathRetired || !this.isStampCurrent(entry.daemon)) {
        this.discardStandby(key, entry)
      }
    }
  }

  async closeAll(): Promise<void> {
    this.generation += 1
    const standbyEntries = [...this.standbys.values()]
    this.standbys.clear()
    for (const entry of standbyEntries) entry.slot.revoke()
    const all = new Set<AcpDaemon>([
      ...this.daemons.values(),
      ...this.drainingDaemons,
      ...this.dedicated,
      ...standbyEntries.map((entry) => entry.daemon)
    ])
    this.daemons.clear()
    this.drainingDaemons.clear()
    this.dedicated.clear()
    await Promise.allSettled([...all].map((daemon) => daemon.close()))
  }
}

export const sharedAcpDaemonPool = new AcpDaemonPool()
