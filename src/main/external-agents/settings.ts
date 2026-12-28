/**
 * Persists external agent user preferences (custom executable paths, default GUI/terminal mode,
 * explicit skip-permissions default) under `externalAgents` in `$PIG_DIR/settings.json`.
 */
import {
  isExternalAgentProviderId,
  type ExternalAgentProviderId,
  type ExternalAgentProviderSettings,
  type ExternalAgentProviderSettingsPatch,
  type ExternalAgentsSettings
} from '../../shared/external-agents'
import { readPigSettingsObject, updatePigSettingsObject } from '../settings/json-file'

const NAMESPACE = 'externalAgents'

function normalizeProviderSettings(value: unknown): ExternalAgentProviderSettings | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const out: ExternalAgentProviderSettings = {}
  if (typeof raw.binaryPath === 'string' && raw.binaryPath.trim()) out.binaryPath = raw.binaryPath.trim()
  if (raw.defaultMode === 'gui' || raw.defaultMode === 'terminal') out.defaultMode = raw.defaultMode
  if (raw.skipPermissions === true) out.skipPermissions = true
  // Built-in browser/terminal tools default to enabled; only store explicit `false` overrides.
  if (raw.builtinBrowser === false) out.builtinBrowser = false
  if (raw.builtinTerminal === false) out.builtinTerminal = false
  return Object.keys(out).length > 0 ? out : null
}

function normalizeSettings(raw: unknown): ExternalAgentsSettings {
  const providers: Partial<Record<ExternalAgentProviderId, ExternalAgentProviderSettings>> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { providers }
  const source = (raw as Record<string, unknown>).providers
  if (!source || typeof source !== 'object' || Array.isArray(source)) return { providers }
  for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
    if (!isExternalAgentProviderId(key)) continue
    const normalized = normalizeProviderSettings(value)
    if (normalized) providers[key] = normalized
  }
  return { providers }
}

export async function loadExternalAgentsSettings(): Promise<ExternalAgentsSettings> {
  try {
    const raw = await readPigSettingsObject()
    return normalizeSettings(raw[NAMESPACE])
  } catch {
    return { providers: {} }
  }
}

export async function updateExternalAgentProviderSettings(
  provider: ExternalAgentProviderId,
  patch: ExternalAgentProviderSettingsPatch
): Promise<ExternalAgentsSettings> {
  return updatePigSettingsObject((raw) => {
    const current = normalizeSettings(raw[NAMESPACE])
    const normalized = normalizeProviderSettings({ ...current.providers[provider], ...patch })
    const nextProviders = { ...current.providers }
    if (normalized) nextProviders[provider] = normalized
    else delete nextProviders[provider]
    const next: ExternalAgentsSettings = { providers: nextProviders }
    raw[NAMESPACE] = next
    return next
  })
}
