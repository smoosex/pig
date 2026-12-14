/**
 * Full-screen 4-step onboarding wizard rendered inside `[data-app-surface]`:
 * 1) Welcome, language & live Glass/Solid theme preview
 * 2) Featured popular model providers + all/custom provider dialogs + default model
 * 3) Add first project directory
 * 4) Interactive micro-animated feature tour
 */
import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, Check } from 'lucide-react'
import type { MessageKey } from '../../../../shared/i18n'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { IS_MAC, TITLEBAR_LEADING_INSET, TITLEBAR_TRAILING_INSET } from '../../lib/platform'
import { Button } from '../ui/button'
import { FadeSwap } from './demo-primitives'
import { glassStageSurface } from './glass-surfaces'
import { WelcomeStep } from './WelcomeStep'
import { ModelStep } from './ModelStep'
import { ProjectStep } from './ProjectStep'
import { FeatureTourStep } from './FeatureTourStep'

const STEPS: ReadonlyArray<{ id: string; labelKey: MessageKey }> = [
  { id: 'welcome', labelKey: 'onboarding.stepWelcome' },
  { id: 'model', labelKey: 'onboarding.stepModel' },
  { id: 'project', labelKey: 'onboarding.stepProject' },
  { id: 'tour', labelKey: 'onboarding.stepTour' }
]

export function OnboardingPage({
  initialStep = 0,
  reopened = false,
  onOpenProject,
  onFinish
}: {
  initialStep?: number
  reopened?: boolean
  onOpenProject: () => void
  onFinish: () => void
}) {
  const t = useT()
  const [step, setStep] = useState(() => Math.min(Math.max(initialStep, 0), STEPS.length - 1))

  useEffect(() => {
    setStep(Math.min(Math.max(initialStep, 0), STEPS.length - 1))
  }, [initialStep])

  const isFirst = step === 0
  const isLast = step === STEPS.length - 1

  return (
    <div
      data-onboarding-page
      className="flex min-h-0 flex-1 flex-col overflow-hidden select-none"
    >
      <header
        data-onboarding-header
        className={cn(
          'drag relative flex h-10 shrink-0 items-center justify-end',
          TITLEBAR_LEADING_INSET,
          IS_MAC ? 'pr-4' : TITLEBAR_TRAILING_INSET
        )}
      >
        <nav
          data-onboarding-steps
          aria-label={t('onboarding.progressLabel')}
          className="no-drag absolute top-1 left-1/2 flex h-8 -translate-x-1/2 items-center gap-0.5 rounded-full bg-glass-tab-bar-background p-0.5 solid:bg-tab-bar-background"
        >
          {STEPS.map((item, idx) => {
            const active = idx === step
            const done = idx < step
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'step' : undefined}
                onClick={() => setStep(idx)}
                className={cn(
                  'inline-flex h-full cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap transition-[background-color,box-shadow,color] duration-150 outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring motion-reduce:transition-none',
                  active
                    ? 'bg-glass-tab-active-background bg-(image:--glass-tab-active-sheen) text-glass-prompt-foreground shadow-glass-tab-active inset-ring-1 inset-ring-glass-tab-active-border solid:bg-tab-active-background solid:bg-none solid:text-foreground solid:shadow-xs solid:inset-ring-border'
                    : 'text-glass-prompt-foreground/75 hover:bg-glass-prompt-foreground/8 hover:text-glass-prompt-foreground solid:text-muted-foreground solid:hover:bg-tab-hover-background solid:hover:text-foreground'
                )}
              >
                <span
                  className={cn(
                    'flex size-4 shrink-0 items-center justify-center rounded-full text-[10px]',
                    active
                      ? 'bg-primary text-primary-foreground shadow-glass-badge solid:shadow-none'
                      : done
                        ? 'bg-success/20 text-success'
                        : 'bg-glass-prompt-foreground/12 text-glass-prompt-foreground/80 solid:bg-muted solid:text-muted-foreground'
                  )}
                >
                  {done ? <Check className="size-2.5" aria-hidden="true" /> : idx + 1}
                </span>
                <span className="hidden sm:inline">{t(item.labelKey)}</span>
              </button>
            )
          })}
        </nav>
        <div className="no-drag flex h-10 shrink-0 items-center">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-glass-prompt-foreground/80 hover:text-glass-prompt-foreground solid:text-muted-foreground solid:hover:text-foreground"
            onClick={onFinish}
          >
            {reopened ? t('common.close') : t('onboarding.skip')}
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 justify-center overflow-y-auto px-4 py-4 sm:px-8 sm:py-6">
        <div className={cn('my-auto flex w-full max-w-4xl flex-col overflow-hidden rounded-2xl transition-[background-color,box-shadow] duration-200 ease-in-out motion-reduce:transition-none', glassStageSurface)}>
          <div className="min-h-104 p-6 sm:p-8">
            <FadeSwap motionKey={STEPS[step]!.id} enterY={6}>
              {step === 0 ? <WelcomeStep /> : null}
              {step === 1 ? <ModelStep /> : null}
              {step === 2 ? <ProjectStep onOpenProject={onOpenProject} /> : null}
              {step === 3 ? <FeatureTourStep /> : null}
            </FadeSwap>
          </div>

          <footer className="flex items-center justify-between gap-3 border-t border-glass-border px-6 py-4 solid:border-border sm:px-8">
            <div className="flex items-center gap-2">
              {!isFirst ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => setStep((s) => Math.max(0, s - 1))}>
                  <ArrowLeft data-icon="inline-start" />
                  {t('onboarding.back')}
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">
                  {t('onboarding.stepCounter', { current: step + 1, total: STEPS.length })}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {!isLast && (step === 1 || step === 2) ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}>
                  {t('onboarding.later')}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                onClick={isLast ? onFinish : () => setStep((s) => Math.min(STEPS.length - 1, s + 1))}
              >
                {t(isLast ? 'onboarding.finish' : 'onboarding.next')}
                <ArrowRight data-icon="inline-end" />
              </Button>
            </div>
          </footer>
        </div>
      </div>
    </div>
  )
}
