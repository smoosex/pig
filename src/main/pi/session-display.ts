/** IPC views of a session's conversation, including recorded file changes. */
import { sessionCwd, withSource } from './session-registry'
import { displayWindowAsync, turnWindowAsync, type SessionSource } from './session-source'
import { readSessionFileChanges } from './session-history'
import type { DisplayTurnsResult } from '../../shared/api'
import type { SessionFileChangesSummary, TurnFileChangesResult } from '../../shared/file-change-api'

export type { DisplayAnswer, DisplayTurn, DisplayUser, DisplayTurnsResult } from '../../shared/api'

export { displayTurnsFromEntries } from './session-display-model'

/** The tail of the branch, plus the turn weights the minimap needs for the turns it does not hold. */
export async function getDisplayTurns(sessionId: string): Promise<DisplayTurnsResult> {
  return withSource(sessionId, displayWindowAsync)
}

/** Older turns for a reader who scrolled past the loaded window. */
export async function getTurnWindow(
  sessionId: string,
  start: number,
  count: number
): Promise<DisplayTurnsResult> {
  return withSource(sessionId, (source) => turnWindowAsync(source, start, count))
}

/** One turn's process disclosure: read without projecting the rest of the branch. */
export async function getTurnMessages(sessionId: string, turnId: string): Promise<unknown[]> {
  return withSource(sessionId, (source) =>
    source.turnMessagesAsync ? source.turnMessagesAsync(turnId) : source.turnMessages(turnId)
  )
}

function branchFileChanges(source: SessionSource, cwd: string, turnId?: string) {
  return readSessionFileChanges({
    sessionId: source.sessionId,
    leafId: source.leafId(),
    cwd,
    path: source.fileChangeRows?.path,
    turnId
  }, () => source.fileChangeRows ?? { entries: source.branch() }, source.historySignal)
}

export async function getSessionFileChanges(sessionId: string): Promise<SessionFileChangesSummary> {
  const cwd = sessionCwd(sessionId)
  return withSource(sessionId, async (source) => {
    const result = await branchFileChanges(source, cwd)
    if (!('turns' in result)) throw new Error('Expected a session file-change summary')
    return result
  })
}

/** One file's operations in one turn, in the order they were recorded. `path` is the absolute path a summary returned. */
export async function getTurnFileChanges(sessionId: string, turnId: string): Promise<TurnFileChangesResult> {
  const cwd = sessionCwd(sessionId)
  return withSource(sessionId, async (source) => {
    const result = await branchFileChanges(source, cwd, turnId)
    if ('turns' in result) throw new Error('Expected turn file changes')
    return result
  })
}
