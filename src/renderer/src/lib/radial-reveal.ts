/**
 * Shared stage anchor registry (used by `BotPeekBubble` to anchor to the active Bot orb)
 * and selection guard for `surface-transition.ts` (`document.startViewTransition`).
 *
 * Top-level stage switches (Workspace <-> Kanban <-> Bot) are intentionally instant so
 * Chromium never rasterizes full-screen radial masks or clips across two live Glass stages.
 */

export type AppStage = 'workspace' | 'kanban' | 'bot'

const stageAnchors: Partial<Record<'bot' | 'kanban', HTMLElement | null>> = {}

export function registerStageAnchor(kind: 'bot' | 'kanban', element: HTMLElement | null): void {
  stageAnchors[kind] = element
}

export function clearStageAnchor(kind: 'bot' | 'kanban', element: HTMLElement | null): void {
  if (element && stageAnchors[kind] === element) stageAnchors[kind] = null
}

export function getStageAnchor(kind: 'bot' | 'kanban'): HTMLElement | null {
  return stageAnchors[kind] ?? null
}

/**
 * The renderer crashes (a Chromium CHECK, SIGTRAP) when a view transition snapshots a selection that
 * covers a non-editable island inside an editor, such as a chip the composer selected on click. The
 * editor keeps its own selection state and restores it on focus, so only the DOM range is dropped.
 */
export function dropNonEditableSelection(): void {
  const selection = getSelection()
  if (!selection?.rangeCount) return
  const range = selection.getRangeAt(0)
  const islands = document.querySelectorAll('[contenteditable="true"] [contenteditable="false"]')
  if ([...islands].some((island) => range.intersectsNode(island))) selection.removeAllRanges()
}
