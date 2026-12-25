/**
 * Closes anchored floating overlays (Popover, DropdownMenu, Select, Tooltip) whenever their host
 * surface is hidden without unmounting (such as an approval card hiding the composer, or switching
 * tabs/settings/sidebars), preventing portaled layers from snapping to (0, 0) or stealing focus.
 */
import * as React from 'react'

const AnchoredOverlayContext = React.createContext(true)

export function AnchoredOverlayBoundary({
  visible,
  children
}: {
  visible: boolean
  children: React.ReactNode
}) {
  const parent = React.useContext(AnchoredOverlayContext)
  return (
    <AnchoredOverlayContext.Provider value={parent && visible}>
      {children}
    </AnchoredOverlayContext.Provider>
  )
}

export function useAnchoredOverlayVisible(): boolean {
  return React.useContext(AnchoredOverlayContext)
}

export function useAnchoredOverlayVisibleRef(): React.RefObject<boolean> {
  const visible = useAnchoredOverlayVisible()
  const ref = React.useRef(visible)
  ref.current = visible
  return ref
}

export function useAnchoredOverlayOpen(
  open: boolean | undefined,
  defaultOpen: boolean | undefined,
  onOpenChange: ((open: boolean) => void) | undefined
) {
  const visible = useAnchoredOverlayVisible()
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen ?? false)
  const [prevVisible, setPrevVisible] = React.useState(visible)
  const controlled = open !== undefined

  if (prevVisible !== visible) {
    setPrevVisible(visible)
    if (!visible && !controlled && uncontrolledOpen) {
      setUncontrolledOpen(false)
    }
  }

  const rawOpen = controlled ? open : uncontrolledOpen

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      const effective = visible ? next : false
      if (!controlled) setUncontrolledOpen(effective)
      onOpenChange?.(effective)
    },
    [controlled, onOpenChange, visible]
  )

  React.useLayoutEffect(() => {
    if (!visible && rawOpen) {
      if (!controlled) setUncontrolledOpen(false)
      onOpenChange?.(false)
    }
  }, [controlled, onOpenChange, rawOpen, visible])

  return {
    visible,
    open: visible && rawOpen,
    onOpenChange: handleOpenChange
  }
}
