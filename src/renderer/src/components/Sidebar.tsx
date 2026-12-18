import { memo } from 'react'
import { FolderPlus } from 'lucide-react'
import { useSessionsStore } from '../stores/sessions'
import { useDiffStore } from '../stores/diff'
import { useSettingsStore } from '../stores/settings'
import { ShortcutKbd } from './ShortcutKbd'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'
import { ScrollArea } from './ui/scroll-area'
import { cn } from '../lib/utils'
import { useT } from '../hooks/useT'
import { useProjectSpacesStore } from '../stores/project-spaces'
import { ProjectList } from './sidebar/ProjectList'
import { ProjectSpaceDialog } from './sidebar/ProjectSpaceDialog'
import { ProjectSpaceSwitcher, useProjectSpacesSync } from './sidebar/ProjectSpaceSwitcher'
import { useSpaceWheelSwipe } from './sidebar/use-space-swipe'
import { SidebarHoverHighlight } from './sidebar/SidebarHoverHighlight'
import { glassOrbIconButton, glassOrbSlot } from './sidebar/sidebar-surface'
import { SettingsMenuButton } from './sidebar/SettingsMenuButton'
import { SurfaceStyleToggle } from './sidebar/SurfaceStyleToggle'
import { DreamStatusButton } from './sidebar/DreamStatus'
import { useProjectAction } from './sidebar/project-action'
import { QuickStartSidebarPill } from './onboarding/QuickStartGuide'
import { UpdateSidebarPill } from './sidebar/UpdateSidebarPill'

export const Sidebar = memo(function Sidebar({
  onOpenSettings,
  onPreloadSettings,
  hidden = false,
  floating = false,
  preferencesError,
  workspaceRestoreReady = true
}: {
  onOpenSettings: () => void
  onPreloadSettings?: () => void
  hidden?: boolean
  floating?: boolean
  preferencesError: string | null
  workspaceRestoreReady?: boolean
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

  return (
    <aside
      inert={hidden}
      aria-hidden={hidden}
      className={cn(
        'flex min-w-0 overflow-hidden [contain:layout_style] bg-transparent solid:bg-sidebar text-sidebar-foreground transition-[background-color] duration-120 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none',
        hidden ? 'w-0' : 'w-62'
      )}
    >
      <div className={cn('flex w-62 shrink-0 flex-col', floating ? 'px-2' : 'pl-2')}>
        <ScrollArea
          onWheel={handleSpaceSwipe}
          className={cn('min-h-0 flex-1', floating && '-mr-2')}
        >
          <SidebarHoverHighlight className={cn('pt-2', floating ? 'pr-2' : 'pr-1')}>
            <ProjectList />
          </SidebarHoverHighlight>
        </ScrollArea>
        {error && (
          <p role="alert" className="px-2 py-1 text-xs break-words text-destructive">
            {error}
          </p>
        )}
        <QuickStartSidebarPill workspaceRestoreReady={workspaceRestoreReady} />
        <UpdateSidebarPill
          onOpenSettings={onOpenSettings}
          onPreloadSettings={onPreloadSettings}
        />
        <div className="flex shrink-0 items-center gap-0.5 px-1 pb-2">
          <div className={glassOrbSlot}>
            <SettingsMenuButton
              onOpenSettings={onOpenSettings}
              onPreloadSettings={onPreloadSettings}
            />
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
                  onClick={() => void runProjectAction('open-project', openProject)}
                >
                  <FolderPlus />
                </button>
              </TooltipTrigger>
              <TooltipContent>
                {t('sidebar.addProject')} <ShortcutKbd action="project.add" />
              </TooltipContent>
            </Tooltip>
          </div>
          <ProjectSpaceSwitcher />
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
