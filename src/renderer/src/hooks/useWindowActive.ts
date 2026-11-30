/**
 * Tracks whether the host window is currently visible and focused.
 * On macOS, backgrounded windows keep `document.hidden === false`, so continuous canvas/CSS
 * animations need window focus in addition to page visibility to stop burning GPU/CPU at rest.
 */
import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
let focused = true

function currentFocus(): boolean {
  return typeof document !== 'undefined' && typeof document.hasFocus === 'function'
    ? document.hasFocus()
    : true
}

function readWindowActive(): boolean {
  if (typeof document === 'undefined') return true
  if (document.hidden || document.visibilityState === 'hidden') return false
  return listeners.size > 0 ? focused : currentFocus()
}

function emit(): void {
  for (const listener of listeners) listener()
}

function handleFocus(): void {
  if (focused) return
  focused = true
  emit()
}

function handleBlur(): void {
  if (!focused) return
  focused = false
  emit()
}

function handleVisibilityChange(): void {
  emit()
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== 'undefined' && typeof document !== 'undefined') {
    focused = currentFocus()
    window.addEventListener('focus', handleFocus)
    window.addEventListener('blur', handleBlur)
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && typeof window !== 'undefined' && typeof document !== 'undefined') {
      window.removeEventListener('focus', handleFocus)
      window.removeEventListener('blur', handleBlur)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }
}

export function useWindowActive(): boolean {
  return useSyncExternalStore(subscribe, readWindowActive, () => true)
}
