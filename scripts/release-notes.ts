/**
 * Validates and builds bilingual GitHub Release notes from `CHANGELOG.md` and `CHANGELOG.zh-CN.md`.
 * Used both locally (`bun run release:notes <version> --check-package`) and as a hard gate in
 * `.github/workflows/release.yml` so no release ships without bilingual changelog entries.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/
const ROOT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)))

export interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

export function normalizeVersion(input: string): string {
  const trimmed = input.trim().replace(/^v/, '')
  if (!SEMVER_RE.test(trimmed)) {
    throw new Error(`Invalid semantic version "${input}". Expected format like 0.0.5 or v0.0.5-beta.1.`)
  }
  return trimmed
}

export function parseSemver(input: string): ParsedSemver | null {
  const match = input.trim().replace(/^v/, '').match(SEMVER_RE)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : []
  }
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return a.localeCompare(b)
  if (pa.major !== pb.major) return pa.major - pb.major
  if (pa.minor !== pb.minor) return pa.minor - pb.minor
  if (pa.patch !== pb.patch) return pa.patch - pb.patch
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0
  if (pa.prerelease.length === 0) return 1
  if (pb.prerelease.length === 0) return -1
  const len = Math.max(pa.prerelease.length, pb.prerelease.length)
  for (let i = 0; i < len; i++) {
    const idA = pa.prerelease[i]
    const idB = pb.prerelease[i]
    if (idA === undefined) return -1
    if (idB === undefined) return 1
    if (idA === idB) continue
    const numA = /^\d+$/.test(idA)
    const numB = /^\d+$/.test(idB)
    if (numA && numB) return Number(idA) - Number(idB)
    if (numA) return -1
    if (numB) return 1
    return idA.localeCompare(idB)
  }
  return 0
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function hasMeaningfulChangelogContent(body: string): boolean {
  const withoutComments = body.replace(/<!--[\s\S]*?-->/g, '')
  for (const rawLine of withoutComments.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^#{1,6}\s+/.test(line)) continue
    if (/^[-*_]{3,}$/.test(line)) continue
    return true
  }
  return false
}

/**
 * Extracts the body under `## [<version>]` from a Keep a Changelog file, returning `null` if the
 * heading is missing or contains no real user-facing items.
 */
export function extractChangelogSection(markdown: string, version: string): string | null {
  const lines = markdown.split(/\r?\n/)
  const targetRe = new RegExp(`^## \\[${escapeRegExp(version)}\\](?:\\s.*)?$`)
  const startIndex = lines.findIndex((line) => targetRe.test(line.trim()))
  if (startIndex < 0) return null

  const collected: string[] = []
  for (let i = startIndex + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (/^## \[/.test(trimmed) || /^\[[^\]]+\]:\s+\S+/.test(trimmed)) break
    collected.push(lines[i])
  }

  const body = collected.join('\n').trim()
  return hasMeaningfulChangelogContent(body) ? body : null
}

export function findPreviousTag(version: string, tags: readonly string[]): string | null {
  const normalized = normalizeVersion(version)
  let best: string | null = null
  for (const raw of tags) {
    const tag = raw.trim()
    if (!tag.startsWith('v')) continue
    const parsed = parseSemver(tag)
    if (!parsed) continue
    if (compareSemver(tag, normalized) >= 0) continue
    if (!best || compareSemver(tag, best) > 0) best = tag
  }
  return best
}

export function parseGitHubRepo(remoteUrl: string): string | null {
  const match = remoteUrl.trim().match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?$/i)
  return match?.[1] ?? null
}

export function buildBilingualReleaseNotes(params: {
  version: string
  enBody: string
  zhBody: string
  repo?: string | null
  previousTag?: string | null
}): string {
  const version = normalizeVersion(params.version)
  const sections = [
    `## What's New\n\n${params.enBody.trim()}`,
    `## 更新内容\n\n${params.zhBody.trim()}`
  ]
  if (params.repo && params.previousTag) {
    sections.push(`**Full Changelog**: https://github.com/${params.repo}/compare/${params.previousTag}...v${version}`)
  }
  return `${sections.join('\n\n---\n\n')}\n`
}

export function listGitTags(cwd = ROOT_DIR): string[] {
  try {
    const output = execFileSync('git', ['tag', '--list', 'v*', '--sort=-v:refname'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
    return output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  } catch {
    return []
  }
}

export function detectGitHubRepo(cwd = ROOT_DIR): string | null {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY.trim()
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
    return parseGitHubRepo(url)
  } catch {
    return null
  }
}

export function generateReleaseNotesFromDir(options: {
  rootDir?: string
  version: string
  repo?: string | null
  checkPackage?: boolean
  previousTag?: string | null
}): string {
  const rootDir = options.rootDir ?? ROOT_DIR
  const version = normalizeVersion(options.version)

  if (options.checkPackage) {
    const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8')) as { version?: string }
    if (pkg.version !== version) {
      throw new Error(
        `package.json version (${pkg.version ?? 'missing'}) does not match release version (${version}).`
      )
    }
  }

  const enPath = resolve(rootDir, 'CHANGELOG.md')
  const zhPath = resolve(rootDir, 'CHANGELOG.zh-CN.md')
  const enMarkdown = readFileSync(enPath, 'utf8')
  const zhMarkdown = readFileSync(zhPath, 'utf8')

  const enBody = extractChangelogSection(enMarkdown, version)
  if (!enBody) {
    throw new Error(`CHANGELOG.md is missing a non-empty "## [${version}]" section.`)
  }
  const zhBody = extractChangelogSection(zhMarkdown, version)
  if (!zhBody) {
    throw new Error(`CHANGELOG.zh-CN.md is missing a non-empty "## [${version}]" section.`)
  }

  const previousTag =
    options.previousTag !== undefined ? options.previousTag : findPreviousTag(version, listGitTags(rootDir))
  const repo = options.repo !== undefined ? options.repo : detectGitHubRepo(rootDir)

  return buildBilingualReleaseNotes({ version, enBody, zhBody, repo, previousTag })
}

function runCli(argv: string[]): void {
  let versionArg = ''
  let outFile: string | null = null
  let repo: string | undefined
  let checkPackage = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--check-package') {
      checkPackage = true
    } else if (arg === '--out') {
      outFile = argv[++i] ?? null
      if (!outFile) throw new Error('--out requires a file path')
    } else if (arg === '--repo') {
      repo = argv[++i]
      if (!repo) throw new Error('--repo requires owner/name')
    } else if (!arg.startsWith('-') && !versionArg) {
      versionArg = arg
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  if (!versionArg) {
    throw new Error('Usage: bun scripts/release-notes.ts <version> [--check-package] [--repo owner/repo] [--out file]')
  }

  const notes = generateReleaseNotesFromDir({
    version: versionArg,
    checkPackage,
    ...(repo !== undefined ? { repo } : {})
  })

  if (outFile) {
    writeFileSync(resolve(outFile), notes, 'utf8')
  } else {
    process.stdout.write(notes)
  }
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
  try {
    runCli(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
