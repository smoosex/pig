/**
 * The file column: one worktree's files, read one level at a time as the reader opens them. A directory
 * opens in place, a file opens — or comes back to — its own tab, and the file a tab is showing is marked
 * here so the column and the strip agree about what is being read.
 *
 * What git ignores is dimmed, and the toolbar's toggle hides those rows outright, which makes a directory
 * like `node_modules` bearable without hiding the fact that it is there.
 *
 * Right-clicking a row — or the space below the last one — offers what the tree can be asked to do to it.
 * A new entry and a rename both become a row with a field in it, so the name is typed where the thing
 * will be rather than in a box over it; the rows below are the tree's own, the field included.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useReducedMotion } from 'motion/react'
import { ChevronRight, ChevronsDownUp, Crosshair, Eye, EyeOff, Folder, FolderOpen } from 'lucide-react'
import { watchWorktreeFiles, useFilesStore } from '../../stores/files'
import { useDiffStore } from '../../stores/diff'
import type { DiffFileEntry, DiffFileStatus } from '../../ipc/api'
import { STATUS_META } from '../diff/file-entry'
import { useSessionsStore } from '../../stores/sessions'
import { useT } from '../../hooks/useT'
import { cn, popoverScroll } from '../../lib/utils'
import { Button } from '../ui/button'
import { sidebarRowSurface, sidebarSurfaceToggle } from '../sidebar/sidebar-surface'
import { SidebarHoverHighlight } from '../sidebar/SidebarHoverHighlight'
import { FileTypeIcon } from './FileTypeIcon'
import { FileTreeMenu } from './FileTreeMenu'
import { TreeNameField } from './TreeNameField'
import { useTreeDrafts } from './useTreeDrafts'
import { treeRows, type TreeRow } from './tree-rows'
import { useFileFilter } from './useFileFilter'
import { WorkspaceFilter } from '../panel/WorkspaceFilter'
import { fileDragProps } from '../composer/file-drag'

// Include ancestors even when the directory hasn't been expanded or the file was removed.
function indexChanges(entries: readonly DiffFileEntry[]) {
  const files = new Map<string, DiffFileStatus>()
  const directories = new Map<string, DiffFileStatus>()
  const markParents = (path: string, status: DiffFileStatus) => {
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
      const directory = path.slice(0, end)
      const previous = directories.get(directory)
      if (previous === status || previous === 'conflicted') break
      // Mixed folders use the modified color unless any descendant has a conflict.
      directories.set(directory, previous && status !== 'conflicted' ? 'modified' : status)
    }
  }
  for (const { path, origPath, status } of entries) {
    files.set(path, status)
    markParents(path, status)
    if (origPath) markParents(origPath, status)
  }
  return { files, directories }
}

export function FileTree({ cwd, hidden = false }: { cwd: string; hidden?: boolean }) {
  const t = useT()
  const reduced = useReducedMotion()
  const [query, setQuery] = useState('')
  const [locate, setLocate] = useState<string | null>(null)
  const [menuTarget, setMenuTarget] = useState<{ path: string; kind: 'file' | 'directory' | 'link' } | null>(null)
  const scrollArea = useRef<HTMLDivElement>(null)
  const hiddenCwdRef = useRef<string | null>(hidden ? cwd : null)
  const changes = useDiffStore((state) => {
    const worktree = state.worktrees[cwd]
    return !worktree?.watchError && worktree?.diff?.git ? worktree.diff.all : undefined
  })
  const git = useMemo(() => indexChanges(changes ?? []), [changes])
  const trees = useFilesStore((state) => state.trees[cwd])
  const searchRevision = useFilesStore((state) => state.searchRevisions[cwd] ?? 0)
  const expanded = useFilesStore((state) => state.expanded[cwd])
  const hideIgnored = useFilesStore((state) => state.hideIgnored)
  const loadDirectory = useFilesStore((state) => state.loadDirectory)
  const toggleDirectory = useFilesStore((state) => state.toggleDirectory)
  const setHideIgnored = useFilesStore((state) => state.setHideIgnored)
  const collapseDirectories = useFilesStore(state => state.collapseDirectories)
  const filter = useFileFilter(cwd, query, hideIgnored, searchRevision)
  const filtering = !!query.trim()
  const openFileTab = useSessionsStore((state) => state.openFileTab)
  const drafts = useTreeDrafts(cwd)
  const shownPath = useSessionsStore((state) => {
    const tab = state.openTabs.find((item) => item.id === state.activeTabId)
    return tab?.kind === 'file' && tab.cwd === cwd ? tab.path ?? null : null
  })

  useEffect(() => {
    watchWorktreeFiles()
    setQuery(''); setLocate(null)
    void loadDirectory(cwd, '')
  }, [cwd, loadDirectory])

  // While the panel was hidden, the worktree watcher may have been released with no other holder.
  // Refresh the directory snapshot (without clearing search or expansion state) when returning to the same cwd.
  useEffect(() => {
    if (hidden) {
      hiddenCwdRef.current = cwd
      return
    }
    if (hiddenCwdRef.current !== cwd) return
    hiddenCwdRef.current = null
    if (useFilesStore.getState().trees[cwd]?.['']) {
      useFilesStore.getState().refreshWorktree(cwd)
    } else {
      void loadDirectory(cwd, '')
    }
  }, [cwd, hidden, loadDirectory])

  // Search hits may have no loaded ancestors; naming must reveal the parent chain too.
  const draft = drafts.draft
  useEffect(() => {
    if (!draft) return
    const directory = draft.kind === 'rename' ? draft.path.split('/').slice(0, -1).join('/') : draft.directory
    if (directory) useFilesStore.getState().ensureDirectory(cwd, directory)
    setQuery('')
  }, [cwd, draft])

  const tree = useMemo(
    () => treeRows(trees ?? {}, expanded ?? {}, hideIgnored, draft),
    [trees, expanded, hideIgnored, draft]
  )
  const rows: TreeRow[] = filtering ? filter.entries.map(entry => ({ entry, depth: 0 })) : tree
  useEffect(() => {
    if (!locate || filtering) return
    if (locate !== shownPath) { setLocate(null); return }
    if (hideIgnored && Object.values(trees ?? {}).some(level => level.entries?.some(entry => entry.ignored && (locate === entry.path || locate.startsWith(entry.path + '/'))))) {
      setHideIgnored(false)
      return
    }
    const row = [...(scrollArea.current?.querySelectorAll<HTMLElement>('[data-file-path]') ?? [])].find(element => element.dataset.filePath === locate)
    if (row) { row.scrollIntoView({ block: 'nearest', behavior: reduced ? 'instant' : 'smooth' }); setLocate(null) }
  }, [locate, shownPath, filtering, trees, expanded, hideIgnored, setHideIgnored, reduced])
  const root = trees?.['']
  const notice = filtering ? (filter.error ?? (filter.loading ? t('file.searching') : rows.length === 0 ? t('file.noMatch') : null)) : root?.status === 'error'
    ? root.error
    : root?.status === 'loading'
      ? t('file.loading')
      : rows.length === 0
        ? t('file.emptyTree')
        : null

  return (
    <div className="flex min-h-0 flex-1 flex-col pb-2">
      <WorkspaceFilter label={t('panel.filterFiles')} value={query} onChange={setQuery} disabled={!!draft}>
        <Button variant="ghost" size="icon-xs" className={cn('shrink-0 text-muted-foreground', sidebarSurfaceToggle)} aria-pressed={hideIgnored}
          aria-label={hideIgnored ? t('file.showIgnored') : t('file.hideIgnored')} title={hideIgnored ? t('file.showIgnored') : t('file.hideIgnored')} onClick={() => setHideIgnored(!hideIgnored)}>
          {hideIgnored ? <EyeOff /> : <Eye />}
        </Button>
        <Button variant="ghost" size="icon-xs" className="shrink-0 text-muted-foreground" disabled={!shownPath || !!draft} aria-label={t('file.locateCurrent')} title={t('file.locateCurrent')}
          onClick={() => { if (!shownPath) return; setQuery(''); useFilesStore.getState().ensureDirectory(cwd, shownPath.split('/').slice(0, -1).join('/')); setLocate(shownPath) }}><Crosshair /></Button>
        <Button variant="ghost" size="icon-xs" className="shrink-0 text-muted-foreground" disabled={!!draft} aria-label={t('file.collapseAll')} title={t('file.collapseAll')}
          onClick={() => { setQuery(''); setLocate(null); collapseDirectories(cwd) }}><ChevronsDownUp /></Button>
      </WorkspaceFilter>
      <div ref={scrollArea} className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto pb-1', popoverScroll)}>
        <FileTreeMenu target={menuTarget} drafts={drafts}>
          <div
            className="flex min-h-full flex-col"
            onContextMenuCapture={(event) => {
              const button = event.target instanceof Element ? event.target.closest<HTMLElement>('button[data-file-path]') : null
              const path = button?.dataset.filePath
              const entry = path ? rows.find((row) => !row.draft && row.entry.path === path)?.entry : undefined
              setMenuTarget(entry ? { path: entry.path, kind: entry.kind } : null)
            }}
          >
            <SidebarHoverHighlight className="flex min-h-full flex-1 flex-col gap-0.5 px-1">
              {notice && !draft ? <p role={filtering && filter.error ? 'alert' : undefined} className="px-3 py-2 text-xs text-muted-foreground">{notice}</p> : null}
              {rows.map(({ entry, depth, draft: naming }) => {
                const open = entry.kind === 'directory' && expanded?.[entry.path] === true
                if (naming) {
                  return (
                    <TreeNameField
                      key={`naming\u0000${naming}\u0000${entry.path}`}
                      depth={depth}
                      // A rename keeps the kind of the row it is naming; a new entry is what was asked for.
                      directory={entry.kind === 'directory'}
                      initial={naming === 'rename' ? entry.name : ''}
                      path={entry.path || undefined}
                      onCommit={drafts.commit}
                      onCancel={drafts.cancel}
                    />
                  )
                }
                const directory = entry.kind === 'directory'
                const status = (directory ? git.directories : git.files).get(entry.path)
                const meta = status && STATUS_META[status]
                const iconClass = cn('size-3.5 shrink-0', meta?.className ?? 'text-muted-foreground')
                return (
                  <button
                    key={entry.path}
                    type="button"
                    data-sidebar-hover-row
                    data-sidebar-selected={shownPath === entry.path || undefined}
                    title={entry.path}
                    data-file-path={entry.path}
                    {...fileDragProps({ cwd, path: entry.path, isDirectory: entry.kind === 'directory' })}
                    // The indent is the row's own, not a nested container's: a row has to keep the column's
                    // full width for the hover background to reach both edges.
                    style={{ paddingInlineStart: `${4 + depth * 12}px` }}
                    onClick={() =>
                      entry.kind === 'directory'
                        ? filtering ? (setQuery(''), useFilesStore.getState().ensureDirectory(cwd, entry.path)) : toggleDirectory(cwd, entry.path)
                        : void openFileTab(cwd, entry.path, { preview: true })
                    }
                    onDoubleClick={() => {
                      if (entry.kind !== 'directory') {
                        void openFileTab(cwd, entry.path, { preview: false })
                      }
                    }}
                    className={cn(
                      'relative flex w-full select-none items-center gap-1.5 rounded-sm py-1 pr-1 text-left text-xs [content-visibility:auto] [contain-intrinsic-size:auto_24px]',
                      sidebarRowSurface(shownPath === entry.path),
                      entry.ignored && 'text-muted-foreground',
                      shownPath === entry.path && 'text-sidebar-accent-foreground'
                    )}
                  >
                    {entry.kind === 'directory' ? (
                      <ChevronRight
                        className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
                      />
                    ) : (
                      <span className="size-3.5 shrink-0" />
                    )}
                    {directory ? (
                      open ? <FolderOpen className={iconClass} /> : <Folder className={iconClass} />
                    ) : (
                      <FileTypeIcon path={entry.path} className={iconClass} />
                    )}
                    <span className={cn('truncate', meta?.className)}>{filtering ? entry.path : entry.name}</span>
                    {meta && !directory ? (
                      <span
                        className={cn('ml-auto w-3.5 shrink-0 text-center font-medium', meta.className)}
                        title={t(meta.labelKey)}
                        aria-label={t(meta.labelKey)}
                      >
                        {meta.letter}
                      </span>
                    ) : meta ? (
                      <span
                        role="img"
                        className={cn('mr-1 ml-auto size-1.5 shrink-0 rounded-full bg-current', meta.className)}
                        title={t('file.containsChanges')}
                        aria-label={t('file.containsChanges')}
                      />
                    ) : null}
                  </button>
                )
              })}
              {filtering && filter.truncated ? <p role="status" className="px-3 py-2 text-xs text-muted-foreground">{t('file.searchTruncated')}</p> : null}
              {/* The space left over answers for the worktree root when right-clicked. */}
              <div className="min-h-8 flex-1" />
            </SidebarHoverHighlight>
          </div>
        </FileTreeMenu>
      </div>

    </div>
  )
}
