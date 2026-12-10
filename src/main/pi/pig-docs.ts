/**
 * Replaces the SDK's Pi CLI `docs` section in place with a minimal Pig runtime pointer
 * directing agents to Pig's bundled user guide on demand.
 *
 * The text stays identical across turns (preserving prompt caching with zero section patches)
 * and keeps the `<docs>` slot in its original position without exposing internal `$PIG_DIR` paths
 * or Pi CLI documentation that conflicts with Pig.
 */
import * as electron from 'electron'
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { join } from 'node:path'

export type PigDocsSurface = 'workspace' | 'bot' | 'subagent'

export function pigGuidePath(): string {
  return electron.app?.isPackaged
    ? join(process.resourcesPath, 'pig-guide.md')
    : join(electron.app?.getAppPath?.() ?? process.cwd(), 'resources', 'pig-guide.md')
}

export function pigDocsSection(surface: PigDocsSurface = 'workspace'): string {
  if (surface === 'subagent') {
    return [
      "You are running inside Pig, a desktop workspace. Do not edit Pig's internal app data files directly.",
      'Read Pig\'s guide only if explicitly asked about Pig itself:',
      `- Pig guide: ${pigGuidePath()}`
    ].join('\n')
  }
  const lead =
    surface === 'bot'
      ? "You are running inside Pig, a desktop workspace. Use Pig's built-in tools or Pig's Settings UI to change app configuration, persona, memory, or kanban rather than editing internal app data files directly."
      : "You are running inside Pig, a desktop workspace. Direct app-settings changes and cross-project task delegation are only available in the top-bar Bot surface; here, guide the user to Settings (or render an `open_settings` card via `show_widget`) or Bot, and never hand-edit internal app data files."
  return [
    lead,
    "Read Pig's guide only when the user asks about Pig itself (features, shortcuts, themes, permissions, Bot, persona/memory, MCP/Skills, or where Pig stores data):",
    `- Pig guide: ${pigGuidePath()}`
  ].join('\n')
}

export function createPigDocsExtension(surface: PigDocsSurface = 'workspace'): ExtensionFactory {
  return (pi) => {
    pi.on('before_agent_start', (event) => {
      const options = event.systemPromptOptions
      // A custom prompt (SYSTEM.md) drops the default docs section; adding one would only append it.
      if (options.customPrompt) return
      options.sections.docs = pigDocsSection(surface)
    })
  }
}

export const pigDocsExtension: ExtensionFactory = createPigDocsExtension('workspace')
