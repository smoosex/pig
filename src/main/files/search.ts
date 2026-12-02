/** Bounded breadth-first filename filtering; links are listed but never traversed. */
import type { FileSearchResult } from '../../shared/api'
import { readDirectory } from './tree'

export async function searchFiles(cwd: string, query: string, hideIgnored: boolean, signal?: AbortSignal): Promise<FileSearchResult> {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return { entries: [], truncated: false }
  const directories: Array<{ path: string; assumeIgnored: boolean; outsideRepo: boolean }> = [
    { path: '', assumeIgnored: false, outsideRepo: false }
  ]
  const entries: FileSearchResult['entries'] = []
  let visited = 0
  for (let index = 0; index < directories.length; index++) {
    signal?.throwIfAborted()
    if (index >= 500 || visited >= 10000) return { entries, truncated: true }
    const current = directories[index]!
    const listing = await readDirectory(cwd, current.path, {
      maxEntries: 10000 - visited,
      signal,
      assumeIgnored: current.assumeIgnored,
      outsideRepo: current.outsideRepo
    })
    visited += listing.scanned
    signal?.throwIfAborted()
    for (const entry of listing.entries) {
      if (hideIgnored && entry.ignored) continue
      if (entry.path.toLocaleLowerCase().includes(needle)) {
        if (entries.length >= 200) return { entries, truncated: true }
        entries.push(entry)
      }
      if (entry.kind === 'directory') {
        directories.push({
          path: entry.path,
          assumeIgnored: entry.ignored,
          outsideRepo: listing.outsideRepo
        })
      }
    }
    if (listing.truncated) return { entries, truncated: true }
  }
  return { entries, truncated: false }
}
