import { memo, useMemo, useState } from 'react'
import { CircleAlert, Copy, Download, LoaderCircle, PenLine } from 'lucide-react'
import { useSessionsStore, selectActiveSessionId, type OpenTab } from '../../stores/sessions'
import { useExternalAgentsStore } from '../../stores/external-agents'
import { ExternalAgentIcon } from '../external-agents/ExternalAgentIcon'
import { ExternalAgentSwitchViewItem } from '../TabContextMenu'
import { withSessionForks, type SessionFork } from '../../../../shared/session-lineage'
import { api } from '../../ipc/api'
import { useSessionSplitDrag } from './use-session-split-drag'
import { useProjectAction } from './project-action'
import { cn } from '../../lib/utils'
import { instantPress } from '../../lib/instant-press'
import { Button } from '../ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '../ui/context-menu'
import { SessionRenameField, useSessionRename } from '../SessionRenameField'
import { HookSidebar } from '../ui/hook-sidebar'
import { SessionCloseButton } from './SessionCloseButton'
import { SessionForkIcon } from '../SessionForkIcon'
import { useT } from '../../hooks/useT'
import { sidebarButtonSurface, sidebarRowSurface } from './sidebar-surface'

export const SessionList = memo(function SessionList({ sessions }: { sessions: OpenTab[] }) {
  // The tab list keeps the order the strip was left in; the fork rows it holds just hang under the
  // session they were forked from. A tab the listing has not reached yet carries no file, so it can
  // neither be nor name a parent.
  const rows = useMemo(
    () =>
      withSessionForks(
        sessions.map((tab) => ({
          tab,
          path: tab.meta?.path ?? `tab:${tab.id}`,
          modified: tab.meta?.modified ?? '',
          parentSession: tab.meta?.parentSession
        })),
        { order: 'input' }
      ),
    [sessions]
  )
  const activeIndex = useSessionsStore((state) => {
    const activeSessionId = selectActiveSessionId(state)
    return rows.findIndex((row) =>
      row.tab.kind === 'external-agent' ? row.tab.id === state.activeTabId : row.tab.id === activeSessionId
    )
  })

  return (
    <HookSidebar
      items={rows.map((row) => ({ label: row.tab.title, href: row.tab.id }))}
      value={activeIndex}
      color="var(--primary)"
      railLeft="1.5rem"
      className="pt-0.5 pb-1"
      renderItem={(_, index) => {
        const row = rows[index]
        return row ? <SessionRow key={row.tab.id} tab={row.tab} fork={row} /> : null
      }}
    />
  )
})

type SessionTabRow = { tab: OpenTab; path: string; modified: string; parentSession?: string } & SessionFork

const SessionRow = memo(function SessionRow({ tab, fork }: { tab: OpenTab; fork: SessionTabRow }) {
  const session = tab
  const isExternal = session.kind === 'external-agent' && Boolean(session.externalAgent)
  const t = useT()
  const active = useSessionsStore((state) =>
    isExternal ? state.activeTabId === session.id : selectActiveSessionId(state) === session.id
  )
  const piStreaming = useSessionsStore((state) => state.runtime[session.id]?.isStreaming ?? false)
  const piUnread = useSessionsStore((state) => state.runtime[session.id]?.unread ?? false)
  // Subscribe only to coarse primitives so streaming text chunks never re-render sidebar rows.
  const extConnState = useExternalAgentsStore((state) => (isExternal ? state.sessions[session.id]?.state : undefined))
  const extUnread = useExternalAgentsStore((state) => (isExternal ? (state.sessions[session.id]?.unread ?? false) : false))
  const streaming = isExternal ? extConnState === 'running' : piStreaming
  const unread = isExternal ? extUnread : piUnread
  const startSplitDrag = useSessionSplitDrag(session.id)
  const activateTab = useSessionsStore((state) => state.activateTab)
  const closeTab = useSessionsStore((state) => state.closeTab)
  const rename = useSessionRename(session.id, session.meta?.path)
  const { pending, error, runAction } = useProjectAction()
  const [contextOpen, setContextOpen] = useState(false)
  const copyTargetId = isExternal ? (session.externalAgent?.externalSessionId ?? session.id) : session.id
  return (
    <div className="pr-1 pl-9">
      <ContextMenu onOpenChange={setContextOpen}>
        <ContextMenuTrigger asChild disabled={rename.editing}>
          <div
            data-sidebar-hover-row
            data-sidebar-selected={active || undefined}
            className={cn(
              'close-reveal group/session relative flex min-w-0 items-center gap-0.5 rounded-sm px-1',
              sidebarRowSurface(active)
            )}
          >
            {!isExternal && rename.editing ? (
              <SessionRenameField
                className="h-7 flex-1"
                value={session.title}
                onCommit={rename.commit}
                onCancel={rename.cancel}
              />
            ) : (
              <Button
                variant="ghost"
                size="xs"
                className={cn('h-7 min-w-0 flex-1 justify-start gap-1.5 rounded-md px-0 text-left text-xs font-normal', sidebarButtonSurface)}
                title={session.loadError || session.title}
                {...instantPress(() => void activateTab(session.id), { onPointerDown: startSplitDrag })}
              >
                {isExternal && session.externalAgent ? (
                  <ExternalAgentIcon provider={session.externalAgent.provider} className="size-3.5 shrink-0 text-muted-foreground" />
                ) : fork.forkedFrom ? (
                  <SessionForkIcon />
                ) : null}
                <span className="min-w-0 truncate">{session.title}</span>
              </Button>
            )}
            {session.loadState === 'opening' || extConnState === 'connecting' || extConnState === 'switching' ? (
              <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
            ) : null}
            {session.loadState === 'error' || extConnState === 'error' ? (
              <CircleAlert className="size-3.5 shrink-0 text-destructive" />
            ) : null}
            <SessionCloseButton
              streaming={streaming}
              unread={unread}
              ariaLabel={t('sessions.close', { title: session.title })}
              onClose={() => closeTab(session.id)}
            />
          </div>
        </ContextMenuTrigger>
        {contextOpen ? (
          <ContextMenuContent>
            {isExternal ? (
              <>
                <ExternalAgentSwitchViewItem tabId={session.id} disabled={pending !== null} />
                <ContextMenuItem
                  disabled={pending !== null}
                  onSelect={() => void runAction('copy-id', () => navigator.clipboard.writeText(copyTargetId))}
                >
                  <Copy data-icon="inline-start" />
                  {t('sessions.copyId')}
                </ContextMenuItem>
              </>
            ) : (
              <>
                <ContextMenuItem onSelect={rename.start}>
                  <PenLine data-icon="inline-start" />
                  {t('common.rename')}
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={pending !== null}
                  onSelect={() => void runAction('copy-id', () => navigator.clipboard.writeText(copyTargetId))}
                >
                  <Copy data-icon="inline-start" />
                  {t('sessions.copyId')}
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={pending !== null}
                  onSelect={() => void runAction('export', () => api.exportSession(session.id))}
                >
                  <Download data-icon="inline-start" />
                  {t('sessions.export')}
                </ContextMenuItem>
              </>
            )}
          </ContextMenuContent>
        ) : null}
      </ContextMenu>
      {error || rename.error ? (
        <p role="alert" className="px-1 py-1 text-xs break-words text-destructive">
          {error || rename.error}
        </p>
      ) : null}
    </div>
  )
})
