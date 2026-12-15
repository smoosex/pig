/**
 * Eager/on-demand module loader for `ExternalAgentPane`, bypassing `React.lazy` so cold-start
 * workspace restoration never commits a blank `<Suspense fallback={null}>` frame when the startup
 * skeleton lifts on an external CLI agent tab.
 */
import type { ComponentType } from 'react'
import type { OpenTab } from '../../stores/sessions'

export type ExternalAgentPaneComponent = ComponentType<{ tab: OpenTab; active: boolean }>

let resolved: ExternalAgentPaneComponent | null = null
let failed = false
let inflight: Promise<ExternalAgentPaneComponent> | null = null
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

export function getExternalAgentPane(): ExternalAgentPaneComponent | null {
  return resolved
}

export function isExternalAgentPaneSettled(): boolean {
  return resolved !== null || failed
}

export function loadExternalAgentPane(): Promise<ExternalAgentPaneComponent> {
  if (resolved) return Promise.resolve(resolved)
  if (!inflight) {
    failed = false
    inflight = import('./ExternalAgentPane')
      .then((m) => {
        resolved = m.ExternalAgentPane
        notify()
        return resolved
      })
      .catch((error) => {
        inflight = null
        failed = true
        notify()
        throw error
      })
  }
  return inflight
}

export function subscribeExternalAgentPane(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
