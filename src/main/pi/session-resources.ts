/** Load only Pig-approved extensions, with optional workspace isolation (e.g. Bot) for instructions and skills. */
import { readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { applySkillPreferences, listSkillChoices } from '../skills/manager'
import { capability, readSessionCapabilities } from './session-capabilities'
import type { SessionCapability } from '../../shared/session-capabilities'
import {
  DefaultResourceLoader,
  getAgentDir,
  SettingsManager,
  type ResourceLoader,
  type InlineExtension
} from '@earendil-works/pi-coding-agent'

function isInside(file: string, root: string): boolean {
  const base = resolve(root)
  const target = resolve(file)
  return target === base || target.startsWith(base + sep)
}

export function sessionResourceSettings(cwd: string, agentDir: string): SettingsManager {
  // ResourceLoader resolves packages even with noExtensions=true, potentially running install scripts.
  // Only Pig's explicitly approved package paths may participate in extension loading.
  return SettingsManager.fromStorage({
    withLock(scope, fn) {
      const path = scope === 'global' ? join(agentDir, 'settings.json') : join(cwd, '.pi', 'settings.json')
      let text: string | undefined
      try {
        const settings: unknown = JSON.parse(readFileSync(path, 'utf8'))
        if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error(`Invalid Pi settings: ${path}`)
        text = JSON.stringify({ ...settings, packages: [] })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      // Read-only by design: Pig owns extension allowlisting and its own settings files, and the
      // Pi extension API exposes no settings writer, so any write here indicates misuse.
      const next = fn(text)
      if (next !== undefined) throw new Error('Pi settings are read-only in Pig sessions')
    }
  })
}

export interface SessionResourceOptions {
  settingsManager?: SettingsManager
  extensionFactories?: InlineExtension[]
  additionalExtensionPaths?: string[]
  extensionsOverride?: NonNullable<ConstructorParameters<typeof DefaultResourceLoader>[0]['extensionsOverride']>
  appendSystemPrompt?: string[]
  sessionId?: string
  /** Receives the SDK's skills before Pig's preferences, so the full list can be built on demand. */
  onSkillBase?: (base: SkillBase) => void
}
type SkillBase = Parameters<typeof applySkillPreferences>[0]

function sessionSkills(base: SkillBase, isolated: boolean, options: SessionResourceOptions) {
  options.onSkillBase?.(base)
  const overrides = options.sessionId ? readSessionCapabilities(options.sessionId).skills : {}
  return applySkillPreferences(base, isolated, overrides)
}

export function sessionSkillChoices(base: SkillBase, isolated: boolean, overrides: Record<string, boolean>): SessionCapability[] {
  return listSkillChoices(base, isolated).map(({ skill, defaultEnabled, source }) =>
    ({ ...capability(skill.filePath, skill.name, defaultEnabled, overrides, skill.description), source }))
}

export async function createNoExtensionsResourceLoader(cwd: string, options: SessionResourceOptions = {}): Promise<ResourceLoader> {
  const agentDir = getAgentDir()
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager: options.settingsManager ?? sessionResourceSettings(cwd, agentDir),
    extensionFactories: options.extensionFactories,
    noExtensions: true,
    additionalExtensionPaths: options.additionalExtensionPaths ?? [],
    ...(options.extensionsOverride ? { extensionsOverride: options.extensionsOverride } : {}),
    skillsOverride: (base) => sessionSkills(base, false, options),
    ...(options.appendSystemPrompt?.length ? { appendSystemPrompt: options.appendSystemPrompt } : {})
  })
  await loader.reload()
  return loader
}

export async function createIsolatedResourceLoader(cwd: string, options: SessionResourceOptions = {}): Promise<ResourceLoader> {
  const agentDir = getAgentDir()
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager: options.settingsManager ?? sessionResourceSettings(cwd, agentDir),
    extensionFactories: options.extensionFactories,
    noExtensions: true,
    additionalExtensionPaths: options.additionalExtensionPaths ?? [],
    ...(options.extensionsOverride ? { extensionsOverride: options.extensionsOverride } : {}),
    agentsFilesOverride: ({ agentsFiles }) => ({
      agentsFiles: agentsFiles.filter((file) => isInside(file.path, agentDir))
    }),
    skillsOverride: (base) => sessionSkills(base, true, options),
    ...(options.appendSystemPrompt?.length ? { appendSystemPrompt: options.appendSystemPrompt } : {})
  })
  await loader.reload()
  return loader
}
