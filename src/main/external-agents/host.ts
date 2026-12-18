/**
 * Host coordinator for external CLI agent sessions.
 * Owns window-to-tab membership, GUI ↔ terminal mutual-exclusion mode switching, isolated
 * `--dangerously-skip-permissions` transitions, subprocess/PTY teardown, and snapshot persistence.
 */
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { watch, type FSWatcher } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { FileReadResult, FileStamp, FileWriteResult, FollowUpAction, PromptStreamingBehavior } from '../../shared/api'
import type { ApprovalNotice } from '../approval-notification'
import type { ExternalAgentBookmarkMeta } from '../../shared/bookmarks'
import {
  EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE,
  type ExternalAgentAccountQuota,
  type ExternalAgentArtifact,
  type ExternalAgentConfigOption,
  type ExternalAgentConnectionState,
  type ExternalAgentEvent,
  type ExternalAgentOpenResult,
  type ExternalAgentPromptPayload,
  type ExternalAgentProviderId,
  type ExternalAgentProviderSettings,
  type ExternalAgentProviderSettingsPatch,
  type ExternalAgentProviderStatus,
  type ExternalAgentSavedConfig,
  type ExternalAgentSendResult,
  type ExternalAgentSessionSnapshot,
  type ExternalAgentSessionSummary,
  type ExternalAgentTurn,
  type ExternalAgentTurnPage,
  type ExternalAgentViewMode
} from '../../shared/external-agents'
import {
  externalPathComparisonKey,
  extractExternalTurnForkMessageId,
  formatPromptDisplayText,
  isSafeExternalArtifactPath
} from '../../shared/external-agents-reducer'
import { externalAgentTabId } from '../../shared/tab-ids'
import { openableLocalPath, readBoundedAbsoluteFile, writeBoundedAbsoluteFile } from '../files/file'
import { refreshSystemPath } from '../shell-env'
import { getExternalAgentProvider, listExternalAgentProviders } from './registry'
import { loadExternalAgentsSettings, updateExternalAgentProviderSettings } from './settings'
import { normalizeSavedConfig, readExternalAgentSnapshot, writeExternalAgentSnapshot } from './snapshots'
import { isAcpAuthError, sliceTailTurnPage } from './transports/acp-session'
import type { ExternalTerminalBridge } from './transports/terminal-bridge'
import type {
  ExternalAgentBinaryResolution,
  ExternalAgentCarryOverHistory,
  ExternalAgentGuiHandle,
  ExternalAgentGuiSnapshot,
  ExternalAgentProvider,
  ExternalAgentTerminalLaunchSpec
} from './types'

const DEFAULT_COLS = 120
const DEFAULT_ROWS = 36
const QUOTA_CACHE_TTL_MS = 60_000

export interface ExternalAgentWindow {
  isDestroyed(): boolean
  webContents: { send(channel: 'external-agent:event', event: ExternalAgentEvent): void }
}

export interface ExternalAgentNotificationHooks {
  notifyCompletion(
    sessionId: string,
    win: ExternalAgentWindow,
    signal: AbortSignal,
    content: { title: string; reply: string }
  ): Promise<void>
  trackApproval(sessionId: string, win: ExternalAgentWindow, notice: ApprovalNotice): void
  retireApproval(sessionId: string, id: string): void
  clearApprovals(sessionId: string): void
}

function isBrowserWindowLike(win: ExternalAgentWindow): win is BrowserWindow {
  return typeof (win as Partial<BrowserWindow>).isFocused === 'function'
}

let approvalModulePromise: Promise<typeof import('../approval-notification')> | undefined
function withApprovalModule(run: (mod: typeof import('../approval-notification')) => void): void {
  approvalModulePromise ??= import('../approval-notification')
  void approvalModulePromise.then(run).catch((error: unknown) => {
    console.error('Could not update approval notifications:', error)
  })
}

const defaultNotificationHooks: ExternalAgentNotificationHooks = {
  async notifyCompletion(sessionId, win, signal, content) {
    if (!isBrowserWindowLike(win)) return
    const { sendCompletionNotification } = await import('../completion-notification')
    await sendCompletionNotification(sessionId, win, signal, content)
  },
  trackApproval(sessionId, win, notice) {
    if (!isBrowserWindowLike(win)) return
    withApprovalModule((mod) => mod.trackApproval(sessionId, win, notice))
  },
  retireApproval(sessionId, id) {
    withApprovalModule((mod) => mod.retireApproval(sessionId, id))
  },
  clearApprovals(sessionId) {
    withApprovalModule((mod) => mod.clearApprovals(sessionId))
  }
}

interface ArtifactWatchEntry {
  refs: number
  watcher: FSWatcher
  timer: ReturnType<typeof setTimeout> | null
}

interface QueuedExternalPrompt {
  id: string
  payload: ExternalAgentPromptPayload
}

interface ManagedSession {
  tabId: string
  win: ExternalAgentWindow
  provider: ExternalAgentProvider
  externalSessionId: string
  cwd: string
  title: string
  mode: ExternalAgentViewMode
  skipPermissions: boolean
  state: ExternalAgentConnectionState
  guiHandle: ExternalAgentGuiHandle | null
  /** True when the tab was created purely to run an interactive login flow before an external session exists. */
  loginOnly: boolean
  busyOp: boolean
  /** True while the initial GUI ACP connection is in flight so early prompts can queue cleanly. */
  connectingGui: boolean
  /** True while migrating the session across isolated normal / `--dangerously-skip-permissions` daemons. */
  switchingPermissions: boolean
  /** True while a live ACP `session/prompt` request is currently executing on `guiHandle`. */
  promptInFlight: boolean
  /** High-priority steering queue: interrupts the active turn via `session/cancel` and dispatches next. */
  steeringQueue: QueuedExternalPrompt[]
  /** Regular follow-up queue: drains FIFO after each turn settles normally. */
  followUpQueue: QueuedExternalPrompt[]
  /** True when `session/cancel` was sent to interrupt for a queued steer (so settlement dispatches the steer). */
  steerInterrupting: boolean
  /** True when the user explicitly clicked Stop so settlement pauses auto-draining queued prompts. */
  userCancelled: boolean
  /** Session-scoped model / thought-level overrides explicitly chosen by the user in Pig. */
  savedConfig: ExternalAgentSavedConfig
  /** Normalized out-of-workspace document paths explicitly created/referenced by this session (main-owned allowlist). */
  allowedArtifacts: Set<string>
  /** Active single-file disk watchers for open `external-doc` tabs belonging to this session. */
  artifactWatches: Map<string, ArtifactWatchEntry>
  /** Aborts any in-flight async completion notification check on next turn, mode switch, exit, or close. */
  notificationAbort?: AbortController
}

const THOUGHT_LEVEL_ORDER = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

function resolveThoughtChoice(option: ExternalAgentConfigOption, desired: string): string | null {
  if (option.options.some((c) => c.value === desired)) return desired
  const targetRank = THOUGHT_LEVEL_ORDER.indexOf(desired as (typeof THOUGHT_LEVEL_ORDER)[number])
  if (targetRank < 0) return null
  let bestLower: { value: string; rank: number } | null = null
  let bestNearest: { value: string; dist: number } | null = null
  for (const choice of option.options) {
    const rank = THOUGHT_LEVEL_ORDER.indexOf(choice.value as (typeof THOUGHT_LEVEL_ORDER)[number])
    if (rank < 0) continue
    if (rank <= targetRank && (!bestLower || rank > bestLower.rank)) {
      bestLower = { value: choice.value, rank }
    }
    const dist = Math.abs(rank - targetRank)
    if (!bestNearest || dist < bestNearest.dist) {
      bestNearest = { value: choice.value, dist }
    }
  }
  return bestLower?.value ?? bestNearest?.value ?? null
}

function decorateConfigOptions(
  provider: ExternalAgentProvider,
  options: ExternalAgentConfigOption[],
  skipPermissions: boolean
): ExternalAgentConfigOption[] {
  if (!provider.capabilities.skipPermissions || options.length === 0) return options
  return options.map((opt) => {
    if (opt.category !== 'mode') return opt
    const hasSkip = opt.options.some((choice) => choice.value === EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE)
    const choices = hasSkip
      ? opt.options
      : [
          ...opt.options,
          {
            value: EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE,
            name: 'Skip permissions',
            description: 'Auto-approve all tool permission requests without prompting (--dangerously-skip-permissions).'
          }
        ]
    return {
      ...opt,
      currentValue: skipPermissions ? EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE : opt.currentValue,
      options: choices
    }
  })
}

function normalizeCwdKey(dir: string): string {
  try { return realpathSync(dir) } catch { return resolve(dir) }
}

function toProviderStatus(
  provider: ExternalAgentProvider,
  pref: ExternalAgentProviderSettings | undefined,
  resolved: ExternalAgentBinaryResolution
): ExternalAgentProviderStatus {
  return {
    id: provider.id,
    name: provider.name,
    description: provider.description,
    installed: Boolean(resolved.binaryPath),
    binaryPath: resolved.binaryPath,
    version: resolved.version,
    customPath: pref?.binaryPath ?? null,
    defaultMode: pref?.defaultMode ?? 'gui',
    skipPermissions: Boolean(pref?.skipPermissions),
    capabilities: provider.capabilities,
    ...(resolved.error ? { error: resolved.error } : {})
  }
}

export class ExternalAgentHost {
  private readonly sessions = new Map<string, ManagedSession>()
  private readonly quotaCache = new Map<ExternalAgentProviderId, ExternalAgentAccountQuota>()
  private readonly quotaInFlight = new Map<ExternalAgentProviderId, Promise<ExternalAgentAccountQuota>>()
  private shuttingDown = false

  constructor(
    private readonly terminalBridge: ExternalTerminalBridge,
    private readonly appVersion: string,
    private readonly notifications: ExternalAgentNotificationHooks = defaultNotificationHooks
  ) {}

  async listProviders(refresh = false): Promise<ExternalAgentProviderStatus[]> {
    if (refresh) await refreshSystemPath()
    const settings = await loadExternalAgentsSettings()
    return Promise.all(
      listExternalAgentProviders().map(async (provider) => {
        const pref = settings.providers[provider.id]
        const resolved = await provider.resolveBinary(pref?.binaryPath, refresh)
        return toProviderStatus(provider, pref, resolved)
      })
    )
  }

  async updateProviderSettings(
    providerId: ExternalAgentProviderId,
    patch: ExternalAgentProviderSettingsPatch
  ): Promise<ExternalAgentProviderStatus> {
    const provider = getExternalAgentProvider(providerId)
    const settings = await updateExternalAgentProviderSettings(providerId, patch)
    const pref = settings.providers[providerId]
    const resolved = await provider.resolveBinary(pref?.binaryPath, true)
    return toProviderStatus(provider, pref, resolved)
  }

  async warmProvider(providerId: ExternalAgentProviderId, skipPermissions?: boolean): Promise<void> {
    if (this.shuttingDown) return
    const provider = getExternalAgentProvider(providerId)
    if (!provider.warm) return
    const pref = (await loadExternalAgentsSettings()).providers[provider.id]
    const located = provider.locateBinary
      ? provider.locateBinary(pref?.binaryPath)
      : await provider.resolveBinary(pref?.binaryPath)
    if (!located.binaryPath) return
    const skip = Boolean(
      provider.capabilities.skipPermissions && (skipPermissions ?? pref?.skipPermissions ?? false)
    )
    await provider.warm(located.binaryPath, this.appVersion, skip)
  }

  async listSessions(providerId: ExternalAgentProviderId, cwd?: string): Promise<ExternalAgentSessionSummary[]> {
    const { provider, binaryPath } = await this.resolveProviderBinary(providerId)
    const items = await provider.listSessions(binaryPath, this.appVersion, cwd)
    return items
      .map((item) => ({ ...item, cwd: item.cwd ? normalizeCwdKey(item.cwd) : '' }))
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
  }

  async getAccountQuota(providerId: ExternalAgentProviderId, refresh = false): Promise<ExternalAgentAccountQuota> {
    if (!refresh) {
      const cached = this.quotaCache.get(providerId)
      if (cached && !cached.error && Date.now() - cached.fetchedAt < QUOTA_CACHE_TTL_MS) return cached
    }
    const existing = this.quotaInFlight.get(providerId)
    if (existing) return existing
    const promise = (async (): Promise<ExternalAgentAccountQuota> => {
      const { provider, binaryPath } = await this.resolveProviderBinary(providerId)
      if (!provider.getAccountQuota) {
        return { provider: providerId, fetchedAt: Date.now(), groups: [] }
      }
      const quota = await provider.getAccountQuota(binaryPath)
      if (!quota.error) this.quotaCache.set(providerId, quota)
      return quota
    })().finally(() => {
      this.quotaInFlight.delete(providerId)
    })
    this.quotaInFlight.set(providerId, promise)
    return promise
  }

  async createSession(
    win: ExternalAgentWindow,
    params: {
      provider: ExternalAgentProviderId
      cwd: string
      mode?: ExternalAgentViewMode
      skipPermissions?: boolean
      cols?: number
      rows?: number
    }
  ): Promise<ExternalAgentOpenResult> {
    if (this.shuttingDown) throw new Error('External agent host is shutting down')
    const { provider, pref, binaryPath } = await this.resolveProviderBinary(params.provider)
    const targetMode: ExternalAgentViewMode = params.mode ?? pref?.defaultMode ?? 'gui'
    const skipPermissions = Boolean(
      provider.capabilities.skipPermissions && (params.skipPermissions ?? pref?.skipPermissions ?? false)
    )
    const cwd = resolve(params.cwd)

    // Always allocate the canonical externalSessionId via GUI protocol first so GUI and terminal
    // views share the exact same session ID from the very first turn.
    const provisionalTabId = externalAgentTabId(provider.id, `pending-${randomUUID()}`)
    let handle: ExternalAgentGuiHandle
    try {
      handle = await provider.createGuiSession({
        tabId: provisionalTabId,
        binaryPath,
        cwd,
        appVersion: this.appVersion,
        skipPermissions,
        callbacks: {
          onEvent: (event) => {
            const mapped = this.remapPendingEvent(provisionalTabId, handle?.externalSessionId, event)
            if (!mapped) return
            const live = this.sessions.get(mapped.tabId)
            if (live) this.forwardGuiEvent(live, mapped)
            else this.emitToWindow(win, this.decorateEvent(provider, skipPermissions, mapped))
          },
          onExit: (reason) => {
            const realTabId = handle ? externalAgentTabId(provider.id, handle.externalSessionId) : provisionalTabId
            this.handleGuiExit(realTabId, reason)
          }
        }
      })
    } catch (error) {
      if (isAcpAuthError(error)) {
        const authSessionId = `auth-${randomUUID()}`
        const tabId = externalAgentTabId(provider.id, authSessionId)
        const session: ManagedSession = {
          tabId, win, provider, externalSessionId: authSessionId, cwd, title: provider.name,
          mode: 'gui', skipPermissions: false, state: 'error', guiHandle: null, loginOnly: true,
          busyOp: false, connectingGui: false, switchingPermissions: false, promptInFlight: false, steeringQueue: [], followUpQueue: [], steerInterrupting: false, userCancelled: false, savedConfig: {}, allowedArtifacts: new Set(), artifactWatches: new Map()
        }
        this.sessions.set(tabId, session)
        this.emitErrorState(session, 'gui', error, true)
        return this.toOpenResult(session, undefined, undefined, true)
      }
      throw error
    }

    const tabId = externalAgentTabId(provider.id, handle.externalSessionId)
    const snap = handle.snapshot
    const session: ManagedSession = {
      tabId, win, provider, externalSessionId: handle.externalSessionId, cwd,
      title: snap.title || provider.name, mode: targetMode, skipPermissions,
      state: 'ready', guiHandle: handle, loginOnly: false,
      busyOp: false, connectingGui: false, switchingPermissions: false, promptInFlight: false, steeringQueue: [], followUpQueue: [], steerInterrupting: false, userCancelled: false, savedConfig: {}, allowedArtifacts: new Set(), artifactWatches: new Map()
    }
    this.registerArtifacts(session, snap.artifacts)
    this.sessions.set(tabId, session)

    if (targetMode === 'terminal') {
      await handle.close()
      session.guiHandle = null
      await this.spawnSessionTerminal(session, binaryPath, params.cols ?? DEFAULT_COLS, params.rows ?? DEFAULT_ROWS)
    }

    this.emit(session, { tabId, kind: 'state', state: 'ready', mode: targetMode })
    return this.toOpenResult(session, snap)
  }

  async openSession(
    win: ExternalAgentWindow,
    params: {
      tabId: string
      provider: ExternalAgentProviderId
      externalSessionId: string
      cwd: string
      mode: ExternalAgentViewMode
      skipPermissions?: boolean
      cols?: number
      rows?: number
    }
  ): Promise<ExternalAgentOpenResult> {
    if (this.shuttingDown) throw new Error('External agent host is shutting down')
    const existing = this.sessions.get(params.tabId)
    if (existing) {
      if (existing.win !== win) throw new Error('External agent session belongs to another window')
      if (existing.mode === params.mode && (existing.guiHandle || this.terminalBridge.has(existing.tabId))) {
        const cached = existing.guiHandle?.getCachedHistory()
        const turnPage = cached ? sliceTailTurnPage(cached.turns, cached.totalTurns, cached.fullHistoryLoaded) : undefined
        return this.toOpenResult(existing, existing.guiHandle?.snapshot, turnPage)
      }
      return this.switchMode(win, { tabId: existing.tabId, mode: params.mode, cols: params.cols, rows: params.rows })
    }

    const provider = getExternalAgentProvider(params.provider)
    const session: ManagedSession = {
      tabId: params.tabId, win, provider, externalSessionId: params.externalSessionId,
      cwd: resolve(params.cwd), title: provider.name, mode: params.mode,
      skipPermissions: Boolean(provider.capabilities.skipPermissions && params.skipPermissions),
      state: 'connecting', guiHandle: null, loginOnly: false,
      busyOp: true, connectingGui: params.mode === 'gui', switchingPermissions: false, promptInFlight: false,
      steeringQueue: [], followUpQueue: [], steerInterrupting: false, userCancelled: false,
      savedConfig: {}, allowedArtifacts: new Set(), artifactWatches: new Map()
    }
    this.sessions.set(params.tabId, session)
    this.emit(session, { tabId: params.tabId, kind: 'state', state: 'connecting', mode: params.mode })

    try {
      const { pref, binaryPath } = await this.resolveProviderBinary(params.provider)
      if (this.sessions.get(params.tabId) !== session || this.shuttingDown) {
        throw new Error('External agent session closed while connecting')
      }
      session.skipPermissions = Boolean(
        provider.capabilities.skipPermissions && (params.skipPermissions ?? pref?.skipPermissions ?? false)
      )

      const cachedSnapshot = await readExternalAgentSnapshot(provider.id, params.externalSessionId)
      if (this.sessions.get(params.tabId) !== session || this.shuttingDown) {
        throw new Error('External agent session closed while connecting')
      }
      if (cachedSnapshot?.savedConfig) {
        session.savedConfig = { ...cachedSnapshot.savedConfig }
      }

      if (params.mode === 'gui') {
        this.registerArtifacts(session, cachedSnapshot?.artifacts)
        const handle = await this.attachGui(session, binaryPath, { cachedSnapshot, allowResume: true })
        if (this.sessions.get(params.tabId) !== session || this.shuttingDown) {
          session.guiHandle = null
          await handle.close().catch(() => {})
          throw new Error('External agent session closed while connecting')
        }
        await this.reapplySavedConfig(session, handle)
        if (this.sessions.get(params.tabId) !== session || this.shuttingDown) {
          session.guiHandle = null
          await handle.close().catch(() => {})
          throw new Error('External agent session closed while connecting')
        }
        const snap = handle.snapshot
        if (snap.title) session.title = snap.title
        session.connectingGui = false
        session.busyOp = false
        if (!snap.turnPage?.fromResume || !snap.remoteUpdatedAt) {
          this.persistSnapshotInBackground(session, handle, { refreshRemoteUpdatedAt: !snap.remoteUpdatedAt })
        }
        if (!this.drainNextQueuedPrompt(session, handle)) {
          session.state = 'ready'
          this.emit(session, { tabId: session.tabId, kind: 'state', state: 'ready', mode: 'gui' })
        }
        return this.toOpenResult(session, snap)
      }

      await this.spawnSessionTerminal(session, binaryPath, params.cols ?? DEFAULT_COLS, params.rows ?? DEFAULT_ROWS)
      session.state = 'ready'
      this.emit(session, { tabId: session.tabId, kind: 'state', state: 'ready', mode: 'terminal' })
      return this.toOpenResult(session)
    } catch (error) {
      const authRequired = isAcpAuthError(error)
      const hadQueued = this.hasQueuedPrompts(session)
      this.clearPromptQueues(session, true)
      if (this.sessions.get(params.tabId) === session) {
        const message = error instanceof Error ? error.message : String(error)
        if (hadQueued) {
          this.emit(session, { tabId: session.tabId, kind: 'turn-complete', error: message })
        }
        session.state = 'error'
        this.emitErrorState(session, params.mode, error, authRequired)
        if (!authRequired) this.sessions.delete(params.tabId)
      }
      throw error
    } finally {
      session.connectingGui = false
      session.busyOp = false
    }
  }

  async switchMode(
    win: ExternalAgentWindow,
    params: { tabId: string; mode: ExternalAgentViewMode; cols?: number; rows?: number }
  ): Promise<ExternalAgentOpenResult> {
    const session = this.owned(win, params.tabId)
    if (session.busyOp) throw new Error('Mode switch already in progress')
    if (session.state === 'running') {
      throw new Error('Wait for the current turn to finish or stop it before switching modes')
    }
    if (session.loginOnly) throw new Error('Complete authentication before switching modes')

    const { binaryPath } = await this.resolveProviderBinary(session.provider.id)
    session.notificationAbort?.abort()
    this.notifications.clearApprovals(session.tabId)
    session.busyOp = true
    session.state = 'switching'
    this.emit(session, { tabId: session.tabId, kind: 'state', state: 'switching', mode: params.mode })

    try {
      if (session.guiHandle) {
        const handle = session.guiHandle
        session.guiHandle = null
        await handle.close()
      }
      const closeTerminalPromise = this.terminalBridge.has(session.tabId)
        ? this.terminalBridge.close(session.tabId, 1_500)
        : null

      session.mode = params.mode
      if (params.mode === 'gui') {
        // Overlap ACP initialization with PTY shutdown; wait for PTY exit right before `session/load`.
        const handle = await this.attachGui(session, binaryPath, {
          allowResume: false,
          ...(closeTerminalPromise ? { beforeSessionLoad: () => closeTerminalPromise } : {})
        })
        await this.reapplySavedConfig(session, handle)
        const snap = handle.snapshot
        if (snap.title) session.title = snap.title
        session.state = 'ready'
        this.emit(session, { tabId: session.tabId, kind: 'state', state: 'ready', mode: 'gui' })
        this.persistSnapshotInBackground(session, handle, { refreshRemoteUpdatedAt: true })
        return this.toOpenResult(session, snap)
      }

      if (closeTerminalPromise) await closeTerminalPromise
      this.clearPromptQueues(session, true)
      await this.spawnSessionTerminal(session, binaryPath, params.cols ?? DEFAULT_COLS, params.rows ?? DEFAULT_ROWS)
      session.state = 'ready'
      this.emit(session, { tabId: session.tabId, kind: 'state', state: 'ready', mode: 'terminal' })
      return this.toOpenResult(session)
    } catch (error) {
      session.state = 'error'
      this.emitErrorState(session, session.mode, error, isAcpAuthError(error))
      throw error
    } finally {
      session.busyOp = false
    }
  }

  async getTurnWindow(
    win: ExternalAgentWindow,
    tabId: string,
    from: number,
    count: number
  ): Promise<ExternalAgentTurnPage> {
    const session = this.owned(win, tabId)
    if (session.mode !== 'gui' || !session.guiHandle) {
      throw new Error('External agent is not active in GUI mode')
    }
    const handle = session.guiHandle
    const page = await handle.getTurnWindow(from, count)
    if (page.summary) this.persistSnapshotInBackground(session, handle, { refreshRemoteUpdatedAt: false })
    return page
  }

  async forkSession(
    win: ExternalAgentWindow,
    tabId: string,
    turnIndex: number
  ): Promise<ExternalAgentOpenResult> {
    if (this.shuttingDown) throw new Error('External agent host is shutting down')
    const session = this.owned(win, tabId)
    if (!session.provider.capabilities.fork) {
      throw new Error(`${session.provider.name} does not support forking sessions`)
    }
    if (session.mode !== 'gui' || !session.guiHandle) {
      throw new Error('External agent is not active in GUI mode')
    }
    if (session.loginOnly || !session.externalSessionId || session.externalSessionId.startsWith('auth-') || session.externalSessionId.startsWith('creating-')) {
      throw new Error('Session is not ready to fork')
    }
    if (session.busyOp || session.promptInFlight || session.state === 'running') {
      throw new Error('Wait for the current turn to finish before creating a fork')
    }

    const sourceHandle = session.guiHandle
    session.busyOp = true
    try {
      const { binaryPath } = await this.resolveProviderBinary(session.provider.id)
      if (this.sessions.get(tabId) !== session || session.guiHandle !== sourceHandle || this.shuttingDown) {
        throw new Error('Source session changed while preparing fork')
      }

      let cached = sourceHandle.getCachedHistory()
      if (turnIndex < 0 || turnIndex >= cached.totalTurns) {
        throw new Error('Turn not found')
      }
      let baseStart = cached.totalTurns - cached.turns.length
      const initialTurn = turnIndex >= baseStart ? cached.turns[turnIndex - baseStart] : undefined
      const needsFullHistory =
        turnIndex < baseStart ||
        (turnIndex < cached.totalTurns - 1 &&
          (!initialTurn || !extractExternalTurnForkMessageId(initialTurn)) &&
          !cached.fullHistoryLoaded)
      if (needsFullHistory && sourceHandle.ensureFullHistory) {
        await sourceHandle.ensureFullHistory()
        if (this.sessions.get(tabId) !== session || session.guiHandle !== sourceHandle || this.shuttingDown) {
          throw new Error('Source session changed while preparing fork')
        }
        cached = sourceHandle.getCachedHistory()
        baseStart = cached.totalTurns - cached.turns.length
      }

      if (turnIndex < baseStart || turnIndex >= cached.totalTurns) {
        throw new Error('Turn not found')
      }
      const targetTurn = cached.turns[turnIndex - baseStart]
      if (!targetTurn || targetTurn.streaming || targetTurn.optimistic) {
        throw new Error('Wait for this reply to finish before creating a fork')
      }
      const isLastTurn = turnIndex === cached.totalTurns - 1
      const messageId = extractExternalTurnForkMessageId(targetTurn)
      if (!isLastTurn && !messageId) {
        throw new Error('Cannot fork from this earlier turn because no provider message anchor is available')
      }

      const sourceSnap = sourceHandle.snapshot
      const slicedTurns = cached.turns.slice(0, turnIndex - baseStart + 1).map((turn, idx) => ({
        ...turn,
        id: `turn-${baseStart + idx + 1}`,
        streaming: false,
        optimistic: false
      }))
      const filteredArtifacts = sourceSnap.artifacts?.filter((item) => item.turnIndex <= turnIndex)
      const carryOverHistory: ExternalAgentCarryOverHistory = {
        turns: slicedTurns,
        totalTurns: turnIndex + 1,
        fullHistoryLoaded: cached.fullHistoryLoaded && baseStart === 0,
        title: session.title,
        commands: sourceSnap.commands,
        usage: isLastTurn ? sourceSnap.usage : (sourceSnap.usage?.tier ? { used: 0, size: 0, tier: sourceSnap.usage.tier } : null),
        ...(filteredArtifacts?.length ? { artifacts: filteredArtifacts } : {})
      }

      const provisionalTabId = externalAgentTabId(session.provider.id, `pending-${randomUUID()}`)
      let forkedHandle: ExternalAgentGuiHandle
      forkedHandle = await session.provider.createGuiSession({
        tabId: provisionalTabId,
        binaryPath,
        cwd: session.cwd,
        appVersion: this.appVersion,
        skipPermissions: session.skipPermissions,
        forkFrom: {
          sessionId: session.externalSessionId,
          ...(!isLastTurn && messageId ? { messageId } : {})
        },
        carryOverHistory,
        callbacks: {
          onEvent: (event) => {
            const mapped = this.remapPendingEvent(provisionalTabId, forkedHandle?.externalSessionId, event)
            if (!mapped) return
            const live = this.sessions.get(mapped.tabId)
            if (live) this.forwardGuiEvent(live, mapped)
            else this.emitToWindow(win, this.decorateEvent(session.provider, session.skipPermissions, mapped))
          },
          onExit: (reason) => {
            const realTabId = forkedHandle
              ? externalAgentTabId(session.provider.id, forkedHandle.externalSessionId)
              : provisionalTabId
            this.handleGuiExit(realTabId, reason)
          }
        }
      })

      if (this.shuttingDown || win.isDestroyed()) {
        await forkedHandle.close().catch(() => {})
        throw new Error('Window closed while creating fork')
      }

      const newTabId = externalAgentTabId(session.provider.id, forkedHandle.externalSessionId)
      const forkedSession: ManagedSession = {
        tabId: newTabId,
        win,
        provider: session.provider,
        externalSessionId: forkedHandle.externalSessionId,
        cwd: session.cwd,
        title: forkedHandle.snapshot.title || session.title || session.provider.name,
        mode: 'gui',
        skipPermissions: session.skipPermissions,
        state: 'ready',
        guiHandle: forkedHandle,
        loginOnly: false,
        busyOp: false,
        connectingGui: false,
        switchingPermissions: false,
        promptInFlight: false,
        steeringQueue: [],
        followUpQueue: [],
        steerInterrupting: false,
        userCancelled: false,
        savedConfig: { ...session.savedConfig },
        allowedArtifacts: new Set(),
        artifactWatches: new Map()
      }
      this.registerArtifacts(forkedSession, forkedHandle.snapshot.artifacts)
      this.sessions.set(newTabId, forkedSession)
      await this.reapplySavedConfig(forkedSession, forkedHandle)
      this.persistSnapshotInBackground(forkedSession, forkedHandle, { refreshRemoteUpdatedAt: true })
      this.emit(forkedSession, { tabId: newTabId, kind: 'state', state: 'ready', mode: 'gui' })
      return this.toOpenResult(forkedSession, forkedHandle.snapshot)
    } finally {
      session.busyOp = false
    }
  }

  async readBookmarkTurn(
    win: ExternalAgentWindow,
    tabId: string,
    turnIndex: number,
    title: string
  ): Promise<{ externalAgent: ExternalAgentBookmarkMeta; preview: string }> {
    const session = this.owned(win, tabId)
    if (session.mode === 'terminal') throw new Error('Bookmarks are not supported in terminal mode')
    if (session.loginOnly || !session.externalSessionId || session.externalSessionId.startsWith('auth-') || session.externalSessionId.startsWith('creating-')) {
      throw new Error('Reply has not been saved')
    }
    const handle = session.guiHandle
    if (!handle) throw new Error('External agent is not connected in GUI mode')
    const cached = handle.getCachedHistory()
    const baseStart = cached.totalTurns - cached.turns.length
    let turn: ExternalAgentTurn | undefined
    if (turnIndex >= baseStart && turnIndex < cached.totalTurns) {
      turn = cached.turns[turnIndex - baseStart]
    } else if (turnIndex >= 0 && turnIndex < baseStart) {
      const page = await handle.getTurnWindow(turnIndex, 1, { consumeSummary: false })
      if (this.sessions.get(tabId) !== session || session.guiHandle !== handle) throw new Error('Session was replaced')
      if (session.mode !== 'gui') throw new Error('Bookmarks are not supported in terminal mode')
      turn = page.turns[0]
    }
    if (!turn || turn.streaming || turn.optimistic) throw new Error('Saved reply not found')
    const replyText = extractExternalTurnReplyText(turn)
    if (!replyText) throw new Error('Saved reply not found')
    const latestHistory = handle.getCachedHistory()
    const firstMessage = latestHistory.turns[0]?.userText.slice(0, 200) ?? ''
    return {
      externalAgent: {
        id: session.tabId,
        provider: session.provider.id,
        externalSessionId: session.externalSessionId,
        cwd: session.cwd,
        title: title.trim() || session.title || session.provider.name,
        firstMessage,
        ...(session.skipPermissions ? { skipPermissions: true } : {})
      },
      preview: replyText.replace(/\s+/g, ' ').slice(0, 300)
    }
  }

  async locateBookmarkTurn(
    win: ExternalAgentWindow,
    tabId: string,
    turnIndex: number
  ): Promise<{ turnIndex: number }> {
    const session = this.owned(win, tabId)
    if (session.mode === 'terminal') throw new Error('Bookmarks are not supported in terminal mode')
    const handle = session.guiHandle
    if (!handle) throw new Error('External agent is not connected in GUI mode')
    const cached = handle.getCachedHistory()
    const baseStart = cached.totalTurns - cached.turns.length
    if (turnIndex < 0 || turnIndex >= cached.totalTurns) throw new Error('Bookmarked reply no longer exists')
    if (turnIndex < baseStart) {
      const page = await handle.getTurnWindow(turnIndex, 1, { consumeSummary: false })
      if (this.sessions.get(tabId) !== session || session.guiHandle !== handle) throw new Error('Session was replaced')
      if (session.mode !== 'gui') throw new Error('Bookmarks are not supported in terminal mode')
      if (!page.turns[0]) throw new Error('Bookmarked reply no longer exists')
    } else if (!cached.turns[turnIndex - baseStart]) {
      throw new Error('Bookmarked reply no longer exists')
    }
    return { turnIndex }
  }

  async sendPrompt(
    win: ExternalAgentWindow,
    tabId: string,
    payload: ExternalAgentPromptPayload,
    behavior: PromptStreamingBehavior = 'followUp'
  ): Promise<ExternalAgentSendResult> {
    const session = this.owned(win, tabId)
    if (session.mode !== 'gui') throw new Error('External agent is not active in GUI mode')
    if (session.switchingPermissions || session.connectingGui) {
      const result = this.enqueuePrompt(session, payload, behavior)
      if (session.state !== 'running') {
        session.state = 'running'
        this.emit(session, { tabId, kind: 'state', state: 'running', mode: 'gui' })
      }
      return result
    }
    if (session.promptInFlight || session.state === 'running') {
      return this.enqueuePrompt(session, payload, behavior)
    }
    if (!session.guiHandle || session.busyOp) throw new Error('External agent is not active in GUI mode')
    this.dispatchPrompt(session, session.guiHandle, payload)
    return { status: 'dispatched' }
  }

  async queueAction(
    win: ExternalAgentWindow,
    tabId: string,
    queueId: string,
    action: FollowUpAction
  ): Promise<ExternalAgentPromptPayload | null> {
    const session = this.owned(win, tabId)
    const steerIdx = session.steeringQueue.findIndex((item) => item.id === queueId)
    const followIdx = steerIdx < 0 ? session.followUpQueue.findIndex((item) => item.id === queueId) : -1
    if (steerIdx < 0 && followIdx < 0) {
      throw new Error('Message is no longer queued')
    }
    if (action === 'dismiss' || action === 'edit') {
      const removed =
        steerIdx >= 0
          ? session.steeringQueue.splice(steerIdx, 1)[0]
          : session.followUpQueue.splice(followIdx, 1)[0]
      this.emitQueueUpdate(session)
      if (!session.promptInFlight && (session.connectingGui || session.switchingPermissions) && !this.hasQueuedPrompts(session)) {
        const nextState: ExternalAgentConnectionState = session.connectingGui ? 'connecting' : 'ready'
        session.state = nextState
        this.emit(session, { tabId, kind: 'state', state: nextState, mode: 'gui' })
      }
      return action === 'edit' ? removed.payload : null
    }
    // Promote follow-up item to steering (or move a later steering row to the front when triggered directly).
    if (followIdx >= 0) {
      const [promoted] = session.followUpQueue.splice(followIdx, 1)
      session.steeringQueue.push(promoted)
      this.emitQueueUpdate(session)
    } else if (steerIdx > 0) {
      const [selected] = session.steeringQueue.splice(steerIdx, 1)
      session.steeringQueue.unshift(selected)
      this.emitQueueUpdate(session)
    }
    if (session.promptInFlight && session.guiHandle) {
      if (!session.steerInterrupting) {
        session.steerInterrupting = true
        session.userCancelled = false
        void session.guiHandle.cancel().catch(() => {})
      }
    } else if (!session.busyOp && session.guiHandle) {
      this.drainNextQueuedPrompt(session, session.guiHandle)
    }
    return null
  }

  async cancelTurn(win: ExternalAgentWindow, tabId: string): Promise<void> {
    const session = this.owned(win, tabId)
    if (!session.promptInFlight) {
      if (this.hasQueuedPrompts(session) || session.connectingGui || session.switchingPermissions) {
        this.clearPromptQueues(session, true)
        const nextState: ExternalAgentConnectionState = session.connectingGui ? 'connecting' : 'ready'
        session.state = nextState
        this.emit(session, { tabId, kind: 'turn-complete', stopReason: 'cancelled' })
        this.emit(session, { tabId, kind: 'state', state: nextState, mode: 'gui' })
      }
      return
    }
    // Explicit user stop cancels the active turn and pauses auto-drain (preserving queued rows for review/edit).
    session.userCancelled = true
    session.steerInterrupting = false
    await session.guiHandle?.cancel()
  }

  async setConfigOption(
    win: ExternalAgentWindow,
    tabId: string,
    configId: string,
    value: string
  ): Promise<ExternalAgentConfigOption[]> {
    const session = this.owned(win, tabId)
    if (session.busyOp) throw new Error('Wait for the current operation to finish before changing settings')
    if (!session.guiHandle) throw new Error('External agent is not connected in GUI mode')

    const wantsSkip = configId === 'mode' && value === EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE
    const leavingSkip = configId === 'mode' && session.skipPermissions && !wantsSkip

    if (wantsSkip || leavingSkip) {
      if (wantsSkip && !session.provider.capabilities.skipPermissions) {
        throw new Error(`${session.provider.name} does not support skipping permissions`)
      }
      if (wantsSkip && session.skipPermissions) {
        return decorateConfigOptions(session.provider, session.guiHandle.snapshot.configOptions, true)
      }
      if (session.state === 'running') {
        throw new Error('Wait for the current turn to finish before changing permission mode')
      }

      const oldHandle = session.guiHandle
      const cached = oldHandle.getCachedHistory()
      const oldSnap = oldHandle.snapshot
      const carryOverHistory: ExternalAgentCarryOverHistory = {
        turns: cached.turns,
        totalTurns: cached.totalTurns,
        fullHistoryLoaded: cached.fullHistoryLoaded,
        title: session.title,
        commands: oldSnap.commands,
        usage: oldSnap.usage,
        ...(oldSnap.artifacts?.length ? { artifacts: oldSnap.artifacts } : {}),
        remoteUpdatedAt: cached.remoteUpdatedAt
      }

      const prevSkip = session.skipPermissions
      session.busyOp = true
      session.switchingPermissions = true
      let closeOldPromise: Promise<void> | null = null
      try {
        const { binaryPath } = await this.resolveProviderBinary(session.provider.id)
        if (this.sessions.get(tabId) !== session || this.shuttingDown) return []

        // Close the old daemon's session in parallel with warming/initializing the target daemon;
        // `beforeSessionLoad` waits for the old `session/close` right before `session/resume`.
        session.notificationAbort?.abort()
        this.notifications.clearApprovals(session.tabId)
        session.guiHandle = null
        closeOldPromise = oldHandle.close().catch(() => {})
        session.skipPermissions = wantsSkip
        const newHandle = await this.attachGui(session, binaryPath, {
          allowResume: true,
          carryOverHistory,
          beforeSessionLoad: () => closeOldPromise ?? Promise.resolve()
        })
        if (this.sessions.get(tabId) !== session || this.shuttingDown) {
          session.guiHandle = null
          await newHandle.close().catch(() => {})
          return []
        }

        await this.reapplySavedConfig(session, newHandle)
        if (this.sessions.get(tabId) !== session || this.shuttingDown) {
          session.guiHandle = null
          await newHandle.close().catch(() => {})
          return []
        }

        const rawOptions = leavingSkip ? await newHandle.setConfigOption('mode', value) : newHandle.snapshot.configOptions
        if (this.sessions.get(tabId) !== session || this.shuttingDown) {
          session.guiHandle = null
          await newHandle.close().catch(() => {})
          return []
        }

        const decorated = decorateConfigOptions(session.provider, rawOptions, session.skipPermissions)
        this.emit(session, { tabId: session.tabId, kind: 'session-meta', skipPermissions: session.skipPermissions })
        this.emit(session, { tabId: session.tabId, kind: 'config-options', options: decorated })
        this.persistSnapshotInBackground(session, newHandle, { refreshRemoteUpdatedAt: false })

        // Flush any prompt submitted during the switch only after the new daemon and target mode are active.
        session.switchingPermissions = false
        session.busyOp = false
        if (!this.drainNextQueuedPrompt(session, newHandle) && session.state !== 'ready') {
          session.state = 'ready'
          this.emit(session, { tabId: session.tabId, kind: 'state', state: 'ready', mode: 'gui' })
        }
        return decorated
      } catch (error) {
        if (closeOldPromise) await closeOldPromise
        session.skipPermissions = prevSkip
        const hadQueued = this.hasQueuedPrompts(session)
        this.clearPromptQueues(session, true)
        if (this.sessions.get(tabId) === session) {
          const message = error instanceof Error ? error.message : String(error)
          if (hadQueued) {
            this.emit(session, { tabId: session.tabId, kind: 'turn-complete', error: message })
          }
          if (!session.guiHandle) {
            session.state = 'error'
            this.emitErrorState(session, 'gui', error, isAcpAuthError(error))
          }
        }
        throw error
      } finally {
        session.switchingPermissions = false
        session.busyOp = false
      }
    }

    const handle = session.guiHandle
    const prevOptions = handle.snapshot.configOptions
    const targetCategory = prevOptions.find((opt) => opt.id === configId)?.category
    const prevThought = prevOptions.find((opt) => opt.category === 'thought_level')?.currentValue
    let updated = await handle.setConfigOption(configId, value)

    if (targetCategory === 'thought_level') {
      const effective = updated.find((opt) => opt.category === 'thought_level')?.currentValue || value
      session.savedConfig = normalizeSavedConfig({ ...session.savedConfig, thoughtLevel: effective }) ?? {}
      this.persistSnapshotInBackground(session, handle, { refreshRemoteUpdatedAt: false })
    } else if (targetCategory === 'model') {
      const effectiveModel = updated.find((opt) => opt.category === 'model')?.currentValue || value
      session.savedConfig = normalizeSavedConfig({ ...session.savedConfig, model: effectiveModel }) ?? {}
      // Keep the session's active thought level when switching models (clamping if the new model lacks it).
      const desiredThought = session.savedConfig.thoughtLevel ?? prevThought
      const thoughtOpt = updated.find((opt) => opt.category === 'thought_level')
      if (desiredThought && thoughtOpt && thoughtOpt.currentValue !== desiredThought) {
        const clamped = resolveThoughtChoice(thoughtOpt, desiredThought)
        if (clamped && clamped !== thoughtOpt.currentValue) {
          try {
            updated = await handle.setConfigOption(thoughtOpt.id, clamped)
          } catch {
            // Keep the model change even if the provider rejects the follow-up thought level.
          }
        }
      }
      this.persistSnapshotInBackground(session, handle, { refreshRemoteUpdatedAt: false })
    }
    return decorateConfigOptions(session.provider, updated, session.skipPermissions)
  }

  replyPermission(win: ExternalAgentWindow, tabId: string, requestId: string, optionId: string | null): void {
    this.owned(win, tabId).guiHandle?.replyPermission(requestId, optionId)
  }

  async resolveArtifactPath(win: ExternalAgentWindow, tabId: string, rawPath: string): Promise<string> {
    const session = this.owned(win, tabId)
    const normalized = isSafeExternalArtifactPath(rawPath)
    if (!normalized || !session.allowedArtifacts.has(externalPathComparisonKey(normalized))) {
      throw new Error('Artifact path is not authorized for this external agent session')
    }
    const parent = dirname(normalized)
    const resolvedParent = parent === normalized ? normalized : await realpath(parent).catch(() => null)
    const resolved = resolvedParent ? join(resolvedParent, basename(normalized)) : normalized
    if (!isSafeExternalArtifactPath(resolved)) {
      throw new Error('Artifact path points to a restricted location')
    }
    return resolved
  }

  async resolveOpenableArtifactPath(win: ExternalAgentWindow, tabId: string, rawPath: string): Promise<string> {
    const resolved = await this.resolveArtifactPath(win, tabId, rawPath)
    return openableLocalPath(resolved)
  }

  async readArtifact(win: ExternalAgentWindow, tabId: string, rawPath: string): Promise<FileReadResult> {
    const resolved = await this.resolveArtifactPath(win, tabId, rawPath)
    return readBoundedAbsoluteFile(resolved)
  }

  async writeArtifact(
    win: ExternalAgentWindow,
    tabId: string,
    rawPath: string,
    contents: string,
    options?: { expected?: FileStamp; overwrite?: boolean }
  ): Promise<FileWriteResult> {
    const resolved = await this.resolveArtifactPath(win, tabId, rawPath)
    return writeBoundedAbsoluteFile(resolved, contents, options ?? {})
  }

  async watchArtifact(win: ExternalAgentWindow, tabId: string, rawPath: string): Promise<void> {
    const session = this.owned(win, tabId)
    const normalized = isSafeExternalArtifactPath(rawPath)
    if (!normalized) throw new Error('Artifact path is not authorized for this external agent session')
    const resolved = await this.resolveArtifactPath(win, tabId, normalized)
    const watchKey = externalPathComparisonKey(normalized)
    const existing = session.artifactWatches.get(watchKey)
    if (existing) {
      existing.refs += 1
      return
    }
    const parentDir = dirname(resolved)
    const targetName = basename(resolved)
    const targetNameKey = process.platform === 'win32' ? targetName.toLowerCase() : targetName
    const entry: ArtifactWatchEntry = {
      refs: 1,
      timer: null,
      watcher: watch(parentDir, { persistent: false }, (_eventType, filename) => {
        if (filename !== null && filename !== undefined) {
          const changed = process.platform === 'win32' ? String(filename).toLowerCase() : String(filename)
          if (changed !== targetNameKey) return
        }
        if (entry.timer) clearTimeout(entry.timer)
        entry.timer = setTimeout(() => {
          entry.timer = null
          if (this.sessions.get(tabId) !== session) return
          this.emit(session, { tabId, kind: 'artifact-changed', path: normalized })
        }, 120)
      })
    }
    entry.watcher.on('error', () => {
      if (entry.timer) clearTimeout(entry.timer)
      try { entry.watcher.close() } catch { /* ignore */ }
      if (session.artifactWatches.get(watchKey) === entry) session.artifactWatches.delete(watchKey)
    })
    session.artifactWatches.set(watchKey, entry)
  }

  unwatchArtifact(win: ExternalAgentWindow, tabId: string, rawPath: string): void {
    const session = this.sessions.get(tabId)
    if (!session || session.win !== win) return
    const normalized = isSafeExternalArtifactPath(rawPath)
    if (!normalized) return
    const watchKey = externalPathComparisonKey(normalized)
    const entry = session.artifactWatches.get(watchKey)
    if (!entry) return
    entry.refs -= 1
    if (entry.refs > 0) return
    if (entry.timer) clearTimeout(entry.timer)
    try { entry.watcher.close() } catch { /* ignore */ }
    session.artifactWatches.delete(watchKey)
  }

  private clearArtifactWatches(session: ManagedSession): void {
    for (const entry of session.artifactWatches.values()) {
      if (entry.timer) clearTimeout(entry.timer)
      try { entry.watcher.close() } catch { /* ignore */ }
    }
    session.artifactWatches.clear()
  }

  terminalWrite(win: ExternalAgentWindow, tabId: string, data: string, binary?: boolean): void {
    this.owned(win, tabId)
    this.terminalBridge.write(tabId, data, binary)
  }

  terminalResize(win: ExternalAgentWindow, tabId: string, cols: number, rows: number): void {
    this.owned(win, tabId)
    this.terminalBridge.resize(tabId, cols, rows)
  }

  terminalAck(win: ExternalAgentWindow, tabId: string, length: number): void {
    this.owned(win, tabId)
    this.terminalBridge.ack(tabId, length)
  }

  async startLoginTerminal(
    win: ExternalAgentWindow,
    params: { tabId: string; provider: ExternalAgentProviderId; cwd: string; cols: number; rows: number }
  ): Promise<void> {
    if (this.shuttingDown) throw new Error('External agent host is shutting down')
    const { provider, binaryPath } = await this.resolveProviderBinary(params.provider)
    const cwd = resolve(params.cwd)

    let session = this.sessions.get(params.tabId)
    if (session) {
      if (session.win !== win) throw new Error('External agent session belongs to another window')
      if (session.guiHandle) {
        const handle = session.guiHandle
        session.guiHandle = null
        await handle.close()
      }
      if (this.terminalBridge.has(params.tabId)) await this.terminalBridge.close(params.tabId, 500)
    } else {
      session = {
        tabId: params.tabId, win, provider, externalSessionId: '', cwd, title: provider.name,
        mode: 'terminal', skipPermissions: false, state: 'connecting', guiHandle: null, loginOnly: true,
        busyOp: false, connectingGui: false, switchingPermissions: false, promptInFlight: false, steeringQueue: [], followUpQueue: [], steerInterrupting: false, userCancelled: false, savedConfig: {}, allowedArtifacts: new Set(), artifactWatches: new Map()
      }
      this.sessions.set(params.tabId, session)
    }

    session.mode = 'terminal'
    session.state = 'ready'
    const spec = provider.loginLaunchSpec({ binaryPath, cwd, appVersion: this.appVersion })
    await this.spawnPty(session, spec, params.cols, params.rows)
    this.emit(session, { tabId: params.tabId, kind: 'state', state: 'ready', mode: 'terminal' })
  }

  async closeSession(win: ExternalAgentWindow, tabId: string): Promise<void> {
    const session = this.sessions.get(tabId)
    if (!session) return
    if (session.win !== win) throw new Error('External agent session belongs to another window')
    this.sessions.delete(tabId)
    await this.disposeSession(session)
  }

  async closeWindow(win: ExternalAgentWindow): Promise<void> {
    const owned = [...this.sessions.values()].filter((s) => s.win === win)
    for (const session of owned) this.sessions.delete(session.tabId)
    await Promise.allSettled(owned.map((session) => this.disposeSession(session)))
  }

  /** Number of external agent GUI sessions currently running a turn or holding queued prompts. */
  runningSessionCount(): number {
    let count = 0
    for (const session of this.sessions.values()) {
      if (
        session.mode === 'gui' &&
        (session.promptInFlight ||
          session.state === 'running' ||
          session.steeringQueue.length > 0 ||
          session.followUpQueue.length > 0)
      ) {
        count += 1
      }
    }
    return count
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true
    const all = [...this.sessions.values()]
    this.sessions.clear()
    for (const session of all) {
      this.clearArtifactWatches(session)
      this.clearPromptQueues(session, false)
    }
    await Promise.allSettled([
      ...all.map((session) => session.guiHandle?.close() ?? Promise.resolve()),
      this.terminalBridge.shutdown(),
      ...listExternalAgentProviders().map((provider) => provider.shutdown?.() ?? Promise.resolve())
    ])
  }

  private hasQueuedPrompts(session: ManagedSession): boolean {
    return session.steeringQueue.length > 0 || session.followUpQueue.length > 0
  }

  private emitQueueUpdate(session: ManagedSession): void {
    this.emit(session, {
      tabId: session.tabId,
      kind: 'queue-update',
      steering: session.steeringQueue.map((item) => ({ id: item.id, text: formatPromptDisplayText(item.payload) })),
      followUp: session.followUpQueue.map((item) => ({ id: item.id, text: formatPromptDisplayText(item.payload) }))
    })
  }

  private clearPromptQueues(session: ManagedSession, emit: boolean): void {
    const had = this.hasQueuedPrompts(session)
    session.steeringQueue.length = 0
    session.followUpQueue.length = 0
    session.steerInterrupting = false
    if (emit && had) this.emitQueueUpdate(session)
  }

  private enqueuePrompt(
    session: ManagedSession,
    payload: ExternalAgentPromptPayload,
    behavior: PromptStreamingBehavior
  ): ExternalAgentSendResult {
    const id = randomUUID()
    if (behavior === 'steer') session.steeringQueue.push({ id, payload })
    else session.followUpQueue.push({ id, payload })
    this.emitQueueUpdate(session)
    if (behavior === 'steer' && session.promptInFlight && session.guiHandle && !session.steerInterrupting) {
      session.steerInterrupting = true
      session.userCancelled = false
      void session.guiHandle.cancel().catch(() => {})
    }
    return { status: 'queued', queueId: id }
  }

  private drainNextQueuedPrompt(session: ManagedSession, handle: ExternalAgentGuiHandle): boolean {
    if (this.sessions.get(session.tabId) !== session || session.guiHandle !== handle || this.shuttingDown) {
      return false
    }
    const next = session.steeringQueue.shift() ?? session.followUpQueue.shift()
    if (!next) return false
    this.emitQueueUpdate(session)
    this.emit(session, {
      tabId: session.tabId,
      kind: 'queue-dispatched',
      queueId: next.id,
      payload: next.payload
    })
    this.dispatchPrompt(session, handle, next.payload)
    return true
  }

  private dispatchPrompt(
    session: ManagedSession,
    handle: ExternalAgentGuiHandle,
    payload: ExternalAgentPromptPayload
  ): void {
    const { tabId } = session
    session.notificationAbort?.abort()
    const runAbort = new AbortController()
    session.notificationAbort = runAbort
    session.promptInFlight = true
    session.userCancelled = false
    session.steerInterrupting = false
    session.state = 'running'
    this.emit(session, { tabId, kind: 'state', state: 'running', mode: 'gui' })
    void handle.prompt(payload).then(
      ({ stopReason, usage }) => {
        if (this.sessions.get(tabId) !== session || session.guiHandle !== handle) return
        session.promptInFlight = false
        const wasSteerInterrupt = session.steerInterrupting
        const wasUserCancel = session.userCancelled
        session.steerInterrupting = false
        session.userCancelled = false
        this.emit(session, {
          tabId,
          kind: 'turn-complete',
          ...(stopReason ? { stopReason } : {}),
          ...(usage ? { usage } : {})
        })
        this.persistSnapshotInBackground(session, handle, { refreshRemoteUpdatedAt: true })

        const shouldDrainSteer = wasSteerInterrupt && session.steeringQueue.length > 0
        const shouldDrainFollowUp = !wasUserCancel && stopReason !== 'cancelled' && this.hasQueuedPrompts(session)
        if ((shouldDrainSteer || shouldDrainFollowUp) && this.drainNextQueuedPrompt(session, handle)) {
          return
        }
        session.state = 'ready'
        this.emit(session, { tabId, kind: 'state', state: 'ready', mode: 'gui' })
        if (!wasUserCancel && !wasSteerInterrupt && stopReason !== 'cancelled' && !this.shuttingDown) {
          const lastTurn = handle.getCachedHistory().turns.at(-1)
          const reply = lastTurn ? extractExternalTurnReplyText(lastTurn) : ''
          const title = this.notificationTitle(session, handle)
          void this.notifications.notifyCompletion(tabId, session.win, runAbort.signal, { title, reply }).catch((error: unknown) => {
            console.error('Could not send completion notification:', error)
          })
        }
      },
      (error: unknown) => {
        if (this.sessions.get(tabId) !== session || session.guiHandle !== handle) return
        session.promptInFlight = false
        session.steerInterrupting = false
        session.userCancelled = false
        const message = error instanceof Error ? error.message : String(error)
        const authRequired = isAcpAuthError(error)
        session.state = authRequired ? 'error' : 'ready'
        this.emit(session, { tabId, kind: 'turn-complete', error: message })
        this.emit(session, {
          tabId,
          kind: 'state',
          state: session.state,
          mode: 'gui',
          ...(authRequired ? { error: message, authRequired: true } : {})
        })
        this.persistSnapshotInBackground(session, handle, { refreshRemoteUpdatedAt: true })
      }
    )
  }

  private async disposeSession(session: ManagedSession): Promise<void> {
    session.notificationAbort?.abort()
    this.notifications.clearApprovals(session.tabId)
    this.clearArtifactWatches(session)
    this.clearPromptQueues(session, false)
    await Promise.allSettled([
      session.guiHandle?.close() ?? Promise.resolve(),
      this.terminalBridge.close(session.tabId, 500)
    ])
  }

  private toOpenResult(
    session: ManagedSession,
    snap?: ExternalAgentGuiSnapshot,
    turnPageOverride?: ExternalAgentTurnPage,
    authRequired = false
  ): ExternalAgentOpenResult {
    const turnPage = turnPageOverride ?? snap?.turnPage
    return {
      tabId: session.tabId,
      provider: session.provider.id,
      externalSessionId: session.externalSessionId,
      cwd: session.cwd,
      title: session.title,
      mode: session.mode,
      ...(session.skipPermissions ? { skipPermissions: true } : {}),
      configOptions: snap ? decorateConfigOptions(session.provider, snap.configOptions, session.skipPermissions) : [],
      commands: snap?.commands ?? [],
      usage: snap?.usage ?? null,
      ...(snap?.artifacts?.length ? { artifacts: snap.artifacts } : {}),
      ...(turnPage ? { turnPage } : {}),
      ...(snap?.remoteUpdatedAt ? { remoteUpdatedAt: snap.remoteUpdatedAt } : {}),
      ...(session.state === 'running' ? { running: true } : {}),
      ...(authRequired ? { authRequired: true } : {})
    }
  }

  private persistSnapshotInBackground(
    session: ManagedSession,
    handle: ExternalAgentGuiHandle,
    options?: { refreshRemoteUpdatedAt?: boolean }
  ): void {
    if (this.shuttingDown || !session.externalSessionId || session.externalSessionId.startsWith('auth-')) return
    void (async () => {
      if (options?.refreshRemoteUpdatedAt) await handle.refreshRemoteUpdatedAt().catch(() => undefined)
      if (this.shuttingDown) return
      const cached = handle.getCachedHistory()
      const savedConfig = normalizeSavedConfig(session.savedConfig)
      if ((cached.turns.length === 0 && !savedConfig) || cached.turns.some((turn) => turn.streaming)) return
      const snap = handle.snapshot
      await writeExternalAgentSnapshot(session.provider.id, session.externalSessionId, {
        version: 1,
        updatedAt: Date.now(),
        ...(cached.remoteUpdatedAt ? { remoteUpdatedAt: cached.remoteUpdatedAt } : {}),
        totalTurns: cached.totalTurns,
        ...(!cached.fullHistoryLoaded || cached.totalTurns > cached.turns.length ? { truncated: true } : {}),
        turns: cached.turns,
        configOptions: snap.configOptions,
        commands: snap.commands,
        usage: snap.usage,
        ...(snap.artifacts?.length ? { artifacts: snap.artifacts } : {}),
        ...(savedConfig ? { savedConfig } : {})
      })
    })().catch(() => {})
  }

  private async attachGui(
    session: ManagedSession,
    binaryPath: string,
    options?: {
      cachedSnapshot?: ExternalAgentSessionSnapshot | null
      carryOverHistory?: ExternalAgentCarryOverHistory
      allowResume?: boolean
      beforeSessionLoad?: () => Promise<void>
    }
  ): Promise<ExternalAgentGuiHandle> {
    const handle = await session.provider.createGuiSession({
      tabId: session.tabId,
      binaryPath,
      cwd: session.cwd,
      externalSessionId: session.externalSessionId,
      appVersion: this.appVersion,
      skipPermissions: session.skipPermissions,
      cachedSnapshot: options?.cachedSnapshot,
      carryOverHistory: options?.carryOverHistory,
      allowResume: options?.allowResume,
      beforeSessionLoad: options?.beforeSessionLoad,
      callbacks: {
        onEvent: (event) => this.forwardGuiEvent(session, event),
        onExit: (reason) => this.handleGuiExit(session.tabId, reason)
      }
    })
    session.guiHandle = handle
    this.registerArtifacts(session, handle.snapshot.artifacts)
    return handle
  }

  private registerArtifacts(session: ManagedSession, artifacts?: readonly ExternalAgentArtifact[]): void {
    if (!artifacts?.length) return
    for (const item of artifacts) {
      const safe = isSafeExternalArtifactPath(item.path)
      if (safe) session.allowedArtifacts.add(externalPathComparisonKey(safe))
    }
  }

  private async reapplySavedConfig(session: ManagedSession, handle: ExternalAgentGuiHandle): Promise<void> {
    const saved = normalizeSavedConfig(session.savedConfig)
    if (!saved) return
    let options = handle.snapshot.configOptions
    if (saved.model) {
      const modelOpt = options.find((opt) => opt.category === 'model')
      if (modelOpt && modelOpt.currentValue !== saved.model && modelOpt.options.some((c) => c.value === saved.model)) {
        try {
          options = await handle.setConfigOption(modelOpt.id, saved.model)
        } catch {
          // Ignore unavailable/retired models rather than blocking session attach.
        }
      }
    }
    if (saved.thoughtLevel) {
      const thoughtOpt = options.find((opt) => opt.category === 'thought_level')
      if (thoughtOpt) {
        const target = resolveThoughtChoice(thoughtOpt, saved.thoughtLevel)
        if (target && target !== thoughtOpt.currentValue) {
          try {
            await handle.setConfigOption(thoughtOpt.id, target)
          } catch {
            // Ignore unsupported effort levels rather than blocking session attach.
          }
        }
      }
    }
  }

  private spawnSessionTerminal(session: ManagedSession, binaryPath: string, cols: number, rows: number): Promise<void> {
    const saved = normalizeSavedConfig(session.savedConfig)
    const spec = session.provider.terminalLaunchSpec({
      binaryPath,
      cwd: session.cwd,
      externalSessionId: session.externalSessionId,
      appVersion: this.appVersion,
      skipPermissions: session.skipPermissions,
      ...(saved?.model ? { model: saved.model } : {}),
      ...(saved?.thoughtLevel ? { thoughtLevel: saved.thoughtLevel } : {})
    })
    return this.spawnPty(session, spec, cols, rows)
  }

  private spawnPty(
    session: ManagedSession,
    spec: ExternalAgentTerminalLaunchSpec,
    cols: number,
    rows: number
  ): Promise<void> {
    return this.terminalBridge.spawn(session.tabId, spec, session.cwd, cols, rows, {
      onOutput: (data) => this.emit(session, { tabId: session.tabId, kind: 'terminal-output', data }),
      onExit: (exitCode, signal) => {
        if (this.sessions.get(session.tabId) !== session || session.mode !== 'terminal') return
        session.state = 'exited'
        this.emit(session, { tabId: session.tabId, kind: 'terminal-exit', exitCode, signal })
        this.emit(session, { tabId: session.tabId, kind: 'state', state: 'exited', mode: 'terminal' })
      },
      onFailed: (message) => {
        if (this.sessions.get(session.tabId) !== session) return
        session.state = 'error'
        this.emit(session, { tabId: session.tabId, kind: 'terminal-failed', message })
        this.emit(session, { tabId: session.tabId, kind: 'state', state: 'error', mode: 'terminal', error: message })
      }
    })
  }

  private notificationTitle(session: ManagedSession, handle: ExternalAgentGuiHandle | null): string {
    const explicit = session.title.trim()
    if (explicit && explicit !== session.provider.name) return explicit
    const firstUser = handle?.getCachedHistory().turns[0]?.userText.trim()
    if (firstUser) return firstUser.slice(0, 200)
    return explicit || session.provider.name
  }

  private forwardGuiEvent(session: ManagedSession, event: ExternalAgentEvent): void {
    if (event.kind === 'session-meta' && event.title) session.title = event.title
    if (event.kind === 'artifacts') this.registerArtifacts(session, event.artifacts)
    if (event.kind === 'permission-request') {
      const { request } = event
      const rejectOption =
        request.options.find((opt) => opt.kind === 'reject_once') ??
        request.options.find((opt) => opt.kind === 'reject_always')
      this.notifications.trackApproval(session.tabId, session.win, {
        id: request.requestId,
        title: request.title,
        sessionTitle: this.notificationTitle(session, session.guiHandle),
        options: rejectOption ? [rejectOption.name] : [],
        reply: () => {
          if (rejectOption && this.sessions.get(session.tabId) === session) {
            session.guiHandle?.replyPermission(request.requestId, rejectOption.optionId)
          }
        }
      })
    } else if (event.kind === 'permission-cleared') {
      this.notifications.retireApproval(session.tabId, event.requestId)
    }
    this.emit(session, this.decorateEvent(session.provider, session.skipPermissions, event))
  }

  private decorateEvent(
    provider: ExternalAgentProvider,
    skipPermissions: boolean,
    event: ExternalAgentEvent
  ): ExternalAgentEvent {
    return event.kind === 'config-options'
      ? { ...event, options: decorateConfigOptions(provider, event.options, skipPermissions) }
      : event
  }

  private handleGuiExit(tabId: string, reason?: Error): void {
    const session = this.sessions.get(tabId)
    if (!session || session.mode !== 'gui') return
    session.notificationAbort?.abort()
    this.notifications.clearApprovals(tabId)
    session.guiHandle = null
    if (session.busyOp) return
    session.state = 'error'
    this.emitErrorState(session, 'gui', reason ?? new Error('External agent process exited unexpectedly'), false)
  }

  private remapPendingEvent(
    provisionalTabId: string,
    realSessionId: string | undefined,
    event: ExternalAgentEvent
  ): ExternalAgentEvent | null {
    if (!realSessionId) return null
    const providerId = provisionalTabId.split(':')[1] as ExternalAgentProviderId
    const realTabId = externalAgentTabId(providerId, realSessionId)
    return event.kind === 'permission-request'
      ? { ...event, tabId: realTabId, request: { ...event.request, tabId: realTabId } }
      : { ...event, tabId: realTabId }
  }

  private async resolveProviderBinary(providerId: ExternalAgentProviderId): Promise<{
    provider: ExternalAgentProvider
    pref: ExternalAgentProviderSettings | undefined
    binaryPath: string
  }> {
    const provider = getExternalAgentProvider(providerId)
    const pref = (await loadExternalAgentsSettings()).providers[provider.id]
    const located = provider.locateBinary
      ? provider.locateBinary(pref?.binaryPath)
      : await provider.resolveBinary(pref?.binaryPath)
    if (!located.binaryPath) {
      throw new Error(located.error || `${provider.name} CLI (${provider.defaultBinaryName}) was not found on PATH.`)
    }
    return { provider, pref, binaryPath: located.binaryPath }
  }

  private owned(win: ExternalAgentWindow, tabId: string): ManagedSession {
    const session = this.sessions.get(tabId)
    if (!session) throw new Error('Unknown external agent session')
    if (session.win !== win) throw new Error('External agent session belongs to another window')
    return session
  }

  private emitErrorState(
    session: ManagedSession,
    mode: ExternalAgentViewMode,
    error: unknown,
    authRequired: boolean
  ): void {
    this.emit(session, {
      tabId: session.tabId,
      kind: 'state',
      state: 'error',
      mode,
      error: error instanceof Error ? error.message : String(error),
      ...(authRequired ? { authRequired: true } : {})
    })
  }

  private emit(session: ManagedSession, event: ExternalAgentEvent): void {
    this.emitToWindow(session.win, event)
  }

  private emitToWindow(win: ExternalAgentWindow, event: ExternalAgentEvent): void {
    if (!win.isDestroyed()) win.webContents.send('external-agent:event', event)
  }
}

function extractExternalTurnReplyText(turn: ExternalAgentTurn): string {
  let lastWorkIndex = -1
  for (let i = turn.blocks.length - 1; i >= 0; i--) {
    if (turn.blocks[i].kind !== 'text') {
      lastWorkIndex = i
      break
    }
  }
  const parts: string[] = []
  for (let i = lastWorkIndex + 1; i < turn.blocks.length; i++) {
    const block = turn.blocks[i]
    if (block.kind === 'text' && block.text) parts.push(block.text)
  }
  return parts.join('\n\n').trim() || turn.error?.trim() || ''
}
