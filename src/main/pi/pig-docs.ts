/**
 * Replaces the SDK's `docs` section with one that first explains where Pig keeps configuration.
 *
 * The default section is written for the pi CLI and points agents at `~/.pi/agent`, while Pig owns
 * all of its configuration and SDK agent state in its own data directory (`$PIG_DIR` and
 * `$PIG_DIR/agent`) without sharing `~/.pi/agent` with the standalone pi CLI. A custom section with
 * the same name replaces the default in place, so it stays at the same position and, with unchanged
 * paths, renders identical text every run.
 */
import { getAgentDir, getDocsPath, type ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { join } from 'node:path'
import { pigDir } from '../pig-dir'

const DOCS = /(?:^|\n)<docs>\n([\s\S]*?)\n<\/docs>(?:\n|$)/

export function pigDocsNote(): string {
  const pig = pigDir()
  const agent = getAgentDir()
  const lines = [
    "You are running inside Pig, a desktop app built on the pi SDK. The pi documentation below describes the SDK and the pi CLI; Pig manages configuration differently:",
    `- Pig's data directory for this install is ${pig}, owned by Pig alone: settings.json (Pig's app settings, not pi's), themes.json (user-imported custom Pig themes), mcp.json and mcp-auth.json, memory-settings.json (file-memory enablement), observational-memory/settings.json (session compaction), review-settings.json (Review model preferences), web-search.json, subagent-settings.json, skills.json and imported skills/, persona/ (SOUL.md, USER.md, and mood state; SOUL.md and USER.md are managed only through persona_soul and persona_user tools or Persona & Memory settings), memory/ (global and project Markdown notes, managed only through memory tools; availability and enabled/disabled behavior are defined in the memory section; manual inspection and misplaced-file repair are in Persona & Memory settings), memory-telemetry/ (monthly JSONL memory-tool telemetry shards and audit-state.json keep cooldowns used only by manual Dream memory audits), dream/ (manual topic-driven, repair, and memory-audit Dream session JSONL, receipts and backups), bot/ (Bot session files, state, task ledger, timeline, message reactions, and notice queue), kanban.json and kanban-images/ (local Kanban issues and pasted screenshots), project-spaces.json (sidebar project spaces), chats/, worktrees/, terminals/, browser-history.json, startup-blueprint.json, bookmarks.json (saved reply references), permissions.json and session-permissions/.`,
    `- Pig's pi SDK agent directory for this install is ${agent}, isolated from the standalone pi CLI (~/.pi/agent): ${join(agent, 'auth.json')} (sign-in), ${join(agent, 'models.json')} (custom providers and models), ${join(agent, 'sessions')} (session files), ${join(agent, 'skills')} (personal Pig skills), optional AGENTS.md, and the default model, default thinking level, modelThinkingLevels and enabledModels in ${join(agent, 'settings.json')}.`,
    "- External agent skill directories (~/.claude/skills, ~/.codex/skills, ~/.pi/agent/skills) are opt-in and read-only for Pig. Pig ignores pi packages and extensions (the packages setting, the extensions directories, `pi install`); built-in extensions are fixed by Pig and MCP servers are managed in Pig's settings."
  ]
  if (getDocsPath().includes('.asar')) {
    lines.push('- The pi docs are inside app.asar: open them with the read tool, shell commands cannot read files there.')
  }
  return lines.join('\n')
}

export const pigDocsExtension: ExtensionFactory = (pi) => {
  pi.on('before_agent_start', (event) => {
    const options = event.systemPromptOptions
    // A custom prompt (SYSTEM.md) drops the default docs section; adding one would only append it.
    if (options.customPrompt) return
    const docs = DOCS.exec(event.systemPrompt)?.[1]
    if (docs === undefined) throw new Error('The pi system prompt has no docs section to extend')
    options.sections.docs = `${pigDocsNote()}\n\n${docs}`
  })
}
