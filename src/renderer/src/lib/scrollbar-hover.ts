/**
 * Drives `data-scroll-active="true"` on native scrollable elements during pointer hover and active
 * scrolling. Chromium frequently skips repainting `*:hover::-webkit-scrollbar-thumb` inside portals
 * and nested textareas; toggling a real attribute forces deterministic show/hide.
 */

const ATTR = 'data-scroll-active'
const SCROLL_HIDE_DELAY_MS = 600

function isScrollable(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false
  const canY = el.scrollHeight > el.clientHeight + 1
  const canX = el.scrollWidth > el.clientWidth + 1
  if (!canY && !canX) return false
  const style = getComputedStyle(el)
  return (
    (canY && (style.overflowY === 'auto' || style.overflowY === 'scroll')) ||
    (canX && (style.overflowX === 'auto' || style.overflowX === 'scroll'))
  )
}

function findScrollContainer(target: EventTarget | null): HTMLElement | null {
  let node = target instanceof Element ? target : null
  while (node && node !== document.documentElement) {
    if (isScrollable(node)) return node
    node = node.parentElement
  }
  return null
}

let installed = false

export function installScrollbarHover(): void {
  if (installed || typeof document === 'undefined') return
  installed = true

  let hovered: HTMLElement | null = null
  const scrollTimers = new Map<HTMLElement, ReturnType<typeof setTimeout>>()

  const sync = (el: HTMLElement | null) => {
    if (!el) return
    if (el === hovered || scrollTimers.has(el)) {
      el.setAttribute(ATTR, 'true')
    } else {
      el.removeAttribute(ATTR)
    }
  }

  const setHovered = (next: HTMLElement | null) => {
    if (next === hovered) return
    const prev = hovered
    hovered = next
    sync(prev)
    sync(next)
  }

  document.addEventListener(
    'pointermove',
    (event) => {
      setHovered(findScrollContainer(event.target))
    },
    { passive: true }
  )

  document.addEventListener(
    'pointerleave',
    () => {
      setHovered(null)
    },
    { passive: true }
  )

  document.addEventListener(
    'scroll',
    (event) => {
      const target = event.target
      if (!(target instanceof HTMLElement) || !isScrollable(target)) return
      const existing = scrollTimers.get(target)
      if (existing) clearTimeout(existing)
      scrollTimers.set(
        target,
        setTimeout(() => {
          scrollTimers.delete(target)
          sync(target)
        }, SCROLL_HIDE_DELAY_MS)
      )
      sync(target)
    },
    { capture: true, passive: true }
  )
}
