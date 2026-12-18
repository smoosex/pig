"use client"

import * as React from "react"
import { Tooltip as TooltipPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

interface TooltipWindowState {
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
      suppressRestoredFocus,
      subscribeBlur: (listener) => {
        blurListenersRef.current.add(listener)
        return () => {
          blurListenersRef.current.delete(listener)
        }
      }
    }),
    []
  )

  return (
    <TooltipWindowContext.Provider value={windowState}>
      <TooltipPrimitive.Provider
        data-slot="tooltip-provider"
        delayDuration={delayDuration}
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
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen ?? false)
  const open = openProp ?? uncontrolledOpen
  const changeOpen = React.useCallback((next: boolean) => {
    if (openProp === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }, [onOpenChange, openProp])

  React.useEffect(() => {
    if (!open || !windowState) return
    return windowState.subscribeBlur(() => changeOpen(false))
  }, [changeOpen, open, windowState])

  return <TooltipPrimitive.Root data-slot="tooltip" {...props} open={open} onOpenChange={changeOpen} />
}

function TooltipTrigger({
  onFocus,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  const windowState = React.useContext(TooltipWindowContext)
  return (
    <TooltipPrimitive.Trigger
      data-slot="tooltip-trigger"
      {...props}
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
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  isOverlayFocusRestoreSuppressed,
  suppressTooltipOnRestoredFocus
}
