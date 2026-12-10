/** Pig's global review model preference under `review` in `$PIG_DIR/settings.json`; resolved at review start. */
import type { ThinkingLevel } from '../../../shared/api'
import { readPigSettingsObject, updatePigSettingsObject } from '../../settings/json-file'

export interface ReviewSettingsField {
  key: 'provider' | 'modelId' | 'thinking'
  label: string
  type: 'string' | 'select'
  options?: string[]
}

export interface ReviewSettingsSchema {
  namespace: 'review'
  fields: ReviewSettingsField[]
}

export const reviewSettingsSchema: ReviewSettingsSchema = {
  namespace: 'review',
  fields: [
    { key: 'provider', label: 'Provider', type: 'string' },
    { key: 'modelId', label: 'Model ID', type: 'string' },
    { key: 'thinking', label: 'Thinking effort', type: 'select', options: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] }
  ]
}

function extractNamespace(settings: Record<string, unknown>): Record<string, unknown> | undefined {
  const value = settings[reviewSettingsSchema.namespace]
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid review settings namespace')
  }
  return value as Record<string, unknown>
}

export async function readReviewSettings(): Promise<{ model?: { provider: string; id: string }; thinking?: ThinkingLevel }> {
  const settings = extractNamespace(await readPigSettingsObject())
  const provider = settings?.provider
  const id = settings?.modelId
  const thinking = settings?.thinking
  if (thinking !== undefined && (typeof thinking !== 'string' || !reviewSettingsSchema.fields.find((field) => field.key === 'thinking')!.options!.includes(thinking))) {
    throw new Error('Invalid review thinking effort')
  }
  // Legacy thinking-only preferences now mean the same as the UI's default: inherit both.
  if (provider === undefined && id === undefined) return {}
  if (typeof provider !== 'string' || !provider.trim() || typeof id !== 'string' || !id.trim()) {
    throw new Error('Review model requires both provider and model ID')
  }
  return { model: { provider: provider.trim(), id: id.trim() }, thinking: thinking as ThinkingLevel | undefined }
}

function reviewValues(node: Record<string, unknown> | undefined): Record<string, string | number | boolean> {
  if (!node) return {}
  const values: Record<string, string | number | boolean> = {}
  for (const field of reviewSettingsSchema.fields) {
    const value = node[field.key]
    if (typeof value === 'string') values[field.key] = value
  }
  return values
}

export async function getReviewSettings(): Promise<Record<string, string | number | boolean>> {
  return reviewValues(extractNamespace(await readPigSettingsObject()))
}

export function setReviewSettings(
  patch: Record<string, string | number | boolean | null>,
  check?: (current: Record<string, string | number | boolean>) => void
): Promise<Record<string, string | number | boolean>> {
  return updatePigSettingsObject((settings) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid review settings')
    for (const [key, value] of Object.entries(patch)) {
      const field = reviewSettingsSchema.fields.find((item) => item.key === key)
      if (!field) throw new Error(`Unknown review setting: ${key}`)
      if (value === null) continue
      if (field.type === 'string' && typeof value !== 'string') throw new Error(`Expected string: ${key}`)
      if (field.type === 'select' && (typeof value !== 'string' || !field.options?.includes(value))) throw new Error(`Invalid choice: ${key}`)
    }
    const previous = extractNamespace(settings)
    check?.(reviewValues(previous))
    const next: Record<string, unknown> = { ...previous }
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete next[key]
      else next[key] = value
    }
    for (const key of ['provider', 'modelId']) {
      if (typeof next[key] === 'string') {
        const value = (next[key] as string).trim()
        if (value) next[key] = value
        else delete next[key]
      }
    }
    if (Boolean(next.provider) !== Boolean(next.modelId)) {
      throw new Error('Review model requires both provider and model ID')
    }
    if (Object.keys(next).length > 0) settings[reviewSettingsSchema.namespace] = next
    else delete settings[reviewSettingsSchema.namespace]
    return reviewValues(next)
  })
}
