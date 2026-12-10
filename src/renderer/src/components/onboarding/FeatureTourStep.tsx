/** Step 4 of the onboarding wizard: interactive feature tour paired with live micro-animated demos. */
import { useState } from 'react'
import { Blocks, Bot, Brain, GitBranch, PanelRight } from 'lucide-react'
import type { MessageKey } from '../../../../shared/i18n'
import type { ShortcutActionId } from '../../../../shared/shortcuts'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { ShortcutKbd } from '../ShortcutKbd'
import { FeatureDemoCanvas, type FeatureDemoId } from './FeatureDemos'
import { StepHeader } from './demo-primitives'
import { glassCardInteractive, glassCardSelected, glassChipSurface } from './glass-surfaces'

interface FeatureTab {
  id: FeatureDemoId
  titleKey: MessageKey
  descriptionKey: MessageKey
  shortcut?: ShortcutActionId
  Icon: typeof GitBranch
}

const FEATURES: readonly FeatureTab[] = [
  {
    id: 'worktrees',
    titleKey: 'onboarding.featureWorktreesTitle',
    descriptionKey: 'onboarding.featureWorktreesDesc',
    shortcut: 'project.add',
    Icon: GitBranch
  },
  {
    id: 'bot',
    titleKey: 'onboarding.featureBotTitle',
    descriptionKey: 'onboarding.featureBotDesc',
    shortcut: 'bot.toggle',
    Icon: Bot
  },
  {
    id: 'workbench',
    titleKey: 'onboarding.featureWorkbenchTitle',
    descriptionKey: 'onboarding.featureWorkbenchDesc',
    shortcut: 'kanban.toggle',
    Icon: PanelRight
  },
  {
    id: 'persona',
    titleKey: 'onboarding.featurePersonaTitle',
    descriptionKey: 'onboarding.featurePersonaDesc',
    Icon: Brain
  },
  {
    id: 'context',
    titleKey: 'onboarding.featureContextTitle',
    descriptionKey: 'onboarding.featureContextDesc',
    Icon: Blocks
  }
]

export function FeatureTourStep() {
  const t = useT()
  const [selected, setSelected] = useState<FeatureDemoId>('worktrees')

  return (
    <div className="flex flex-col gap-5">
      <StepHeader
        title={t('onboarding.tourTitle')}
        subtitle={t('onboarding.tourSubtitle')}
        trailing={<span className="text-xs text-muted-foreground">{t('onboarding.tourInteractiveHint')}</span>}
      />

      <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="flex flex-col gap-2" role="tablist" aria-label={t('onboarding.tourTitle')}>
          {FEATURES.map(({ id, titleKey, descriptionKey, shortcut, Icon }) => {
            const active = selected === id
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelected(id)}
                className={cn(
                  'flex cursor-pointer items-start gap-3 rounded-xl px-3.5 py-2.5 text-left outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring',
                  active ? glassCardSelected : glassCardInteractive
                )}
              >
                <span
                  className={cn(
                    'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg',
                    active
                      ? 'border border-primary/40 bg-primary/18 text-primary shadow-glass-badge solid:border-transparent solid:shadow-none'
                      : cn(glassChipSurface, 'text-muted-foreground')
                  )}
                >
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-foreground">{t(titleKey)}</span>
                    {shortcut ? <ShortcutKbd action={shortcut} /> : null}
                  </span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                    {t(descriptionKey)}
                  </span>
                </span>
              </button>
            )
          })}
        </div>

        <div className="flex flex-col gap-2.5">
          <FeatureDemoCanvas feature={selected} />
          <p className="px-1 text-xs text-muted-foreground">{t('onboarding.tourFooterTip')}</p>
        </div>
      </div>
    </div>
  )
}
