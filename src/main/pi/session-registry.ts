/**
 * Own pending sessions, live SDK sessions, and in-flight initialization.
 *
 * Publish sessions only after extensions and pending controls are ready.
 * Closing a directory waits for its builds before the caller removes it.
 */
import { assertSessionControlAvailable, withSessionControl } from './session-control-lock'
import { existsSync, statSync } from 'node:fs'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { BrowserWindow } from 'electron'
import { SessionManager, type AgentSession, type SessionEntry } from '@earendil-works/pi-coding-agent'
import { t } from '../i18n'
import type {
  DisplayTurnsResult,
  FollowUpAction,
  ForkedSessionRef,
  ForkPosition,
  PromptStreamingBehavior,
  SessionControls,
  SessionBranchOptions,
  SessionLiveState,
  SessionTokenStats,
  SessionTreeRow,
  SessionTreeView,
  SessionWindowMessage,
  ThinkingLevel
} from '../../shared/api'
import { normalizeWorktreePath as resolve } from '../worktrees'
import { worktrees } from '../project-worktrees'
import { sessionSkillChoices } from './session-resources'
import {
  applySessionTools, capability, copySessionCapabilities, defaultToolNames,
  groupPluginTools, removeSessionCapabilities, saveSessionCapability, saveSessionCapabilityGroup, sessionTools
} from './session-capabilities'
import { configuredServers } from '../mcp/settings'
import { featuredRecipe } from '../mcp/featured'
import type { CapabilityGroup, SessionCapabilities, SessionCapability } from '../../shared/session-capabilities'
import { assertExtensionResources, createSessionRuntime, SessionResourceError } from './session-runtime'
import { closeSessionProcesses } from '../features/processes'
import { forgetSessionHosts } from '../sandbox/service'
import { forgetSessionGrants } from '../permissions/grants'
import { closeSessionBrowserControl } from '../features/browser/agent-host'
import { closeSubagents } from '../features/subagents/service'
import { sessionStopCoordinator, stopSessionExecution } from './session-stop'
import type { SessionStopOrigin } from '../../shared/session-agent'
import { cancelExtensionUI, createExtensionUI } from '../extension-ui'
import { emitToolSettingsChanged } from '../mcp/events'
import {
  beginSessionInput,
  bridgeEvents,
  currentSessionEventCursor,
  getSessionLiveRun,
  isSessionRunActive,
  noteSessionBranchChanged
} from './event-bridge'
import { botManagedFeatureIds, enabledFeatureIds, featureToolProviders, inlineFeaturePath, type FeatureId } from '../features/registry'
import { managedOverlays, runtimeSessionCapabilities } from './managed-overlay'
import { canSendToWindow } from '../ipc/send'
import { attachSystemUI, detachSystemUI, reportReviewError, resetSystemUI } from './system-plugin-ui'
import { synchronizeModelCatalog } from './model-catalog'
import {
  applyPendingControls,
  controlsFor,
  tokenStatsFor,
  setSessionModel as applyModel,
  setSessionThinking as applyThinking,
  setSessionModelThinkingPreference as applyModelThinkingPreference
} from './session-controls'
import {
  exportSession as exportAgentSession,
  listSessionCommands as commandsFor,
  updateFollowUpMessage as updateFollowUp
} from './session-actions'
import { buildSessionTreeViews, SESSION_TREE_VIEWS } from './session-tree'
import { switchSessionBranch, validateSessionBranchOptions } from './session-branch'
import { forkSessionManager } from './session-fork'
import {
  displayWindow,
  fileSource,
  managerSource,
  managerSourceBeforeLeaf,
  sessionIndex,
  windowUpdate,
  type SessionSource
} from './session-source'
import { disposeSessionHistory, readSessionHistory } from './session-history'
import {
  appendLabelChange,
  appendSessionInfo,
  readSessionHeader,
  UnsupportedSessionFile,
  type SessionHeader
} from './session-jsonl'
import { CURRENT_SESSION_VERSION } from '@earendil-works/pi-coding-agent'
import { forgetSessionName, isSessionFile } from './session-loader'
import type {
  LiveSession,
  MemorySession,
  PendingSession,
  SessionFileSession,
  SessionState
} from './session-state'

export type {
  DefaultSessionSettings,
  FollowUpAction,
  SessionContextUsage,
  SessionControls,
  SessionModelInfo,
  SessionTokenStats,
  SessionTreeGutter,
  SessionTreeRow,
  SessionTreeView,
  SlashCommand as SessionSlashCommand,
  SlashCommandSource as SessionSlashSource,
  ThinkingLevel as SessionThinkingLevel
} from '../../shared/api'
export type { MemorySession, PendingSession, SessionFileSession } from './session-state'
export {
  getDefaultSessionSettings,
  startModelRuntime
} from './model-settings'

interface Preparation {
  cwd: string
  promise: Promise<LiveSession>
}

export interface OpenSessionPreview {
  sessionId: string
  cwd: string
  display: DisplayTurnsResult
  eventCursor?: number
  live?: SessionLiveState
}

const live = new Map<string, LiveSession>()
const pending = new Map<string, PendingSession>()
/** Only source changes within one open are linked. A close and reopen always has a new identity. */
const readSuccessors = new WeakMap<PendingSession, LiveSession | MemorySession>()
/** Draft sessions by id: the file they own, which stays absent until the first send. */
const drafts = new Map<string, string>()
const preparing = new Map<string, Preparation>()
const closing = new Map<string, { cwd: string; promise: Promise<void> }>()
const resourceFailures = new Map<string, Error>()
/** One stop signal per tree navigation, created before preparation so an early stop is kept. */
const navigatingBranches = new Map<string, AbortController>()

export function isNavigatingSessionBranch(sessionId: string): boolean {
  return navigatingBranches.has(sessionId)
}

export function abortSessionBranchSummary(sessionId: string): void {
  navigatingBranches.get(sessionId)?.abort()
}

function assertSessionBranchAvailable(sessionId: string, token?: symbol): void {
  assertSessionControlAvailable(sessionId, token)
  if (isNavigatingSessionBranch(sessionId)) throw new Error('Session tree navigation is in progress')
}
async function reloadSessionResources(session: LiveSession): Promise<void> {
  try {
    await session.agentSession.reload({ beforeSessionStart: async () => assertExtensionResources(session.agentSession.resourceLoader) })
    assertExtensionResources(session.agentSession.resourceLoader)
    await applySessionTools(session.agentSession, runtimeSessionCapabilities(session.sessionId).tools, true)
    resourceFailures.delete(session.sessionId)
  } catch (error) {
    // SDK IO failures and loader-recorded factory errors both leave a replaced, unusable runtime.
    const failure = new SessionResourceError(`Session resources unavailable: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
    resourceFailures.set(session.sessionId, failure)
    pendingToolRefresh.add(session.sessionId)
    throw failure
  } finally {
    // Reload may register/remove models before failing; selectors must reflect that runtime too.
    synchronizeModelCatalog()
  }
}
function reportBackgroundReload(session: LiveSession, promise: Promise<void>): void {
  void promise.catch((error) => {
    // Background settings updates have no invoke caller; retain the blocked session and notify its owner.
    console.error('Could not reload session resources:', error)
    if (session.win && !session.win.isDestroyed() && !session.win.webContents.isDestroyed()) {
      session.win.webContents.send('system-plugins:ui', {
        kind: 'notify', sessionId: session.sessionId, plugin: 'host', level: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    }
  })
}

function trackPreparation(
  sessionId: string,
  cwd: string,
  building: Promise<LiveSession>
): Promise<LiveSession> {
  const promise = building.then((session) => {
    live.set(sessionId, session)
    const opened = pending.get(sessionId)
    if (opened) {
      readSuccessors.set(opened, session)
      if (opened.kind === 'file') opened.history.abort(new Error('Session is live'))
    }
    pending.delete(sessionId)
    return session
  }).finally(() => {
    preparing.delete(sessionId)
  })
  preparing.set(sessionId, { cwd, promise })
  return promise
}

function runtimeFeatureIds(sessionId: string): FeatureId[] {
  const overlay = managedOverlays.get(sessionId)
  return overlay ? botManagedFeatureIds(overlay) : enabledFeatureIds()
}

async function build(
  sessionManager: SessionManager,
  cwd: string,
  win: BrowserWindow,
  configure?: (session: AgentSession) => Promise<void>
): Promise<LiveSession> {
  worktrees.assertAvailable(cwd)
  const sessionId = sessionManager.getSessionId()
  const initialFeatureIds = runtimeFeatureIds(sessionId)
  const candidateFeatures = enabledFeatureIds()
  let skillBase: Parameters<typeof sessionSkillChoices>[0] = { skills: [], diagnostics: [] }
  let created: LiveSession | null = null
  const session = await createSessionRuntime(cwd, sessionManager, () => created?.featureIds ?? initialFeatureIds, undefined, {
    candidateFeatures,
    onSkillBase: (base) => { skillBase = base },
    conversationFeatures: () => !managedOverlays.has(sessionId)
  })
  created = {
    sessionId: session.sessionId,
    cwd,
    agentSession: session,
    skillChoices: (overrides: Record<string, boolean>) => sessionSkillChoices(skillBase, false, overrides),
    unsubscribe: () => {},
    featureIds: initialFeatureIds,
    win
  }
  try {
    worktrees.assertAvailable(cwd)
    const notifications = attachSystemUI(session.sessionId, win)
    // Pig owns session lifecycle, so extension-driven replacement is refused rather than faked as a
    // user cancellation; the notification is the only signal an extension (or the user) gets.
    const unsupportedAction = (what: string): { cancelled: boolean } => {
      notifications.notify(`${what} is not supported in Pig`, 'warning')
      return { cancelled: true }
    }
    await session.bindExtensions({
      mode: 'rpc',
      uiContext: await createExtensionUI(win, session.sessionId),
      // Pi binds these actions only in its own hosts; without them ctx.navigateTree is a no-op that
      // reports success, which stranded extensions that switch branches (like code review).
      commandContextActions: {
        waitForIdle: () => session.waitForIdle(),
        newSession: async () => unsupportedAction('Starting a new session'),
        fork: async () => unsupportedAction('Forking the session'),
        navigateTree: async (targetId, options) => {
          const result = await session.navigateTree(targetId, options)
          if (!result.cancelled) {
            noteSessionBranchChanged(session)
            if (!win.isDestroyed()) {
              win.webContents.send('session:branch-changed', session.sessionId, session.sessionManager.getLeafId())
            }
          }
          return { cancelled: result.cancelled }
        },
        switchSession: async () => unsupportedAction('Switching sessions'),
        reload: async () => {
          await reloadSessionResources(created)
        }
      },
      onError: (error) => {
        if (!reportReviewError(session.sessionId, error.extensionPath, error.error, inlineFeaturePath('review'))) {
          notifications.notify(`${error.extensionPath}: ${error.error}`, 'error')
        }
      }
    })
    synchronizeModelCatalog()
    worktrees.assertAvailable(cwd)
    await configure?.(session)
    await applySessionTools(session, runtimeSessionCapabilities(session.sessionId).tools, true)
    worktrees.assertAvailable(cwd)
    created.unsubscribe = bridgeEvents(session, session.sessionId, win)
    return created
  } catch (error) {
    await disposeLiveSession(created)
    throw error
  } finally {
    synchronizeModelCatalog()
  }
}

function holdPendingSession(
  sessionManager: SessionManager,
  cwd: string,
  win: BrowserWindow,
  draft: boolean
): MemorySession {
  const sessionId = sessionManager.getSessionId()
  if (live.has(sessionId) || pending.has(sessionId) || preparing.has(sessionId) || closing.has(sessionId)) {
    throw new Error(`Session already exists: ${sessionId}`)
  }
  const session: MemorySession = {
    kind: 'memory',
    sessionId,
    cwd,
    sessionManager,
    win
  }
  const sessionFile = sessionManager.getSessionFile()
  if (!sessionFile) throw new Error('Pending session has no session file')
  pending.set(sessionId, session)
  if (draft) drafts.set(sessionId, sessionFile)
  return session
}

export function createPendingSession(
  cwd: string,
  win: BrowserWindow,
  options: { draft?: boolean; id?: string } = {}
): PendingSession {
  worktrees.assertAvailable(cwd)
  if (!statSync(cwd).isDirectory()) throw new Error(t('error.sessionCwdMissing'))
  const sessionManager = SessionManager.create(cwd, undefined, options.id ? { id: options.id } : undefined)
  return holdPendingSession(sessionManager, cwd, win, options.draft !== false)
}

export function promoteDraftSession(sessionId: string): string {
  if (!drafts.delete(sessionId)) throw new Error(`Draft session not found: ${sessionId}`)
  return sessionState(sessionId).cwd
}

/**
 * Renaming writes a `session_info` line, the SDK's own record for a session's display name: through
 * the manager when one holds the session, into the file when it is not open at all. A draft has no
 * file yet, so its entry waits in the manager until the first send publishes it.
 */
export async function renameSession(sessionId: string, name: string, path?: string): Promise<void> {
  const clean = name.replace(/[\r\n]+/g, ' ').trim()
  const session = live.get(sessionId) ?? pending.get(sessionId)
  if (session) {
    if ('agentSession' in session) {
      session.agentSession.setSessionName(clean)
      const file = session.agentSession.sessionFile
      if (file) forgetSessionName(file)
      return
    }
    if (session.kind === 'memory') {
      session.sessionManager.appendSessionInfo(clean)
      const file = session.sessionManager.getSessionFile()
      if (file) forgetSessionName(file)
      return
    }
    appendSessionInfo(session.path, clean)
    // The index was built before that line existed: its leaf and its size both moved on.
    session.index = null
    session.indexing = null
    session.openingTail = undefined
    session.tailById = null
    session.treeRows = undefined
    session.treeRowsRequest = undefined
    forgetSessionName(session.path)
    return
  }
  if (!path) throw new Error(`Session not found: ${sessionId}`)
  // The check compares against the sessions root as it is spelled, so resolving first would reject a
  // root that is reached through a symlink.
  if (!isSessionFile(path)) throw new Error(`Invalid session path: ${path}`)
  appendSessionInfo(path, clean)
  forgetSessionName(path)
}

/**
 * Labeling writes a `label` line, the SDK's own bookmark record: through the manager when one holds
 * the session, into the file when it is not open at all. An empty label clears the mark.
 */
export async function setSessionLabel(
  sessionId: string,
  targetId: string,
  label: string,
  path?: string
): Promise<void> {
  const clean = label.replace(/[\r\n]+/g, ' ').trim()
  const opened = live.get(sessionId) ?? pending.get(sessionId)
  if (opened) {
    for (;;) {
      const preparation = preparing.get(sessionId)
      if (preparation) await preparation.promise
      const target = readTarget(opened)
      if (!target) throw new Error('Session changed while reading')
      if ('agentSession' in target) {
        target.agentSession.sessionManager.appendLabelChange(targetId, clean)
        return
      }
      if (target.kind === 'memory') {
        target.sessionManager.appendLabelChange(targetId, clean)
        return
      }
      // The SDK fails fast on an unknown target; a hand-appended line cannot, so check first.
      const index = await readCurrent(target, async (current) =>
        'agentSession' in current || current.kind === 'memory' ? null : sessionIndex(current)
      )
      if (preparing.has(sessionId)) continue
      const current = readTarget(opened)
      if (!current) throw new Error('Session changed while reading')
      if (current !== target) continue
      if (!index!.byId.has(targetId)) throw new Error(`Entry ${targetId} not found`)
      appendLabelChange(current.path, targetId, clean)
      // The index and the tree below were built before that line existed.
      current.index = null
      current.indexing = null
      current.openingTail = undefined
      current.tailById = null
      current.treeRows = undefined
      current.treeRowsRequest = undefined
      return
    }
  }
  if (!path) throw new Error(`Session not found: ${sessionId}`)
  // Same spelling rule as a rename: resolving first would reject a symlinked sessions root.
  // The target is not checked here: with no session held there is no index to ask, and building a
  // whole-file index for one id would cost more than the stray line it could prevent.
  if (!isSessionFile(path)) throw new Error(`Invalid session path: ${path}`)
  appendLabelChange(path, targetId, clean)
}

export async function discardDraftSession(sessionId: string): Promise<void> {
  const path = drafts.get(sessionId)
  if (path === undefined) return
  drafts.delete(sessionId)
  await closeSession(sessionId)
  await removeSessionCapabilities(sessionId)
  // The path is computed when the draft is created, so a stranger's file may be sitting on it.
  if (!isOwnSessionFile(path, sessionId)) return
  await rm(path, { force: true })
}

function managerOf(session: LiveSession | MemorySession): SessionManager {
  return 'agentSession' in session ? session.agentSession.sessionManager : session.sessionManager
}

/** Whether a file already on disk is this session's own, rather than a stranger that owns its path. */
function isOwnSessionFile(path: string, sessionId: string): boolean {
  try {
    return readSessionHeader(path).sessionId === sessionId
  } catch (error) {
    if (error instanceof UnsupportedSessionFile) return false
    throw error
  }
}

/**
 * A session exists on disk from its first send, not from its first read: this writes the header and
 * whatever the manager already holds, then hands the file to the SDK so later entries append to it
 * instead of rewinding. A file this session already published is left alone.
 */
async function publishSessionFile(sessionId: string): Promise<{ created: boolean; path?: string }> {
  const session = sessionState(sessionId)
  // An opened file is persisted already, and building it is what hands over the manager.
  if (!('agentSession' in session) && session.kind === 'file') return { created: false }
  const manager = managerOf(session)
  const path = manager.getSessionFile()
  const header = manager.getHeader()
  worktrees.assertAvailable(session.cwd)
  if (!path || !header) throw new Error('Pending session has no session file or header')
  if (existsSync(path)) {
    // Only our own file may be adopted without a second handover: adopting a stranger's would leave
    // the manager detached and blow up in the SDK's write on the first assistant message.
    if (isOwnSessionFile(path, manager.getSessionId())) return { created: false }
    throw new Error(`Session file already exists: ${path}`)
  }

  const rows = [header, ...manager.getEntries()]
  // Pi's SessionManager creates the session directory lazily on its first write; publish creates it first.
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, rows.map((row) => `${JSON.stringify(row)}\n`).join(''), { flag: 'wx' })
  try {
    manager.setSessionFile(path)
  } catch (error) {
    await rm(path, { force: true })
    throw error
  }
  return { created: true, path }
}

/**
 * The send path: the file comes first, so a build that fails can take it back out and leave no
 * empty session behind in the session directory.
 */
export async function activateSession(
  sessionId: string
): Promise<{ session: LiveSession; created: boolean }> {
  const { created, path } = await publishSessionFile(sessionId)
  try {
    return { session: await prepareSession(sessionId), created }
  } catch (error) {
    if (created && path) await rm(path, { force: true })
    throw error
  }
}

export async function activateSessionInput(sessionId: string, token?: symbol) {
  assertSessionBranchAvailable(sessionId, token)
  const activated = await activateSession(sessionId)
  while (resourceReloads.has(sessionId) || overlayRestorations.has(sessionId)) await prepareSession(sessionId)
  if (closing.has(sessionId) || live.get(sessionId) !== activated.session) throw new Error(`Session is closing: ${sessionId}`)
  const failure = resourceFailures.get(sessionId)
  if (failure) throw failure
  // No await between this check and the input lease: navigation must see preflight inputs as busy.
  assertSessionBranchAvailable(sessionId, token)
  return { ...activated, releaseInput: beginSessionInput(activated.session.agentSession) }
}

export function prepareSession(sessionId: string): Promise<LiveSession> {
  if (closing.has(sessionId)) throw new Error(`Session is closing: ${sessionId}`)
  const existing = live.get(sessionId)
  if (existing) {
    worktrees.assertAvailable(existing.cwd)
    return (overlayRestorations.get(sessionId) ?? resourceReloads.get(sessionId) ?? Promise.resolve()).then(() => {
      if (closing.has(sessionId) || live.get(sessionId) !== existing) throw new Error(`Session is closing: ${sessionId}`)
      const failure = resourceFailures.get(sessionId)
      if (failure) throw failure
      return existing
    })
  }

  const running = preparing.get(sessionId)
  if (running) return running.promise

  const session = pending.get(sessionId)
  if (!session) throw new Error(`Session not found: ${sessionId}`)

  // Every pending-to-live path applies the choices made before the first send: the SDK restores the
  // model and thinking level the session file recorded when the build gets no explicit ones.
  const configure = (created: AgentSession) => applyPendingControls(session, created)
  const building =
    session.kind === 'file'
      ? build(SessionManager.open(session.path), session.cwd, session.win, configure)
      : build(session.sessionManager, session.cwd, session.win, configure)
  return trackPreparation(sessionId, session.cwd, building)
}

function previewFor(source: SessionSource, cwd: string): OpenSessionPreview {
  return { sessionId: source.sessionId, cwd, display: displayWindow(source), eventCursor: currentSessionEventCursor() }
}

function previewForLive(ls: LiveSession): OpenSessionPreview {
  const active = getSessionLiveRun(ls.agentSession)
  if (!active) return previewFor(managerSource(ls.agentSession.sessionManager), ls.cwd)
  const preRun = managerSourceBeforeLeaf(ls.agentSession.sessionManager, active.baseLeafId)
  if (!preRun) return previewFor(managerSource(ls.agentSession.sessionManager), ls.cwd)
  return {
    ...previewFor(preRun, ls.cwd),
    live: active.live
  }
}

function hasDestroyedWindow(win: BrowserWindow | undefined): boolean {
  if (!win) return false
  if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return true
  const wc = win.webContents
  return Boolean(wc && typeof wc.isDestroyed === 'function' && wc.isDestroyed())
}

/**
 * Opening only indexes the JSONL and reads the current branch, so the SDK build still waits for the
 * first interaction. A file this reader cannot vouch for falls back to the SDK's own parse.
 */
export async function openSession(path: string, win: BrowserWindow): Promise<OpenSessionPreview> {
  const target = resolve(path)
  for (const ls of live.values()) {
    if (ls.agentSession.sessionFile && resolve(ls.agentSession.sessionFile) === target) {
      if (closing.has(ls.sessionId)) throw new Error(`Session is closing: ${ls.sessionId}`)
      if (hasDestroyedWindow(ls.win)) {
        await closeSession(ls.sessionId)
        break
      }
      worktrees.assertAvailable(ls.cwd)
      return previewForLive(ls)
    }
  }

  let header: SessionHeader | null = null
  try {
    header = readSessionHeader(target)
  } catch (error) {
    if (!(error instanceof UnsupportedSessionFile)) throw error
  }

  if (!header || header.version < CURRENT_SESSION_VERSION) {
    // No header to trust, or one only the SDK can migrate: read the file through the manager.
    const manager = SessionManager.open(target)
    const sessionId = manager.getSessionId()
    const cwd = manager.getCwd() || process.cwd()
    worktrees.assertAvailable(cwd)
    if (closing.has(sessionId)) throw new Error(`Session is closing: ${sessionId}`)
    const opened = live.get(sessionId) ?? pending.get(sessionId)
    if (opened) {
      if (hasDestroyedWindow(opened.win)) {
        await closeSession(sessionId)
      } else {
        return 'agentSession' in opened ? previewForLive(opened) : previewFor(await sourceFor(opened), cwd)
      }
    }
    const session: PendingSession = {
      kind: 'memory',
      sessionId,
      cwd,
      win,
      sessionManager: manager
    }
    pending.set(sessionId, session)
    return previewFor(managerSource(manager), cwd)
  }

  const cwd = header.cwd || process.cwd()
  worktrees.assertAvailable(cwd)
  const sessionId = header.sessionId
  if (closing.has(sessionId)) throw new Error(`Session is closing: ${sessionId}`)

  const opened = live.get(sessionId) ?? pending.get(sessionId)
  if (opened) {
    if (hasDestroyedWindow(opened.win)) {
      await closeSession(sessionId)
    } else {
      if ('agentSession' in opened) return previewForLive(opened)
      // A file whose index is still building answers with its tail rather than waiting for the index.
      if ('path' in opened && !opened.index) {
        return openFilePreview(opened)
      }
      return previewFor(await sourceFor(opened), cwd)
    }
  }

  const session: SessionFileSession = {
    kind: 'file',
    sessionId,
    cwd,
    win,
    path: target,
    history: new AbortController(),
    index: null,
    indexing: null,
    tailById: null,
    tailTurns: 0
  }
  pending.set(sessionId, session)
  try {
    return await openFilePreview(session)
  } catch (error) {
    if (pending.get(sessionId) === session && !preparing.has(sessionId)) {
      session.history.abort(error)
      pending.delete(sessionId)
    }
    throw error
  }
}

async function openFilePreview(session: SessionFileSession): Promise<OpenSessionPreview> {
  const { sessionId, cwd, path, history } = session
  const request = session.openingTail ??= readSessionHistory('tail', { sessionId, cwd, path }, history.signal)
  let tail: Awaited<typeof request>
  try {
    tail = await request
  } catch (error) {
    if (session.openingTail === request) session.openingTail = undefined
    const replacement = readTarget(session)
    if (replacement && 'agentSession' in replacement) return previewForLive(replacement)
    if (replacement?.kind === 'memory') return previewFor(managerSource(replacement.sessionManager), cwd)
    throw error
  }
  const current = readTarget(session)
  if (current && 'agentSession' in current) return previewForLive(current)
  if (current?.kind === 'memory') return previewFor(managerSource(current.sessionManager), cwd)
  history.signal.throwIfAborted()
  worktrees.assertAvailable(cwd)
  if (current !== session) throw new Error('Session changed while reading')
  if (session.openingTail !== request) {
    return session.index ? previewFor(fileSource(session.index), cwd) : openFilePreview(session)
  }

  session.tailById ??= new Map(tail.rows.map((row) => [row.id, row]))
  session.tailTurns = tail.display.turns.length
  // Complete the reply with the tail before scheduling the full-file scan.
  scheduleIndex(session)
  return { sessionId, cwd, display: tail.display }
}

/**
 * Builds the branch index after the first paint and tells the renderer what the provisional window
 * could not know: where the tail sits in the branch and how heavy the turns above it are. A file the
 * reader refuses falls back to the SDK manager, which is what a session without an index needs.
 */
async function warmIndex(session: SessionFileSession): Promise<void> {
  // A session that was promoted to live has nobody left to answer, and its window is already stale.
  if (pending.get(session.sessionId) !== session || preparing.has(session.sessionId)) return
  let index
  try {
    index = await sessionIndex(session)
  } catch (error) {
    if (session.history.signal.aborted || pending.get(session.sessionId) !== session || preparing.has(session.sessionId)) return
    if (!(error instanceof UnsupportedSessionFile)) throw error
    downgradeFileSession(session)
    return
  }
  if (pending.get(session.sessionId) !== session || preparing.has(session.sessionId)) return
  session.tailById = null
  session.openingTail = undefined
  sendWindow(session, windowUpdate(fileSource(index), session.tailTurns))
}

/** Scans per file, so a file that keeps failing is not rescanned by every reopen. */
const MAX_INDEX_ATTEMPTS = 2

/** A failed scan is not a verdict on the file, so an open without an index asks for it again. */
function scheduleIndex(session: SessionFileSession): void {
  if (session.index || session.indexing || session.indexScheduled) return
  if ((session.indexAttempts ?? 0) >= MAX_INDEX_ATTEMPTS) return
  session.indexAttempts = (session.indexAttempts ?? 0) + 1
  session.indexScheduled = true
  setImmediate(() => {
    session.indexScheduled = false
    void warmIndex(session).catch((error: unknown) => {
      if (pending.get(session.sessionId) !== session || preparing.has(session.sessionId)) return
      session.openingTail = undefined
      session.tailById = null
      console.error('Failed to index session:', error)
      // The renderer is waiting on this index: without an answer it keeps promising older turns.
      sendWindow(session, { error: errorMessage(error) })
    })
  })
}

/**
 * A file the byte index cannot vouch for is read through the SDK's own parse from here on. Returns
 * the manager that replaced the file session, or null when the session already moved on.
 */
function downgradeFileSession(session: SessionFileSession): SessionManager | null {
  if (pending.get(session.sessionId) !== session) return null
  const manager = SessionManager.open(session.path)
  if (manager.getSessionId() !== session.sessionId || resolve(manager.getCwd()) !== resolve(session.cwd)) {
    throw new Error('Session file changed while reading')
  }
  const replacement: PendingSession = {
    kind: 'memory',
    sessionId: session.sessionId,
    cwd: session.cwd,
    win: session.win,
    sessionManager: manager,
    // A retried read must not lose the model the user just picked for this session.
    ...(session.modelProvider === undefined ? {} : { modelProvider: session.modelProvider }),
    ...(session.modelId === undefined ? {} : { modelId: session.modelId }),
    ...(session.thinkingLevel === undefined ? {} : { thinkingLevel: session.thinkingLevel })
  }
  pending.set(session.sessionId, replacement)
  readSuccessors.set(session, replacement)
  session.history.abort(new Error('Session uses the SDK reader'))
  // Whatever the renderer holds was described by the index that just disagreed with the file, so it
  // gets the SDK's own window for the same tail instead of waiting for the next read to correct it.
  sendWindow(session, windowUpdate(managerSource(replacement.sessionManager), session.tailTurns))
  return replacement.sessionManager
}

async function updateSessionControls(
  sessionId: string,
  token: symbol,
  apply: (session: SessionState) => Promise<SessionControls>
): Promise<SessionControls> {
  assertSessionControlAvailable(sessionId, token)
  const initialPrep = preparing.get(sessionId)
  if (initialPrep) await initialPrep.promise
  assertSessionControlAvailable(sessionId, token)
  const opened = sessionState(sessionId)
  // Resolve the readable source (waiting out activation or index fallback) before mutating so
  // control choices never fail on handoff or write onto a superseded pending file session.
  for (;;) {
    const preparation = preparing.get(sessionId)
    if (preparation) await preparation.promise
    assertSessionControlAvailable(sessionId, token)
    const target = readTarget(opened)
    if (!target) throw new Error('Session changed while reading')
    await readCurrent(target, controlsFor, () => assertSessionControlAvailable(sessionId, token))
    if (preparing.has(sessionId)) continue
    assertSessionControlAvailable(sessionId, token)
    const current = readTarget(opened)
    if (!current) throw new Error('Session changed while reading')
    if (current !== target) continue
    return apply(current)
  }
}

function readTarget(opened: SessionState): SessionState | undefined {
  const { sessionId } = opened
  if (closing.has(sessionId)) return undefined
  let target = opened
  while ('kind' in target) {
    const successor = readSuccessors.get(target)
    if (!successor) break
    target = successor
  }
  return (live.get(sessionId) ?? pending.get(sessionId)) === target ? target : undefined
}

/** Replay a read across a source handoff. Mutations keep their own commit and fallback rules. */
async function readCurrent<T>(
  opened: SessionState,
  read: (session: SessionState) => T | Promise<T>,
  assertAccess?: () => void
): Promise<T> {
  let session = readTarget(opened)
  if (!session) throw new Error('Session changed while reading')
  for (;;) {
    assertAccess?.()
    let result: T
    try {
      result = await read(session)
    } catch (error) {
      assertAccess?.()
      // A second reader can already have performed the fallback while this one waited.
      let current = readTarget(session)
      if (current === session && 'kind' in session && session.kind === 'file' && error instanceof UnsupportedSessionFile) {
        downgradeFileSession(session)
        current = readTarget(session)
      }
      if (!current || current === session) throw error
      session = current
      continue
    }
    assertAccess?.()
    const current = readTarget(session)
    if (!current) throw new Error('Session changed while reading')
    if (current === session) return result
    session = current
  }
}

/** The same handoff rules for readers that work off a `SessionSource`. */
export async function withSource<T>(sessionId: string, read: (source: SessionSource) => T | Promise<T>, assertAccess?: () => void): Promise<T> {
  assertAccess?.()
  return readCurrent(sessionState(sessionId), async (session) => {
    const source = await sourceFor(session)
    assertAccess?.()
    if (readTarget(session) !== session) throw new Error('Session changed while reading')
    return read(source)
  }, assertAccess)
}

function sendWindow(session: SessionFileSession, message: Omit<SessionWindowMessage, 'sessionId'>): void {
  if (!session.win.isDestroyed() && !session.win.webContents.isDestroyed()) {
    session.win.webContents.send('session:window', { sessionId: session.sessionId, ...message })
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function getLive(sessionId: string): LiveSession | undefined {
  return live.get(sessionId)
}

export function openSessions(): SessionState[] {
  return [...pending.values(), ...live.values()]
}

export function sessionCwd(sessionId: string): string {
  return sessionState(sessionId).cwd
}

const refreshingPlugins = new Map<string, Promise<void>>()
const queuedPluginRefresh = new Map<string, boolean>()

const resourceReloads = new Map<string, Promise<void>>()
const overlayRestorations = new Map<string, Promise<void>>()
const pendingToolRefresh = new Set<string>()

export async function getSessionCapabilities(sessionId: string): Promise<SessionCapabilities> {
  const session = await prepareSession(sessionId)
  const preferences = runtimeSessionCapabilities(sessionId)
  return {
    tools: groupPluginTools(sessionTools(session.agentSession, preferences.tools, {
      defaults: await defaultToolNames(session.agentSession),
      captureDefaults: !Object.hasOwn(preferences.tools, 'tool_search'),
      plugins: featureToolProviders()
    })),
    mcp: (await configuredServers()).map((server) => {
      const descriptionKey = featuredRecipe(server.config)?.descriptionKey
      return capability(server.name, server.name, server.config.enabled === true, preferences.mcp,
        descriptionKey ? t(descriptionKey) : server.config.description)
    }),
    skills: session.skillChoices(preferences.skills),
    busy: !canReloadResources(session) || refreshingPlugins.has(sessionId)
  }
}

export async function setSessionCapability(sessionId: string, group: CapabilityGroup, id: string | null, enabled: boolean | null, token?: symbol): Promise<SessionCapabilities> {
  if (token === undefined) return withSessionControl(sessionId, token => setSessionCapability(sessionId, group, id, enabled, token))
  assertSessionControlAvailable(sessionId, token)
  if (managedOverlays.has(sessionId)) throw new Error('Take over the Bot task before changing session capabilities')
  if (!['tools', 'mcp', 'skills'].includes(group) || (id !== null && typeof id !== 'string') || (enabled !== null && typeof enabled !== 'boolean'))
    throw new Error('Invalid session capability')
  const state = await getSessionCapabilities(sessionId)
  const session = live.get(sessionId)!
  assertSessionControlAvailable(sessionId, token)
  if (state.busy || !canReloadResources(session) || refreshingPlugins.has(sessionId) || resourceReloads.has(sessionId)) throw new Error('Session is busy')
  const item = id === null ? undefined : state[group].find((candidate) => candidate.id === id)
  if (id !== null && !item) throw new Error('Unknown session capability')
  // A plugin row stands for its tools; preferences stay per tool, as subagents and Pi apply them.
  const ids = (items: SessionCapability[]) => items.flatMap((candidate) => candidate.tools ?? [candidate.id])
  // Write synchronously before publishing the reload gate; concurrent prompts cannot enter in between.
  if (!item) saveSessionCapabilityGroup(sessionId, group, ids(state[group]), enabled)
  else saveSessionCapability(sessionId, group, ids([item]), enabled)
  let release!: () => void
  resourceReloads.set(sessionId, new Promise<void>((resolve) => { release = resolve }))
  try {
    await refreshLivePlugins(session, true)
  } finally {
    resourceReloads.delete(sessionId)
    release()
  }
  return getSessionCapabilities(sessionId)
}

export function pendingToolSessions(): string[] { return [...pendingToolRefresh] }
function canReloadResources(session: LiveSession): boolean {
  return session.agentSession.isIdle && !session.agentSession.isBashRunning && !isSessionRunActive(session.agentSession)
}

export async function refreshToolSessions(): Promise<void> {
  await Promise.all([...preparing.values()].map((item) => item.promise.catch(() => undefined)))
  const sessions = [...live.values()]
  for (const session of sessions) pendingToolRefresh.add(session.sessionId)
  emitToolSettingsChanged()
  await Promise.all(sessions.map((session) => {
    const refresh = refreshLivePlugins(session, true)
    if (canReloadResources(session)) return refresh
    reportBackgroundReload(session, refresh)
    return Promise.resolve()
  }))
}

/** Keep input gated until the live runtime has been rebuilt with ordinary session resources. */
export async function restoreManagedOverlay(sessionId: string): Promise<void> {
  const existing = overlayRestorations.get(sessionId)
  if (existing) return existing
  const overlay = managedOverlays.get(sessionId)
  if (!overlay) return
  const restoring = Promise.resolve().then(async () => {
    const session = live.get(sessionId) ?? await preparing.get(sessionId)?.promise.catch(() => undefined)
    // Existing refreshes may have resolved the old allowlist; let them finish before detaching it.
    while (refreshingPlugins.has(sessionId)) await refreshingPlugins.get(sessionId)
    managedOverlays.delete(sessionId)
    if (session && live.get(sessionId) === session) {
      try { await refreshLivePlugins(session, true) } catch (error) {
        managedOverlays.set(sessionId, overlay)
        throw error
      }
    }
  }).finally(() => overlayRestorations.delete(sessionId))
  overlayRestorations.set(sessionId, restoring)
  await restoring
}

async function refreshLivePlugins(session: LiveSession, force = false): Promise<void> {
  if (refreshingPlugins.has(session.sessionId)) {
    queuedPluginRefresh.set(session.sessionId, force || queuedPluginRefresh.get(session.sessionId) === true)
    return
  }
  let finishRefresh!: () => void
  refreshingPlugins.set(session.sessionId, new Promise<void>((resolve) => { finishRefresh = resolve }))
  let releaseReload: (() => void) | undefined
  try {
    let delay = 300
    while (live.get(session.sessionId) === session) {
      if (!canReloadResources(session)) {
        await new Promise((resolve) => setTimeout(resolve, delay))
        delay = Math.min(delay * 2, 2000)
        continue
      }
      const next = runtimeFeatureIds(session.sessionId)
      if (live.get(session.sessionId) !== session || closing.has(session.sessionId)) return
      const current = session.featureIds
      if (!force && current.length === next.length && current.every((id, i) => id === next[i])) return
      // Filesystem awaits above may let a prompt start. Once published, the reload promise gates
      // prepareSession so a new prompt cannot enter an extension runtime being replaced.
      if (!canReloadResources(session)) continue
      resetSystemUI(session.sessionId)
      cancelExtensionUI(session.sessionId, 'extension')
      const previous = session.featureIds
      session.featureIds = next
      if (!resourceReloads.has(session.sessionId)) {
        resourceReloads.set(session.sessionId, new Promise<void>((resolve) => { releaseReload = resolve }))
      }
      try {
        await reloadSessionResources(session)
      } catch (error) {
        session.featureIds = previous
        throw error
      }
      if (canSendToWindow(session.win)) session.win.webContents.send('plugins:changed')
      return
    }
  } finally {
    refreshingPlugins.delete(session.sessionId)
    try {
      if (queuedPluginRefresh.has(session.sessionId) && live.get(session.sessionId) === session) {
        const forceNext = queuedPluginRefresh.get(session.sessionId) === true
        queuedPluginRefresh.delete(session.sessionId)
        await refreshLivePlugins(session, forceNext)
      } else {
        queuedPluginRefresh.delete(session.sessionId)
        if (!resourceFailures.has(session.sessionId)) pendingToolRefresh.delete(session.sessionId)
        emitToolSettingsChanged()
      }
    } finally {
      if (releaseReload) {
        resourceReloads.delete(session.sessionId)
        releaseReload()
      }
      finishRefresh()
    }
  }
}

export async function refreshPluginSessions(force = false, cwd?: string): Promise<void> {
  const building = [...preparing.values()]
    .filter((item) => !cwd || resolve(item.cwd) === resolve(cwd))
    .map((item) => item.promise.catch(() => undefined))
  await Promise.all(building)
  await Promise.all([...live.values()].filter((session) => !cwd || resolve(session.cwd) === resolve(cwd)).map(async (session) => {
    if (canReloadResources(session)) {
      await refreshLivePlugins(session, force)
    } else {
      reportBackgroundReload(session, refreshLivePlugins(session, force))
    }
  }))
}

/** Feature factories reread their own preferences on the SDK's shared idle-resource reload path. */
export function refreshConversationFeatures(): Promise<void> {
  return refreshPluginSessions(true)
}

/** Live sessions whose turn, bash command or input is still in flight; quitting would abort them. */
export function runningSessionCount(): number {
  return [...live.values()].filter((session) => !canReloadResources(session)).length
}

export function hasBusyPluginSessions(): boolean {
  return [...live.values()].some((session) =>
    !canReloadResources(session) || refreshingPlugins.has(session.sessionId))
}

/** A file session's source needs its index, which is why this waits on the deferred build. */
async function sourceFor(session: SessionState): Promise<SessionSource> {
  if ('agentSession' in session) return managerSource(session.agentSession.sessionManager)
  if (session.kind === 'memory') return managerSource(session.sessionManager)
  return fileSource(await sessionIndex(session), session.history.signal)
}

/** Read-only entries of a live or pending session; the pending phase never builds the SDK. */
export async function sessionSourceFor(sessionId: string): Promise<SessionSource> {
  return readCurrent(sessionState(sessionId), sourceFor)
}

/** One `pig-image` entry, read through the same degradation path as every other session read. */
export async function sessionEntryLookup(sessionId: string, entryId: string): Promise<SessionEntry | undefined> {
  const opened = live.get(sessionId) ?? pending.get(sessionId)
  // A closed session's image is absent, even if the same session file has since reopened.
  if (!opened || closing.has(sessionId)) return undefined
  try {
    return await readCurrent(opened, async (session) => {
      if ('agentSession' in session) return session.agentSession.sessionManager.getEntry(entryId)
      if (session.kind === 'memory') return session.sessionManager.getEntry(entryId)
      // The first painted rows already carry their byte locations, so images bypass the full index.
      const row = session.tailById?.get(entryId) ?? (await sessionIndex(session)).byId.get(entryId)
      if (!row) return undefined
      return readSessionHistory('entry', { path: session.path, row }, session.history.signal)
    })
  } catch (error) {
    if (!readTarget(opened)) return undefined
    throw error
  }
}

export async function viewSessionBranch(sessionId: string, tipId: string, options?: SessionBranchOptions) {
  validateSessionBranchOptions(options)
  assertSessionBranchAvailable(sessionId)
  // Reserve before preparation, including pending-to-live builds and resource reloads.
  const stop = new AbortController()
  navigatingBranches.set(sessionId, stop)
  try {
    const existing = live.get(sessionId)?.agentSession
    if (existing && (!existing.isIdle || existing.isStreaming || existing.isBashRunning ||
        existing.isCompacting || isSessionRunActive(existing))) throw new Error('Session is busy')
    const ls = await prepareSession(sessionId)
    if (isSessionRunActive(ls.agentSession)) throw new Error('Session is busy')
    const releaseInput = beginSessionInput(ls.agentSession)
    try {
      return await switchSessionBranch(ls.agentSession, tipId, options, stop.signal)
    } finally {
      releaseInput()
    }
  } finally {
    navigatingBranches.delete(sessionId)
  }
}

export async function forkSessionFromMessage(
  sessionId: string,
  entryId: string,
  position: ForkPosition,
  win: BrowserWindow
): Promise<ForkedSessionRef | null> {
  assertSessionControlAvailable(sessionId)
  const source = await prepareSession(sessionId)
  assertSessionControlAvailable(sessionId)
  const agentSession = source.agentSession
  if (!agentSession.isIdle || agentSession.isBashRunning) throw new Error('Session is busy')
  if (agentSession.extensionRunner.hasHandlers('session_before_fork')) {
    const result = await agentSession.extensionRunner.emit({
      type: 'session_before_fork',
      entryId,
      position
    })
    if (result?.cancel === true) return null
  }

  const targetCwd = source.cwd
  const targetSessionDir = agentSession.sessionManager.getSessionDir()
  const forked = forkSessionManager(
    agentSession.sessionManager,
    entryId,
    targetCwd,
    targetSessionDir,
    position
  )
  const forkId = forked.sessionManager.getSessionId()
  try {
    // Do not expose the fork until its queued permission inheritance has finished.
    await copySessionCapabilities(sessionId, forkId)
    const preview = previewFor(managerSource(forked.sessionManager), targetCwd)
    const held = holdPendingSession(forked.sessionManager, targetCwd, win, false)
    return {
      ...preview,
      sessionId: held.sessionId,
      ...(forked.restoredPrompt ? { restoredPrompt: forked.restoredPrompt } : {})
    }
  } catch (error) {
    const path = forked.sessionManager.getSessionFile()
    const cleanup = await Promise.allSettled([
      removeSessionCapabilities(forkId),
      ...(path ? [rm(path, { force: true })] : [])
    ])
    const failures = cleanup.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length) throw new AggregateError([error, ...failures], 'Fork failed and could not be fully cleaned up')
    throw error
  }
}

async function disposeLiveSession(session: LiveSession): Promise<void> {
  // Children report into this session, so they stop before it does.
  const shutdownErrors: unknown[] = []
  try {
    await closeSubagents(session.sessionId)
  } catch (error) {
    // A failed index write must be reported, but must not strand the already-unregistered parent.
    shutdownErrors.push(error)
  }
  try {
    // Owned by the session, not the plugin: a disabled pig-process plugin must not leak them.
    await closeSessionProcesses(session.sessionId)
  } catch (error) {
    shutdownErrors.push(error)
  }
  // Hosts and approvals allowed "for this session" end with it.
  forgetSessionHosts(session.sessionId)
  forgetSessionGrants(session.sessionId)
  try {
    closeSessionBrowserControl(session.sessionId)
  } catch (error) {
    shutdownErrors.push(error)
  }
  cancelExtensionUI(session.sessionId)
  detachSystemUI(session.sessionId)
  session.unsubscribe()
  await resourceReloads.get(session.sessionId)?.catch(() => {})
  pendingToolRefresh.delete(session.sessionId)
  resourceFailures.delete(session.sessionId)
  // Abort and extension shutdown can fail independently; neither may prevent dispose.
  try {
    await session.agentSession.abort()
  } catch (error) {
    shutdownErrors.push(error)
  }
  try {
    await session.agentSession.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' })
  } catch (error) {
    shutdownErrors.push(error)
  }
  try {
    session.agentSession.dispose()
  } catch (error) {
    shutdownErrors.push(error)
  } finally {
    synchronizeModelCatalog()
  }
  if (shutdownErrors.length === 1) throw shutdownErrors[0]
  if (shutdownErrors.length > 1) throw new AggregateError(shutdownErrors, 'Session shutdown failed')
}

sessionStopCoordinator.setRuntimeDeps({
  getAgent: (sessionId) => live.get(sessionId)?.agentSession,
  prepareAgent: async (sessionId) => (await prepareSession(sessionId)).agentSession,
  abortSubagents: async (sessionId) => {
    const mod = await import('../features/subagents/service')
    await mod.manager?.abortAllAndWait(sessionId)
  }
})

export function closeSession(sessionId: string, origin: SessionStopOrigin = 'session_closed'): Promise<void> {
  const existing = closing.get(sessionId)
  if (existing) return existing.promise
  drafts.delete(sessionId)
  const preparation = preparing.get(sessionId)
  const session = live.get(sessionId) ?? pending.get(sessionId) ?? preparation
  if (!session) return Promise.resolve()
  const file = pending.get(sessionId)
  if (file?.kind === 'file') file.history.abort(new Error(`Session is closing: ${sessionId}`))
  pending.delete(sessionId)

  // Share teardown as well as startup so directory deletion cannot overtake another close.
  const promise = (async () => {
    if (preparation) {
      try {
        await preparation.promise
      } catch {
      }
    }
    const created = live.get(sessionId)
    if (!created) {
      // A pending historical session may still have registered its parent directory with SubagentManager.
      await closeSubagents(sessionId).catch(() => {})
      return
    }
    await stopSessionExecution(sessionId, origin).catch(() => {})
    live.delete(sessionId)
    await disposeLiveSession(created)
  })().finally(() => closing.delete(sessionId))
  closing.set(sessionId, { cwd: session.cwd, promise })
  return promise
}

export async function closeSessionsForCwd(cwd: string, origin: SessionStopOrigin = 'session_closed'): Promise<void> {
  const target = resolve(cwd)
  const sessionIds = new Set<string>()
  for (const [id, session] of [...pending, ...live, ...preparing, ...closing]) {
    if (resolve(session.cwd) === target) sessionIds.add(id)
  }
  await Promise.all([...sessionIds].map((sessionId) =>
    drafts.has(sessionId) ? discardDraftSession(sessionId) : closeSession(sessionId, origin)
  ))
}

/** Releases sessions bound to a closed or crashed window so reopened windows never hit stale ownership. */
export async function closeSessionsForWindow(win: BrowserWindow, origin: SessionStopOrigin = 'session_closed'): Promise<void> {
  const sessionIds = new Set<string>()
  for (const [id, session] of [...pending, ...live]) {
    if (session.win === win) sessionIds.add(id)
  }
  await Promise.all([...sessionIds].map((sessionId) =>
    drafts.has(sessionId) ? discardDraftSession(sessionId) : closeSession(sessionId, origin)
  ))
}

export function hasBusySessionsForCwd(cwd: string): boolean {
  const target = resolve(cwd)
  for (const [id, session] of live) {
    if (resolve(session.cwd) !== target) continue
    if (
      isSessionRunActive(session.agentSession) ||
      isNavigatingSessionBranch(id) ||
      session.agentSession.isStreaming ||
      session.agentSession.isCompacting ||
      session.agentSession.isBashRunning
    ) {
      return true
    }
  }
  return false
}

export async function disposeAll(): Promise<void> {
  const sessionIds = new Set([...pending.keys(), ...live.keys(), ...preparing.keys(), ...closing.keys()])
  try {
    await Promise.all([...sessionIds].map((sessionId) =>
      drafts.has(sessionId) ? discardDraftSession(sessionId) : closeSession(sessionId, 'app_shutdown')
    ))
  } finally {
    await disposeSessionHistory()
  }
}

export function sessionState(sessionId: string): SessionState {
  const session = live.get(sessionId) ?? pending.get(sessionId)
  if (!session) throw new Error(`Session not found: ${sessionId}`)
  return session
}

export async function getSessionControls(sessionId: string): Promise<SessionControls> {
  return readCurrent(sessionState(sessionId), controlsFor)
}

export async function getSessionTokenStats(sessionId: string): Promise<SessionTokenStats> {
  return readCurrent(sessionState(sessionId), tokenStatsFor)
}

export async function setSessionModel(sessionId: string, provider: string, id: string, token?: symbol): Promise<SessionControls> {
  if (token === undefined) return withSessionControl(sessionId, token => setSessionModel(sessionId, provider, id, token))
  return updateSessionControls(sessionId, token, (session) => applyModel(session, provider, id))
}

export async function setSessionThinking(sessionId: string, level: ThinkingLevel, token?: symbol): Promise<SessionControls> {
  if (token === undefined) return withSessionControl(sessionId, token => setSessionThinking(sessionId, level, token))
  return updateSessionControls(sessionId, token, (session) => applyThinking(session, level))
}

export async function setSessionModelThinkingPreference(sessionId: string, remember: boolean, token?: symbol): Promise<SessionControls> {
  if (token === undefined) return withSessionControl(sessionId, token => setSessionModelThinkingPreference(sessionId, remember, token))
  return updateSessionControls(sessionId, token, (session) => applyModelThinkingPreference(session, remember))
}

export async function updateFollowUpMessage(sessionId: string, index: number, action: FollowUpAction, mode?: PromptStreamingBehavior) {
  const session = await prepareSession(sessionId)
  return updateFollowUp(session.agentSession, index, action, mode)
}

export async function listSessionCommands(sessionId: string) {
  return commandsFor((await prepareSession(sessionId)).agentSession)
}

export async function exportSession(sessionId: string, outputPath: string, themeName: 'light' | 'dark'): Promise<string> {
  return exportAgentSession((await prepareSession(sessionId)).agentSession, outputPath, themeName)
}

export async function getSessionTrees(
  sessionId: string,
  views?: SessionTreeView[]
): Promise<Partial<Record<SessionTreeView, SessionTreeRow[]>>> {
  const picked = views?.filter((view) => SESSION_TREE_VIEWS.includes(view))
  const wanted = picked?.length ? picked : [...SESSION_TREE_VIEWS]
  return readCurrent(sessionState(sessionId), async (session) => {
    // Reopening the dialog must not read the file again: the index is immutable while it is pending.
    if (!('agentSession' in session) && session.kind === 'file') {
      const cached = session.treeRows
      if (cached && wanted.every((view) => cached[view])) {
        return Object.fromEntries(wanted.map((view) => [view, cached[view]]))
      }
      // Concurrent callers share one build when it already covers what they ask for.
      const resident = session.treeRowsRequest
      if (resident && wanted.every((view) => resident.views.includes(view))) {
        const shared = await resident.promise
        return Object.fromEntries(wanted.map((view) => [view, shared[view]]))
      }
      // The slot holds the in-flight build so the closure below can tell it apart from a newer
      // one: naming the promise directly would read the binding while it is being assigned.
      const slot: { views: SessionTreeView[]; promise?: Promise<Partial<Record<SessionTreeView, SessionTreeRow[]>>> } = {
        views: wanted
      }
      slot.promise = (async () => {
        const index = await sessionIndex(session)
        const built = await readSessionHistory(
          'treeViews',
          {
            path: index.path,
            rows: index.entries,
            leafId: index.leafId,
            branchIds: index.branch.map((row) => row.id),
            views: wanted
          },
          session.history.signal
        )
        // A write that landed mid-build cleared the request slot: rows read before it are stale.
        if (session.treeRowsRequest === slot) session.treeRows = { ...session.treeRows, ...built }
        return built
      })()
      session.treeRowsRequest = slot as NonNullable<typeof session.treeRowsRequest>
      try {
        return await slot.promise
      } finally {
        if (session.treeRowsRequest === slot) session.treeRowsRequest = null
      }
    }
    return buildSessionTreeViews(await sourceFor(session), wanted)
  })
}
