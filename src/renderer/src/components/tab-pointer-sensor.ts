/**
 * Pointer sensor for the tab strip.
 *
 * `@dnd-kit/core`'s built-in `PointerSensor` defers removing all document listeners for 50ms on
 * drop, including its `selectionchange` handler (`document.getSelection()?.removeAllRanges()`).
 * Dropping a tab into the ProseMirror composer inserts the chip and focuses the editor inside
 * `onDragEnd`, and the subsequent browser `selectionchange` event gets wiped by that stale
 * listener — leaving the editor focused with an empty Selection (no caret and no keyboard input).
 *
 * This sensor removes `selectionchange` and `keydown` synchronously before `onEnd` / `onCancel`,
 * keeping only the one-shot capture `click` suppressor across the `pointerup` tick.
 */
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { SensorInstance, SensorProps } from '@dnd-kit/core'

export interface TabPointerSensorOptions {
  activationDistance?: number
}

function preventDefault(event: Event): void {
  event.preventDefault()
}

export class TabPointerSensor implements SensorInstance {
  public autoScrollEnabled = true

  private readonly doc: Document
  private readonly win: Window
  private readonly initial: { x: number; y: number }
  private readonly distance: number
  private activated = false
  private ended = false
  private clickCleanupTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly props: SensorProps<TabPointerSensorOptions>) {
    const pointer = props.event as PointerEvent
    const target = pointer.target
    this.doc = (target instanceof Node ? target.ownerDocument : null) ?? document
    this.win = this.doc.defaultView ?? window
    this.initial = { x: pointer.clientX, y: pointer.clientY }
    this.distance = Math.max(0, props.options.activationDistance ?? 0)

    this.doc.addEventListener('pointermove', this.handleMove, { passive: false })
    this.doc.addEventListener('pointerup', this.handleEnd)
    this.doc.addEventListener('pointercancel', this.handleCancel)
    this.doc.addEventListener('keydown', this.handleKeyDown)
    this.win.addEventListener('resize', this.handleCancel)
    this.win.addEventListener('dragstart', preventDefault)
    this.win.addEventListener('visibilitychange', this.handleCancel)
    this.win.addEventListener('contextmenu', preventDefault)

    if (this.distance > 0) {
      this.props.onPending(this.props.active, { distance: this.distance }, this.initial)
    } else {
      this.activate()
    }
  }

  static activators = [
    {
      eventName: 'onPointerDown' as const,
      handler: ({ nativeEvent: event }: ReactPointerEvent) =>
        event.isPrimary && event.button === 0
    }
  ]

  private readonly clearSelection = (): void => {
    this.doc.getSelection()?.removeAllRanges()
  }

  private readonly swallowClick = (event: Event): void => {
    event.stopPropagation()
    this.removeClickSuppressor()
  }

  private removeClickSuppressor(): void {
    if (this.clickCleanupTimer !== null) {
      clearTimeout(this.clickCleanupTimer)
      this.clickCleanupTimer = null
    }
    this.doc.removeEventListener('click', this.swallowClick, { capture: true })
  }

  private activate(): void {
    if (this.activated || this.ended) return
    this.activated = true
    this.doc.addEventListener('click', this.swallowClick, { capture: true })
    this.clearSelection()
    this.doc.addEventListener('selectionchange', this.clearSelection)
    this.props.onStart(this.initial)
  }

  private detach(): void {
    this.doc.removeEventListener('pointermove', this.handleMove)
    this.doc.removeEventListener('pointerup', this.handleEnd)
    this.doc.removeEventListener('pointercancel', this.handleCancel)
    this.doc.removeEventListener('keydown', this.handleKeyDown)
    this.doc.removeEventListener('selectionchange', this.clearSelection)
    this.win.removeEventListener('resize', this.handleCancel)
    this.win.removeEventListener('dragstart', preventDefault)
    this.win.removeEventListener('visibilitychange', this.handleCancel)
    this.win.removeEventListener('contextmenu', preventDefault)

    if (this.activated) {
      this.clickCleanupTimer = setTimeout(() => {
        this.removeClickSuppressor()
      }, 0)
    }
  }

  private readonly handleMove = (event: PointerEvent): void => {
    if (this.ended) return
    const coords = { x: event.clientX, y: event.clientY }
    if (!this.activated) {
      const dx = coords.x - this.initial.x
      const dy = coords.y - this.initial.y
      if (Math.hypot(dx, dy) >= this.distance) {
        this.activate()
        return
      } else {
        this.props.onPending(this.props.active, { distance: this.distance }, this.initial, { x: dx, y: dy })
        return
      }
    }
    if (event.cancelable) event.preventDefault()
    this.props.onMove(coords)
  }

  private readonly handleEnd = (): void => {
    if (this.ended) return
    this.ended = true
    this.detach()
    if (!this.activated) this.props.onAbort(this.props.active)
    this.props.onEnd()
  }

  private readonly handleCancel = (): void => {
    if (this.ended) return
    this.ended = true
    this.detach()
    if (!this.activated) this.props.onAbort(this.props.active)
    this.props.onCancel()
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.code === 'Escape') this.handleCancel()
  }
}
