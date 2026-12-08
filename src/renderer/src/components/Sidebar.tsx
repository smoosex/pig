import { Activity, memo, useState } from 'react'
import { FolderPlus, Settings } from 'lucide-react'
import { useSessionsStore } from '../stores/sessions'
import { useDiffStore } from '../stores/diff'
import { useSettingsStore } from '../stores/settings'
import type { SidebarTab } from '../../../shared/api'
import { ShortcutKbd } from './ShortcutKbd'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'
import { ScrollArea } from './ui/scroll-area'
import { cn } from '../lib/utils'
import { instantPress } from '../lib/instant-press'
import { useT } from '../hooks/useT'
import { KanbanSidebar } from './kanban/KanbanSidebar'
import { useProjectSpacesStore } from '../stores/project-spaces'
import { ProjectList } from './sidebar/ProjectList'
import { ProjectSpaceDialog } from './sidebar/ProjectSpaceDialog'
import { ProjectSpaceSwitcher, useProjectSpacesSync } from './sidebar/ProjectSpaceSwitcher'
import { useSpaceWheelSwipe } from './sidebar/use-space-swipe'
import { SidebarHoverHighlight } from './sidebar/SidebarHoverHighlight'
import { glassOrbIconButton, glassOrbSlot } from './sidebar/sidebar-surface'
import { SurfaceStyleToggle } from './sidebar/SurfaceStyleToggle'
import { DreamStatusButton } from './sidebar/DreamStatus'
import { useProjectAction } from './sidebar/project-action'

export const Sidebar = memo(function Sidebar({
  onOpenSettings,
  onPreloadSettings,
  hidden = false,
  floating = false,
  tab,
  onSwitchTab = () => {},
  preferencesError
}: {
  onOpenSettings: () => void
  onPreloadSettings?: () => void
  hidden?: boolean
  floating?: boolean
  tab: SidebarTab
  onSwitchTab?: (next: SidebarTab) => void
  preferencesError: string | null
}) {
  const openProject = useSessionsStore((s) => s.openProject)
  const surfaceStyle = useSettingsStore((s) => s.surfaceStyle)
  const supportsGlass = useSettingsStore((s) => s.supportsGlass)
  const setTheme = useSettingsStore((s) => s.setTheme)
  const settingsError = useSettingsStore((s) => s.error)
  const t = useT()
  const {
    pending: projectPending,
    error: projectError,
    runAction: runProjectAction
  } = useProjectAction()
  useProjectSpacesSync()
  const handleSpaceSwipe = useSpaceWheelSwipe()
  // The right sidebar keeps its own preferences in the same file, so its failures belong on this same line.
  const reviewPrefsError = useDiffStore((s) => s.prefsError)
  const spacesError = useProjectSpacesStore((s) => (s.dialog ? null : s.error))
  const error = projectError ?? preferencesError ?? reviewPrefsError ?? spacesError ?? settingsError
  // Mount each sidebar list lazily on first visit, then retain it via Activity so switching
  // between Projects and Kanban does not tear down and rebuild Radix/dnd-kit trees every time.
  const [mountedTabs, setMountedTabs] = useState<{ projects: boolean; kanban: boolean }>(() => ({
    projects: tab === 'projects',
    kanban: tab === 'kanban'
  }))
  if (!mountedTabs[tab]) {
    setMountedTabs((previous) => (previous[tab] ? previous : { ...previous, [tab]: true }))
  }

  return (
    <aside
      inert={hidden}
      aria-hidden={hidden}
      className={cn(
        'flex min-w-0 overflow-hidden [contain:layout_style] bg-transparent solid:bg-sidebar text-sidebar-foreground duration-120 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none',
        floating && hidden ? 'transition-[background-color]' : 'transition-[width,background-color]',
        hidden ? 'w-0' : 'w-62'
      )}
    >
      <div className={cn('flex w-62 shrink-0 flex-col', floating ? 'px-2' : 'pl-2')}>
        <ScrollArea
          onWheel={tab === 'projects' ? handleSpaceSwipe : undefined}
          className="min-h-0 flex-1 [&>[data-slot=scroll-area-scrollbar]]:hidden"
        >
          <SidebarHoverHighlight className="pt-2">
            {mountedTabs.projects ? (
              <Activity mode={tab === 'projects' ? 'visible' : 'hidden'}>
                <ProjectList />
              </Activity>
            ) : null}
            {mountedTabs.kanban ? (
              <Activity mode={tab === 'kanban' ? 'visible' : 'hidden'}>
                <KanbanSidebar />
              </Activity>
            ) : null}
          </SidebarHoverHighlight>
        </ScrollArea>
        {error && (
          <p role="alert" className="px-2 py-1 text-xs break-words text-destructive">
            {error}
          </p>
        )}
        <div className="flex shrink-0 items-center gap-0.5 px-1 pb-2">
          <div className={glassOrbSlot}>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  className={cn(glassOrbIconButton, 'solid:text-muted-foreground solid:hover:text-foreground')}
                  aria-label={t('sidebar.settings')}
                  onPointerEnter={onPreloadSettings}
                  onFocus={onPreloadSettings}
                  {...instantPress(onOpenSettings)}
                >
                  <Settings />
                </button>
              </TooltipTrigger>
              <TooltipContent>
                {t('sidebar.settings')} <ShortcutKbd action="settings.toggle" />
              </TooltipContent>
            </Tooltip>
          </div>
          <div className={glassOrbSlot}>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  className={cn(glassOrbIconButton, 'solid:text-muted-foreground solid:hover:text-foreground')}
                  aria-label={t('app.openProject')}
                  disabled={projectPending !== null}
                  aria-busy={projectPending !== null}
                  onClick={() =>
                    void runProjectAction('open-project', async () => {
                      await openProject()
                      if (tab !== 'projects') onSwitchTab('projects')
                    })
                  }
                >
                  <FolderPlus />
                </button>
              </TooltipTrigger>
              <TooltipContent>
                {t('sidebar.addProject')} <ShortcutKbd action="project.add" />
              </TooltipContent>
            </Tooltip>
          </div>
          {mountedTabs.projects ? (
            <Activity mode={tab === 'projects' ? 'visible' : 'hidden'}>
              <ProjectSpaceSwitcher />
            </Activity>
          ) : null}
          {tab !== 'projects' ? <span className="flex-1" /> : null}
          <DreamStatusButton />
          {supportsGlass ? (
            <div className={glassOrbSlot}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <SurfaceStyleToggle
                    value={surfaceStyle}
                    onChange={(value) => void setTheme({ surfaceStyle: value })}
                    aria-label={t('sidebar.surfaceStyle')}
                  />
                </TooltipTrigger>
                <TooltipContent>{t('sidebar.surfaceStyle')} · {surfaceStyle}</TooltipContent>
              </Tooltip>
            </div>
          ) : null}
        </div>
        <ProjectSpaceDialog />
      </div>
    </aside>
  )
})
