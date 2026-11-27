/**
 * Visualizes saved code & diff annotations directly inside `<File>`, `<FileDiff>`, and rendered
 * Markdown previews without inserting block elements or touching `[data-line]::after` (which
 * `@pierre/diffs` edit mode uses as an absolute line-background layer):
 * - Shadow DOM surfaces (`<File>` / `<FileDiff>`): stamps `data-pig-annotated` on covered lines and
 *   gutter numbers plus `data-pig-annotation-head` on each annotation's starting gutter cell (which
 *   renders a clickable vector comment icon via `unsafeCSS`).
 * - Markdown preview: highlights matching text ranges via the W3C CSS Custom Highlight API
 *   (`::highlight(pig-code-annotation)`).
 */
import type { FileDiffMetadata } from '@pierre/diffs/react'
import type { CodeAnnotation } from '../../../../shared/code-annotations'
import type { RectLike } from './FloatingAnnotationPopover'
import { collectDiffAnnotationLines } from './diff-snippet'

const MARKDOWN_HIGHLIGHT_KEY = 'pig-code-annotation'

function noteSummary(items: readonly CodeAnnotation[], fallbackLabel: string): string {
  const first = items[0]?.comment.replace(/\s+/g, ' ').trim() || fallbackLabel
  return items.length > 1 ? `${first} (+${items.length - 1})` : first
}

function clearShadowMarkers(root: ParentNode): void {
  for (const el of root.querySelectorAll<HTMLElement>(
    '[data-pig-annotated], [data-pig-annotation-head], [data-pig-annotation-ids], [data-pig-head-ids]'
  )) {
    el.removeAttribute('data-pig-annotated')
    el.removeAttribute('data-pig-annotation-head')
    el.removeAttribute('data-pig-annotation-ids')
    el.removeAttribute('data-pig-head-ids')
    if (el.hasAttribute('data-column-number')) el.removeAttribute('title')
  }
}

function resolveMarkerRoot(host: HTMLElement | null): ParentNode | null {
  if (!host) return null
  const diffs = host.querySelector('diffs-container')
  return diffs?.shadowRoot ?? host
}

function findGutterCells(root: ParentNode, row: HTMLElement): HTMLElement[] {
  const lineIndex = row.getAttribute('data-line-index')
  const lineNumber = row.getAttribute('data-line')
  const selector = lineIndex
    ? `[data-column-number][data-line-index="${lineIndex}"]`
    : lineNumber
      ? `[data-column-number="${lineNumber}"]`
      : null
  return selector ? [...root.querySelectorAll<HTMLElement>(selector)] : []
}

export function syncFileShadowAnnotations(
  host: HTMLElement | null,
  annotations: readonly CodeAnnotation[],
  fallbackLabel: string
): void {
  const root = resolveMarkerRoot(host)
  if (!root) return
  clearShadowMarkers(root)
  if (annotations.length === 0) return

  for (const row of root.querySelectorAll<HTMLElement>('[data-line]')) {
    const lineNumber = Number.parseInt(row.getAttribute('data-line') ?? '', 10)
    if (!Number.isFinite(lineNumber)) continue
    const covered = annotations.filter(
      (ann) => lineNumber >= ann.startLine && lineNumber <= ann.endLine
    )
    if (covered.length === 0) continue
    const idsAttr = covered.map((ann) => ann.id).join(',')
    row.setAttribute('data-pig-annotated', '')
    row.setAttribute('data-pig-annotation-ids', idsAttr)

    const starting = covered.filter((ann) => ann.startLine === lineNumber)
    const cells = findGutterCells(root, row)
    for (const cell of cells) {
      cell.setAttribute('data-pig-annotated', '')
      cell.setAttribute('data-pig-annotation-ids', idsAttr)
      if (starting.length > 0) {
        cell.setAttribute('data-pig-annotation-head', '')
        cell.setAttribute('data-pig-head-ids', starting.map((ann) => ann.id).join(','))
        cell.setAttribute('title', noteSummary(starting, fallbackLabel))
      }
    }
  }
}

export function syncDiffShadowAnnotations(
  host: HTMLElement | null,
  fileDiff: FileDiffMetadata,
  annotations: readonly CodeAnnotation[],
  fallbackLabel: string
): void {
  const root = resolveMarkerRoot(host)
  if (!root) return
  clearShadowMarkers(root)
  if (annotations.length === 0) return

  const compiled = annotations.map((ann) => {
    const endSide = ann.side ?? 'additions'
    const startSide = ann.startSide ?? endSide
    return {
      ann,
      startSide,
      points: collectDiffAnnotationLines(fileDiff, ann.startLine, ann.endLine, startSide, endSide)
    }
  })

  for (const row of root.querySelectorAll<HTMLElement>('[data-line]')) {
    const lineNumber = Number.parseInt(row.getAttribute('data-line') ?? '', 10)
    if (!Number.isFinite(lineNumber)) continue
    const altAttr = row.getAttribute('data-alt-line')
    const altLine = altAttr ? Number.parseInt(altAttr, 10) : Number.NaN
    const lineType = row.getAttribute('data-line-type')
    const codeEl = row.closest('[data-code]')
    const isDeletionOnly =
      lineType === 'change-deletion' || Boolean(codeEl?.hasAttribute('data-deletions'))
    const isAdditionOnly =
      lineType === 'change-addition' || Boolean(codeEl?.hasAttribute('data-additions'))

    const rowDelLine = isAdditionOnly
      ? undefined
      : isDeletionOnly
        ? lineNumber
        : Number.isFinite(altLine)
          ? altLine
          : lineNumber
    const rowAddLine = isDeletionOnly ? undefined : lineNumber

    const covered: CodeAnnotation[] = []
    const starting: CodeAnnotation[] = []
    for (const item of compiled) {
      const hitDel = rowDelLine !== undefined && item.points.deletions.has(rowDelLine)
      const hitAdd = rowAddLine !== undefined && item.points.additions.has(rowAddLine)
      if (!hitDel && !hitAdd) continue
      covered.push(item.ann)
      const isStart =
        item.startSide === 'deletions'
          ? rowDelLine === item.ann.startLine && !isAdditionOnly
          : rowAddLine === item.ann.startLine && !isDeletionOnly
      if (isStart) starting.push(item.ann)
    }
    if (covered.length === 0) continue

    const idsAttr = covered.map((ann) => ann.id).join(',')
    row.setAttribute('data-pig-annotated', '')
    row.setAttribute('data-pig-annotation-ids', idsAttr)

    const cells = findGutterCells(root, row)
    for (const [cellIndex, cell] of cells.entries()) {
      cell.setAttribute('data-pig-annotated', '')
      cell.setAttribute('data-pig-annotation-ids', idsAttr)
      // On unified diffs with two gutter columns, place the comment icon once in the first gutter cell.
      if (starting.length > 0 && cellIndex === 0) {
        cell.setAttribute('data-pig-annotation-head', '')
        cell.setAttribute('data-pig-head-ids', starting.map((ann) => ann.id).join(','))
        cell.setAttribute('title', noteSummary(starting, fallbackLabel))
      }
    }
  }
}

export function resolveClickedGutterAnnotationIcon(
  event: MouseEvent | PointerEvent,
  annotations: readonly CodeAnnotation[]
): { annotations: CodeAnnotation[]; anchorRect: RectLike } | null {
  if (annotations.length === 0) return null
  if ('button' in event && event.button !== 0) return null
  if (event.shiftKey) return null

  const path = event.composedPath()
  const headCell = path.find(
    (node): node is HTMLElement =>
      node instanceof HTMLElement && node.hasAttribute('data-pig-annotation-head')
  )
  if (!headCell) return null

  const cellRect = headCell.getBoundingClientRect()
  // In real layout the icon sits in the left 18px of `[data-column-number]`, leaving the digits on
  // the right clickable for normal line selection; zero-sized rects (HappyDOM tests) match directly.
  if (cellRect.width > 0 && event.clientX - cellRect.left > 18) {
    return null
  }

  const rawIds =
    headCell.getAttribute('data-pig-head-ids') ??
    headCell.getAttribute('data-pig-annotation-ids') ??
    ''
  const ids = new Set(rawIds.split(','))
  const matched = annotations.filter((ann) => ids.has(ann.id))
  if (matched.length === 0) return null

  const anchorRect: RectLike =
    cellRect.width > 0 || cellRect.height > 0
      ? { left: cellRect.left, top: cellRect.top, width: cellRect.width, height: cellRect.height }
      : {
          left: Math.max(16, event.clientX || 64),
          top: Math.max(16, event.clientY || 64),
          width: 1,
          height: 1
        }

  return { annotations: matched, anchorRect }
}

export interface MarkdownHighlightHit {
  annotation: CodeAnnotation
  range: Range
}

interface CSSHighlightRegistryLike {
  set: (name: string, highlight: unknown) => void
  delete: (name: string) => boolean
}

function cssHighlightsRegistry(): CSSHighlightRegistryLike | null {
  const g = globalThis as unknown as {
    CSS?: { highlights?: CSSHighlightRegistryLike }
    Highlight?: new (...ranges: Range[]) => unknown
  }
  if (g.CSS?.highlights && typeof g.Highlight === 'function') {
    return g.CSS.highlights
  }
  return null
}

export function syncMarkdownPreviewHighlights(
  preview: HTMLElement | null,
  annotations: readonly CodeAnnotation[]
): MarkdownHighlightHit[] {
  const registry = cssHighlightsRegistry()
  if (!preview) {
    registry?.delete(MARKDOWN_HIGHLIGHT_KEY)
    return []
  }
  if (annotations.length === 0) {
    preview.removeAttribute('data-annotated-count')
    registry?.delete(MARKDOWN_HIGHLIGHT_KEY)
    return []
  }

  const walker = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT)
  const segments: { node: Text; start: number; end: number }[] = []
  let fullText = ''
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const textNode = current as Text
    const value = textNode.nodeValue ?? ''
    if (!value) continue
    const start = fullText.length
    fullText += value
    segments.push({ node: textNode, start, end: fullText.length })
  }

  const hits: MarkdownHighlightHit[] = []
  const locateOffset = (offset: number): { node: Text; index: number } | null => {
    for (const seg of segments) {
      if (offset >= seg.start && offset <= seg.end) {
        return { node: seg.node, index: offset - seg.start }
      }
    }
    return null
  }

  for (const ann of annotations) {
    const needle = ann.snippet.trim()
    if (!needle) continue
    let idx = fullText.indexOf(needle)
    let matchLen = needle.length
    if (idx < 0) {
      const firstLine =
        needle
          .split(/\r?\n/)[0]
          ?.replace(/^[\s>*+-]+|^#+\s+|[`*_~]/g, '')
          .trim() ?? ''
      if (firstLine.length >= 3) {
        idx = fullText.indexOf(firstLine)
        matchLen = firstLine.length
      }
    }
    if (idx < 0) continue
    const startPos = locateOffset(idx)
    const endPos = locateOffset(idx + matchLen)
    if (!startPos || !endPos) continue
    try {
      const range = document.createRange()
      range.setStart(startPos.node, startPos.index)
      range.setEnd(endPos.node, endPos.index)
      hits.push({ annotation: ann, range })
    } catch {
      // Ignore invalid text offsets if preview DOM changed concurrently.
    }
  }

  preview.setAttribute('data-annotated-count', String(annotations.length))
  if (registry) {
    const HighlightCtor = (
      globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }
    ).Highlight
    if (hits.length > 0) {
      registry.set(MARKDOWN_HIGHLIGHT_KEY, new HighlightCtor(...hits.map((hit) => hit.range)))
    } else {
      registry.delete(MARKDOWN_HIGHLIGHT_KEY)
    }
  }
  return hits
}

export function clearMarkdownPreviewHighlights(): void {
  cssHighlightsRegistry()?.delete(MARKDOWN_HIGHLIGHT_KEY)
}
