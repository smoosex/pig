/** Right-click actions for one tab, shared by the tab strip and each split pane's header. */
import type { ReactElement } from 'react'
import { Copy, Download, MessageSquare, PenLine, SquareTerminal } from 'lucide-react'
import { api } from '../ipc/api'
import { useExternalAgentsStore } from '../stores/external-agents'
import { useSessionsStore, type OpenTab } from '../stores/sessions'
import type { useProjectAction } from './sidebar/project-action'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu'
import { useT } from '../hooks/useT'

export function ExternalAgentSwitchViewItem({
  tabId,
  disabled = false
}: {
  tabId: string
  disabled?: boolean
}) {
  const t = useT()
  const meta = useSessionsStore((s) => s.openTabs.find((item) => item.id === tabId)?.externalAgent)
  const extMode = useExternalAgentsStore((s) => s.sessions[tabId]?.mode)
  const extState = useExternalAgentsStore((s) => s.sessions[tabId]?.state)
  const extInitialized = useExternalAgentsStore((s) => s.sessions[tabId]?.initialized ?? false)
  const switchMode = useExternalAgentsStore((s) => s.switchMode)
  const activateTab = useSessionsStore((s) => s.activateTab)
  const updateExternalAgentTab = useSessionsStore((s) => s.updateExternalAgentTab)

  if (!meta || meta.externalSessionId.startsWith('auth-') || meta.externalSessionId.startsWith('creating-')) {
    return null
  }

  const currentMode = extMode ?? meta.mode
  const nextMode = currentMode === 'terminal' ? 'gui' : 'terminal'
  const busy = extState === 'running' || extState === 'switching' || extState === 'connecting'

  const handleSelect = () => {
    if (extInitialized) {
      void activateTab(tabId)
      void switchMode(tabId, nextMode)
    } else {
      updateExternalAgentTab(tabId, { mode: nextMode })
      void activateTab(tabId)
    }
  }

  return (
    <ContextMenuItem disabled={disabled || busy} onSelect={handleSelect}>
      {nextMode === 'terminal' ? <SquareTerminal data-icon="inline-start" /> : <MessageSquare data-icon="inline-start" />}
      {t(nextMode === 'terminal' ? 'externalAgents.switchToTerminal' : 'externalAgents.switchToGui')}
    </ContextMenuItem>
  )
}

export function TabContextMenu({
  tabId,
  kind,
  action,
  editing,
  onRename,
  children
}: {
  tabId: string
  kind: OpenTab['kind']
  action: ReturnType<typeof useProjectAction>
  editing: boolean
  onRename: () => void
  children: ReactElement
}) {
  const t = useT()
  const { pending, runAction } = action
  const externalSessionId = useSessionsStore((s) =>
    kind === 'external-agent' ? s.openTabs.find((item) => item.id === tabId)?.externalAgent?.externalSessionId : undefined
  )
  if (kind !== 'project' && kind !== 'terminal' && kind !== 'external-agent') return children
  const copyTargetId = kind === 'external-agent' ? (externalSessionId ?? tabId) : tabId
  const copyId = (
    <ContextMenuItem
      disabled={pending !== null}
      onSelect={() => void runAction('copy-id', () => navigator.clipboard.writeText(copyTargetId))}
    >
      <Copy data-icon="inline-start" />
      {kind === 'terminal' ? t('terminal.copyId') : t('sessions.copyId')}
    </ContextMenuItem>
  )
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild disabled={editing}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>
        {kind === 'terminal' ? copyId : kind === 'external-agent' ? (
          <>
            <ExternalAgentSwitchViewItem tabId={tabId} disabled={pending !== null} />
            {copyId}
          </>
        ) : (
          <>
            <ContextMenuItem onSelect={onRename}>
              <PenLine data-icon="inline-start" />
              {t('common.rename')}
            </ContextMenuItem>
            {copyId}
            <ContextMenuItem
              disabled={pending !== null}
              onSelect={() => void runAction('export', () => api.exportSession(tabId))}
            >
              <Download data-icon="inline-start" />
              {t('sessions.export')}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}
