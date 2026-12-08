import { AsyncLocalStorage } from 'node:async_hooks'
import type { BrowserWindow } from 'electron'
import type { AssistantMessage, ImageContent } from '@earendil-works/pi-ai'
import type { AgentSession, AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import type { GenerationStats, SessionLiveState } from '../../shared/api'
import { GenerationSampler } from './generation-stats'
import { LiveRunTracker } from './live-run-state'
import { stripImageHintsFromContent } from '../../shared/image-hints'
import type { PastedTextDisplayMetadata } from '../../shared/pasted-text'
import { isProactiveMemoryCompaction } from '../features/memory/proactive-compaction'
import { managedOverlays } from './managed-overlay-state'
import { notificationTitle } from './session-preview'

let eventCursor = 0
export const currentSessionEventCursor = () => eventCursor

const STREAM_DELTA_COALESCE_MS = 16
/** Once an assistant text/thinking block grows past this size, stream incremental deltas instead of re-cloning the full message. */
const INCREMENTAL_DELTA_THRESHOLD = 512

const bridged = new WeakSet<AgentSession>()
const activeRuns = new WeakSet<AgentSession>()
const activeRunTrackers = new WeakMap<AgentSession, LiveRunTracker>()
const pendingDeltaFlushes = new WeakMap<AgentSession, () => void>()
const incrementalResets = new WeakMap<AgentSession, () => void>()
const activeInputs = new WeakMap<AgentSession, number>()

// `message_update` from pi-agent-core embeds a second full AssistantMessage copy under
// `assistantMessageEvent.partial`; renderer consumers only inspect `{ type, contentIndex }`.
function compactMessageUpdate(event: Extract<AgentSessionEvent, { type: 'message_update' }>): {
  payload: object
  coalesceKey: string | null
} {
  const raw = event.assistantMessageEvent as { type?: unknown; contentIndex?: unknown } | undefined
  if (raw && typeof raw.type === 'string' && typeof raw.contentIndex === 'number') {
    const isDelta =
      raw.type === 'text_delta' || raw.type === 'thinking_delta' || raw.type === 'toolcall_delta'
    const timestamp =
      event.message && typeof (event.message as { timestamp?: unknown }).timestamp === 'number'
        ? (event.message as { timestamp: number }).timestamp
        : 0
    return {
      payload: {
        type: 'message_update' as const,
        message: event.message,
        assistantMessageEvent: { type: raw.type, contentIndex: raw.contentIndex }
      },
      coalesceKey: isDelta ? `${timestamp}:${raw.type}:${raw.contentIndex}` : null
    }
  }
  return { payload: event, coalesceKey: null }
}
// Pi remains idle during async input hooks/auth checks; a host input lease covers that preflight.
export function beginSessionInput(session: AgentSession): () => void {
  activeInputs.set(session, (activeInputs.get(session) ?? 0) + 1)
  return () => {
    const remaining = (activeInputs.get(session) ?? 1) - 1
    if (remaining) activeInputs.set(session, remaining)
    else activeInputs.delete(session)
  }
}
export function isSessionRunActive(session: AgentSession): boolean {
  return activeRuns.has(session) || (activeInputs.get(session) ?? 0) > 0
}
export function getSessionLiveRun(session: AgentSession): { baseLeafId: string | null; live: SessionLiveState } | null {
  pendingDeltaFlushes.get(session)?.()
  incrementalResets.get(session)?.()
  return activeRunTrackers.get(session)?.snapshot() ?? null
}
export function noteSessionBranchChanged(session: AgentSession): void {
  activeRunTrackers.get(session)?.noteBranchChanged(session.sessionManager?.getLeafId?.() ?? null)
}

async function notifyOnCompletion(
  sessionId: string,
  win: BrowserWindow,
  signal: AbortSignal,
  content: { title: string; reply: string }
): Promise<void> {
  if (managedOverlays.has(sessionId)) return
  const { sendCompletionNotification } = await import('../completion-notification')
  if (managedOverlays.has(sessionId)) return
  await sendCompletionNotification(sessionId, win, signal, content)
}

interface QueueUpdateBatch {
  depth: number
  followUp: string[]
  steering: string[]
  metadataChanged: boolean
  flush?: () => void
}

const queueUpdateBatches = new WeakMap<AgentSession, QueueUpdateBatch>()

export function followUpMessagesForDisplay(session: AgentSession): string[] {
  return [...(queueUpdateBatches.get(session)?.followUp ?? session.getFollowUpMessages())]
}

export function steeringMessagesForDisplay(session: AgentSession): string[] {
  return [...(queueUpdateBatches.get(session)?.steering ?? session.getSteeringMessages())]
}

export async function batchQueueUpdates<T>(
  session: AgentSession,
  update: () => Promise<T>
): Promise<T> {
  const batch = queueUpdateBatches.get(session) ?? {
    depth: 0,
    followUp: [...session.getFollowUpMessages()],
    steering: [...session.getSteeringMessages()],
    metadataChanged: false
  }
  batch.depth++
  queueUpdateBatches.set(session, batch)
  try {
    return await update()
  } finally {
    batch.depth--
    if (batch.depth === 0) {
      queueUpdateBatches.delete(session)
      batch.flush?.()
    }
  }
}

type PendingMessageMode = 'steer' | 'followUp'
type PendingMessageState = 'awaiting' | 'queued' | 'delivering' | 'started'

interface PendingUserMessage {
  sourceText: string
  acceptedText?: string
  metadata?: PastedTextDisplayMetadata
  images?: ImageContent[]
  mode?: PendingMessageMode
  state: PendingMessageState
  onStart: (deliveredText: string) => void
}

interface QueueSlot {
  text: string
  pending?: PendingUserMessage
}

interface PendingUserMessageHandle {
  cancel: () => void
  submit: <T>(task: () => Promise<T>) => Promise<T>
}

const pendingUserMessages = new WeakMap<AgentSession, PendingUserMessage[]>()
const queueSlots = new WeakMap<AgentSession, Record<PendingMessageMode, QueueSlot[]>>()
const deliveringMessages = new WeakMap<AgentSession, PendingUserMessage[]>()
const pendingSubmission = new AsyncLocalStorage<{ session: AgentSession; message: PendingUserMessage }>()

function slotsFor(session: AgentSession): Record<PendingMessageMode, QueueSlot[]> {
  const existing = queueSlots.get(session)
  if (existing) return existing
  const slots = {
    steer: [...session.getSteeringMessages()].map((text) => ({ text })),
    followUp: [...session.getFollowUpMessages()].map((text) => ({ text }))
  }
  queueSlots.set(session, slots)
  return slots
}

function removePendingEntry(session: AgentSession, pending: PendingUserMessage): void {
  const queue = pendingUserMessages.get(session)
  if (!queue) return
  const index = queue.indexOf(pending)
  if (index >= 0) queue.splice(index, 1)
  if (queue.length === 0) pendingUserMessages.delete(session)
}

export function queuePendingUserMessage(
  session: AgentSession,
  text: string,
  metadata: PastedTextDisplayMetadata | undefined,
  onStart: (deliveredText: string) => void,
  mode?: PendingMessageMode,
  images?: ImageContent[]
): PendingUserMessageHandle {
  // Capture Pi's queue before submission; the synchronous queue_update binds the appended slot.
  slotsFor(session)
  const message: PendingUserMessage = {
    sourceText: text,
    metadata,
    images,
    mode,
    state: 'awaiting',
    onStart
  }
  const queue = pendingUserMessages.get(session) ?? []
  queue.push(message)
  pendingUserMessages.set(session, queue)
  return {
    cancel: () => removePendingEntry(session, message),
    submit: (task) => pendingSubmission.run({ session, message }, task)
  }
}

function assertSlotsCurrent(session: AgentSession, mode: PendingMessageMode): QueueSlot[] {
  const slots = slotsFor(session)[mode]
  const messages = mode === 'steer' ? session.getSteeringMessages() : session.getFollowUpMessages()
  if (slots.length !== messages.length || slots.some((slot, index) => slot.text !== messages[index])) {
    throw new Error(`Queued ${mode} metadata is out of sync`)
  }
  return slots
}

/** Images are absent from Pi's public queue snapshot, so queue slots retain the accepted payload. */
export function queuedUserImages(session: AgentSession, mode: PendingMessageMode): (ImageContent[] | undefined)[] {
  return assertSlotsCurrent(session, mode).map((slot) => slot.pending?.images)
}

export function updatePendingUserMessageMode(
  session: AgentSession,
  mode: PendingMessageMode,
  index: number,
  nextMode: PendingMessageMode
): void {
  const slots = assertSlotsCurrent(session, mode)
  const [slot] = slots.splice(index, 1)
  if (!slot) throw new Error('Message is no longer queued')
  if (slot.pending) slot.pending.mode = nextMode
  slotsFor(session)[nextMode].push(slot)
  const batch = queueUpdateBatches.get(session)
  if (batch) batch.metadataChanged = true
}

export function removePendingUserMessage(
  session: AgentSession,
  mode: PendingMessageMode,
  index: number
): void {
  const slots = assertSlotsCurrent(session, mode)
  const [slot] = slots.splice(index, 1)
  if (!slot) throw new Error('Message is no longer queued')
  if (slot.pending) removePendingEntry(session, slot.pending)
  const batch = queueUpdateBatches.get(session)
  if (batch) batch.metadataChanged = true
}

function reconcileSlots(previous: QueueSlot[], messages: readonly string[]): QueueSlot[] {
  const counts = new Map<string, number>()
  for (const text of messages) counts.set(text, (counts.get(text) ?? 0) + 1)
  const candidates = new Map<string, { slots: QueueSlot[]; index: number }>()
  for (const slot of previous) {
    const bucket = candidates.get(slot.text) ?? { slots: [], index: 0 }
    bucket.slots.push(slot)
    candidates.set(slot.text, bucket)
  }
  for (const [text, bucket] of candidates) {
    bucket.index = Math.max(0, bucket.slots.length - (counts.get(text) ?? 0))
  }
  return messages.map((text) => {
    const bucket = candidates.get(text)
    return bucket?.slots[bucket.index++] ?? { text }
  })
}

function acceptQueuedMessage(
  session: AgentSession,
  event: Extract<AgentSessionEvent, { type: 'queue_update' }>,
  pending: PendingUserMessage
): void {
  const mode = pending.mode
  if (!mode) throw new Error('Pi queued input without a delivery mode')
  const slots = slotsFor(session)[mode]
  const messages = mode === 'steer' ? event.steering : event.followUp
  if (
    messages.length !== slots.length + 1 ||
    slots.some((slot, index) => slot.text !== messages[index])
  ) {
    throw new Error(`Pi ${mode} queue did not append the submitted message`)
  }
  const acceptedText = messages.at(-1)
  if (acceptedText === undefined) throw new Error(`Pi ${mode} queue accepted no message`)
  pending.acceptedText = acceptedText
  pending.state = 'queued'
  slots.push({ text: acceptedText, pending })
}

function applyQueueUpdate(
  session: AgentSession,
  event: Extract<AgentSessionEvent, { type: 'queue_update' }>,
  metadataChanged: boolean
): void {
  const context = pendingSubmission.getStore()
  if (context?.session === session && context.message.state === 'awaiting') {
    acceptQueuedMessage(session, event, context.message)
  }
  const slots = slotsFor(session)
  for (const [mode, messages] of [
    ['steer', event.steering],
    ['followUp', event.followUp]
  ] as const) {
    if (metadataChanged) {
      const expected = slots[mode]
      if (expected.length !== messages.length || expected.some((slot, index) => slot.text !== messages[index])) {
        throw new Error(`Rebuilt ${mode} queue does not match its metadata`)
      }
      continue
    }
    const previous = slots[mode]
    const next = reconcileSlots(previous, messages)
    const retained = new Set(next)
    const delivering = deliveringMessages.get(session) ?? []
    for (const slot of previous) {
      if (!retained.has(slot) && slot.pending?.state === 'queued') {
        slot.pending.state = 'delivering'
        delivering.push(slot.pending)
      }
    }
    if (delivering.length > 0) deliveringMessages.set(session, delivering)
    slots[mode] = next
  }
}

export function bridgeEvents(
  session: AgentSession,
  sessionId: string,
  win: BrowserWindow,
  notify: typeof notifyOnCompletion = notifyOnCompletion,
  now: () => number = () => performance.now()
): () => void {
  if (bridged.has(session)) return () => {}
  bridged.add(session)

  let subscribed = true
  let runActive = false
  let lastAnswerSucceeded = false
  let lastReply = ''
  const sampled = new WeakMap<AssistantMessage, GenerationStats>()
  const streamFunction = session.agent.streamFunction
  // Session events reach this bridge only after awaited extension hooks, so they would skew both
  // ends of the window. Time each response where its provider pushes events instead.
  const timedStreamFunction: typeof streamFunction = async (...args) => {
    const stream = await streamFunction(...args)
    const sampler = new GenerationSampler()
    const push = stream.push.bind(stream)
    stream.push = (event) => {
      if (event.type === 'text_delta' || event.type === 'thinking_delta' || event.type === 'toolcall_delta') {
        sampler.record(event.type, event.delta, now())
      }
      push(event)
    }
    const result = stream.result().then((message) => {
      sampled.set(message, sampler.finish(message, now()))
      return message
    })
    // Keep this the result awaited by the SDK, so any rejection still propagates to the caller.
    stream.result = () => result
    return stream
  }
  session.agent.streamFunction = timedStreamFunction
  const lifetime = new AbortController()
  let deltaTimer: ReturnType<typeof setTimeout> | null = null
  let activeDeltaKey: string | null = null
  let bufferedDelta: object | null = null
  let bufferedIncremental: {
    timestamp: number
    contentIndex: number
    deltaType: 'text_delta' | 'thinking_delta'
    delta: string
  } | null = null
  let syncedBlock: {
    timestamp: number
    contentIndex: number
    deltaType: 'text_delta' | 'thinking_delta'
    length: number
  } | null = null

  const resetSyncedBlock = (): void => {
    syncedBlock = null
  }
  incrementalResets.set(session, resetSyncedBlock)

  const sendEvent = (payload: object): void => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('pi:event', { sessionId, event: payload, cursor: ++eventCursor })
    }
  }

  const clearDeltaTimer = (): void => {
    if (deltaTimer !== null) {
      clearTimeout(deltaTimer)
      deltaTimer = null
    }
    activeDeltaKey = null
  }

  const takePendingPayload = (): object | null => {
    if (bufferedIncremental) {
      const inc = bufferedIncremental
      bufferedIncremental = null
      bufferedDelta = null
      return {
        type: 'message_delta' as const,
        timestamp: inc.timestamp,
        contentIndex: inc.contentIndex,
        deltaType: inc.deltaType,
        delta: inc.delta
      }
    }
    const next = bufferedDelta
    bufferedDelta = null
    return next
  }

  const flushBufferedDelta = (): void => {
    const next = takePendingPayload()
    clearDeltaTimer()
    if (next && subscribed) sendEvent(next)
  }
  pendingDeltaFlushes.set(session, flushBufferedDelta)

  const startDeltaCooldown = (coalesceKey: string): void => {
    activeDeltaKey = coalesceKey
    deltaTimer = setTimeout(() => {
      deltaTimer = null
      const next = takePendingPayload()
      if (!next || !subscribed) {
        activeDeltaKey = null
        return
      }
      sendEvent(next)
      startDeltaCooldown(coalesceKey)
    }, STREAM_DELTA_COALESCE_MS)
    deltaTimer.unref?.()
  }

  const tryBuildIncrementalDelta = (
    event: Extract<AgentSessionEvent, { type: 'message_update' }>
  ): { timestamp: number; contentIndex: number; deltaType: 'text_delta' | 'thinking_delta'; delta: string } | null => {
    const raw = event.assistantMessageEvent as { type?: unknown; contentIndex?: unknown; delta?: unknown } | undefined
    if (
      !raw ||
      (raw.type !== 'text_delta' && raw.type !== 'thinking_delta') ||
      typeof raw.contentIndex !== 'number' ||
      typeof raw.delta !== 'string' ||
      raw.delta.length === 0
    ) {
      syncedBlock = null
      return null
    }
    const msg = event.message as { role?: unknown; timestamp?: unknown; content?: unknown } | undefined
    if (!msg || msg.role !== 'assistant' || typeof msg.timestamp !== 'number' || !Array.isArray(msg.content)) {
      syncedBlock = null
      return null
    }
    const block = msg.content[raw.contentIndex] as { type?: unknown; text?: unknown; thinking?: unknown } | undefined
    const currentText = raw.type === 'text_delta'
      ? (block?.type === 'text' && typeof block.text === 'string' ? block.text : null)
      : (block?.type === 'thinking' && typeof block.thinking === 'string' ? block.thinking : null)
    if (currentText === null) {
      syncedBlock = null
      return null
    }
    const prev = syncedBlock
    if (
      prev &&
      prev.timestamp === msg.timestamp &&
      prev.contentIndex === raw.contentIndex &&
      prev.deltaType === raw.type &&
      currentText.length === prev.length + raw.delta.length &&
      currentText.length >= INCREMENTAL_DELTA_THRESHOLD
    ) {
      prev.length = currentText.length
      return { timestamp: msg.timestamp, contentIndex: raw.contentIndex, deltaType: raw.type, delta: raw.delta }
    }
    syncedBlock = { timestamp: msg.timestamp, contentIndex: raw.contentIndex, deltaType: raw.type, length: currentText.length }
    return null
  }

  const forward = (event: AgentSessionEvent, metadataChanged = false) => {
    if (!subscribed) return
    if (event.type === 'queue_update') applyQueueUpdate(session, event, metadataChanged)
    if (event.type === 'agent_start' && !runActive) {
      activeRuns.add(session)
      activeRunTrackers.set(session, new LiveRunTracker(session.sessionManager?.getLeafId?.() ?? null, Date.now()))
      runActive = true
      lastAnswerSucceeded = false
      lastReply = ''
    }
    let generation: GenerationStats | undefined
    if (event.type === 'message_end' && event.message.role === 'assistant') {
      lastAnswerSucceeded = event.message.stopReason === 'stop' || event.message.stopReason === 'length'
      lastReply = event.message.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n')
      // A message that never came from a stream (a failed request) still counts as an unmeasured call.
      generation = sampled.get(event.message) ?? new GenerationSampler().finish(event.message, undefined)
    }
    let metadata: PastedTextDisplayMetadata | undefined
    const message = 'message' in event ? event.message : undefined
    const displayContent = message?.role === 'user' ? stripImageHintsFromContent(message.content) : undefined
    if (message?.role === 'user' && displayContent !== undefined) {
      if (event.type === 'message_start') {
        const messageText = typeof displayContent === 'string'
          ? displayContent
          : displayContent
            .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
            .map((block) => block.text)
            .join('')
        const context = pendingSubmission.getStore()
        const direct = context?.session === session && context.message.state === 'awaiting'
          ? context.message : undefined
        if (direct) {
          direct.acceptedText = messageText
          direct.state = 'started'
          direct.onStart(messageText)
          metadata = direct.metadata
        } else {
          const delivering = deliveringMessages.get(session) ?? []
          const index = delivering.findIndex((item) => item.acceptedText === messageText)
          if (index < 0 && delivering.length > 0) {
            throw new Error(`Delivered user message did not match queued metadata: ${messageText}`)
          }
          if (index >= 0) {
            const pending = delivering.splice(index, 1)[0]!
            if (delivering.length === 0) deliveringMessages.delete(session)
            pending.state = 'started'
            pending.onStart(messageText)
            metadata = pending.metadata
          }
        }
      } else if (event.type === 'message_end') {
        const queue = pendingUserMessages.get(session)
        const pending = queue?.find((item) => item.state === 'started')
        if (pending) {
          metadata = pending.metadata
          removePendingEntry(session, pending)
        }
      }
    }
    let enriched: object = event
    let coalesceKey: string | null = null
    let incremental: {
      timestamp: number
      contentIndex: number
      deltaType: 'text_delta' | 'thinking_delta'
      delta: string
    } | null = null
    if (event.type === 'message_update') {
      const compacted = compactMessageUpdate(event)
      enriched = compacted.payload
      coalesceKey = compacted.coalesceKey
      incremental = tryBuildIncrementalDelta(event)
    } else {
      syncedBlock = null
      if (
        event.type === 'tool_execution_update' &&
        !event.parentToolCallId &&
        typeof event.toolCallId === 'string'
      ) {
        coalesceKey = `tool:${event.toolCallId}`
      } else if (event.type === 'compaction_start' && event.reason === 'manual' && isProactiveMemoryCompaction(sessionId)) {
        enriched = { ...event, reason: 'memory' as const }
      } else if (event.type === 'message_end' && message?.role === 'assistant' && generation) {
        enriched = { ...event, message: { ...message, generation } }
      } else if (
        (event.type === 'message_start' || event.type === 'message_end') &&
        message?.role === 'user' &&
        (metadata || displayContent !== message.content)
      ) {
        enriched = {
          ...event,
          message: {
            ...message,
            content: displayContent,
            ...(metadata ? { pastedText: metadata } : {})
          }
        }
      }
    }
    if (event.type !== 'agent_settled') {
      activeRunTrackers.get(session)?.record(enriched, Date.now(), now())
    }
    const windowReady = !win.isDestroyed() && !win.webContents.isDestroyed()
    if (coalesceKey !== null && windowReady) {
      if (deltaTimer !== null && activeDeltaKey === coalesceKey) {
        if (incremental) {
          if (bufferedIncremental) {
            bufferedIncremental.delta += incremental.delta
          } else if (bufferedDelta) {
            // An earlier full snapshot is still buffered in this cooldown window; keep replacing it with the latest full snapshot.
            bufferedDelta = enriched
          } else {
            bufferedIncremental = incremental
          }
        } else {
          bufferedIncremental = null
          bufferedDelta = enriched
        }
      } else {
        flushBufferedDelta()
        if (incremental) {
          sendEvent({
            type: 'message_delta' as const,
            timestamp: incremental.timestamp,
            contentIndex: incremental.contentIndex,
            deltaType: incremental.deltaType,
            delta: incremental.delta
          })
        } else {
          sendEvent(enriched)
        }
        startDeltaCooldown(coalesceKey)
      }
    } else {
      flushBufferedDelta()
      if (windowReady) sendEvent(enriched)
    }
    if (event.type === 'agent_settled') {
      activeRuns.delete(session)
      activeRunTrackers.delete(session)
      if (windowReady && runActive && lastAnswerSucceeded && !event.aborted && !managedOverlays.has(sessionId)) {
        void notify(sessionId, win, lifetime.signal, { title: notificationTitle(session), reply: lastReply }).catch((error: unknown) => {
          console.error('Could not send completion notification:', error)
        })
      }
      runActive = false
      lastAnswerSucceeded = false
    }
  }

  const unsubscribe = session.subscribe((event) => {
    const batch = event.type === 'queue_update' ? queueUpdateBatches.get(session) : undefined
    if (batch) {
      batch.flush = () => forward(event, batch.metadataChanged)
      return
    }
    forward(event)
  })
  return () => {
    bufferedDelta = null
    bufferedIncremental = null
    syncedBlock = null
    clearDeltaTimer()
    subscribed = false
    lifetime.abort()
    unsubscribe()
    if (session.agent.streamFunction === timedStreamFunction) session.agent.streamFunction = streamFunction
    activeRuns.delete(session)
    activeRunTrackers.delete(session)
    pendingDeltaFlushes.delete(session)
    incrementalResets.delete(session)
    bridged.delete(session)
  }
}
