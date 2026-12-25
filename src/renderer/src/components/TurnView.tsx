import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Activity, ChevronUp } from 'lucide-react'
import { ThinkingOrb } from 'thinking-orbs'
import { formatElapsed, renderKeyForTurn, type CompactionItem, type ProcessItem, type Turn } from '../chat/turns'
import { MIN_GENERATION_DURATION_MS, MAX_REALISTIC_TPS } from '../../../shared/api'
import type { DisplayBranchSummary } from '../../../shared/api'
import { useT } from '../hooks/useT'
import { useWindowActive } from '../hooks/useWindowActive'
import { useDarkMode } from '../lib/useDarkMode'
import { cn } from '../lib/utils'
import { Button } from './ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible'
import { FileMentionProvider } from './FileMentionChip'
import { Answer, UserBubble } from './turn/TurnMessages'
import { AssistantMessageActions } from './turn/AssistantMessageActions'
import { BashTurn } from './turn/BashTurn'
import { CompactionNotice } from './turn/CompactionNotice'
import { BranchSummaryNotice } from './turn/BranchSummaryNotice'
import { Chevron, disclosureButton } from './turn/ProcessChrome'
import { formatWorkBlockSummary } from './turn/process-model'
import { LiveProcessList, ProcessList, ProcessOutline } from './turn/TurnProcess'
import { useWorkBlockMs } from './turn/useWorkBlockMs'
import { TurnFileChanges } from './turn/TurnFileChanges'
import { WidgetCardList } from './widgets/WidgetCardView'
import { failureMessage } from '../lib/ipc-error'
import { useBookmarksStore } from '../stores/bookmarks'
import { useSessionsStore } from '../stores/sessions'
import { replyBookmarkId } from '../../../shared/bookmarks'

/**
 * A mid-turn compaction splits the process: the work either side of it is rendered as its own block,
 * with the marker between them. Compactions that arrived after the turn's answer are handed back
 * separately, because they belong below the answer rather than inside the work block.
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

const ANSWER_STALL_ORB_DELAY_MS = 1_200

/**
 * Mounted only while a turn is actively streaming promoted answer text so settled historical
 * turns carry zero theme/window subscriptions. Appears immediately when `waitingForModel` is true
 * or after a brief silence (e.g. external agent waiting on background commands after posting a
 * progress summary) without cluttering active token streaming.
 */
function StreamingAnswerIndicator({
  answerKey,
  waitingForModel
}: {
  answerKey: string
  waitingForModel: boolean
}) {
  const theme = useDarkMode() ? 'dark' : 'light'
  const windowActive = useWindowActive()
  const [stalled, setStalled] = useState(false)

  useEffect(() => {
    if (waitingForModel) return
    setStalled(false)
    const id = window.setTimeout(() => setStalled(true), ANSWER_STALL_ORB_DELAY_MS)
    return () => window.clearTimeout(id)
  }, [answerKey, waitingForModel])

  if (!waitingForModel && !stalled) return null
  return (
    <div data-slot="assistant-streaming-indicator" className="-mt-2 flex h-7 items-center px-1">
      <ThinkingOrb state="composing" size={20} theme={theme} paused={!windowActive} className="shrink-0" />
    </div>
  )
}

function WorkedLabel({
  turn,
  landmarks,
  block,
  sessionId
}: {
  sessionId?: string
  turn: Turn
  landmarks: CompactionItem[]
  block: number
}) {
  const t = useT()
  const workedMs = useWorkBlockMs(turn, landmarks, sessionId)
  return <span>{t(turn.streaming ? 'turn.worked' : 'turn.workedFor', { duration: formatElapsed(workedMs[block] ?? 0, t) })}</span>
}

async function runProcessLoad(
  load: () => Promise<void>,
  onError: (error: unknown) => void,
  onFinally: () => void
): Promise<boolean> {
  try {
    await load()
    return true
  } catch (error) {
    onError(error)
    return false
  } finally {
    onFinally()
  }
}

/** Coordinates lazy process loading and the transition from live work to an answer. */
function AgentTurnView({
  turn,
  sessionId,
  bookmarkSessionId,
  cwd: explicitCwd,
  onNeedProcess,
  onFork,
  forkDisabled = false,
  actions = true,
  sessionActions = true
}: {
  sessionId?: string
  /** Enables reply bookmarks independently from Pi-only `sessionActions`. */
  bookmarkSessionId?: string
  cwd?: string | null
  turn: Turn
  onNeedProcess?: (turnId: string) => Promise<void>
  onFork?: () => Promise<void>
  forkDisabled?: boolean
  /** Off for the leftovers after a standalone command, which have no reply of their own. */
  actions?: boolean
  /** Hides Pi-session-only controls (retry, edit, fork) while keeping copy & timestamp. */
  sessionActions?: boolean
}) {
  const t = useT()
  const effectiveBookmarkSession = bookmarkSessionId ?? (sessionActions ? sessionId : undefined)
  const bookmarked = useBookmarksStore(state => Boolean(effectiveBookmarkSession && turn.replyEntryId &&
    state.items.some(item => item.id === replyBookmarkId(effectiveBookmarkSession, turn.replyEntryId!))))
  const tabCwd = useSessionsStore((state) =>
    sessionId ? state.openTabs.find((tab) => tab.id === sessionId)?.cwd ?? null : null
  )
  const cwd = explicitCwd !== undefined ? explicitCwd : tabCwd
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
  const compacting = landmarks.some((item) => item.live?.status === 'running')
  const answering = turn.streaming && turn.answer.length > 0
  const modelActive = turn.streaming && !answering && !turn.errorMessage && !compacting
  const showHeader = hasWork || modelActive || (!turn.workBlocks && Boolean(turn.hasProcess) && turn.process.length === 0)
  const showBody = showHeader || blocks.length > 0
  let activeWorkIndex = -1
  if (modelActive) {
    // An empty current interval still owns the live wait indicator; never resume work before a landmark.
    const last = blocks[blocks.length - 1]
    if (last?.kind !== 'work' || last.block !== landmarks.length) {
      blocks.push({ kind: 'work', items: [], block: landmarks.length })
    }
    activeWorkIndex = blocks.length - 1
  } else if (showHeader && !hasWork && blocks.length === 0) {
    blocks.push({ kind: 'work', items: [], block: 0 })
  }
  const outlineActive = turn.streaming && !answering
  const [open, setOpen] = useState<Record<number, boolean>>({})
  const [liveOutline, setLiveOutline] = useState(outlineActive)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const request = useRef(0)

  const identity = renderKeyForTurn(turn, turn.startedAt)
  const previousDisclosure = useRef({ identity, streaming: turn.streaming })

  useEffect(() => {
    request.current++
    setLoading(false)
    setLoadError(null)
    return () => { request.current++ }
  }, [identity, turn.streaming])

  useEffect(() => {
    // Activity reconnects effects when a saved pane returns. Reset disclosure when the turn changes
    // or when a settled turn restarts streaming so the new run starts in compact 3-zone mode.
    const previous = previousDisclosure.current
    if (previous.identity !== identity || (!previous.streaming && turn.streaming)) {
      setOpen((current) => Object.keys(current).length > 0 ? {} : current)
    }
    previousDisclosure.current = { identity, streaming: turn.streaming }
    if (outlineActive) {
      setLiveOutline(true)
      return
    }
    if (!liveOutline) return
    const id = window.setTimeout(() => setLiveOutline(false), 300)
    return () => window.clearTimeout(id)
  }, [identity, liveOutline, outlineActive, turn.streaming])

  const processId = !turn.streaming && turn.process.length === 0 && turn.id && !turn.id.startsWith('live:') ? turn.id : null
  const loadProcess = useCallback(async (): Promise<boolean> => {
    if (!processId || !onNeedProcess) return true
    const token = ++request.current
    setLoading(true)
    setLoadError(null)
    const ok = await runProcessLoad(
      () => onNeedProcess(processId),
      (error) => {
        if (request.current === token) setLoadError(failureMessage(error))
      },
      () => {
        if (request.current === token) setLoading(false)
      }
    )
    return ok && request.current === token
  }, [onNeedProcess, processId])

  // A background history refresh can drop the loaded process while Activity keeps the disclosure.
  const restoreProcess = !!processId && hasWork && Object.values(open).some(Boolean)
  useEffect(() => {
    if (restoreProcess) void loadProcess()
  }, [loadProcess, restoreProcess])

  async function toggleProcess(index: number, next: boolean): Promise<void> {
    if (!next) {
      request.current++
      setLoading(false)
    } else if (!turn.streaming && processId && onNeedProcess && !await loadProcess()) return
    setOpen((current) => ({ ...current, [index]: next }))
  }

  const lastAnswer = turn.answer.at(-1)
  const streamingAnswerKey = `${turn.answer.length}:${lastAnswer?.type === 'text' ? lastAnswer.text.length : 0}`
  const showActions = actions && !turn.streaming &&
    (turn.answer.length > 0 || Boolean(turn.uiCards?.length) || Boolean(turn.errorMessage) || Boolean(turn.usage))

  return (
    <FileMentionProvider value={mentionContext}>
      <div className="mb-4">
        {turn.user ? <UserBubble message={turn.user} sessionId={sessionId} turnId={turn.id} cwd={cwd} sessionActions={sessionActions} /> : null}
        <div className="group/agent-reply">
          {showBody ? (
            <div className="mb-3">
              {blocks.map((block, index) => {
                if (block.kind === 'branchSummary') {
                  return <BranchSummaryNotice key={`branch-${index}`} text={block.item.text} />
                }
                if (block.kind === 'compaction') {
                  return <CompactionNotice key={`compaction-${index}`} item={block.item} />
                }
                const isExpanded = Boolean(open[block.block])
                const isLiveInterval = outlineActive && !compacting && block.block === landmarks.length
                const isCompactLive = isLiveInterval && !isExpanded
                const collapsibleOpen = isExpanded || isCompactLive
                const isActiveStream = index === activeWorkIndex

                return (
                  // One Collapsible per work block, each with its own trigger and unique content id.
                  <Collapsible
                    key={`work-${block.block}`}
                    open={collapsibleOpen}
                    onOpenChange={(next) => void toggleProcess(block.block, next)}
                  >
                    {!isCompactLive ? (
                      <CollapsibleTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          data-turn-process-trigger=""
                          disabled={loading}
                          className={cn(disclosureButton, 'w-fit max-w-full px-1')}
                        >
                          <span className="min-w-0 truncate">
                            {formatWorkBlockSummary(block.items, turn.workBlockCounts?.[block.block], t)}
                          </span>
                          <Chevron open={isExpanded} />
                        </Button>
                      </CollapsibleTrigger>
                    ) : null}
                    <CollapsibleContent className={cn('duration-300', turn.streaming && 'overflow-visible')}>
                      {isCompactLive ? (
                        <ProcessOutline
                          items={block.items}
                          streaming={isActiveStream}
                          waitingForModel={isActiveStream && turn.waitingForModel}
                          onExpand={() => void toggleProcess(block.block, true)}
                        />
                      ) : isExpanded && turn.streaming ? (
                        <LiveProcessList
                          items={block.items}
                          streaming={isActiveStream}
                          waitingForModel={isActiveStream && turn.waitingForModel}
                        />
                      ) : liveOutline && !isExpanded && block.block === landmarks.length ? (
                        <ProcessOutline
                          items={block.items}
                          streaming={false}
                          waitingForModel={false}
                          onExpand={() => void toggleProcess(block.block, true)}
                        />
                      ) : (
                        <ProcessList items={block.items} />
                      )}
                      {!isCompactLive && !(liveOutline && !isExpanded && block.block === landmarks.length) ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          data-process-collapse-bottom=""
                          disabled={!isExpanded}
                          onClick={() => void toggleProcess(block.block, false)}
                          className={cn(disclosureButton, 'mt-1 w-fit max-w-full px-1.5')}
                        >
                          <ChevronUp className="size-3.5 shrink-0" />
                          <span>{t('turn.collapseProcess')}</span>
                        </Button>
                      ) : null}
                    </CollapsibleContent>
                  </Collapsible>
                )
              })}
              {loadError ? <p role="alert" className="py-1 text-xs text-destructive">{loadError}</p> : null}
            </div>
          ) : null}
          <div data-bookmarked={bookmarked || undefined}
            className={cn(bookmarked && 'rounded-xl bg-primary/5 px-3 pt-3 pb-2 ring-1 ring-primary/15 shadow-sm')}>
            <WidgetCardList cards={turn.uiCards} pendingCards={turn.pendingUiCards} surface="session" sessionId={sessionId} className="mt-0 mb-3" />
            {turn.streaming && turn.answer.length === 0 ? null : (
              <Answer blocks={turn.answer} errorMessage={turn.errorMessage} streaming={turn.streaming} />
            )}
            {answering && !turn.errorMessage ? (
              <StreamingAnswerIndicator
                answerKey={streamingAnswerKey}
                waitingForModel={turn.waitingForModel}
              />
            ) : null}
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
              <div data-slot="assistant-message-footer" className="-mt-2 flex min-h-7 flex-wrap items-center gap-x-2 gap-y-0.5 px-1 text-xs text-muted-foreground">
                {turn.startedAt > 0 || turn.endedAt > 0 || turn.workedMs != null ? (
                  <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap tabular-nums">
                    <Activity className="size-3.5 shrink-0" />
                    <WorkedLabel sessionId={sessionId} turn={turn} landmarks={landmarks} block={landmarks.length} />
                  </span>
                ) : null}
                <AssistantMessageActions
                  turn={turn}
                  sessionId={sessionId}
                  bookmarkSessionId={effectiveBookmarkSession}
                  tps={turnTps(turn)}
                  sessionActions={sessionActions}
                  onFork={onFork}
                  forkDisabled={forkDisabled}
                />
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
  if (process.length === 0 && turn.answer.length === 0 && !turn.uiCards?.length && !turn.pendingUiCards?.length && !turn.errorMessage &&
    (turn.compactions?.length ?? 0) === 0 && (turn.branchSummaries?.length ?? 0) === 0) return null
  return { ...turn, process, bash: undefined, hasProcess: process.length > 0 }
}

export const TurnView = memo(function TurnView({
  turn,
  sessionId,
  bookmarkSessionId,
  cwd,
  onNeedProcess,
  onAbortBash,
  onFork,
  forkDisabled = false,
  sessionActions = true
}: {
  sessionId?: string
  bookmarkSessionId?: string
  cwd?: string | null
  turn: Turn
  onNeedProcess?: (turnId: string) => Promise<void>
  onAbortBash?: () => Promise<void>
  onFork?: () => Promise<void>
  forkDisabled?: boolean
  sessionActions?: boolean
}) {
  if (!turn.bash) return <AgentTurnView sessionId={sessionId} bookmarkSessionId={bookmarkSessionId} cwd={cwd} turn={turn} onNeedProcess={onNeedProcess} onFork={onFork} forkDisabled={forkDisabled} sessionActions={sessionActions} />
  const rest = withoutCommand(turn)
  return (
    <>
      <BashTurn turn={turn} onNeedProcess={onNeedProcess} onAbortBash={onAbortBash} />
      {rest ? <AgentTurnView sessionId={sessionId} bookmarkSessionId={bookmarkSessionId} cwd={cwd} turn={rest} onNeedProcess={onNeedProcess} actions={false} sessionActions={sessionActions} /> : null}
    </>
  )
})
