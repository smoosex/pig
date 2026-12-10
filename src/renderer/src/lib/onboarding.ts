/**
 * Pure gating and progress helpers for Pig's first-run onboarding wizard and in-app quick-start checklist.
 * Kept free of React/IPC imports so startup and upgrade exemption rules stay directly unit-testable.
 */
import type { OnboardingState, ProjectGroup, SessionModelInfo, SettingsProvider } from '../../../shared/api'

/** Built-in provider IDs highlighted as top quick-connect cards in Step 2 (ordered by priority). */
export const POPULAR_PROVIDER_IDS = [
  'anthropic',
  'openai',
  'google',
  'github-copilot',
  'deepseek',
  'openrouter'
] as const

export type ChecklistItemId = 'model' | 'project' | 'firstChat' | 'bot' | 'explore'

export interface ChecklistItem {
  id: ChecklistItemId
  done: boolean
}

export type AutoOpenDecision = 'wait' | 'open' | 'skip'

export function selectPopularProviders(providers: readonly SettingsProvider[]): SettingsProvider[] {
  const byId = new Map(providers.map((provider) => [provider.id, provider]))
  const picked: SettingsProvider[] = []
  for (const id of POPULAR_PROVIDER_IDS) {
    const provider = byId.get(id)
    if (provider && (provider.oauth || provider.apiKey)) picked.push(provider)
  }
  return picked
}

export function hasAnyProjectSession(projects: readonly ProjectGroup[]): boolean {
  return projects.some(
    (project) =>
      project.sessions.length > 0 ||
      Boolean(project.worktrees?.some((worktree) => worktree.sessions.length > 0))
  )
}

function isStoredProvider(provider: SettingsProvider): boolean {
  return provider.configured && (provider.using === 'oauth' || provider.source === 'stored')
}

/**
 * Resolve cold-start onboarding without delaying returning users on `modelCatalogLoaded`.
 * Shell-inherited env API keys do not exempt a brand-new install from onboarding.
 */
export function resolveAutoOpenOnboarding(input: {
  settingsSettled: boolean
  settingsLoaded: boolean
  workspaceSettled: boolean
  workspaceRestoreReady: boolean
  modelCatalogLoaded: boolean
  onboarding: OnboardingState
  providers: readonly SettingsProvider[]
  models: readonly SessionModelInfo[]
  projects: readonly ProjectGroup[]
}): AutoOpenDecision {
  if (!input.settingsSettled || !input.workspaceSettled) return 'wait'
  if (!input.settingsLoaded || !input.workspaceRestoreReady) return 'skip'
  if (input.onboarding.completed || input.projects.length > 0 || input.providers.some(isStoredProvider)) return 'skip'
  if (!input.modelCatalogLoaded) return 'wait'
  const externalProviderIds = new Set(
    input.providers
      .filter((provider) => provider.configured && !isStoredProvider(provider))
      .map((provider) => provider.id)
  )
  return input.models.some((model) => !externalProviderIds.has(model.provider)) ? 'skip' : 'open'
}

export function deriveChecklistItems(input: {
  onboarding: OnboardingState
  providers: readonly SettingsProvider[]
  models: readonly SessionModelInfo[]
  projects: readonly ProjectGroup[]
  botOpen: boolean
}): ChecklistItem[] {
  return [
    { id: 'model', done: input.providers.some((provider) => provider.configured) || input.models.length > 0 },
    { id: 'project', done: input.projects.length > 0 },
    { id: 'firstChat', done: Boolean(input.onboarding.triedStarterPrompt) || hasAnyProjectSession(input.projects) },
    { id: 'bot', done: Boolean(input.onboarding.triedBot) || input.botOpen },
    { id: 'explore', done: Boolean(input.onboarding.exploredExtras) }
  ]
}

export function shouldShowChecklist(input: {
  settingsLoaded: boolean
  workspaceRestoreReady: boolean
  modelCatalogLoaded: boolean
  onboarding: OnboardingState
  items: readonly ChecklistItem[]
}): boolean {
  if (!input.settingsLoaded || !input.workspaceRestoreReady || !input.modelCatalogLoaded) return false
  if (input.onboarding.checklistDismissed || input.items.every((item) => item.done)) return false
  // Veteran users who upgraded before onboarding existed and already chat actively are not prompted.
  if (!input.onboarding.completed) {
    const coreDone = input.items
      .filter((item) => item.id === 'model' || item.id === 'project' || item.id === 'firstChat')
      .every((item) => item.done)
    if (coreDone) return false
  }
  return true
}
