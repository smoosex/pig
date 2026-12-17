/**
 * Instant Collapsible primitive matching Radix's ARIA, `data-slot`, and `data-state` contract
 * without forced synchronous layout reads or per-frame height reflow animations.
 */
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent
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
  ref,
  ...props
}: CollapsibleContentProps) {
  const { open, disabled, contentId } = useCollapsibleContext('CollapsibleContent')
  const isPresent = Boolean(forceMount) || open

  return (
    <div
      ref={ref}
      data-slot="collapsible-content"
      data-state={open ? 'open' : 'closed'}
      data-disabled={disabled ? '' : undefined}
      id={contentId}
      hidden={!isPresent}
      className={cn('overflow-hidden', className)}
      {...props}
    >
      {isPresent ? children : null}
    </div>
  )
}

export { Collapsible, CollapsibleTrigger, CollapsibleContent }
