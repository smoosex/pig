import { isGitUnavailableError, isNotARepoError } from '../git/exec'
import { runGit } from '../git/run'
import { baseName } from '../../shared/paths'
import { compareFileNames } from '../../shared/file-order'
import { readDirectory } from './tree'
import type { FileSuggestion } from '../../shared/api'

/**
 * The `@` completion source: one `git ls-files` per worktree, rescanned at most every few seconds
 * while the menu is open, scored the way Pi scores its own fuzzy rows. Directories are derived from
 * the files' ancestors rather than read off disk, so a huge untracked directory costs nothing — and a
 * query with a slash in it only keeps the entries below that base, which is what lets `@src/` descend.
 */
const SUGGESTION_LIMIT = 20
const LIST_TTL_MS = 10_000
const MAX_CACHED_ROOTS = 16

interface Candidate {
  path: string
  lower: string
  nameLower: string
  depth: number
  isDirectory: boolean
}

const lists = new Map<string, { at: number; files: string[] }>()
const candidateCache = new WeakMap<readonly string[], Candidate[]>()

async function listFiles(root: string): Promise<string[] | null> {
  const now = Date.now()
  const cached = lists.get(root)
  if (cached && now - cached.at < LIST_TTL_MS) return cached.files
  try {
    // Locale C: isNotARepoError reads the English stderr, which a translated git would not print.
    const files = (await runGit(root, ['ls-files', '-c', '-o', '--exclude-standard', '-z'], { locale: 'C' }))
      .split('\0')
      .filter((line) => line.length > 0)
    if (lists.size >= MAX_CACHED_ROOTS && !lists.has(root)) {
      for (const [key, entry] of lists) {
        if (now - entry.at >= LIST_TTL_MS) lists.delete(key)
      }
      if (lists.size >= MAX_CACHED_ROOTS) lists.delete(lists.keys().next().value!)
    }
    lists.set(root, { at: Date.now(), files })
    return files
  } catch (error) {
    // Only "not a repository" or a missing git binary degrades to the top level; other errors
    // (timeout, output cap) are real and surface through the handler like every other file error.
    if (!isNotARepoError(error) && !isGitUnavailableError(error)) throw error
    lists.delete(root)
    return null
  }
}

function subsequence(haystack: string, needle: string): boolean {
  const len = needle.length
  if (len === 0) return true
  if (haystack.length < len) return false
  let next = 0
  for (let i = 0; i < haystack.length; i++) {
    if (haystack.charCodeAt(i) === needle.charCodeAt(next)) {
      next += 1
      if (next === len) return true
    }
  }
  return false
}

function scoreCandidate(candidate: Candidate, q: string): number {
  if (!q) return 1
  const { nameLower: name, lower: full, isDirectory } = candidate
  let score = 0
  if (name === q) score = 100
  else if (name.startsWith(q)) score = 80
  else if (name.includes(q)) score = 50
  else if (full.includes(q)) score = 30
  else if (subsequence(name, q)) score = 20
  else if (subsequence(full, q)) score = 10
  if (score > 0 && isDirectory) score += 10
  return score
}

function buildCandidates(files: readonly string[]): Candidate[] {
  const cached = candidateCache.get(files)
  if (cached) return cached
  const seen = new Map<string, boolean>()
  for (const file of files) {
    seen.set(file, false)
    let slash = file.indexOf('/')
    while (slash !== -1) {
      seen.set(file.slice(0, slash + 1), true)
      slash = file.indexOf('/', slash + 1)
    }
  }
  const result: Candidate[] = []
  for (const [path, isDirectory] of seen) {
    const lower = path.toLowerCase()
    const nameLower = baseName(lower)
    let pathDepth = 0
    for (let i = 0; i < path.length; i++) {
      if (path.charCodeAt(i) !== 47 && (i === 0 || path.charCodeAt(i - 1) === 47)) pathDepth += 1
    }
    result.push({ path, lower, nameLower, depth: pathDepth, isDirectory })
  }
  candidateCache.set(files, result)
  return result
}

/** Outside a repo there is no file list to score, so `@` lists one level by prefix — descending as
 * the query gains a base, the way the scored path does. */
async function suggestTopLevel(root: string, query: string): Promise<FileSuggestion[]> {
  const slash = query.lastIndexOf('/')
  const base = slash === -1 ? '' : query.slice(0, slash + 1)
  const q = (slash === -1 ? query : query.slice(slash + 1)).toLowerCase()
  // The base is typed, not chosen: it may name nothing (yet) or escape the worktree, which is an
  // empty list the way a non-matching base is in a repo — not an error worth rejecting per keystroke.
  const listing = await readDirectory(root, base).catch(() => null)
  if (!listing) return []
  return listing.entries
    .filter((entry) => !entry.ignored)
    .filter((entry) => entry.name.toLowerCase().startsWith(q))
    .sort((a, b) =>
      (a.kind === 'directory' ? 0 : 1) - (b.kind === 'directory' ? 0 : 1) ||
      compareFileNames(a.name, b.name)
    )
    .slice(0, SUGGESTION_LIMIT)
    .map((entry) => ({
      path: entry.kind === 'directory' ? `${entry.path}/` : entry.path,
      isDirectory: entry.kind === 'directory'
    }))
}

interface RankedCandidate {
  candidate: Candidate
  score: number
}

function compareRanked(a: RankedCandidate, b: RankedCandidate): number {
  return (
    b.score - a.score ||
    a.candidate.depth - b.candidate.depth ||
    a.candidate.path.length - b.candidate.path.length ||
    a.candidate.path.localeCompare(b.candidate.path)
  )
}

/** The file list ranked for one query: pure, so the order is unit-testable without git. */
export function rankCandidates(files: string[], query: string): FileSuggestion[] {
  const normalized = query.replace(/\\/g, '/')
  const candidates = buildCandidates(files)

  const slash = normalized.lastIndexOf('/')
  const base = slash === -1 ? '' : normalized.slice(0, slash + 1)
  const rest = (slash === -1 ? normalized : normalized.slice(slash + 1)).toLowerCase()

  const top: RankedCandidate[] = []
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i]!
    if (base && (!candidate.path.startsWith(base) || candidate.path.length === base.length)) continue
    const score = scoreCandidate(candidate, rest)
    if (score <= 0) continue

    if (top.length === SUGGESTION_LIMIT) {
      const worst = top[SUGGESTION_LIMIT - 1]!
      if (score < worst.score) continue
      if (score === worst.score) {
        if (candidate.depth > worst.candidate.depth) continue
        if (candidate.depth === worst.candidate.depth) {
          if (candidate.path.length > worst.candidate.path.length) continue
          if (
            candidate.path.length === worst.candidate.path.length &&
            candidate.path.localeCompare(worst.candidate.path) >= 0
          ) {
            continue
          }
        }
      }
    }

    const item: RankedCandidate = { candidate, score }
    let lo = 0
    let hi = top.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (compareRanked(item, top[mid]!) < 0) hi = mid
      else lo = mid + 1
    }
    if (lo < SUGGESTION_LIMIT) {
      if (top.length === SUGGESTION_LIMIT) top.pop()
      top.splice(lo, 0, item)
    }
  }

  return top.map(({ candidate }) => ({ path: candidate.path, isDirectory: candidate.isDirectory }))
}

export async function suggestFiles(root: string, query: string): Promise<FileSuggestion[]> {
  const files = await listFiles(root)
  if (!files || files.length === 0) return suggestTopLevel(root, query.replace(/\\/g, '/'))
  return rankCandidates(files, query)
}
