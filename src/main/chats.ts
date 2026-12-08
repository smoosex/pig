import { mkdir, readdir, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { closeWorktreeWatch } from './git/watch'
import { pigPath } from './pig-dir'
import { listJsonlFiles, listProject, sessionDirForCwd, type ProjectGroup } from './pi/session-loader'
import { compareGroupsByLatestSession } from '../shared/session-order'

export function chatsDir(): string {
  return pigPath('chats')
}

export function isChatsRoot(cwd: string): boolean {
  return resolve(cwd) === resolve(chatsDir())
}

export function isChatCwd(cwd: string): boolean {
  return dirname(resolve(cwd)) === resolve(chatsDir())
}

export async function createChatDir(): Promise<string> {
  await mkdir(chatsDir(), { recursive: true })
  for (;;) {
    const cwd = join(chatsDir(), randomUUID())
    try {
      await mkdir(cwd)
      return cwd
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

const CHAT_SCAN_CONCURRENCY = 32

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  if (items.length === 0) return []
  const out = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      out[index] = await fn(items[index]!)
    }
  })
  await Promise.all(workers)
  return out
}

export async function listChats(): Promise<ProjectGroup[]> {
  let names: string[]
  try {
    names = (await readdir(chatsDir(), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch (error) {
    // A first launch has no chats directory; an unreadable one must not look like deleted chats.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const dir = chatsDir()
  const groups = await mapPool(names, CHAT_SCAN_CONCURRENCY, (name) =>
    listProject(join(dir, name), { skipAlias: true })
  )
  const chats = groups.filter((group): group is ProjectGroup => (group?.sessions.length ?? 0) > 0)
  chats.sort(compareGroupsByLatestSession)
  return chats
}

export async function removeChatWorkDir(cwd: string): Promise<void> {
  if (!isChatCwd(cwd)) throw new Error(`Invalid chat dir: ${cwd}`)
  closeWorktreeWatch(cwd)
  await rm(resolve(cwd), { recursive: true, force: true })
}

/**
 * Chats nobody ever sent to hold no session file, and the renderer that would take one back dies with
 * the process: quitting from the chat home leaves its directory behind. The chat list cannot show
 * them, so they pile up unseen — main sweeps them while nothing can be holding one, which is startup.
 */
export async function pruneEmptyChatDirs(): Promise<void> {
  let names: string[]
  try {
    names = (await readdir(chatsDir(), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  const dir = chatsDir()
  await mapPool(names, CHAT_SCAN_CONCURRENCY, async (name) => {
    const cwd = join(dir, name)
    if ((await listJsonlFiles(sessionDirForCwd(cwd))).length > 0) return
    await rm(cwd, { recursive: true, force: true })
  })
}
