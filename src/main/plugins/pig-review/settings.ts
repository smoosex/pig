/** Pig's global review model preference; resolved at review start so edits need no extension reload. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ThinkingLevel } from '../../../shared/api'

export interface ReviewSettingsField {
  key: 'provider' | 'modelId' | 'thinking'
  label: string
  type: 'string' | 'select'
  options?: string[]
}

export interface ReviewSettingsSchema {
  namespace: 'pig-review'
  fields: ReviewSettingsField[]
}

export const reviewSettingsSchema: ReviewSettingsSchema = {
  namespace: 'pig-review',
  fields: [
    { key: 'provider', label: 'Provider', type: 'string' },
    { key: 'modelId', label: 'Model ID', type: 'string' },
    { key: 'thinking', label: 'Thinking effort', type: 'select', options: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] }
  ]
}

/** New files take precedence, including empty preferences; only a missing file reads the old name. */
export async function readReviewSettingsFile(root: string): Promise<Record<string, unknown>> {
  let text: string
  let namespace: string = reviewSettingsSchema.namespace
  try {
    text = await readFile(join(root, 'plugin-settings', `${namespace}.json`), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    namespace = 'pi-review'
    try {
      text = await readFile(join(root, 'plugin-settings', `${namespace}.json`), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw error
    }
  }
  const value: unknown = JSON.parse(text)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid review settings file')
  const result = value as Record<string, unknown>
  const settings = result[namespace]
  if (settings !== undefined && (!settings || typeof settings !== 'object' || Array.isArray(settings))) {
    throw new Error('Invalid review settings namespace')
  }
  if (namespace !== reviewSettingsSchema.namespace) {
    delete result[namespace]
    result[reviewSettingsSchema.namespace] = settings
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
