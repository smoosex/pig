import { join } from 'node:path'
import { pigSettingsPath } from '../../settings/json-file'

export function memoryDataPath(...parts: string[]): string {
  const root = process.env.PIG_DIR || join(process.cwd(), '.pig')
  return join(root, 'observational-memory', ...parts)
}

export const memorySettingsPath = (): string => pigSettingsPath()

/** Markdown memory is separate from OM's session compaction data. */
export const fileMemoryPath = (): string => join(process.env.PIG_DIR || join(process.cwd(), '.pig'), 'memory')
export const memoryTelemetryPath = (...parts: string[]): string =>
  join(process.env.PIG_DIR || join(process.cwd(), '.pig'), 'memory-telemetry', ...parts)
