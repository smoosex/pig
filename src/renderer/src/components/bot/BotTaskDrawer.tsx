/**
 * On-demand left slide-over task ledger drawer inside BotPage (360px wide).
 * Supports Active / All filtering, Esc dismissal, and direct actions on every BotTask.
 */
import { useEffect, useId, useMemo, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { X } from 'lucide-react'
import { isBotTaskActive } from '../../../../shared/bot'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { useBotStore } from '../../stores/bot'
import { Button } from '../ui/button'
import { ScrollArea } from '../ui/scroll-area'
import { BotTaskCard, type BotTaskNavigation } from './BotTaskCard'

export function BotTaskDrawer({
  active = true,
  navigation
}: {
  active?: boolean
  navigation: BotTaskNavigation
}) {
  const t = useT()
  const filterId = useId()
  const prefersReduced = useReducedMotion()
  const drawerOpen = useBotStore((s) => s.drawerOpen)
  const open = active && drawerOpen
  const focusedTaskId = useBotStore((s) => s.focusedTaskId)
  const tasks = useBotStore((s) => s.tasks)
  const setDrawerOpen = useBotStore((s) => s.setDrawerOpen)

  const [filter, setFilter] = useState<'active' | 'all'>('all')

  const activeCount = useMemo(() => tasks.filter((item) => isBotTaskActive(item.status)).length, [tasks])
  const filtered = useMemo(() => {
    const base = filter === 'active' ? tasks.filter((item) => isBotTaskActive(item.status)) : tasks
    return [...base].sort((a, b) => b.updatedAt - a.updatedAt)
  }, [tasks, filter])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setDrawerOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, setDrawerOpen])

  return (
    <div className="pointer-events-none absolute inset-0 z-30 [clip-path:inset(-2px_0_-48px_calc(0.5rem-1px))]">
      <AnimatePresence>
        {open ? (
          <motion.aside
            key="bot-task-drawer"
            data-bot-overlay
            data-bot-task-drawer
            role="dialog"
            aria-label={t('bot.tasksDrawerTitle')}
            initial={prefersReduced ? { opacity: 0 } : { x: '-100%' }}
            animate={prefersReduced ? { opacity: 1 } : { x: 0 }}
            exit={prefersReduced ? { opacity: 0 } : { x: '-100%' }}
            transition={{ duration: prefersReduced ? 0.12 : 0.18, ease: [0.22, 1, 0.36, 1] }}
            className={cn(
              'pointer-events-auto absolute top-0 bottom-2 left-2 flex w-90 max-w-[calc(100%-1rem)] flex-col overflow-hidden rounded-xl',
              'bg-glass-overlay-background bg-(image:--glass-overlay-sheen) text-glass-prompt-foreground shadow-glass-overlay ring-1 ring-glass-overlay-border',
              'solid:border solid:border-border solid:bg-popover solid:bg-none solid:text-popover-foreground solid:shadow-xl solid:ring-0'
            )}
          >
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-glass-border px-3.5 solid:border-border/60">
              <span className="text-xs font-semibold text-glass-prompt-foreground solid:text-foreground">
                {t('bot.tasksDrawerTitle')}
              </span>
              <div className="flex items-center gap-1.5">
                <div className="inline-flex items-center rounded-full bg-glass-tab-bar-background p-0.5 text-[11px] solid:bg-foreground/6">
                  {(['active', 'all'] as const).map((mode) => {
                    const selected = filter === mode
                    const label =
                      mode === 'active'
                        ? `${t('bot.tasksFilterActive')} (${activeCount})`
                        : `${t('bot.tasksFilterAll')} (${tasks.length})`
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setFilter(mode)}
                        className={cn(
                          'relative rounded-full px-2.5 py-0.5 transition-colors',
                          selected
                            ? 'font-medium text-glass-prompt-foreground solid:text-foreground'
                            : 'text-muted-foreground hover:text-glass-prompt-foreground solid:hover:text-foreground'
                        )}
                      >
                        {selected ? (
                          <motion.span
                            layoutId={filterId}
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 rounded-full bg-glass-tab-active-background bg-(image:--glass-tab-active-sheen) shadow-glass-tab-active inset-ring inset-ring-glass-tab-active-border solid:bg-background solid:bg-none solid:shadow-2xs solid:inset-ring-0"
                            transition={
                              prefersReduced ? { duration: 0 } : { type: 'spring', visualDuration: 0.14, bounce: 0 }
                            }
                          />
                        ) : null}
                        <span className="relative">{label}</span>
                      </button>
                    )
                  })}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('bot.actions.dismiss')}
                  onClick={() => setDrawerOpen(false)}
                  className="rounded-full text-muted-foreground hover:text-glass-prompt-foreground solid:hover:text-foreground"
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>

            <ScrollArea className="min-h-0 flex-1">
              <div className="flex flex-col gap-2.5 p-3">
                {filtered.length === 0 ? (
                  <p className="py-12 text-center text-xs text-muted-foreground">{t('bot.tasksEmpty')}</p>
                ) : (
                  filtered.map((task) => (
                    <BotTaskCard
                      key={task.taskId}
                      task={task}
                      highlighted={task.taskId === focusedTaskId}
                      navigation={navigation}
                    />
                  ))
                )}
              </div>
            </ScrollArea>
          </motion.aside>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
