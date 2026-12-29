/**
 * Full-window Kanban stage sibling of Workspace and Bot:
 * - No permanent left sidebar; top-left leading header shares `[Workspace | Board | Bot]`
 *   followed by the Kanban-specific `[Filter Drawer]` orb button.
 * - Retained via `<Activity>` in App so Workspace <-> Kanban <-> Bot transitions stay instant.
 */
import { memo, useEffect, useMemo } from 'react'
import { ListFilter } from 'lucide-react'
import { baseName } from '../../../../shared/paths'
import { useT } from '../../hooks/useT'
import type { AppStage } from '../../lib/radial-reveal'
import { cn } from '../../lib/utils'
import { TITLEBAR_LEADING_INSET, TITLEBAR_TRAILING_INSET } from '../../lib/platform'
import { countActiveKanbanFilters, useKanbanStore } from '../../stores/kanban'
import { useSessionsStore } from '../../stores/sessions'
import { StageSwitcher } from '../StageSwitcher'
import { glassOrbIconButton, glassOrbSlot } from '../sidebar/sidebar-surface'
import { StageTooltip, TooltipContent } from '../ui/tooltip'
import type { KanbanCardCallbacks } from './KanbanCard'
import { KanbanFilterDrawer } from './KanbanFilterDrawer'
import { KanbanHeader } from './KanbanHeader'
import { KanbanView } from './KanbanView'

export const KanbanPage = memo(function KanbanPage({
  active = false,
  revealing = false,
  onSelectStage,
  callbacks
}: {
  active?: boolean
  revealing?: boolean
  onSelectStage: (stage: AppStage) => void
  callbacks: KanbanCardCallbacks
}) {
  const t = useT()
  const filterDrawerOpen = useKanbanStore((s) => s.filterDrawerOpen)
  const toggleFilterDrawer = useKanbanStore((s) => s.toggleFilterDrawer)
  const projectScope = useKanbanStore((s) => s.projectScope)
  const priorityFilter = useKanbanStore((s) => s.priorityFilter)
  const labelFilter = useKanbanStore((s) => s.labelFilter)
  const statusFilter = useKanbanStore((s) => s.statusFilter)
  const dialogOpen = useKanbanStore((s) => s.dialog !== null || s.deleteConfirmNumber !== null)
  const projects = useSessionsStore((s) => s.projects)

  const visible = active
  const rendered = visible || revealing
  const activeFilterCount = countActiveKanbanFilters({
    projectScope,
    priorityFilter,
    labelFilter,
    statusFilter
  })

  const filterSummary = useMemo(() => {
    const parts: string[] = []
    if (projectScope === 'unassigned') parts.push(t('kanban.unassigned'))
    else if (projectScope !== 'all') {
      const proj = projects.find((p) => p.cwd === projectScope)
      parts.push(proj?.name ?? baseName(projectScope))
    }
    for (const p of priorityFilter) parts.push(t(`kanban.priority.${p}`))
    for (const s of statusFilter) parts.push(t(`kanban.status.${s}`))
    for (const l of labelFilter) parts.push(l)
    return parts.join(' · ')
  }, [projectScope, priorityFilter, statusFilter, labelFilter, projects, t])

  // Esc inside Kanban (when no dialog/drawer/input owns focus) returns to Workspace, mirroring BotPage.
  useEffect(() => {
    if (!visible || filterDrawerOpen || dialogOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return
      }
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      event.preventDefault()
      onSelectStage('workspace')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [visible, filterDrawerOpen, dialogOpen, onSelectStage])

  return (
    <div
      data-kanban-page
      data-stage-overlay={visible ? '' : undefined}
      inert={!visible && !revealing}
      aria-hidden={!visible}
      className={cn('h-full min-h-0 flex-1 flex-col', rendered ? 'flex' : 'hidden', revealing && 'absolute inset-0')}
    >
      <header
        data-kanban-header
        className={cn('drag relative flex h-10 shrink-0 items-center justify-between', TITLEBAR_LEADING_INSET, TITLEBAR_TRAILING_INSET)}
      >
        <div data-header-leading className="flex h-full shrink-0 items-center gap-1">
          <StageSwitcher activeStage="kanban" visible={visible} onSelectStage={onSelectStage} />
          <span aria-hidden="true" className="mx-1 h-3.5 w-px shrink-0 bg-glass-card-border solid:bg-border/80" />
          <div className={glassOrbSlot}>
            <StageTooltip
              active={visible}
              content={
                <TooltipContent side="bottom" align="start">
                  <span>{t('kanban.filterIssues')}</span>
                  {activeFilterCount > 0 ? (
                    <span className="ml-1.5 opacity-75">· {activeFilterCount}</span>
                  ) : null}
                </TooltipContent>
              }
            >
              <button
                type="button"
                data-kanban-filter-trigger
                data-kanban-filter-active={activeFilterCount > 0 ? '' : undefined}
                aria-label={t('kanban.filterIssues')}
                aria-expanded={filterDrawerOpen}
                onClick={toggleFilterDrawer}
                className={cn(
                  'no-drag',
                  glassOrbIconButton,
                  activeFilterCount > 0
                    ? 'bg-primary text-primary-foreground shadow-[0_1px_6px_color-mix(in_srgb,var(--primary)_40%,transparent)] solid:bg-primary/14 solid:text-primary solid:hover:bg-primary/20 solid:ring-1 solid:ring-primary/30 solid:shadow-none'
                    : filterDrawerOpen
                      ? 'text-primary ring-1 ring-primary/45 solid:bg-sidebar-accent solid:text-primary solid:ring-0'
                      : 'solid:text-muted-foreground solid:hover:text-foreground'
                )}
              >
                <ListFilter />
              </button>
            </StageTooltip>
          </div>
        </div>

        {filterSummary ? (
          <div className="pointer-events-none absolute inset-x-52 flex items-center justify-center">
            <span className="truncate text-xs font-medium text-muted-foreground">{filterSummary}</span>
          </div>
        ) : null}

        <div data-header-trailing className="flex h-full shrink-0 items-center gap-1 pl-2">
          <KanbanHeader active={visible} />
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1">
        <div
          data-content-surface
          data-image-preview-surface
          className="relative m-2 mt-0 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-glass-content-background bg-(image:--glass-content-sheen) shadow-glass-content ring-1 ring-glass-content-border solid:bg-chat-background solid:bg-none solid:shadow-md solid:ring-0"
        >
          <div
            data-kanban-stage
            data-content-inner
            data-overlay-clip={visible && filterDrawerOpen ? 'left' : undefined}
            className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          >
            <KanbanView callbacks={callbacks} />
          </div>
        </div>

        <KanbanFilterDrawer active={visible} />
      </div>
    </div>
  )
})
