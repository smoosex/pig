import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { LOCALES, translate } from '../../../../shared/i18n'
import { baseName } from '../../../../shared/paths'
import type { OpenTab } from '../../stores/sessions/types'
import type { BrowserLiveMeta, TerminalLiveMeta } from '../../stores/tab-mention-meta'

export interface TabMention {
  kind: 'browser' | 'terminal'
  id: string
  title: string
  detail?: string
  /** Live human-readable label (webpage title/host or numbered/named terminal). */
  displayName?: string
  /** True when this tab shares the current split group with the active composer. */
  inSameSplit?: boolean
  /** True when a cross-project-eligible terminal belongs to the active composer's project or worktree. */
  inCurrentScope?: boolean
}

export interface TabMentionProject {
  cwd: string
  name: string
  worktrees?: ReadonlyArray<{ cwd: string }>
}

export interface TabMentionDisplayOptions {
  browsers?: Readonly<Record<string, BrowserLiveMeta>>
  readTerminal?: (terminalId: string) => TerminalLiveMeta | null
  splitPeerIds?: ReadonlySet<string>
  projects?: ReadonlyArray<TabMentionProject>
  defaultBrowserTitle?: string
  defaultTerminalTitle?: string
  newBrowserTabLabel?: string
}

/** Display order of the groups in the `@` menu. */
export const TAB_MENTION_KINDS = ['browser', 'terminal'] as const

/** Type words in both languages, so `browser` finds browsers whatever the UI language is. */
const KIND_KEYWORDS: Record<TabMention['kind'], string[]> = {
  browser: ['browser', 'web', '浏览器', '网页'],
  terminal: ['terminal', 'shell', '终端']
}

const DEFAULT_BROWSER_TITLES = new Set(LOCALES.map((loc) => translate(loc, 'tabBar.newBrowser').toLowerCase()))
const DEFAULT_TERMINAL_TITLES = new Set(LOCALES.map((loc) => translate(loc, 'tabBar.newTerminal').toLowerCase()))
const MAX_LABEL_CHARS = 48
// Control chars, box-drawing/block shades, Braille spinners, and Unicode PUA (Nerd Font / Powerline glyphs).
const TERMINAL_UI_NOISE_RE = /[\u0000-\u001f\u007f-\u009f\u2500-\u259f\u2800-\u28ff\ue000-\uf8ff\u{f0000}-\u{10ffff}]+/gu
const BARE_SHELL_TITLE_RE = /^-?(?:zsh|bash|sh|fish|nu|pwsh|powershell(?:\.exe)?|cmd(?:\.exe)?)$/i

/** Strips Nerd Font PUA, block/box art, and spinner characters that render as tofu in UI fonts. */
export function sanitizeTerminalText(text: string): string {
  return text.replace(TERMINAL_UI_NOISE_RE, ' ').replace(/\s+/g, ' ').trim()
}

function isRedundantTerminalTitle(title: string, knownNames: readonly string[]): boolean {
  if (!title) return true
  const nonEmpty = knownNames.filter(Boolean)
  if (nonEmpty.length === 0) return false
  if (title === '~' || BARE_SHELL_TITLE_RE.test(title)) return true
  const lower = title.toLowerCase()
  return nonEmpty.some((name) => {
    const target = name.toLowerCase()
    return (
      lower === target ||
      lower.endsWith(`/${target}`) ||
      lower.endsWith(`\\${target}`) ||
      lower.endsWith(`:${target}`) ||
      lower.endsWith(` ${target}`)
    )
  })
}

function findProjectForCwd(
  cwd: string | null | undefined,
  projects?: ReadonlyArray<TabMentionProject>
): TabMentionProject | null {
  if (!cwd || !projects) return null
  for (const project of projects) {
    if (project.cwd === cwd || project.worktrees?.some((worktree) => worktree.cwd === cwd)) {
      return project
    }
  }
  return null
}

function clip(text: string, max = MAX_LABEL_CHARS): string {
  const trimmed = text.trim()
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

export function compactBrowserUrl(rawUrl: string | undefined): string {
  const trimmed = rawUrl?.trim() ?? ''
  if (!trimmed || trimmed === 'about:blank') return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      const rest = `${parsed.host}${parsed.pathname}${parsed.search}${parsed.hash}`
      return rest.endsWith('/') && parsed.pathname === '/' && !parsed.search && !parsed.hash
        ? rest.slice(0, -1)
        : rest
    }
  } catch {
    // Keep non-URL strings verbatim when unparseable.
  }
  return trimmed
}

export function browserHostLabel(rawUrl: string | undefined): string {
  const trimmed = rawUrl?.trim() ?? ''
  if (!trimmed || trimmed === 'about:blank') return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.host) return parsed.host.replace(/^www\./i, '')
  } catch {
    // Fall back to empty when not a valid URL.
  }
  return ''
}

function isDefaultTabTitle(kind: TabMention['kind'], title: string, localizedDefault?: string): boolean {
  const normalized = title.trim().toLowerCase()
  if (!normalized) return true
  if (localizedDefault && normalized === localizedDefault.trim().toLowerCase()) return true
  return kind === 'browser' ? DEFAULT_BROWSER_TITLES.has(normalized) : DEFAULT_TERMINAL_TITLES.has(normalized)
}

export function isReferenceableTab(tab: OpenTab | null | undefined): tab is OpenTab & { kind: TabMention['kind'] } {
  return Boolean(tab && (tab.kind === 'browser' || tab.kind === 'terminal'))
}

export function tabMentionMatches(item: TabMention, query: string): boolean {
  const needle = query.toLocaleLowerCase()
  return [
    item.displayName ?? '',
    item.title,
    item.id,
    item.detail ?? '',
    ...KIND_KEYWORDS[item.kind]
  ].some((value) => value.toLocaleLowerCase().includes(needle))
}

export function tabMentions(
  tabs: OpenTab[],
  currentSessionId?: string | null,
  cwd?: string | null,
  options?: TabMentionDisplayOptions
): TabMention[] {
  const current = tabs.find((tab) => tab.id === currentSessionId)
  const scope = current?.cwd ?? cwd ?? ''
  const scoped = currentSessionId != null || cwd !== undefined

  const eligible = tabs.filter((tab): tab is OpenTab & { kind: TabMention['kind'] } => {
    if (!isReferenceableTab(tab)) return false
    if (tab.kind === 'browser' && scoped && tab.cwd !== scope) return false
    return true
  })

  const browsers = options?.browsers
  const readTerminal = options?.readTerminal
  const splitPeerIds = options?.splitPeerIds
  const projects = options?.projects
  const currentProject = scoped && scope ? findProjectForCwd(scope, projects) : null

  // First pass: resolve raw readable names per tab in strip order so duplicate names get stable `#1 / #2` numbers.
  const browserDrafts = eligible
    .filter((tab) => tab.kind === 'browser')
    .map((tab) => {
      const live = browsers?.[tab.id]
      const pageTitle = live?.title?.trim() ?? ''
      const host = browserHostLabel(live?.url)
      const customTitle = !isDefaultTabTitle('browser', tab.title, options?.defaultBrowserTitle) ? tab.title.trim() : ''
      const baseLabel = clip(
        pageTitle || host || customTitle || (live ? (options?.newBrowserTabLabel || tab.title) : tab.title)
      )
      const urlText = compactBrowserUrl(live?.url)
      const shortCwd = tab.cwd ? baseName(tab.cwd) : ''
      const detail = urlText || (!scoped && shortCwd ? shortCwd : undefined)
      return { tab, baseLabel, detail }
    })

  const browserNameCounts = new Map<string, number>()
  for (const entry of browserDrafts) {
    browserNameCounts.set(entry.baseLabel, (browserNameCounts.get(entry.baseLabel) ?? 0) + 1)
  }
  const browserSeen = new Map<string, number>()
  const browserMentions: TabMention[] = browserDrafts.map(({ tab, baseLabel, detail }) => {
    const total = browserNameCounts.get(baseLabel) ?? 1
    const ordinal = (browserSeen.get(baseLabel) ?? 0) + 1
    browserSeen.set(baseLabel, ordinal)
    const displayName = total > 1 ? `${baseLabel} #${ordinal}` : baseLabel
    return {
      kind: 'browser',
      id: tab.id,
      title: tab.title,
      displayName,
      ...(detail ? { detail } : {}),
      ...(splitPeerIds?.has(tab.id) ? { inSameSplit: true } : {})
    }
  })

  const terminalTabs = eligible.filter((tab) => tab.kind === 'terminal')
  const multipleTerminals = terminalTabs.length > 1
  const terminalEntries = terminalTabs.map((tab, index) => {
    const live = readTerminal?.(tab.id) ?? null
    const customTitle = !isDefaultTabTitle('terminal', tab.title, options?.defaultTerminalTitle) ? tab.title.trim() : ''
    const displayName = customTitle || (multipleTerminals ? `${tab.title} #${index + 1}` : tab.title)
    const liveCwd = live?.cwd?.trim() ?? ''
    const effectiveCwd = liveCwd || tab.cwd
    const shortCwd = effectiveCwd ? baseName(effectiveCwd) : ''
    const tabProject = findProjectForCwd(tab.cwd, projects)
    const movedDirectory = Boolean(liveCwd && liveCwd !== tab.cwd)
    const locationLabel = movedDirectory
      ? shortCwd
      : tabProject
        ? (tab.cwd !== tabProject.cwd && shortCwd && shortCwd !== tabProject.name
            ? `${tabProject.name} / ${shortCwd}`
            : tabProject.name)
        : shortCwd
    const oscTitle = sanitizeTerminalText(live?.title ?? '')
    const usefulOsc = !isRedundantTerminalTitle(oscTitle, [shortCwd, tabProject?.name ?? '']) ? clip(oscTitle, 44) : ''
    const detailParts = [usefulOsc, locationLabel].filter(Boolean)
    const detail = detailParts.length > 0 ? detailParts.join(' · ') : (effectiveCwd || undefined)
    const inSameSplit = Boolean(splitPeerIds?.has(tab.id))
    const exactSameCwd = Boolean(scoped && scope && tab.cwd === scope)
    const inCurrentScope = Boolean(
      scoped && scope && (exactSameCwd || (currentProject !== null && tabProject?.cwd === currentProject.cwd))
    )
    const rank = inSameSplit ? 0 : exactSameCwd ? 1 : inCurrentScope ? 2 : 3
    const mention: TabMention = {
      kind: 'terminal',
      id: tab.id,
      title: tab.title,
      displayName,
      ...(detail ? { detail } : {}),
      ...(inSameSplit ? { inSameSplit: true } : {}),
      ...(inCurrentScope ? { inCurrentScope: true } : {})
    }
    return { mention, rank }
  })

  const sortedBrowsers =
    splitPeerIds && splitPeerIds.size > 0
      ? [...browserMentions.filter((item) => item.inSameSplit), ...browserMentions.filter((item) => !item.inSameSplit)]
      : browserMentions

  const sortedTerminals = terminalEntries
    .slice()
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.mention)

  return [...sortedBrowsers, ...sortedTerminals]
}

/** Readable display label for chips and `@` rows, falling back to short ID only when no live label is attached. */
export function tabMentionLabel({ id, title, displayName }: Pick<TabMention, 'id' | 'title' | 'displayName'>): string {
  if (displayName?.trim()) return displayName.trim()
  return `${title}: ${id.slice(id.indexOf(':') + 1, id.indexOf(':') + 9)}`
}

export function tabMentionText(item: TabMention): string {
  return `@[${item.id}]`
}

export function hasTabMention(doc: ProseMirrorNode): boolean {
  let found = false
  doc.descendants((node) => {
    found ||= node.type.name === 'tabMention'
    return !found
  })
  return found
}
