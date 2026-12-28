/**
 * Connects a composer surface (`[data-tab-reference-target]`) to Pig's pointer-based tab drag
 * events (`TAB_REFERENCE_DRAG` / `TAB_REFERENCE_DROP`) from both the top tab strip and split panes.
 */
import { useEffect, useState, type RefObject } from 'react'
import { TAB_REFERENCE_DRAG, TAB_REFERENCE_DROP } from './tab-reference'
import type { TabMention } from './tab-mentions'

export function useTabReferenceDrop({
  boxRef,
  enabled,
  acceptsTab,
  onDropTab,
  resetKey
}: {
  boxRef: RefObject<HTMLDivElement | null>
  enabled: boolean
  acceptsTab: (reference: TabMention) => boolean
  onDropTab: (reference: TabMention) => void
  resetKey?: string | null
}): boolean {
  const [tabDragOver, setTabDragOver] = useState(false)

  useEffect(() => {
    setTabDragOver(false)
  }, [enabled, resetKey])

  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const accepts = (reference: TabMention | null | undefined): reference is TabMention =>
      Boolean(enabled && reference && acceptsTab(reference))
    const onDrag = (event: Event) => {
      const detail = (event as CustomEvent<{ reference: TabMention | null; accepted?: boolean }>).detail
      const ok = accepts(detail.reference)
      if (ok) detail.accepted = true
      setTabDragOver(ok)
    }
    const onDrop = (event: Event) => {
      setTabDragOver(false)
      const detail = (event as CustomEvent<{ reference: TabMention; x: number; y: number; accepted?: boolean }>).detail
      if (!accepts(detail.reference)) return
      detail.accepted = true
      onDropTab(detail.reference)
    }
    box.addEventListener(TAB_REFERENCE_DRAG, onDrag)
    box.addEventListener(TAB_REFERENCE_DROP, onDrop)
    return () => {
      box.removeEventListener(TAB_REFERENCE_DRAG, onDrag)
      box.removeEventListener(TAB_REFERENCE_DROP, onDrop)
    }
  }, [boxRef, enabled, acceptsTab, onDropTab])

  return tabDragOver
}
