/** Background aggregation and caching for recorded changes on a particular branch. */
import { relative, sep } from 'node:path'
import type { SessionEntry } from '@earendil-works/pi-coding-agent'
import type { FileChangeSummary, SessionFileChangesSummary, TurnFileChangesResult } from '../../shared/file-change-api'
import type { SessionFileChange, SessionFileChanges } from '../../shared/session-file-changes'
import { within } from '../sandbox/policy'
import { summarizeFileChangeEvidence, summarizeSessionFileChanges } from './session-file-changes'
import { UnsupportedSessionFile, readRowsStrict, type SessionFileEntry } from './session-jsonl'

type IndexedBranch = { path: string; branch: SessionFileEntry[]; turnStarts: number[] }

export type HistoryFileChangesSource = IndexedBranch | { entries: SessionEntry[] }

export type HistoryFileChangesInput = {
  sessionId: string
  leafId: string | null
  cwd: string
  path?: string
  turnId?: string
}

export type HistoryFileChangesRequest = HistoryFileChangesInput & { source?: HistoryFileChangesSource }

export type HistoryFileChangesResult = SessionFileChangesSummary | TurnFileChangesResult

type CachedChanges = {
  leafId: string | null
  cwd: string
  path?: string
  changes: SessionFileChanges
  summary?: SessionFileChangesSummary
}
const cache = new Map<string, CachedChanges>()
const CACHE_SIZE = 16
const READ_BATCH_BYTES = 4 * 1024 * 1024
const TURN_ENTRY_TYPES = new Set(['message', 'custom_message', 'compaction', 'branch_summary'])

function* readIndexedRows(path: string, rows: SessionFileEntry[]): Generator<SessionEntry> {
  let start = 0
  while (start < rows.length) {
    let end = start
    let size = 0
    do {
      const row = rows[end++]!
      size += row.end - row.start
    } while (end < rows.length && size < READ_BATCH_BYTES)
    const entries = readRowsStrict(path, rows.slice(start, end))
    for (const [index, entry] of entries.entries()) {
      const row = rows[start + index]!
      if (
        entry.id !== row.id || entry.type !== row.type ||
        (entry.type === 'message' && entry.message?.role !== row.role) ||
        (entry.type === 'custom_message' && (entry.display === false) !== (row.hidden === true))
      ) {
        throw new UnsupportedSessionFile(path, 'file change rows disagree with the index')
      }
      yield entry
    }
    start = end
  }
}

function summarizeIndexedBranch({ path, branch, turnStarts }: IndexedBranch, cwd: string): SessionFileChanges {
  const rows: SessionFileEntry[] = []
  const owners = new Map<string, string>()
  const turnIds = turnStarts.map((at) => {
    const row = branch[at]!
    if (!TURN_ENTRY_TYPES.has(row.type)) {
      throw new UnsupportedSessionFile(path, 'unsupported file change turn boundary')
    }
    return row.id
  })
  let currentTurn = -1
  for (const [index, row] of branch.entries()) {
    // A row can pass the byte probe and still be dropped by the SDK parser. Validate the
    // turn starts too, since otherwise evidence could be attached to an invisible prompt.
    const boundary = index === turnStarts[currentTurn + 1]
    if (boundary) currentTurn++
    if (boundary || row.type === 'custom' || row.role === 'assistant' || row.role === 'toolResult') {
      rows.push(row)
      if (currentTurn >= 0) owners.set(row.id, turnIds[currentTurn]!)
    }
  }
  return summarizeFileChangeEvidence(readIndexedRows(path, rows), cwd, owners, turnIds)
}

function relativeTo(cwd: string, path: string): string | null {
  const value = relative(cwd, path)
  if (!value || !within(cwd, path)) return null
  return value.split(sep).join('/')
}

function summarize(cwd: string, file: SessionFileChange): FileChangeSummary {
  const { operations, ...rest } = file
  return { ...rest, relativePath: relativeTo(cwd, file.path), operationCount: operations.length }
}

export function readHistoryFileChanges({
  sessionId, leafId, cwd, path, turnId, source
}: HistoryFileChangesRequest): HistoryFileChangesResult | undefined {
  let entry = cache.get(sessionId)
  if (!entry || entry.leafId !== leafId || entry.cwd !== cwd || entry.path !== path) {
    if (!source) return undefined
    const changes = 'path' in source
      ? summarizeIndexedBranch(source, cwd)
      : summarizeSessionFileChanges(source.entries, cwd)
    entry = { leafId, cwd, path, changes }
  }
  cache.delete(sessionId)
  cache.set(sessionId, entry)
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
  const changes = entry.changes
  if (turnId !== undefined) {
    return { leafId, files: (changes.turns[turnId] ?? []).map((file) => ({ ...file, relativePath: relativeTo(cwd, file.path) })) }
  }
  entry.summary ??= {
    leafId,
    files: changes.files.map((file) => summarize(cwd, file)),
    turns: Object.fromEntries(Object.entries(changes.turns).map(([id, files]) => [id, files.map((file) => summarize(cwd, file))]))
  }
  return entry.summary
}
