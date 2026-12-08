/**
 * Atomic persistence for user-imported Pig JSON themes at `$PIG_DIR/themes.json`.
 * Writes strictly reject corrupted files so bad data is never silently overwritten; startup reads
 * stay tolerant and surface any parse/IO error to the Theme settings pane.
 */
import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  isCustomPaletteId,
  MAX_CUSTOM_THEMES,
  parsePigThemeJson,
  validateStoredCustomTheme,
  type CustomPaletteId,
  type CustomThemeRecord
} from '../../shared/themes'
import { writeFileAtomic } from '../atomic-write'
import { pigPath } from '../pig-dir'

interface StoredThemesFile {
  version: 1
  themes: CustomThemeRecord[]
}

function filePath(): string {
  return pigPath('themes.json')
}

function parseFile(rawText: string): CustomThemeRecord[] {
  const parsed: unknown = JSON.parse(rawText)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid Pig themes file: expected a JSON object')
  }
  const list = (parsed as { themes?: unknown }).themes
  if (!Array.isArray(list)) {
    throw new Error('Invalid Pig themes file: expected a "themes" array')
  }
  const seen = new Set<string>()
  const themes: CustomThemeRecord[] = []
  for (const item of list) {
    const validated = validateStoredCustomTheme(item)
    if (seen.has(validated.id)) {
      throw new Error(`Duplicate custom theme id in themes.json: ${validated.id}`)
    }
    seen.add(validated.id)
    themes.push(validated)
  }
  return themes
}

async function readThemes(path: string, strict: boolean): Promise<{ themes: CustomThemeRecord[]; error: string | null }> {
  try {
    const text = await readFile(path, 'utf8')
    return { themes: parseFile(text), error: null }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { themes: [], error: null }
    }
    if (strict) throw error
    return { themes: [], error: error instanceof Error ? error.message : String(error) }
  }
}

let mutationQueue: Promise<void> = Promise.resolve()

function serialize<T>(action: () => Promise<T>): Promise<T> {
  const result = mutationQueue.then(action)
  mutationQueue = result.then(() => undefined, () => undefined)
  return result
}

export async function loadCustomThemes(strict = false): Promise<{ themes: CustomThemeRecord[]; error: string | null }> {
  await mutationQueue
  return readThemes(filePath(), strict)
}

export function saveImportedTheme(
  json: string,
  options: { replace?: boolean } = {}
): Promise<{ theme: CustomThemeRecord; customThemes: CustomThemeRecord[]; replaced: boolean }> {
  if (typeof json !== 'string' || !json.trim()) {
    return Promise.reject(new Error('Theme JSON content is required'))
  }
  const parsed = parsePigThemeJson(json)
  return serialize(async () => {
    const path = filePath()
    const { themes } = await readThemes(path, true)
    const index = themes.findIndex((item) => item.id === parsed.id)
    const replaced = index >= 0
    if (replaced && !options.replace) {
      throw new Error(`Theme "${parsed.name}" (${parsed.id}) already exists. Confirm replacement to overwrite it.`)
    }
    if (!replaced && themes.length >= MAX_CUSTOM_THEMES) {
      throw new Error(`Custom theme limit reached (${MAX_CUSTOM_THEMES})`)
    }
    const record: CustomThemeRecord = {
      id: parsed.id,
      name: parsed.name,
      ...(parsed.author ? { author: parsed.author } : {}),
      ...(parsed.description ? { description: parsed.description } : {}),
      ...(parsed.light ? { light: parsed.light } : {}),
      ...(parsed.dark ? { dark: parsed.dark } : {}),
      updatedAt: new Date().toISOString()
    }
    const next = [...themes]
    if (replaced) next[index] = record
    else next.push(record)
    await mkdir(dirname(path), { recursive: true })
    const payload: StoredThemesFile = { version: 1, themes: next }
    await writeFileAtomic(path, `${JSON.stringify(payload, null, 2)}\n`)
    return { theme: record, customThemes: next, replaced }
  })
}

export function removeStoredTheme(id: CustomPaletteId): Promise<CustomThemeRecord[]> {
  if (!isCustomPaletteId(id)) {
    return Promise.reject(new Error(`Invalid custom theme id: ${String(id)}`))
  }
  return serialize(async () => {
    const path = filePath()
    const { themes } = await readThemes(path, true)
    const next = themes.filter((item) => item.id !== id)
    if (next.length === themes.length) {
      throw new Error(`Custom theme not found: ${id}`)
    }
    await mkdir(dirname(path), { recursive: true })
    const payload: StoredThemesFile = { version: 1, themes: next }
    await writeFileAtomic(path, `${JSON.stringify(payload, null, 2)}\n`)
    return next
  })
}
