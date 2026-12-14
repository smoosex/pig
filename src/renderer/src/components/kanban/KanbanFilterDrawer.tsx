/**
 * Left slide-over filter drawer inside KanbanPage (288px wide, matching BotTaskDrawer chrome):
 * Filter issues by Project, Priority, Status, and Labels without dedicating a permanent sidebar rail.
 */
import { useCallback, useMemo } from 'react'
import { FolderKanban, Inbox, Layers } from 'lucide-react'
import {
  isKanbanActiveStatus,
  KANBAN_DEFAULT_LABELS,
  KANBAN_PRIORITIES,
  KANBAN_STATUSES
} from '../../../../shared/kanban'
import { baseName } from '../../../../shared/paths'
import { useT } from '../../hooks/useT'
import { instantPress } from '../../lib/instant-press'
import { cn } from '../../lib/utils'
import { countActiveKanbanFilters, useKanbanStore } from '../../stores/kanban'
import { useSessionsStore } from '../../stores/sessions'
import { sidebarRowSurface } from '../sidebar/sidebar-surface'
import { Button } from '../ui/button'
import { SlideOverDrawer } from '../ui/slide-over-drawer'
import { KanbanLabelDot, KanbanPriorityIcon, KanbanStatusIcon } from './kanban-icons'

const chipClass = (active: boolean) =>
  cn(
    'inline-flex h-6.5 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring',
    active
      ? 'border-primary/45 bg-primary/14 font-medium text-foreground solid:border-primary/45 solid:bg-primary/12'
      : 'border-glass-border bg-glass-prompt-foreground/4 text-muted-foreground hover:bg-glass-prompt-foreground/8 hover:text-foreground solid:border-border solid:bg-muted/40 solid:hover:bg-accent'
  )

export function KanbanFilterDrawer({ active = true }: { active?: boolean }) {
  const t = useT()
  const drawerOpen = useKanbanStore((s) => s.filterDrawerOpen)
  const open = active && drawerOpen
  const setFilterDrawerOpen = useKanbanStore((s) => s.setFilterDrawerOpen)
  const items = useKanbanStore((s) => s.items)
  const projectScope = useKanbanStore((s) => s.projectScope)
  const priorityFilter = useKanbanStore((s) => s.priorityFilter)
  const labelFilter = useKanbanStore((s) => s.labelFilter)
  const statusFilter = useKanbanStore((s) => s.statusFilter)
  const setProjectScope = useKanbanStore((s) => s.setProjectScope)
  const togglePriorityFilter = useKanbanStore((s) => s.togglePriorityFilter)
  const toggleLabelFilter = useKanbanStore((s) => s.toggleLabelFilter)
  const toggleStatusFilter = useKanbanStore((s) => s.toggleStatusFilter)
  const clearFilters = useKanbanStore((s) => s.clearFilters)
  const projects = useSessionsStore((s) => s.projects)

  const activeFilterCount = countActiveKanbanFilters({
    projectScope,
    priorityFilter,
    labelFilter,
    statusFilter
  })

  const stats = useMemo(() => {
    let allActive = 0
    let unassignedActive = 0
    let unassignedTotal = 0
    const byProject = new Map<string, number>()
    const byProjectTotal = new Map<string, number>()
    const knownLabels = new Map<string, string>()

    for (const preset of KANBAN_DEFAULT_LABELS) {
      knownLabels.set(preset.toLowerCase(), preset)
    }
    for (const item of items) {
      if (item.projectCwd) {
        byProjectTotal.set(item.projectCwd, (byProjectTotal.get(item.projectCwd) ?? 0) + 1)
      } else {
        unassignedTotal += 1
      }
      for (const label of item.labels) {
        const key = label.toLowerCase()
        if (!knownLabels.has(key)) knownLabels.set(key, label)
      }
      if (!isKanbanActiveStatus(item.status)) continue
      allActive += 1
      if (!item.projectCwd) unassignedActive += 1
      else byProject.set(item.projectCwd, (byProject.get(item.projectCwd) ?? 0) + 1)
    }

    const openedWithIssues = projects.filter(
      (project) => byProjectTotal.has(project.cwd) || projectScope === project.cwd
    )
    const openedSet = new Set(projects.map((p) => p.cwd))
    const closedCwds = [...byProjectTotal.keys()].filter((cwd) => !openedSet.has(cwd))

    return {
      allActive,
      unassignedActive,
      unassignedTotal,
      byProject,
      openedWithIssues,
      closedCwds,
      labels: [...knownLabels.values()]
    }
  }, [items, projects, projectScope])

  const close = useCallback(() => setFilterDrawerOpen(false), [setFilterDrawerOpen])

  return (
    <SlideOverDrawer
      open={open}
      onClose={close}
      title={t('kanban.filters')}
      widthClass="w-72"
      drawerKey="kanban-filter-drawer"
      drawerAttrs={{ 'data-kanban-filter-drawer': '' }}
      headerExtra={
        activeFilterCount > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-kanban-clear-filters
            onClick={clearFilters}
            className="h-6 rounded-full px-2 text-[11px] text-muted-foreground hover:text-foreground"
          >
            {t('kanban.clearFilters')}
          </Button>
        ) : null
      }
    >
      <div className="flex flex-col gap-4 p-3">
        {/* Project scope */}
        <section className="flex flex-col gap-0.5">
          <div className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">
            {t('kanban.fields.project')}
          </div>
          <button
            type="button"
            data-kanban-scope="all"
            {...instantPress(() => setProjectScope('all'))}
            className={cn(
              'flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-xs outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring',
              sidebarRowSurface(projectScope === 'all')
            )}
          >
            <Layers className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-medium">{t('kanban.allIssues')}</span>
            {stats.allActive > 0 ? (
              <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">{stats.allActive}</span>
            ) : null}
          </button>

          {stats.unassignedTotal > 0 || projectScope === 'unassigned' ? (
            <button
              type="button"
              data-kanban-scope="unassigned"
              {...instantPress(() => setProjectScope('unassigned'))}
              className={cn(
                'flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-xs outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring',
                sidebarRowSurface(projectScope === 'unassigned')
              )}
            >
              <Inbox className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{t('kanban.unassigned')}</span>
              {stats.unassignedActive > 0 ? (
                <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">{stats.unassignedActive}</span>
              ) : null}
            </button>
          ) : null}

          {stats.openedWithIssues.map((project) => {
            const count = stats.byProject.get(project.cwd) ?? 0
            return (
              <button
                key={project.cwd}
                type="button"
                data-kanban-scope={project.cwd}
                {...instantPress(() => setProjectScope(project.cwd))}
                className={cn(
                  'flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-xs outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring',
                  sidebarRowSurface(projectScope === project.cwd)
                )}
                title={project.cwd}
              >
                <FolderKanban className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
                {count > 0 ? (
                  <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">{count}</span>
                ) : null}
              </button>
            )
          })}

          {stats.closedCwds.map((cwd) => {
            const count = stats.byProject.get(cwd) ?? 0
            return (
              <button
                key={cwd}
                type="button"
                data-kanban-scope={cwd}
                {...instantPress(() => setProjectScope(cwd))}
                className={cn(
                  'flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-xs text-muted-foreground outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring',
                  sidebarRowSurface(projectScope === cwd)
                )}
                title={cwd}
              >
                <FolderKanban className="size-3.5 shrink-0 opacity-60" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{baseName(cwd)}</span>
                <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px]">
                  {t('kanban.unopenedProject')}
                </span>
                {count > 0 ? (
                  <span className="shrink-0 tabular-nums text-[11px]">{count}</span>
                ) : null}
              </button>
            )
          })}
        </section>

        {/* Priority */}
        <section className="flex flex-col gap-1.5">
          <div className="px-2 text-[11px] font-medium text-muted-foreground">
            {t('kanban.fields.priority')}
          </div>
          <div className="flex flex-wrap gap-1.5 px-1">
            {KANBAN_PRIORITIES.map((priority) => {
              const selected = priorityFilter.includes(priority)
              return (
                <button
                  key={priority}
                  type="button"
                  data-kanban-filter-priority={priority}
                  aria-pressed={selected}
                  onClick={() => togglePriorityFilter(priority)}
                  className={chipClass(selected)}
                >
                  <KanbanPriorityIcon priority={priority} className="size-3" />
                  <span>{t(`kanban.priority.${priority}`)}</span>
                </button>
              )
            })}
          </div>
        </section>

        {/* Status */}
        <section className="flex flex-col gap-1.5">
          <div className="px-2 text-[11px] font-medium text-muted-foreground">
            {t('kanban.fields.status')}
          </div>
          <div className="flex flex-wrap gap-1.5 px-1">
            {KANBAN_STATUSES.map((status) => {
              const selected = statusFilter.includes(status)
              return (
                <button
                  key={status}
                  type="button"
                  data-kanban-filter-status={status}
                  aria-pressed={selected}
                  onClick={() => toggleStatusFilter(status)}
                  className={chipClass(selected)}
                >
                  <KanbanStatusIcon status={status} className="size-3" />
                  <span>{t(`kanban.status.${status}`)}</span>
                </button>
              )
            })}
          </div>
        </section>

        {/* Labels */}
        {stats.labels.length > 0 ? (
          <section className="flex flex-col gap-1.5">
            <div className="px-2 text-[11px] font-medium text-muted-foreground">
              {t('kanban.fields.labels')}
            </div>
            <div className="flex flex-wrap gap-1.5 px-1">
              {stats.labels.map((label) => {
                const lower = label.toLowerCase()
                const selected = labelFilter.some((item) => item.toLowerCase() === lower)
                return (
                  <button
                    key={label}
                    type="button"
                    data-kanban-filter-label={label}
                    aria-pressed={selected}
                    onClick={() => toggleLabelFilter(label)}
                    className={chipClass(selected)}
                  >
                    <KanbanLabelDot label={label} />
                    <span className="max-w-36 truncate">{label}</span>
                  </button>
                )
              })}
            </div>
          </section>
        ) : null}
      </div>
    </SlideOverDrawer>
  )
}
