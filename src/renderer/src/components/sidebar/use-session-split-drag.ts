/** Sidebar presses select immediately; crossing the drag threshold restores the original workspace. */
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { isPrimaryMousePress } from '../../lib/instant-press'
import { useSessionsStore } from '../../stores/sessions'
import { paneOfTab, useSplitLayoutStore } from '../../stores/split-layout'
import { dockTab, paneDropAtPoint } from '../use-tab-strip-dnd'

export function useSessionSplitDrag(tabId: string) {
  const cancel = useRef<(() => void) | null>(null)
  useEffect(() => () => cancel.current?.(), [tabId])

  return (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.defaultPrevented || !isPrimaryMousePress(event)) return
    cancel.current?.()
    const { activeTabId: previous, openTabs } = useSessionsStore.getState()
    const source = openTabs.find(tab => tab.id === tabId)
    if (!previous || !source || !openTabs.some(tab => tab.id === previous && tab.cwd === source.cwd)) return
    const { pointerId, clientX, clientY, currentTarget } = event
    const controller = new AbortController()
    const { signal } = controller
    let ghost: HTMLElement | undefined
    const cleanup = () => {
      controller.abort()
      cancel.current = null
      if (ghost) {
        ghost.remove()
        useSplitLayoutStore.getState().setDragOver(null)
      }
    }
    cancel.current = cleanup

    const targetAt = (pointer: PointerEvent) => {
      if (useSessionsStore.getState().activeTabId !== previous) return null
      const target = paneDropAtPoint(pointer)
      const self = paneOfTab(useSplitLayoutStore.getState().groups, tabId)?.id ?? tabId
      return target?.paneId === self ? null : target
    }
    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return
      if (!ghost) {
        if (Math.hypot(pointer.clientX - clientX, pointer.clientY - clientY) < 6) return
        const sessions = useSessionsStore.getState()
        if (sessions.activeTabId !== tabId || !sessions.openTabs.some(tab => tab.id === previous)) return cleanup()
        // The first move can already be over a pane. Hit-test the restored DOM, not the pressed tab.
        if (previous !== tabId) flushSync(() => {
          sessions.setActive(previous)
          const layout = useSplitLayoutStore.getState()
          const pane = paneOfTab(layout.groups, previous)
          if (pane) layout.setActivePane(pane.id)
        })
        // Keep the floating label outside the sidebar's layout containment and off the React render path.
        ghost = document.createElement('div')
        ghost.className = 'pointer-events-none fixed top-0 left-0 z-50 max-w-56 truncate rounded-full bg-card px-3 py-1 text-xs text-foreground shadow-md'
        ghost.setAttribute('aria-hidden', 'true')
        ghost.textContent = source.title
        document.body.append(ghost)
      }
      ghost.style.transform = `translate(${pointer.clientX + 10}px, ${pointer.clientY + 10}px)`
      useSplitLayoutStore.getState().setDragOver(targetAt(pointer))
    }
    window.addEventListener('pointermove', move, { signal })
    window.addEventListener('pointerup', pointer => {
      if (pointer.pointerId !== pointerId) return
      const target = ghost && targetAt(pointer)
      cleanup()
      if (target) dockTab(tabId, target)
    }, { signal })
    window.addEventListener('pointercancel', pointer => {
      if (pointer.pointerId === pointerId) cleanup()
    }, { signal })
    currentTarget.addEventListener('lostpointercapture', cleanup, { signal })
    window.addEventListener('blur', cleanup, { signal })
    window.addEventListener('keydown', key => {
      if (key.key === 'Escape') cleanup()
    }, { signal })
    currentTarget.setPointerCapture?.(pointerId)
  }
}
