/**
 * The repo has no linter, so this test is the rule that keeps copy out of the source: every
 * user-facing string comes from src/shared/i18n, and a literal here means someone bypassed it.
 * Both processes are scanned: main sends its errors and dialog titles to the renderer verbatim.
 *
 * Comments, deliberate pi-parity parsers, verbatim model prompts and locale-independent search aliases below are the only allowed exceptions.
 */
import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const CJK = /[\u4e00-\u9fff]/

/** Explicit CJK input vocabulary and model prompts, not translated UI copy. */
const allowed = new Map<string, string[]>([
  ['src/renderer/src/components/turn/process-model.ts', ["return text.replace(/^(Thought for \\d+s|已?思考了?\\s*\\d+\\s*(秒|s)?)\\s*\\n+/i, '').trim()"]],
  ['src/main/features/persona/preamble.ts', ['When user says "today/昨天/明天/this year/今年"']],
  ['src/main/bot/prompt.ts', ['Forbidden middleman/dispatcher phrases']]
])

// Search aliases stay bilingual regardless of locale; only these exact declarations are exempt.
const searchAliasDeclarations = new Map<string, string[]>([
  ['src/renderer/src/components/composer/tab-mentions.ts', [
    "session: ['session', 'chat', '会话', '聊天'],",
    "browser: ['browser', 'web', '浏览器', '网页'],",
    "terminal: ['terminal', 'shell', '终端']"
  ]],
  ['src/renderer/src/components/composer/issue-mentions.ts', [
    "const ISSUE_KEYWORDS = ['issue', 'kanban', 'board', 'task', '看板', '事项', '任务']"
  ]]
])

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(name) ? [path] : []
  })
}

describe('translated copy', () => {
  test('both processes spell their Chinese through the dictionary', () => {
    const offenders: string[] = []
    const roots = [join(ROOT, 'src/renderer/src'), join(ROOT, 'src/main')]
    for (const path of roots.flatMap(sourceFiles)) {
      const file = relative(ROOT, path)
      const permitted = allowed.get(file) ?? []
      readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
        const trimmed = line.trim()
        if (trimmed.startsWith('*') || trimmed.startsWith('/*')) return
        const code = line.split('//')[0]
        if (!CJK.test(code)) return
        if (searchAliasDeclarations.get(file)?.includes(code.trim())) return
        if (permitted.some((excerpt) => line.includes(excerpt))) return
        offenders.push(`${file}:${index + 1}: ${line.trim()}`)
      })
    }
    expect(offenders).toEqual([])
  })
})
