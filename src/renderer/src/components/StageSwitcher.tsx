/**
 * Fixed top-left segmented mode switcher shared across Workspace, Kanban, and Bot headers:
 * [Workspace | Board | Bot]. Clicking switches directly to the target mode; clicking the
 * already-active mode is a no-op so every stage keeps identical positions and muscle memory.
 */
import { memo, useLayoutEffect, useRef } from 'react'
import { AppWindow, Columns3 } from 'lucide-react'
import { useT } from '../hooks/useT'
import { instantPress } from '../lib/instant-press'
import { clearStageAnchor, registerStageAnchor, type AppStage } from '../lib/radial-reveal'
import { cn } from '../lib/utils'
import { BotOrbButton } from './bot/BotOrbButton'
import { ShortcutKbd } from './ShortcutKbd'
import { stageSwitcherPillActive, stageSwitcherPillBase, stageSwitcherPillInactive } from './sidebar/sidebar-surface'
import { StageTooltip, TooltipContent } from './ui/tooltip'

export const StageSwitcher = memo(function StageSwitcher({
  activeStage,
  visible = true,
  onSelectStage
}: {
  activeStage: AppStage
  visible?: boolean
  onSelectStage: (stage: AppStage) => void
}) {
  const t = useT()
  const kanbanRef = useRef<HTMLButtonElement | null>(null)

  useLayoutEffect(() => {
    if (!visible) return
    const el = kanbanRef.current
    registerStageAnchor('kanban', el)
    return () => clearStageAnchor('kanban', el)
  }, [visible])

  const workspaceActive = activeStage === 'workspace'
  const kanbanActive = activeStage === 'kanban'
  const botActive = activeStage === 'bot'

  return (
    <div
      data-stage-switcher
      role="group"
      aria-label={t('app.stageSwitcher')}
      className="no-drag inline-flex h-7 shrink-0 items-center gap-0.5 rounded-full bg-glass-tab-bar-background p-0.5 solid:bg-tab-bar-background"
    >
      <StageTooltip
        active={visible}
        content={
          <TooltipContent side="bottom" align="start">
            <span>{t('app.stageWorkspace')}</span>
          </TooltipContent>
        }
      >
        <button
          type="button"
          data-stage-button="workspace"
          data-stage-active={workspaceActive ? '' : undefined}
          aria-label={t('app.stageWorkspace')}
          aria-pressed={workspaceActive}
          aria-current={workspaceActive ? 'page' : undefined}
          {...(workspaceActive ? {} : instantPress(() => onSelectStage('workspace')))}
          className={cn(
            stageSwitcherPillBase,
            workspaceActive ? stageSwitcherPillActive : stageSwitcherPillInactive
          )}
        >
          <AppWindow aria-hidden="true" />
        </button>
      </StageTooltip>

      <StageTooltip
        active={visible}
        content={
          <TooltipContent side="bottom" align="start">
            <span>{t('app.stageKanban')}</span>
            <span className="ml-1.5 inline-flex">
              <ShortcutKbd action="kanban.toggle" />
            </span>
          </TooltipContent>
        }
      >
        <button
          ref={kanbanRef}
          type="button"
          data-stage-button="kanban"
          data-kanban-toggle
          data-stage-active={kanbanActive ? '' : undefined}
          aria-label={t('app.stageKanban')}
          aria-pressed={kanbanActive}
          aria-current={kanbanActive ? 'page' : undefined}
          {...(kanbanActive ? {} : instantPress(() => onSelectStage('kanban')))}
          className={cn(
            stageSwitcherPillBase,
            kanbanActive ? stageSwitcherPillActive : stageSwitcherPillInactive
          )}
        >
          <Columns3 aria-hidden="true" />
        </button>
      </StageTooltip>

      <BotOrbButton
        inSwitcher
        active={botActive}
        registerAnchor={visible}
        onSelect={() => onSelectStage('bot')}
      />
    </div>
  )
})
