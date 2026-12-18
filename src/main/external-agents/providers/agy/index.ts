/**
 * Official Antigravity (`agy`) external agent provider.
 * Uses only public `agy acp` (ACP JSON-RPC over stdio), `agy --resume <id>` / `agy login` (PTY),
 * and `agy --version` / `agy usage --json` (read-only CLI). Never touches internal credentials or state.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type {
  ExternalAgentAccountQuota,
  ExternalAgentCommand,
  ExternalAgentConfigOption,
  ExternalAgentQuotaBucket,
  ExternalAgentQuotaGroup
} from '../../../../shared/external-agents'
import { prepareExternalCommand, sanitizedExternalEnv } from '../../binary'
import { asRecord, asString } from '../../transports/acp-daemon'
import { createAcpProvider, discoverStandardSkillNames } from '../../transports/acp-session'

const execFileAsync = promisify(execFile)

// `agy acp` emits built-in slash commands and skills together without a category field.
const AGY_BUILTIN_COMMANDS = new Set([
  'agent', 'agents', 'boost', 'browser', 'changelog', 'clear', 'compact', 'config', 'context',
  'cost', 'effort', 'exit', 'export', 'fork', 'goal', 'grill-me', 'help', 'init', 'learn', 'login',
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

export function parseAgyUsageJson(stdout: string): ExternalAgentQuotaGroup[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return []
  }
  const data = asRecord(asRecord(asRecord(parsed)?.command)?.data)
  if (!Array.isArray(data?.groups)) return []
  return data.groups.flatMap((entry): ExternalAgentQuotaGroup[] => {
    const rec = asRecord(entry)
    const name = asString(rec?.name).trim()
    if (!rec || !name || !Array.isArray(rec.buckets)) return []
    const buckets: ExternalAgentQuotaBucket[] = rec.buckets.flatMap((b): ExternalAgentQuotaBucket[] => {
      const br = asRecord(b)
      const id = asString(br?.id) || asString(br?.name)
      const fraction = typeof br?.remaining_fraction === 'number' && Number.isFinite(br.remaining_fraction)
        ? Math.max(0, Math.min(1, br.remaining_fraction))
        : null
      if (!br || !id || fraction === null) return []
      const window = asString(br.window).trim()
      const resetTime = asString(br.reset_time).trim()
      return [{
        id,
        name: asString(br.name).trim() || id,
        ...(window ? { window } : {}),
        remainingFraction: fraction,
        ...(resetTime ? { resetTime } : {})
      }]
    })
    if (buckets.length === 0) return []
    const description = asString(rec.description).trim()
    return [{ name, ...(description ? { description } : {}), buckets }]
  })
}

async function fetchAgyAccountQuota(binaryPath: string): Promise<ExternalAgentAccountQuota> {
  try {
    const env = sanitizedExternalEnv()
    const prepared = prepareExternalCommand(binaryPath, ['usage', '--json'], { env })
    const { stdout } = await execFileAsync(prepared.file, prepared.args, {
      env,
      timeout: 12_000,
      maxBuffer: 512 * 1024,
      windowsHide: true,
      ...(prepared.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {})
    })
    return { provider: 'agy', fetchedAt: Date.now(), groups: parseAgyUsageJson(stdout) }
  } catch (error) {
    return {
      provider: 'agy',
      fetchedAt: Date.now(),
      groups: [],
      error: error instanceof Error ? error.message : String(error)
    }
  }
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
    skipPermissions: true,
    accountQuota: true,
    fork: true
  },
  acpArgs: (skip) => (skip ? ['acp', '--dangerously-skip-permissions'] : ['acp']),
  terminalArgs: (sessionId, { skipPermissions, model, thoughtLevel } = {}) => [
    '--resume',
    sessionId,
    ...(skipPermissions ? ['--dangerously-skip-permissions'] : []),
    ...(model ? ['--model', model] : []),
    ...(thoughtLevel ? ['--effort', thoughtLevel] : [])
  ],
  loginArgs: ['login'],
  getAccountQuota: fetchAgyAccountQuota,
  classifyCommands: classifyAgyCommands,
  transformConfigOptions: filterAgyConfigOptions
})
