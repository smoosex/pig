/** Reads session files and projects their display data in a worker thread. */
import { parentPort } from 'node:worker_threads'
import {
  indexSessionFile,
  readDisplayRowsStrict,
  readRows,
  readRowsStrict,
  readSessionHeader,
  readTreeEntriesFromRows,
  tokenStatsFromEntries,
  turnSummaries,
  UnsupportedSessionFile
} from './session-jsonl'
import { displayTurnsFromEntries, turnMessagesFromEntries } from './session-display-model'
import { openTail } from './session-source'
import { buildSessionTreeViewsFromEntries } from './session-tree'
import { readHistoryFileChanges } from './session-history-file-changes'
import type { HistoryRead, HistoryReply } from './session-history'

const port = parentPort!

function read(request: HistoryRead) {
  switch (request.operation) {
    case 'index': {
      const index = indexSessionFile(request.input.path)
      return { index, summary: turnSummaries(index) }
    }
    case 'tail': {
      const { sessionId, cwd, path } = request.input
      const header = readSessionHeader(path)
      if (header.sessionId !== sessionId || (header.cwd || process.cwd()) !== cwd) {
        throw new Error('Session file changed while opening')
      }
      return openTail(sessionId, path)
    }
    case 'entry': {
      const { path, row } = request.input
      const entry = readRowsStrict(path, [row])[0]
      if (entry?.id !== row.id) throw new UnsupportedSessionFile(path, 'entry disagrees with the index')
      return entry
    }
    case 'turnWindow': {
      const { sessionId, path, rows } = request.input
      if (rows.length === 0) return []
      return displayTurnsFromEntries(sessionId, readDisplayRowsStrict(path, rows))
    }
    case 'turnMessages': {
      const { path, rows, turnId } = request.input
      return turnMessagesFromEntries(readRows(path, rows), turnId)
    }
    case 'treeViews': {
      const { path, rows, leafId, branchIds, views } = request.input
      return buildSessionTreeViewsFromEntries(
        { entries: readTreeEntriesFromRows(path, rows), leafId, branchIds },
        views
      )
    }
    case 'tokenStats': {
      const { path, rows } = request.input
      return tokenStatsFromEntries(readRowsStrict(path, rows))
    }
    case 'fileChanges':
      return readHistoryFileChanges(request.input)
  }
}

port.on('message', (request: HistoryRead) => {
  let reply: HistoryReply
  try {
    const value = read(request)
    reply = request.operation === 'fileChanges' && value === undefined
      ? { ok: false, cacheMiss: true }
      : { ok: true, value }
  } catch (error) {
    if (error instanceof UnsupportedSessionFile) {
      reply = { ok: false, unsupported: { path: error.path, reason: error.reason } }
    } else {
      const code = (error as NodeJS.ErrnoException | null)?.code
      reply = { ok: false, message: error instanceof Error ? error.message : String(error), ...(code ? { code } : {}) }
    }
  }
  port.postMessage(reply)
})
