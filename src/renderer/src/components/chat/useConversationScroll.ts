import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from 'react'
import { renderKeyForTurn, type Turn } from '../../chat/turns'
import { TURN_ALIGN, type ScrollSnapshot } from '../../chat/scroll-state'
import { useMessageScroller } from '../ui/message-scroller'

/** Mount enough turns to fill the first viewport immediately, then expand to the full tail after paint. */
const FIRST_PAINT_TURNS = 6
const INITIAL_TURNS = 20
const LOAD_MORE_TURNS = 20
/** History mounts one slide at a time instead of the whole suffix down to the newest turn. */
const WINDOW_TURNS = INITIAL_TURNS * 2
const EDGE_LOAD_THRESHOLD = 100
/** A restore pages in steps that each cover up to 200 turns; this stops a pathological window. */
const MAX_RESTORE_PAGES = 32

type VisibleTurn = {
  turn: Turn
  index: number
  key: string
}

type TurnAnchor = {
  key: string
  offset: number
  /** Position in the branch, when the row that carried it knew it. */
  index?: number
}

/** The window position of a saved anchor, by render key or entry id; -1 when it is not loaded. */
function indexOfAnchor(turns: Turn[], key: string, offset = 0): number {
  return turns.findIndex(
    (turn, index) => renderKeyForTurn(turn, offset + index) === key || turn.id === key
  )
}

/** Top-level turn boxes are laid out in order, even when the viewport only shows a few of them. */
function rowBoundary(
  rows: ArrayLike<HTMLDivElement>,
  before: (rect: DOMRect) => boolean
): number {
  let start = 0
  let end = rows.length
  while (start < end) {
    const mid = (start + end) >>> 1
    if (before(rows[mid].getBoundingClientRect())) start = mid + 1
    else end = mid
  }
  return start
}

/** History paging and reading positions; MessageScroller owns every scroll write. */
export function useConversationScroll({
  active,
  historical,
  live,
  windowStart = 0,
  windowPending = false,
  hasMoreHistory = false,
  onLoadOlder,
  initialScrollState,
  onSave
}: {
  active: boolean
  historical: Turn[]
  live: Turn[]
  /** Index of `historical[0]` in the branch, so a prepended page can keep the reading position. */
  windowStart?: number
  /** The window's offset is still provisional, so a row's branch index cannot be trusted yet. */
  windowPending?: boolean
  hasMoreHistory?: boolean
  onLoadOlder?: (target?: number) => void
  initialScrollState?: ScrollSnapshot
  onSave: (state: ScrollSnapshot) => void
}) {
  const scroller = useMessageScroller()
  const viewportRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const turnRefs = useRef(new Map<string, HTMLDivElement>())
  const latest = useRef<ScrollSnapshot | undefined>(initialScrollState)
  const pendingRestore = useRef<ScrollSnapshot | null>(null)
  const previousLiveCount = useRef(live.length)
  const windowChanging = useRef(false)
  const lastScrollTop = useRef<number | null>(null)
  const pendingWindow = useRef<TurnAnchor | null>(null)
  const awaitingOlderPage = useRef(false)
  const jumpingScroll = useRef(false)
  const restorePages = useRef(0)
  const stableAnchor = useRef<TurnAnchor | null>(null)
  const readingFrame = useRef<number | null>(null)
  const expandingTail = useRef(false)
  const [tailSize, setTailSize] = useState(() =>
    (!initialScrollState || initialScrollState.following) && historical.length > FIRST_PAINT_TURNS
      ? FIRST_PAINT_TURNS
      : INITIAL_TURNS
  )
  const [historyStart, setHistoryStart] = useState(() => Math.max(0, historical.length - tailSize))
  const [jumpRequest, setJumpRequest] = useState<{ index: number; token: number } | null>(null)
  const [readingTurn, setReadingTurn] = useState<number | null>(null)
  const jumpToken = useRef(0)
  const loadedStart = useRef(windowStart)

  const turnCount = historical.length + live.length
  const turnAt = useCallback((index: number) => index < historical.length
    ? historical[index]
    : live[index - historical.length], [historical, live])
  const visibleStart = Math.min(historyStart, Math.max(0, historical.length - tailSize))
  const visibleEnd = Math.min(historical.length, visibleStart + WINDOW_TURNS)
  const visibleTurns = useMemo<VisibleTurn[]>(() => [
    ...historical.slice(visibleStart, visibleEnd).map((turn, offset) => ({
      turn,
      index: visibleStart + offset,
      key: renderKeyForTurn(turn, visibleStart + offset)
    })),
    ...live.map((turn, offset) => ({
      turn,
      index: historical.length + offset,
      key: renderKeyForTurn(turn, historical.length + offset)
    }))
  ], [historical, live, visibleEnd, visibleStart])

  const visibleTurnsRef = useRef(visibleTurns)
  useLayoutEffect(() => {
    visibleTurnsRef.current = visibleTurns
  }, [visibleTurns])

  // The reading line sits at the top edge, but over the last screen of the branch it slides down to
  // the bottom edge: the short turns at the end can never scroll up to the top, and they still need
  // to take their turn as the reader reaches the end.
  const measureViewport = useCallback((part: 'anchor' | 'reading' | 'both') => {
    const viewport = viewportRef.current
    const content = contentRef.current
    if (!viewport || !content) return null
    const height = viewport.clientHeight
    if (height === 0) return null
    const viewportTop = viewport.getBoundingClientRect().top
    const bound = viewportTop + TURN_ALIGN
    const registered: HTMLDivElement[] = []
    for (const item of visibleTurnsRef.current) {
      const el = turnRefs.current.get(item.key)
      if (el) registered.push(el)
    }
    const rows: ArrayLike<HTMLDivElement> =
      registered.length > 0 ? registered : content.querySelectorAll<HTMLDivElement>('[data-turn-key]')
    let anchor: TurnAnchor | null = null
    let reading: { turn: number; position: number } | null = null
    if (part !== 'reading') {
      const row = rows[rowBoundary(rows, (rect) => rect.bottom <= bound)]
      if (row) {
        anchor = {
          key: row.dataset.turnKey!,
          offset: row.getBoundingClientRect().top - viewportTop,
          index: Number(row.dataset.turnIndex)
        }
      }
    }
    if (part !== 'anchor' && rows.length > 0) {
      const span = height - TURN_ALIGN
      const scrollRange = viewport.scrollHeight - height
      const range = Math.min(span, scrollRange)
      const slide = visibleEnd < historical.length || range <= 0
        ? 0
        : span * Math.min(1, Math.max(0, 1 - (scrollRange - viewport.scrollTop) / range))
      const line = bound + slide
      const row = rows[Math.max(0, rowBoundary(rows, (rect) => rect.top <= line) - 1)]
      const rect = row.getBoundingClientRect()
      const turn = Number(row.dataset.turnIndex)
      reading = { turn, position: turn + Math.min(1, Math.max(0, (line - rect.top) / Math.max(1, rect.height))) }
    }
    return { anchor, reading }
  }, [historical.length, visibleEnd])

  // Kept out of React state: it changes on every scroll frame, and only the minimap's scroll box needs it.
  const readingPosition = useRef<number | null>(null)
  const positionListeners = useRef(new Set<(position: number) => void>())
  const subscribeReadingPosition = useCallback((listener: (position: number) => void) => {
    positionListeners.current.add(listener)
    if (readingPosition.current != null) listener(readingPosition.current)
    return () => { positionListeners.current.delete(listener) }
  }, [])

  const applyReading = useCallback((reading: { turn: number; position: number } | null) => {
    setReadingTurn(reading?.turn ?? null)
    if (!reading || readingPosition.current === reading.position) return
    readingPosition.current = reading.position
    for (const listener of positionListeners.current) listener(reading.position)
  }, [])

  const syncReadingTurn = useCallback(() => {
    applyReading(measureViewport('reading')?.reading ?? null)
  }, [applyReading, measureViewport])

  const measureAnchor = useCallback(() => measureViewport('anchor')?.anchor ?? null, [measureViewport])

  const scheduleReadingSync = useCallback(() => {
    if (readingFrame.current !== null || visibleTurnsRef.current.length === 0) return
    // Let the restored conversation paint before measuring the auxiliary reading indicator.
    readingFrame.current = requestAnimationFrame(() => {
      readingFrame.current = requestAnimationFrame(() => {
        readingFrame.current = null
        syncReadingTurn()
      })
    })
  }, [syncReadingTurn])

  const cancelReadingSync = useCallback(() => {
    if (readingFrame.current === null) return
    cancelAnimationFrame(readingFrame.current)
    readingFrame.current = null
  }, [])

  const reanchor = useCallback(() => {
    const anchor = stableAnchor.current
    const viewport = viewportRef.current
    if (!anchor || !viewport) return
    const element = turnRefs.current.get(anchor.key)
    if (!element) return
    const offset = element.getBoundingClientRect().top - viewport.getBoundingClientRect().top
    if (Math.abs(offset - anchor.offset) < 0.5) return
    viewport.scrollTop += offset - anchor.offset
  }, [])

  const commitCapture = useCallback((viewport: HTMLDivElement, anchor: TurnAnchor | null) => {
    stableAnchor.current = anchor
    latest.current = {
      scrollTop: viewport.scrollTop,
      following: scroller.getScrollState().following,
      // A provisional window labels its rows with positions it cannot back yet, so a snapshot taken
      // then keeps only the row identity: the offset is recovered when the window settles.
      anchor: anchor && !windowPending ? anchor : anchor && { key: anchor.key, offset: anchor.offset }
    }
  }, [scroller, windowPending])

  // Hiding a pane destroys its scroll offset, so the reading position is captured while visible.
  const capture = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport || viewport.clientHeight === 0) return
    commitCapture(viewport, measureAnchor())
  }, [commitCapture, measureAnchor])

  // Rows enter and leave offscreen, so the reading row is re-anchored after the commit.
  const changeWindow = useCallback((next: number) => {
    if (windowChanging.current) return
    windowChanging.current = true
    pendingWindow.current = measureAnchor()
    setTailSize(INITIAL_TURNS)
    setHistoryStart(next)
  }, [measureAnchor])

  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const viewport = event.currentTarget
    const following = scroller.getScrollState().following
    const previousScrollTop = lastScrollTop.current
    lastScrollTop.current = viewport.scrollTop
    const fromJump = jumpingScroll.current
    jumpingScroll.current = false
    if (following) {
      // Programmatic follow scrolls (initial open, hot tab switch, live streaming) never need a
      // paused anchor; deferring the auxiliary reading-indicator geometry avoids synchronous reflows.
      stableAnchor.current = null
      latest.current = { scrollTop: viewport.scrollTop, following: true, anchor: null }
      if (visibleTurnsRef.current.length === 0) {
        cancelReadingSync()
        applyReading(null)
      } else {
        scheduleReadingSync()
      }
      if (windowChanging.current) return
      // A follower always tracks the newest turns, even after the window was trimmed.
      awaitingOlderPage.current = false
      setHistoryStart(Math.max(0, historical.length - tailSize))
      return
    }
    cancelReadingSync()
    const measured = measureViewport('both')
    if (measured) {
      commitCapture(viewport, measured.anchor)
      applyReading(measured.reading)
    } else {
      applyReading(null)
    }
    if (windowChanging.current) return
    if (viewport.scrollTop <= EDGE_LOAD_THRESHOLD) {
      const next = Math.max(0, visibleStart - LOAD_MORE_TURNS)
      if (next !== visibleStart) changeWindow(next)
      // Only a reader moving up asks for older turns; sitting near the top must not chain-load.
      else if (hasMoreHistory && (previousScrollTop == null || viewport.scrollTop < previousScrollTop)) {
        if (!fromJump) awaitingOlderPage.current = true
        onLoadOlder?.()
      }
      return
    }
    awaitingOlderPage.current = false
    if (
      visibleEnd < historical.length &&
      viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - EDGE_LOAD_THRESHOLD
    ) {
      changeWindow(visibleStart + LOAD_MORE_TURNS)
    }
  }, [applyReading, cancelReadingSync, changeWindow, commitCapture, hasMoreHistory, historical.length, measureViewport, onLoadOlder, scheduleReadingSync, scroller, tailSize, visibleEnd, visibleStart])

  useLayoutEffect(() => {
    if (expandingTail.current) {
      expandingTail.current = false
      if (scroller.getScrollState().following) scroller.scrollToEnd()
    }
    if (!windowChanging.current) return
    windowChanging.current = false
    const pending = pendingWindow.current
    pendingWindow.current = null
    if (!pending) return
    stableAnchor.current = pending
    reanchor()
  }, [reanchor, scroller, visibleEnd, visibleStart])

  // After the first viewport paints, expand the progressive 6-turn tail to the full 20-turn window.
  useEffect(() => {
    if (!active || tailSize >= INITIAL_TURNS) return
    const frame = requestAnimationFrame(() => {
      if (pendingRestore.current || jumpRequest) {
        setTailSize(INITIAL_TURNS)
        return
      }
      const target = Math.max(0, historical.length - INITIAL_TURNS)
      if (scroller.getScrollState().following) {
        expandingTail.current = true
        setTailSize(INITIAL_TURNS)
        setHistoryStart((start) => Math.min(start, target))
      } else {
        changeWindow(Math.min(visibleStart, target))
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [active, changeWindow, historical.length, jumpRequest, scroller, tailSize, visibleStart])

  // Older turns are prepended: shift the mounted slide with them. When the reader is already
  // parked at the top waiting for those turns, immediately mount one slide above and re-anchor
  // so `scrollTop > 0` leaves room to keep scrolling upward without hitting a wall.
  useLayoutEffect(() => {
    const prepended = loadedStart.current - windowStart
    loadedStart.current = windowStart
    if (prepended <= 0) return
    const viewport = viewportRef.current
    const shouldMountAbove = awaitingOlderPage.current
    awaitingOlderPage.current = false
    const parkedAtTop =
      shouldMountAbove &&
      active &&
      visibleStart === 0 &&
      !windowChanging.current &&
      !pendingRestore.current &&
      !jumpRequest &&
      !scroller.getScrollState().following &&
      viewport !== null &&
      viewport.scrollTop <= EDGE_LOAD_THRESHOLD
    if (parkedAtTop) {
      const nextStart = Math.max(0, prepended - LOAD_MORE_TURNS)
      if (nextStart === visibleStart) {
        // The final small page is already mounted at index 0 alongside the anchor row.
        reanchor()
        capture()
        scheduleReadingSync()
        return
      }
      windowChanging.current = true
      pendingWindow.current = stableAnchor.current
      setHistoryStart(nextStart)
      return
    }
    setHistoryStart((start) => start + prepended)
  }, [active, capture, jumpRequest, reanchor, scheduleReadingSync, scroller, visibleStart, windowStart])

  useLayoutEffect(() => {
    if (!active || live.length <= previousLiveCount.current) {
      previousLiveCount.current = live.length
      return
    }
    // A new live turn means the user sent a prompt: mount the tail and fall back in line with the answer.
    previousLiveCount.current = live.length
    setHistoryStart(Math.max(0, historical.length - INITIAL_TURNS))
    scroller.scrollToEnd()
  }, [active, historical.length, live.length, scroller])

  useLayoutEffect(() => {
    // Effects run only while the pane is visible, so this is also the reactivation hook.
    pendingRestore.current = latest.current ?? { scrollTop: 0, following: true, anchor: null }
    restorePages.current = 0
    return () => { pendingRestore.current = null }
  }, [])

  useLayoutEffect(() => {
    // Above-viewport size changes (image decode, folding) keep the paused reader in place.
    const content = contentRef.current
    if (!active || !content) return
    const observer = new ResizeObserver(() => {
      if (!windowChanging.current && !scroller.getScrollState().following) reanchor()
      scheduleReadingSync()
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [active, reanchor, scheduleReadingSync, scroller])

  const visibleTurnCount = visibleTurns.length
  const firstVisibleKey = visibleTurns[0]?.key ?? null
  const lastVisibleKey = visibleTurns[visibleTurns.length - 1]?.key ?? null

  // Rows can change without a scroll event. Coalesce these measurements with observer notifications
  // without cancelling pending reading sync frames on every 16ms streaming text delta.
  useLayoutEffect(() => {
    if (!active) return
    scheduleReadingSync()
    return cancelReadingSync
  }, [active, cancelReadingSync, scheduleReadingSync, visibleTurnCount, firstVisibleKey, lastVisibleKey])

  useLayoutEffect(() => {
    if (!active || turnCount === 0) return
    const pending = pendingRestore.current
    const viewport = viewportRef.current
    if (!pending || !viewport) return
    if (pending.following) {
      pendingRestore.current = null
      setHistoryStart(Math.max(0, historical.length - tailSize))
      scroller.scrollToEnd()
      return
    }
    const anchor = pending.anchor
    // A retained pane still has the anchor element. The history scan is only for a missing row.
    let element = anchor ? turnRefs.current.get(anchor.key) : undefined
    if (anchor && !element) {
      const historyIndex = indexOfAnchor(historical, anchor.key)
      const liveIndex = historyIndex < 0 ? indexOfAnchor(live, anchor.key, historical.length) : -1
      const targetIndex = liveIndex >= 0 ? historical.length + liveIndex : historyIndex
      if (
        targetIndex < 0 &&
        anchor.index !== undefined &&
        anchor.index < windowStart &&
        onLoadOlder &&
        restorePages.current < MAX_RESTORE_PAGES
      ) {
        restorePages.current += 1
        // The saved turn is above the loaded tail. Keep the restore pending until its page lands.
        onLoadOlder(anchor.index)
        return
      }
      if (historyIndex >= 0 && (historyIndex < visibleStart || historyIndex >= visibleEnd)) {
        changeWindow(Math.max(0, historyIndex - LOAD_MORE_TURNS))
        return
      }
      const target = targetIndex >= 0 ? turnAt(targetIndex) : undefined
      if (target) element = turnRefs.current.get(renderKeyForTurn(target, targetIndex))
    }
    pendingRestore.current = null
    if (!element || !anchor) {
      scroller.scrollToOffset(pending.scrollTop)
      return
    }
    const offset = element.getBoundingClientRect().top - viewport.getBoundingClientRect().top
    scroller.scrollToOffset(viewport.scrollTop + offset - anchor.offset)
  }, [active, changeWindow, historical, live, onLoadOlder, scroller, tailSize, turnAt, turnCount, visibleEnd, visibleStart, windowStart])

  useLayoutEffect(() => {
    // A paused reader keeps the mounted window; only a follower tracks the end of history.
    if (!active || !scroller.getScrollState().following) return
    setHistoryStart(Math.max(0, historical.length - tailSize))
  }, [active, historical.length, scroller, tailSize])

  useLayoutEffect(() => {
    if (!jumpRequest) return
    const target = turnAt(jumpRequest.index)
    if (!target) {
      setJumpRequest(null)
      return
    }
    if (
      jumpRequest.index < historical.length &&
      (jumpRequest.index < visibleStart || jumpRequest.index >= visibleEnd)
    ) {
      changeWindow(Math.max(0, jumpRequest.index - LOAD_MORE_TURNS))
      return
    }
    const viewport = viewportRef.current
    const element = turnRefs.current.get(renderKeyForTurn(target, jumpRequest.index))
    if (!viewport || !element) return
    // Align via explicit offset instead of MessageScroller.scrollToMessage so jumping near/to the
    // end never inflates `[data-message-scroller-spacer]` into a blank void below the last turn.
    const spacer = contentRef.current?.querySelector<HTMLElement>('[data-message-scroller-spacer]')
    const spacerHeight = spacer && !spacer.hidden ? Number.parseFloat(spacer.style.height) || 0 : 0
    const maxScrollTop = Math.max(0, viewport.scrollHeight - spacerHeight - viewport.clientHeight)
    const desiredTop = Math.max(
      0,
      viewport.scrollTop + (element.getBoundingClientRect().top - viewport.getBoundingClientRect().top) - TURN_ALIGN
    )
    jumpingScroll.current = true
    const moved =
      visibleEnd >= historical.length && desiredTop >= maxScrollTop - 1
        ? scroller.scrollToEnd()
        : scroller.scrollToOffset(Math.min(desiredTop, maxScrollTop))
    if (moved) {
      setJumpRequest(null)
    } else {
      jumpingScroll.current = false
    }
  }, [changeWindow, historical.length, jumpRequest, scroller, turnAt, visibleEnd, visibleStart])

  /** Mounts the slide of already loaded turns above the window, keeping the reading row in place. */
  const loadEarlier = useCallback(() => {
    const next = Math.max(0, visibleStart - LOAD_MORE_TURNS)
    if (next !== visibleStart) changeWindow(next)
  }, [changeWindow, visibleStart])

  /**
   * Upward wheel/key gestures at `scrollTop === 0` do not fire `scroll` events because `scrollTop`
   * cannot decrease past 0; handle them here so a reader at the top edge is never stuck.
   */
  const requestOlderAtTop = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport || windowChanging.current || scroller.getScrollState().following) return
    if (viewport.scrollTop > EDGE_LOAD_THRESHOLD) return
    const next = Math.max(0, visibleStart - LOAD_MORE_TURNS)
    if (next !== visibleStart) {
      changeWindow(next)
    } else if (hasMoreHistory) {
      awaitingOlderPage.current = true
      onLoadOlder?.()
    }
  }, [changeWindow, hasMoreHistory, onLoadOlder, scroller, visibleStart])

  const registerTurn = useCallback((key: string, element: HTMLDivElement | null) => {
    if (element) turnRefs.current.set(key, element)
    else turnRefs.current.delete(key)
  }, [])
  /** Answers whether the turn is in the loaded window and the jump was requested. */
  const jumpToTurn = useCallback((index: number): boolean => {
    if (index < 0 || index >= turnCount) return false
    jumpToken.current += 1
    setJumpRequest({ index, token: jumpToken.current })
    return true
  }, [turnCount])

  const saveRef = useRef(onSave)
  useLayoutEffect(() => {
    saveRef.current = onSave
  }, [onSave])
  useLayoutEffect(() => () => {
    saveRef.current(latest.current ?? { scrollTop: 0, following: true, anchor: null })
  }, [])

  return {
    viewportRef,
    contentRef,
    visibleTurns,
    loadEarlier,
    requestOlderAtTop,
    hasMoreAbove: visibleStart > 0,
    hasMoreBelow: visibleEnd < historical.length,
    readingTurn,
    subscribeReadingPosition,
    onScroll,
    registerTurn,
    jumpToTurn
  }
}
