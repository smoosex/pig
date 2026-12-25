"use client"

import * as React from "react"
import { Tooltip as TooltipPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { useAnchoredOverlayVisible } from "@/components/ui/anchored-overlay"

const PendingTooltipContext = React.createContext<React.RefObject<(() => void) | null> | null>(null)

interface TooltipWindowState {
  disableHoverableContent: boolean
  suppressRestoredFocus: React.RefObject<boolean>
  subscribeBlur: (listener: () => void) => () => void
}

const TooltipWindowContext = React.createContext<TooltipWindowState | null>(null)

let overlayFocusRestoreEpoch = 0
let suppressedOverlayFocusEpoch = 0

/**
 * Suppresses focus-triggered tooltips during an overlay's synchronous close-focus restoration
 * (`onCloseAutoFocus`), resetting on the next microtask so subsequent keyboard navigation works normally.
 */
function suppressTooltipOnRestoredFocus() {
  const epoch = ++overlayFocusRestoreEpoch
  suppressedOverlayFocusEpoch = epoch
  queueMicrotask(() => {
    if (suppressedOverlayFocusEpoch === epoch) {
      suppressedOverlayFocusEpoch = 0
    }
  })
}

function isOverlayFocusRestoreSuppressed(): boolean {
  return suppressedOverlayFocusEpoch !== 0
}

function TooltipProvider({
  delayDuration = 0,
  disableHoverableContent = false,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  const suppressRestoredFocus = React.useRef(false)
  const blurListenersRef = React.useRef(new Set<() => void>())

  React.useEffect(() => {
    const handleBlur = () => {
      suppressRestoredFocus.current = true
      for (const listener of blurListenersRef.current) listener()
    }
    const releaseSuppression = () => {
      suppressRestoredFocus.current = false
    }
    window.addEventListener("blur", handleBlur)
    window.addEventListener("keydown", releaseSuppression, true)
    window.addEventListener("pointerdown", releaseSuppression, true)
    return () => {
      window.removeEventListener("blur", handleBlur)
      window.removeEventListener("keydown", releaseSuppression, true)
      window.removeEventListener("pointerdown", releaseSuppression, true)
    }
  }, [])

  const windowState = React.useMemo<TooltipWindowState>(
    () => ({
      disableHoverableContent,
      suppressRestoredFocus,
      subscribeBlur: (listener) => {
        blurListenersRef.current.add(listener)
        return () => {
          blurListenersRef.current.delete(listener)
        }
      }
    }),
    [disableHoverableContent]
  )

  return (
    <TooltipWindowContext.Provider value={windowState}>
      <TooltipPrimitive.Provider
        data-slot="tooltip-provider"
        delayDuration={delayDuration}
        disableHoverableContent={disableHoverableContent}
        {...props}
      >
        {children}
      </TooltipPrimitive.Provider>
    </TooltipWindowContext.Provider>
  )
}

function Tooltip({
  open: openProp,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const windowState = React.useContext(TooltipWindowContext)
  const anchorVisible = useAnchoredOverlayVisible()
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen ?? false)
  const [prevAnchorVisible, setPrevAnchorVisible] = React.useState(anchorVisible)
  if (prevAnchorVisible !== anchorVisible) {
    setPrevAnchorVisible(anchorVisible)
    if (!anchorVisible && openProp === undefined && uncontrolledOpen) {
      setUncontrolledOpen(false)
    }
  }
  const rawOpen = openProp ?? uncontrolledOpen
  const open = anchorVisible && rawOpen
  const cancelPending = React.useRef<(() => void) | null>(null)
  const closeOnLeave = props.disableHoverableContent ?? windowState?.disableHoverableContent
  const changeOpen = React.useCallback(function changeOpen(next: boolean) {
    const effective = anchorVisible ? next : false
    // Radix compares against the committed open prop, so a leave in the same batch can lose its close.
    cancelPending.current = effective && closeOnLeave ? () => changeOpen(false) : null
    if (openProp === undefined) setUncontrolledOpen(effective)
    onOpenChange?.(effective)
  }, [anchorVisible, closeOnLeave, onOpenChange, openProp])

  React.useLayoutEffect(() => {
    if (!anchorVisible && rawOpen) {
      cancelPending.current = null
      if (openProp === undefined) setUncontrolledOpen(false)
      onOpenChange?.(false)
      return
    }
    if (open) cancelPending.current = null
  }, [anchorVisible, onOpenChange, open, openProp, rawOpen])

  React.useEffect(() => {
    if (!open || !windowState) return
    return windowState.subscribeBlur(() => changeOpen(false))
  }, [changeOpen, open, windowState])

  return (
    <PendingTooltipContext.Provider value={cancelPending}>
      <TooltipPrimitive.Root data-slot="tooltip" {...props} open={open} onOpenChange={changeOpen} />
    </PendingTooltipContext.Provider>
  )
}

function TooltipTrigger({
  onPointerLeave,
  onFocus,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  const windowState = React.useContext(TooltipWindowContext)
  const cancelPending = React.useContext(PendingTooltipContext)
  return (
    <TooltipPrimitive.Trigger
      data-slot="tooltip-trigger"
      {...props}
      onPointerLeave={(event) => {
        onPointerLeave?.(event)
        if (!event.defaultPrevented) cancelPending?.current?.()
      }}
      onFocus={(event) => {
        onFocus?.(event)
        if (
          !event.defaultPrevented &&
          (windowState?.suppressRestoredFocus.current || isOverlayFocusRestoreSuppressed())
        ) {
          event.preventDefault()
        }
      }}
    />
  )
}

/** Pixel-aligned stage buttons replace one another under a stationary pointer. */
function StageTooltip({ active, children, content }: {
  active: boolean
  children: React.ReactElement
  content: React.ReactElement
}) {
  const trigger = React.useRef<HTMLButtonElement>(null)
  const [open, setOpen] = React.useState(false)
  const windowState = React.useContext(TooltipWindowContext)

  // Activity reconnects effects but preserves state. Recheck the actual hit on reveal,
  // even if the hidden button never received pointerleave or the new one gets no move.
  React.useLayoutEffect(() => {
    setOpen(active && !windowState?.suppressRestoredFocus.current && !!trigger.current?.matches(":hover"))
  }, [active, windowState])

  return (
    <Tooltip open={active && open} onOpenChange={setOpen}>
      <TooltipTrigger
        ref={trigger}
        asChild
        onPointerOver={(event) => {
          if (!active || event.pointerType !== "mouse") return
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
          setOpen(true)
        }}
        onPointerLeave={() => setOpen(false)}
      >
        {children}
      </TooltipTrigger>
      {/* Hidden Activity suspends Radix Presence effects, so remove its portal explicitly. */}
      {active && open && content}
    </Tooltip>
  )
}

function TooltipContent({
  className,
  sideOffset = 6,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-50 inline-flex w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin) items-center gap-1.5 rounded-md bg-glass-popover-background bg-[image:var(--glass-popover-sheen)] px-3 py-1.5 text-xs text-glass-prompt-foreground shadow-glass-popover ring-1 ring-glass-card-border has-data-[slot=kbd]:pr-1.5 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm solid:bg-foreground solid:bg-none solid:text-background solid:shadow-none solid:ring-0",
          className
        )}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export {
  StageTooltip,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  isOverlayFocusRestoreSuppressed,
  suppressTooltipOnRestoredFocus
}
