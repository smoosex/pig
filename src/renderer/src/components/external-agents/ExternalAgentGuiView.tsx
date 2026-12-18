/**
 * GUI surface for external CLI agents.
 * Shares Pig's single `ConversationViewport` (sliding window, TurnView, TurnMinimap, scroll state)
 * by projecting external turns through `adaptExternalTurnCached`, while isolating composer
 * subscriptions so live streaming tokens never re-render the input bar.
 */
import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { matchExternalArtifact } from '../../../../shared/external-agents-reducer'
import type {
  ExternalAgentCapabilities,
  ExternalAgentCommand,
  ExternalAgentConfigOption,
  ExternalAgentPermissionRequest,
  ExternalAgentPlanEntry,
  ExternalAgentProviderId,
  ExternalAgentQueuedItem,
  TurnSummary
} from '../../ipc/api'
import { useExternalAgentsStore, type ExternalAgentTurn } from '../../stores/external-agents'
import { useSessionsStore } from '../../stores/sessions'
import { chatColumn } from '../../chat/layout'
import { SCROLL_END, TURN_ALIGN, type ScrollSnapshot } from '../../chat/scroll-state'
import type { Turn } from '../../chat/turns'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { MessageScrollerProvider } from '../ui/message-scroller'
import { LocalFileOpenOverrideContext } from '../FileMentionChip'
import { ConversationViewport } from '../chat/ConversationViewport'
import { ExternalAgentComposer } from './ExternalAgentComposer'
import { ExternalAgentIcon } from './ExternalAgentIcon'
import { ExternalAgentPermissionCard, ExternalAgentPlanCard } from './ExternalAgentPrompts'
import { adaptExternalTurnCached } from './turn-adapter'

const EMPTY_TURNS: ExternalAgentTurn[] = []
const EMPTY_CONFIG_OPTIONS: ExternalAgentConfigOption[] = []
const EMPTY_COMMANDS: ExternalAgentCommand[] = []
const EMPTY_PERMISSIONS: ExternalAgentPermissionRequest[] = []
const EMPTY_QUEUE: ExternalAgentQueuedItem[] = []
const EMPTY_SUMMARY: TurnSummary[] = []
const EMPTY_LIVE: Turn[] = []

const ExternalAgentConversation = memo(function ExternalAgentConversation({
  tabId,
  provider,
  providerName,
  cwd,
  canFork,
  active
}: {
  tabId: string
  provider: ExternalAgentProviderId
  providerName: string
  cwd: string
  canFork: boolean
  active: boolean
}) {
  const t = useT()
  const turns = useExternalAgentsStore((s) => s.sessions[tabId]?.turns ?? EMPTY_TURNS)
  const sessionState = useExternalAgentsStore((s) => s.sessions[tabId]?.state ?? 'idle')
  const turnStart = useExternalAgentsStore((s) => s.sessions[tabId]?.turnStart ?? 0)
  const hasMoreTurns = useExternalAgentsStore((s) => s.sessions[tabId]?.hasMoreTurns ?? false)
  const loadingOlder = useExternalAgentsStore((s) => s.sessions[tabId]?.loadingOlder ?? false)
  const loadOlderError = useExternalAgentsStore((s) => s.sessions[tabId]?.loadOlderError ?? null)
  const turnSummary = useExternalAgentsStore((s) => s.sessions[tabId]?.turnSummary ?? EMPTY_SUMMARY)
  const loadOlderTurns = useExternalAgentsStore((s) => s.loadOlderTurns)
  const handleLoadOlder = useCallback(
    (target?: number) => loadOlderTurns(tabId, target),
    [loadOlderTurns, tabId]
  )
  const readWindowStart = useCallback(
    () => useExternalAgentsStore.getState().sessions[tabId]?.turnStart ?? 0,
    [tabId]
  )
  const isSynthetic = tabId.includes(':creating-') || tabId.includes(':auth-')
  const handleForkTurn = useCallback(
    async (_turn: Turn, turnIndex: number) => {
      await useSessionsStore.getState().forkExternalAgentTab(tabId, turnIndex)
    },
    [tabId]
  )
  const tryOpenArtifact = useCallback(
    (absolutePath: string) => {
      const artifacts = useExternalAgentsStore.getState().sessions[tabId]?.artifacts
      const matched = artifacts ? matchExternalArtifact(artifacts, absolutePath) : null
      if (!matched) return false
      useSessionsStore.getState().openExternalArtifactTab(cwd, tabId, matched.path)
      return true
    },
    [cwd, tabId]
  )
  const scrollSnapshot = useRef<ScrollSnapshot | undefined>(undefined)
  const saveScrollState = useCallback((next: ScrollSnapshot) => {
    scrollSnapshot.current = next
  }, [])
  // Captured once: MessageScroller re-applies a changed default and would move a live pane.
  const [defaultScrollPosition] = useState<'start' | 'end'>(() =>
    scrollSnapshot.current && !scrollSnapshot.current.following ? 'start' : 'end'
  )

  // Keep `historical` referentially stable while only the trailing turn is streaming so
  // ConversationViewport, useConversationScroll, and TurnMinimap skip redundant work.
  const settledRef = useRef<{ turnStart: number; source: readonly ExternalAgentTurn[]; adapted: Turn[] }>({
    turnStart: 0,
    source: [],
    adapted: []
  })
  const { historical, live } = useMemo(() => {
    const last = turns.at(-1)
    const hasStreamingTail = Boolean(last?.streaming)
    const settledCount = hasStreamingTail ? turns.length - 1 : turns.length
    const prev = settledRef.current
    let historical: Turn[]
    if (
      prev.turnStart === turnStart &&
      prev.source.length === settledCount &&
      prev.source.every((item, index) => item === turns[index])
    ) {
      historical = prev.adapted
    } else {
      const slice = turns.slice(0, settledCount)
      historical = slice.map((turn, index) => adaptExternalTurnCached(turn, turnStart + index))
      settledRef.current = { turnStart, source: slice, adapted: historical }
    }
    const live = hasStreamingTail && last ? [adaptExternalTurnCached(last, turnStart + settledCount)] : EMPTY_LIVE
    return { historical, live }
  }, [turns, turnStart])

  if (turns.length === 0) {
    return (
      <div data-slot="empty" className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="flex size-11 items-center justify-center rounded-2xl border border-glass-card-border bg-glass-composer-background/60 shadow-glass-card solid:border-border solid:bg-card solid:shadow-none">
          <ExternalAgentIcon provider={provider} className="size-5 text-foreground" />
        </div>
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-medium">{providerName}</h2>
          <p className="max-w-sm text-xs text-muted-foreground">{t('externalAgents.emptyHint')}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <MessageScrollerProvider
        autoScroll={active}
        scrollMargin={TURN_ALIGN}
        scrollPreviousItemPeek={0}
        scrollEdgeThreshold={SCROLL_END}
        defaultScrollPosition={defaultScrollPosition}
      >
        <LocalFileOpenOverrideContext.Provider value={tryOpenArtifact}>
          <ConversationViewport
            active={active}
            historical={historical}
            live={live}
            bookmarkSessionId={isSynthetic ? undefined : tabId}
            cwd={cwd}
            sessionActions={false}
            onForkTurn={canFork && !isSynthetic ? handleForkTurn : undefined}
            forkDisabled={sessionState !== 'ready'}
            branchViewId={tabId}
            windowStart={turnStart}
            readWindowStart={readWindowStart}
            indexTrusted
            hasMoreHistory={hasMoreTurns}
            onLoadOlder={handleLoadOlder}
            loadingOlder={loadingOlder}
            loadError={loadOlderError}
            summary={turnSummary}
            initialScrollState={scrollSnapshot.current}
            onSave={saveScrollState}
          />
        </LocalFileOpenOverrideContext.Provider>
      </MessageScrollerProvider>
    </div>
  )
})

const ExternalAgentBottomDock = memo(function ExternalAgentBottomDock({
  tabId,
  provider,
  providerName,
  cwd,
  capabilities,
  active
}: {
  tabId: string
  provider: ExternalAgentProviderId
  providerName: string
  cwd: string
  capabilities: ExternalAgentCapabilities
  active: boolean
}) {
  const state = useExternalAgentsStore((s) => s.sessions[tabId]?.state ?? 'idle')
  const sessionError = useExternalAgentsStore((s) => s.sessions[tabId]?.error ?? null)
  const configOptions = useExternalAgentsStore((s) => s.sessions[tabId]?.configOptions ?? EMPTY_CONFIG_OPTIONS)
  const commands = useExternalAgentsStore((s) => s.sessions[tabId]?.commands ?? EMPTY_COMMANDS)
  const usage = useExternalAgentsStore((s) => s.sessions[tabId]?.usage ?? null)
  const pendingPermissions = useExternalAgentsStore((s) => s.sessions[tabId]?.pendingPermissions ?? EMPTY_PERMISSIONS)
  const steeringQueue = useExternalAgentsStore((s) => s.sessions[tabId]?.steeringQueue ?? EMPTY_QUEUE)
  const followUpQueue = useExternalAgentsStore((s) => s.sessions[tabId]?.followUpQueue ?? EMPTY_QUEUE)
  const activePlan = useExternalAgentsStore((s): ExternalAgentPlanEntry[] | undefined => s.sessions[tabId]?.turns.at(-1)?.plan)
  const sendPrompt = useExternalAgentsStore((s) => s.sendPrompt)
  const queueAction = useExternalAgentsStore((s) => s.queueAction)
  const cancelTurn = useExternalAgentsStore((s) => s.cancelTurn)
  const setConfigOption = useExternalAgentsStore((s) => s.setConfigOption)
  const replyPermission = useExternalAgentsStore((s) => s.replyPermission)

  const handleSend = useCallback(
    (payload: Parameters<typeof sendPrompt>[1], options?: Parameters<typeof sendPrompt>[2]) =>
      sendPrompt(tabId, payload, options),
    [sendPrompt, tabId]
  )
  const handleQueueAction = useCallback(
    (queueId: string, action: Parameters<typeof queueAction>[2]) => queueAction(tabId, queueId, action),
    [queueAction, tabId]
  )
  const handleCancel = useCallback(() => cancelTurn(tabId), [cancelTurn, tabId])
  const handleSetConfig = useCallback(
    (configId: string, value: string) => setConfigOption(tabId, configId, value),
    [setConfigOption, tabId]
  )

  const isCreating = tabId.includes(':creating-')
  const isRunning = state === 'running'
  const isConnecting = state === 'connecting'
  const isSyncing = isCreating || state === 'switching'
  // Keep the composer editable during background `connecting` so restored snapshots accept typing
  // and immediate queued sends instead of blocking on a greyed-out box.
  const composerDisabled = isCreating || (state !== 'ready' && state !== 'running' && !isConnecting)
  const controlsDisabled = composerDisabled || isRunning || isConnecting

  const activePermission = pendingPermissions[0]

  return (
    <div className={cn(chatColumn, '@container/composer-column shrink-0 pb-3.5 pt-2 flex flex-col gap-2')}>
      {state === 'error' && sessionError ? (
        <p role="alert" className="px-1 text-xs text-destructive">{sessionError}</p>
      ) : null}
      {activePlan && activePlan.length > 0 ? <ExternalAgentPlanCard entries={activePlan} /> : null}
      <ExternalAgentComposer
        tabId={tabId}
        provider={provider}
        providerName={providerName}
        cwd={cwd}
        capabilities={capabilities}
        configOptions={configOptions}
        commands={commands}
        usage={usage}
        steeringQueue={steeringQueue}
        followUpQueue={followUpQueue}
        approvalPrompt={activePermission ? (
          <ExternalAgentPermissionCard
            key={activePermission.requestId}
            request={activePermission}
            cwd={cwd}
            autoFocus={active}
            queuedCount={pendingPermissions.length}
            onReply={(optionId) => replyPermission(tabId, activePermission.requestId, optionId)}
          />
        ) : undefined}
        isRunning={isRunning}
        syncing={isSyncing}
        disabled={composerDisabled}
        controlsDisabled={controlsDisabled}
        active={active}
        onSend={handleSend}
        onQueueAction={handleQueueAction}
        onCancel={handleCancel}
        onSetConfigOption={handleSetConfig}
      />
    </div>
  )
})

export function ExternalAgentGuiView({
  tabId,
  provider,
  providerName,
  cwd,
  capabilities,
  active
}: {
  tabId: string
  provider: ExternalAgentProviderId
  providerName: string
  cwd: string
  capabilities: ExternalAgentCapabilities
  active: boolean
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <ExternalAgentConversation
        tabId={tabId}
        provider={provider}
        providerName={providerName}
        cwd={cwd}
        canFork={Boolean(capabilities.fork)}
        active={active}
      />
      <ExternalAgentBottomDock
        tabId={tabId}
        provider={provider}
        providerName={providerName}
        cwd={cwd}
        capabilities={capabilities}
        active={active}
      />
    </div>
  )
}
