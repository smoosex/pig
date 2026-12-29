/**
 * Versioned `remote/v1` protocol and desktop IPC contracts for Pig's mobile companion.
 * Keeps mobile DTOs decoupled from Electron's full `window.api` so desktop refactors do not break iOS clients.
 */
import type { ThinkingLevel } from './api'
import type {
  BotActivityPhase,
  BotAvatarId,
  BotExecutorKind,
  BotMessageReaction,
  BotReplyReference,
  BotTaskLiveProgress,
  BotTaskMode,
  BotTaskStatus
} from './bot'
import type { WidgetAction, WidgetCardTone, WidgetField } from './widgets'

export const REMOTE_PROTOCOL_VERSION = 1 as const
export const REMOTE_PAIRING_SCHEME = 'pig'
export const REMOTE_PAIRING_HOST = 'pair'
export const REMOTE_DEFAULT_PORT = 19421
export const REMOTE_PAIRING_TTL_MS = 5 * 60 * 1000

// ---------------------------------------------------------------------------
// Desktop Settings & IPC Contracts
// ---------------------------------------------------------------------------

export type RemoteDevicePlatform = 'ios' | 'android' | 'other'

export interface RemoteDeviceInfo {
  deviceId: string
  deviceName: string
  platform: RemoteDevicePlatform
  pairedAt: number
  lastSeenAt: number
  connected: boolean
}

export interface RemotePairingInfo {
  pairId: string
  uri: string
  payload: RemotePairingPayload
  expiresAt: number
}

export interface RemoteStatus {
  enabled: boolean
  running: boolean
  keepAwake: boolean
  port: number
  hostId: string
  hostName: string
  endpoints: string[]
  relayUrl?: string
  devices: RemoteDeviceInfo[]
  activePairing: RemotePairingInfo | null
  error?: string
}

export interface RemoteSettingsPatch {
  enabled?: boolean
  keepAwake?: boolean
  hostName?: string
  relayUrl?: string | null
}

export interface RemoteApi {
  getStatus(): Promise<RemoteStatus>
  updateSettings(patch: RemoteSettingsPatch): Promise<RemoteStatus>
  createPairing(): Promise<RemotePairingInfo>
  cancelPairing(): Promise<RemoteStatus>
  revokeDevice(deviceId: string): Promise<RemoteStatus>
  onStatusChanged(listener: (status: RemoteStatus) => void): () => void
}

// ---------------------------------------------------------------------------
// Pairing QR Payload & URI Helpers (Node + Browser safe, zero Node imports)
// ---------------------------------------------------------------------------

export interface RemotePairingPayload {
  v: typeof REMOTE_PROTOCOL_VERSION
  hostId: string
  hostName: string
  hostPubKey: string
  endpoints: string[]
  relay?: string
  pairId: string
  pairSecret: string
  expiresAt: number
}

function utf8ToBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!)
  const b64 = typeof btoa === 'function'
    ? btoa(binary)
    : Buffer.from(bytes).toString('base64')
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlToUtf8(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/')
  const padLen = (4 - (normalized.length % 4)) % 4
  const padded = normalized + '='.repeat(padLen)
  if (typeof atob === 'function') {
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return new TextDecoder().decode(bytes)
  }
  return Buffer.from(padded, 'base64').toString('utf8')
}

export function encodePairingUri(payload: RemotePairingPayload): string {
  return `${REMOTE_PAIRING_SCHEME}://${REMOTE_PAIRING_HOST}?d=${utf8ToBase64Url(JSON.stringify(payload))}`
}

export function decodePairingUri(uri: string): RemotePairingPayload | null {
  try {
    const parsed = new URL(uri.trim())
    if (parsed.protocol !== `${REMOTE_PAIRING_SCHEME}:` || parsed.hostname !== REMOTE_PAIRING_HOST) {
      return null
    }
    const rawData = parsed.searchParams.get('d')
    if (!rawData) return null
    const raw = JSON.parse(base64UrlToUtf8(rawData)) as Record<string, unknown>
    if (
      raw.v !== REMOTE_PROTOCOL_VERSION ||
      typeof raw.hostId !== 'string' || !raw.hostId.trim() ||
      typeof raw.hostName !== 'string' || !raw.hostName.trim() ||
      typeof raw.hostPubKey !== 'string' || !raw.hostPubKey.trim() ||
      !Array.isArray(raw.endpoints) ||
      typeof raw.pairId !== 'string' || !raw.pairId.trim() ||
      typeof raw.pairSecret !== 'string' || !raw.pairSecret.trim() ||
      typeof raw.expiresAt !== 'number' || !Number.isFinite(raw.expiresAt)
    ) {
      return null
    }
    const endpoints = raw.endpoints.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    const relay = typeof raw.relay === 'string' && raw.relay.trim() ? raw.relay.trim() : undefined
    if (endpoints.length === 0 && !relay) return null
    return {
      v: REMOTE_PROTOCOL_VERSION,
      hostId: raw.hostId.trim(),
      hostName: raw.hostName.trim(),
      hostPubKey: raw.hostPubKey.trim(),
      endpoints,
      ...(relay ? { relay } : {}),
      pairId: raw.pairId.trim(),
      pairSecret: raw.pairSecret.trim(),
      expiresAt: raw.expiresAt
    }
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Outer Wire Frames (Handshake + Encrypted Application Envelope)
// ---------------------------------------------------------------------------

export interface RemotePairInitFrame {
  type: 'pair_init'
  v: typeof REMOTE_PROTOCOL_VERSION
  pairId: string
  deviceName: string
  platform: RemoteDevicePlatform
  /** Optional prior deviceId owned by the same physical device when re-pairing this host. */
  replaceDeviceId?: string
  clientPubKey: string
  clientEphPubKey: string
  clientNonce: string
  proof: string
}

export interface RemoteAuthInitFrame {
  type: 'auth_init'
  v: typeof REMOTE_PROTOCOL_VERSION
  deviceId: string
  clientEphPubKey: string
  clientNonce: string
  proof: string
}

export interface RemoteAuthOkFrame {
  type: 'auth_ok'
  v: typeof REMOTE_PROTOCOL_VERSION
  hostId: string
  hostName: string
  deviceId: string
  hostEphPubKey: string
  hostNonce: string
  hostProof: string
  sessionToken: string
}

export type RemoteAuthErrorCode =
  | 'UNSUPPORTED_VERSION'
  | 'INVALID_FRAME'
  | 'PAIRING_NOT_ACTIVE'
  | 'PAIRING_EXPIRED'
  | 'PAIRING_INVALID'
  | 'DEVICE_UNKNOWN'
  | 'DEVICE_REVOKED'
  | 'AUTH_FAILED'
  | 'NOT_AUTHENTICATED'

export interface RemoteAuthErrorFrame {
  type: 'auth_error'
  code: RemoteAuthErrorCode
  message: string
}

export interface RemoteEncryptedFrame {
  type: 'enc'
  seq: number
  /** Base64 encoded `ciphertext || 16-byte GCM authTag`. */
  ct: string
}

export type RemoteClientWireFrame = RemotePairInitFrame | RemoteAuthInitFrame | RemoteEncryptedFrame
export type RemoteServerWireFrame = RemoteAuthOkFrame | RemoteAuthErrorFrame | RemoteEncryptedFrame

// ---------------------------------------------------------------------------
// Projected Bot DTOs inside Encrypted Envelope
// ---------------------------------------------------------------------------

export interface RemoteMediaRef {
  id: string
  mimeType: string
  name?: string
  size?: number
}

export interface RemoteBotAttachment {
  name: string
  exists: boolean
  size?: number
  media?: RemoteMediaRef
}

export interface RemoteBotUiCard {
  id: string
  title: string
  description?: string
  tone?: WidgetCardTone
  hasHtml: boolean
  fields?: WidgetField[]
  submitLabel?: string
  actions?: WidgetAction[]
}

export type RemoteBotTimelineItem =
  | {
      id: string
      kind: 'user'
      text: string
      images?: RemoteMediaRef[]
      replyTo?: BotReplyReference
      reactions?: BotMessageReaction[]
      createdAt: number
    }
  | {
      id: string
      kind: 'assistant'
      messageType: 'text' | 'delivery' | 'attachment'
      content: string
      taskIds?: string[]
      attachments?: RemoteBotAttachment[]
      reactions?: BotMessageReaction[]
      createdAt: number
    }
  | {
      id: string
      kind: 'system_fallback'
      reason: 'no_message' | 'error' | 'delivery_fallback'
      text: string
      taskIds?: string[]
      retryable?: boolean
      createdAt: number
    }
  | {
      id: string
      kind: 'ui_card'
      card: RemoteBotUiCard
      createdAt: number
    }

export interface RemoteBotFileChangeSummary {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'renamed'
  added?: number
  removed?: number
}

export interface RemoteBotTaskReceipt {
  summary: string
  changedFiles: RemoteBotFileChangeSummary[]
  totalAdded: number
  totalRemoved: number
  errorCode?: string
  errorMessage?: string
  collectedAt: number
}

export interface RemoteBotTask {
  taskId: string
  title: string
  summary: string
  projectName: string
  branch?: string
  mode: BotTaskMode
  executor: BotExecutorKind
  status: BotTaskStatus
  latestReceipt?: RemoteBotTaskReceipt
  createdAt: number
  updatedAt: number
}

export type RemoteApprovalOptionKind =
  | 'allow_once'
  | 'allow_always'
  | 'reject_once'
  | 'reject_always'
  | 'other'

export interface RemoteApprovalOption {
  id: string
  label: string
  kind: RemoteApprovalOptionKind
}

export interface RemoteBotApproval {
  requestId: string
  sessionId: string
  source: 'pi' | 'external'
  title: string
  summary: string
  detail?: string
  taskId?: string
  taskTitle?: string
  projectName?: string
  executor?: BotExecutorKind
  options: RemoteApprovalOption[]
  allowReason?: boolean
  createdAt: number
}

export interface RemoteModelOption {
  provider: string
  providerName?: string
  id: string
  name: string
  reasoning: boolean
  thinkingLevels: ThinkingLevel[]
}

export interface RemoteBotControls {
  provider?: string
  providerName?: string
  modelId?: string
  modelName?: string
  thinkingLevel: ThinkingLevel
  thinkingLevels: ThinkingLevel[]
}

export interface RemoteBotStreamingReply {
  id: string
  messageType: 'text' | 'delivery' | 'attachment'
  content: string
  taskIds?: string[]
  createdAt: number
}

export interface RemoteBotSnapshot {
  eventCursor: number
  hostName: string
  avatar: BotAvatarId
  timeline: RemoteBotTimelineItem[]
  timelineStart: number
  timelineTotal: number
  tasks: RemoteBotTask[]
  taskProgress: Record<string, BotTaskLiveProgress>
  streaming: boolean
  activityPhase?: BotActivityPhase
  reportingTaskIds: string[]
  streamingReply: RemoteBotStreamingReply | null
  approvals: RemoteBotApproval[]
  controls: RemoteBotControls | null
}

export interface RemoteBotTimelinePage {
  items: RemoteBotTimelineItem[]
  start: number
  total: number
}

// ---------------------------------------------------------------------------
// Encrypted RPC Envelopes & Events
// ---------------------------------------------------------------------------

export interface RemoteSendMessageParams {
  text: string
  images?: { mimeType: string; data: string }[]
  replyTo?: BotReplyReference
}

export interface RemoteReplyApprovalParams {
  requestId: string
  sessionId: string
  source: 'pi' | 'external'
  choice: string | null
  reason?: string
}

export type RemoteRpcMethod =
  | 'bot.getSnapshot'
  | 'bot.getTimelinePage'
  | 'bot.sendMessage'
  | 'bot.toggleReaction'
  | 'bot.abort'
  | 'bot.retryLast'
  | 'bot.stopTask'
  | 'bot.replyApproval'
  | 'bot.listModels'
  | 'bot.setModel'
  | 'bot.setThinking'
  | 'bot.getMedia'

export type RemoteClientEnvelope =
  | { kind: 'req'; id: string; method: RemoteRpcMethod; params?: Record<string, unknown> }
  | { kind: 'ping'; ts: number }

export type RemoteBotEvent =
  | { type: 'timeline_item'; item: RemoteBotTimelineItem }
  | { type: 'timeline_replaced'; timeline: RemoteBotTimelineItem[] }
  | { type: 'reaction_updated'; messageId: string; reactions: BotMessageReaction[] }
  | { type: 'streaming_changed'; streaming: boolean; activityPhase?: BotActivityPhase; reportingTaskIds: string[] }
  | { type: 'activity_changed'; activityPhase: BotActivityPhase }
  | { type: 'reply_stream'; reply: RemoteBotStreamingReply | null }
  | { type: 'task_updated'; task: RemoteBotTask }
  | { type: 'task_progress_changed'; taskId: string; progress: BotTaskLiveProgress | null }
  | { type: 'tasks_replaced'; tasks: RemoteBotTask[] }
  | { type: 'approvals_changed'; approvals: RemoteBotApproval[] }
  | { type: 'controls_changed'; controls: RemoteBotControls | null }
  | { type: 'avatar_changed'; avatar: BotAvatarId }

export type RemoteServerEvent =
  | { kind: 'bot'; event: RemoteBotEvent }
  | { kind: 'host_status'; hostName: string; keepAwake: boolean }

export type RemoteServerEnvelope =
  | { kind: 'res'; id: string; ok: true; data?: unknown }
  | { kind: 'res'; id: string; ok: false; error: { code: string; message: string } }
  | { kind: 'event'; seq: number; event: RemoteServerEvent }
  | { kind: 'pong'; ts: number }
