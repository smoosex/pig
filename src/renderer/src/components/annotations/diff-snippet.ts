/**
 * Extracts quoted diff snippets for `SelectedLineRange` and maps Shadow DOM text selections inside
 * `<diffs-container>` back to diff line coordinates.
 */
import type { FileDiffMetadata, SelectedLineRange } from '@pierre/diffs/react'
import type { CodeAnnotationSide } from '../../../../shared/code-annotations'

const MAX_SNIPPET_CHARS = 8192

interface DiffRowEntry {
  kind: 'context' | 'deletion' | 'addition'
  deletionLine?: number
  additionLine?: number
  text: string
}

function stripTrailingNewline(line: string): string {
  return line.replace(/\r?\n$/, '')
}

function flattenDiffRows(fileDiff: FileDiffMetadata): DiffRowEntry[] {
  const rows: DiffRowEntry[] = []
  for (const hunk of fileDiff.hunks) {
    let delNum = hunk.deletionCount === 0 && hunk.deletionStart === 0 ? 1 : hunk.deletionStart
    let addNum = hunk.additionCount === 0 && hunk.additionStart === 0 ? 1 : hunk.additionStart
    let delIdx = hunk.deletionLineIndex
    let addIdx = hunk.additionLineIndex
    for (const content of hunk.hunkContent) {
      if (content.type === 'context') {
        for (let i = 0; i < content.lines; i += 1) {
          const raw = fileDiff.additionLines[addIdx + i] ?? fileDiff.deletionLines[delIdx + i] ?? ''
          rows.push({
            kind: 'context',
            deletionLine: delNum + i,
            additionLine: addNum + i,
            text: ` ${stripTrailingNewline(raw)}`
          })
        }
        delNum += content.lines
        addNum += content.lines
        delIdx += content.lines
        addIdx += content.lines
      } else {
        for (let i = 0; i < content.deletions; i += 1) {
          const raw = fileDiff.deletionLines[delIdx + i] ?? ''
          rows.push({
            kind: 'deletion',
            deletionLine: delNum + i,
            text: `-${stripTrailingNewline(raw)}`
          })
        }
        for (let i = 0; i < content.additions; i += 1) {
          const raw = fileDiff.additionLines[addIdx + i] ?? ''
          rows.push({
            kind: 'addition',
            additionLine: addNum + i,
            text: `+${stripTrailingNewline(raw)}`
          })
        }
        delNum += content.deletions
        addNum += content.additions
        delIdx += content.deletions
        addIdx += content.additions
      }
    }
  }
  return rows
}

function matchesPoint(row: DiffRowEntry, line: number, side: CodeAnnotationSide): boolean {
  return side === 'deletions' ? row.deletionLine === line : row.additionLine === line
}

export function normalizeDiffRange(
  fileDiff: FileDiffMetadata,
  range: SelectedLineRange
): {
  startLine: number
  endLine: number
  startSide: CodeAnnotationSide
  endSide: CodeAnnotationSide
  selectedLines: SelectedLineRange
} {
  const rawStartSide: CodeAnnotationSide = range.side ?? 'additions'
  const rawEndSide: CodeAnnotationSide = range.endSide ?? rawStartSide
  const rows = flattenDiffRows(fileDiff)
  const startIdx = rows.findIndex((row) => matchesPoint(row, range.start, rawStartSide))
  const endIdx = rows.findIndex((row) => matchesPoint(row, range.end, rawEndSide))
  if (startIdx >= 0 && endIdx >= 0 && startIdx > endIdx) {
    return {
      startLine: range.end,
      endLine: range.start,
      startSide: rawEndSide,
      endSide: rawStartSide,
      selectedLines: { start: range.end, side: rawEndSide, end: range.start, endSide: rawStartSide }
    }
  }
  if (rawStartSide === rawEndSide && range.start > range.end) {
    return {
      startLine: range.end,
      endLine: range.start,
      startSide: rawStartSide,
      endSide: rawEndSide,
      selectedLines: { start: range.end, side: rawStartSide, end: range.start, endSide: rawEndSide }
    }
  }
  return {
    startLine: range.start,
    endLine: range.end,
    startSide: rawStartSide,
    endSide: rawEndSide,
    selectedLines: {
      start: range.start,
      side: rawStartSide,
      end: range.end,
      endSide: rawEndSide
    }
  }
}

export function collectDiffAnnotationLines(
  fileDiff: FileDiffMetadata,
  startLine: number,
  endLine: number,
  startSide: CodeAnnotationSide,
  endSide: CodeAnnotationSide
): { deletions: Set<number>; additions: Set<number> } {
  const deletions = new Set<number>()
  const additions = new Set<number>()
  const rows = flattenDiffRows(fileDiff)
  const startIdx = rows.findIndex((row) => matchesPoint(row, startLine, startSide))
  const endIdx = rows.findIndex((row) => matchesPoint(row, endLine, endSide))
  if (startIdx < 0 || endIdx < 0) {
    const low = Math.min(startLine, endLine)
    const high = Math.max(startLine, endLine)
    const target = endSide === 'deletions' ? deletions : additions
    for (let n = low; n <= high; n += 1) target.add(n)
    return { deletions, additions }
  }
  const slice = rows.slice(Math.min(startIdx, endIdx), Math.max(startIdx, endIdx) + 1)
  for (const row of slice) {
    if (startSide === endSide) {
      if (startSide === 'deletions' && row.kind === 'addition') continue
      if (startSide === 'additions' && row.kind === 'deletion') continue
    }
    if (row.deletionLine !== undefined && (startSide !== endSide || startSide === 'deletions')) {
      deletions.add(row.deletionLine)
    }
    if (row.additionLine !== undefined && (startSide !== endSide || startSide === 'additions')) {
      additions.add(row.additionLine)
    }
  }
  return { deletions, additions }
}

export function extractDiffSnippet(
  fileDiff: FileDiffMetadata,
  range: SelectedLineRange,
  selectedText?: string
): string {
  if (selectedText && selectedText.trim()) {
    return selectedText.slice(0, MAX_SNIPPET_CHARS)
  }
  const normalized = normalizeDiffRange(fileDiff, range)
  const rows = flattenDiffRows(fileDiff)
  const startIdx = rows.findIndex((row) =>
    matchesPoint(row, normalized.startLine, normalized.startSide)
  )
  const endIdx = rows.findIndex((row) =>
    matchesPoint(row, normalized.endLine, normalized.endSide)
  )
  if (startIdx < 0 || endIdx < 0) return ''
  const slice = rows.slice(Math.min(startIdx, endIdx), Math.max(startIdx, endIdx) + 1)
  const filtered =
    normalized.startSide === normalized.endSide
      ? slice.filter((row) =>
          normalized.startSide === 'deletions' ? row.kind !== 'addition' : row.kind !== 'deletion'
        )
      : slice
  return filtered
    .map((row) => row.text)
    .join('\n')
    .slice(0, MAX_SNIPPET_CHARS)
}

interface ResolvedDiffLine {
  element: HTMLElement
  lineNumber: number
  side: CodeAnnotationSide
}

function resolveDiffLineNode(node: Node | null): ResolvedDiffLine | null {
  const element = node instanceof Element ? node : node?.parentElement ?? null
  if (!element) return null
  const row = element.closest<HTMLElement>('[data-line], [data-column-number]')
  if (!row) return null
  const raw = row.getAttribute('data-line') ?? row.getAttribute('data-column-number')
  const lineNumber = raw ? Number.parseInt(raw, 10) : Number.NaN
  if (!Number.isFinite(lineNumber)) return null
  const lineType = row.getAttribute('data-line-type')
  const code = row.closest('[data-code]')
  const side: CodeAnnotationSide =
    lineType === 'change-deletion' || code?.hasAttribute('data-deletions')
      ? 'deletions'
      : 'additions'
  return { element: row, lineNumber, side }
}

type SelectionWithComposedRanges = Selection & {
  getComposedRanges?: (options?: { shadowRoots?: ShadowRoot[] }) => StaticRange[]
}

/** Reads an active user text selection inside a `<DiffBody>` wrapper, including its Shadow DOM. */
export function readDiffTextSelection(host: HTMLElement): {
  range: SelectedLineRange
  selectedText: string
} | null {
  const selection = window.getSelection() as SelectionWithComposedRanges | null
  if (!selection) return null
  const diffsElement = host.querySelector('diffs-container')
  const shadowRoot = diffsElement?.shadowRoot ?? null

  let staticRange: StaticRange | Range | undefined
  if (shadowRoot && typeof selection.getComposedRanges === 'function') {
    staticRange = selection.getComposedRanges({ shadowRoots: [shadowRoot] })[0]
  } else if (selection.rangeCount > 0) {
    const candidate = selection.getRangeAt(0)
    if (
      host.contains(candidate.startContainer) ||
      (shadowRoot && shadowRoot.contains(candidate.startContainer))
    ) {
      staticRange = candidate
    }
  }
  if (!staticRange || staticRange.collapsed) return null

  const start = resolveDiffLineNode(staticRange.startContainer)
  const end = resolveDiffLineNode(staticRange.endContainer)
  if (!start || !end) return null

  let selectedText = selection.toString()
  if (!selectedText && staticRange.startContainer.getRootNode() === staticRange.endContainer.getRootNode()) {
    try {
      const liveRange = document.createRange()
      liveRange.setStart(staticRange.startContainer, staticRange.startOffset)
      liveRange.setEnd(staticRange.endContainer, staticRange.endOffset)
      selectedText = liveRange.toString()
    } catch {
      // Cross-root ranges keep `selection.toString()` or fall back to diff hunks.
    }
  }
  if (!selectedText.trim()) return null

  const backwards =
    start.element !== end.element &&
    Boolean(start.element.compareDocumentPosition(end.element) & Node.DOCUMENT_POSITION_PRECEDING)
  const first = backwards ? end : start
  const last = backwards ? start : end
  return {
    range: {
      start: first.lineNumber,
      side: first.side,
      end: last.lineNumber,
      endSide: last.side
    },
    selectedText
  }
}
