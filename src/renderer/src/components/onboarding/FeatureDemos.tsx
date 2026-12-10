/**
 * Interactive micro-animated feature previews for Step 4 of Pig's onboarding tour.
 * All surfaces use semantic theme tokens only, avoid backdrop-filter in glass mode,
 * and stop auto-cycling when the user interacts or prefers reduced motion.
 */
import { useEffect, useState, type ComponentType } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import {
  AtSign,
  Blocks,
  BookMarked,
  BookOpen,
  Bot,
  Check,
  FileCode2,
  GitBranch,
  Globe,
  Kanban,
  Layers,
  LoaderCircle,
  Terminal,
  UserRound,
  Webhook
} from 'lucide-react'
import type { MessageKey } from '../../../../shared/i18n'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { FadeSwap, MOOD_PRESETS, MoodMeters } from './demo-primitives'
import {
  glassCardSurface,
  glassChipSurface,
  glassProgressTrack,
  glassRaisedTab,
  glassRecessedRail,
  glassSubCard
} from './glass-surfaces'

export type FeatureDemoId = 'worktrees' | 'bot' | 'workbench' | 'persona' | 'context'

const demoSurface = cn('relative flex h-64 w-full flex-col overflow-hidden rounded-2xl p-4', glassCardSurface)
const demoRail = cn('mb-3 flex items-center gap-1 rounded-xl p-1', glassRecessedRail)
const demoActivePill = cn('absolute inset-0 rounded-lg', glassRaisedTab)
const demoSubPanel = cn('rounded-xl', glassSubCard)
const demoCodePanel = cn(
  'flex flex-1 flex-col justify-center rounded-xl p-3 font-mono text-[11px]',
  glassSubCard,
  'solid:border-code-border solid:bg-code-background'
)
const demoCaption = cn('rounded-xl px-3 py-2 text-xs text-muted-foreground', glassRecessedRail)
const activePrimaryGlow =
  'absolute inset-0 rounded-xl border border-primary/50 bg-primary/14 bg-[image:var(--glass-button-sheen)] shadow-[0_4px_14px_-4px_color-mix(in_srgb,var(--primary)_40%,transparent),var(--glass-card-edge-shadow)] solid:bg-none solid:shadow-none'

function useDemoCycle(length: number, intervalMs: number) {
  const reduced = useReducedMotion()
  const [hovered, setHovered] = useState(false)
  const [index, setIndex] = useState(0)

  useEffect(() => {
    if (reduced || hovered) return
    const id = window.setInterval(() => setIndex((current) => (current + 1) % length), intervalMs)
    return () => window.clearInterval(id)
  }, [hovered, intervalMs, length, reduced])

  return {
    index,
    setIndex,
    hoverProps: { onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false) }
  }
}

function ActiveGlow({ layoutId }: { layoutId: string }) {
  const reduced = useReducedMotion()
  return (
    <motion.span
      layoutId={layoutId}
      transition={reduced ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 32 }}
      className={activePrimaryGlow}
    />
  )
}

function DemoTabRail({
  layoutId,
  activeIndex,
  onSelect,
  tabs
}: {
  layoutId: string
  activeIndex: number
  onSelect: (index: number) => void
  tabs: ReadonlyArray<{ id: string; labelKey: MessageKey; Icon: ComponentType<{ className?: string }> }>
}) {
  const t = useT()
  const reduced = useReducedMotion()
  return (
    <div className={demoRail}>
      {tabs.map(({ id, labelKey, Icon }, idx) => {
        const active = activeIndex === idx
        return (
          <button
            key={id}
            type="button"
            onClick={() => onSelect(idx)}
            className={cn(
              'relative flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors outline-none',
              active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {active ? (
              <motion.span
                layoutId={layoutId}
                transition={reduced ? { duration: 0 } : { type: 'spring', stiffness: 450, damping: 34 }}
                className={demoActivePill}
              />
            ) : null}
            <Icon className="relative size-3 shrink-0" aria-hidden="true" />
            <span className="relative truncate">{t(labelKey)}</span>
          </button>
        )
      })}
    </div>
  )
}

const WORKTREE_BRANCHES: ReadonlyArray<{
  name: string
  statusKey: MessageKey
  files: string
  detailKey: MessageKey
  running: boolean
}> = [
  { name: 'main', statusKey: 'onboarding.demoWorktreePrimary', files: '+12 / -3', detailKey: 'onboarding.demoWorktreeDetailMain', running: false },
  { name: 'feat/oauth', statusKey: 'onboarding.demoWorktreeRunning', files: '+84 / -14', detailKey: 'onboarding.demoWorktreeDetailFeat', running: true },
  { name: 'fix/scroll', statusKey: 'onboarding.demoWorktreeReady', files: '+19 / -7', detailKey: 'onboarding.demoWorktreeDetailFix', running: false }
]

const WORKBENCH_TABS = [
  { id: 'diff', labelKey: 'onboarding.demoWorkbenchDiff', Icon: FileCode2 },
  { id: 'terminal', labelKey: 'onboarding.demoWorkbenchTerminal', Icon: Terminal },
  { id: 'browser', labelKey: 'onboarding.demoWorkbenchBrowser', Icon: Globe },
  { id: 'kanban', labelKey: 'onboarding.demoWorkbenchKanban', Icon: Kanban }
] as const

const KANBAN_COLS: ReadonlyArray<{ titleKey: MessageKey; itemKey: MessageKey; cardClass: string }> = [
  { titleKey: 'onboarding.demoKanbanTodo', itemKey: 'onboarding.demoKanbanCard1', cardClass: 'border-glass-border bg-glass-prompt-foreground/6 solid:border-border/70 solid:bg-background/85' },
  { titleKey: 'onboarding.demoKanbanDoing', itemKey: 'onboarding.demoKanbanCard2', cardClass: 'border-primary/40 bg-primary/14' },
  { titleKey: 'onboarding.demoKanbanDone', itemKey: 'onboarding.demoKanbanCard3', cardClass: 'border-success/35 bg-success/12' }
]

const PERSONA_TABS = [
  { id: 'persona', labelKey: 'features.persona', Icon: UserRound },
  { id: 'session', labelKey: 'longTerm.observational', Icon: Layers },
  { id: 'long-term', labelKey: 'longTerm.title', Icon: BookMarked }
] as const

const CONTEXT_CARDS: ReadonlyArray<{ id: string; labelKey: MessageKey; detailKey: MessageKey; Icon: ComponentType<{ className?: string }> }> = [
  { id: 'skills', labelKey: 'onboarding.demoContextSkills', detailKey: 'onboarding.demoContextSkillsDetail', Icon: BookOpen },
  { id: 'mcp', labelKey: 'onboarding.demoContextMcp', detailKey: 'onboarding.demoContextMcpDetail', Icon: Webhook },
  { id: 'widget', labelKey: 'onboarding.demoContextWidget', detailKey: 'onboarding.demoContextWidgetDetail', Icon: Blocks }
]

const BOT_PROGRESS = ['25%', '68%', '100%'] as const

/** 1. Multi-project + parallel Git Worktree isolation preview. */
function WorktreeDemo() {
  const t = useT()
  const reduced = useReducedMotion()
  const { index: active, setIndex: setActive, hoverProps } = useDemoCycle(WORKTREE_BRANCHES.length, 3200)
  const selected = WORKTREE_BRANCHES[active]!

  return (
    <div className={demoSurface} {...hoverProps}>
      <div className="mb-3 flex items-center justify-between text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <GitBranch className="size-3.5 text-primary" aria-hidden="true" />
          pig-workspace
        </span>
        <span className="rounded-full bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-primary">
          {t('onboarding.demoWorktreeBadge')}
        </span>
      </div>

      <div className="flex flex-1 flex-col gap-2">
        {WORKTREE_BRANCHES.map((branch, idx) => {
          const isSelected = idx === active
          return (
            <button
              key={branch.name}
              type="button"
              onClick={() => setActive(idx)}
              className={cn(
                'relative flex cursor-pointer items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition-colors outline-none',
                isSelected ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {isSelected ? <ActiveGlow layoutId="onboarding-worktree-active" /> : null}
              <span className="relative flex min-w-0 items-center gap-2">
                {branch.running ? (
                  <motion.span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full bg-success"
                    animate={reduced ? undefined : { scale: [1, 1.35, 1], opacity: [0.65, 1, 0.65] }}
                    transition={{ duration: 1.4, repeat: Infinity }}
                  />
                ) : (
                  <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-muted-foreground/45" />
                )}
                <span className="truncate font-mono font-medium">{branch.name}</span>
              </span>
              <span className="relative flex shrink-0 items-center gap-2">
                <span className="font-mono text-[11px] text-success">{branch.files}</span>
                <span className="rounded-md bg-glass-prompt-foreground/8 px-1.5 py-0.5 text-[10px] text-muted-foreground solid:bg-muted/80">
                  {t(branch.statusKey)}
                </span>
              </span>
            </button>
          )
        })}
      </div>

      <FadeSwap motionKey={selected.name} duration={0.18} className={cn('mt-2', demoCaption)}>
        <span className="font-mono text-foreground">{selected.name}</span> · {t(selected.detailKey)}
      </FadeSwap>
    </div>
  )
}

/** 2. Bot orb, peek notification, and background task delegation preview. */
function BotDemo() {
  const t = useT()
  const reduced = useReducedMotion()
  const { index: phase, setIndex: setPhase, hoverProps } = useDemoCycle(3, 3000)
  const done = phase === 2

  return (
    <div className={demoSurface} {...hoverProps}>
      <div className="mb-3 flex items-center justify-between">
        <button
          type="button"
          onClick={() => setPhase((phase + 1) % 3)}
          className="group relative inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-primary/40 bg-primary/14 bg-[image:var(--glass-button-sheen)] px-2.5 py-1 text-xs font-medium text-primary shadow-glass-badge outline-none solid:bg-none solid:shadow-none"
        >
          <motion.span
            aria-hidden="true"
            className="flex size-4 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"
            animate={reduced ? undefined : phase === 1 ? { scale: [1, 1.1, 1] } : { scale: 1 }}
            transition={phase === 1 ? { duration: 1.2, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.18 }}
          >
            <Bot className="size-2.5" />
          </motion.span>
          <span className="leading-none">Bot</span>
        </button>

        <div className="flex items-center gap-1">
          {[0, 1, 2].map((idx) => (
            <button
              key={idx}
              type="button"
              aria-label={`Phase ${idx + 1}`}
              onClick={() => setPhase(idx)}
              className={cn(
                'h-1.5 cursor-pointer rounded-full transition-all',
                phase === idx ? 'w-5 bg-primary' : 'w-1.5 bg-muted-foreground/30 hover:bg-muted-foreground/55'
              )}
            />
          ))}
        </div>
      </div>

      <div className="flex flex-1 flex-col justify-center gap-2.5">
        <div className="self-end rounded-2xl rounded-br-sm bg-user-message-background px-3 py-2 text-xs text-user-message-foreground">
          {t('onboarding.demoBotPrompt')}
        </div>

        <motion.div
          animate={reduced ? undefined : { opacity: phase === 0 ? 0.65 : 1, y: phase === 0 ? 2 : 0 }}
          transition={{ duration: 0.22 }}
          className={cn('rounded-2xl rounded-bl-sm p-3', demoSubPanel)}
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">{t('onboarding.demoBotTaskTitle')}</span>
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                done ? 'bg-success/15 text-success' : 'bg-info/15 text-info'
              )}
            >
              {done ? (
                <Check className="size-3" aria-hidden="true" />
              ) : (
                <LoaderCircle className={cn('size-3', !reduced && 'animate-spin')} aria-hidden="true" />
              )}
              {t(done ? 'onboarding.demoBotDone' : 'onboarding.demoBotRunning')}
            </span>
          </div>
          <div className={cn('mt-2 h-1.5 w-full', glassProgressTrack)}>
            <motion.div
              className={cn('h-full rounded-full', done ? 'bg-success' : 'bg-primary')}
              animate={{ width: BOT_PROGRESS[phase] }}
              transition={reduced ? { duration: 0 } : { duration: 0.45, ease: 'easeOut' }}
            />
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            {t(done ? 'onboarding.demoBotNoticeDone' : 'onboarding.demoBotNoticeRunning')}
          </p>
        </motion.div>
      </div>
    </div>
  )
}

/** 3. Integrated workbench: Changes Diff, Terminal, Browser annotations, and Kanban board. */
function WorkbenchDemo() {
  const t = useT()
  const reduced = useReducedMotion()
  const { index: tab, setIndex: setTab, hoverProps } = useDemoCycle(WORKBENCH_TABS.length, 3400)
  const tabId = WORKBENCH_TABS[tab]!.id

  return (
    <div className={demoSurface} {...hoverProps}>
      <DemoTabRail layoutId="onboarding-workbench-tab" activeIndex={tab} onSelect={setTab} tabs={WORKBENCH_TABS} />

      <FadeSwap
        motionKey={tabId}
        className={
          tab === 0
            ? cn(demoCodePanel, 'gap-1')
            : tab === 1
              ? cn(demoCodePanel, 'gap-1.5')
              : tab === 2
                ? cn('flex flex-1 flex-col gap-2 p-3', demoSubPanel)
                : 'grid flex-1 grid-cols-3 gap-2'
        }
      >
        {tab === 0 ? (
          <>
            <div className="text-muted-foreground">src/main/session.ts</div>
            <div className="rounded px-2 py-0.5 text-muted-foreground">  const dir = dirname(path)</div>
            <div className="rounded bg-destructive-background px-2 py-0.5 text-destructive">- await writeFile(path, header)</div>
            <div className="rounded bg-success-background px-2 py-0.5 text-success">+ await mkdir(dir, &#123; recursive: true &#125;)</div>
            <div className="rounded bg-success-background px-2 py-0.5 text-success">+ await writeFile(path, header)</div>
          </>
        ) : tab === 1 ? (
          <>
            <div className="text-foreground">
              <span className="text-primary">$</span> bun run test
            </div>
            <div className="text-success">✓ 1914 pass · 0 fail</div>
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <span>$</span>
              <span className="text-foreground">bun run build</span>
              <motion.span
                aria-hidden="true"
                className="inline-block h-3.5 w-1.5 bg-primary"
                animate={reduced ? undefined : { opacity: [1, 0, 1] }}
                transition={{ duration: 0.9, repeat: Infinity }}
              />
            </div>
          </>
        ) : tab === 2 ? (
          <>
            <div className="flex items-center gap-2 rounded-lg bg-glass-prompt-foreground/7 px-2.5 py-1 text-[11px] text-muted-foreground solid:bg-muted/75">
              <Globe className="size-3 shrink-0 text-primary" aria-hidden="true" />
              <span className="truncate font-mono">http://localhost:5173</span>
            </div>
            <div className="relative flex flex-1 items-center justify-between rounded-lg bg-glass-prompt-foreground/4 px-3 py-2 solid:bg-muted/45">
              <div className="space-y-1.5">
                <div className="h-2.5 w-24 rounded-full bg-foreground/20" />
                <div className="h-2 w-36 rounded-full bg-muted-foreground/25" />
              </div>
              <motion.div
                animate={reduced ? undefined : { y: [0, -3, 0] }}
                transition={{ duration: 2, repeat: Infinity }}
                className="rounded-lg bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground shadow-sm"
              >
                {t('onboarding.demoBrowserPin')}
              </motion.div>
            </div>
          </>
        ) : (
          KANBAN_COLS.map((col) => (
            <div key={col.titleKey} className="flex flex-col gap-1.5 rounded-xl bg-glass-prompt-foreground/5 p-2 solid:bg-muted/55">
              <div className="text-[10px] font-medium text-muted-foreground">{t(col.titleKey)}</div>
              <div className={cn('rounded-lg border p-2 text-[11px] font-medium text-foreground', col.cardClass)}>
                {t(col.itemKey)}
              </div>
            </div>
          ))
        )}
      </FadeSwap>
    </div>
  )
}

/** 4. Persona (SOUL + USER + interactive mood shifts) & two-layer memory preview. */
function PersonaMemoryDemo() {
  const t = useT()
  const reduced = useReducedMotion()
  const { index: tab, setIndex: setTab, hoverProps } = useDemoCycle(PERSONA_TABS.length, 4200)
  const [moodIdx, setMoodIdx] = useState(0)
  const mood = MOOD_PRESETS[moodIdx]!
  const tabId = PERSONA_TABS[tab]!.id

  return (
    <div className={demoSurface} {...hoverProps}>
      <DemoTabRail layoutId="onboarding-persona-tab" activeIndex={tab} onSelect={setTab} tabs={PERSONA_TABS} />

      <FadeSwap
        motionKey={tabId}
        className={tab === 0 ? 'flex flex-1 flex-col gap-2' : 'flex flex-1 flex-col justify-between gap-2'}
      >
        {tab === 0 ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 text-[11px]">
                {(['persona.soulTitle', 'persona.userTitle'] as const).map((key) => (
                  <span key={key} className={cn('rounded-md px-2 py-0.5 font-medium text-foreground', glassChipSurface)}>
                    {t(key)}
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-1">
                {MOOD_PRESETS.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setMoodIdx(idx)}
                    className={cn(
                      'cursor-pointer rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors outline-none',
                      moodIdx === idx
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-glass-prompt-foreground/8 text-muted-foreground hover:bg-glass-prompt-foreground/14 hover:text-foreground solid:bg-muted/80'
                    )}
                  >
                    {t(item.labelKey)}
                  </button>
                ))}
              </div>
            </div>

            <MoodMeters preset={mood} className={cn('px-3 py-2', demoSubPanel)} />

            <FadeSwap motionKey={mood.id} duration={0.14} enterY={3} exitY={-3} className={cn('mt-auto text-foreground', demoCaption)}>
              <div className="line-clamp-1">{t(mood.shortReplyKey)}</div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">{t('onboarding.demoPersonaMoodShort')}</div>
            </FadeSwap>
          </>
        ) : tab === 1 ? (
          <>
            <div className={cn('p-3', demoSubPanel)}>
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground">{t('onboarding.demoSessionTitle')}</span>
                <span className="font-mono text-[11px] text-primary">140k → 22k</span>
              </div>
              <div className="mt-2.5 flex items-center gap-2">
                <div className={cn('h-1.5 flex-1', glassProgressTrack)}>
                  <motion.div
                    className="h-full rounded-full bg-primary"
                    initial={reduced ? { width: '28%' } : { width: '88%' }}
                    animate={{ width: '28%' }}
                    transition={reduced ? { duration: 0 } : { duration: 1.1, ease: 'easeOut' }}
                  />
                </div>
                <span className="text-[11px] text-success">{t('onboarding.demoSessionBadge')}</span>
              </div>
            </div>
            <div className={demoCaption}>{t('onboarding.demoSessionDetail')}</div>
          </>
        ) : (
          <>
            <div className={cn('flex flex-col gap-1.5 p-3', demoSubPanel)}>
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono text-foreground">memory/preferences.md</span>
                <span className="rounded-full bg-success/15 px-2 py-0.5 text-[10px] font-medium text-success">
                  {t('onboarding.demoLongTermSaved')}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono text-foreground">memory/projects/pig.md</span>
                <span className="text-[11px] text-muted-foreground">{t('onboarding.demoLongTermDream')}</span>
              </div>
            </div>
            <div className={demoCaption}>{t('onboarding.demoLongTermDetail')}</div>
          </>
        )}
      </FadeSwap>
    </div>
  )
}

/** 5. @ Mentions, Skills, MCP, and interactive Widgets preview. */
function ContextDemo() {
  const t = useT()
  const { index: active, setIndex: setActive, hoverProps } = useDemoCycle(CONTEXT_CARDS.length, 3000)
  const current = CONTEXT_CARDS[active]!

  return (
    <div className={demoSurface} {...hoverProps}>
      <div className={cn('p-3', demoSubPanel)}>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="inline-flex items-center gap-1 rounded-md bg-primary/14 px-2 py-0.5 font-mono text-[11px] font-medium text-primary">
            <AtSign className="size-3" aria-hidden="true" />
            App.tsx
          </span>
          <span className="inline-flex items-center gap-1 rounded-md bg-info/14 px-2 py-0.5 font-mono text-[11px] font-medium text-info">
            /review
          </span>
          <span className="text-muted-foreground">{t('onboarding.demoContextPrompt')}</span>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2">
        {CONTEXT_CARDS.map(({ id, labelKey, Icon }, idx) => {
          const selected = idx === active
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActive(idx)}
              className={cn(
                'relative flex cursor-pointer flex-col items-center gap-1.5 rounded-xl px-2 py-2.5 text-center text-[11px] font-medium transition-colors outline-none',
                selected ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {selected ? <ActiveGlow layoutId="onboarding-context-pill" /> : null}
              <Icon className={cn('relative size-4', selected ? 'text-primary' : 'text-muted-foreground')} aria-hidden="true" />
              <span className="relative truncate">{t(labelKey)}</span>
            </button>
          )
        })}
      </div>

      <FadeSwap motionKey={current.id} className={cn('mt-auto', demoCaption)}>
        {t(current.detailKey)}
      </FadeSwap>
    </div>
  )
}

const DEMO_COMPONENTS: Record<FeatureDemoId, ComponentType> = {
  worktrees: WorktreeDemo,
  bot: BotDemo,
  workbench: WorkbenchDemo,
  persona: PersonaMemoryDemo,
  context: ContextDemo
}

export function FeatureDemoCanvas({ feature }: { feature: FeatureDemoId }) {
  const Demo = DEMO_COMPONENTS[feature]
  return (
    <FadeSwap motionKey={feature} duration={0.18} enterY={6} className="w-full">
      <Demo />
    </FadeSwap>
  )
}
