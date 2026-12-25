/** Measures and clears Electron/Chromium web & script disk caches while preserving sign-ins and site data. */
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserCacheClearResult, BrowserCacheStats } from '../../../shared/browser'

export interface CacheClearableSession {
  readonly storagePath?: string | null
  clearCache(): Promise<void>
  clearCodeCaches(options: { urls?: string[] }): Promise<void>
  clearStorageData?(options?: { storages?: string[] }): Promise<void>
}

interface MeasureFs {
  readdir: typeof readdir
  lstat: typeof lstat
}

export function isTransientCacheFsError(error: unknown, platform: NodeJS.Platform = process.platform): boolean {
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EBUSY') return true
  // On Windows NTFS, Chromium cache entries in STATUS_DELETE_PENDING map to EPERM during concurrent scans.
  return platform === 'win32' && code === 'EPERM'
}

function sessionCacheDirectories(storagePath: string, includeCacheStorage: boolean): string[] {
  const dirs = [
    join(storagePath, 'Cache'),
    join(storagePath, 'Code Cache')
  ]
  if (includeCacheStorage) {
    dirs.push(join(storagePath, 'Service Worker', 'CacheStorage'))
  }
  return dirs
}

export function browserCacheDirectories(userDataDir: string): string[] {
  return [
    ...sessionCacheDirectories(join(userDataDir, 'Partitions', 'pig-browser'), true),
    ...sessionCacheDirectories(userDataDir, false)
  ]
}

export async function measureDirectoryBytes(
  dir: string,
  options?: { platform?: NodeJS.Platform; fs?: MeasureFs }
): Promise<number> {
  const platform = options?.platform ?? process.platform
  const fsOps = options?.fs ?? { readdir, lstat }
  let entries
  try {
    entries = await fsOps.readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (isTransientCacheFsError(error, platform)) return 0
    throw error
  }
  let total = 0
  for (const entry of entries) {
    // Never follow symlinks when walking cache trees.
    if (entry.isSymbolicLink()) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      total += await measureDirectoryBytes(full, options)
      continue
    }
    try {
      const info = await fsOps.lstat(full)
      if (info.isFile()) total += info.size
    } catch (error) {
      if (isTransientCacheFsError(error, platform)) continue
      throw error
    }
  }
  return total
}

export class BrowserCacheController {
  private clearing: Promise<BrowserCacheClearResult> | null = null

  constructor(
    private readonly userDataDir: () => string,
    private readonly browserSession: () => CacheClearableSession,
    private readonly defaultSession?: () => CacheClearableSession | undefined
  ) {}

  private cacheDirectories(): string[] {
    const browser = this.browserSession()
    const fallback = this.defaultSession?.()
    const userData = this.userDataDir()
    const browserRoot = browser.storagePath || join(userData, 'Partitions', 'pig-browser')
    const defaultRoot = fallback && fallback !== browser ? (fallback.storagePath || userData) : userData
    return [...new Set([
      ...sessionCacheDirectories(browserRoot, true),
      ...sessionCacheDirectories(defaultRoot, false)
    ])]
  }

  async getStats(): Promise<BrowserCacheStats> {
    const dirs = this.cacheDirectories()
    const sizes = await Promise.all(dirs.map((dir) => measureDirectoryBytes(dir)))
    return { bytes: sizes.reduce((sum, value) => sum + value, 0) }
  }

  clear(): Promise<BrowserCacheClearResult> {
    // Coalesce concurrent clicks so Chromium cache removal runs once cleanly.
    if (this.clearing) return this.clearing
    const run = this.performClear().finally(() => {
      if (this.clearing === run) this.clearing = null
    })
    this.clearing = run
    return run
  }

  private async performClear(): Promise<BrowserCacheClearResult> {
    const before = await this.getStats()
    const browser = this.browserSession()
    const fallback = this.defaultSession?.()
    const tasks: Array<Promise<void>> = [
      browser.clearCache(),
      browser.clearCodeCaches({})
    ]
    if (typeof browser.clearStorageData === 'function') {
      tasks.push(browser.clearStorageData({ storages: ['cachestorage'] }))
    }
    if (fallback && fallback !== browser) {
      tasks.push(fallback.clearCache(), fallback.clearCodeCaches({}))
    }
    const settled = await Promise.allSettled(tasks)
    const failure = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected')
    if (failure) throw failure.reason
    const after = await this.getStats()
    return {
      beforeBytes: before.bytes,
      afterBytes: after.bytes,
      freedBytes: Math.max(0, before.bytes - after.bytes)
    }
  }
}
