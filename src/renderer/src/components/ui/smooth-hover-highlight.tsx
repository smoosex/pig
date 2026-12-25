import {
  useCallback,
  useEffect,
  useRef,
  type ComponentProps,
  type FocusEvent,
  type PointerEvent
} from 'react'
import { animate, motion, useMotionValue, useReducedMotion } from 'motion/react'
import { cn } from '../../lib/utils'

const GLIDE = { type: 'spring', visualDuration: 0.22, bounce: 0 } as const
const KEYBOARD_GLIDE = { type: 'spring', visualDuration: 0.1, bounce: 0 } as const
const FADE = { duration: 0.12, ease: 'easeOut' } as const

export function SmoothHoverHighlight({
  activeKey,
  className,
  highlightClassName,
  highlightClip,
  rowSelector = '[data-hover-highlight-row]',
  activeSelector = '[data-hover-highlight-active]',
  activeAttribute = 'data-hover-highlight-active',
  targetAttribute = 'data-hover-highlight-target',
  children,
  ...props
}: ComponentProps<'div'> & {
  activeKey?: string | number | null
  highlightClassName?: string
  highlightClip?: (area: HTMLElement, target: HTMLElement | null) => string
  rowSelector?: string
  activeSelector?: string
  activeAttribute?: string
  targetAttribute?: string
}) {
  const areaRef = useRef<HTMLDivElement>(null)
  const clipRef = useRef<HTMLDivElement>(null)
  const pointerInsideRef = useRef(false)
  const pointerControlsRef = useRef(false)
  const pointerPositionRef = useRef<{ x: number; y: number } | null>(null)
  const pointerRowRef = useRef<HTMLElement | null>(null)
  const focusRowRef = useRef<HTMLElement | null>(null)
  const activeRowRef = useRef<HTMLElement | null>(null)
  const targetRef = useRef<HTMLElement | null>(null)
  const lastRowRef = useRef<HTMLElement | null>(null)
  const lastRowMaskedRef = useRef(false)
  const lastClipRef = useRef<string | null>(null)
  const targetCleanupRef = useRef<(() => void) | null>(null)
  const reduced = useReducedMotion() ?? false
  const x = useMotionValue(0)
  const y = useMotionValue(0)
  const width = useMotionValue(0)
  const height = useMotionValue(0)
  const opacity = useMotionValue(0)

  const rowFrom = useCallback(
    (node: EventTarget | null) => {
      if (!(node instanceof Element)) return null
      const row = node.closest<HTMLElement>(rowSelector)
      return row && areaRef.current?.contains(row) ? row : null
    },
    [rowSelector]
  )

  const updateHighlightClip = useCallback((row?: HTMLElement | null) => {
    if (highlightClip && areaRef.current && clipRef.current) {
      const next = highlightClip(areaRef.current, row === undefined ? targetRef.current : row)
      if (next !== lastClipRef.current) {
        lastClipRef.current = next
        clipRef.current.style.clipPath = next
      }
    }
  }, [highlightClip])

  const moveTo = useCallback(
    (row: HTMLElement | null, immediate = false, fast = false) => {
      const area = areaRef.current
      const nextTarget = row && area?.contains(row) ? row : null
      // Read geometry before writing clipPath/attributes so scroll/hover updates avoid Read→Write→Read reflows.
      const areaRect = nextTarget && area ? area.getBoundingClientRect() : null
      const rowRect = nextTarget && area ? nextTarget.getBoundingClientRect() : null
      updateHighlightClip(nextTarget ?? targetRef.current)
      const targetChanged = targetRef.current !== nextTarget
      if (targetChanged) {
        targetCleanupRef.current?.()
        targetCleanupRef.current = null
        targetRef.current?.removeAttribute(targetAttribute)
        nextTarget?.setAttribute(targetAttribute, '')
        targetRef.current = nextTarget
      }
      if (!nextTarget || !area || !areaRect || !rowRect) {
        if (lastRowMaskedRef.current) {
          lastRowMaskedRef.current = false
          opacity.jump(0)
        } else {
          animate(opacity, 0, reduced ? { duration: 0 } : FADE)
        }
        return
      }
      lastRowRef.current = nextTarget
      lastRowMaskedRef.current = Boolean(highlightClip && nextTarget.hasAttribute(activeAttribute))
      if (targetChanged) {
        const observer = new ResizeObserver(() => moveTo(nextTarget))
        observer.observe(area)
        observer.observe(nextTarget)
        const settle = (event: AnimationEvent) => {
          if (event.target instanceof Element && event.target.contains(areaRef.current)) {
            moveTo(nextTarget, true)
          }
        }
        window.addEventListener('animationend', settle)
        targetCleanupRef.current = () => {
          observer.disconnect()
          window.removeEventListener('animationend', settle)
        }
      }

      const next = {
        x: rowRect.left - areaRect.left,
        y: rowRect.top - areaRect.top,
        width: rowRect.width,
        height: rowRect.height
      }
      const jump = immediate || reduced || opacity.get() < 0.05

      for (const [value, destination] of [
        [x, next.x],
        [y, next.y],
        [width, next.width],
        [height, next.height]
      ] as const) {
        if (jump) value.jump(destination)
        else animate(value, destination, fast ? KEYBOARD_GLIDE : GLIDE)
      }
      animate(opacity, 1, reduced ? { duration: 0 } : FADE)
    },
    [activeAttribute, height, highlightClip, opacity, reduced, targetAttribute, updateHighlightClip, width, x, y]
  )

  useEffect(() => () => {
    targetCleanupRef.current?.()
    targetCleanupRef.current = null
  }, [])

  useEffect(() => {
    const area = areaRef.current
    if (!highlightClip || !area) return
    const sync = () => {
      const lastRow = lastRowRef.current
      if (lastRow) {
        const maskedNow = lastRow.hasAttribute(activeAttribute)
        if (lastRowMaskedRef.current && !maskedNow && pointerRowRef.current !== lastRow) {
          lastRowMaskedRef.current = false
          opacity.jump(0)
        } else {
          lastRowMaskedRef.current = maskedNow
        }
      }
      updateHighlightClip()
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(area, {
      attributes: true, attributeFilter: [activeAttribute], childList: true, subtree: true
    })
    return () => observer.disconnect()
  }, [activeAttribute, highlightClip, opacity, updateHighlightClip])

  useEffect(() => {
    let frame = 0
    const retarget = () => {
      frame = 0
      const position = pointerPositionRef.current
      if (!pointerInsideRef.current || !pointerControlsRef.current || !position) return
      const row = rowFrom(document.elementFromPoint(position.x, position.y))
      pointerRowRef.current = row
      if (highlightClip && row === targetRef.current) return
      moveTo(row, true)
    }
    const handleScroll = (event: Event) => {
      const area = areaRef.current
      if (!area) return
      const scrolled = event.target
      // Capture-phase scroll fires for every scrollable pane in the app; ignore unrelated scrollers
      // so chat/code/terminal scrolling never forces sidebar geometry reads.
      if (
        scrolled !== document &&
        scrolled !== window &&
        !(scrolled instanceof Node && (scrolled.contains(area) || area.contains(scrolled)))
      ) {
        return
      }
      if (highlightClip && targetRef.current) moveTo(targetRef.current, true)
      if (!frame && pointerInsideRef.current && pointerControlsRef.current) {
        frame = requestAnimationFrame(retarget)
      }
    }
    window.addEventListener('scroll', handleScroll, true)
    return () => {
      window.removeEventListener('scroll', handleScroll, true)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [highlightClip, moveTo, rowFrom])

  useEffect(() => {
    const area = areaRef.current
    if (!area) return
    const sync = () => {
      const row = area.querySelector<HTMLElement>(activeSelector)
      activeRowRef.current = row
      if (row && row !== pointerRowRef.current) {
        pointerControlsRef.current = false
        pointerRowRef.current = null
        moveTo(row, false, true)
      } else if (!pointerInsideRef.current) {
        moveTo(row ?? focusRowRef.current, false, true)
      }
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(area, { attributeFilter: [activeAttribute], attributes: true, subtree: true })
    return () => observer.disconnect()
  }, [activeAttribute, activeKey, activeSelector, moveTo])

  useEffect(
    () => () => targetRef.current?.removeAttribute(targetAttribute),
    [targetAttribute]
  )

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    // Ignore synthetic same-coordinate pointermove events fired while keyboard scrollIntoView moves rows under a stationary cursor.
    if (
      !pointerControlsRef.current &&
      pointerPositionRef.current &&
      pointerPositionRef.current.x === event.clientX &&
      pointerPositionRef.current.y === event.clientY
    ) {
      return
    }
    pointerInsideRef.current = true
    pointerControlsRef.current = true
    pointerPositionRef.current = { x: event.clientX, y: event.clientY }
    const row = rowFrom(event.target)
    if (row === pointerRowRef.current) return
    pointerRowRef.current = row
    moveTo(row)
  }

  const handlePointerLeave = () => {
    pointerInsideRef.current = false
    pointerControlsRef.current = false
    pointerPositionRef.current = null
    pointerRowRef.current = null
    moveTo(activeRowRef.current ?? focusRowRef.current)
  }

  const handleFocus = (event: FocusEvent<HTMLDivElement>) => {
    const row =
      highlightClip && event.target instanceof Element && !event.target.matches(':focus-visible')
        ? null
        : rowFrom(event.target)
    focusRowRef.current = row
    if (!pointerInsideRef.current) moveTo(activeRowRef.current ?? row)
  }

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    focusRowRef.current = rowFrom(event.relatedTarget)
    if (!pointerInsideRef.current) moveTo(activeRowRef.current ?? focusRowRef.current)
  }

  const highlight = (
    <motion.span
      aria-hidden
      data-hover-highlight-indicator
      className={cn(
        'pointer-events-none absolute top-0 left-0 rounded-md bg-glass-prompt-foreground/8 solid:bg-accent',
        !highlightClip && '-z-10',
        highlightClassName
      )}
      style={{ x, y, width, height, opacity }}
    />
  )

  return (
    <div
      ref={areaRef}
      // Isolate creates a stacking context so the negative-z highlight always paints behind rows,
      // even static-positioned rows with opaque solid highlight fills.
      className={cn('relative isolate', className)}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onFocusCapture={handleFocus}
      onBlurCapture={handleBlur}
      {...props}
    >
      {highlightClip ? (
        <div ref={clipRef} aria-hidden data-hover-highlight-clip className="pointer-events-none absolute inset-0 -z-10">
          {highlight}
        </div>
      ) : highlight}
      {children}
    </div>
  )
}
