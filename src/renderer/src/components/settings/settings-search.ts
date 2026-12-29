/**
 * Bilingual search index and ranking for SettingsPage across all sections, key setting rows,
 * Persona/Memory sub-tabs, and dynamic keyboard shortcuts.
 */
import { LOCALES, translate, type Locale, type MessageKey } from '../../../../shared/i18n'
import { SHORTCUT_ACTIONS, SHORTCUT_DEFINITIONS } from '../../../../shared/shortcuts'

export type SettingsSectionId =
  | 'general'
  | 'bot'
  | 'persona-memory'
  | 'shortcuts'
  | 'theme'
  | 'providers'
  | 'external-agents'
  | 'mcp'
  | 'skills'
  | 'permissions'
  | 'remote'

export type PersonaMemoryTab = 'persona' | 'memory' | 'long-term'

export interface SettingsSearchEntry {
  id: string
  section: SettingsSectionId
  isSection?: boolean
  titleKey?: MessageKey
  titleText?: string
  descriptionKey?: MessageKey
  /** Exact row title or heading key used to locate & highlight the matching control after navigation. */
  targetKey?: MessageKey
  targetText?: string
  personaTab?: PersonaMemoryTab
  keywords?: readonly string[]
}

export interface SettingsSearchResult {
  entry: SettingsSearchEntry
  title: string
  description: string
  sectionTitle: string
  score: number
}

export const SECTION_TITLE_KEYS: Record<SettingsSectionId, MessageKey> = {
  general: 'settings.sectionGeneral',
  bot: 'settings.sectionBot',
  'persona-memory': 'features.title',
  shortcuts: 'shortcuts.title',
  theme: 'settings.sectionTheme',
  providers: 'settings.sectionProviders',
  'external-agents': 'settings.sectionExternalAgents',
  mcp: 'mcp.title',
  skills: 'skills.title',
  permissions: 'permissions.title',
  remote: 'settings.sectionRemote'
}

const STATIC_ENTRIES: readonly SettingsSearchEntry[] = [
  // Sections
  { id: 'section:general', section: 'general', isSection: true, titleKey: 'settings.sectionGeneral', descriptionKey: 'settings.sectionGeneralDescription', keywords: ['general', 'core'] },
  { id: 'section:bot', section: 'bot', isSection: true, titleKey: 'settings.sectionBot', descriptionKey: 'settings.sectionBotDescription', keywords: ['bot', 'assistant'] },
  { id: 'section:persona-memory', section: 'persona-memory', isSection: true, titleKey: 'features.title', descriptionKey: 'features.description', keywords: ['persona', 'memory', 'soul', 'user', 'om', 'dream'] },
  { id: 'section:shortcuts', section: 'shortcuts', isSection: true, titleKey: 'shortcuts.title', descriptionKey: 'shortcuts.description', keywords: ['shortcut', 'hotkey', 'keybinding'] },
  { id: 'section:theme', section: 'theme', isSection: true, titleKey: 'settings.sectionTheme', descriptionKey: 'settings.sectionThemeDescription', keywords: ['appearance', 'theme', 'palette', 'color', 'dark', 'light', 'glass'] },
  { id: 'section:providers', section: 'providers', isSection: true, titleKey: 'settings.sectionProviders', descriptionKey: 'settings.sectionProvidersDescription', keywords: ['provider', 'api key', 'oauth', 'subscription', 'openai', 'anthropic', 'gemini'] },
  { id: 'section:external-agents', section: 'external-agents', isSection: true, titleKey: 'settings.sectionExternalAgents', descriptionKey: 'settings.sectionExternalAgentsDescription', keywords: ['external', 'cli', 'agy', 'antigravity', 'claude', 'codex', 'acp'] },
  { id: 'section:mcp', section: 'mcp', isSection: true, titleKey: 'mcp.title', descriptionKey: 'mcp.description', keywords: ['mcp', 'server', 'tools', 'codemode', 'market'] },
  { id: 'section:skills', section: 'skills', isSection: true, titleKey: 'skills.title', descriptionKey: 'skills.description', keywords: ['skills', 'skill', 'discover'] },
  { id: 'section:permissions', section: 'permissions', isSection: true, titleKey: 'permissions.title', descriptionKey: 'permissions.description', keywords: ['permission', 'sandbox', 'security', 'approval', 'read-only', 'full-access'] },
  { id: 'section:remote', section: 'remote', isSection: true, titleKey: 'settings.sectionRemote', descriptionKey: 'settings.sectionRemoteDescription', keywords: ['mobile', 'ios', 'iphone', 'qr', 'remote', 'pair', 'tailscale'] },

  // General
  { id: 'general:language', section: 'general', titleKey: 'settings.language', descriptionKey: 'settings.languageDescription', targetKey: 'settings.language', keywords: ['locale', 'chinese', 'english', 'i18n'] },
  { id: 'general:completion-notifications', section: 'general', titleKey: 'settings.completionNotifications', descriptionKey: 'settings.completionNotificationsDescription', targetKey: 'settings.completionNotifications', keywords: ['notification', 'alert'] },
  { id: 'general:approval-notifications', section: 'general', titleKey: 'settings.approvalNotifications', descriptionKey: 'settings.approvalNotificationsDescription', targetKey: 'settings.approvalNotifications', keywords: ['notification', 'approval', 'permission'] },
  { id: 'general:default-model', section: 'general', titleKey: 'settings.defaultModel', descriptionKey: 'settings.defaultModelDescription', targetKey: 'settings.defaultModel', keywords: ['model', 'thinking', 'effort', 'reasoning'] },
  { id: 'general:scoped-models', section: 'general', titleKey: 'model.scope', descriptionKey: 'model.scopeDescription', targetKey: 'model.scope', keywords: ['model', 'scope', 'filter'] },
  { id: 'general:review', section: 'general', titleText: 'Review', descriptionKey: 'plugins.reviewModelHint', targetText: 'Review', keywords: ['review', 'code review', 'diff'] },
  { id: 'general:web', section: 'general', titleText: 'Web', descriptionKey: 'webSearch.defaultProviderHint', targetText: 'Web', keywords: ['web', 'search', 'exa', 'tavily', 'brave', 'serper', 'perplexity'] },
  { id: 'general:subagents', section: 'general', titleText: 'Subagents', descriptionKey: 'plugins.subagentModelHint', targetText: 'Subagents', keywords: ['subagent', 'agent', 'concurrent'] },
  { id: 'general:voice', section: 'general', titleKey: 'voice.engineTitle', descriptionKey: 'voice.engineDescription', targetKey: 'voice.engineTitle', keywords: ['voice', 'speech', 'asr', 'mic', 'microphone', 'qwen', 'apple', '语音', '麦克风', '千问'] },
  { id: 'general:updates', section: 'general', titleKey: 'updates.sectionTitle', descriptionKey: 'updates.statusIdle', targetKey: 'updates.autoCheck', keywords: ['update', 'version', 'upgrade', 'release'] },
  { id: 'general:browser-cache', section: 'general', titleKey: 'settings.browserCacheTitle', targetKey: 'settings.browserCacheTitle', keywords: ['browser', 'cache', 'storage', 'clear'] },
  { id: 'general:onboarding', section: 'general', titleKey: 'onboarding.settingsGuideTitle', targetKey: 'onboarding.settingsGuideTitle', keywords: ['onboarding', 'welcome', 'guide'] },

  // Bot
  { id: 'bot:avatar', section: 'bot', titleKey: 'bot.settings.avatar', descriptionKey: 'bot.settings.avatarDescription', targetKey: 'bot.settings.avatar', keywords: ['bot', 'avatar', 'icon', 'orb'] },
  { id: 'bot:executor', section: 'bot', titleKey: 'bot.settings.delegateExecutor', descriptionKey: 'bot.settings.delegateExecutorDescription', targetKey: 'bot.settings.delegateExecutor', keywords: ['bot', 'executor', 'agy', 'pi', 'external'] },
  { id: 'bot:model', section: 'bot', titleKey: 'bot.settings.delegateModel', descriptionKey: 'bot.settings.delegateModelDescription', targetKey: 'bot.settings.delegateModel', keywords: ['bot', 'model', 'thinking'] },

  // Persona & Memory
  { id: 'persona:mood', section: 'persona-memory', personaTab: 'persona', titleKey: 'persona.mood', targetKey: 'persona.mood', keywords: ['persona', 'mood', 'soul', 'user'] },
  { id: 'persona:automatic', section: 'persona-memory', personaTab: 'persona', titleKey: 'persona.automatic', descriptionKey: 'persona.automaticHint', targetKey: 'persona.automatic', keywords: ['persona', 'mood', 'auto'] },
  { id: 'persona:observer', section: 'persona-memory', personaTab: 'persona', titleKey: 'persona.observer', descriptionKey: 'persona.observerHint', targetKey: 'persona.observer', keywords: ['persona', 'observer', 'mood', 'model'] },
  { id: 'memory:observational', section: 'persona-memory', personaTab: 'memory', titleKey: 'longTerm.observational', descriptionKey: 'plugins.memoryModelHint', targetKey: 'plugins.memoryModel', keywords: ['om', 'observational', 'memory', 'compaction', 'model'] },
  { id: 'memory:compaction', section: 'persona-memory', personaTab: 'memory', titleKey: 'plugins.compactAfterTokensMode', descriptionKey: 'plugins.compactAfterTokensModeHint', targetKey: 'plugins.compactAfterTokensMode', keywords: ['compact', 'compaction', 'token', 'ratio'] },
  { id: 'memory:passive', section: 'persona-memory', personaTab: 'memory', titleKey: 'plugins.passive', descriptionKey: 'plugins.passiveHint', targetKey: 'plugins.passive', keywords: ['passive', 'pause', 'memory'] },
  { id: 'long-term:enabled', section: 'persona-memory', personaTab: 'long-term', titleKey: 'longTerm.enabled', descriptionKey: 'longTerm.enabledHint', targetKey: 'longTerm.enabled', keywords: ['long-term', 'file memory'] },
  { id: 'long-term:browse', section: 'persona-memory', personaTab: 'long-term', titleKey: 'longTerm.browse', descriptionKey: 'longTerm.browseHint', targetKey: 'longTerm.browse', keywords: ['memory', 'files', 'browse'] },
  { id: 'long-term:dream', section: 'persona-memory', personaTab: 'long-term', titleKey: 'dream.title', descriptionKey: 'dream.description', targetKey: 'dream.title', keywords: ['dream', 'memory', 'consolidate'] },
  { id: 'long-term:audit', section: 'persona-memory', personaTab: 'long-term', titleKey: 'dream.auditTitle', descriptionKey: 'dream.auditDescription', targetKey: 'dream.auditTitle', keywords: ['audit', 'health', 'repair', 'memory'] },

  // Shortcuts (send shortcut + dynamic shortcut actions below)
  { id: 'shortcuts:send', section: 'shortcuts', titleKey: 'settings.sendShortcut', targetKey: 'settings.sendShortcut', keywords: ['enter', 'cmd+enter', 'ctrl+enter', 'newline'] },

  // Theme / Appearance
  { id: 'theme:appearance', section: 'theme', titleKey: 'settings.appearance', descriptionKey: 'settings.appearanceDescription', targetKey: 'settings.appearance', keywords: ['dark', 'light', 'system', 'mode'] },
  { id: 'theme:light', section: 'theme', titleKey: 'settings.themeLight', descriptionKey: 'settings.themeLightDescription', targetKey: 'settings.themeLight', keywords: ['palette', 'light', 'color'] },
  { id: 'theme:dark', section: 'theme', titleKey: 'settings.themeDark', descriptionKey: 'settings.themeDarkDescription', targetKey: 'settings.themeDark', keywords: ['palette', 'dark', 'color'] },
  { id: 'theme:custom', section: 'theme', titleKey: 'settings.themeCustomSection', descriptionKey: 'settings.themeCustomDescription', targetKey: 'settings.themeCustomSection', keywords: ['custom', 'json', 'import', 'export', 'theme'] },

  // Providers
  { id: 'providers:custom', section: 'providers', titleKey: 'providers.custom.sectionTitle', descriptionKey: 'providers.custom.sectionDescription', targetKey: 'providers.custom.sectionTitle', keywords: ['custom', 'gateway', 'base url', 'openai', 'compatible', 'proxy'] },

  // External Agents
  { id: 'external:default-mode', section: 'external-agents', titleKey: 'externalAgents.defaultMode', descriptionKey: 'externalAgents.defaultModeDesc', targetKey: 'externalAgents.defaultMode', keywords: ['gui', 'terminal', 'pty', 'acp', 'agy', 'codex', 'claude'] },
  { id: 'external:skip-permissions', section: 'external-agents', titleKey: 'externalAgents.skipPermissionsDefault', targetKey: 'externalAgents.skipPermissionsDefault', keywords: ['skip', 'permission', 'auto', 'approve', 'dangerously', 'agy', 'codex', 'claude'] },
  { id: 'external:builtin-browser', section: 'external-agents', titleKey: 'externalAgents.builtinBrowser', targetKey: 'externalAgents.builtinBrowser', keywords: ['browser', 'pig-ctl', 'web', 'agy', 'codex', 'claude'] },
  { id: 'external:builtin-terminal', section: 'external-agents', titleKey: 'externalAgents.builtinTerminal', targetKey: 'externalAgents.builtinTerminal', keywords: ['terminal', 'pig-ctl', 'pty', 'agy', 'codex', 'claude'] },

  // Permissions
  { id: 'permissions:default-mode', section: 'permissions', titleKey: 'permissions.defaultMode', descriptionKey: 'permissions.defaultModeDescription', targetKey: 'permissions.defaultMode', keywords: ['read-only', 'default', 'full-access', 'sandbox'] },

  // Mobile / Remote
  { id: 'remote:enabled', section: 'remote', titleKey: 'remote.enabled', descriptionKey: 'remote.enabledDescription', targetKey: 'remote.enabled', keywords: ['mobile', 'ios', 'iphone', 'remote', 'server'] },
  { id: 'remote:pair', section: 'remote', titleKey: 'remote.pairTitle', descriptionKey: 'remote.pairDescription', targetKey: 'remote.pairTitle', keywords: ['qr', 'pair', 'scan', 'iphone'] },
  { id: 'remote:keep-awake', section: 'remote', titleKey: 'remote.keepAwake', descriptionKey: 'remote.keepAwakeDescription', targetKey: 'remote.keepAwake', keywords: ['sleep', 'awake', 'power'] }
]

const SHORTCUT_ENTRIES: readonly SettingsSearchEntry[] = SHORTCUT_ACTIONS.map((actionId) => ({
  id: `shortcut:${actionId}`,
  section: 'shortcuts',
  titleKey: `shortcuts.actions.${actionId}` as MessageKey,
  targetKey: `shortcuts.actions.${actionId}` as MessageKey,
  keywords: ['shortcut', 'hotkey', actionId, SHORTCUT_DEFINITIONS[actionId].group]
}))

export const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  ...STATIC_ENTRIES,
  ...SHORTCUT_ENTRIES
]

function resolveText(locale: Locale, key?: MessageKey, fallbackText?: string): string {
  if (key) return translate(locale, key)
  return fallbackText ?? ''
}

function normalizeSearchable(value: string): string {
  const lower = value.toLowerCase()
  const compact = lower.replace(/-/g, '')
  return compact === lower ? lower : `${lower} ${compact}`
}

export function resolveSearchTargetText(entry: SettingsSearchEntry, locale: Locale): string | null {
  if (entry.targetKey) return translate(locale, entry.targetKey)
  if (entry.targetText) return entry.targetText
  return null
}

export function searchSettings(query: string, locale: Locale, limit = 24): SettingsSearchResult[] {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return []
  const tokens = trimmed.split(/\s+/).filter(Boolean).map((token) => token.replace(/-/g, ''))
  if (tokens.length === 0) return []

  const results: SettingsSearchResult[] = []

  for (const entry of SETTINGS_SEARCH_ENTRIES) {
    const title = resolveText(locale, entry.titleKey, entry.titleText)
    const description = entry.descriptionKey ? translate(locale, entry.descriptionKey) : ''
    const sectionTitle = translate(locale, SECTION_TITLE_KEYS[entry.section])

    const allTitles = LOCALES.map((loc) => resolveText(loc, entry.titleKey, entry.titleText))
    const allDescriptions = entry.descriptionKey
      ? LOCALES.map((loc) => translate(loc, entry.descriptionKey!))
      : []
    const allSectionTitles = LOCALES.map((loc) => translate(loc, SECTION_TITLE_KEYS[entry.section]))

    const titleNorms = allTitles.map((text) => text.toLowerCase().replace(/-/g, ''))
    const descNorm = normalizeSearchable(allDescriptions.join(' '))
    const sectionNorm = normalizeSearchable(allSectionTitles.join(' '))
    const keywordsNorm = normalizeSearchable((entry.keywords ?? []).join(' '))
    const haystack = `${titleNorms.join(' ')} ${keywordsNorm} ${sectionNorm} ${descNorm}`

    let matchedAll = true
    let score = 0
    for (const token of tokens) {
      if (!haystack.includes(token)) {
        matchedAll = false
        break
      }
      if (titleNorms.some((t) => t === token)) score += 120
      else if (titleNorms.some((t) => t.startsWith(token))) score += 85
      else if (titleNorms.some((t) => t.includes(token))) score += 60
      else if (keywordsNorm.includes(token)) score += 40
      else if (sectionNorm.includes(token)) score += 25
      else score += 15
    }
    if (!matchedAll) continue

    const queryCompact = trimmed.replace(/-/g, '')
    if (entry.isSection && titleNorms.some((t) => t.includes(queryCompact))) {
      score += 20
    }
    results.push({ entry, title, description, sectionTitle, score })
  }

  results.sort((a, b) => b.score - a.score || (a.entry.isSection ? -1 : b.entry.isSection ? 1 : 0))
  return results.slice(0, limit)
}
