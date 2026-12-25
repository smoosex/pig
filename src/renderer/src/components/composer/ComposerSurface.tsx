import type { ComponentProps, ReactNode } from 'react'
import { cn } from '../../lib/utils'
import { AnchoredOverlayBoundary } from '../ui/anchored-overlay'
import { InputGroup, InputGroupAddon } from '../ui/input-group'

export const composerTextLayout =
  'flex min-h-16 w-full grow shrink-0 flex-col cursor-text px-3.5 pt-3 text-sm leading-snug'

export const composerEditorClass =
  '[&_.ProseMirror]:min-h-16 [&_.ProseMirror]:grow [&_.ProseMirror]:shrink-0 [&_.ProseMirror]:outline-none [&_.ProseMirror:not(:focus)]:caret-transparent [&_.ProseMirror_p]:m-0 [&_.is-editor-empty:first-child::before]:pointer-events-none [&_.is-editor-empty:first-child::before]:float-left [&_.is-editor-empty:first-child::before]:h-0 [&_.is-editor-empty:first-child::before]:text-muted-foreground [&_.is-editor-empty:first-child::before]:content-[attr(data-placeholder)] [&_.ProseMirror:focus_.is-editor-empty:first-child::before]:hidden'

/** Shared visual frame; each composer provides its own editor, controls and submission logic. */
export function ComposerSurface({
  before, toolbar, children, bashMode = false, dragOver = false, hidden, className, ...props
}: ComponentProps<'div'> & {
  before?: ReactNode
  toolbar: ReactNode
  bashMode?: boolean
  dragOver?: boolean
}) {
  return (
    <div {...props} hidden={hidden} data-startup-composer className={cn('relative rounded-2xl text-left shadow-glass-card solid:shadow-md', className)}>
      <AnchoredOverlayBoundary visible={!hidden}>
        {before}
        <div className="relative z-10">
          <InputGroup
            data-drag-over={dragOver || undefined}
            className={cn(
              '@container/composer min-h-[min(8rem,calc(100dvh-6rem))] max-h-[min(16rem,calc(100dvh-6rem))] overflow-hidden rounded-2xl solid:bg-composer-input-background text-glass-prompt-foreground solid:text-foreground transition-[background-color,border-color,box-shadow] duration-200 ease-in-out motion-reduce:transition-none',
              bashMode && 'border-warning/45 ring-2 ring-warning/15 solid:border-warning/45',
              dragOver && 'border-primary/45 ring-2 ring-primary/15 solid:border-primary/45'
            )}
          >
            <div
              className="flex min-h-0 w-full flex-1 flex-col overflow-y-auto"
              onClick={(event) => {
                const target = event.target as HTMLElement | null
                if (!target || target.closest("button, a, input, textarea, [contenteditable='true'], [data-slot='input-group-control']")) {
                  return
                }
                const selection = window.getSelection()
                if (selection && !selection.isCollapsed) return
                event.currentTarget
                  .querySelector<HTMLElement>(
                    "[data-slot='input-group-control']:not([aria-disabled='true']), input:not(:disabled), textarea:not(:disabled)"
                  )
                  ?.focus()
              }}
            >
              {children}
            </div>
            {toolbar}
          </InputGroup>
        </div>
      </AnchoredOverlayBoundary>
    </div>
  )
}

export function ComposerControls({ leading, trailing }: { leading: ReactNode; trailing: ReactNode }) {
  return (
    <InputGroupAddon align="block-end" className="shrink-0 justify-between px-2.5 pb-2.5">
      <div className="@container/composer-tools flex min-w-0 flex-1 items-center gap-1">{leading}</div>
      <div className="flex items-center gap-1.5">{trailing}</div>
    </InputGroupAddon>
  )
}
