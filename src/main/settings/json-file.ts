/** Single atomic read/write queue for `$PIG_DIR/settings.json`, shared by app and feature settings. */
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pigDir } from '../pig-dir'
import { writeFileAtomic } from '../atomic-write'

export function pigSettingsPath(): string {
  return join(pigDir(), 'settings.json')
}

async function readRaw(path: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Pig settings object')
    return value as Record<string, unknown>
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
}

let queue: Promise<void> = Promise.resolve()

/** Strictly reads `$PIG_DIR/settings.json` after any in-flight mutation settles. */
export async function readPigSettingsObject(): Promise<Record<string, unknown>> {
  await queue
  return readRaw(pigSettingsPath())
}

/**
 * Serializes read-modify-write updates against `$PIG_DIR/settings.json` so concurrent edits to
 * unrelated namespaces never overwrite each other. Throwing inside `mutate` aborts the write
 * without poisoning the queue.
 */
export function updatePigSettingsObject<T>(mutate: (settings: Record<string, unknown>) => T): Promise<T> {
  const result = queue.then(async () => {
    const path = pigSettingsPath()
    const next = { ...(await readRaw(path)) }
    const value = mutate(next)
    await mkdir(dirname(path), { recursive: true })
    await writeFileAtomic(path, `${JSON.stringify({ version: 1, ...next }, null, 2)}\n`)
    return value
  })
  queue = result.then(() => undefined, () => undefined)
  return result
}
