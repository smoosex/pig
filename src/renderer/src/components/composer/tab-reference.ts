import type { OpenTab } from '../../stores/sessions/types'
import { tabMentions, type TabMention } from './tab-mentions'

export const TAB_REFERENCE_DROP = 'pig:tab-reference-drop'
export const TAB_REFERENCE_DRAG = 'pig:tab-reference-drag'

let hoveredComposer: Element | null = null

export function composerAtPoint(x: number, y: number): Element | null {
  if (typeof document.elementsFromPoint !== 'function') return null
  return document.elementsFromPoint(x, y)[0]?.closest('[data-tab-reference-target]') ?? null
}

/** Notifies the composer under the pointer and reports whether it accepts the dragged tab. */
export function hoverTabReference(
  target: Element | null,
  tab: OpenTab | null,
  tabs: OpenTab[] = tab ? [tab] : []
): boolean {
  const reference = target && tab ? (tabMentions(tabs).find((item) => item.id === tab.id) ?? null) : null
  const nextTarget = reference ? target : null
  if (hoveredComposer && hoveredComposer !== nextTarget) {
    hoveredComposer.dispatchEvent(new CustomEvent(TAB_REFERENCE_DRAG, { detail: { reference: null } }))
  }
  hoveredComposer = nextTarget
  if (!hoveredComposer || !reference) return false
  const detail: { reference: TabMention; accepted: boolean } = { reference, accepted: false }
  hoveredComposer.dispatchEvent(new CustomEvent(TAB_REFERENCE_DRAG, { detail }))
  return detail.accepted
}

export function dropTabReference(
  target: Element,
  tab: OpenTab,
  x: number,
  y: number,
  tabs: OpenTab[] = [tab]
): boolean {
  hoverTabReference(null, null)
  const reference = tabMentions(tabs).find((item) => item.id === tab.id)
  if (!reference) return false
  const detail: { reference: TabMention; x: number; y: number; accepted: boolean } = { reference, x, y, accepted: false }
  target.dispatchEvent(new CustomEvent(TAB_REFERENCE_DROP, { detail }))
  return detail.accepted
}
