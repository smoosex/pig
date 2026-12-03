/**
 * What each session's agent recorded changing, per file and per turn, read from the session branch in
 * main. It is history, not the worktree: a file edited by hand or by another session never shows up.
 * One summary per session, refreshed whenever its branch tip moves and the run has settled.
 */
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { api, type SessionFileChangesSummary, type TurnFileChange } from '../ipc/api'
import { failureMessage } from '../lib/ipc-error'
import { useSessionsStore } from './sessions'
import type { RuntimeState } from './sessions/types'

type FileChangesScope = Pick<RuntimeState, 'instanceId' | 'branchRequest' | 'leafId'>

interface SessionFileChangesState extends FileChangesScope {
  summary: SessionFileChangesSummary | null
  error: string | null
}

interface FileChangesStore {
  bySession: Record<string, SessionFileChangesState | undefined>
  load: (sessionId: string, scope: FileChangesScope) => void
  clearSession: (sessionId: string) => void
}

function currentRuntime(sessionId: string, scope: FileChangesScope): RuntimeState | undefined {
  const runtime = useSessionsStore.getState().runtime[sessionId]
  if (!runtime || runtime.instanceId !== scope.instanceId || runtime.leafId !== scope.leafId ||
      runtime.branchRequest !== scope.branchRequest || runtime.isNavigatingBranch) return
  return runtime
}

function useFileChangesScope(sessionId: string | null | undefined): FileChangesScope | undefined {
  return useSessionsStore(useShallow((state) => {
    const runtime = sessionId ? state.runtime[sessionId] : undefined
    if (!runtime) return undefined
    const { instanceId, branchRequest, leafId } = runtime
    return { instanceId, branchRequest, leafId }
  }))
}

export const useFileChangesStore = create<FileChangesStore>((set, get) => ({
  bySession: {},
  load: (sessionId, scope) => {
    const runtime = currentRuntime(sessionId, scope)
    if (!runtime || runtime.isStreaming) return
    const current = get().bySession[sessionId]
    if (current?.instanceId === scope.instanceId && current.leafId === scope.leafId &&
        (current.summary || current.branchRequest === scope.branchRequest)) return
    const request: SessionFileChangesState = { ...scope, summary: null, error: null }
    set((state) => ({ bySession: { ...state.bySession, [sessionId]: request } }))
    const settle = (summary: SessionFileChangesSummary | null, error: string | null) => {
      if (get().bySession[sessionId] !== request) return
      if (!currentRuntime(sessionId, scope) || (summary && summary.leafId !== scope.leafId)) {
        get().clearSession(sessionId)
        return
      }
      set((state) => ({ bySession: { ...state.bySession, [sessionId]: { ...request, summary, error } } }))
    }
    api.getSessionFileChanges(sessionId).then(
      (summary) => settle(summary, null),
      (error: unknown) => settle(null, failureMessage(error))
    )
  },
  clearSession: (sessionId) => set((state) => {
    if (!(sessionId in state.bySession)) return state
    const bySession = { ...state.bySession }
    delete bySession[sessionId]
    return { bySession }
  })
}))

useSessionsStore.subscribe?.((state, previous) => {
  if (state.openTabs === previous.openTabs) return
  const remaining = new Set(state.openTabs.map((tab) => tab.id))
  for (const tab of previous.openTabs) {
    if ((tab.kind === 'project' || tab.kind === 'chat') && !remaining.has(tab.id)) {
      useFileChangesStore.getState().clearSession(tab.id)
    }
  }
})

/** Visible history warms the summary after paint; file hover requests it immediately. */
export function useLoadSessionFileChanges(sessionId: string | null | undefined, defer = false): void {
  const scope = useFileChangesScope(sessionId)
  const ready = useSessionsStore((state) => {
    const runtime = sessionId ? state.runtime[sessionId] : undefined
    return Boolean(runtime && !runtime.isStreaming && !runtime.isNavigatingBranch &&
      state.openTabs.some((tab) => tab.id === sessionId && tab.loadState === 'ready'))
  })
  useEffect(() => {
    if (!sessionId || !ready || !scope) return
    const load = () => useFileChangesStore.getState().load(sessionId, scope)
    if (!defer) {
      load()
      return
    }
    if (typeof window.requestIdleCallback === 'function') {
      const idle = window.requestIdleCallback(load, { timeout: 300 })
      return () => window.cancelIdleCallback(idle)
    }
    const timer = window.setTimeout(load, 0)
    return () => window.clearTimeout(timer)
  }, [defer, sessionId, ready, scope])
}

function useFileChangesSelection<T>(
  sessionId: string | null | undefined,
  select: (summary: SessionFileChangesSummary) => T
): T | undefined {
  const instanceId = useSessionsStore((state) => sessionId ? state.runtime[sessionId]?.instanceId : undefined)
  const leafId = useSessionsStore((state) => sessionId ? state.runtime[sessionId]?.leafId : undefined)
  return useFileChangesStore((state) => {
    const current = sessionId ? state.bySession[sessionId] : undefined
    const summary = current?.summary
    if (!summary || summary.leafId !== leafId || current.instanceId !== instanceId) return
    return select(summary)
  })
}

export function useSessionFileChanges(sessionId: string | null | undefined): SessionFileChangesSummary | undefined {
  useLoadSessionFileChanges(sessionId)
  return useFileChangesSelection(sessionId, (summary) => summary)
}

export function useTurnFileChangeSummary(sessionId: string, turnId: string) {
  return useFileChangesSelection(sessionId, (summary) => summary.turns[turnId])
}

export type TurnFileChangesState =
  | { status: 'loading' }
  | { status: 'ready'; files: TurnFileChange[] }
  | { status: 'error'; message: string }

/**
 * One turn's operations with their patches, read only while `enabled`. A result belongs to the
 * displayed branch leaf and runtime instance, including when a different branch shares that turn.
 */
export function useTurnFileChanges(sessionId: string, turnId: string, enabled: boolean): TurnFileChangesState {
  const scope = useFileChangesScope(sessionId)
  const navigating = useSessionsStore((state) => state.runtime[sessionId]?.isNavigatingBranch)
  const [result, setResult] = useState<(FileChangesScope & {
    sessionId: string
    turnId: string
    state: TurnFileChangesState
  }) | null>(null)
  useEffect(() => {
    if (!enabled || !scope || navigating) return
    let current = true
    const settle = (state: TurnFileChangesState) => {
      if (current && currentRuntime(sessionId, scope)) setResult({ ...scope, sessionId, turnId, state })
    }
    api.getTurnFileChanges(sessionId, turnId).then(
      (result) => { if (result.leafId === scope.leafId) settle({ status: 'ready', files: result.files }) },
      (error: unknown) => settle({ status: 'error', message: failureMessage(error) })
    )
    return () => { current = false }
  }, [sessionId, turnId, enabled, scope, navigating])
  if (scope && result && result.instanceId === scope.instanceId && result.leafId === scope.leafId &&
      result.sessionId === sessionId && result.turnId === turnId) return result.state
  return { status: 'loading' }
}
