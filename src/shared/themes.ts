/**
 * Shared theme registry, Pig JSON theme schema validation, safe color derivation, and CSS compiler.
 * No Electron or React dependencies; consumed by main persistence/IPC, startup scene, and renderer.
 */

export const BUILT_IN_PALETTES = [
  'pig',
  'everforest',
  'catppuccin',
  'tokyo-night',
  'gruvbox',
  'nord',
  'rose-pine',
  'one'
] as const

export type BuiltInPaletteId = (typeof BUILT_IN_PALETTES)[number]
export type CustomPaletteId = `custom:${string}`
export type PaletteId = BuiltInPaletteId | CustomPaletteId
export type ThemeMode = 'light' | 'dark'

export const CUSTOM_THEME_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,47}$/
export const CUSTOM_PALETTE_ID_RE = /^custom:[a-z0-9][a-z0-9-]{0,47}$/
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/
export const MAX_CUSTOM_THEMES = 64
export const MAX_THEME_JSON_BYTES = 256 * 1024

/** Exact allowlist of the 78 literal hex palette tokens shared by every built-in and custom theme. */
export const THEME_COLOR_TOKENS = [
  'background',
  'foreground',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'destructive',
  'destructive-foreground',
  'border',
  'input',
  'ring',
  'sidebar',
  'sidebar-foreground',
  'sidebar-primary',
  'sidebar-primary-foreground',
  'sidebar-accent',
  'sidebar-accent-foreground',
  'sidebar-border',
  'sidebar-ring',
  'chat-background',
  'composer-background',
  'tab-bar-background',
  'tab-active-background',
  'tab-hover-background',
  'user-message-background',
  'user-message-foreground',
  'link',
  'selection-background',
  'selection-foreground',
  'success',
  'success-background',
  'subagent-completed-background',
  'subagent-completed-foreground',
  'subagent-failed-background',
  'subagent-failed-foreground',
  'warning',
  'warning-background',
  'info',
  'info-background',
  'destructive-background',
  'code-background',
  'inline-code-background',
  'code-foreground',
  'code-border',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
  'chart-7',
  'terminal-foreground',
  'terminal-cursor',
  'terminal-selection',
  'terminal-black',
  'terminal-red',
  'terminal-green',
  'terminal-yellow',
  'terminal-blue',
  'terminal-magenta',
  'terminal-cyan',
  'terminal-white',
  'terminal-bright-black',
  'terminal-bright-red',
  'terminal-bright-green',
  'terminal-bright-yellow',
  'terminal-bright-blue',
  'terminal-bright-magenta',
  'terminal-bright-cyan',
  'terminal-bright-white'
] as const

export type ThemeColorToken = (typeof THEME_COLOR_TOKENS)[number]

const THEME_TOKEN_SET: ReadonlySet<string> = new Set(THEME_COLOR_TOKENS)
const BUILT_IN_SET: ReadonlySet<string> = new Set(BUILT_IN_PALETTES)

export interface ThemePreviewColors {
  background: string
  sidebar: string
  card: string
  foreground: string
  mutedForeground: string
  primary: string
  border: string
  accent: string
  destructive: string
  success: string
  warning: string
  info: string
}

export interface BuiltInThemeMeta {
  id: BuiltInPaletteId
  /** Fixed display label for non-default palettes; `pig` uses localized `settings.themeDefault`. */
  name: string
  lightName?: string
  darkName?: string
  light: ThemePreviewColors
  dark: ThemePreviewColors
}

/** Pig JSON theme document accepted for import and generated for export/templates. */
export interface PigThemeVariantInput {
  background: string
  foreground: string
  card: string
  primary: string
  mutedForeground?: string
  border?: string
  input?: string
  sidebar?: string
  accent?: string
  destructive?: string
  success?: string
  warning?: string
  info?: string
  tokens?: Partial<Record<ThemeColorToken, string>>
}

export interface PigThemeDocument {
  schemaVersion: 1
  id?: string
  name: string
  author?: string
  description?: string
  light?: PigThemeVariantInput
  dark?: PigThemeVariantInput
}

export interface CustomThemeVariant {
  tokens: Record<ThemeColorToken, string>
  preview: ThemePreviewColors
}

export interface CustomThemeRecord {
  id: CustomPaletteId
  name: string
  author?: string
  description?: string
  light?: CustomThemeVariant
  dark?: CustomThemeVariant
  updatedAt: string
}

export interface CustomThemeSummary {
  id: CustomPaletteId
  name: string
  author?: string
  description?: string
  light?: ThemePreviewColors
  dark?: ThemePreviewColors
  updatedAt: string
}

export interface ThemeContrastWarning {
  mode: ThemeMode
  pair: string
  ratio: number
}

export interface ParsedPigTheme {
  id: CustomPaletteId
  name: string
  author?: string
  description?: string
  light?: CustomThemeVariant
  dark?: CustomThemeVariant
  warnings: ThemeContrastWarning[]
}

export interface CustomThemesSnapshot {
  themes: CustomThemeRecord[]
  error?: string | null
}

/** Canonical preview & startup colors for all 8 built-in dual-mode themes (mirrors `themes/theme-*.css`). */
export const BUILT_IN_THEMES: readonly BuiltInThemeMeta[] = [
  {
    id: 'pig',
    name: 'Pig',
    light: {
      background: '#e5eaf0',
      sidebar: '#e5eaf0',
      card: '#f8f8fa',
      foreground: '#292b30',
      mutedForeground: '#62656e',
      primary: '#386750',
      border: '#dcdee3',
      accent: '#e2e6ed',
      destructive: '#984139',
      success: '#386750',
      warning: '#72581f',
      info: '#35627f'
    },
    dark: {
      background: '#282f32',
      sidebar: '#282f32',
      card: '#1e1f21',
      foreground: '#ececee',
      mutedForeground: '#a4a6ad',
      primary: '#83c092',
      border: '#36393d',
      accent: '#383c42',
      destructive: '#c08b83',
      success: '#83c092',
      warning: '#c0ae83',
      info: '#83a7c0'
    }
  },
  {
    id: 'everforest',
    name: 'Everforest',
    light: {
      background: '#efebd4',
      sidebar: '#efebd4',
      card: '#fdf6e3',
      foreground: '#4f5d60',
      mutedForeground: '#596453',
      primary: '#435416',
      border: '#d3d4bd',
      accent: '#e0e3cb',
      destructive: '#a23c3e',
      success: '#506822',
      warning: '#805e17',
      info: '#326c87'
    },
    dark: {
      background: '#343f44',
      sidebar: '#343f44',
      card: '#2d353b',
      foreground: '#d3c6aa',
      mutedForeground: '#b9c2b2',
      primary: '#a7c080',
      border: '#49564f',
      accent: '#414e51',
      destructive: '#f0a3a2',
      success: '#a7c080',
      warning: '#dbbc7f',
      info: '#91c8bf'
    }
  },
  {
    id: 'catppuccin',
    name: 'Catppuccin',
    lightName: 'Catppuccin Latte',
    darkName: 'Catppuccin Mocha',
    light: {
      background: '#e6e9ef',
      sidebar: '#e6e9ef',
      card: '#eff1f5',
      foreground: '#4c4f69',
      mutedForeground: '#5c5f77',
      primary: '#7231c9',
      border: '#ccd0da',
      accent: '#dce0e8',
      destructive: '#c40f34',
      success: '#27701d',
      warning: '#94570b',
      info: '#1a64b5'
    },
    dark: {
      background: '#181825',
      sidebar: '#181825',
      card: '#1e1e2e',
      foreground: '#cdd6f4',
      mutedForeground: '#a6adc8',
      primary: '#cba6f7',
      border: '#313244',
      accent: '#313244',
      destructive: '#f38ba8',
      success: '#a6e3a1',
      warning: '#f9e2af',
      info: '#89b4fa'
    }
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    lightName: 'Tokyo Night Day',
    darkName: 'Tokyo Night',
    light: {
      background: '#d5d6db',
      sidebar: '#d5d6db',
      card: '#e6e7ed',
      foreground: '#343b58',
      mutedForeground: '#4d5473',
      primary: '#2952a3',
      border: '#c2c4ce',
      accent: '#cbccd6',
      destructive: '#8c2f44',
      success: '#386327',
      warning: '#755113',
      info: '#14606e'
    },
    dark: {
      background: '#16161e',
      sidebar: '#16161e',
      card: '#1a1b26',
      foreground: '#c0caf5',
      mutedForeground: '#9aa5ce',
      primary: '#7aa2f7',
      border: '#2f3549',
      accent: '#292e42',
      destructive: '#f7768e',
      success: '#9ece6a',
      warning: '#e0af68',
      info: '#7dcfff'
    }
  },
  {
    id: 'gruvbox',
    name: 'Gruvbox',
    lightName: 'Gruvbox Light',
    darkName: 'Gruvbox Dark',
    light: {
      background: '#ebdbb2',
      sidebar: '#ebdbb2',
      card: '#fbf1c7',
      foreground: '#3c3836',
      mutedForeground: '#595047',
      primary: '#af3a03',
      border: '#d5c4a1',
      accent: '#e2d0a5',
      destructive: '#9d0006',
      success: '#5e5b0b',
      warning: '#8c5407',
      info: '#076678'
    },
    dark: {
      background: '#1d2021',
      sidebar: '#1d2021',
      card: '#282828',
      foreground: '#ebdbb2',
      mutedForeground: '#bdae93',
      primary: '#fabd2f',
      border: '#3c3836',
      accent: '#3c3836',
      destructive: '#fc6b5a',
      success: '#b8bb26',
      warning: '#fe8019',
      info: '#83a598'
    }
  },
  {
    id: 'nord',
    name: 'Nord',
    lightName: 'Nord Light',
    darkName: 'Nord Dark',
    light: {
      background: '#e5e9f0',
      sidebar: '#e5e9f0',
      card: '#eceff4',
      foreground: '#2e3440',
      mutedForeground: '#4c566a',
      primary: '#3b638f',
      border: '#cfd6e3',
      accent: '#d8dee9',
      destructive: '#a33b45',
      success: '#45683b',
      warning: '#7d571a',
      info: '#31657d'
    },
    dark: {
      background: '#242933',
      sidebar: '#242933',
      card: '#2e3440',
      foreground: '#eceff4',
      mutedForeground: '#b8c2d4',
      primary: '#88c0d0',
      border: '#3b4252',
      accent: '#3b4252',
      destructive: '#ea939b',
      success: '#a3be8c',
      warning: '#ebcb8b',
      info: '#88c0d0'
    }
  },
  {
    id: 'rose-pine',
    name: 'Rosé Pine',
    lightName: 'Rosé Pine Dawn',
    darkName: 'Rosé Pine',
    light: {
      background: '#f2e9e1',
      sidebar: '#f2e9e1',
      card: '#faf4ed',
      foreground: '#575279',
      mutedForeground: '#686480',
      primary: '#9c445e',
      border: '#dfdad9',
      accent: '#ebe2db',
      destructive: '#a63854',
      success: '#286983',
      warning: '#8f5818',
      info: '#3f6a78'
    },
    dark: {
      background: '#191724',
      sidebar: '#191724',
      card: '#1f1d2e',
      foreground: '#e0def4',
      mutedForeground: '#a8a4c2',
      primary: '#ebbcba',
      border: '#312e47',
      accent: '#2a273f',
      destructive: '#eb6f92',
      success: '#9ccfd8',
      warning: '#f6c177',
      info: '#c4a7e7'
    }
  },
  {
    id: 'one',
    name: 'One',
    lightName: 'One Light',
    darkName: 'One Dark',
    light: {
      background: '#eaeaeb',
      sidebar: '#eaeaeb',
      card: '#fafafa',
      foreground: '#383a42',
      mutedForeground: '#595c66',
      primary: '#2c5fd4',
      border: '#d4d5d9',
      accent: '#dfe0e3',
      destructive: '#b53328',
      success: '#327538',
      warning: '#85580b',
      info: '#016f8d'
    },
    dark: {
      background: '#21252b',
      sidebar: '#21252b',
      card: '#282c34',
      foreground: '#dcdfe4',
      mutedForeground: '#9da5b4',
      primary: '#61afef',
      border: '#3a3f4b',
      accent: '#353b45',
      destructive: '#ea818a',
      success: '#98c379',
      warning: '#e5c07b',
      info: '#56b6c2'
    }
  }
] as const

export const BUILT_IN_THEME_BY_ID: Readonly<Record<BuiltInPaletteId, BuiltInThemeMeta>> =
  Object.fromEntries(BUILT_IN_THEMES.map((item) => [item.id, item])) as Record<BuiltInPaletteId, BuiltInThemeMeta>

export function isBuiltInPaletteId(value: unknown): value is BuiltInPaletteId {
  return typeof value === 'string' && BUILT_IN_SET.has(value)
}

export function isCustomPaletteId(value: unknown): value is CustomPaletteId {
  return typeof value === 'string' && CUSTOM_PALETTE_ID_RE.test(value)
}

export function isValidPaletteId(value: unknown): value is PaletteId {
  return isBuiltInPaletteId(value) || isCustomPaletteId(value)
}

export function parseBuiltInPalette(value: unknown): BuiltInPaletteId {
  return isBuiltInPaletteId(value) ? value : 'pig'
}

export function parsePaletteId(value: unknown): PaletteId {
  return isValidPaletteId(value) ? value : 'pig'
}

export function normalizeHexColor(value: string): string {
  return value.trim().toLowerCase()
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = normalizeHexColor(hex)
  return [
    parseInt(n.slice(1, 3), 16),
    parseInt(n.slice(3, 5), 16),
    parseInt(n.slice(5, 7), 16)
  ]
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  return `#${[clamp(r), clamp(g), clamp(b)].map((c) => c.toString(16).padStart(2, '0')).join('')}`
}

export function mixHex(a: string, b: string, weightB: number): string {
  const [ar, ag, ab] = hexToRgb(a)
  const [br, bg, bb] = hexToRgb(b)
  const t = Math.max(0, Math.min(1, weightB))
  return rgbToHex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t)
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

function pickReadableForeground(bg: string, darkColor = '#1c1d21', lightColor = '#fcfcfa'): string {
  return contrastRatio(bg, darkColor) >= contrastRatio(bg, lightColor) ? darkColor : lightColor
}

/** Move `color` toward `anchor` until it achieves at least `minRatio` contrast on all `surfaces`. */
function ensureContrastToward(color: string, anchor: string, surfaces: readonly string[], minRatio: number): string {
  const passes = (candidate: string) => surfaces.every((surface) => contrastRatio(candidate, surface) >= minRatio)
  if (passes(color)) return color
  for (let step = 1; step <= 20; step++) {
    const candidate = mixHex(color, anchor, step / 20)
    if (passes(candidate)) return candidate
  }
  return anchor
}

function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function slugifyThemeId(name: string, explicitId?: string): CustomPaletteId {
  if (explicitId !== undefined) {
    const trimmed = explicitId.trim().toLowerCase()
    const slug = trimmed.startsWith('custom:') ? trimmed.slice(7) : trimmed
    if (!CUSTOM_THEME_SLUG_RE.test(slug)) {
      throw new Error('Theme id must use lowercase letters, digits, and hyphens (1-48 chars)')
    }
    return `custom:${slug}`
  }
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
  const slug = ascii && CUSTOM_THEME_SLUG_RE.test(ascii) ? ascii : `theme-${fnv1aHex(name.trim())}`
  return `custom:${slug}`
}

function assertHex(value: unknown, field: string): string {
  if (typeof value !== 'string' || !HEX_COLOR_RE.test(value.trim())) {
    throw new Error(`Invalid hex color for "${field}": expected #rrggbb`)
  }
  return normalizeHexColor(value)
}

const VARIANT_ALLOWED_KEYS = new Set([
  'background', 'foreground', 'card', 'primary',
  'mutedForeground', 'border', 'input', 'sidebar', 'accent',
  'destructive', 'success', 'warning', 'info', 'tokens'
])

/** Derive a complete 78-token variant from the 4 required core colors plus any optional overrides. */
export function deriveThemeVariant(mode: ThemeMode, input: PigThemeVariantInput): CustomThemeVariant {
  const isLight = mode === 'light'
  const background = normalizeHexColor(input.background)
  const foreground = normalizeHexColor(input.foreground)
  const card = normalizeHexColor(input.card)
  const primary = normalizeHexColor(input.primary)

  const sidebar = input.sidebar ? normalizeHexColor(input.sidebar) : background
  const mutedForeground = input.mutedForeground
    ? normalizeHexColor(input.mutedForeground)
    : ensureContrastToward(mixHex(foreground, card, 0.34), foreground, [card, background], 4.6)
  const border = input.border ? normalizeHexColor(input.border) : mixHex(card, foreground, isLight ? 0.14 : 0.15)
  const inputColor = input.input ? normalizeHexColor(input.input) : mixHex(card, foreground, 0.26)
  const popover = mixHex(card, background, isLight ? 0.35 : 0.5)
  const secondary = mixHex(background, foreground, isLight ? 0.06 : 0.09)
  const muted = mixHex(card, background, isLight ? 0.6 : 0.7)
  const accent = input.accent
    ? normalizeHexColor(input.accent)
    : mixHex(background, foreground, isLight ? 0.07 : 0.11)
  const sidebarAccent = mixHex(sidebar, foreground, isLight ? 0.07 : 0.1)
  const sidebarBorder = mixHex(sidebar, foreground, isLight ? 0.13 : 0.14)

  const primaryForeground = pickReadableForeground(primary, isLight ? '#1c1d21' : background, '#fcfcfa')
  const destructive = input.destructive
    ? normalizeHexColor(input.destructive)
    : (isLight ? '#a8383b' : '#e38385')
  const destructiveForeground = pickReadableForeground(destructive, isLight ? '#1c1d21' : background, '#fcfcfa')
  const success = input.success
    ? normalizeHexColor(input.success)
    : (isLight ? '#2e6f40' : '#85c795')
  const warning = input.warning
    ? normalizeHexColor(input.warning)
    : (isLight ? '#825a14' : '#deb872')
  const info = input.info
    ? normalizeHexColor(input.info)
    : (isLight ? '#296387' : '#82b6d9')

  // Guarantee distinct, readable tab rail / active / hover surfaces that do not blend into `background`.
  let tabBar = mixHex(background, foreground, isLight ? 0.06 : 0.07)
  if (tabBar === background) tabBar = mixHex(background, isLight ? '#000000' : '#ffffff', 0.08)
  const tabActive = card
  let tabHover = mixHex(tabBar, foreground, isLight ? 0.07 : 0.09)
  if (tabHover === tabBar || tabHover === tabActive) {
    tabHover = mixHex(tabBar, foreground, isLight ? 0.13 : 0.15)
  }

  const composerBackground = mixHex(card, background, 0.75)
  const userMessageBackground = mixHex(mixHex(card, background, 0.55), primary, isLight ? 0.06 : 0.09)
  const selectionBackground = mixHex(card, primary, isLight ? 0.18 : 0.26)
  const selectionForeground = pickReadableForeground(selectionBackground, foreground, '#fcfcfa') === foreground
    ? foreground
    : pickReadableForeground(selectionBackground)
  const tintWeight = isLight ? 0.11 : 0.16
  const magenta = isLight ? '#7c4c7d' : '#cc8ec7'
  const cyan = isLight ? '#246d68' : '#7ec4bd'
  const orange = isLight ? '#8c5222' : '#d99b66'
  const brightShift = isLight ? '#000000' : '#ffffff'
  const brightWeight = isLight ? 0.08 : 0.16

  const tokens: Record<ThemeColorToken, string> = {
    background,
    foreground,
    card,
    'card-foreground': foreground,
    popover,
    'popover-foreground': foreground,
    primary,
    'primary-foreground': primaryForeground,
    secondary,
    'secondary-foreground': foreground,
    muted,
    'muted-foreground': mutedForeground,
    accent,
    'accent-foreground': foreground,
    destructive,
    'destructive-foreground': destructiveForeground,
    border,
    input: inputColor,
    ring: primary,
    sidebar,
    'sidebar-foreground': foreground,
    'sidebar-primary': primary,
    'sidebar-primary-foreground': primaryForeground,
    'sidebar-accent': sidebarAccent,
    'sidebar-accent-foreground': foreground,
    'sidebar-border': sidebarBorder,
    'sidebar-ring': primary,
    'chat-background': card,
    'composer-background': composerBackground,
    'tab-bar-background': tabBar,
    'tab-active-background': tabActive,
    'tab-hover-background': tabHover,
    'user-message-background': userMessageBackground,
    'user-message-foreground': foreground,
    link: primary,
    'selection-background': selectionBackground,
    'selection-foreground': selectionForeground,
    success,
    'success-background': mixHex(card, success, tintWeight),
    'subagent-completed-background': isLight ? '#009b45' : '#00a647',
    'subagent-completed-foreground': '#ffffff',
    'subagent-failed-background': '#dc2626',
    'subagent-failed-foreground': '#ffffff',
    warning,
    'warning-background': mixHex(card, warning, tintWeight),
    info,
    'info-background': mixHex(card, info, tintWeight),
    'destructive-background': mixHex(card, destructive, tintWeight),
    'code-background': card,
    'inline-code-background': muted,
    'code-foreground': foreground,
    'code-border': border,
    'chart-1': destructive,
    'chart-2': warning,
    'chart-3': success,
    'chart-4': info,
    'chart-5': magenta,
    'chart-6': cyan,
    'chart-7': orange,
    'terminal-foreground': foreground,
    'terminal-cursor': primary,
    'terminal-selection': selectionBackground,
    'terminal-black': isLight ? foreground : mixHex(background, foreground, 0.28),
    'terminal-red': destructive,
    'terminal-green': success,
    'terminal-yellow': warning,
    'terminal-blue': info,
    'terminal-magenta': magenta,
    'terminal-cyan': cyan,
    'terminal-white': isLight ? mutedForeground : mixHex(foreground, card, 0.14),
    'terminal-bright-black': mutedForeground,
    'terminal-bright-red': mixHex(destructive, brightShift, brightWeight),
    'terminal-bright-green': mixHex(success, brightShift, brightWeight),
    'terminal-bright-yellow': mixHex(warning, brightShift, brightWeight),
    'terminal-bright-blue': mixHex(info, brightShift, brightWeight),
    'terminal-bright-magenta': mixHex(magenta, brightShift, brightWeight),
    'terminal-bright-cyan': mixHex(cyan, brightShift, brightWeight),
    'terminal-bright-white': isLight ? mixHex(foreground, '#000000', 0.12) : mixHex(foreground, '#ffffff', 0.18)
  }

  if (input.tokens) {
    for (const [key, value] of Object.entries(input.tokens)) {
      if (value !== undefined && THEME_TOKEN_SET.has(key)) {
        tokens[key as ThemeColorToken] = normalizeHexColor(value)
      }
    }
  }

  return {
    tokens,
    preview: previewFromTokens(tokens)
  }
}

export function previewFromTokens(tokens: Record<ThemeColorToken, string>): ThemePreviewColors {
  return {
    background: tokens.background,
    sidebar: tokens.sidebar,
    card: tokens.card,
    foreground: tokens.foreground,
    mutedForeground: tokens['muted-foreground'],
    primary: tokens.primary,
    border: tokens.border,
    accent: tokens.accent,
    destructive: tokens.destructive,
    success: tokens.success,
    warning: tokens.warning,
    info: tokens.info
  }
}

function collectContrastWarnings(mode: ThemeMode, tokens: Record<ThemeColorToken, string>): ThemeContrastWarning[] {
  const checks: [string, string, string][] = [
    ['foreground / background', tokens.foreground, tokens.background],
    ['foreground / card', tokens.foreground, tokens.card],
    ['muted-foreground / card', tokens['muted-foreground'], tokens.card],
    ['primary-foreground / primary', tokens['primary-foreground'], tokens.primary]
  ]
  const warnings: ThemeContrastWarning[] = []
  for (const [pair, a, b] of checks) {
    const ratio = contrastRatio(a, b)
    if (ratio < 4.5) warnings.push({ mode, pair, ratio: Math.round(ratio * 100) / 100 })
  }
  return warnings
}

function parseVariantInput(raw: unknown, mode: ThemeMode): PigThemeVariantInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Theme "${mode}" must be a JSON object`)
  }
  const obj = raw as Record<string, unknown>
  for (const key of Object.keys(obj)) {
    if (!VARIANT_ALLOWED_KEYS.has(key)) {
      throw new Error(`Unknown field "${mode}.${key}" in Pig theme JSON`)
    }
  }
  const parsed: PigThemeVariantInput = {
    background: assertHex(obj.background, `${mode}.background`),
    foreground: assertHex(obj.foreground, `${mode}.foreground`),
    card: assertHex(obj.card, `${mode}.card`),
    primary: assertHex(obj.primary, `${mode}.primary`)
  }
  for (const key of ['mutedForeground', 'border', 'input', 'sidebar', 'accent', 'destructive', 'success', 'warning', 'info'] as const) {
    if (obj[key] !== undefined) parsed[key] = assertHex(obj[key], `${mode}.${key}`)
  }
  if (obj.tokens !== undefined) {
    if (!obj.tokens || typeof obj.tokens !== 'object' || Array.isArray(obj.tokens)) {
      throw new Error(`Field "${mode}.tokens" must be an object`)
    }
    const tokens: Partial<Record<ThemeColorToken, string>> = {}
    for (const [tokenKey, tokenVal] of Object.entries(obj.tokens as Record<string, unknown>)) {
      if (!THEME_TOKEN_SET.has(tokenKey)) {
        throw new Error(`Unsupported theme token "${mode}.tokens.${tokenKey}"`)
      }
      tokens[tokenKey as ThemeColorToken] = assertHex(tokenVal, `${mode}.tokens.${tokenKey}`)
    }
    parsed.tokens = tokens
  }
  return parsed
}

const TOP_LEVEL_KEYS = new Set(['schemaVersion', 'id', 'name', 'author', 'description', 'light', 'dark'])

/** Strictly validate and normalize a Pig JSON theme document (string or parsed object). */
export function parsePigThemeJson(input: string | unknown): ParsedPigTheme {
  let raw: unknown = input
  if (typeof input === 'string') {
    if (input.length > MAX_THEME_JSON_BYTES) {
      throw new Error('Theme JSON exceeds the 256 KB size limit')
    }
    try {
      raw = JSON.parse(input)
    } catch (error) {
      throw new Error(`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Theme document must be a JSON object')
  }
  const doc = raw as Record<string, unknown>
  for (const key of Object.keys(doc)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      throw new Error(`Unknown field "${key}" in Pig theme JSON`)
    }
  }
  if (doc.schemaVersion !== 1) {
    throw new Error('Unsupported or missing "schemaVersion" (expected 1)')
  }
  if (typeof doc.name !== 'string' || !doc.name.trim() || doc.name.trim().length > 64) {
    throw new Error('Theme "name" must be a non-empty string (up to 64 characters)')
  }
  const name = doc.name.trim()
  if (doc.id !== undefined && typeof doc.id !== 'string') {
    throw new Error('Theme "id" must be a string')
  }
  const id = slugifyThemeId(name, doc.id as string | undefined)
  let author: string | undefined
  if (doc.author !== undefined) {
    if (typeof doc.author !== 'string' || doc.author.trim().length > 64) {
      throw new Error('Theme "author" must be a string up to 64 characters')
    }
    if (doc.author.trim()) author = doc.author.trim()
  }
  let description: string | undefined
  if (doc.description !== undefined) {
    if (typeof doc.description !== 'string' || doc.description.trim().length > 200) {
      throw new Error('Theme "description" must be a string up to 200 characters')
    }
    if (doc.description.trim()) description = doc.description.trim()
  }
  if (doc.light === undefined && doc.dark === undefined) {
    throw new Error('Theme must define at least one of "light" or "dark"')
  }
  const light = doc.light !== undefined ? deriveThemeVariant('light', parseVariantInput(doc.light, 'light')) : undefined
  const dark = doc.dark !== undefined ? deriveThemeVariant('dark', parseVariantInput(doc.dark, 'dark')) : undefined
  const warnings = [
    ...(light ? collectContrastWarnings('light', light.tokens) : []),
    ...(dark ? collectContrastWarnings('dark', dark.tokens) : [])
  ]
  return {
    id,
    name,
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
    ...(light ? { light } : {}),
    ...(dark ? { dark } : {}),
    warnings
  }
}

/** Validate a persisted `CustomThemeRecord` loaded from disk without mutating or guessing missing fields. */
export function validateStoredCustomTheme(raw: unknown): CustomThemeRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid custom theme record')
  }
  const rec = raw as Record<string, unknown>
  if (!isCustomPaletteId(rec.id)) throw new Error('Invalid custom theme id')
  if (typeof rec.name !== 'string' || !rec.name.trim() || rec.name.trim().length > 64) {
    throw new Error('Invalid custom theme name')
  }
  const validateVariant = (value: unknown, mode: ThemeMode): CustomThemeVariant | undefined => {
    if (value === undefined) return undefined
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${mode} variant`)
    const tokensRaw = (value as Record<string, unknown>).tokens
    if (!tokensRaw || typeof tokensRaw !== 'object' || Array.isArray(tokensRaw)) throw new Error(`Invalid ${mode} tokens`)
    const tokens = {} as Record<ThemeColorToken, string>
    for (const token of THEME_COLOR_TOKENS) {
      tokens[token] = assertHex((tokensRaw as Record<string, unknown>)[token], `${mode}.tokens.${token}`)
    }
    return { tokens, preview: previewFromTokens(tokens) }
  }
  const light = validateVariant(rec.light, 'light')
  const dark = validateVariant(rec.dark, 'dark')
  if (!light && !dark) throw new Error(`Custom theme "${rec.id}" has neither light nor dark variant`)
  const updatedAt = typeof rec.updatedAt === 'string' && rec.updatedAt ? rec.updatedAt : new Date(0).toISOString()
  return {
    id: rec.id,
    name: rec.name.trim(),
    ...(typeof rec.author === 'string' && rec.author.trim() ? { author: rec.author.trim().slice(0, 64) } : {}),
    ...(typeof rec.description === 'string' && rec.description.trim() ? { description: rec.description.trim().slice(0, 200) } : {}),
    ...(light ? { light } : {}),
    ...(dark ? { dark } : {}),
    updatedAt
  }
}

/** Compile validated custom themes into strict CSS rules using only allowlisted #rrggbb values. */
export function compileCustomThemesCss(themes: readonly CustomThemeRecord[]): string {
  const blocks: string[] = []
  for (const theme of themes) {
    if (!isCustomPaletteId(theme.id)) continue
    const emit = (selector: string, tokens: Record<ThemeColorToken, string>) => {
      const lines: string[] = []
      for (const token of THEME_COLOR_TOKENS) {
        const value = tokens[token]
        if (!HEX_COLOR_RE.test(value)) continue
        lines.push(`  --${token}: ${value.toLowerCase()};`)
      }
      const inputHex = tokens.input.toLowerCase()
      const dotHex = tokens['muted-foreground'].toLowerCase()
      lines.push(`  --composer-input-background: color-mix(in srgb, ${inputHex} 30%, transparent);`)
      lines.push(`  --dot-base: color-mix(in srgb, ${dotHex} 15%, transparent);`)
      blocks.push(`${selector} {\n${lines.join('\n')}\n}`)
    }
    if (theme.light) emit(`html[data-palette='${theme.id}']`, theme.light.tokens)
    if (theme.dark) emit(`html.dark[data-palette='${theme.id}']`, theme.dark.tokens)
  }
  return blocks.join('\n\n')
}

export function customThemeToDocument(theme: CustomThemeRecord): PigThemeDocument {
  const variantToInput = (variant: CustomThemeVariant): PigThemeVariantInput => ({
    background: variant.tokens.background,
    foreground: variant.tokens.foreground,
    card: variant.tokens.card,
    primary: variant.tokens.primary,
    mutedForeground: variant.tokens['muted-foreground'],
    border: variant.tokens.border,
    input: variant.tokens.input,
    sidebar: variant.tokens.sidebar,
    accent: variant.tokens.accent,
    destructive: variant.tokens.destructive,
    success: variant.tokens.success,
    warning: variant.tokens.warning,
    info: variant.tokens.info,
    tokens: { ...variant.tokens }
  })
  return {
    schemaVersion: 1,
    id: theme.id.slice(7),
    name: theme.name,
    ...(theme.author ? { author: theme.author } : {}),
    ...(theme.description ? { description: theme.description } : {}),
    ...(theme.light ? { light: variantToInput(theme.light) } : {}),
    ...(theme.dark ? { dark: variantToInput(theme.dark) } : {})
  }
}

/** Minimal starter template showing the 4 required colors and optional overrides. */
export function createStarterThemeTemplate(): PigThemeDocument {
  return {
    schemaVersion: 1,
    id: 'ocean-breeze',
    name: 'Ocean Breeze',
    description: 'Custom Pig theme template — edit the 4 core colors or add fine-grained tokens.',
    light: {
      background: '#e6eef5',
      foreground: '#1e293b',
      card: '#f8fafc',
      primary: '#0369a1',
      mutedForeground: '#475569',
      border: '#cbd5e1',
      destructive: '#b91c1c',
      success: '#15803d',
      warning: '#92400e',
      info: '#0369a1'
    },
    dark: {
      background: '#0f172a',
      foreground: '#e2e8f0',
      card: '#1e293b',
      primary: '#38bdf8',
      mutedForeground: '#94a3b8',
      border: '#334155',
      destructive: '#f87171',
      success: '#4ade80',
      warning: '#fbbf24',
      info: '#38bdf8'
    }
  }
}

export function themeSupportsMode(
  id: PaletteId,
  mode: ThemeMode,
  customThemes: readonly CustomThemeRecord[]
): boolean {
  if (isBuiltInPaletteId(id)) return true
  const found = customThemes.find((theme) => theme.id === id)
  return Boolean(found && (mode === 'light' ? found.light : found.dark))
}

export function resolvePaletteForMode(
  id: unknown,
  mode: ThemeMode,
  customThemes: readonly CustomThemeRecord[]
): PaletteId {
  if (isBuiltInPaletteId(id)) return id
  if (isCustomPaletteId(id) && themeSupportsMode(id, mode, customThemes)) return id
  return 'pig'
}

export function resolveThemePreview(
  id: PaletteId,
  mode: ThemeMode,
  customThemes: readonly CustomThemeRecord[] = []
): ThemePreviewColors {
  if (isBuiltInPaletteId(id)) return BUILT_IN_THEME_BY_ID[id][mode]
  const found = customThemes.find((theme) => theme.id === id)
  const variant = mode === 'light' ? found?.light : found?.dark
  return variant ? variant.preview : BUILT_IN_THEME_BY_ID.pig[mode]
}
