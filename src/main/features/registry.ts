/**
 * Unified registry of Pig's built-in inline features.
 * Every feature runs as a named Pi SDK `InlineExtension` (`<inline:<id>>`), eliminating jiti disk
 * loading, `extraResources` TS copies, and `globalThis` host bridges while preserving per-feature
 * capability grouping and permission source identity.
 */
import type { ExtensionFactory, InlineExtension } from '@earendil-works/pi-coding-agent'
import type { SessionToolProvider } from '../../shared/session-capabilities'

export type FeatureScope = 'project' | 'chat'

export type FeatureId =
  | 'review'
  | 'web'
  | 'subagents'
  | 'browser'
  | 'terminal'
  | 'processes'
  | 'settings'
  | 'kanban'
  | 'widgets'

export interface BuiltInFeatureEntry {
  id: FeatureId
  name: string
  scopes: readonly FeatureScope[]
  factory: ExtensionFactory
}

export const inlineFeaturePath = (id: FeatureId): string => `<inline:${id}>`
export const SETTINGS_EXTENSION_PATH = inlineFeaturePath('settings')

export const BUILT_IN_FEATURES: readonly BuiltInFeatureEntry[] = [
  { id: 'review', name: 'Review', scopes: ['project'], factory: async (pi) => (await import('./review')).default(pi) },
  { id: 'web', name: 'Web', scopes: ['project', 'chat'], factory: async (pi) => (await import('./web')).default(pi) },
  { id: 'subagents', name: 'Subagents', scopes: ['project', 'chat'], factory: async (pi) => (await import('./subagents/extension')).default(pi) },
  { id: 'browser', name: 'Browser', scopes: ['project', 'chat'], factory: async (pi) => (await import('./browser/extension')).default(pi) },
  { id: 'terminal', name: 'Terminal', scopes: ['project', 'chat'], factory: async (pi) => (await import('./terminal/extension')).default(pi) },
  { id: 'processes', name: 'Background Processes', scopes: ['project', 'chat'], factory: async (pi) => (await import('./processes/extension')).default(pi) },
  // Bot-only global preferences: never loaded into project/chat workspaces, kept here for provider display metadata.
  { id: 'settings', name: 'Settings', scopes: [], factory: async (pi) => (await import('../settings/extension')).default(pi) },
  { id: 'kanban', name: 'Board', scopes: ['project', 'chat'], factory: async (pi) => (await import('./kanban/extension')).default(pi) },
  { id: 'widgets', name: 'Widgets', scopes: ['project', 'chat'], factory: async (pi) => (await import('./widgets/extension')).default(pi) }
]

const FEATURE_BY_ID = new Map<FeatureId, BuiltInFeatureEntry>(BUILT_IN_FEATURES.map((entry) => [entry.id, entry]))
const BUILT_IN_FEATURE_PATHS = new Set(BUILT_IN_FEATURES.map((entry) => inlineFeaturePath(entry.id)))

export function isBuiltInFeaturePath(path: string): boolean {
  return BUILT_IN_FEATURE_PATHS.has(path)
}

/** Built-in features permitted for the main Bot session (web + settings + kanban + widgets). */
export function botMainFeatureIds(): FeatureId[] {
  return ['web', 'settings', 'kanban', 'widgets']
}

/** Resolve the managed overlay allowlist for Bot-delegated project runs. */
export function botManagedFeatureIds(overlay: { mode: 'read' | 'write'; browser?: boolean }): FeatureId[] {
  return [
    'web',
    'subagents',
    'kanban',
    ...(overlay.mode === 'write'
      ? (['processes', ...(overlay.browser ? ['browser'] : [])] as FeatureId[])
      : [])
  ]
}

export function enabledFeatureIds(scope: FeatureScope | 'any'): FeatureId[] {
  const ids: FeatureId[] = []
  for (const feature of BUILT_IN_FEATURES) {
    if (!feature.scopes.length || (scope !== 'any' && !feature.scopes.includes(scope))) continue
    ids.push(feature.id)
  }
  return ids
}

/**
 * Subagents inherit the parent's features, minus spawn itself (no recursion), browser/terminal
 * controls and background processes (owned by the parent's session), global settings, kanban,
 * and interactive widgets. Persona and memory are separately excluded via `identity: false`.
 */
const SUBAGENT_EXCLUDED = new Set<FeatureId>([
  'subagents',
  'browser',
  'terminal',
  'processes',
  'settings',
  'kanban',
  'widgets'
])

export function subagentFeatureIds(parentIds: readonly FeatureId[]): FeatureId[] {
  return parentIds.filter((id) => !SUBAGENT_EXCLUDED.has(id))
}

/**
 * Build named `InlineExtension` entries for the candidate features. Dynamic sessions (such as
 * Bot-managed runs that can later be taken over as ordinary project sessions) pass a live getter
 * so `resourceLoader.reload()` activates newly enabled features cleanly.
 */
export function buildFeatureExtensions(
  activeIds: () => readonly FeatureId[],
  candidateIds?: readonly FeatureId[]
): InlineExtension[] {
  const candidates = candidateIds ?? activeIds()
  return candidates.map((id) => {
    const entry = FEATURE_BY_ID.get(id)
    if (!entry) throw new Error(`Unknown built-in feature: ${id}`)
    return {
      name: id,
      factory: async (pi) => {
        if (activeIds().includes(id)) await entry.factory(pi)
      }
    }
  })
}

/** Built-in inline extension paths mapped to their display provider identity for session capability grouping. */
export function featureToolProviders(): Map<string, SessionToolProvider> {
  return new Map(BUILT_IN_FEATURES.map((feature) => [
    inlineFeaturePath(feature.id),
    { kind: 'pig', id: feature.id, name: feature.name }
  ]))
}
