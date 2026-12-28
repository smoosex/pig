/** Tab lifecycle, project-workspace restoration, and lazy session loading. */
import { api, type DiffScope, type OpenSessionRef, type OpenToolTab, type SessionMeta } from '../../ipc/api'
import { scopeLabel, useDiffStore } from '../diff'
import { fileKey, isDirty, useFilesStore } from '../files'
import { renamedPath } from '../../lib/worktree-paths'
import { useComposerDraftsStore } from '../composer-drafts'
import { isSubagentActive, useSubagentStore } from '../subagents'
import { useSplitLayoutStore, collectPaneNodes, paneOfTab } from '../split-layout'
import { newSessionId } from '../../lib/session-id'
import { resolveSpaceTargetCwd, resolveWorktreeSpaceId } from '../../../../shared/project-spaces'
import { changesTabId, externalAgentTabId, externalArtifactTabId, fileTabId } from '../../../../shared/tab-ids'
import { useExternalAgentsStore } from '../external-agents'
import { useProjectSpacesStore } from '../project-spaces'
import { t } from '../../lib/i18n'
import { fillEmptySessionTitle } from './catalog'
import { emptyRuntime } from './runtime'
import { captureSessionOpenEvents, discardSessionOpenEvents } from '../../chat/session-open-events'
import { fallbackTitle, isPlaceholderSessionTitle, sessionTitle } from './session-title'
import { restorePromptDraft } from './restore-prompt'
import { applyVisibleOrder, neighbourAmong, neighbourTab, persistableIds, sameScopeTabs, isStandaloneTab } from './tab-order'
import type { OpenTab, SessionsStore, SessionSlice } from './types'
import { failureMessage } from '../../lib/ipc-error'

/** The scope a changes tab starts on, and what a workspace restored without one shows. */
const DEFAULT_SCOPE: DiffScope = 'all'

type PendingOpen = { sessionId: string; cwd: string; promise: Promise<OpenSessionRef | undefined>; cancelled: boolean }

export { fileTabId }

function makeExternalAgentTab(params: {
  id: string
  cwd: string
  title: string
  provider: NonNullable<OpenTab['externalAgent']>['provider']
  externalSessionId: string
  mode: NonNullable<OpenTab['externalAgent']>['mode']
  skipPermissions?: boolean
}): OpenTab {
  return {
    id: params.id,
    cwd: params.cwd,
    title: params.title,
    kind: 'external-agent',
    loadState: 'ready',
    externalAgent: {
      provider: params.provider,
      externalSessionId: params.externalSessionId,
      mode: params.mode,
      ...(params.skipPermissions ? { skipPermissions: true } : {})
    }
  }
}

/** One history diff pane per session: opening another turn's diff in that session retargets it. */
export function turnDiffTabId(sessionId: string): string {
  return `turn-diff:${sessionId}`
}

/** Drops a draft slot, but only while `cwd` still points at `sessionId`. */
function dropDraftSlot(
  cwd: string,
  sessionId: string
): (state: SessionsStore) => Partial<Pick<SessionsStore, 'draftSessionByCwd' | 'runtime'>> {
  return (state) => {
    if (state.draftSessionByCwd[cwd] !== sessionId) return {}
    useComposerDraftsStore.getState().discard(sessionId)
    const draftSessionByCwd = { ...state.draftSessionByCwd }
    const runtime = { ...state.runtime }
    delete draftSessionByCwd[cwd]
    delete runtime[sessionId]
    return { draftSessionByCwd, runtime }
  }
}

export const createTabsSlice: SessionSlice<
  | 'openTabs'
  | 'activeTabId'
  | 'currentProjectCwd'
  | 'restoredProjectCwd'
  | 'activeSessionByCwd'
  | 'activeTabByCwd'
  | 'draftSessionByCwd'
  | 'draftSessionErrorByCwd'
  | 'workspaceRestoreReady'
  | 'workspaceRestoreError'
  | 'workspaceError'
  | 'initializeProjectWorkspaces'
  | 'selectProjectCwd'
  | 'activateTab'
  | 'openExisting'
  | 'attachAgentSession'
  | 'openChangesTab'
  | 'openFileTab'
  | 'pinFileTab'
  | 'openTurnDiffTab'
  | 'openBrowserTab'
  | 'adoptBrowserPopup'
  | 'openTerminalTab'
  | 'createExternalAgentTab'
  | 'openExternalAgentSessionTab'
  | 'forkExternalAgentTab'
  | 'updateExternalAgentTab'
  | 'openExternalArtifactTab'
  | 'setBrowserTarget'
  | 'moveFileTab'
  | 'setChangesScope'
  | 'acquireProjectDraft'
  | 'releaseProjectDraft'
  | 'promoteDraft'
  | 'clearActiveProject'
  | 'invalidateSelection'
  | 'cancelPendingOpens'
  | 'newSession'
  | 'forkSession'
  | 'closeTab'
  | 'reorderTabs'
  | 'setActive'
  | 'renameTab'
  | 'relabelTabs'
  | 'previewSessionTitle'
> = (set, get) => {
  const opening = new Map<string, PendingOpen>()
  const closing = new Map<string, Promise<void>>()
  const draftCreation = new Map<string, Promise<void>>()
  const draftLeases = new Map<string, number>()
  /** A cwd whose create failed while its slot stayed: the next attempt has to create it again. */
  const draftRetry = new Set<string>()
  /** A promote waiting on the create on its way holds the slot for that moment. */
  const draftPromotions = new Set<string>()
  let initializeRequest: Promise<void> | null = null
  let selectionVersion = 0
  let persistenceVersion = 0
  let lastActiveStandaloneTabId: string | null = null

  /**
   * Creates the session a draft slot already owns. The slot is written before this runs, so the home
   * composer keeps whatever the reader typed whichever way the create goes: a failure leaves the slot
   * and flags a retry instead of throwing the draft away.
   */
  function createDraftSession(cwd: string, sessionId: string): Promise<void> {
    const request = (async () => {
      try {
        await api.createSession(cwd, sessionId)
        // A promote during the round trip hands the session to the tab; only a draft nobody is
        // waiting for any more is worth discarding.
        if (
          get().draftSessionByCwd[cwd] === sessionId &&
          (draftLeases.get(cwd) ?? 0) === 0 &&
          !draftPromotions.has(cwd)
        ) {
          set(dropDraftSlot(cwd, sessionId))
          await api.discardDraftSession(sessionId)
          return
        }
        set((state) => ({
          draftSessionErrorByCwd: { ...state.draftSessionErrorByCwd, [cwd]: undefined }
        }))
        if (!get().runtime[sessionId]) return
        try {
          await get().loadControls(sessionId)
        } catch (error) {
          get().setControlsStatus(sessionId, { controlsError: failureMessage(error) })
        }
      } catch (error) {
        if (get().draftSessionByCwd[cwd] !== sessionId) return
        // Nobody is holding this draft any more: a slot left behind would keep a session main never
        // made alive for good, and there is no composer left to report the failure to.
        if ((draftLeases.get(cwd) ?? 0) === 0) {
          draftRetry.delete(cwd)
          set((state) => ({
            ...dropDraftSlot(cwd, sessionId)(state),
            draftSessionErrorByCwd: { ...state.draftSessionErrorByCwd, [cwd]: undefined }
          }))
          void api.discardDraftSession(sessionId).catch(() => {})
          return
        }
        draftRetry.add(cwd)
        set((state) => ({
          draftSessionErrorByCwd: { ...state.draftSessionErrorByCwd, [cwd]: failureMessage(error) }
        }))
      }
    })().finally(() => {
      if (draftCreation.get(cwd) === request) draftCreation.delete(cwd)
    })
    draftCreation.set(cwd, request)
    return request
  }

  function persist(request: Promise<void>): void {
    const version = ++persistenceVersion
    void request.then(
      () => {
        if (version === persistenceVersion) set({ workspaceError: null })
      },
      (error: unknown) => {
        if (version === persistenceVersion) set({ workspaceError: failureMessage(error) })
      }
    )
  }

  /** What a worktree was left on: its active session, and the tab the strip was showing. */
  function persistSelection(cwd: string, sessionId: string | null, activeTabId: string | null): void {
    persist(api.selectOpenProjectWorkspace(cwd, sessionId, activeTabId))
  }

  /** Standalone (no-project) tool tabs in strip order and which one was active. */
  function persistStandaloneTabs(): void {
    const state = get()
    const active = state.openTabs.find((tab) => tab.id === state.activeTabId)
    if (active && isStandaloneTab(active)) {
      lastActiveStandaloneTabId = active.id
    }
    if (!state.workspaceRestoreReady) return
    const ids = persistableIds(state.openTabs.filter(isStandaloneTab))
    persist(api.saveOpenStandaloneTabs(ids, ids.includes(lastActiveStandaloneTabId ?? '') ? lastActiveStandaloneTabId : null))
  }

  /**
   * The strip and the per-worktree memory move together: every place a tab becomes active goes through
   * here, so a worktree switched away from and back again returns to the tab it was left on — a changes
   * tab included, which no session id can stand in for. `selectProjectCwd` reads the memory back, guarded
   * by the tab still being open.
   */
  function activeTabPatch(
    state: SessionsStore,
    tabId: string | null,
    cwd: string | null
  ): Partial<SessionsStore> {
    return {
      activeTabId: tabId,
      activeTabByCwd: tabId && cwd ? { ...state.activeTabByCwd, [cwd]: tabId } : state.activeTabByCwd
    }
  }

  /** A browser, terminal, or pinned file tab comes back after a restart, so the strip selecting one is saved too. */
  function isPersistedFileTab(tab: OpenTab): boolean {
    return tab.kind === 'file' && !tab.preview && Boolean(tab.cwd && tab.path)
  }

  function persistWorktreeTabOrder(cwd: string): void {
    const state = get()
    if (!state.workspaceRestoreReady || !cwd) return
    const scopeTab = state.openTabs.find((tab) => tab.cwd === cwd && !isStandaloneTab(tab))
    if (!scopeTab) return
    persist(api.saveOpenProjectTabOrder(cwd, persistableIds(sameScopeTabs(state.openTabs, scopeTab))))
  }

  function persistFileSelection(cwd: string, activeTabId: string | null): void {
    const state = get()
    if (!state.workspaceRestoreReady || !cwd) return
    persistSelection(cwd, state.activeSessionByCwd[cwd] ?? null, activeTabId)
  }

  function persistToolSelection(tab: OpenTab): void {
    if (isStandaloneTab(tab)) persistStandaloneTabs()
    else persistSelection(tab.cwd, get().activeSessionByCwd[tab.cwd] ?? null, tab.id)
  }

  /** The renderer owns the changes tab, so whether one worktree keeps it open is mirrored here. */
  function persistChangesTab(cwd: string): void {
    const open = get().openTabs.some((tab) => tab.kind === 'diff' && tab.cwd === cwd)
    persist(api.saveOpenProjectChangesTab(cwd, open, get().activeTabId))
  }

  function addReadyTab(tab: OpenTab, selection: number): boolean {
    let added = false
    set((state) => {
      const existing = state.openTabs.some((item) => item.id === tab.id)
      added = !existing
      return {
        openTabs: existing ? state.openTabs : [...state.openTabs, tab],
        ...(selection === selectionVersion ? activeTabPatch(state, tab.id, tab.cwd) : {}),
        currentProjectCwd: selection === selectionVersion
          ? tab.cwd
          : state.currentProjectCwd,
        activeSessionByCwd: selection === selectionVersion
          ? { ...state.activeSessionByCwd, [tab.cwd]: tab.id }
          : state.activeSessionByCwd,
        runtime: existing || state.runtime[tab.id]
          ? state.runtime
          : { ...state.runtime, [tab.id]: emptyRuntime() }
      }
    })
    return added
  }

  async function openRef(meta: SessionMeta): Promise<OpenSessionRef | undefined> {
    let request = opening.get(meta.path)
    if (!request) {
      const pending: PendingOpen = {
        sessionId: meta.id,
        cwd: meta.cwd,
        cancelled: false,
        promise: Promise.resolve(closing.get(meta.id)).then(() =>
          pending.cancelled ? undefined : api.openSession(meta.path)
        )
      }
      opening.set(meta.path, pending)
      request = pending
    }
    try {
      const ref = await request.promise
      return request.cancelled ? undefined : ref
    } catch (error) {
      if (!request.cancelled) throw error
      return undefined
    } finally {
      if (opening.get(meta.path) === request) opening.delete(meta.path)
    }
  }

  async function hydrateReady(ref: OpenSessionRef): Promise<void> {
    await get().hydrateTurns(ref.sessionId, { display: ref.display, live: ref.live })
    await get().loadControls(ref.sessionId)
  }

  return {
    openTabs: [],
    activeTabId: null,
    currentProjectCwd: null,
    restoredProjectCwd: null,
    activeSessionByCwd: {},
    activeTabByCwd: {},
    draftSessionByCwd: {},
    draftSessionErrorByCwd: {},
    workspaceRestoreReady: false,
    workspaceRestoreError: null,
    workspaceError: null,

    initializeProjectWorkspaces: () => {
      if (get().workspaceRestoreReady) return Promise.resolve()
      if (initializeRequest) return initializeRequest
      const restoreSelection = selectionVersion
      set({ workspaceRestoreError: null })
      initializeRequest = (async () => {
        const [persisted] = await Promise.all([
          api.getOpenProjectSessions(),
          get().loadProjects(),
          useProjectSpacesStore.getState().load()
        ])
        const projects = get().projects
        const worktreeCwds = new Set<string>()
        const metas = new Map<string, SessionMeta>()
        for (const project of projects) {
          const worktrees = project.worktrees ?? [{ cwd: project.cwd, sessions: project.sessions }]
          for (const worktree of worktrees) {
            worktreeCwds.add(worktree.cwd)
            for (const meta of worktree.sessions) metas.set(meta.id, meta)
          }
        }

        const restorableSessionIds = new Set(metas.keys())
        // Tool and pinned file tabs return only with the strip they sat in; a browser's target only with that session.
        const toolTab = (tool: OpenToolTab): OpenTab => {
          if (tool.kind === 'browser') {
            return {
              id: tool.id, cwd: tool.cwd, title: t('tabBar.newBrowser'), kind: 'browser', loadState: 'ready',
              browserTargetSessionId: tool.targetSessionId && restorableSessionIds.has(tool.targetSessionId)
                ? tool.targetSessionId
                : undefined
            }
          }
          if (tool.kind === 'file') {
            const filePath = tool.path ?? ''
            return {
              id: tool.id,
              cwd: tool.cwd,
              path: filePath,
              title: filePath.slice(filePath.lastIndexOf('/') + 1),
              kind: 'file',
              loadState: 'ready',
              preview: false
            }
          }
          if (tool.kind === 'external-agent' && tool.provider && tool.externalSessionId) {
            return makeExternalAgentTab({
              id: tool.id,
              cwd: tool.cwd,
              title: tool.title || tool.provider,
              provider: tool.provider,
              externalSessionId: tool.externalSessionId,
              mode: tool.mode ?? 'gui',
              skipPermissions: tool.skipPermissions
            })
          }
          return { id: tool.id, cwd: tool.cwd, title: t('tabBar.newTerminal'), kind: 'terminal', loadState: 'ready' }
        }
        const restoredTools = persisted.tools.filter((tool) =>
          tool.kind === 'file'
            ? Boolean(tool.cwd && tool.path && worktreeCwds.has(tool.cwd))
            : tool.kind === 'external-agent'
              ? Boolean(tool.cwd && tool.provider && tool.externalSessionId && worktreeCwds.has(tool.cwd))
              : (tool.cwd === '' || worktreeCwds.has(tool.cwd))
        )
        const workspaces = persisted.workspaces.flatMap((workspace) => {
          if (!worktreeCwds.has(workspace.cwd)) return []
          const sessionIds = workspace.sessionIds.filter((id) => metas.get(id)?.cwd === workspace.cwd)
          const tools = restoredTools.filter((tool) => tool.cwd === workspace.cwd)
          if (sessionIds.length === 0 && !workspace.changesOpen && tools.length === 0) return []
          return [{
            cwd: workspace.cwd,
            sessionIds,
            changesOpen: workspace.changesOpen,
            activeSessionId: sessionIds.includes(workspace.activeSessionId ?? '')
              ? workspace.activeSessionId
              : sessionIds.at(-1) ?? null,
            activeTabId: workspace.activeTabId,
            tabOrder: workspace.tabOrder ?? [],
            tools
          }]
        })
        const rawCurrentCwd = persisted.currentCwd && worktreeCwds.has(persisted.currentCwd)
          ? persisted.currentCwd
          : null
        const restoredTabs: OpenTab[] = workspaces.flatMap((workspace) => {
          const byId = new Map<string, OpenTab>()
          for (const id of workspace.sessionIds) {
            const meta = metas.get(id)
            if (meta) {
              byId.set(id, {
                id,
                cwd: workspace.cwd,
                title: sessionTitle(meta),
                kind: 'project' as const,
                loadState: 'cold' as const,
                meta
              })
            }
          }
          if (workspace.changesOpen) {
            byId.set(changesTabId(workspace.cwd), {
              id: changesTabId(workspace.cwd),
              cwd: workspace.cwd,
              title: scopeLabel(t, DEFAULT_SCOPE),
              kind: 'diff' as const,
              loadState: 'ready' as const,
              diffScope: DEFAULT_SCOPE
            })
          }
          for (const tool of workspace.tools) byId.set(tool.id, toolTab(tool))
          // The dragged order leads, and whatever it never mentions follows in its own arrival order —
          // which for a worktree nobody has ever dragged is sessions then changes, as it always was.
          const ordered = [...new Set(workspace.tabOrder.filter((id) => byId.has(id)))]
          return [...ordered, ...[...byId.keys()].filter((id) => !ordered.includes(id))]
            .map((id) => byId.get(id)!)
        })
        const standaloneTools = new Map(restoredTools.filter((tool) => tool.cwd === '').map((tool) => [tool.id, tool]))
        const standaloneOrder = [...persisted.standaloneOrder, ...[...standaloneTools.keys()].filter((id) => !persisted.standaloneOrder.includes(id))]
        const restoredStandaloneTabs: OpenTab[] = standaloneOrder.flatMap((id) => {
          const tool = standaloneTools.get(id)
          return tool ? [toolTab(tool)] : []
        })
        const restoredStandaloneIds = new Set(restoredStandaloneTabs.map((tab) => tab.id))
        const restoredActiveStandaloneTabId =
          persisted.activeStandaloneTabId && restoredStandaloneIds.has(persisted.activeStandaloneTabId)
            ? persisted.activeStandaloneTabId
            : null
        const activeSessionByCwd = Object.fromEntries(
          workspaces.map((workspace) => [workspace.cwd, workspace.activeSessionId])
        )
        // What each worktree was left on, kept only where that tab actually came back: this is the memory
        // `selectProjectCwd` reads, so a worktree the reader has not visited yet still opens its own tab.
        const restoredIds = new Set(restoredTabs.map((tab) => tab.id))
        const restoredActiveTabs = Object.fromEntries(
          workspaces.flatMap((workspace) =>
            workspace.activeTabId && restoredIds.has(workspace.activeTabId)
              ? [[workspace.cwd, workspace.activeTabId] as const]
              : []
          )
        )
        const spacesState = useProjectSpacesStore.getState()
        const currentProjectCwd =
          rawCurrentCwd === null
            ? null
            : resolveWorktreeSpaceId(spacesState, projects, rawCurrentCwd) === spacesState.activeSpaceId
              ? rawCurrentCwd
              : resolveSpaceTargetCwd({
                  spaceId: spacesState.activeSpaceId,
                  spaces: spacesState.spaces,
                  assignments: spacesState.assignments,
                  lastCwds: spacesState.lastCwds,
                  projects,
                  hasOpenContent: (cwd) =>
                    Boolean(restoredActiveTabs[cwd] || activeSessionByCwd[cwd]) ||
                    restoredTabs.some((tab) => tab.cwd === cwd)
                })
        const activeSessionId = currentProjectCwd
          ? activeSessionByCwd[currentProjectCwd] ?? null
          : null
        const restoredActiveTabId = currentProjectCwd ? restoredActiveTabs[currentProjectCwd] : undefined
        const activeProjectTabId = restoredActiveTabId ?? activeSessionId
        const restoreStandalone = currentProjectCwd === null
        const restoredTabId = restoreStandalone ? restoredActiveStandaloneTabId : activeProjectTabId

        // A browser pane needs main's ownership before it mounts; restored external-agent tabs warm
        // their provider daemon and pre-hydrate the active snapshot before the first frame paints.
        const savedUrls = new Map(restoredTools.map((tool) => [tool.id, tool.url]))
        const restoredExternalTabs = [...restoredTabs, ...restoredStandaloneTabs].flatMap((tab) =>
          tab.kind === 'external-agent' && tab.externalAgent ? [{ id: tab.id, cwd: tab.cwd, externalAgent: tab.externalAgent }] : []
        )
        const visibleRestoredIds = new Set<string>(restoredTabId ? [restoredTabId] : [])
        if (restoredTabId && persisted.splits) {
          for (const split of persisted.splits) {
            const panes = collectPaneNodes(split.root)
            if (panes.some((pane) => pane.tabId === restoredTabId)) {
              for (const pane of panes) visibleRestoredIds.add(pane.tabId)
              break
            }
          }
        }
        await Promise.all([
          useExternalAgentsStore.getState().prepareRestoredTabs(restoredExternalTabs, visibleRestoredIds),
          ...[...restoredTabs, ...restoredStandaloneTabs]
            .filter((tab) => tab.kind === 'browser')
            .map((tab) => api.browser.create(tab.id, tab.cwd, savedUrls.get(tab.id)))
        ])

        const selectionUnchanged = restoreSelection === selectionVersion
        // Before restore is marked ready, so the first split write after it is this layout, not an empty one.
        // A split the reader made while the scan ran wins over the saved one.
        if (persisted.splits && !useSplitLayoutStore.getState().groups.length) {
          const openIds = new Set([...restoredTabs, ...restoredStandaloneTabs, ...get().openTabs].map((tab) => tab.id))
          useSplitLayoutStore.getState().restore(persisted.splits, openIds, selectionUnchanged ? restoredTabId : get().activeTabId)
        }
        set((state) => {
          const liveTabs = new Map(state.openTabs.map((tab) => [tab.id, tab]))
          const restoredIds = new Set(restoredTabs.map((tab) => tab.id))
          const projectTabs = [
            ...restoredTabs.map((tab) => liveTabs.get(tab.id) ?? tab),
            ...state.openTabs.filter((tab) => !isStandaloneTab(tab) && !restoredIds.has(tab.id))
          ]
          return {
            openTabs: [
              ...restoredStandaloneTabs.map((tab) => liveTabs.get(tab.id) ?? tab),
              ...state.openTabs.filter((tab) => isStandaloneTab(tab) && !restoredStandaloneIds.has(tab.id)),
              ...projectTabs
            ],
            activeSessionByCwd: selectionUnchanged
              ? activeSessionByCwd
              : { ...activeSessionByCwd, ...state.activeSessionByCwd },
            activeTabByCwd: selectionUnchanged
              ? restoredActiveTabs
              : { ...restoredActiveTabs, ...state.activeTabByCwd },
            restoredProjectCwd: currentProjectCwd,
            currentProjectCwd: selectionUnchanged
              ? (restoreStandalone ? null : currentProjectCwd)
              : state.currentProjectCwd,
            activeTabId: selectionUnchanged ? restoredTabId : state.activeTabId,
            workspaceRestoreReady: true,
            workspaceRestoreError: null
          }
        })

        lastActiveStandaloneTabId ??= restoredActiveStandaloneTabId
        const activeStandalone = get().openTabs.find((tab) => tab.id === get().activeTabId && isStandaloneTab(tab))
        if (activeStandalone) lastActiveStandaloneTabId = activeStandalone.id
        const mergedStandalone = get().openTabs.filter(isStandaloneTab).map((tab) => tab.id)
        const mergedActiveStandaloneId = mergedStandalone.includes(lastActiveStandaloneTabId ?? '') ? lastActiveStandaloneTabId : null
        const changedWhileScanning = mergedStandalone.length !== persisted.standaloneOrder.length ||
          mergedStandalone.some((id, index) => persisted.standaloneOrder[index] !== id) ||
          mergedActiveStandaloneId !== persisted.activeStandaloneTabId
        if (changedWhileScanning) persistStandaloneTabs()
        if (selectionUnchanged && restoredTabId) {
          await get().activateTab(restoredTabId)
        }
      })().catch((error: unknown) => {
        // A failed scan stays retryable: the restore only counts as done once it actually succeeded.
        set({ workspaceRestoreError: failureMessage(error) })
      }).finally(() => {
        initializeRequest = null
      })
      return initializeRequest
    },

    selectProjectCwd: async (cwd) => {
      const selection = ++selectionVersion
      const state = get()
      const sessionId = state.activeSessionByCwd[cwd] ?? null
      const remembered = state.activeTabByCwd[cwd]
      // The tab this worktree was left on wins over its session, as long as it is still open: that is how a
      // changes tab comes back instead of the session tab taking its place (and its persisted slot).
      const tabId = remembered && state.openTabs.some((tab) => tab.id === remembered) ? remembered : sessionId
      set((current) => ({
        currentProjectCwd: cwd,
        ...activeTabPatch(current, tabId, cwd)
      }))
      persistSelection(cwd, sessionId, tabId)
      const loadSessions = get().loadWorktreeSessions(cwd).catch((error: unknown) => {
        if (get().currentProjectCwd === cwd) set({ workspaceError: failureMessage(error) })
      })
      const activate = tabId && selection === selectionVersion ? get().activateTab(tabId) : Promise.resolve()
      await Promise.all([loadSessions, activate])
    },

    activateTab: async (tabId) => {
      const tab = get().openTabs.find((item) => item.id === tabId)
      if (!tab) return
      if (tab.kind === 'diff') {
        // Nothing to load: the patch is the panel's data, and the worktree watch is already running.
        // The version bump keeps a session opening behind this click from stealing the strip back.
        ++selectionVersion
        set((state) => ({
          ...activeTabPatch(state, tab.id, tab.cwd),
          currentProjectCwd: tab.cwd,
          openTabs: state.openTabs
        }))
        persistChangesTab(tab.cwd)
        return
      }
      if (
        tab.kind === 'file' ||
        tab.kind === 'turn-diff' ||
        tab.kind === 'browser' ||
        tab.kind === 'terminal' ||
        tab.kind === 'external-agent' ||
        tab.kind === 'external-doc'
      ) {
        // These views load their own data, never Pi controls or history. A preview file or history diff tab's
        // selection lasts only this run; a pinned file, browser, terminal, or external agent comes back after a restart.
        ++selectionVersion
        const projectCwd = isStandaloneTab(tab) ? null : (tab.cwd || null)
        set((state) => ({
          ...activeTabPatch(state, tab.id, projectCwd),
          currentProjectCwd: projectCwd,
          openTabs: state.openTabs
        }))
        if (tab.kind === 'browser' || tab.kind === 'terminal' || tab.kind === 'external-agent') persistToolSelection(tab)
        else if (isPersistedFileTab(tab)) persistFileSelection(tab.cwd, tab.id)
        if (tab.kind === 'external-agent') useExternalAgentsStore.getState().markRead(tab.id)
        return
      }
      if (tab.kind === 'project' && get().draftSessionByCwd[tab.cwd] === tab.id) {
        await get().promoteDraft(tab.cwd, tab.id)
        return
      }
      const selection = ++selectionVersion
      if (get().activeTabId === tab.id && tab.loadState === 'ready') return
      set((state) => ({
        ...activeTabPatch(state, tab.id, tab.cwd),
        currentProjectCwd: tab.cwd,
        activeSessionByCwd: { ...state.activeSessionByCwd, [tab.cwd]: tab.id },
        openTabs: state.openTabs.map((item) =>
          item.id === tab.id && (item.loadState === 'cold' || item.loadState === 'error')
            ? { ...item, loadState: 'opening', loadError: undefined }
            : item
        )
      }))
      persistSelection(tab.cwd, tab.id, tab.id)
      if (tab.loadState === 'ready' || tab.loadState === 'opening') return
      if (!tab.meta) {
        set((state) => ({
          openTabs: state.openTabs.map((item) => item.id === tab.id
            ? { ...item, loadState: 'error', loadError: t('sessions.fileMissing') }
            : item)
        }))
        return
      }

      const sessionId = tab.id
      const releaseEvents = captureSessionOpenEvents(sessionId)
      try {
        const ref = await openRef(tab.meta)
        if (!ref) return
        const current = get().openTabs.find((item) => item.id === sessionId)
        if (!current) {
          await api.closeSession(ref.sessionId)
          return
        }
        set((state) => state.runtime[sessionId] ? state : {
          runtime: { ...state.runtime, [sessionId]: emptyRuntime() }
        })
        await get().hydrateTurns(ref.sessionId, { display: ref.display, live: ref.live })
        releaseEvents(ref.eventCursor)
        set((state) => ({
          openTabs: state.openTabs.map((item) => item.id === sessionId
            ? { ...item, loadState: 'ready', loadError: undefined }
            : item)
        }))
        if (selection !== selectionVersion && get().currentProjectCwd) {
          const cwd = get().currentProjectCwd!
          persistSelection(cwd, get().activeSessionByCwd[cwd] ?? null, get().activeTabByCwd[cwd] ?? null)
        }
      } catch (error) {
        set((state) => ({
          openTabs: state.openTabs.map((item) => item.id === sessionId
            ? { ...item, loadState: 'error', loadError: failureMessage(error) }
            : item)
        }))
        return
      } finally {
        releaseEvents()
      }
      try {
        await get().loadControls(sessionId)
      } catch (error) {
        get().setControlsStatus(sessionId, { controlsError: failureMessage(error) })
      }
    },

    /**
     * One changes tab per worktree, so a row in the review column switches the tab it already opened
     * instead of adding a second one: the group the row was read under becomes the tab's scope.
     */
    openChangesTab: async (cwd, path, scope) => {
      const id = changesTabId(cwd)
      const next = scope ?? DEFAULT_SCOPE
      // The panel points at a file through the tab's own focus, which the tab clears by scrolling.
      if (path) useDiffStore.getState().focusPath(cwd, path)
      ++selectionVersion
      set((state) => {
        const existing = state.openTabs.find((tab) => tab.id === id)
        const tab: OpenTab = existing
          ? (existing.diffScope !== next ? { ...existing, diffScope: next, title: scopeLabel(t, next) } : existing)
          : {
              id,
              cwd,
              title: scopeLabel(t, next),
              kind: 'diff' as const,
              loadState: 'ready' as const,
              diffScope: next
            }
        return {
          openTabs: existing
            ? (tab === existing ? state.openTabs : state.openTabs.map((item) => item.id === id ? tab : item))
            : [...state.openTabs, tab],
          ...activeTabPatch(state, id, tab.cwd),
          currentProjectCwd: tab.cwd
        }
      })
      persistChangesTab(cwd)
    },

    setChangesScope: (cwd, scope) => {
      const id = changesTabId(cwd)
      set((state) => ({
        openTabs: state.openTabs.map((tab) =>
          tab.id === id ? { ...tab, diffScope: scope, title: scopeLabel(t, scope) } : tab
        )
      }))
    },

    /**
     * One tab per file, and at most one preview file tab per scope: single-clicks and conversation
     * references reuse the scope's preview tab in place, while double-clicks (`preview: false`) or edits
     * pin the tab so later previews open beside it instead of replacing it.
     */
    openFileTab: async (cwd, path, options) => {
      const preview = options?.preview ?? true
      const id = fileTabId(cwd, path)
      ++selectionVersion
      let replaced = null as { id: string; cwd: string; path?: string } | null
      let shouldPersistSelection = false
      let shouldPersistOrder = false
      set((state) => {
        const existing = state.openTabs.find((tab) => tab.id === id)
        if (existing) {
          const promoted = !preview && Boolean(existing.preview)
          shouldPersistSelection = !preview || !existing.preview
          shouldPersistOrder = promoted
          const nextTab = promoted ? { ...existing, preview: false } : existing
          const projectCwd = nextTab.cwd || null
          return {
            openTabs: nextTab === existing
              ? state.openTabs
              : state.openTabs.map((item) => (item.id === id ? nextTab : item)),
            ...activeTabPatch(state, id, projectCwd),
            currentProjectCwd: projectCwd
          }
        }

        const nextTab: OpenTab = {
          id,
          cwd,
          path,
          title: path.slice(path.lastIndexOf('/') + 1),
          kind: 'file' as const,
          loadState: 'ready' as const,
          preview
        }
        const projectCwd = nextTab.cwd || null
        if (!preview) {
          shouldPersistSelection = true
          return {
            openTabs: [...state.openTabs, nextTab],
            ...activeTabPatch(state, id, projectCwd),
            currentProjectCwd: projectCwd
          }
        }

        const filesState = useFilesStore.getState()
        const scopeIds = new Set(sameScopeTabs(state.openTabs, nextTab).map((item) => item.id))
        let reusableIndex = -1
        let pinnedDirty = false
        for (let i = 0; i < state.openTabs.length; i++) {
          const item = state.openTabs[i]
          if (!scopeIds.has(item.id) || item.kind !== 'file' || !item.preview) continue
          const doc = item.path ? filesState.documents[fileKey(item.cwd, item.path)] : undefined
          if (doc && (isDirty(doc) || doc.saving)) {
            pinnedDirty = true
            continue
          }
          reusableIndex = i
          break
        }
        if (pinnedDirty) shouldPersistOrder = true

        let openTabs: OpenTab[]
        if (reusableIndex !== -1) {
          const target = state.openTabs[reusableIndex]
          replaced = { id: target.id, cwd: target.cwd, path: target.path }
          openTabs = state.openTabs.map((item, index) => {
            if (index === reusableIndex) {
              return nextTab
            }
            if (pinnedDirty && scopeIds.has(item.id) && item.kind === 'file' && item.preview) {
              return { ...item, preview: false }
            }
            return item
          })
        } else if (pinnedDirty) {
          openTabs = [
            ...state.openTabs.map((item) =>
              scopeIds.has(item.id) && item.kind === 'file' && item.preview
                ? { ...item, preview: false }
                : item
            ),
            nextTab
          ]
        } else {
          openTabs = [...state.openTabs, nextTab]
        }

        return {
          openTabs,
          ...activeTabPatch(state, id, projectCwd),
          currentProjectCwd: projectCwd
        }
      })

      if (shouldPersistOrder) persistWorktreeTabOrder(cwd)
      if (shouldPersistSelection) persistFileSelection(cwd, id)

      const layout = useSplitLayoutStore.getState()
      if (replaced && replaced.id !== id) {
        layout.renameTabId(replaced.id, id)
        if (replaced.path) useFilesStore.getState().releaseDocument(replaced.cwd, replaced.path)
      }
      const pane = paneOfTab(useSplitLayoutStore.getState().groups, id)
      if (pane) useSplitLayoutStore.getState().setActivePane(pane.id)
    },

    pinFileTab: (tabId) => {
      const target = get().openTabs.find((tab) => tab.id === tabId)
      if (!target || target.kind !== 'file' || !target.preview) return
      set((state) => ({
        openTabs: state.openTabs.map((tab) => (tab.id === tabId ? { ...tab, preview: false } : tab))
      }))
      const state = get()
      const pinned = state.openTabs.find((tab) => tab.id === tabId)
      if (!pinned || !isPersistedFileTab(pinned)) return
      persistWorktreeTabOrder(pinned.cwd)
      if (state.activeTabId === tabId) persistFileSelection(pinned.cwd, tabId)
    },

    /**
     * Docks the session's history diff pane to the right of the session, or retargets the pane it
     * already has. The pane is placed by the session it came from, never by whichever tab is active.
     */
    openTurnDiffTab: async (sessionId, turnId) => {
      const source = get().openTabs.find((tab) => tab.id === sessionId)
      if (!source || source.kind !== 'project') return
      const id = turnDiffTabId(sessionId)
      const turnDiff = { sessionId, turnId }
      const title = t('turnChanges.tabTitle')
      set((state) => ({
        openTabs: state.openTabs.some((tab) => tab.id === id)
          ? state.openTabs.map((tab) => tab.id === id ? { ...tab, title, turnDiff } : tab)
          : [...state.openTabs, {
              id,
              cwd: source.cwd,
              title,
              kind: 'turn-diff' as const,
              loadState: 'ready' as const,
              turnDiff
            }]
      }))
      const layout = useSplitLayoutStore.getState()
      if (!paneOfTab(layout.groups, id)) {
        const sourcePane = paneOfTab(layout.groups, sessionId)
        if (sourcePane) layout.splitPane(sourcePane.id, id, 'right')
        else layout.splitTab(sessionId, id, 'right')
      }
      const pane = paneOfTab(useSplitLayoutStore.getState().groups, id)
      if (pane) useSplitLayoutStore.getState().setActivePane(pane.id)
      await get().activateTab(id)
    },

    adoptBrowserPopup: async (request) => {
      const { browserId, sourceBrowserId, background } = request
      const selection = selectionVersion
      const source = get().openTabs.find(tab => tab.id === sourceBrowserId && tab.kind === 'browser')
      if (!source) { await api.browser.close(browserId); return }
      try {
        const page = await api.browser.acceptPopup(browserId, sourceBrowserId)
        if (!get().openTabs.some(tab => tab.id === sourceBrowserId && tab.kind === 'browser' && tab.cwd === source.cwd)) { await api.browser.close(browserId); return }
        const selected = !background && selection === selectionVersion && get().activeTabId === sourceBrowserId
        const tab: OpenTab = {
          id: browserId, kind: 'browser', cwd: source.cwd, loadState: 'ready',
          title: page.title || t('tabBar.newBrowser'), browserTargetSessionId: source.browserTargetSessionId
        }
        if (selected) ++selectionVersion
        set(current => ({
          openTabs: [...current.openTabs, tab],
          ...(selected ? { ...activeTabPatch(current, browserId, source.cwd || null), currentProjectCwd: source.cwd || null } : {})
        }))
        if (selected) persistToolSelection(tab)
      } catch (error) {
        await api.browser.close(browserId)
        throw error
      }
    },

    openBrowserTab: async (cwd, options) => {
      const selection = options?.background ? selectionVersion : ++selectionVersion
      const scopeCwd = cwd ?? ''
      const state = get()
      const active = state.openTabs.find((tab) => tab.id === state.activeTabId)
      const isTargetable = (tab: OpenTab) =>
        tab.kind === 'project' || (tab.kind === 'external-agent' && tab.externalAgent?.mode !== 'terminal')
      const target = options?.targetSessionId ?? (active && isTargetable(active) &&
        (!scopeCwd || active.cwd === scopeCwd)
        ? active.id
        : state.openTabs.find((tab) => isTargetable(tab) && tab.cwd === scopeCwd &&
          tab.id === state.activeSessionByCwd[scopeCwd])?.id)
      const id = `browser:${crypto.randomUUID()}`
      await api.browser.create(id, scopeCwd)
      // Selection may have moved during creation; the completed view remains available in the strip.
      const selected = !options?.background && selection === selectionVersion
      const tab: OpenTab = {
        id, cwd: scopeCwd, title: t('tabBar.newBrowser'), kind: 'browser', loadState: 'ready',
        browserTargetSessionId: target
      }
      set((current) => ({
        openTabs: [...current.openTabs, tab],
        ...(selected ? {
          ...activeTabPatch(current, id, scopeCwd || null),
          currentProjectCwd: scopeCwd || null
        } : {})
      }))
      if (selected) persistToolSelection(tab)
      return id
    },

    openTerminalTab: (cwd, options) => {
      if (!options?.background) ++selectionVersion
      const scopeCwd = cwd ?? ''
      const id = `terminal:${crypto.randomUUID()}`
      // Shell startup is shared by the mounted panel and background agent requests.
      const tab: OpenTab = { id, cwd: scopeCwd, title: t('tabBar.newTerminal'), kind: 'terminal', loadState: 'ready' }
      set((current) => ({
        openTabs: [...current.openTabs, tab],
        ...(!options?.background ? {
          ...activeTabPatch(current, id, scopeCwd || null),
          currentProjectCwd: scopeCwd || null
        } : {})
      }))
      if (!options?.background) persistToolSelection(tab)
      return id
    },

    createExternalAgentTab: async (provider, cwd, mode) => {
      const selection = ++selectionVersion
      const extStore = useExternalAgentsStore.getState()
      const providerInfo = extStore.providers.find((item) => item.id === provider)
      const initialMode = mode ?? providerInfo?.defaultMode ?? 'gui'
      const provisionalSessionId = `creating-${crypto.randomUUID()}`
      const provisionalTabId = externalAgentTabId(provider, provisionalSessionId)
      const provisionalTab = makeExternalAgentTab({
        id: provisionalTabId,
        cwd,
        title: providerInfo?.name ?? provider,
        provider,
        externalSessionId: provisionalSessionId,
        mode: initialMode
      })
      // Open the tab optimistically at 0ms so the user gets immediate feedback while `session/new` runs.
      set((current) => ({
        openTabs: [...current.openTabs, provisionalTab],
        ...activeTabPatch(current, provisionalTabId, cwd),
        currentProjectCwd: cwd
      }))

      let result: Awaited<ReturnType<typeof api.externalAgents.createSession>>
      try {
        result = await api.externalAgents.createSession({ provider, cwd, ...(mode ? { mode } : {}) })
      } catch (error) {
        // Remove the failed provisional tab and restore focus cleanly.
        const hadProvisional = get().openTabs.some((item) => item.id === provisionalTabId)
        if (hadProvisional) await get().closeTab(provisionalTabId)
        throw error
      }

      // If the user closed the provisional tab while `session/new` was still in-flight, tear down cleanly.
      const stillOpen = get().openTabs.some((item) => item.id === provisionalTabId)
      if (!stillOpen) {
        void api.externalAgents.closeSession(result.tabId).catch(() => {})
        return result.tabId
      }

      useExternalAgentsStore.getState().hydrateOpenResult(result)
      const tab = makeExternalAgentTab({
        id: result.tabId,
        cwd: result.cwd,
        title: result.title || providerInfo?.name || provider,
        provider: result.provider,
        externalSessionId: result.externalSessionId,
        mode: result.mode,
        skipPermissions: result.skipPermissions
      })
      useSplitLayoutStore.getState().renameTabId(provisionalTabId, tab.id)
      const selected = selection === selectionVersion || get().activeTabId === provisionalTabId
      set((current) => {
        const replaced = current.openTabs.some((item) => item.id === tab.id)
          ? current.openTabs.filter((item) => item.id !== provisionalTabId)
          : current.openTabs.map((item) => (item.id === provisionalTabId ? tab : item))
        const activeTabByCwd = { ...current.activeTabByCwd }
        for (const [key, value] of Object.entries(activeTabByCwd)) {
          if (value === provisionalTabId) activeTabByCwd[key] = tab.id
        }
        return {
          openTabs: replaced,
          activeTabByCwd,
          ...(selected ? {
            ...activeTabPatch({ ...current, activeTabByCwd }, tab.id, tab.cwd),
            currentProjectCwd: tab.cwd
          } : {})
        }
      })
      if (selected) persistToolSelection(tab)
      return tab.id
    },

    openExternalAgentSessionTab: async (session, mode = 'gui', options) => {
      const id = externalAgentTabId(session.provider, session.sessionId)
      const existing = get().openTabs.find((item) => item.id === id)
      if (existing) {
        await get().activateTab(id)
        return id
      }
      ++selectionVersion
      // Start local snapshot hydration before the tab renders so cached sessions paint on frame 1.
      void useExternalAgentsStore.getState().prehydrateSnapshot({
        tabId: id,
        provider: session.provider,
        externalSessionId: session.sessionId,
        cwd: session.cwd,
        mode
      })
      const tab = makeExternalAgentTab({
        id,
        cwd: session.cwd,
        title: session.title || session.provider,
        provider: session.provider,
        externalSessionId: session.sessionId,
        mode,
        ...(options?.skipPermissions ? { skipPermissions: true } : {})
      })
      set((current) => ({
        openTabs: [...current.openTabs, tab],
        ...activeTabPatch(current, tab.id, tab.cwd),
        currentProjectCwd: tab.cwd
      }))
      persistToolSelection(tab)
      return id
    },

    forkExternalAgentTab: async (tabId, turnIndex) => {
      const sourceTab = get().openTabs.find((item) => item.id === tabId)
      if (!sourceTab || sourceTab.kind !== 'external-agent') {
        throw new Error(`Open external agent tab not found: ${tabId}`)
      }
      const selection = ++selectionVersion
      const result = await api.externalAgents.forkSession(tabId, turnIndex)
      useExternalAgentsStore.getState().hydrateOpenResult(result)
      const tab = makeExternalAgentTab({
        id: result.tabId,
        cwd: result.cwd,
        title: result.title || sourceTab.title || result.provider,
        provider: result.provider,
        externalSessionId: result.externalSessionId,
        mode: result.mode,
        ...(result.skipPermissions ? { skipPermissions: true } : {})
      })
      const selected = selection === selectionVersion
      set((current) => {
        const exists = current.openTabs.some((item) => item.id === tab.id)
        const openTabs = exists ? current.openTabs : [...current.openTabs, tab]
        if (!selected) return exists ? current : { openTabs }
        return {
          openTabs,
          ...activeTabPatch(current, tab.id, tab.cwd),
          currentProjectCwd: tab.cwd
        }
      })
      if (selected) persistToolSelection(tab)
      return tab.id
    },

    updateExternalAgentTab: (tabId, patch) => set((current) => {
      let changed = false
      const openTabs = current.openTabs.map((tab) => {
        if (tab.id !== tabId || tab.kind !== 'external-agent' || !tab.externalAgent) return tab
        const nextTitle = patch.title ?? tab.title
        const nextMode = patch.mode ?? tab.externalAgent.mode
        const nextSkip = patch.skipPermissions !== undefined ? patch.skipPermissions : Boolean(tab.externalAgent.skipPermissions)
        const nextExternalId = patch.externalSessionId ?? tab.externalAgent.externalSessionId
        if (
          nextTitle === tab.title &&
          nextMode === tab.externalAgent.mode &&
          nextSkip === Boolean(tab.externalAgent.skipPermissions) &&
          nextExternalId === tab.externalAgent.externalSessionId
        ) {
          return tab
        }
        changed = true
        return {
          ...tab,
          title: nextTitle,
          externalAgent: {
            provider: tab.externalAgent.provider,
            externalSessionId: nextExternalId,
            mode: nextMode,
            ...(nextSkip ? { skipPermissions: true } : {})
          }
        }
      })
      return changed ? { openTabs } : current
    }),

    openExternalArtifactTab: (cwd, sourceTabId, path) => {
      const id = externalArtifactTabId(sourceTabId, path)
      const sep = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
      const name = (sep >= 0 ? path.slice(sep + 1) : path) || path
      ++selectionVersion
      set((state) => {
        const existing = state.openTabs.find((tab) => tab.id === id)
        if (existing) {
          const projectCwd = existing.cwd || null
          return {
            ...activeTabPatch(state, id, projectCwd),
            currentProjectCwd: projectCwd
          }
        }
        const nextTab: OpenTab = {
          id,
          cwd,
          path,
          title: name,
          kind: 'external-doc',
          loadState: 'ready',
          externalDoc: { sourceTabId, path }
        }
        const projectCwd = cwd || null
        return {
          openTabs: [...state.openTabs, nextTab],
          ...activeTabPatch(state, id, projectCwd),
          currentProjectCwd: projectCwd
        }
      })
    },

    setBrowserTarget: (browserId, sessionId) => set((current) => ({
      openTabs: current.openTabs.map((tab) => tab.id === browserId && tab.kind === 'browser'
        ? { ...tab, browserTargetSessionId: sessionId } : tab)
    })),

    attachAgentSession: async (ref, title) => {
      if (!ref.cwd) throw new Error('Agent-created sessions require a project directory')
      const state = get()
      const existing = state.openTabs.find((tab) => tab.id === ref.sessionId)
      if (existing && (existing.kind !== 'project' || existing.cwd !== ref.cwd)) {
        throw new Error('Session tab identity does not match')
      }
      if (Object.values(state.draftSessionByCwd).includes(ref.sessionId)) {
        throw new Error('Cannot attach a draft session')
      }
      // Membership is already persisted by main. Do not use addReadyTab: it also selects tabs.
      set((current) => ({
        openTabs: existing ? current.openTabs : [...current.openTabs, {
          id: ref.sessionId, cwd: ref.cwd, title, kind: 'project', loadState: 'ready'
        }],
        runtime: current.runtime[ref.sessionId] ? current.runtime : {
          ...current.runtime, [ref.sessionId]: emptyRuntime()
        }
      }))
      await get().loadControls(ref.sessionId)
    },

    openExisting: async (meta) => {
      const existing = get().openTabs.find((tab) => tab.meta?.path === meta.path || tab.id === meta.id)
      if (existing) {
        await get().activateTab(existing.id)
        return
      }
      if (get().draftSessionByCwd[meta.cwd] === meta.id) {
        await get().promoteDraft(meta.cwd, meta.id)
        set((state) => ({
          openTabs: state.openTabs.map((tab) => tab.id === meta.id
            ? { ...tab, title: sessionTitle(meta), meta }
            : tab)
        }))
        return
      }
      const selection = ++selectionVersion
      // Show an opening tab immediately so sidebar/history clicks give instant feedback instead of
      // freezing on the previous view while the tail worker reads disk. When the same session is
      // still closing, keep the tab absent until teardown finishes so close-reopen invariants hold.
      const optimistic = !closing.has(meta.id) && !opening.has(meta.path)
      const previous = optimistic ? {
        activeTabId: get().activeTabId,
        currentProjectCwd: get().currentProjectCwd,
        activeTabByCwd: get().activeTabByCwd,
        activeSessionByCwd: get().activeSessionByCwd
      } : null
      if (optimistic) {
        set((state) => ({
          openTabs: [...state.openTabs, {
            id: meta.id,
            cwd: meta.cwd,
            title: sessionTitle(meta),
            kind: 'project',
            loadState: 'opening',
            meta
          }],
          ...activeTabPatch(state, meta.id, meta.cwd),
          currentProjectCwd: meta.cwd,
          activeSessionByCwd: { ...state.activeSessionByCwd, [meta.cwd]: meta.id }
        }))
      }
      let optimisticId = meta.id
      const removeOptimistic = () => {
        if (!optimistic) return
        set((state) => {
          const tab = state.openTabs.find((item) => item.id === optimisticId && item.loadState === 'opening')
          if (!tab) return state
          const openTabs = state.openTabs.filter((item) => item !== tab)
          if (!previous || state.activeTabId !== optimisticId) return { openTabs }
          const fallbackTab = previous.activeTabId && openTabs.some((item) => item.id === previous.activeTabId)
            ? previous.activeTabId
            : null
          return {
            openTabs,
            activeTabId: fallbackTab,
            currentProjectCwd: previous.currentProjectCwd,
            activeTabByCwd: previous.activeTabByCwd,
            activeSessionByCwd: previous.activeSessionByCwd
          }
        })
      }
      const releaseEvents = captureSessionOpenEvents(meta.id)
      try {
        const ref = await openRef(meta)
        if (!ref) {
          removeOptimistic()
          return
        }
        if (optimistic) {
          const current = get().openTabs.find((item) => item.id === meta.id)
          if (!current) {
            await api.closeSession(ref.sessionId)
            return
          }
          const duplicate = ref.sessionId !== meta.id && get().openTabs.some((item) => item.id === ref.sessionId)
          if (duplicate) {
            removeOptimistic()
            await get().activateTab(ref.sessionId)
            return
          }
          optimisticId = ref.sessionId
          // Seed runtime before flipping `loadState` to `ready` so ChatView never mounts empty.
          set((state) => {
            const openTabs = ref.sessionId !== meta.id || ref.cwd !== meta.cwd
              ? state.openTabs.map((item) => item.id === meta.id ? { ...item, id: ref.sessionId, cwd: ref.cwd } : item)
              : state.openTabs
            return {
              openTabs,
              ...(state.activeTabId === meta.id ? { activeTabId: ref.sessionId } : {}),
              runtime: state.runtime[ref.sessionId]
                ? state.runtime
                : { ...state.runtime, [ref.sessionId]: emptyRuntime() }
            }
          })
          await get().hydrateTurns(ref.sessionId, { display: ref.display, live: ref.live })
          releaseEvents(ref.eventCursor)
          set((state) => {
            const openTabs = state.openTabs.map((item) => item.id === ref.sessionId
              ? { ...item, loadState: 'ready' as const, loadError: undefined }
              : item)
            return {
              openTabs,
              ...(selection === selectionVersion
                ? activeTabPatch({ ...state, openTabs }, ref.sessionId, ref.cwd)
                : {}),
              currentProjectCwd: selection === selectionVersion
                ? ref.cwd
                : state.currentProjectCwd,
              activeSessionByCwd: selection === selectionVersion
                ? { ...state.activeSessionByCwd, [ref.cwd]: ref.sessionId }
                : state.activeSessionByCwd
            }
          })
          if (selection === selectionVersion) {
            persistSelection(ref.cwd, ref.sessionId, ref.sessionId)
          }
          await get().loadControls(ref.sessionId)
          return
        }
        const added = addReadyTab({
          id: ref.sessionId,
          cwd: ref.cwd,
          title: sessionTitle(meta),
          kind: 'project',
          loadState: 'ready',
          meta
        }, selection)
        if (selection === selectionVersion) {
          persistSelection(ref.cwd, ref.sessionId, ref.sessionId)
        }
        if (added) {
          await get().hydrateTurns(ref.sessionId, { display: ref.display, live: ref.live })
          releaseEvents(ref.eventCursor)
          await get().loadControls(ref.sessionId)
        }
      } catch (error) {
        removeOptimistic()
        throw error
      } finally {
        releaseEvents()
      }
    },

    acquireProjectDraft: (cwd) => {
      draftLeases.set(cwd, (draftLeases.get(cwd) ?? 0) + 1)
      if (draftCreation.has(cwd)) return
      const existing = get().draftSessionByCwd[cwd]
      const retry = draftRetry.delete(cwd)
      if (existing && !retry) return
      // The id is minted before the round trip: the home composer holds one slot from its first
      // render until the draft becomes a tab, so nothing has to be carried over in between.
      const sessionId = existing ?? newSessionId()
      set((state) => ({
        draftSessionByCwd: { ...state.draftSessionByCwd, [cwd]: sessionId },
        draftSessionErrorByCwd: { ...state.draftSessionErrorByCwd, [cwd]: undefined },
        runtime: { ...state.runtime, [sessionId]: state.runtime[sessionId] ?? emptyRuntime() }
      }))
      void createDraftSession(cwd, sessionId)
    },

    releaseProjectDraft: (cwd) => {
      const leases = Math.max(0, (draftLeases.get(cwd) ?? 0) - 1)
      if (leases > 0) {
        draftLeases.set(cwd, leases)
        return
      }
      draftLeases.delete(cwd)
      draftRetry.delete(cwd)
      // An in-flight create settles its own slot: the session does not exist in main yet, and the
      // id is already public, so a discard here would race with whoever takes the draft next.
      if (draftCreation.has(cwd)) return
      const sessionId = get().draftSessionByCwd[cwd]
      if (!sessionId) return
      set((state) => ({
        ...dropDraftSlot(cwd, sessionId)(state),
        draftSessionErrorByCwd: { ...state.draftSessionErrorByCwd, [cwd]: undefined }
      }))
      void api.discardDraftSession(sessionId).catch((error: unknown) => {
        set({ workspaceError: failureMessage(error) })
      })
    },

    clearActiveProject: () => {
      // Leaving the worktree is a selection of its own: work started for the old one must not land.
      ++selectionVersion
      set((state) => ({
        currentProjectCwd: null,
        workspaceError: null,
        ...activeTabPatch(state, null, null)
      }))
    },

    invalidateSelection: () => {
      ++selectionVersion
    },

    cancelPendingOpens: (filter) => {
      const cwds = filter.cwds ? new Set(filter.cwds) : undefined
      if (filter.sessionId) discardSessionOpenEvents(filter.sessionId)
      for (const [path, pending] of opening) {
        if (
          (filter.path !== undefined && path === filter.path) ||
          (filter.sessionId !== undefined && pending.sessionId === filter.sessionId) ||
          (cwds !== undefined && cwds.has(pending.cwd))
        ) {
          pending.cancelled = true
          opening.delete(path)
          discardSessionOpenEvents(pending.sessionId)
        }
      }
      if (cwds) {
        for (const tab of get().openTabs) {
          if (cwds.has(tab.cwd)) discardSessionOpenEvents(tab.id)
        }
      }
    },

    promoteDraft: async (cwd, sessionId) => {
      if (get().draftSessionByCwd[cwd] !== sessionId) return false
      // The session may not exist in main yet: wait for the create on its way, and try once more if
      // the last one failed, which the slot survived so the composer keeps its text.
      const creating = draftCreation.get(cwd)
      if (creating) {
        draftPromotions.add(cwd)
        try {
          await creating
        } finally {
          draftPromotions.delete(cwd)
        }
      }
      if (draftRetry.has(cwd)) {
        draftRetry.delete(cwd)
        await createDraftSession(cwd, sessionId)
        if (draftRetry.has(cwd)) return false
      }
      if (get().draftSessionByCwd[cwd] !== sessionId) return false
      const selection = ++selectionVersion
      set((state) => {
        const draftSessionByCwd = { ...state.draftSessionByCwd }
        delete draftSessionByCwd[cwd]
        return { draftSessionByCwd }
      })
      try {
        await api.promoteSession(sessionId)
      } catch (error) {
        if ((draftLeases.get(cwd) ?? 0) > 0 && get().runtime[sessionId]) {
          draftRetry.add(cwd)
          set((state) => ({
            draftSessionByCwd: { ...state.draftSessionByCwd, [cwd]: sessionId }
          }))
        } else {
          set((state) => {
            const runtime = { ...state.runtime }
            delete runtime[sessionId]
            return { runtime }
          })
          void api.discardDraftSession(sessionId).catch(() => {})
        }
        throw error
      }
      addReadyTab({
        id: sessionId,
        cwd,
        title: t('sessions.newTitle'),
        kind: 'project',
        loadState: 'ready'
      }, selection)
      if (selection === selectionVersion) persistSelection(cwd, sessionId, sessionId)
      return selection === selectionVersion
    },

    forkSession: async (sessionId, entryId, position) => {
      const sourceTab = get().openTabs.find((tab) => tab.id === sessionId)
      if (!sourceTab || sourceTab.kind !== 'project') {
        throw new Error(`Open session tab not found: ${sessionId}`)
      }
      const selection = ++selectionVersion
      const ref = await api.forkSession(sessionId, entryId, position)
      if (!ref) return
      if (ref.restoredPrompt) restorePromptDraft(ref.sessionId, ref.restoredPrompt)
      const added = addReadyTab({
        id: ref.sessionId,
        cwd: ref.cwd,
        title: sourceTab.title,
        kind: 'project',
        loadState: 'ready'
      }, selection)
      if (selection === selectionVersion) {
        persistSelection(ref.cwd, ref.sessionId, ref.sessionId)
      }
      if (added) await hydrateReady(ref)
      void get().refreshCwd(ref.cwd).catch((error) => set({ workspaceError: failureMessage(error) }))
    },

    newSession: async (cwd) => {
      const draftSessionId = get().draftSessionByCwd[cwd]
      if (draftSessionId) {
        return await get().promoteDraft(cwd, draftSessionId) ? draftSessionId : null
      }
      const selection = ++selectionVersion
      const ref = await api.createSession(cwd, newSessionId())
      try {
        await api.promoteSession(ref.sessionId)
      } catch (error) {
        await api.discardDraftSession(ref.sessionId)
        throw error
      }
      const added = addReadyTab({
        id: ref.sessionId,
        cwd: ref.cwd,
        title: t('sessions.newTitle'),
        kind: 'project',
        loadState: 'ready'
      }, selection)
      if (selection === selectionVersion) persistSelection(ref.cwd, ref.sessionId, ref.sessionId)
      if (added) {
        try {
          await get().loadControls(ref.sessionId)
        } catch (error) {
          get().setControlsStatus(ref.sessionId, { controlsError: failureMessage(error) })
        }
      }
      return selection === selectionVersion ? ref.sessionId : null
    },

    closeTab: (tabId, options) => {
      const tab = get().openTabs.find((item) => item.id === tabId)
      if (!tab || closing.has(tabId)) return
      if (!options?.confirmed && tab.kind === 'project') {
        // Closing a session interrupts its background subagents, so that loss is confirmed first.
        const subagents = useSubagentStore.getState()
        const running = (subagents.bySession[tabId] ?? []).filter((item) => item.background && isSubagentActive(item)).length
        if (running) {
          subagents.confirmClose(tabId, running)
          return
        }
      }
      // A session's history pane reads through it, so it goes first and cannot become the fallback.
      if (tab.kind === 'project') {
        if (get().openTabs.some((item) => item.id === turnDiffTabId(tabId))) get().closeTab(turnDiffTabId(tabId))
      }
      if (tab.kind === 'external-agent') {
        for (const item of get().openTabs) {
          if (item.kind === 'external-doc' && item.externalDoc?.sourceTabId === tabId) get().closeTab(item.id)
        }
      }
      useComposerDraftsStore.getState().discard(tabId)
      // All close entry points remove the pane and prefer the split's surviving selection.
      const layout = useSplitLayoutStore.getState()
      const pane = paneOfTab(layout.groups, tabId)
      let splitFallback: OpenTab | undefined
      if (pane) {
        const survivor = layout.closePane(pane.id)
        splitFallback = get().openTabs.find((item) => item.id === survivor)
      }
      const state = get()
      const wasActive = state.activeTabId === tabId
      const fallback =
        splitFallback?.id ?? neighbourTab(state.openTabs, tab)?.id ??
        (tab.kind === 'diff' || tab.kind === 'file' || tab.kind === 'turn-diff' || tab.kind === 'browser' || tab.kind === 'terminal' || tab.kind === 'external-agent' || tab.kind === 'external-doc' ? state.activeSessionByCwd[tab.cwd] ?? null : null)
      const fallbackCwd = splitFallback
        ? (isStandaloneTab(splitFallback) ? null : splitFallback.cwd)
        : (isStandaloneTab(tab) ? null : tab.cwd)
      const fallbackSelection = (current: SessionsStore): Partial<SessionsStore> => ({
        ...activeTabPatch(current, fallback, fallbackCwd),
        currentProjectCwd: fallbackCwd,
        ...(splitFallback?.kind === 'project'
          ? { activeSessionByCwd: { ...current.activeSessionByCwd, [splitFallback.cwd]: splitFallback.id } }
          : {})
      })
      if (tab.kind === 'browser' || tab.kind === 'terminal' || tab.kind === 'turn-diff' || tab.kind === 'external-agent' || tab.kind === 'external-doc') {
        if (wasActive) ++selectionVersion
        set((current) => ({
          openTabs: current.openTabs.filter((item) => item.id !== tabId),
          ...(wasActive ? fallbackSelection(current) : {})
        }))
        if (isStandaloneTab(tab)) persistStandaloneTabs()
        if (wasActive && fallback) void get().activateTab(fallback)
        return
      }
      if (tab.kind === 'diff') {
        // A diff tab owns no session: closing it hands the strip back to a neighbour, and the worktree's
        // session is the last one standing when nothing else of it is open.
        set((state) => ({
          openTabs: state.openTabs.filter((item) => item.id !== tabId),
          ...(wasActive ? fallbackSelection(state) : {})
        }))
        persistChangesTab(tab.cwd)
        if (wasActive && fallback) void get().activateTab(fallback)
        return
      }
      if (tab.kind === 'file') {
        const wasPinned = isPersistedFileTab(tab)
        if (wasActive) ++selectionVersion
        // No session to close: the tab goes, the file store keeps a draft nobody has saved yet and lets
        // a clean document go. The strip falls back to its neighbour, or to the worktree's session.
        set((current) => ({
          openTabs: current.openTabs.filter((item) => item.id !== tabId),
          ...(wasActive ? fallbackSelection(current) : {})
        }))
        if (tab.path) useFilesStore.getState().releaseDocument(tab.cwd, tab.path)
        if (wasActive && fallback) {
          void get().activateTab(fallback)
        } else if (wasActive && wasPinned) {
          persistFileSelection(tab.cwd, null)
        }
        return
      }
      // Two memories, two rules. The strip prefers a surviving pane, then its neighbour, whatever kind of tab
      // that is; the worktree's session memory only ever holds a session, so it falls to the neighbour
      // among the sessions — a changes tab cannot stand in for one when `selectProjectCwd` reads it back
      // or main records it as this worktree's active session.
      const fallbackSession =
        splitFallback?.kind === 'project' && splitFallback.cwd === tab.cwd
          ? splitFallback.id
          : neighbourAmong(state.openTabs, tab, (item) => item.kind === 'project')?.id ?? null
      if (state.activeTabId === tabId) selectionVersion++
      get().cancelPendingOpens({ sessionId: tabId, path: tab.meta?.path })
      const sessionId = tabId
      const request = api.closeSession(sessionId)
      closing.set(sessionId, request)
      set((current) => {
        const openTabs = current.openTabs.filter((item) => item.id !== tabId)
        const runtime = { ...current.runtime }
        delete runtime[tabId]
        const activeSessionByCwd = current.activeSessionByCwd[tab.cwd] === tabId
          ? { ...current.activeSessionByCwd, [tab.cwd]: fallbackSession }
          : current.activeSessionByCwd
        return {
          openTabs,
          runtime,
          activeSessionByCwd,
          ...(current.activeTabId === tabId
            ? fallbackSelection({ ...current, activeSessionByCwd })
            : {})
        }
      })
      void request.then(() => {
        if (get().currentProjectCwd === tab.cwd) {
          // The memory is already on whatever closeTab handed the strip to, which is what gets mirrored.
          persistSelection(
            tab.cwd,
            get().activeSessionByCwd[tab.cwd] ?? null,
            get().activeTabByCwd[tab.cwd] ?? null
          )
        }
      }, (error: unknown) => {
        set({ workspaceError: failureMessage(error) })
      }).finally(() => {
        if (closing.get(sessionId) === request) closing.delete(sessionId)
      })
      if (fallback && state.activeTabId === tabId) void get().activateTab(fallback)
    },

    /**
     * Writes back a dragged scope strip. The ids are the visible sequence in its new arrangement, which
     * lands in the flat list by slot so other scopes keep their positions; preview file tabs and turn
     * diff tabs have no persisted record, so only persistable tabs are handed to main.
     */
    reorderTabs: (visibleIds) => {
      const state = get()
      const openTabs = applyVisibleOrder(state.openTabs, visibleIds)
      if (openTabs === state.openTabs) return
      set({ openTabs })
      const scope = visibleIds
        .map((id) => openTabs.find((tab) => tab.id === id))
        .find((tab) => tab !== undefined)
      if (!scope) return
      if (isStandaloneTab(scope)) {
        persistStandaloneTabs()
        return
      }
      persist(api.saveOpenProjectTabOrder(
        scope.cwd,
        persistableIds(sameScopeTabs(openTabs, scope))
      ))
    },

    setActive: (tabId) => {
      if (!get().openTabs.some((tab) => tab.id === tabId)) return
      void get().activateTab(tabId)
    },

    /**
     * Follows a file or folder the tree renamed: the tab's identity is its path, so the row moving means
     * the tab moves with it — same tab, new id and new title, and the pane holding it keeps showing it.
     *
     * A folder carries the tabs under it along, because those files moved too: a tab left pointing at
     * `src/main.ts` after `src` became `source` is a tab whose file the next read reports as missing.
     *
     * A tab that is not there is left alone, so a rename that raced a close does not resurrect one. A
     * tab already sitting at the destination is closed rather than left beside it: ids are what the strip
     * keys on, two tabs cannot share one, and the destination's bytes were refused a rename onto them
     * anyway, so a tab there is a tab for a file that is about to be reported missing.
     */
    moveFileTab: (cwd, from, to) => {
      const movedIds = new Map<string, string>()
      for (const tab of get().openTabs) {
        if (tab.kind !== 'file' || tab.cwd !== cwd || !tab.path) continue
        const next = renamedPath(tab.path, from, to)
        if (next !== null) movedIds.set(tab.id, fileTabId(cwd, next))
      }
      // A destination already held by a tab that is not itself moving: the two would share an id.
      const collides = new Set(
        get()
          .openTabs.filter((tab) => !movedIds.has(tab.id) && [...movedIds.values()].includes(tab.id))
          .map((tab) => tab.id)
      )
      if (!movedIds.size) return
      /** Where a tab id ends up: the moved one, or the same id when the rename does not touch it. */
      const wander = (id: string): string => movedIds.get(id) ?? id
      set((state) => ({
        openTabs: state.openTabs.flatMap((tab) => {
          if (collides.has(tab.id)) return []
          const next = movedIds.get(tab.id)
          if (next === undefined) return [tab]
          const path = next.slice(next.indexOf('\u0000') + 1)
          return [{ ...tab, id: next, path, title: path.slice(path.lastIndexOf('/') + 1) }]
        }),
        activeTabId: state.activeTabId === null ? null : wander(state.activeTabId),
        activeTabByCwd:
          state.activeTabByCwd[cwd] == null
            ? state.activeTabByCwd
            : { ...state.activeTabByCwd, [cwd]: wander(state.activeTabByCwd[cwd] as string) }
      }))
      // The panes still name the old ids, and a pane pointing at a tab that is no longer there shows
      // nothing at all.
      const layout = useSplitLayoutStore.getState()
      for (const [id, next] of movedIds) layout.renameTabId(id, next)
      const state = get()
      const movedPinned = [...movedIds.values()].some((nextId) => {
        const tab = state.openTabs.find((item) => item.id === nextId)
        return Boolean(tab && isPersistedFileTab(tab))
      })
      if (movedPinned) {
        persistWorktreeTabOrder(cwd)
        const active = state.openTabs.find((tab) => tab.id === state.activeTabId)
        if (active && active.cwd === cwd && isPersistedFileTab(active)) {
          persistFileSelection(cwd, active.id)
        }
      }
    },

    renameTab: (tabId, title) => set((state) => ({
      // The bridge delivered a real name: stamp it into the snapshot too, so a later locale
      // switch re-derives from this name instead of clobbering it with stale listing data.
      openTabs: state.openTabs.map((tab) => tab.id === tabId
        ? { ...tab, title, previewFallback: undefined, meta: tab.meta ? { ...tab.meta, name: title } : tab.meta }
        : tab)
    })),

    /**
     * Titles the app derives itself follow the language; names that came from a session or a file
     * keep their text. The diff tab stores its scope, so its title is rebuilt rather than detected.
     */
    relabelTabs: () => set((state) => ({
      openTabs: state.openTabs.map((tab) => {
        if (tab.kind === 'browser') return { ...tab, title: t('tabBar.newBrowser') }
        if (tab.kind === 'terminal') return { ...tab, title: t('tabBar.newTerminal') }
        if (tab.kind === 'diff') {
          return { ...tab, title: scopeLabel(t, tab.diffScope ?? DEFAULT_SCOPE) }
        }
        // A listing snapshot re-derives locale-made words (the image placeholder, a preview marker)
        // instead of freezing them; user text falls through untouched. The snapshot is fresh by
        // construction: renameTab stamps an outside rename into it, each listing replaces it wholesale.
        if (tab.meta) return { ...tab, title: sessionTitle(tab.meta, tab.title) }
        // A preview title is a marker, not user text: translate it instead of freezing the old word.
        if (tab.previewFallback) return { ...tab, title: fallbackTitle(tab.previewFallback) }
        return isPlaceholderSessionTitle(tab.title) ? { ...tab, title: t('sessions.newTitle') } : tab
      })
    })),

    previewSessionTitle: (sessionId, title, fallback) => set((state) => ({
      // The marker rides on the tab's snapshot as well: without it a later rename-clear would fall
      // back to a frozen word instead of a freshly translated one.
      openTabs: state.openTabs.map((tab) =>
        tab.id === sessionId && isPlaceholderSessionTitle(tab.title)
          ? { ...tab, title, previewFallback: fallback, meta: tab.meta ? { ...tab.meta, previewFallback: fallback } : tab.meta }
          : tab
      ),
      projects: fillEmptySessionTitle(state.projects, sessionId, title, fallback)
    }))
  }
}
