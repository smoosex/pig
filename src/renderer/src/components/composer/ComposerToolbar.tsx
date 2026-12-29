import { failureMessage } from '../../lib/ipc-error'
import { memo, useEffect, useState } from 'react'
import { ArrowUp, SquareTerminal } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '../../ipc/api'
import type { SessionModelInfo, ThinkingLevel } from '../../ipc/api'
import { thinkingLevelKeys } from '../../lib/thinking-levels'
import { useSettingsStore } from '../../stores/settings'
import { useModelCatalogStore } from '../../stores/model-catalog'
import { useSessionsStore } from '../../stores/sessions'
import { useT } from '../../hooks/useT'
import { InputGroupButton } from '../ui/input-group'
import { ComposerControls } from './ComposerSurface'
import { SessionTreeButton } from '../SessionTreeDialog'
import { SessionCapabilitiesButton } from './SessionCapabilitiesButton'
import { PermissionModeButton } from './PermissionModeButton'
import { ContextUsageButton } from './ContextUsageButton'
import { ProcessStatus } from './ProcessStatus'
import { ReviewStatus } from './ReviewStatus'
import { SubagentStatus } from './SubagentStatus'
import { ModelThinkingPicker } from '../ModelThinkingPicker'
import { useModelControls } from './useModelControls'
import { VoiceToggleButton } from '../voice/VoiceControls'
import type { VoiceCommitHandler, VoiceTarget } from '../../stores/voice'

const EMPTY_LEVELS: ThinkingLevel[] = ['off']
function SessionContextUsage({ sessionId }: { sessionId: string | null }) {
  const t = useT()
  const ready = useSessionsStore((s) => {
    if (!sessionId) return false
    const tab = s.openTabs.find((item) => item.id === sessionId)
    if (tab) return tab.loadState === 'ready'
    // Project draft ids precede registration; their first controls reply proves main holds them.
    return (s.runtime[sessionId]?.controlsRevision ?? 0) > 0
  })
  const [memorySessionId, setMemorySessionId] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    if (!sessionId || !ready) return
    const load = () => { void api.isMemoryEnabled(sessionId).then((enabled) => {
      if (active) setMemorySessionId(enabled ? sessionId : null)
    }, (failure) => {
      // Report IPC/config failures at this read-only UI boundary, not as a disabled plugin.
      if (active) toast.error(t('context.memoryFailed', {
        error: failureMessage(failure)
      }))
    }) }
    load()
    const off = api.conversationFeatures.onChanged(load)
    return () => { active = false; off() }
  }, [sessionId, ready, t])
  const usage = useSessionsStore((s) => sessionId ? (s.runtime[sessionId]?.contextUsage ?? null) : null)
  const tokens = useSessionsStore((s) => sessionId ? (s.runtime[sessionId]?.tokens ?? null) : null)
  const tokensError = useSessionsStore((s) => sessionId ? (s.runtime[sessionId]?.tokensError ?? null) : null)
  const loadTokenStats = useSessionsStore((s) => s.loadTokenStats)
  const compactBlock = useSessionsStore((s) => {
    const runtime = sessionId ? s.runtime[sessionId] : undefined
    if (!runtime) return null
    if (runtime.liveCompactions.some((mark) => mark.status === 'running')) return 'compacting'
    if (runtime.isNavigatingBranch) return 'navigating'
    // Pi's compact aborts the run in flight; a one-click button must not stop work silently.
    return runtime.isStreaming ? 'running' : null
  })
  return (
    <ContextUsageButton
      sessionId={sessionId}
      memoryAvailable={ready && memorySessionId === sessionId}
      usage={usage}
      tokens={tokens}
      error={tokensError}
      onOpen={() => { if (sessionId && ready) void loadTokenStats(sessionId) }}
      compactBlock={compactBlock}
      disabled={!ready}
    />
  )
}

export const ComposerToolbar = memo(function ComposerToolbar({
  sessionId,
  isStreaming,
  bashMode,
  canRunBash,
  hasDraft,
  isDraftSession,
  inputDisabled,
  voiceTarget,
  onVoiceCommit,
  onSend,
  onAbort
}: {
  sessionId: string | null
  isStreaming: boolean
  bashMode: boolean
  canRunBash: boolean
  hasDraft: boolean
  isDraftSession: boolean
  inputDisabled: boolean
  voiceTarget?: VoiceTarget | null
  onVoiceCommit?: VoiceCommitHandler
  onSend: () => Promise<void>
  onAbort: () => Promise<void>
}) {
  const t = useT()
  const bashRunning = useSessionsStore((s) => sessionId ? s.runtime[sessionId]?.bashExecution != null : false)
  const sessionModel = useSessionsStore((s) => sessionId ? (s.runtime[sessionId]?.model ?? null) : null)
  const sessionThinkingLevel = useSessionsStore((s) => sessionId ? (s.runtime[sessionId]?.thinkingLevel ?? 'off') : 'off')
  const sessionThinkingLevels = useSessionsStore((s) => sessionId ? (s.runtime[sessionId]?.thinkingLevels ?? EMPTY_LEVELS) : EMPTY_LEVELS)
  const rememberedThinking = useSessionsStore((s) => sessionId ? s.runtime[sessionId]?.modelThinkingLevel != null : false)
  const defaultModel = useSettingsStore((s) => s.defaultModel)
  const defaultThinkingLevel = useSettingsStore((s) => s.defaultThinkingLevel)
  // The catalog is the app's, not the session's: a session with no model chosen still shows every
  // provider the app knows about, which is what makes the picker usable on a fresh tab.
  const models = useModelCatalogStore((s) => s.models)
  const refreshing = useModelCatalogStore((s) => s.refreshing)
  const model = sessionId ? sessionModel : defaultModel
  const thinkingLevel = sessionId ? sessionThinkingLevel : (defaultThinkingLevel ?? 'off')
  const thinkingLevels = sessionId ? sessionThinkingLevels : [thinkingLevel]
  const actions = useModelControls(sessionId)

  // The switch applies to the next request, not to the turn already streaming: say so, since the
  // toolbar alone gives no sign that the running turn keeps its previous model.
  const selectModel = async (item: SessionModelInfo) => {
    if (!sessionId) return false
    const switched = await actions.run(() => api.setModel(sessionId, item.provider, item.id))
    if (switched) {
      toast.success(t('model.switched', { name: item.name }), { description: t('model.appliesNextRequest') })
    }
    return switched
  }

  const selectThinking = async (level: ThinkingLevel) => {
    if (!sessionId) return false
    const switched = await actions.run(() => api.setThinking(sessionId, level))
    if (switched) {
      toast.success(t('model.thinkingSwitched', { level: t(thinkingLevelKeys[level]) }), {
        description: t('model.appliesNextRequest')
      })
    }
    return switched
  }

  return (
    <ComposerControls
      leading={bashMode ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <SquareTerminal className="size-3.5" /> {t('composer.bashMode')}
          </span>
        ) : (
          <>
            <ModelThinkingPicker
              key={`model-${sessionId}`}
              variant="toolbar"
              model={model}
              models={models}
              thinking={thinkingLevel}
              thinkingLevels={thinkingLevels}
              scoped
              refreshing={refreshing}
              onModelChange={selectModel}
              onThinkingChange={selectThinking}
              rememberThinking={sessionId ? {
                remembered: rememberedThinking,
                onChange: (checked) => actions.run(() => api.setModelThinkingPreference(sessionId, checked))
              } : undefined}
              pending={actions.pending}
              error={actions.error}
              disabled={!sessionId}
            />
            <SessionCapabilitiesButton key={sessionId} sessionId={sessionId} busy={isStreaming || bashRunning} />
            <PermissionModeButton sessionId={sessionId} />
            <SessionTreeButton disabled={!sessionId || isDraftSession || isStreaming || bashRunning} />
          </>
        )}
      trailing={<>
        {/* Transient session states sit beside the context meter instead of reserving a row around the box. */}
        <ProcessStatus sessionId={sessionId} />
        <SubagentStatus sessionId={sessionId} />
        <ReviewStatus key={sessionId ?? 'none'} sessionId={sessionId} />
        {!bashMode ? <SessionContextUsage sessionId={sessionId} /> : null}
        {!bashMode && voiceTarget && onVoiceCommit ? (
          <VoiceToggleButton
            target={voiceTarget}
            disabled={!sessionId || inputDisabled || bashRunning}
            onCommit={onVoiceCommit}
          />
        ) : null}
        {bashRunning || (isStreaming && (!hasDraft || bashMode)) ? (
          <InputGroupButton
            size="icon-xs"
            variant="secondary"
            className="rounded-full"
            aria-label={t(bashRunning ? 'composer.stopBash' : 'composer.pause')}
            onClick={() => void onAbort()}
          >
            <span aria-hidden className="size-2.5 rounded-xs bg-destructive bg-(image:--glass-badge-sheen) shadow-glass-badge" />
          </InputGroupButton>
        ) : (
          <InputGroupButton
            size="icon-xs"
            variant="default"
            className="rounded-full [&_svg:not([class*='size-'])]:size-3"
            aria-label={bashMode ? t('composer.runBash') : isStreaming ? t('composer.queue') : t('composer.send')}
            disabled={!sessionId || inputDisabled || bashRunning || (bashMode ? !canRunBash || isStreaming : !hasDraft)}
            onClick={() => void onSend()}
          >
            <ArrowUp />
          </InputGroupButton>
        )}
      </>}
    />
  )
})
