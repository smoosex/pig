/**
 * Main-process updater backed by GitHub Releases + `SHA256SUMS.txt` verification.
 * Checks stable releases only (with ETag caching), never downloads without explicit user action,
 * verifies SHA-256 on download and again before launch, opens verified `.dmg` on macOS, and arms
 * verified NSIS `.exe` launch after graceful `before-quit` teardown on Windows.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, readdir, realpath, rename, rm } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import {
  UPDATE_GITHUB_REPO,
  UPDATE_RELEASES_API_URL,
  UPDATE_RELEASES_PAGE_URL,
  isAllowedDownloadRedirectUrl,
  isAllowedReleaseDownloadUrl,
  isAllowedReleasePageUrl,
  isNewerStableVersion,
  parseBilingualReleaseBody,
  parseSha256Sums,
  parseStableSemver,
  resolveInstallMode,
  selectPlatformAsset,
  type RawGitHubRelease,
  type UpdatePreferences,
  type UpdateReleaseInfo,
  type UpdateState
} from '../../shared/updater'
import { pigPath } from '../pig-dir'
import { loadUpdatePreferences, updateUpdatePreferences } from './settings'

const execFileAsync = promisify(execFile)

const INITIAL_CHECK_DELAY_MS = 12_000
const CLEANUP_DELAY_MS = 1_500
const HDIUTIL_TIMEOUT_MS = 10_000
const PERIODIC_CHECK_INTERVAL_MS = 8 * 60 * 60 * 1000
const CHECK_TIMEOUT_MS = 15_000
const CHECKSUM_TIMEOUT_MS = 15_000
const MAX_REDIRECTS = 5
const MAX_CHECKSUM_BYTES = 256 * 1024
const MAX_INSTALLER_BYTES = 2 * 1024 * 1024 * 1024
const PROGRESS_EMIT_INTERVAL_MS = 120

export type UpdaterFetch = (input: string | URL, init?: RequestInit) => Promise<Response>

export interface MountedDiskImage {
  imagePath: string
  mountPoints: string[]
}

export interface UpdaterServiceOptions {
  currentVersion: string
  platform?: NodeJS.Platform
  arch?: string
  execPath?: string
  repo?: string
  apiUrl?: string
  updatesDir?: () => string
  fetchImpl?: UpdaterFetch
  loadPreferences?: () => Promise<UpdatePreferences>
  savePreferences?: (patch: Partial<UpdatePreferences>) => Promise<UpdatePreferences>
  openExternal?: (url: string) => Promise<void>
  spawnInstaller?: (filePath: string, mode: 'windows-nsis' | 'macos-dmg') => void
  listMountedImages?: () => Promise<MountedDiskImage[]>
  detachMountPoint?: (mountPoint: string) => Promise<boolean>
  confirmQuitForUpdate?: () => Promise<boolean>
  requestAppQuit?: () => void
  onStateChanged?: (state: UpdateState) => void
}

/** Parses `hdiutil info` stdout into mounted disk image records (`image-path` + `/Volumes/...` mount points). */
export function parseHdiutilInfo(stdout: string): MountedDiskImage[] {
  const results: MountedDiskImage[] = []
  const blocks = stdout.split(/^={10,}\s*$/m)
  for (const block of blocks) {
    const pathMatch = block.match(/^image-path\s*:\s*(.+)$/m)
    if (!pathMatch) continue
    const imagePath = pathMatch[1].trim()
    if (!imagePath) continue
    const mountPoints: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (!line.startsWith('/dev/')) continue
      const cols = line.split('\t')
      const mount = cols[2]?.trim()
      if (mount && mount.startsWith('/Volumes/')) mountPoints.push(mount)
    }
    results.push({ imagePath, mountPoints })
  }
  return results
}

async function defaultListMountedImages(): Promise<MountedDiskImage[]> {
  try {
    const { stdout } = await execFileAsync('hdiutil', ['info'], {
      timeout: HDIUTIL_TIMEOUT_MS,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024
    })
    return parseHdiutilInfo(stdout)
  } catch {
    return []
  }
}

async function defaultDetachMountPoint(mountPoint: string): Promise<boolean> {
  try {
    await execFileAsync('hdiutil', ['detach', mountPoint], {
      timeout: HDIUTIL_TIMEOUT_MS,
      encoding: 'utf8'
    })
    return true
  } catch {
    return false
  }
}

function isPathInside(target: string, parentDir: string): boolean {
  const normalizedParent = parentDir.endsWith(sep) ? parentDir : `${parentDir}${sep}`
  return target === parentDir || target.startsWith(normalizedParent)
}

export const WINDOWS_NSIS_UPDATE_ARGS = ['/S', '--updated', '--force-run'] as const

function defaultSpawnInstaller(filePath: string, mode: 'windows-nsis' | 'macos-dmg'): void {
  const child = mode === 'macos-dmg'
    ? spawn('/usr/bin/open', [filePath], { detached: true, stdio: 'ignore' })
    : spawn(filePath, [...WINDOWS_NSIS_UPDATE_ARGS], { detached: true, stdio: 'ignore', windowsHide: true })
  child.unref()
}

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError')
}

async function computeFileSha256(filePath: string): Promise<string> {
  const info = await lstat(filePath)
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error('Downloaded update file is missing or invalid')
  }
  return new Promise<string>((resolveHash, rejectHash) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', rejectHash)
    stream.on('end', () => resolveHash(hash.digest('hex').toLowerCase()))
  })
}

async function fetchWithValidatedRedirects(
  fetchImpl: UpdaterFetch,
  initialUrl: string,
  options: {
    repo: string
    signal?: AbortSignal
    headers?: Record<string, string>
  }
): Promise<Response> {
  if (!isAllowedReleaseDownloadUrl(initialUrl, options.repo)) {
    throw new Error('Blocked untrusted update download URL')
  }
  let currentUrl = initialUrl
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchImpl(currentUrl, {
      redirect: 'manual',
      signal: options.signal,
      headers: options.headers
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) throw new Error(`Update download redirect (${response.status}) missing Location header`)
      const nextUrl = new URL(location, currentUrl).toString()
      if (!isAllowedDownloadRedirectUrl(nextUrl)) {
        throw new Error('Blocked redirect to untrusted download host')
      }
      currentUrl = nextUrl
      continue
    }
    return response
  }
  throw new Error('Too many redirects while downloading update')
}

export class AppUpdaterService {
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly repo: string
  private readonly apiUrl: string
  private readonly updatesDir: () => string
  private readonly fetchImpl: UpdaterFetch
  private readonly loadPrefs: () => Promise<UpdatePreferences>
  private readonly savePrefs: (patch: Partial<UpdatePreferences>) => Promise<UpdatePreferences>

  private state: UpdateState
  private prefsLoaded = false
  private etag: string | null = null
  private cachedRelease: UpdateReleaseInfo | null = null
  private verifiedSha256: string | null = null
  private pendingInstaller: { mode: 'windows-nsis' | 'macos-dmg'; filePath: string } | null = null
  private checkInFlight: Promise<UpdateState> | null = null
  private downloadAbort: AbortController | null = null
  private cleanupTimer: NodeJS.Timeout | null = null
  private initialTimer: NodeJS.Timeout | null = null
  private periodicTimer: NodeJS.Timeout | null = null
  private disposed = false

  constructor(private readonly options: UpdaterServiceOptions) {
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
    this.repo = options.repo ?? UPDATE_GITHUB_REPO
    this.apiUrl = options.apiUrl ?? UPDATE_RELEASES_API_URL
    this.updatesDir = options.updatesDir ?? (() => pigPath('updates'))
    this.fetchImpl = options.fetchImpl ?? fetch
    this.loadPrefs = options.loadPreferences ?? loadUpdatePreferences
    this.savePrefs = options.savePreferences ?? updateUpdatePreferences

    this.state = {
      currentVersion: options.currentVersion,
      installMode: resolveInstallMode(this.platform, false),
      status: 'idle',
      release: null,
      progress: null,
      downloadedPath: null,
      checkedAt: null,
      error: null,
      preferences: { autoCheck: true, skippedVersion: null }
    }
  }

  private snapshot(): UpdateState {
    return {
      ...this.state,
      preferences: { ...this.state.preferences },
      ...(this.state.progress ? { progress: { ...this.state.progress } } : {})
    }
  }

  private setState(patch: Partial<UpdateState>): UpdateState {
    this.state = { ...this.state, ...patch }
    const next = this.snapshot()
    this.options.onStateChanged?.(next)
    return next
  }

  private async ensurePreferences(): Promise<UpdatePreferences> {
    if (!this.prefsLoaded) {
      this.prefsLoaded = true
      const loaded = await this.loadPrefs()
      this.state = { ...this.state, preferences: loaded }
    }
    return this.state.preferences
  }

  async getState(): Promise<UpdateState> {
    await this.ensurePreferences()
    return this.snapshot()
  }

  startBackgroundChecks(): void {
    if (this.disposed) return
    if (!this.cleanupTimer) {
      this.cleanupTimer = setTimeout(() => {
        this.cleanupTimer = null
        if (!this.disposed) void this.cleanupInstalledUpdates()
      }, CLEANUP_DELAY_MS)
      this.cleanupTimer.unref?.()
    }
    if (this.initialTimer || this.periodicTimer) return
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null
      void this.runBackgroundCheckIfEnabled()
      if (this.disposed) return
      this.periodicTimer = setInterval(() => {
        void this.runBackgroundCheckIfEnabled()
      }, PERIODIC_CHECK_INTERVAL_MS)
      this.periodicTimer.unref?.()
    }, INITIAL_CHECK_DELAY_MS)
    this.initialTimer.unref?.()
  }

  /**
   * Post-update cleanup on launch of a newer version: on macOS gently detaches any mounted DMG
   * whose `image-path` belongs to `$PIG_DIR/updates/<ver>` (`ver <= currentVersion`, unless the app
   * itself is running from inside that volume), then removes installed/stale version caches to free disk.
   */
  async cleanupInstalledUpdates(): Promise<{ detached: string[]; removedVersions: string[] }> {
    const detached: string[] = []
    const removedVersions: string[] = []
    const rootDir = resolve(this.updatesDir())

    let entries: string[]
    try {
      entries = await readdir(rootDir)
    } catch {
      return { detached, removedVersions }
    }

    const candidates = entries.filter(
      (name) => parseStableSemver(name) !== null && !isNewerStableVersion(name, this.options.currentVersion)
    )
    if (candidates.length === 0) return { detached, removedVersions }

    const busyVersions = new Set<string>()
    const realRoot = await realpath(rootDir).catch(() => rootDir)
    const execPath = this.options.execPath ?? process.execPath

    if (this.platform === 'darwin') {
      const listImages = this.options.listMountedImages ?? defaultListMountedImages
      const detach = this.options.detachMountPoint ?? defaultDetachMountPoint
      const mounted = await listImages()

      for (const version of candidates) {
        const versionRealDir = await realpath(join(rootDir, version)).catch(() => join(realRoot, version))
        for (const image of mounted) {
          const realImage = await realpath(image.imagePath).catch(() => resolve(image.imagePath))
          if (!isPathInside(realImage, versionRealDir)) continue
          // Never eject a DMG if the user launched Pig directly from inside that mounted volume.
          if (image.mountPoints.some((mp) => isPathInside(execPath, mp))) {
            busyVersions.add(version)
            continue
          }
          for (const mountPoint of image.mountPoints) {
            const ok = await detach(mountPoint)
            if (ok) detached.push(mountPoint)
            else busyVersions.add(version)
          }
        }
      }
    }

    for (const version of candidates) {
      if (busyVersions.has(version)) continue
      try {
        await rm(join(rootDir, version), { recursive: true, force: true })
        removedVersions.push(version)
      } catch {
        // Leave intact if still locked by the OS; next launch will clean it up.
      }
    }

    return { detached, removedVersions }
  }

  private async runBackgroundCheckIfEnabled(): Promise<void> {
    if (this.disposed) return
    const prefs = await this.ensurePreferences()
    if (!prefs.autoCheck) return
    await this.check(false)
  }

  async check(manual = false): Promise<UpdateState> {
    await this.ensurePreferences()
    if (
      this.state.status === 'downloading' ||
      this.state.status === 'verifying' ||
      this.state.status === 'installing'
    ) {
      return this.snapshot()
    }
    if (this.checkInFlight) return this.checkInFlight

    const run = this.performCheck(manual).finally(() => {
      if (this.checkInFlight === run) this.checkInFlight = null
    })
    this.checkInFlight = run
    return run
  }

  private async performCheck(manual: boolean): Promise<UpdateState> {
    const prevStatus = this.state.status
    const prevRelease = this.state.release
    const prevDownloadedPath = this.state.downloadedPath
    const prevError = this.state.error

    if (manual) {
      this.setState({ status: 'checking', error: null })
    }

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS)
    timeout.unref?.()

    try {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Pig/${this.options.currentVersion}`
      }
      if (this.etag) headers['If-None-Match'] = this.etag

      const response = await this.fetchImpl(this.apiUrl, { headers, signal: controller.signal })

      let releaseInfo: UpdateReleaseInfo | null = null
      if (response.status === 304) {
        releaseInfo = this.cachedRelease
      } else if (response.status === 404) {
        releaseInfo = null
      } else if (!response.ok) {
        if (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') {
          throw new Error('GitHub API rate limit reached. Please try again later.')
        }
        throw new Error(`Update check failed (HTTP ${response.status})`)
      } else {
        const nextEtag = response.headers.get('etag')
        if (nextEtag) this.etag = nextEtag
        const payload = (await response.json()) as RawGitHubRelease | null
        releaseInfo = this.parseRelease(payload)
        this.cachedRelease = releaseInfo
      }

      const checkedAt = Date.now()
      if (!releaseInfo || !isNewerStableVersion(releaseInfo.version, this.options.currentVersion)) {
        this.verifiedSha256 = null
        return this.setState({
          status: 'up-to-date',
          installMode: resolveInstallMode(this.platform, false),
          release: null,
          progress: null,
          downloadedPath: null,
          checkedAt,
          error: null
        })
      }

      const installMode = resolveInstallMode(this.platform, Boolean(releaseInfo.asset && releaseInfo.checksumUrl))
      const stillDownloaded =
        prevStatus === 'downloaded' &&
        prevRelease?.version === releaseInfo.version &&
        Boolean(prevDownloadedPath && this.verifiedSha256)

      if (!stillDownloaded) this.verifiedSha256 = null

      return this.setState({
        status: stillDownloaded ? 'downloaded' : 'available',
        installMode,
        release: releaseInfo,
        progress: null,
        downloadedPath: stillDownloaded ? prevDownloadedPath : null,
        checkedAt,
        error: null
      })
    } catch (error) {
      if (!manual) {
        return this.snapshot()
      }
      const message = isAbortError(error)
        ? 'Update check timed out'
        : error instanceof Error
          ? error.message
          : String(error)
      return this.setState({
        status: prevRelease ? prevStatus : 'error',
        error: message,
        checkedAt: Date.now()
      })
    } finally {
      clearTimeout(timeout)
      if (!manual && this.state.status === 'checking') {
        this.setState({ status: prevStatus, error: prevError })
      }
    }
  }

  private parseRelease(payload: RawGitHubRelease | null): UpdateReleaseInfo | null {
    if (!payload || typeof payload !== 'object') return null
    if (payload.draft === true || payload.prerelease === true) return null
    const tag = typeof payload.tag_name === 'string' ? payload.tag_name.trim() : ''
    const version = tag.replace(/^v/, '')
    if (!parseStableSemver(version)) return null

    const rawUrl = typeof payload.html_url === 'string' ? payload.html_url.trim() : ''
    const releaseUrl = isAllowedReleasePageUrl(rawUrl, this.repo) ? rawUrl : UPDATE_RELEASES_PAGE_URL
    const publishedAt = typeof payload.published_at === 'string' && payload.published_at ? payload.published_at : null
    const body = typeof payload.body === 'string' ? payload.body : ''
    const notes = parseBilingualReleaseBody(body)
    const { asset, checksumUrl } = selectPlatformAsset(payload.assets, this.platform, this.arch, this.repo)

    return {
      version,
      tag,
      publishedAt,
      releaseUrl,
      notes,
      asset,
      checksumUrl
    }
  }

  async download(): Promise<UpdateState> {
    await this.ensurePreferences()
    if (this.state.status === 'downloading' || this.state.status === 'verifying' || this.state.status === 'installing') {
      return this.snapshot()
    }
    const release = this.state.release
    if (!release) throw new Error('No update is currently available')
    if (!release.asset || !release.checksumUrl) {
      throw new Error('No verified installer asset is available for this platform')
    }
    const asset = release.asset
    if (basename(asset.name) !== asset.name || asset.name.includes('..')) {
      throw new Error('Invalid update asset filename')
    }

    const abort = new AbortController()
    this.downloadAbort = abort
    this.setState({
      status: 'downloading',
      progress: { transferred: 0, total: asset.size, percent: 0 },
      error: null
    })

    const rootDir = resolve(this.updatesDir())
    const versionDir = resolve(rootDir, release.version)
    const finalPath = resolve(versionDir, asset.name)
    const partPath = `${finalPath}.part`

    try {
      const expectedSha = await this.fetchExpectedSha256(release.checksumUrl, asset.name, abort.signal)

      // Reuse an already-downloaded file on disk if it still matches the official SHA-256.
      const existingSha = await computeFileSha256(finalPath).catch(() => null)
      if (existingSha && existingSha === expectedSha) {
        this.verifiedSha256 = expectedSha
        return this.setState({
          status: 'downloaded',
          progress: { transferred: asset.size, total: asset.size, percent: 100 },
          downloadedPath: finalPath,
          error: null
        })
      }

      await mkdir(versionDir, { recursive: true, mode: 0o700 })
      const response = await fetchWithValidatedRedirects(this.fetchImpl, asset.downloadUrl, {
        repo: this.repo,
        signal: abort.signal,
        headers: { 'User-Agent': `Pig/${this.options.currentVersion}` }
      })
      if (!response.ok || !response.body) {
        throw new Error(`Update download failed (HTTP ${response.status})`)
      }

      const headerLen = Number(response.headers.get('content-length') ?? 0)
      const total = Number.isFinite(headerLen) && headerLen > 0 ? headerLen : asset.size
      if (total > MAX_INSTALLER_BYTES) {
        throw new Error('Update installer exceeds maximum allowed size')
      }

      const hash = createHash('sha256')
      const fileStream = createWriteStream(partPath, { mode: 0o600 })
      const reader = response.body.getReader()
      let transferred = 0
      let lastEmitAt = 0

      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value || value.byteLength === 0) continue
          transferred += value.byteLength
          if (transferred > MAX_INSTALLER_BYTES) {
            throw new Error('Update installer exceeds maximum allowed size')
          }
          hash.update(value)
          if (!fileStream.write(value)) {
            await new Promise<void>((res, rej) => {
              const onDrain = () => { cleanup(); res() }
              const onErr = (err: Error) => { cleanup(); rej(err) }
              const cleanup = () => {
                fileStream.off('drain', onDrain)
                fileStream.off('error', onErr)
              }
              fileStream.on('drain', onDrain)
              fileStream.on('error', onErr)
            })
          }
          const now = Date.now()
          if (now - lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS) {
            lastEmitAt = now
            const percent = total > 0 ? Math.min(99, Math.round((transferred / total) * 100)) : 0
            this.setState({ progress: { transferred, total, percent } })
          }
        }
        await new Promise<void>((res, rej) => {
          fileStream.once('error', rej)
          fileStream.end(() => res())
        })
      } catch (streamError) {
        fileStream.destroy()
        await rm(partPath, { force: true }).catch(() => {})
        throw streamError
      }

      this.setState({
        status: 'verifying',
        progress: { transferred, total: total || transferred, percent: 100 }
      })

      const actualSha = hash.digest('hex').toLowerCase()
      if (actualSha !== expectedSha) {
        await rm(partPath, { force: true }).catch(() => {})
        throw new Error('Checksum verification failed for the downloaded update')
      }

      await rename(partPath, finalPath)
      this.verifiedSha256 = expectedSha
      void this.pruneOldVersions(rootDir, release.version)

      return this.setState({
        status: 'downloaded',
        progress: { transferred, total: total || transferred, percent: 100 },
        downloadedPath: finalPath,
        error: null
      })
    } catch (error) {
      await rm(partPath, { force: true }).catch(() => {})
      if (abort.signal.aborted || isAbortError(error)) {
        return this.setState({
          status: 'available',
          progress: null,
          error: null
        })
      }
      return this.setState({
        status: 'available',
        progress: null,
        error: error instanceof Error ? error.message : String(error)
      })
    } finally {
      if (this.downloadAbort === abort) this.downloadAbort = null
    }
  }

  private async fetchExpectedSha256(checksumUrl: string, assetName: string, signal: AbortSignal): Promise<string> {
    const timeoutController = new AbortController()
    const onAbort = () => timeoutController.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => timeoutController.abort(), CHECKSUM_TIMEOUT_MS)
    timer.unref?.()
    try {
      const response = await fetchWithValidatedRedirects(this.fetchImpl, checksumUrl, {
        repo: this.repo,
        signal: timeoutController.signal,
        headers: { 'User-Agent': `Pig/${this.options.currentVersion}` }
      })
      if (!response.ok) {
        throw new Error(`Could not fetch SHA256SUMS.txt (HTTP ${response.status})`)
      }
      const text = await response.text()
      if (Buffer.byteLength(text, 'utf8') > MAX_CHECKSUM_BYTES) {
        throw new Error('SHA256SUMS.txt exceeds maximum allowed size')
      }
      const sums = parseSha256Sums(text)
      const expected = sums.get(assetName)
      if (!expected) {
        throw new Error(`SHA256SUMS.txt does not contain an entry for ${assetName}`)
      }
      return expected
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
  }

  private async pruneOldVersions(rootDir: string, keepVersion: string): Promise<void> {
    try {
      const entries = await readdir(rootDir)
      await Promise.allSettled(
        entries
          .filter((entry) => entry !== keepVersion)
          .map((entry) => rm(join(rootDir, entry), { recursive: true, force: true }))
      )
    } catch {
      // Best-effort cleanup of older update caches.
    }
  }

  async cancelDownload(): Promise<UpdateState> {
    if (this.downloadAbort) {
      this.downloadAbort.abort()
      this.downloadAbort = null
    }
    if (this.state.status === 'downloading' || this.state.status === 'verifying') {
      return this.setState({ status: 'available', progress: null, error: null })
    }
    return this.snapshot()
  }

  async install(): Promise<void> {
    const release = this.state.release
    if (!release) throw new Error('No update is available to install')

    if (this.state.installMode === 'external') {
      await this.openReleasePage()
      return
    }

    const filePath = this.state.downloadedPath
    const expectedSha = this.verifiedSha256
    if (this.state.status !== 'downloaded' || !filePath || !expectedSha) {
      throw new Error('Update package must be downloaded and verified before installing')
    }

    // Defense-in-depth re-hash immediately before execution/opening to prevent TOCTOU tampering.
    const actualSha = await computeFileSha256(filePath)
    if (actualSha !== expectedSha) {
      this.verifiedSha256 = null
      this.setState({
        status: 'available',
        downloadedPath: null,
        error: 'Downloaded update file changed on disk; please download it again'
      })
      throw new Error('Downloaded update file failed integrity check')
    }

    if (this.state.installMode === 'macos-dmg' || this.state.installMode === 'windows-nsis') {
      if (this.options.confirmQuitForUpdate) {
        const confirmed = await this.options.confirmQuitForUpdate()
        if (!confirmed) return
      }
      this.pendingInstaller = { mode: this.state.installMode, filePath }
      this.setState({ status: 'installing', error: null })
      this.options.requestAppQuit?.()
    }
  }

  /**
   * Launches the verified installer (Windows NSIS `.exe` or macOS `/usr/bin/open <dmg>`) right
   * before `app.exit(0)` once `before-quit` has closed all sessions and released `/Applications/Pig.app`.
   */
  launchPendingInstaller(): boolean {
    const target = this.pendingInstaller
    if (!target) return false
    this.pendingInstaller = null
    try {
      ;(this.options.spawnInstaller ?? defaultSpawnInstaller)(target.filePath, target.mode)
      return true
    } catch (error) {
      console.error('Could not launch update installer:', error)
      return false
    }
  }

  async openReleasePage(): Promise<void> {
    const target = this.state.release?.releaseUrl ?? UPDATE_RELEASES_PAGE_URL
    if (!isAllowedReleasePageUrl(target, this.repo)) {
      throw new Error('Blocked untrusted release page URL')
    }
    const openExternal = this.options.openExternal
    if (!openExternal) throw new Error('Opening external URLs is unavailable')
    await openExternal(target)
  }

  async setAutoCheck(enabled: boolean): Promise<UpdateState> {
    const preferences = await this.savePrefs({ autoCheck: Boolean(enabled) })
    this.prefsLoaded = true
    return this.setState({ preferences })
  }

  async skipVersion(version: string | null): Promise<UpdateState> {
    if (version !== null && !parseStableSemver(version)) {
      throw new Error('Invalid version to skip')
    }
    const normalized = version ? version.trim().replace(/^v/, '') : null
    const preferences = await this.savePrefs({ skippedVersion: normalized })
    this.prefsLoaded = true
    return this.setState({ preferences })
  }

  shutdown(): void {
    this.disposed = true
    if (this.cleanupTimer) {
      clearTimeout(this.cleanupTimer)
      this.cleanupTimer = null
    }
    if (this.initialTimer) {
      clearTimeout(this.initialTimer)
      this.initialTimer = null
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer)
      this.periodicTimer = null
    }
    if (this.downloadAbort) {
      this.downloadAbort.abort()
      this.downloadAbort = null
    }
  }
}
