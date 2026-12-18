/**
 * Cross-process contract and pure helpers for Pig's GitHub Releases updater.
 * Checks stable releases only (no prereleases), extracts localized bilingual release notes,
 * selects the matching OS/architecture installer, and validates trusted GitHub URLs + SHA-256 sums.
 */
export const UPDATE_GITHUB_REPO = 'smoosex/pig'
export const UPDATE_RELEASES_API_URL = `https://api.github.com/repos/${UPDATE_GITHUB_REPO}/releases/latest`
export const UPDATE_RELEASES_PAGE_URL = `https://github.com/${UPDATE_GITHUB_REPO}/releases`

const STABLE_SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/
const SHA256_LINE_RE = /^([a-f0-9]{64})\s+\*?(.+)$/i

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
])

export type UpdateInstallMode = 'windows-nsis' | 'macos-dmg' | 'external'

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'downloaded'
  | 'installing'
  | 'error'

export interface UpdateAssetInfo {
  name: string
  downloadUrl: string
  size: number
}

export interface UpdateReleaseNotes {
  en: string
  zh: string
  raw: string
}

export interface UpdateReleaseInfo {
  version: string
  tag: string
  publishedAt: string | null
  releaseUrl: string
  notes: UpdateReleaseNotes
  asset: UpdateAssetInfo | null
  checksumUrl: string | null
}

export interface UpdateProgress {
  transferred: number
  total: number
  percent: number
}

export interface UpdatePreferences {
  autoCheck: boolean
  skippedVersion: string | null
}

export interface UpdateState {
  currentVersion: string
  installMode: UpdateInstallMode
  status: UpdateStatus
  release: UpdateReleaseInfo | null
  progress: UpdateProgress | null
  downloadedPath: string | null
  checkedAt: number | null
  error: string | null
  preferences: UpdatePreferences
}

export interface UpdaterApi {
  getState: () => Promise<UpdateState>
  check: (manual?: boolean) => Promise<UpdateState>
  download: () => Promise<UpdateState>
  cancelDownload: () => Promise<UpdateState>
  install: () => Promise<void>
  openReleasePage: () => Promise<void>
  setAutoCheck: (enabled: boolean) => Promise<UpdateState>
  skipVersion: (version: string | null) => Promise<UpdateState>
  onStateChanged: (listener: (state: UpdateState) => void) => () => void
}

export interface RawGitHubAsset {
  name?: unknown
  browser_download_url?: unknown
  size?: unknown
}

export interface RawGitHubRelease {
  tag_name?: unknown
  html_url?: unknown
  published_at?: unknown
  body?: unknown
  draft?: unknown
  prerelease?: unknown
  assets?: unknown
}

export function parseStableSemver(input: string): [number, number, number] | null {
  const cleaned = input.trim().replace(/^v/, '')
  const match = cleaned.match(STABLE_SEMVER_RE)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/**
 * Compares a candidate release version against the installed app version.
 * Only stable `X.Y.Z` versions qualify as updates; prereleases (`-beta.1`, etc.) return false.
 */
export function isNewerStableVersion(candidate: string, current: string): boolean {
  const next = parseStableSemver(candidate)
  if (!next) return false
  // Strip any local prerelease suffix on current version so a dev/prerelease build still upgrades to stable.
  const currentBase = current.trim().replace(/^v/, '').split('-')[0] ?? ''
  const cur = parseStableSemver(currentBase)
  if (!cur) return false
  if (next[0] !== cur[0]) return next[0] > cur[0]
  if (next[1] !== cur[1]) return next[1] > cur[1]
  if (next[2] !== cur[2]) return next[2] > cur[2]
  return current.includes('-')
}

export function isAllowedReleasePageUrl(url: string, repo = UPDATE_GITHUB_REPO): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'github.com' &&
      parsed.pathname.toLowerCase().startsWith(`/${repo.toLowerCase()}/releases`)
  } catch {
    return false
  }
}

export function isAllowedReleaseDownloadUrl(url: string, repo = UPDATE_GITHUB_REPO): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'github.com' &&
      parsed.pathname.toLowerCase().startsWith(`/${repo.toLowerCase()}/releases/download/`)
  } catch {
    return false
  }
}

export function isAllowedDownloadRedirectUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

function stripDownloadsTail(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const cutoff = lines.findIndex((line) => /^#{2,3}\s+Downloads\s*$/i.test(line.trim()))
  const head = (cutoff >= 0 ? lines.slice(0, cutoff) : lines).join('\n')
  // Trim trailing dividers and `Full Changelog` line left before the Downloads section.
  return head
    .trimEnd()
    .replace(/(?:\n+---+\s*)+$/g, '')
    .replace(/(?:\n+---+\s*)?\n+\*\*Full Changelog\*\*:[^\n]*\s*$/i, '')
    .replace(/(?:\n+---+\s*)+$/g, '')
    .trim()
}

/**
 * Extracts English (`## What's New`) and Simplified Chinese (`## 更新内容`) sections from
 * Pig's bilingual GitHub Release body while stripping the Downloads footer.
 */
export function parseBilingualReleaseBody(body: string): UpdateReleaseNotes {
  const cleaned = stripDownloadsTail(body)
  if (!cleaned) return { en: '', zh: '', raw: '' }

  const lines = cleaned.split('\n')
  let active: 'en' | 'zh' | null = null
  const enLines: string[] = []
  const zhLines: string[] = []

  for (const line of lines) {
    const trimmed = line.trim()
    if (/^##\s+What's New\s*$/i.test(trimmed)) {
      active = 'en'
      continue
    }
    if (/^##\s+更新内容\s*$/.test(trimmed)) {
      active = 'zh'
      continue
    }
    if (active === 'en') enLines.push(line)
    else if (active === 'zh') zhLines.push(line)
  }

  const trimSection = (arr: string[]): string =>
    arr.join('\n').replace(/^(?:\s*---+\s*\n+)+/, '').replace(/(?:\n+\s*---+\s*)+$/, '').trim()

  const en = trimSection(enLines)
  const zh = trimSection(zhLines)
  return { en, zh, raw: cleaned }
}

export function localizedReleaseNotes(notes: UpdateReleaseNotes, locale: string): string {
  if (locale.toLowerCase().startsWith('zh')) return notes.zh || notes.en || notes.raw
  return notes.en || notes.zh || notes.raw
}

function assetPatternFor(platform: NodeJS.Platform, arch: string): RegExp | null {
  if (platform === 'darwin') {
    if (arch === 'arm64') return /^Pig-.*-arm64\.dmg$/i
    if (arch === 'x64') return /^Pig-.*-x64\.dmg$/i
    return null
  }
  if (platform === 'win32') {
    if (arch === 'arm64') return /^Pig-.*-win-arm64-setup\.exe$/i
    if (arch === 'x64') return /^Pig-.*-win-x64-setup\.exe$/i
    return null
  }
  return null
}

export function resolveInstallMode(platform: NodeJS.Platform, hasAsset: boolean): UpdateInstallMode {
  if (!hasAsset) return 'external'
  if (platform === 'win32') return 'windows-nsis'
  if (platform === 'darwin') return 'macos-dmg'
  return 'external'
}

export function selectPlatformAsset(
  rawAssets: unknown,
  platform: NodeJS.Platform,
  arch: string,
  repo = UPDATE_GITHUB_REPO
): { asset: UpdateAssetInfo | null; checksumUrl: string | null } {
  if (!Array.isArray(rawAssets)) return { asset: null, checksumUrl: null }
  const pattern = assetPatternFor(platform, arch)
  let asset: UpdateAssetInfo | null = null
  let checksumUrl: string | null = null

  for (const item of rawAssets) {
    if (!item || typeof item !== 'object') continue
    const rec = item as RawGitHubAsset
    const name = typeof rec.name === 'string' ? rec.name.trim() : ''
    const url = typeof rec.browser_download_url === 'string' ? rec.browser_download_url.trim() : ''
    const size = typeof rec.size === 'number' && Number.isFinite(rec.size) && rec.size >= 0 ? rec.size : 0
    if (!name || !isAllowedReleaseDownloadUrl(url, repo)) continue
    if (name === 'SHA256SUMS.txt') {
      checksumUrl = url
      continue
    }
    if (pattern && pattern.test(name) && !asset) {
      asset = { name, downloadUrl: url, size }
    }
  }

  return { asset, checksumUrl }
}

/** Parses standard `sha256sum` text (`<64-hex>  <filename>`) into a filename -> lowercase hex map. */
export function parseSha256Sums(content: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = line.match(SHA256_LINE_RE)
    if (!match) continue
    const hash = match[1].toLowerCase()
    const fileName = match[2].trim().replace(/^\.\//, '')
    if (fileName) map.set(fileName, hash)
  }
  return map
}

export function hasVisibleUpdate(state: Pick<UpdateState, 'status' | 'release' | 'preferences'>): boolean {
  if (!state.release) return false
  if (state.status !== 'available' && state.status !== 'downloaded') return false
  return state.preferences.skippedVersion !== state.release.version
}
