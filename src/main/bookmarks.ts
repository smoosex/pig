/** UI-only reply references, atomically persisted outside the session log. Writes share one queue. */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { BookmarkSnapshot, ReplyBookmark } from '../shared/bookmarks'
import { externalAgentReplyEntryId, replyBookmarkId } from '../shared/bookmarks'
import { isExternalAgentProviderId } from '../shared/external-agents'
import { EXTERNAL_AGENT_SESSION_ID_PATTERN, parseExternalAgentTabId } from '../shared/tab-ids'
import { pigPath } from './pig-dir'

function parseSnapshot(text: string): BookmarkSnapshot {
  let value: BookmarkSnapshot
  try { value = JSON.parse(text) as BookmarkSnapshot }
  catch { throw new Error('Invalid bookmarks file') }
  if (!value || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.items)) {
    throw new Error('Invalid bookmarks file')
  }
  const ids = new Set<string>()
  for (const item of value.items) {
    if (!item || typeof item.turnId !== 'string' || typeof item.entryId !== 'string' ||
      typeof item.preview !== 'string' || !Number.isFinite(item.createdAt) || ids.has(item.id)) {
      throw new Error('Invalid bookmark record')
    }
    if (item.kind === 'project') {
      if (!item.session || typeof item.session.id !== 'string' || typeof item.session.path !== 'string' ||
        typeof item.session.cwd !== 'string' || typeof item.session.firstMessage !== 'string' ||
        typeof item.session.created !== 'string' || typeof item.session.modified !== 'string' ||
        typeof item.session.size !== 'number' || (item.session.name !== undefined && typeof item.session.name !== 'string') ||
        item.id !== replyBookmarkId(item.session.id, item.entryId)) {
        throw new Error('Invalid bookmark record')
      }
    } else if (item.kind === 'external-agent') {
      const ext = item.externalAgent
      const parsedExtId = ext && typeof ext.id === 'string' ? parseExternalAgentTabId(ext.id) : null
      if (!ext || !isExternalAgentProviderId(ext.provider) ||
        !parsedExtId || parsedExtId.provider !== ext.provider ||
        typeof ext.externalSessionId !== 'string' || !EXTERNAL_AGENT_SESSION_ID_PATTERN.test(ext.externalSessionId) ||
        typeof ext.cwd !== 'string' || typeof ext.title !== 'string' || typeof ext.firstMessage !== 'string' ||
        (ext.skipPermissions !== undefined && typeof ext.skipPermissions !== 'boolean') ||
        !Number.isSafeInteger(item.turnIndex) || item.turnIndex < 0 ||
        item.entryId !== externalAgentReplyEntryId(item.turnIndex) ||
        item.turnId !== item.entryId ||
        item.id !== replyBookmarkId(ext.id, item.entryId)) {
        throw new Error('Invalid bookmark record')
      }
    } else {
      throw new Error('Invalid bookmark record')
    }
    ids.add(item.id)
  }
  return value
}

export class BookmarkStore {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: () => string = () => pigPath('bookmarks.json')) {}

  async list(): Promise<BookmarkSnapshot> {
    await this.queue
    return this.read()
  }

  private async read(): Promise<BookmarkSnapshot> {
    try {
      return parseSnapshot(await readFile(this.file(), 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { revision: 0, items: [] }
      throw error
    }
  }

  private mutate(change: (items: ReplyBookmark[]) => ReplyBookmark[]): Promise<BookmarkSnapshot> {
    const operation = this.queue.then(async () => {
      const previous = await this.read()
      const items = change(previous.items)
      if (items === previous.items) return previous
      const next = { revision: previous.revision + 1, items }
      const file = this.file()
      const temp = `${file}.${randomUUID()}.tmp`
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      try {
        await writeFile(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx' })
        await rename(temp, file)
      } finally {
        await rm(temp, { force: true })
      }
      return next
    })
    this.queue = operation.then(() => undefined, () => undefined)
    return operation
  }

  add(item: ReplyBookmark): Promise<BookmarkSnapshot> {
    return this.mutate(items => items.some(current => current.id === item.id) ? items : [item, ...items])
  }

  remove(id: string): Promise<BookmarkSnapshot> {
    return this.mutate(items => items.some(item => item.id === id) ? items.filter(item => item.id !== id) : items)
  }

  relocateSessions(
    relocations: ReadonlyMap<string, { path: string; cwd: string; kind: 'project' }>
  ): Promise<BookmarkSnapshot> {
    if (relocations.size === 0) return this.list()
    return this.mutate((items) => {
      let changed = false
      const next = items.map((item) => {
        if (item.kind !== 'project') return item
        const target = relocations.get(item.session.id)
        if (!target) return item
        if (
          item.session.path === target.path &&
          item.session.cwd === target.cwd &&
          item.kind === target.kind
        ) {
          return item
        }
        changed = true
        return {
          ...item,
          kind: target.kind,
          session: {
            ...item.session,
            path: target.path,
            cwd: target.cwd
          }
        }
      })
      return changed ? next : items
    })
  }
}

export const bookmarks = new BookmarkStore()
