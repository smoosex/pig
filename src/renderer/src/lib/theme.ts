import type { Appearance, BuiltInPaletteId, CustomThemeRecord, PaletteId, PigThemeDocument, ThemePrefs } from '../../../shared/api'
import type { Locale, MessageKey } from '../../../shared/i18n'
import { parseSurfaceStyle } from '../../../shared/surface-style'
import {
  BUILT_IN_THEME_BY_ID,
  compileCustomThemesCss,
  deriveThemeVariant,
  HEX_COLOR_RE,
  parsePaletteId,
  THEME_COLOR_TOKENS,
  type ThemeColorToken
} from '../../../shared/themes'
import { applySurfaceStyle } from './surface-transition'

export type { Appearance, PaletteId, ThemePrefs } from '../../../shared/api'

/** Language names are endonyms, so each locale maps to its own key rather than to a translation. */
export const LANGUAGE_LABELS: Record<Locale, MessageKey> = {
  'zh-CN': 'settings.languageZh',
  en: 'settings.languageEn'
}

const STORAGE_KEY = 'pig.theme'
const CUSTOM_CSS_KEY = 'pig.customThemesCss'
const CUSTOM_STYLE_ID = 'pig-custom-themes'

export function parseAppearance(value: unknown): Appearance {
  return value === 'light' || value === 'dark' ? value : 'system'
}

export function parsePalette(value: unknown): PaletteId {
  return parsePaletteId(value)
}

export function storedThemePrefs(supportsGlass: boolean): ThemePrefs {
  const cached = typeof localStorage === 'undefined'
    ? null
    : JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<ThemePrefs> | null
  return {
    appearance: parseAppearance(cached?.appearance),
    lightTheme: parsePalette(cached?.lightTheme),
    darkTheme: parsePalette(cached?.darkTheme),
    surfaceStyle: parseSurfaceStyle(cached?.surfaceStyle, supportsGlass)
  }
}

export function resolvedScheme(appearance: Appearance): 'light' | 'dark' {
  if (appearance === 'light' || appearance === 'dark') return appearance
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** Synchronize compiled CSS for all user-imported themes into `<head>` and mirror to `localStorage` for zero-flash launch. */
export function applyCustomThemesCss(themes: readonly CustomThemeRecord[]): void {
  const css = compileCustomThemesCss(themes)
  if (typeof document !== 'undefined') {
    let style = document.getElementById(CUSTOM_STYLE_ID) as HTMLStyleElement | null
    if (css) {
      if (!style) {
        style = document.createElement('style')
        style.id = CUSTOM_STYLE_ID
        document.head.appendChild(style)
      }
      if (style.textContent !== css) {
        style.textContent = css
        // Re-assert `data-palette` so MutationObservers (terminal, browser) refresh when an active custom theme is updated in place.
        const active = document.documentElement.dataset.palette
        if (active) document.documentElement.setAttribute('data-palette', active)
      }
    } else if (style) {
      style.remove()
    }
  }
  if (typeof localStorage !== 'undefined') {
    if (css) localStorage.setItem(CUSTOM_CSS_KEY, css)
    else localStorage.removeItem(CUSTOM_CSS_KEY)
  }
}

export function applyDocumentTheme(prefs: ThemePrefs, animateSurface = true): void {
  const scheme = resolvedScheme(prefs.appearance)
  const palette = scheme === 'dark' ? prefs.darkTheme : prefs.lightTheme
  const root = document.documentElement
  root.classList.toggle('dark', scheme === 'dark')
  root.dataset.palette = palette
  applySurfaceStyle(root, prefs.surfaceStyle, animateSurface)
  root.style.colorScheme = scheme
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  }
}

function readPaletteTokensFromStylesheets(id: BuiltInPaletteId, dark: boolean): Partial<Record<ThemeColorToken, string>> | null {
  if (typeof document === 'undefined') return null
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const selectorRe = dark
    ? new RegExp(`^html\\.dark\\[data-palette=['"]?${escaped}['"]?\\]$`)
    : new RegExp(`^html\\[data-palette=['"]?${escaped}['"]?\\]$`)
  const found: Partial<Record<ThemeColorToken, string>> = {}
  let matched = false
  const visitRules = (rules: CSSRuleList | undefined) => {
    if (!rules) return
    for (const rule of Array.from(rules)) {
      if ('selectorText' in rule && 'style' in rule) {
        const styleRule = rule as CSSStyleRule
        const selectors = styleRule.selectorText.split(',').map((s) => s.trim())
        if (selectors.some((sel) => selectorRe.test(sel))) {
          matched = true
          for (const token of THEME_COLOR_TOKENS) {
            const val = styleRule.style.getPropertyValue(`--${token}`).trim().toLowerCase()
            if (HEX_COLOR_RE.test(val)) found[token] = val
          }
        }
      } else if ('cssRules' in rule) {
        visitRules((rule as CSSGroupingRule).cssRules)
      }
    }
  }
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      visitRules(sheet.cssRules)
    } catch { /* cross-origin sheet */ }
  }
  return matched ? found : null
}

/** Build an editable Pig JSON template from any built-in theme (reads live CSS tokens when mounted). */
export function buildBuiltInThemeDocument(id: BuiltInPaletteId): PigThemeDocument {
  const meta = BUILT_IN_THEME_BY_ID[id]
  const buildVariant = (mode: 'light' | 'dark') => {
    const preview = meta[mode]
    const liveTokens = readPaletteTokensFromStylesheets(id, mode === 'dark')
    const fullTokens = deriveThemeVariant(mode, {
      background: preview.background,
      foreground: preview.foreground,
      card: preview.card,
      primary: preview.primary,
      mutedForeground: preview.mutedForeground,
      border: preview.border,
      sidebar: preview.sidebar,
      accent: preview.accent,
      destructive: preview.destructive,
      success: preview.success,
      warning: preview.warning,
      info: preview.info,
      ...(liveTokens ? { tokens: liveTokens } : {})
    }).tokens
    return {
      background: fullTokens.background,
      foreground: fullTokens.foreground,
      card: fullTokens.card,
      primary: fullTokens.primary,
      mutedForeground: fullTokens['muted-foreground'],
      border: fullTokens.border,
      input: fullTokens.input,
      sidebar: fullTokens.sidebar,
      accent: fullTokens.accent,
      destructive: fullTokens.destructive,
      success: fullTokens.success,
      warning: fullTokens.warning,
      info: fullTokens.info,
      tokens: { ...fullTokens }
    }
  }
  return {
    schemaVersion: 1,
    id: `${id}-custom`,
    name: `${meta.name} Custom`,
    description: `Based on Pig built-in ${meta.name} theme`,
    light: buildVariant('light'),
    dark: buildVariant('dark')
  }
}
