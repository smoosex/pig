/**
 * The change list inside the right column: what differs from HEAD right now, grouped the way git stages
 * it, with a flat 全部 view on top; either can be drawn as a directory tree. Clicking a row opens the worktree's 全部变更 tab and reveals that file
 * there, so the column stays a list and the reading happens in the conversation area. Nothing here
 * mutates git, it only reads.
 */
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { scopeLabel } from '../../stores/diff'
import { useT } from '../../hooks/useT'
import { ChevronRight, FileDiff, Folder, FolderOpen, ListTree } from 'lucide-react'
import { Button } from '../ui/button'
import { Separator } from '../ui/separator'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../ui/empty'
import type { DiffFileEntry, DiffScope } from '../../ipc/api'
import { useDiffStore } from '../../stores/diff'
import { useSessionsStore } from '../../stores/sessions'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { sidebarRowSurface, sidebarSurfaceToggle } from '../sidebar/sidebar-surface'
import { changeTreeRows, type ChangeTreeRow } from './change-tree'
import { SidebarHoverHighlight } from '../sidebar/SidebarHoverHighlight'
import { cn } from '../../lib/utils'
import { FileTypeIcon } from '../files/FileTypeIcon'
import { STATUS_META, splitPath } from './file-entry'
import { DiffCounts } from './DiffCounts'
import { fileDragProps } from '../composer/file-drag'
import { WorkspaceFilter } from '../panel/WorkspaceFilter'

type Group = { key: 'staged' | 'unstaged'; entries: DiffFileEntry[] }

export function ChangesPanel({ cwd }: { cwd: string }) {
  const t = useT()
  const modeId = useId()
  const reduced = useReducedMotion()
  const state = useDiffStore((s) => s.worktrees[cwd])
  const openChangesTab = useSessionsStore((s) => s.openChangesTab)
  // A primitive, because a fresh object on every render would loop zustand's store subscription.
  const changesActive = useSessionsStore((s) => s.openTabs.some((tab) => tab.id === s.activeTabId && tab.kind === 'diff'))
  // What the changes tab is showing right now, so the column marks the file being read.
  const visiblePath = useDiffStore((s) => s.visible[cwd])
  const [query, setQuery] = useState('')
  const [flat, setFlat] = useState(false)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [tree, setTree] = useState(false)
  // Keyed by scope and path, so the same directory folds separately under 已暂存 and 未暂存.
  const [treeCollapsed, setTreeCollapsed] = useState<Record<string, boolean>>({})
  const scrollAreaRef = useRef<HTMLDivElement>(null)
  const [pinnedKey, setPinnedKey] = useState<Group['key']>('staged')

  const diff = state?.diff
  const needle = query.trim().toLocaleLowerCase()
  const matches = (entry: DiffFileEntry) => entry.path.toLocaleLowerCase().includes(needle)
  const groups: Group[] = [
    { key: 'staged', entries: (diff?.staged ?? []).filter(matches) },
    { key: 'unstaged', entries: (diff?.unstaged ?? []).filter(matches) }
  ]
  const flatEntries = (diff?.all ?? []).filter(matches)
  const grouped = !flat && !state?.watchError && state?.status !== 'error' && diff?.git && flatEntries.length > 0
  const shownGroups = grouped ? groups.filter(group => group.entries.length > 0) : []
  const pinnedGroup = shownGroups.find(group => group.key === pinnedKey) ?? shownGroups[0]

  useLayoutEffect(() => {
    const area = scrollAreaRef.current!
    const sections = [...area.querySelectorAll<HTMLElement>('[data-change-group]')]
    if (!sections.length) return
    // JS only selects the title; no scrolling content shares its paint area. Even a
    // delayed scroll notification can change only the label, never expose rows behind it.
    const updateTitle = () => {
      const bounds = area.getBoundingClientRect()
      if (!bounds.height) return
      const top = bounds.top
      let key = sections[0].dataset.changeGroup as Group['key']
      for (const section of sections.slice(1)) {
        const header = section.querySelector<HTMLElement>('[data-change-heading]')!
        if (header.getBoundingClientRect().bottom > top) break
        key = section.dataset.changeGroup as Group['key']
      }
      setPinnedKey(key)
    }
    const observer = new ResizeObserver(updateTitle)
    observer.observe(area)
    for (const section of sections) observer.observe(section)
    area.addEventListener('scroll', updateTitle, { passive: true })
    updateTitle()
    return () => {
      area.removeEventListener('scroll', updateTitle)
      observer.disconnect()
    }
  }, [collapsed, cwd, flat, query, state, tree, treeCollapsed])

  function rows(entries: DiffFileEntry[], scope: DiffScope, indented: boolean) {
    // The left column's rhythm: 2px between rows, inset 4px so the hover background can round off.
    return (
      <div className="flex flex-col gap-0.5 px-1">
        {tree
          ? changeTreeRows(entries, (path) => treeCollapsed[`${scope}\u0000${path}`] === true).map((item) =>
              treeRow(item, scope, indented)
            )
          : entries.map((entry) => row(entry, scope, indented))}
      </div>
    )
  }

  // A tree row carries its indent itself, like the file column's, so the hover background spans the column.
  // The base matches the list rows: under the group label's text when grouped, under its chevron when flat.
  function treeRow(item: ChangeTreeRow, scope: DiffScope, indented: boolean) {
    const indent = { paddingInlineStart: `${(indented ? 24 : 4) + item.depth * 12}px` }
    if (item.kind === 'file') return row(item.entry, scope, indented, indent)
    const key = `${scope}\u0000${item.path}`
    return (
      <button
        key={`directory\u0000${item.path}`}
        type="button"
        title={item.path}
        aria-expanded={item.open}
        data-sidebar-hover-row
        style={indent}
        onClick={() => setTreeCollapsed((current) => ({ ...current, [key]: item.open }))}
        className={cn(
          'relative flex w-full items-center gap-1.5 rounded-sm py-1 pr-1 text-left text-xs',
          sidebarRowSurface(false)
        )}
      >
        <ChevronRight className={cn('size-3.5 shrink-0 transition-transform', item.open && 'rotate-90')} />
        {item.open ? (
          <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <Folder className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate">{item.name}</span>
        <DiffCounts entries={item.entries} />
      </button>
    )
  }

  // The click carries the row's own group, so the canvas opens under the group the file was read in —
  // and the tab's title says which group that is.
  // In the tree the directory is the row above, so a tree row passes its indent and drops the path.
  function row(entry: DiffFileEntry, scope: DiffScope, indented: boolean, indent?: React.CSSProperties) {
    const meta = STATUS_META[entry.status]
    const deleted = entry.status === 'deleted'
    const { name, directory } = splitPath(entry.path)
    const isActive = changesActive && visiblePath === entry.path
    return (
      <button
        key={entry.path}
        type="button"
        title={entry.path}
        data-sidebar-hover-row
        data-sidebar-selected={isActive || undefined}
        style={indent}
        // A deleted file has nothing left on disk for the mention to point at.
        {...(deleted ? {} : fileDragProps({ cwd, path: entry.path, isDirectory: false }))}
        onClick={() => void openChangesTab(cwd, entry.path, scope)}
        className={cn(
          'relative flex w-full items-center gap-1.5 rounded-sm py-1 pr-1 text-left text-xs',
          sidebarRowSurface(isActive),
          // A grouped row starts where the group label does (4px inset + px-1 + chevron + gap), not
          // under the chevron; the flat list starts where the chevron of that label sits.
          indented ? 'pl-6' : 'pl-1',
          isActive && 'text-sidebar-accent-foreground'
        )}
      >
        {/* As wide as a directory's chevron in the tree, so a file's icon lines up under its sibling folders'. */}
        <span
          className={cn('shrink-0 font-medium', indent ? 'w-3.5 text-center' : 'w-2.5', meta.className)}
          aria-label={t(meta.labelKey)}
        >
          {meta.letter}
        </span>
        <FileTypeIcon path={entry.path} className="size-3.5 shrink-0 text-muted-foreground" />
        {indent ? (
          <span className={cn('min-w-0 flex-1 truncate', deleted && 'line-through')}>{name}</span>
        ) : (
          <>
            <span className={cn('max-w-1/2 shrink-0 truncate', deleted && 'line-through')}>{name}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{directory}</span>
          </>
        )}
        {entry.additions === null ? null : (
          <span className="shrink-0 tabular-nums text-success">+{entry.additions}</span>
        )}
        {entry.deletions === null ? null : (
          <span className="shrink-0 tabular-nums text-destructive">-{entry.deletions}</span>
        )}
      </button>
    )
  }

  function groupHeader(group: Group, pinned = false) {
    const open = !collapsed[group.key]
    return (
      <div data-change-heading={group.key} className={cn('px-1', (pinned || open) && 'pb-0.5')}>
        <button
          type="button"
          aria-expanded={open}
          data-sidebar-hover-row
          onClick={() => setCollapsed(current => ({ ...current, [group.key]: open }))}
          className={cn(
            'relative flex w-full items-center gap-1.5 rounded-sm px-1 py-1.5 text-xs font-medium whitespace-nowrap',
            sidebarRowSurface(false)
          )}
        >
          <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
          <span>{scopeLabel(t, group.key)}</span>
          <span className="tabular-nums text-muted-foreground">({group.entries.length})</span>
          <span className="flex-1" />
          <DiffCounts entries={group.entries} />
        </button>
      </div>
    )
  }

  function list() {
    // A refresh keeps the list that is already there: the loading text is only for the first read.
    if (!state) return <Notice>{t('diff.reading')}</Notice>
    if (state.watchError) return <Notice>{state.watchError}</Notice>
    if (state.status === 'loading' && !state.diff) return <Notice>{t('diff.reading')}</Notice>
    if (state.status === 'error') return <Notice>{state.error}</Notice>
    if (!diff?.git) return <Notice>{t(diff?.gitMissing ? 'error.gitMissing' : 'diff.notGit')}</Notice>
    if (!diff.all.length) return (
      <Empty className="px-4">
        <EmptyHeader>
          <EmptyMedia className="size-12 rounded-full border border-glass-border bg-glass-button-background text-sidebar-foreground shadow-xs solid:border-border solid:bg-background">
            <FileDiff className="size-5" aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t('diff.noChangesTitle')}</EmptyTitle>
          <EmptyDescription>{t('diff.noChangesDescription')}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
    if (!flatEntries.length) return <Notice>{t('file.noMatch')}</Notice>
    if (flat) return rows(flatEntries, 'all', false)
    return shownGroups.map((group, index) => (
      <div key={group.key} data-change-group={group.key}>
        {index > 0 ? groupHeader(group) : null}
        {!collapsed[group.key] ? rows(group.entries, group.key, true) : null}
      </div>
    ))
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceFilter label={t('panel.filterChanges')} value={query} onChange={setQuery} />
      {pinnedGroup ? (
        <SidebarHoverHighlight data-change-pinned-header className="shrink-0">
          {groupHeader(pinnedGroup, true)}
        </SidebarHoverHighlight>
      ) : null}
      <div data-change-viewport className="-mr-2 flex min-h-0 flex-1 overflow-hidden">
        <div ref={scrollAreaRef} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-none pr-0.5 pb-1 [scrollbar-gutter:stable]">
          <SidebarHoverHighlight className="flex min-h-full flex-col gap-0.5">{list()}</SidebarHoverHighlight>
        </div>
      </div>

      {state?.countError && <Notice>{t('diff.countFailed', { error: state.countError })}</Notice>}
      <div className="shrink-0 px-2"><Separator /></div>
      <footer className="flex shrink-0 items-center gap-2 px-2 py-2">
        <ToggleGroup
          type="single"
          size="xs"
          value={flat ? 'all' : 'grouped'}
          onValueChange={(value) => value && setFlat(value === 'all')}
          aria-label={t('diff.groupsAria')}
        >
          {(['grouped', 'all'] as const).map(value => {
            const selected = flat === (value === 'all')
            return <ToggleGroupItem key={value} value={value}
              className="relative rounded-full px-2.5 font-normal text-muted-foreground data-[state=on]:bg-transparent! data-[state=on]:text-sidebar-foreground solid:data-[state=on]:bg-transparent! solid:data-[state=on]:text-sidebar-foreground">
              {selected ? <motion.span layoutId={modeId} data-diff-mode-pill aria-hidden
                className="pointer-events-none absolute inset-0 rounded-full border border-glass-button-border bg-glass-button-background bg-[image:var(--glass-button-sheen)] shadow-glass-button solid:border-border solid:bg-sidebar-accent solid:bg-none solid:shadow-none"
                transition={reduced ? { duration: 0 } : { type: 'spring', visualDuration: 0.25, bounce: 0 }} /> : null}
              <span className="relative">{t(value === 'all' ? 'diff.flat' : 'diff.group')}</span>
            </ToggleGroupItem>
          })}
        </ToggleGroup>
        <span className="flex-1" />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className={cn('text-muted-foreground', sidebarSurfaceToggle)}
          aria-pressed={tree}
          aria-label={t('diff.treeView')}
          title={t('diff.treeView')}
          onClick={() => setTree(!tree)}
        >
          <ListTree />
        </Button>
      </footer>
    </div>
  )
}

function Notice({ children }: { children: React.ReactNode }) {
  return <div className="px-3 py-2 text-xs text-muted-foreground">{children}</div>
}
