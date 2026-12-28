/**
 * Provider and transport abstractions for external CLI agents (e.g. `agy`, future `codex` / `claude`).
 * Providers stay strictly on official public protocols and CLI flags — never reading third-party
 * credentials or internal databases directly.
 */
import type {
  ExternalAgentAccountQuota,
  ExternalAgentArtifact,
  ExternalAgentCapabilities,
  ExternalAgentCommand,
  ExternalAgentConfigOption,
  ExternalAgentEvent,
  ExternalAgentPromptPayload,
  ExternalAgentProviderId,
  ExternalAgentSessionSnapshot,
  ExternalAgentSessionSummary,
  ExternalAgentTokenTotals,
  ExternalAgentTurn,
  ExternalAgentTurnPage,
  ExternalAgentUsage
} from '../../shared/external-agents'

import type { ExternalToolEnv, ExternalToolSlot } from './tool-bridge'

export interface ExternalAgentBinaryResolution {
  binaryPath: string | null
  version: string | null
  error?: string
}

export interface ExternalAgentTerminalLaunchSpec {
  file: string
  args: string[]
  env: Record<string, string>
}

export interface ExternalAgentGuiSnapshot {
  externalSessionId: string
  title: string
  configOptions: ExternalAgentConfigOption[]
  commands: ExternalAgentCommand[]
  usage: ExternalAgentUsage | null
  artifacts?: ExternalAgentArtifact[]
  turnPage?: ExternalAgentTurnPage
  remoteUpdatedAt?: string
  authRequired?: boolean
}

export interface ExternalAgentGuiCallbacks {
  onEvent(event: ExternalAgentEvent): void
  onExit(reason?: Error): void
}

export interface ExternalAgentCarryOverHistory {
  turns: ExternalAgentTurn[]
  totalTurns: number
  fullHistoryLoaded: boolean
  title?: string
  commands: ExternalAgentCommand[]
  usage: ExternalAgentUsage | null
  artifacts?: ExternalAgentArtifact[]
  remoteUpdatedAt?: string
}

export interface ExternalAgentGuiHandle {
  readonly externalSessionId: string
  readonly snapshot: ExternalAgentGuiSnapshot
  prompt(payload: ExternalAgentPromptPayload): Promise<{ stopReason?: string; usage?: ExternalAgentTokenTotals }>
  cancel(): Promise<void>
  setConfigOption(configId: string, value: string): Promise<ExternalAgentConfigOption[]>
  replyPermission(requestId: string, optionId: string | null): void
  getTurnWindow(from: number, count: number, options?: { consumeSummary?: boolean }): Promise<ExternalAgentTurnPage>
  ensureFullHistory?(): Promise<void>
  getCachedHistory(): {
    turns: ExternalAgentTurn[]
    totalTurns: number
    fullHistoryLoaded: boolean
    remoteUpdatedAt?: string
  }
  refreshRemoteUpdatedAt(): Promise<string | undefined>
  close(): Promise<void>
}

export interface ExternalAgentProvider {
  readonly id: ExternalAgentProviderId
  readonly name: string
  readonly description: string
  readonly defaultBinaryName: string
  readonly capabilities: ExternalAgentCapabilities
  /** Fast synchronous executable lookup without spawning `--version`. */
  locateBinary?(customPath?: string | null): { binaryPath: string | null; error?: string }
  resolveBinary(customPath?: string | null, forceRefresh?: boolean): Promise<ExternalAgentBinaryResolution>
  warm?(
    binaryPath: string,
    appVersion: string,
    skipPermissions?: boolean,
    toolSlotFactory?: () => Promise<ExternalToolSlot | null>
  ): Promise<void>
  /** Retires resident daemons whose underlying binary changed or matches a replaced path. */
  drainStaleDaemons?(retiredBinaryPath?: string): void
  shutdown?(): Promise<void>
  listSessions(binaryPath: string, appVersion: string, cwd?: string): Promise<ExternalAgentSessionSummary[]>
  getAccountQuota?(binaryPath: string): Promise<ExternalAgentAccountQuota>
  createGuiSession(params: {
    tabId: string
    binaryPath: string
    cwd: string
    externalSessionId?: string
    /** When set, branches from an existing external session via ACP `session/fork` instead of creating or resuming. */
    forkFrom?: { sessionId: string; messageId?: string }
    appVersion: string
    /** Launch with official `--dangerously-skip-permissions` when explicitly opted in by the user. */
    skipPermissions?: boolean
    /** Optional Pig local snapshot used for `session/resume` freshness optimization. */
    cachedSnapshot?: ExternalAgentSessionSnapshot | null
    /** Optional live in-memory history transferred when re-attaching across daemons via `session/resume`. */
    carryOverHistory?: ExternalAgentCarryOverHistory
    /** Allow skipping full history replay via `session/resume` when snapshot matches remote state. */
    allowResume?: boolean
    /** Optional barrier awaited after protocol initialize and before `session/load` (e.g. PTY teardown). */
    beforeSessionLoad?: () => Promise<void>
    /** Allocates a per-session `pig-ctl` env slot (runs this session in an isolated warm-standby daemon). */
    toolSlotFactory?: () => Promise<ExternalToolSlot | null>
    /** Configures a claimed/created tool slot before the ACP session opens and optionally returns system-prompt guidance. */
    prepareToolSlot?: (slot: ExternalToolSlot) => { systemPromptAppend?: string }
    callbacks: ExternalAgentGuiCallbacks
  }): Promise<ExternalAgentGuiHandle>
  terminalLaunchSpec(params: {
    binaryPath: string
    cwd: string
    externalSessionId: string
    appVersion: string
    skipPermissions?: boolean
    model?: string
    thoughtLevel?: string
    toolEnv?: ExternalToolEnv
  }): ExternalAgentTerminalLaunchSpec
  loginLaunchSpec(params: {
    binaryPath: string
    cwd: string
    appVersion: string
  }): ExternalAgentTerminalLaunchSpec
}
