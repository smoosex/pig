/** Lets navigation respond to a mouse press while preserving keyboard and touch activation. */
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'

const pressedTargets = new WeakSet<EventTarget>()

export function isPrimaryMousePress(
  event: Pick<PointerEvent, 'button' | 'isPrimary' | 'pointerType' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>
): boolean {
  return (
    event.button === 0 &&
    event.isPrimary &&
    event.pointerType === 'mouse' &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey
  )
}

export interface InstantPressOptions<E extends HTMLElement> {
  /** Guard returning false when `pointerdown` should not fire (e.g. inline edit or nested close button). */
  shouldTrigger?: (event: ReactPointerEvent<E>) => boolean
  onPointerDown?: (event: ReactPointerEvent<E>) => void
  onClick?: (event: ReactMouseEvent<E>) => void
}

export function instantPress<E extends HTMLElement>(
  action: (event: ReactPointerEvent<E> | ReactMouseEvent<E>) => void,
  options?: InstantPressOptions<E>
): {
  onPointerDown: (event: ReactPointerEvent<E>) => void
  onClick: (event: ReactMouseEvent<E>) => void
} {
  return {
    onPointerDown: (event) => {
      // A drag or cancelled press may finish without a click.
      pressedTargets.delete(event.currentTarget)
      options?.onPointerDown?.(event)
      if (event.defaultPrevented || !isPrimaryMousePress(event)) return
      if (options?.shouldTrigger && !options.shouldTrigger(event)) return
      pressedTargets.add(event.currentTarget)
      action(event)
    },
    onClick: (event) => {
      options?.onClick?.(event)
      const alreadyPressed = event.detail > 0 && pressedTargets.delete(event.currentTarget)
      if (!event.defaultPrevented && !alreadyPressed) action(event)
    }
  }
}
