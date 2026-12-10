/** Pig's global review model preference; resolved at review start so edits need no extension reload. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ThinkingLevel } from '../../../shared/api'
import { pigDir } from '../../pig-dir'
import { saveNamespacedSettings } from '../../settings/json-file'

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

export async function readReviewSettingsFile(root: string): Promise<Record<string, unknown>> {
  let text: string
  try {
    text = await readFile(join(root, 'review-settings.json'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  const value: unknown = JSON.parse(text)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid review settings file')
  const result = value as Record<string, unknown>
  const settings = result[reviewSettingsSchema.namespace]
  if (settings !== undefined && (!settings || typeof settings !== 'object' || Array.isArray(settings))) {
    throw new Error('Invalid review settings namespace')
  }
  return result
}

export async function readReviewSettings(): Promise<{ model?: { provider: string; id: string }; thinking?: ThinkingLevel }> {
  const root = process.env.PIG_DIR || join(process.cwd(), '.pig')
  const value = await readReviewSettingsFile(root)
  const settings = value[reviewSettingsSchema.namespace] as Record<string, unknown> | undefined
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

let mutation: Promise<void> = Promise.resolve()
function serialize<T>(action: () => Promise<T>): Promise<T> {
  const result = mutation.then(action)
  mutation = result.then(() => undefined, () => undefined)
  return result
}

function reviewValues(settings: Record<string, unknown>): Record<string, string | number | boolean> {
  const node = settings[reviewSettingsSchema.namespace]
  if (!node || typeof node !== 'object' || Array.isArray(node)) return {}
  const values: Record<string, string | number | boolean> = {}
  for (const field of reviewSettingsSchema.fields) {
    const value = (node as Record<string, unknown>)[field.key]
    if (typeof value === 'string') values[field.key] = value
  }
  return values
}

export async function getReviewSettings(): Promise<Record<string, string | number | boolean>> {
  await mutation
  return reviewValues(await readReviewSettingsFile(pigDir()))
}

export function setReviewSettings(
  patch: Record<string, string | number | boolean | null>,
  check?: (current: Record<string, string | number | boolean>) => void
): Promise<Record<string, string | number | boolean>> {
  return serialize(async () => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid review settings')
    for (const [key, value] of Object.entries(patch)) {
      const field = reviewSettingsSchema.fields.find((item) => item.key === key)
      if (!field) throw new Error(`Unknown review setting: ${key}`)
      if (value === null) continue
      if (field.type === 'string' && typeof value !== 'string') throw new Error(`Expected string: ${key}`)
      if (field.type === 'select' && (typeof value !== 'string' || !field.options?.includes(value))) throw new Error(`Invalid choice: ${key}`)
    }
    const path = join(pigDir(), 'review-settings.json')
    const settings = await readReviewSettingsFile(pigDir())
    check?.(reviewValues(settings))
    const previous = settings[reviewSettingsSchema.namespace]
    if (previous !== undefined && (!previous || typeof previous !== 'object' || Array.isArray(previous))) {
      throw new Error('Invalid review settings namespace')
    }
    const next: Record<string, unknown> = { ...(previous as Record<string, unknown> | undefined) }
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
    settings[reviewSettingsSchema.namespace] = next
    await saveNamespacedSettings(path, settings)
    return reviewValues(settings)
  })
}
