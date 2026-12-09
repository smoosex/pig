/**
 * Fixed built-in Pig extension registry and Review model preference storage.
 * All 9 bundled system plugins are enabled by default without external plugin installation or
 * per-plugin scope overrides: Review runs in project workspaces only, while the remaining 8 run
 * across both project and legacy chat workspaces. Per-session tool switches remain available.
 */
import { app } from 'electron'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { SessionToolProvider } from '../../shared/session-capabilities'
import { pigPath } from '../pig-dir'
import { readReviewSettingsFile, reviewSettingsSchema } from '../plugins/pig-review/settings'
import { saveNamespacedSettings } from '../settings/json-file'
import { genUiToolPath, kanbanToolPath, sessionToolPath as sessionPath, settingsToolPath } from './system-plugin-paths'

export type PluginScope = 'project' | 'chat'

// Tests mock electron with a partial app object, so fall back to the project root.
const appPath = () => typeof app.getAppPath === 'function' ? app.getAppPath() : process.cwd()
export const reviewPath = () => app.isPackaged
  ? join(process.resourcesPath, 'system-plugins', 'pig-review', 'index.ts')
  : join(appPath(), 'src', 'main', 'plugins', 'pig-review', 'index.ts')
const subagentPath = () => app.isPackaged
  ? join(process.resourcesPath, 'system-plugins', 'pig-subagent', 'index.ts')
  : join(appPath(), 'src', 'main', 'plugins', 'pig-subagent', 'index.ts')
const browserPath = () => app.isPackaged
  ? join(process.resourcesPath, 'system-plugins', 'pig-browser', 'index.ts')
  : join(appPath(), 'src', 'main', 'plugins', 'pig-browser', 'index.ts')
const terminalPath = () => app.isPackaged
  ? join(process.resourcesPath, 'system-plugins', 'pig-terminal', 'index.ts')
  : join(appPath(), 'src', 'main', 'plugins', 'pig-terminal', 'index.ts')
const processPath = () => app.isPackaged
  ? join(process.resourcesPath, 'system-plugins', 'pig-process', 'index.ts')
  : join(appPath(), 'src', 'main', 'plugins', 'pig-process', 'index.ts')
const webAccessPath = () => app.isPackaged
  ? join(process.resourcesPath, 'system-plugins', 'pig-web', 'index.js')
  : join(appPath(), 'out', 'system-plugins', 'pig-web', 'index.js')

interface BuiltInPluginEntry {
  id: string
  name: string
  label: string
  scopes: readonly PluginScope[]
  path: () => string
}

const BUILT_IN_PLUGINS: readonly BuiltInPluginEntry[] = [
  { id: 'pig-review', name: 'Review', label: 'code review', scopes: ['project'], path: reviewPath },
  { id: 'pig-web', name: 'Web', label: 'web access', scopes: ['project', 'chat'], path: webAccessPath },
  { id: 'pig-subagent', name: 'Subagents', label: 'subagent', scopes: ['project', 'chat'], path: subagentPath },
  { id: 'pig-browser', name: 'Browser', label: 'browser', scopes: ['project', 'chat'], path: browserPath },
  { id: 'pig-terminal', name: 'Terminal', label: 'terminal', scopes: ['project', 'chat'], path: terminalPath },
  { id: 'pig-process', name: 'Background Processes', label: 'background process', scopes: ['project', 'chat'], path: processPath },
  { id: 'pig-settings', name: 'Settings', label: 'settings', scopes: ['project', 'chat'], path: settingsToolPath },
  { id: 'pig-session', name: 'Sessions', label: 'session', scopes: ['project', 'chat'], path: sessionPath },
  { id: 'pig-kanban', name: 'Board', label: 'kanban', scopes: ['project', 'chat'], path: kanbanToolPath },
  { id: 'pig-gen-ui', name: 'Interactive UI', label: 'interactive ui', scopes: ['project', 'chat'], path: genUiToolPath }
]

/** Built-in plugins permitted for the main Bot session per §5.2 matrix (pig-web + pig-settings + pig-kanban + pig-gen-ui). */
export function botMainPluginPaths(): string[] {
  const paths: string[] = []
  const web = webAccessPath()
  if (existsSync(web)) paths.push(web)
  const settings = settingsToolPath()
  if (existsSync(settings)) paths.push(settings)
  const kanban = kanbanToolPath()
  if (existsSync(kanban)) paths.push(kanban)
  const genUi = genUiToolPath()
  if (existsSync(genUi)) paths.push(genUi)
  return paths
}

/** Resolve the managed overlay allowlist for Bot-delegated project runs. */
export async function botManagedPluginPaths(overlay: { mode: 'read' | 'write'; browser?: boolean }): Promise<string[]> {
  const allowed = [
    webAccessPath(),
    subagentPath(),
    kanbanToolPath(),
    ...(overlay.mode === 'write' ? [
      processPath(),
      ...(overlay.browser ? [browserPath()] : [])
    ] : [])
  ]
  return allowed.filter((path) => existsSync(path))
}

export async function enabledPluginPaths(scope: PluginScope | 'any'): Promise<string[]> {
  const paths: string[] = []
  for (const bundled of BUILT_IN_PLUGINS) {
    if (scope !== 'any' && !bundled.scopes.includes(scope)) continue
    const path = bundled.path()
    if (!existsSync(path)) {
      console.warn(`Bundled ${bundled.label} extension is missing: ${path}`)
      continue
    }
    paths.push(path)
  }
  return [...new Set(paths)]
}

/** Subagents inherit the parent's plugins, minus spawn itself (no recursion), browser/terminal controls and
 * background processes (owned by the parent's session, which a subagent cannot manage), and
 * application settings (only the parent handles the user's global preferences).
 * Persona and memory are separately excluded by createSessionRuntime's identity:false. */
export function subagentPluginPaths(parentPaths: string[]): string[] {
  const excluded = new Set([subagentPath(), browserPath(), terminalPath(), processPath(), settingsToolPath(), sessionPath(), kanbanToolPath(), genUiToolPath()].map((path) => resolve(path)))
  return parentPaths.filter((path) => !excluded.has(resolve(path)))
}

/** Built-in extension paths mapped to their display provider identity for session capability grouping. */
export function toolProvidersByPath(): Map<string, SessionToolProvider> {
  return new Map(BUILT_IN_PLUGINS.map((plugin) => [
    resolve(plugin.path()),
    { kind: 'pig', id: plugin.id, name: plugin.name }
  ]))
}

let mutation: Promise<void> = Promise.resolve()
function serialize<T>(action: () => Promise<T>): Promise<T> {
  const result = mutation.then(action)
  mutation = result.then(() => undefined, () => undefined)
  return result
}

function reviewValues(settings: Record<string, unknown>): Record<string, string | number | boolean> {
  const node = settings[reviewSettingsSchema.namespace]
  if (!node || typeof node !== 'object' || Array.isArray(node)) return {}
  const values: Record<string, string | number | boolean> = {}
  for (const field of reviewSettingsSchema.fields) {
    const value = (node as Record<string, unknown>)[field.key]
    if (typeof value === 'string') values[field.key] = value
  }
  return values
}

export async function getPluginSettings(id: string): Promise<Record<string, string | number | boolean>> {
  await mutation
  if (id !== 'pig-review') throw new Error('Plugin not found')
  return reviewValues(await readReviewSettingsFile(pigPath()))
}

export function setPluginSettings(
  id: string,
  patch: Record<string, string | number | boolean | null>,
  check?: (current: Record<string, string | number | boolean>) => void
): Promise<Record<string, string | number | boolean>> {
  return serialize(async () => {
    if (id !== 'pig-review') throw new Error('Plugin not found')
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid plugin settings')
    for (const [key, value] of Object.entries(patch)) {
      const field = reviewSettingsSchema.fields.find((item) => item.key === key)
      if (!field) throw new Error(`Unknown plugin setting: ${key}`)
      if (value === null) continue
      if (field.type === 'string' && typeof value !== 'string') throw new Error(`Expected string: ${key}`)
      if (field.type === 'select' && (typeof value !== 'string' || !field.options?.includes(value))) throw new Error(`Invalid choice: ${key}`)
    }
    const path = pigPath('plugin-settings', `${reviewSettingsSchema.namespace}.json`)
    const settings = await readReviewSettingsFile(pigPath())
    check?.(reviewValues(settings))
    const previous = settings[reviewSettingsSchema.namespace]
    if (previous !== undefined && (!previous || typeof previous !== 'object' || Array.isArray(previous))) {
      throw new Error('Invalid plugin config namespace')
    }
    const next: Record<string, unknown> = { ...(previous as Record<string, unknown> | undefined) }
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete next[key]
      else next[key] = value
    }
    for (const key of ['provider', 'modelId']) {
      if (typeof next[key] === 'string') {
        const value = (next[key] as string).trim()
        if (value) next[key] = value
        else delete next[key]
      }
    }
    if (Boolean(next.provider) !== Boolean(next.modelId)) {
      throw new Error('Review model requires both provider and model ID')
    }
    settings[reviewSettingsSchema.namespace] = next
    await saveNamespacedSettings(path, settings)
    return reviewValues(settings)
  })
}
