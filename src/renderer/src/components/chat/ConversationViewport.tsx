import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { chatColumn } from '../../chat/layout'
import { conversationMinimapItems, turnMinimapPreview, type MinimapPreview } from '../../chat/minimap'
import type { ScrollSnapshot } from '../../chat/scroll-state'
import { api, type TurnSummary } from '../../ipc/api'
import type { Turn } from '../../chat/turns'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import { useSessionsStore } from '../../stores/sessions'
import { useLoadSessionFileChanges } from '../../stores/file-changes'
import { useBookmarksStore } from '../../stores/bookmarks'
import { toast } from 'sonner'
import { TurnView } from '../TurnView'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerViewport,
  useMessageScroller
} from '../ui/message-scroller'
import { TurnMinimap } from './TurnMinimap'
import { ReviewReturnProgress } from './ReviewReturnProgress'
import { useConversationScroll } from './useConversationScroll'

// Streaming turns and turns with interactive widget iframes disable content-visibility so live
// collapsible animations stay unclipped and sandboxed iframes are not evicted/re-composited during
// layout shifts; other settled turns keep `content-visibility: auto`.
const unclippedItem = '[content-visibility:visible] [contain-intrinsic-size:none]'
/** A jump pages at most this far; a click further back grows the window and can be repeated. */
const MAX_JUMP_PAGES = 32
/** The keys MessageScroller treats as the reader scrolling on their own. */
const SCROLL_KEYS = new Set(['ArrowDown', 'ArrowUp', 'End', 'Home', 'PageDown', 'PageUp', ' '])

const VisibleTurnRow = memo(function VisibleTurnRow({
  sessionId,
  bookmarkSessionId,
  cwd,
  sessionActions,
  turn,
  turnKey,
  turnIndex,
  leadingUserTurn,
  registerTurn,
  onNeedProcess,
  onAbortBash,
  onForkTurn,
  forkDisabled
}: {
  sessionId?: string
  bookmarkSessionId?: string
  cwd?: string | null
  sessionActions?: boolean
  turn: Turn
  turnKey: string
  turnIndex: number
  leadingUserTurn: boolean
  registerTurn: (key: string, element: HTMLDivElement | null) => void
  onNeedProcess?: (turnId: string) => Promise<void>
  onAbortBash?: () => Promise<void>
  onForkTurn?: (turn: Turn, turnIndex: number) => Promise<void>
  forkDisabled?: boolean
}) {
  const ref = useCallback((element: HTMLDivElement | null) => registerTurn(turnKey, element), [registerTurn, turnKey])
  const onFork = useMemo(
    () => (onForkTurn ? () => onForkTurn(turn, turnIndex) : undefined),
    [onForkTurn, turn, turnIndex]
  )
  return (
    <MessageScrollerItem
      messageId={turnKey}
      ref={ref}
      data-turn-key={turnKey}
      data-turn-index={turnIndex}
      className={cn(
        (turn.streaming || Boolean(turn.uiCards?.length || turn.pendingUiCards?.length)) && unclippedItem,
        chatColumn,
        leadingUserTurn && 'pt-(--chat-edge-fade)'
      )}
    >
      <TurnView
        sessionId={sessionId}
        bookmarkSessionId={bookmarkSessionId}
        cwd={cwd}
        sessionActions={sessionActions}
        turn={turn}
        onNeedProcess={onNeedProcess}
        onAbortBash={onAbortBash}
        onFork={onFork}
        forkDisabled={forkDisabled}
      />
    </MessageScrollerItem>
  )
})

export function ConversationViewport({
  active,
  historical,
  live,
  sessionId,
  bookmarkSessionId,
  cwd,
  sessionActions = true,
  onForkTurn,
  forkDisabled = false,
  branchViewId,
  windowStart,
  readWindowStart,
  indexTrusted,
  hasMoreHistory: hasMoreHistoryProp,
  onLoadOlder: onLoadOlderProp,
  loadingOlder,
  loadError,
  summary,
  initialScrollState,
  onSave
}: {
  active: boolean
  historical: Turn[]
  live: Turn[]
  /** Present for Pi-backed sessions; omitted for external CLI agents whose turns live in main/store. */
  sessionId?: string
  /** Enables reply bookmarks and bookmark jumps when `sessionId` is omitted (external CLI agents). */
  bookmarkSessionId?: string
  cwd?: string | null
  sessionActions?: boolean
  /** Custom per-turn fork handler for non-Pi providers (e.g. external CLI agents). */
  onForkTurn?: (turn: Turn, turnIndex: number) => Promise<void>
  forkDisabled?: boolean
  branchViewId: string
  /** Index of `historical[0]` in the branch: everything below it is still on disk or in main cache. */
  windowStart: number
  /** Synchronous store reader for non-Pi providers so multi-page jumps observe updated `windowStart` immediately. */
  readWindowStart?: () => number
  /** Opening shows the tail before the branch index exists, so `windowStart` is not real yet. */
  indexTrusted: boolean
  /** Overrides `windowStart > 0` for non-Pi providers that paginate via `onLoadOlder`. */
  hasMoreHistory?: boolean
  /** Custom older-page loader for non-Pi conversations (e.g. external CLI agents). */
  onLoadOlder?: (target?: number) => Promise<void> | void
  /** A page of older turns is on its way. */
  loadingOlder?: boolean
  /** Older turns could not be loaded, so the hint must not promise them again. */
  loadError?: string | null
  summary: TurnSummary[]
  initialScrollState?: ScrollSnapshot
  onSave: (state: ScrollSnapshot) => void
}) {
  const t = useT()
  // Live text growth updates the preview without invalidating the rail's labels or width scale.
  const [minimapLive, setMinimapLive] = useState(live)
  if (minimapLive.length !== live.length) setMinimapLive(live)
  const items = useMemo(
    () => conversationMinimapItems(historical, minimapLive, summary, windowStart, t),
    [historical, minimapLive, summary, t, windowStart]
  )
  const scroller = useMessageScroller()
  const loadTurnProcess = useSessionsStore((s) => s.loadTurnProcess)
  const loadOlderTurns = useSessionsStore((s) => s.loadOlderTurns)
  const hasMoreHistory = hasMoreHistoryProp ?? Boolean(sessionId && windowStart > 0)
  const onLoadOlder = useCallback(
    (target?: number) => {
      if (onLoadOlderProp) void onLoadOlderProp(target)
      else if (sessionId) void loadOlderTurns(sessionId, target)
    },
    [loadOlderTurns, onLoadOlderProp, sessionId]
  )
  const { viewportRef, contentRef, visibleTurns, loadEarlier, requestOlderAtTop, hasMoreAbove, hasMoreBelow, readingTurn, subscribeReadingPosition, onScroll, registerTurn, jumpToTurn } = useConversationScroll({
    active, historical, live, windowStart, windowPending: !indexTrusted, hasMoreHistory, onLoadOlder, initialScrollState, onSave
  })
  const needsFileChanges = active && Boolean(sessionId) && visibleTurns.some(({ turn }) => !turn.streaming && turn.hasProcess)
  useLoadSessionFileChanges(needsFileChanges && sessionId ? sessionId : null, true)
  // A jump target cannot always reach the reading line (the last turns have nothing below them), so
  // the minimap keeps showing the turn the reader asked for until they scroll on their own.
  const [pinnedTurn, setPinnedTurn] = useState<number | null>(null)
  const unpin = useCallback(() => setPinnedTurn(null), [])
  const liveCount = useRef(live.length)
  useLayoutEffect(() => {
    if (live.length > liveCount.current) setPinnedTurn(null)
    liveCount.current = live.length
  }, [live.length])
  const windowStartRef = useRef(windowStart)
  windowStartRef.current = windowStart
  const readWindowStartRef = useRef(readWindowStart)
  readWindowStartRef.current = readWindowStart
  const jumpToTurnRef = useRef(jumpToTurn)
  jumpToTurnRef.current = jumpToTurn
  const jumpToRequested = useRef(0)
  const jumpToTurnIndex = useCallback(async (turnIndex: number) => {
    const token = ++jumpToRequested.current
    setPinnedTurn(turnIndex)
    // A jump that never reaches its turn must not leave the minimap pinned to it.
    const abandon = () => { if (token === jumpToRequested.current) setPinnedTurn(null) }
    const readWindow = () => {
      if (!sessionId) {
        return {
          turnStart: readWindowStartRef.current ? readWindowStartRef.current() : windowStartRef.current,
          instanceId: null as string | null
        }
      }
      const rt = useSessionsStore.getState().runtime[sessionId]
      return rt ? { turnStart: rt.turnStart, instanceId: rt.instanceId } : null
    }
    const fetchOlder = sessionId ? (target: number) => loadOlderTurns(sessionId, target) : onLoadOlderProp
    let loadedPages = false
    if (fetchOlder) {
      // A turn outside the loaded window is paged in step by step: one request never reads the whole gap.
      for (let page = 0; page < MAX_JUMP_PAGES; page += 1) {
        const before = readWindow()
        if (!before || token !== jumpToRequested.current || turnIndex >= before.turnStart) break
        await fetchOlder(turnIndex)
        loadedPages = true
        const after = readWindow()
        if (!after || after.instanceId !== before.instanceId || token !== jumpToRequested.current) {
          abandon()
          return
        }
        // Nothing above can be loaded any more; the jump must not spin on a stuck window.
        if (after.turnStart === before.turnStart) break
      }
    }
    const loaded = readWindow()
    if (token !== jumpToRequested.current) return
    const targetOffset = loaded ? turnIndex - loaded.turnStart : -1
    if (!loaded) {
      abandon()
      return false
    }
    if (!jumpToTurnRef.current(targetOffset)) {
      if (loadedPages) {
        // Wait one frame for React to commit freshly prepended turns before retrying jump validation.
        await new Promise<void>((resolve) => {
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
          else queueMicrotask(resolve)
        })
        if (token !== jumpToRequested.current) return
        if (jumpToTurnRef.current(targetOffset)) return true
      }
      abandon()
      return false
    }
    return true
  }, [loadOlderTurns, onLoadOlderProp, sessionId])
  const bookmarkJump = useBookmarksStore(state => state.jump)
  const startedBookmarkJump = useRef(0)
  const jumpSessionId = sessionId ?? bookmarkSessionId
  useEffect(() => () => { jumpToRequested.current++ }, [active, branchViewId])
  useEffect(() => {
    if (!jumpSessionId || !active || !indexTrusted || !bookmarkJump || bookmarkJump.sessionId !== jumpSessionId ||
      startedBookmarkJump.current === bookmarkJump.token) return
    if (sessionId) {
      const targetId = summary[bookmarkJump.turnIndex]?.id ?? historical[bookmarkJump.turnIndex - windowStart]?.id
      if (targetId !== bookmarkJump.turnId) return
    } else {
      const inLoaded = bookmarkJump.turnIndex >= windowStart && bookmarkJump.turnIndex < windowStart + historical.length
      if (!inLoaded && !hasMoreHistory) return
    }
    startedBookmarkJump.current = bookmarkJump.token
    void jumpToTurnIndex(bookmarkJump.turnIndex).then(success => {
      if (success === false) toast.error(t('bookmarks.jumpFailed'))
    }).catch(() => toast.error(t('bookmarks.jumpFailed'))).finally(() => {
      useBookmarksStore.getState().clearJump(bookmarkJump.token)
    })
  }, [active, indexTrusted, bookmarkJump, jumpSessionId, sessionId, summary, historical, windowStart, hasMoreHistory, jumpToTurnIndex, t])
  const onNeedProcess = useMemo(
    () => (sessionId ? async (turnId: string) => { await loadTurnProcess(sessionId, turnId) } : undefined),
    [sessionId, loadTurnProcess]
  )
  const onAbortBash = useMemo(
    () => (sessionId ? async () => { await api.abortBash(sessionId) } : undefined),
    [sessionId]
  )
  const previewTurns = useRef({ historical, live, windowStart })
  useLayoutEffect(() => {
    previewTurns.current = { historical, live, windowStart }
  }, [historical, live, windowStart])
  const loadedPreview = useCallback((turnIndex: number, turnId: string): MinimapPreview | undefined => {
    const current = previewTurns.current
    const historicalIndex = turnIndex - current.windowStart
    const turn = historicalIndex >= 0 && historicalIndex < current.historical.length
      ? current.historical[historicalIndex]
      : current.live[historicalIndex - current.historical.length]
    return turn?.id === turnId ? turnMinimapPreview(turn) : undefined
  }, [])
  // TurnMinimap is memoized: fresh callbacks here would re-render every row on every parent render.
  const onJump = useCallback((turn: number) => { void jumpToTurnIndex(turn) }, [jumpToTurnIndex])

  return (
    <MessageScroller className="min-h-0 flex-1 py-2">
      <MessageScrollerViewport
        ref={viewportRef}
        preserveScrollOnPrepend={false}
        className="[--chat-edge-fade:1rem] mask-[linear-gradient(to_bottom,rgb(0_0_0/0.0),rgb(0_0_0)_var(--chat-edge-fade),rgb(0_0_0)_calc(100%-var(--chat-edge-fade)),rgb(0_0_0/0.0))]"
        onScroll={onScroll}
        onWheel={(event) => {
          unpin()
          if (event.deltaY < 0 && !loadingOlder) requestOlderAtTop()
        }}
        onTouchMove={unpin}
        onKeyDown={(event) => {
          if (SCROLL_KEYS.has(event.key)) unpin()
          if (
            !loadingOlder &&
            (event.key === 'ArrowUp' || event.key === 'PageUp' || event.key === 'Home')
          ) {
            requestOlderAtTop()
          }
        }}
        onClickCapture={(event) => {
          if ((event.target as HTMLElement).closest('[data-slot="collapsible-trigger"], [data-process-collapse-bottom]')) {
            scroller.pauseAutoScroll()
          }
        }}
      >
        <MessageScrollerContent ref={contentRef} className="gap-0">
          {loadError ? (
            // The reader asked for these turns and did not get them: the only useful thing here is a
            // way to ask again.
            <div className={cn(chatColumn, 'flex flex-col items-center gap-1 py-3')}>
              <p role="alert" className="text-center text-xs text-destructive">
                {t('conversation.loadFailed', { error: loadError })}
              </p>
              <Button
                variant="ghost"
                size="xs"
                className="text-xs font-normal text-muted-foreground/80"
                disabled={loadingOlder}
                onClick={() => onLoadOlder()}
              >
                {t('common.retry')}
              </Button>
            </div>
          ) : !indexTrusted ? (
            // The window is still the provisional tail: its offset is not known, so there is nothing
            // this reader could page. Clicking asks for the authoritative window instead.
            <div className={cn(chatColumn, 'flex justify-center py-3')}>
              <Button
                variant="ghost"
                size="xs"
                className="text-xs font-normal text-muted-foreground/70"
                disabled={loadingOlder}
                onClick={() => onLoadOlder()}
              >
                {t('conversation.counting')}
              </Button>
            </div>
          ) : hasMoreAbove || hasMoreHistory ? (
            // A reader parked at the very top cannot scroll any further, so the hint is also the way
            // to mount what is already loaded above them.
            <div className={cn(chatColumn, 'flex justify-center py-3')}>
              <Button
                variant="ghost"
                size="xs"
                className="text-xs font-normal text-muted-foreground/80"
                disabled={loadingOlder}
                onClick={() => {
                  if (hasMoreAbove) loadEarlier()
                  else onLoadOlder()
                }}
              >
                {loadingOlder ? t('conversation.loadingOlder') : t('conversation.loadOlder')}
              </Button>
            </div>
          ) : null}
          {visibleTurns.map(({ turn, index, key }) => (
            <VisibleTurnRow
              key={key}
              sessionId={sessionId}
              bookmarkSessionId={bookmarkSessionId}
              cwd={cwd}
              sessionActions={sessionActions}
              turn={turn}
              turnKey={key}
              turnIndex={windowStart + index}
              leadingUserTurn={indexTrusted && windowStart === 0 && index === 0 && Boolean(turn.user)}
              registerTurn={registerTurn}
              onNeedProcess={onNeedProcess}
              onAbortBash={onAbortBash}
              onForkTurn={onForkTurn}
              forkDisabled={forkDisabled}
            />
          ))}
          {hasMoreBelow ? (
            <div className={cn(chatColumn, 'py-3 text-center text-xs text-muted-foreground/60')}>
              {t('conversation.scrollDown')}
            </div>
          ) : null}
          {sessionId ? <ReviewReturnProgress sessionId={sessionId} /> : null}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <MessageScrollerButton behavior="smooth" onClick={unpin} />
      <TurnMinimap
        items={items}
        currentTurn={pinnedTurn ?? readingTurn}
        pinned={pinnedTurn != null}
        subscribeReadingPosition={subscribeReadingPosition}
        sessionId={sessionId}
        branchViewId={branchViewId}
        indexTrusted={indexTrusted}
        loadedPreview={loadedPreview}
        onJump={onJump}
      />
    </MessageScroller>
  )
}
