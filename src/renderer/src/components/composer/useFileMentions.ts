import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { api, type FileSuggestion } from '../../ipc/api'
import { fileMentionText } from '../../../../shared/file-mentions'
import { skillMentionText } from '../../../../shared/skill-mentions'
import { useT } from '../../hooks/useT'
import { atMentionToken, mentionValue } from './mentions'
import { useKanbanStore } from '../../stores/kanban'
import { useSessionsStore } from '../../stores/sessions'
import { collectPaneNodes, groupOfTab, useSplitLayoutStore } from '../../stores/split-layout'
import { readTerminalLiveMeta, useTabMentionMetaStore } from '../../stores/tab-mention-meta'
import { issueMentionText, scopedIssueMentions, type IssueMention } from './issue-mentions'
import { tabMentionMatches, tabMentions, tabMentionText, type TabMention } from './tab-mentions'

export type MentionItem =
  | { kind: 'file'; file: FileSuggestion }
  | { kind: 'tab'; tab: TabMention }
  | { kind: 'issue'; issue: IssueMention }

/**
 * `@` path completion for the composer, mirroring the slash-command hook's contract: a debounced
 * lookup per query, arrow/Tab/Enter/Escape handling, and a popover row list. The differences are all
 * positional — the token lives at the caret, not at the start of the text, so the hook reads the live
 * editor instead of the serialized draft, and completing a directory keeps the menu open to descend.
 * A completed file becomes a `fileMention` chip; a directory stays text so the query can keep growing.
 */
const FETCH_DEBOUNCE_MS = 120

interface MentionTarget {
  from: number
  to: number
  query: string
  quoted: boolean
}

interface Segment {
  text: string
  textFrom: number
  docFrom: number
  splittable: boolean
}

function pieceText(node: { isText: boolean; text?: string | null; type: { name: string }; attrs: Record<string, unknown> }): string {
  if (node.isText) return node.text ?? ''
  if (node.type.name === 'hardBreak') return '\n'
  if (node.type.name === 'pastedText') return String(node.attrs.text ?? '')
  if (node.type.name === 'fileMention') return fileMentionText(String(node.attrs.path ?? ''))
  if (node.type.name === 'skillMention') return String(node.attrs.command || skillMentionText(String(node.attrs.name ?? '')))
  if (node.type.name === 'tabMention') return tabMentionText(node.attrs as unknown as TabMention)
  if (node.type.name === 'issueMention') return issueMentionText(node.attrs as unknown as IssueMention)
  return ''
}

/**
 * The `@` token at the caret as a document range. Text offsets and document positions only agree
 * inside plain text: a pasted-text node holds N characters in 1 document position, so a token that
 * touches one is left alone rather than split open.
 */
function readMentionTarget(editor: Editor): MentionTarget | null {
  const { selection } = editor.state
  if (!selection.empty) return null
  const $from = selection.$from
  const parent = $from.parent
  if (!parent.isTextblock) return null
  const blockStart = $from.start()

  const segments: Segment[] = []
  let length = 0
  parent.forEach((node, offset) => {
    const text = pieceText(node)
    segments.push({ text, textFrom: length, docFrom: blockStart + offset, splittable: node.isText })
    length += text.length
  })

  let caretText = length
  for (const segment of segments) {
    const docTo = segment.docFrom + (segment.splittable ? segment.text.length : 1)
    if (selection.from <= docTo) {
      caretText = segment.splittable
        ? segment.textFrom + Math.max(0, selection.from - segment.docFrom)
        : selection.from === segment.docFrom
          ? segment.textFrom
          : segment.textFrom + segment.text.length
      break
    }
  }
  const before = segments.map((segment) => segment.text).join('').slice(0, caretText)
  const token = atMentionToken(before)
  if (!token) return null
  if (segments.some((segment) => !segment.splittable && segment.textFrom < caretText && segment.textFrom + segment.text.length > token.start)) {
    return null
  }
  const holder = [...segments].reverse().find((segment) => segment.textFrom <= token.start)
  const from = holder ? holder.docFrom + (token.start - holder.textFrom) : blockStart
  return { from, to: selection.from, query: token.query, quoted: token.quoted }
}

export function useFileMentions({
  resetKey,
  cwd,
  editor,
  disabled,
  includeTabs = true,
  includeIssues = true
}: {
  resetKey: string | null
  cwd: string | null
  editor: Editor | null
  disabled: boolean
  includeTabs?: boolean
  includeIssues?: boolean
}) {
  const t = useT()
  const [target, setTarget] = useState<MentionTarget | null>(null)
  const [files, setItems] = useState<FileSuggestion[]>([])
  const tabs = useSessionsStore((state) => state.openTabs)
  const projects = useSessionsStore((state) => state.projects)
  const splitGroups = useSplitLayoutStore((state) => state.groups)
  const kanbanItems = useKanbanStore((state) => state.items)
  const kanbanLoaded = useKanbanStore((state) => state.loaded)
  const browsers = useTabMentionMetaStore((state) => state.browsers)
  const terminalRevision = useTabMentionMetaStore((state) => state.terminalRevision)
  const ensureBrowserMeta = useTabMentionMetaStore((state) => state.ensureBrowserMeta)
  const [itemsFor, setItemsFor] = useState<string | null>(null)
  const [index, setIndex] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const request = useRef(0)
  // Enter or Tab while a fetch is in flight: the index to complete once the fresh rows land.
  const pendingSelect = useRef<number | null>(null)
  const query = target?.query ?? null

  useEffect(() => {
    if (!editor) return
    const recompute = () => setTarget(disabled ? null : readMentionTarget(editor))
    recompute()
    editor.on('update', recompute)
    editor.on('selectionUpdate', recompute)
    return () => {
      editor.off('update', recompute)
      editor.off('selectionUpdate', recompute)
    }
  }, [editor, disabled])

  useEffect(() => {
    request.current += 1
    pendingSelect.current = null
    setItems([])
    setItemsFor(null)
    setIndex(0)
    setDismissed(false)
  }, [resetKey, cwd])

  // A completed or escaped menu stays shut for its own query only: the next keystroke reopens it.
  // Typing on cancels a queued Enter for the older query rather than completing a stale row.
  useEffect(() => {
    pendingSelect.current = null
    setIndex(0)
    setDismissed(false)
  }, [query])

  const select = useCallback((item: MentionItem) => {
    const live = editor ? readMentionTarget(editor) : null
    if (!editor || !live) {
      setDismissed(true)
      return
    }
    const chain = editor.chain().focus().deleteRange({ from: live.from, to: live.to })
    if (item.kind === 'tab') {
      chain.insertContent([{ type: 'tabMention', attrs: item.tab }, { type: 'text', text: ' ' }]).run()
      setDismissed(true)
      return
    }
    if (item.kind === 'issue') {
      chain.insertContent([{ type: 'issueMention', attrs: item.issue }, { type: 'text', text: ' ' }]).run()
      setDismissed(true)
      return
    }
    if (!item.file.isDirectory) {
      chain.insertContent([{ type: 'fileMention', attrs: { path: item.file.path } }, { type: 'text', text: ' ' }]).run()
      setDismissed(true)
      return
    }
    const value = mentionValue(item.file.path, live.quoted)
    chain.insertContent(value).run()
    if (value.endsWith('"')) {
      // The value carries its closing quote — from the token or from whitespace in the path — so park
      // the caret inside it to keep descending.
      editor.commands.setTextSelection(live.from + value.length - 1)
    }
  }, [editor])

  useEffect(() => {
    const pending = ++request.current
    if (!cwd || query === null) {
      setItems([])
      setItemsFor(null)
      return
    }
    const timer = setTimeout(() => {
      void api.suggestFiles(cwd, query).then(
        (list) => {
          if (request.current !== pending) return
          setItems(list)
          setItemsFor(query)
          setIndex(0)
          const queued = pendingSelect.current
          pendingSelect.current = null
          if (queued !== null && list.length > 0) select({ kind: 'file', file: list[Math.min(queued, list.length - 1)] })
        },
        () => {
          if (request.current !== pending) return
          pendingSelect.current = null
          setItems([])
          setItemsFor(query)
        }
      )
    }, FETCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [cwd, query, select])

  const splitPeerIds = useMemo(() => {
    if (!resetKey) return undefined
    const group = groupOfTab(splitGroups, resetKey)
    if (!group) return undefined
    const ids = new Set<string>()
    for (const pane of collectPaneNodes(group.root)) {
      if (pane.tabId !== resetKey) ids.add(pane.tabId)
    }
    return ids.size > 0 ? ids : undefined
  }, [resetKey, splitGroups])

  useEffect(() => {
    if (!includeTabs || query === null || disabled) return
    const browserIds = tabMentions(tabs, resetKey, cwd)
      .filter((tab) => tab.kind === 'browser')
      .map((tab) => tab.id)
    if (browserIds.length > 0) ensureBrowserMeta(browserIds)
  }, [includeTabs, tabs, resetKey, cwd, query === null, disabled, ensureBrowserMeta])

  useEffect(() => {
    if (includeIssues && query !== null && !disabled && !kanbanLoaded) {
      void useKanbanStore.getState().init()
    }
  }, [includeIssues, query !== null, disabled, kanbanLoaded])

  // Stale rows stay up while the fresh fetch is in flight: closing per keystroke is what flickers.
  // itemsFor only marks the loading state now, so Enter can queue behind it instead of misfiring.
  const issueItems: MentionItem[] = !includeIssues || query === null ? [] : scopedIssueMentions({
    issues: kanbanItems,
    tabs,
    projects,
    currentSessionId: resetKey,
    cwd,
    query
  }).map((issue) => ({ kind: 'issue', issue }))
  const tabItems: MentionItem[] = useMemo(() => {
    if (!includeTabs || query === null) return []
    void terminalRevision
    return tabMentions(tabs, resetKey, cwd, {
      browsers,
      readTerminal: readTerminalLiveMeta,
      splitPeerIds,
      projects,
      defaultBrowserTitle: t('fileMention.groupBrowser'),
      defaultTerminalTitle: t('fileMention.groupTerminal'),
      newBrowserTabLabel: t('fileMention.newBrowserTab')
    })
      .filter((tab) => tabMentionMatches(tab, query))
      .map((tab) => ({ kind: 'tab', tab }))
  }, [includeTabs, query, tabs, resetKey, cwd, browsers, terminalRevision, splitPeerIds, projects, t])
  const prefixCount = issueItems.length + tabItems.length
  const items: MentionItem[] = [...issueItems, ...tabItems, ...files.map((file): MentionItem => ({ kind: 'file', file }))]
  const loading = itemsFor !== query
  const open = !disabled && query !== null && !dismissed && items.length > 0
  const selectedIndex = Math.min(index, Math.max(0, items.length - 1))

  const highlightedTabId = open && items[selectedIndex]?.kind === 'tab' ? items[selectedIndex].tab.id : null
  useEffect(() => {
    if (!highlightedTabId) return
    useTabMentionMetaStore.getState().setHighlightedTabId(highlightedTabId)
    return () => {
      if (useTabMentionMetaStore.getState().highlightedTabId === highlightedTabId) {
        useTabMentionMetaStore.getState().setHighlightedTabId(null)
      }
    }
  }, [highlightedTabId])

  const handleKeyDown = (event: KeyboardEvent): boolean => {
    if (!open) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const direction = event.key === 'ArrowDown' ? 1 : -1
      setIndex((current) => (current + direction + items.length) % items.length)
      return true
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      pendingSelect.current = null
      setDismissed(true)
      return true
    }
    if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
      event.preventDefault()
      // Loading rows are stale: queue the key behind the fresh fetch instead of completing one.
      if (loading && items[selectedIndex].kind === 'file') pendingSelect.current = selectedIndex - prefixCount
      else select(items[selectedIndex])
      return true
    }
    return false
  }

  return { open, items, index: selectedIndex, setIndex, select, dismiss: () => setDismissed(true), handleKeyDown, cwd }
}

export type FileMentions = ReturnType<typeof useFileMentions>
