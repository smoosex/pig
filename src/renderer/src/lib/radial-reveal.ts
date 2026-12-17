/**
 * Shared stage anchor registry (used by `BotPeekBubble` to anchor to the active Bot orb).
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
