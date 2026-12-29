/**
 * Pig Desktop Remote Gateway (`remote/v1`).
 *
 * Hosts an on-demand HTTP + RFC 6455 WebSocket server with application-layer E2EE (`crypto.ts`),
 * one-time QR pairing, persistent paired-device trust, encrypted Bot media serving, and a clean
 * projection adapter over `BotService`, `extension-ui` approvals, and the model catalog.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { basename, extname } from 'node:path'
import type { ModelCatalog, ScopedModelSettings, SessionControls, ThinkingLevel } from '../../shared/api'
import { isThinkingLevel } from '../../shared/api'
import { translate } from '../../shared/i18n'
import {
  DEFAULT_BOT_AVATAR,
  isBotReactionEmoji,
  type BotEvent,
  type BotImageAttachment,
  type BotMessageReaction,
  type BotMirroredApproval,
  type BotReactionEmoji,
  type BotReplyReference,
  type BotSnapshot,
  type BotTask,
  type BotTimelineItem,
  type BotTimelinePage
} from '../../shared/bot'
import {
  encodePairingUri,
  REMOTE_DEFAULT_PORT,
  REMOTE_PAIRING_TTL_MS,
  REMOTE_PROTOCOL_VERSION,
  type RemoteApprovalOption,
  type RemoteApprovalOptionKind,
  type RemoteAuthErrorCode,
  type RemoteAuthInitFrame,
  type RemoteBotApproval,
  type RemoteBotAttachment,
  type RemoteBotControls,
  type RemoteBotEvent,
  type RemoteBotSnapshot,
  type RemoteBotTask,
  type RemoteBotTimelineItem,
  type RemoteBotTimelinePage,
  type RemoteClientEnvelope,
  type RemoteDeviceInfo,
  type RemoteMediaRef,
  type RemoteModelOption,
  type RemotePairInitFrame,
  type RemotePairingInfo,
  type RemotePairingPayload,
  type RemoteReplyApprovalParams,
  type RemoteSendMessageParams,
  type RemoteServerEnvelope,
  type RemoteServerEvent,
  type RemoteSettingsPatch,
  type RemoteStatus
} from '../../shared/remote-protocol'
import { parseExternalAgentTabId } from '../../shared/tab-ids'
import type { PendingApprovalRecord } from '../extension-ui'
import {
  computeAuthInitProof,
  computeHostOkProof,
  computePairInitProof,
  deriveSessionKeys,
  encryptMediaBytes,
  generateX25519KeyPair,
  randomTokenBase64Url,
  RemoteSessionCipher,
  safeEqualBase64Url,
  x25519SharedSecret
} from './crypto'
import { BonjourAdvertiser, discoverRemoteEndpoints } from './network'
import { RemoteStore, type RemoteHostState, type StoredRemoteDevice } from './store'
import { acceptWebSocketUpgrade, type WsConnection } from './ws-server'

const MAX_MEDIA_ENTRIES = 500
const MAX_MEDIA_BYTES = 15 * 1024 * 1024
const MAX_UPLOAD_IMAGES = 6
const MAX_UPLOAD_IMAGE_BASE64_CHARS = 10 * 1024 * 1024
const HEARTBEAT_INTERVAL_MS = 25_000
const AUTH_HANDSHAKE_TIMEOUT_MS = 10_000

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.bmp': 'image/bmp'
}

export interface RemoteBotServiceLike {
  getSnapshot(): Promise<BotSnapshot>
  getTimelinePage(options: { before: number; limit?: number }): Promise<BotTimelinePage>
  sendMessage(input: {
    text: string
    images?: BotImageAttachment[]
    replyTo?: BotReplyReference
  }): Promise<BotTimelineItem>
  toggleUserReaction(messageId: string, emoji: BotReactionEmoji): Promise<BotMessageReaction[]>
  retryLastMessage(): Promise<BotTimelineItem | null>
  abortCurrentTurn(): Promise<void>
  stopTask(taskId: string): Promise<BotTask | null>
  setModel(provider: string, id: string): Promise<SessionControls | null>
  setThinking(level: ThinkingLevel): Promise<SessionControls | null>
  replyExternalApproval(tabId: string, requestId: string, optionId: string | null): Promise<void>
  subscribe(listener: (event: BotEvent) => void): () => void
}

export interface RemoteGatewayDeps {
  store?: RemoteStore
  getBotService?: () => Promise<RemoteBotServiceLike>
  listPendingApprovals?: () => Promise<PendingApprovalRecord[]>
  replyPendingApproval?: (id: string, value: string | null, reason?: string) => Promise<boolean>
  getModelCatalog?: () => Promise<ModelCatalog>
  getScopedModels?: () => Promise<ScopedModelSettings>
  discoverEndpoints?: (port: number) => string[]
  bindHost?: string
  advertiseBonjour?: boolean
  managePowerSave?: boolean
}

type MediaEntry =
  | { kind: 'inline'; mimeType: string; data: Buffer; name?: string }
  | { kind: 'file'; mimeType: string; path: string; name: string }

interface ActivePairing {
  pairId: string
  pairSecret: string
  expiresAt: number
  timer: ReturnType<typeof setTimeout>
}

interface AuthenticatedSession {
  id: string
  deviceId: string
  deviceName: string
  conn: WsConnection
  cipher: RemoteSessionCipher
  sessionToken: string
  sessionTokenBuf: Buffer
  eventSeq: number
  authenticatedAt: number
}

function imageMimeForPath(filePath: string): string | null {
  return IMAGE_MIME_BY_EXT[extname(filePath).toLowerCase()] ?? null
}

const ZH_REJECT_TOKENS = [translate('zh-CN', 'permissions.deny'), translate('zh-CN', 'common.cancel')]
const ZH_ALWAYS_TOKENS = [translate('zh-CN', 'permissions.allowSession')]
const ZH_ALLOW_TOKENS = [translate('zh-CN', 'permissions.allowOnce'), translate('zh-CN', 'longTerm.confirm')]

function classifyPiOptionKind(label: string, index: number, total: number): RemoteApprovalOptionKind {
  const lower = label.trim().toLowerCase()
  if (
    index === total - 1 &&
    (lower.includes('deny') ||
      lower.includes('reject') ||
      lower.includes('cancel') ||
      ZH_REJECT_TOKENS.some((tok) => lower.includes(tok)))
  ) {
    return 'reject_once'
  }
  if (
    lower.includes('always') ||
    lower.includes('session') ||
    lower.includes('project') ||
    ZH_ALWAYS_TOKENS.some((tok) => lower.includes(tok))
  ) {
    return 'allow_always'
  }
  if (
    lower.includes('allow') ||
    lower.includes('approve') ||
    lower.includes('yes') ||
    ZH_ALLOW_TOKENS.some((tok) => lower.includes(tok))
  ) {
    return 'allow_once'
  }
  if (index === total - 1 && total >= 2) return 'reject_once'
  if (index === 0) return 'allow_once'
  return 'other'
}

function projectControls(controls: SessionControls | null): RemoteBotControls | null {
  if (!controls) return null
  return {
    ...(controls.model?.provider ? { provider: controls.model.provider } : {}),
    ...(controls.model?.providerName ? { providerName: controls.model.providerName } : {}),
    ...(controls.model?.id ? { modelId: controls.model.id } : {}),
    ...(controls.model?.name ? { modelName: controls.model.name } : {}),
    thinkingLevel: controls.thinkingLevel,
    thinkingLevels: [...controls.thinkingLevels]
  }
}

function projectTask(task: BotTask): RemoteBotTask {
  return {
    taskId: task.taskId,
    title: task.title,
    summary: task.summary,
    projectName: basename(task.projectCwd) || task.projectCwd,
    ...(task.workspace.branch ? { branch: task.workspace.branch } : {}),
    mode: task.mode,
    executor: task.executor ?? 'pi',
    status: task.status,
    ...(task.latestReceipt
      ? {
          latestReceipt: {
            summary: task.latestReceipt.summary,
            changedFiles: task.latestReceipt.changedFiles.map((f) => ({
              path: f.path,
              status: f.status,
              ...(f.added !== undefined ? { added: f.added } : {}),
              ...(f.removed !== undefined ? { removed: f.removed } : {})
            })),
            totalAdded: task.latestReceipt.totalAdded,
            totalRemoved: task.latestReceipt.totalRemoved,
            ...(task.latestReceipt.errorCode ? { errorCode: task.latestReceipt.errorCode } : {}),
            ...(task.latestReceipt.errorMessage ? { errorMessage: task.latestReceipt.errorMessage } : {}),
            collectedAt: task.latestReceipt.collectedAt
          }
        }
      : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt
  }
}

function sanitizeReplyReference(raw: unknown): BotReplyReference | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id.trim()) return undefined
  if (r.kind !== 'user' && r.kind !== 'assistant') return undefined
  if (typeof r.excerpt !== 'string') return undefined
  const excerpt = r.excerpt.replace(/\s+/g, ' ').trim().slice(0, 400)
  if (!excerpt) return undefined
  return {
    id: r.id.trim(),
    kind: r.kind,
    excerpt,
    ...(r.partial === true ? { partial: true } : {})
  }
}

function validateRelayUrl(value: string): string {
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    throw new Error('Invalid relay URL')
  }
  if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') {
    throw new Error('Relay URL must use wss:// or ws://')
  }
  return parsed.toString().replace(/\/$/, '')
}

class MediaRegistry {
  private readonly entries = new Map<string, MediaEntry>()

  registerInline(key: string, mimeType: string, base64Data: string, name?: string): RemoteMediaRef {
    const id = createHash('sha256').update(`inline:${key}`).digest('hex').slice(0, 24)
    const data = Buffer.from(base64Data, 'base64')
    this.set(id, { kind: 'inline', mimeType, data, name })
    return { id, mimeType, ...(name ? { name } : {}), size: data.length }
  }

  registerFile(filePath: string, name: string, size?: number): RemoteMediaRef | undefined {
    const mimeType = imageMimeForPath(filePath)
    if (!mimeType) return undefined
    const id = createHash('sha256').update(`file:${filePath}`).digest('hex').slice(0, 24)
    this.set(id, { kind: 'file', mimeType, path: filePath, name })
    return { id, mimeType, name, ...(size !== undefined ? { size } : {}) }
  }

  get(id: string): MediaEntry | undefined {
    const found = this.entries.get(id)
    if (!found) return undefined
    // Refresh LRU position
    this.entries.delete(id)
    this.entries.set(id, found)
    return found
  }

  clear(): void {
    this.entries.clear()
  }

  private set(id: string, entry: MediaEntry): void {
    this.entries.delete(id)
    this.entries.set(id, entry)
    while (this.entries.size > MAX_MEDIA_ENTRIES) {
      const oldest = this.entries.keys().next().value
      if (!oldest) break
      this.entries.delete(oldest)
    }
  }
}

export class RemoteGateway {
  private readonly store: RemoteStore
  private readonly getBotService: () => Promise<RemoteBotServiceLike>
  private readonly listPendingApprovalsFn: () => Promise<PendingApprovalRecord[]>
  private readonly replyPendingApprovalFn: (id: string, value: string | null, reason?: string) => Promise<boolean>
  private readonly getModelCatalogFn: () => Promise<ModelCatalog>
  private readonly getScopedModelsFn: () => Promise<ScopedModelSettings>
  private readonly discoverEndpointsFn: (port: number) => string[]
  private readonly bindHost: string
  private readonly advertiseBonjour: boolean
  private readonly managePowerSave: boolean

  private readonly bonjour = new BonjourAdvertiser()
  private readonly media = new MediaRegistry()
  private readonly sessions = new Map<string, AuthenticatedSession>()
  private readonly statusListeners = new Set<(status: RemoteStatus) => void>()

  private server: Server | null = null
  private boundPort = 0
  private lastError: string | undefined
  private activePairing: ActivePairing | null = null
  private botUnsubscribe: (() => void) | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private powerSaveBlockerId: number | null = null
  private cachedTasks = new Map<string, BotTask>()
  private initialized = false
  private opQueue: Promise<unknown> = Promise.resolve()

  constructor(deps: RemoteGatewayDeps = {}) {
    this.store = deps.store ?? new RemoteStore()
    this.getBotService = deps.getBotService ?? (async () => (await import('../bot/service')).botService())
    this.listPendingApprovalsFn = deps.listPendingApprovals ?? (async () => (await import('../extension-ui')).listPendingApprovals())
    this.replyPendingApprovalFn = deps.replyPendingApproval ?? (async (id, value, reason) => (await import('../extension-ui')).replyPendingApproval(id, value, reason))
    this.getModelCatalogFn = deps.getModelCatalog ?? (async () => (await import('../pi/model-catalog')).currentModelCatalog())
    this.getScopedModelsFn = deps.getScopedModels ?? (async () => (await import('../pi/scoped-models')).getScopedModels())
    this.discoverEndpointsFn = deps.discoverEndpoints ?? discoverRemoteEndpoints
    this.bindHost = deps.bindHost ?? '0.0.0.0'
    this.advertiseBonjour = deps.advertiseBonjour ?? true
    this.managePowerSave = deps.managePowerSave ?? true
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opQueue.then(fn, fn)
    this.opQueue = next.then(() => undefined, () => undefined)
    return next
  }

  subscribeStatus(listener: (status: RemoteStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => { this.statusListeners.delete(listener) }
  }

  private async emitStatus(): Promise<void> {
    if (this.statusListeners.size === 0) return
    try {
      const status = await this.buildStatus()
      for (const listener of [...this.statusListeners]) {
        try { listener(status) } catch (error) { console.error('Remote status listener error:', error) }
      }
    } catch (error) {
      console.error('Failed to build remote status:', error)
    }
  }

  async initializeOnStartup(): Promise<void> {
    await this.enqueue(async () => {
      if (this.initialized) return
      this.initialized = true
      const state = await this.store.readState()
      if (state?.enabled) {
        await this.startServerLocked(state)
      }
    })
  }

  async getStatus(): Promise<RemoteStatus> {
    return this.enqueue(async () => this.buildStatus())
  }

  async updateSettings(patch: RemoteSettingsPatch): Promise<RemoteStatus> {
    return this.enqueue(async () => {
      const next = await this.store.updateState((current) => {
        const updated: RemoteHostState = { ...current }
        if (typeof patch.enabled === 'boolean') updated.enabled = patch.enabled
        if (typeof patch.keepAwake === 'boolean') updated.keepAwake = patch.keepAwake
        if (typeof patch.hostName === 'string') {
          const trimmed = patch.hostName.trim().slice(0, 64)
          if (!trimmed) throw new Error('Host name must not be empty')
          updated.hostName = trimmed
        }
        if (patch.relayUrl === null) {
          delete updated.relayUrl
        } else if (typeof patch.relayUrl === 'string') {
          updated.relayUrl = patch.relayUrl.trim() ? validateRelayUrl(patch.relayUrl) : undefined
        }
        return updated
      })

      if (next.enabled) {
        if (!this.server) {
          await this.startServerLocked(next)
        } else {
          await this.syncPowerSave(next.keepAwake)
          if (this.advertiseBonjour && this.boundPort > 0) {
            this.bonjour.start(next.hostName, this.boundPort, next.hostId)
          }
          this.broadcastEvent({ kind: 'host_status', hostName: next.hostName, keepAwake: next.keepAwake })
        }
      } else {
        await this.stopServerLocked()
      }

      const status = await this.buildStatus()
      void this.emitStatus()
      return status
    })
  }

  async createPairing(): Promise<RemotePairingInfo> {
    return this.enqueue(async () => {
      let state = await this.store.ensureState()
      if (!state.enabled) {
        state = await this.store.updateState((current) => ({ ...current, enabled: true }))
      }
      if (!this.server) {
        await this.startServerLocked(state)
      }
      this.clearPairingLocked()
      const pairId = randomBytes(12).toString('hex')
      const pairSecret = randomTokenBase64Url(32)
      const expiresAt = Date.now() + REMOTE_PAIRING_TTL_MS
      const timer = setTimeout(() => {
        if (this.activePairing?.pairId === pairId) {
          this.activePairing = null
          void this.emitStatus()
        }
      }, REMOTE_PAIRING_TTL_MS)
      timer.unref?.()
      this.activePairing = { pairId, pairSecret, expiresAt, timer }

      const info = this.buildPairingInfo(state, this.activePairing)
      void this.emitStatus()
      return info
    })
  }

  async cancelPairing(): Promise<RemoteStatus> {
    return this.enqueue(async () => {
      this.clearPairingLocked()
      const status = await this.buildStatus()
      void this.emitStatus()
      return status
    })
  }

  async revokeDevice(deviceId: string): Promise<RemoteStatus> {
    return this.enqueue(async () => {
      await this.store.removeDevice(deviceId)
      for (const session of [...this.sessions.values()]) {
        if (session.deviceId === deviceId) {
          session.conn.close(4003, 'Device revoked')
          this.sessions.delete(session.id)
        }
      }
      const status = await this.buildStatus()
      void this.emitStatus()
      return status
    })
  }

  async shutdown(): Promise<void> {
    await this.enqueue(async () => {
      await this.stopServerLocked()
    })
  }

  getListeningPort(): number {
    return this.boundPort
  }

  // -------------------------------------------------------------------------
  // Server Lifecycle
  // -------------------------------------------------------------------------

  private async startServerLocked(state: RemoteHostState): Promise<void> {
    if (this.server) return
    this.lastError = undefined

    const server = createServer((req, res) => {
      void this.handleHttpRequest(req, res)
    })

    server.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head)
    })

    const listenOn = (port: number): Promise<number> =>
      new Promise((resolve, reject) => {
        const onError = (error: NodeJS.ErrnoException) => {
          server.removeListener('listening', onListening)
          reject(error)
        }
        const onListening = () => {
          server.removeListener('error', onError)
          const addr = server.address() as AddressInfo | null
          resolve(addr?.port ?? port)
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(port, this.bindHost)
      })

    try {
      const requestedPort = state.port ?? REMOTE_DEFAULT_PORT
      try {
        this.boundPort = await listenOn(requestedPort)
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'EADDRINUSE' && requestedPort !== 0) {
          this.boundPort = await listenOn(0)
        } else {
          throw error
        }
      }
      this.server = server
      server.on('error', (error) => {
        this.lastError = error.message
        void this.emitStatus()
      })

      await this.ensureBotSubscribed()
      this.startHeartbeat()
      await this.syncPowerSave(state.keepAwake)
      if (this.advertiseBonjour) {
        this.bonjour.start(state.hostName, this.boundPort, state.hostId)
      }
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      try { server.close() } catch { /* ignore */ }
      this.server = null
      this.boundPort = 0
      throw error
    }
  }

  private async stopServerLocked(): Promise<void> {
    this.clearPairingLocked()
    this.bonjour.stop()
    this.stopHeartbeat()
    await this.syncPowerSave(false)

    if (this.botUnsubscribe) {
      this.botUnsubscribe()
      this.botUnsubscribe = null
    }
    for (const session of [...this.sessions.values()]) {
      session.conn.close(1001, 'Remote server stopped')
    }
    this.sessions.clear()
    this.media.clear()
    this.cachedTasks.clear()

    if (this.server) {
      const closing = this.server
      this.server = null
      this.boundPort = 0
      // Force-close lingering HTTP keep-alive or half-open sockets so stop never hangs the op queue.
      closing.closeIdleConnections?.()
      closing.closeAllConnections?.()
      await new Promise<void>((resolve) => {
        let settled = false
        const done = () => {
          if (settled) return
          settled = true
          clearTimeout(fallbackTimer)
          resolve()
        }
        const fallbackTimer = setTimeout(done, 1_000)
        fallbackTimer.unref?.()
        closing.close(done)
      })
    }
  }

  private clearPairingLocked(): void {
    if (this.activePairing) {
      clearTimeout(this.activePairing.timer)
      this.activePairing = null
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      for (const session of this.sessions.values()) {
        session.conn.sendPing()
      }
    }, HEARTBEAT_INTERVAL_MS)
    this.heartbeatTimer.unref?.()
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private async syncPowerSave(enabled: boolean): Promise<void> {
    if (!this.managePowerSave) return
    try {
      const { powerSaveBlocker } = await import('electron')
      if (!powerSaveBlocker) return
      if (enabled && this.powerSaveBlockerId === null) {
        this.powerSaveBlockerId = powerSaveBlocker.start('prevent-app-suspension')
      } else if (!enabled && this.powerSaveBlockerId !== null) {
        if (powerSaveBlocker.isStarted(this.powerSaveBlockerId)) {
          powerSaveBlocker.stop(this.powerSaveBlockerId)
        }
        this.powerSaveBlockerId = null
      }
    } catch {
      // Running outside Electron (e.g. unit tests).
    }
  }

  private async buildStatus(): Promise<RemoteStatus> {
    const state = await this.store.ensureState()
    const devices = await this.store.listDevices()
    const connectedIds = new Set([...this.sessions.values()].map((s) => s.deviceId))
    const endpoints = this.boundPort > 0 ? this.discoverEndpointsFn(this.boundPort) : []
    const deviceInfos: RemoteDeviceInfo[] = devices
      .map((d) => ({
        deviceId: d.deviceId,
        deviceName: d.deviceName,
        platform: d.platform,
        pairedAt: d.pairedAt,
        lastSeenAt: d.lastSeenAt,
        connected: connectedIds.has(d.deviceId)
      }))
      .sort((a, b) => Number(b.connected) - Number(a.connected) || b.lastSeenAt - a.lastSeenAt)

    return {
      enabled: state.enabled,
      running: this.server !== null && this.boundPort > 0,
      keepAwake: state.keepAwake,
      port: this.boundPort || state.port,
      hostId: state.hostId,
      hostName: state.hostName,
      endpoints,
      ...(state.relayUrl ? { relayUrl: state.relayUrl } : {}),
      devices: deviceInfos,
      activePairing: this.activePairing ? this.buildPairingInfo(state, this.activePairing) : null,
      ...(this.lastError ? { error: this.lastError } : {})
    }
  }

  private buildPairingInfo(state: RemoteHostState, pairing: ActivePairing): RemotePairingInfo {
    const endpoints = this.boundPort > 0 ? this.discoverEndpointsFn(this.boundPort) : []
    const payload: RemotePairingPayload = {
      v: REMOTE_PROTOCOL_VERSION,
      hostId: state.hostId,
      hostName: state.hostName,
      hostPubKey: state.hostPubKey,
      endpoints,
      ...(state.relayUrl ? { relay: state.relayUrl } : {}),
      pairId: pairing.pairId,
      pairSecret: pairing.pairSecret,
      expiresAt: pairing.expiresAt
    }
    return {
      pairId: pairing.pairId,
      uri: encodePairingUri(payload),
      payload,
      expiresAt: pairing.expiresAt
    }
  }

  // -------------------------------------------------------------------------
  // HTTP Endpoints (/v1/health, /v1/media/:mediaId)
  // -------------------------------------------------------------------------

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (req.method === 'GET' && url.pathname === '/v1/health') {
        const state = await this.store.ensureState()
        const body = JSON.stringify({
          ok: true,
          v: REMOTE_PROTOCOL_VERSION,
          hostId: state.hostId,
          hostName: state.hostName
        })
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(body)
        return
      }

      if (req.method === 'GET' && url.pathname.startsWith('/v1/media/')) {
        const mediaId = url.pathname.slice('/v1/media/'.length).trim()
        if (!/^[a-f0-9]{24}$/.test(mediaId)) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Invalid media id' }))
          return
        }
        const session = this.authenticateBearerSession(req)
        if (!session) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Unauthorized' }))
          return
        }
        const entry = this.media.get(mediaId)
        if (!entry) {
          res.writeHead(404, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Media not found' }))
          return
        }

        let rawBytes: Buffer
        if (entry.kind === 'inline') {
          rawBytes = entry.data
        } else {
          const info = await stat(entry.path)
          if (!info.isFile() || info.size > MAX_MEDIA_BYTES) {
            res.writeHead(413, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: 'Media file exceeds size limit' }))
            return
          }
          rawBytes = await readFile(entry.path)
        }

        const encrypted = encryptMediaBytes(session.cipher.mediaKey, mediaId, rawBytes)
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(encrypted.length),
          'Cache-Control': 'private, no-store',
          'X-Pig-Media-Enc': 'aes-256-gcm',
          'X-Pig-Media-Mime': entry.mimeType
        })
        res.end(encrypted)
        return
      }

      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Not found' }))
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
      }
      res.end(JSON.stringify({ error: 'Internal server error' }))
    }
  }

  private authenticateBearerSession(req: IncomingMessage): AuthenticatedSession | null {
    const auth = req.headers.authorization
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return null
    const token = auth.slice(7).trim()
    if (!token) return null
    const tokenBuf = Buffer.from(token, 'utf8')
    for (const session of this.sessions.values()) {
      if (
        session.sessionTokenBuf.length === tokenBuf.length &&
        timingSafeEqual(session.sessionTokenBuf, tokenBuf)
      ) {
        return session
      }
    }
    return null
  }

  // -------------------------------------------------------------------------
  // WebSocket Upgrade, E2EE Handshake & RPC Dispatch
  // -------------------------------------------------------------------------

  private handleUpgrade(req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer): void {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== '/v1/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    const conn = acceptWebSocketUpgrade(req, socket, head)
    if (!conn) return

    let session: AuthenticatedSession | null = null
    let authenticating = false
    const authTimer = setTimeout(() => {
      if (!session) {
        this.sendAuthError(conn, 'AUTH_FAILED', 'Handshake timed out')
        conn.close(4001, 'Handshake timeout')
      }
    }, AUTH_HANDSHAKE_TIMEOUT_MS)
    authTimer.unref?.()

    conn.setHandlers({
      onText: (rawText) => {
        void (async () => {
          let parsed: unknown
          try {
            parsed = JSON.parse(rawText)
          } catch {
            if (!session) {
              this.sendAuthError(conn, 'INVALID_FRAME', 'Malformed JSON frame')
              conn.close(4000, 'Malformed frame')
            }
            return
          }
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            if (!session) {
              this.sendAuthError(conn, 'INVALID_FRAME', 'Frame must be an object')
              conn.close(4000, 'Invalid frame')
            }
            return
          }

          if (!session) {
            if (authenticating) return
            authenticating = true
            try {
              session = await this.handleHandshake(conn, parsed as Record<string, unknown>)
              if (session) clearTimeout(authTimer)
            } finally {
              authenticating = false
            }
            return
          }

          await this.handleEncryptedFrame(session, parsed as Record<string, unknown>)
        })()
      },
      onClose: () => {
        clearTimeout(authTimer)
        if (session) {
          this.sessions.delete(session.id)
          session = null
          void this.emitStatus()
        }
      },
      onError: () => {
        clearTimeout(authTimer)
      }
    })
  }

  private sendAuthError(conn: WsConnection, code: RemoteAuthErrorCode, message: string): void {
    conn.sendText(JSON.stringify({ type: 'auth_error', code, message }))
  }

  private async handleHandshake(
    conn: WsConnection,
    frame: Record<string, unknown>
  ): Promise<AuthenticatedSession | null> {
    if (frame.v !== REMOTE_PROTOCOL_VERSION) {
      this.sendAuthError(conn, 'UNSUPPORTED_VERSION', 'Unsupported protocol version')
      conn.close(4000, 'Unsupported version')
      return null
    }

    const state = await this.store.ensureState()
    let device: StoredRemoteDevice
    let clientEphPubKey: string
    let clientNonce: string

    if (frame.type === 'pair_init') {
      const f = frame as unknown as RemotePairInitFrame
      if (
        typeof f.pairId !== 'string' ||
        typeof f.deviceName !== 'string' ||
        (f.platform !== 'ios' && f.platform !== 'android' && f.platform !== 'other') ||
        typeof f.clientPubKey !== 'string' ||
        typeof f.clientEphPubKey !== 'string' ||
        typeof f.clientNonce !== 'string' ||
        typeof f.proof !== 'string'
      ) {
        this.sendAuthError(conn, 'INVALID_FRAME', 'Invalid pair_init fields')
        conn.close(4000, 'Invalid pair_init')
        return null
      }

      const pairing = this.activePairing
      if (!pairing) {
        this.sendAuthError(conn, 'PAIRING_NOT_ACTIVE', 'No active pairing session on desktop')
        conn.close(4001, 'Pairing not active')
        return null
      }
      if (Date.now() > pairing.expiresAt) {
        this.clearPairingLocked()
        void this.emitStatus()
        this.sendAuthError(conn, 'PAIRING_EXPIRED', 'Pairing QR code has expired')
        conn.close(4001, 'Pairing expired')
        return null
      }
      if (f.pairId !== pairing.pairId) {
        this.sendAuthError(conn, 'PAIRING_INVALID', 'Pairing ID mismatch')
        conn.close(4001, 'Pairing mismatch')
        return null
      }

      const expectedProof = computePairInitProof({
        pairSecret: pairing.pairSecret,
        hostId: state.hostId,
        pairId: pairing.pairId,
        clientPubKey: f.clientPubKey,
        clientEphPubKey: f.clientEphPubKey,
        clientNonce: f.clientNonce
      })
      if (!safeEqualBase64Url(expectedProof, f.proof)) {
        this.sendAuthError(conn, 'PAIRING_INVALID', 'Invalid pairing proof')
        conn.close(4001, 'Pairing proof invalid')
        return null
      }

      // Single-use pairing token: consume immediately before persisting device.
      this.clearPairingLocked()
      const replaceDeviceId = typeof f.replaceDeviceId === 'string' && f.replaceDeviceId.trim()
        ? f.replaceDeviceId.trim()
        : undefined
      if (replaceDeviceId) {
        for (const existing of [...this.sessions.values()]) {
          if (existing.deviceId === replaceDeviceId) {
            existing.conn.close(1000, 'Device re-paired')
            this.sessions.delete(existing.id)
          }
        }
      }
      device = await this.store.addDevice({
        deviceName: f.deviceName,
        platform: f.platform,
        clientPubKey: f.clientPubKey,
        ...(replaceDeviceId ? { replaceDeviceId } : {})
      })
      clientEphPubKey = f.clientEphPubKey
      clientNonce = f.clientNonce
    } else if (frame.type === 'auth_init') {
      const f = frame as unknown as RemoteAuthInitFrame
      if (
        typeof f.deviceId !== 'string' ||
        typeof f.clientEphPubKey !== 'string' ||
        typeof f.clientNonce !== 'string' ||
        typeof f.proof !== 'string'
      ) {
        this.sendAuthError(conn, 'INVALID_FRAME', 'Invalid auth_init fields')
        conn.close(4000, 'Invalid auth_init')
        return null
      }
      const devices = await this.store.listDevices()
      const found = devices.find((d) => d.deviceId === f.deviceId)
      if (!found) {
        this.sendAuthError(conn, 'DEVICE_REVOKED', 'Device is not paired or has been revoked')
        conn.close(4003, 'Device revoked')
        return null
      }
      let dhStatic: Buffer
      try {
        dhStatic = x25519SharedSecret(state.hostPrivKey, found.clientPubKey)
      } catch {
        this.sendAuthError(conn, 'AUTH_FAILED', 'Invalid client key')
        conn.close(4001, 'Auth failed')
        return null
      }
      const expectedProof = computeAuthInitProof({
        staticSharedSecret: dhStatic,
        hostId: state.hostId,
        deviceId: found.deviceId,
        clientEphPubKey: f.clientEphPubKey,
        clientNonce: f.clientNonce
      })
      if (!safeEqualBase64Url(expectedProof, f.proof)) {
        this.sendAuthError(conn, 'AUTH_FAILED', 'Authentication proof verification failed')
        conn.close(4001, 'Auth failed')
        return null
      }
      device = found
      clientEphPubKey = f.clientEphPubKey
      clientNonce = f.clientNonce
      await this.store.touchDevice(device.deviceId)
    } else {
      this.sendAuthError(conn, 'NOT_AUTHENTICATED', 'Expected pair_init or auth_init')
      conn.close(4001, 'Not authenticated')
      return null
    }

    try {
      const hostEph = generateX25519KeyPair()
      const hostNonce = randomTokenBase64Url(16)
      const dhStatic = x25519SharedSecret(state.hostPrivKey, device.clientPubKey)
      const dhEphemeral = x25519SharedSecret(hostEph.privateKey, clientEphPubKey)
      const keys = deriveSessionKeys({
        dhStatic,
        dhEphemeral,
        clientNonce,
        hostNonce,
        hostId: state.hostId,
        deviceId: device.deviceId
      })
      const hostProof = computeHostOkProof({
        s2cKey: keys.s2cKey,
        hostId: state.hostId,
        deviceId: device.deviceId,
        clientEphPubKey,
        hostEphPubKey: hostEph.publicKey,
        clientNonce,
        hostNonce
      })
      const sessionToken = randomTokenBase64Url(32)
      const cipher = new RemoteSessionCipher(keys.s2cKey, 's2c', keys.c2sKey, 'c2s', keys.mediaKey)
      const session: AuthenticatedSession = {
        id: randomBytes(12).toString('hex'),
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        conn,
        cipher,
        sessionToken,
        sessionTokenBuf: Buffer.from(sessionToken, 'utf8'),
        eventSeq: 0,
        authenticatedAt: Date.now()
      }

      this.sessions.set(session.id, session)
      conn.sendText(
        JSON.stringify({
          type: 'auth_ok',
          v: REMOTE_PROTOCOL_VERSION,
          hostId: state.hostId,
          hostName: state.hostName,
          deviceId: device.deviceId,
          hostEphPubKey: hostEph.publicKey,
          hostNonce,
          hostProof,
          sessionToken
        })
      )
      void this.emitStatus()
      return session
    } catch (error) {
      this.sendAuthError(conn, 'AUTH_FAILED', error instanceof Error ? error.message : 'Key derivation failed')
      conn.close(4001, 'Key derivation failed')
      return null
    }
  }

  private async handleEncryptedFrame(
    session: AuthenticatedSession,
    frame: Record<string, unknown>
  ): Promise<void> {
    if (frame.type !== 'enc' || typeof frame.seq !== 'number' || typeof frame.ct !== 'string') {
      session.conn.close(4002, 'Expected encrypted frame')
      return
    }
    let envelope: RemoteClientEnvelope
    try {
      envelope = session.cipher.open<RemoteClientEnvelope>(frame.seq, frame.ct)
    } catch {
      session.conn.close(4002, 'Decryption or sequence verification failed')
      return
    }

    if (envelope.kind === 'ping') {
      this.sendEnvelope(session, { kind: 'pong', ts: envelope.ts })
      return
    }

    if (envelope.kind !== 'req' || typeof envelope.id !== 'string' || typeof envelope.method !== 'string') {
      return
    }

    try {
      const data = await this.dispatchRpc(envelope.method, envelope.params ?? {})
      this.sendEnvelope(session, { kind: 'res', id: envelope.id, ok: true, data })
    } catch (error) {
      const code = (error as { code?: string })?.code ?? 'RPC_ERROR'
      const message = error instanceof Error ? error.message : String(error)
      this.sendEnvelope(session, { kind: 'res', id: envelope.id, ok: false, error: { code, message } })
    }
  }

  private sendEnvelope(session: AuthenticatedSession, envelope: RemoteServerEnvelope): void {
    if (!session.conn.isOpen) return
    try {
      session.conn.sendText(JSON.stringify(session.cipher.seal(envelope)))
    } catch {
      // Ignore send races during close.
    }
  }

  private broadcastEvent(event: RemoteServerEvent): void {
    for (const session of this.sessions.values()) {
      session.eventSeq += 1
      this.sendEnvelope(session, { kind: 'event', seq: session.eventSeq, event })
    }
  }

  // -------------------------------------------------------------------------
  // Bot RPC Dispatch & Event Projection
  // -------------------------------------------------------------------------

  private async ensureBotSubscribed(): Promise<void> {
    if (this.botUnsubscribe) return
    const bot = await this.getBotService()
    if (this.botUnsubscribe) return
    this.botUnsubscribe = bot.subscribe((event) => {
      if (this.sessions.size === 0) return
      void this.projectBotEvent(event).then((projected) => {
        if (projected && this.sessions.size > 0) {
          this.broadcastEvent({ kind: 'bot', event: projected })
        }
      })
    })
  }

  private async dispatchRpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    const bot = await this.getBotService()
    switch (method) {
      case 'bot.getSnapshot': {
        const [snapshot, state] = await Promise.all([bot.getSnapshot(), this.store.ensureState()])
        this.cachedTasks = new Map(snapshot.tasks.map((t) => [t.taskId, t]))
        return await this.projectSnapshot(snapshot, state.hostName)
      }

      case 'bot.getTimelinePage': {
        const before = params.before
        const limit = params.limit
        if (typeof before !== 'number' || !Number.isInteger(before) || before < 0) {
          throw new Error('Invalid timeline before cursor')
        }
        if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 200)) {
          throw new Error('Invalid timeline limit')
        }
        const page = await bot.getTimelinePage({ before, ...(limit !== undefined ? { limit } : {}) })
        const projected: RemoteBotTimelinePage = {
          items: page.items.map((item) => this.projectTimelineItem(item)),
          start: page.start,
          total: page.total
        }
        return projected
      }

      case 'bot.sendMessage': {
        const p = params as unknown as RemoteSendMessageParams
        if (typeof p.text !== 'string') throw new Error('Message text must be a string')
        let images: BotImageAttachment[] | undefined
        if (Array.isArray(p.images) && p.images.length > 0) {
          if (p.images.length > MAX_UPLOAD_IMAGES) throw new Error(`Too many images (max ${MAX_UPLOAD_IMAGES})`)
          images = p.images.map((img) => {
            if (
              !img || typeof img !== 'object' ||
              typeof img.mimeType !== 'string' || !img.mimeType.startsWith('image/') ||
              typeof img.data !== 'string' || img.data.length === 0 || img.data.length > MAX_UPLOAD_IMAGE_BASE64_CHARS
            ) {
              throw new Error('Invalid image attachment')
            }
            return { mimeType: img.mimeType, data: img.data }
          })
        }
        const replyTo = sanitizeReplyReference(p.replyTo)
        const item = await bot.sendMessage({
          text: p.text,
          ...(images ? { images } : {}),
          ...(replyTo ? { replyTo } : {})
        })
        return { item: this.projectTimelineItem(item) }
      }

      case 'bot.toggleReaction': {
        const messageId = typeof params.messageId === 'string' ? params.messageId.trim() : ''
        if (!messageId) throw new Error('messageId is required')
        if (!isBotReactionEmoji(params.emoji)) throw new Error('Invalid reaction emoji')
        const reactions = await bot.toggleUserReaction(messageId, params.emoji)
        return { reactions }
      }

      case 'bot.abort': {
        await bot.abortCurrentTurn()
        return { ok: true }
      }

      case 'bot.retryLast': {
        const item = await bot.retryLastMessage()
        return { item: item ? this.projectTimelineItem(item) : null }
      }

      case 'bot.stopTask': {
        const taskId = typeof params.taskId === 'string' ? params.taskId.trim() : ''
        if (!taskId) throw new Error('taskId is required')
        const task = await bot.stopTask(taskId)
        return { task: task ? projectTask(task) : null }
      }

      case 'bot.replyApproval': {
        const p = params as unknown as RemoteReplyApprovalParams
        if (typeof p.requestId !== 'string' || !p.requestId.trim()) {
          throw new Error('requestId is required')
        }
        if (p.source !== 'pi' && p.source !== 'external') {
          throw new Error('Invalid approval source')
        }
        if (p.choice !== null && typeof p.choice !== 'string') {
          throw new Error('Invalid approval choice')
        }
        const reason = typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim().slice(0, 500) : undefined

        // Verify the approval actually belongs to Bot's mirrored approval set.
        const snapshot = await bot.getSnapshot()
        const matched = snapshot.approvals.find((a) => a.requestId === p.requestId)
        if (!matched) {
          return { resolved: false }
        }

        if (p.source === 'external' || matched.source === 'external') {
          const tabId = typeof p.sessionId === 'string' && parseExternalAgentTabId(p.sessionId)
            ? p.sessionId
            : matched.sessionId
          await bot.replyExternalApproval(tabId, p.requestId, p.choice)
          return { resolved: true }
        }

        const resolved = await this.replyPendingApprovalFn(p.requestId, p.choice, reason)
        return { resolved }
      }

      case 'bot.listModels': {
        const [catalog, scoped, snapshot] = await Promise.all([
          this.getModelCatalogFn(),
          this.getScopedModelsFn().catch(() => null),
          bot.getSnapshot()
        ])
        const models: RemoteModelOption[] = catalog.models.map((m) => ({
          provider: m.provider,
          ...(m.providerName ? { providerName: m.providerName } : {}),
          id: m.id,
          name: m.name,
          reasoning: m.reasoning,
          thinkingLevels: [...m.thinkingLevels]
        }))
        const hasScope = Boolean(scoped && scoped.patterns.length > 0)
        const scopedKeys = hasScope && scoped
          ? scoped.models.map((m) => `${m.provider}/${m.id}`)
          : []
        return { models, scopedKeys, hasScope, current: projectControls(snapshot.controls) }
      }

      case 'bot.setModel': {
        const provider = typeof params.provider === 'string' ? params.provider.trim() : ''
        const id = typeof params.id === 'string' ? params.id.trim() : ''
        if (!provider || !id) throw new Error('provider and id are required')
        const controls = await bot.setModel(provider, id)
        return { controls: projectControls(controls) }
      }

      case 'bot.setThinking': {
        if (!isThinkingLevel(params.level)) throw new Error('Invalid thinking level')
        const controls = await bot.setThinking(params.level)
        return { controls: projectControls(controls) }
      }

      case 'bot.getMedia': {
        const mediaId = typeof params.mediaId === 'string' ? params.mediaId.trim() : ''
        if (!/^[a-f0-9]{24}$/.test(mediaId)) throw new Error('Invalid media id')
        const entry = this.media.get(mediaId)
        if (!entry) throw Object.assign(new Error('Media not found'), { code: 'NOT_FOUND' })
        let rawBytes: Buffer
        if (entry.kind === 'inline') {
          rawBytes = entry.data
        } else {
          const info = await stat(entry.path)
          if (!info.isFile() || info.size > MAX_MEDIA_BYTES) {
            throw new Error('Media file exceeds size limit')
          }
          rawBytes = await readFile(entry.path)
        }
        return { mimeType: entry.mimeType, data: rawBytes.toString('base64') }
      }

      default:
        throw Object.assign(new Error(`Unknown RPC method: ${method}`), { code: 'METHOD_NOT_FOUND' })
    }
  }

  private async projectSnapshot(snapshot: BotSnapshot, hostName: string): Promise<RemoteBotSnapshot> {
    return {
      eventCursor: snapshot.eventCursor ?? 0,
      hostName,
      avatar: snapshot.state.avatar ?? DEFAULT_BOT_AVATAR,
      timeline: snapshot.timeline.map((item) => this.projectTimelineItem(item)),
      timelineStart: snapshot.timelineStart ?? 0,
      timelineTotal: snapshot.timelineTotal ?? snapshot.timeline.length,
      tasks: snapshot.tasks.map(projectTask),
      taskProgress: snapshot.taskProgress ?? {},
      streaming: snapshot.streaming,
      ...(snapshot.activityPhase ? { activityPhase: snapshot.activityPhase } : {}),
      reportingTaskIds: snapshot.reportingTaskIds ?? [],
      streamingReply: snapshot.streamingReply
        ? {
            id: snapshot.streamingReply.id,
            messageType: snapshot.streamingReply.messageType,
            content: snapshot.streamingReply.content,
            ...(snapshot.streamingReply.taskIds ? { taskIds: snapshot.streamingReply.taskIds } : {}),
            createdAt: snapshot.streamingReply.createdAt
          }
        : null,
      approvals: await this.projectApprovals(snapshot.approvals),
      controls: projectControls(snapshot.controls)
    }
  }

  private projectTimelineItem(item: BotTimelineItem): RemoteBotTimelineItem {
    switch (item.kind) {
      case 'user': {
        const images = item.images?.map((img, index) =>
          this.media.registerInline(`${item.id}:${index}`, img.mimeType, img.data)
        )
        return {
          id: item.id,
          kind: 'user',
          text: item.text,
          ...(images && images.length > 0 ? { images } : {}),
          ...(item.replyTo ? { replyTo: item.replyTo } : {}),
          ...(item.reactions && item.reactions.length > 0 ? { reactions: item.reactions } : {}),
          createdAt: item.createdAt
        }
      }
      case 'assistant': {
        const attachments: RemoteBotAttachment[] | undefined = item.attachments?.map((att) => {
          const media = att.exists ? this.media.registerFile(att.path, att.name, att.size) : undefined
          return {
            name: att.name,
            exists: att.exists,
            ...(att.size !== undefined ? { size: att.size } : {}),
            ...(media ? { media } : {})
          }
        })
        return {
          id: item.id,
          kind: 'assistant',
          messageType: item.messageType,
          content: item.content,
          ...(item.taskIds && item.taskIds.length > 0 ? { taskIds: item.taskIds } : {}),
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
          ...(item.reactions && item.reactions.length > 0 ? { reactions: item.reactions } : {}),
          createdAt: item.createdAt
        }
      }
      case 'system_fallback':
        return {
          id: item.id,
          kind: 'system_fallback',
          reason: item.reason,
          text: item.text,
          ...(item.taskIds && item.taskIds.length > 0 ? { taskIds: item.taskIds } : {}),
          ...(item.retryable !== undefined ? { retryable: item.retryable } : {}),
          createdAt: item.createdAt
        }
      case 'ui_card':
        return {
          id: item.id,
          kind: 'ui_card',
          card: {
            id: item.card.id,
            title: item.card.spec.title,
            ...(item.card.spec.description ? { description: item.card.spec.description } : {}),
            ...(item.card.spec.tone ? { tone: item.card.spec.tone } : {}),
            hasHtml: Boolean(item.card.spec.html),
            ...(item.card.spec.fields ? { fields: item.card.spec.fields } : {}),
            ...(item.card.spec.submitLabel ? { submitLabel: item.card.spec.submitLabel } : {}),
            ...(item.card.spec.actions ? { actions: item.card.spec.actions } : {})
          },
          createdAt: item.createdAt
        }
    }
  }

  private async projectApprovals(approvals: BotMirroredApproval[]): Promise<RemoteBotApproval[]> {
    const pendingById = new Map((await this.listPendingApprovalsFn()).map((r) => [r.id, r]))
    return approvals.map((a) => {
      const task = a.taskId ? this.cachedTasks.get(a.taskId) : undefined
      if (a.source === 'external' && a.externalRequest) {
        const req = a.externalRequest
        const locDetail = req.locations?.map((loc) => (loc.line ? `${loc.path}:${loc.line}` : loc.path)).join('\n')
        const detail = [req.description, locDetail].filter(Boolean).join('\n\n') || undefined
        return {
          requestId: a.requestId,
          sessionId: a.sessionId,
          source: 'external',
          title: req.title || a.kind || 'Permission required',
          summary: a.summary,
          ...(detail ? { detail } : {}),
          ...(a.taskId ? { taskId: a.taskId } : {}),
          ...(a.taskTitle ? { taskTitle: a.taskTitle } : {}),
          ...(a.projectName ? { projectName: a.projectName } : {}),
          ...(task?.executor ? { executor: task.executor } : {}),
          options: req.options.map((opt) => ({
            id: opt.optionId,
            label: opt.name,
            kind: opt.kind
          })),
          allowReason: false,
          createdAt: a.createdAt
        }
      }

      const pending = pendingById.get(a.requestId)
      const rawOptions = pending?.options ?? ['Allow once', 'Deny']
      const options: RemoteApprovalOption[] = rawOptions.map((label, index) => ({
        id: label,
        label,
        kind: classifyPiOptionKind(label, index, rawOptions.length)
      }))
      return {
        requestId: a.requestId,
        sessionId: a.sessionId,
        source: 'pi',
        title: pending?.title || a.kind || 'Permission required',
        summary: a.summary,
        ...(pending?.message && pending.message !== a.summary ? { detail: pending.message } : {}),
        ...(a.taskId ? { taskId: a.taskId } : {}),
        ...(a.taskTitle ? { taskTitle: a.taskTitle } : {}),
        ...(a.projectName ? { projectName: a.projectName } : {}),
        ...(task?.executor ? { executor: task.executor } : {}),
        options,
        allowReason: options.length >= 2,
        createdAt: a.createdAt
      }
    })
  }

  private async projectBotEvent(event: BotEvent): Promise<RemoteBotEvent | null> {
    switch (event.type) {
      case 'timeline_item':
        return { type: 'timeline_item', item: this.projectTimelineItem(event.item) }
      case 'timeline_replaced':
        return { type: 'timeline_replaced', timeline: event.timeline.map((item) => this.projectTimelineItem(item)) }
      case 'reaction_updated':
        return { type: 'reaction_updated', messageId: event.messageId, reactions: event.reactions }
      case 'streaming_changed':
        return {
          type: 'streaming_changed',
          streaming: event.streaming,
          ...(event.activityPhase ? { activityPhase: event.activityPhase } : {}),
          reportingTaskIds: event.reportingTaskIds ?? []
        }
      case 'activity_changed':
        return { type: 'activity_changed', activityPhase: event.activityPhase }
      case 'reply_stream':
        return {
          type: 'reply_stream',
          reply: event.reply
            ? {
                id: event.reply.id,
                messageType: event.reply.messageType,
                content: event.reply.content,
                ...(event.reply.taskIds ? { taskIds: event.reply.taskIds } : {}),
                createdAt: event.reply.createdAt
              }
            : null
        }
      case 'task_updated':
        this.cachedTasks.set(event.task.taskId, event.task)
        return { type: 'task_updated', task: projectTask(event.task) }
      case 'task_progress_changed':
        return { type: 'task_progress_changed', taskId: event.taskId, progress: event.progress }
      case 'tasks_replaced':
        this.cachedTasks = new Map(event.tasks.map((t) => [t.taskId, t]))
        return { type: 'tasks_replaced', tasks: event.tasks.map(projectTask) }
      case 'approvals_changed':
        return { type: 'approvals_changed', approvals: await this.projectApprovals(event.approvals) }
      case 'controls_changed':
        return { type: 'controls_changed', controls: projectControls(event.controls) }
      case 'state_changed':
        return event.state.avatar ? { type: 'avatar_changed', avatar: event.state.avatar } : null
      case 'peek':
      case 'permission_changed':
      case 'queued_reports_changed':
      case 'ui_card_stream':
        return null
    }
  }
}

let singleton: RemoteGateway | null = null

export function remoteGateway(): RemoteGateway {
  singleton ??= new RemoteGateway()
  return singleton
}

export async function initializeRemoteGateway(): Promise<void> {
  await remoteGateway().initializeOnStartup()
}

export async function shutdownRemoteGateway(): Promise<void> {
  if (!singleton) return
  await singleton.shutdown()
}
