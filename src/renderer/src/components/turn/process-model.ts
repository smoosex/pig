/**
 * Presentation groups preserve Pi's event order. Only adjacent work of the same
 * kind is clustered, so intervening assistant text remains in its original place.
 */
import type { OrbState } from 'thinking-orbs'
import type { Translate } from '../../../../shared/i18n'
import type { BashExecutionMessage, CustomMessage } from '../../pi/types'
import { formatElapsed, type ProcessItem, type ToolStep } from '../../chat/turns'

export type IconKind = 'thinking' | 'bash' | 'file' | 'tool'

export function stackKindForTool(name: string): IconKind {
  if (name === 'bash') return 'bash'
  if (name === 'read' || name === 'write' || name === 'edit') return 'file'
  return 'tool'
}

export function iconKinds(items: ProcessItem[]): IconKind[] {
  const kinds: IconKind[] = []
  const seen = new Set<IconKind>()
  const push = (kind: IconKind) => {
    if (seen.has(kind)) return
    seen.add(kind)
    kinds.push(kind)
  }
  for (const item of items) {
    if (item.kind === 'thinking') push('thinking')
    else if (item.kind === 'bash') push('bash')
    else if (item.kind === 'custom') push('tool')
    else if (item.kind === 'tools') {
      for (const step of item.tools) push(stackKindForTool(step.name))
    }
  }
  return kinds
}

/** Icon category of the step currently executing at the tail of an active process group. */
export function activeIconKind(items: ProcessItem[]): IconKind | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind === 'compaction') continue
    if (item.kind === 'thinking') return item.live ? 'thinking' : undefined
    if (item.kind === 'tools') {
      const current = item.tools.findLast((step) => !step.result)
      return current ? stackKindForTool(current.name) : undefined
    }
    if (item.kind === 'bash') {
      return item.message.exitCode === undefined && !item.message.cancelled ? 'bash' : undefined
    }
    return undefined
  }
  return undefined
}

export type WorkRow =
  | Extract<ProcessItem, { kind: 'thinking' }>
  | { kind: 'tools'; steps: ToolStep[] }
  | { kind: 'bash'; messages: BashExecutionMessage[] }
  | { kind: 'custom'; message: CustomMessage }

export function clusterWork(items: ProcessItem[]): WorkRow[] {
  const rows: WorkRow[] = []
  for (const item of items) {
    // Compactions are lifted out of the work list by the turn view.
    if (item.kind === 'compaction') continue
    if (item.kind === 'thinking') {
      rows.push({ ...item })
      continue
    }
    if (item.kind === 'tools') {
      for (const step of item.tools) {
        const last = rows[rows.length - 1]
        if (last?.kind === 'tools' && last.steps[0].name === step.name) last.steps.push(step)
        else rows.push({ kind: 'tools', steps: [step] })
      }
      continue
    }
    if (item.kind === 'bash') {
      const last = rows[rows.length - 1]
      if (last?.kind === 'bash') last.messages.push(item.message)
      else rows.push({ kind: 'bash', messages: [item.message] })
      continue
    }
    if (item.kind === 'custom') rows.push({ kind: 'custom', message: item.message })
  }
  return rows
}

export function processToolNames(items: ProcessItem[]): string[] {
  return items.flatMap((item) => {
    if (item.kind === 'tools') return item.tools.map((step) => step.name)
    return item.kind === 'bash' ? ['bash'] : []
  })
}

/** Keep first-use order, matching the order of the group's stacked icons. */
export function toolUsageSummary(names: readonly string[]): string {
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts].map(([name, count]) => `${name} × ${count}`).join(' · ')
}

const KNOWN_SUMMARY_TOOLS = new Set([
  'bash',
  'process_start',
  'edit',
  'write',
  'read',
  'grep',
  'ffgrep',
  'find',
  'fffind',
  'tool_search',
  'web_search',
  'dream_history_search',
  'ls',
  'web_fetch',
  'web_read',
  'spawn'
])

/**
 * Formats the collapsed header of a work interval (e.g. "运行了 9 条命令, 编辑了 11 个文件, 读取了 23 个文件, 搜索了 4 次"),
 * using live/loaded `items` when present and falling back to projected `persistedCounts` before lazy loading.
 */
export function formatWorkBlockSummary(
  items: readonly ProcessItem[],
  persistedCounts: Readonly<Record<string, number>> | undefined,
  t: Translate
): string {
  let counts: Record<string, number>
  if (items.length > 0) {
    counts = {}
    for (const item of items) {
      if (item.kind === 'tools') {
        for (const step of item.tools) {
          counts[step.name] = (counts[step.name] ?? 0) + 1
        }
      } else if (item.kind === 'bash') {
        counts.bash = (counts.bash ?? 0) + 1
      }
    }
  } else {
    counts = persistedCounts ? { ...persistedCounts } : {}
  }

  const run = (counts.bash ?? 0) + (counts.process_start ?? 0)
  const edit = counts.edit ?? 0
  const write = counts.write ?? 0
  const read = counts.read ?? 0
  let search =
    (counts.grep ?? 0) +
    (counts.ffgrep ?? 0) +
    (counts.find ?? 0) +
    (counts.fffind ?? 0) +
    (counts.tool_search ?? 0) +
    (counts.web_search ?? 0) +
    (counts.dream_history_search ?? 0)
  const list = counts.ls ?? 0
  const web = (counts.web_fetch ?? 0) + (counts.web_read ?? 0)
  const spawn = counts.spawn ?? 0
  let other = 0
  for (const [name, count] of Object.entries(counts)) {
    if (KNOWN_SUMMARY_TOOLS.has(name)) continue
    if (name.endsWith('_search')) search += count
    else other += count
  }

  const parts: string[] = []
  if (run > 0) parts.push(t(run === 1 ? 'turn.summaryRunOne' : 'turn.summaryRunMany', { n: run }))
  if (edit > 0) parts.push(t(edit === 1 ? 'turn.summaryEditOne' : 'turn.summaryEditMany', { n: edit }))
  if (write > 0) parts.push(t(write === 1 ? 'turn.summaryWriteOne' : 'turn.summaryWriteMany', { n: write }))
  if (read > 0) parts.push(t(read === 1 ? 'turn.summaryReadOne' : 'turn.summaryReadMany', { n: read }))
  if (search > 0) parts.push(t(search === 1 ? 'turn.summarySearchOne' : 'turn.summarySearchMany', { n: search }))
  if (list > 0) parts.push(t(list === 1 ? 'turn.summaryListOne' : 'turn.summaryListMany', { n: list }))
  if (web > 0) parts.push(t(web === 1 ? 'turn.summaryWebOne' : 'turn.summaryWebMany', { n: web }))
  if (spawn > 0) parts.push(t(spawn === 1 ? 'turn.summarySpawnOne' : 'turn.summarySpawnMany', { n: spawn }))
  if (other > 0) parts.push(t(other === 1 ? 'turn.summaryOtherOne' : 'turn.summaryOtherMany', { n: other }))

  if (parts.length > 0) {
    const joined = parts.join(', ')
    return joined.charAt(0).toUpperCase() + joined.slice(1)
  }

  let thinkingMs = 0
  for (const item of items) {
    if (item.kind === 'thinking') thinkingMs += item.durationMs
  }
  if (thinkingMs > 0) {
    return t('turn.thoughtFor', { duration: formatElapsed(Math.max(1000, thinkingMs), t) })
  }
  return t('turn.reasoningProcess')
}

export function processSegments(items: ProcessItem[]): Array<{ kind: 'text'; text: string } | { kind: 'group'; items: ProcessItem[] }> {
  const segments: Array<{ kind: 'text'; text: string } | { kind: 'group'; items: ProcessItem[] }> = []
  let group: ProcessItem[] = []
  const flush = () => {
    if (group.length === 0) return
    segments.push({ kind: 'group', items: group })
    group = []
  }
  for (const item of items) {
    if (item.kind === 'text') {
      flush()
      segments.push({ kind: 'text', text: item.text })
    } else {
      group.push(item)
    }
  }
  flush()
  return segments
}

const MAX_THOUGHT_PREVIEW_SCAN = 480
const MAX_THOUGHT_PREVIEW_CHARS = 180

export function stripThoughtHeading(text: string): string {
  return text.replace(/^(Thought for \d+s|已?思考了?\s*\d+\s*(秒|s)?)\s*\n+/i, '').trim()
}

export function thinkingPreview(text: string): string {
  if (!text) return ''
  const head = stripThoughtHeading(text.slice(0, MAX_THOUGHT_PREVIEW_SCAN))
  if (!head) return ''
  const singleLine = head
    .replace(/^#+\s+/gm, '')
    .replace(/\*\*/g, '')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  return singleLine.slice(0, MAX_THOUGHT_PREVIEW_CHARS)
}

export function formatThinkingTitle(
  live: boolean | undefined,
  durationMs: number,
  hasPreview: boolean,
  t: Translate
): string {
  if (live) return hasPreview ? t('turn.thinkingActive') : t('turn.thinkingNow')
  if (durationMs > 0) {
    return t('turn.thoughtFor', { duration: formatElapsed(Math.max(1000, durationMs), t) })
  }
  return t('turn.thought')
}

/**
 * Live reasoning keeps only two `ThinkingOrb` states so small inline orbs stay visually calm:
 * - `composing`: model waiting and active/settled thinking
 * - `solving`: all tool calls, shell commands and custom process steps
 */
export function orbStateForTool(_name: string): OrbState {
  return 'solving'
}

export function orbStateForWork(work: OutlineWorkSummary): OrbState {
  return work.kind === 'thinking' || work.kind === 'wait' ? 'composing' : 'solving'
}

export interface OutlineTextSlice {
  /** Stable index in `ProcessItem[]` so token deltas update in place while new segments animate. */
  slotKey: number
  text: string
  streaming: boolean
}

export type OutlineWorkSummary =
  | { kind: 'wait'; initial: boolean }
  | { kind: 'thinking'; live: boolean; durationMs: number; preview: string; waiting: boolean }
  | { kind: 'tool'; step: ToolStep; icon: IconKind; active: boolean; failed: boolean; waiting: boolean }
  | { kind: 'bash'; command: string; active: boolean; failed: boolean; waiting: boolean }
  | { kind: 'custom'; message: CustomMessage; waiting: boolean }

export interface OutlineViewModel {
  leadText: OutlineTextSlice | null
  work: OutlineWorkSummary | null
  /**
   * `'above'` when pre-lead reasoning (`thinking`) finished before `leadText` and no work or model
   * wait has started after `leadText` yet — keeps settled pre-reply thinking above a direct answer
   * instead of stranded underneath the streaming reply.
   */
  workPlacement: 'above' | 'below'
  followUpText: OutlineTextSlice | null
  hasFollowUpSlot: boolean
  canExpand: boolean
}

type OutlineWorkItem = Exclude<ProcessItem, { kind: 'text' | 'compaction' }>

function summarizeWorkGroup(
  group: readonly OutlineWorkItem[],
  streaming: boolean,
  waitingForModel: boolean
): OutlineWorkSummary | null {
  const waiting = streaming && waitingForModel
  const canAnimate = streaming && !waitingForModel

  for (let i = group.length - 1; i >= 0; i--) {
    const item = group[i]
    if (i === group.length - 1 && item.kind === 'thinking' && item.live && canAnimate) {
      return {
        kind: 'thinking',
        live: true,
        durationMs: item.durationMs,
        preview: thinkingPreview(item.text),
        waiting: false
      }
    }
    if (item.kind === 'bash' && item.message.exitCode === undefined && !item.message.cancelled && canAnimate) {
      return { kind: 'bash', command: item.message.command, active: true, failed: false, waiting: false }
    }
    if (item.kind === 'tools' && canAnimate) {
      const pending = item.tools.findLast((step) => !step.result)
      if (pending) {
        const runningNested = pending.partialResult?.nestedCalls?.calls.findLast((call) => call.status === 'running')
        const activeStep: ToolStep = runningNested
          ? { id: runningNested.id, name: runningNested.name, args: runningNested.arguments ?? {} }
          : pending
        return {
          kind: 'tool',
          step: activeStep,
          icon: stackKindForTool(activeStep.name),
          active: true,
          failed: false,
          waiting: false
        }
      }
    }
  }

  for (let i = group.length - 1; i >= 0; i--) {
    const item = group[i]
    if (item.kind === 'thinking') {
      return {
        kind: 'thinking',
        live: false,
        durationMs: item.durationMs,
        preview: thinkingPreview(item.text),
        waiting
      }
    }
    if (item.kind === 'tools' && item.tools.length > 0) {
      // Prefer the unfinished step on error/collapse so the row text does not jump mid-settlement.
      const step = item.tools.findLast((candidate) => !candidate.result) ?? item.tools[item.tools.length - 1]
      return {
        kind: 'tool',
        step,
        icon: stackKindForTool(step.name),
        active: false,
        failed: Boolean(step.result?.isError),
        waiting
      }
    }
    if (item.kind === 'bash') {
      const failed = item.message.cancelled || (item.message.exitCode ?? 0) !== 0
      return { kind: 'bash', command: item.message.command, active: false, failed, waiting }
    }
    if (item.kind === 'custom') {
      return { kind: 'custom', message: item.message, waiting }
    }
  }

  return waiting ? { kind: 'wait', initial: false } : null
}

/**
 * Projects a streaming work interval into three calm slots:
 * 1) `leadText`: opening non-empty assistant text emitted before any tool/bash/custom step.
 * 2) `work`: single fixed-height active/latest work step so tool bursts never jitter height.
 * 3) `followUpText`: latest subsequent non-empty assistant text (empty text never replaces it).
 *
 * Text emitted after tools always stays in `followUpText` below `work`, and settled pre-lead
 * thinking stays above `leadText` until post-lead work begins, so a tool/thinking row never
 * renders at the bottom underneath a streaming final reply.
 */
export function deriveOutlineState(
  items: ProcessItem[],
  streaming: boolean,
  waitingForModel: boolean
): OutlineViewModel {
  let leadText: OutlineTextSlice | null = null
  let followUpText: OutlineTextSlice | null = null
  let hasFollowUpSlot = false
  let seenToolLike = false
  let canExpand = false

  let currentGroup: OutlineWorkItem[] = []
  let preLeadGroup: OutlineWorkItem[] | null = null
  let postLeadGroup: OutlineWorkItem[] | null = null

  const flushGroup = () => {
    if (currentGroup.length === 0) return
    if (leadText) postLeadGroup = currentGroup
    else preLeadGroup = currentGroup
    currentGroup = []
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (item.kind === 'compaction') continue
    if (item.kind === 'text') {
      flushGroup()
      const nonEmpty = item.text.trim().length > 0
      const isLiveTail = streaming && !waitingForModel && i === items.length - 1
      if (!leadText && !seenToolLike) {
        if (nonEmpty) {
          leadText = { slotKey: i, text: item.text, streaming: isLiveTail }
        }
      } else {
        hasFollowUpSlot = true
        if (nonEmpty) {
          followUpText = { slotKey: i, text: item.text, streaming: isLiveTail }
          if (leadText) canExpand = true
        }
      }
      continue
    }
    canExpand = true
    if (item.kind === 'tools' || item.kind === 'bash' || item.kind === 'custom') {
      seenToolLike = true
    }
    currentGroup.push(item)
  }
  flushGroup()

  let work: OutlineWorkSummary | null = null
  let workPlacement: 'above' | 'below' = 'below'

  if (postLeadGroup) {
    work = summarizeWorkGroup(postLeadGroup, streaming, waitingForModel)
    workPlacement = 'below'
  } else if (leadText) {
    if (streaming && waitingForModel) {
      work = { kind: 'wait', initial: false }
      workPlacement = 'below'
    } else if (preLeadGroup) {
      work = summarizeWorkGroup(preLeadGroup, streaming, false)
      workPlacement = 'above'
    }
  } else if (preLeadGroup) {
    work = summarizeWorkGroup(preLeadGroup, streaming, waitingForModel)
    workPlacement = 'above'
  } else if (streaming && waitingForModel) {
    work = { kind: 'wait', initial: true }
    workPlacement = 'below'
  }

  return { leadText, work, workPlacement, followUpText, hasFollowUpSlot, canExpand }
}
