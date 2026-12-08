import { constants } from 'node:fs'
import { access, open, readdir, rm, rmdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import type { ProjectGroup, SessionMeta, SessionNameUpdate } from '../../shared/api'
import { stripImageHintsFromContent } from '../../shared/image-hints'
import {
  isPastedTextMetadata,
  resolvePastedTextMetadata,
  PASTED_TEXT_CUSTOM_TYPE,
  type PastedTextMetadata
} from '../../shared/pasted-text'
import { t } from '../i18n'
import * as openedProjects from '../opened-projects'
import { normalizeSessionPrompt } from './prompt-input'
import { readSessionHeader, UnsupportedSessionFile } from './session-jsonl'
import { contentText, hasImage, previewText } from './session-preview'

export type { ProjectGroup, SessionMeta } from '../../shared/api'

const PREFIX_BYTES = 64 * 1024
/** Walking past the prefix for the first prompt reads forward in chunks this large. */
const PROMPT_READ_BYTES = 256 * 1024
/** Names are appended, so finding the newest one means walking the file back in reads this large. */
const NAME_READ_BYTES = 4 * 1024 * 1024
const NAME_FLUSH_MS = 50
const SCAN_CONCURRENCY = 32

function sessionsRoot(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent')
  return resolve(agentDir, 'sessions')
}

export function sessionDirForCwd(cwd: string): string {
  const resolved = resolve(cwd)
  const safePath = `--${resolved.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`
  return join(sessionsRoot(), safePath)
}

export function isSessionFile(path: string): boolean {
  const root = resolve(sessionsRoot()) + sep
  const resolved = resolve(path)
  return resolved.startsWith(root) && resolved.endsWith('.jsonl')
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      out[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return out
}

async function readPrefix(filePath: string): Promise<string[]> {
  const handle = await open(filePath, 'r')
  try {
    const buf = Buffer.allocUnsafe(PREFIX_BYTES)
    const { bytesRead } = await handle.read(buf, 0, PREFIX_BYTES, 0)
    const text = buf.subarray(0, bytesRead).toString('utf8')
    return text.split('\n')
  } finally {
    await handle.close()
  }
}

function readJsonString(source: string, quoteIndex: number): string {
  let i = quoteIndex + 1
  let out = ''
  while (i < source.length) {
    const ch = source[i]
    if (ch === '"') return out
    if (ch !== '\\') {
      out += ch
      i++
      continue
    }
    if (i + 1 >= source.length) return out
    const next = source[i + 1]
    if (next === 'u' && i + 6 <= source.length) {
      out += String.fromCharCode(Number.parseInt(source.slice(i + 2, i + 6), 16))
      i += 6
      continue
    }
    const escaped =
      next === 'n' ? '\n' : next === 'r' ? '\r' : next === 't' ? '\t' : next === 'b' ? '\b' : next === 'f' ? '\f' : next
    out += escaped
    i += 2
  }
  return out
}

function truncatedText(line: string): string {
  let from = 0
  while (from < line.length) {
    const key = line.indexOf('"text"', from)
    if (key === -1) return ''
    let i = key + 6
    while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++
    if (line[i] !== ':') {
      from = key + 1
      continue
    }
    i++
    while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++
    if (line[i] !== '"') {
      from = key + 1
      continue
    }
    const value = readJsonString(line, i)
    if (value.trim()) return value
    from = key + 1
  }
  return ''
}

type ScanEntry = {
  type?: string
  id?: string
  timestamp?: string
  cwd?: string
  /** The header's lineage: the session file this one was forked, cloned, or branched from. */
  parentSession?: string
  name?: string
  customType?: string
  data?: unknown
  message?: { role?: string; content?: unknown }
}

function parseEntry(line: string, truncated = false): ScanEntry | null {
  try {
    return JSON.parse(line) as ScanEntry
  } catch (error) {
    // Only the prefix's byte limit may cut valid JSON short. Complete JSONL records remain strict.
    if (!truncated) throw error
    const type = line.match(/"type"\s*:\s*"([^"]+)"/)?.[1]
    if (type === 'session_info') {
      const quote = line.search(/"name"\s*:\s*"/)
      if (quote === -1) return { type }
      const start = line.indexOf('"', line.indexOf(':', quote))
      return { type, name: start === -1 ? undefined : readJsonString(line, start).trim() || undefined }
    }
    if (type !== 'message') return type ? { type } : null
    const role = line.match(/"role"\s*:\s*"([^"]+)"/)?.[1]
    const text = truncatedText(line)
    const content: Array<{ type: string; text?: string }> = []
    if (text) content.push({ type: 'text', text })
    if (/"type"\s*:\s*"image"/.test(line)) content.push({ type: 'image' })
    return { type, message: { role, content } }
  }
}

/**
 * The first user prompt when the prefix holds none: the system prompt a session records ahead of it can
 * outgrow the prefix by itself. Reads walk forward from the start and stop at the first user message.
 */
async function findFirstPrompt(filePath: string): Promise<{ text: string; image: boolean } | null> {
  const handle = await open(filePath, 'r')
  try {
    let position = 0
    let carryParts: Buffer[] = []
    for (;;) {
      const buf = Buffer.allocUnsafe(PROMPT_READ_BYTES)
      const { bytesRead } = await handle.read(buf, 0, PROMPT_READ_BYTES, position)
      if (bytesRead === 0) return null
      position += bytesRead
      const slice = buf.subarray(0, bytesRead)
      const lastNewline = slice.lastIndexOf(0x0a)
      if (lastNewline === -1) {
        // Complete lines only: accumulate parts without O(L^2) intermediate Buffer.concat copies.
        carryParts.push(Buffer.from(slice))
        continue
      }
      const complete = carryParts.length > 0
        ? Buffer.concat([...carryParts, slice.subarray(0, lastNewline)])
        : slice.subarray(0, lastNewline)
      const trailing = slice.subarray(lastNewline + 1)
      carryParts = trailing.length > 0 ? [Buffer.from(trailing)] : []
      for (const line of complete.toString('utf8').split('\n')) {
        if (!line.trim()) continue
        const entry = parseEntry(line)
        if (entry?.type === 'message' && entry.message?.role === 'user') return previewText(entry.message.content)
      }
    }
  } finally {
    await handle.close()
  }
}

type NameScan = { sessionId: string; path: string; size: number; dropped?: boolean }

/**
 * What the prefix scan cannot answer: a name is appended to the end of a session file, which for a long
 * session is megabytes past the prefix a listing reads. Those files are scanned in the background, once
 * per run, and the windows showing the row learn the answer through `onSessionNamesResolved`. A file
 * that had no name is remembered as such: appending can only add one, so nothing but a rename has to
 * forget the entry again.
 */
interface CachedMetaEntry {
  mtimeMs: number
  ctimeMs: number
  mode: number
  size: number
  base: Omit<SessionMeta, 'name'>
  prefixName: string | undefined
}

const SESSION_INFO_NEEDLE = Buffer.from('"session_info"')
const MAX_META_CACHE = 4096
const metaCache = new Map<string, CachedMetaEntry>()
const sessionNames = new Map<string, string | undefined>()
const nameScans: NameScan[] = []
const nameListeners = new Set<(updates: SessionNameUpdate[]) => void>()
let scanningNames = false
let currentScan: NameScan | null = null
let pendingNames: SessionNameUpdate[] = []
let nameFlush: ReturnType<typeof setTimeout> | null = null

export function onSessionNamesResolved(listener: (updates: SessionNameUpdate[]) => void): () => void {
  nameListeners.add(listener)
  return () => {
    nameListeners.delete(listener)
  }
}

/** A rename just appended a name, so a scan still running would report the name it replaced. */
export function forgetSessionName(path: string): void {
  metaCache.delete(path)
  sessionNames.delete(path)
  const queued = nameScans.findIndex((scan) => scan.path === path)
  if (queued >= 0) nameScans.splice(queued, 1)
  if (currentScan?.path === path) currentScan.dropped = true
}

function flushNames(): void {
  nameFlush = null
  const updates = pendingNames
  pendingNames = []
  for (const listener of nameListeners) listener(updates)
}

async function drainNameScans(): Promise<void> {
  if (scanningNames) return
  scanningNames = true
  try {
    for (let scan = nameScans.shift(); scan; scan = nameScans.shift()) {
      currentScan = scan
      const name = await findSessionName(scan.path, scan.size).catch(() => undefined)
      currentScan = null
      if (scan.dropped) continue
      if (sessionNames.size >= MAX_META_CACHE && !sessionNames.has(scan.path)) {
        sessionNames.delete(sessionNames.keys().next().value!)
      }
      sessionNames.set(scan.path, name)
      if (name) {
        pendingNames.push({ sessionId: scan.sessionId, path: scan.path, name })
        if (nameFlush === null) nameFlush = setTimeout(flushNames, NAME_FLUSH_MS)
      }
      // The listing that queued this is answered already: the rest of the queue waits for a free tick.
      await new Promise((resolve) => setImmediate(resolve))
    }
  } finally {
    scanningNames = false
  }
}

function sessionNameOf(sessionId: string, path: string, size: number): string | undefined {
  if (sessionNames.has(path)) return sessionNames.get(path)
  if (!nameScans.some((scan) => scan.path === path)) {
    nameScans.push({ sessionId, path, size })
    void drainNameScans()
  }
  return undefined
}

/**
 * The name the SDK would report for a session file: the newest `session_info` entry, an empty one
 * counting as cleared. Reads walk back from the end a chunk at a time and stop at the first entry they
 * meet, so a name costs what the bytes behind it cost. Lines a reader skips are walked over, and a line
 * cut in half by a chunk boundary waits for the bytes in front of it.
 */
async function findSessionName(filePath: string, size: number): Promise<string | undefined> {
  const handle = await open(filePath, 'r')
  try {
    let cursor = size
    let carry: Buffer = Buffer.alloc(0)
    while (cursor > 0) {
      const start = Math.max(0, cursor - NAME_READ_BYTES)
      const chunkLen = cursor - start
      const buf = Buffer.allocUnsafe(chunkLen + carry.length)
      const { bytesRead } = await handle.read(buf, 0, chunkLen, start)
      if (carry.length > 0) carry.copy(buf, bytesRead)
      const slice = buf.subarray(0, bytesRead + carry.length)
      let body: Buffer
      if (start > 0) {
        const firstNewline = slice.indexOf(0x0a)
        if (firstNewline < 0) {
          carry = Buffer.from(slice)
          cursor = start
          continue
        }
        carry = Buffer.from(slice.subarray(0, firstNewline))
        body = slice.subarray(firstNewline + 1)
      } else {
        carry = Buffer.alloc(0)
        body = slice
      }
      if (body.indexOf(SESSION_INFO_NEEDLE) >= 0) {
        const lines = body.toString('utf8').split('\n')
        for (let index = lines.length - 1; index >= 0; index -= 1) {
          const line = lines[index]!
          if (!line.includes('"session_info"')) continue
          const entry = parseEntry(line)
          if (entry?.type === 'session_info') return entry.name?.trim() || undefined
        }
      }
      cursor = start
    }
    return undefined
  } finally {
    await handle.close()
  }
}

async function scanFile(filePath: string, deep: boolean): Promise<SessionMeta | null> {
  try {
    const st = await stat(filePath)
    const cached = metaCache.get(filePath)
    if (
      cached &&
      cached.mtimeMs === st.mtimeMs &&
      cached.ctimeMs === st.ctimeMs &&
      cached.mode === st.mode &&
      cached.size === st.size
    ) {
      await access(filePath, constants.R_OK)
      const resolved =
        !cached.prefixName && deep && st.size > PREFIX_BYTES
          ? sessionNameOf(cached.base.id, filePath, st.size)
          : cached.prefixName
      return { ...cached.base, name: resolved }
    }

    const lines = await readPrefix(filePath)
    let id = ''
    let cwd = ''
    let parentSession = ''
    let created = st.birthtime.toISOString()
    let name: string | undefined
    let firstMessage = ''
    let firstMessageIsImage = false

    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue
      const entry = parseEntry(line, index === lines.length - 1 && st.size > PREFIX_BYTES)
      if (!entry) continue
      if (!id && entry.type === 'session' && typeof entry.id === 'string') {
        id = entry.id
        cwd = typeof entry.cwd === 'string' ? entry.cwd : ''
        parentSession = typeof entry.parentSession === 'string' ? entry.parentSession : ''
        if (typeof entry.timestamp === 'string') {
          const time = new Date(entry.timestamp)
          if (!Number.isNaN(time.getTime())) created = time.toISOString()
        }
        continue
      }
      if (entry.type === 'session_info') {
        name = entry.name?.trim() || undefined
        continue
      }
      if (entry.type !== 'message') continue
      if (entry.message?.role !== 'user') continue
      if (!firstMessage) {
        const preview = previewText(entry.message.content)
        firstMessage = preview.text
        firstMessageIsImage = preview.image
      }
    }

    if (!id) return null
    if (!firstMessage && !firstMessageIsImage && st.size > PREFIX_BYTES) {
      const prompt = await findFirstPrompt(filePath)
      if (prompt) {
        firstMessage = prompt.text
        firstMessageIsImage = prompt.image
      }
    }
    const base: Omit<SessionMeta, 'name'> = {
      path: filePath,
      id,
      cwd,
      ...(parentSession ? { parentSession: resolve(parentSession) } : {}),
      created,
      modified: st.mtime.toISOString(),
      size: st.size,
      firstMessage,
      firstMessageIsImage: firstMessageIsImage || undefined
    }
    if (metaCache.size >= MAX_META_CACHE && !metaCache.has(filePath)) {
      metaCache.delete(metaCache.keys().next().value!)
    }
    metaCache.set(filePath, {
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      mode: st.mode,
      size: st.size,
      base,
      prefixName: name
    })
    // Past the prefix the name can still be there, appended long after the first message was written.
    const resolved = !name && deep && st.size > PREFIX_BYTES ? sessionNameOf(id, filePath, st.size) : name
    return { ...base, name: resolved }
  } catch (error) {
    // A file removed during the scan is absent, not unreadable. Other IO failures invalidate the scan.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      metaCache.delete(filePath)
      return null
    }
    throw error
  }
}

export async function listJsonlFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl')).map((entry) => join(dir, entry.name))
  } catch (error) {
    // A chat never sent to has no session directory yet.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function scanFiles(files: string[], options: { deep?: boolean } = {}): Promise<SessionMeta[]> {
  if (files.length === 0) return []
  const deep = options.deep ?? true
  const metas = await mapPool(files, SCAN_CONCURRENCY, (file) => scanFile(file, deep))
  return metas.filter((meta): meta is SessionMeta => meta !== null)
}

function projectGroup(cwd: string, sessions: SessionMeta[], customName?: string): ProjectGroup {
  const resolved = cwd === '(unknown)' ? cwd : resolve(cwd)
  return {
    cwd: resolved,
    name: resolved === '(unknown)' ? t('sessions.unknownProject') : customName ?? (basename(resolved) || resolved),
    ...(customName ? { customName } : {}),
    sessions: [...sessions].sort((a, b) => b.modified.localeCompare(a.modified))
  }
}

export async function collectAllFiles(signal?: AbortSignal): Promise<string[]> {
  signal?.throwIfAborted()
  const root = sessionsRoot()
  try {
    const dirs = await readdir(root, { withFileTypes: true })
    const groups = await Promise.all(
      dirs.filter((entry) => entry.isDirectory()).map((entry) => { signal?.throwIfAborted(); return listJsonlFiles(join(root, entry.name)) })
    )
    signal?.throwIfAborted()
    return groups.flat()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

export async function listProject(cwd: string, options: { skipAlias?: boolean } = {}): Promise<ProjectGroup | null> {
  if (cwd === '(unknown)') {
    const metas = (await scanFiles(await collectAllFiles())).filter((meta) => !meta.cwd)
    return metas.length === 0 ? null : projectGroup(cwd, metas)
  }
  const resolved = resolve(cwd)
  const [metas, customName] = await Promise.all([
    scanFiles(await listJsonlFiles(sessionDirForCwd(resolved))),
    options.skipAlias ? Promise.resolve(undefined) : (openedProjects.getOpenedProjectAlias?.(resolved) ?? Promise.resolve(undefined))
  ])
  return projectGroup(
    resolved,
    metas.filter((meta) => !meta.cwd || resolve(meta.cwd) === resolved),
    customName
  )
}

/**
 * Legacy worktree retries recover the actual first user prompt, not the truncated title preview.
 * These reads are strict: a corrupt or unreadable session must not silently select another task.
 */
export async function readProjectNamingText(cwd: string): Promise<string | undefined> {
  const resolved = resolve(cwd)
  const dir = sessionDirForCwd(resolved)
  let files: string[]
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl')).map((entry) => join(dir, entry.name))
  } catch (error) {
    // A worktree never prompted in has no session directory; all other IO failures are errors.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new Error(`Cannot read session directory: ${dir}`, { cause: error })
  }
  const tasks = await mapPool(files, SCAN_CONCURRENCY, async (filePath) => {
    const handle = await open(filePath, 'r')
    try {
      let created: string | undefined
      let pendingPastedText: PastedTextMetadata | undefined
      for await (const line of handle.readLines()) {
        if (!line.trim()) continue
        const entry = JSON.parse(line) as ScanEntry
        if (entry.type === 'session') {
          if (typeof entry.cwd !== 'string' || typeof entry.timestamp !== 'string') {
            throw new Error(`Invalid session header: ${filePath}`)
          }
          if (resolve(entry.cwd) !== resolved) return undefined
          created = new Date(entry.timestamp).toISOString()
          continue
        }
        if (!created) throw new Error(`Missing session header: ${filePath}`)
        if (entry.type === 'custom' && entry.customType === PASTED_TEXT_CUSTOM_TYPE) {
          if (!isPastedTextMetadata(entry.data)) {
            throw Object.assign(new Error(`Invalid pasted-text metadata: ${filePath}`), { code: 'PASTED_TEXT_METADATA_INVALID' })
          }
          pendingPastedText = entry.data
          continue
        }
        if (entry.type === 'message' && entry.message?.role === 'user') {
          const deliveredText = contentText(stripImageHintsFromContent(entry.message.content))
          const source = pendingPastedText ? resolvePastedTextMetadata(deliveredText, pendingPastedText) : undefined
          const text = source?.text ?? deliveredText
          const metadata = source?.metadata
          if (!text.trim() && !hasImage(entry.message.content) && !metadata?.attachments.length) return undefined
          const prompt = normalizeSessionPrompt({
            text: metadata?.version === 1 ? text.slice(0, metadata.bodyLength) : text,
            textAttachments: metadata?.attachments.map((attachment) => ({
              id: attachment.id,
              text: text.slice(attachment.start, attachment.end),
              ...(metadata.version === 2 ? { start: attachment.start, end: attachment.end } : {})
            }))
          })
          return { created, text: prompt.namingText }
        }
        pendingPastedText = undefined
      }
      if (!created) throw new Error(`Missing session header: ${filePath}`)
      return undefined
    } finally {
      await handle.close()
    }
  })
  return tasks.filter((task) => task !== undefined).sort((a, b) => a.created.localeCompare(b.created))[0]?.text
}

export async function listProjectFiles(cwd: string): Promise<string[]> {
  if (cwd === '(unknown)') {
    // Only the paths are wanted here: names are not worth walking long files for.
    return (await scanFiles(await collectAllFiles(), { deep: false })).filter((meta) => !meta.cwd).map((meta) => meta.path)
  }
  return listJsonlFiles(sessionDirForCwd(cwd))
}

/** A file without a readable header names no session, so nothing else can be keyed by its id. */
function sessionIdOf(path: string): string | undefined {
  try {
    return readSessionHeader(path).sessionId
  } catch (error) {
    if (error instanceof UnsupportedSessionFile) return undefined
    throw error
  }
}

/** Returns the removed session's id so its owner can drop Pig's data for it; see `session-removal.ts`. */
export async function removeSessionFile(path: string): Promise<string | undefined> {
  if (!isSessionFile(path)) throw new Error(`Invalid session path: ${path}`)
  const sessionId = sessionIdOf(path)
  await rm(path, { force: true })
  return sessionId
}

/** Returns the ids of the sessions it removed. */
export async function removeProjectDir(cwd: string): Promise<string[]> {
  if (cwd === '(unknown)') {
    const files = await listProjectFiles(cwd)
    return removed(await Promise.all(files.map((path) => removeSessionFile(path))))
  }
  const dir = resolve(sessionDirForCwd(cwd))
  const root = resolve(sessionsRoot()) + sep
  if (!dir.startsWith(root)) throw new Error(`Invalid project dir: ${dir}`)
  const target = resolve(cwd)
  const sessions = await scanFiles(await listJsonlFiles(dir), { deep: false })
  const ids = removed(await Promise.all(sessions
    .filter((session) => session.cwd && resolve(session.cwd) === target)
    .map((session) => removeSessionFile(session.path))))
  try {
    await rmdir(dir)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTEMPTY') throw error
  }
  return ids
}

function removed(ids: (string | undefined)[]): string[] {
  return ids.filter((id): id is string => id !== undefined)
}
