/**
 * Single-row floating live task strip pinned under the BotPage top bar.
 * Only renders when active tasks exist; prioritizes blocked_approval > starting > running
 * and folds excess tasks into a +M capsule after 3 total slots.
 */
import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  ArrowUpRight,
  Brain,
  CheckCircle2,
  FileText,
  FlaskConical,
  GitFork,
  Globe,
  LoaderCircle,
  Pencil,
  Search,
  Square,
  Terminal,
  Wrench
} from 'lucide-react'
import { toast } from 'sonner'
import { baseName } from '../../../../shared/paths'
import type { BotTask, BotTaskLiveProgress, BotTaskLiveStage } from '../../../../shared/bot'
import { useT } from '../../hooks/useT'
import { botColumn } from '../../chat/layout'
import { failureMessage } from '../../lib/ipc-error'
import { cn } from '../../lib/utils'
import { sortLiveBotTasks, useBotStore } from '../../stores/bot'
import { ExternalAgentIcon } from '../external-agents/ExternalAgentIcon'
import { SessionRunningOrb } from '../RunningSpinners'

function StageIcon({ stage }: { stage: BotTaskLiveStage }) {
  const cls = 'size-3 shrink-0 text-muted-foreground'
  switch (stage) {
    case 'reading':
      return <FileText className={cls} aria-hidden="true" />
    case 'searching':
      return <Search className={cls} aria-hidden="true" />
    case 'editing':
      return <Pencil className={cls} aria-hidden="true" />
    case 'running_command':
      return <Terminal className={cls} aria-hidden="true" />
    case 'testing':
      return <FlaskConical className={cls} aria-hidden="true" />
    case 'building':
      return <Wrench className={cls} aria-hidden="true" />
    case 'browsing':
      return <Globe className={cls} aria-hidden="true" />
    case 'subagent':
      return <GitFork className={cls} aria-hidden="true" />
    case 'thinking':
      return <Brain className={cls} aria-hidden="true" />
  }
}

export function formatBotTaskLiveStage(
  t: ReturnType<typeof useT>,
  progress: BotTaskLiveProgress | undefined
): string | null {
  if (!progress) return null
  if (progress.stage === 'reading' && progress.detail) {
    return t('bot.taskStage.readingTarget', { detail: progress.detail })
  }
  if (progress.stage === 'editing' && progress.detail) {
    return t('bot.taskStage.editingTarget', { detail: progress.detail })
  }
  return t(`bot.taskStage.${progress.stage}` as Parameters<typeof t>[0])
}

const GLASS_CAPSULE_SURFACE =
  'bg-glass-button-background bg-[image:var(--glass-popover-sheen)] text-glass-prompt-foreground shadow-glass-bubble transition-[background-color,box-shadow] duration-150 solid:border solid:border-border solid:bg-card/95 solid:bg-none solid:text-foreground solid:shadow-2xs'

export function BotLiveStagePill({
  progress,
  compact = false,
  className
}: {
  progress: BotTaskLiveProgress
  compact?: boolean
  className?: string
}) {
  const t = useT()
  const prefersReduced = useReducedMotion()
  const label = formatBotTaskLiveStage(t, progress)
  if (!label) return null
  const stageKey = `${progress.stage}:${progress.detail ?? ''}`

  return (
    <span
      data-live-task-stage
      className={cn(
        'relative inline-flex h-5 shrink-0 items-center overflow-hidden text-[11px] font-medium text-muted-foreground',
        compact ? 'max-w-28' : 'max-w-44',
        className
      )}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={stageKey}
          initial={prefersReduced ? { opacity: 0 } : { opacity: 0, y: 5 }}
          animate={prefersReduced ? { opacity: 1 } : { opacity: 1, y: 0 }}
          exit={prefersReduced ? { opacity: 0 } : { opacity: 0, y: -5 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          className="inline-flex min-w-0 items-center gap-1"
        >
          <StageIcon stage={progress.stage} />
          <span className="truncate shimmer">{label}</span>
        </motion.span>
      </AnimatePresence>
    </span>
  )
}

function formatElapsed(startedAt: number, now: number): string {
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return m > 0 ? `${m}m ${s}s` : `${s}s`
}

export function BotLiveTaskBar({
  onOpenSession
}: {
  onOpenSession: (task: BotTask) => void
}) {
  const t = useT()
  const tasks = useBotStore((s) => s.tasks)
  const taskProgress = useBotStore((s) => s.taskProgress)
  const queuedReportTaskIds = useBotStore((s) => s.queuedReportTaskIds)
  const stoppingTaskIds = useBotStore((s) => s.stoppingTaskIds)
  const stopTask = useBotStore((s) => s.stopTask)
  const setDrawerOpen = useBotStore((s) => s.setDrawerOpen)

  const liveTasks = useMemo(() => sortLiveBotTasks(tasks), [tasks])
  const queuedTasks = useMemo(() => {
    if (queuedReportTaskIds.length === 0) return []
    const byId = new Map(tasks.map((item) => [item.taskId, item]))
    return queuedReportTaskIds.map((id) => byId.get(id)).filter((item): item is BotTask => Boolean(item))
  }, [queuedReportTaskIds, tasks])
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (liveTasks.length === 0) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [liveTasks.length])

  if (liveTasks.length === 0 && queuedTasks.length === 0) return null

  const slotBudget = queuedTasks.length > 0 ? 2 : 3
  const hasOverflow = liveTasks.length > slotBudget
  const visible = hasOverflow ? liveTasks.slice(0, Math.max(1, slotBudget - 1)) : liveTasks
  const overflowCount = liveTasks.length - visible.length

  const handleStop = async (taskId: string) => {
    try {
      await stopTask(taskId)
    } catch (error) {
      toast.error(failureMessage(error))
    }
  }

  return (
    <div
      data-bot-live-task-bar
      className={cn(botColumn, 'flex shrink-0 items-center gap-2 pt-2.5 pb-1.5')}
    >
      {visible.map((task) => {
        const stopping = Boolean(stoppingTaskIds[task.taskId])
        const latestRun = task.runs.at(-1)
        const sessionReady = Boolean(latestRun?.sessionId)
        const projectName = baseName(task.projectCwd)
        const liveProgress = !stopping && task.status === 'running' ? taskProgress[task.taskId] : undefined
        const liveStage = formatBotTaskLiveStage(t, liveProgress)
        const timing =
          stopping ? t('bot.actions.stopping')
            : task.status === 'starting' ? t('bot.taskStatus.starting')
              : task.status === 'blocked_approval' ? t('bot.taskStatus.blocked_approval')
                : formatElapsed(latestRun?.startedAt ?? task.createdAt, now)
        const isElapsed = !stopping && task.status === 'running'

        return (
          <div
            key={task.taskId}
            data-live-task-capsule={task.taskId}
            className={cn(
              'group relative flex h-8.5 min-w-0 flex-1 items-center gap-1.5 rounded-full pl-3 pr-1.5 text-xs',
              GLASS_CAPSULE_SURFACE,
              'hover:bg-glass-button-hover-background/85 solid:hover:bg-card',
              task.status === 'blocked_approval' &&
                'bg-warning-background/60 ring-1 ring-warning/45 solid:border-warning/70 solid:bg-warning-background/40 solid:ring-0'
            )}
          >
            <button
              type="button"
              title={liveStage ? `${projectName} · ${task.title} — ${liveStage}` : `${projectName} · ${task.title}`}
              onClick={() => setDrawerOpen(true, task.taskId)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none"
            >
              {stopping ? (
                <LoaderCircle className="size-3 shrink-0 animate-spin text-muted-foreground" />
              ) : task.status === 'blocked_approval' ? (
                <span className="size-2 shrink-0 rounded-full bg-warning" />
              ) : task.status === 'starting' ? (
                <span className="size-2 shrink-0 rounded-full bg-primary animate-pulse" />
              ) : (
                <SessionRunningOrb className="size-3.5 shrink-0" />
              )}
              <span className="inline-flex min-w-0 items-center gap-1 truncate">
                {task.executor && task.executor !== 'pi' ? (
                  <ExternalAgentIcon provider={task.executor} className="size-3 text-muted-foreground" />
                ) : null}
                <span className="shrink-0 font-medium text-muted-foreground">
                  {projectName}
                </span>
                <span aria-hidden="true" className="shrink-0 text-muted-foreground/45">·</span>
                <span className="min-w-0 truncate font-medium text-glass-prompt-foreground solid:text-foreground">
                  {task.title}
                </span>
              </span>
              {liveProgress ? (
                <>
                  <span aria-hidden="true" className="h-3 w-px shrink-0 bg-glass-card-border solid:bg-border/80" />
                  <BotLiveStagePill progress={liveProgress} compact={visible.length >= 2} />
                </>
              ) : null}
              <span
                className={cn(
                  'ml-auto shrink-0 pl-1 text-[11px] text-muted-foreground tabular-nums',
                  isElapsed && 'font-mono'
                )}
              >
                {timing}
              </span>
            </button>
            <span aria-hidden="true" className="h-3 w-px shrink-0 bg-glass-card-border solid:bg-border/80" />
            <div className="flex shrink-0 items-center gap-0.5 opacity-75 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
              <button
                type="button"
                disabled={!sessionReady}
                aria-label={t('bot.actions.openSession')}
                title={t('bot.actions.openSession')}
                onClick={(e) => {
                  e.stopPropagation()
                  if (sessionReady) onOpenSession(task)
                }}
                className="inline-flex size-5.5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-glass-prompt-foreground/8 hover:text-glass-prompt-foreground disabled:opacity-35 solid:hover:bg-accent solid:hover:text-foreground"
              >
                <ArrowUpRight className="size-3" />
              </button>
              <button
                type="button"
                disabled={stopping}
                aria-label={t('bot.actions.stop')}
                title={t('bot.actions.stop')}
                onClick={(e) => {
                  e.stopPropagation()
                  void handleStop(task.taskId)
                }}
                className="inline-flex size-5.5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive disabled:opacity-35"
              >
                <Square className="size-2.5" />
              </button>
            </div>
          </div>
        )
      })}

      {hasOverflow ? (
        <button
          type="button"
          data-live-task-overflow
          onClick={() => setDrawerOpen(true, null)}
          className={cn(
            'inline-flex h-8.5 shrink-0 items-center rounded-full px-3 text-xs font-medium hover:bg-glass-button-hover-background/85 solid:hover:bg-accent',
            GLASS_CAPSULE_SURFACE
          )}
        >
          {t('bot.tasksMoreCount', { count: overflowCount })}
        </button>
      ) : null}

      {queuedTasks.length > 0 ? (
        <button
          type="button"
          data-queued-report-capsule
          onClick={() => setDrawerOpen(true, queuedTasks[0].taskId)}
          className={cn(
            'inline-flex h-8.5 min-w-0 max-w-full shrink items-center gap-1.5 rounded-full px-3 text-xs hover:bg-glass-button-hover-background/85 solid:hover:bg-accent',
            GLASS_CAPSULE_SURFACE
          )}
        >
          <CheckCircle2 className="size-3.5 shrink-0 text-success" />
          {queuedTasks.length === 1 ? (
            <>
              <span className="truncate font-medium">
                {baseName(queuedTasks[0].projectCwd)} · {queuedTasks[0].title}
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {t('bot.tasksQueuedHint')}
              </span>
            </>
          ) : (
            <span className="truncate font-medium">
              {t('bot.tasksQueuedSummary', { count: queuedTasks.length })}
            </span>
          )}
        </button>
      ) : null}
    </div>
  )
}
