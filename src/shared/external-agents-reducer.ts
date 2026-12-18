/**
 * Pure, cross-process turn normalization and reconciliation for external CLI agents.
 * Shared by main (reducing `session/load` replay streams into paginated turn windows) and renderer
 * (applying live streaming deltas and reconciling refreshed windows without dropping unchanged refs).
 */
import type {
  ExternalAgentArtifact,
  ExternalAgentEvent,
  ExternalAgentPlanEntry,
  ExternalAgentPromptPayload,
  ExternalAgentTokenTotals,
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

function sameTokenTotals(a?: ExternalAgentTokenTotals, b?: ExternalAgentTokenTotals): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    a.input === b.input &&
    a.cacheRead === b.cacheRead &&
    a.cacheWrite === b.cacheWrite &&
    a.output === b.output &&
    a.total === b.total &&
    (a.thought ?? 0) === (b.thought ?? 0)
  )
}

/** Returns the last step-keyed provider `messageId` in a turn (used for per-turn ACP `session/fork`). */
export function extractExternalTurnForkMessageId(turn: ExternalAgentTurn): string | undefined {
  for (let i = turn.blocks.length - 1; i >= 0; i--) {
    const block = turn.blocks[i]
    if ((block.kind === 'text' || block.kind === 'thought') && block.messageId) {
      return block.messageId
    }
  }
  return undefined
}

function mergeMissingMessageIds(
  existing: ExternalAgentTurnBlock[],
  incoming: ExternalAgentTurnBlock[]
): ExternalAgentTurnBlock[] | null {
  if (existing.length !== incoming.length) return null
  let next: ExternalAgentTurnBlock[] | null = null
  for (let i = 0; i < existing.length; i++) {
    const cur = existing[i]
    const inc = incoming[i]
    if ((cur.kind === 'text' && inc.kind === 'text') || (cur.kind === 'thought' && inc.kind === 'thought')) {
      if (!cur.messageId && inc.messageId) {
        next ??= existing.slice()
        next[i] = { ...cur, messageId: inc.messageId }
      }
    }
  }
  return next
}

/**
 * Reuses existing settled turn references when an incoming turn window matches by id (or prefix /
 * trailing alignment when snapshot ids differ), preserving live timestamps, per-turn usage, and
 * avoiding re-renders.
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
      const upgradedBlocks = mergeMissingMessageIds(match.blocks, turn.blocks)
      const needsUsage = Boolean(turn.usage && !sameTokenTotals(match.usage, turn.usage))
      if (upgradedBlocks || needsUsage) {
        allSame = false
        return {
          ...match,
          ...(upgradedBlocks ? { blocks: upgradedBlocks } : {}),
          ...(needsUsage ? { usage: turn.usage } : {})
        }
      }
      if (allSame && existing[index] !== match) allSame = false
      return match
    }
    allSame = false
    const previous =
      byId.get(turn.id) ??
      existing[index] ??
      (index - suffixOffset >= 0 ? existing[index - suffixOffset] : undefined)
    if (!turn.userDisplay && previous?.userDisplay && previous.userText === turn.userText) {
      return { ...turn, userDisplay: previous.userDisplay }
    }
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
      if (prev && prev.kind === 'thought' && (!event.messageId || !prev.messageId || prev.messageId === event.messageId)) {
        last.blocks[last.blocks.length - 1] = {
          ...prev,
          text: prev.text + event.text,
          ...(event.messageId ?? prev.messageId ? { messageId: event.messageId ?? prev.messageId } : {})
        }
      } else {
        last.blocks.push({
          kind: 'thought',
          text: event.text,
          ...(event.messageId ? { messageId: event.messageId } : {}),
          ...(now !== undefined ? { startedAt: now } : {})
        })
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
        if (event.usage) last.usage = event.usage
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

/**
 * Immutable batch turn reducer cloning `turns` and `tail.blocks` once for a coalesced batch,
 * avoiding per-chunk array copies when flushing queued streaming deltas.
 */
export function reduceTurnEvents(
  currentTurns: ExternalAgentTurn[],
  events: readonly ExternalAgentEvent[],
  isRunning: boolean
): ExternalAgentTurn[] | null {
  if (events.length === 0) return null
  if (events.length === 1) return reduceTurnEvent(currentTurns, events[0], isRunning)
  const next = currentTurns.slice()
  if (next.length > 0) {
    const tail = next[next.length - 1]
    next[next.length - 1] = { ...tail, blocks: tail.blocks.slice() }
  }
  let changed = false
  for (const event of events) {
    if (applyTurnEventMutable(next, event, event.kind !== 'turn-complete' && isRunning)) {
      changed = true
    }
  }
  return changed ? next : null
}

/**
 * Enqueues a high-frequency streaming event (`thought-chunk`, `text-chunk`, `tool-call`) into a
 * pending coalescing queue by merging adjacent text/thought chunks and deduplicating updates for
 * the same `toolCall.id` within the current window. Returns `false` for non-coalesceable events.
 */
export function coalesceExternalStreamEvent(
  queue: ExternalAgentEvent[],
  event: ExternalAgentEvent
): boolean {
  if (event.kind === 'thought-chunk') {
    const prev = queue.at(-1)
    if (prev?.kind === 'thought-chunk') {
      queue[queue.length - 1] = { ...prev, text: prev.text + event.text }
    } else {
      queue.push(event)
    }
    return true
  }
  if (event.kind === 'text-chunk') {
    const prev = queue.at(-1)
    if (prev?.kind === 'text-chunk' && prev.messageId === event.messageId) {
      queue[queue.length - 1] = { ...prev, text: prev.text + event.text }
    } else {
      queue.push(event)
    }
    return true
  }
  if (event.kind === 'tool-call') {
    // Replace an earlier pending snapshot for the same tool call unless an intervening thought
    // chunk arrived, which must be settled when this later tool update is reduced.
    for (let i = queue.length - 1; i >= 0; i--) {
      const item = queue[i]
      if (item.kind === 'thought-chunk') break
      if (item.kind === 'tool-call' && item.toolCall.id === event.toolCall.id) {
        queue[i] = event
        return true
      }
    }
    queue.push(event)
    return true
  }
  return false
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

const ARTIFACT_TEXT_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt', '.json', '.yaml', '.yml', '.toml', '.xml',
  '.csv', '.log', '.html', '.css', '.js', '.ts', '.tsx', '.jsx', '.py', '.sh', '.sql'
])

const BLOCKED_ARTIFACT_SEGMENTS = new Set([
  '.system_generated', '.ssh', '.gnupg', '.aws', '.kube', '.docker', '.npm', '.netrc',
  'keychains', 'credentials', 'secrets'
])

const BLOCKED_ARTIFACT_BASENAMES = /^(?:\.env(?:\..+)?|auth\.json|credentials\.json|secrets?\..+|id_(?:rsa|dsa|ecdsa|ed25519).*|.*\.(?:pem|key|p12|pfx|db|sqlite|sqlite3))$/i

const WINDOWS_DRIVE_PATH_RE = /^[a-zA-Z]:\//

function normalizeSlashes(input: string): string {
  return input.replace(/\\/g, '/')
}

/**
 * Canonical comparison key for absolute paths across POSIX and Windows.
 * Normalizes slashes, trims trailing slashes (preserving root `/` and `c:/`), and folds case on
 * Windows drive paths so `C:\Users\Alice\Repo` matches `c:/users/alice/repo`.
 */
export function externalPathComparisonKey(rawPath: string): string {
  const slashed = normalizeSlashes(rawPath.trim())
  const isWin = WINDOWS_DRIVE_PATH_RE.test(slashed)
  const trimmed = isWin
    ? slashed.replace(/\/+$/, '') || slashed.slice(0, 3)
    : slashed === '/'
      ? '/'
      : slashed.replace(/\/+$/, '')
  const normalized = isWin && trimmed.length === 2 ? `${trimmed}/` : trimmed
  return isWin ? normalized.toLowerCase() : normalized
}

export function sameExternalPath(a: string, b: string): boolean {
  if (!a || !b) return false
  return externalPathComparisonKey(a) === externalPathComparisonKey(b)
}

function stripFragmentAndQuery(raw: string): string {
  const hash = raw.indexOf('#')
  const noHash = hash >= 0 ? raw.slice(0, hash) : raw
  const query = noHash.indexOf('?')
  return query >= 0 ? noHash.slice(0, query) : noHash
}

function decodeFileUrlToPath(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  let candidate = trimmed
  if (/^file:\/\//i.test(candidate)) {
    try {
      const url = new URL(candidate)
      if (url.hostname && url.hostname !== 'localhost') return null
      candidate = decodeURIComponent(url.pathname)
      if (/^\/[a-zA-Z]:\//.test(candidate)) candidate = candidate.slice(1)
    } catch {
      return null
    }
  } else {
    candidate = stripFragmentAndQuery(candidate)
  }
  const normalized = normalizeSlashes(candidate)
  if (!normalized.startsWith('/') && !/^[a-zA-Z]:\//.test(normalized)) return null
  const drive = /^[a-zA-Z]:\//.test(normalized) ? normalized.slice(0, 2) : ''
  const rest = drive ? normalized.slice(2) : normalized
  const out: string[] = []
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') return null
    out.push(part)
  }
  if (out.length === 0) return null
  return `${drive}/${out.join('/')}`
}

export function isSafeExternalArtifactPath(rawPath: string): string | null {
  const normalized = decodeFileUrlToPath(rawPath)
  if (!normalized || normalized.includes('\0') || normalized.length > 4096) return null
  const segments = normalized.split('/').filter(Boolean)
  if (segments.length < 2) return null
  for (const segment of segments.slice(0, -1)) {
    if (BLOCKED_ARTIFACT_SEGMENTS.has(segment.toLowerCase())) return null
  }
  const name = segments[segments.length - 1]
  if (BLOCKED_ARTIFACT_BASENAMES.test(name)) return null
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  const ext = name.slice(dot).toLowerCase()
  if (!ARTIFACT_TEXT_EXTENSIONS.has(ext)) return null
  return normalized
}

function isInsideCwd(normalizedFile: string, cwd: string): boolean {
  if (!cwd) return false
  const root = externalPathComparisonKey(cwd)
  if (!root) return false
  const file = externalPathComparisonKey(normalizedFile)
  if (file === root) return true
  return file.startsWith(root.endsWith('/') ? root : `${root}/`)
}

function extractInputPathFromJson(inputText?: string): string | null {
  if (!inputText) return null
  try {
    const parsed = JSON.parse(inputText) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object') return null
    for (const key of ['Path', 'path', 'TargetFile', 'file_path', 'filePath']) {
      if (typeof parsed[key] === 'string' && parsed[key].trim()) return parsed[key]
    }
  } catch { /* non-JSON preview */ }
  return null
}

const MARKDOWN_LINK_RE = /\[[^\]]*\]\(\s*(?:<([^>]+)>|([^)\s]+))\s*\)/g

/**
 * Extracts out-of-workspace document paths (plans, walkthroughs, notes) explicitly written by tool
 * calls or linked in assistant replies, without ever scanning provider-internal directories.
 */
export function extractExternalArtifacts(
  turns: readonly ExternalAgentTurn[],
  cwd: string,
  baseStartIndex = 0,
  existing?: readonly ExternalAgentArtifact[]
): ExternalAgentArtifact[] {
  const byPath = new Map<string, ExternalAgentArtifact>()
  if (existing) {
    for (const item of existing) {
      const safe = isSafeExternalArtifactPath(item.path)
      if (!safe || isInsideCwd(safe, cwd)) continue
      byPath.set(externalPathComparisonKey(safe), { ...item, path: safe })
    }
  }

  const record = (raw: string, source: 'tool' | 'link', turnIndex: number) => {
    const safe = isSafeExternalArtifactPath(raw)
    if (!safe || isInsideCwd(safe, cwd)) return
    const key = externalPathComparisonKey(safe)
    const name = safe.slice(safe.lastIndexOf('/') + 1)
    const prev = byPath.get(key)
    if (!prev) {
      byPath.set(key, { path: safe, name, source, turnIndex })
      return
    }
    const preferredPath = source === 'tool' && prev.source !== 'tool' ? safe : prev.path
    byPath.set(key, {
      path: preferredPath,
      name: preferredPath.slice(preferredPath.lastIndexOf('/') + 1),
      source: prev.source === 'tool' || source === 'tool' ? 'tool' : 'link',
      turnIndex: Math.max(prev.turnIndex, turnIndex)
    })
  }

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]
    const turnIndex = baseStartIndex + i
    for (const block of turn.blocks) {
      if (block.kind === 'tool') {
        const tc = block.toolCall
        if (tc.kind === 'edit' || /(?:write|edit|create|replace).*file/i.test(tc.name)) {
          if (tc.locations) for (const loc of tc.locations) record(loc.path, 'tool', turnIndex)
          for (const content of tc.content) {
            if (content.type === 'diff') record(content.path, 'tool', turnIndex)
          }
          const fromInput = extractInputPathFromJson(tc.inputText)
          if (fromInput) record(fromInput, 'tool', turnIndex)
        }
      } else if (block.kind === 'text' && block.text) {
        MARKDOWN_LINK_RE.lastIndex = 0
        let match: RegExpExecArray | null
        while ((match = MARKDOWN_LINK_RE.exec(block.text)) !== null) {
          const href = match[1] ?? match[2]
          if (href && (/^file:\/\//i.test(href) || href.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(href))) {
            record(href, 'link', turnIndex)
          }
        }
      }
    }
  }

  return [...byPath.values()].sort((a, b) => b.turnIndex - a.turnIndex || a.name.localeCompare(b.name))
}

function stripMacPrivatePrefix(p: string): string {
  return p.startsWith('/private/') ? p.slice('/private'.length) : p
}

export function matchExternalArtifact(
  artifacts: readonly ExternalAgentArtifact[],
  rawPath: string
): ExternalAgentArtifact | null {
  if (artifacts.length === 0) return null
  const normalized = isSafeExternalArtifactPath(rawPath)
  if (!normalized) return null
  const direct = artifacts.find((item) => item.path === normalized)
  if (direct) return direct
  const targetKey = externalPathComparisonKey(stripMacPrivatePrefix(normalized))
  return artifacts.find((item) => externalPathComparisonKey(stripMacPrivatePrefix(item.path)) === targetKey) ?? null
}
