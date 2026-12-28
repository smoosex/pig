import type { StateCreator } from 'zustand'
import type { BrowserPopupRequest } from '../../../../shared/browser'
import type {
  ExternalAgentProviderId,
  ExternalAgentSessionSummary,
  ExternalAgentViewMode,
  ForkPosition,
  BashExecutionResult,
  DiffScope,
  DisplayTurn,
  DisplayTurnsResult,
  FollowUpAction,
  GenerationStats,
  MoveProjectDialogTarget,
  MoveProjectInput,
  PromptStreamingBehavior,
  ProjectGroup,
  RelocateProjectResult,
  RetryNotice,
  SessionControls,
  SessionLiveState,
  SessionRef,
  SessionBranchOptions,
  SessionMeta,
  SessionNameUpdate,
  SessionPreviewFallback,
  SessionTokenStats,
  SessionWindowMessage,
  ThinkingLevel,
  TurnSummary
} from '../../ipc/api'
import type { LiveCompaction } from '../../chat/compactions'
import type { ProcessItem, ThinkingDurations, ToolUpdates } from '../../chat/turns'
import type { BashExecutionMessage, PiMessage } from '../../pi/types'

export type { RetryNotice }

export interface RuntimeState extends SessionControls {
  instanceId: number
  controlsRevision: number
  /** A toolbar mutation (model, thinking level, model list) is on its way. */
  controlsPending: boolean
  /** Why the last toolbar mutation failed, if it did. */
  controlsError: string | null
  /** The loaded window of the branch: `turns[0]` is the branch turn `turnStart`. */
  turns: DisplayTurn[]
  turnStart: number
  /** One weight per turn of the branch, for the minimap rows that are not loaded yet. */
  turnSummary: TurnSummary[]
  /** A page of older turns is on its way. */
  turnLoading: boolean
  /** Turns exist above the window, but the branch index that counts them is still being built. */
  turnPending: boolean
  /**
   * Whether `turnStart` is the branch's own numbering rather than the provisional tail's 0. Only an
   * authoritative read (hydrate, window push, page) sets it, and `turnPending` alone cannot stand in
   * for it: an index failure clears `turnPending` while the window keeps its provisional numbering.
   */
  turnIndexTrusted: boolean
  /** Why the turns above the window could not be loaded, if they could not be. */
  turnError: string | null
  /** Whole-file lifetime spend, fetched only while the usage popover is open. */
  tokens: SessionTokenStats | null
  tokensLoading: boolean
  tokensError: string | null
  leafId: string | null
  branchViewId: string
  branchViews: Record<string, string>
  branchRequest: number
  /** A tree navigation/summary is in flight, including hydration of the destination branch. */
  isNavigatingBranch: boolean
  liveMessages: PiMessage[]
  toolUpdates: ToolUpdates
  bashExecution: { id: string; message: BashExecutionMessage } | null
  pendingUserMessage: boolean
  processByTurnId: Record<string, ProcessItem[]>
  thinkingDurations: ThinkingDurations
  elapsedByTurnId: Record<string, number>
  generationByTurnId: Record<string, GenerationStats>
  isStreaming: boolean
  /** A run finished while another tab was in front; cleared once the session is shown. */
  unread: boolean
  /** SDK lifecycle changes outrank cleanup of an older optimistic submission. */
  agentRunRevision: number
  streamStartedAt: number | null
  streamElapsedMs: number | null
  /** Compactions Pi is running in this session, in the order they started. */
  liveCompactions: LiveCompaction[]
  retryNotice: RetryNotice | null
  queuedEditText: string | null
}

export type TabKind = 'project' | 'diff' | 'file' | 'turn-diff' | 'browser' | 'terminal' | 'external-agent' | 'external-doc'
export type TabLoadState = 'cold' | 'opening' | 'ready' | 'error'

export interface OpenTab {
  /** The tab's own identity: a session id, or a worktree's `diff:<cwd>`. */
  id: string
  cwd: string
  title: string
  kind: TabKind
  loadState: TabLoadState
  loadError?: string
  meta?: SessionMeta
  /**
   * The tab title is an app-written stand-in for an attachments/images-only first message, so a
   * locale switch can translate it. Cleared once a real name or listing takes the title.
   */
  previewFallback?: SessionPreviewFallback
  /** A file tab's worktree-relative path; the tab's title is that file's name. */
  path?: string
  /** A file tab opened for preview: reused by the next preview in the same scope until pinned or edited. */
  preview?: boolean
  /** A changes tab shows one scope at a time; the title follows it. Older workspaces default to `all`. */
  diffScope?: DiffScope
  /** A history diff tab's source: one turn's recorded operations. */
  turnDiff?: { sessionId: string; turnId: string }
  /** Optional real session that receives browser annotations; never the browser's own id. */
  browserTargetSessionId?: string
  /** External CLI agent metadata when `kind === 'external-agent'`. */
  externalAgent?: {
    provider: ExternalAgentProviderId
    externalSessionId: string
    mode: ExternalAgentViewMode
    skipPermissions?: boolean
  }
  /** Out-of-workspace document owned by an external agent session when `kind === 'external-doc'`. */
  externalDoc?: {
    sourceTabId: string
    path: string
  }
}

export interface SessionsStore {
  projects: ProjectGroup[]
  openTabs: OpenTab[]
  /** Which tab the strip shows: a session tab or a diff tab. */
  activeTabId: string | null
  currentProjectCwd: string | null
  /** The worktree persisted before launch. */
  restoredProjectCwd: string | null
  activeSessionByCwd: Record<string, string | null>
  /**
   * The tab each worktree was left on, sessions and changes tabs alike: a session id cannot stand in for
   * a changes tab, so switching worktrees has to remember the strip itself, not just the session.
   */
  activeTabByCwd: Record<string, string>
  draftSessionByCwd: Record<string, string | undefined>
  draftSessionErrorByCwd: Record<string, string | undefined>
  workspaceRestoreReady: boolean
  workspaceRestoreError: string | null
  workspaceError: string | null
  runtime: Record<string, RuntimeState>
  isReorderingProjects: boolean
  expandedProjects: Record<string, boolean>
  expandedWorktrees: Record<string, boolean>

  setProjectExpanded: (projectCwd: string, expanded: boolean) => void
  setWorktreeExpanded: (worktreeCwd: string, expanded: boolean) => void
  revealProjectWorktree: (projectCwd: string, worktreeCwd: string | null) => void

  loadProjects: () => Promise<void>
  syncProjectWorktrees: () => Promise<void>
  loadWorktreeSessions: (cwd: string) => Promise<void>
  projectPickerOpen: boolean
  setProjectPickerOpen: (open: boolean) => void
  relocateProjectTarget: { cwd: string; name: string } | null
  openRelocateProjectDialog: (target: { cwd: string; name: string }) => void
  closeRelocateProjectDialog: () => void
  moveProjectTarget: MoveProjectDialogTarget | null
  openMoveProjectDialog: (target: MoveProjectDialogTarget) => void
  closeMoveProjectDialog: () => void
  moveProject: (input: MoveProjectInput) => Promise<RelocateProjectResult>
  openProject: (path?: string, placement?: 'active' | 'preserve') => Promise<void>
  renameProject: (cwd: string, name: string) => Promise<ProjectGroup>
  relocateProject: (oldCwd: string, newPath: string) => Promise<RelocateProjectResult>
  mergeAgentProject: (project: ProjectGroup) => void
  unpinProject: (cwd: string) => Promise<void>
  forgetAgentProject: (cwd: string, cwds: string[]) => void
  reorderProjects: (cwds: string[]) => Promise<void>
  refreshProject: (cwd: string) => Promise<void>
  refreshCwd: (cwd: string) => Promise<void>
  hydrateTurns: (
    sessionId: string,
    options?: {
      expectedLeafId?: string | null
      expectedBranchRequest?: number
      branchViewId?: string
      display?: DisplayTurnsResult
      /** Active run snapshot captured when opening a session already streaming in main. */
      live?: SessionLiveState
      /** A refresh of the same branch keeps the history the reader already paged in. */
      keepOlderTurns?: boolean
    }
  ) => Promise<boolean>
  loadTurnProcess: (sessionId: string, turnId: string) => Promise<void>
  /** Loads the turns above the loaded window; `target` is the oldest turn the caller needs. */
  loadOlderTurns: (sessionId: string, target?: number) => Promise<void>
  loadTokenStats: (sessionId: string) => Promise<void>
  applySessionWindow: (update: SessionWindowMessage) => void
  loadControls: (sessionId: string) => Promise<void>
  applyControls: (sessionId: string, controls: SessionControls) => void
  syncModelThinkingPreference: (controls: SessionControls) => void
  setControlsStatus: (
    sessionId: string,
    status: Partial<Pick<RuntimeState, 'controlsPending' | 'controlsError'>>
  ) => void
  setFollowUpMessages: (sessionId: string, messages: string[], steeringMessages?: string[]) => void
  queueFollowUpAction: (sessionId: string, index: number, action: FollowUpAction, mode?: PromptStreamingBehavior) => Promise<void>
  clearQueuedEditText: (sessionId: string) => void
  setThinkingLevel: (sessionId: string, thinkingLevel: ThinkingLevel) => void

  initializeProjectWorkspaces: () => Promise<void>
  selectProjectCwd: (cwd: string) => Promise<void>
  activateTab: (tabId: string) => Promise<void>
  openExisting: (meta: SessionMeta) => Promise<void>
  /** Attaches a main-created project session without changing selection or draft membership. */
  attachAgentSession: (ref: SessionRef, title: string) => Promise<void>
  /**
   * Brings a worktree's changes tab to the front, opening it when the strip does not hold it. A `path`
   * asks the tab to reveal that file, and a `scope` switches it to that group — which is how the
   * review column's rows point at a file and at the group the row was read under.
   */
  openChangesTab: (cwd: string, path?: string, scope?: DiffScope) => Promise<void>
  /** Brings a file's tab to the front, reusing the scope's preview tab unless `preview: false` pins it. */
  openFileTab: (cwd: string, path: string, options?: { preview?: boolean }) => Promise<void>
  /** Promotes a preview file tab into a pinned tab that subsequent previews will not replace. */
  pinFileTab: (tabId: string) => void
  /** Shows one turn's recorded changes in a pane beside the session. */
  openTurnDiffTab: (sessionId: string, turnId: string) => Promise<void>
  /** Resolves the new tab's id. `background` keeps the current selection (agent-opened tabs). */
  adoptBrowserPopup: (request: BrowserPopupRequest) => Promise<void>
  openBrowserTab: (cwd?: string | null, options?: { background?: boolean; targetSessionId?: string }) => Promise<string>
  /** Opens a terminal in the worktree, or the home directory when `cwd` is null; returns its tab id. */
  openTerminalTab: (cwd: string | null, options?: { background?: boolean }) => string
  /** Creates a new external CLI agent session in the given worktree and opens its tab. */
  createExternalAgentTab: (
    provider: ExternalAgentProviderId,
    cwd: string,
    mode?: ExternalAgentViewMode
  ) => Promise<string>
  /** Opens (or focuses) an existing external CLI agent session from history. */
  openExternalAgentSessionTab: (
    session: ExternalAgentSessionSummary,
    mode?: ExternalAgentViewMode,
    options?: { skipPermissions?: boolean }
  ) => Promise<string>
  /** Forks an external CLI agent session after `turnIndex` and opens the new independent tab. */
  forkExternalAgentTab: (tabId: string, turnIndex: number) => Promise<string | null>
  /** Updates cached title or active mode on an open external-agent tab. */
  updateExternalAgentTab: (
    tabId: string,
    patch: { title?: string; mode?: ExternalAgentViewMode; skipPermissions?: boolean; externalSessionId?: string }
  ) => void
  /** Open an external-agent-produced document (e.g. plan.md) in a workspace tab beside the conversation. */
  openExternalArtifactTab: (cwd: string, sourceTabId: string, path: string) => void
  setBrowserTarget: (browserId: string, sessionId: string) => void
  /** Follows a file the tree renamed: the tab keeps its place and takes the row's new name. */
  moveFileTab: (cwd: string, from: string, to: string) => void
  /** The toolbar's scope control: one changes tab, its title and its contents following the choice. */
  setChangesScope: (cwd: string, scope: DiffScope) => void
  acquireProjectDraft: (cwd: string) => void
  releaseProjectDraft: (cwd: string) => void
  /** Turns a worktree's draft into a tab. */
  promoteDraft: (cwd: string, sessionId: string) => Promise<boolean>
  /** Clears the active project selection (e.g. when switching to an empty Project Space). */
  clearActiveProject: () => void
  /** Drops the selection work in flight: the worktrees it was started for are gone. */
  invalidateSelection: () => void
  /** Evicts in-flight session opens and buffered open events for closed or removed tabs. */
  cancelPendingOpens: (filter: { sessionId?: string; path?: string; cwds?: Iterable<string> }) => void
  newSession: (cwd: string) => Promise<string | null>
  forkSession: (sessionId: string, entryId: string, position: ForkPosition) => Promise<void>
  createWorktree: (projectCwd: string, options?: { initGit?: boolean }) => Promise<string | null>
  deleteWorktree: (projectCwd: string, cwd: string, confirmation?: string) => Promise<void>
  applyWorktreeDeletions: (cwds: string[]) => void
  deleteSession: (meta: SessionMeta) => Promise<void>
  /**
   * Writes the session's display name, and with it every list that shows it: the tab title and
   * the project's rows. An empty name clears the override and hands the title back.
   */
  renameSession: (sessionId: string, name: string, path?: string) => Promise<void>
  /**
   * The names a background scan found for sessions whose listing showed a first message instead: the
   * rows and the tab titles are patched in place, since the session files are already up to date.
   */
  applySessionNames: (updates: SessionNameUpdate[]) => void
  /** Session tabs with running background subagents ask first unless `confirmed`. */
  closeTab: (tabId: string, options?: { confirmed?: boolean }) => void
  /**
   * Writes back a dragged scope of the strip: the visible ids in their new arrangement, which the store
   * places into the slots those tabs already held so other scopes are not disturbed.
   */
  reorderTabs: (visibleIds: string[]) => void
  setActive: (tabId: string) => void
  renameTab: (tabId: string, title: string) => void
  relabelTabs: () => void
  previewSessionTitle: (sessionId: string, title: string, fallback?: SessionPreviewFallback) => void

  setStreaming: (sessionId: string, streaming: boolean) => void
  markRead: (sessionId: string) => void
  beginPrompt: (sessionId: string, message: PiMessage) => void
  rollbackPrompt: (sessionId: string, message: PiMessage, agentRunRevision: number) => void
  beginBash: (sessionId: string, id: string, command: string) => void
  appendBashOutput: (sessionId: string, id: string, delta: string) => void
  endBash: (sessionId: string, id: string, result?: BashExecutionResult, turnId?: string) => void
  setThinkingDuration: (
    sessionId: string,
    messageTimestamp: number,
    contentIndex: number,
    durationMs: number
  ) => void
  appendLiveMessage: (sessionId: string, message: PiMessage) => void
  replaceLiveMessage: (sessionId: string, message: PiMessage) => void
  setToolUpdates: (sessionId: string, updates: ToolUpdates) => void
  setRetryNotice: (sessionId: string, notice: RetryNotice | null) => void
  startCompaction: (sessionId: string, mark: LiveCompaction) => void
  updateCompaction: (sessionId: string, id: string, patch: Partial<LiveCompaction>) => void
  dropCompaction: (sessionId: string, id: string) => void
  viewBranch: (sessionId: string, tipId: string, options?: SessionBranchOptions) => Promise<boolean>
  /** Rebinds the view to a leaf main already moved (extension navigation); never navigates itself. */
  syncBranch: (sessionId: string) => Promise<void>
  retryUserMessage: (sessionId: string, userEntryId: string) => Promise<void>
}

export type SessionSlice<Keys extends keyof SessionsStore> = StateCreator<
  SessionsStore, [], [], Pick<SessionsStore, Keys>
>
