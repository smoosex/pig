/**
 * Read-only session history reader for Claude Code's local conversation JSONL logs
 * (`~/.claude/projects/<project-slug>/<sessionId>.jsonl`). Strictly reads conversation turns
 * and metadata — never touches `~/.claude/.credentials.json`, `~/.claude.json`, or any auth state.
 */
import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type {
  ExternalAgentPlanEntry,
  ExternalAgentPromptImage,
  ExternalAgentSessionSummary,
  ExternalAgentTokenTotals,
  ExternalAgentToolCall,
  ExternalAgentToolContent,
  ExternalAgentToolKind,
  ExternalAgentToolLocation,
  ExternalAgentTurn,
  ExternalAgentTurnBlock
} from '../../../../shared/external-agents'
import { asRecord, asString } from '../../transports/acp-daemon'
import { MAX_TOOL_DIFF_CHARS, MAX_TOOL_TEXT_CHARS } from '../../transports/acp-session'

const MAX_LISTED_SESSIONS = 50
const MAX_JSONL_BYTES = 64 * 1024 * 1024
const HEAD_SNIFF_BYTES = 32 * 1024
const TAIL_SNIFF_BYTES = 16 * 1024
const SESSION_FILE_RE = /^[0-9a-f]{8}-[0-9a-f-]{8,}\.jsonl$/i

function normalizePathKey(p: string): string {
  const cleaned = p.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned
}

/** Matches Claude Code's project directory slugging (replaces non-alphanumeric characters with `-`). */
export function claudeProjectSlug(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9-]/g, '-')
}

function defaultClaudeProjectsDir(): string {
  return join(homedir(), '.claude', 'projects')
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n… (truncated)`
}

export function mapClaudeToolKind(name: string): ExternalAgentToolKind {
  const lower = name.toLowerCase()
  if (lower === 'read' || lower === 'notebookread') return 'read'
  if (lower === 'edit' || lower === 'write' || lower === 'multiedit' || lower === 'notebookedit') return 'edit'
  if (lower === 'bash' || lower === 'shell' || lower === 'computer') return 'execute'
  if (lower === 'glob' || lower === 'grep' || lower === 'ls' || lower === 'find') return 'search'
  if (lower === 'webfetch' || lower === 'websearch') return 'fetch'
  if (lower === 'task' || lower === 'agent' || lower === 'todowrite') return 'think'
  return 'other'
}

export function mapClaudeToolUse(
  id: string,
  name: string,
  rawInput: unknown,
  status: ExternalAgentToolCall['status']
): ExternalAgentToolCall {
  const input = asRecord(rawInput)
  const filePath =
    asString(input?.file_path) ||
    asString(input?.path) ||
    asString(input?.notebook_path) ||
    asString(input?.target_file)
  const locations: ExternalAgentToolLocation[] | undefined = filePath ? [{ path: filePath }] : undefined
  const kind = mapClaudeToolKind(name)

  let title = name
  const lower = name.toLowerCase()
  if (lower === 'bash') {
    const desc = asString(input?.description)
    const cmd = asString(input?.command)
    title = desc || (cmd ? truncateText(cmd, 120) : name)
  } else if (filePath) {
    title = `${name} ${basename(filePath)}`
  } else if (lower === 'grep' || lower === 'glob') {
    const pattern = asString(input?.pattern)
    if (pattern) title = `${name} ${pattern}`
  } else if (lower === 'websearch') {
    const query = asString(input?.query)
    if (query) title = query
  } else if (lower === 'webfetch') {
    const url = asString(input?.url)
    if (url) title = url
  }

  const content: ExternalAgentToolContent[] = []
  if ((lower === 'edit' || lower === 'write') && filePath) {
    const oldStr = typeof input?.old_string === 'string' ? input.old_string : undefined
    const newStr =
      typeof input?.new_string === 'string'
        ? input.new_string
        : typeof input?.content === 'string'
          ? input.content
          : undefined
    if (newStr !== undefined) {
      content.push({
        type: 'diff',
        path: filePath,
        ...(oldStr !== undefined ? { oldText: truncateText(oldStr, MAX_TOOL_DIFF_CHARS) } : {}),
        newText: truncateText(newStr, MAX_TOOL_DIFF_CHARS)
      })
    }
  }

  let inputText: string | undefined
  if (lower === 'bash' && typeof input?.command === 'string') {
    inputText = truncateText(input.command, 2_000)
  } else if (input && Object.keys(input).length > 0 && content.length === 0) {
    try {
      inputText = truncateText(JSON.stringify(input, null, 2), 2_000)
    } catch {
      // Ignore non-serializable input.
    }
  }

  return {
    id,
    name,
    title,
    kind,
    status,
    ...(locations ? { locations } : {}),
    ...(inputText ? { inputText } : {}),
    content
  }
}

export function extractClaudePlanFromTool(name: string, rawInput: unknown): ExternalAgentPlanEntry[] | null {
  const lower = name.toLowerCase()
  if (lower !== 'todowrite' && !lower.endsWith('update_plan')) return null
  const input = asRecord(rawInput)
  const rawList = Array.isArray(input?.todos) ? input.todos : Array.isArray(input?.plan) ? input.plan : null
  if (!rawList) return null
  const entries: ExternalAgentPlanEntry[] = []
  for (const item of rawList) {
    const rec = asRecord(item)
    const content = asString(rec?.content) || asString(rec?.step)
    if (!content) continue
    const rawStatus = asString(rec?.status)
    const status: ExternalAgentPlanEntry['status'] =
      rawStatus === 'completed' ? 'completed' : rawStatus === 'in_progress' || rawStatus === 'inProgress' ? 'in_progress' : 'pending'
    const rawPriority = asString(rec?.priority)
    const priority =
      rawPriority === 'high' || rawPriority === 'medium' || rawPriority === 'low' ? rawPriority : undefined
    entries.push({ content, status, ...(priority ? { priority } : {}) })
  }
  return entries
}

export function extractClaudeToolResultText(rawContent: unknown): string {
  if (typeof rawContent === 'string') return rawContent
  if (Array.isArray(rawContent)) {
    const parts: string[] = []
    for (const block of rawContent) {
      if (typeof block === 'string') {
        parts.push(block)
      } else {
        const rec = asRecord(block)
        if (rec?.type === 'text' && typeof rec.text === 'string') parts.push(rec.text)
      }
    }
    return parts.join('\n')
  }
  return ''
}

export function mapClaudeUsageTotals(rawUsage: unknown): ExternalAgentTokenTotals | undefined {
  const u = asRecord(rawUsage)
  if (!u) return undefined
  const input = typeof u.input_tokens === 'number' ? u.input_tokens : 0
  const cacheRead = typeof u.cache_read_input_tokens === 'number' ? u.cache_read_input_tokens : 0
  const cacheWrite = typeof u.cache_creation_input_tokens === 'number' ? u.cache_creation_input_tokens : 0
  const output = typeof u.output_tokens === 'number' ? u.output_tokens : 0
  const total = input + cacheRead + cacheWrite + output
  if (total <= 0) return undefined
  return { input, cacheRead, cacheWrite, output, total }
}

function cleanUserPromptText(text: string): string {
  return text
    .replace(/<local-command-caveat>[\s\S]*?<\/local-command-caveat>\s*/g, '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>\s*/g, '')
    .trim()
}

function extractUserMessageParts(rawContent: unknown): {
  isToolResultOnly: boolean
  toolResults: Array<{ toolUseId: string; text: string; isError: boolean }>
  text: string
  images: ExternalAgentPromptImage[]
} {
  if (typeof rawContent === 'string') {
    return { isToolResultOnly: false, toolResults: [], text: cleanUserPromptText(rawContent), images: [] }
  }
  if (!Array.isArray(rawContent)) {
    return { isToolResultOnly: false, toolResults: [], text: '', images: [] }
  }
  const toolResults: Array<{ toolUseId: string; text: string; isError: boolean }> = []
  const texts: string[] = []
  const images: ExternalAgentPromptImage[] = []
  for (const block of rawContent) {
    const rec = asRecord(block)
    if (!rec) continue
    const type = asString(rec.type)
    if (type === 'tool_result') {
      const toolUseId = asString(rec.tool_use_id)
      if (toolUseId) {
        toolResults.push({
          toolUseId,
          text: extractClaudeToolResultText(rec.content),
          isError: rec.is_error === true
        })
      }
    } else if (type === 'text') {
      const text = cleanUserPromptText(asString(rec.text))
      if (text) texts.push(text)
    } else if (type === 'image') {
      const source = asRecord(rec.source)
      if (source?.type === 'base64') {
        const mimeType = asString(source.media_type)
        const data = asString(source.data)
        if (mimeType && data) images.push({ mimeType, data })
      }
    }
  }
  const isToolResultOnly = toolResults.length > 0 && texts.length === 0 && images.length === 0
  return { isToolResultOnly, toolResults, text: texts.join('\n'), images }
}

export function parseClaudeSessionJsonl(raw: string): {
  turns: ExternalAgentTurn[]
  title: string
  cwd: string
  model?: string
  effort?: string
} {
  const turns: ExternalAgentTurn[] = []
  const toolById = new Map<string, ExternalAgentToolCall>()
  let currentTurn: ExternalAgentTurn | null = null
  let customTitle = ''
  let firstUserTitle = ''
  let detectedCwd = ''
  let lastModel: string | undefined
  let lastEffort: string | undefined

  const lines = raw.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let entry: Record<string, unknown> | null
    try {
      entry = asRecord(JSON.parse(trimmed))
    } catch {
      continue
    }
    if (!entry) continue

    const type = asString(entry.type)
    if (type === 'custom-title') {
      const t = asString(entry.customTitle).trim()
      if (t) customTitle = t
      continue
    }
    if (entry.isSidechain === true || entry.isMeta === true) continue
    if (!detectedCwd) {
      const c = asString(entry.cwd)
      if (c) detectedCwd = c
    }

    if (type === 'user') {
      const msg = asRecord(entry.message)
      if (!msg) continue
      const parsed = extractUserMessageParts(msg.content)
      if (parsed.toolResults.length > 0) {
        for (const res of parsed.toolResults) {
          const tool = toolById.get(res.toolUseId)
          if (!tool) continue
          tool.status = res.isError ? 'failed' : 'completed'
          if (res.text && !tool.content.some((c) => c.type === 'diff')) {
            tool.content = [...tool.content, { type: 'text', text: truncateText(res.text, MAX_TOOL_TEXT_CHARS) }]
          }
        }
      }
      if (parsed.isToolResultOnly) continue
      if (!parsed.text && parsed.images.length === 0) continue

      if (!firstUserTitle && parsed.text) {
        firstUserTitle = parsed.text.split(/\r?\n/)[0]!.trim().slice(0, 120)
      }
      if (currentTurn) currentTurn.streaming = false
      const uuid = asString(entry.uuid) || `turn-${turns.length + 1}`
      currentTurn = {
        id: uuid,
        userText: parsed.text,
        ...(parsed.images.length > 0 ? { userImages: parsed.images } : {}),
        blocks: [],
        streaming: false
      }
      turns.push(currentTurn)
      continue
    }

    if (type === 'assistant') {
      const msg = asRecord(entry.message)
      if (!msg) continue
      const model = asString(msg.model)
      if (model) lastModel = model
      const effort = asString(entry.effort) || asString(entry.perTurnEffort)
      if (effort) lastEffort = effort

      if (!currentTurn) {
        currentTurn = {
          id: asString(entry.uuid) || `turn-${turns.length + 1}`,
          userText: '',
          blocks: [],
          streaming: false
        }
        turns.push(currentTurn)
      }

      const messageId = asString(entry.uuid) || asString(msg.id) || undefined
      const blocks = Array.isArray(msg.content) ? msg.content : []
      for (const rawBlock of blocks) {
        const block = asRecord(rawBlock)
        if (!block) continue
        const bType = asString(block.type)
        if (bType === 'thinking') {
          const text = asString(block.thinking)
          if (text) appendTurnBlock(currentTurn.blocks, { kind: 'thought', text, ...(messageId ? { messageId } : {}) })
        } else if (bType === 'text') {
          const text = asString(block.text)
          if (text) appendTurnBlock(currentTurn.blocks, { kind: 'text', text, ...(messageId ? { messageId } : {}) })
        } else if (bType === 'tool_use') {
          const id = asString(block.id)
          const name = asString(block.name)
          if (!id || !name) continue
          const plan = extractClaudePlanFromTool(name, block.input)
          if (plan) currentTurn.plan = plan
          const toolCall = mapClaudeToolUse(id, name, block.input, 'completed')
          toolById.set(id, toolCall)
          currentTurn.blocks.push({ kind: 'tool', toolCall })
        }
      }

      const usage = mapClaudeUsageTotals(msg.usage)
      if (usage) currentTurn.usage = usage
    }
  }

  return {
    turns,
    title: customTitle || firstUserTitle,
    cwd: detectedCwd,
    ...(lastModel ? { model: lastModel } : {}),
    ...(lastEffort ? { effort: lastEffort } : {})
  }
}

function appendTurnBlock(blocks: ExternalAgentTurnBlock[], next: ExternalAgentTurnBlock): void {
  const prev = blocks[blocks.length - 1]
  if (prev && ((prev.kind === 'text' && next.kind === 'text') || (prev.kind === 'thought' && next.kind === 'thought'))) {
    prev.text += next.text
    if (next.messageId) prev.messageId = next.messageId
    return
  }
  blocks.push(next)
}

async function sniffSessionHeader(filePath: string): Promise<{ cwd: string; title: string } | null> {
  try {
    const handle = await open(filePath, 'r')
    try {
      const info = await handle.stat()
      const headLen = Math.min(info.size, HEAD_SNIFF_BYTES)
      const headBuf = Buffer.allocUnsafe(headLen)
      const { bytesRead } = await handle.read(headBuf, 0, headLen, 0)
      const chunks = [headBuf.toString('utf8', 0, bytesRead)]

      // `custom-title` and `last-prompt` records are appended near EOF and stay tiny even when line 1 holds a base64 image.
      if (info.size > HEAD_SNIFF_BYTES) {
        const tailLen = Math.min(info.size - HEAD_SNIFF_BYTES, TAIL_SNIFF_BYTES)
        const tailBuf = Buffer.allocUnsafe(tailLen)
        const tailRead = await handle.read(tailBuf, 0, tailLen, info.size - tailLen)
        chunks.push(tailBuf.toString('utf8', 0, tailRead.bytesRead))
      }

      let cwd = ''
      let customTitle = ''
      let firstPrompt = ''
      let lastPrompt = ''
      for (const chunk of chunks) {
        for (const line of chunk.split(/\r?\n/)) {
          const trimmed = line.trim()
          if (!trimmed || !trimmed.startsWith('{') || !trimmed.endsWith('}')) continue
          let rec: Record<string, unknown> | null
          try {
            rec = asRecord(JSON.parse(trimmed))
          } catch {
            continue
          }
          if (!rec) continue
          const type = asString(rec.type)
          if (!cwd) {
            const c = asString(rec.cwd)
            if (c) cwd = c
          }
          if (type === 'custom-title') {
            const t = asString(rec.customTitle).trim()
            if (t) customTitle = t
          } else if (type === 'last-prompt') {
            const lp = cleanUserPromptText(asString(rec.lastPrompt))
            if (lp) lastPrompt = lp.split(/\r?\n/)[0]!.trim().slice(0, 120)
          } else if (!firstPrompt && type === 'user' && rec.isSidechain !== true && rec.isMeta !== true) {
            const msg = asRecord(rec.message)
            if (msg) {
              const parsed = extractUserMessageParts(msg.content)
              if (!parsed.isToolResultOnly && parsed.text) {
                firstPrompt = parsed.text.split(/\r?\n/)[0]!.trim().slice(0, 120)
              }
            }
          }
        }
      }
      return { cwd, title: customTitle || firstPrompt || lastPrompt }
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

async function candidateProjectDirs(projectsDir: string, cwd?: string): Promise<string[]> {
  if (!cwd) {
    try {
      const entries = await readdir(projectsDir, { withFileTypes: true })
      return entries.filter((e) => e.isDirectory()).map((e) => join(projectsDir, e.name))
    } catch {
      return []
    }
  }

  const dirs: string[] = []
  const seen = new Set<string>()
  const addSlug = (p: string) => {
    const candidate = join(projectsDir, claudeProjectSlug(p))
    if (!seen.has(candidate)) {
      seen.add(candidate)
      dirs.push(candidate)
    }
  }
  addSlug(cwd)
  try {
    const resolved = await realpath(cwd)
    if (resolved !== cwd) addSlug(resolved)
  } catch {
    // Ignore non-existent cwd.
  }

  const existing: string[] = []
  for (const dir of dirs) {
    try {
      if ((await stat(dir)).isDirectory()) existing.push(dir)
    } catch {
      // Not found.
    }
  }
  if (existing.length > 0) return existing

  // Fallback scan when cwd slugging differs (e.g. symlinked parent or non-ASCII characters).
  try {
    const entries = await readdir(projectsDir, { withFileTypes: true })
    return entries.filter((e) => e.isDirectory()).map((e) => join(projectsDir, e.name))
  } catch {
    return []
  }
}

export function hasClaudeSessionFileSync(
  sessionId: string,
  cwd?: string,
  projectsDir = defaultClaudeProjectsDir()
): boolean {
  if (!sessionId || /[/\\]/.test(sessionId) || sessionId.includes('..')) return false
  const fileName = `${sessionId}.jsonl`
  if (cwd) {
    if (existsSync(join(projectsDir, claudeProjectSlug(cwd), fileName))) return true
    try {
      const resolved = realpathSync(cwd)
      if (resolved !== cwd && existsSync(join(projectsDir, claudeProjectSlug(resolved), fileName))) return true
    } catch {
      // Ignore.
    }
  }
  try {
    for (const entry of readdirSync(projectsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(projectsDir, entry.name, fileName))) return true
    }
  } catch {
    // Directory missing.
  }
  return false
}

export async function findClaudeSessionFile(
  sessionId: string,
  cwd?: string,
  projectsDir = defaultClaudeProjectsDir()
): Promise<string | null> {
  if (!sessionId || /[/\\]/.test(sessionId) || sessionId.includes('..')) return null
  const fileName = `${sessionId}.jsonl`
  const dirs = await candidateProjectDirs(projectsDir, cwd)
  for (const dir of dirs) {
    const candidate = join(dir, fileName)
    try {
      const st = await stat(candidate)
      if (st.isFile()) return candidate
    } catch {
      // Continue.
    }
  }
  // If cwd-restricted slug didn't contain it, scan all project directories once.
  if (cwd) {
    const allDirs = await candidateProjectDirs(projectsDir)
    for (const dir of allDirs) {
      const candidate = join(dir, fileName)
      try {
        const st = await stat(candidate)
        if (st.isFile()) return candidate
      } catch {
        // Continue.
      }
    }
  }
  return null
}

export async function listClaudeSessions(
  cwd?: string,
  projectsDir = defaultClaudeProjectsDir()
): Promise<ExternalAgentSessionSummary[]> {
  const dirs = await candidateProjectDirs(projectsDir, cwd)
  if (dirs.length === 0) return []

  const targetKeys = new Set<string>()
  if (cwd) {
    targetKeys.add(normalizePathKey(cwd))
    try {
      targetKeys.add(normalizePathKey(await realpath(cwd)))
    } catch {
      // Ignore.
    }
  }

  const candidates: Array<{ filePath: string; sessionId: string; mtimeMs: number }> = []
  for (const dir of dirs) {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isFile() || !SESSION_FILE_RE.test(entry.name)) continue
      const filePath = join(dir, entry.name)
      try {
        const st = await stat(filePath)
        if (st.size === 0) continue
        candidates.push({
          filePath,
          sessionId: entry.name.slice(0, -'.jsonl'.length),
          mtimeMs: st.mtimeMs
        })
      } catch {
        // Ignore vanished files.
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const results: ExternalAgentSessionSummary[] = []
  for (const item of candidates) {
    if (results.length >= MAX_LISTED_SESSIONS) break
    const meta = await sniffSessionHeader(item.filePath)
    if (!meta) continue
    if (targetKeys.size > 0 && meta.cwd && !targetKeys.has(normalizePathKey(meta.cwd))) continue
    results.push({
      provider: 'claude',
      sessionId: item.sessionId,
      cwd: meta.cwd || cwd || '',
      title: meta.title || item.sessionId.slice(0, 8),
      updatedAt: new Date(item.mtimeMs).toISOString()
    })
  }
  return results
}

export async function getClaudeSessionRemoteUpdatedAt(
  sessionId: string,
  cwd?: string,
  projectsDir = defaultClaudeProjectsDir()
): Promise<string | undefined> {
  const filePath = await findClaudeSessionFile(sessionId, cwd, projectsDir)
  if (!filePath) return undefined
  try {
    const st = await stat(filePath)
    return new Date(st.mtimeMs).toISOString()
  } catch {
    return undefined
  }
}

export async function readClaudeSessionHistory(
  sessionId: string,
  cwd?: string,
  projectsDir = defaultClaudeProjectsDir()
): Promise<{
  turns: ExternalAgentTurn[]
  title: string
  remoteUpdatedAt?: string
  model?: string
  effort?: string
} | null> {
  const filePath = await findClaudeSessionFile(sessionId, cwd, projectsDir)
  if (!filePath) return null
  try {
    const st = await stat(filePath)
    if (!st.isFile() || st.size > MAX_JSONL_BYTES) return null
    const raw = await readFile(filePath, 'utf8')
    const parsed = parseClaudeSessionJsonl(raw)
    return {
      turns: parsed.turns,
      title: parsed.title,
      remoteUpdatedAt: new Date(st.mtimeMs).toISOString(),
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(parsed.effort ? { effort: parsed.effort } : {})
    }
  } catch {
    return null
  }
}
