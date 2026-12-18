import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { OpenTab } from '../../stores/sessions/types'

export interface TabMention {
  kind: 'browser' | 'terminal'
  id: string
  title: string
  detail?: string
}

/** Display order of the groups in the `@` menu. */
export const TAB_MENTION_KINDS = ['browser', 'terminal'] as const

/** Type words in both languages, so `browser` finds browsers whatever the UI language is. */
const KIND_KEYWORDS: Record<TabMention['kind'], string[]> = {
  browser: ['browser', 'web', '浏览器', '网页'],
  terminal: ['terminal', 'shell', '终端']
}

export function isReferenceableTab(tab: OpenTab | null | undefined): tab is OpenTab & { kind: TabMention['kind'] } {
  return Boolean(tab && (tab.kind === 'browser' || tab.kind === 'terminal'))
}

export function tabMentionMatches(item: TabMention, query: string): boolean {
  const needle = query.toLocaleLowerCase()
  return [item.title, item.id, item.detail ?? '', ...KIND_KEYWORDS[item.kind]].some((value) => value.toLocaleLowerCase().includes(needle))
}

export function tabMentions(tabs: OpenTab[], currentSessionId?: string | null, cwd?: string | null): TabMention[] {
  const current = tabs.find((tab) => tab.id === currentSessionId)
  const scope = current?.cwd ?? cwd ?? ''
  const scoped = currentSessionId != null || cwd !== undefined
  const items = tabs.flatMap((tab): TabMention[] => {
    if (!isReferenceableTab(tab)) return []
    if (tab.kind === 'browser' && scoped && tab.cwd !== scope) return []
    const item: TabMention = { kind: tab.kind, id: tab.id, title: tab.title, detail: tab.cwd }
    return [item]
  })
  return TAB_MENTION_KINDS.flatMap((kind) => items.filter((item) => item.kind === kind))
}

/** Browsers and terminals have no names of their own, so the label carries a short form of the stable ID. */
export function tabMentionLabel({ id, title }: Pick<TabMention, 'id' | 'title'>): string {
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
