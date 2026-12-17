/**
 * Pure projection helpers for Bot timeline items, hidden reminder stripping, and peek bubble previews.
 */
import { stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import type { BotActivityPhase, BotAttachmentItem, BotPeekMessage, BotTimelineItem } from '../../shared/bot'
import { WIDGET_NAMESPACE, WIDGET_TOOL_NAME } from '../../shared/widgets'

const HIDDEN_BLOCK_RE = /<(?:system_reminder|host_notice)>[\s\S]*?<\/(?:system_reminder|host_notice)>/gi
const TRAILING_PARTIAL_HIDDEN_TAG_RE =
  /<(?:\/?(?:s(?:y(?:s(?:t(?:e(?:m(?:_(?:r(?:e(?:m(?:i(?:n(?:d(?:e(?:r)?)?)?)?)?)?)?)?)?)?)?)?)?)?|h(?:o(?:s(?:t(?:_(?:n(?:o(?:t(?:i(?:c(?:e)?)?)?)?)?)?)?)?)?)?))(?:\s[^>]*)?$|<system_reminder>[\s\S]*$|<host_notice>[\s\S]*$/i

/** Ensure hidden host reminders never leak into visible timeline text. */
export function stripHiddenBotTags(text: string): string {
  return text.replace(HIDDEN_BLOCK_RE, '').trim()
}

/**
 * Strips closed and partially-streamed hidden reminder blocks during live `send_message` streaming,
 * preserving trailing whitespace/newlines so incremental Markdown rendering does not jitter.
 */
export function stripStreamingBotTags(text: string): string {
  return text
    .replace(HIDDEN_BLOCK_RE, '')
    .replace(TRAILING_PARTIAL_HIDDEN_TAG_RE, '')
    .trimStart()
}

export interface BotToolHintAttributes {
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

const BOT_DELEGATE_TOOLS = new Set<string>([
  'bot_start_task',
  'bot_followup_task',
  'bot_stop_task',
  'bot_cleanup_worktree',
  'bot_open_project',
  'bot_request_move_project'
])

const BOT_READ_TOOLS = new Set<string>([
  'read',
  'tool_search',
  'bot_list_projects',
  'bot_list_tasks',
  'bot_get_task',
  'bot_inspect_task',
  'kanban_get',
  'kanban_list',
  'settings_list',
  'settings_get'
])

/**
 * Maps a Bot main-session tool call to a user-facing activity category based on its namespace,
 * tool annotations (`openWorldHint`, `readOnlyHint`, `destructiveHint`), and semantic group.
 */
export function classifyBotToolPhase(
  toolName: string,
  annotations?: BotToolHintAttributes,
  namespace?: string
): Exclude<BotActivityPhase, 'waiting' | 'thinking'> {
  if (toolName === WIDGET_TOOL_NAME || namespace === WIDGET_NAMESPACE) {
    return 'tool_ui'
  }
  if (
    namespace === 'memory' ||
    namespace === 'persona' ||
    toolName.startsWith('memory_') ||
    toolName === 'recall_observation' ||
    toolName.startsWith('persona_')
  ) {
    return 'tool_memory'
  }
  if (BOT_DELEGATE_TOOLS.has(toolName)) {
    return 'tool_delegate'
  }
  if (annotations?.openWorldHint === true || toolName.startsWith('web_')) {
    return 'tool_web'
  }
  if (annotations?.readOnlyHint === true || BOT_READ_TOOLS.has(toolName)) {
    return 'tool_read'
  }
  return 'tool_write'
}

export async function resolveBotAttachments(paths: readonly string[]): Promise<BotAttachmentItem[]> {
  const results: BotAttachmentItem[] = []
  for (const raw of paths.slice(0, 10)) {
    const trimmed = raw.trim()
    if (!trimmed || !isAbsolute(trimmed)) {
      throw new Error(`Attachment path must be an absolute local path: ${raw}`)
    }
    try {
      const info = await stat(trimmed)
      if (!info.isFile()) throw new Error(`Attachment path is not a file: ${trimmed}`)
      results.push({ path: trimmed, name: basename(trimmed), exists: true, size: info.size })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`Attachment file does not exist: ${trimmed}`)
      }
      throw error
    }
  }
  return results
}

const ERROR_SECRET_RE = /\b(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:sk|sk-ant|sk-proj|gsk|xai|ghp|gho|github_pat)_[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g

/**
 * Inspects messages newly appended by a non-steer `session.prompt()` call and returns a sanitized
 * error string if the trailing assistant outcome failed with `stopReason === 'error'`.
 * Pi SDK records provider/OAuth failures onto the assistant message rather than rejecting the prompt
 * promise, so checking here prevents BotDispatcher from misclassifying failures as silent turns.
 */
export function extractTrailingAssistantError(
  messages: readonly unknown[],
  prevLastMessage: unknown
): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const entry = messages[i]
    if (entry === prevLastMessage) break
    if (!entry || typeof entry !== 'object') continue
    const msg = entry as { role?: unknown; stopReason?: unknown; errorMessage?: unknown }
    if (msg.role !== 'assistant') continue
    if (msg.stopReason !== 'error') return null
    const raw = typeof msg.errorMessage === 'string' ? msg.errorMessage.trim() : ''
    if (!raw) return 'The model request failed'
    return raw.replace(ERROR_SECRET_RE, '[redacted]')
  }
  return null
}

export function projectTimelineItemToPeek(
  item: Extract<BotTimelineItem, { kind: 'assistant' | 'system_fallback' }>,
  meta?: { statusBadge?: string; projectName?: string; taskId?: string }
): BotPeekMessage {
  const rawText = item.kind === 'assistant' ? item.content : item.text
  const cleaned = stripHiddenBotTags(rawText).replace(/\s+/g, ' ').trim()
  return {
    id: item.id,
    kind: item.kind === 'assistant' && item.messageType === 'delivery' ? 'delivery' : 'message',
    text: cleaned.slice(0, 240),
    ...(meta?.statusBadge ? { statusBadge: meta.statusBadge } : {}),
    ...(meta?.projectName ? { projectName: meta.projectName } : {}),
    ...(meta?.taskId ? { taskId: meta.taskId } : {}),
    createdAt: item.createdAt
  }
}
