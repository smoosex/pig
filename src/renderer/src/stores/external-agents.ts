/**
 * Renderer store for external CLI agent providers and active tabs.
 * Maintains capability-driven configOptions, slash commands, context usage, approval queues,
 * paginated turn windows, snapshot pre-hydration, history caching, and daemon pre-warming —
 * completely isolated from Pi SDK session state.
 */
import type { JSONContent } from '@tiptap/core'
import { create } from 'zustand'
import { loadExternalAgentPane } from '../components/external-agents/pane-loader'
import { textToComposerDocument } from '../components/composer/document'
import { api } from '../ipc/api'
import type {
  ExternalAgentAccountQuota,
  ExternalAgentArtifact,
  ExternalAgentCommand,
  ExternalAgentConfigOption,
  ExternalAgentConnectionState,
  ExternalAgentEvent,
  ExternalAgentOpenResult,
  ExternalAgentPermissionRequest,
  ExternalAgentPromptPayload,
  ExternalAgentProviderId,
  ExternalAgentProviderSettingsPatch,
  ExternalAgentProviderStatus,
  ExternalAgentQueuedItem,
  ExternalAgentSessionSnapshot,
  ExternalAgentSessionSummary,
  ExternalAgentTurn,
  ExternalAgentTurnBlock,
  ExternalAgentTurnPage,
  ExternalAgentTurnSummary,
  ExternalAgentUsage,
  ExternalAgentViewMode,
  FollowUpAction,
  PromptStreamingBehavior
} from '../ipc/api'
import {
  coalesceExternalStreamEvent,
  externalPathComparisonKey,
  formatPromptDisplayText,
  reconcileReplayedTurns,
  reduceTurnEvent,
  reduceTurnEvents,
  sameExternalPath
} from '../../../shared/external-agents-reducer'
import type { PastedTextDisplayMetadata } from '../../../shared/pasted-text'
import { failureMessage } from '../lib/ipc-error'
import { useComposerDraftsStore } from './composer-drafts'

export type { ExternalAgentTurn, ExternalAgentTurnBlock }
export { reconcileReplayedTurns }

const OLDER_PAGE_TURNS = 20
const MAX_OLDER_PAGE_TURNS = 60
const MAX_BUFFERED_TERMINAL_EVENTS = 200

export interface ExternalAgentSessionState {
  tabId: string
  provider: ExternalAgentProviderId
  externalSessionId: string
  cwd: string
  mode: ExternalAgentViewMode
  state: ExternalAgentConnectionState
  error: string | null
  authRequired: boolean
  turns: ExternalAgentTurn[]
  turnStart: number
  totalTurns: number
  hasMoreTurns: boolean
  turnSummary: ExternalAgentTurnSummary[]
  loadingOlder: boolean
  loadOlderError: string | null
  configOptions: ExternalAgentConfigOption[]
  commands: ExternalAgentCommand[]
  usage: ExternalAgentUsage | null
  artifacts: ExternalAgentArtifact[]
  artifactRevision: number
  artifactFileRevisions: Record<string, number>
  pendingPermissions: ExternalAgentPermissionRequest[]
  steeringQueue: ExternalAgentQueuedItem[]
  followUpQueue: ExternalAgentQueuedItem[]
  terminalExit: { exitCode: number; signal: number | null } | null
  unread: boolean
  initialized: boolean
}

export type ExternalTerminalStreamEvent =
  | { kind: 'output'; data: string }
  | { kind: 'exit'; exitCode: number; signal: number | null }
  | { kind: 'failed'; message: string }

type TerminalListener = (event: ExternalTerminalStreamEvent) => void

// Raw terminal chunks bypass React state so xterm renders at full PTY throughput.
const terminalListeners = new Map<string, Set<TerminalListener>>()
const terminalBuffers = new Map<string, ExternalTerminalStreamEvent[]>()

export function subscribeExternalTerminal(tabId: string, listener: TerminalListener): () => void {
  let listeners = terminalListeners.get(tabId)
  if (!listeners) {
    listeners = new Set()
    terminalListeners.set(tabId, listeners)
  }
  listeners.add(listener)
  const queued = terminalBuffers.get(tabId)
  if (queued?.length) {
    terminalBuffers.delete(tabId)
    for (const item of queued) listener(item)
  }
  return () => {
    listeners?.delete(listener)
    if (listeners?.size === 0) terminalListeners.delete(tabId)
  }
}

function dispatchTerminalEvent(tabId: string, event: ExternalTerminalStreamEvent): void {
  const listeners = terminalListeners.get(tabId)
  if (listeners?.size) {
    for (const listener of listeners) listener(event)
    return
  }
  let buf = terminalBuffers.get(tabId)
  if (!buf) {
    buf = []
    terminalBuffers.set(tabId, buf)
  }
  buf.push(event)
  if (buf.length > MAX_BUFFERED_TERMINAL_EVENTS) buf.shift()
}

// Renderer-only editor metadata for queued prompts so dispatched bubbles keep inline chips
// and clicking Edit on a queued row restores the original Tiptap document.
const queuedDraftMeta = new Map<
  string,
  { tabId: string; draftJson?: JSONContent; userDisplay?: PastedTextDisplayMetadata }
>()

function clearQueuedMetaForTab(tabId: string): void {
  for (const [id, entry] of queuedDraftMeta) {
    if (entry.tabId === tabId) queuedDraftMeta.delete(id)
  }
}

function emptySession(params: {
  tabId: string
  provider: ExternalAgentProviderId
  externalSessionId: string
  cwd: string
  mode: ExternalAgentViewMode
}): ExternalAgentSessionState {
  return {
    ...params,
    state: 'idle',
    error: null,
    authRequired: false,
    turns: [],
    turnStart: 0,
    totalTurns: 0,
    hasMoreTurns: false,
    turnSummary: [],
    loadingOlder: false,
    loadOlderError: null,
    configOptions: [],
    commands: [],
    usage: null,
    artifacts: [],
    artifactRevision: 0,
    artifactFileRevisions: {},
    pendingPermissions: [],
    steeringQueue: [],
    followUpQueue: [],
    terminalExit: null,
    unread: false,
    initialized: false
  }
}

function mergeUsage(
  prev: ExternalAgentUsage | null,
  next: ExternalAgentUsage | null
): ExternalAgentUsage | null {
  if (!next) return prev
  const tokens = next.tokens ?? prev?.tokens
  const tier = next.tier ?? prev?.tier
  return {
    used: next.size > 0 || !prev ? next.used : prev.used,
    size: next.size > 0 ? next.size : (prev?.size ?? 0),
    ...(tokens ? { tokens } : {}),
    ...(tier ? { tier } : {})
  }
}

function applySnapshotToSession(
  cur: ExternalAgentSessionState,
  snapshot: ExternalAgentSessionSnapshot
): ExternalAgentSessionState {
  const totalTurns = Math.max(snapshot.totalTurns ?? snapshot.turns.length, snapshot.turns.length)
  const turnStart = Math.max(0, totalTurns - snapshot.turns.length)
  return {
    ...cur,
    turns: snapshot.turns,
    turnStart,
    totalTurns,
    hasMoreTurns: Boolean(snapshot.truncated || turnStart > 0),
    configOptions: cur.configOptions.length > 0 ? cur.configOptions : snapshot.configOptions,
    commands: cur.commands.length > 0 ? cur.commands : snapshot.commands,
    usage: mergeUsage(cur.usage, snapshot.usage),
    artifacts: cur.artifacts.length > 0 ? cur.artifacts : (snapshot.artifacts ?? [])
  }
}

function applyTurnPageToSession(
  cur: ExternalAgentSessionState,
  page: ExternalAgentTurnPage
): ExternalAgentSessionState {
  return {
    ...cur,
    turns: reconcileReplayedTurns(cur.turns, page.turns),
    turnStart: page.startIndex,
    totalTurns: page.totalTurns,
    hasMoreTurns: page.hasMore,
    ...(page.summary ? { turnSummary: page.summary } : {}),
    loadingOlder: false,
    loadOlderError: null
  }
}

export function reduceExternalAgentEvent(
  current: ExternalAgentSessionState,
  event: ExternalAgentEvent,
  isActiveTab: boolean
): ExternalAgentSessionState {
  switch (event.kind) {
    case 'state':
      return {
        ...current,
        state: event.state,
        mode: event.mode,
        error: event.error ?? (event.state === 'error' ? current.error : null),
        authRequired: event.authRequired ?? (event.state === 'ready' || event.state === 'running' ? false : current.authRequired),
        ...(event.state === 'ready' && event.mode === 'terminal' ? { terminalExit: null } : {})
      }

    case 'session-meta':
      return event.externalSessionId ? { ...current, externalSessionId: event.externalSessionId } : current

    case 'user-chunk':
    case 'thought-chunk':
    case 'text-chunk':
    case 'tool-call':
    case 'plan':
    case 'turn-complete': {
      const nextTurns = reduceTurnEvent(current.turns, event, event.kind !== 'turn-complete' && current.state === 'running')
      if (!nextTurns) return current
      const totalTurns = Math.max(current.totalTurns, current.turnStart + nextTurns.length)
      return {
        ...current,
        turns: nextTurns,
        totalTurns,
        ...(event.kind === 'turn-complete' ? { artifactRevision: current.artifactRevision + 1 } : {}),
        ...(event.kind === 'turn-complete' && !isActiveTab ? { unread: true } : {})
      }
    }

    case 'config-options':
      return { ...current, configOptions: event.options }

    case 'commands':
      return { ...current, commands: event.commands }

    case 'usage':
      return { ...current, usage: mergeUsage(current.usage, event.usage) }

    case 'artifacts':
      return { ...current, artifacts: event.artifacts, artifactRevision: current.artifactRevision + 1 }

    case 'artifact-changed': {
      const key = externalPathComparisonKey(event.path)
      return {
        ...current,
        artifactFileRevisions: {
          ...current.artifactFileRevisions,
          [key]: (current.artifactFileRevisions[key] ?? 0) + 1
        }
      }
    }

    case 'queue-update':
      return { ...current, steeringQueue: event.steering, followUpQueue: event.followUp }

    case 'queue-dispatched': {
      const meta = queuedDraftMeta.get(event.queueId)
      if (meta) queuedDraftMeta.delete(event.queueId)
      const userText = formatPromptDisplayText(event.payload)
      const display = meta?.userDisplay && meta.userDisplay.body === userText ? meta.userDisplay : undefined
      const turns: ExternalAgentTurn[] = [
        ...current.turns,
        {
          id: `turn-${current.turnStart + current.turns.length + 1}`,
          userText,
          ...(event.payload.images?.length ? { userImages: event.payload.images } : {}),
          ...(display ? { userDisplay: display } : {}),
          optimistic: true,
          blocks: [],
          streaming: true,
          startedAt: Date.now()
        }
      ]
      return {
        ...current,
        state: 'running',
        error: null,
        turns,
        totalTurns: Math.max(current.totalTurns, current.turnStart + turns.length)
      }
    }

    case 'permission-request':
      return current.pendingPermissions.some((p) => p.requestId === event.request.requestId)
        ? current
        : { ...current, pendingPermissions: [...current.pendingPermissions, event.request] }

    case 'permission-cleared':
      return { ...current, pendingPermissions: current.pendingPermissions.filter((p) => p.requestId !== event.requestId) }

    case 'terminal-exit':
      return { ...current, terminalExit: { exitCode: event.exitCode, signal: event.signal } }

    case 'terminal-failed':
      return { ...current, error: event.message }

    default:
      return current
  }
}

interface ExternalAgentsStore {
  providers: ExternalAgentProviderStatus[]
  providersLoaded: boolean
  providersLoading: boolean
  providersError: string | null
  sessions: Record<string, ExternalAgentSessionState>
  historyByCwd: Record<string, ExternalAgentSessionSummary[]>
  quotaByProvider: Partial<Record<ExternalAgentProviderId, ExternalAgentAccountQuota>>
  quotaLoading: Partial<Record<ExternalAgentProviderId, boolean>>
  loadProviders: (refresh?: boolean) => Promise<ExternalAgentProviderStatus[]>
  probeProviderConfigOptions: (provider: ExternalAgentProviderId) => Promise<ExternalAgentConfigOption[]>
  warmInstalledProviders: () => Promise<void>
  updateProviderSettings: (
    provider: ExternalAgentProviderId,
    patch: ExternalAgentProviderSettingsPatch
  ) => Promise<ExternalAgentProviderStatus>
  loadHistoryForCwd: (cwd: string) => Promise<ExternalAgentSessionSummary[]>
  loadAccountQuota: (provider: ExternalAgentProviderId, refresh?: boolean) => Promise<ExternalAgentAccountQuota | null>
  prepareRestoredTabs: (
    tabs: Array<{
      id: string
      cwd: string
      externalAgent: {
        provider: ExternalAgentProviderId
        externalSessionId: string
        mode: ExternalAgentViewMode
        skipPermissions?: boolean
      }
    }>,
    visibleTabIds: ReadonlySet<string> | string | null | undefined
  ) => Promise<void>
  prehydrateSnapshot: (params: {
    tabId: string
    provider: ExternalAgentProviderId
    externalSessionId: string
    cwd: string
    mode: ExternalAgentViewMode
  }) => Promise<void>
  hydrateOpenResult: (result: ExternalAgentOpenResult) => void
  ensureConnected: (params: {
    tabId: string
    provider: ExternalAgentProviderId
    externalSessionId: string
    cwd: string
    mode: ExternalAgentViewMode
    skipPermissions?: boolean
    cols?: number
    rows?: number
  }) => Promise<ExternalAgentOpenResult | null>
  loadOlderTurns: (tabId: string, target?: number) => Promise<void>
  switchMode: (tabId: string, mode: ExternalAgentViewMode, cols?: number, rows?: number) => Promise<void>
  sendPrompt: (
    tabId: string,
    payload: ExternalAgentPromptPayload,
    options?: {
      behavior?: PromptStreamingBehavior
      userDisplay?: PastedTextDisplayMetadata
      draftJson?: JSONContent
    }
  ) => Promise<void>
  queueAction: (tabId: string, queueId: string, action: FollowUpAction) => Promise<void>
  cancelTurn: (tabId: string) => Promise<void>
  setConfigOption: (tabId: string, configId: string, value: string) => Promise<void>
  replyPermission: (tabId: string, requestId: string, optionId: string | null) => Promise<void>
  startLoginTerminal: (params: {
    tabId: string
    provider: ExternalAgentProviderId
    cwd: string
    cols: number
    rows: number
  }) => Promise<void>
  markRead: (tabId: string) => void
  disposeSession: (tabId: string) => void
}

type TabMetaSync = (tabId: string, patch: { title?: string; mode?: ExternalAgentViewMode; skipPermissions?: boolean; externalSessionId?: string }) => void
let tabMetaSync: TabMetaSync | null = null
let activeTabReader: (() => string | null) | null = null

/** Registered by the sessions store so external-agent title/mode updates mirror onto OpenTabs without circular imports. */
export function bindExternalAgentTabBridge(sync: TabMetaSync, getActiveTabId: () => string | null): void {
  tabMetaSync = sync
  activeTabReader = getActiveTabId
}

const inFlightConnect = new Map<string, Promise<ExternalAgentOpenResult | null>>()
const inFlightSnapshot = new Map<string, Promise<void>>()
const inFlightOlder = new Map<string, Promise<void>>()
const warmedProviders = new Set<ExternalAgentProviderId>()

function dedupe<T>(map: Map<string, Promise<T>>, key: string, run: () => Promise<T>): Promise<T> {
  const existing = map.get(key)
  if (existing) return existing
  const promise = run().finally(() => { map.delete(key) })
  map.set(key, promise)
  return promise
}

// Per-frame coalescer for high-frequency live `thought-chunk` / `text-chunk` / `tool-call` updates.
const pendingStreamEvents = new Map<string, ExternalAgentEvent[]>()
let streamFlushHandle: number | null = null

function reduceCoalescedStreamBatch(
  current: ExternalAgentSessionState,
  events: readonly ExternalAgentEvent[]
): ExternalAgentSessionState {
  if (events.length === 0) return current
  const nextTurns = reduceTurnEvents(current.turns, events, current.state === 'running')
  if (!nextTurns) return current
  return {
    ...current,
    turns: nextTurns,
    totalTurns: Math.max(current.totalTurns, current.turnStart + nextTurns.length)
  }
}

function flushStreamEvents(): void {
  streamFlushHandle = null
  if (pendingStreamEvents.size === 0) return
  const batches = [...pendingStreamEvents.entries()]
  pendingStreamEvents.clear()
  useExternalAgentsStore.setState((state) => {
    let sessions: Record<string, ExternalAgentSessionState> | null = null
    for (const [tabId, events] of batches) {
      const current = (sessions ?? state.sessions)[tabId]
      if (!current) continue
      const next = reduceCoalescedStreamBatch(current, events)
      if (next !== current) {
        sessions ??= { ...state.sessions }
        sessions[tabId] = next
      }
    }
    return sessions ? { sessions } : state
  })
}

function scheduleStreamFlush(): void {
  if (streamFlushHandle !== null) return
  if (typeof requestAnimationFrame === 'function') {
    streamFlushHandle = requestAnimationFrame(flushStreamEvents)
  } else {
    streamFlushHandle = 1
    queueMicrotask(flushStreamEvents)
  }
}

function isSyntheticExternalId(id: string): boolean {
  return !id || id.startsWith('auth-') || id.startsWith('creating-')
}

export const useExternalAgentsStore = create<ExternalAgentsStore>((set, get) => {
  const patchSession = (
    tabId: string,
    updater: (cur: ExternalAgentSessionState) => ExternalAgentSessionState | null
  ) => set((state) => {
    const cur = state.sessions[tabId]
    if (!cur) return state
    const next = updater(cur)
    return !next || next === cur ? state : { sessions: { ...state.sessions, [tabId]: next } }
  })

  const upsertSession = (
    tabId: string,
    updater: (cur: ExternalAgentSessionState | undefined) => ExternalAgentSessionState | null
  ) => set((state) => {
    const cur = state.sessions[tabId]
    const next = updater(cur)
    return !next || next === cur ? state : { sessions: { ...state.sessions, [tabId]: next } }
  })

  return {
    providers: [],
    providersLoaded: false,
    providersLoading: false,
    providersError: null,
    sessions: {},
    historyByCwd: {},
    quotaByProvider: {},
    quotaLoading: {},

    loadProviders: async (refresh = false) => {
      set({ providersLoading: true, providersError: null })
      try {
        const providers = await api.externalAgents.listProviders(refresh)
        set({ providers, providersLoaded: true, providersLoading: false })
        return providers
      } catch (error) {
        set({ providersLoading: false, providersError: failureMessage(error) })
        return get().providers
      }
    },

    probeProviderConfigOptions: async (provider) => {
      const options = await api.externalAgents.probeProviderConfigOptions(provider)
      set((state) => ({
        providers: state.providers.map((item) =>
          item.id === provider ? { ...item, cachedConfigOptions: options } : item
        )
      }))
      return options
    },

    warmInstalledProviders: async () => {
      if (!api.externalAgents?.warmProvider) return
      const list = get().providersLoaded ? get().providers : await get().loadProviders()
      for (const provider of list) {
        if (!provider.installed || !provider.capabilities.gui || warmedProviders.has(provider.id)) continue
        warmedProviders.add(provider.id)
        void api.externalAgents.warmProvider(provider.id).catch(() => { warmedProviders.delete(provider.id) })
      }
    },

    updateProviderSettings: async (provider, patch) => {
      const updated = await api.externalAgents.updateProviderSettings(provider, patch)
      warmedProviders.delete(provider)
      set((state) => ({
        providers: state.providers.some((item) => item.id === provider)
          ? state.providers.map((item) => (item.id === provider ? updated : item))
          : [...state.providers, updated]
      }))
      return updated
    },

    loadHistoryForCwd: async (cwd) => {
      const list = get().providersLoaded ? get().providers : await get().loadProviders()
      const installed = list.filter((p) => p.installed && p.capabilities.listHistory)
      if (installed.length === 0) return []
      const results = await Promise.all(installed.map((p) => api.externalAgents.listSessions(p.id, cwd)))
      const exact = results
        .flat()
        .filter((item) => !item.cwd || sameExternalPath(item.cwd, cwd))
        .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
      set((state) => ({ historyByCwd: { ...state.historyByCwd, [cwd]: exact } }))
      return exact
    },

    loadAccountQuota: async (provider, refresh = false) => {
      if (!api.externalAgents?.getAccountQuota) return null
      set((state) => ({ quotaLoading: { ...state.quotaLoading, [provider]: true } }))
      try {
        const quota = await api.externalAgents.getAccountQuota(provider, refresh)
        set((state) => ({
          quotaByProvider: { ...state.quotaByProvider, [provider]: quota },
          quotaLoading: { ...state.quotaLoading, [provider]: false }
        }))
        return quota
      } catch (error) {
        const fallback: ExternalAgentAccountQuota = {
          provider,
          fetchedAt: Date.now(),
          groups: [],
          error: failureMessage(error)
        }
        set((state) => ({
          quotaByProvider: { ...state.quotaByProvider, [provider]: fallback },
          quotaLoading: { ...state.quotaLoading, [provider]: false }
        }))
        return fallback
      }
    },

    prepareRestoredTabs: async (tabs, visibleTabIds) => {
      if (tabs.length === 0) return
      const visibleSet =
        visibleTabIds instanceof Set
          ? visibleTabIds
          : typeof visibleTabIds === 'string' && visibleTabIds
            ? new Set([visibleTabIds])
            : new Set<string>()
      const warmedPairs = new Set<string>()
      for (const tab of tabs) {
        if (tab.externalAgent.mode === 'terminal') continue
        const key = `${tab.externalAgent.provider}:${tab.externalAgent.skipPermissions ? 'skip' : 'std'}`
        if (warmedPairs.has(key)) continue
        warmedPairs.add(key)
        void api.externalAgents?.warmProvider?.(tab.externalAgent.provider, tab.externalAgent.skipPermissions)?.catch(() => {})
      }
      const visibleTabs = tabs.filter((tab) => visibleSet.has(tab.id))
      if (visibleTabs.length === 0) {
        void loadExternalAgentPane().catch(() => {})
        return
      }
      await Promise.all([
        loadExternalAgentPane().catch(() => {}),
        ...visibleTabs.map((tab) =>
          get().prehydrateSnapshot({
            tabId: tab.id,
            provider: tab.externalAgent.provider,
            externalSessionId: tab.externalAgent.externalSessionId,
            cwd: tab.cwd,
            mode: tab.externalAgent.mode
          })
        ),
        ...(visibleTabs.some((tab) => tab.externalAgent.mode === 'terminal')
          ? [import('../components/external-agents/ExternalAgentTerminalView').catch(() => {})]
          : [])
      ])
      // Start connecting visible GUI tabs immediately in the background instead of waiting for React mount.
      for (const tab of visibleTabs) {
        if (tab.externalAgent.mode !== 'gui' || isSyntheticExternalId(tab.externalAgent.externalSessionId)) continue
        void get().ensureConnected({
          tabId: tab.id,
          provider: tab.externalAgent.provider,
          externalSessionId: tab.externalAgent.externalSessionId,
          cwd: tab.cwd,
          mode: tab.externalAgent.mode,
          ...(tab.externalAgent.skipPermissions ? { skipPermissions: true } : {})
        })
      }
    },

    prehydrateSnapshot: async (params) => {
      if (params.mode !== 'gui' || isSyntheticExternalId(params.externalSessionId)) return
      const existing = get().sessions[params.tabId]
      if (existing && (existing.initialized || existing.turns.length > 0)) return
      return dedupe(inFlightSnapshot, params.tabId, async () => {
        try {
          const snapshot = await api.externalAgents?.readSnapshot?.(params.provider, params.externalSessionId)
          if (!snapshot?.turns.length) return
          upsertSession(params.tabId, (cur) => {
            const base = cur ?? emptySession(params)
            return base.initialized || base.turns.length > 0 ? null : applySnapshotToSession(base, snapshot)
          })
        } catch {
          // Best-effort local UI cache hydration.
        }
      })
    },

    hydrateOpenResult: (result) => {
      pendingStreamEvents.delete(result.tabId)
      upsertSession(result.tabId, (prev) => {
        const base = prev ?? emptySession({
          tabId: result.tabId,
          provider: result.provider,
          externalSessionId: result.externalSessionId,
          cwd: result.cwd,
          mode: result.mode
        })
        const tail = base.turns.at(-1)
        const pendingQueuedTurn = result.running && tail?.optimistic && tail.streaming ? tail : undefined
        const next: ExternalAgentSessionState = {
          ...base,
          mode: result.mode,
          state: result.authRequired ? 'error' : result.running ? 'running' : 'ready',
          authRequired: Boolean(result.authRequired),
          configOptions: result.configOptions.length > 0 ? result.configOptions : base.configOptions,
          commands: result.commands.length > 0 ? result.commands : base.commands,
          usage: mergeUsage(base.usage, result.usage),
          artifacts: result.artifacts?.length ? result.artifacts : base.artifacts,
          artifactRevision: base.artifactRevision + (result.artifacts?.length ? 1 : 0),
          ...(result.pendingPermissions?.length
            ? {
                pendingPermissions: [
                  ...base.pendingPermissions,
                  ...result.pendingPermissions.filter(
                    (req) => !base.pendingPermissions.some((existing) => existing.requestId === req.requestId)
                  )
                ]
              }
            : {}),
          initialized: true
        }
        if (!result.turnPage) return next
        const paged = applyTurnPageToSession(next, result.turnPage)
        if (!pendingQueuedTurn || paged.turns.at(-1) === pendingQueuedTurn) return paged
        const turns = [...paged.turns, pendingQueuedTurn]
        return {
          ...paged,
          turns,
          totalTurns: Math.max(paged.totalTurns, paged.turnStart + turns.length)
        }
      })
    },

    ensureConnected: async (params) => {
      if (params.externalSessionId.startsWith('creating-')) return null
      const existing = get().sessions[params.tabId]
      if (existing?.initialized && (existing.state === 'ready' || existing.state === 'running' || existing.state === 'connecting')) {
        return null
      }
      return dedupe(inFlightConnect, params.tabId, async () => {
        upsertSession(params.tabId, (cur) => ({
          ...(cur ?? emptySession(params)),
          state: 'connecting',
          error: null,
          mode: params.mode
        }))
        if (params.mode === 'gui' && !isSyntheticExternalId(params.externalSessionId) && !get().sessions[params.tabId]?.turns.length) {
          void get().prehydrateSnapshot(params)
        }
        try {
          const result = await api.externalAgents.openSession(params)
          get().hydrateOpenResult(result)
          tabMetaSync?.(result.tabId, {
            ...(result.title ? { title: result.title } : {}),
            ...(result.externalSessionId ? { externalSessionId: result.externalSessionId } : {}),
            mode: result.mode,
            skipPermissions: Boolean(result.skipPermissions)
          })
          return result
        } catch (error) {
          patchSession(params.tabId, (cur) => ({ ...cur, state: 'error', error: failureMessage(error), initialized: false }))
          return null
        }
      })
    },

    loadOlderTurns: async (tabId, target) => {
      const initial = get().sessions[tabId]
      if (!initial?.initialized || (!initial.hasMoreTurns && initial.turnStart === 0)) return
      return dedupe(inFlightOlder, tabId, async () => {
        const cur = get().sessions[tabId]
        if (!cur?.initialized || (!cur.hasMoreTurns && cur.turnStart === 0)) return
        const currentStart = cur.turnStart
        const wanted = Math.min(target ?? currentStart - OLDER_PAGE_TURNS, currentStart - 1)
        const from = Math.max(0, wanted, currentStart - MAX_OLDER_PAGE_TURNS)
        const count = Math.max(1, currentStart - from)
        patchSession(tabId, (s) => ({ ...s, loadingOlder: true, loadOlderError: null }))
        try {
          const page = await api.externalAgents.getTurnWindow(tabId, from, count)
          patchSession(tabId, (s) => {
            if (s.turnStart !== currentStart) return null
            const overlap = Math.max(0, page.startIndex + page.turns.length - s.turnStart)
            const prepended = overlap > 0 ? page.turns.slice(0, page.turns.length - overlap) : page.turns
            const turns = prepended.length > 0 ? [...prepended, ...s.turns] : s.turns
            return {
              ...s,
              turns,
              turnStart: page.startIndex,
              totalTurns: Math.max(page.totalTurns, page.startIndex + turns.length),
              hasMoreTurns: page.hasMore,
              ...(page.summary ? { turnSummary: page.summary } : {}),
              loadingOlder: false,
              loadOlderError: null
            }
          })
        } catch (error) {
          patchSession(tabId, (s) => ({ ...s, loadingOlder: false, loadOlderError: failureMessage(error) }))
        }
      })
    },

    switchMode: async (tabId, mode, cols, rows) => {
      if (!get().sessions[tabId]) return
      terminalBuffers.delete(tabId)
      pendingStreamEvents.delete(tabId)
      patchSession(tabId, (cur) => ({
        ...cur,
        // Stale-while-revalidate: immediately reveal cached turns when switching back to Chat View.
        ...(mode === 'gui' && cur.turns.length > 0 ? { mode: 'gui' } : {}),
        state: 'switching',
        error: null,
        terminalExit: null
      }))
      try {
        const result = await api.externalAgents.switchMode({ tabId, mode, cols, rows })
        get().hydrateOpenResult(result)
        tabMetaSync?.(tabId, { mode: result.mode, ...(result.title ? { title: result.title } : {}) })
      } catch (error) {
        patchSession(tabId, (cur) => ({ ...cur, state: 'error', error: failureMessage(error) }))
      }
    },

    sendPrompt: async (tabId, payload, options) => {
      const current = get().sessions[tabId]
      if (!current) return
      const behavior = options?.behavior ?? 'followUp'
      const userText = formatPromptDisplayText(payload)
      const display = options?.userDisplay && options.userDisplay.body === userText ? options.userDisplay : undefined
      const optimisticId = `turn-opt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const dispatchImmediately = current.state === 'ready'

      if (dispatchImmediately) {
        const startedAt = Date.now()
        patchSession(tabId, (cur) => {
          const turns = [
            ...cur.turns,
            {
              id: optimisticId,
              userText,
              ...(payload.images?.length ? { userImages: payload.images } : {}),
              ...(display ? { userDisplay: display } : {}),
              optimistic: true,
              blocks: [],
              streaming: true,
              startedAt
            }
          ]
          return {
            ...cur,
            state: 'running',
            error: null,
            turns,
            totalTurns: Math.max(cur.totalTurns, cur.turnStart + turns.length)
          }
        })
      }

      try {
        const result = await api.externalAgents.sendPrompt(tabId, payload, behavior)
        if (result?.status === 'queued') {
          if (dispatchImmediately) {
            patchSession(tabId, (cur) => {
              const idx = cur.turns.findIndex((item) => item.id === optimisticId)
              if (idx < 0) return null
              const turns = [...cur.turns.slice(0, idx), ...cur.turns.slice(idx + 1)]
              return { ...cur, turns, totalTurns: Math.max(cur.turnStart + turns.length, cur.totalTurns - 1) }
            })
          }
          if (result.queueId && (options?.draftJson || display)) {
            const latest = get().sessions[tabId]
            const stillQueued = Boolean(
              latest?.steeringQueue.some((item) => item.id === result.queueId) ||
              latest?.followUpQueue.some((item) => item.id === result.queueId)
            )
            if (stillQueued) {
              queuedDraftMeta.set(result.queueId, {
                tabId,
                ...(options?.draftJson ? { draftJson: options.draftJson } : {}),
                ...(display ? { userDisplay: display } : {})
              })
            } else if (display) {
              // If `queue-dispatched` already fired before IPC returned, attach display metadata in place.
              patchSession(tabId, (cur) => {
                const last = cur.turns.at(-1)
                if (!last || !last.streaming || last.userText !== userText || last.userDisplay) return null
                const turns = cur.turns.slice()
                turns[turns.length - 1] = { ...last, userDisplay: display }
                return { ...cur, turns }
              })
            }
          }
        } else if (!dispatchImmediately) {
          const startedAt = Date.now()
          patchSession(tabId, (cur) => {
            const last = cur.turns.at(-1)
            if (last && last.streaming && last.userText === userText) {
              if (!display || last.userDisplay) return null
              const turns = cur.turns.slice()
              turns[turns.length - 1] = { ...last, userDisplay: display }
              return { ...cur, state: 'running', error: null, turns }
            }
            const turns = [
              ...cur.turns,
              {
                id: `turn-${cur.turnStart + cur.turns.length + 1}`,
                userText,
                ...(payload.images?.length ? { userImages: payload.images } : {}),
                ...(display ? { userDisplay: display } : {}),
                optimistic: true,
                blocks: [],
                streaming: true,
                startedAt
              }
            ]
            return {
              ...cur,
              state: 'running',
              error: null,
              turns,
              totalTurns: Math.max(cur.totalTurns, cur.turnStart + turns.length)
            }
          })
        }
      } catch (error) {
        const message = failureMessage(error)
        if (dispatchImmediately) {
          patchSession(tabId, (cur) => {
            const turns = cur.turns.slice()
            const idx = turns.findIndex((item) => item.id === optimisticId)
            if (idx >= 0) turns[idx] = { ...turns[idx], streaming: false, error: message }
            return { ...cur, state: 'ready', error: message, turns }
          })
        } else {
          throw error
        }
      }
    },

    queueAction: async (tabId, queueId, action) => {
      const restored = await api.externalAgents.queueAction(tabId, queueId, action)
      if (action === 'dismiss') {
        queuedDraftMeta.delete(queueId)
        return
      }
      if (action === 'edit' && restored) {
        const meta = queuedDraftMeta.get(queueId)
        queuedDraftMeta.delete(queueId)
        useComposerDraftsStore.getState().restoreDraft(tabId, {
          content: meta?.draftJson ?? textToComposerDocument(restored.text),
          images: (restored.images ?? []).map((img) => ({
            id: crypto.randomUUID(),
            mimeType: img.mimeType,
            data: img.data
          }))
        })
      }
    },

    cancelTurn: (tabId) => api.externalAgents.cancelTurn(tabId),

    setConfigOption: async (tabId, configId, value) => {
      const configOptions = await api.externalAgents.setConfigOption(tabId, configId, value)
      patchSession(tabId, (cur) => ({ ...cur, configOptions }))
    },

    replyPermission: (tabId, requestId, optionId) => api.externalAgents.replyPermission(tabId, requestId, optionId),

    startLoginTerminal: async (params) => {
      terminalBuffers.delete(params.tabId)
      upsertSession(params.tabId, (cur) => ({
        ...(cur ?? emptySession({ ...params, externalSessionId: '', mode: 'terminal' })),
        mode: 'terminal',
        state: 'connecting',
        error: null,
        terminalExit: null
      }))
      await api.externalAgents.startLoginTerminal(params)
    },

    markRead: (tabId) => patchSession(tabId, (cur) => (cur.unread ? { ...cur, unread: false } : null)),

    disposeSession: (tabId) => {
      terminalBuffers.delete(tabId)
      pendingStreamEvents.delete(tabId)
      inFlightConnect.delete(tabId)
      inFlightSnapshot.delete(tabId)
      inFlightOlder.delete(tabId)
      clearQueuedMetaForTab(tabId)
      useComposerDraftsStore.getState().discard(tabId)
      set((state) => {
        if (!(tabId in state.sessions)) return state
        const sessions = { ...state.sessions }
        delete sessions[tabId]
        return { sessions }
      })
      if (!tabId.includes(':creating-')) void api.externalAgents?.closeSession(tabId).catch(() => {})
    }
  }
})

if (typeof window !== 'undefined' && window.api?.externalAgents?.onEvent) {
  window.api.externalAgents.onEvent((event) => {
    if (event.kind === 'terminal-output') {
      dispatchTerminalEvent(event.tabId, { kind: 'output', data: event.data })
      return
    }
    if (event.kind === 'terminal-exit') {
      dispatchTerminalEvent(event.tabId, { kind: 'exit', exitCode: event.exitCode, signal: event.signal })
    } else if (event.kind === 'terminal-failed') {
      dispatchTerminalEvent(event.tabId, { kind: 'failed', message: event.message })
    }

    if (event.kind === 'session-meta' && (event.title || event.skipPermissions !== undefined || event.externalSessionId)) {
      tabMetaSync?.(event.tabId, {
        ...(event.title ? { title: event.title } : {}),
        ...(event.skipPermissions !== undefined ? { skipPermissions: event.skipPermissions } : {}),
        ...(event.externalSessionId ? { externalSessionId: event.externalSessionId } : {})
      })
    } else if (event.kind === 'state') {
      tabMetaSync?.(event.tabId, { mode: event.mode })
    }

    if (event.kind === 'thought-chunk' || event.kind === 'text-chunk' || event.kind === 'tool-call') {
      let queue = pendingStreamEvents.get(event.tabId)
      if (!queue) {
        queue = []
        pendingStreamEvents.set(event.tabId, queue)
      }
      coalesceExternalStreamEvent(queue, event)
      scheduleStreamFlush()
      return
    }

    const queued = pendingStreamEvents.get(event.tabId)
    if (queued) pendingStreamEvents.delete(event.tabId)
    const isActive = activeTabReader?.() === event.tabId

    useExternalAgentsStore.setState((state) => {
      const current = state.sessions[event.tabId]
      if (!current) return state
      let next = queued ? reduceCoalescedStreamBatch(current, queued) : current
      next = reduceExternalAgentEvent(next, event, isActive)
      return next === current ? state : { sessions: { ...state.sessions, [event.tabId]: next } }
    })
  })
}
