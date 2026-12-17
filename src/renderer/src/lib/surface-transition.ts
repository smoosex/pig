/**
 * Instant Glass <-> Solid surface switching with zero transition animations and a paint barrier
 * so macOS/Windows native vibrancy is removed only after the opaque Solid document has painted.
 */
import type { SurfaceStyle } from '../../../shared/api'

export function applySurfaceStyle(root: HTMLElement, style: SurfaceStyle, _animate = true): void {
  if (root.dataset.surfaceStyle === style) return
  // Suppress all descendant CSS transitions during the single-frame style commit so flipping
  // `data-surface-style` never spawns hundreds of concurrent background/shadow transitions.
  root.dataset.surfaceSwitching = ''
  root.dataset.surfaceStyle = style
  void root.offsetHeight
  delete root.dataset.surfaceSwitching
}

function backgroundTransitions(surface: HTMLElement): CSSTransition[] {
  return surface.getAnimations().filter((animation): animation is CSSTransition =>
    'transitionProperty' in animation &&
    animation.transitionProperty === 'background-color' &&
    animation.playState !== 'finished' && animation.playState !== 'idle'
  )
}

export function waitForSurfacePaint(signal: AbortSignal): Promise<void> | undefined {
  const surface = document.querySelector<HTMLElement>('[data-app-surface]')
  if (!surface || signal.aborted) return
  return waitForPaint(surface, signal)
}

async function waitForPaint(surface: HTMLElement, signal: AbortSignal): Promise<void> {
  let frame = 0
  let interrupt!: () => void
  const interrupted = new Promise<void>((resolve) => { interrupt = resolve })
  const stop = () => {
    if (frame) cancelAnimationFrame(frame)
    interrupt()
  }
  const hidden = () => {
    if (document.visibilityState === 'hidden') {
      for (const animation of backgroundTransitions(surface)) animation.finish()
      stop()
    }
  }
  signal.addEventListener('abort', stop, { once: true })
  document.addEventListener('visibilitychange', hidden)
  try {
    hidden()
    while (!signal.aborted && document.visibilityState !== 'hidden') {
      const pending: Promise<unknown>[] = backgroundTransitions(surface).map((animation) => animation.finished)
      if (!pending.length) break
      await Promise.race([Promise.allSettled(pending), interrupted])
    }
    if (signal.aborted || document.visibilityState === 'hidden') return
    // Two RAF frames guarantee the newly opaque document has committed to the compositor before vibrancy is removed.
    await Promise.race([
      new Promise<void>((resolve) => {
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => { frame = 0; resolve() })
        })
      }),
      interrupted
    ])
  } finally {
    if (frame) cancelAnimationFrame(frame)
    signal.removeEventListener('abort', stop)
    document.removeEventListener('visibilitychange', hidden)
  }
}
