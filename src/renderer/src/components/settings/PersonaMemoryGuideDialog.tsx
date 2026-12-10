/**
 * Interactive explainer dialog launched from the `?` button next to the Persona & Memory title.
 * Lets users play with mood-to-phrasing shifts, long-thread compaction, and long-term memory + Dream.
 */
import { useState, type ComponentType } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import {
  Activity,
  BookMarked,
  Check,
  CircleHelp,
  Eye,
  Layers,
  MessageSquarePlus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UserRound
} from 'lucide-react'
import type { MessageKey } from '../../../../shared/i18n'
import { useT } from '../../hooks/useT'
import { cn, dialogScroll } from '../../lib/utils'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { FadeSwap, MOOD_PRESETS, MoodMeters, type MoodPreset } from '../onboarding/demo-primitives'
import {
  glassCardInteractive,
  glassCardSelected,
  glassCardSurface,
  glassProgressTrack,
  glassSubCard
} from '../onboarding/glass-surfaces'

const guideBox = cn('rounded-xl', glassCardSurface)
const guideInner = cn('rounded-lg', glassSubCard)

const PERSONA_FILES: ReadonlyArray<{ titleKey: MessageKey; file: string; descKey: MessageKey }> = [
  { titleKey: 'persona.soulTitle', file: 'SOUL.md', descKey: 'onboarding.guideDialogSoulDesc' },
  { titleKey: 'persona.userTitle', file: 'USER.md', descKey: 'onboarding.guideDialogUserDesc' }
]

const PERSONA_MECHANICS: ReadonlyArray<{
  Icon: ComponentType<{ className?: string }>
  titleKey: MessageKey
  descKey: MessageKey
}> = [
  { Icon: Activity, titleKey: 'persona.automatic', descKey: 'onboarding.guideDialogAutoDriftDesc' },
  { Icon: Eye, titleKey: 'persona.observer', descKey: 'onboarding.guideDialogObserverDesc' }
]

const SESSION_STAGES: ReadonlyArray<{
  labelKey: MessageKey
  tokens: string
  pct: number
  barClass: string
  summaryKey: MessageKey
  noteKeys: readonly MessageKey[]
}> = [
  { labelKey: 'onboarding.guideDialogSessionStage0', tokens: '18k / 200k', pct: 18, barClass: 'bg-primary', summaryKey: 'onboarding.guideDialogSessionStage0Desc', noteKeys: ['onboarding.guideDialogSessionNote0'] },
  { labelKey: 'onboarding.guideDialogSessionStage1', tokens: '132k / 200k', pct: 74, barClass: 'bg-warning', summaryKey: 'onboarding.guideDialogSessionStage1Desc', noteKeys: ['onboarding.guideDialogSessionNote0', 'onboarding.guideDialogSessionNote1'] },
  { labelKey: 'onboarding.guideDialogSessionStage2', tokens: '24k / 200k', pct: 22, barClass: 'bg-success', summaryKey: 'onboarding.guideDialogSessionStage2Desc', noteKeys: ['onboarding.guideDialogSessionNote0', 'onboarding.guideDialogSessionNote1', 'onboarding.guideDialogSessionNote2'] }
]

const LONG_TERM_STEP_KEYS: Record<'initial' | 'saved' | 'dreamed', MessageKey> = {
  initial: 'onboarding.guideDialogLongTermStep0',
  saved: 'onboarding.guideDialogLongTermStep1',
  dreamed: 'onboarding.guideDialogLongTermStep2'
}

function PersonaMoodTab() {
  const t = useT()
  const [presetId, setPresetId] = useState<MoodPreset['id']>('calm')
  const preset = MOOD_PRESETS.find((item) => item.id === presetId) ?? MOOD_PRESETS[1]!

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {PERSONA_FILES.map(({ titleKey, file, descKey }) => (
          <div key={file} className={cn(guideBox, 'p-3.5')}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">{t(titleKey)}</span>
              <span className="font-mono text-[11px] text-muted-foreground">{file}</span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t(descKey)}</p>
          </div>
        ))}
      </div>

      <div className={cn(guideBox, 'flex flex-col gap-3 p-4')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-medium text-foreground">{t('onboarding.guideDialogMoodSimTitle')}</div>
          <Badge variant="secondary" className="gap-1 bg-success/12 text-success">
            <ShieldCheck className="size-3" aria-hidden="true" />
            {t('onboarding.guideDialogAccuracyLocked')}
          </Badge>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {MOOD_PRESETS.map((item) => {
            const active = item.id === preset.id
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setPresetId(item.id)}
                className={cn(
                  'cursor-pointer rounded-lg px-2.5 py-2 text-left outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring',
                  active ? glassCardSelected : cn(glassCardInteractive, 'text-muted-foreground hover:text-foreground')
                )}
              >
                <div className="text-xs font-medium">{t(item.labelKey)}</div>
                <div className="mt-0.5 truncate text-[11px] opacity-80">{t(item.triggerKey)}</div>
              </button>
            )
          })}
        </div>

        <MoodMeters preset={preset} showValues />

        <div className={cn(guideInner, 'flex flex-col gap-2 p-3')}>
          <div className="text-[11px] text-muted-foreground">{t('onboarding.guideDialogSamplePrompt')}</div>
          <FadeSwap motionKey={preset.id} exitY={-3} className="text-xs leading-relaxed text-foreground">
            {t(preset.replyKey)}
          </FadeSwap>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {PERSONA_MECHANICS.map(({ Icon, titleKey, descKey }) => (
          <div key={titleKey} className={cn(guideBox, 'flex items-start gap-2.5 p-3 text-xs')}>
            <Icon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            <div className="space-y-0.5">
              <div className="font-medium text-foreground">{t(titleKey)}</div>
              <p className="leading-relaxed text-muted-foreground">{t(descKey)}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function SessionMemoryTab() {
  const t = useT()
  const reduced = useReducedMotion()
  const [stage, setStage] = useState<0 | 1 | 2>(0)
  const current = SESSION_STAGES[stage]!

  return (
    <div className="flex flex-col gap-4">
      <div className={cn(guideBox, 'flex flex-col gap-3 p-4')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-medium text-foreground">{t('onboarding.guideDialogSessionSimTitle')}</div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => setStage(((stage + 1) % 3) as 0 | 1 | 2)}
          >
            {t('onboarding.guideDialogSessionNextStage')}
          </Button>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {SESSION_STAGES.map((item, idx) => (
            <button
              key={item.labelKey}
              type="button"
              aria-pressed={stage === idx}
              onClick={() => setStage(idx as 0 | 1 | 2)}
              className={cn(
                'cursor-pointer rounded-lg px-2.5 py-2 text-left text-xs font-medium outline-none',
                stage === idx ? glassCardSelected : cn(glassCardInteractive, 'text-muted-foreground hover:text-foreground')
              )}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>

        <div className={cn(guideInner, 'p-3')}>
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">{t('onboarding.guideDialogContextUsage')}</span>
            <span className="font-mono font-medium text-foreground tabular-nums">{current.tokens}</span>
          </div>
          <div className={cn('mt-2 h-2', glassProgressTrack)}>
            <motion.div
              className={cn('h-full rounded-full', current.barClass)}
              animate={{ width: `${current.pct}%` }}
              transition={reduced ? { duration: 0 } : { duration: 0.38, ease: 'easeOut' }}
            />
          </div>
          <p className="mt-2.5 text-xs text-muted-foreground">{t(current.summaryKey)}</p>
          <ul className="mt-2 flex flex-col gap-1 border-t border-border/60 pt-2">
            {current.noteKeys.map((noteKey) => (
              <li key={noteKey} className="flex items-center gap-1.5 text-xs text-foreground">
                <Check className="size-3 shrink-0 text-success" aria-hidden="true" />
                <span>{t(noteKey)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground">{t('onboarding.sessionMemoryDefaultsHint')}</p>
    </div>
  )
}

function LongTermMemoryTab() {
  const t = useT()
  const [phase, setPhase] = useState<'initial' | 'saved' | 'dreamed'>('initial')

  return (
    <div className="flex flex-col gap-4">
      <div className={cn(guideBox, 'flex flex-col gap-3 p-4')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-medium text-foreground">{t('onboarding.guideDialogLongTermSimTitle')}</div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant={phase === 'initial' ? 'default' : 'outline'}
              disabled={phase !== 'initial'}
              onClick={() => setPhase('saved')}
            >
              <MessageSquarePlus data-icon="inline-start" />
              {t('onboarding.guideDialogRememberBtn')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant={phase === 'saved' ? 'default' : 'outline'}
              disabled={phase !== 'saved'}
              onClick={() => setPhase('dreamed')}
            >
              <Sparkles data-icon="inline-start" />
              {t('onboarding.guideDialogDreamBtn')}
            </Button>
            {phase !== 'initial' ? (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={t('onboarding.guideDialogResetBtn')}
                onClick={() => setPhase('initial')}
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </div>

        <div className={cn(guideInner, 'flex flex-col gap-2 p-3')}>
          <div className="flex items-center justify-between text-xs">
            <span className="font-mono text-foreground">memory/projects/pig.md</span>
            <span className="text-[11px] text-muted-foreground">{t('onboarding.guideDialogExistingNote')}</span>
          </div>

          <FadeSwap
            motionKey={phase}
            className={
              phase === 'saved'
                ? 'flex items-center justify-between rounded-md bg-primary/10 px-2.5 py-1.5 text-xs'
                : phase === 'dreamed'
                  ? 'flex flex-col gap-1.5 rounded-md bg-success/10 px-2.5 py-2 text-xs'
                  : undefined
            }
          >
            {phase === 'saved' ? (
              <>
                <span className="font-mono text-foreground">memory/preferences.md</span>
                <span className="text-[11px] font-medium text-primary">{t('onboarding.guideDialogNewNoteBadge')}</span>
              </>
            ) : phase === 'dreamed' ? (
              <>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-foreground">memory/preferences.md</span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-success">
                    <Check className="size-3" aria-hidden="true" />
                    {t('onboarding.guideDialogDreamDoneBadge')}
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground">{t('onboarding.guideDialogDreamResult')}</p>
              </>
            ) : null}
          </FadeSwap>

          <p className="pt-1 text-xs text-muted-foreground">{t(LONG_TERM_STEP_KEYS[phase])}</p>
        </div>
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground">{t('onboarding.personaGuideLongTermDesc')}</p>
    </div>
  )
}

const GUIDE_TABS: ReadonlyArray<{
  value: string
  labelKey: MessageKey
  Icon: ComponentType<{ className?: string }>
  Content: ComponentType
}> = [
  { value: 'persona', labelKey: 'features.persona', Icon: UserRound, Content: PersonaMoodTab },
  { value: 'session', labelKey: 'longTerm.observational', Icon: Layers, Content: SessionMemoryTab },
  { value: 'long-term', labelKey: 'longTerm.title', Icon: BookMarked, Content: LongTermMemoryTab }
]

export function PersonaMemoryGuideButton() {
  const t = useT()
  const [open, setOpen] = useState(false)

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('onboarding.personaGuideReopen')}
            onClick={() => setOpen(true)}
          >
            <CircleHelp className="size-3.5 text-muted-foreground" aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t('onboarding.personaGuideReopen')}</TooltipContent>
      </Tooltip>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[82vh] flex-col overflow-hidden sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('onboarding.personaGuideTitle')}</DialogTitle>
            <DialogDescription>{t('onboarding.personaGuideSubtitle')}</DialogDescription>
          </DialogHeader>

          <div className={cn('min-h-0 flex-1 overflow-y-auto py-1', dialogScroll)}>
            <Tabs defaultValue="persona" className="gap-4">
              <TabsList className="w-full">
                {GUIDE_TABS.map(({ value, labelKey, Icon }) => (
                  <TabsTrigger key={value} value={value} className="flex-1 gap-1.5">
                    <Icon className="size-3.5" aria-hidden="true" />
                    {t(labelKey)}
                  </TabsTrigger>
                ))}
              </TabsList>
              {GUIDE_TABS.map(({ value, Content }) => (
                <TabsContent key={value} value={value}>
                  <Content />
                </TabsContent>
              ))}
            </Tabs>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              {t('common.close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
