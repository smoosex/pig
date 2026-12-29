/**
 * Built-in single interactive widget tool (`show_widget` in namespace `ui`).
 */
import type { JsonValue } from '@earendil-works/pi-ai'
import { arr, bool, compile, int, lit, num, obj, oneOf, opt, str, union } from '@earendil-works/pi-schema'
import { defineTool, type ExtensionAPI } from '@earendil-works/pi-coding-agent'
import {
  WIDGET_CARD_MARKER,
  type WidgetActionVariant,
  type WidgetCardTone,
  type WidgetSettingsSection,
  type WidgetSettingsSubtarget,
  type WidgetSpec,
  type WidgetTurnCard
} from '../../../shared/widgets'
import { widgetAgentHost } from './service'
import { listPigServer } from '../servers'

const exhaustiveKeys = <T extends string>(map: Record<T, true>) => Object.keys(map) as [T, ...T[]]
const settingsSection = oneOf(exhaustiveKeys<WidgetSettingsSection>({
  general: true, bot: true, 'persona-memory': true, shortcuts: true, theme: true, providers: true, 'external-agents': true, mcp: true, skills: true, permissions: true, remote: true
}))
const settingsSubtarget = oneOf(exhaustiveKeys<WidgetSettingsSubtarget>({ review: true, web: true, subagents: true }))
const cardTone = oneOf(exhaustiveKeys<WidgetCardTone>({ default: true, info: true, success: true, warning: true }))
const actionVariant = oneOf(exhaustiveKeys<WidgetActionVariant>({ default: true, outline: true, secondary: true }))
const hexColor = str({ pattern: '^#[0-9a-fA-F]{6}$', description: 'Hex color in #rrggbb format' })
const shortStr = str({ minLength: 1, maxLength: 120 })
const btnLabel = str({ minLength: 1, maxLength: 48 })
const choiceOptions = arr(obj({ value: shortStr, label: shortStr, description: opt(str({ maxLength: 240 })), badge: opt(str({ maxLength: 32 })), swatch: opt(hexColor) }), { minItems: 1, maxItems: 40 })
const fieldBase = { name: str({ pattern: '^[a-zA-Z0-9_.-]{1,64}$', description: 'Unique key for the field' }), label: shortStr, description: opt(str({ maxLength: 320 })) }
const textBase = { ...fieldBase, placeholder: opt(str({ maxLength: 160 })), defaultValue: opt(str({ maxLength: 4000 })), required: opt(bool()), maxLength: opt(int({ minimum: 1, maximum: 4000 })) }

const fieldSchema = union([
  obj({ ...fieldBase, type: lit('choice'), required: opt(bool()), defaultValue: opt(shortStr), options: choiceOptions }),
  obj({ ...fieldBase, type: lit('multi_choice'), minSelected: opt(int({ minimum: 0 })), maxSelected: opt(int({ minimum: 1 })), defaultValue: opt(arr(shortStr)), options: choiceOptions }),
  obj({ ...fieldBase, type: lit('select'), placeholder: opt(str({ maxLength: 120 })), required: opt(bool()), defaultValue: opt(shortStr), options: choiceOptions }),
  obj({ ...textBase, type: lit('text') }),
  obj({ ...textBase, type: lit('textarea'), rows: opt(int({ minimum: 2, maximum: 12 })) }),
  obj({ ...fieldBase, type: lit('switch'), defaultValue: opt(bool()) }),
  obj({ ...fieldBase, type: lit('slider'), min: num(), max: num(), step: opt(num({ exclusiveMinimum: 0 })), unit: opt(str({ maxLength: 24 })), defaultValue: opt(num()) }),
  obj({ ...fieldBase, type: lit('color'), defaultValue: opt(hexColor), presets: opt(arr(hexColor, { maxItems: 16 })) })
])

const actionSchema = union([
  obj({ type: lit('open_settings'), label: btnLabel, section: settingsSection, subtarget: opt(settingsSubtarget), variant: opt(actionVariant) }),
  obj({ type: lit('copy_text'), label: btnLabel, text: str({ minLength: 1, maxLength: 4000 }), variant: opt(actionVariant) }),
  obj({ type: lit('fill_prompt'), label: btnLabel, text: str({ minLength: 1, maxLength: 2000 }), variant: opt(actionVariant) })
])

const widgetParameters = obj({
  title: str({ minLength: 1, maxLength: 160 }),
  description: opt(str({ maxLength: 800 })),
  tone: opt(cardTone),
  html: opt(str({ maxLength: 65_536, description: 'Offline HTML fragment (see tool instructions for contrast rules, `.ui-*` classes, tokens, and `window.pigUI`).' })),
  height: opt(int({ minimum: 80, maximum: 900, description: 'Preferred initial iframe height in px; auto-resizes to fit content.' })),
  fields: opt(arr(fieldSchema, { maxItems: 12 })),
  submitLabel: opt(btnLabel),
  actions: opt(arr(actionSchema, { maxItems: 4 }))
})

const widgetValidator = compile(widgetParameters)
const widgetOutput = obj({ ok: bool(), id: str(), rendered: bool(), error: opt(str()) }, { open: true })

const widgetGuidance = [
  'Use `show_widget` to render rich visual or interactive components inline in the conversation. Non-blocking; never replaces the composer.',
  '- `html`: HTML fragment only (no `<!doctype>`/`<html>`/`<head>`/`<body>`; offline CSP, zero external URLs). Widgets render inline inside an auto-sized card, NOT a full-page browser viewport: NEVER use `100vh`/`90vh` height caps, `position: fixed`, full-screen modal backdrops, or `<dialog>` — keep all primary content in normal document flow (e.g. `.ui-root` / `.ui-card`) so height auto-fits cleanly without clipped mini scrollbars, and give canvases/charts explicit px heights or pair `height`. CRITICAL contrast rule: the iframe background is transparent over Pig’s active theme (Light OR Dark, Glass or Solid). Never put hardcoded white/pale text on transparent areas — use `.ui-*` + `var(--fg)`/`var(--muted-fg)` for UI and outer toolbars, or enclose the ENTIRE dark visual (including bottom buttons/captions) inside the opaque dark surface. Wrap structured cards in `.ui-root` (omit only for full-bleed `<canvas>`). Built-in `@layer` classes: `.ui-root`, `.ui-stack`, `.ui-row`, `.ui-wrap`, `.ui-between`, `.ui-grid`, `.ui-grid-2..4`, `.ui-card` (`.ui-card-header`, `.ui-card-title`, `.ui-card-desc`, `.ui-card-footer`), `.ui-well`, `.ui-callout` (`.is-info|.is-success|.is-warning|.is-destructive`), `.ui-stat` (`.ui-stat-label`, `.ui-stat-value`, `.ui-stat-delta.is-up|.is-down`), `.ui-badge`/`.ui-pill`, `.ui-table-wrap > table.ui-table`, `.ui-progress > .ui-progress-bar`, `.ui-chart`, `.ui-legend` + `.ui-dot.c1..c7`, `.ui-btn` (`.is-primary|.is-secondary|.is-ghost|.is-destructive|.is-sm|.is-active`), `.ui-btn-group`, `.ui-controls`, `.ui-field`, `.ui-input`, `.ui-select`, `.ui-textarea`, `.ui-range`, `.ui-check`, `.ui-switch`, zero-JS `.ui-tabs` (`[data-tab]`/`[data-tab-panel]`), `[data-tooltip]`. Tokens: `--bg`, `--fg`, `--card`, `--muted`, `--muted-fg`, `--border`, `--primary`, `--primary-fg`, `--secondary`, `--accent`, `--success`/`--success-bg`, `--warning`/`--warning-bg`, `--info`/`--info-bg`, `--destructive`/`--destructive-bg`, `--code-bg`, `--chart-1..7`, `--radius`, `--font-sans`, `--font-mono`. Bridge: `window.pigUI.{setState(values, summary?), clearState(), openSettings(section, subtarget?), copyText(text), theme(), resize()}` and `pig-ui:theme` window event.',
  '- `fields`: prefer concise native Pig controls (`choice`, `multi_choice`, `select`, `text`, `textarea`, `switch`, `slider`, `color`) over custom `html` for straightforward forms, choices, or parameter pickers; submitting sends selections as the next message. Only `choice`, `select`, `text`, and `textarea` accept `required` (`multi_choice` uses `minSelected`/`maxSelected`; `switch`/`slider`/`color` do not accept `required`).',
  '- `actions`: allowlisted buttons (`open_settings`, `copy_text`, `fill_prompt`). `open_settings` accepts `general`, `bot`, `persona-memory`, `shortcuts`, `theme`, `providers`, `mcp`, `skills`, `permissions` (`subtarget`: `review` | `web` | `subagents` only with `section: "general"`).',
  'Settings UX rule: when the `settings` namespace is available (Bot surface) and the user wants to adjust allowlisted Pig settings (`theme`, `general`, `notifications`, `shortcuts`, `defaults`, `mcp`, `persona`, `review`, `subagents`, `bot`, `skills`, `memory`) without giving exact values, do NOT render link-only `open_settings` buttons — first read current values via `settings_get` / `settings_list` (namespace `settings`), then render inline `fields` pre-filled with current values (optionally plus one `open_settings` button as a secondary link). When the `settings` namespace is NOT available (workspace sessions), do NOT search for `settings` tools — render a direct `open_settings` button card for the relevant Settings section and briefly mention that the user can also use the top-bar Bot surface for direct app-settings edits. Reserve link-only `open_settings` cards in Bot for non-allowlisted or credentialed settings (`providers`, `permissions`, `general` + `subtarget: "web"`, adding/editing MCP servers, installing/removing skills).',
  'Provide at least one of `html`, `fields`, or `actions`. Every successful call immediately renders a visible card in the user’s conversation — NEVER call `show_widget` with test/placeholder specs or loop/probe it in `codemode` to debug schema errors.',
  'NEVER ask for API keys, passwords, OAuth credentials, or secrets in `fields` or `html`; use an `open_settings` action pointing to `providers`, `mcp`, or `general` (`subtarget: "web"`).',
  'After calling `show_widget` for user input/choices, finish your turn cleanly so the user can interact inline or reply in the composer.'
].join('\n')

const namespace = {
  name: 'ui',
  description: 'Render rich interactive or visual UI widgets inline in the conversation: sandboxed HTML/CSS/SVG/JS widgets, native inline forms, and direct Pig Settings links.',
  instructions: widgetGuidance
}

export default function widgetsExtension(pi: ExtensionAPI) {
  listPigServer(pi, namespace)

  // Propagate nested `show_widget` cards invoked inside parent tools (e.g. `codemode`) onto parent `details.widgetCards`.
  const nestedCards = new Map<string, WidgetTurnCard[]>()
  pi.on('tool_result', (event) => {
    if (event.toolName === 'show_widget' && event.parentToolCallId && !event.isError) {
      const card = event.details as WidgetTurnCard | undefined
      if (card && typeof card === 'object' && card.marker === WIDGET_CARD_MARKER) {
        const list = nestedCards.get(event.parentToolCallId)
        if (list) list.push(card); else nestedCards.set(event.parentToolCallId, [card])
      }
      return
    }
    const nested = nestedCards.get(event.toolCallId)
    if (!nested?.length) return
    nestedCards.delete(event.toolCallId)
    const base = event.details && typeof event.details === 'object' && !Array.isArray(event.details) ? (event.details as Record<string, unknown>) : {}
    return { details: { ...base, widgetCards: nested } }
  })
  pi.on('agent_end', () => nestedCards.clear())

  pi.registerTool(defineTool({
    exposure: 'deferred',
    namespace,
    name: 'show_widget',
    label: 'Show Widget',
    description: `Render an inline visual or interactive widget directly in the conversation (sandboxed HTML/CSS/SVG/JS widget, native inline form fields, and Pig settings deep-link buttons). Non-blocking.\n\n${widgetGuidance}`,
    parameters: widgetParameters,
    prepareArguments(args) {
      const checked = widgetValidator.validate(args)
      if (!checked.ok) {
        const detail = checked.errors.slice(0, 6).map((e) => `${e.path || '/'}: ${e.message}`).join('; ')
        throw new Error(`Invalid show_widget spec; fix these schema errors and retry directly: ${detail}`)
      }
      return checked.value
    },
    outputSchema: widgetOutput,
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    async execute(_id, params, _signal, _update, ctx) {
      const host = widgetAgentHost()
      if (!host) throw new Error('Interactive UI is unavailable in this host')
      const outcome = await host.render(ctx.sessionManager.getSessionId(), params as WidgetSpec, ctx.sessionManager)
      const payload = { ok: outcome.ok, id: outcome.id, rendered: outcome.rendered, ...(outcome.error !== undefined ? { error: outcome.error } : {}) }
      return { content: [{ type: 'text' as const, text: JSON.stringify(payload) }], structuredContent: payload as unknown as JsonValue, details: outcome.card, isError: !outcome.ok }
    }
  }))
}
