import { createPortal } from 'react-dom'
import { closestCenter, DndContext, DragOverlay } from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { spaceDisplayName } from '../../stores/project-spaces'
import { ProjectAvatar } from './ProjectAvatar'
import { ProjectRow } from './ProjectRow'
import { SpaceGlyph } from './space-icons'
import { useProjectList } from './use-project-list'
import { useT } from '../../hooks/useT'

export function ProjectList() {
  const t = useT()
  const {
    projects,
    activeSpace,
    colorIndexByCwd,
    isReorderingProjects,
    syncError,
    activeProject,
    activeIndex,
    clickGuard,
    sensors,
    handleDragStart,
    handleDragEnd,
    handleDragCancel
  } = useProjectList()
  const spaceLabel = spaceDisplayName(activeSpace, t)
  const hasCustomIcon = Boolean(activeSpace?.icon && activeSpace.icon !== 'dot')

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      autoScroll={{ threshold: { x: 0.15, y: 0.15 } }}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <SortableContext
        items={projects.map((project) => project.cwd)}
        strategy={verticalListSortingStrategy}
      >
        <div className="overflow-x-hidden">
          <div className="flex flex-col gap-y-1 py-1">
            <div
              data-space-header
              className="flex items-center gap-1 px-2 pt-0.5 pb-1 text-xs font-medium text-sidebar-foreground"
            >
              {hasCustomIcon ? (
                <SpaceGlyph icon={activeSpace?.icon} active className="size-3 text-muted-foreground" />
              ) : null}
              <span className="min-w-0 truncate">{spaceLabel}</span>
            </div>
            {syncError && (
              <p role="alert" className="px-2 py-1 text-xs break-words text-destructive">
                {syncError}
              </p>
            )}
            {projects.length === 0 && (
              <p className="flex min-h-40 items-center justify-center px-2 py-8 text-center text-xs text-muted-foreground">
                {t('sidebar.projectsEmpty')}
              </p>
            )}
            {projects.map((project, index) => (
              <ProjectRow
                key={project.cwd}
                project={project}
                index={colorIndexByCwd.get(project.cwd) ?? index}
                disabled={isReorderingProjects}
                clickGuard={clickGuard}
              />
            ))}
          </div>
        </div>
      </SortableContext>
      {typeof document !== 'undefined'
        ? createPortal(
            // Portal to document.body so Sidebar's `contain: layout` does not hijack `position: fixed`
            // and offset the overlay downward by the header height.
            <DragOverlay dropAnimation={null} className="pointer-events-none z-50">
              {activeProject ? (
                <div className="flex h-9 w-56 items-center gap-1.5 rounded-md bg-sidebar-accent px-1.5 shadow-md">
                  <ProjectAvatar name={activeProject.name} index={activeIndex} />
                  <span className="min-w-0 truncate text-xs font-normal">{activeProject.name}</span>
                </div>
              ) : null}
            </DragOverlay>,
            document.body
          )
        : null}
    </DndContext>
  )
}
