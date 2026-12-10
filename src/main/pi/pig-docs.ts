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

export function pigGuidePath(): string {
  return electron.app?.isPackaged
    ? join(process.resourcesPath, 'pig-guide.md')
    : join(electron.app?.getAppPath?.() ?? process.cwd(), 'resources', 'pig-guide.md')
}

export function pigDocsSection(): string {
  return [
    "You are running inside Pig, a desktop workspace. Use Pig's built-in tools (when available) or Pig's Settings UI to change app configuration, persona, memory, or kanban rather than editing internal app data files directly.",
    "Read Pig's guide only when the user asks about Pig itself (features, shortcuts, themes, permissions, Bot, persona/memory, MCP/Skills, or where Pig stores data):",
    `- Pig guide: ${pigGuidePath()}`
  ].join('\n')
}

export const pigDocsExtension: ExtensionFactory = (pi) => {
  pi.on('before_agent_start', (event) => {
    const options = event.systemPromptOptions
    // A custom prompt (SYSTEM.md) drops the default docs section; adding one would only append it.
    if (options.customPrompt) return
    options.sections.docs = pigDocsSection()
  })
}
