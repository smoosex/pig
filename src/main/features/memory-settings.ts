/** File-memory enablement in `$PIG_DIR/settings.json` (`fileMemory`), independent of session-memory workers. */
import { readPigSettingsObject, updatePigSettingsObject } from '../settings/json-file'
import type { FileMemorySettings, FileMemorySettingsPatch } from '../../shared/api'
import { validateLongTermSettings } from './memory/long-term/settings'

function extract(raw: Record<string, unknown>): FileMemorySettings {
  if (!('fileMemory' in raw) || raw.fileMemory === undefined) return {}
  validateLongTermSettings(raw.fileMemory)
  return { fileMemory: { enabled: raw.fileMemory.enabled } }
}

export async function getMemorySettings(): Promise<FileMemorySettings> {
  return extract(await readPigSettingsObject())
}

export function setMemorySettings(
  patch: FileMemorySettingsPatch,
  check?: (current: FileMemorySettings) => void
): Promise<FileMemorySettings> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return Promise.reject(new Error('Invalid memory settings'))
  if (Object.keys(patch).some(key => key !== 'fileMemory')) return Promise.reject(new Error('Unknown memory setting'))
  if (patch.fileMemory != null) {
    try { validateLongTermSettings(patch.fileMemory) }
    catch (error) { return Promise.reject(error) }
  }
  return updatePigSettingsObject((raw) => {
    const current = extract(raw)
    check?.(current)
    if (patch.fileMemory === null) delete raw.fileMemory
    else if (patch.fileMemory !== undefined) raw.fileMemory = { enabled: patch.fileMemory.enabled }
    return extract(raw)
  })
}
