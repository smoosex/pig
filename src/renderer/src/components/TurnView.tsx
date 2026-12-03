import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Activity, ChevronRight } from 'lucide-react'
import { formatElapsed, renderKeyForTurn, type CompactionItem, type ProcessItem, type Turn } from '../chat/turns'
import { MIN_GENERATION_DURATION_MS, MAX_REALISTIC_TPS } from '../../../shared/api'
import type { Translate } from '../../../shared/i18n'
import type { DisplayBranchSummary } from '../../../shared/api'
import { useT } from '../hooks/useT'
import { cn } from '../lib/utils'
import { Button } from './ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible'
import { Marker, MarkerContent } from './ui/marker'
import { FileMentionProvider } from './FileMentionChip'
import { Answer, UserBubble } from './turn/TurnMessages'
import { AssistantMessageActions } from './turn/AssistantMessageActions'
import { BashTurn } from './turn/BashTurn'
import { CompactionNotice } from './turn/CompactionNotice'
import { BranchSummaryNotice } from './turn/BranchSummaryNotice'
import { ProcessList, ProcessOutline } from './turn/TurnProcess'
import { useWorkBlockMs } from './turn/useWorkBlockMs'
import { TurnFileChanges } from './turn/TurnFileChanges'
import { failureMessage } from '../lib/ipc-error'
import { useBookmarksStore } from '../stores/bookmarks'
import { useSessionsStore } from '../stores/sessions'
import { replyBookmarkId } from '../../../shared/bookmarks'

/**
 * A mid-turn compaction splits the process: the work either side of it is rendered as its own block,
 * with the marker between them. Each block carries the work time the turn had reached when it ended,
 * so the clock the summary stopped carries on where it left off. Compactions that arrived after the
 * turn's answer are handed back separately, because they belong below the answer rather than inside
 * the work block.
 */
type SummarySegment =
  | { kind: 'compaction'; item: CompactionItem }
  | { kind: 'branchSummary'; item: DisplayBranchSummary }

type ProcessSegment = { kind: 'work'; items: ProcessItem[]; block: number } | SummarySegment

function segmentProcess(items: ProcessItem[]): ProcessSegment[] {
  const segments: ProcessSegment[] = []
  let work: ProcessItem[] = []
  let block = 0
  const flush = () => {
    if (work.length === 0) return
    segments.push({ kind: 'work', items: work, block })
    work = []
  }
  for (const item of items) {
    if (item.kind === 'compaction') {
      flush()
      segments.push({ kind: 'compaction', item })
      block++
      continue
    }
    work.push(item)
  }
  flush()
  return segments
}

function projectedSegments(landmarks: CompactionItem[], workBlocks: boolean[]): ProcessSegment[] {
  const segments: ProcessSegment[] = []
  workBlocks.forEach((hasWork, block) => {
    if (hasWork) segments.push({ kind: 'work', items: [], block })
    if (landmarks[block]) segments.push({ kind: 'compaction', item: landmarks[block] })
  })
  return segments
}

function turnTps(turn: Turn): string | null {
  const generation = turn.generation
  if (!generation || generation.measuredCalls === 0 || generation.outputTokens < 8 || generation.durationMs < MIN_GENERATION_DURATION_MS) return null
  const tps = generation.outputTokens / (generation.durationMs / 1_000)
  return Number.isFinite(tps) && tps > 0 && tps <= MAX_REALISTIC_TPS ? tps.toFixed(1) : null
}

/**
 * Tooltip for a turn's speed. A turn whose samples came from more than one model measures their
 * blend, so the legend names them instead of presenting the figure as one model's decode rate.
 */
function tpsTooltip(t: Translate, turn: Turn): string {
  const description = t('turn.tpsDescription')
  const models = turn.generation?.models ?? []
  return models.length > 1
    ? `${description} · ${t('turn.tpsMixedModels', { models: models.join(' / ') })}`
    : description
}

function WorkedLabel({ turn, landmarks, block, sessionId, speed = true }: {
  sessionId?: string
  turn: Turn
  landmarks: CompactionItem[]
  block: number
  speed?: boolean
}) {
  const t = useT()
  // The clock lives in the label so a ticking timer re-renders this row and not the work below it.
  const workedMs = useWorkBlockMs(turn, landmarks, sessionId)
  const tps = speed && block === landmarks.length ? turnTps(turn) : null
  const generation = turn.generation
  return (
    <span className="flex items-center gap-1">
      <span>{t(turn.streaming ? 'turn.worked' : 'turn.workedFor', { duration: formatElapsed(workedMs[block] ?? 0, t) })}</span>
      {tps && generation ? (
        <span className="tabular-nums" title={tpsTooltip(t, turn)}>
          · {t('turn.tps', { value: tps })} ·{' '}
          <span title={t('turn.tpsSamplesDescription', { measured: generation.measuredCalls, total: generation.totalCalls })}>
            {t('turn.tpsSamples', { measured: generation.measuredCalls, total: generation.totalCalls })}
          </span>
        </span>
      ) : null}
    </span>
  )
}

/** Coordinates lazy process loading and the transition from live work to an answer. */
function AgentTurnView({
  turn,
  sessionId,
  onNeedProcess,
  actions = true
}: {
  sessionId?: string
  turn: Turn
  onNeedProcess?: (turnId: string) => Promise<void>
  /** Off for the leftovers after a standalone command, which have no reply of their own. */
  actions?: boolean
}) {
  const bookmarked = useBookmarksStore(state => Boolean(sessionId && turn.replyEntryId &&
    state.items.some(item => item.id === replyBookmarkId(sessionId, turn.replyEntryId!))))
  const cwd = useSessionsStore((state) =>
    sessionId ? state.openTabs.find((tab) => tab.id === sessionId)?.cwd ?? null : null
  )
  const mentionContext = useMemo(() => ({ cwd, sessionId: sessionId ?? null }), [cwd, sessionId])
  const trailing: SummarySegment[] = []
  const trailingCompactions: CompactionItem[] = []
  const inline: ProcessItem[] = []
  // Pi keeps a compaction in the same stream as the work, so a loaded process owns its landmarks and
  // has their exact position. The projection's copies stand in while the process is unread — a
  // landmark the reader has to open a block to find is one they may never see — and also when the
  // process on hand is a partial one, such as the command row a finished run leaves behind.
  const loaded = turn.process.some((item) => item.kind === 'compaction') ? [] : turn.compactions ?? []
  for (const item of [...turn.process, ...loaded]) {
    if (item.kind === 'compaction' && item.afterAnswer) {
      trailingCompactions.push(item)
      trailing.push({ kind: 'compaction', item })
    } else inline.push(item)
  }
  const landmarks = inline.filter((item): item is CompactionItem => item.kind === 'compaction')
  // History already knows which intervals contain work; reading a body must not create its header.
  const blocks = turn.process.length === 0 && turn.workBlocks
    ? projectedSegments(landmarks, turn.workBlocks)
    : segmentProcess(inline)
  // Handoffs occupy compaction intervals without creating new timed work blocks. Source offsets
  // keep their order even when history bodies are unread or multiple entries share a timestamp.
  for (const item of turn.branchSummaries ?? []) {
    const target = item.afterAnswer ? trailing : blocks
    const nextCompaction = item.afterAnswer
      ? trailingCompactions[item.compactionsBefore - landmarks.length]
      : landmarks[item.compactionsBefore]
    const index = nextCompaction
      ? target.findIndex((segment) => segment.kind === 'compaction' && segment.item === nextCompaction)
      : target.length
    target.splice(index, 0, { kind: 'branchSummary', item })
  }
  const hasWork = blocks.some((segment) => segment.kind === 'work')
  const showHeader = hasWork || turn.streaming || (!turn.workBlocks && Boolean(turn.hasProcess) && turn.process.length === 0)
  const showBody = showHeader || blocks.length > 0
  const compacting = landmarks.some((item) => item.live?.status === 'running')
  const modelActive = turn.streaming && !turn.errorMessage && !compacting
  let activeWorkIndex = -1
  if (modelActive) {
    // An empty current interval still owns the live clock; never resume work before a landmark.
    const last = blocks[blocks.length - 1]
    if (last?.kind !== 'work' || last.block !== landmarks.length) {
      blocks.push({ kind: 'work', items: [], block: landmarks.length })
    }
    activeWorkIndex = blocks.length - 1
  } else if (showHeader && !hasWork && blocks.length === 0) {
    blocks.push({ kind: 'work', items: [], block: 0 })
  }
  const needsTrailingTps = !compacting && Boolean(turnTps(turn)) && !blocks.some(
    (segment) => segment.kind === 'work' && segment.block === landmarks.length
  )
  const [open, setOpen] = useState<Record<number, boolean>>({})
  const [liveOutline, setLiveOutline] = useState(turn.streaming)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const request = useRef(0)

  const identity = renderKeyForTurn(turn, turn.startedAt)
  const previousDisclosure = useRef({ identity, streaming: turn.streaming })
  // Every block of work carries the total the turn had reached when it ended; a running turn keeps
  // counting in its last one, and the blocks before a compaction keep the value it froze them at.
  // Empty intervals still advance the clock, so identity and timing use the compaction interval.
  const openAt = (block: number) => open[block] ?? turn.streaming

  useEffect(() => {
    request.current++
    setLoading(false)
    setLoadError(null)
    return () => { request.current++ }
  }, [identity, turn.streaming])

  useEffect(() => {
    // Activity reconnects effects when a saved pane returns. Reset disclosure only when the turn changes.
    const previous = previousDisclosure.current
    if (previous.identity !== identity || previous.streaming !== turn.streaming) {
      previousDisclosure.current = { identity, streaming: turn.streaming }
      setOpen((current) => Object.keys(current).length > 0 ? {} : current)
    }
    if (turn.streaming) {
      setLiveOutline(true)
      return
    }
    if (!liveOutline) return
    const id = window.setTimeout(() => setLiveOutline(false), 300)
    return () => window.clearTimeout(id)
  }, [identity, liveOutline, turn.streaming])

  const processId = !turn.streaming && turn.process.length === 0 && turn.id && !turn.id.startsWith('live:') ? turn.id : null
  const loadProcess = useCallback(async (): Promise<boolean> => {
    if (!processId || !onNeedProcess) return true
    const token = ++request.current
    setLoading(true)
    setLoadError(null)
    try {
      await onNeedProcess(processId)
      return request.current === token
    } catch (error) {
      if (request.current === token) setLoadError(failureMessage(error))
      return false
    } finally {
      if (request.current === token) setLoading(false)
    }
  }, [onNeedProcess, processId])

  // A background history refresh can drop the loaded process while Activity keeps the disclosure.
  const restoreProcess = !!processId && hasWork && Object.values(open).some(Boolean)
  useEffect(() => {
    if (restoreProcess) void loadProcess()
  }, [loadProcess, restoreProcess])

  async function toggleProcess(index: number, next: boolean): Promise<void> {
    if (turn.streaming) return
    if (!next) {
      request.current++
      setLoading(false)
    } else if (processId && onNeedProcess && !await loadProcess()) return
    setOpen((current) => ({ ...current, [index]: next }))
  }

  const trailingTps = needsTrailingTps ? (
    <Marker variant="separator" className="text-xs text-muted-foreground">
      <MarkerContent>
        <WorkedLabel sessionId={sessionId} turn={turn} landmarks={landmarks} block={landmarks.length} />
      </MarkerContent>
    </Marker>
  ) : null

  const showActions = actions && !turn.streaming &&
    (turn.answer.length > 0 || Boolean(turn.errorMessage) || Boolean(turn.usage))

  return (
    <FileMentionProvider value={mentionContext}>
      <div className="mb-4">
        {turn.user ? <UserBubble message={turn.user} sessionId={sessionId} turnId={turn.id} /> : null}
        <div className="group/agent-reply">
          {showBody ? (
            <div className="mb-3">
              {blocks.map((block, index) =>
                block.kind === 'branchSummary' ? (
                  <BranchSummaryNotice key={`branch-${index}`} text={block.item.text} />
                ) : block.kind === 'compaction' ? (
                  <CompactionNotice key={`compaction-${index}`} item={block.item} />
                ) : (
                  // One Collapsible per work block, each with its own header: they open independently,
                  // and each gets its own content id (a single root reuses one id for every content).
                  <Collapsible
                    key={`work-${block.block}`}
                    open={openAt(block.block)}
                    onOpenChange={(next) => void toggleProcess(block.block, next)}
                  >
                    <Marker variant="separator" asChild>
                      <CollapsibleTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={loading}
                          className={cn(
                            'h-7 w-full justify-start gap-2 rounded-none px-0 text-xs font-normal text-muted-foreground before:min-w-4 after:min-w-4 hover:bg-transparent hover:text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground hover:aria-expanded:bg-transparent dark:hover:bg-transparent dark:aria-expanded:bg-transparent dark:hover:aria-expanded:bg-transparent solid:hover:bg-transparent solid:hover:text-muted-foreground solid:aria-expanded:bg-transparent solid:aria-expanded:text-muted-foreground solid:hover:aria-expanded:bg-transparent solid:dark:hover:bg-transparent solid:dark:aria-expanded:bg-transparent solid:dark:hover:aria-expanded:bg-transparent',
                            turn.streaming && 'pointer-events-none'
                          )}
                        >
                          <MarkerContent className="flex shrink-0 items-center gap-1">
                            <WorkedLabel sessionId={sessionId} turn={turn} landmarks={landmarks} block={block.block} />
                            <ChevronRight
                              className={cn('size-3.5 transition-transform duration-150', openAt(block.block) && 'rotate-90')}
                            />
                          </MarkerContent>
                        </Button>
                      </CollapsibleTrigger>
                    </Marker>
                    <CollapsibleContent className={cn('duration-300', turn.streaming && 'overflow-visible')}>
                      {liveOutline ? (
                        <ProcessOutline
                          items={block.items}
                          streaming={index === activeWorkIndex}
                          waitingForModel={index === activeWorkIndex && turn.waitingForModel}
                        />
                      ) : (
                        <ProcessList items={block.items} />
                      )}
                    </CollapsibleContent>
                  </Collapsible>
                )
              )}
              {trailingTps}
              {loadError ? <p role="alert" className="py-1 text-xs text-destructive">{loadError}</p> : null}
            </div>
          ) : trailingTps ? <div className="mb-3">{trailingTps}</div> : null}
          <div data-bookmarked={bookmarked || undefined}
            className={cn(bookmarked && 'rounded-xl bg-primary/5 px-3 pt-3 pb-2 ring-1 ring-primary/15 shadow-sm')}>
            {turn.streaming ? null : (
              <Answer blocks={turn.answer} errorMessage={turn.errorMessage} />
            )}
            {turn.streaming || !sessionId || !turn.id ? null : <TurnFileChanges sessionId={sessionId} turnId={turn.id} />}
            {/* The footer's negative margin is meant to eat an answer's bottom spacing, not these rows. */}
            {trailing.length ? (
              <div className="mb-2">
                {trailing.map((segment, index) => segment.kind === 'compaction'
                  ? <CompactionNotice key={`trailing-${index}`} item={segment.item} />
                  : <BranchSummaryNotice key={`trailing-${index}`} text={segment.item.text} />)}
              </div>
            ) : null}
            {showActions ? (
              <div data-slot="assistant-message-footer" className="-mt-2 flex h-7 items-center gap-3 px-1 text-xs text-muted-foreground">
                <span className="flex min-w-0 items-center gap-1.5">
                  <Activity className="size-3.5 shrink-0" />
                  <WorkedLabel sessionId={sessionId} turn={turn} landmarks={landmarks} block={landmarks.length} speed={false} />
                </span>
                <AssistantMessageActions turn={turn} sessionId={sessionId} tps={turnTps(turn)} />
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </FileMentionProvider>
  )
}

// A command can head a turn that still carries summaries, answers, or errors: the card renders
// the command, so the leftovers are projected onto a turn without command metadata.
function withoutCommand(turn: Turn): Turn | null {
  const process = turn.process.filter((item) => item.kind !== 'bash')
  if (process.length === 0 && turn.answer.length === 0 && !turn.errorMessage &&
    (turn.compactions?.length ?? 0) === 0 && (turn.branchSummaries?.length ?? 0) === 0) return null
  return { ...turn, process, bash: undefined, hasProcess: process.length > 0 }
}

export const TurnView = memo(function TurnView({
  turn,
  sessionId,
  onNeedProcess,
  onAbortBash
}: {
  sessionId?: string
  turn: Turn
  onNeedProcess?: (turnId: string) => Promise<void>
  onAbortBash?: () => Promise<void>
}) {
  if (!turn.bash) return <AgentTurnView sessionId={sessionId} turn={turn} onNeedProcess={onNeedProcess} />
  const rest = withoutCommand(turn)
  return (
    <>
      <BashTurn turn={turn} onNeedProcess={onNeedProcess} onAbortBash={onAbortBash} />
      {rest ? <AgentTurnView sessionId={sessionId} turn={rest} onNeedProcess={onNeedProcess} actions={false} /> : null}
    </>
  )
})
