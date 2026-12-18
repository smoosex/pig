import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildBilingualReleaseNotes,
  compareSemver,
  extractChangelogSection,
  findPreviousTag,
  generateReleaseNotesFromDir,
  normalizeVersion,
  parseGitHubRepo
} from '../scripts/release-notes'
import {
  categorizeCommits,
  formatDraftSection,
  promoteUnreleasedSection
} from '../scripts/release-prepare'

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'pig-release-test-'))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('release-notes parser and validator', () => {
  test('extracts non-empty sections and rejects missing or heading-only sections', () => {
    const sample = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '## [0.1.0-beta.1] - 2026-12-20',
      '',
      '### Added',
      '- Beta feature',
      '',
      '## [0.0.5] - 2026-12-18',
      '',
      '### Added',
      '<!-- empty template -->',
      '',
      '## [0.0.4] - 2026-12-15',
      '',
      '### Fixed',
      '- Fixed crash',
      '',
      '[0.0.4]: https://github.com/smoosex/pig/compare/v0.0.3...v0.0.4'
    ].join('\n')

    expect(extractChangelogSection(sample, '0.1.0-beta.1')).toBe('### Added\n- Beta feature')
    expect(extractChangelogSection(sample, '0.0.4')).toBe('### Fixed\n- Fixed crash')
    expect(extractChangelogSection(sample, '0.0.5')).toBeNull()
    expect(extractChangelogSection(sample, 'Unreleased')).toBeNull()
    expect(extractChangelogSection(sample, '9.9.9')).toBeNull()
  })

  test('resolves semver ordering, previous tags, and GitHub repo slugs', () => {
    expect(normalizeVersion('v0.0.5')).toBe('0.0.5')
    expect(() => normalizeVersion('not-a-version')).toThrow()
    expect(compareSemver('0.0.5-beta.1', '0.0.5')).toBeLessThan(0)
    expect(compareSemver('0.0.10', '0.0.9')).toBeGreaterThan(0)

    const tags = ['v0.0.5', 'v0.0.4', 'v0.0.3', 'v0.0.2', 'v0.0.1']
    expect(findPreviousTag('0.0.5', tags)).toBe('v0.0.4')
    expect(findPreviousTag('0.0.4', tags)).toBe('v0.0.3')
    expect(findPreviousTag('0.0.6', tags)).toBe('v0.0.5')
    expect(findPreviousTag('0.0.1', tags)).toBeNull()

    expect(parseGitHubRepo('git@github.com:smoosex/pig.git')).toBe('smoosex/pig')
    expect(parseGitHubRepo('https://github.com/smoosex/pig.git')).toBe('smoosex/pig')
    expect(parseGitHubRepo('https://github.com/smoosex/pig')).toBe('smoosex/pig')
  })

  test('validates package.json and both bilingual changelogs strictly', () => {
    withTempDir((dir) => {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'pig', version: '0.0.5' }))
      writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [0.0.5] - 2026-12-18\n\n### Added\n- New feature\n')
      writeFileSync(join(dir, 'CHANGELOG.zh-CN.md'), '# 更新日志\n\n## [0.0.5] - 2026-12-18\n\n### 新增\n- 新功能\n')

      const notes = generateReleaseNotesFromDir({
        rootDir: dir,
        version: 'v0.0.5',
        checkPackage: true,
        repo: 'smoosex/pig',
        previousTag: 'v0.0.4'
      })
      expect(notes).toBe(
        buildBilingualReleaseNotes({
          version: '0.0.5',
          enBody: '### Added\n- New feature',
          zhBody: '### 新增\n- 新功能',
          repo: 'smoosex/pig',
          previousTag: 'v0.0.4'
        })
      )
      expect(notes).toContain('## What\'s New')
      expect(notes).toContain('## 更新内容')
      expect(notes).toContain('https://github.com/smoosex/pig/compare/v0.0.4...v0.0.5')

      expect(() =>
        generateReleaseNotesFromDir({ rootDir: dir, version: '0.0.6', checkPackage: true })
      ).toThrow(/package\.json version/)

      writeFileSync(join(dir, 'CHANGELOG.zh-CN.md'), '# 更新日志\n\n## [0.0.5] - 2026-12-18\n\n### 新增\n')
      expect(() =>
        generateReleaseNotesFromDir({ rootDir: dir, version: '0.0.5', checkPackage: true })
      ).toThrow(/CHANGELOG\.zh-CN\.md/)
    })
  })

  test('repository changelogs pass validation for current package.json version', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string }
    const currentNotes = generateReleaseNotesFromDir({ version: pkg.version, checkPackage: true })
    expect(currentNotes).toContain('## What\'s New')
    expect(currentNotes).toContain('## 更新内容')

    const v004Notes = generateReleaseNotesFromDir({ version: '0.0.4', checkPackage: false })
    expect(v004Notes).toContain('Unified Memory Viewer')
    expect(v004Notes).toContain('统一记忆查看器')
    expect(v004Notes).toContain('/compare/v0.0.3...v0.0.4')
  })
})

describe('release-prepare changelog promotion', () => {
  test('promotes Unreleased items when present and falls back to commit draft when empty', () => {
    const base = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '### Added',
      '- External agents',
      '',
      '## [0.0.4] - 2026-12-15',
      '',
      '### Fixed',
      '- Old fix',
      '',
      '[Unreleased]: https://github.com/smoosex/pig/compare/v0.0.4...HEAD',
      '[0.0.4]: https://github.com/smoosex/pig/compare/v0.0.3...v0.0.4',
      ''
    ].join('\n')

    const promoted = promoteUnreleasedSection(base, '0.0.5', '2026-12-18', {
      repo: 'smoosex/pig',
      previousTag: 'v0.0.4',
      fallbackBody: '### Added\n- Draft'
    })
    expect(extractChangelogSection(promoted, 'Unreleased')).toBeNull()
    expect(extractChangelogSection(promoted, '0.0.5')).toBe('### Added\n- External agents')
    expect(promoted).toContain('[Unreleased]: https://github.com/smoosex/pig/compare/v0.0.5...HEAD')
    expect(promoted).toContain('[0.0.5]: https://github.com/smoosex/pig/compare/v0.0.4...v0.0.5')

    expect(() =>
      promoteUnreleasedSection(promoted, '0.0.5', '2026-12-18', {
        repo: 'smoosex/pig',
        previousTag: 'v0.0.4',
        fallbackBody: ''
      })
    ).toThrow(/already contains/)

    const draft = formatDraftSection(
      categorizeCommits([
        'feat(external-agents): add session fork',
        'perf(ui): speed up tab switching',
        'fix(bot): render local images',
        'chore(release): set version to 0.0.5'
      ]),
      'en'
    )
    const promotedFromDraft = promoteUnreleasedSection(promoted, '0.0.6', '2026-12-20', {
      repo: 'smoosex/pig',
      previousTag: 'v0.0.5',
      fallbackBody: draft
    })
    expect(extractChangelogSection(promotedFromDraft, '0.0.6')).toContain('**external-agents**: add session fork')
    expect(extractChangelogSection(promotedFromDraft, '0.0.6')).toContain('**ui**: speed up tab switching')
    expect(extractChangelogSection(promotedFromDraft, '0.0.6')).toContain('**bot**: render local images')
  })
})
