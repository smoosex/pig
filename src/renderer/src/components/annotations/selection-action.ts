/**
 * Builds the floating Shadow-DOM selection trigger pill for `@pierre/diffs`'s `Editor`
 * (`renderSelectionAction`), styled with semantic CSS custom properties inherited across the shadow
 * boundary so clicking it opens the floating `Popover` annotation composer anchored at the pill.
 */
import type { EditorOptions } from '@pierre/diffs/edit'
import type { RectLike } from './FloatingAnnotationPopover'

type FileSelectionActionContext<LAnnotation> = Parameters<
  NonNullable<EditorOptions<'file', LAnnotation, undefined>['renderSelectionAction']>
>[0]

export interface SelectionRangePayload {
  startLine: number
  endLine: number
  snippet: string
  anchorRect: RectLike
}

export function createFileSelectionActionElement<LAnnotation>(
  context: FileSelectionActionContext<LAnnotation>,
  label: string,
  onAnnotate: (payload: SelectionRangePayload) => void
): HTMLElement {
  const solid = document.documentElement.dataset.surfaceStyle === 'solid'
  const button = document.createElement('button')
  button.type = 'button'
  button.setAttribute('data-selection-annotate-trigger', '')
  Object.assign(button.style, {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    height: '28px',
    padding: '0 10px',
    borderRadius: '9999px',
    fontSize: '12px',
    lineHeight: '1',
    fontFamily: 'var(--font-sans, system-ui, sans-serif)',
    fontWeight: '500',
    cursor: 'pointer',
    userSelect: 'none',
    whiteSpace: 'nowrap',
    background: solid ? 'var(--popover)' : 'var(--glass-popover-background)',
    color: solid ? 'var(--popover-foreground)' : 'var(--glass-prompt-foreground)',
    border: `1px solid ${solid ? 'var(--border)' : 'var(--glass-button-border)'}`,
    boxShadow: solid ? 'var(--shadow-md)' : 'var(--glass-popover-shadow)'
  } satisfies Partial<CSSStyleDeclaration>)

  const plus = document.createElement('span')
  plus.textContent = '+'
  plus.style.fontSize = '14px'
  plus.style.fontWeight = '600'
  const text = document.createElement('span')
  text.textContent = label
  button.append(plus, text)

  button.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  button.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const box = button.getBoundingClientRect()
    const anchorRect: RectLike = {
      left: box.left > 0 ? box.left : event.clientX,
      top: box.top > 0 ? box.top : event.clientY,
      width: Math.max(1, box.width),
      height: Math.max(1, box.height)
    }
    const sel = context.selection
    const startLine = Math.min(sel.start.line, sel.end.line) + 1
    const endLine =
      sel.end.character === 0 && sel.end.line > sel.start.line
        ? sel.end.line
        : Math.max(sel.start.line, sel.end.line) + 1
    const snippet = context.getSelectionText()
    context.close()
    onAnnotate({ startLine, endLine: Math.max(startLine, endLine), snippet, anchorRect })
  })
  return button
}
