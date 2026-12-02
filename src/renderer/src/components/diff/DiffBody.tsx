import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowUpRight } from 'lucide-react'
import {
  FileDiff,
  Virtualizer,
  type FileDiffMetadata,
  type FileDiffOptions,
  type SelectedLineRange
} from '@pierre/diffs/react'
import type { DiffScope } from '../../ipc/api'
import { useDarkMode } from '../../lib/useDarkMode'
import { useT } from '../../hooks/useT'
import { selectWorktreeAnnotations, useCodeAnnotationsStore } from '../../stores/code-annotations'
import { useSessionsStore } from '../../stores/sessions'
import { useFilesStore } from '../../stores/files'
import {
  resolveClickedGutterAnnotationIcon,
  syncDiffShadowAnnotations
} from '../annotations/code-annotation-markers'
import {
  FloatingAnnotationPopover,
  measureShadowSelectionRect,
  type FloatingAnnotationState,
  type RectLike
} from '../annotations/FloatingAnnotationPopover'
import {
  extractDiffSnippet,
  normalizeDiffRange,
  readDiffTextSelection
} from '../annotations/diff-snippet'
import { Button } from '../ui/button'
import type { DiffStyle } from '../../stores/diff'
import { fileDiffOptions } from './diff-options'

/**
 * Loaded only once a diff is on screen: `@pierre/diffs` pulls the Shiki renderer along with it, and
 * sessions that never open a change should not pay for it.
 *
 * `preferredHighlighter` is asked for on purpose: the shared highlighter takes its engine from
 * whichever call creates it first, and the WASM engine is several times faster than the JS one.
 *
 * Every card here can be followed into the file it came from: the library's gutter utility marks the
 * hovered row, and following one asks for the file tab and the line the row stands for. Only the
 * additions side is followed — a deletion's number belongs to the file as it was, which a tab cannot
 * show — so the affordance is dropped rather than pointed at a line that is not there.
 *
 * Selecting line numbers or dragging text shows a floating trigger pill above the diff; clicking the
 * pill opens a floating Popover composer, while saved annotations mark their covered diff lines and
 * render a clickable end-of-line pill without inserting embedded rows into the diff grid.
 */
export default function DiffBody({
  cwd,
  path,
  scope,
  fileDiff,
  style,
  scroll
}: {
  cwd: string
  path: string
  scope?: DiffScope
  fileDiff: FileDiffMetadata
  style: DiffStyle
  /** A long diff scrolls inside its own region instead of stretching the changes list. */
  scroll: boolean
}) {
  const dark = useDarkMode()
  const t = useT()
  const hostRef = useRef<HTMLDivElement>(null)
  const lastPointerRef = useRef({ x: 64, y: 64 })
  const follow = useLineFollow(cwd, path)
  const worktreeAnnotations = useCodeAnnotationsStore((state) =>
    selectWorktreeAnnotations(state, cwd)
  )
  const pathDiffAnnotations = useMemo(
    () =>
      worktreeAnnotations.filter((item) => item.source === 'diff' && item.path === path),
    [path, worktreeAnnotations]
  )
  const annotationsRef = useRef(pathDiffAnnotations)
  annotationsRef.current = pathDiffAnnotations
  const fallbackLabel = t('annotations.markedLabel')
  const fallbackLabelRef = useRef(fallbackLabel)
  fallbackLabelRef.current = fallbackLabel
  const fileDiffRef = useRef(fileDiff)
  fileDiffRef.current = fileDiff

  const [floating, setFloating] = useState<{
    state: FloatingAnnotationState
    selectedLines: SelectedLineRange | null
  } | null>(null)

  useEffect(() => {
    setFloating(null)
  }, [cwd, path, scope])

  useLayoutEffect(() => {
    syncDiffShadowAnnotations(
      hostRef.current,
      fileDiff,
      pathDiffAnnotations,
      fallbackLabel
    )
  }, [fallbackLabel, fileDiff, pathDiffAnnotations, style])

  const closeFloating = useCallback(() => setFloating(null), [])

  const showTriggerForRange = useCallback(
    (
      range: SelectedLineRange | null,
      options?: {
        selectedText?: string
        anchorRect?: RectLike
        selectionSource?: 'lines' | 'text'
      }
    ) => {
      if (!range) {
        setFloating(null)
        return
      }
      const normalized = normalizeDiffRange(fileDiff, range)
      const snippet = extractDiffSnippet(fileDiff, range, options?.selectedText)
      const pointerSnapshot = { ...lastPointerRef.current }
      const resolveAnchorRect = () =>
        measureShadowSelectionRect(hostRef.current, pointerSnapshot)
      const initialRect = options?.anchorRect ?? resolveAnchorRect()
      setFloating({
        selectedLines: normalized.selectedLines,
        state: {
          stage: 'trigger',
          anchorRect: initialRect,
          resolveAnchorRect: options?.anchorRect ? undefined : resolveAnchorRect,
          selectionSource: options?.selectionSource ?? 'lines',
          draft: {
            cwd,
            path,
            source: 'diff',
            side: normalized.endSide,
            startSide: normalized.startSide,
            startLine: normalized.startLine,
            endLine: normalized.endLine,
            ...(scope ? { diffScope: scope } : {}),
            snippet
          }
        }
      })
    },
    [cwd, fileDiff, path, scope]
  )

  const options = useMemo<FileDiffOptions<undefined, undefined>>(
    () => ({
      ...fileDiffOptions(dark, style),
      ...follow.options,
      enableLineSelection: true,
      onLineSelectionEnd: (range) => showTriggerForRange(range, { selectionSource: 'lines' }),
      onPostRender: (_node, _instance, phase) => {
        if (phase === 'unmount') return
        syncDiffShadowAnnotations(
          hostRef.current,
          fileDiffRef.current,
          annotationsRef.current,
          fallbackLabelRef.current
        )
      }
    }),
    [dark, style, follow.options, showTriggerForRange]
  )

  const recordPointer = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      lastPointerRef.current = { x: event.clientX, y: event.clientY }
    }
  }, [])

  const handlePointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      recordPointer(event)
      if (event.button !== 0) return
      const target = event.target
      if (target instanceof Element && target.closest('button, textarea, input, [role="menuitem"]')) {
        return
      }
      const host = hostRef.current
      if (!host) return
      const selected = readDiffTextSelection(host)
      if (!selected) return
      const sel = window.getSelection()
      const domRect = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).getBoundingClientRect() : null
      const anchorRect: RectLike | undefined =
        domRect && (domRect.width > 0 || domRect.height > 0)
          ? { left: domRect.left, top: domRect.top, width: domRect.width, height: domRect.height }
          : undefined
      showTriggerForRange(selected.range, {
        selectedText: selected.selectedText,
        anchorRect,
        selectionSource: 'text'
      })
    },
    [recordPointer, showTriggerForRange]
  )

  const handlePointerDownCapture = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      recordPointer(event)
      const hit = resolveClickedGutterAnnotationIcon(event.nativeEvent, pathDiffAnnotations)
      if (!hit) return
      event.preventDefault()
      event.stopPropagation()
      setFloating({
        selectedLines: null,
        state: {
          stage: 'inspect',
          cwd,
          annotationIds: hit.annotations.map((ann) => ann.id),
          anchorRect: hit.anchorRect
        }
      })
    },
    [cwd, pathDiffAnnotations, recordPointer]
  )

  const utility = follow.renderGutterUtility
  const diffNode = (
    <FileDiff
      fileDiff={fileDiff}
      options={options}
      selectedLines={floating?.selectedLines ?? null}
      renderGutterUtility={utility}
    />
  )

  return (
    <div
      ref={hostRef}
      onPointerDownCapture={handlePointerDownCapture}
      onPointerUp={handlePointerUp}
    >
      {scroll ? (
        <Virtualizer className="max-h-[70vh] overflow-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {diffNode}
        </Virtualizer>
      ) : (
        diffNode
      )}
      <FloatingAnnotationPopover
        state={floating?.state ?? null}
        onOpenComposer={() =>
          setFloating((current) =>
            current && current.state.stage === 'trigger'
              ? { ...current, state: { ...current.state, stage: 'composer' } }
              : current
          )
        }
        onClose={closeFloating}
      />
    </div>
  )
}

/** The row the pointer is on, as the library's own hovered-line getter spells it. */
interface HoveredLine {
  lineNumber: number
  side: 'deletions' | 'additions'
}

/**
 * Keeps whether the pointer is on a row, so the utility can decide whether there is anything to follow,
 * and hands the follow itself over to the tabs and the file store.
 *
 * The row itself is read back off the interaction manager when the affordance is drawn, because that is
 * the one the library moves the utility slot onto: a callback's argument is the row the pointer entered,
 * which is one pointer move behind the row being drawn. So the callbacks only say whether there is a row
 * at all, and the getter is the only thing that names the line the affordance points at.
 */
interface LineHoverSignal {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => number
  isHovered: () => boolean
}

/**
 * Isolated leaf for the gutter follow button: moving across diff lines notifies only this button
 * instead of re-rendering `DiffBody` and `<FileDiff>`.
 */
function DiffLineFollowButton({
  cwd,
  path,
  getHoveredLine,
  signal
}: {
  cwd: string
  path: string
  getHoveredLine: () => HoveredLine | undefined
  signal: LineHoverSignal
}) {
  useSyncExternalStore(signal.subscribe, signal.getSnapshot, signal.getSnapshot)
  const t = useT()
  const openFileTab = useSessionsStore((state) => state.openFileTab)
  const revealLine = useFilesStore((state) => state.revealLine)
  const row = signal.isHovered() ? getHoveredLine() : undefined
  if (!row || row.side !== 'additions') return null
  const label = t('diff.followLine', { line: row.lineNumber })
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      title={label}
      // The slot is a light-DOM node the shadow tree stretches over the row's number cell, so it is
      // placed with the app's own spacing and colors rather than the library's built-in button.
      className="size-4 rounded-sm bg-glass-composer-background text-muted-foreground solid:bg-code-background hover:bg-accent solid:hover:bg-accent hover:text-accent-foreground"
      onClick={() => {
        void openFileTab(cwd, path, { preview: true })
        revealLine(cwd, path, row.lineNumber)
      }}
    >
      <ArrowUpRight className="size-3" aria-hidden />
    </Button>
  )
}

function useLineFollow(cwd: string, path: string) {
  const signalRef = useRef<{
    hovered: boolean
    version: number
    listeners: Set<() => void>
    api: LineHoverSignal
  } | null>(null)
  if (!signalRef.current) {
    const state = {
      hovered: false,
      version: 0,
      listeners: new Set<() => void>(),
      api: {
        subscribe: (listener: () => void) => {
          state.listeners.add(listener)
          return () => { state.listeners.delete(listener) }
        },
        getSnapshot: () => state.version,
        isHovered: () => state.hovered
      }
    }
    signalRef.current = state
  }

  const options = useMemo<
    Pick<FileDiffOptions<undefined, undefined>, 'enableGutterUtility' | 'onLineEnter' | 'onLineLeave'>
  >(
    () => ({
      enableGutterUtility: true,
      onLineEnter: () => {
        const state = signalRef.current!
        state.hovered = true
        state.version += 1
        for (const listener of state.listeners) listener()
      },
      onLineLeave: () => {
        const state = signalRef.current!
        if (!state.hovered) return
        state.hovered = false
        state.version += 1
        for (const listener of state.listeners) listener()
      }
    }),
    []
  )

  const renderGutterUtility = useCallback(
    (getHoveredLine: () => HoveredLine | undefined) => (
      <DiffLineFollowButton
        cwd={cwd}
        path={path}
        getHoveredLine={getHoveredLine}
        signal={signalRef.current!.api}
      />
    ),
    [cwd, path]
  )

  return { options, renderGutterUtility }
}
