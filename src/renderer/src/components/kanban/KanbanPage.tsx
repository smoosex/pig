/**
 * Full-window Kanban stage sibling of Workspace and Bot:
 * - No permanent left sidebar; top-left leading slots align pixel-for-pixel with Workspace and Bot:
 *   [Back to Workspace] [Filter Drawer] | [BotOrbButton]
 * - Retained via `<Activity>` in App so Workspace <-> Kanban <-> Bot transitions stay instant.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { ArrowLeft, ListFilter } from 'lucide-react'
import { baseName } from '../../../../shared/paths'
import { useT } from '../../hooks/useT'
import { instantPress } from '../../lib/instant-press'
import { clearStageAnchor, registerStageAnchor } from '../../lib/radial-reveal'
import { cn } from '../../lib/utils'
import { TITLEBAR_LEADING_INSET, TITLEBAR_TRAILING_INSET } from '../../lib/platform'
import { countActiveKanbanFilters, useKanbanStore } from '../../stores/kanban'
import { useSessionsStore } from '../../stores/sessions'
import { BotOrbButton } from '../bot/BotOrbButton'
import { ShortcutKbd } from '../ShortcutKbd'
import { glassOrbIconButton, glassOrbSlot } from '../sidebar/sidebar-surface'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import type { KanbanCardCallbacks } from './KanbanCard'
import { KanbanFilterDrawer } from './KanbanFilterDrawer'
import { KanbanHeader } from './KanbanHeader'
import { KanbanView } from './KanbanView'

export const KanbanPage = memo(function KanbanPage({
  active = false,
  revealing = false,
  onBackToWorkspace,
  callbacks
}: {
  active?: boolean
  revealing?: boolean
  onBackToWorkspace: (originEl?: HTMLElement | null) => void
  callbacks: KanbanCardCallbacks
}) {
  const t = useT()
  const backBtnRef = useRef<HTMLButtonElement | null>(null)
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

  const handleBack = useCallback(() => {
    onBackToWorkspace(backBtnRef.current)
  }, [onBackToWorkspace])

  useLayoutEffect(() => {
    if (!visible) return
    const el = backBtnRef.current
    registerStageAnchor('kanban', el)
    return () => clearStageAnchor('kanban', el)
  }, [visible])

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
      handleBack()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [visible, filterDrawerOpen, dialogOpen, handleBack])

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
        {/* Mirror Workspace/Bot [Slot 1, Slot 2, divider, BotOrbButton] so orbs stay pixel-aligned across all 3 stages */}
        <div data-header-leading className="flex h-full shrink-0 items-center gap-1">
          <div className={glassOrbSlot}>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  ref={backBtnRef}
                  type="button"
                  data-kanban-back
                  aria-label={t('kanban.closeBoard')}
                  {...instantPress(handleBack)}
                  className={cn('no-drag', glassOrbIconButton, 'solid:text-muted-foreground solid:hover:text-foreground')}
                >
                  <ArrowLeft />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" align="start">
                <span>{t('kanban.closeBoard')}</span>
                <span className="ml-1.5 inline-flex"><ShortcutKbd action="kanban.toggle" /></span>
              </TooltipContent>
            </Tooltip>
          </div>

          <div className={glassOrbSlot}>
            <Tooltip>
              <TooltipTrigger asChild>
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
              </TooltipTrigger>
              <TooltipContent side="bottom" align="start">
                <span>{t('kanban.filterIssues')}</span>
                {activeFilterCount > 0 ? (
                  <span className="ml-1.5 opacity-75">· {activeFilterCount}</span>
                ) : null}
              </TooltipContent>
            </Tooltip>
          </div>

          <span aria-hidden="true" className="mx-1 h-3.5 w-px shrink-0 bg-glass-card-border solid:bg-border/80" />
          <BotOrbButton registerAnchor={visible} />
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
