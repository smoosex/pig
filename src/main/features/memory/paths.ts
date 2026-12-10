import { realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pigSettingsPath } from '../../settings/json-file'

/**
 * Resolve OS-level symlink ancestors on `PIG_DIR` itself (e.g. macOS `/tmp -> /private/tmp` or
 * `/var -> /private/var`) without resolving child directories such as `memory/`, which must
 * remain real directories rejected by `MemoryFiles` / `inspectMemoryDirectory` if symlinked.
 */
export function canonicalPigRoot(): string {
  const configured = resolve(process.env.PIG_DIR || join(process.cwd(), '.pig'))
  const missing: string[] = []
  let cursor = configured
  while (true) {
    try {
      return join(realpathSync(cursor), ...missing.reverse())
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return configured
      const parent = dirname(cursor)
      if (parent === cursor) return configured
      missing.push(basename(cursor))
      cursor = parent
    }
  }
}

export function memoryDataPath(...parts: string[]): string {
  return join(canonicalPigRoot(), 'observational-memory', ...parts)
}

export const memorySettingsPath = (): string => pigSettingsPath()

/** Markdown memory is separate from OM's session compaction data. */
export const fileMemoryPath = (): string => join(canonicalPigRoot(), 'memory')
export const dreamDataPath = (...parts: string[]): string => join(canonicalPigRoot(), 'dream', ...parts)
export const memoryTelemetryPath = (...parts: string[]): string =>
  join(canonicalPigRoot(), 'memory-telemetry', ...parts)
