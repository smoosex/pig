/**
 * Provider-agnostic projection from normalized external-agent turns (`ExternalAgentTurn`) to Pig's
 * native `Turn` model so every external CLI agent (`agy`, future `codex`, `claude`, etc.) reuses
 * Pig's `TurnView`, `ProcessOutline`, `ThinkingOrb`, `ToolRow`, `EditDiffBody`, and `UserBubble`.
 */
import type { ExternalAgentToolCall } from '../../../../shared/external-agents'
import { externalAgentReplyEntryId } from '../../../../shared/bookmarks'
import { shouldPromoteStreamingText, type AnswerBlock, type ProcessItem, type ToolStep, type Turn } from '../../chat/turns'
import type { PigUserMessage, ToolResultMessage } from '../../pi/types'
import type { ExternalAgentTurn } from '../../stores/external-agents'

function parseInputObject(inputText?: string): Record<string, unknown> {
  if (!inputText) return {}
  const trimmed = inputText.trim()
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // Fall through to plain input text wrapper.
    }
  }
  return { input: inputText }
}

function firstString(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

const adaptedToolCallCache = new WeakMap<ExternalAgentToolCall, { timestamp: number; step: ToolStep }>()

function adaptToolCall(toolCall: ExternalAgentToolCall, timestamp: number): ToolStep {
  const cached = adaptedToolCallCache.get(toolCall)
  if (cached && cached.timestamp === timestamp) return cached.step

  const rawArgs = parseInputObject(toolCall.inputText)
  const diffs = toolCall.content.filter(
    (block): block is Extract<ExternalAgentToolCall['content'][number], { type: 'diff' }> =>
      block.type === 'diff'
  )
  const textParts = toolCall.content
    .filter((block): block is Extract<ExternalAgentToolCall['content'][number], { type: 'text' }> =>
      block.type === 'text'
    )
    .map((block) => block.text)
    .filter(Boolean)
  const outputText = textParts.join('\n\n')

  const path =
    firstString(rawArgs, ['path', 'file_path', 'filePath', 'TargetFile', 'AbsolutePath', 'DirectoryPath', 'SearchPath']) ??
    toolCall.locations?.[0]?.path ??
    diffs[0]?.path
  const command = firstString(rawArgs, ['command', 'cmd', 'CommandLine'])
  const pattern = firstString(rawArgs, ['pattern', 'query', 'Query', 'Pattern'])

  let name = toolCall.name || toolCall.kind
  let args: Record<string, unknown> = { ...rawArgs }

  if (toolCall.kind === 'execute') {
    name = 'bash'
    if (command) args = { ...args, command }
  } else if (diffs.length > 0) {
    const hasOldText = diffs.some((d) => typeof d.oldText === 'string' && d.oldText.length > 0)
    if (hasOldText) {
      name = 'edit'
      args = {
        ...args,
        ...(path ? { path } : {}),
        edits: diffs.map((d) => ({ oldText: d.oldText ?? '', newText: d.newText }))
      }
    } else {
      name = 'write'
      args = {
        ...args,
        ...(path ? { path } : {}),
        content: diffs[0].newText
      }
    }
  } else if (toolCall.kind === 'edit') {
    name = 'edit'
    if (path) args = { ...args, path }
  } else if (toolCall.kind === 'read') {
    name = 'read'
    if (path) args = { ...args, path }
  } else if (toolCall.kind === 'search') {
    name = /find|glob/i.test(toolCall.name) ? 'find' : 'grep'
    if (pattern) args = { ...args, pattern }
    if (path) args = { ...args, path }
  } else if (toolCall.kind === 'fetch') {
    name = 'web_fetch'
  }

  const step: ToolStep = {
    id: toolCall.id,
    name,
    args,
    ...(toolCall.title ? { label: toolCall.title } : {})
  }

  const settled = toolCall.status === 'completed' || toolCall.status === 'failed'
  if (settled) {
    const result: ToolResultMessage = {
      role: 'toolResult',
      toolCallId: toolCall.id,
      toolName: name,
      content: outputText ? [{ type: 'text', text: outputText }] : [],
      isError: toolCall.status === 'failed',
      timestamp
    }
    step.result = result
  } else if (outputText) {
    step.partialResult = { content: [{ type: 'text', text: outputText }] }
  }

  adaptedToolCallCache.set(toolCall, { timestamp, step })
  return step
}

function buildUserMessage(turn: ExternalAgentTurn, timestamp: number): PigUserMessage | undefined {
  const hasImages = Boolean(turn.userImages && turn.userImages.length > 0)
  if (!turn.userText && !hasImages) return undefined
  const pastedText = turn.userDisplay && turn.userDisplay.body === turn.userText ? turn.userDisplay : undefined
  if (!hasImages) {
    return {
      role: 'user',
      content: turn.userText,
      timestamp,
      ...(pastedText ? { pastedText } : {})
    }
  }
  const content: Exclude<PigUserMessage['content'], string> = [
    ...(turn.userImages ?? []).map((img) => ({
      type: 'image' as const,
      data: img.data,
      mimeType: img.mimeType
    })),
    ...(turn.userText ? [{ type: 'text' as const, text: turn.userText }] : [])
  ]
  return {
    role: 'user',
    content,
    timestamp,
    ...(pastedText ? { pastedText } : {})
  }
}

const adaptedTurnCache = new WeakMap<ExternalAgentTurn, { turnIndex: number | undefined; adapted: Turn }>()

/** Cached adapter keeping settled `Turn` references stable across streaming updates. */
export function adaptExternalTurnCached(turn: ExternalAgentTurn, turnIndex?: number): Turn {
  const cached = adaptedTurnCache.get(turn)
  if (cached && cached.turnIndex === turnIndex) return cached.adapted
  const adapted = externalTurnToPigTurn(turn, turnIndex)
  adaptedTurnCache.set(turn, { turnIndex, adapted })
  return adapted
}

export function externalTurnToPigTurn(turn: ExternalAgentTurn, turnIndex?: number): Turn {
  const startedAt = turn.startedAt ?? 0
  const endedAt = turn.endedAt ?? startedAt

  const hasActiveTool = turn.blocks.some(
    (block) => block.kind === 'tool' && (block.toolCall.status === 'pending' || block.toolCall.status === 'in_progress')
  )

  // Match Pig's rule: everything up to and including the last thought/tool belongs to `process`;
  // trailing text blocks form `answer` once settled, or while streaming only when no tool is
  // running and the text looks like a final reply rather than brief mid-work progress commentary.
  let lastWorkIndex = -1
  for (let i = turn.blocks.length - 1; i >= 0; i--) {
    if (turn.blocks[i].kind !== 'text') {
      lastWorkIndex = i
      break
    }
  }

  let trailingText = ''
  if (turn.streaming && !hasActiveTool) {
    for (let i = lastWorkIndex + 1; i < turn.blocks.length; i++) {
      const block = turn.blocks[i]
      if (block.kind === 'text' && block.text) {
        trailingText = trailingText ? `${trailingText}\n\n${block.text}` : block.text
      }
    }
  }
  const promoteTrailingToAnswer = !turn.streaming || (!hasActiveTool && shouldPromoteStreamingText(trailingText))
  const processLimit = promoteTrailingToAnswer ? lastWorkIndex : turn.blocks.length - 1

  const process: ProcessItem[] = []
  const answer: AnswerBlock[] = []

  for (let i = 0; i < turn.blocks.length; i++) {
    const block = turn.blocks[i]
    if (i <= processLimit) {
      if (block.kind === 'thought') {
        const live = turn.streaming && i === turn.blocks.length - 1
        const durationMs =
          block.startedAt !== undefined && block.endedAt !== undefined
            ? Math.max(0, block.endedAt - block.startedAt)
            : 0
        const prev = process.at(-1)
        if (prev?.kind === 'thinking') {
          prev.text = `${prev.text}\n${block.text}`
          prev.durationMs += durationMs
          prev.live = live
        } else {
          process.push({ kind: 'thinking', text: block.text, durationMs, live })
        }
      } else if (block.kind === 'tool') {
        const step = adaptToolCall(block.toolCall, endedAt)
        const prev = process.at(-1)
        if (prev?.kind === 'tools') {
          prev.tools.push(step)
        } else {
          process.push({ kind: 'tools', tools: [step] })
        }
      } else {
        const trimmed = block.text.trimEnd()
        if (!trimmed) continue
        const prev = process.at(-1)
        if (prev?.kind === 'text') {
          prev.text = `${prev.text}\n${trimmed}`
        } else {
          process.push({ kind: 'text', text: trimmed })
        }
      }
    } else if (block.kind === 'text' && block.text) {
      const prev = answer.at(-1)
      if (prev?.type === 'text') {
        prev.text = `${prev.text}\n\n${block.text}`
      } else {
        answer.push({ type: 'text', text: block.text })
      }
    }
  }

  const lastBlock = turn.blocks.at(-1)
  const hasLiveThought = Boolean(turn.streaming && lastBlock?.kind === 'thought')
  const waitingForModel = Boolean(turn.streaming && answer.length === 0 && !hasActiveTool && !hasLiveThought)

  const workedMs =
    !turn.streaming && turn.startedAt !== undefined && turn.endedAt !== undefined
      ? Math.max(1000, turn.endedAt - turn.startedAt)
      : undefined

  const usage = turn.usage
    ? {
        input: turn.usage.input,
        output: turn.usage.output,
        cacheRead: turn.usage.cacheRead,
        cacheWrite: turn.usage.cacheWrite,
        total: turn.usage.total,
        calls: 0
      }
    : undefined

  const replyEntryId =
    turnIndex !== undefined && !turn.streaming && !turn.optimistic && (answer.length > 0 || Boolean(turn.error))
      ? externalAgentReplyEntryId(turnIndex)
      : undefined

  return {
    id: turn.id,
    renderKey: turn.id,
    ...(replyEntryId ? { replyEntryId, lastEntryId: replyEntryId } : {}),
    user: buildUserMessage(turn, startedAt),
    process,
    answer,
    ...(turn.error ? { errorMessage: turn.error } : {}),
    startedAt,
    endedAt,
    streaming: turn.streaming,
    waitingForModel,
    hasProcess: process.length > 0,
    ...(workedMs !== undefined ? { workedMs } : {}),
    ...(usage ? { usage } : {})
  }
}
