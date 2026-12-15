import { failureMessage } from '../lib/ipc-error'
import { useEffect, useMemo, useState, type ComponentProps } from 'react'
import { History, LoaderCircle } from 'lucide-react'
import { type ExternalAgentSessionSummary } from '../ipc/api'
import { useT } from '../hooks/useT'
import { relativeTime } from '../lib/relative-time'
import { cn, popoverTightScroll } from '../lib/utils'
import { withSessionForks, type SessionFork } from '../../../shared/session-lineage'
import { externalAgentTabId } from '../../../shared/tab-ids'
import { useSessionsStore, selectActiveSessionId, type SessionMeta } from '../stores/sessions'
import { useExternalAgentsStore } from '../stores/external-agents'
import { sessionTitle } from '../stores/sessions/session-title'
import { Button } from './ui/button'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { ToggleGroup, ToggleGroupItem } from './ui/toggle-group'
import { SmoothHoverHighlight } from './ui/smooth-hover-highlight'
import { SessionRunningOrb } from './RunningSpinners'
import { SessionSizeDots } from './SessionSizeDots'
import { SessionDeleteButton } from './sidebar/SessionDeleteButton'
import { SessionForkIcon } from './SessionForkIcon'
import { ExternalAgentIcon } from './external-agents/ExternalAgentIcon'
import { sidebarButtonSurface } from './sidebar/sidebar-surface'

const emptySessions: SessionMeta[] = []
const emptyExternalSessions: ExternalAgentSessionSummary[] = []

export function SessionHistoryPopover({
  cwd,
  size = 'icon-sm',
  triggerClassName
}: {
  cwd: string
  size?: ComponentProps<typeof Button>['size']
  triggerClassName?: string
}) {
  const sessions = useSessionsStore((state) => {
    for (const project of state.projects) {
      const worktree = project.worktrees?.find((item) => item.cwd === cwd)
      if (worktree) return worktree.sessions
      if (!project.worktrees && project.cwd === cwd) return project.sessions
    }
    return emptySessions
  })
  const openExisting = useSessionsStore((state) => state.openExisting)
  const openExternalAgentSessionTab = useSessionsStore((state) => state.openExternalAgentSessionTab)
  const deleteSession = useSessionsStore((state) => state.deleteSession)
  const activeId = useSessionsStore((state) => selectActiveSessionId(state))
  const activeTabId = useSessionsStore((state) => state.activeTabId)
  const providers = useExternalAgentsStore((state) => state.providers)
  const externalSessions = useExternalAgentsStore((state) => state.historyByCwd[cwd] ?? emptyExternalSessions)
  const loadHistoryForCwd = useExternalAgentsStore((state) => state.loadHistoryForCwd)
  const t = useT()
  const [open, setOpen] = useState(false)
  const [sourceFilter, setSourceFilter] = useState<'all' | 'pig' | 'external'>('all')
  const [externalLoading, setExternalLoading] = useState(false)
  const [externalError, setExternalError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The listing arrives newest-first, so a fork's parent row is the one above it.
  const rows = useMemo(() => withSessionForks(sessions), [sessions])

  useEffect(() => {
    if (!open) return
    let active = true
    setExternalLoading(true)
    setExternalError(null)
    void loadHistoryForCwd(cwd).then(
      () => {
        if (active) setExternalLoading(false)
      },
      (cause: unknown) => {
        if (active) {
          setExternalError(failureMessage(cause))
          setExternalLoading(false)
        }
      }
    )
    return () => { active = false }
  }, [cwd, loadHistoryForCwd, open])

  const hasExternalProviders = providers.some((p) => p.installed && p.capabilities.listHistory)
  const visiblePiRows = sourceFilter === 'external' ? [] : rows
  const visibleExternalRows = sourceFilter === 'pig' ? [] : externalSessions

  const run = async (session: SessionMeta, action: 'open' | 'delete') => {
    if (pending) return
    setPending(session.id)
    setError(null)
    try {
      if (action === 'open') {
        await openExisting(session)
        setOpen(false)
      } else {
        await deleteSession(session)
      }
    } catch (cause) {
      setError(failureMessage(cause))
    } finally {
      setPending(null)
    }
  }

  const openExternal = async (item: ExternalAgentSessionSummary) => {
    if (pending) return
    const key = externalAgentTabId(item.provider, item.sessionId)
    setPending(key)
    setError(null)
    try {
      await openExternalAgentSessionTab({ ...item, cwd })
      setOpen(false)
    } catch (cause) {
      setError(failureMessage(cause))
    } finally {
      setPending(null)
    }
  }

  const activeHighlightKey = activeTabId?.startsWith('ext:') ? activeTabId : activeId

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={size}
          className={cn('text-muted-foreground', sidebarButtonSurface, triggerClassName)}
          aria-label={t('sessions.history')}
        >
          <History />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={8}
        className="flex max-h-[min(28rem,var(--radix-popover-content-available-height,28rem))] w-96 flex-col gap-1.5 overflow-hidden p-1.5"
      >
        {hasExternalProviders ? (
          <div className="flex shrink-0 items-center justify-between gap-2 px-1 pt-0.5">
            <ToggleGroup
              type="single"
              variant="outline"
              size="xs"
              spacing={0.5}
              value={sourceFilter}
              onValueChange={(value) => { if (value) setSourceFilter(value as 'all' | 'pig' | 'external') }}
            >
              <ToggleGroupItem value="all">{t('externalAgents.historyFilterAll')}</ToggleGroupItem>
              <ToggleGroupItem value="pig">Pig ({rows.length})</ToggleGroupItem>
              <ToggleGroupItem value="external">{t('externalAgents.historyFilterExternal')} ({externalSessions.length})</ToggleGroupItem>
            </ToggleGroup>
            {externalLoading ? <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" /> : null}
          </div>
        ) : null}
        <div className={cn('min-h-0 flex-1 overflow-y-auto', popoverTightScroll)}>
          <SmoothHoverHighlight activeKey={activeHighlightKey} className="flex flex-col gap-0.5">
            {visiblePiRows.length === 0 && visibleExternalRows.length === 0 ? (
              <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                {externalLoading ? t('externalAgents.historyLoading') : t('sessions.historyEmpty')}
              </p>
            ) : (
              <>
                {visiblePiRows.map((row) => (
                  <HistoryRow
                    key={row.id}
                    row={row}
                    active={row.id === activeId}
                    pending={pending}
                    onOpen={() => void run(row, 'open')}
                    onDelete={() => void run(row, 'delete')}
                  />
                ))}
                {visibleExternalRows.map((item) => {
                  const key = externalAgentTabId(item.provider, item.sessionId)
                  const isActive = activeTabId === key
                  return (
                    <div
                      key={key}
                      data-hover-highlight-row
                      data-hover-highlight-active={isActive ? '' : undefined}
                      className="group/session relative flex min-w-0 items-center rounded-md px-1"
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={cn('h-9 min-w-0 flex-1 justify-start gap-2', sidebarButtonSurface)}
                        disabled={pending !== null}
                        onClick={() => void openExternal(item)}
                      >
                        <ExternalAgentIcon provider={item.provider} className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate text-left font-normal">{item.title}</span>
                        {item.updatedAt ? (
                          <span
                            className="w-14 shrink-0 text-right text-[0.7rem] text-muted-foreground tabular-nums"
                            title={new Date(item.updatedAt).toLocaleString()}
                          >
                            {relativeTime(item.updatedAt, t)}
                          </span>
                        ) : null}
                      </Button>
                    </div>
                  )
                })}
              </>
            )}
          </SmoothHoverHighlight>
        </div>
        {error || externalError ? (
          <p role="alert" className="px-2 py-1 text-xs text-destructive">{error || externalError}</p>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

function HistoryRow({
  row,
  active,
  pending,
  onOpen,
  onDelete
}: {
  row: SessionMeta & SessionFork
  active: boolean
  pending: string | null
  onOpen: () => void
  onDelete: () => void
}) {
  const streaming = useSessionsStore((state) => state.runtime[row.id]?.isStreaming ?? false)
  const t = useT()
  const title = sessionTitle(row)
  return (
    <div
      data-hover-highlight-row
      data-hover-highlight-active={active ? '' : undefined}
      className="group/session relative flex min-w-0 items-center rounded-md px-1"
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={cn('h-9 min-w-0 flex-1 justify-start', sidebarButtonSurface)}
        disabled={pending !== null}
        onClick={onOpen}
      >
        {row.forkedFrom ? <SessionForkIcon /> : null}
        <span className="min-w-0 flex-1 truncate text-left font-normal">{title}</span>
        <span className="ml-4 flex shrink-0 items-center gap-2">
          <span
            className="w-14 shrink-0 text-right text-[0.7rem] text-muted-foreground tabular-nums"
            title={new Date(row.modified).toLocaleString()}
          >
            {relativeTime(row.modified, t)}
          </span>
          <SessionSizeDots
            size={row.size}
            className={
              streaming || pending === row.id
                ? 'opacity-0 transition-opacity'
                : 'transition-opacity group-hover/session:opacity-0'
            }
          />
        </span>
      </Button>
      <div className="pointer-events-none absolute right-1 z-10 flex w-12 items-center justify-end">
        {streaming || pending === row.id ? (
          <span className="flex size-6 shrink-0 items-center justify-center">
            <SessionRunningOrb />
          </span>
        ) : (
          <SessionDeleteButton
            ariaLabel={t('sessions.deleteSession', { title })}
            disabled={pending !== null}
            onConfirm={onDelete}
          />
        )}
      </div>
    </div>
  )
}
