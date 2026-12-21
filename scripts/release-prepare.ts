/**
 * Prepares a release locally: bumps `package.json` version and promotes `## [Unreleased]` (or
 * generates a categorized draft from Conventional Commits since the previous tag) into
 * `## [<version>] - YYYY-MM-DD` in both `CHANGELOG.md` and `CHANGELOG.zh-CN.md`.
 * Never auto-commits, auto-tags, or auto-pushes.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  detectGitHubRepo,
  extractChangelogSection,
  findPreviousTag,
  listGitTags,
  normalizeVersion
} from './release-notes'

const ROOT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)))
const DEFAULT_REPO = 'smoosex/pig'

interface CommitBuckets {
  added: string[]
  improved: string[]
  fixed: string[]
}

function readCommitsSince(previousTag: string | null, cwd = ROOT_DIR): string[] {
  const range = previousTag ? `${previousTag}..HEAD` : 'HEAD'
  try {
    const output = execFileSync('git', ['log', '--no-merges', '--format=%s', range], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
    return output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  } catch {
    return []
  }
}

export function categorizeCommits(subjects: readonly string[]): CommitBuckets {
  const buckets: CommitBuckets = { added: [], improved: [], fixed: [] }
  for (const subject of subjects) {
    if (/^chore\(release\):/i.test(subject)) continue
    const match = subject.match(/^([a-z]+)(?:\(([^)]+)\))?!?:\s*(.+)$/i)
    if (!match) continue
    const type = match[1].toLowerCase()
    const scope = match[2]?.trim()
    const summary = match[3].trim()
    const entry = scope ? `**${scope}**: ${summary}` : summary
    if (type === 'feat') buckets.added.push(entry)
    else if (type === 'perf' || type === 'refactor') buckets.improved.push(entry)
    else if (type === 'fix') buckets.fixed.push(entry)
  }
  return buckets
}

export function formatDraftSection(buckets: CommitBuckets, lang: 'en' | 'zh'): string {
  const labels = lang === 'en'
    ? { added: 'Added', improved: 'Improved', fixed: 'Fixed', empty: 'Describe user-facing changes here.' }
    : { added: '新增', improved: '优化', fixed: '修复', empty: '请在此补充本版本的中文更新说明。' }

  const parts: string[] = []
  if (buckets.added.length > 0) {
    parts.push(`### ${labels.added}\n${buckets.added.map((item) => `- ${item}`).join('\n')}`)
  }
  if (buckets.improved.length > 0) {
    parts.push(`### ${labels.improved}\n${buckets.improved.map((item) => `- ${item}`).join('\n')}`)
  }
  if (buckets.fixed.length > 0) {
    parts.push(`### ${labels.fixed}\n${buckets.fixed.map((item) => `- ${item}`).join('\n')}`)
  }
  if (parts.length === 0) {
    parts.push(`### ${labels.added}\n- ${labels.empty}`)
  }
  return parts.join('\n\n')
}

/**
 * Promotes `## [Unreleased]` into `## [<version>] - <date>` (falling back to `fallbackBody` when
 * `[Unreleased]` is empty) and updates the Keep a Changelog compare link footer.
 */
export function promoteUnreleasedSection(
  markdown: string,
  version: string,
  date: string,
  options: { repo: string; previousTag: string | null; fallbackBody: string }
): string {
  const normalized = normalizeVersion(version)
  if (new RegExp(`^## \\[${normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`, 'm').test(markdown)) {
    throw new Error(`Changelog already contains a "## [${normalized}]" section.`)
  }

  const lines = markdown.split(/\r?\n/)
  const unreleasedIdx = lines.findIndex((line) => /^## \[Unreleased\]\s*$/.test(line.trim()))
  if (unreleasedIdx < 0) {
    throw new Error('Changelog is missing an "## [Unreleased]" heading.')
  }

  let nextHeadingIdx = lines.length
  for (let i = unreleasedIdx + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (/^## \[/.test(trimmed) || /^\[[^\]]+\]:\s+\S+/.test(trimmed)) {
      nextHeadingIdx = i
      break
    }
  }

  const promotedBody = extractChangelogSection(markdown, 'Unreleased') ?? options.fallbackBody.trim()
  const before = lines.slice(0, unreleasedIdx)
  const after = lines.slice(nextHeadingIdx)
  const inserted = [
    '## [Unreleased]',
    '',
    `## [${normalized}] - ${date}`,
    '',
    ...promotedBody.split('\n'),
    ''
  ]

  let updated = [...before, ...inserted, ...after].join('\n')
  const unreleasedLink = `[Unreleased]: https://github.com/${options.repo}/compare/v${normalized}...HEAD`
  const versionLink = options.previousTag
    ? `[${normalized}]: https://github.com/${options.repo}/compare/${options.previousTag}...v${normalized}`
    : `[${normalized}]: https://github.com/${options.repo}/releases/tag/v${normalized}`

  if (/^\[Unreleased\]:\s+.+$/m.test(updated)) {
    updated = updated.replace(/^\[Unreleased\]:\s+.+$/m, `${unreleasedLink}\n${versionLink}`)
  } else {
    updated = `${updated.trimEnd()}\n\n${unreleasedLink}\n${versionLink}\n`
  }
  return `${updated.trimEnd()}\n`
}

function updatePackageVersion(pkgPath: string, version: string): void {
  const raw = readFileSync(pkgPath, 'utf8')
  const updated = raw.replace(/^(\s*"version"\s*:\s*")[^"]+(")/m, `$1${version}$2`)
  if (updated === raw && !new RegExp(`"version"\\s*:\\s*"${version.replace(/\./g, '\\.')}"`).test(raw)) {
    throw new Error('Could not locate "version" field in package.json')
  }
  writeFileSync(pkgPath, updated, 'utf8')
}

function todayIsoDate(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function runCli(argv: string[]): void {
  let versionArg = ''
  let date = todayIsoDate()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--date') {
      date = argv[++i] ?? ''
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('--date must be YYYY-MM-DD')
    } else if (!arg.startsWith('-') && !versionArg) {
      versionArg = arg
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!versionArg) {
    throw new Error('Usage: bun scripts/release-prepare.ts <version> [--date YYYY-MM-DD]')
  }

  const version = normalizeVersion(versionArg)
  const repo = detectGitHubRepo(ROOT_DIR) ?? DEFAULT_REPO
  const previousTag = findPreviousTag(version, listGitTags(ROOT_DIR))
  const buckets = categorizeCommits(readCommitsSince(previousTag, ROOT_DIR))

  const enPath = resolve(ROOT_DIR, 'CHANGELOG.md')
  const zhPath = resolve(ROOT_DIR, 'CHANGELOG.zh-CN.md')
  const pkgPath = resolve(ROOT_DIR, 'package.json')

  const nextEn = promoteUnreleasedSection(readFileSync(enPath, 'utf8'), version, date, {
    repo,
    previousTag,
    fallbackBody: formatDraftSection(buckets, 'en')
  })
  const nextZh = promoteUnreleasedSection(readFileSync(zhPath, 'utf8'), version, date, {
    repo,
    previousTag,
    fallbackBody: formatDraftSection(buckets, 'zh')
  })

  writeFileSync(enPath, nextEn, 'utf8')
  writeFileSync(zhPath, nextZh, 'utf8')
  updatePackageVersion(pkgPath, version)

  console.log(`Prepared Pig v${version} (${date})`)
  console.log('Updated: package.json, CHANGELOG.md, CHANGELOG.zh-CN.md')
  console.log('\nNext steps:')
  console.log('  1. Review and polish CHANGELOG.md and CHANGELOG.zh-CN.md')
  console.log('  2. Run the full test suite first: bun run test')
  console.log(`  3. Verify release notes: bun run release:notes ${version} --check-package`)
  console.log('  4. Run typecheck: bun run typecheck')
  console.log(`  5. Commit & tag: git commit -am "chore(release): set version to ${version}" && git tag -a v${version} -m "Release v${version}"`)
  console.log(`  6. Push when ready: git push origin main && git push origin v${version}`)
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
