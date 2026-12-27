/**
 * Shared human-readable diff formatting and minimal undo-patch generation for Agent settings updates.
 * Used by both the permission approval gate (`Before -> After` card) and post-update Undo toasts.
 */
import type { MessageKey } from '../../shared/i18n'
import type {
  SettingsApplication, SettingsGroup, SettingsGroupSnapshot, SettingsModelRef, SettingsValuesByGroup
} from '../../shared/settings'
import { currentLocale, t } from '../i18n'

type ObjectValue = Record<string, unknown>

const UNSAFE_DISPLAY_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u

const isRecord = (value: unknown): value is ObjectValue =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))

const isModelRef = (value: unknown): value is SettingsModelRef =>
  isRecord(value) && typeof value.provider === 'string' && typeof value.id === 'string'

export function isSafeSettingsValue(value: unknown): boolean {
  if (typeof value === 'string') return value.length <= 512 && !UNSAFE_DISPLAY_RE.test(value)
  if (Array.isArray(value)) return value.every(isSafeSettingsValue)
  if (isRecord(value)) {
    return Object.entries(value).every(([key, item]) => isSafeSettingsValue(key) && isSafeSettingsValue(item))
  }
  return value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
}

const GROUP_LABEL_KEYS: Record<SettingsGroup, MessageKey> = {
  theme: 'settings.sectionTheme',
  general: 'settings.sectionGeneral',
  notifications: 'settings.notifications',
  shortcuts: 'shortcuts.title',
  defaults: 'settings.defaultModel',
  mcp: 'mcp.title',
  persona: 'persona.title',
  review: 'systemUI.review',
  subagents: 'subagents.title',
  bot: 'settings.sectionBot',
  skills: 'skills.title',
  memory: 'longTerm.enabled'
}

const APPLIES_LABEL_KEYS: Record<SettingsApplication, MessageKey> = {
  applied: 'settings.agent.appliesApplied',
  'future-notifications': 'settings.agent.appliesFutureNotifications',
  'new-sessions': 'settings.agent.appliesNewSessions',
  'sessions-reload': 'settings.agent.appliesSessionsReload',
  'next-prompt': 'settings.agent.appliesNextPrompt'
}

const FIELD_LABEL_KEYS: Record<string, MessageKey> = {
  appearance: 'settings.appearance',
  surfaceStyle: 'settings.agent.surfaceStyle',
  lightTheme: 'settings.themeLight',
  darkTheme: 'settings.themeDark',
  locale: 'settings.language',
  completionNotifications: 'settings.completionNotifications',
  approvalNotifications: 'settings.approvalNotifications',
  sendShortcut: 'settings.sendShortcut',
  bindings: 'shortcuts.title',
  model: 'settings.model',
  thinkingLevel: 'settings.agent.thinkingLevel',
  automatic: 'persona.automatic',
  mood: 'persona.mood',
  pleasantness: 'persona.pleasantness',
  activation: 'persona.activation',
  energy: 'persona.energy',
  maxConcurrent: 'plugins.maxConcurrent',
  timeoutMinutes: 'plugins.timeoutMinutes',
  maxTurns: 'plugins.maxTurns',
  avatar: 'bot.settings.avatar',
  delegateExecutor: 'bot.settings.delegateExecutor',
  delegateModel: 'bot.settings.delegateModel',
  delegateThinkingLevel: 'settings.agent.thinkingLevel',
  fileMemoryEnabled: 'longTerm.enabled'
}

const fieldLabel = (key: string) => (FIELD_LABEL_KEYS[key] ? t(FIELD_LABEL_KEYS[key]!) : key)

function formatScalar(key: string, value: unknown): string {
  if (value === undefined) return t('shortcuts.unset')
  if (value === null) return t(key === 'bindings' ? 'settings.agent.disabled' : 'model.default')
  if (typeof value === 'boolean') return t(value ? 'settings.notificationsOn' : 'settings.notificationsOff')
  if (typeof value === 'number') return String(value)
  if (isModelRef(value)) return `${value.provider}/${value.id}`
  if (typeof value === 'string') return key === 'bindings' && value === 'default' ? t('shortcuts.reset') : value
  return JSON.stringify(value)
}

function diffLine(label: string, before: unknown, after: unknown, valueKey: string, hasBefore: boolean): string {
  const nextText = formatScalar(valueKey, after)
  return hasBefore ? `• ${label}: ${formatScalar(valueKey, before)} → ${nextText}` : `• ${label}: → ${nextText}`
}

/** Formats one group's patch as human-readable `Before → After` bullets without leaking revisions. */
export function formatSettingsGroupLines(patch: ObjectValue, before?: SettingsGroupSnapshot): string[] {
  const beforeValues = before?.values as ObjectValue | undefined
  const beforeEffective = before?.effective as ObjectValue | undefined
  const lines: string[] = []
  for (const [key, nextValue] of Object.entries(patch)) {
    if (isRecord(nextValue) && !isModelRef(nextValue)) {
      const prevMap = (key === 'bindings' ? beforeEffective?.bindings : beforeValues?.[key]) as ObjectValue | undefined
      for (const [subKey, subVal] of Object.entries(nextValue)) {
        const label = key === 'mood' ? fieldLabel(subKey) : subKey
        lines.push(diffLine(label, prevMap?.[subKey], subVal, key, prevMap !== undefined && subKey in prevMap))
      }
    } else {
      lines.push(diffLine(fieldLabel(key), beforeValues?.[key], nextValue, key, beforeValues !== undefined))
    }
  }
  return lines
}

/** Formats one or more group updates into a complete block for approval cards. */
export function formatSettingsChangesDisplay(
  items: ReadonlyArray<{ group: SettingsGroup; patch: ObjectValue; before?: SettingsGroupSnapshot; applies?: SettingsApplication }>
): string {
  return items.map((item) => {
    const scopeHint = item.applies ?? item.before?.applies
    const header = scopeHint
      ? `[${t(GROUP_LABEL_KEYS[item.group])} (${item.group}) · ${t(APPLIES_LABEL_KEYS[scopeHint])}]`
      : `[${t(GROUP_LABEL_KEYS[item.group])} (${item.group})]`
    return [header, ...formatSettingsGroupLines(item.patch, item.before)].join('\n')
  }).join('\n\n')
}

/** Formats a locale-aware Toast payload directly in main so renderer displays it verbatim. */
export function formatAgentUpdatedToast(
  items: ReadonlyArray<{ group: SettingsGroup; patch: ObjectValue; before: SettingsGroupSnapshot }>,
  partialFailure: boolean
): { title: string; description?: string } {
  const sep = currentLocale().startsWith('zh') ? '、' : ', '
  const groups = items.map((item) => t(GROUP_LABEL_KEYS[item.group])).join(sep)
  const title = t(partialFailure ? 'settings.agent.toastPartial' : 'settings.agent.toastUpdated', { groups })
  const lines = items.flatMap((item) => formatSettingsGroupLines(item.patch, item.before)).slice(0, 4)
  return lines.length ? { title, description: lines.join('\n') } : { title }
}

/**
 * Computes the minimal revert patch restoring ONLY the fields touched by `appliedPatch` back to `beforeValues`.
 * Returns `null` when a changed field cannot be reverted cleanly via `SettingsService` (e.g. `defaults` previously unset).
 */
export function buildSettingsUndoPatch(
  group: SettingsGroup,
  appliedPatch: ObjectValue,
  beforeValues: SettingsValuesByGroup[SettingsGroup]
): ObjectValue | null {
  const prev = beforeValues as unknown as ObjectValue
  const revert: ObjectValue = {}
  for (const [key, patched] of Object.entries(appliedPatch)) {
    if (isRecord(patched) && !isModelRef(patched)) {
      const prevSub = (isRecord(prev[key]) ? prev[key] : {}) as ObjectValue
      const subRevert: ObjectValue = {}
      for (const subKey of Object.keys(patched)) {
        if (group === 'shortcuts' && key === 'bindings') {
          subRevert[subKey] = subKey in prevSub ? prevSub[subKey] : 'default'
        } else {
          if (!(subKey in prevSub)) return null
          subRevert[subKey] = prevSub[subKey]
        }
      }
      if (!Object.keys(subRevert).length) return null
      revert[key] = subRevert
    } else if (group === 'defaults') {
      if (prev[key] == null) return null
      revert[key] = prev[key]
    } else {
      revert[key] = prev[key] ?? null
    }
  }
  // Clearing model also clears thinkingLevel on review/subagents/bot; restore both together on undo.
  const pair: [string, string] | null =
    group === 'review' || group === 'subagents' ? ['model', 'thinkingLevel']
    : group === 'bot' ? ['delegateModel', 'delegateThinkingLevel']
    : null
  if (pair && pair[0] in appliedPatch && prev[pair[0]] && !(pair[1] in revert)) {
    revert[pair[1]] = prev[pair[1]] ?? null
  }
  return Object.keys(revert).length ? revert : null
}
