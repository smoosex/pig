/** Bounded breadth-first filename filtering; links are listed but never traversed. */
import { join } from 'node:path'
import type { FileSearchResult } from '../../shared/api'
import { ignoredPathsFromRoot, readDirectory } from './tree'

const MAX_DIRECTORIES = 500
const MAX_VISITED = 10_000
const MAX_RESULTS = 200
const WAVE_CONCURRENCY = 32

interface QueuedDirectory {
  path: string
  assumeIgnored: boolean
  outsideRepo: boolean
  /** Relative path from `trustedRoot` to the enclosing Git repo root (empty string for workspace root). */
  repoPrefix: string
}

function relativeToRepo(entryPath: string, repoPrefix: string): string {
  return repoPrefix ? entryPath.slice(repoPrefix.length + 1) : entryPath
}

export async function searchFiles(cwd: string, query: string, hideIgnored: boolean, signal?: AbortSignal): Promise<FileSearchResult> {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return { entries: [], truncated: false }

  const activeQueue: QueuedDirectory[] = [{ path: '', assumeIgnored: false, outsideRepo: false, repoPrefix: '' }]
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
    const isRootWave = visitedDirs === 0
    // Root runs alone so its repo/existence verdict and root entry cap settle before any child starts.
    const maxBatch =
      isRootWave || remainingEntries <= 256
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
          trustedRoot,
          deferIgnore: !isRootWave
        })
      )
    )
    signal?.throwIfAborted()

    // Batch `git check-ignore --stdin -z` once per enclosing repository across the whole wave instead
    // of spawning a separate git process for every single subdirectory.
    if (!isRootWave && trustedRoot) {
      const byRepo = new Map<string, { paths: string[]; entries: FileSearchResult['entries'] }>()
      for (let i = 0; i < listings.length; i++) {
        const current = batch[i]!
        const listing = listings[i]!
        if (current.assumeIgnored || listing.outsideRepo || listing.hasGitMarker || listing.entries.length === 0) continue
        let group = byRepo.get(current.repoPrefix)
        if (!group) {
          group = { paths: [], entries: [] }
          byRepo.set(current.repoPrefix, group)
        }
        for (const entry of listing.entries) {
          const rel = relativeToRepo(entry.path, current.repoPrefix)
          group.paths.push(entry.kind === 'directory' ? `${rel}/` : rel)
          group.entries.push(entry)
        }
      }
      if (byRepo.size > 0) {
        const checks = await Promise.all(
          [...byRepo.entries()].map(async ([repoPrefix, group]) => {
            const repoRoot = repoPrefix ? join(trustedRoot!, repoPrefix) : trustedRoot!
            return [repoPrefix, group, await ignoredPathsFromRoot(repoRoot, group.paths, signal)] as const
          })
        )
        signal?.throwIfAborted()
        for (const [repoPrefix, group, verdict] of checks) {
          if (verdict.ignored.size === 0) continue
          for (const entry of group.entries) {
            if (verdict.ignored.has(relativeToRepo(entry.path, repoPrefix))) entry.ignored = true
          }
        }
      }
    }

    for (let i = 0; i < listings.length; i++) {
      const current = batch[i]!
      const listing = listings[i]!
      trustedRoot ??= listing.canonicalRoot
      visited += listing.scanned
      const childRepoPrefix = listing.hasGitMarker ? current.path : current.repoPrefix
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
            outsideRepo: listing.outsideRepo,
            repoPrefix: childRepoPrefix
          })
        }
      }
      if (listing.truncated || visited >= MAX_VISITED) return { entries, truncated: true }
    }
  }
  return { entries, truncated: false }
}
