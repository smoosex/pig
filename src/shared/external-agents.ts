/**
 * Shared IPC contract for external CLI coding agents (e.g. Antigravity `agy`, and future Codex /
 * Claude Code providers). All UI controls are capability- and configOption-driven so adding new
 * providers does not require UI branching.
 */
import type { FileReadResult, FileStamp, FileWriteResult, FollowUpAction, PromptStreamingBehavior, SaveFileAsResult } from './api'
import type { PastedTextDisplayMetadata } from './pasted-text'

export const EXTERNAL_AGENT_PROVIDERS = ['agy', 'codex', 'claude'] as const
export type ExternalAgentProviderId = (typeof EXTERNAL_AGENT_PROVIDERS)[number]

/** Synthetic `mode` configOption value representing official `--dangerously-skip-permissions`. */
export const EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE = 'skip-permissions' as const

export type ExternalAgentViewMode = 'gui' | 'terminal'

export interface ExternalAgentCapabilities {
  gui: boolean
  terminal: boolean
  images: boolean
  fileContext: boolean
  slashCommands: boolean
  usage: boolean
  listHistory: boolean
  /** Supports launching with official `--dangerously-skip-permissions` when explicitly opted in. */
  skipPermissions?: boolean
  /** Supports read-only account quota inspection via official CLI subcommand (e.g. `agy usage --json`). */
  accountQuota?: boolean
  /** Supports branching into a new independent session from a settled reply (e.g. ACP `session/fork`). */
  fork?: boolean
}

export interface ExternalAgentProviderStatus {
  id: ExternalAgentProviderId
  name: string
  description: string
  installed: boolean
  binaryPath: string | null
  version: string | null
  customPath: string | null
  defaultMode: ExternalAgentViewMode
  skipPermissions: boolean
  builtinBrowser: boolean
  builtinTerminal: boolean
  capabilities: ExternalAgentCapabilities
  /** Recently observed model / thought-level choices cached by Pig for settings pickers. */
  cachedConfigOptions?: ExternalAgentConfigOption[]
  error?: string
}

export interface ExternalAgentProviderSettings {
  binaryPath?: string | null
  defaultMode?: ExternalAgentViewMode
  skipPermissions?: boolean
  builtinBrowser?: boolean
  builtinTerminal?: boolean
}

export interface ExternalAgentsSettings {
  providers: Partial<Record<ExternalAgentProviderId, ExternalAgentProviderSettings>>
}

export interface ExternalAgentProviderSettingsPatch {
  binaryPath?: string | null
  defaultMode?: ExternalAgentViewMode | null
  skipPermissions?: boolean | null
  builtinBrowser?: boolean | null
  builtinTerminal?: boolean | null
}

export interface ExternalAgentSessionSummary {
  provider: ExternalAgentProviderId
  sessionId: string
  cwd: string
  title: string
  updatedAt: string
}

export type ExternalAgentConfigCategory = 'model' | 'thought_level' | 'mode' | 'other'

export interface ExternalAgentConfigChoice {
  value: string
  name: string
  description?: string
}

export interface ExternalAgentConfigOption {
  id: string
  name: string
  category: ExternalAgentConfigCategory
  currentValue: string
  options: ExternalAgentConfigChoice[]
}

export type ExternalAgentCommandCategory = 'command' | 'skill' | 'prompt'
export type ExternalAgentCommandOrigin = 'provider' | 'shared'

export interface ExternalAgentCommand {
  name: string
  description: string
  inputHint?: string
  category?: ExternalAgentCommandCategory
  origin?: ExternalAgentCommandOrigin
}

export interface ExternalAgentTokenTotals {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  thought?: number
  total: number
}

export interface ExternalAgentUsage {
  used: number
  size: number
  /** Cumulative per-session token breakdown across turns settled in Pig. */
  tokens?: ExternalAgentTokenTotals
  /** Optional provider subscription tier label (e.g. `Google AI Ultra`). */
  tier?: string
}

export interface ExternalAgentQuotaBucket {
  id: string
  name: string
  window?: string
  /** Remaining quota fraction in `[0, 1]`. */
  remainingFraction: number
  resetTime?: string
}

export interface ExternalAgentQuotaGroup {
  name: string
  description?: string
  buckets: ExternalAgentQuotaBucket[]
}

export interface ExternalAgentAccountQuota {
  provider: ExternalAgentProviderId
  fetchedAt: number
  groups: ExternalAgentQuotaGroup[]
  error?: string
}

export type ExternalAgentToolKind =
  | 'read'
  | 'edit'
  | 'delete'
  | 'move'
  | 'search'
  | 'execute'
  | 'think'
  | 'fetch'
  | 'other'

export type ExternalAgentToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

export interface ExternalAgentToolLocation {
  path: string
  line?: number
}

export type ExternalAgentToolContent =
  | { type: 'text'; text: string }
  | { type: 'diff'; path: string; oldText?: string; newText: string }

export interface ExternalAgentToolCall {
  id: string
  name: string
  title: string
  kind: ExternalAgentToolKind
  status: ExternalAgentToolStatus
  locations?: ExternalAgentToolLocation[]
  inputText?: string
  content: ExternalAgentToolContent[]
}

export interface ExternalAgentPlanEntry {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  priority?: 'high' | 'medium' | 'low'
}

export interface ExternalAgentPermissionOption {
  optionId: string
  name: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | 'other'
}

export interface ExternalAgentPermissionRequest {
  requestId: string
  tabId: string
  toolCallId?: string
  title: string
  kind?: ExternalAgentToolKind
  description?: string
  locations?: ExternalAgentToolLocation[]
  options: ExternalAgentPermissionOption[]
}

export interface ExternalAgentPromptImage {
  data: string
  mimeType: string
}

export interface ExternalAgentPromptPayload {
  text: string
  images?: ExternalAgentPromptImage[]
  files?: string[]
}

export interface ExternalAgentQueuedItem {
  id: string
  text: string
}

export interface ExternalAgentSendResult {
  status: 'dispatched' | 'queued'
  queueId?: string
}

export type ExternalAgentConnectionState =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'running'
  | 'switching'
  | 'exited'
  | 'error'

export interface ExternalAgentArtifact {
  /** Normalized absolute path outside the workspace (e.g. an agent-created plan or report). */
  path: string
  /** Display filename (`plan.md`, `implementation_plan.md`, etc.). */
  name: string
  /** Whether the path came from a write/edit tool call or an explicit link in an assistant reply. */
  source: 'tool' | 'link'
  /** Most recent 0-based turn index that wrote or referenced this artifact. */
  turnIndex: number
}

export type ExternalAgentEvent =
  | {
      tabId: string
      kind: 'state'
      state: ExternalAgentConnectionState
      mode: ExternalAgentViewMode
      error?: string
      authRequired?: boolean
    }
  | { tabId: string; kind: 'session-meta'; title?: string; externalSessionId?: string; skipPermissions?: boolean }
  | { tabId: string; kind: 'user-chunk'; text: string; images?: ExternalAgentPromptImage[] }
  | { tabId: string; kind: 'thought-chunk'; text: string; messageId?: string }
  | { tabId: string; kind: 'text-chunk'; text: string; messageId?: string }
  | { tabId: string; kind: 'tool-call'; toolCall: ExternalAgentToolCall }
  | { tabId: string; kind: 'plan'; entries: ExternalAgentPlanEntry[] }
  | { tabId: string; kind: 'config-options'; options: ExternalAgentConfigOption[] }
  | { tabId: string; kind: 'commands'; commands: ExternalAgentCommand[] }
  | { tabId: string; kind: 'usage'; usage: ExternalAgentUsage }
  | { tabId: string; kind: 'artifacts'; artifacts: ExternalAgentArtifact[] }
  | { tabId: string; kind: 'artifact-changed'; path: string }
  | { tabId: string; kind: 'turn-complete'; stopReason?: string; error?: string; usage?: ExternalAgentTokenTotals }
  | { tabId: string; kind: 'queue-update'; steering: ExternalAgentQueuedItem[]; followUp: ExternalAgentQueuedItem[] }
  | { tabId: string; kind: 'queue-dispatched'; queueId: string; payload: ExternalAgentPromptPayload }
  | { tabId: string; kind: 'permission-request'; request: ExternalAgentPermissionRequest }
  | { tabId: string; kind: 'permission-cleared'; requestId: string }
  | { tabId: string; kind: 'terminal-output'; data: string }
  | { tabId: string; kind: 'terminal-exit'; exitCode: number; signal: number | null }
  | { tabId: string; kind: 'terminal-failed'; message: string }

export type ExternalAgentTurnBlock =
  | { kind: 'thought'; text: string; messageId?: string; startedAt?: number; endedAt?: number }
  | { kind: 'text'; text: string; messageId?: string }
  | { kind: 'tool'; toolCall: ExternalAgentToolCall }

export interface ExternalAgentTurn {
  id: string
  userText: string
  userImages?: ExternalAgentPromptImage[]
  /** Renderer-only inline chip display metadata for optimistic user bubbles. */
  userDisplay?: PastedTextDisplayMetadata
  optimistic?: boolean
  blocks: ExternalAgentTurnBlock[]
  plan?: ExternalAgentPlanEntry[]
  /** Per-turn token totals reported by the provider when settled in Pig (persisted in local snapshots). */
  usage?: ExternalAgentTokenTotals
  streaming: boolean
  startedAt?: number
  endedAt?: number
  error?: string
}

export interface ExternalAgentTurnSummary {
  id: string
  bytes: number
  hasImages: boolean
}

export interface ExternalAgentTurnPage {
  turns: ExternalAgentTurn[]
  /** Position of `turns[0]` in the full conversation (0 when the oldest turn is loaded). */
  startIndex: number
  /** Total turns known in the conversation. */
  totalTurns: number
  /** Whether older turns exist before `startIndex` (cached in main or loadable via `session/load`). */
  hasMore: boolean
  /** Compact minimap weights for the whole conversation when available (omitted on older page fetches). */
  summary?: ExternalAgentTurnSummary[]
  /** True when this page came from a resumed local snapshot rather than a full `session/load`. */
  fromResume?: boolean
}

export interface ExternalAgentSavedConfig {
  model?: string
  thoughtLevel?: string
}

export interface ExternalAgentSessionSnapshot {
  version: 1
  updatedAt: number
  /** Exact ISO `updatedAt` returned by provider `session/list` when this snapshot matched remote state. */
  remoteUpdatedAt?: string
  /** Full turn count when known (may exceed `turns.length` when tail-trimmed). */
  totalTurns?: number
  /** True when `turns` holds only a trailing suffix of the full conversation. */
  truncated?: boolean
  turns: ExternalAgentTurn[]
  configOptions: ExternalAgentConfigOption[]
  commands: ExternalAgentCommand[]
  usage: ExternalAgentUsage | null
  artifacts?: ExternalAgentArtifact[]
  /** Session-scoped model / thought-level choices explicitly selected by the user in Pig. */
  savedConfig?: ExternalAgentSavedConfig
}

export interface ExternalAgentOpenResult {
  tabId: string
  provider: ExternalAgentProviderId
  externalSessionId: string
  cwd: string
  title: string
  mode: ExternalAgentViewMode
  skipPermissions?: boolean
  configOptions: ExternalAgentConfigOption[]
  commands: ExternalAgentCommand[]
  usage: ExternalAgentUsage | null
  artifacts?: ExternalAgentArtifact[]
  /** Initial tail page of turns for GUI sessions (prevents multi-MB IPC replay transfers). */
  turnPage?: ExternalAgentTurnPage
  /** Exact ISO `updatedAt` of the remote session when known. */
  remoteUpdatedAt?: string
  /** True when a prompt queued during connection was dispatched immediately upon attach. */
  running?: boolean
  /** Any in-flight ACP permission requests already pending on this live session. */
  pendingPermissions?: ExternalAgentPermissionRequest[]
  authRequired?: boolean
}

export interface ExternalAgentTerminalSize {
  cols?: number
  rows?: number
}

export interface ExternalAgentsApi {
  listProviders: (refresh?: boolean) => Promise<ExternalAgentProviderStatus[]>
  probeProviderConfigOptions: (provider: ExternalAgentProviderId) => Promise<ExternalAgentConfigOption[]>
  updateProviderSettings: (
    provider: ExternalAgentProviderId,
    patch: ExternalAgentProviderSettingsPatch
  ) => Promise<ExternalAgentProviderStatus>
  warmProvider: (provider: ExternalAgentProviderId, skipPermissions?: boolean) => Promise<void>
  listSessions: (provider: ExternalAgentProviderId, cwd?: string) => Promise<ExternalAgentSessionSummary[]>
  getAccountQuota: (provider: ExternalAgentProviderId, refresh?: boolean) => Promise<ExternalAgentAccountQuota>
  createSession: (
    params: {
      provider: ExternalAgentProviderId
      cwd: string
      mode?: ExternalAgentViewMode
      skipPermissions?: boolean
    } & ExternalAgentTerminalSize
  ) => Promise<ExternalAgentOpenResult>
  openSession: (
    params: {
      tabId: string
      provider: ExternalAgentProviderId
      externalSessionId: string
      cwd: string
      mode: ExternalAgentViewMode
      skipPermissions?: boolean
    } & ExternalAgentTerminalSize
  ) => Promise<ExternalAgentOpenResult>
  getTurnWindow: (tabId: string, from: number, count: number) => Promise<ExternalAgentTurnPage>
  forkSession: (tabId: string, turnIndex: number) => Promise<ExternalAgentOpenResult>
  switchMode: (
    params: { tabId: string; mode: ExternalAgentViewMode } & ExternalAgentTerminalSize
  ) => Promise<ExternalAgentOpenResult>
  sendPrompt: (
    tabId: string,
    prompt: ExternalAgentPromptPayload,
    behavior?: PromptStreamingBehavior
  ) => Promise<ExternalAgentSendResult>
  queueAction: (
    tabId: string,
    queueId: string,
    action: FollowUpAction
  ) => Promise<ExternalAgentPromptPayload | null>
  cancelTurn: (tabId: string) => Promise<void>
  setConfigOption: (tabId: string, configId: string, value: string) => Promise<ExternalAgentConfigOption[]>
  replyPermission: (tabId: string, requestId: string, optionId: string | null) => Promise<void>
  terminalWrite: (tabId: string, data: string, binary?: boolean) => Promise<void>
  terminalResize: (tabId: string, cols: number, rows: number) => Promise<void>
  terminalAck: (tabId: string, length: number) => Promise<void>
  startLoginTerminal: (params: {
    tabId: string
    provider: ExternalAgentProviderId
    cwd: string
    cols: number
    rows: number
  }) => Promise<void>
  closeSession: (tabId: string) => Promise<void>
  readArtifact: (tabId: string, path: string) => Promise<FileReadResult>
  writeArtifact: (
    tabId: string,
    path: string,
    contents: string,
    options?: { expected?: FileStamp; overwrite?: boolean }
  ) => Promise<FileWriteResult>
  watchArtifact: (tabId: string, path: string) => Promise<void>
  unwatchArtifact: (tabId: string, path: string) => Promise<void>
  openArtifactExternally: (tabId: string, path: string) => Promise<void>
  revealArtifactExternally: (tabId: string, path: string) => Promise<void>
  saveArtifactAs: (tabId: string, path: string) => Promise<SaveFileAsResult>
  readSnapshot: (
    provider: ExternalAgentProviderId,
    externalSessionId: string
  ) => Promise<ExternalAgentSessionSnapshot | null>
  onEvent: (listener: (event: ExternalAgentEvent) => void) => () => void
}

export function isExternalAgentProviderId(value: unknown): value is ExternalAgentProviderId {
  return typeof value === 'string' && (EXTERNAL_AGENT_PROVIDERS as readonly string[]).includes(value)
}
