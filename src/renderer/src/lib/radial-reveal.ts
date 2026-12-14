/**
 * Shared live two-layer CSS/WAAPI radial wipe for all top-level stage switches
 * (Workspace <-> Kanban <-> Bot).
 *
 * Uses complementary `clip-path: circle(...)` (inner, z-index 2) and `mask-image: radial-gradient(...)`
 * (outer, z-index 1) on already-mounted siblings instead of `document.startViewTransition`:
 * - Prevents translucent glass double-exposure and Chromium Viz/Skia SharedImage mailbox crashes.
 * - Supports seamless mid-flight reversal from the exact interpolated radius on rapid toggles.
 */
import { useSyncExternalStore } from 'react'

export type AppStage = 'workspace' | 'kanban' | 'bot'

const STAGE_EXPAND_MS = 380
const STAGE_COLLAPSE_MS = 300
const MIN_REVERSAL_MS = 100
const EXPAND_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'
const COLLAPSE_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)'

export interface RadialOrigin {
  x: number
  y: number
}

export interface StageRevealState {
  active: boolean
  from: AppStage
  to: AppStage
  inner: AppStage
  outer: AppStage
  direction: 'expand' | 'collapse'
  origin: RadialOrigin
  revision: number
}

interface RunningStageReveal {
  token: number
  innerStage: AppStage
  outerStage: AppStage
  innerEl: HTMLElement
  outerEl: HTMLElement
  innerAnim: Animation
  outerAnim: Animation
  from: number
  to: number
  startTime: number
  duration: number
}

const DEFAULT_ORIGIN: RadialOrigin = { x: 112, y: 20 }

let revealState: StageRevealState = {
  active: false,
  from: 'workspace',
  to: 'workspace',
  inner: 'bot',
  outer: 'workspace',
  direction: 'collapse',
  origin: DEFAULT_ORIGIN,
  revision: 0
}
let runningReveal: RunningStageReveal | null = null
let runToken = 0
let visibilityCleanup: (() => void) | null = null
const listeners = new Set<() => void>()
const stageAnchors: Partial<Record<'bot' | 'kanban', HTMLElement | null>> = {}

export function registerStageAnchor(kind: 'bot' | 'kanban', element: HTMLElement | null): void {
  stageAnchors[kind] = element
}

export function clearStageAnchor(kind: 'bot' | 'kanban', element: HTMLElement | null): void {
  if (element && stageAnchors[kind] === element) stageAnchors[kind] = null
}

export function getStageAnchor(kind: 'bot' | 'kanban'): HTMLElement | null {
  return stageAnchors[kind] ?? null
}

function emitRevealState(next: StageRevealState): void {
  revealState = next
  for (const listener of listeners) listener()
}

function subscribeStageReveal(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getStageRevealState(): StageRevealState {
  return revealState
}

export function useStageRevealState(): StageRevealState {
  return useSyncExternalStore(subscribeStageReveal, getStageRevealState, getStageRevealState)
}

export function hasRunningStageRadialReveal(): boolean {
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

function sampleCurrentRadius(running: RunningStageReveal): number {
  const progress = running.innerAnim.effect?.getComputedTiming?.().progress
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
  const { innerEl, outerEl, innerAnim, outerAnim } = runningReveal
  runningReveal = null
  delete innerEl.dataset.revealRole
  delete outerEl.dataset.revealRole
  innerAnim.onfinish = null
  innerAnim.oncancel = null
  outerAnim.onfinish = null
  outerAnim.oncancel = null
  innerAnim.cancel?.()
  outerAnim.cancel?.()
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

/** Immediately terminates any active stage reveal and restores the idle DOM state. */
export function cancelStageRadialReveal(): void {
  runToken += 1
  clearRunningAnimations()
  if (typeof document !== 'undefined') {
    delete document.documentElement.dataset.stageReveal
  }
  if (revealState.active) {
    emitRevealState({ ...revealState, active: false })
  }
}

/**
 * Request a radial reveal between any two top-level stages (`workspace`, `kanban`, `bot`).
 * Returning to `workspace` collapses the leaving stage into the button; entering `kanban` or `bot`
 * expands the incoming stage outward. Reversing an in-flight pair preserves its inner/outer layers.
 */
export function requestStageReveal(from: AppStage, to: AppStage, origin: RadialOrigin): void {
  if (from === to || !canAnimateRadialReveal()) {
    cancelStageRadialReveal()
    return
  }
  const samePair =
    runningReveal !== null &&
    ((from === runningReveal.innerStage && to === runningReveal.outerStage) ||
      (from === runningReveal.outerStage && to === runningReveal.innerStage))

  const inner: AppStage = samePair
    ? runningReveal!.innerStage
    : to === 'workspace'
      ? from
      : to
  const outer: AppStage = samePair
    ? runningReveal!.outerStage
    : to === 'workspace'
      ? 'workspace'
      : from
  const direction: 'expand' | 'collapse' = to === inner ? 'expand' : 'collapse'

  emitRevealState({
    active: true,
    from,
    to,
    inner,
    outer,
    direction,
    origin,
    revision: revealState.revision + 1
  })
}

/**
 * Starts or reverses the phase-locked WAAPI `--stage-reveal-radius` animations on the inner and
 * outer stage elements inside `useLayoutEffect` right before browser paint.
 */
export function syncStageRadialReveal(
  elements: Record<AppStage, HTMLElement | null>,
  state: StageRevealState
): void {
  const innerEl = elements[state.inner]
  const outerEl = elements[state.outer]
  if (!state.active || !innerEl || !outerEl || innerEl === outerEl || !canAnimateRadialReveal()) {
    cancelStageRadialReveal()
    return
  }

  const root = document.documentElement
  const maxRadius = cornerRadius(state.origin)
  const reversing =
    runningReveal !== null &&
    runningReveal.innerStage === state.inner &&
    runningReveal.outerStage === state.outer
  const currentRadius = reversing
    ? Math.min(maxRadius, Math.max(0, sampleCurrentRadius(runningReveal!)))
    : state.direction === 'expand'
      ? 0
      : maxRadius
  const targetRadius = state.direction === 'expand' ? maxRadius : 0

  clearRunningAnimations()

  if (Math.abs(targetRadius - currentRadius) < 1) {
    delete root.dataset.stageReveal
    emitRevealState({ ...revealState, active: false })
    return
  }

  innerEl.dataset.revealRole = 'inner'
  outerEl.dataset.revealRole = 'outer'
  root.style.setProperty('--stage-reveal-x', `${state.origin.x}px`)
  root.style.setProperty('--stage-reveal-y', `${state.origin.y}px`)
  root.dataset.stageReveal = state.direction

  const baseDuration = state.direction === 'expand' ? STAGE_EXPAND_MS : STAGE_COLLAPSE_MS
  const fraction = maxRadius > 0 ? Math.abs(targetRadius - currentRadius) / maxRadius : 1
  const duration = reversing
    ? Math.max(MIN_REVERSAL_MS, Math.round(baseDuration * (0.35 + 0.65 * fraction)))
    : baseDuration
  const easing = reversing || state.direction === 'expand' ? EXPAND_EASING : COLLAPSE_EASING
  const keyframes: PropertyIndexedKeyframes = {
    '--stage-reveal-radius': [`${currentRadius}px`, `${targetRadius}px`]
  }
  const options: KeyframeAnimationOptions = {
    duration,
    easing,
    fill: 'forwards'
  }

  const innerAnim = innerEl.animate(keyframes, options)
  const outerAnim = outerEl.animate(keyframes, options)
  if (innerAnim.startTime != null && outerAnim.startTime !== innerAnim.startTime) {
    try {
      outerAnim.startTime = innerAnim.startTime
    } catch {
      // Stubbed Animation objects in tests may not allow assigning startTime.
    }
  }

  const token = ++runToken
  runningReveal = {
    token,
    innerStage: state.inner,
    outerStage: state.outer,
    innerEl,
    outerEl,
    innerAnim,
    outerAnim,
    from: currentRadius,
    to: targetRadius,
    startTime: performance.now(),
    duration
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden' && runningReveal?.token === token) {
      cancelStageRadialReveal()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  visibilityCleanup = () => document.removeEventListener('visibilitychange', onVisibilityChange)

  const settle = () => {
    if (runningReveal?.token !== token) return
    clearRunningAnimations()
    delete root.dataset.stageReveal
    emitRevealState({ ...revealState, active: false })
  }
  innerAnim.onfinish = settle
}
