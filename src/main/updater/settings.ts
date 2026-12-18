/**
 * Persists app update preferences (`autoCheck`, `skippedVersion`) under `updates` in
 * `$PIG_DIR/settings.json` through the shared atomic settings queue.
 */
import { parseStableSemver, type UpdatePreferences } from '../../shared/updater'
import { readPigSettingsObject, updatePigSettingsObject } from '../settings/json-file'

const NAMESPACE = 'updates'

const DEFAULTS: UpdatePreferences = {
  autoCheck: true,
  skippedVersion: null
}

function normalizePreferences(raw: unknown): UpdatePreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULTS }
  const rec = raw as Record<string, unknown>
  const autoCheck = rec.autoCheck !== false
  const skippedRaw = typeof rec.skippedVersion === 'string' ? rec.skippedVersion.trim().replace(/^v/, '') : ''
  const skippedVersion = skippedRaw && parseStableSemver(skippedRaw) ? skippedRaw : null
  return { autoCheck, skippedVersion }
}

export async function loadUpdatePreferences(): Promise<UpdatePreferences> {
  try {
    const raw = await readPigSettingsObject()
    return normalizePreferences(raw[NAMESPACE])
  } catch {
    return { ...DEFAULTS }
  }
}

export function updateUpdatePreferences(
  patch: Partial<UpdatePreferences>
): Promise<UpdatePreferences> {
  return updatePigSettingsObject((raw) => {
    const current = normalizePreferences(raw[NAMESPACE])
    const next = normalizePreferences({ ...current, ...patch })
    raw[NAMESPACE] = next
    return next
  })
}
