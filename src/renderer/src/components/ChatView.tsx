import { useWorkspaceVisible } from './WorkspaceLayout'
import { Activity, memo, useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { showsInTranscript } from '../chat/compactions'
import { toTurn } from '../chat/display-turns'
import { groupTurns, type ProcessItem, type Turn } from '../chat/turns'
import { SCROLL_END, TURN_ALIGN, type ScrollSnapshot } from '../chat/scroll-state'
import { useSessionsStore, selectActiveSessionId, type OpenTab } from '../stores/sessions'
import { isSessionEmpty } from '../chat/session-empty'
import { useSystemUIStore } from '../stores/system-ui'
import type { RuntimeState } from '../stores/sessions/types'
import { ConversationViewport } from './chat/ConversationViewport'
import { updateRecentIds } from './chat/retained-ids'
import { SessionGreeting } from './SessionGreeting'
import { BotManagedBanner } from './bot/BotManagedBanner'
import { MessageScrollerProvider } from './ui/message-scroller'

const emptyTurns: RuntimeState['turns'] = []
const emptySummary: RuntimeState['turnSummary'] = []
const emptyMessages: RuntimeState['liveMessages'] = []
const emptyCompactions: RuntimeState['liveCompactions'] = []
const emptyToolUpdates: RuntimeState['toolUpdates'] = {}
const emptyProcess: RuntimeState['processByTurnId'] = {}
const emptyProcessItems: ProcessItem[] = []
const emptyDurations: Record<string, number> = {}
const emptyGeneration: RuntimeState['generationByTurnId'] = {}
const MAX_SCROLL_SNAPSHOTS = 32
const MAX_RETAINED_PANES = 3

const wrappedLiveTurnCache = new WeakMap<Turn, { id: string; workedMs: number | undefined; turn: Turn }>()

function wrapLiveTurn(turn: Turn, index: number, workedMs: number | undefined): Turn {
  const id = turn.id ?? `live:${turn.renderKey ?? index}`
  const cached = wrappedLiveTurnCache.get(turn)
  if (cached && cached.id === id && cached.workedMs === workedMs) return cached.turn
  const wrapped: Turn = { ...turn, id, workedMs }
  wrappedLiveTurnCache.set(turn, { id, workedMs, turn: wrapped })
  return wrapped
}

type SnapshotCache = Map<string, ScrollSnapshot>

/** Keep the active pane and the two most recently visited panes mounted. */
function useRetainedSessionIds(openTabs: OpenTab[], activeSessionId: string | null): string[] {
  const openIds = useMemo(
    () => new Set(openTabs.filter((tab) => tab.kind !== 'diff').map((tab) => tab.id)),
    [openTabs]
  )
  const [recentIds, setRecentIds] = useState<string[]>([])

  useEffect(() => {
    setRecentIds((previous) =>
      updateRecentIds(previous, openIds, activeSessionId ? [activeSessionId] : [], MAX_RETAINED_PANES)
    )
  }, [activeSessionId, openIds])

  return useMemo(() => {
    const retained = recentIds.filter((id) => openIds.has(id))
    if (activeSessionId && openIds.has(activeSessionId) && !retained.includes(activeSessionId)) {
      retained.unshift(activeSessionId)
    }
    return retained.slice(0, MAX_RETAINED_PANES)
  }, [activeSessionId, openIds, recentIds])
}

/** A session-owned conversation tree; switching tabs only changes Activity visibility. */
const SessionChatPane = memo(function SessionChatPane({
  sessionId,
  active,
  snapshots,
  forceInitialBottom
}: {
  sessionId: string
  active: boolean
  snapshots: SnapshotCache
  forceInitialBottom: boolean
}) {
  const branchViewId = useSessionsStore((s) => s.runtime[sessionId]?.branchViewId ?? null)
  const turns = useSessionsStore((s) => s.runtime[sessionId]?.turns ?? emptyTurns)
  const turnStart = useSessionsStore((s) => s.runtime[sessionId]?.turnStart ?? 0)
  const turnSummary = useSessionsStore((s) => s.runtime[sessionId]?.turnSummary ?? emptySummary)
  const turnIndexTrusted = useSessionsStore((s) => s.runtime[sessionId]?.turnIndexTrusted ?? true)
  const turnLoading = useSessionsStore((s) => s.runtime[sessionId]?.turnLoading ?? false)
  const turnError = useSessionsStore((s) => s.runtime[sessionId]?.turnError ?? null)
  const liveMessages = useSessionsStore((s) => s.runtime[sessionId]?.liveMessages ?? emptyMessages)
  const toolUpdates = useSessionsStore((s) => s.runtime[sessionId]?.toolUpdates ?? emptyToolUpdates)
  const bashExecution = useSessionsStore((s) => s.runtime[sessionId]?.bashExecution ?? null)
  const processByTurnId = useSessionsStore((s) => s.runtime[sessionId]?.processByTurnId ?? emptyProcess)
  const thinkingDurations = useSessionsStore((s) => s.runtime[sessionId]?.thinkingDurations ?? emptyDurations)
  const elapsedByTurnId = useSessionsStore((s) => s.runtime[sessionId]?.elapsedByTurnId ?? emptyDurations)
  const generationByTurnId = useSessionsStore((s) => s.runtime[sessionId]?.generationByTurnId ?? emptyGeneration)
  const streamElapsedMs = useSessionsStore((s) => s.runtime[sessionId]?.streamElapsedMs ?? null)
  const isStreaming = useSessionsStore((s) => s.runtime[sessionId]?.isStreaming ?? false)
  const liveCompactions = useSessionsStore((s) => s.runtime[sessionId]?.liveCompactions ?? emptyCompactions)
  const empty = useSessionsStore((s) => isSessionEmpty(s.runtime[sessionId]))
  const reviewReturning = useSystemUIStore((s) => !!s.reviewReturnPhases[sessionId])

  const historical = useMemo(
    () => turns.map((turn) => toTurn(
      turn,
      processByTurnId[turn.id] ?? emptyProcessItems,
      elapsedByTurnId[turn.id],
      generationByTurnId[turn.id]
    )),
    [turns, processByTurnId, elapsedByTurnId, generationByTurnId]
  )
  const hasLiveMessages = liveMessages.length > 0
  const visibleLiveCompactions = useMemo(() => {
    if (liveCompactions.length === 0) return emptyCompactions
    const filtered = liveCompactions.filter((mark) => showsInTranscript(mark, hasLiveMessages))
    return filtered.length === 0 ? emptyCompactions : filtered
  }, [liveCompactions, hasLiveMessages])
  const live = useMemo(() => {
    const grouped = groupTurns(liveMessages, isStreaming, thinkingDurations, toolUpdates, visibleLiveCompactions)
    const turns = grouped.map((turn, index) =>
      wrapLiveTurn(turn, index, index === grouped.length - 1 ? streamElapsedMs ?? undefined : undefined)
    )
    if (bashExecution) {
      const bash = groupTurns([bashExecution.message], false)[0]
      turns.push({
        ...bash,
        id: `live:bash:${bashExecution.id}`,
        bashRunning: true,
        workedMs: undefined
      })
    }
    return turns
  }, [liveMessages, toolUpdates, bashExecution, isStreaming, thinkingDurations, streamElapsedMs, visibleLiveCompactions])

  const scrollKey = branchViewId ? `${sessionId}\u0000${branchViewId}` : null
  const saveScrollState = useCallback((state: ScrollSnapshot) => {
    if (!scrollKey) return
    snapshots.delete(scrollKey)
    snapshots.set(scrollKey, state)
    // Bound abandoned branch history.
    if (snapshots.size > MAX_SCROLL_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value!)
  }, [scrollKey, snapshots])
  const initialScrollState = !forceInitialBottom && scrollKey ? snapshots.get(scrollKey) : undefined
  // Captured once: MessageScroller re-applies a changed default and would move a live pane.
  const [defaultScrollPosition] = useState<'start' | 'end'>(() =>
    initialScrollState && !initialScrollState.following ? 'start' : 'end'
  )

  return (
    <div className="absolute inset-0 flex min-h-0 flex-col">
      <BotManagedBanner sessionId={sessionId} />
      {empty && !reviewReturning ? (
        <SessionGreeting />
      ) : (
        <MessageScrollerProvider
          key={branchViewId ?? 'none'}
          autoScroll={active}
          scrollMargin={TURN_ALIGN}
          scrollPreviousItemPeek={0}
          scrollEdgeThreshold={SCROLL_END}
          defaultScrollPosition={defaultScrollPosition}
        >
          <ConversationViewport
            active={active}
            historical={historical}
            live={live}
            sessionId={sessionId}
            branchViewId={branchViewId ?? 'unresolved'}
            windowStart={turnStart}
            indexTrusted={turnIndexTrusted}
            loadingOlder={turnLoading}
            loadError={turnError}
            summary={turnSummary}
            initialScrollState={initialScrollState}
            onSave={saveScrollState}
          />
        </MessageScrollerProvider>
      )}
    </div>
  )
})

function RetainedChatPanes({
  openTabs,
  activeSessionId,
  snapshots,
  newlyOpenedIds
}: {
  openTabs: OpenTab[]
  activeSessionId: string | null
  snapshots: SnapshotCache
  newlyOpenedIds: Set<string>
}) {
  const retainedSessionIds = useRetainedSessionIds(openTabs, activeSessionId)

  return (
    <>
      {retainedSessionIds.map((sessionId) => (
        <Activity
          key={sessionId}
          name={`session-${sessionId}`}
          mode={sessionId === activeSessionId ? 'visible' : 'hidden'}
        >
          <SessionChatPane
            sessionId={sessionId}
            active={sessionId === activeSessionId}
            snapshots={snapshots}
            forceInitialBottom={newlyOpenedIds.has(sessionId)}
          />
        </Activity>
      ))}
    </>
  )
}

/** Projects open conversations while retaining a bounded set of mounted panes. */
export function ChatView({ explicitSessionId, active = true }: { explicitSessionId?: string; active?: boolean } = {}) {
  const visible = useWorkspaceVisible()
  const openTabs = useSessionsStore((s) => s.openTabs)
  const storeActiveSessionId = useSessionsStore(selectActiveSessionId)
  const [snapshots] = useState<SnapshotCache>(() => new Map())
  const openIds = useMemo(
    () => new Set(openTabs.filter((tab) => tab.kind !== 'diff').map((tab) => tab.id)),
    [openTabs]
  )
  const [previousOpenIds, setPreviousOpenIds] = useState<Set<string>>(() => new Set())
  const newlyOpenedIds = useMemo(
    () => new Set([...openIds].filter((id) => !previousOpenIds.has(id))),
    [openIds, previousOpenIds]
  )

  useLayoutEffect(() => {
    for (const sessionId of openIds) {
      if (previousOpenIds.has(sessionId)) continue
      const prefix = `${sessionId}\u0000`
      for (const key of snapshots.keys()) {
        if (key.startsWith(prefix)) snapshots.delete(key)
      }
    }
    if (previousOpenIds !== openIds) setPreviousOpenIds(openIds)
  }, [openIds, previousOpenIds, snapshots])

  return (
    <Activity mode={visible ? 'visible' : 'hidden'}>
    <div className="relative flex h-full w-full min-h-0 flex-1 flex-col overflow-hidden">
      {explicitSessionId ? (
        <SessionChatPane
          sessionId={explicitSessionId}
          active={active && visible}
          snapshots={snapshots}
          forceInitialBottom={newlyOpenedIds.has(explicitSessionId)}
        />
      ) : (
        <RetainedChatPanes
          openTabs={openTabs}
          activeSessionId={storeActiveSessionId}
          snapshots={snapshots}
          newlyOpenedIds={newlyOpenedIds}
        />
      )}
    </div>
    </Activity>
  )
}
