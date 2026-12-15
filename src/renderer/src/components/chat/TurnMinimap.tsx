import { useReducedMotion } from 'motion/react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent } from 'react'
import { api } from '../../ipc/api'
import { buildTurn } from '../../chat/turns'
import { isPiMessage } from '../../pi/types'
import { turnMinimapPreview, type MinimapItem, type MinimapItems, type MinimapPreview } from '../../chat/minimap'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '../ui/hover-card'
import { useMessageScrollerVisibility } from '../ui/message-scroller'

const MIN_WIDTH = 6
const MAX_WIDTH = 18
const DOCK_SCALE = 1.5
const DOCK_REACH = 3
const BAR_HEIGHT = 2
const GAP = 8
const ITEM_SIZE = BAR_HEIGHT + GAP
const DOCK_RADIUS = DOCK_REACH * ITEM_SIZE
const DOCK_STIFFNESS = 320
const DOCK_DAMPING = 34
const DOCK_MASS = 0.7
const DOCK_REST_VALUE = 0.002
const DOCK_REST_SPEED = 0.02
const DOCK_MAX_STEP = 1 / 30
const OVERSCAN = 8
const PADDING_Y = 8
const FADE = PADDING_Y + 4 * BAR_HEIGHT + 3 * GAP
const PREVIEW_CACHE_LIMIT = 128
const CARD_DELAY = 50
const CARD_MOVE_MS = 150
const PREVIEW_REQUEST_DELAY = 100

const previewCache = new Map<string, MinimapPreview>()
const previewRequests = new Map<string, Promise<MinimapPreview>>()

type DockSpring = { element: HTMLSpanElement; value: number; velocity: number }

/** How far one bar stretches for a pointer at this height: full under it, back to 1 a radius away. */
function dockTarget(pointerY: number, element: HTMLElement): number {
  if (!Number.isFinite(pointerY)) return 1
  const rect = element.getBoundingClientRect()
  const distance = Math.abs(pointerY - (rect.top + rect.height / 2))
  return 1 + DOCK_SCALE * Math.max(0, 1 - distance / DOCK_RADIUS)
}

function rememberPreview(key: string, preview: MinimapPreview): MinimapPreview {
  previewCache.delete(key)
  previewCache.set(key, preview)
  if (previewCache.size > PREVIEW_CACHE_LIMIT) previewCache.delete(previewCache.keys().next().value!)
  return preview
}

function requestPreview(sessionId: string, branchViewId: string, turnId: string): Promise<MinimapPreview> {
  const key = `${sessionId}\u0000${branchViewId}\u0000${turnId}`
  const cached = previewCache.get(key)
  if (cached) return Promise.resolve(rememberPreview(key, cached))
  const pending = previewRequests.get(key)
  if (pending) return pending
  const request = api.getTurnMessages(sessionId, turnId)
    .then((raw) => {
      const messages = (raw ?? []).filter(isPiMessage)
      if (messages.length === 0) throw new Error('Turn preview is empty')
      return rememberPreview(key, turnMinimapPreview(buildTurn(messages, false)))
    })
    .finally(() => previewRequests.delete(key))
  previewRequests.set(key, request)
  return request
}

function TurnPreviewCard({
  item,
  sessionId,
  branchViewId,
  loadedPreview
}: {
  item: MinimapItem
  sessionId?: string
  branchViewId: string
  loadedPreview: (turn: number, turnId: string) => MinimapPreview | undefined
}) {
  const t = useT()
  const [preview, setPreview] = useState<MinimapPreview | null>(() => loadedPreview(item.turn, item.turnId) ?? null)
  const [loading, setLoading] = useState(() => preview == null && Boolean(sessionId))
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const loaded = loadedPreview(item.turn, item.turnId)
    if (loaded) {
      setPreview(loaded)
      setLoading(false)
      setFailed(false)
      return
    }
    if (!sessionId) {
      setPreview(null)
      setLoading(false)
      setFailed(true)
      return
    }
    let current = true
    setLoading(true)
    setFailed(false)
    const timer = window.setTimeout(() => {
      void requestPreview(sessionId, branchViewId, item.turnId).then(
        (next) => {
          if (!current) return
          setPreview(next)
          setLoading(false)
          setFailed(false)
        },
        () => {
          if (!current) return
          setPreview(null)
          setLoading(false)
          setFailed(true)
        }
      )
    }, PREVIEW_REQUEST_DELAY)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [branchViewId, item.turn, item.turnId, loadedPreview, sessionId])

  if (failed) return <p className="text-muted-foreground">{t('turn.previewFailed')}</p>

  const question =
    preview?.question ||
    (preview?.hasQuestionImage || item.hasImages
      ? t('turn.imageMessage')
      : loading
        ? t('turn.loading')
        : t('turn.noQuestion'))
  const answer =
    preview?.answer ||
    (preview?.hasAnswerImage
      ? t('turn.imageReply')
      : preview?.streaming
        ? t('turn.generating')
        : preview?.error
          ? t('turn.answerFailed')
          : loading
            ? t('turn.loading')
            : t('turn.noAnswer'))
  const compact = (text: string) => text.replace(/\s+/g, ' ').trim()

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="line-clamp-1 break-words font-medium text-glass-prompt-foreground solid:text-foreground">{compact(question)}</p>
      <p className="line-clamp-3 break-words text-glass-prompt-foreground/70 solid:text-muted-foreground">{compact(answer)}</p>
    </div>
  )
}

/**
 * One bar of the rail. The width stays React's business, while `transform` is owned by the rail's
 * spring loop, which writes it straight to the node: the dock animation must not go through a
 * re-render, and the rail asserts that unmounting leaves no frame scheduled.
 */
const MinimapBar = ({
  index,
  label,
  turn,
  width,
  hovered,
  current,
  visible,
  docked,
  tabbable,
  registerBar,
  onJump,
  onFocus
}: {
  index: number
  label: string
  turn: number
  width: number
  hovered: boolean
  current: boolean
  visible: boolean
  docked: boolean
  tabbable: boolean
  registerBar: (index: number, element: HTMLSpanElement | null) => void
  onJump: (turn: number) => void
  onFocus: (index: number, event: FocusEvent<HTMLButtonElement>) => void
}) => {
  const ref = useCallback((element: HTMLSpanElement | null) => registerBar(index, element), [index, registerBar])
  return (
    <Button
      type="button"
      variant="link"
      tabIndex={tabbable ? 0 : -1}
      aria-label={label}
      aria-current={current ? 'step' : undefined}
      data-turn-index={index}
      className="h-0.5 shrink-0 border-0 p-0 active:translate-y-0"
      onFocus={(event) => onFocus(index, event)}
      onClick={(event) => {
        event.stopPropagation()
        onJump(turn)
      }}
    >
      <span
        ref={ref}
        className={cn(
          'block h-0.5 origin-right rounded-full transition-[width] duration-300 ease-out motion-reduce:transition-none',
          hovered ? 'bg-glass-prompt-foreground solid:bg-foreground' : current ? 'bg-primary' : visible ? 'bg-primary/50' : 'bg-glass-prompt-foreground/25 solid:bg-border'
        )}
        style={{ width: docked ? width : MIN_WIDTH }}
      />
    </Button>
  )
}

export const TurnMinimap = memo(function TurnMinimap({
  items,
  currentTurn,
  pinned,
  subscribeReadingPosition,
  sessionId,
  branchViewId,
  indexTrusted,
  loadedPreview,
  onJump
}: {
  items: MinimapItems
  /** The branch index of the turn being read, or the one the reader just jumped to. */
  currentTurn: number | null
  /** `currentTurn` is a jump target rather than the reading position. */
  pinned: boolean
  /** Pushes the fractional reading position (turn index plus progress through it) on every change. */
  subscribeReadingPosition: (listener: (position: number) => void) => () => void
  sessionId?: string
  branchViewId: string
  indexTrusted: boolean
  loadedPreview: (turn: number, turnId: string) => MinimapPreview | undefined
  onJump: (index: number) => void
}) {
  const t = useT()
  const rootRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const movementSource = useRef<'pointer' | 'scroll'>('pointer')
  const openTimer = useRef<number | null>(null)
  const closeTimer = useRef<number | null>(null)
  const previousPreviewIndex = useRef<number | null>(null)
  const springsRef = useRef(new Map<number, DockSpring>())
  const pointerYRef = useRef(Infinity)
  const dockFrameRef = useRef<number | null>(null)
  const dockTimeRef = useRef(0)
  const reduceMotion = useReducedMotion() ?? false
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  const [focusIndex, setFocusIndex] = useState(0)
  const [pendingFocusIndex, setPendingFocusIndex] = useState<number | null>(null)
  const [focused, setFocused] = useState(false)
  const [contentHovered, setContentHovered] = useState(false)
  const [cardOpen, setCardOpen] = useState(false)
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const [moving, setMoving] = useState(false)
  const [rail, setRail] = useState({ start: 0, end: OVERSCAN, top: false, bottom: false })
  const { visibleMessageIds } = useMessageScrollerVisibility()
  const visibleIds = useMemo(() => new Set(visibleMessageIds), [visibleMessageIds])
  const railIndex = indexTrusted && currentTurn != null ? items.indexOfTurn(currentTurn) : -1
  const currentIndex = railIndex < items.count ? railIndex : -1
  const trackHeight = items.count * ITEM_SIZE + PADDING_Y * 2
  const end = Math.min(rail.end, items.count)
  const start = rail.start < items.count ? rail.start : Math.max(0, end - Math.max(OVERSCAN, rail.end - rail.start))
  const heightRef = useRef(0)
  // Every slot has the same height, so both the track and window can be sized without visiting all turns.
  const updateRail = useCallback((top: number, height: number) => {
    if (height <= 0) return
    const first = Math.floor((top - PADDING_Y) / ITEM_SIZE)
    const last = Math.floor((top + height - PADDING_Y) / ITEM_SIZE)
    const next = {
      start: Math.max(0, first - OVERSCAN),
      end: last + 1 + OVERSCAN,
      top: top > 1,
      bottom: top + height < trackHeight - 1
    }
    setRail((previous) => (
      previous.start === next.start && previous.end === next.end &&
      previous.top === next.top && previous.bottom === next.bottom ? previous : next
    ))
  }, [trackHeight])

  const syncRail = useCallback((element: HTMLDivElement) => {
    const height = element.clientHeight
    if (height <= 0) return
    heightRef.current = height
    updateRail(element.scrollTop, height)
  }, [updateRail])

  // The whole rail shares one spring loop: a pointer move retargets every mounted bar and each one
  // keeps its own value and velocity. Motion values would put a framesync subscription on every bar,
  // and this view is expected to leave no frame behind when it unmounts.
  const stepDock = useCallback(
    (timestamp: number) => {
      const dt = Math.min(DOCK_MAX_STEP, Math.max(0.001, (timestamp - dockTimeRef.current) / 1000))
      dockTimeRef.current = timestamp
      // Batch every getBoundingClientRect read before mutating style.transform to avoid layout thrashing.
      const active: Array<{ spring: DockSpring; element: HTMLSpanElement; target: number }> = []
      for (const spring of springsRef.current.values()) {
        const element = spring.element
        active.push({ spring, element, target: dockTarget(pointerYRef.current, element) })
      }
      let moving = false
      for (const { spring, element, target } of active) {
        if (reduceMotion) {
          spring.value = target
          spring.velocity = 0
        } else {
          const force = -DOCK_STIFFNESS * (spring.value - target) - DOCK_DAMPING * spring.velocity
          spring.velocity += (force / DOCK_MASS) * dt
          spring.value += spring.velocity * dt
          if (Math.abs(spring.value - target) < DOCK_REST_VALUE && Math.abs(spring.velocity) < DOCK_REST_SPEED) {
            spring.value = target
            spring.velocity = 0
          } else moving = true
        }
        element.style.transform = `scaleX(${spring.value.toFixed(4)})`
      }
      dockFrameRef.current = moving ? requestAnimationFrame(stepDock) : null
    },
    [reduceMotion]
  )

  const startDock = useCallback(() => {
    if (dockFrameRef.current != null) return
    dockTimeRef.current = performance.now()
    dockFrameRef.current = requestAnimationFrame(stepDock)
  }, [stepDock])

  const registerBar = useCallback((index: number, element: HTMLSpanElement | null) => {
    const springs = springsRef.current
    if (!element) {
      springs.delete(index)
      return
    }
    const value = dockTarget(pointerYRef.current, element)
    springs.set(index, { element, value, velocity: 0 })
    element.style.transform = `scaleX(${value.toFixed(4)})`
  }, [])

  useEffect(() => () => {
    if (dockFrameRef.current == null) return
    cancelAnimationFrame(dockFrameRef.current)
    dockFrameRef.current = null
  }, [])

  useLayoutEffect(() => {
    const element = rootRef.current
    if (!element) return
    let frame: number | null = requestAnimationFrame(() => {
      frame = null
      syncRail(element)
    })
    const observer = new ResizeObserver((entries) => {
      if (frame != null) {
        cancelAnimationFrame(frame)
        frame = null
      }
      const height = entries[0]?.contentRect.height ?? element.clientHeight
      if (height <= 0) return
      heightRef.current = height
      updateRail(element.scrollTop, height)
    })
    observer.observe(element)
    return () => {
      if (frame != null) cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [syncRail, updateRail])

  useLayoutEffect(() => {
    if (pendingFocusIndex == null) return
    const target = rootRef.current?.querySelector<HTMLButtonElement>(`[data-turn-index="${pendingFocusIndex}"]`)
    if (!target) return
    target.focus({ preventScroll: true })
    setPendingFocusIndex(null)
  }, [end, pendingFocusIndex, start])

  const activeIndex = Math.min(focusIndex, items.count - 1)
  const focusTarget = focused && activeIndex >= 0 ? activeIndex : null
  const tabbableIndex = focusTarget ?? (activeIndex >= start && activeIndex < end ? activeIndex : start)
  const hoveredIndex = hoverIndex ?? focusTarget ?? -1
  const docked = hoverIndex != null || focusTarget != null
  const targetIndex = hoverIndex ?? focusTarget

  // The rail keeps the reading position at its middle and follows the conversation's scroll pixel by
  // pixel, so the movement is the scroll itself. It holds still under the pointer or keyboard focus,
  // where bars sliding away would move the hover target, and while a jump target is pinned.
  const readingPositionRef = useRef<number | null>(null)
  const followRef = useRef({ trusted: indexTrusted, pinned, interacting: docked, currentIndex })
  const followFrame = useRef<number | null>(null)
  const alignRail = useCallback((behavior: ScrollBehavior) => {
    if (followFrame.current != null) cancelAnimationFrame(followFrame.current)
    followFrame.current = requestAnimationFrame(() => {
      followFrame.current = null
      const { trusted, interacting, pinned, currentIndex } = followRef.current
      const reading = readingPositionRef.current
      const position = pinned ? currentIndex : reading != null ? items.indexOfTurn(reading) : -1
      const element = rootRef.current
      if (!trusted || interacting || position < 0 || !element) return
      const height = heightRef.current || element.clientHeight
      if (height <= 0) return
      heightRef.current = height
      const max = trackHeight - height
      if (max <= 0) return
      const top = Math.min(max, Math.max(0, PADDING_Y + position * ITEM_SIZE + BAR_HEIGHT / 2 - height / 2))
      if (Math.abs(element.scrollTop - top) < 0.5) return
      if (behavior === 'smooth') element.scrollTo({ top, behavior })
      else {
        element.scrollTop = top
        updateRail(top, height)
      }
    })
  }, [items, trackHeight, updateRail])

  useLayoutEffect(() => {
    followRef.current = { trusted: indexTrusted, pinned, interacting: docked, currentIndex }
  }, [currentIndex, docked, indexTrusted, pinned])

  useLayoutEffect(() => () => {
    if (followFrame.current == null) return
    cancelAnimationFrame(followFrame.current)
    followFrame.current = null
  }, [alignRail])

  useLayoutEffect(() => subscribeReadingPosition((position) => {
    readingPositionRef.current = position
    const follow = followRef.current
    if (follow.trusted && !follow.pinned && !follow.interacting) alignRail('auto')
  }), [alignRail, subscribeReadingPosition])

  // A jump, the pointer leaving or new rows are discrete changes: the rail glides there instead.
  useLayoutEffect(() => {
    if (!indexTrusted || docked || followFrame.current != null) return
    const position = pinned ? currentIndex : readingPositionRef.current
    if (position == null || position < 0) return
    alignRail(reduceMotion ? 'auto' : 'smooth')
  }, [alignRail, currentIndex, docked, indexTrusted, pinned, reduceMotion])

  useEffect(() => {
    const clearOpen = () => {
      if (openTimer.current == null) return
      window.clearTimeout(openTimer.current)
      openTimer.current = null
    }
    const clearClose = () => {
      if (closeTimer.current == null) return
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
    if (targetIndex != null) {
      setPreviewIndex(targetIndex)
      clearClose()
      if (cardOpen) {
        clearOpen()
        return
      }
      clearOpen()
      openTimer.current = window.setTimeout(() => {
        openTimer.current = null
        setCardOpen(true)
      }, CARD_DELAY)
      return
    }
    clearOpen()
    if (contentHovered) {
      clearClose()
      return
    }
    if (!cardOpen) return
    clearClose()
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      setCardOpen(false)
    }, CARD_DELAY)
  }, [cardOpen, contentHovered, targetIndex])

  useEffect(() => () => {
    if (openTimer.current != null) window.clearTimeout(openTimer.current)
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current)
  }, [])

  useEffect(() => {
    const previous = previousPreviewIndex.current
    previousPreviewIndex.current = previewIndex
    if (
      reduceMotion ||
      movementSource.current === 'scroll' ||
      !cardOpen ||
      previous == null ||
      previewIndex == null ||
      previous === previewIndex
    ) {
      setMoving(false)
      return
    }
    setMoving(true)
    const timer = window.setTimeout(() => setMoving(false), CARD_MOVE_MS + 30)
    return () => window.clearTimeout(timer)
  }, [cardOpen, previewIndex, reduceMotion])

  if (items.count === 0) return null
  const indexes = Array.from({ length: end - start }, (_, offset) => start + offset)
  // Keep the keyboard target mounted if the reader moves the rail with the wheel while it is focused.
  if (focusTarget != null && focusTarget < start) indexes.unshift(focusTarget)
  if (focusTarget != null && focusTarget >= end) indexes.push(focusTarget)
  const previewItem = previewIndex != null && previewIndex < items.count ? items.itemAt(previewIndex) : undefined
  const maxLength = docked ? items.maxLength() : 1
  const mask = `linear-gradient(to bottom, ${rail.top ? 'transparent' : 'black'} 0, black ${FADE}px, black calc(100% - ${FADE}px), ${rail.bottom ? 'transparent' : 'black'} 100%)`
  const pointerPosition = (clientX: number, clientY: number): number | null => {
    const track = trackRef.current
    if (!track) return null
    const rect = track.getBoundingClientRect()
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null
    return (clientY - rect.top - PADDING_Y - BAR_HEIGHT / 2) / ITEM_SIZE
  }
  const pointerIndex = (clientX: number, clientY: number): number | null => {
    const position = pointerPosition(clientX, clientY)
    if (position == null) return null
    return Math.min(items.count - 1, Math.max(0, Math.round(position)))
  }
  const focusRow = (index: number, event: FocusEvent<HTMLButtonElement>): void => {
    setPendingFocusIndex(null)
    setFocusIndex(index)
    setFocused(event.currentTarget.matches(':focus-visible'))
  }

  return (
    <div
      ref={rootRef}
      role="navigation"
      aria-label={t('turn.navigation')}
      className="absolute top-1/2 right-4 z-10 w-8 max-h-3/4 -translate-y-1/2 cursor-pointer overflow-y-auto [contain:layout_style] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      style={{ maskImage: mask, WebkitMaskImage: mask }}
      onScroll={(event) => {
        const element = event.currentTarget
        const height = heightRef.current || element.clientHeight
        if (height > 0) {
          heightRef.current = height
          updateRail(element.scrollTop, height)
        }
        const pointer = pointerRef.current
        if (!pointer) return
        movementSource.current = 'scroll'
        setHoverIndex(pointerIndex(pointer.x, pointer.y))
        startDock()
      }}
      onPointerMove={(event) => {
        const index = pointerIndex(event.clientX, event.clientY)
        pointerRef.current = index == null ? null : { x: event.clientX, y: event.clientY }
        movementSource.current = 'pointer'
        setHoverIndex(index)
        pointerYRef.current = index == null ? Infinity : event.clientY
        startDock()
      }}
      onPointerLeave={() => {
        pointerRef.current = null
        setHoverIndex(null)
        pointerYRef.current = Infinity
        startDock()
      }}
      onBlur={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}
      onClick={(event) => {
        const index = pointerIndex(event.clientX, event.clientY)
        if (index == null) return
        onJump(items.itemAt(index).turn)
      }}
      onKeyDown={(event) => {
        let next = activeIndex
        if (event.key === 'ArrowDown') next = Math.min(items.count - 1, activeIndex + 1)
        else if (event.key === 'ArrowUp') next = Math.max(0, activeIndex - 1)
        else if (event.key === 'Home') next = 0
        else if (event.key === 'End') next = items.count - 1
        else return
        event.preventDefault()
        event.stopPropagation()
        movementSource.current = 'pointer'
        setFocused(true)
        setFocusIndex(next)
        setPendingFocusIndex(next)
        const element = event.currentTarget
        const itemTop = PADDING_Y + next * ITEM_SIZE
        const itemBottom = itemTop + ITEM_SIZE
        const { scrollTop, clientHeight } = element
        if (itemTop < scrollTop) element.scrollTop = itemTop
        else if (itemBottom > scrollTop + clientHeight) element.scrollTop = itemBottom - clientHeight
        syncRail(element)
      }}
    >
      <div ref={trackRef} className="relative w-full" style={{ height: trackHeight }}>
        {indexes.map((index) => {
          const row = items.itemAt(index)
          const width = docked
            ? MIN_WIDTH + Math.sqrt(row.length / maxLength) * (MAX_WIDTH - MIN_WIDTH)
            : MIN_WIDTH
          return (
            <div
              key={row.id}
              className="absolute top-0 left-0 flex w-full justify-end"
              style={{ height: ITEM_SIZE, transform: `translateY(${PADDING_Y + index * ITEM_SIZE}px)` }}
            >
              <MinimapBar
                index={index}
                label={row.label}
                turn={row.turn}
                width={width}
                hovered={index === hoveredIndex}
                current={index === currentIndex}
                visible={indexTrusted && visibleIds.has(row.id)}
                docked={docked}
                tabbable={index === tabbableIndex}
                registerBar={registerBar}
                onJump={onJump}
                onFocus={focusRow}
              />
            </div>
          )
        })}
        {previewItem && previewIndex != null ? (
          <HoverCard open={cardOpen} openDelay={CARD_DELAY} closeDelay={CARD_DELAY}>
            <HoverCardTrigger asChild>
              <div
                className="pointer-events-none absolute top-0 right-0 h-0.5 transition-transform ease-out"
                style={{
                  width: MIN_WIDTH,
                  transform: `translateY(${PADDING_Y + previewIndex * ITEM_SIZE}px)`,
                  transitionDuration: reduceMotion || movementSource.current === 'scroll' ? '0ms' : `${CARD_MOVE_MS}ms`
                }}
              />
            </HoverCardTrigger>
            <HoverCardContent
              className="motion-reduce:animate-none"
              side="left"
              align="center"
              sideOffset={24}
              updatePositionStrategy={moving ? 'always' : 'optimized'}
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
              onPointerEnter={() => setContentHovered(true)}
              onPointerLeave={() => setContentHovered(false)}
              onPointerMove={(event) => event.stopPropagation()}
            >
              <TurnPreviewCard
                key={`${branchViewId}:${previewItem.turnId}`}
                item={previewItem}
                sessionId={sessionId}
                branchViewId={branchViewId}
                loadedPreview={loadedPreview}
              />
            </HoverCardContent>
          </HoverCard>
        ) : null}
      </div>
    </div>
  )
})
