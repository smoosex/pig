/**
 * Shared left slide-over drawer primitive for full-window stages (BotTaskDrawer & KanbanFilterDrawer).
 * Handles Esc capture dismissal, reduced-motion transitions, glass overlay material, and scroll chrome.
 */
import { useEffect, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { X } from 'lucide-react'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { Button } from './button'
import { ScrollArea } from './scroll-area'

export function SlideOverDrawer({
  open,
  onClose,
  title,
  ariaLabel,
  headerExtra,
  widthClass = 'w-90',
  drawerKey,
  drawerAttrs,
  children
}: {
  open: boolean
  onClose: () => void
  title: string
  ariaLabel?: string
  headerExtra?: ReactNode
  widthClass?: string
  drawerKey: string
  drawerAttrs?: Record<string, string | boolean | undefined>
  children: ReactNode
}) {
  const t = useT()
  const prefersReduced = useReducedMotion()

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, onClose])

  return (
    <div className="pointer-events-none absolute inset-0 z-30 [clip-path:inset(-2px_0_-48px_calc(0.5rem-1px))]">
      <AnimatePresence>
        {open ? (
          <motion.aside
            key={drawerKey}
            data-stage-overlay=""
            role="dialog"
            aria-label={ariaLabel ?? title}
            {...drawerAttrs}
            initial={prefersReduced ? { opacity: 0 } : { x: '-100%' }}
            animate={prefersReduced ? { opacity: 1 } : { x: 0 }}
            exit={prefersReduced ? { opacity: 0 } : { x: '-100%' }}
            transition={{ duration: prefersReduced ? 0.12 : 0.18, ease: [0.22, 1, 0.36, 1] }}
            className={cn(
              'pointer-events-auto absolute top-0 bottom-2 left-2 flex max-w-[calc(100%-1rem)] flex-col overflow-hidden rounded-xl',
              widthClass,
              'bg-glass-overlay-background bg-(image:--glass-overlay-sheen) text-glass-prompt-foreground shadow-glass-overlay ring-1 ring-glass-overlay-border',
              'solid:border solid:border-border solid:bg-popover solid:bg-none solid:text-popover-foreground solid:shadow-xl solid:ring-0'
            )}
          >
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-glass-border px-3.5 solid:border-border/60">
              <span className="text-xs font-semibold text-glass-prompt-foreground solid:text-foreground">
                {title}
              </span>
              <div className="flex items-center gap-1.5">
                {headerExtra}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('bot.actions.dismiss')}
                  onClick={onClose}
                  className="rounded-full text-muted-foreground hover:text-glass-prompt-foreground solid:hover:text-foreground"
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>

            <ScrollArea className="min-h-0 flex-1">
              {children}
            </ScrollArea>
          </motion.aside>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
