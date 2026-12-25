import * as React from "react"
import { Popover as PopoverPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { focusDialogContent } from "@/components/ui/dialog"
import { useAnchoredOverlayOpen, useAnchoredOverlayVisibleRef } from "@/components/ui/anchored-overlay"
import { suppressTooltipOnRestoredFocus } from "@/components/ui/tooltip"

function Popover({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  const anchored = useAnchoredOverlayOpen(open, defaultOpen, onOpenChange)
  return (
    <PopoverPrimitive.Root
      data-slot="popover"
      {...props}
      open={anchored.open}
      onOpenChange={anchored.onOpenChange}
    />
  )
}

function PopoverTrigger({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

/**
 * Glass popovers rely on a dense neutral fill, edge light and shadow rather than a backdrop blur: in the
 * transparent vibrancy window Chromium layers the blur over unblurred, non-opaque content instead of replacing it.
 */
function PopoverContent({
  className,
  align = "center",
  sideOffset = 4,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  const anchorVisibleRef = useAnchoredOverlayVisibleRef()
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          "z-50 flex w-72 origin-(--radix-popover-content-transform-origin) flex-col gap-2.5 rounded-lg bg-glass-popover-background bg-[image:var(--glass-popover-sheen)] p-2.5 text-sm text-glass-prompt-foreground shadow-glass-popover ring-1 ring-glass-card-border outline-hidden solid:bg-popover solid:bg-none solid:text-popover-foreground solid:shadow-md solid:ring-foreground/10",
          className
        )}
        {...props}
        onOpenAutoFocus={(event) => {
          onOpenAutoFocus?.(event)
          if (!event.defaultPrevented) focusDialogContent(event)
        }}
        onCloseAutoFocus={(event) => {
          suppressTooltipOnRestoredFocus()
          if (!anchorVisibleRef.current) event.preventDefault()
          onCloseAutoFocus?.(event)
        }}
      />
    </PopoverPrimitive.Portal>
  )
}

function PopoverAnchor({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-0.5 text-sm", className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <div
      data-slot="popover-title"
      className={cn("font-medium", className)}
      {...props}
    />
  )
}

function PopoverDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
}
