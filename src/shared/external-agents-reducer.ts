/**
 * Pure, cross-process turn normalization and reconciliation for external CLI agents.
 * Shared by main (reducing `session/load` replay streams into paginated turn windows) and renderer
 * (applying live streaming deltas and reconciling refreshed windows without dropping unchanged refs).
 */
import type {
  ExternalAgentEvent,
  ExternalAgentPlanEntry,
  ExternalAgentPromptPayload,
  ExternalAgentToolCall,
  ExternalAgentToolLocation,
  ExternalAgentTurn,
  ExternalAgentTurnBlock,
  ExternalAgentTurnSummary
} from './external-agents'

const MAX_MINIMAP_BYTES = 160

export function formatPromptDisplayText(payload: ExternalAgentPromptPayload): string {
  const parts: string[] = []
  if (payload.files && payload.files.length > 0) {
    parts.push(payload.files.map((file) => `@${file}`).join(' '))
  }
  if (payload.text.trim()) parts.push(payload.text)
  return parts.join('\n')
}

function sameLocations(a?: ExternalAgentToolLocation[], b?: ExternalAgentToolLocation[]): boolean {
  const lenA = a?.length ?? 0
  const lenB = b?.length ?? 0
  if (lenA !== lenB) return false
  for (let i = 0; i < lenA; i++) {
    if (a![i].path !== b![i].path || a![i].line !== b![i].line) return false
  }
  return true
}

function samePlan(a?: ExternalAgentPlanEntry[], b?: ExternalAgentPlanEntry[]): boolean {
  const lenA = a?.length ?? 0
  const lenB = b?.length ?? 0
  if (lenA !== lenB) return false
  for (let i = 0; i < lenA; i++) {
    if (a![i].content !== b![i].content || a![i].status !== b![i].status || a![i].priority !== b![i].priority) {
      return false
    }
  }
  return true
}

function sameToolCall(a: ExternalAgentToolCall, b: ExternalAgentToolCall): boolean {
  if (
    a.id !== b.id ||
    a.name !== b.name ||
    a.title !== b.title ||
    a.kind !== b.kind ||
    a.status !== b.status ||
    a.inputText !== b.inputText ||
    !sameLocations(a.locations, b.locations) ||
    a.content.length !== b.content.length
  ) {
    return false
  }
  for (let i = 0; i < a.content.length; i++) {
    const ca = a.content[i]
    const cb = b.content[i]
    if (ca.type !== cb.type) return false
    if (ca.type === 'text' && cb.type === 'text' && ca.text !== cb.text) return false
    if (ca.type === 'diff' && cb.type === 'diff' && (ca.path !== cb.path || ca.oldText !== cb.oldText || ca.newText !== cb.newText)) {
      return false
    }
  }
  return true
}

/** Compares semantic content while intentionally ignoring live `startedAt`/`endedAt` timestamps. */
export function sameTurnContent(a: ExternalAgentTurn, b: ExternalAgentTurn): boolean {
  if (
    a.userText !== b.userText ||
    a.error !== b.error ||
    a.streaming !== b.streaming ||
    (a.userImages?.length ?? 0) !== (b.userImages?.length ?? 0) ||
    !samePlan(a.plan, b.plan) ||
    a.blocks.length !== b.blocks.length
  ) {
    return false
  }
  for (let i = 0; i < a.blocks.length; i++) {
    const ba = a.blocks[i]
    const bb = b.blocks[i]
    if (ba.kind !== bb.kind) return false
    if (ba.kind === 'thought' && bb.kind === 'thought' && ba.text !== bb.text) return false
    if (ba.kind === 'text' && bb.kind === 'text' && ba.text !== bb.text) return false
    if (ba.kind === 'tool' && bb.kind === 'tool' && !sameToolCall(ba.toolCall, bb.toolCall)) return false
  }
  return true
}

/**
 * Reuses existing settled turn references when an incoming turn window matches by id (or prefix /
 * trailing alignment when snapshot ids differ), preserving live timestamps and avoiding re-renders.
 */
export function reconcileReplayedTurns(
  existing: ExternalAgentTurn[],
  incoming: ExternalAgentTurn[]
): ExternalAgentTurn[] {
  if (existing.length === 0 || incoming.length === 0) return incoming
  const byId = new Map(existing.map((turn) => [turn.id, turn]))
  let allSame = existing.length === incoming.length
  const suffixOffset = incoming.length - existing.length
  const merged = incoming.map((turn, index) => {
    const match =
      (byId.get(turn.id) && sameTurnContent(byId.get(turn.id)!, turn) ? byId.get(turn.id) : undefined) ??
      (existing[index] && sameTurnContent(existing[index], turn) ? existing[index] : undefined) ??
      (index - suffixOffset >= 0 && existing[index - suffixOffset] && sameTurnContent(existing[index - suffixOffset], turn)
        ? existing[index - suffixOffset]
        : undefined)
    if (match) {
      if (allSame && existing[index] !== match) allSame = false
      return match
    }
    allSame = false
    return turn
  })
  return allSame ? existing : merged
}

function settleOpenThoughtInPlace(blocks: ExternalAgentTurnBlock[], now: number): void {
  const prev = blocks.at(-1)
  if (prev && prev.kind === 'thought' && prev.startedAt !== undefined && prev.endedAt === undefined) {
    blocks[blocks.length - 1] = { ...prev, endedAt: now }
  }
}

/** Single mutable core used by both batch replay reduction and immutable live turn updates. */
function applyTurnEventMutable(
  turns: ExternalAgentTurn[],
  event: ExternalAgentEvent,
  isRunning: boolean
): boolean {
  const ensureLast = (): ExternalAgentTurn => {
    if (turns.length === 0) {
      turns.push({ id: isRunning ? `turn-${Date.now()}` : 'turn-1', userText: '', blocks: [], streaming: isRunning })
    }
    return turns[turns.length - 1]
  }
  const now = isRunning ? Date.now() : undefined

  switch (event.kind) {
    case 'user-chunk': {
      const last = turns.at(-1)
      if (last && last.optimistic && last.blocks.length === 0 && last.userText === event.text) {
        last.optimistic = false
        return true
      }
      if (last && last.blocks.length === 0 && !last.streaming) {
        last.userText += event.text
        if (event.images?.length) {
          last.userImages = last.userImages ? [...last.userImages, ...event.images] : [...event.images]
        }
        return true
      }
      turns.push({
        id: `turn-${turns.length + 1}`,
        userText: event.text,
        ...(event.images?.length ? { userImages: [...event.images] } : {}),
        blocks: [],
        streaming: false
      })
      return true
    }

    case 'thought-chunk': {
      const last = ensureLast()
      const prev = last.blocks.at(-1)
      if (prev && prev.kind === 'thought') {
        last.blocks[last.blocks.length - 1] = { ...prev, text: prev.text + event.text }
      } else {
        last.blocks.push({ kind: 'thought', text: event.text, ...(now !== undefined ? { startedAt: now } : {}) })
      }
      last.streaming = isRunning
      if (last.startedAt === undefined && now !== undefined) last.startedAt = now
      return true
    }

    case 'text-chunk': {
      const last = ensureLast()
      if (now !== undefined) settleOpenThoughtInPlace(last.blocks, now)
      const prev = last.blocks.at(-1)
      if (prev && prev.kind === 'text' && (!event.messageId || !prev.messageId || prev.messageId === event.messageId)) {
        last.blocks[last.blocks.length - 1] = {
          kind: 'text',
          text: prev.text + event.text,
          ...(event.messageId ?? prev.messageId ? { messageId: event.messageId ?? prev.messageId } : {})
        }
      } else {
        last.blocks.push({ kind: 'text', text: event.text, ...(event.messageId ? { messageId: event.messageId } : {}) })
      }
      last.streaming = isRunning
      if (last.startedAt === undefined && now !== undefined) last.startedAt = now
      return true
    }

    case 'tool-call': {
      const last = ensureLast()
      if (now !== undefined) settleOpenThoughtInPlace(last.blocks, now)
      const idx = last.blocks.findIndex((b) => b.kind === 'tool' && b.toolCall.id === event.toolCall.id)
      if (idx >= 0) last.blocks[idx] = { kind: 'tool', toolCall: event.toolCall }
      else last.blocks.push({ kind: 'tool', toolCall: event.toolCall })
      last.streaming = isRunning
      if (last.startedAt === undefined && now !== undefined) last.startedAt = now
      return true
    }

    case 'plan': {
      ensureLast().plan = event.entries
      return true
    }

    case 'turn-complete': {
      const last = turns.at(-1)
      if (last) {
        const end = Date.now()
        settleOpenThoughtInPlace(last.blocks, end)
        last.streaming = false
        last.optimistic = false
        last.endedAt = end
        if (event.error) last.error = event.error
      }
      return true
    }

    default:
      return false
  }
}

/** Immutable single-event turn reducer for live renderer updates. Returns `null` for non-turn events. */
export function reduceTurnEvent(
  currentTurns: ExternalAgentTurn[],
  event: ExternalAgentEvent,
  isRunning: boolean
): ExternalAgentTurn[] | null {
  const next = currentTurns.slice()
  if (next.length > 0) {
    const tail = next[next.length - 1]
    next[next.length - 1] = { ...tail, blocks: tail.blocks.slice() }
  }
  return applyTurnEventMutable(next, event, isRunning) ? next : null
}

/** Fast batch accumulator used in main process while ingesting `session/load` streams. */
export function buildTurnsFromReplayEvents(events: readonly ExternalAgentEvent[]): ExternalAgentTurn[] {
  const turns: ExternalAgentTurn[] = []
  for (const event of events) applyTurnEventMutable(turns, event, false)
  return turns
}

export function summarizeExternalTurns(turns: readonly ExternalAgentTurn[]): ExternalAgentTurnSummary[] {
  return turns.map((turn) => ({
    id: turn.id,
    bytes: Math.min(MAX_MINIMAP_BYTES, turn.userText.trim().length),
    hasImages: Boolean(turn.userImages && turn.userImages.length > 0)
  }))
}
