/**
 * Windows shell, taskkill, and default shell-tool resolution.
 *
 * Clean Windows installs ship PowerShell (`powershell.exe`) and `cmd.exe` without `bash.exe`, so:
 * - Interactive terminals and background processes probe `pwsh.exe` -> `powershell.exe` ->
 *   `${SystemRoot}\System32\WindowsPowerShell\v1.0\powershell.exe` -> `COMSPEC` / `cmd.exe`.
 * - Sessions on Windows automatically default to the `powershell` tool (and fall back `!` commands
 *   to PowerShell/cmd) when no Bash executable is available, while preserving `bash` whenever
 *   Git Bash, MSYS2, WSL, or a custom `shellPath` is configured.
 */
import { existsSync } from 'node:fs'
import { delimiter, win32 } from 'node:path'
import { getShellConfig, type ShellConfig } from '@earendil-works/pi-coding-agent'

const POWERSHELL_NON_INTERACTIVE_ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'] as const
export const POWERSHELL_UTF8_PREFIX = '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8\n'
const FALLBACK_DEFAULT_TOOLS = ['read', 'bash', 'edit', 'write'] as const

export interface WindowsShellLookup {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  exists?: (path: string) => boolean
}

export interface ResolvedShellCommand {
  file: string
  args: string[]
  kind: 'powershell' | 'cmd'
}

function envValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const direct = env[key]
  if (direct) return direct
  const lower = key.toLowerCase()
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && v) return v
  }
  return undefined
}

function findOnPath(
  name: string,
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean
): string | null {
  const rawPath = envValue(env, 'PATH')
  if (!rawPath) return null
  const sep = rawPath.includes(';') ? ';' : delimiter
  for (const dir of rawPath.split(sep)) {
    const trimmed = dir.trim().replace(/^"(.*)"$/, '$1')
    if (!trimmed) continue
    const candidate = win32.join(trimmed, name)
    if (exists(candidate)) return candidate
  }
  return null
}

function resolvePowerShellExecutable(
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean
): string | null {
  const pwshOnPath = findOnPath('pwsh.exe', env, exists)
  if (pwshOnPath) return pwshOnPath
  const programFiles = envValue(env, 'ProgramFiles')
  if (programFiles) {
    const pwsh7 = win32.join(programFiles, 'PowerShell', '7', 'pwsh.exe')
    if (exists(pwsh7)) return pwsh7
  }
  const powershellOnPath = findOnPath('powershell.exe', env, exists)
  if (powershellOnPath) return powershellOnPath
  const systemRoot = envValue(env, 'SystemRoot') ?? 'C:\\Windows'
  const windowsPowerShell = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  if (exists(windowsPowerShell)) return windowsPowerShell
  return null
}

function resolveCmdExecutable(
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean
): string {
  const comspec = envValue(env, 'COMSPEC')
  if (comspec && exists(comspec)) return comspec
  const cmdOnPath = findOnPath('cmd.exe', env, exists)
  if (cmdOnPath) return cmdOnPath
  const systemRoot = envValue(env, 'SystemRoot') ?? 'C:\\Windows'
  const systemCmd = win32.join(systemRoot, 'System32', 'cmd.exe')
  if (exists(systemCmd)) return systemCmd
  return comspec || 'cmd.exe'
}

/** Interactive Windows terminal shell: PowerShell 7 -> Windows PowerShell -> cmd.exe. */
export function resolveWindowsInteractiveShell(
  options: Pick<WindowsShellLookup, 'env' | 'exists'> = {}
): ResolvedShellCommand {
  const env = options.env ?? process.env
  const exists = options.exists ?? existsSync
  const powershell = resolvePowerShellExecutable(env, exists)
  if (powershell) return { file: powershell, args: ['-NoLogo'], kind: 'powershell' }
  return { file: resolveCmdExecutable(env, exists), args: [], kind: 'cmd' }
}

/** Non-interactive Windows command runner: PowerShell 7 -> Windows PowerShell -> cmd.exe. */
export function resolveWindowsBackgroundShell(
  command: string,
  options: Pick<WindowsShellLookup, 'env' | 'exists'> = {}
): ResolvedShellCommand {
  const env = options.env ?? process.env
  const exists = options.exists ?? existsSync
  const powershell = resolvePowerShellExecutable(env, exists)
  if (powershell) {
    return {
      file: powershell,
      args: [...POWERSHELL_NON_INTERACTIVE_ARGS, `${POWERSHELL_UTF8_PREFIX}${command}`],
      kind: 'powershell'
    }
  }
  return { file: resolveCmdExecutable(env, exists), args: ['/d', '/s', '/c', command], kind: 'cmd' }
}

/** ShellConfig-compatible runner for Windows `!command` fallback when Bash is unavailable. */
export function resolveWindowsFallbackShellConfig(
  options: Pick<WindowsShellLookup, 'env' | 'exists'> = {}
): ShellConfig & { kind: 'powershell' | 'cmd' } {
  const env = options.env ?? process.env
  const exists = options.exists ?? existsSync
  const powershell = resolvePowerShellExecutable(env, exists)
  if (powershell) return { shell: powershell, args: [...POWERSHELL_NON_INTERACTIVE_ARGS], kind: 'powershell' }
  return { shell: resolveCmdExecutable(env, exists), args: ['/d', '/s', '/c'], kind: 'cmd' }
}

/** Absolute path to `cmd.exe` (preferring `COMSPEC` -> PATH -> System32), falling back to `'cmd.exe'`. */
export function resolveWindowsCmdExe(
  options: Pick<WindowsShellLookup, 'env' | 'exists'> = {}
): string {
  const env = options.env ?? process.env
  const exists = options.exists ?? existsSync
  return resolveCmdExecutable(env, exists)
}

/** Absolute path to `taskkill.exe` when present, falling back to PATH lookup. */
export function resolveWindowsTaskkill(
  options: Pick<WindowsShellLookup, 'env' | 'exists'> = {}
): string {
  const env = options.env ?? process.env
  const exists = options.exists ?? existsSync
  const systemRoot = envValue(env, 'SystemRoot') ?? 'C:\\Windows'
  const systemTaskkill = win32.join(systemRoot, 'System32', 'taskkill.exe')
  if (exists(systemTaskkill)) return systemTaskkill
  return findOnPath('taskkill.exe', env, exists) ?? 'taskkill'
}

export function isWindowsBashAvailable(
  shellPath?: string,
  options: { platform?: NodeJS.Platform; resolveBash?: (path?: string) => unknown } = {}
): boolean {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') return true
  const resolveBash = options.resolveBash ?? getShellConfig
  try {
    resolveBash(shellPath)
    return true
  } catch {
    return false
  }
}

/**
 * Respect explicit `defaultTools` from Pi settings; otherwise, on Windows without any available
 * Bash executable, swap `bash` for `powershell` so sessions can immediately run shell commands.
 */
export function resolveDefaultToolNames(
  configured: readonly string[] | undefined,
  baseDefaults: readonly string[] = FALLBACK_DEFAULT_TOOLS,
  shellPath?: string,
  options: { platform?: NodeJS.Platform; resolveBash?: (path?: string) => unknown } = {}
): readonly string[] {
  if (configured) return configured
  if (isWindowsBashAvailable(shellPath, options)) return baseDefaults
  return [...new Set(baseDefaults.map((name) => (name === 'bash' ? 'powershell' : name)))]
}
