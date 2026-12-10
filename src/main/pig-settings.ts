import { supportsGlass } from './surface-support'
import { parseLocaleSetting } from '../shared/i18n'
import { parseSurfaceStyle } from '../shared/surface-style'
import { parsePaletteId } from '../shared/themes'
import type { Appearance, LocaleSetting, PaletteId, SendShortcut, ThemePrefs } from '../shared/api'
import { parseShortcutOverrides, type ShortcutOverrides } from '../shared/shortcuts'
import { readPigSettingsObject, updatePigSettingsObject } from './settings/json-file'

export type { Appearance, PaletteId, SendShortcut } from '../shared/api'

export interface PigSettings extends ThemePrefs {
  sendShortcut: SendShortcut
  shortcuts: ShortcutOverrides
  completionNotifications: boolean
  approvalNotifications: boolean
  locale: LocaleSetting
}

const defaults: PigSettings = {
  sendShortcut: 'enter',
  shortcuts: {},
  completionNotifications: true,
  approvalNotifications: true,
  locale: 'system',
  appearance: 'system',
  surfaceStyle: parseSurfaceStyle(undefined, supportsGlass),
  lightTheme: 'pig',
  darkTheme: 'pig'
}

function parseShortcut(value: unknown): SendShortcut {
  return value === 'shift-enter' ? 'shift-enter' : 'enter'
}

function parseAppearance(value: unknown): Appearance {
  return value === 'light' || value === 'dark' ? value : 'system'
}

function parsePalette(value: unknown): PaletteId {
  return parsePaletteId(value)
}

function normalize(data: Partial<PigSettings> | null | undefined): PigSettings {
  return {
    sendShortcut: parseShortcut(data?.sendShortcut),
    shortcuts: parseShortcutOverrides(data?.shortcuts, process.platform === 'darwin'),
    completionNotifications: data?.completionNotifications !== false,
    approvalNotifications: data?.approvalNotifications !== false,
    locale: parseLocaleSetting(data?.locale),
    appearance: parseAppearance(data?.appearance),
    surfaceStyle: parseSurfaceStyle(data?.surfaceStyle, supportsGlass),
    lightTheme: parsePalette(data?.lightTheme),
    darkTheme: parsePalette(data?.darkTheme)
  }
}

export async function loadPigSettings(strict = false): Promise<PigSettings> {
  try {
    return normalize(await readPigSettingsObject())
  } catch (error) {
    if (strict) throw error
    return { ...defaults }
  }
}

/** For patches computed from the current file; `update` runs inside the shared queue and preserves sibling namespaces. */
export function updatePigSettings(update: (current: PigSettings) => Partial<PigSettings>): Promise<PigSettings> {
  return updatePigSettingsObject((raw) => {
    const current = normalize(raw)
    const next = normalize({ ...current, ...update(current) })
    Object.assign(raw, next)
    return next
  })
}
