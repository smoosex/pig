/**
 * The changes tab: one scope of the worktree in one scroll region, each file a collapsible section,
 * all of them fed by a single patch read. The scope is the tab's, chosen from the review column or the
 * toolbar's control — the toolbar label and the tab title are the same two words. The review column
 * points here — clicking one of its rows activates this tab, switches it to the row's group and asks it
 * to reveal that file, which is what `focus` carries.
 *
 * Bodies mount only near the viewport and very long ones scroll inside their own region, so opening a
 * worktree with hundreds of changed files does not render hundreds of diffs at once.
 *
 * Which files are folded and which one is being read both live in the store, per worktree: folding is
 * the reader's decision and survives switching tabs, and the reading position is what the review
 * column highlights.
 *
 * A reveal asked for by the review column is one-shot: the request is taken off the store once it has
 * been honoured, so folding the revealed file by hand and leaving the tab keeps it folded on the way
 * back.
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  MessageSquareText,
  Rows3
} from 'lucide-react'
import type { DiffFileEntry, DiffScope } from '../../ipc/api'
import { selectWorktreeAnnotations, useCodeAnnotationsStore } from '../../stores/code-annotations'
import {
  scopeLabel,
  patchKey,
  rememberScrollTop,
  savedScrollTop,
  retainWorktreePatch,
  retainWorktreeWatch,
  useDiffStore
} from '../../stores/diff'
import { useSessionsStore } from '../../stores/sessions'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { cn } from '../../lib/utils'
import type { Translate } from '../../../../shared/i18n'
import { useT } from '../../hooks/useT'
import { DiffCounts } from './DiffCounts'
import { FileTypeIcon } from '../files/FileTypeIcon'
import { STATUS_META, splitPath } from './file-entry'
import {
  SECTION_SCROLL_LINES,
  buildSections,
  materializeSection,
  scopeEntries,
  sectionId,
  type DiffSection,
  type SectionNote
} from './sections'

const DiffBody = lazy(() => import('./DiffBody'))

/** The three scopes in the order the toolbar offers them. */
const SCOPES: DiffScope[] = ['all', 'staged', 'unstaged']

/** Shared empty map, so a worktree with nothing folded does not hand zustand a new object per render. */
const NOTHING_EXPANDED: Record<string, boolean> = {}
const NOTHING_UNTRACKED: Record<string, never> = {}

/** Falls back to this when the list's own gap cannot be read: its `gap-3`. */
const REVEAL_TOP_GAP_PX = 12
/** How long a reveal keeps re-aligning its file after the last change of the canvas height. */
const REVEAL_SETTLE_MS = 700
const REVEAL_DEADLINE_MS = 2_000
const REVEAL_MAX_FRAMES = 120

export function ChangesView({ cwd }: { cwd: string }) {
  const t = useT()
  const diffState = useDiffStore((s) => s.worktrees[cwd])
  const scope =
    useSessionsStore(
      (s) => s.openTabs.find((tab) => tab.kind === 'diff' && tab.cwd === cwd)?.diffScope
    ) ?? 'all'
  const setScope = useSessionsStore((s) => s.setChangesScope)
  const scopeKey = patchKey(cwd, scope)
  const patchState = useDiffStore((s) => s.patches[scopeKey])
  const paths = useRef<string[]>([])
  const diffStyle = useDiffStore((s) => s.diffStyle)
  const setDiffStyle = useDiffStore((s) => s.setDiffStyle)
  const focus = useDiffStore((s) => s.focus)
  const clearFocus = useDiffStore((s) => s.clearFocus)
  const expanded = useDiffStore((s) => s.expanded[cwd]) ?? NOTHING_EXPANDED
  const setExpanded = useDiffStore((s) => s.setExpanded)
  const untracked = useDiffStore((s) => s.untracked[cwd]) ?? NOTHING_UNTRACKED
  const loadUntrackedFile = useDiffStore((s) => s.loadUntrackedFile)
  const setVisiblePath = useDiffStore((s) => s.setVisiblePath)
  const worktreeAnnotations = useCodeAnnotationsStore((s) => selectWorktreeAnnotations(s, cwd))
  const annotationCountsByPath = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of worktreeAnnotations) {
      counts.set(item.path, (counts.get(item.path) ?? 0) + 1)
    }
    return counts
  }, [worktreeAnnotations])
  const list = useRef<HTMLDivElement | null>(null)
  /** A reveal from the review column has already placed this canvas, so no restore may fight it. */
  const revealed = useRef(false)
  /** The file a reveal still has to seat a card-gap below the top of the canvas. */
  const pendingReveal = useRef<{
    path: string
    height: number
    until: number
    deadline: number
    frames: number
    top: number
  } | null>(null)
  const revealFrame = useRef(0)

  function stopReveal(): void {
    pendingReveal.current = null
    if (revealFrame.current) cancelAnimationFrame(revealFrame.current)
    revealFrame.current = 0
  }

  const diff = diffState?.diff
  const entries = scopeEntries(diff, scope)
  const sections = useMemo(
    () => buildSections(diff, patchState?.patch, scope, untracked),
    [diff, patchState?.patch, scope, untracked]
  )
  const ready = patchState?.status === 'ready'
  const pending = patchState?.status === 'loading' && !patchState.patch

  useEffect(() => retainWorktreeWatch(cwd), [cwd])
  useEffect(() => retainWorktreePatch(cwd, scope), [cwd, scope])

  useEffect(() => {
    revealed.current = false
    stopReveal()
  }, [scopeKey])

  // Read through a ref so a refresh of the patch cannot replay the reveal and yank the scroll position.
  useEffect(() => {
    paths.current = sections.map((section) => section.entry.path)
    const pending = pendingReveal.current
    if (pending && !paths.current.includes(pending.path)) stopReveal()
  }, [sections])

  /**
   * Seats a revealed card's header a card-gap below the top of the canvas, the way the list's own
   * rhythm reads. Folding the other files unmounts their bodies while the target's own body mounts
   * a moment later, so the alignment keeps correcting until the canvas stops changing height; a card
   * near the end can be too short to ever reach its seat, and the canvas cannot scroll past its end.
   */
  function alignReveal(): void {
    const pending = pendingReveal.current
    if (!pending) return
    if (performance.now() > pending.deadline || !paths.current.includes(pending.path)) {
      stopReveal()
      return
    }
    const region = list.current
    const element = document.getElementById(sectionId(pending.path))
    if (!region || !element) return
    const delta = element.getBoundingClientRect().top - region.getBoundingClientRect().top - pending.top
    if (Math.abs(delta) > 1) region.scrollTop += delta
    const now = performance.now()
    if (region.scrollHeight !== pending.height) {
      pending.height = region.scrollHeight
      pending.until = now + REVEAL_SETTLE_MS
      return
    }
    if (now > pending.until) pendingReveal.current = null
  }

  /** Rides the frames while a reveal is pending: a diff body grows its card without a commit of ours. */
  function pumpReveal(): void {
    if (revealFrame.current) return
    const tick = () => {
      const pending = pendingReveal.current
      if (pending && ++pending.frames > REVEAL_MAX_FRAMES) stopReveal()
      else alignReveal()
      revealFrame.current = pendingReveal.current ? requestAnimationFrame(tick) : 0
    }
    revealFrame.current = requestAnimationFrame(tick)
  }

  // Frames are throttled in a background window, so a pending reveal must not outlive the mount.
  useEffect(() => () => stopReveal(), [])

  // A panel row asks for one file: open it alone, bring it into view, then drop the request — asking
  // is an action, not a mode, otherwise coming back to the tab would undo the reader's own folds.
  useEffect(() => {
    if (!focus || focus.cwd !== cwd || !ready) return
    const path = focus.path
    revealed.current = true
    clearFocus(cwd)
    setExpanded(cwd, { [path]: true })
    const now = performance.now()
    const region = list.current
    const gap = region ? Number.parseFloat(getComputedStyle(region).rowGap) : Number.NaN
    pendingReveal.current = {
      path,
      height: 0,
      until: now + REVEAL_SETTLE_MS,
      deadline: now + REVEAL_DEADLINE_MS,
      frames: 0,
      top: Number.isFinite(gap) ? gap : REVEAL_TOP_GAP_PX
    }
    alignReveal()
    pumpReveal()
  }, [focus, cwd, ready, clearFocus, setExpanded])

  // Diff bodies mount lazily, so the region is still short when this starts: keep asking until it can
  // hold the offset. A reveal asked for from the review column has the say instead.
  useEffect(() => {
    const target = savedScrollTop(scopeKey)
    if (!ready || !target || revealed.current) return
    let frame = 0
    let tries = 0
    const restore = () => {
      const region = list.current
      if (!region) return
      region.scrollTop = target
      if (region.scrollTop < target && tries++ < 60) frame = requestAnimationFrame(restore)
    }
    // The first attempt is immediate: a backgrounded window gets no animation frames, and coming
    // back to it should already be in the right place.
    restore()
    return () => cancelAnimationFrame(frame)
  }, [ready, focus, cwd, scopeKey])

  // Follow the reading: the review column marks the card that holds the middle of the viewport, so a
  // long card is marked while it is being read instead of only while it touches the top edge.
  const measureNow = useRef<() => void>(() => {})
  useEffect(() => {
    // Nothing measured while the tab is not rendering cards, so a stale closure cannot mark a file
    // in a worktree that is no longer on screen.
    measureNow.current = () => {}
    if (!ready) return
    const region = list.current
    if (!region) return
    let frame = 0
    const run = () => {
      const order = paths.current
      if (!order.length) return
      // A canvas that fits on screen keeps its first card marked, and at the very bottom the last card
      // can be too short to ever reach the middle of the region.
      const scrollable = region.scrollHeight > region.clientHeight + 4
      const atEnd = region.scrollTop + region.clientHeight >= region.scrollHeight - 4
      if (!scrollable) {
        setVisiblePath(cwd, order[0])
        return
      }
      if (atEnd) {
        setVisiblePath(cwd, order[order.length - 1])
        return
      }
      const middle = region.getBoundingClientRect().top + region.clientHeight / 2
      // Cards sit in vertical order inside the scroll container; binary-search the crossing instead of
      // calling getBoundingClientRect() on every card in thousand-file diffs.
      let lo = 0
      let hi = order.length - 1
      let candidateIdx = 0
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1
        const element = document.getElementById(sectionId(order[mid]!))
        if (!element) {
          lo = mid + 1
          continue
        }
        const rect = element.getBoundingClientRect()
        if (rect.top <= middle && rect.bottom >= middle) {
          setVisiblePath(cwd, order[mid]!)
          return
        }
        if (rect.top < middle) {
          candidateIdx = mid
          lo = mid + 1
        } else {
          hi = mid - 1
        }
      }
      let current = order[candidateIdx]!
      let closest = Number.POSITIVE_INFINITY
      for (const idx of [candidateIdx - 1, candidateIdx, candidateIdx + 1]) {
        if (idx < 0 || idx >= order.length) continue
        const path = order[idx]!
        const element = document.getElementById(sectionId(path))
        if (!element) continue
        const rect = element.getBoundingClientRect()
        if (rect.top <= middle && rect.bottom >= middle) {
          current = path
          break
        }
        const distance = Math.min(Math.abs(rect.top - middle), Math.abs(rect.bottom - middle))
        if (distance < closest) {
          closest = distance
          current = path
        }
      }
      setVisiblePath(cwd, current)
    }
    const measure = () => {
      frame = 0
      run()
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    measureNow.current = run
    // The position is recorded on the event, not in the frame callback: frames are throttled when the
    // window is in the background, and the reading position should not be lost to that.
    const onScroll = () => {
      rememberScrollTop(scopeKey, region.scrollTop)
      schedule()
    }
    // The reader has the last word: touching the canvas ends a reveal that is still settling.
    const takenOver = () => stopReveal()
    measure()
    region.addEventListener('scroll', onScroll, { passive: true })
    region.addEventListener('wheel', takenOver, { passive: true })
    region.addEventListener('pointerdown', takenOver)
    region.addEventListener('touchstart', takenOver, { passive: true })
    window.addEventListener('resize', schedule)
    const contentEl = region.firstElementChild
    const observer =
      contentEl && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            alignReveal()
            schedule()
          })
        : null
    if (contentEl && observer) observer.observe(contentEl)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      observer?.disconnect()
      region.removeEventListener('scroll', onScroll)
      region.removeEventListener('wheel', takenOver)
      region.removeEventListener('pointerdown', takenOver)
      region.removeEventListener('touchstart', takenOver)
      window.removeEventListener('resize', schedule)
    }
  }, [ready, cwd, scopeKey, sections, setVisiblePath])

  // A fold or target change moves the cards after commit; re-align synchronously so background windows
  // without animation frames still land accurately, while ResizeObserver catches lazy bodies and fonts.
  useEffect(() => {
    alignReveal()
    measureNow.current()
  }, [ready, cwd, scopeKey, sections, expanded, focus])

  const anyExpanded = sections.some((section) => expanded[section.entry.path] === true)

  return (
    <div className="glass-code-surface flex min-h-0 flex-1 flex-col [--diffs-gap-block:0px]">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-glass-border pl-3 pr-2 solid:border-border">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="gap-0.5 px-1 text-xs font-medium"
              aria-label={t('diff.scopeAria')}
            >
              <ChevronDown className="size-3 text-muted-foreground" />
              {scopeLabel(t, scope)}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup value={scope} onValueChange={(value) => setScope(cwd, value as DiffScope)}>
              {SCOPES.map((value) => (
                <DropdownMenuRadioItem key={value} value={value} className="text-xs">
                  {scopeLabel(t, value)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="text-xs tabular-nums text-muted-foreground">{t('diff.changeCount', { count: entries.length })}</span>
        {entries.length > 0 && <DiffCounts entries={entries} />}
        <span className="flex-1" />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={anyExpanded ? t('diff.collapseAll') : t('diff.expandAll')}
          disabled={!sections.length}
          onClick={() =>
            setExpanded(cwd, anyExpanded ? {} : Object.fromEntries(sections.map((s) => [s.entry.path, true])))
          }
        >
          {anyExpanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
        </Button>
        <ToggleGroup
          type="single"
          variant="outline"
          spacing={0.5}
          size="xs"
          value={diffStyle}
          onValueChange={(value) => value && setDiffStyle(value as 'unified' | 'split')}
          aria-label={t('diff.layout')}
        >
          <ToggleGroupItem value="unified" aria-label={t('diff.unified')}>
            <Rows3 />
          </ToggleGroupItem>
          <ToggleGroupItem value="split" aria-label={t('diff.sideBySide')}>
            <Columns2 />
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {/* Same surface as the conversation, so the diff reads as part of the chat rather than a panel. */}
      <div
        ref={list}
        className={cn(
          'flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto bg-transparent p-3 solid:bg-chat-background',
          '[scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
        )}
      >
        {renderList()}
      </div>
    </div>
  )

  function renderList() {
    if (!diffState) return <Notice flush>{t('diff.reading')}</Notice>
    if (diffState.watchError) return <Notice flush>{diffState.watchError}</Notice>
    if (pending && !diffState.diff) return <Notice flush>{t('diff.reading')}</Notice>
    if (diffState.status === 'error') return <Notice flush>{diffState.error}</Notice>
    if (patchState?.status === 'error') return <Notice flush>{patchState.error}</Notice>
    if (!diff?.git) return <Notice flush>{t('diff.notGit')}</Notice>
    if (!sections.length) return <Notice flush>{emptyText(scope, t)}</Notice>
    return (
      <>
        {patchState?.patch?.truncated ? <Notice flush>{t('diff.truncated')}</Notice> : null}
        {sections.map((section) => {
          const entry = section.entry
          const meta = STATUS_META[entry.status]
          const { name, directory } = splitPath(entry.path)
          const open = expanded[entry.path] === true
          const lines = (entry.additions ?? 0) + (entry.deletions ?? 0)
          const fileAnnotationCount = annotationCountsByPath.get(entry.path) ?? 0
          return (
            <section
              key={`${scopeKey}\u0000${entry.path}`}
              id={sectionId(entry.path)}
              className="shrink-0 overflow-hidden rounded-lg [clip-path:inset(0_round_var(--radius-lg))] border border-glass-border bg-glass-composer-background/60 shadow-sm transition-[background-color,border-color] duration-200 ease-in-out motion-reduce:transition-none solid:border-border solid:bg-popover"
            >
              <button
                type="button"
                title={entry.path}
                aria-expanded={open}
                onClick={() => setExpanded(cwd, { ...expanded, [entry.path]: !open })}
                className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-xs hover:bg-glass-prompt-foreground/8 solid:hover:bg-accent/60"
              >
                <ChevronRight className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')} />
                <span className={cn('w-2.5 shrink-0 font-medium', meta.className)} aria-label={t(meta.labelKey)}>
                  {meta.letter}
                </span>
                <FileTypeIcon path={entry.path} className="size-3.5 shrink-0 text-muted-foreground" />
                <span className={cn('shrink-0 truncate font-medium', entry.status === 'deleted' && 'line-through')}>
                  {name}
                </span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground" dir="rtl">
                  {directory}
                </span>
                {fileAnnotationCount > 0 ? (
                  <span
                    data-diff-card-annotation-count={entry.path}
                    className="inline-flex shrink-0 items-center gap-1 text-warning tabular-nums"
                  >
                    <MessageSquareText className="size-3" aria-hidden />
                    {fileAnnotationCount}
                  </span>
                ) : null}
                {entry.additions === null ? null : (
                  <span className="shrink-0 tabular-nums text-success">+{entry.additions}</span>
                )}
                {entry.deletions === null ? null : (
                  <span className="shrink-0 tabular-nums text-destructive">-{entry.deletions}</span>
                )}
              </button>
              {open ? (
                <div className="border-t border-glass-border solid:border-border">
                  <SectionBody
                    cwd={cwd}
                    scope={scope}
                    section={section}
                    load={loadUntrackedFile}
                    scroll={lines > SECTION_SCROLL_LINES}
                  />
                </div>
              ) : null}
            </section>
          )
        })}
      </>
    )
  }
}

/**
 * A diff body is the expensive part of the tab, so it waits until it is scrolled near and, when it is
 * long, gets its own scroll region instead of stretching the page. An untracked file has to be read
 * from main first, which is what `pending` says, and the body keeps drawing the diff it already had
 * while that read is on its way.
 */
function SectionBody({
  cwd,
  scope,
  section,
  load,
  scroll
}: {
  cwd: string
  scope: DiffScope
  section: DiffSection
  load: (cwd: string, path: string) => Promise<void>
  scroll: boolean
}) {
  const t = useT()
  const ref = useRef<HTMLDivElement | null>(null)
  const diffStyle = useDiffStore((s) => s.diffStyle)
  const [near, setNear] = useState(false)
  const resolved = useMemo(() => near ? materializeSection(section) : section, [near, section])
  const { entry, fileDiff, note, bytes, message, pending } = resolved
  const preparing = !near && section.source !== undefined
  const shown = useRef<DiffSection['fileDiff']>(null)
  if (fileDiff) shown.current = fileDiff

  useEffect(() => {
    const node = ref.current
    if (!node || near) return
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((record) => record.isIntersecting)) setNear(true)
      },
      { rootMargin: '800px 0px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [near])

  useEffect(() => {
    if (near && pending && entry.status === 'untracked') void load(cwd, entry.path)
  }, [near, pending, cwd, entry.path, entry.status, load])

  // A note is why this file has nothing to draw, so it wins over a diff that is only still here from an
  // earlier read of the same card.
  const drawing = note ? null : (fileDiff ?? shown.current)
  // No padding of its own: the diff draws its own line grid edge to edge.
  return (
    <div ref={ref} className="text-xs">
      {drawing ? (
        near ? (
          <Suspense fallback={<Notice>{t('diff.rendering')}</Notice>}>
            <DiffBody
              fileDiff={drawing}
              style={diffStyle}
              scroll={scroll}
              cwd={cwd}
              path={entry.path}
              scope={scope}
            />
          </Suspense>
        ) : (
          <Notice>{t('diff.preparing')}</Notice>
        )
      ) : pending || preparing ? (
        <Notice>
          {near && pending && entry.status === 'untracked' ? t('diff.loadingFile') : t('diff.preparing')}
        </Notice>
      ) : (
        <Notice>{noteText(note, entry, bytes, message, t)}</Notice>
      )}
    </div>
  )
}

function noteText(
  note: SectionNote,
  entry: DiffFileEntry,
  bytes: number | undefined,
  message: string | undefined,
  t: Translate
): string {
  switch (note) {
    case 'binary':
      return t('diff.binary')
    case 'too-large':
      return bytes
        ? t('diff.tooLarge', { size: Math.round(bytes / 1024 / 1024) })
        : t('diff.tooLargeUnknown')
    case 'changed':
      return t('diff.nowSymlink')
    case 'failed':
      return message ? t('diff.readFailed', { error: message }) : t('diff.readFailedPlain')
    case 'truncated':
      return t('diff.tooLargeDiff')
    case 'unparsed':
      return message
        ? t('diff.parseFailed', { error: message })
        : t('diff.parseFailedPlain')
    default:
      return entry.status === 'deleted' ? t('diff.deleted') : t('diff.noChanges')
  }
}

/** What an empty canvas means depends on what it was asked for. */
function emptyText(scope: DiffScope, t: Translate): string {
  if (scope === 'staged') return t('diff.emptyStaged')
  return t('diff.emptyWorktree')
}

/** `flush` is for notices that sit in the padded list itself rather than inside a file card. */
function Notice({ children, flush }: { children: React.ReactNode; flush?: boolean }) {
  return <div className={cn('py-2 text-xs text-muted-foreground', flush ? 'px-1' : 'px-3')}>{children}</div>
}
