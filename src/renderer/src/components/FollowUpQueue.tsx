import { useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useIsPresent, usePresenceData, useReducedMotion } from 'motion/react'
import { Clock3, CornerDownRight, SquarePen, Trash2 } from 'lucide-react'
import { formatExpandedSkillPreview, parseExpandedSkillPrompt } from '../../../shared/skill-mentions'
import { queuedRowsMatch, reconcileQueuedRows, type QueuedMessageRow, type QueueRowChange } from '../chat/follow-ups'
import type { FollowUpAction, PromptStreamingBehavior } from '../ipc/api'
import { useSessionsStore } from '../stores/sessions'
import { useT } from '../hooks/useT'
import { cn } from '../lib/utils'
import { SkillMentionChip } from './SkillMentionChip'
import { Button } from './ui/button'
import { Badge } from './ui/badge'
import { ScrollArea } from './ui/scroll-area'

const EMPTY_MESSAGES: string[] = []
const EASE = [0.22, 1, 0.36, 1] as const
const MAX_LIST_HEIGHT = 3 * 32 + 2 * 4
const ROW_BACKGROUNDS = [
  'solid:bg-chart-1/8 solid:hover:bg-chart-1/16 solid:focus-within:bg-chart-1/16',
  'solid:bg-chart-2/8 solid:hover:bg-chart-2/16 solid:focus-within:bg-chart-2/16',
  'solid:bg-chart-3/8 solid:hover:bg-chart-3/16 solid:focus-within:bg-chart-3/16',
  'solid:bg-chart-4/8 solid:hover:bg-chart-4/16 solid:focus-within:bg-chart-4/16',
  'solid:bg-chart-5/8 solid:hover:bg-chart-5/16 solid:focus-within:bg-chart-5/16'
] as const

function QueueRow({
  row,
  colorIndex,
  busy,
  error,
  allowSendSteering = false,
  onAction,
  onExitComplete
}: {
  row: QueuedMessageRow
  colorIndex: number
  busy: boolean
  error?: string
  allowSendSteering?: boolean
  onAction: (row: QueuedMessageRow, action: FollowUpAction) => void
  onExitComplete: () => void
}) {
  const t = useT()
  const present = useIsPresent()
  const reducedMotion = useReducedMotion()
  const dismissedRows = usePresenceData() as ReadonlySet<string> | undefined
  const StatusIcon = row.mode === 'steer' ? CornerDownRight : Clock3
  const expandedSkill = !error && row.text ? parseExpandedSkillPrompt(row.text) : null
  const plainLabel = expandedSkill ? formatExpandedSkillPreview(expandedSkill) : row.text

  return (
    <motion.li
      layout="position"
      initial={{ opacity: 0, x: 0, y: reducedMotion ? 0 : 12 }}
      animate={{ opacity: 1, x: 0, y: 0 }}
      variants={{
        exit: {
          opacity: 0,
          x: reducedMotion ? 0 : dismissedRows?.has(row.id) ? '-100%' : '100%',
          y: 0,
          transition: { duration: reducedMotion ? 0 : 0.2, ease: 'easeIn' }
        }
      }}
      exit="exit"
      onAnimationComplete={(definition) => {
        if (definition === 'exit') onExitComplete()
      }}
      transition={{ duration: reducedMotion ? 0 : 0.24, ease: EASE }}
      inert={!present}
      aria-hidden={!present}
      data-queue-id={row.id}
      data-queue-mode={row.mode}
      className={cn(
        'group flex h-8 min-w-0 shrink-0 items-center gap-1.5 rounded-lg bg-glass-prompt-foreground/5 px-2 text-xs transition-colors duration-150 hover:bg-glass-prompt-foreground/10 focus-within:bg-glass-prompt-foreground/10 motion-reduce:transition-none',
        ROW_BACKGROUNDS[colorIndex % ROW_BACKGROUNDS.length]
      )}
    >
      <span className="relative flex size-6 shrink-0 items-center justify-center">
        <StatusIcon
          className="size-3.5 transition-opacity duration-150 group-hover:opacity-0 group-focus-within:opacity-0 motion-reduce:transition-none"
          aria-hidden="true"
        />
        <span className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 motion-reduce:transition-none">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="font-normal"
            aria-label={t('followUp.deleteAria')}
            title={t('common.delete')}
            disabled={busy || !present}
            onClick={() => onAction(row, 'dismiss')}
          >
            <Trash2 />
          </Button>
        </span>
      </span>
      <Badge variant={row.mode === 'steer' ? 'secondary' : 'outline'}>
        {t(row.mode === 'steer' ? 'followUp.pendingSteer' : 'followUp.pendingFollowUp')}
      </Badge>
      <span
        className="min-w-0 flex-1 truncate"
        title={error ?? plainLabel}
        role={error ? 'alert' : undefined}
      >
        {error ?? (expandedSkill ? (
          <>
            <SkillMentionChip name={expandedSkill.name} location={expandedSkill.location} />
            {expandedSkill.userMessage ? ` ${expandedSkill.userMessage}` : null}
          </>
        ) : (row.text || t('common.image')))}
      </span>
      <div className="pointer-events-none flex max-w-0 shrink-0 items-center overflow-hidden opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:max-w-full group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:max-w-full group-focus-within:opacity-100 motion-reduce:transition-none">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('followUp.edit')}
          title={t('followUp.edit')}
          disabled={busy || !present}
          onClick={() => onAction(row, 'edit')}
        >
          <SquarePen />
        </Button>
      </div>
      {row.mode === 'followUp' || allowSendSteering ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('followUp.steer')}
          title={t('followUp.steer')}
          disabled={busy || !present}
          onClick={() => onAction(row, 'steer')}
        >
          <CornerDownRight />
        </Button>
      ) : null}
    </motion.li>
  )
}

export function QueuedMessagesBar({
  steering,
  followUp,
  allowSendSteering = false,
  onAction
}: {
  steering: readonly string[]
  followUp: readonly string[]
  allowSendSteering?: boolean
  onAction: (index: number, action: FollowUpAction, mode: PromptStreamingBehavior) => Promise<void>
}) {
  const nextId = useRef(0)
  const rowChange = useRef<QueueRowChange | undefined>(undefined)
  const dismissedRows = useRef(new Set<string>())
  const actionInFlight = useRef(false)
  const latestQueues = useRef({ steering, followUp })
  latestQueues.current = { steering, followUp }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ id: string; message: string } | null>(null)
  const [rows, setRows] = useState<QueuedMessageRow[]>([])
  const listRef = useRef<HTMLUListElement>(null)
  const [listHeight, setListHeight] = useState(0)
  const reducedMotion = useReducedMotion()
  const t = useT()

  useLayoutEffect(() => {
    if (busy || queuedRowsMatch(rows, steering, followUp)) return
    const change = rowChange.current
    rowChange.current = undefined
    setRows((previous) => reconcileQueuedRows(
      previous,
      steering,
      followUp,
      () => `queued-message-${++nextId.current}`,
      change
    ))
  }, [followUp, steering, busy, rows])

  useLayoutEffect(() => {
    if (rows.length === 0) {
      setListHeight(0)
      return
    }
    const list = listRef.current
    if (!list) return
    const measure = () => setListHeight(Math.min(MAX_LIST_HEIGHT, list.getBoundingClientRect().height))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => observer.disconnect()
  }, [rows.length])

  const runAction = async (row: QueuedMessageRow, action: FollowUpAction) => {
    if (actionInFlight.current) return
    const index = rows.filter((item) => item.mode === row.mode).findIndex((item) => item.id === row.id)
    if (index < 0 || !queuedRowsMatch(rows, latestQueues.current.steering, latestQueues.current.followUp)) return

    actionInFlight.current = true
    setBusy(true)
    setError(null)
    try {
      await onAction(index, action, row.mode)
      if (action === 'dismiss' || action === 'edit') dismissedRows.current.add(row.id)
      rowChange.current = action === 'steer' ? { promotedId: row.id } : { removedId: row.id }
    } catch (reason) {
      setError({ id: row.id, message: reason instanceof Error ? reason.message : t('followUp.failed') })
    } finally {
      actionInFlight.current = false
      setBusy(false)
    }
  }

  const visible = listHeight > 0

  return (
    <motion.div
      className="relative w-full shrink-0 @min-2xl/composer-column:w-1/2"
      initial={{ height: 0 }}
      animate={{ height: visible ? listHeight + 22 : 0 }}
      transition={{ duration: reducedMotion ? 0 : 0.26, ease: EASE }}
      aria-hidden={!visible}
      inert={!visible}
      data-slot="follow-up-queue"
    >
      <motion.div
        className="absolute inset-x-0 top-0 bottom-2 overflow-hidden rounded-xl border border-glass-card-border bg-glass-popover-background bg-[image:var(--glass-popover-sheen)] p-1.5 text-glass-prompt-foreground shadow-glass-popover solid:border-border solid:bg-popover solid:bg-none solid:text-popover-foreground solid:shadow-sm"
        initial={{ opacity: 0, y: reducedMotion ? 0 : 12 }}
        animate={{ opacity: visible ? 1 : 0, y: visible || reducedMotion ? 0 : 12 }}
        transition={{ duration: reducedMotion ? 0 : 0.22, ease: EASE }}
      >
        <ScrollArea layoutScroll className="h-full min-h-0 [&_[data-slot=scroll-area-viewport]]:overscroll-contain">
          <ul ref={listRef} aria-label={t('followUp.list')} className="relative flex flex-col gap-1">
            <AnimatePresence mode="sync" custom={dismissedRows.current}>
              {rows.map((row, index) => (
                <QueueRow
                  key={row.id}
                  row={row}
                  colorIndex={index}
                  busy={busy}
                  error={error?.id === row.id ? error.message : undefined}
                  allowSendSteering={allowSendSteering}
                  onAction={(item, action) => void runAction(item, action)}
                  onExitComplete={() => {
                    dismissedRows.current.delete(row.id)
                  }}
                />
              ))}
            </AnimatePresence>
          </ul>
        </ScrollArea>
      </motion.div>
    </motion.div>
  )
}

export function FollowUpQueue({ sessionId }: { sessionId: string | null }) {
  const messages = useSessionsStore((state) =>
    sessionId ? (state.runtime[sessionId]?.followUpMessages ?? EMPTY_MESSAGES) : EMPTY_MESSAGES
  )
  const steering = useSessionsStore((state) =>
    sessionId ? (state.runtime[sessionId]?.steeringMessages ?? EMPTY_MESSAGES) : EMPTY_MESSAGES
  )
  const queueAction = useSessionsStore((state) => state.queueFollowUpAction)

  return (
    <QueuedMessagesBar
      steering={steering}
      followUp={messages}
      onAction={async (index, action, mode) => {
        if (!sessionId) return
        await queueAction(sessionId, index, action, mode)
      }}
    />
  )
}
