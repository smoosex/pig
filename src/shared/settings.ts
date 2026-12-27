/** Allowlisted Agent settings and the versioned UI handoff; neither contract exposes credentials or paths. */
import type {
  AppSettings, CustomPaletteId, LocaleSetting, SendShortcut, SessionModelInfo, SurfaceStyle, ThemePrefs, ThinkingLevel
} from './api'
import type { BotAvatarId, BotExecutorKind } from './bot'
import type { PersonaMoodValues } from './persona'
import type { ShortcutActionId, ShortcutBindings, ShortcutOverrides, ShortcutPatch } from './shortcuts'

export const SETTINGS_GROUPS = [
  'theme', 'general', 'notifications', 'shortcuts', 'defaults', 'mcp', 'persona',
  'review', 'subagents', 'bot', 'skills', 'memory'
] as const
export type SettingsGroup = (typeof SETTINGS_GROUPS)[number]
/**
 * `sessions-reload`: idle sessions reload now, running ones (including the caller) after their run.
 * `next-prompt`: conversations pick the change up when their next task starts.
 */
export type SettingsApplication = 'applied' | 'future-notifications' | 'new-sessions' | 'sessions-reload' | 'next-prompt'

export type SettingsModelRef = { provider: string; id: string }

export interface SettingsValuesByGroup {
  theme: ThemePrefs
  general: { locale: LocaleSetting }
  notifications: { completionNotifications: boolean; approvalNotifications: boolean }
  shortcuts: { sendShortcut: SendShortcut; bindings: ShortcutOverrides }
  defaults: { model: SettingsModelRef | null; thinkingLevel: ThinkingLevel | null }
  /** Global enablement by MCP server name; per-session overrides are not settings. */
  mcp: { enabled: Record<string, boolean> }
  persona: { automatic: boolean; mood: PersonaMoodValues }
  /** Global `pig-review` model override; `null` inherits the active session's model and thinking. */
  review: { model: SettingsModelRef | null; thinkingLevel: ThinkingLevel | null }
  /** Global `pig-subagent` defaults; `null` model inherits the parent session. */
  subagents: {
    model: SettingsModelRef | null
    thinkingLevel: ThinkingLevel | null
    maxConcurrent: number
    timeoutMinutes: number
    maxTurns: number
  }
  /** Non-sensitive Bot preferences; delegate model `null` falls back to global defaults. */
  bot: {
    avatar: BotAvatarId
    delegateExecutor: BotExecutorKind
    delegateModel: SettingsModelRef | null
    delegateThinkingLevel: ThinkingLevel | null
  }
  /** Global enablement by skill id; installing, updating, removing, and paths are not exposed. */
  skills: { enabled: Record<string, boolean> }
  /** File-memory toggle only; memory contents and observer models are not exposed. */
  memory: { fileMemoryEnabled: boolean }
}

export type SettingsPatchesByGroup = Omit<{ [G in SettingsGroup]: Partial<SettingsValuesByGroup[G]> }, 'shortcuts' | 'defaults' | 'persona'> & {
  shortcuts: { sendShortcut?: SendShortcut; bindings?: ShortcutPatch }
  defaults: { model?: SettingsModelRef; thinkingLevel?: ThinkingLevel }
  persona: { automatic?: boolean; mood?: Partial<PersonaMoodValues> }
}

export type SettingsUpdateRequest = {
  [G in SettingsGroup]: { group: G; expectedRevision: string; patch: SettingsPatchesByGroup[G] }
}[SettingsGroup]

export interface SettingsBatchUpdateRequest { updates: SettingsUpdateRequest[] }
export type SettingsUpdateInput = SettingsUpdateRequest | SettingsBatchUpdateRequest

export interface SettingsGroupSnapshot {
  group: SettingsGroup
  revision: string
  values: SettingsValuesByGroup[SettingsGroup]
  effective: SettingsValuesByGroup[SettingsGroup] | { sendShortcut: SendShortcut; bindings: ShortcutBindings } |
    (SettingsValuesByGroup['persona'] & { feeling: string })
  scope: 'application'
  applies: SettingsApplication
}

export interface SettingsMutationResult {
  ok: boolean
  changed: boolean
  before: SettingsGroupSnapshot
  after: SettingsGroupSnapshot
  application: SettingsApplication | 'failed'
  error?: string
}

export type SettingsBatchMutationItem = Omit<SettingsMutationResult, 'before' | 'after'> & {
  group: SettingsGroup
  before?: SettingsGroupSnapshot
  after?: SettingsGroupSnapshot
}

export interface SettingsBatchMutationResult {
  ok: boolean
  changed: boolean
  results: SettingsBatchMutationItem[]
  error?: string
}

export interface SettingsListOptions { group?: SettingsGroup; query?: string; offset?: number; limit?: number }

export interface SettingsField {
  key: string
  type: 'enum' | 'boolean' | 'integer' | 'model' | 'shortcut-map' | 'boolean-map' | 'mood'
  description: string
  nullable?: true
  values?: string[]
  min?: number
  max?: number
}

export interface SettingsCatalog {
  platform: string
  supportsGlass: boolean
  groups: Array<{ id: SettingsGroup; description: string; scope: 'application'; applies: SettingsApplication; fields: SettingsField[] }>
  /** Imported user custom themes (metadata only, no file paths). */
  customThemes?: Array<{ id: CustomPaletteId; name: string; light: boolean; dark: boolean }>
  models?: { items: SessionModelInfo[]; total: number; offset: number; hasMore: boolean }
  shortcuts?: Array<{ id: ShortcutActionId; label: string; binding: string | null; default: string | null }>
  /** Server identity only: commands, URLs, headers and environment can hold credentials and are never listed. */
  mcpServers?: Array<{ name: string; description?: string; transport: 'stdio' | 'http'; enabled: boolean }>
  /** Skill identity only: local file paths and remote URLs are never exposed. */
  skills?: Array<{ id: string; name: string; description?: string; source: string; enabled: boolean }>
}

export interface SettingsAgentHost {
  list(sessionId: string, options: SettingsListOptions, sessionInstance?: object): Promise<SettingsCatalog>
  get(sessionId: string, groups?: SettingsGroup[], sessionInstance?: object): Promise<SettingsGroupSnapshot[]>
  update(sessionId: string, request: SettingsUpdateRequest, signal?: AbortSignal, sessionInstance?: object): Promise<SettingsMutationResult>
  updateBatch(sessionId: string, request: SettingsBatchUpdateRequest, signal?: AbortSignal, sessionInstance?: object): Promise<SettingsBatchMutationResult>
}

/** Each value keeps its revision in renderer, so a late reply cannot undo a newer change to another field. */
export interface SettingsChanged {
  revision: number
  values: Partial<Omit<AppSettings, 'providers'>>
}

export interface SettingsAgentUpdatedEvent {
  /** Single-use undo handle scoped to the owning window; omitted when a changed field cannot be reverted cleanly. */
  undoId?: string
  title: string
  description?: string
}

export type SettingsReply<T> = T & { settingsRevision: number }

export type SettingsSurfaceRequest =
  | { type: 'prepare-solid'; requestId: string }
  | { type: 'finish'; requestId: string; surfaceStyle: SurfaceStyle }

export interface SettingsEventsApi {
  onSettingsChanged(listener: (event: SettingsChanged) => void): () => void
  onSettingsSurface(listener: (event: SettingsSurfaceRequest) => void): () => void
  replySettingsSurface(requestId: string, error?: string): Promise<void>
  onSettingsAgentUpdated(listener: (event: SettingsAgentUpdatedEvent) => void): () => void
  undoAgentSettingsUpdate(undoId: string): Promise<{ ok: boolean; error?: string }>
}
