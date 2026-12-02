/**
 * Shared radial reveal helpers for Pig's surface style switch and Bot page transition.
 *
 * Workspace <-> Bot uses a live two-layer CSS/WAAPI radial wipe on the already-mounted
 * `[data-workspace-shell]` and `[data-bot-page]` siblings instead of `document.startViewTransition`:
 * - Eliminates Chromium Viz/Skia SharedImage mailbox crashes under rapid mid-flight toggles.
 * - Supports seamless mid-flight reversal directly from the exact current interpolated radius.
 */
import { useSyncExternalStore } from 'react'

const BOT_EXPAND_MS = 380
const BOT_COLLAPSE_MS = 300
const MIN_REVERSAL_MS = 100
const EXPAND_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'
const COLLAPSE_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)'

export interface RadialOrigin {
  x: number
  y: number
}

export interface BotRevealState {
  active: boolean
  direction: 'expand' | 'collapse'
  origin: RadialOrigin
  revision: number
}

interface RunningBotReveal {
  token: number
  botAnim: Animation
  wsAnim: Animation
  from: number
  to: number
  startTime: number
  duration: number
}

const DEFAULT_ORIGIN: RadialOrigin = { x: 112, y: 20 }

let revealState: BotRevealState = {
  active: false,
  direction: 'collapse',
  origin: DEFAULT_ORIGIN,
  revision: 0
}
let runningReveal: RunningBotReveal | null = null
let runToken = 0
let visibilityCleanup: (() => void) | null = null
const listeners = new Set<() => void>()

function emitRevealState(next: BotRevealState): void {
  revealState = next
  for (const listener of listeners) listener()
}

function subscribeBotReveal(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getBotRevealState(): BotRevealState {
  return revealState
}

export function useBotRevealState(): BotRevealState {
  return useSyncExternalStore(subscribeBotReveal, getBotRevealState, getBotRevealState)
}

export function hasRunningBotRadialReveal(): boolean {
  return runningReveal !== null
}

/**
 * The renderer crashes (a Chromium CHECK, SIGTRAP) when a view transition snapshots a selection that
 * covers a non-editable island inside an editor, such as a chip the composer selected on click. The
 * editor keeps its own selection state and restores it on focus, so only the DOM range is dropped.
 */
export function dropNonEditableSelection(): void {
  const selection = getSelection()
  if (!selection?.rangeCount) return
  const range = selection.getRangeAt(0)
  const islands = document.querySelectorAll('[contenteditable="true"] [contenteditable="false"]')
  if ([...islands].some((island) => range.intersectsNode(island))) selection.removeAllRanges()
}

export function elementCenterOrigin(element: Element | null | undefined): RadialOrigin {
  if (!element) return DEFAULT_ORIGIN
  const rect = element.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return DEFAULT_ORIGIN
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

function cornerRadius(origin: RadialOrigin): number {
  return (
    Math.ceil(
      Math.hypot(
        Math.max(origin.x, window.innerWidth - origin.x),
        Math.max(origin.y, window.innerHeight - origin.y)
      )
    ) + 2
  )
}

function sampleCurrentRadius(running: RunningBotReveal): number {
  const progress = running.botAnim.effect?.getComputedTiming?.().progress
  if (typeof progress === 'number' && Number.isFinite(progress)) {
    return running.from + (running.to - running.from) * progress
  }
  const elapsed = Math.max(0, performance.now() - running.startTime)
  const ratio = running.duration > 0 ? Math.min(1, elapsed / running.duration) : 1
  return running.from + (running.to - running.from) * ratio
}

function clearRunningAnimations(): void {
  if (visibilityCleanup) {
    visibilityCleanup()
    visibilityCleanup = null
  }
  if (!runningReveal) return
  const { botAnim, wsAnim } = runningReveal
  runningReveal = null
  botAnim.onfinish = null
  botAnim.oncancel = null
  wsAnim.onfinish = null
  wsAnim.oncancel = null
  botAnim.cancel?.()
  wsAnim.cancel?.()
}

function canAnimateRadialReveal(): boolean {
  const reduced =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  return (
    !reduced &&
    typeof document !== 'undefined' &&
    document.visibilityState === 'visible' &&
    typeof HTMLElement !== 'undefined' &&
    typeof HTMLElement.prototype.animate === 'function'
  )
}

/** Immediately terminates any active Bot reveal and restores the idle DOM state. */
export function cancelBotRadialReveal(): void {
  runToken += 1
  clearRunningAnimations()
  if (typeof document !== 'undefined') {
    delete document.documentElement.dataset.botReveal
  }
  if (revealState.active) {
    emitRevealState({ ...revealState, active: false })
  }
}

/**
 * Request a Workspace <-> Bot radial reveal. State transitions still apply immediately in Zustand;
 * `App`'s layout effect calls `syncBotRadialReveal` right after commit so mid-flight clicks reverse
 * smoothly from the exact current radius without `startViewTransition`.
 */
export function requestBotRadialReveal(direction: 'expand' | 'collapse', origin: RadialOrigin): void {
  if (!canAnimateRadialReveal()) {
    cancelBotRadialReveal()
    return
  }
  emitRevealState({
    active: true,
    direction,
    origin,
    revision: revealState.revision + 1
  })
}

/**
 * Starts or reverses the phase-locked WAAPI `--bot-reveal-radius` animations on `[data-bot-page]`
 * and `[data-workspace-shell]` inside `useLayoutEffect` right before browser paint.
 */
export function syncBotRadialReveal(
  workspaceEl: HTMLElement | null,
  botEl: HTMLElement | null,
  state: BotRevealState
): void {
  if (!state.active || !workspaceEl || !botEl || !canAnimateRadialReveal()) {
    cancelBotRadialReveal()
    return
  }

  const root = document.documentElement
  const maxRadius = cornerRadius(state.origin)
  const reversing = runningReveal !== null
  const currentRadius = runningReveal
    ? Math.min(maxRadius, Math.max(0, sampleCurrentRadius(runningReveal)))
    : state.direction === 'expand'
      ? 0
      : maxRadius
  const targetRadius = state.direction === 'expand' ? maxRadius : 0

  clearRunningAnimations()

  if (Math.abs(targetRadius - currentRadius) < 1) {
    delete root.dataset.botReveal
    emitRevealState({ ...revealState, active: false })
    return
  }

  root.style.setProperty('--bot-reveal-x', `${state.origin.x}px`)
  root.style.setProperty('--bot-reveal-y', `${state.origin.y}px`)
  root.dataset.botReveal = state.direction

  const baseDuration = state.direction === 'expand' ? BOT_EXPAND_MS : BOT_COLLAPSE_MS
  const fraction = maxRadius > 0 ? Math.abs(targetRadius - currentRadius) / maxRadius : 1
  const duration = reversing
    ? Math.max(MIN_REVERSAL_MS, Math.round(baseDuration * (0.35 + 0.65 * fraction)))
    : baseDuration
  const easing = reversing || state.direction === 'expand' ? EXPAND_EASING : COLLAPSE_EASING
  const keyframes: PropertyIndexedKeyframes = {
    '--bot-reveal-radius': [`${currentRadius}px`, `${targetRadius}px`]
  }
  const options: KeyframeAnimationOptions = {
    duration,
    easing,
    fill: 'forwards'
  }

  const botAnim = botEl.animate(keyframes, options)
  const wsAnim = workspaceEl.animate(keyframes, options)
  if (botAnim.startTime != null && wsAnim.startTime !== botAnim.startTime) {
    try {
      wsAnim.startTime = botAnim.startTime
    } catch {
      // Stubbed Animation objects in tests may not allow assigning startTime.
    }
  }

  const token = ++runToken
  runningReveal = {
    token,
    botAnim,
    wsAnim,
    from: currentRadius,
    to: targetRadius,
    startTime: performance.now(),
    duration
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden' && runningReveal?.token === token) {
      cancelBotRadialReveal()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  visibilityCleanup = () => document.removeEventListener('visibilitychange', onVisibilityChange)

  const settle = () => {
    if (runningReveal?.token !== token) return
    clearRunningAnimations()
    delete root.dataset.botReveal
    emitRevealState({ ...revealState, active: false })
  }
  botAnim.onfinish = settle
}
