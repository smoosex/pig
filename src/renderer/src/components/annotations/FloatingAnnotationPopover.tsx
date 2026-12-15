/**
 * Floating annotation UI shared across file code editors, Markdown previews, and diffs:
 * 1. `stage: 'trigger'`: renders a compact floating "Add annotation" pill over the selection without
 *    shifting document layout or stealing focus.
 * 2. `stage: 'composer'`: clicking the pill opens a floating `Popover` anchored to the selection with
 *    a comment input, "Ask Agent" session picker, and "Add annotation".
 * 3. `stage: 'inspect'`: clicking an existing annotation marker opens a floating `Popover` to view,
 *    edit, send, or delete the saved annotation(s) in place.
 */
import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronDown,
  LoaderCircle,
  MessageSquarePlus,
  MessageSquareShare,
  Pencil,
  Send,
  Trash2
} from 'lucide-react'
import {
  formatAnnotationRange,
  type CodeAnnotation,
  type CodeAnnotationSide,
  type CodeAnnotationSource
} from '../../../../shared/code-annotations'
import type { DiffScope } from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { isComposingKey } from '../../lib/shortcuts'
import { cn } from '../../lib/utils'
import { selectWorktreeAnnotations, useCodeAnnotationsStore } from '../../stores/code-annotations'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '../ui/popover'
import { Textarea } from '../ui/textarea'
import { SessionDestinationMenu } from './SessionDestinationMenu'

export interface AnnotationDraftTarget {
  cwd: string
  path: string
  source: CodeAnnotationSource
  side?: CodeAnnotationSide
  startSide?: CodeAnnotationSide
  startLine: number
  endLine: number
  diffScope?: DiffScope
  snippet: string
}

export interface RectLike {
  left: number
  top: number
  width: number
  height: number
}

export type FloatingAnnotationState =
  | {
      stage: 'trigger' | 'composer'
      draft: AnnotationDraftTarget
      anchorRect: RectLike
      resolveAnchorRect?: () => RectLike | null
      selectionSource?: 'lines' | 'text'
    }
  | {
      stage: 'inspect'
      annotationIds: string[]
      cwd: string
      anchorRect: RectLike
    }

export function measureShadowSelectionRect(
  host: HTMLElement | null,
  fallbackPoint: { x: number; y: number }
): RectLike {
  const shadowRoot = host?.querySelector('diffs-container')?.shadowRoot ?? null
  if (shadowRoot) {
    const codeRows = [
      ...shadowRoot.querySelectorAll<HTMLElement>('[data-line][data-selected-line]')
    ].filter((el) => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    })
    const rows =
      codeRows.length > 0
        ? codeRows
        : [
            ...shadowRoot.querySelectorAll<HTMLElement>('[data-column-number][data-selected-line]')
          ].filter((el) => {
            const r = el.getBoundingClientRect()
            return r.width > 0 && r.height > 0
          })
    if (rows.length > 0) {
      let top = Infinity
      let bottom = -Infinity
      let left = Infinity
      let right = -Infinity
      for (const row of rows) {
        const r = row.getBoundingClientRect()
        top = Math.min(top, r.top)
        bottom = Math.max(bottom, r.bottom)
        left = Math.min(left, r.left)
        right = Math.max(right, r.right)
      }
      const anchorLeft =
        fallbackPoint.x > 0
          ? Math.min(Math.max(fallbackPoint.x - 24, left), Math.max(left, right - 40))
          : left + 16
      return {
        left: anchorLeft,
        top,
        width: Math.max(24, Math.min(160, right - anchorLeft)),
        height: bottom - top
      }
    }
  }
  return {
    left: Math.max(16, fallbackPoint.x),
    top: Math.max(16, fallbackPoint.y),
    width: 1,
    height: 1
  }
}

const ignoreDropdownOutside = (event: {
  target: EventTarget | null
  preventDefault: () => void
}) => {
  const target = event.target
  if (
    target instanceof Element &&
    target.closest('[data-slot="dropdown-menu-content"], [role="menu"], [role="menuitem"]')
  ) {
    event.preventDefault()
  }
}

export function FloatingAnnotationPopover({
  state,
  onOpenComposer,
  onClose
}: {
  state: FloatingAnnotationState | null
  onOpenComposer: () => void
  onClose: () => void
}) {
  const [liveRect, setLiveRect] = useState<RectLike | null>(state?.anchorRect ?? null)

  useLayoutEffect(() => {
    if (!state) {
      setLiveRect(null)
      return
    }
    const resolver = state.stage === 'inspect' ? undefined : state.resolveAnchorRect
    const update = () => {
      const next = resolver?.()
      if (next && (next.width > 0 || next.height > 0 || next.left > 0 || next.top > 0)) {
        setLiveRect(next)
      } else {
        setLiveRect(state.anchorRect)
      }
    }
    update()
    const raf = requestAnimationFrame(update)
    const onViewportChange = () => update()
    window.addEventListener('scroll', onViewportChange, true)
    window.addEventListener('resize', onViewportChange)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('scroll', onViewportChange, true)
      window.removeEventListener('resize', onViewportChange)
    }
  }, [state])

  useEffect(() => {
    if (!state || state.stage !== 'trigger') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    const onPointerDown = (event: PointerEvent) => {
      const path = event.composedPath()
      if (
        path.some(
          (node) => node instanceof Element && node.hasAttribute('data-annotation-trigger')
        )
      ) {
        return
      }
      if (state.selectionSource === 'lines') {
        const inGutter = path.some(
          (node) =>
            node instanceof Element &&
            (node.hasAttribute('data-column-number') || node.hasAttribute('data-gutter'))
        )
        if (!inGutter) onClose()
        return
      }
      onClose()
    }
    const onSelectionChange = () => {
      if (state.selectionSource !== 'text') return
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('selectionchange', onSelectionChange)
    }
  }, [onClose, state])

  if (!state) return null
  const rect = liveRect ?? state.anchorRect

  if (state.stage === 'trigger') {
    return <FloatingTriggerPill rect={rect} onClick={onOpenComposer} />
  }

  if (state.stage === 'inspect') {
    return (
      <FloatingInspectPopover
        cwd={state.cwd}
        annotationIds={state.annotationIds}
        rect={rect}
        onClose={onClose}
      />
    )
  }

  return (
    <FloatingComposerPopover
      key={`${state.draft.path}:${state.draft.startLine}-${state.draft.endLine}:${state.draft.side ?? 'file'}`}
      draft={state.draft}
      rect={rect}
      onClose={onClose}
    />
  )
}

function FloatingTriggerPill({ rect, onClick }: { rect: RectLike; onClick: () => void }) {
  const t = useT()
  const vw = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1024
  const placeAbove = rect.top > 48
  const top = placeAbove ? Math.max(8, rect.top - 34) : Math.max(8, rect.top + rect.height + 6)
  const left = Math.min(Math.max(12, rect.left), Math.max(12, vw - 120))

  return createPortal(
    <button
      type="button"
      data-annotation-trigger
      style={{ position: 'fixed', top: `${top}px`, left: `${left}px` }}
      onPointerDown={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onClick()
      }}
      className="z-50 inline-flex h-7 items-center gap-1.5 rounded-full border border-glass-button-border bg-glass-popover-background bg-[image:var(--glass-popover-sheen)] px-2.5 text-xs font-medium text-glass-prompt-foreground shadow-glass-popover transition-colors hover:bg-accent hover:text-accent-foreground solid:border-border solid:bg-popover solid:bg-none solid:text-popover-foreground solid:shadow-md solid:hover:bg-accent"
    >
      <MessageSquarePlus className="size-3.5 shrink-0" />
      <span>{t('annotations.annotateSelection')}</span>
    </button>,
    document.body
  )
}

function FloatingComposerPopover({
  draft,
  rect,
  onClose
}: {
  draft: AnnotationDraftTarget
  rect: RectLike
  onClose: () => void
}) {
  const t = useT()
  const addAnnotation = useCodeAnnotationsStore((state) => state.addAnnotation)
  const [comment, setComment] = useState('')
  const [error, setError] = useState<string | null>(null)
  const rangeLabel = formatAnnotationRange(draft)

  const commitAnnotation = () => {
    addAnnotation({
      ...draft,
      comment
    })
    onClose()
  }

  // Portal the fixed anchor to document.body so ancestor `contain: layout` panes cannot offset it.
  return createPortal(
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor asChild>
        <span
          aria-hidden
          style={{
            position: 'fixed',
            left: `${rect.left}px`,
            top: `${rect.top}px`,
            width: `${Math.max(1, rect.width)}px`,
            height: `${Math.max(1, rect.height)}px`,
            pointerEvents: 'none'
          }}
        />
      </PopoverAnchor>
      <PopoverContent
        data-annotation-composer
        align="start"
        side="bottom"
        sideOffset={6}
        collisionPadding={12}
        className="w-96 gap-2 p-3 text-xs"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
        }}
        onPointerDownOutside={ignoreDropdownOutside}
        onInteractOutside={ignoreDropdownOutside}
      >
        <div className="flex items-center gap-1.5">
          <Badge variant="secondary" className="h-5 shrink-0 px-1.5 font-mono text-[11px]">
            {rangeLabel}
          </Badge>
          <span className="min-w-0 truncate text-muted-foreground" title={draft.path}>
            {draft.path}
          </span>
        </div>
        <Textarea
          autoFocus
          data-annotation-input
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          placeholder={t('annotations.commentPlaceholder')}
          className="min-h-18 text-xs"
          onKeyDown={(event) => {
            if (isComposingKey(event.nativeEvent)) return
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              onClose()
            } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              commitAnnotation()
            }
          }}
        />
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="xs" onClick={onClose}>
            {t('annotations.cancel')}
          </Button>
          <SessionDestinationMenu
            cwd={draft.cwd}
            onError={setError}
            onDelivered={onClose}
            getPayload={() => ({
              annotations: [
                {
                  id: crypto.randomUUID(),
                  cwd: draft.cwd,
                  path: draft.path,
                  source: draft.source,
                  ...(draft.side ? { side: draft.side } : {}),
                  ...(draft.startSide ? { startSide: draft.startSide } : {}),
                  startLine: draft.startLine,
                  endLine: draft.endLine,
                  ...(draft.diffScope ? { diffScope: draft.diffScope } : {}),
                  snippet: draft.snippet,
                  comment: comment.trim(),
                  createdAt: Date.now()
                }
              ]
            })}
          >
            {({ busy }) => (
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-annotation-ask-agent
                className="gap-1"
              >
                {busy ? (
                  <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
                ) : (
                  <MessageSquareShare className="size-3" />
                )}
                <span>{t('annotations.askAgent')}</span>
                <ChevronDown className="size-3 opacity-60" />
              </Button>
            )}
          </SessionDestinationMenu>
          <Button type="button" size="xs" data-annotation-submit onClick={commitAnnotation}>
            {t('annotations.add')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>,
    document.body
  )
}

function FloatingInspectPopover({
  cwd,
  annotationIds,
  rect,
  onClose
}: {
  cwd: string
  annotationIds: string[]
  rect: RectLike
  onClose: () => void
}) {
  const allItems = useCodeAnnotationsStore((state) => selectWorktreeAnnotations(state, cwd))
  const items = useMemo(() => {
    const idSet = new Set(annotationIds)
    return allItems.filter((ann) => idSet.has(ann.id))
  }, [allItems, annotationIds])

  useEffect(() => {
    if (items.length === 0) onClose()
  }, [items.length, onClose])

  if (items.length === 0) return null

  return createPortal(
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor asChild>
        <span
          aria-hidden
          style={{
            position: 'fixed',
            left: `${rect.left}px`,
            top: `${rect.top}px`,
            width: `${Math.max(1, rect.width)}px`,
            height: `${Math.max(1, rect.height)}px`,
            pointerEvents: 'none'
          }}
        />
      </PopoverAnchor>
      <PopoverContent
        data-annotation-inspector
        align="start"
        side="bottom"
        sideOffset={6}
        collisionPadding={12}
        className="w-88 gap-2 p-2.5 text-xs"
        onPointerDownOutside={ignoreDropdownOutside}
        onInteractOutside={ignoreDropdownOutside}
      >
        {items.map((annotation) => (
          <InspectItem key={annotation.id} annotation={annotation} />
        ))}
      </PopoverContent>
    </Popover>,
    document.body
  )
}

function InspectItem({ annotation }: { annotation: CodeAnnotation }) {
  const t = useT()
  const updateAnnotation = useCodeAnnotationsStore((state) => state.updateAnnotation)
  const removeAnnotations = useCodeAnnotationsStore((state) => state.removeAnnotations)
  const [editing, setEditing] = useState(false)
  const [draftComment, setDraftComment] = useState(annotation.comment)
  const [error, setError] = useState<string | null>(null)

  const saveEdit = () => {
    updateAnnotation(annotation.cwd, annotation.id, draftComment)
    setEditing(false)
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-glass-border bg-glass-prompt-foreground/4 p-2 solid:border-border solid:bg-muted/30">
      <div className="flex items-center gap-1.5">
        <span className="rounded bg-glass-prompt-foreground/8 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums solid:bg-muted">
          {formatAnnotationRange(annotation)}
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{annotation.path}</span>
        <SessionDestinationMenu
          cwd={annotation.cwd}
          onError={setError}
          getPayload={() => ({ annotations: [annotation] })}
        >
          {({ busy }) => (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t('annotations.sendOne')}
              title={t('annotations.sendOne')}
              className="size-5 text-muted-foreground"
            >
              {busy ? (
                <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
              ) : (
                <Send className="size-3" />
              )}
            </Button>
          )}
        </SessionDestinationMenu>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('annotations.editComment')}
          title={t('annotations.editComment')}
          className="size-5 text-muted-foreground"
          onClick={() => {
            setDraftComment(annotation.comment)
            setEditing((prev) => !prev)
          }}
        >
          <Pencil className="size-3" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('annotations.remove')}
          title={t('annotations.remove')}
          className="size-5 text-muted-foreground hover:text-destructive solid:hover:text-destructive"
          onClick={() => removeAnnotations(annotation.cwd, [annotation.id])}
        >
          <Trash2 className="size-3" />
        </Button>
      </div>
      {editing ? (
        <div className="flex flex-col gap-1.5">
          <Textarea
            autoFocus
            value={draftComment}
            onChange={(event) => setDraftComment(event.target.value)}
            placeholder={t('annotations.commentPlaceholder')}
            className="min-h-14 text-xs"
            onKeyDown={(event) => {
              if (isComposingKey(event.nativeEvent)) return
              if (event.key === 'Escape') {
                event.preventDefault()
                setEditing(false)
              } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                saveEdit()
              }
            }}
          />
          <div className="flex items-center justify-end gap-1.5">
            <Button type="button" variant="ghost" size="xs" onClick={() => setEditing(false)}>
              {t('annotations.cancel')}
            </Button>
            <Button type="button" size="xs" onClick={saveEdit}>
              {t('annotations.save')}
            </Button>
          </div>
        </div>
      ) : (
        <p
          className={cn(
            'leading-relaxed break-words whitespace-pre-wrap',
            !annotation.comment && 'italic text-muted-foreground'
          )}
        >
          {annotation.comment || t('annotations.noComment')}
        </p>
      )}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}
