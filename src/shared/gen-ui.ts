/**
 * Shared contract, validation, formatting, and live streaming helpers for the `show_widget` tool.
 * Supports sandboxed HTML/CSS/SVG/JS widgets, native inline form fields, and allowlisted Pig actions.
 */

export const GEN_UI_TOOL_NAME = 'show_widget' as const
export const GEN_UI_NAMESPACE = 'ui' as const

export const GEN_UI_SETTINGS_SECTIONS = [
  'general', 'bot', 'persona-memory', 'shortcuts', 'theme', 'providers', 'mcp', 'skills', 'permissions'
] as const
export type GenUiSettingsSection = (typeof GEN_UI_SETTINGS_SECTIONS)[number]
export const GEN_UI_SETTINGS_SUBTARGETS = ['review', 'web', 'subagents'] as const
export type GenUiSettingsSubtarget = (typeof GEN_UI_SETTINGS_SUBTARGETS)[number]
export interface GenUiSettingsTarget { section: GenUiSettingsSection; subtarget?: GenUiSettingsSubtarget }

export const GEN_UI_CARD_TONES = ['default', 'info', 'success', 'warning'] as const
export type GenUiCardTone = (typeof GEN_UI_CARD_TONES)[number]
export const GEN_UI_ACTION_VARIANTS = ['default', 'outline', 'secondary'] as const
export type GenUiActionVariant = (typeof GEN_UI_ACTION_VARIANTS)[number]

export interface GenUiChoiceOption { value: string; label: string; description?: string; badge?: string; swatch?: string }
interface GenUiFieldBase { name: string; label: string; description?: string }

export type GenUiField =
  | (GenUiFieldBase & { type: 'choice'; required?: boolean; defaultValue?: string; options: GenUiChoiceOption[] })
  | (GenUiFieldBase & { type: 'multi_choice'; minSelected?: number; maxSelected?: number; defaultValue?: string[]; options: GenUiChoiceOption[] })
  | (GenUiFieldBase & { type: 'select'; placeholder?: string; required?: boolean; defaultValue?: string; options: GenUiChoiceOption[] })
  | (GenUiFieldBase & { type: 'text'; placeholder?: string; defaultValue?: string; required?: boolean; maxLength?: number })
  | (GenUiFieldBase & { type: 'textarea'; placeholder?: string; defaultValue?: string; required?: boolean; maxLength?: number; rows?: number })
  | (GenUiFieldBase & { type: 'switch'; defaultValue?: boolean })
  | (GenUiFieldBase & { type: 'slider'; min: number; max: number; step?: number; unit?: string; defaultValue?: number })
  | (GenUiFieldBase & { type: 'color'; defaultValue?: string; presets?: string[] })

export type GenUiFieldValue = string | string[] | boolean | number
export type GenUiAction =
  | ({ type: 'open_settings'; label: string; variant?: GenUiActionVariant } & GenUiSettingsTarget)
  | { type: 'copy_text' | 'fill_prompt'; label: string; text: string; variant?: GenUiActionVariant }

export interface GenUiSpec {
  title: string; description?: string; tone?: GenUiCardTone; html?: string; height?: number
  fields?: GenUiField[]; submitLabel?: string; actions?: GenUiAction[]
}

export const GEN_UI_CARD_MARKER = 'pig:gen-ui-card' as const
export interface GenUiTurnCard { marker: typeof GEN_UI_CARD_MARKER; version: 1; id: string; spec: GenUiSpec }
export interface GenUiPendingCard { id: string; title?: string; description?: string; height?: number; kind: 'html' | 'form' | 'card'; createdAt?: number }
export interface GenUiFormSummaryRow { name: string; label: string; displayValue: string; rawValue: GenUiFieldValue }
export type GenUiSurface = 'session' | 'bot'
export interface GenUiToolResult { ok: boolean; id: string; rendered: boolean; error?: string; card?: GenUiTurnCard }
export interface GenUiAgentHost { render(sessionId: string, spec: GenUiSpec, instance?: object): Promise<GenUiToolResult> }
export interface GenUiFormatLabels { boolOn?: string; boolOff?: string }

export const GEN_UI_LIMITS = {
  maxTitle: 160, maxDescription: 800, maxLabel: 120, maxButtonLabel: 48, maxFields: 12, maxOptions: 40,
  maxOptionValue: 120, maxTextLength: 4000, defaultTextLength: 500, defaultTextareaLength: 4000,
  maxActions: 4, maxColorPresets: 16, maxPromptFillLength: 2000, maxHtmlChars: 65_536,
  minHtmlHeight: 80, maxHtmlHeight: 900, defaultHtmlHeight: 280, maxWidgetStateChars: 16_384, maxWidgetSummaryChars: 600
} as const

export const GEN_UI_DEFAULT_COLOR = '#3b82f6'
export const GEN_UI_HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/
const FIELD_NAME_RE = /^[a-zA-Z0-9_.-]{1,64}$/

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const inList = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v)
function fail(msg: string): never { throw new Error(msg) }
const compact = <T extends Record<string, unknown>>(obj: T): T =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T

function strField(v: unknown, max: number, name: string, required: true): string
function strField(v: unknown, max: number, name: string, required?: false): string | undefined
function strField(v: unknown, max: number, name: string, required = false): string | undefined {
  if (v === undefined && !required) return undefined
  if (typeof v !== 'string') fail(`${name} must be a string`)
  const s = v.trim()
  if (!s) return required ? fail(`${name} must not be empty`) : undefined
  if (s.length > max) fail(`${name} exceeds ${max} characters`)
  return s
}

function optInt(v: unknown, min: number, max: number, name: string): number | undefined {
  if (v === undefined) return undefined
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) fail(`${name} must be an integer between ${min} and ${max}`)
  return v
}

export function normalizeGenUiHexColor(v: unknown, name = 'color'): string {
  if (typeof v !== 'string' || !GEN_UI_HEX_COLOR_RE.test(v.trim())) fail(`${name} must match #rrggbb`)
  return v.trim().toLowerCase()
}

export function parseGenUiSettingsTarget(section: unknown, subtarget: unknown, path = 'settings'): GenUiSettingsTarget {
  if (!inList(GEN_UI_SETTINGS_SECTIONS, section)) fail(`${path}.section is unsupported`)
  if (subtarget === undefined) return { section }
  if (section !== 'general' || !inList(GEN_UI_SETTINGS_SUBTARGETS, subtarget)) fail(`${path}.subtarget is only valid for section "general"`)
  return { section, subtarget }
}

function normalizeAction(raw: unknown, path: string): GenUiAction {
  if (!isRecord(raw)) fail(`${path} must be an object`)
  const label = strField(raw.label, GEN_UI_LIMITS.maxButtonLabel, `${path}.label`, true)
  const variant = raw.variant === undefined ? undefined : inList(GEN_UI_ACTION_VARIANTS, raw.variant) ? raw.variant : fail(`${path}.variant is invalid`)
  if (raw.type === 'open_settings') return compact({ type: 'open_settings' as const, label, ...parseGenUiSettingsTarget(raw.section, raw.subtarget, path), variant })
  if (raw.type === 'copy_text' || raw.type === 'fill_prompt') {
    const type: 'copy_text' | 'fill_prompt' = raw.type
    return compact({ type, label, text: strField(raw.text, type === 'copy_text' ? GEN_UI_LIMITS.maxTextLength : GEN_UI_LIMITS.maxPromptFillLength, `${path}.text`, true), variant })
  }
  fail(`${path}.type is unsupported`)
}

function normalizeOptions(raw: unknown, path: string): GenUiChoiceOption[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > GEN_UI_LIMITS.maxOptions) fail(`${path}.options must have 1 to ${GEN_UI_LIMITS.maxOptions} choices`)
  const seen = new Set<string>()
  return raw.map((item, i) => {
    const p = `${path}.options[${i}]`
    if (!isRecord(item)) fail(`${p} must be an object`)
    const value = strField(item.value, GEN_UI_LIMITS.maxOptionValue, `${p}.value`, true)
    if (seen.has(value)) fail(`${path}.options has duplicate value "${value}"`)
    seen.add(value)
    return compact({
      value, label: strField(item.label, GEN_UI_LIMITS.maxLabel, `${p}.label`, true),
      description: strField(item.description, 240, `${p}.description`),
      badge: strField(item.badge, 32, `${p}.badge`),
      swatch: item.swatch !== undefined ? normalizeGenUiHexColor(item.swatch, `${p}.swatch`) : undefined
    })
  })
}

function normalizeField(raw: unknown, index: number, seen: Set<string>): GenUiField {
  const path = `fields[${index}]`
  if (!isRecord(raw)) fail(`${path} must be an object`)
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!FIELD_NAME_RE.test(name)) fail(`${path}.name is invalid`)
  if (seen.has(name)) fail(`Duplicate field name "${name}"`)
  seen.add(name)
  const base: GenUiFieldBase = compact({ name, label: strField(raw.label, GEN_UI_LIMITS.maxLabel, `${path}.label`, true), description: strField(raw.description, 320, `${path}.description`) })

  if (raw.type === 'choice' || raw.type === 'select') {
    const options = normalizeOptions(raw.options, path)
    const defaultValue = raw.defaultValue === undefined ? undefined : typeof raw.defaultValue === 'string' && options.some((o) => o.value === raw.defaultValue) ? raw.defaultValue : fail(`${path}.defaultValue must match an option`)
    return compact({ ...base, type: raw.type, required: raw.required === undefined ? true : Boolean(raw.required), options, placeholder: raw.type === 'select' ? strField(raw.placeholder, 120, `${path}.placeholder`) : undefined, defaultValue }) as GenUiField
  }
  if (raw.type === 'multi_choice') {
    const options = normalizeOptions(raw.options, path), optSet = new Set(options.map((o) => o.value))
    const minSelected = optInt(raw.minSelected, 0, options.length, `${path}.minSelected`)
    const maxSelected = optInt(raw.maxSelected, 1, GEN_UI_LIMITS.maxOptions, `${path}.maxSelected`)
    if (minSelected !== undefined && maxSelected !== undefined && minSelected > maxSelected) fail(`${path}.minSelected cannot exceed maxSelected`)
    const defaultValue = raw.defaultValue === undefined ? undefined : Array.isArray(raw.defaultValue) && raw.defaultValue.every((x): x is string => typeof x === 'string' && optSet.has(x)) ? [...new Set(raw.defaultValue)] : fail(`${path}.defaultValue contains invalid options`)
    return compact({ ...base, type: 'multi_choice' as const, options, minSelected, maxSelected, defaultValue })
  }
  if (raw.type === 'text' || raw.type === 'textarea') {
    const maxLength = optInt(raw.maxLength, 1, GEN_UI_LIMITS.maxTextLength, `${path}.maxLength`) ?? (raw.type === 'textarea' ? GEN_UI_LIMITS.defaultTextareaLength : GEN_UI_LIMITS.defaultTextLength)
    const defaultValue = raw.defaultValue === undefined ? undefined : typeof raw.defaultValue === 'string' && raw.defaultValue.length <= maxLength ? raw.defaultValue : fail(`${path}.defaultValue is invalid`)
    return compact({ ...base, type: raw.type, maxLength, rows: raw.type === 'textarea' ? optInt(raw.rows, 2, 12, `${path}.rows`) : undefined, defaultValue, placeholder: strField(raw.placeholder, 160, `${path}.placeholder`), required: raw.required === true ? true : undefined }) as GenUiField
  }
  if (raw.type === 'switch') {
    if (raw.defaultValue !== undefined && typeof raw.defaultValue !== 'boolean') fail(`${path}.defaultValue must be a boolean`)
    return { ...base, type: 'switch', defaultValue: raw.defaultValue ?? false }
  }
  if (raw.type === 'slider') {
    if (typeof raw.min !== 'number' || !Number.isFinite(raw.min) || typeof raw.max !== 'number' || !Number.isFinite(raw.max) || raw.min >= raw.max) fail(`${path}.min must be strictly less than max`)
    const step = raw.step === undefined ? undefined : typeof raw.step === 'number' && Number.isFinite(raw.step) && raw.step > 0 ? raw.step : fail(`${path}.step must be positive`)
    const defaultValue = raw.defaultValue === undefined ? undefined : typeof raw.defaultValue === 'number' && Number.isFinite(raw.defaultValue) && raw.defaultValue >= raw.min && raw.defaultValue <= raw.max ? raw.defaultValue : fail(`${path}.defaultValue must be between min and max`)
    return compact({ ...base, type: 'slider' as const, min: raw.min, max: raw.max, step, unit: strField(raw.unit, 24, `${path}.unit`), defaultValue })
  }
  if (raw.type === 'color') {
    const presets = raw.presets === undefined ? undefined : !Array.isArray(raw.presets) || raw.presets.length > GEN_UI_LIMITS.maxColorPresets ? fail(`${path}.presets exceeds ${GEN_UI_LIMITS.maxColorPresets} colors`) : [...new Set(raw.presets.map((c, i) => normalizeGenUiHexColor(c, `${path}.presets[${i}]`)))]
    return compact({ ...base, type: 'color' as const, defaultValue: raw.defaultValue !== undefined ? normalizeGenUiHexColor(raw.defaultValue, `${path}.defaultValue`) : undefined, presets: presets?.length ? presets : undefined })
  }
  fail(`${path}.type is unsupported`)
}

export function validateAndNormalizeGenUiSpec(raw: unknown): GenUiSpec {
  if (!isRecord(raw)) fail('Gen UI spec must be an object')
  const title = strField(raw.title, GEN_UI_LIMITS.maxTitle, 'title', true)
  const html = strField(raw.html, GEN_UI_LIMITS.maxHtmlChars, 'html')
  const height = raw.height === undefined ? undefined : typeof raw.height === 'number' && Number.isFinite(raw.height) && raw.height >= GEN_UI_LIMITS.minHtmlHeight && raw.height <= GEN_UI_LIMITS.maxHtmlHeight ? Math.round(raw.height) : fail(`height must be between ${GEN_UI_LIMITS.minHtmlHeight} and ${GEN_UI_LIMITS.maxHtmlHeight}`)
  const tone = raw.tone === undefined ? undefined : inList(GEN_UI_CARD_TONES, raw.tone) ? raw.tone : fail('tone is invalid')
  const seen = new Set<string>()
  const fields = raw.fields === undefined ? undefined : !Array.isArray(raw.fields) || raw.fields.length > GEN_UI_LIMITS.maxFields ? fail(`fields accepts at most ${GEN_UI_LIMITS.maxFields} items`) : raw.fields.length ? raw.fields.map((f, i) => normalizeField(f, i, seen)) : undefined
  const actions = raw.actions === undefined ? undefined : !Array.isArray(raw.actions) || raw.actions.length > GEN_UI_LIMITS.maxActions ? fail(`actions accepts at most ${GEN_UI_LIMITS.maxActions} items`) : raw.actions.length ? raw.actions.map((a, i) => normalizeAction(a, `actions[${i}]`)) : undefined
  if (!html && !fields?.length && !actions?.length) fail('Gen UI spec must include at least one of html, fields, or actions')
  return compact({ title, description: strField(raw.description, GEN_UI_LIMITS.maxDescription, 'description'), tone, html, height, fields, submitLabel: strField(raw.submitLabel, GEN_UI_LIMITS.maxButtonLabel, 'submitLabel'), actions })
}

export const initialFormValues = (fields: readonly GenUiField[]): Record<string, GenUiFieldValue> =>
  Object.fromEntries(fields.map((f) => [f.name, f.type === 'multi_choice' ? [...(f.defaultValue ?? [])] : f.type === 'switch' ? (f.defaultValue ?? false) : f.type === 'slider' ? (f.defaultValue ?? f.min) : f.type === 'color' ? (f.defaultValue ?? f.presets?.[0] ?? GEN_UI_DEFAULT_COLOR) : (f.defaultValue ?? '')]))

const optText = (o: GenUiChoiceOption) => (o.label === o.value ? o.label : `${o.label} (${o.value})`)

export function validateFormSubmission(
  fields: readonly GenUiField[],
  rawValues: Record<string, GenUiFieldValue>
): { ok: true; values: Record<string, GenUiFieldValue>; summary: GenUiFormSummaryRow[] } | { ok: false; error: string; code?: 'invalid_color' } {
  const values: Record<string, GenUiFieldValue> = {}, summary: GenUiFormSummaryRow[] = []
  const push = (f: GenUiField, rawValue: GenUiFieldValue, displayValue: string) => { values[f.name] = rawValue; summary.push({ name: f.name, label: f.label, displayValue, rawValue }) }
  const bad = (f: GenUiField, msg: string, code?: 'invalid_color') => ({ ok: false as const, error: `Field "${f.label}" ${msg}`, ...(code ? { code } : {}) })
  for (const f of fields) {
    const raw = rawValues[f.name]
    if (f.type === 'choice' || f.type === 'select') {
      const v = typeof raw === 'string' ? raw : ''
      if (!v) { if (f.required !== false) return bad(f, 'is required'); push(f, '', '') }
      else { const opt = f.options.find((o) => o.value === v); if (!opt) return bad(f, 'has an invalid choice'); push(f, opt.value, optText(opt)) }
    } else if (f.type === 'multi_choice') {
      const map = new Map(f.options.map((o) => [o.value, o])), list = Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === 'string' && map.has(x)))] : []
      if (list.length < (f.minSelected ?? 0)) return bad(f, `requires at least ${f.minSelected} selection(s)`)
      if (list.length > (f.maxSelected ?? f.options.length)) return bad(f, `allows at most ${f.maxSelected} selection(s)`)
      push(f, list, list.map((v) => optText(map.get(v)!)).join(', '))
    } else if (f.type === 'text' || f.type === 'textarea') {
      const v = typeof raw === 'string' ? raw : '', max = f.maxLength ?? (f.type === 'textarea' ? GEN_UI_LIMITS.defaultTextareaLength : GEN_UI_LIMITS.defaultTextLength)
      if (v.length > max) return bad(f, `exceeds ${max} characters`)
      if (f.required && !v.trim()) return bad(f, 'is required')
      push(f, v, v.trim())
    } else if (f.type === 'switch') {
      push(f, Boolean(raw), String(Boolean(raw)))
    } else if (f.type === 'slider') {
      if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < f.min || raw > f.max) return bad(f, `must be between ${f.min} and ${f.max}`)
      push(f, raw, f.unit ? `${raw}${f.unit}` : String(raw))
    } else if (f.type === 'color') {
      if (typeof raw !== 'string' || !GEN_UI_HEX_COLOR_RE.test(raw.trim())) return bad(f, 'expects a #rrggbb color', 'invalid_color')
      const hex = raw.trim().toLowerCase(); push(f, hex, hex)
    }
  }
  return { ok: true, values, summary }
}

const scalarText = (v: unknown, labels?: GenUiFormatLabels): string | null =>
  typeof v === 'string' ? v.trim() || null : typeof v === 'number' ? (Number.isFinite(v) ? String(v) : null) : typeof v === 'boolean' ? (v ? (labels?.boolOn ?? 'On') : (labels?.boolOff ?? 'Off')) : null

const coveredBySummary = (lower: string, raw: unknown): boolean =>
  raw == null || typeof raw === 'boolean' ? true : typeof raw === 'string' ? (!raw.trim() || lower.includes(raw.trim().toLowerCase())) : typeof raw === 'number' ? lower.includes(String(raw)) : Array.isArray(raw) && raw.every((i) => coveredBySummary(lower, i))

function collectState(v: unknown, labels: GenUiFormatLabels | undefined, prefix = '', depth = 0, out: Array<{ key: string; text: string; raw: unknown }> = []) {
  if (out.length >= 24 || v == null) return out
  const s = scalarText(v, labels)
  if (s !== null) return out.push({ key: prefix, text: s, raw: v }), out
  if (Array.isArray(v)) {
    const items = v.map((x) => scalarText(x, labels)).filter((x): x is string => x !== null)
    if (items.length === v.length && items.length) out.push({ key: prefix, text: items.join(', '), raw: v })
    else if (depth < 2) v.forEach((x, i) => collectState(x, labels, prefix ? `${prefix}[${i + 1}]` : `#${i + 1}`, depth + 1, out))
  } else if (isRecord(v) && depth < 3) {
    for (const [k, val] of Object.entries(v)) { if (out.length >= 24) break; collectState(val, labels, prefix ? `${prefix}.${k}` : k, depth + 1, out) }
  }
  return out
}

const formatLines = (title: string, rows: ReadonlyArray<{ key: string; text: string }>, head = '') => {
  const prefix = `「${title}」${head}`
  if (!rows.length) return prefix
  if (!head && rows.length === 1) return `${prefix}${rows[0]!.key ? `${rows[0]!.key}：` : ''}${rows[0]!.text}`
  return [prefix, ...rows.map((r) => `- ${r.key ? `${r.key}：` : ''}${r.text}`)].join('\n')
}

export const formatGenUiFormMessage = (title: string, summary: readonly GenUiFormSummaryRow[], labels?: GenUiFormatLabels) =>
  formatLines(title, summary.map((r) => ({ key: r.label, text: typeof r.rawValue === 'boolean' ? scalarText(r.rawValue, labels)! : r.displayValue.trim() })).filter((r) => r.text))

export function formatGenUiWidgetMessage(title: string, payload: { state?: unknown; summary?: string }, labels?: GenUiFormatLabels): string {
  const summary = payload.summary?.trim().slice(0, GEN_UI_LIMITS.maxWidgetSummaryChars) ?? ''
  const entries = payload.state !== undefined ? collectState(payload.state, labels) : []
  return summary ? formatLines(title, entries.filter((e) => e.key && !coveredBySummary(summary.toLowerCase(), e.raw)), summary) : formatLines(title, entries)
}

const validHeight = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= GEN_UI_LIMITS.minHtmlHeight && n <= GEN_UI_LIMITS.maxHtmlHeight ? Math.round(n) : undefined

function extractCodeField(snippet: string, key: string, max: number): string | undefined {
  const m = snippet.match(new RegExp(`(?:^|[,{\\s])${key}\\s*:\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|'((?:[^'\\\\]|\\\\.)*)'|\`((?:[^\`\\\\]|\\\\.)*)\`)`))
  const raw = m?.[1] ?? m?.[2] ?? m?.[3]
  return raw ? raw.replace(/\\n/g, ' ').replace(/\\(['"`\\])/g, '$1').trim().slice(0, max) || undefined : undefined
}

export function extractGenUiPendingFromToolCall(id: string, toolName: string, args: Record<string, unknown> | undefined): GenUiPendingCard | null {
  if (!id) return null
  if (toolName === GEN_UI_TOOL_NAME) {
    const kind: GenUiPendingCard['kind'] = typeof args?.html === 'string' ? 'html' : Array.isArray(args?.fields) && args.fields.length ? 'form' : 'card'
    return compact({ id, kind, height: validHeight(args?.height), title: typeof args?.title === 'string' ? args.title.trim().slice(0, GEN_UI_LIMITS.maxTitle) || undefined : undefined, description: typeof args?.description === 'string' ? args.description.trim().slice(0, GEN_UI_LIMITS.maxDescription) || undefined : undefined })
  }
  if (toolName !== 'codemode') return null
  const code = typeof args?.code === 'string' ? args.code : '', idx = Math.max(code.lastIndexOf(`${GEN_UI_TOOL_NAME}(`), code.lastIndexOf(`['${GEN_UI_TOOL_NAME}']`), code.lastIndexOf(`["${GEN_UI_TOOL_NAME}"]`))
  if (idx < 0) return null
  const snippet = code.slice(idx), hm = snippet.match(/(?:^|[,\s{])height\s*:\s*(\d{2,4})\b/)
  const kind: GenUiPendingCard['kind'] = /(?:^|[,\s{])html\s*:/.test(snippet) ? 'html' : /(?:^|[,\s{])fields\s*:/.test(snippet) ? 'form' : 'card'
  return compact({ id, kind, height: validHeight(hm ? Number.parseInt(hm[1]!, 10) : NaN), title: extractCodeField(snippet, 'title', GEN_UI_LIMITS.maxTitle), description: extractCodeField(snippet, 'description', GEN_UI_LIMITS.maxDescription) })
}

export function parseGenUiTurnCard(raw: unknown): GenUiTurnCard | null {
  if (!isRecord(raw) || raw.marker !== GEN_UI_CARD_MARKER || raw.version !== 1 || typeof raw.id !== 'string' || !raw.id.trim() || !raw.spec) return null
  try { return { marker: GEN_UI_CARD_MARKER, version: 1, id: raw.id, spec: validateAndNormalizeGenUiSpec(raw.spec) } } catch { return null }
}

export function extractGenUiTurnCardsFromToolResult(toolName: string | undefined, details: unknown): GenUiTurnCard[] {
  if (toolName === GEN_UI_TOOL_NAME) { const single = parseGenUiTurnCard(details); return single ? [single] : [] }
  return isRecord(details) && Array.isArray(details.genUiCards) ? details.genUiCards.map(parseGenUiTurnCard).filter((c): c is GenUiTurnCard => c !== null) : []
}
