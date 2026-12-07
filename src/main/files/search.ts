/** Bounded breadth-first filename filtering; links are listed but never traversed. */
import type { FileSearchResult } from '../../shared/api'
import { readDirectory } from './tree'

const MAX_DIRECTORIES = 500
const MAX_VISITED = 10_000
const MAX_RESULTS = 200
const WAVE_CONCURRENCY = 16

interface QueuedDirectory {
  path: string
  assumeIgnored: boolean
  outsideRepo: boolean
}

export async function searchFiles(cwd: string, query: string, hideIgnored: boolean, signal?: AbortSignal): Promise<FileSearchResult> {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return { entries: [], truncated: false }

  const activeQueue: QueuedDirectory[] = [{ path: '', assumeIgnored: false, outsideRepo: false }]
  const ignoredQueue: QueuedDirectory[] = []
  let activeHead = 0
  let ignoredHead = 0
  let visitedDirs = 0
  let visited = 0
  let trustedRoot: string | undefined
  const entries: FileSearchResult['entries'] = []

  const dequeue = (): QueuedDirectory | undefined => {
    if (activeHead < activeQueue.length) return activeQueue[activeHead++]
    if (ignoredHead < ignoredQueue.length) return ignoredQueue[ignoredHead++]
    return undefined
  }

  while (activeHead < activeQueue.length || ignoredHead < ignoredQueue.length) {
    signal?.throwIfAborted()
    if (visitedDirs >= MAX_DIRECTORIES || visited >= MAX_VISITED) return { entries, truncated: true }

    const remainingEntries = MAX_VISITED - visited
    // Root runs alone so its repo/existence verdict and root entry cap settle before any child starts.
    const maxBatch =
      visitedDirs === 0 || remainingEntries <= 256
        ? 1
        : Math.min(WAVE_CONCURRENCY, MAX_DIRECTORIES - visitedDirs, Math.max(1, Math.floor(remainingEntries / 256)))

    const batch: QueuedDirectory[] = []
    while (batch.length < maxBatch) {
      const next = dequeue()
      if (!next) break
      batch.push(next)
    }
    visitedDirs += batch.length

    const listings = await Promise.all(
      batch.map((current) =>
        readDirectory(cwd, current.path, {
          maxEntries: remainingEntries,
          signal,
          assumeIgnored: current.assumeIgnored,
          outsideRepo: current.outsideRepo,
          trustedRoot
        })
      )
    )
    signal?.throwIfAborted()

    for (const listing of listings) {
      trustedRoot ??= listing.canonicalRoot
      visited += listing.scanned
      for (const entry of listing.entries) {
        if (hideIgnored && entry.ignored) continue
        if (entry.path.toLocaleLowerCase().includes(needle)) {
          if (entries.length >= MAX_RESULTS) return { entries, truncated: true }
          entries.push(entry)
        }
        if (entry.kind === 'directory') {
          const targetQueue = entry.ignored ? ignoredQueue : activeQueue
          targetQueue.push({
            path: entry.path,
            assumeIgnored: entry.ignored,
            outsideRepo: listing.outsideRepo
          })
        }
      }
      if (listing.truncated || visited >= MAX_VISITED) return { entries, truncated: true }
    }
  }
  return { entries, truncated: false }
}
