/**
 * On-demand left slide-over task ledger drawer inside BotPage (360px wide).
 * Supports Active / All filtering, Esc dismissal, and direct actions on every BotTask.
 */
import { useCallback, useId, useMemo, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { isBotTaskActive } from '../../../../shared/bot'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { useBotStore } from '../../stores/bot'
import { SlideOverDrawer } from '../ui/slide-over-drawer'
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

  const close = useCallback(() => setDrawerOpen(false), [setDrawerOpen])

  return (
    <SlideOverDrawer
      open={open}
      onClose={close}
      title={t('bot.tasksDrawerTitle')}
      widthClass="w-90"
      drawerKey="bot-task-drawer"
      drawerAttrs={{ 'data-bot-overlay': '', 'data-bot-task-drawer': '' }}
      headerExtra={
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
      }
    >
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
    </SlideOverDrawer>
  )
}
