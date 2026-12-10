/**
 * Layer 2 progressive onboarding: non-intrusive quick-start checklist exposed as a subtle
 * sidebar pill with a popover showing live setup progress.
 */
import { useState } from 'react'
import { ArrowRight, Check, Circle, Compass, Play, X } from 'lucide-react'
import type { MessageKey } from '../../../../shared/i18n'
import { useT } from '../../hooks/useT'
import { deriveChecklistItems, shouldShowChecklist, type ChecklistItemId } from '../../lib/onboarding'
import { cn } from '../../lib/utils'
import { useBotStore } from '../../stores/bot'
import { useModelCatalogStore } from '../../stores/model-catalog'
import { selectActiveSessionId, useSessionsStore } from '../../stores/sessions'
import { useSettingsStore } from '../../stores/settings'
import { fillWidgetPromptDraft, requestOpenSettings } from '../../stores/widgets'
import { Button } from '../ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import { glassPillInteractive, glassProgressTrack } from './glass-surfaces'

const ITEM_TITLES: Record<ChecklistItemId, MessageKey> = {
  model: 'onboarding.checklistModel',
  project: 'onboarding.checklistProject',
  firstChat: 'onboarding.checklistFirstChat',
  bot: 'onboarding.checklistBot',
  explore: 'onboarding.checklistExplore'
}

/** Compact pill above the left sidebar footer; opens a popover with live checklist progress. */
export function QuickStartSidebarPill({ workspaceRestoreReady = true }: { workspaceRestoreReady?: boolean }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const settingsLoaded = useSettingsStore((s) => s.loaded)
  const onboarding = useSettingsStore((s) => s.onboarding)
  const providers = useSettingsStore((s) => s.providers)
  const setOnboarding = useSettingsStore((s) => s.setOnboarding)
  const requestOpenOnboarding = useSettingsStore((s) => s.requestOpenOnboarding)
  const models = useModelCatalogStore((s) => s.models)
  const modelCatalogLoaded = useModelCatalogStore((s) => s.loaded)
  const projects = useSessionsStore((s) => s.projects)
  const botOpen = useBotStore((s) => s.open)

  const items = deriveChecklistItems({ onboarding, providers, models, projects, botOpen })
  const visible = shouldShowChecklist({
    settingsLoaded,
    workspaceRestoreReady,
    modelCatalogLoaded,
    onboarding,
    items
  })
  if (!visible) return null

  const completedCount = items.filter((item) => item.done).length
  const total = items.length
  const pct = Math.round((completedCount / total) * 100)

  const closeAnd = (fn: () => void) => {
    setOpen(false)
    fn()
  }

  const triggerItem = (id: ChecklistItemId) => {
    switch (id) {
      case 'model':
        requestOpenSettings({ section: 'providers' })
        break
      case 'project':
        void useSessionsStore.getState().openProject()
        break
      case 'firstChat': {
        const sess = useSessionsStore.getState()
        const targetSessionId =
          selectActiveSessionId(sess) ??
          (sess.currentProjectCwd ? sess.draftSessionByCwd[sess.currentProjectCwd] : null)
        const starterText = t('onboarding.starterDiscoverPrompt')
        if (targetSessionId) {
          fillWidgetPromptDraft('session', targetSessionId, starterText)
        } else {
          useBotStore.getState().openBot()
          fillWidgetPromptDraft('bot', null, starterText)
        }
        if (!onboarding.triedStarterPrompt) void setOnboarding({ triedStarterPrompt: true })
        break
      }
      case 'bot':
        useBotStore.getState().openBot()
        break
      case 'explore':
        requestOpenSettings({ section: 'persona-memory' })
        if (!onboarding.exploredExtras) void setOnboarding({ exploredExtras: true })
        break
    }
  }

  const dismiss = () => closeAnd(() => void setOnboarding({ checklistDismissed: true }))

  return (
    <div className="px-1 pb-1.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-quickstart-pill
            className={cn(
              'group flex w-full cursor-pointer items-center gap-2 rounded-full px-3 py-1.5 text-left text-xs text-glass-prompt-foreground outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring solid:rounded-xl solid:border-sidebar-border solid:bg-sidebar-accent/70 solid:text-sidebar-foreground solid:hover:bg-sidebar-accent',
              glassPillInteractive
            )}
          >
            <Compass className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-medium">{t('onboarding.checklistTitle')}</span>
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
              {completedCount}/{total}
            </span>
            <span aria-hidden="true" className={cn('h-1.5 w-8 shrink-0', glassProgressTrack)}>
              <span className="block h-full rounded-full bg-primary transition-[width] duration-200" style={{ width: `${pct}%` }} />
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" sideOffset={8} className="w-76 p-3">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <div>
              <div className="text-sm font-medium text-foreground">{t('onboarding.checklistTitle')}</div>
              <div className="text-xs text-muted-foreground">
                {t('onboarding.checklistProgress', { done: completedCount, total })}
              </div>
            </div>
            <Button type="button" variant="ghost" size="icon-xs" aria-label={t('onboarding.checklistDismiss')} onClick={dismiss}>
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </div>

          <div className="flex flex-col gap-1">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => closeAnd(() => triggerItem(item.id))}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-xs transition-colors outline-none hover:bg-accent focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring',
                  item.done ? 'text-muted-foreground' : 'text-foreground'
                )}
              >
                {item.done ? (
                  <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-success/15 text-success">
                    <Check className="size-2.5" aria-hidden="true" />
                  </span>
                ) : (
                  <Circle className="size-4 shrink-0 text-muted-foreground/60" aria-hidden="true" />
                )}
                <span className={cn('min-w-0 flex-1 truncate', item.done && 'line-through')}>
                  {t(ITEM_TITLES[item.id])}
                </span>
                {!item.done ? <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
              </button>
            ))}
          </div>

          <div className="mt-2.5 flex items-center justify-between border-t border-border/60 pt-2">
            <Button type="button" variant="ghost" size="xs" onClick={() => closeAnd(() => requestOpenOnboarding(3))}>
              <Play data-icon="inline-start" />
              {t('onboarding.checklistReopenTour')}
            </Button>
            <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={dismiss}>
              {t('onboarding.checklistDismiss')}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}
