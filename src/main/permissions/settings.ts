/** Settings approval displays validated `Before -> After` diffs, never revisions or catalog details. */
import { isAbsolute, resolve } from 'node:path'
import { compile, type JsonSchema } from '@earendil-works/pi-schema'
import type { SettingsBatchUpdateRequest, SettingsGroup, SettingsGroupSnapshot, SettingsUpdateRequest } from '../../shared/settings'
import { settingsAgentHost } from '../plugins/pig-settings-host'
import { settingsToolPath } from '../pi/system-plugin-paths'
import { formatSettingsChangesDisplay, isSafeSettingsValue } from '../settings/format'

export { settingsToolPath } from '../pi/system-plugin-paths'

export function isSettingsToolPath(path: string | undefined): boolean {
  return typeof path === 'string' && isAbsolute(path) && resolve(path) === resolve(settingsToolPath())
}

const MAX_DISPLAY_CHARS = 16000

async function readSnapshots(
  groups: SettingsGroup[],
  sessionId?: string,
  sessionInstance?: object
): Promise<Map<SettingsGroup, SettingsGroupSnapshot>> {
  const host = settingsAgentHost()
  if (!host || !sessionId) return new Map()
  try {
    return new Map((await host.get(sessionId, groups, sessionInstance)).map((item) => [item.group, item]))
  } catch {
    // Best-effort context for Before -> After display; the actual mutation re-authorizes strictly.
    return new Map()
  }
}

export async function settingsApproval(
  input: unknown,
  schema: JsonSchema,
  sessionId?: string,
  sessionInstance?: object
): Promise<{ changes: string }> {
  if (!compile(schema).check(input)) throw new Error('Invalid settings update; no approval was requested')
  const items: SettingsUpdateRequest[] =
    input && typeof input === 'object' && 'updates' in input
      ? (input as SettingsBatchUpdateRequest).updates
      : [input as SettingsUpdateRequest]
  const seen = new Set<SettingsGroup>()
  for (const item of items) {
    if (seen.has(item.group)) throw new Error(`Duplicate settings group in batch: ${item.group}`)
    seen.add(item.group)
    if (!isSafeSettingsValue(item.patch)) {
      throw new Error('Settings update contains values that cannot be safely displayed for approval')
    }
  }
  const snapshots = await readSnapshots([...seen], sessionId, sessionInstance)
  const changes = formatSettingsChangesDisplay(items.map((item) => {
    const before = snapshots.get(item.group)
    return {
      group: item.group,
      patch: item.patch as Record<string, unknown>,
      ...(before && isSafeSettingsValue(before.values) && isSafeSettingsValue(before.effective) ? { before } : {})
    }
  }))
  if (changes.length > MAX_DISPLAY_CHARS) {
    throw new Error('Settings update is too large to display for approval; split it into smaller updates')
  }
  return { changes }
}
