/**
 * A read-only view of one session's entries.
 *
 * Live and draft sessions read the SDK manager they already hold. An opened JSONL session reads its
 * file through the byte-level index instead, which is why opening one no longer parses it whole.
 */
import type { SessionEntry, SessionManager } from '@earendil-works/pi-coding-agent'
import {
  readAllEntries,
  readBranchEntries,
  readEntryById,
  readRows,
  readTailWindow,
  readTreeEntries,
  readTurnEntries,
  turnRowsOf,
  turnSummaries,
  turnWindowRows,
  SUMMARY_BYTES_CAP,
  type SessionFileEntry,
  type SessionFileIndex
} from './session-jsonl'
import { readSessionHistory } from './session-history'
import type { SessionFileSession } from './session-state'
import {
  displayTurnsFromEntries,
  turnMessagesByIdFromEntries,
  turnMessagesFromEntries
} from './session-display-model'
import { PASTED_TEXT_CUSTOM_TYPE } from '../../shared/pasted-text'
import type { DisplayTurn, DisplayTurnsResult, SessionWindowUpdate, TurnSummary } from '../../shared/api'

/** Turns a freshly opened session starts with: the tail is what a reader looks at first. */
export const WINDOW_TURNS = 60

const OPENING_TURNS = 20
const INITIAL_TAIL_BYTES = 1024 * 1024
const indexSummaries = new WeakMap<SessionFileIndex, TurnSummary[]>()

/**
 * Reading a tail needs no index, so this is all opening pays: the last turns are scanned and parsed
 * while the counts stay provisional. `indexPending` says a follow-up window will correct them, and
 * is only set when turns really do remain above: a tail that reaches the file start is already final.
 */
export function openTail(
  sessionId: string,
  path: string
): { rows: SessionFileEntry[]; display: DisplayTurnsResult } {
  const tail = readTailWindow(path, { bytes: INITIAL_TAIL_BYTES, minTurns: OPENING_TURNS })
  const turns = displayTurnsFromEntries(sessionId, tail.entries)
  // Keep row offsets for pre-index image lookups without cloning the raw message or tool payloads.
  const parsed = new Set(tail.entries.map((entry) => entry.id))
  return {
    rows: tail.rows.filter((row) => parsed.has(row.id)),
    display: {
      leafId: tail.leafId,
      turns,
      startIndex: 0,
      totalTurns: turns.length,
      indexPending: tail.hasMoreAbove
    }
  }
}

/**
 * The one promise per session that produces the branch index. Opening does not await it; every read
 * that needs the whole branch awaits this instead, which is usually already resolved by then.
 */
export function sessionIndex(session: SessionFileSession): Promise<SessionFileIndex> {
  if (session.index) return Promise.resolve(session.index)
  if (!session.indexing) {
    const building = readSessionHistory('index', { path: session.path }, session.history.signal)
      .then(({ index, summary }) => {
        session.history.signal.throwIfAborted()
        // A label or rename can land while the worker scans. Keep waiting for the current index.
        if (session.indexing !== building) return sessionIndex(session)
        if (index.sessionId !== session.sessionId || (index.cwd || process.cwd()) !== session.cwd) {
          throw new Error('Session file changed while reading')
        }
        indexSummaries.set(index, summary)
        session.index = index
        return index
      })
      // A failed scan is not a permanent verdict: keep the failure visible but let a later read retry.
      .catch((error: unknown) => {
        if (session.indexing !== building && !session.history.signal.aborted) return sessionIndex(session)
        session.indexing = null
        throw error
      })
    session.indexing = building
  }
  return session.indexing
}

export interface SessionSource {
  sessionId: string
  /** Byte ranges for file-change aggregation in the history worker. */
  fileChangeRows?: { path: string; branch: SessionFileEntry[]; turnStarts: number[] }
  historySignal?: AbortSignal
  leafId(): string | null
  /** The entries of the current branch, oldest first. */
  branch(): SessionEntry[]
  /**
   * The ids of the same branch, oldest first. Callers that only need to know which entries are on
   * the current path (the session tree) must not pay for parsing the branch to find out.
   */
  branchIds(): string[]
  /** Every entry in the file, including abandoned branches. */
  entries(): SessionEntry[]
  /** The same rows reduced to what the tree shows: tool outputs and compaction summaries stay on disk. */
  treeEntries(): SessionEntry[]
  entryById(id: string): SessionEntry | undefined
  /** Turns in the branch, without projecting them. */
  turnCount(): number
  /** Projected turns `[from, from + count)` of the branch. */
  turnWindow(from: number, count: number): DisplayTurn[]
  turnWindowAsync?(from: number, count: number): Promise<DisplayTurn[]>
  /** One weight per turn, when the source can produce them without reading the conversation. */
  turnSummaries(): TurnSummary[] | undefined
  /** One turn's messages, read without projecting the rest of the branch. */
  turnMessages(turnId: string): unknown[]
  turnMessagesAsync?(turnId: string): Promise<unknown[]>
}

/**
 * The tail of a branch plus, when the source can afford it, the weights of every turn. A window is
 * complete on its own: it starts at a user message, which is what opens a turn.
 */
export function displayWindow(source: SessionSource): DisplayTurnsResult {
  const totalTurns = source.turnCount()
  const startIndex = Math.max(0, totalTurns - WINDOW_TURNS)
  const summary = source.turnSummaries()
  return {
    leafId: source.leafId(),
    turns: source.turnWindow(startIndex, totalTurns - startIndex),
    startIndex,
    totalTurns,
    ...(summary ? { summary } : {})
  }
}

export async function displayWindowAsync(source: SessionSource): Promise<DisplayTurnsResult> {
  const totalTurns = source.turnCount()
  const startIndex = Math.max(0, totalTurns - WINDOW_TURNS)
  const size = totalTurns - startIndex
  const [turns, summary] = await Promise.all([
    source.turnWindowAsync ? source.turnWindowAsync(startIndex, size) : source.turnWindow(startIndex, size),
    Promise.resolve(source.turnSummaries())
  ])
  return {
    leafId: source.leafId(),
    turns,
    startIndex,
    totalTurns,
    ...(summary ? { summary } : {})
  }
}

export function turnWindow(source: SessionSource, start: number, count: number): DisplayTurnsResult {
  const totalTurns = source.turnCount()
  const from = Math.min(Math.max(0, start), totalTurns)
  const size = Math.min(Math.max(0, count), totalTurns - from)
  return {
    leafId: source.leafId(),
    turns: source.turnWindow(from, size),
    startIndex: from,
    totalTurns
  }
}

export async function turnWindowAsync(source: SessionSource, start: number, count: number): Promise<DisplayTurnsResult> {
  const totalTurns = source.turnCount()
  const from = Math.min(Math.max(0, start), totalTurns)
  const size = Math.min(Math.max(0, count), totalTurns - from)
  const turns = source.turnWindowAsync ? await source.turnWindowAsync(from, size) : source.turnWindow(from, size)
  return {
    leafId: source.leafId(),
    turns,
    startIndex: from,
    totalTurns
  }
}

/**
 * What the branch index adds to the window opening already handed out: how many turns sit above the
 * ones the renderer holds, and how heavy they are. The offset comes from the held window itself, so
 * a tail that already covered the whole file keeps its first turn aligned.
 */
export function windowUpdate(
  source: SessionSource,
  heldTurns: number
): Omit<SessionWindowUpdate, 'sessionId'> {
  const totalTurns = source.turnCount()
  const summary = source.turnSummaries()
  return {
    leafId: source.leafId(),
    startIndex: Math.max(0, Math.min(totalTurns, totalTurns - heldTurns)),
    totalTurns,
    ...(summary ? { summary } : {})
  }
}

const entryByteLengthCache = new WeakMap<object, number>()

function cachedEntryBytes(entry: unknown): number {
  if (entry === undefined || entry === null) return 0
  if (typeof entry === 'object') {
    const cached = entryByteLengthCache.get(entry)
    if (cached !== undefined) return cached
    const bytes = Math.min(Buffer.byteLength(JSON.stringify(entry)), SUMMARY_BYTES_CAP)
    entryByteLengthCache.set(entry, bytes)
    return bytes
  }
  return Math.min(Buffer.byteLength(JSON.stringify(entry)), SUMMARY_BYTES_CAP)
}

/**
 * The minimap weight of a projected turn, measured the way the byte reader measures the same turn:
 * the length of the line the SDK writes for the turn's opening entry. A turn with images is full
 * whatever the images weigh, so both sources agree without either of them reading image bytes.
 */
function summaryOfTurn(turn: DisplayTurn, entry: unknown): TurnSummary {
  const hasImages = (turn.user?.images.length ?? 0) > 0
  const bytes = hasImages ? SUMMARY_BYTES_CAP : cachedEntryBytes(entry)
  return {
    id: turn.id,
    bytes,
    hasImages
  }
}

interface ManagerSourceCache {
  leafId: string | null
  branch: SessionEntry[]
  source: SessionSource
  /** Projected turns before the final turn, reusable whenever the active branch only appends. */
  prefixTurns: DisplayTurn[] | null
  prefixBranchLen: number
}

const managerSources = new WeakMap<SessionManager, ManagerSourceCache>()

function isPastedTextEntry(entry: SessionEntry | undefined): boolean {
  return Boolean(entry && entry.type === 'custom' && entry.customType === PASTED_TEXT_CUSTOM_TYPE)
}

function stableTurnPrefix(branch: SessionEntry[], projected: DisplayTurn[]): { turns: DisplayTurn[]; branchLen: number } | null {
  if (projected.length < 2) return null
  const lastTurnId = projected[projected.length - 1]!.id
  let cut = -1
  for (let i = branch.length - 1; i >= 0; i--) {
    if (branch[i]!.id === lastTurnId) {
      cut = i
      break
    }
  }
  if (cut <= 0) return null
  if (isPastedTextEntry(branch[cut - 1])) cut -= 1
  if (cut <= 0) return null
  return { turns: projected.slice(0, -1), branchLen: cut }
}

function sharesBranchPrefix(previous: SessionEntry[], next: SessionEntry[], length: number): boolean {
  if (length <= 0 || next.length < length || previous.length < length) return false
  for (let i = 0; i < length; i++) {
    if (previous[i] !== next[i]) return false
  }
  return true
}

function buildManagerSource(
  sessionManager: SessionManager,
  leafId: string | null,
  branch: SessionEntry[],
  previous?: ManagerSourceCache
): ManagerSourceCache {
  const cache: ManagerSourceCache = {
    leafId,
    branch,
    source: null as unknown as SessionSource,
    prefixTurns: null,
    prefixBranchLen: 0
  }
  let projection: DisplayTurn[] | null = null
  const turns = () => {
    if (!projection) {
      if (
        previous?.prefixTurns &&
        previous.prefixBranchLen > 0 &&
        sharesBranchPrefix(previous.branch, branch, previous.prefixBranchLen)
      ) {
        const tail = displayTurnsFromEntries(sessionManager.getSessionId(), branch.slice(previous.prefixBranchLen))
        projection = [...previous.prefixTurns, ...tail]
      } else {
        projection = displayTurnsFromEntries(sessionManager.getSessionId(), branch)
      }
      const stable = stableTurnPrefix(branch, projection)
      if (stable) {
        cache.prefixTurns = stable.turns
        cache.prefixBranchLen = stable.branchLen
      }
    }
    return projection
  }
  let entriesById: Map<string, unknown> | null = null
  let summaryCache: TurnSummary[] | null = null
  const summaries = (): TurnSummary[] => {
    entriesById ??= new Map(branch.map((entry) => [entry.id, entry as unknown]))
    summaryCache ??= turns().map((turn) => summaryOfTurn(turn, entriesById!.get(turn.id)))
    return summaryCache
  }
  let messagesByTurnId: Map<string, unknown[]> | null = null
  cache.source = {
    sessionId: sessionManager.getSessionId(),
    leafId: () => leafId,
    branch: () => branch,
    branchIds: () => branch.map((entry) => entry.id),
    entries: () => sessionManager.getEntries(),
    treeEntries: () => sessionManager.getEntries(),
    entryById: (id) => sessionManager.getEntry(id),
    turnCount: () => turns().length,
    turnWindow: (from, count) => turns().slice(from, from + count),
    turnSummaries: summaries,
    turnMessages: (turnId) => {
      messagesByTurnId ??= turnMessagesByIdFromEntries(branch)
      const messages = messagesByTurnId.get(turnId)
      if (!messages) throw new Error(`Turn not found: ${turnId}`)
      return messages
    }
  }
  return cache
}

export function managerSource(sessionManager: SessionManager): SessionSource {
  const leafId = sessionManager.getLeafId()
  const cached = managerSources.get(sessionManager)
  if (cached?.leafId === leafId) return cached.source

  const next = buildManagerSource(sessionManager, leafId, sessionManager.getBranch(), cached)
  managerSources.set(sessionManager, next)
  return next.source
}

/**
 * Branch prefix strictly before an active run started, so a tab opened mid-run renders completed
 * history in `turns` and the active run solely through `liveMessages` without duplicating turns.
 */
export function managerSourceBeforeLeaf(
  sessionManager: SessionManager,
  baseLeafId: string | null
): SessionSource | null {
  if (baseLeafId === null) return buildManagerSource(sessionManager, null, []).source
  const branch = sessionManager.getBranch()
  const index = branch.findIndex((entry) => entry.id === baseLeafId)
  if (index < 0) return null
  return buildManagerSource(sessionManager, baseLeafId, branch.slice(0, index + 1)).source
}

export function fileSource(index: SessionFileIndex, historySignal?: AbortSignal): SessionSource {
  return {
    sessionId: index.sessionId,
    fileChangeRows: { path: index.path, branch: index.branch, turnStarts: index.turnStarts },
    historySignal,
    leafId: () => index.leafId,
    branch: () => readBranchEntries(index),
    branchIds: () => index.branch.map((row) => row.id),
    entries: () => readAllEntries(index),
    treeEntries: () => readTreeEntries(index),
    entryById: (id) => readEntryById(index, id),
    turnCount: () => index.turnStarts.length,
    turnWindow: (from, count) => turnEntries(index, from, count),
    turnWindowAsync: (from, count) => {
      if (count <= 0) return Promise.resolve([])
      const rows = turnWindowRows(index, from, Math.min(from + count, index.turnStarts.length))
      return readSessionHistory('turnWindow', { sessionId: index.sessionId, path: index.path, rows }, historySignal)
    },
    turnSummaries: () => indexSummaries.get(index) ?? turnSummaries(index),
    // One disclosure reads one turn's lines: the rest of the branch stays on disk.
    turnMessages: (turnId) => {
      const rows = turnRowsOf(index, turnId)
      if (!rows) throw new Error(`Turn not found: ${turnId}`)
      return turnMessagesFromEntries(readRows(index.path, rows), turnId)
    },
    turnMessagesAsync: (turnId) => {
      const rows = turnRowsOf(index, turnId)
      if (!rows) return Promise.reject(new Error(`Turn not found: ${turnId}`))
      return readSessionHistory('turnMessages', { path: index.path, rows, turnId }, historySignal)
    }
  }
}

/** Only the turns asked for are read, so a window costs its own bytes rather than the branch's. */
function turnEntries(index: SessionFileIndex, from: number, count: number): DisplayTurn[] {
  if (count <= 0) return []
  const entries = readTurnEntries(index, from, Math.min(from + count, index.turnStarts.length))
  return displayTurnsFromEntries(index.sessionId, entries)
}
