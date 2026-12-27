/**
 * Lightweight local cache of recently observed external-agent `configOptions` (`model` and `thought_level` only).
 * Lets `Settings → Bot` and `bot_list_executors` show real provider choices without spawning throwaway sessions.
 */
import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  isExternalAgentProviderId,
  type ExternalAgentConfigOption,
  type ExternalAgentProviderId
} from '../../shared/external-agents'
import { writeFileAtomic } from '../atomic-write'
import { pigPath } from '../pig-dir'

interface ProviderOptionsCacheFile {
  version: 1
  providers: Partial<Record<ExternalAgentProviderId, ExternalAgentConfigOption[]>>
}

let writeQueue: Promise<unknown> = Promise.resolve()

function cacheFilePath(): string {
  return pigPath('external-agents', 'provider-cache.json')
}

export function extractModelAndThoughtOptions(
  options: readonly ExternalAgentConfigOption[]
): ExternalAgentConfigOption[] {
  return options
    .filter((opt) => (opt.category === 'model' || opt.category === 'thought_level') && opt.options.length > 0)
    .map((opt) => ({
      id: opt.id,
      name: opt.name,
      category: opt.category,
      currentValue: opt.currentValue,
      options: opt.options.map((choice) => ({
        value: choice.value,
        name: choice.name,
        ...(choice.description ? { description: choice.description } : {})
      }))
    }))
}

async function readCacheFileRaw(): Promise<ProviderOptionsCacheFile> {
  try {
    const parsed = JSON.parse(await readFile(cacheFilePath(), 'utf8')) as Partial<ProviderOptionsCacheFile>
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || !parsed.providers || typeof parsed.providers !== 'object') {
      throw new Error('Invalid external agent provider cache')
    }
    const providers: Partial<Record<ExternalAgentProviderId, ExternalAgentConfigOption[]>> = {}
    for (const [key, value] of Object.entries(parsed.providers)) {
      if (!isExternalAgentProviderId(key) || !Array.isArray(value)) continue
      const filtered = extractModelAndThoughtOptions(value as ExternalAgentConfigOption[])
      if (filtered.length > 0) providers[key] = filtered
    }
    return { version: 1, providers }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: 1, providers: {} }
    }
    throw error
  }
}

export async function readExternalAgentOptionsCache(): Promise<
  Partial<Record<ExternalAgentProviderId, ExternalAgentConfigOption[]>>
> {
  try {
    return (await readCacheFileRaw()).providers
  } catch {
    return {}
  }
}

export function saveExternalAgentOptionsCache(
  provider: ExternalAgentProviderId,
  options: readonly ExternalAgentConfigOption[]
): Promise<void> {
  const filtered = extractModelAndThoughtOptions(options)
  if (filtered.length === 0) return Promise.resolve()
  const task = writeQueue.then(async () => {
    const current = await readCacheFileRaw()
    const next: ProviderOptionsCacheFile = {
      version: 1,
      providers: { ...current.providers, [provider]: filtered }
    }
    const path = cacheFilePath()
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFileAtomic(path, `${JSON.stringify(next, null, 2)}\n`)
  })
  writeQueue = task.catch(() => {})
  return task
}
