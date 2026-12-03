/**
 * Collapsible primitive matching Radix's ARIA, `data-slot`, `data-state`, and CSS-variable
 * animation contract without running `usePresence` / `getComputedStyle` / `getBoundingClientRect`
 * on idle mounts or React `<Activity>` reactivations.
 */
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type Ref
} from 'react'
import { Slot } from 'radix-ui'

import { cn } from '@/lib/utils'

interface CollapsibleContextValue {
  open: boolean
  disabled: boolean
  contentId: string
  onOpenToggle: () => void
}

const CollapsibleContext = createContext<CollapsibleContextValue | null>(null)

function useCollapsibleContext(component: string): CollapsibleContextValue {
  const ctx = useContext(CollapsibleContext)
  if (!ctx) throw new Error(`${component} must be used within Collapsible`)
  return ctx
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value)
  else if (ref && typeof ref === 'object') (ref as { current: T | null }).current = value
}

type CollapsibleProps = ComponentProps<'div'> & {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  disabled?: boolean
  asChild?: boolean
}

function Collapsible({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  disabled = false,
  asChild = false,
  ...props
}: CollapsibleProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const open = openProp !== undefined ? openProp : uncontrolledOpen
  const contentId = useId()
  const openRef = useRef(open)
  openRef.current = open
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

  const onOpenToggle = useCallback(() => {
    if (disabled) return
    const next = !openRef.current
    if (openProp === undefined) setUncontrolledOpen(next)
    onOpenChangeRef.current?.(next)
  }, [disabled, openProp])

  const Comp = asChild ? Slot.Root : 'div'
  return (
    <CollapsibleContext.Provider value={{ open, disabled, contentId, onOpenToggle }}>
      <Comp
        data-slot="collapsible"
        data-state={open ? 'open' : 'closed'}
        data-disabled={disabled ? '' : undefined}
        {...props}
      />
    </CollapsibleContext.Provider>
  )
}

type CollapsibleTriggerProps = ComponentProps<'button'> & {
  asChild?: boolean
}

function CollapsibleTrigger({
  asChild = false,
  onClick,
  disabled: disabledProp,
  ...props
}: CollapsibleTriggerProps) {
  const { open, disabled, contentId, onOpenToggle } = useCollapsibleContext('CollapsibleTrigger')
  const Comp = asChild ? Slot.Root : 'button'
  const effectiveDisabled = disabled ? true : disabledProp

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    onClick?.(event)
    if (!event.defaultPrevented) onOpenToggle()
  }

  return (
    <Comp
      {...(!asChild ? { type: 'button' as const } : undefined)}
      data-slot="collapsible-trigger"
      aria-controls={open ? contentId : undefined}
      aria-expanded={open}
      data-state={open ? 'open' : 'closed'}
      data-disabled={effectiveDisabled ? '' : undefined}
      disabled={effectiveDisabled}
      {...props}
      onClick={handleClick}
    />
  )
}

type CollapsibleContentProps = ComponentProps<'div'> & {
  forceMount?: true
}

function CollapsibleContent({
  forceMount,
  className,
  children,
  ref: forwardedRef,
  ...props
}: CollapsibleContentProps) {
  const { open, disabled, contentId } = useCollapsibleContext('CollapsibleContent')
  const [transition, setTransition] = useState<{ open: boolean; phase: 'idle' | 'opening' | 'closing'; seq: number }>({
    open,
    phase: 'idle',
    seq: 0
  })
  if (open !== transition.open) {
    setTransition({ open, phase: open ? 'opening' : 'closing', seq: transition.seq + 1 })
  }

  const { phase, seq } = transition
  const isPresent = Boolean(forceMount) || open || phase === 'closing'
  const nodeRef = useRef<HTMLDivElement | null>(null)
  const handledSeq = useRef(0)

  const setRef = useCallback(
    (node: HTMLDivElement | null) => {
      nodeRef.current = node
      assignRef(forwardedRef, node)
    },
    [forwardedRef]
  )

  useLayoutEffect(() => {
    if (phase === 'idle') return
    const node = nodeRef.current
    if (!node) {
      setTransition((current) => (current.seq === seq ? { ...current, phase: 'idle' } : current))
      return
    }
    // Activity reactivation replays effects without a state transition: settle immediately instead of re-measuring.
    if (handledSeq.current === seq) {
      setTransition((current) => (current.seq === seq ? { ...current, phase: 'idle' } : current))
      return
    }
    handledSeq.current = seq

    const prevTransitionDuration = node.style.transitionDuration
    const prevAnimationName = node.style.animationName
    node.style.transitionDuration = '0s'
    node.style.animationName = 'none'
    const rect = node.getBoundingClientRect()
    node.style.setProperty('--radix-collapsible-content-height', `${rect.height}px`)
    node.style.setProperty('--radix-collapsible-content-width', `${rect.width}px`)
    node.style.transitionDuration = prevTransitionDuration
    node.style.animationName = prevAnimationName

    const styles = getComputedStyle(node)
    const animationName = styles.animationName || 'none'
    if (animationName === 'none' || styles.display === 'none') {
      setTransition((current) => (current.seq === seq ? { ...current, phase: 'idle' } : current))
      return
    }

    const settle = (event: AnimationEvent) => {
      if (event.target !== node) return
      setTransition((current) => (current.seq === seq ? { ...current, phase: 'idle' } : current))
    }
    node.addEventListener('animationend', settle)
    node.addEventListener('animationcancel', settle)
    return () => {
      node.removeEventListener('animationend', settle)
      node.removeEventListener('animationcancel', settle)
    }
  }, [phase, seq])

  return (
    <div
      ref={setRef}
      data-slot="collapsible-content"
      data-state={open ? 'open' : 'closed'}
      data-disabled={disabled ? '' : undefined}
      id={contentId}
      hidden={!isPresent}
      className={cn(
        'overflow-hidden',
        phase === 'opening' && 'data-[state=open]:animate-collapsible-down',
        phase === 'closing' && 'data-[state=closed]:animate-collapsible-up',
        className
      )}
      {...props}
    >
      {isPresent ? children : null}
    </div>
  )
}

export { Collapsible, CollapsibleTrigger, CollapsibleContent }
