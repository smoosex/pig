/**
 * One allowlisted settings boundary for UI and Agent writes. Revisions are checked again inside the
 * file mutation queue; UI patches carry a separate monotonic revision for out-of-order IPC replies.
 * Native material handoff is injected so persistence and concurrency can be tested without Electron.
 */
import { createHash } from 'node:crypto'
import type {
  AppSettings, CustomPaletteId, CustomThemeRecord, LocaleSetting, OnboardingPatch, OnboardingState,
  PaletteId, SubagentSettings, SubagentSettingsPatch, SurfaceStyle, ThemePrefs, ThinkingLevel
} from '../../shared/api'
import { BOT_AVATAR_TYPES, BOT_EXECUTOR_KINDS, DEFAULT_BOT_AVATAR, type BotPreferencesPatch } from '../../shared/bot'
import { BUILT_IN_PALETTES, resolvePaletteForMode } from '../../shared/themes'
import { LOCALES, resolveLocale } from '../../shared/i18n'
import {
  SETTINGS_GROUPS,
  type SettingsApplication, type SettingsBatchMutationItem, type SettingsBatchMutationResult,
  type SettingsBatchUpdateRequest, type SettingsCatalog, type SettingsChanged, type SettingsGroup,
  type SettingsGroupSnapshot, type SettingsListOptions, type SettingsModelRef, type SettingsMutationResult,
  type SettingsPatchesByGroup, type SettingsReply, type SettingsUpdateRequest, type SettingsValuesByGroup
} from '../../shared/settings'
import { applyShortcutPatch, defaultShortcut, resolveShortcuts, SHORTCUT_ACTIONS } from '../../shared/shortcuts'
import { loadPigSettings, updatePigSettings, type PigSettings } from '../pig-settings'
import { loadOnboardingState, updateOnboardingState } from '../onboarding'
import { supportsGlass } from '../surface-support'
import { systemLocale } from '../i18n'
import {
  availableModels, readDefaultSettings, startModelRuntime, updateDefaultSettings,
  type DefaultSettingsSnapshot
} from '../pi/model-settings'
import { getReviewSettings, setReviewSettings } from '../features/review/settings'
import { readSubagentSettings, writeSubagentSettings } from '../features/subagents/settings'
import { configuredServers, mcpEnabled, updateMcpEnabled } from '../mcp/settings'
import { listSkills, skillsEnabled, updateSkillsEnabled } from '../skills/manager'
import { getMemorySettings, setMemorySettings } from '../features/memory-settings'
import { getPersonaControls, updatePersonaControls, type PersonaControls } from '../features/persona/service'
import { loadCustomThemes, removeStoredTheme, saveImportedTheme } from '../themes/store'

export interface SurfaceHandoff { finish(style: SurfaceStyle): void }
export interface BotSettingsAdapter {
  get(): Promise<SettingsValuesByGroup['bot']>
  update(patch: SettingsPatchesByGroup['bot'], check?: (current: SettingsValuesByGroup['bot']) => void): Promise<SettingsValuesByGroup['bot']>
}
export interface SettingsServiceDeps {
  prepareSolid(signal?: AbortSignal): Promise<SurfaceHandoff>
  applyTheme(theme: ThemePrefs): void
  applyShortcuts(shortcuts: PigSettings['shortcuts']): void
  applyLocale(locale: PigSettings['locale']): void
  publish(event: SettingsChanged): void
  isDark(): boolean
  /** Broadcast and reload sessions after a global MCP enablement change; running sessions reload once idle. */
  mcpChanged(): Promise<void>
  /** Broadcast and reload sessions after a global skill enablement change; running sessions reload once idle. */
  skillsChanged?(): Promise<void>
  /** Stop any running Dream job when file memory is disabled. */
  memoryDisabled?(): Promise<void>
  /** Adapter for Bot preferences; lazily falls back to `botService()` when omitted. */
  bot?: BotSettingsAdapter
}

type ObjectValue = Record<string, unknown>
type PigGroup = 'theme' | 'general' | 'notifications' | 'shortcuts'
// Built-in palette list comes from the shared registry; custom themes are merged dynamically per mode.
const PALETTES: string[] = [...BUILT_IN_PALETTES]
const THINKING_VALUES: ThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const BOT_AVATARS: string[] = [...BOT_AVATAR_TYPES]
const BOT_EXECUTORS: string[] = [...BOT_EXECUTOR_KINDS]
const LOCALE_SETTINGS = Object.keys({ system: true, ...Object.fromEntries(LOCALES.map((locale) => [locale, true])) } as Record<LocaleSetting, true>)
const REVISION_RE = /^[a-f0-9]{64}$/
const MODEL_GROUPS = new Set<SettingsGroup>(['defaults', 'review', 'subagents', 'bot'])

const fields: SettingsCatalog['groups'] = [
  { id: 'theme', description: 'Application appearance, native material and light/dark palettes (including imported custom themes).', scope: 'application', applies: 'applied', fields: [
    { key: 'appearance', type: 'enum', values: ['system', 'light', 'dark'], description: 'Follow the OS or choose light/dark.' },
    { key: 'surfaceStyle', type: 'enum', values: ['glass', 'solid'], description: 'Glass is available only on supported platforms.' },
    { key: 'lightTheme', type: 'enum', values: PALETTES, description: 'Palette used in light appearance.' },
    { key: 'darkTheme', type: 'enum', values: PALETTES, description: 'Palette used in dark appearance.' }
  ] },
  { id: 'general', description: 'Application UI language; this does not set the conversation reply language.', scope: 'application', applies: 'applied', fields: [
    { key: 'locale', type: 'enum', values: LOCALE_SETTINGS, description: 'Follow the OS language or choose a shipped locale.' }
  ] },
  { id: 'notifications', description: 'Pig desktop notifications; operating-system notification permissions still apply.', scope: 'application', applies: 'future-notifications', fields: [
    { key: 'completionNotifications', type: 'boolean', description: 'Enable completion notifications for subsequent replies.' },
    { key: 'approvalNotifications', type: 'boolean', description: 'Notify when a background session waits for a permission approval.' }
  ] },
  { id: 'shortcuts', description: 'Existing application actions only. Never replace a conflicting binding without user authorization.', scope: 'application', applies: 'applied', fields: [
    { key: 'sendShortcut', type: 'enum', values: ['enter', 'shift-enter'], description: 'Composer send key; IME composition stays protected.' },
    { key: 'bindings', type: 'shortcut-map', description: 'Patch action IDs to canonical bindings, null to disable, or "default" to restore. Mod means Command on macOS and Control elsewhere.' }
  ] },
  { id: 'defaults', description: 'Default model and thinking for new sessions; does not switch an existing session. An explicit thinking choice also updates the chosen model\'s remembered level, like the settings page.', scope: 'application', applies: 'new-sessions', fields: [
    { key: 'model', type: 'model', description: 'An available model, identified by provider and id. Use settings_list with group defaults to find candidates.' },
    { key: 'thinkingLevel', type: 'enum', values: THINKING_VALUES, description: 'Must be supported by the selected/default model.' }
  ] },
  { id: 'mcp', description: 'Global enablement of MCP servers already configured in Pig. Adding, editing and removing servers are not available here. Idle sessions reload immediately; running sessions, including this one, reload after their current run.', scope: 'application', applies: 'sessions-reload', fields: [
    { key: 'enabled', type: 'boolean-map', description: 'Patch server names to true or false. Use settings_list with group mcp for names.' }
  ] },
  { id: 'persona', description: 'The global persona\'s expressive mood and whether it changes automatically. It shapes wording only, never accuracy or capability. Takes effect when a conversation next starts a task.', scope: 'application', applies: 'next-prompt', fields: [
    { key: 'automatic', type: 'boolean', description: 'Let mood drift and react to conversations; false freezes it.' },
    { key: 'mood', type: 'mood', description: 'Any of pleasantness (-1 subdued to 1 pleasant), activation (0 calm to 1 activated) and energy (0 tired to 1 rested); unspecified dimensions keep their current value.' }
  ] },
  { id: 'review', description: 'Global model and thinking override for built-in code reviews (`pig-review`). Set model to null to inherit the current conversation model.', scope: 'application', applies: 'next-prompt', fields: [
    { key: 'model', type: 'model', nullable: true, description: 'An available model ({ provider, id }) or null to inherit the active session.' },
    { key: 'thinkingLevel', type: 'enum', nullable: true, values: THINKING_VALUES, description: 'Thinking effort supported by the review model, or null to use model default.' }
  ] },
  { id: 'subagents', description: 'Default model, thinking effort, and execution limits for spawned subagents (`pig-subagent`). Set model to null to inherit the parent session.', scope: 'application', applies: 'new-sessions', fields: [
    { key: 'model', type: 'model', nullable: true, description: 'An available model ({ provider, id }) or null to inherit the parent session.' },
    { key: 'thinkingLevel', type: 'enum', nullable: true, values: THINKING_VALUES, description: 'Thinking effort supported by the subagent model, or null to inherit.' },
    { key: 'maxConcurrent', type: 'integer', min: 1, max: 16, description: 'Maximum concurrent subagents per session (1-16).' },
    { key: 'timeoutMinutes', type: 'integer', min: 0, max: 1440, description: 'Per-subagent timeout in minutes (0 disables timeout, up to 1440).' },
    { key: 'maxTurns', type: 'integer', min: 0, max: 1000, description: 'Maximum turns per subagent (0 disables limit, up to 1000).' }
  ] },
  { id: 'bot', description: 'Non-sensitive Pig Bot preferences: avatar, default task executor, and default execution model for delegated project tasks.', scope: 'application', applies: 'applied', fields: [
    { key: 'avatar', type: 'enum', values: BOT_AVATARS, description: 'Avatar style displayed for Pig Bot.' },
    { key: 'delegateExecutor', type: 'enum', values: BOT_EXECUTORS, description: 'Default execution backend for Bot project tasks (pi or an external CLI agent id).' },
    { key: 'delegateModel', type: 'model', nullable: true, description: 'Default model ({ provider, id }) for Bot-delegated Pi tasks, or null to follow global defaults.' },
    { key: 'delegateThinkingLevel', type: 'enum', nullable: true, values: THINKING_VALUES, description: 'Thinking effort for Bot-delegated Pi tasks (requires delegateModel), or null for default.' }
  ] },
  { id: 'skills', description: 'Global enablement of installed skills. Installing, updating, removing, and local paths are not available here. Idle sessions reload immediately; running sessions reload once idle.', scope: 'application', applies: 'sessions-reload', fields: [
    { key: 'enabled', type: 'boolean-map', description: 'Patch skill IDs to true or false. Use settings_list with group skills for IDs.' }
  ] },
  { id: 'memory', description: 'Global file-memory toggle only. Memory contents, Dream runs, and observer models are not exposed here.', scope: 'application', applies: 'next-prompt', fields: [
    { key: 'fileMemoryEnabled', type: 'boolean', description: 'Enable or disable file-backed long-term memory tools and prompts.' }
  ] }
]

const applications = Object.fromEntries(fields.map((entry) => [entry.id, entry.applies])) as Record<SettingsGroup, SettingsApplication>

function object(value: unknown, allowed: string[], nonempty = true): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a settings patch object')
  const entries = Object.keys(value)
  if (nonempty && !entries.length) throw new Error('Settings patch must not be empty')
  for (const key of entries) if (!allowed.includes(key)) throw new Error(`Unknown settings field: ${key}`)
  return value as ObjectValue
}

function member(value: unknown, options: readonly string[], name: string): void {
  if (typeof value !== 'string' || !options.includes(value)) throw new Error(`Invalid ${name}; expected one of: ${options.join(', ')}`)
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stable(item)]))
  return value
}

const revision = (value: unknown): string => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex')
const theme = (pig: PigSettings): ThemePrefs => ({ appearance: pig.appearance, surfaceStyle: pig.surfaceStyle, lightTheme: pig.lightTheme, darkTheme: pig.darkTheme })
const isPigGroup = (group: SettingsGroup): group is PigGroup => group === 'theme' || group === 'general' || group === 'notifications' || group === 'shortcuts'

function pigValues(pig: PigSettings, group: PigGroup): SettingsValuesByGroup[PigGroup] {
  switch (group) {
    case 'theme': return theme(pig)
    case 'general': return { locale: pig.locale }
    case 'notifications': return { completionNotifications: pig.completionNotifications, approvalNotifications: pig.approvalNotifications }
    case 'shortcuts': return { sendShortcut: pig.sendShortcut, bindings: pig.shortcuts }
  }
}

function simpleSnapshot<G extends SettingsGroup>(group: G, values: SettingsValuesByGroup[G]): SettingsGroupSnapshot {
  return { group, revision: revision(values), values, effective: values, scope: 'application', applies: applications[group] }
}

function normalizeModelPair(model?: SettingsModelRef | null, thinking?: unknown): { model: SettingsModelRef | null; thinkingLevel: ThinkingLevel | null } {
  const cleanModel = model ? { provider: model.provider.trim(), id: model.id.trim() } : null
  if (!cleanModel?.provider || !cleanModel.id) return { model: null, thinkingLevel: null }
  return {
    model: cleanModel,
    thinkingLevel: typeof thinking === 'string' && THINKING_VALUES.includes(thinking as ThinkingLevel) ? (thinking as ThinkingLevel) : null
  }
}

function normalizeReview(raw: Record<string, string | number | boolean>): SettingsValuesByGroup['review'] {
  const provider = typeof raw.provider === 'string' ? raw.provider : ''
  const id = typeof raw.modelId === 'string' ? raw.modelId : ''
  return normalizeModelPair(provider && id ? { provider, id } : null, raw.thinking)
}

function normalizeSubagents(raw: SubagentSettings): SettingsValuesByGroup['subagents'] {
  return { ...normalizeModelPair(raw.model, raw.thinkingLevel), maxConcurrent: raw.maxConcurrent, timeoutMinutes: raw.timeoutMinutes, maxTurns: raw.maxTurns }
}

function normalizeBot(raw: {
  avatar?: SettingsValuesByGroup['bot']['avatar']
  delegateExecutor?: SettingsValuesByGroup['bot']['delegateExecutor']
  delegateModel?: SettingsModelRef | null
  delegateThinkingLevel?: ThinkingLevel | null
}): SettingsValuesByGroup['bot'] {
  const pair = normalizeModelPair(raw.delegateModel, raw.delegateThinkingLevel)
  return {
    avatar: raw.avatar ?? DEFAULT_BOT_AVATAR,
    delegateExecutor: raw.delegateExecutor ?? 'pi',
    delegateModel: pair.model,
    delegateThinkingLevel: pair.thinkingLevel
  }
}

function defaultsSnapshot(state: DefaultSettingsSnapshot): SettingsGroupSnapshot {
  const model = state.effective.model
  return {
    group: 'defaults', revision: state.revision, values: state.stored,
    effective: { model: model ? { provider: model.provider, id: model.id } : null, thinkingLevel: state.effective.thinkingLevel },
    scope: 'application', applies: 'new-sessions'
  }
}

function personaSnapshot(state: PersonaControls): SettingsGroupSnapshot {
  const values = { automatic: state.automatic, mood: state.mood }
  return { group: 'persona', revision: state.revision, values, effective: { ...values, feeling: state.feeling }, scope: 'application', applies: 'next-prompt' }
}

function errorText(error: unknown): string {
  if (error instanceof AggregateError && error.errors.length) {
    return `${error.message}: ${error.errors.map((cause) => cause instanceof Error ? cause.message : String(cause)).join('; ')}`
  }
  return error instanceof Error ? error.message : String(error)
}

function validateGroup(group: unknown): asserts group is SettingsGroup {
  if (!(SETTINGS_GROUPS as readonly unknown[]).includes(group)) throw new Error(`Unknown settings group: ${String(group)}`)
}

function validateUpdateItem(item: unknown): asserts item is SettingsUpdateRequest {
  object(item, ['group', 'patch', 'expectedRevision'])
  const { group, expectedRevision } = item as SettingsUpdateRequest
  validateGroup(group)
  if (typeof expectedRevision !== 'string' || !REVISION_RE.test(expectedRevision)) {
    throw new Error(`A settings revision from settings_get is required for group ${group}`)
  }
}

async function resolveNullableModelAndThinking(
  modelPatch: SettingsModelRef | null | undefined,
  thinkingPatch: ThinkingLevel | null | undefined,
  currentModel: SettingsModelRef | null,
  currentThinking: ThinkingLevel | null
): Promise<{ model?: SettingsModelRef | null; thinkingLevel?: ThinkingLevel | null }> {
  if (modelPatch === null) {
    if (thinkingPatch != null) throw new Error('Cannot set thinkingLevel without a model')
    return { model: null, thinkingLevel: null }
  }
  if (modelPatch === undefined && thinkingPatch === null) return { thinkingLevel: null }
  if (modelPatch === undefined && thinkingPatch === undefined) return {}
  const target = modelPatch ? { provider: modelPatch.provider.trim(), id: modelPatch.id.trim() } : currentModel
  if (!target) throw new Error('A model must be set before choosing a thinkingLevel')
  await startModelRuntime()
  const found = availableModels().find((candidate) => candidate.provider === target.provider && candidate.id === target.id)
  if (modelPatch && !found) throw new Error(`Model not available: ${target.provider}/${target.id}`)
  if (thinkingPatch != null && found && !found.thinkingLevels.includes(thinkingPatch)) {
    throw new Error(`Thinking level not supported: ${thinkingPatch}`)
  }
  const result: { model?: SettingsModelRef | null; thinkingLevel?: ThinkingLevel | null } = {}
  if (found && modelPatch) result.model = { provider: found.provider, id: found.id }
  if (thinkingPatch !== undefined) result.thinkingLevel = thinkingPatch
  else if (found && modelPatch && currentThinking && !found.thinkingLevels.includes(currentThinking)) result.thinkingLevel = null
  return result
}

export class SettingsService {
  private queue: Promise<unknown> = Promise.resolve()
  private uiRevision = 0

  constructor(private readonly deps: SettingsServiceDeps) {}

  private serial<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action)
    this.queue = result.catch(() => undefined)
    return result
  }

  private publish(values: SettingsChanged['values']): SettingsChanged {
    const event = { revision: ++this.uiRevision, values }
    this.deps.publish(event)
    return event
  }

  private async botAdapter(): Promise<BotSettingsAdapter> {
    if (this.deps.bot) return this.deps.bot
    const { botService } = await import('../bot/service')
    const bot = botService()
    return {
      get: async () => normalizeBot(await bot.getPreferences()),
      update: async (patch, check) => normalizeBot(await bot.updatePreferences(
        patch as BotPreferencesPatch,
        check ? (current) => check(normalizeBot(current)) : undefined
      ))
    }
  }

  private pigSnapshot(pig: PigSettings, group: PigGroup): SettingsGroupSnapshot {
    const values = pigValues(pig, group)
    let effective: SettingsGroupSnapshot['effective'] = values
    if (group === 'theme') effective = { ...theme(pig), appearance: pig.appearance === 'system' ? this.deps.isDark() ? 'dark' : 'light' : pig.appearance }
    if (group === 'general') effective = { locale: resolveLocale(pig.locale, systemLocale()) }
    if (group === 'shortcuts') effective = { sendShortcut: pig.sendShortcut, bindings: resolveShortcuts(pig.shortcuts, process.platform === 'darwin') }
    return { group, revision: revision(values), values, effective, scope: 'application', applies: applications[group] }
  }

  private async snapshot(group: SettingsGroup): Promise<SettingsGroupSnapshot> {
    if (isPigGroup(group)) return this.pigSnapshot(await loadPigSettings(true), group)
    switch (group) {
      case 'defaults': return defaultsSnapshot(await readDefaultSettings())
      case 'persona': return personaSnapshot(await getPersonaControls())
      case 'mcp': return simpleSnapshot('mcp', { enabled: await mcpEnabled() })
      case 'review': return simpleSnapshot('review', normalizeReview(await getReviewSettings()))
      case 'subagents': return simpleSnapshot('subagents', normalizeSubagents(await readSubagentSettings()))
      case 'bot': return simpleSnapshot('bot', normalizeBot(await (await this.botAdapter()).get()))
      case 'skills': return simpleSnapshot('skills', { enabled: await skillsEnabled() })
      case 'memory': return simpleSnapshot('memory', { fileMemoryEnabled: (await getMemorySettings()).fileMemory?.enabled !== false })
    }
  }

  async get(group: SettingsGroup): Promise<SettingsGroupSnapshot> {
    validateGroup(group)
    return this.serial(() => this.snapshot(group))
  }

  async getMany(groups?: readonly SettingsGroup[]): Promise<SettingsGroupSnapshot[]> {
    const target: readonly SettingsGroup[] = groups === undefined ? SETTINGS_GROUPS : groups
    if (!Array.isArray(target) || !target.length || target.length > SETTINGS_GROUPS.length) {
      throw new Error('groups must be a non-empty list of valid settings groups')
    }
    const seen = new Set<SettingsGroup>()
    for (const group of target) {
      validateGroup(group)
      if (seen.has(group)) throw new Error(`Duplicate settings group: ${group}`)
      seen.add(group)
    }
    return this.serial(async () => {
      const snapshots: SettingsGroupSnapshot[] = []
      for (const group of target) snapshots.push(await this.snapshot(group))
      return snapshots
    })
  }

  list(options: SettingsListOptions = {}): Promise<SettingsCatalog> {
    return this.serial(async () => {
      object(options, ['group', 'query', 'offset', 'limit'], false)
      if (options.group !== undefined) validateGroup(options.group)
      if (options.query !== undefined && (typeof options.query !== 'string' || options.query.length > 200)) throw new Error('Invalid settings search query')
      const offset = options.offset ?? 0
      const limit = options.limit ?? 20
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new Error('Invalid settings catalog page')
      const catalog: SettingsCatalog = {
        platform: process.platform, supportsGlass,
        groups: structuredClone(fields.filter((entry) => options.group === undefined || entry.id === options.group))
      }
      if (!supportsGlass) catalog.groups.find((group) => group.id === 'theme')?.fields.find((field) => field.key === 'surfaceStyle')?.values?.splice(0, 1)
      const themeGroup = catalog.groups.find((group) => group.id === 'theme')
      if (themeGroup) {
        const { themes: customThemes } = await loadCustomThemes(false)
        const lightField = themeGroup.fields.find((field) => field.key === 'lightTheme')
        const darkField = themeGroup.fields.find((field) => field.key === 'darkTheme')
        if (lightField) lightField.values = [...BUILT_IN_PALETTES, ...customThemes.filter((item) => item.light).map((item) => item.id)]
        if (darkField) darkField.values = [...BUILT_IN_PALETTES, ...customThemes.filter((item) => item.dark).map((item) => item.id)]
        if (customThemes.length) {
          catalog.customThemes = customThemes.map(({ id, name, light, dark }) => ({ id, name, light: Boolean(light), dark: Boolean(dark) }))
        }
      }
      if (options.group && MODEL_GROUPS.has(options.group)) {
        await startModelRuntime()
        const query = options.query?.trim().toLowerCase() ?? ''
        const models = availableModels().filter((model) => `${model.provider} ${model.providerName} ${model.id} ${model.name}`.toLowerCase().includes(query))
        catalog.models = { items: models.slice(offset, offset + limit), total: models.length, offset, hasMore: offset + limit < models.length }
      }
      if (options.group === 'mcp') {
        catalog.mcpServers = (await configuredServers()).map(({ name, config }) => ({
          name, transport: 'url' in config ? 'http' as const : 'stdio' as const, enabled: config.enabled === true,
          ...(typeof config.description === 'string' && config.description ? { description: config.description.slice(0, 300) } : {})
        }))
      }
      if (options.group === 'skills') {
        const query = options.query?.trim().toLowerCase() ?? ''
        catalog.skills = (await listSkills()).skills
          .filter((skill) => !query || `${skill.id} ${skill.name} ${skill.description}`.toLowerCase().includes(query))
          .map(({ id, name, description, kind, enabled }) => ({
            id, name, ...(description ? { description: description.slice(0, 300) } : {}), source: kind, enabled
          }))
      }
      if (options.group === 'shortcuts') {
        const bindings = resolveShortcuts((await loadPigSettings(true)).shortcuts, process.platform === 'darwin')
        catalog.shortcuts = SHORTCUT_ACTIONS.map((id) => ({ id, label: id, binding: bindings[id], default: defaultShortcut(id, process.platform === 'darwin') }))
      }
      return catalog
    })
  }

  getUi(): Promise<SettingsReply<Omit<AppSettings, 'providers'>>> {
    return this.serial(async () => {
      const [pig, custom, onboarding, defaults] = await Promise.all([
        loadPigSettings(),
        loadCustomThemes(false),
        loadOnboardingState(false),
        // Read-only boundary: a broken agent settings.json must not hide Pig's other
        // preferences. The error is shown beside the default model; writes still fail strictly.
        readDefaultSettings().then(
          (state) => ({ ...state.effective, error: null }),
          (error: unknown) => ({ model: null, thinkingLevel: null, thinkingLevels: [], error: errorText(error) })
        )
      ])
      const resolvedTheme: ThemePrefs = {
        ...theme(pig),
        lightTheme: resolvePaletteForMode(pig.lightTheme, 'light', custom.themes),
        darkTheme: resolvePaletteForMode(pig.darkTheme, 'dark', custom.themes)
      }
      return {
        ...resolvedTheme, sendShortcut: pig.sendShortcut, shortcuts: pig.shortcuts,
        completionNotifications: pig.completionNotifications, approvalNotifications: pig.approvalNotifications,
        localeSetting: pig.locale, systemLocale: systemLocale(), defaultModel: defaults.model,
        defaultThinkingLevel: defaults.thinkingLevel, thinkingLevels: defaults.thinkingLevels,
        defaultSettingsError: defaults.error, customThemes: custom.themes, customThemesError: custom.error,
        onboarding,
        settingsRevision: this.uiRevision
      }
    })
  }

  private valuesForUi(pig: PigSettings, group: PigGroup): SettingsChanged['values'] {
    switch (group) {
      case 'theme': return theme(pig)
      case 'general': return { localeSetting: pig.locale, systemLocale: systemLocale() }
      case 'notifications': return { completionNotifications: pig.completionNotifications, approvalNotifications: pig.approvalNotifications }
      case 'shortcuts': return { sendShortcut: pig.sendShortcut, shortcuts: pig.shortcuts }
    }
  }

  private validatePatch(
    group: SettingsGroup, patch: unknown, agent: boolean, customThemes: readonly CustomThemeRecord[] = []
  ): ObjectValue {
    const groupFields = fields.find((entry) => entry.id === group)!.fields
    const value = object(patch, groupFields.map((field) => field.key))
    for (const [key, input] of Object.entries(value)) {
      const field = groupFields.find((entry) => entry.key === key)!
      if (field.nullable && input === null) continue
      if (field.type === 'enum') {
        const options = group === 'theme' && key === 'lightTheme'
          ? [...BUILT_IN_PALETTES, ...customThemes.filter((item) => item.light).map((item) => item.id)]
          : group === 'theme' && key === 'darkTheme'
            ? [...BUILT_IN_PALETTES, ...customThemes.filter((item) => item.dark).map((item) => item.id)]
            : field.values!
        member(input, options, key)
      } else if (field.type === 'boolean' && typeof input !== 'boolean') {
        throw new Error(`Expected a boolean ${key}`)
      } else if (field.type === 'integer') {
        const min = field.min ?? 0, max = field.max ?? Number.MAX_SAFE_INTEGER
        if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < min || input > max) {
          throw new Error(`Invalid ${key}; expected integer between ${min} and ${max}`)
        }
      } else if (field.type === 'model') {
        const model = object(input, ['provider', 'id'])
        if (typeof model.provider !== 'string' || !model.provider.trim() || typeof model.id !== 'string' || !model.id.trim()) {
          throw new Error('Provider and model id are required')
        }
      } else if (field.type === 'shortcut-map') {
        object(input, [...SHORTCUT_ACTIONS], false)
      } else if (field.type === 'boolean-map') {
        const label = group === 'skills' ? 'skill' : 'MCP server'
        for (const [name, enabled] of Object.entries(object(input, Object.keys(input as object)))) {
          if (typeof enabled !== 'boolean') throw new Error(`Expected a boolean for ${label} ${name}`)
        }
      } else if (field.type === 'mood') {
        for (const [dim, number] of Object.entries(object(input, ['pleasantness', 'activation', 'energy']))) {
          const [min, max] = dim === 'pleasantness' ? [-1, 1] : [0, 1]
          if (typeof number !== 'number' || !Number.isFinite(number) || number < min || number > max) throw new Error(`Invalid ${dim}; expected ${min} to ${max}`)
        }
      }
    }
    if (agent && value.surfaceStyle === 'glass' && !supportsGlass) throw new Error('Glass is not supported on this platform')
    return value
  }

  private async mutate(
    group: SettingsGroup, patch: unknown, expectedRevision?: string, signal?: AbortSignal,
    authorize: () => void = () => {}, agent = false
  ): Promise<{ result: SettingsMutationResult; event: SettingsChanged }> {
    authorize()
    signal?.throwIfAborted()
    const customThemes = group === 'theme' ? (await loadCustomThemes(false)).themes : []
    const value = this.validatePatch(group, patch, agent, customThemes)
    const before = await this.snapshot(group)
    if (expectedRevision !== undefined && expectedRevision !== before.revision) throw new Error('Settings revision conflict; read the group again before saving')
    authorize()
    signal?.throwIfAborted()
    if (group === 'defaults') {
      // The model service validates the pair and performs its own CAS inside the SDK preference queue.
      const state = await updateDefaultSettings(value, expectedRevision)
      const after = defaultsSnapshot(state)
      const event = this.publish({
        defaultModel: state.effective.model, defaultThinkingLevel: state.effective.thinkingLevel,
        thinkingLevels: state.effective.thinkingLevels, defaultSettingsError: null
      })
      return { result: { ok: true, changed: before.revision !== after.revision, before, after, application: 'new-sessions' }, event }
    }
    if (!isPigGroup(group)) return this.mutateExternal(group, value, before, expectedRevision, () => { authorize(); signal?.throwIfAborted() })
    const beforePig = await loadPigSettings(true)
    let handoff: SurfaceHandoff | undefined
    let saved = false
    let next = beforePig
    try {
      if (group === 'theme' && value.surfaceStyle === 'solid' && beforePig.surfaceStyle !== 'solid') handoff = await this.deps.prepareSolid(signal)
      authorize()
      signal?.throwIfAborted()
      next = await updatePigSettings((current) => {
        authorize()
        signal?.throwIfAborted()
        if (expectedRevision !== undefined && this.pigSnapshot(current, group).revision !== expectedRevision) throw new Error('Settings revision conflict; read the group again before saving')
        switch (group) {
          case 'theme': return value as Partial<ThemePrefs>
          case 'general': return { locale: value.locale as PigSettings['locale'] }
          case 'notifications': return value as Partial<Pick<PigSettings, 'completionNotifications' | 'approvalNotifications'>>
          case 'shortcuts': return {
            ...(value.sendShortcut !== undefined ? { sendShortcut: value.sendShortcut as PigSettings['sendShortcut'] } : {}),
            ...(value.bindings !== undefined ? { shortcuts: applyShortcutPatch(current.shortcuts, value.bindings, process.platform === 'darwin') } : {})
          }
        }
      })
      saved = true
      // Cancellation after persistence cannot interrupt material cleanup or leave a half-applied shortcut map.
      if (group === 'theme') this.deps.applyTheme(theme(next))
      if (group === 'general') this.deps.applyLocale(next.locale)
      if (group === 'shortcuts') this.deps.applyShortcuts(next.shortcuts)
      const after = this.pigSnapshot(next, group)
      const event = this.publish(this.valuesForUi(next, group))
      return { result: { ok: true, changed: before.revision !== after.revision, before, after, application: applications[group] }, event }
    } catch (error) {
      if (!saved) throw error
      const after = this.pigSnapshot(next, group)
      const event = this.publish(this.valuesForUi(next, group))
      return { result: { ok: false, changed: before.revision !== after.revision, before, after, application: 'failed', error: `Settings were saved but could not be applied: ${errorText(error)}` }, event }
    } finally {
      handoff?.finish(saved ? next.surfaceStyle : beforePig.surfaceStyle)
    }
  }

  /**
   * External groups keep their own stores and queues; revisions are checked inside each store lock.
   * Dedicated events and session reloads refresh the corresponding settings pages and live sessions.
   */
  private async mutateExternal(
    group: Exclude<SettingsGroup, PigGroup | 'defaults'>, value: ObjectValue, before: SettingsGroupSnapshot,
    expectedRevision: string | undefined, authorize: () => void
  ): Promise<{ result: SettingsMutationResult; event: SettingsChanged }> {
    const check = <T>(extract: (current: T) => unknown) => (current: T) => {
      authorize()
      if (expectedRevision !== undefined && revision(extract(current)) !== expectedRevision) {
        throw new Error('Settings revision conflict; read the group again before saving')
      }
    }
    let after: SettingsGroupSnapshot
    let apply: (() => Promise<void>) | undefined
    let applyErrorPrefix = 'Settings were saved but could not be applied'

    if (group === 'mcp') {
      after = simpleSnapshot('mcp', { enabled: await updateMcpEnabled(value.enabled as Record<string, boolean>, check((enabled) => ({ enabled }))) })
      apply = this.deps.mcpChanged
      applyErrorPrefix = 'Settings were saved but sessions could not reload'
    } else if (group === 'persona') {
      authorize()
      after = personaSnapshot(await updatePersonaControls(value as Parameters<typeof updatePersonaControls>[0], expectedRevision))
    } else if (group === 'review') {
      const prev = before.values as SettingsValuesByGroup['review']
      const resolved = await resolveNullableModelAndThinking(value.model as SettingsModelRef | null | undefined, value.thinkingLevel as ThinkingLevel | null | undefined, prev.model, prev.thinkingLevel)
      const patch: Record<string, string | null> = {}
      if (resolved.model === null) { patch.provider = null; patch.modelId = null }
      else if (resolved.model) { patch.provider = resolved.model.provider; patch.modelId = resolved.model.id }
      if (resolved.thinkingLevel !== undefined) patch.thinking = resolved.thinkingLevel
      after = simpleSnapshot('review', normalizeReview(await setReviewSettings(patch, check(normalizeReview))))
    } else if (group === 'subagents') {
      const prev = before.values as SettingsValuesByGroup['subagents']
      const resolved = await resolveNullableModelAndThinking(value.model as SettingsModelRef | null | undefined, value.thinkingLevel as ThinkingLevel | null | undefined, prev.model, prev.thinkingLevel)
      const patch = { ...value, ...resolved } as SubagentSettingsPatch
      after = simpleSnapshot('subagents', normalizeSubagents(await writeSubagentSettings(patch, check(normalizeSubagents))))
    } else if (group === 'bot') {
      after = simpleSnapshot('bot', normalizeBot(await (await this.botAdapter()).update(value as SettingsPatchesByGroup['bot'], check(normalizeBot))))
    } else if (group === 'skills') {
      after = simpleSnapshot('skills', { enabled: await updateSkillsEnabled(value.enabled as Record<string, boolean>, check((enabled) => ({ enabled }))) })
      apply = this.deps.skillsChanged
      applyErrorPrefix = 'Settings were saved but sessions could not reload'
    } else {
      const next = await setMemorySettings({ fileMemory: { enabled: value.fileMemoryEnabled as boolean } }, check((cur) => ({ fileMemoryEnabled: cur.fileMemory?.enabled !== false })))
      after = simpleSnapshot('memory', { fileMemoryEnabled: next.fileMemory?.enabled !== false })
      if (value.fileMemoryEnabled === false && this.deps.memoryDisabled) {
        apply = this.deps.memoryDisabled
        applyErrorPrefix = 'Settings were saved but running Dream jobs could not stop'
      }
    }

    const event = this.publish({})
    const changed = before.revision !== after.revision
    try {
      // Saved is saved: a post-save reload failure is reported, never rolled back over the file.
      if (apply && changed) await apply()
    } catch (error) {
      return { result: { ok: false, changed, before, after, application: 'failed', error: `${applyErrorPrefix}: ${errorText(error)}` }, event }
    }
    return { result: { ok: true, changed, before, after, application: applications[group] }, event }
  }

  private async preflightBatch(
    entries: ReadonlyArray<{ group: SettingsGroup; patch: unknown; expectedRevision: string }>,
    conflictError: (group: SettingsGroup) => string
  ): Promise<void> {
    const customThemes = entries.some((entry) => entry.group === 'theme') ? (await loadCustomThemes(false)).themes : []
    for (const entry of entries) {
      this.validatePatch(entry.group, entry.patch, true, customThemes)
      if ((await this.snapshot(entry.group)).revision !== entry.expectedRevision) throw new Error(conflictError(entry.group))
    }
  }

  async update(request: SettingsUpdateRequest, signal?: AbortSignal, authorize?: () => void): Promise<SettingsMutationResult> {
    validateUpdateItem(request)
    return this.serial(async () => (await this.mutate(request.group, request.patch, request.expectedRevision, signal, authorize, true)).result)
  }

  async updateBatch(
    request: SettingsBatchUpdateRequest,
    signal?: AbortSignal,
    authorize: () => void = () => {}
  ): Promise<SettingsBatchMutationResult> {
    object(request, ['updates'])
    if (!Array.isArray(request.updates) || !request.updates.length || request.updates.length > SETTINGS_GROUPS.length) {
      throw new Error(`updates must contain 1 to ${SETTINGS_GROUPS.length} settings patches`)
    }
    const seen = new Set<SettingsGroup>()
    for (const item of request.updates) {
      validateUpdateItem(item)
      if (seen.has(item.group)) throw new Error(`Duplicate settings group in batch: ${item.group}`)
      seen.add(item.group)
    }
    return this.serial(async () => {
      authorize()
      signal?.throwIfAborted()
      // Pre-validate every patch and revision before mutating any group so typos or stale revisions leave disk untouched.
      await this.preflightBatch(request.updates, (group) => `Settings revision conflict in group "${group}"; read the group again before saving`)
      const results: SettingsBatchMutationItem[] = []
      let allOk = true, anyChanged = false
      let firstError: string | undefined
      for (const item of request.updates) {
        try {
          const { result } = await this.mutate(item.group, item.patch, item.expectedRevision, signal, authorize, true)
          results.push({ group: item.group, ...result })
          if (result.changed) anyChanged = true
          if (!result.ok) { allOk = false; firstError ??= result.error }
        } catch (error) {
          const message = errorText(error)
          results.push({ group: item.group, ok: false, changed: false, application: 'failed', error: message })
          allOk = false
          firstError ??= message
          break
        }
      }
      return { ok: allOk, changed: anyChanged, results, ...(firstError ? { error: firstError } : {}) }
    })
  }

  /** Reverts a previous Agent mutation only if every touched group is still at its post-update revision. */
  async undoBatch(
    entries: ReadonlyArray<{ group: SettingsGroup; patch: ObjectValue; expectedRevision: string }>,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; error?: string }> {
    if (!entries.length) return { ok: false, error: 'Nothing to undo' }
    return this.serial(async () => {
      try {
        await this.preflightBatch(entries, () => 'Settings changed since this update; undo was skipped to avoid overwriting newer edits')
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
      for (const entry of entries) {
        const { result } = await this.mutate(entry.group, entry.patch, entry.expectedRevision, signal, () => {}, true)
        if (!result.ok) return { ok: false, error: result.error ?? 'Failed to undo settings update' }
      }
      return { ok: true }
    })
  }

  async updateUi(group: SettingsGroup, patch: unknown): Promise<SettingsReply<SettingsChanged['values']>> {
    validateGroup(group)
    return this.serial(async () => {
      const { result, event } = await this.mutate(group, patch)
      if (!result.ok) throw new Error(result.error)
      return { ...event.values, settingsRevision: event.revision }
    })
  }

  importCustomTheme(
    json: string,
    options?: { replace?: boolean }
  ): Promise<SettingsReply<{ theme: CustomThemeRecord; customThemes: CustomThemeRecord[]; replaced: boolean; lightTheme: PaletteId; darkTheme: PaletteId }>> {
    return this.serial(async () => {
      const saved = await saveImportedTheme(json, options)
      const current = await loadPigSettings(false)
      // Replacing a theme could remove a previously provided light/dark variant; reset any orphaned slot.
      const fallback: Partial<ThemePrefs> = {}
      if (current.lightTheme === saved.theme.id && !saved.theme.light) fallback.lightTheme = 'pig'
      if (current.darkTheme === saved.theme.id && !saved.theme.dark) fallback.darkTheme = 'pig'
      const nextTheme = theme(fallback.lightTheme || fallback.darkTheme ? await updatePigSettings(() => fallback) : current)
      const event = this.publish({ customThemes: saved.customThemes, customThemesError: null, lightTheme: nextTheme.lightTheme, darkTheme: nextTheme.darkTheme })
      return { ...saved, lightTheme: nextTheme.lightTheme, darkTheme: nextTheme.darkTheme, settingsRevision: event.revision }
    })
  }

  updateOnboarding(patch: OnboardingPatch): Promise<SettingsReply<{ onboarding: OnboardingState }>> {
    return this.serial(async () => {
      const onboarding = await updateOnboardingState(patch)
      const event = this.publish({ onboarding })
      return { onboarding, settingsRevision: event.revision }
    })
  }

  deleteCustomTheme(
    id: CustomPaletteId
  ): Promise<SettingsReply<{ customThemes: CustomThemeRecord[]; lightTheme: PaletteId; darkTheme: PaletteId }>> {
    return this.serial(async () => {
      const customThemes = await removeStoredTheme(id)
      const current = await loadPigSettings(true)
      const fallback: Partial<ThemePrefs> = {}
      if (current.lightTheme === id) fallback.lightTheme = 'pig'
      if (current.darkTheme === id) fallback.darkTheme = 'pig'
      let nextTheme = theme(current)
      if (fallback.lightTheme || fallback.darkTheme) {
        nextTheme = theme(await updatePigSettings(() => fallback))
        this.deps.applyTheme(nextTheme)
      }
      const event = this.publish({ customThemes, customThemesError: null, lightTheme: nextTheme.lightTheme, darkTheme: nextTheme.darkTheme })
      return { customThemes, lightTheme: nextTheme.lightTheme, darkTheme: nextTheme.darkTheme, settingsRevision: event.revision }
    })
  }
}
