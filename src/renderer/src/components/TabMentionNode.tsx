import { useEffect, useMemo } from 'react'
import { mergeAttributes, Node } from '@tiptap/core'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { Globe, Terminal } from 'lucide-react'
import { useT } from '../hooks/useT'
import { cn } from '../lib/utils'
import { useSessionsStore } from '../stores/sessions'
import { paneOfTab, useSplitLayoutStore } from '../stores/split-layout'
import { readTerminalLiveMeta, useTabMentionMetaStore } from '../stores/tab-mention-meta'
import { Button } from './ui/button'
import { INLINE_CHIP_CLASS } from './inline-chip'
import { tabMentionLabel, tabMentions, tabMentionText, type TabMention } from './composer/tab-mentions'

const ICONS = { browser: Globe, terminal: Terminal } as const

function TabMentionView({ node, selected }: NodeViewProps) {
  const t = useT()
  const mention = node.attrs as TabMention
  const openTabs = useSessionsStore((state) => state.openTabs)
  const projects = useSessionsStore((state) => state.projects)
  const browsers = useTabMentionMetaStore((state) => state.browsers)
  const terminalRevision = useTabMentionMetaStore((state) => state.terminalRevision)
  const ensureBrowserMeta = useTabMentionMetaStore((state) => state.ensureBrowserMeta)
  const Icon = ICONS[mention.kind] ?? Terminal

  useEffect(() => {
    if (mention.kind === 'browser' && mention.id) ensureBrowserMeta([mention.id])
  }, [mention.kind, mention.id, ensureBrowserMeta])

  useEffect(() => () => {
    if (useTabMentionMetaStore.getState().highlightedTabId === mention.id) {
      useTabMentionMetaStore.getState().setHighlightedTabId(null)
    }
  }, [mention.id])

  const tabExists = openTabs.some((tab) => tab.id === mention.id)
  const resolved = useMemo(() => {
    void terminalRevision
    if (!tabExists) return mention
    return tabMentions(openTabs, undefined, undefined, {
      browsers,
      readTerminal: readTerminalLiveMeta,
      projects,
      defaultBrowserTitle: t('fileMention.groupBrowser'),
      defaultTerminalTitle: t('fileMention.groupTerminal'),
      newBrowserTabLabel: t('fileMention.newBrowserTab')
    }).find((item) => item.id === mention.id) ?? mention
  }, [tabExists, openTabs, projects, browsers, terminalRevision, mention, t])

  const label = tabMentionLabel(resolved)
  const tooltip = [label, resolved.detail, tabExists ? t('fileMention.clickToLocate') : null]
    .filter(Boolean)
    .join(' · ')

  return (
    <NodeViewWrapper as="span" contentEditable={false} className="inline-flex align-middle">
      <Button
        type="button"
        variant="secondary"
        size="xs"
        data-tab-mention-chip={mention.id}
        className={cn(INLINE_CHIP_CLASS, 'max-w-52', selected && 'ring-2 ring-ring/50')}
        title={tooltip}
        onPointerEnter={() => {
          if (tabExists) useTabMentionMetaStore.getState().setHighlightedTabId(mention.id)
        }}
        onPointerLeave={() => {
          if (useTabMentionMetaStore.getState().highlightedTabId === mention.id) {
            useTabMentionMetaStore.getState().setHighlightedTabId(null)
          }
        }}
        onMouseDown={(event) => {
          // Keep Tiptap selection stable when clicking a chip to focus its tab or pane.
          event.preventDefault()
        }}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          if (!tabExists) return
          const layout = useSplitLayoutStore.getState()
          const pane = paneOfTab(layout.groups, mention.id)
          if (pane) layout.setActivePane(pane.id)
          useSessionsStore.getState().setActive(mention.id)
        }}
      >
        <Icon className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{label}</span>
      </Button>
    </NodeViewWrapper>
  )
}

/** An open browser or terminal; its text form `@[kind:id]` is what the model receives. */
export const TabMentionNode = Node.create({
  name: 'tabMention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      kind: { default: 'browser' },
      id: { default: '' },
      title: { default: '' },
      detail: { default: '' },
      displayName: { default: '' }
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-tab-mention]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-tab-mention': '' }), tabMentionText(node.attrs as TabMention)]
  },

  renderText({ node }) {
    return tabMentionText(node.attrs as TabMention)
  },

  addNodeView() {
    return ReactNodeViewRenderer(TabMentionView)
  }
})
