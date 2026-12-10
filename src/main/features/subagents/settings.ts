/** Subagent preferences under `subagents` in `$PIG_DIR/settings.json`; read per spawn so edits apply to the next child. */
import type { SubagentSettings, SubagentSettingsPatch, ThinkingLevel } from '../../../shared/api'
import { readPigSettingsObject, updatePigSettingsObject } from '../../settings/json-file'

export const SUBAGENT_DEFAULTS: SubagentSettings = { maxConcurrent: 4, timeoutMinutes: 60, maxTurns: 100 }

const THINKING: ThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

function isModel(value: unknown): value is { provider: string; id: string } {
  return !!value && typeof value === 'object' &&
    typeof (value as { provider?: unknown }).provider === 'string' && !!(value as { provider: string }).provider &&
    typeof (value as { id?: unknown }).id === 'string' && !!(value as { id: string }).id
}

function count(value: unknown, fallback: number, min: number): number {
  return Number.isSafeInteger(value) && (value as number) >= min ? value as number : fallback
}

function parse(value: unknown): SubagentSettings {
  if (value === undefined) return { ...SUBAGENT_DEFAULTS }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid subagent settings')
  const raw = value as Record<string, unknown>
  return {
    ...(isModel(raw.model) ? { model: { provider: raw.model.provider, id: raw.model.id } } : {}),
    ...(THINKING.includes(raw.thinkingLevel as ThinkingLevel) ? { thinkingLevel: raw.thinkingLevel as ThinkingLevel } : {}),
    maxConcurrent: count(raw.maxConcurrent, SUBAGENT_DEFAULTS.maxConcurrent, 1),
    timeoutMinutes: count(raw.timeoutMinutes, SUBAGENT_DEFAULTS.timeoutMinutes, 0),
    maxTurns: count(raw.maxTurns, SUBAGENT_DEFAULTS.maxTurns, 0)
  }
}

export async function readSubagentSettings(): Promise<SubagentSettings> {
  return parse((await readPigSettingsObject()).subagents)
}

export function writeSubagentSettings(
  patch: SubagentSettingsPatch,
  check?: (current: SubagentSettings) => void
): Promise<SubagentSettings> {
  return updatePigSettingsObject((raw) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid subagent settings')
    const current = parse(raw.subagents)
    check?.(current)
    const next: SubagentSettings = { ...current }
    if (patch.model === null) delete next.model
    else if (patch.model !== undefined) {
      if (!isModel(patch.model)) throw new Error('Invalid subagent model')
      next.model = { provider: patch.model.provider, id: patch.model.id }
    }
    if (patch.thinkingLevel === null) delete next.thinkingLevel
    else if (patch.thinkingLevel !== undefined) {
      if (!THINKING.includes(patch.thinkingLevel)) throw new Error('Invalid subagent thinking level')
      next.thinkingLevel = patch.thinkingLevel
    }
    for (const [key, min] of [['maxConcurrent', 1], ['timeoutMinutes', 0], ['maxTurns', 0]] as const) {
      const value = patch[key]
      if (value === undefined) continue
      if (!Number.isSafeInteger(value) || value < min) throw new Error(`Invalid ${key}`)
      next[key] = value
    }
    raw.subagents = next
    return next
  })
}
