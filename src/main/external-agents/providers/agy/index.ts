/**
 * Official Antigravity (`agy`) external agent provider.
 * Uses only public `agy acp` (ACP JSON-RPC over stdio), `agy --resume <id>` / `agy login` (PTY),
 * and `agy --version` / `agy mcp list` (read-only CLI). Never touches internal credentials or state.
 */
import type { ExternalAgentCommand, ExternalAgentConfigOption } from '../../../../shared/external-agents'
import { createAcpProvider, discoverStandardSkillNames } from '../../transports/acp-session'
import { inspectAgyEnvironment } from './env'

// `agy acp` emits built-in slash commands and skills together without a category field.
const AGY_BUILTIN_COMMANDS = new Set([
  'agent', 'agents', 'boost', 'browser', 'changelog', 'clear', 'compact', 'config', 'context',
  'cost', 'effort', 'exit', 'export', 'goal', 'grill-me', 'help', 'init', 'learn', 'login',
  'logout', 'mcp', 'mode', 'model', 'models', 'new', 'permissions', 'plan', 'plugin', 'plugins',
  'quit', 'remote-control', 'resume', 'review', 'sandbox', 'schedule', 'settings', 'status',
  'teamwork', 'update', 'usage'
])

export function classifyAgyCommands(
  commands: ExternalAgentCommand[],
  context: { cwd: string; homeDir?: string } = { cwd: '' }
): ExternalAgentCommand[] {
  const seenBuiltin = new Set<string>()
  let standardSkills: Set<string> | null = null
  const getStandardSkills = () => (standardSkills ??= discoverStandardSkillNames(context.cwd, context.homeDir))

  return commands.map((cmd) => {
    let category = cmd.category
    if (category === 'command') {
      seenBuiltin.add(cmd.name)
    } else if (!category) {
      if (AGY_BUILTIN_COMMANDS.has(cmd.name) && !seenBuiltin.has(cmd.name)) {
        seenBuiltin.add(cmd.name)
        category = 'command'
      } else {
        category = 'skill'
      }
    }
    if (category !== 'skill') return category === cmd.category ? cmd : { ...cmd, category }
    const origin = cmd.origin ?? (getStandardSkills().has(cmd.name) ? 'shared' : 'provider')
    return category === cmd.category && origin === cmd.origin ? cmd : { ...cmd, category, origin }
  })
}

export function filterAgyConfigOptions(options: ExternalAgentConfigOption[]): ExternalAgentConfigOption[] {
  return options.map((opt) =>
    opt.category === 'mode'
      ? { ...opt, options: opt.options.filter((choice) => choice.value !== 'plan') }
      : opt
  )
}

export const agyProvider = createAcpProvider({
  id: 'agy',
  name: 'Antigravity',
  description: 'Google Antigravity CLI (agy)',
  defaultBinaryName: 'agy',
  capabilities: {
    gui: true,
    terminal: true,
    images: true,
    fileContext: true,
    slashCommands: true,
    usage: true,
    listHistory: true,
    environmentInfo: true,
    skipPermissions: true
  },
  acpArgs: (skip) => (skip ? ['acp', '--dangerously-skip-permissions'] : ['acp']),
  terminalArgs: (sessionId, skip) =>
    skip ? ['--resume', sessionId, '--dangerously-skip-permissions'] : ['--resume', sessionId],
  loginArgs: ['login'],
  inspectEnvironment: inspectAgyEnvironment,
  classifyCommands: classifyAgyCommands,
  transformConfigOptions: filterAgyConfigOptions
})
