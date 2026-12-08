/**
 * Sliding-window scroll controller for BotPage's single timeline, mirroring Workspace's
 * `useConversationScroll`:
 * - Mounts only a bounded slice of `timeline` (`BOT_INITIAL_ITEMS`..`BOT_WINDOW_ITEMS`) in the DOM.
 * - Re-anchors the reading row across upward/downward slides, prepended disk pages, resizes,
 *   and hide/show transitions (`display: none` resets `scrollTop`).
 * - Snaps back to the newest tail on user sends, scroll-to-end clicks, and follower mode.
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from 'react'
import type { BotTimelineItem } from '../../../../shared/bot'
import { TURN_ALIGN } from '../../chat/scroll-state'
import { useMessageScroller } from '../ui/message-scroller'

export const BOT_INITIAL_ITEMS = 24
export const BOT_LOAD_MORE_ITEMS = 24
/** Mounted DOM slice ceiling so long single-timeline Bot histories stay O(1) in DOM size. */
export const BOT_WINDOW_ITEMS = BOT_INITIAL_ITEMS * 2
const EDGE_LOAD_THRESHOLD = 100

interface RowAnchor {
  id: string
  offset: number
}

interface BotScrollSnapshot {
  scrollTop: number
  following: boolean
  anchor: RowAnchor | null
}

export function useBotTimelineScroll({
  visible,
  timeline,
  timelineStart,
  loadingOlder,
  onLoadOlder
}: {
  visible: boolean
  timeline: BotTimelineItem[]
  /** Index of `timeline[0]` in persisted history; > 0 means older pages exist on disk. */
  timelineStart: number
  loadingOlder: boolean
  onLoadOlder: () => void
}) {
  const scroller = useMessageScroller()
  const viewportRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef(new Map<string, HTMLDivElement>())

  const latest = useRef<BotScrollSnapshot>({ scrollTop: 0, following: true, anchor: null })
  const stableAnchor = useRef<RowAnchor | null>(null)
  const pendingWindow = useRef<RowAnchor | null>(null)
  const windowChanging = useRef(false)
  const awaitingOlderPage = useRef(false)
  const pendingScrollToEnd = useRef(false)
  const pendingScrollTargetId = useRef<string | null>(null)
  const lastScrollTop = useRef<number | null>(null)
  const loadedStart = useRef(timelineStart)
  const previousVisible = useRef(visible)

  const [windowOffset, setWindowOffset] = useState(() => Math.max(0, timeline.length - BOT_INITIAL_ITEMS))

  const visibleStart = Math.min(windowOffset, Math.max(0, timeline.length - BOT_INITIAL_ITEMS))
  const visibleEnd = Math.min(timeline.length, visibleStart + BOT_WINDOW_ITEMS)
  const visibleItems = useMemo(
    () => timeline.slice(visibleStart, visibleEnd),
    [timeline, visibleStart, visibleEnd]
  )
  const visibleItemsRef = useRef(visibleItems)
  useLayoutEffect(() => {
    visibleItemsRef.current = visibleItems
  }, [visibleItems])

  const measureAnchor = useCallback((): RowAnchor | null => {
    const viewport = viewportRef.current
    const content = contentRef.current
    if (!viewport || !content || viewport.clientHeight === 0) return null
    const viewportRect = viewport.getBoundingClientRect()
    const bound = viewportRect.top + TURN_ALIGN
    const rows: HTMLElement[] = []
    for (const item of visibleItemsRef.current) {
      const el = rowRefs.current.get(item.id)
      if (el?.isConnected) rows.push(el)
    }
    const list: ArrayLike<HTMLElement> =
      rows.length > 0 ? rows : content.querySelectorAll<HTMLElement>('[data-bot-row-id]')
    let start = 0
    let end = list.length
    while (start < end) {
      const mid = (start + end) >>> 1
      if (list[mid]!.getBoundingClientRect().bottom <= bound) start = mid + 1
      else end = mid
    }
    for (let i = start; i < list.length; i++) {
      const element = list[i]!
      if (!element.isConnected) continue
      const rect = element.getBoundingClientRect()
      if (rect.bottom <= bound) continue
      const id = element.dataset.botRowId
      if (id) return { id, offset: rect.top - viewportRect.top }
    }
    return null
  }, [])

  const reanchor = useCallback(() => {
    const anchor = stableAnchor.current
    const viewport = viewportRef.current
    if (!anchor || !viewport) return
    const element = rowRefs.current.get(anchor.id)
    if (!element) return
    const offset = element.getBoundingClientRect().top - viewport.getBoundingClientRect().top
    if (Math.abs(offset - anchor.offset) < 0.5) return
    viewport.scrollTop += offset - anchor.offset
  }, [])

  const changeWindow = useCallback((next: number) => {
    if (windowChanging.current) return
    windowChanging.current = true
    pendingWindow.current = measureAnchor() ?? stableAnchor.current
    setWindowOffset(next)
  }, [measureAnchor])

  const triggerLoadOlder = useCallback(() => {
    if (timelineStart <= 0 || loadingOlder) return
    if (!stableAnchor.current) stableAnchor.current = measureAnchor()
    awaitingOlderPage.current = true
    onLoadOlder()
  }, [loadingOlder, measureAnchor, onLoadOlder, timelineStart])

  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const viewport = event.currentTarget
    const following = scroller.getScrollState().following
    const previousScrollTop = lastScrollTop.current
    lastScrollTop.current = viewport.scrollTop
    if (following) {
      // Programmatic bottom-follow never needs a paused anchor; skip layout reads during streaming.
      stableAnchor.current = null
      latest.current = { scrollTop: viewport.scrollTop, following: true, anchor: null }
      if (windowChanging.current) return
      awaitingOlderPage.current = false
      if (visibleEnd < timeline.length || timeline.length - visibleStart > BOT_WINDOW_ITEMS) {
        setWindowOffset(Math.max(0, timeline.length - BOT_INITIAL_ITEMS))
      }
      return
    }
    const anchor = measureAnchor()
    if (viewport.clientHeight > 0) {
      stableAnchor.current = anchor
      latest.current = { scrollTop: viewport.scrollTop, following: false, anchor }
    }
    if (windowChanging.current) return
    if (viewport.scrollTop <= EDGE_LOAD_THRESHOLD) {
      const next = Math.max(0, visibleStart - BOT_LOAD_MORE_ITEMS)
      if (next !== visibleStart) changeWindow(next)
      else if (
        timelineStart > 0 &&
        !loadingOlder &&
        (previousScrollTop == null || viewport.scrollTop < previousScrollTop)
      ) {
        triggerLoadOlder()
      }
      return
    }
    awaitingOlderPage.current = false
    if (
      visibleEnd < timeline.length &&
      viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - EDGE_LOAD_THRESHOLD
    ) {
      const maxStart = Math.max(0, timeline.length - BOT_INITIAL_ITEMS)
      changeWindow(Math.min(maxStart, visibleStart + BOT_LOAD_MORE_ITEMS))
    }
  }, [
    changeWindow,
    loadingOlder,
    measureAnchor,
    scroller,
    timeline.length,
    timelineStart,
    triggerLoadOlder,
    visibleEnd,
    visibleStart
  ])

  // Re-anchor reading row synchronously after a slide mount/unmount commits.
  useLayoutEffect(() => {
    if (pendingScrollToEnd.current) {
      pendingScrollToEnd.current = false
      pendingScrollTargetId.current = null
      windowChanging.current = false
      pendingWindow.current = null
      scroller.scrollToEnd()
      return
    }
    if (pendingScrollTargetId.current) {
      const targetId = pendingScrollTargetId.current
      const element = rowRefs.current.get(targetId)
      if (element) {
        pendingScrollTargetId.current = null
        windowChanging.current = false
        pendingWindow.current = null
        const reducedMotion =
          typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches
        element.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' })
      }
      return
    }
    if (!windowChanging.current) return
    windowChanging.current = false
    const pending = pendingWindow.current
    pendingWindow.current = null
    if (!pending) return
    stableAnchor.current = pending
    reanchor()
  }, [reanchor, scroller, visibleEnd, visibleStart])

  // Shift mounted window when an older disk page is prepended; if the reader was parked at the top
  // waiting for that page, immediately slide upward so they can keep scrolling without hitting a wall.
  useLayoutEffect(() => {
    const prepended = loadedStart.current - timelineStart
    loadedStart.current = timelineStart
    if (prepended < 0) {
      // Snapshot/reset jumped to a fresh tail window.
      awaitingOlderPage.current = false
      stableAnchor.current = null
      latest.current = { scrollTop: 0, following: true, anchor: null }
      setWindowOffset(Math.max(0, timeline.length - BOT_INITIAL_ITEMS))
      return
    }
    if (prepended === 0) return
    const viewport = viewportRef.current
    const shouldMountAbove = awaitingOlderPage.current
    awaitingOlderPage.current = false
    const parkedAtTop =
      shouldMountAbove &&
      visible &&
      visibleStart === 0 &&
      !windowChanging.current &&
      !scroller.getScrollState().following &&
      viewport !== null &&
      viewport.scrollTop <= EDGE_LOAD_THRESHOLD
    if (parkedAtTop) {
      const nextStart = Math.max(0, prepended - BOT_LOAD_MORE_ITEMS)
      if (nextStart === visibleStart) {
        reanchor()
        return
      }
      windowChanging.current = true
      pendingWindow.current = stableAnchor.current ?? measureAnchor()
      setWindowOffset(nextStart)
      return
    }
    setWindowOffset((start) => start + prepended)
  }, [measureAnchor, reanchor, scroller, timeline.length, timelineStart, visible, visibleStart])

  // New user sends always return to the live tail.
  const lastUserId = timeline.findLast((item) => item.kind === 'user')?.id
  const previousUserId = useRef(lastUserId)
  useLayoutEffect(() => {
    if (lastUserId && lastUserId !== previousUserId.current) {
      previousUserId.current = lastUserId
      latest.current = { scrollTop: 0, following: true, anchor: null }
      const tailStart = Math.max(0, timeline.length - BOT_INITIAL_ITEMS)
      if (tailStart !== visibleStart) {
        pendingScrollToEnd.current = true
        setWindowOffset(tailStart)
      } else {
        scroller.scrollToEnd()
      }
      return
    }
    previousUserId.current = lastUserId
  }, [lastUserId, scroller, timeline.length, visibleStart])

  // Keep DOM bounded while following bottom as new replies arrive.
  useLayoutEffect(() => {
    if (!visible || !scroller.getScrollState().following) return
    if (visibleEnd < timeline.length || timeline.length - visibleStart > BOT_WINDOW_ITEMS) {
      pendingScrollToEnd.current = true
      setWindowOffset(Math.max(0, timeline.length - BOT_INITIAL_ITEMS))
    }
  }, [scroller, timeline.length, visible, visibleEnd, visibleStart])

  // Restore scroll synchronously when BotPage re-appears (`display: none` resets scrollTop to 0).
  useLayoutEffect(() => {
    const becameVisible = visible && !previousVisible.current
    previousVisible.current = visible
    if (!becameVisible) return
    const saved = latest.current
    if (saved.following) {
      const tailStart = Math.max(0, timeline.length - BOT_INITIAL_ITEMS)
      if (tailStart !== visibleStart) {
        pendingScrollToEnd.current = true
        setWindowOffset(tailStart)
      } else {
        scroller.scrollToEnd()
      }
      return
    }
    const viewport = viewportRef.current
    if (!viewport) return
    const anchor = saved.anchor
    const element = anchor ? rowRefs.current.get(anchor.id) : undefined
    if (element && anchor) {
      const offset = element.getBoundingClientRect().top - viewport.getBoundingClientRect().top
      scroller.scrollToOffset(viewport.scrollTop + offset - anchor.offset)
    } else {
      scroller.scrollToOffset(saved.scrollTop)
    }
  }, [scroller, timeline.length, visible, visibleStart])

  // Above-viewport size changes (image decode, task card updates) keep a paused reader in place.
  useLayoutEffect(() => {
    const content = contentRef.current
    if (!visible || !content || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (!windowChanging.current && !scroller.getScrollState().following) reanchor()
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [reanchor, scroller, visible])

  const loadEarlier = useCallback(() => {
    scroller.pauseAutoScroll()
    const next = Math.max(0, visibleStart - BOT_LOAD_MORE_ITEMS)
    if (next !== visibleStart) {
      changeWindow(next)
    } else if (timelineStart > 0 && !loadingOlder) {
      triggerLoadOlder()
    }
  }, [changeWindow, loadingOlder, scroller, timelineStart, triggerLoadOlder, visibleStart])

  /** Handles upward wheel/key gestures when already parked at `scrollTop === 0`. */
  const requestOlderAtTop = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport || windowChanging.current || scroller.getScrollState().following) return
    if (viewport.scrollTop > EDGE_LOAD_THRESHOLD) return
    const next = Math.max(0, visibleStart - BOT_LOAD_MORE_ITEMS)
    if (next !== visibleStart) {
      changeWindow(next)
    } else if (timelineStart > 0 && !loadingOlder) {
      triggerLoadOlder()
    }
  }, [changeWindow, loadingOlder, scroller, timelineStart, triggerLoadOlder, visibleStart])

  const jumpToLatest = useCallback(() => {
    latest.current = { scrollTop: 0, following: true, anchor: null }
    const tailStart = Math.max(0, timeline.length - BOT_INITIAL_ITEMS)
    if (tailStart !== visibleStart) {
      pendingScrollToEnd.current = true
      setWindowOffset(tailStart)
    }
  }, [timeline.length, visibleStart])

  const scrollToMessage = useCallback(
    (messageId: string): boolean => {
      const idx = timeline.findIndex((item) => item.id === messageId)
      if (idx === -1) return false
      scroller.pauseAutoScroll()
      const element = rowRefs.current.get(messageId)
      if (element && idx >= visibleStart && idx < visibleEnd) {
        const reducedMotion =
          typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches
        element.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' })
        return true
      }
      const maxStart = Math.max(0, timeline.length - BOT_INITIAL_ITEMS)
      const centeredStart = Math.max(0, Math.min(maxStart, idx - Math.floor(BOT_INITIAL_ITEMS / 2)))
      pendingScrollTargetId.current = messageId
      windowChanging.current = false
      pendingWindow.current = null
      setWindowOffset(centeredStart)
      return true
    },
    [scroller, timeline, visibleEnd, visibleStart]
  )

  const registerRow = useCallback((id: string, element: HTMLDivElement | null) => {
    if (element) rowRefs.current.set(id, element)
    else rowRefs.current.delete(id)
  }, [])

  return {
    viewportRef,
    contentRef,
    visibleItems,
    visibleStart,
    hasMoreAbove: visibleStart > 0,
    hasMoreBelow: visibleEnd < timeline.length,
    loadEarlier,
    requestOlderAtTop,
    jumpToLatest,
    scrollToMessage,
    onScroll,
    registerRow
  }
}
