/**
 * One level of the file tree: what a directory holds, with git's own answer about what is ignored.
 * Nothing here descends into a subdirectory — the tree asks for one level at a time as the reader opens
 * it, so a worktree with a huge `node_modules` only pays for what is on screen — and a link that leads
 * out of the worktree is refused rather than listed.
 */
import { opendir, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DirectoryListing, FileTreeEntry } from '../../shared/api'
import { compareFileNames } from '../../shared/file-order'
import { execGit, GitExecError, isGitUnavailableError, isNotARepoError } from '../git/exec'
import { gitProcessLanes } from '../git/limit'
import { resolveWorktreePath } from './paths'
import { t } from '../i18n'

/** Never listed: git's own directory is machinery, and no editor shows it. */
const HIDDEN = new Set(['.git'])

/** `git check-ignore` takes the paths as arguments, so they go over in batches well inside ARG_MAX. */
const IGNORE_BATCH = 256

interface DirectoryScanOptions {
  maxEntries: number
  signal?: AbortSignal
  /** Every entry inside this directory inherits ignored=true from an ignored ancestor without spawning git. */
  assumeIgnored?: boolean
  /** Ancestor was already confirmed outside any Git repository; skip git unless this directory has its own `.git`. */
  outsideRepo?: boolean
  /** Verified canonical root path when descending through non-symlink directories already discovered by search. */
  trustedRoot?: string
  /** Defer `git check-ignore` so search can batch multiple non-nested directories in one git call. */
  deferIgnore?: boolean
}

interface DirectoryScan extends DirectoryListing {
  scanned: number
  truncated: boolean
  outsideRepo: boolean
  canonicalRoot: string
  hasGitMarker: boolean
}

export function readDirectory(cwd: string, path: string): Promise<DirectoryListing>
export function readDirectory(cwd: string, path: string, options: DirectoryScanOptions): Promise<DirectoryScan>
export async function readDirectory(cwd: string, path: string, options?: DirectoryScanOptions): Promise<DirectoryListing | DirectoryScan> {
  const signal = options?.signal
  signal?.throwIfAborted()
  let target: { absolute: string; relative: string } | null
  let canonicalRoot: string
  if (options?.trustedRoot && path) {
    canonicalRoot = options.trustedRoot
    target = { absolute: join(canonicalRoot, path), relative: path }
  } else {
    const rootExists = await stat(cwd).then((s) => s.isDirectory()).catch(() => false)
    if (!rootExists) {
      throw Object.assign(new Error(t('error.projectMissing')), { code: 'ENOENT' })
    }
    target = await resolveWorktreePath(cwd, path, 'directory')
    if (!target) throw new Error(t('error.directoryOutsideWorkspace'))
    canonicalRoot = path ? cwd : target.absolute
  }
  signal?.throwIfAborted()
  // Search reads a bounded prefix, including hidden and non-file entries in its budget. Normal tree
  // expansion still lists the complete level. Breaking or cancelling closes the directory iterator.
  const dirents = options
    ? await opendir(target.absolute, { bufferSize: Math.min(32, options.maxEntries) })
    : await readdir(target.absolute, { withFileTypes: true })
  let scanned = 0, truncated = false
  let hasGitMarker = false
  const entries: FileTreeEntry[] = []
  for await (const dirent of dirents) {
    signal?.throwIfAborted()
    scanned++
    if (dirent.name === '.git') {
      hasGitMarker = true
    } else if (!HIDDEN.has(dirent.name)) {
      const kind = dirent.isDirectory() ? 'directory' : dirent.isFile() ? 'file' : dirent.isSymbolicLink() ? 'link' : null
      if (kind) {
        const entryPath = target.relative ? `${target.relative}/${dirent.name}` : dirent.name
        entries.push({ name: dirent.name, path: entryPath, kind, ignored: false })
      }
    }
    if (options && scanned >= options.maxEntries) { truncated = true; break }
  }
  signal?.throwIfAborted()

  const assumeIgnored = Boolean(options?.assumeIgnored)
  const skipOutsideRepo = Boolean(options?.outsideRepo && !hasGitMarker)
  const deferToBatch = Boolean(options?.deferIgnore && !assumeIgnored && !skipOutsideRepo && !hasGitMarker)
  let ignored: Set<string>
  let outsideRepo = skipOutsideRepo
  if (assumeIgnored || skipOutsideRepo || deferToBatch || entries.length === 0) {
    ignored = new Set()
  } else {
    const verdict = await ignoredPaths(
      target.absolute,
      // A directory is asked about with a trailing slash: `dist/` in a `.gitignore` matches the directory
      // and not a file of the same name, and git needs the slash to tell which one is being asked about.
      entries.map((entry) => (entry.kind === 'directory' ? `${entry.name}/` : entry.name)),
      signal
    )
    ignored = verdict.ignored
    outsideRepo = verdict.notARepo
  }
  const folders = entries.filter((entry) => entry.kind === 'directory').sort(byName)
  const leaves = entries.filter((entry) => entry.kind !== 'directory').sort(byName)
  return {
    path: target.relative,
    ...(options ? { scanned, truncated, outsideRepo, canonicalRoot, hasGitMarker } : {}),
    entries: [...folders, ...leaves].map((entry) => ({
      ...entry,
      ignored: assumeIgnored || ignored.has(entry.name)
    }))
  }
}

/** Directories first, then everything else, each by name — the order every file tree uses. */
function byName(left: FileTreeEntry, right: FileTreeEntry): number {
  return compareFileNames(left.name, right.name)
}

/**
 * Batch-check relative paths against one Git repository root via stdin, eliminating per-directory
 * `git check-ignore` process spawns during recursive search. Only safe for non-symlink paths inside
 * the same repository (caller excludes nested `.git` subtrees).
 */
export async function ignoredPathsFromRoot(
  repoRoot: string,
  paths: string[],
  signal?: AbortSignal
): Promise<{ ignored: Set<string>; notARepo: boolean }> {
  const ignored = new Set<string>()
  if (paths.length === 0) return { ignored, notARepo: false }
  signal?.throwIfAborted()
  const expected = new Set(paths)
  let output: string
  try {
    output = await gitProcessLanes.run(() => {
      signal?.throwIfAborted()
      return execGit(repoRoot, ['check-ignore', '--stdin', '-z'], {
        optionalLocks: false,
        quotePath: false,
        locale: 'C',
        signal,
        input: `${paths.join('\0')}\0`
      })
    })
    signal?.throwIfAborted()
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof GitExecError) {
      if (isNotARepoError(error) || isGitUnavailableError(error)) return { ignored, notARepo: true }
      if (error.code === 1) return { ignored, notARepo: false }
    }
    throw error
  }
  for (const record of output.split('\0')) {
    if (!record || !expected.has(record)) continue
    ignored.add(record.endsWith('/') ? record.slice(0, -1) : record)
  }
  return { ignored, notARepo: false }
}

/**
 * Which of these names, in this one directory, git ignores. `check-ignore` answers with the paths it
 * ignored and nothing else, so the set is what came back — and a name is only trusted to be in it when
 * the answer is spelled exactly as the question was, which leaves a name git would quote (a newline in
 * it) as a plain, undimmed row rather than one mislabelled from an escaped line.
 *
 * Git is asked from the directory being listed, about names in it, rather than from the worktree root
 * about the paths below it: a pathspec that walks through a link is refused outright by `check-ignore` —
 * even when the link leads back inside the worktree — and that refusal would cost the whole level its
 * ignore verdicts. A bare name cannot walk through anything.
 */
async function ignoredPaths(
  directory: string,
  names: string[],
  signal?: AbortSignal
): Promise<{ ignored: Set<string>; notARepo: boolean }> {
  const ignored = new Set<string>()
  let notARepo = false
  for (let start = 0; start < names.length; start += IGNORE_BATCH) {
    signal?.throwIfAborted()
    const batch = names.slice(start, start + IGNORE_BATCH)
    const batchSet = new Set(batch)
    let output: string
    try {
      // Not `runGit`: it asks for literal pathspecs, and `check-ignore` refuses that magic outright. The
      // names go over as themselves, and the answer is only trusted where it is spelled as the question
      // was, so a name that happened to look like a pattern cannot mark anything it did not match.
      output = await gitProcessLanes.run(() => {
        signal?.throwIfAborted()
        return execGit(directory, ['check-ignore', '--', ...batch], {
          optionalLocks: false,
          quotePath: false,
          locale: 'C',
          signal
        })
      })
      signal?.throwIfAborted()
    } catch (error) {
      signal?.throwIfAborted()
      // Exit 1 is "none of these are ignored" and a directory outside a repository is 128: the tree shows
      // every row undimmed, which is what having no ignore rules amounts to, and neither means the level
      // is unreadable. Outside a repository, stop immediately rather than spawning doomed batches.
      if (error instanceof GitExecError) {
        if (isNotARepoError(error) || isGitUnavailableError(error)) {
          notARepo = true
          break
        }
        if (error.code === 1) continue
      }
      throw error
    }
    for (const line of output.split('\n')) {
      const name = line.endsWith('/') ? line.slice(0, -1) : line
      if (name && batchSet.has(line)) ignored.add(name)
    }
  }
  return { ignored, notARepo }
}
