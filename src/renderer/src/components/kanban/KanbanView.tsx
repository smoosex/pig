/**
 * Main Kanban surface inside `KanbanPage`:
 * - Multi-column drag-and-drop Board view (`@dnd-kit/core` + `@dnd-kit/sortable`) with progressive
 *   column windowing and a collapsible right-hand "Hidden columns" rail
 * - Compact status-grouped List view with inline status switching
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent
} from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Copy,
  EyeOff,
  FolderKanban,
  Link2,
  ListTodo,
  MessageSquarePlus,
  Plus,
  RotateCw
} from 'lucide-react'
import { toast } from 'sonner'
import { isBotTaskActive } from '../../../../shared/bot'
import {
  KANBAN_STATUSES,
  type KanbanIssue,
  type KanbanStatus
} from '../../../../shared/kanban'
import { baseName } from '../../../../shared/paths'
import { useT } from '../../hooks/useT'
import { failureMessage } from '../../lib/ipc-error'
import { cn } from '../../lib/utils'
import { useBotStore } from '../../stores/bot'
import { countActiveKanbanFilters, useKanbanStore } from '../../stores/kanban'
import { useSessionsStore } from '../../stores/sessions'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../ui/empty'
import { ScrollArea } from '../ui/scroll-area'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { KanbanCardView, SortableKanbanCard, type KanbanCardCallbacks } from './KanbanCard'
import { computeDropSortOrder, kanbanCollisionDetection } from './kanban-dnd'
import { KanbanLabelDot, KanbanPriorityIcon, KanbanStatusIcon } from './kanban-icons'
import { KanbanIssueContextMenu } from './KanbanIssueContextMenu'

const PRIORITY_WEIGHT = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 } as const
const COLUMN_PAGE_SIZE = 30

function sortColumnIssues(list: KanbanIssue[]): KanbanIssue[] {
  return [...list].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder
    const prio = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]
    if (prio !== 0) return prio
    return b.number - a.number
  })
}

function issueBotMeta(
  issue: KanbanIssue,
  botTaskRunningById: ReadonlyMap<string, boolean>
): { hasRunningBotTask: boolean; linkedBotCount: number } {
  let hasRunningBotTask = false
  let linkedBotCount = 0
  for (const id of issue.linkedBotTaskIds) {
    const running = botTaskRunningById.get(id)
    if (running === undefined) continue
    linkedBotCount += 1
    if (running) hasRunningBotTask = true
  }
  return { hasRunningBotTask, linkedBotCount }
}

const KanbanColumn = memo(function KanbanColumn({
  status,
  issues,
  projectNames,
  botTaskRunningById,
  showProjectBadge,
  callbacks,
  onQuickCreate,
  onHideColumn
}: {
  status: KanbanStatus
  issues: KanbanIssue[]
  projectNames: ReadonlyMap<string, string>
  botTaskRunningById: ReadonlyMap<string, boolean>
  showProjectBadge: boolean
  callbacks: KanbanCardCallbacks
  onQuickCreate: (status: KanbanStatus) => void
  onHideColumn?: () => void
}) {
  const t = useT()
  const { setNodeRef, isOver } = useDroppable({
    id: `column:${status}`,
    data: { type: 'column', status }
  })
  const [visibleLimit, setVisibleLimit] = useState(COLUMN_PAGE_SIZE)
  const sentinelRef = useRef<HTMLDivElement | null>(null)

  const visibleIssues = issues.length > visibleLimit ? issues.slice(0, visibleLimit) : issues
  const remaining = issues.length - visibleIssues.length

  useEffect(() => {
    if (remaining <= 0) return
    const el = sentinelRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleLimit((prev) => prev + COLUMN_PAGE_SIZE)
        }
      },
      { rootMargin: '200px 0px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [remaining])

  const sortableIds = useMemo(() => visibleIssues.map((item) => `issue:${item.number}`), [visibleIssues])

  return (
    <div
      ref={setNodeRef}
      data-kanban-column={status}
      className={cn(
        'group/kanban-col flex h-full w-72 min-w-68 shrink-0 flex-col rounded-xl border border-transparent bg-glass-prompt-foreground/4 transition-colors solid:bg-muted/35',
        isOver && 'border-primary/35 bg-primary/6 solid:bg-accent/50'
      )}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 px-3">
        <KanbanStatusIcon status={status} className="size-3.5" />
        <span className="text-xs font-medium text-foreground">{t(`kanban.status.${status}`)}</span>
        <span className="rounded-full bg-glass-prompt-foreground/8 px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground solid:bg-muted">
          {issues.length}
        </span>
        <div className="ml-auto flex items-center gap-0.5">
          {onHideColumn ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('kanban.hideColumn')}
                  onClick={onHideColumn}
                  className="size-6 text-muted-foreground opacity-0 transition-opacity group-hover/kanban-col:opacity-100 focus-visible:opacity-100 hover:text-foreground motion-reduce:transition-none"
                >
                  <EyeOff className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">{t('kanban.hideColumn')}</TooltipContent>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`${t('kanban.newIssue')} (${t(`kanban.status.${status}`)})`}
                onClick={() => onQuickCreate(status)}
                className="size-6 text-muted-foreground hover:text-foreground"
              >
                <Plus className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{t('kanban.newIssue')}</TooltipContent>
          </Tooltip>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1 px-2 pb-2">
        <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
          <div className="flex min-h-16 flex-col gap-2">
            {visibleIssues.length > 0 ? (
              <>
                {visibleIssues.map((issue) => {
                  const botMeta = issueBotMeta(issue, botTaskRunningById)
                  return (
                    <SortableKanbanCard
                      key={issue.id}
                      issue={issue}
                      projectName={issue.projectCwd ? (projectNames.get(issue.projectCwd) ?? null) : null}
                      showProjectBadge={showProjectBadge}
                      hasRunningBotTask={botMeta.hasRunningBotTask}
                      linkedBotCount={botMeta.linkedBotCount}
                      callbacks={callbacks}
                    />
                  )
                })}
                {remaining > 0 ? (
                  <div ref={sentinelRef} className="pt-1">
                    <button
                      type="button"
                      onClick={() => setVisibleLimit((prev) => prev + COLUMN_PAGE_SIZE)}
                      className="flex h-8 w-full items-center justify-center rounded-lg border border-dashed border-glass-border/70 text-[11px] text-muted-foreground transition-colors hover:bg-glass-prompt-foreground/6 hover:text-foreground solid:border-border solid:hover:bg-accent/50"
                    >
                      {t('kanban.showMore', { count: remaining })}
                    </button>
                  </div>
                ) : null}
              </>
            ) : (
              <div className="flex h-20 items-center justify-center rounded-lg border border-dashed border-glass-border/60 text-[11px] text-muted-foreground/70 solid:border-border/60">
                {t('kanban.columnEmpty')}
              </div>
            )}
          </div>
        </SortableContext>
      </ScrollArea>
    </div>
  )
})

/** Single collapsed column pill inside right-side "Hidden columns" rail — clickable to expand AND droppable. */
function HiddenColumnPill({
  status,
  count,
  onExpand
}: {
  status: KanbanStatus
  count: number
  onExpand: () => void
}) {
  const t = useT()
  const { setNodeRef, isOver } = useDroppable({
    id: `column:${status}`,
    data: { type: 'column', status }
  })

  return (
    <button
      ref={setNodeRef}
      type="button"
      data-kanban-hidden-column={status}
      onClick={onExpand}
      className={cn(
        'flex h-9 w-full items-center gap-2 rounded-lg border border-transparent bg-glass-prompt-foreground/4 px-3 text-left text-xs text-muted-foreground transition-colors outline-none hover:bg-glass-prompt-foreground/8 hover:text-foreground focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring solid:bg-muted/35 solid:hover:bg-accent/60',
        isOver && 'border-primary/40 bg-primary/10 text-foreground solid:bg-accent'
      )}
    >
      <KanbanStatusIcon status={status} className="size-3.5" />
      <span className="min-w-0 flex-1 truncate font-medium">{t(`kanban.status.${status}`)}</span>
      <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">{count}</span>
    </button>
  )
}

function HiddenColumnsRail({
  statuses,
  groupedByStatus,
  onExpand
}: {
  statuses: readonly KanbanStatus[]
  groupedByStatus: ReadonlyMap<KanbanStatus, KanbanIssue[]>
  onExpand: (status: KanbanStatus) => void
}) {
  const t = useT()
  return (
    <div className="flex w-52 shrink-0 flex-col gap-1.5 pt-1 pr-1">
      <div className="px-2 pb-0.5 text-xs font-medium text-muted-foreground">
        {t('kanban.hiddenColumns')}
      </div>
      {statuses.map((status) => (
        <HiddenColumnPill
          key={status}
          status={status}
          count={groupedByStatus.get(status)?.length ?? 0}
          onExpand={() => onExpand(status)}
        />
      ))}
    </div>
  )
}

export const KanbanView = memo(function KanbanView({ callbacks }: { callbacks: KanbanCardCallbacks }) {
  const t = useT()
  const loaded = useKanbanStore((s) => s.loaded)
  const loading = useKanbanStore((s) => s.loading)
  const error = useKanbanStore((s) => s.error)
  const items = useKanbanStore((s) => s.items)
  const viewMode = useKanbanStore((s) => s.viewMode)
  const projectScope = useKanbanStore((s) => s.projectScope)
  const priorityFilter = useKanbanStore((s) => s.priorityFilter)
  const labelFilter = useKanbanStore((s) => s.labelFilter)
  const statusFilter = useKanbanStore((s) => s.statusFilter)
  const searchQuery = useKanbanStore((s) => s.searchQuery)
  const hiddenStatuses = useKanbanStore((s) => s.hiddenStatuses)
  const setColumnHidden = useKanbanStore((s) => s.setColumnHidden)
  const clearFilters = useKanbanStore((s) => s.clearFilters)
  const openCreateDialog = useKanbanStore((s) => s.openCreateDialog)
  const openIssueDialog = useKanbanStore((s) => s.openIssueDialog)
  const updateIssue = useKanbanStore((s) => s.updateIssue)

  const projects = useSessionsStore((s) => s.projects)
  const botTasks = useBotStore((s) => s.tasks)
  const projectNames = useMemo(() => new Map(projects.map((p) => [p.cwd, p.name])), [projects])
  const botTaskRunningById = useMemo(
    () => new Map(botTasks.map((task) => [task.taskId, isBotTaskActive(task.status)])),
    [botTasks]
  )

  const [activeDragNumber, setActiveDragNumber] = useState<number | null>(null)
  const [listPeekStatuses, setListPeekStatuses] = useState<Record<string, boolean>>({})

  useEffect(() => {
    if (!loaded && !loading) {
      void useKanbanStore.getState().init()
    }
  }, [loaded, loading])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  )

  const hasActiveFilters =
    countActiveKanbanFilters({ projectScope, priorityFilter, labelFilter, statusFilter }) > 0

  const scopedFilteredAllStatuses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const numNeedle = q.startsWith('#') ? Number(q.slice(1)) : Number(q)
    const prioritySet = priorityFilter.length > 0 ? new Set(priorityFilter) : null
    const statusSet = statusFilter.length > 0 ? new Set(statusFilter) : null
    const labelSet = labelFilter.length > 0 ? new Set(labelFilter.map((l) => l.toLowerCase())) : null

    return items.filter((item) => {
      if (projectScope === 'unassigned' && item.projectCwd !== null) return false
      if (projectScope !== 'all' && projectScope !== 'unassigned' && item.projectCwd !== projectScope) {
        return false
      }
      if (prioritySet && !prioritySet.has(item.priority)) return false
      if (statusSet && !statusSet.has(item.status)) return false
      if (labelSet && !item.labels.some((l) => labelSet.has(l.toLowerCase()))) return false
      if (q) {
        if (Number.isSafeInteger(numNeedle) && item.number === numNeedle) return true
        const projName = item.projectCwd ? (projectNames.get(item.projectCwd) ?? baseName(item.projectCwd)) : ''
        const matched = [
          `#${item.number}`,
          item.title,
          item.description,
          projName,
          ...item.labels
        ].some((field) => field.toLowerCase().includes(q))
        if (!matched) return false
      }
      return true
    })
  }, [items, projectScope, priorityFilter, statusFilter, labelFilter, searchQuery, projectNames])

  const groupedByStatus = useMemo(() => {
    const map = new Map<KanbanStatus, KanbanIssue[]>()
    for (const status of KANBAN_STATUSES) map.set(status, [])
    for (const issue of scopedFilteredAllStatuses) {
      map.get(issue.status)?.push(issue)
    }
    for (const [status, list] of map) {
      map.set(status, sortColumnIssues(list))
    }
    return map
  }, [scopedFilteredAllStatuses])

  const hiddenSet = useMemo(() => new Set(hiddenStatuses), [hiddenStatuses])
  const visibleStatuses = useMemo(() => {
    if (statusFilter.length > 0) {
      const selected = new Set(statusFilter)
      return KANBAN_STATUSES.filter((s) => selected.has(s))
    }
    return KANBAN_STATUSES.filter((s) => !hiddenSet.has(s))
  }, [hiddenSet, statusFilter])
  const orderedHiddenStatuses = useMemo(
    () => (statusFilter.length > 0 ? [] : KANBAN_STATUSES.filter((s) => hiddenSet.has(s))),
    [hiddenSet, statusFilter.length]
  )

  const activeDragIssue = useMemo(
    () => (activeDragNumber != null ? items.find((i) => i.number === activeDragNumber) ?? null : null),
    [activeDragNumber, items]
  )

  const handleQuickCreate = useCallback(
    (colStatus: KanbanStatus) => openCreateDialog({ status: colStatus }),
    [openCreateDialog]
  )

  const handleDragStart = (event: DragStartEvent) => {
    const raw = String(event.active.id)
    if (raw.startsWith('issue:')) {
      setActiveDragNumber(Number(raw.slice(6)))
    }
  }

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDragNumber(null)
    const { active, over } = event
    if (!over) return
    const activeId = String(active.id)
    if (!activeId.startsWith('issue:')) return
    const draggedNumber = Number(activeId.slice(6))
    const dragged = items.find((i) => i.number === draggedNumber)
    if (!dragged) return

    const overId = String(over.id)
    let targetStatus: KanbanStatus | null = null
    let overIssueNumber: number | null = null

    if (overId.startsWith('column:')) {
      targetStatus = overId.slice(7) as KanbanStatus
    } else if (overId.startsWith('issue:')) {
      overIssueNumber = Number(overId.slice(6))
      const overIssue = items.find((i) => i.number === overIssueNumber)
      if (overIssue) targetStatus = overIssue.status
    }
    if (!targetStatus) return
    if (overIssueNumber === draggedNumber && targetStatus === dragged.status) return

    const nextSortOrder = computeDropSortOrder(
      groupedByStatus.get(targetStatus) ?? [],
      dragged,
      targetStatus,
      overIssueNumber
    )

    void updateIssue({
      number: draggedNumber,
      status: targetStatus,
      sortOrder: nextSortOrder
    }).catch((err) => toast.error(failureMessage(err)))
  }

  if (error) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <Empty>
          <EmptyDescription role="alert">
            {t('kanban.loadFailed', { error })}
          </EmptyDescription>
          <Button variant="outline" size="xs" onClick={() => void useKanbanStore.getState().init()}>
            <RotateCw data-icon="inline-start" />
            {t('common.retry')}
          </Button>
        </Empty>
      </div>
    )
  }

  const boardHasZeroItems = loaded && items.length === 0 && !searchQuery.trim() && !hasActiveFilters
  if (boardHasZeroItems) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ListTodo />
            </EmptyMedia>
            <EmptyTitle>{t('kanban.emptyTitle')}</EmptyTitle>
            <EmptyDescription>{t('kanban.emptyDescription')}</EmptyDescription>
          </EmptyHeader>
          <Button size="sm" onClick={() => openCreateDialog()}>
            <Plus data-icon="inline-start" />
            {t('kanban.newIssue')}
          </Button>
        </Empty>
      </div>
    )
  }

  const showProjectBadge = projectScope === 'all'

  if (viewMode === 'list') {
    if (scopedFilteredAllStatuses.length === 0) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-xs text-muted-foreground">
          <span>{t('kanban.noMatches')}</span>
          {hasActiveFilters ? (
            <Button variant="ghost" size="xs" onClick={clearFilters}>
              {t('kanban.clearFilters')}
            </Button>
          ) : null}
        </div>
      )
    }

    const renderListRows = (list: KanbanIssue[]) => (
      <div className="overflow-hidden rounded-xl border border-glass-card-border bg-glass-pane-background/60 divide-y divide-glass-border/50 solid:border-border solid:bg-card solid:divide-border">
        {list.map((issue) => {
          const linkCount = issue.linkedSessions.length + issue.linkedBotTaskIds.length
          const projLabel = issue.projectCwd
            ? (projectNames.get(issue.projectCwd) ?? baseName(issue.projectCwd))
            : t('kanban.unassigned')
          return (
            <KanbanIssueContextMenu key={issue.id} issue={issue}>
              <div
                data-kanban-list-row={issue.number}
                onClick={() => openIssueDialog(issue.number)}
                className="group/kanban-row flex h-9 cursor-pointer items-center gap-2.5 px-3 text-xs transition-colors [content-visibility:auto] [contain-intrinsic-size:auto_36px] hover:bg-glass-prompt-foreground/6 data-[state=open]:bg-glass-prompt-foreground/6 solid:hover:bg-accent/50 solid:data-[state=open]:bg-accent/50"
              >
                <div onClick={(e) => e.stopPropagation()}>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={t('kanban.fields.status')}
                        className="flex size-5 items-center justify-center rounded hover:bg-glass-prompt-foreground/10 solid:hover:bg-accent"
                      >
                        <KanbanStatusIcon status={issue.status} className="size-3.5" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="start"
                      className={cn('max-h-52 min-w-40 overflow-y-auto overscroll-contain')}
                    >
                      <DropdownMenuRadioGroup
                        value={issue.status}
                        onValueChange={(next) => {
                          void updateIssue({ number: issue.number, status: next as KanbanStatus })
                            .catch((err) => toast.error(failureMessage(err)))
                        }}
                      >
                        {KANBAN_STATUSES.map((s) => (
                          <DropdownMenuRadioItem key={s} value={s}>
                            <KanbanStatusIcon status={s} className="size-3.5" />
                            <span>{t(`kanban.status.${s}`)}</span>
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                <KanbanPriorityIcon priority={issue.priority} className="size-3.5" />
                <span className="w-10 shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                  #{issue.number}
                </span>
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate font-medium text-foreground',
                    issue.status === 'canceled' && 'text-muted-foreground line-through'
                  )}
                >
                  {issue.title}
                </span>

                {issue.labels.slice(0, 3).map((label) => (
                  <span
                    key={label}
                    className="hidden max-w-28 shrink-0 items-center gap-1 truncate rounded-full border border-glass-border bg-glass-prompt-foreground/4 px-2 py-0.5 text-[10px] text-foreground/85 sm:inline-flex solid:border-border/80 solid:bg-muted/40"
                  >
                    <KanbanLabelDot label={label} />
                    <span className="truncate">{label}</span>
                  </span>
                ))}

                {showProjectBadge ? (
                  <span className="inline-flex max-w-32 shrink-0 items-center gap-1 truncate text-[11px] text-muted-foreground">
                    {issue.projectCwd ? <FolderKanban className="size-3 shrink-0" /> : null}
                    <span className="truncate">{projLabel}</span>
                  </span>
                ) : null}

                {linkCount > 0 ? (
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] tabular-nums text-muted-foreground">
                    <Link2 className="size-3" />
                    {linkCount}
                  </span>
                ) : null}

                <div
                  className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/kanban-row:opacity-100 focus-within:opacity-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('kanban.copyIssue')}
                    title={t('kanban.copyIssue')}
                    onClick={() => {
                      void useKanbanStore
                        .getState()
                        .copyIssue(issue.number)
                        .then(
                          () => toast.success(t('kanban.copiedIssue')),
                          (err) => toast.error(failureMessage(err))
                        )
                    }}
                    className="size-6 text-muted-foreground hover:text-foreground"
                  >
                    <Copy className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('kanban.startInSession')}
                    title={t('kanban.startInSession')}
                    onClick={() => callbacks.onStartInSession(issue)}
                    className="size-6 text-muted-foreground hover:text-foreground"
                  >
                    <MessageSquarePlus className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('kanban.sendToBot')}
                    title={t('kanban.sendToBot')}
                    onClick={() => callbacks.onSendToBot(issue)}
                    className="size-6 text-muted-foreground hover:text-foreground"
                  >
                    <Bot className="size-3.5" />
                  </Button>
                </div>
              </div>
            </KanbanIssueContextMenu>
          )
        })}
      </div>
    )

    return (
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4">
          {visibleStatuses.map((status) => {
            const list = groupedByStatus.get(status) ?? []
            if (list.length === 0) return null
            return (
              <section key={status} className="group/kanban-list-sec flex flex-col gap-1">
                <header className="flex items-center gap-2 px-2 py-1 text-xs font-medium text-muted-foreground">
                  <KanbanStatusIcon status={status} className="size-3.5" />
                  <span className="text-foreground">{t(`kanban.status.${status}`)}</span>
                  <span className="tabular-nums text-[11px]">{list.length}</span>
                  <div className="ml-auto flex items-center gap-0.5">
                    {statusFilter.length === 0 ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={t('kanban.hideColumn')}
                            onClick={() => setColumnHidden(status, true)}
                            className="size-6 text-muted-foreground opacity-0 transition-opacity group-hover/kanban-list-sec:opacity-100 focus-visible:opacity-100 hover:text-foreground motion-reduce:transition-none"
                          >
                            <EyeOff className="size-3.5" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="top">{t('kanban.hideColumn')}</TooltipContent>
                      </Tooltip>
                    ) : null}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t('kanban.newIssue')}
                      onClick={() => openCreateDialog({ status })}
                      className="size-6 text-muted-foreground hover:text-foreground"
                    >
                      <Plus className="size-3.5" />
                    </Button>
                  </div>
                </header>
                {renderListRows(list)}
              </section>
            )
          })}

          {orderedHiddenStatuses.map((status) => {
            const list = groupedByStatus.get(status) ?? []
            if (list.length === 0) return null
            const peeked = Boolean(listPeekStatuses[status])
            return (
              <section key={status} className="flex flex-col gap-1 pt-1">
                <button
                  type="button"
                  onClick={() =>
                    setListPeekStatuses((prev) => ({ ...prev, [status]: !prev[status] }))
                  }
                  className="flex w-fit items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  {peeked ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                  <KanbanStatusIcon status={status} className="size-3.5" />
                  <span>{t(`kanban.status.${status}`)}</span>
                  <span className="tabular-nums text-[11px]">{list.length}</span>
                </button>
                {peeked ? renderListRows(list) : null}
              </section>
            )
          })}
        </div>
      </ScrollArea>
    )
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={kanbanCollisionDetection}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveDragNumber(null)}
    >
      <div className="flex min-h-0 min-w-0 flex-1 gap-3 overflow-x-auto p-3">
        {visibleStatuses.map((status) => (
          <KanbanColumn
            key={status}
            status={status}
            issues={groupedByStatus.get(status) ?? []}
            projectNames={projectNames}
            botTaskRunningById={botTaskRunningById}
            showProjectBadge={showProjectBadge}
            callbacks={callbacks}
            onQuickCreate={handleQuickCreate}
            onHideColumn={statusFilter.length === 0 ? () => setColumnHidden(status, true) : undefined}
          />
        ))}

        {orderedHiddenStatuses.length > 0 ? (
          <HiddenColumnsRail
            statuses={orderedHiddenStatuses}
            groupedByStatus={groupedByStatus}
            onExpand={(status) => setColumnHidden(status, false)}
          />
        ) : null}
      </div>

      <DragOverlay dropAnimation={null} className="pointer-events-none">
        {activeDragIssue ? (
          <div className="w-68">
            <KanbanCardView
              issue={activeDragIssue}
              projectName={
                activeDragIssue.projectCwd
                  ? (projectNames.get(activeDragIssue.projectCwd) ?? null)
                  : null
              }
              showProjectBadge={showProjectBadge}
              {...issueBotMeta(activeDragIssue, botTaskRunningById)}
              overlay
              callbacks={callbacks}
            />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  )
})
