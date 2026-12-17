/**
 * Pig-owned local UI snapshot cache for external CLI agent conversations (`$PIG_DIR/external-agents/snapshots/`).
 * Caches only normalized turns Pig already received via official protocols so cold-opening or
 * restarting into large historical sessions renders immediately (and can `session/resume` in ~7ms
 * when `remoteUpdatedAt` still matches).
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ExternalAgentProviderId,
  ExternalAgentSavedConfig,
  ExternalAgentSessionSnapshot,
  ExternalAgentToolContent,
  ExternalAgentTurn,
  ExternalAgentTurnBlock
} from '../../shared/external-agents'
import { writeFileAtomic } from '../atomic-write'
import { pigPath } from '../pig-dir'

const MAX_SNAPSHOT_TURNS = 30
const MAX_SNAPSHOT_BYTES = 512 * 1024
const MAX_SNAPSHOT_FILES = 64
const COMPACT_TIERS = [
  { toolText: 16_000, diffText: 16_000, inputText: 2_000, thoughtText: 8_000, text: 64_000 },
  { toolText: 4_000, diffText: 4_000, inputText: 1_000, thoughtText: 4_000, text: 32_000 },
  { toolText: 1_000, diffText: 1_000, inputText: 500, thoughtText: 2_000, text: 16_000 },
  { toolText: 256, diffText: 256, inputText: 256, thoughtText: 512, text: 8_000 }
] as const

type CompactTier = (typeof COMPACT_TIERS)[number]

function snapshotsDir(): string {
  return pigPath('external-agents', 'snapshots')
}

function snapshotFilePath(provider: ExternalAgentProviderId, externalSessionId: string): string {
  const digest = createHash('sha256').update(`${provider}\0${externalSessionId}`).digest('hex').slice(0, 32)
  return join(snapshotsDir(), `${digest}.json`)
}

function capString(text: string, limit: number): string {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n…`
}

function compactToolContent(content: ExternalAgentToolContent[], tier: CompactTier): ExternalAgentToolContent[] {
  return content.map((item) => {
    if (item.type === 'text') {
      return item.text.length <= tier.toolText ? item : { type: 'text', text: capString(item.text, tier.toolText) }
    }
    return {
      type: 'diff',
      path: item.path,
      ...(item.oldText !== undefined ? { oldText: capString(item.oldText, tier.diffText) } : {}),
      newText: capString(item.newText, tier.diffText)
    }
  })
}

function compactBlock(block: ExternalAgentTurnBlock, tier: CompactTier): ExternalAgentTurnBlock {
  if (block.kind === 'thought') {
    return block.text.length <= tier.thoughtText ? block : { ...block, text: capString(block.text, tier.thoughtText) }
  }
  if (block.kind === 'text') {
    return block.text.length <= tier.text ? block : { ...block, text: capString(block.text, tier.text) }
  }
  const tc = block.toolCall
  return {
    kind: 'tool',
    toolCall: {
      ...tc,
      ...(tc.inputText !== undefined ? { inputText: capString(tc.inputText, tier.inputText) } : {}),
      content: compactToolContent(tc.content, tier)
    }
  }
}

function sanitizeTurnForSnapshot(turn: ExternalAgentTurn, tier: CompactTier): ExternalAgentTurn {
  return {
    id: turn.id,
    userText: capString(turn.userText, tier.text),
    blocks: turn.blocks.map((block) => compactBlock(block, tier)),
    ...(turn.plan?.length ? { plan: turn.plan } : {}),
    ...(turn.usage ? { usage: turn.usage } : {}),
    streaming: false,
    ...(turn.startedAt !== undefined ? { startedAt: turn.startedAt } : {}),
    ...(turn.endedAt !== undefined ? { endedAt: turn.endedAt } : {}),
    ...(turn.error ? { error: capString(turn.error, 2_000) } : {})
  }
}

function safeConfigValue(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 200 || trimmed.startsWith('-') || /[\0\r\n]/.test(trimmed)) return undefined
  return trimmed
}

export function normalizeSavedConfig(raw: unknown): ExternalAgentSavedConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const model = safeConfigValue(rec.model)
  const thoughtLevel = safeConfigValue(rec.thoughtLevel)
  if (!model && !thoughtLevel) return undefined
  return {
    ...(model ? { model } : {}),
    ...(thoughtLevel ? { thoughtLevel } : {})
  }
}

function serializeCandidate(
  snapshot: ExternalAgentSessionSnapshot,
  turns: ExternalAgentTurn[],
  totalTurns: number
): string {
  const truncated = Boolean(snapshot.truncated || totalTurns > turns.length)
  const savedConfig = normalizeSavedConfig(snapshot.savedConfig)
  const candidate: ExternalAgentSessionSnapshot = {
    version: 1,
    updatedAt: snapshot.updatedAt,
    ...(snapshot.remoteUpdatedAt ? { remoteUpdatedAt: snapshot.remoteUpdatedAt } : {}),
    totalTurns,
    ...(truncated ? { truncated: true } : {}),
    turns,
    configOptions: snapshot.configOptions,
    commands: snapshot.commands,
    usage: snapshot.usage,
    ...(snapshot.artifacts?.length ? { artifacts: snapshot.artifacts } : {}),
    ...(savedConfig ? { savedConfig } : {})
  }
  return JSON.stringify(candidate)
}

function fitSnapshotPayload(snapshot: ExternalAgentSessionSnapshot): string | null {
  const totalTurns = Math.max(snapshot.totalTurns ?? snapshot.turns.length, snapshot.turns.length)
  const tail = snapshot.turns.slice(-MAX_SNAPSHOT_TURNS)
  const savedConfig = normalizeSavedConfig(snapshot.savedConfig)
  if (tail.length === 0) {
    if (!savedConfig) return null
    const configOnly = serializeCandidate(snapshot, [], 0)
    return Buffer.byteLength(configOnly, 'utf8') <= MAX_SNAPSHOT_BYTES ? configOnly : null
  }

  // First tighten per-block caps so large tool outputs/diffs don't evict recent turns.
  for (const tier of COMPACT_TIERS) {
    const compacted = tail.map((turn) => sanitizeTurnForSnapshot(turn, tier))
    const serialized = serializeCandidate(snapshot, compacted, totalTurns)
    if (Buffer.byteLength(serialized, 'utf8') <= MAX_SNAPSHOT_BYTES) {
      return serialized
    }
  }

  // If 30 compacted turns still exceed the byte budget, shrink the tail window while guaranteeing
  // at least the most recent turn is kept (never silently dropping the snapshot for huge single turns).
  const tightest = COMPACT_TIERS[COMPACT_TIERS.length - 1]
  let turns = tail.map((turn) => sanitizeTurnForSnapshot(turn, tightest))
  while (turns.length > 1) {
    turns = turns.slice(Math.max(1, Math.floor(turns.length / 2)))
    const serialized = serializeCandidate(snapshot, turns, totalTurns)
    if (Buffer.byteLength(serialized, 'utf8') <= MAX_SNAPSHOT_BYTES) {
      return serialized
    }
  }

  const last = turns[0]
  const minimalLast: ExternalAgentTurn = {
    id: last.id,
    userText: capString(last.userText, 4_000),
    blocks: last.blocks.slice(-12).map((b) =>
      b.kind === 'tool'
        ? { kind: 'tool', toolCall: { ...b.toolCall, inputText: undefined, content: [] } }
        : { ...b, text: capString(b.text, 4_000) }
    ),
    ...(last.usage ? { usage: last.usage } : {}),
    streaming: false,
    ...(last.startedAt !== undefined ? { startedAt: last.startedAt } : {}),
    ...(last.endedAt !== undefined ? { endedAt: last.endedAt } : {}),
    ...(last.error ? { error: capString(last.error, 1_000) } : {})
  }
  const fallback = serializeCandidate(snapshot, [minimalLast], totalTurns)
  return Buffer.byteLength(fallback, 'utf8') <= MAX_SNAPSHOT_BYTES ? fallback : null
}

async function pruneOldSnapshots(dir: string): Promise<void> {
  try {
    const names = (await readdir(dir)).filter((name) => name.endsWith('.json'))
    if (names.length <= MAX_SNAPSHOT_FILES) return
    const entries = await Promise.all(
      names.map(async (name) => {
        const full = join(dir, name)
        try {
          const info = await stat(full)
          return { full, mtimeMs: info.mtimeMs }
        } catch {
          return { full, mtimeMs: 0 }
        }
      })
    )
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs)
    const stale = entries.slice(MAX_SNAPSHOT_FILES)
    await Promise.allSettled(stale.map((item) => rm(item.full, { force: true })))
  } catch {
    // Best-effort cache pruning.
  }
}

export async function readExternalAgentSnapshot(
  provider: ExternalAgentProviderId,
  externalSessionId: string
): Promise<ExternalAgentSessionSnapshot | null> {
  try {
    const raw = await readFile(snapshotFilePath(provider, externalSessionId), 'utf8')
    const parsed = JSON.parse(raw) as Partial<ExternalAgentSessionSnapshot> | null
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.turns)) return null
    const turns = parsed.turns.map((turn) => ({ ...turn, streaming: false, optimistic: false }))
    const totalTurns =
      typeof parsed.totalTurns === 'number' && Number.isFinite(parsed.totalTurns) && parsed.totalTurns >= turns.length
        ? Math.floor(parsed.totalTurns)
        : turns.length
    const savedConfig = normalizeSavedConfig(parsed.savedConfig)
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
      ...(typeof parsed.remoteUpdatedAt === 'string' && parsed.remoteUpdatedAt
        ? { remoteUpdatedAt: parsed.remoteUpdatedAt }
        : {}),
      totalTurns,
      ...(parsed.truncated || totalTurns > turns.length ? { truncated: true } : {}),
      turns,
      configOptions: Array.isArray(parsed.configOptions) ? parsed.configOptions : [],
      commands: Array.isArray(parsed.commands) ? parsed.commands : [],
      usage: parsed.usage ?? null,
      ...(Array.isArray(parsed.artifacts) && parsed.artifacts.length > 0 ? { artifacts: parsed.artifacts } : {}),
      ...(savedConfig ? { savedConfig } : {})
    }
  } catch {
    return null
  }
}

const writeQueues = new Map<string, Promise<void>>()

export async function writeExternalAgentSnapshot(
  provider: ExternalAgentProviderId,
  externalSessionId: string,
  snapshot: ExternalAgentSessionSnapshot
): Promise<void> {
  const hasSavedConfig = Boolean(normalizeSavedConfig(snapshot.savedConfig))
  if (!Array.isArray(snapshot.turns) || (snapshot.turns.length === 0 && !hasSavedConfig)) return
  const payload = fitSnapshotPayload(snapshot)
  if (!payload) return
  const filePath = snapshotFilePath(provider, externalSessionId)
  const previous = writeQueues.get(filePath) ?? Promise.resolve()
  const next = previous
    .catch(() => {})
    .then(async () => {
      const dir = snapshotsDir()
      await mkdir(dir, { recursive: true })
      await writeFileAtomic(filePath, payload)
      void pruneOldSnapshots(dir)
    })
  writeQueues.set(filePath, next)
  try {
    await next
  } finally {
    if (writeQueues.get(filePath) === next) writeQueues.delete(filePath)
  }
}
