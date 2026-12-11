/**
 * Non-intrusive peek bubble anchored under BotOrbButton whenever Bot sends a message,
 * a background task needs approval, or persona mood subtly shifts.
 * Priority: approval / Bot message peek > lightweight mood whisper (never bumps unread).
 * Tagged with data-bot-overlay so native WebContentsView snapshots freeze smoothly underneath.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { X } from 'lucide-react'
import { useT } from '../../hooks/useT'
import { getBotOrbAnchor, useBotStore } from '../../stores/bot'
import { usePersonaMoodStore } from '../../stores/persona-mood'
import { cn } from '../../lib/utils'

const AUTO_DISMISS_MS = 6_000
const MOOD_DISMISS_MS = 4_500
const BUBBLE_WIDTH = 304
const MOOD_BUBBLE_MAX_WIDTH = 272

export function BotPeekBubble({ hidden = false }: { hidden?: boolean } = {}) {
  const t = useT()
  const prefersReduced = useReducedMotion()
  const open = useBotStore((s) => s.open)
  const peek = useBotStore((s) => s.peek)
  const openBot = useBotStore((s) => s.openBot)
  const dismissPeek = useBotStore((s) => s.dismissPeek)

  const moodNotice = usePersonaMoodStore((s) => s.notice)
  const dismissMoodNotice = usePersonaMoodStore((s) => s.dismissNotice)

  const [paused, setPaused] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number; caretLeft: number }>({
    left: 16,
    top: 46,
    caretLeft: 24
  })
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showBotPeek = !open && !hidden && peek !== null
  const showMoodPeek = !showBotPeek && !hidden && moodNotice !== null

  // A priority Bot message/approval supersedes any active mood whisper so stale whispers never resurface later.
  useEffect(() => {
    if (showBotPeek && moodNotice !== null) dismissMoodNotice()
  }, [showBotPeek, moodNotice, dismissMoodNotice])
  const visible = showBotPeek || showMoodPeek
  const isApproval = showBotPeek && peek?.message.kind === 'approval'
  const activeKey = showBotPeek ? `bot:${peek!.message.id}` : showMoodPeek ? `mood:${moodNotice!.id}` : null
  const maxWidth = showBotPeek ? BUBBLE_WIDTH : MOOD_BUBBLE_MAX_WIDTH

  // Anchor below the BotOrbButton with viewport clamping
  useLayoutEffect(() => {
    if (!visible) return
    const update = () => {
      const anchor = getBotOrbAnchor() ?? document.querySelector<HTMLElement>('[data-bot-orb-button]')
      if (!anchor) return
      const rect = anchor.getBoundingClientRect()
      const maxLeft = Math.max(12, window.innerWidth - maxWidth - 12)
      const left = Math.min(Math.max(12, rect.left - 8), maxLeft)
      const caretLeft = Math.min(maxWidth - 20, Math.max(16, rect.left + rect.width / 2 - left))
      setPos({ left, top: rect.bottom + 8, caretLeft })
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [visible, activeKey, maxWidth])

  // Auto-dismiss Bot messages after 6s and mood whispers after 4.5s; approvals never auto-dismiss.
  useEffect(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (!visible || isApproval || paused) return
    timerRef.current = setTimeout(() => {
      if (showBotPeek) dismissPeek()
      else dismissMoodNotice()
    }, showBotPeek ? AUTO_DISMISS_MS : MOOD_DISMISS_MS)
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [visible, showBotPeek, isApproval, paused, activeKey, peek?.extraCount, dismissPeek, dismissMoodNotice])

  if (typeof document === 'undefined') return null

  const badgeText = isApproval
    ? t('bot.peek.approvalNeeded')
    : peek?.message.statusBadge
      ? t(`bot.taskStatus.${peek.message.statusBadge}` as Parameters<typeof t>[0])
      : null

  const moodDotClass =
    moodNotice?.kind === 'bright' || moodNotice?.kind === 'lively'
      ? 'bg-primary'
      : moodNotice?.kind === 'subdued' || moodNotice?.kind === 'tired'
        ? 'bg-muted-foreground/75'
        : 'bg-primary/65'

  return createPortal(
    <AnimatePresence>
      {showBotPeek && peek ? (
        <motion.div
          key={`bot:${peek.message.id}`}
          data-bot-overlay
          data-bot-peek-bubble
          role={isApproval ? 'alert' : 'status'}
          aria-live={isApproval ? 'assertive' : 'polite'}
          style={{
            position: 'fixed',
            left: pos.left,
            top: pos.top,
            width: BUBBLE_WIDTH,
            transformOrigin: `${pos.caretLeft}px -6px`
          }}
          initial={prefersReduced ? { opacity: 0 } : { opacity: 0, scale: 0.88, y: -6 }}
          animate={prefersReduced ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
          exit={prefersReduced ? { opacity: 0 } : { opacity: 0, scale: 0.9, y: -4 }}
          transition={{ type: 'spring', stiffness: 440, damping: 30 }}
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocusCapture={() => setPaused(true)}
          onBlurCapture={() => setPaused(false)}
          className={cn(
            'z-50 rounded-xl p-3 text-left text-xs text-popover-foreground select-none',
            'bg-glass-popover-background bg-(image:--glass-popover-sheen) shadow-glass-popover ring-1 ring-glass-content-border',
            'solid:bg-popover solid:bg-none solid:border solid:border-border solid:shadow-lg solid:ring-0',
            isApproval && 'ring-warning/60 solid:border-warning/70'
          )}
        >
          {/* Caret pointing to the orb */}
          <span
            aria-hidden="true"
            style={{ left: pos.caretLeft - 5 }}
            className="pointer-events-none absolute -top-1.5 size-2.5 rotate-45 border-t border-l border-glass-content-border bg-glass-popover-background solid:border-border solid:bg-popover"
          />
          <div className="flex items-start gap-2">
            <button
              type="button"
              onClick={() => openBot()}
              className="min-w-0 flex-1 text-left outline-none focus-visible:underline"
            >
              {(badgeText || peek.message.projectName) ? (
                <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium">
                  <span
                    className={cn(
                      'inline-block size-1.5 shrink-0 rounded-full',
                      isApproval ? 'bg-warning' : 'bg-primary'
                    )}
                  />
                  {badgeText ? (
                    <span className={cn(isApproval ? 'text-warning' : 'text-foreground')}>
                      {badgeText}
                    </span>
                  ) : null}
                  {peek.message.projectName ? (
                    <span className="truncate text-muted-foreground">· {peek.message.projectName}</span>
                  ) : null}
                </div>
              ) : null}
              <p className="line-clamp-2 leading-relaxed text-foreground/95 break-words">
                {peek.message.text}
              </p>
              {peek.extraCount > 0 ? (
                <div className="mt-1 text-right text-[11px] font-medium text-primary">
                  {t('bot.peek.unreadMore', { count: peek.extraCount })}
                </div>
              ) : null}
            </button>
            <button
              type="button"
              aria-label={t('bot.actions.dismiss')}
              onClick={(e) => {
                e.stopPropagation()
                dismissPeek()
              }}
              className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>
        </motion.div>
      ) : showMoodPeek && moodNotice ? (
        <motion.button
          key={`mood:${moodNotice.id}`}
          type="button"
          data-bot-overlay
          data-bot-mood-bubble
          data-mood-kind={moodNotice.kind}
          role="status"
          aria-live="polite"
          aria-label={t('bot.actions.dismiss')}
          style={{
            position: 'fixed',
            left: pos.left,
            top: pos.top,
            maxWidth: MOOD_BUBBLE_MAX_WIDTH,
            transformOrigin: `${pos.caretLeft}px -6px`
          }}
          initial={prefersReduced ? { opacity: 0 } : { opacity: 0, scale: 0.9, y: -5 }}
          animate={prefersReduced ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
          exit={prefersReduced ? { opacity: 0 } : { opacity: 0, scale: 0.92, y: -4 }}
          transition={{ type: 'spring', stiffness: 460, damping: 32 }}
          onClick={() => dismissMoodNotice()}
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocus={() => setPaused(true)}
          onBlur={() => setPaused(false)}
          className={cn(
            'z-50 flex w-fit cursor-pointer items-start gap-2 rounded-xl px-3 py-2 text-left text-xs text-popover-foreground outline-none select-none',
            'bg-glass-popover-background bg-(image:--glass-popover-sheen) shadow-glass-popover ring-1 ring-glass-content-border',
            'focus-visible:ring-2 focus-visible:ring-focus-ring',
            'solid:bg-popover solid:bg-none solid:border solid:border-border solid:shadow-lg solid:ring-0'
          )}
        >
          <span
            aria-hidden="true"
            style={{ left: pos.caretLeft - 5 }}
            className="pointer-events-none absolute -top-1.5 size-2.5 rotate-45 border-t border-l border-glass-content-border bg-glass-popover-background solid:border-border solid:bg-popover"
          />
          <span
            aria-hidden="true"
            className={cn('mt-1.5 inline-block size-1.5 shrink-0 rounded-full', moodDotClass)}
          />
          <span className="line-clamp-2 min-w-0 leading-relaxed text-foreground/95 break-words">
            {moodNotice.text}
          </span>
        </motion.button>
      ) : null}
    </AnimatePresence>,
    document.body
  )
}
