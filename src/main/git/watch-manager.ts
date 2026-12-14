import type { FSWatcher } from 'node:fs'
import { resolve } from 'node:path'
import type { DiffWatchError } from '../../shared/api'
import { isGitUnavailableError, isNotARepoError } from './exec'
import { gitWatchTargets, isGitLockEvent, isIgnoredWatchPath } from './watch-path'
import { t } from '../i18n'

interface Watched {
  watcher: FSWatcher
  gitWatchers: FSWatcher[]
  leases: Set<string>
  ready: Promise<void>
  readyDone: boolean
  closed: boolean
  closedError?: Error
  timer?: ReturnType<typeof setTimeout>
}

/**
 * Minimal lifecycle surface of a renderer WebContents holding watch leases.
 * Any reload, crash or teardown releases every lease owned by that sender so
 * recursive fs.watch descriptors never outlive the window that opened them.
 */
export interface WatchLeaseOwner {
  isDestroyed(): boolean
  on(event: 'render-process-gone', listener: (...args: any[]) => void): unknown
  on(
    event: 'did-start-navigation',
    listener: (event: any, url: string, inPlace: boolean, mainFrame: boolean) => void
  ): unknown
  once(event: 'destroyed', listener: () => void): unknown
  removeListener(
    event: 'destroyed' | 'render-process-gone' | 'did-start-navigation',
    listener: (...args: any[]) => void
  ): unknown
}

interface OwnerRecord {
  leases: Map<string, string>
  pending: number
  attached: boolean
  onGone: () => void
  onNavigate: (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean) => void
}

export interface WorktreeWatchManagerOptions {
  watch: (
    path: string,
    options: { recursive: true },
    listener: (event: string, filename: string | null) => void
  ) => FSWatcher
  runGit: (cwd: string, args: string[], options: { locale: 'C' }) => Promise<string>
  dataDir: () => string
  createLease: () => string
  sendChanged: (cwd: string) => void
  sendError: (error: DiffWatchError) => void
  debounceMs?: number
}

export function createWorktreeWatchManager(options: WorktreeWatchManagerOptions): {
  watchWorktree: (cwd: string, owner?: WatchLeaseOwner) => Promise<string>
  unwatchWorktree: (cwd: string, leaseId: string) => void
  closeWorktreeWatch: (cwd: string) => void
} {
  const watched = new Map<string, Watched>()
  const owners = new Map<WatchLeaseOwner, OwnerRecord>()
  const leaseOwners = new Map<string, WatchLeaseOwner>()
  const debounceMs = options.debounceMs ?? 300

  const detachOwnerIfIdle = (owner: WatchLeaseOwner, record: OwnerRecord): void => {
    if (!record.attached || record.leases.size > 0 || record.pending > 0) return
    record.attached = false
    owner.removeListener('destroyed', record.onGone)
    owner.removeListener('render-process-gone', record.onGone)
    owner.removeListener('did-start-navigation', record.onNavigate)
    owners.delete(owner)
  }

  const dropLeaseOwner = (leaseId: string): void => {
    const owner = leaseOwners.get(leaseId)
    if (!owner) return
    leaseOwners.delete(leaseId)
    const record = owners.get(owner)
    if (!record) return
    record.leases.delete(leaseId)
    detachOwnerIfIdle(owner, record)
  }

  const closeEntry = (cwd: string, entry: Watched): string[] => {
    if (entry.closed) return []
    entry.closed = true
    clearTimeout(entry.timer)
    entry.watcher.close()
    for (const watcher of entry.gitWatchers.splice(0)) watcher.close()
    const leases = [...entry.leases]
    entry.leases.clear()
    if (watched.get(cwd) === entry) watched.delete(cwd)
    for (const leaseId of leases) dropLeaseOwner(leaseId)
    return leases
  }

  const ensureOwner = (owner: WatchLeaseOwner): OwnerRecord => {
    let record = owners.get(owner)
    if (!record) {
      const releaseAll = () => {
        const current = owners.get(owner)
        if (!current) return
        const active = [...current.leases.entries()]
        current.leases.clear()
        for (const [leaseId, cwd] of active) {
          leaseOwners.delete(leaseId)
          unwatchWorktree(cwd, leaseId)
        }
        detachOwnerIfIdle(owner, current)
      }
      record = {
        leases: new Map(),
        pending: 0,
        attached: false,
        onGone: releaseAll,
        onNavigate: (_event, _url, inPlace, mainFrame) => {
          if (mainFrame && !inPlace) releaseAll()
        }
      }
      owners.set(owner, record)
    }
    if (!record.attached) {
      record.attached = true
      owner.once('destroyed', record.onGone)
      owner.on('render-process-gone', record.onGone)
      owner.on('did-start-navigation', record.onNavigate)
    }
    return record
  }

  const failEntry = (cwd: string, entry: Watched, error: Error): void => {
    if (entry.closedError) return
    entry.closedError = error
    const leases = closeEntry(cwd, entry)
    if (!entry.readyDone) return
    for (const leaseId of leases) options.sendError({ cwd, leaseId, message: error.message })
  }

  const notify = (cwd: string): void => {
    const entry = watched.get(cwd)
    if (!entry) return
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => options.sendChanged(cwd), debounceMs)
  }

  const assertCurrent = (cwd: string, entry: Watched): void => {
    if (watched.get(cwd) !== entry) throw entry.closedError ?? new Error(t('error.watchClosed'))
  }

  const watchGitDir = async (cwd: string, entry: Watched): Promise<void> => {
    let targets: ReturnType<typeof gitWatchTargets>
    try {
      const [gitDir, commonDir, index] = await Promise.all([
        options.runGit(cwd, ['rev-parse', '--absolute-git-dir'], { locale: 'C' }),
        options.runGit(cwd, ['rev-parse', '--git-common-dir'], { locale: 'C' }),
        options.runGit(cwd, ['rev-parse', '--git-path', 'index'], { locale: 'C' })
      ])
      targets = gitWatchTargets(cwd, {
        gitDir: gitDir.trim(),
        index: index.trim(),
        refsDir: resolve(cwd, commonDir.trim(), 'refs')
      })
    } catch (error) {
      if (isNotARepoError(error) || isGitUnavailableError(error)) return
      throw error
    }

    for (const target of targets) {
      assertCurrent(cwd, entry)
      let watcher: FSWatcher
      try {
        watcher = options.watch(target.path, { recursive: true }, (_event, filename) => {
          if (target.filterLocks && filename && isGitLockEvent(filename)) return
          notify(cwd)
        })
      } catch (error) {
        throw asError(error)
      }
      watcher.on('error', (error) => failEntry(cwd, entry, asError(error)))
      if (watched.get(cwd) !== entry) {
        watcher.close()
        throw entry.closedError ?? new Error(t('error.watchClosed'))
      }
      entry.gitWatchers.push(watcher)
    }
    assertCurrent(cwd, entry)
  }

  const watchWorktree = async (cwd: string, owner?: WatchLeaseOwner): Promise<string> => {
    if (owner?.isDestroyed()) throw new Error(t('error.watchClosed'))
    const ownerRecord = owner ? ensureOwner(owner) : undefined
    if (ownerRecord) ownerRecord.pending += 1

    const leaseId = options.createLease()
    const bindLease = (): void => {
      if (!owner || !ownerRecord) return
      ownerRecord.leases.set(leaseId, cwd)
      leaseOwners.set(leaseId, owner)
    }

    try {
      const existing = watched.get(cwd)
      if (existing) {
        existing.leases.add(leaseId)
        bindLease()
        await existing.ready
        if (owner?.isDestroyed()) unwatchWorktree(cwd, leaseId)
        if (watched.get(cwd) !== existing || !existing.leases.has(leaseId)) {
          throw existing.closedError ?? new Error(t('error.watchClosed'))
        }
        return leaseId
      }

      let watcher: FSWatcher
      try {
        watcher = options.watch(cwd, { recursive: true }, (_event, filename) => {
          if (filename && isIgnoredWatchPath(cwd, filename, options.dataDir())) return
          notify(cwd)
        })
      } catch (error) {
        throw asError(error)
      }

      const entry: Watched = {
        watcher,
        gitWatchers: [],
        leases: new Set([leaseId]),
        ready: Promise.resolve(),
        readyDone: false,
        closed: false
      }
      watched.set(cwd, entry)
      bindLease()
      watcher.on('error', (error) => failEntry(cwd, entry, asError(error)))
      entry.ready = watchGitDir(cwd, entry).then(
        () => {
          if (watched.get(cwd) === entry) entry.readyDone = true
        },
        (error) => {
          const failure = asError(error)
          entry.closedError = failure
          closeEntry(cwd, entry)
          throw failure
        }
      )

      await entry.ready
      if (owner?.isDestroyed()) unwatchWorktree(cwd, leaseId)
      if (watched.get(cwd) !== entry || !entry.leases.has(leaseId)) {
        throw entry.closedError ?? new Error(t('error.watchClosed'))
      }
      return leaseId
    } finally {
      if (owner && ownerRecord) {
        ownerRecord.pending -= 1
        detachOwnerIfIdle(owner, ownerRecord)
      }
    }
  }

  const unwatchWorktree = (cwd: string, leaseId: string): void => {
    dropLeaseOwner(leaseId)
    const entry = watched.get(cwd)
    if (!entry?.leases.delete(leaseId)) return
    if (entry.leases.size === 0) closeEntry(cwd, entry)
  }

  const closeWorktreeWatch = (cwd: string): void => {
    const target = resolve(cwd)
    for (const [key, entry] of watched) {
      if (key === cwd || resolve(key) === target) {
        closeEntry(key, entry)
      }
    }
  }

  return { watchWorktree, unwatchWorktree, closeWorktreeWatch }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
