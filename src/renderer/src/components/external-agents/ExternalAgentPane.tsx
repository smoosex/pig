/**
 * Top-level pane for an external CLI agent tab: lazy session connection on first view,
 * auth/error recovery, and isolated GUI / TUI view switching (triggered from session context menus).
 */
import { lazy, Suspense, useEffect } from 'react'
import { AlertCircle, LoaderCircle, LogIn, RotateCw, SquareTerminal } from 'lucide-react'
import type { OpenTab } from '../../stores/sessions'
import { useExternalAgentsStore } from '../../stores/external-agents'
import type { ExternalAgentCapabilities, ExternalAgentViewMode } from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { Button } from '../ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../ui/empty'
import { BotManagedBanner } from '../bot/BotManagedBanner'
import { useWorkspaceVisible } from '../WorkspaceLayout'
import { ExternalAgentGuiView } from './ExternalAgentGuiView'

const ExternalAgentTerminalView = lazy(() => import('./ExternalAgentTerminalView'))

const DEFAULT_CAPABILITIES: ExternalAgentCapabilities = {
  gui: true,
  terminal: true,
  images: true,
  fileContext: true,
  slashCommands: true,
  usage: true,
  listHistory: true
}

export function ExternalAgentPane({
  tab,
  active
}: {
  tab: OpenTab
  active: boolean
}) {
  const t = useT()
  const meta = tab.externalAgent!
  // Subscribe only to coarse lifecycle fields so streaming turn chunks never re-render this shell.
  const hasSession = useExternalAgentsStore((s) => Boolean(s.sessions[tab.id]))
  const initialized = useExternalAgentsStore((s) => s.sessions[tab.id]?.initialized ?? false)
  const sessionMode = useExternalAgentsStore((s) => s.sessions[tab.id]?.mode)
  const sessionState = useExternalAgentsStore((s) => s.sessions[tab.id]?.state)
  const sessionError = useExternalAgentsStore((s) => s.sessions[tab.id]?.error ?? null)
  const authRequired = useExternalAgentsStore((s) => s.sessions[tab.id]?.authRequired ?? false)
  const hasTurns = useExternalAgentsStore((s) => (s.sessions[tab.id]?.turns.length ?? 0) > 0)
  const terminalExitCode = useExternalAgentsStore((s) => s.sessions[tab.id]?.terminalExit?.exitCode)

  const providers = useExternalAgentsStore((s) => s.providers)
  const providersLoaded = useExternalAgentsStore((s) => s.providersLoaded)
  const loadProviders = useExternalAgentsStore((s) => s.loadProviders)
  const ensureConnected = useExternalAgentsStore((s) => s.ensureConnected)
  const switchMode = useExternalAgentsStore((s) => s.switchMode)
  const startLoginTerminal = useExternalAgentsStore((s) => s.startLoginTerminal)
  const markRead = useExternalAgentsStore((s) => s.markRead)

  const providerInfo = providers.find((p) => p.id === meta.provider)
  const providerName = providerInfo?.name ?? meta.provider
  const capabilities = providerInfo?.capabilities ?? DEFAULT_CAPABILITIES

  useEffect(() => {
    if (!providersLoaded) void loadProviders()
  }, [loadProviders, providersLoaded])

  const visible = useWorkspaceVisible()
  const isCreating = meta.externalSessionId.startsWith('creating-')
  const isAuthOnly = meta.externalSessionId.startsWith('auth-')

  useEffect(() => {
    if (!active || isCreating) return
    markRead(tab.id)
  }, [active, isCreating, markRead, tab.id])

  // Connect whenever the pane is visible on screen (including unfocused panes in a split)
  // without waiting for a click, while keeping focus/unread tracking tied to `active`.
  useEffect(() => {
    if ((!visible && !active) || isCreating) return
    if (!hasSession || (!initialized && sessionState === 'idle')) {
      void ensureConnected({
        tabId: tab.id,
        provider: meta.provider,
        externalSessionId: meta.externalSessionId,
        cwd: tab.cwd,
        mode: meta.mode,
        ...(meta.skipPermissions ? { skipPermissions: true } : {})
      })
    }
  }, [active, ensureConnected, hasSession, initialized, isCreating, meta.externalSessionId, meta.mode, meta.provider, meta.skipPermissions, sessionState, tab.cwd, tab.id, visible])

  const mode: ExternalAgentViewMode = sessionMode ?? meta.mode
  const state = sessionState ?? 'connecting'

  const retryConnect = () => {
    void ensureConnected({
      tabId: tab.id,
      provider: meta.provider,
      externalSessionId: meta.externalSessionId,
      cwd: tab.cwd,
      mode,
      ...(meta.skipPermissions ? { skipPermissions: true } : {})
    })
  }

  const startLogin = () => {
    void startLoginTerminal({
      tabId: tab.id,
      provider: meta.provider,
      cwd: tab.cwd,
      cols: 120,
      rows: 36
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <BotManagedBanner sessionId={tab.id} />
      {state === 'error' && authRequired ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon"><LogIn /></EmptyMedia>
            <EmptyTitle>{t('externalAgents.authRequiredTitle', { name: providerName })}</EmptyTitle>
            <EmptyDescription>{sessionError || t('externalAgents.authRequiredDesc', { name: providerName })}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex-row justify-center gap-2">
            {capabilities.terminal ? (
              <Button size="sm" onClick={startLogin}>
                <SquareTerminal data-icon="inline-start" />
                {t('externalAgents.loginInTerminal')}
              </Button>
            ) : null}
            {!isAuthOnly ? (
              <Button size="sm" variant="outline" onClick={retryConnect}>
                <RotateCw data-icon="inline-start" />
                {t('common.retry')}
              </Button>
            ) : null}
          </EmptyContent>
        </Empty>
      ) : state === 'error' && mode === 'gui' && !hasTurns ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon"><AlertCircle /></EmptyMedia>
            <EmptyTitle>{t('externalAgents.connectFailedTitle')}</EmptyTitle>
            <EmptyDescription>{sessionError || t('app.loadFailed')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" variant="outline" onClick={retryConnect}>
              <RotateCw data-icon="inline-start" />
              {t('common.retry')}
            </Button>
          </EmptyContent>
        </Empty>
      ) : (state === 'connecting' || state === 'switching') && !(mode === 'gui' && (hasTurns || isCreating)) ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" />
          <span>{t(state === 'switching' ? 'externalAgents.statusSwitching' : 'externalAgents.statusConnecting')}</span>
        </div>
      ) : mode === 'terminal' ? (
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" />
              <span>{t('externalAgents.statusConnecting')}</span>
            </div>
          }
        >
          <ExternalAgentTerminalView
            tabId={tab.id}
            active={active}
            exited={state === 'exited'}
            exitCode={terminalExitCode}
            canSwitchToGui={capabilities.gui && !isAuthOnly}
            onRestartTerminal={(cols, rows) => {
              if (isAuthOnly) {
                void startLoginTerminal({ tabId: tab.id, provider: meta.provider, cwd: tab.cwd, cols, rows })
              } else {
                void switchMode(tab.id, 'terminal', cols, rows)
              }
            }}
            onSwitchToGui={() => void switchMode(tab.id, 'gui')}
          />
        </Suspense>
      ) : hasSession || isCreating ? (
        <ExternalAgentGuiView
          tabId={tab.id}
          provider={meta.provider}
          providerName={providerName}
          cwd={tab.cwd}
          capabilities={capabilities}
          active={active}
        />
      ) : null}
    </div>
  )
}
