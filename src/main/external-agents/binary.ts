/**
 * Resolves real external CLI executables (skipping third-party wrapper shims on PATH), caches
 * `--version` by file mtime+size, builds clean child environments stripped of Pig/wrapper vars,
 * and prepares BatBadBut-safe Windows `.cmd`/`.bat` invocations for stdio and PTY transports.
 */
import { execFile } from 'node:child_process'
import { accessSync, constants, openSync, readSync, closeSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, posix, resolve, win32 } from 'node:path'
import { promisify } from 'node:util'
import { terminalEnvironment } from '../features/terminal/environment'
import { resolveWindowsCmdExe } from '../windows-shell'
import type { ExternalAgentBinaryResolution } from './types'

const execFileAsync = promisify(execFile)

const VERSION_CACHE = new Map<string, { mtimeMs: number; size: number; version: string | null }>()

/** Directories belonging to external multi-agent wrapper shims that should not mask the real CLI. */
const WRAPPER_DIR_SEGMENTS = ['.super.engineering/bin', '.superconductor/bin']

const BLOCKED_ENV_KEYS = new Set([
  'PIG_DIR',
  'PIG_TOOL_URL',
  'PIG_TOOL_TOKEN',
  'PIG_ELECTRON_EXEC',
  'PI_CODING_AGENT_DIR',
  'ELECTRON_RUN_AS_NODE',
  'CLAUDECODE',
  'SC_AGENT_WRAPPER_HOP',
  'SC_RUNTIME_ROOT'
])

export interface PreparedExternalCommand {
  file: string
  args: string[]
  windowsVerbatimArguments?: boolean
}

export interface PreparedExternalPtyCommand {
  file: string
  args: string[] | string
}

export interface PrepareCommandOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  exists?: (path: string) => boolean
}

export interface LocateCliBinaryOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
  isExecutable?: (path: string) => boolean
  isWrapper?: (path: string) => boolean
}

/**
 * Detects Windows batch shims (`.cmd` / `.bat`), stripping trailing dots and whitespace because
 * `cmd.exe` ignores them when resolving batch extensions (CVE-2024-36138).
 */
export function isWindowsBatchFile(filePath: string): boolean {
  return /\.(?:bat|cmd)$/i.test(filePath.replace(/[.\s]+$/, ''))
}

function assertSafeBatchToken(value: string): void {
  if (/[\r\n\0]/.test(value)) {
    throw new TypeError('Command and arguments cannot contain line breaks or NUL bytes when executed through cmd.exe')
  }
}

function escapeBatchPercent(value: string): string {
  // Neutralizes %VAR% expansion inside cmd.exe (even inside double quotes) via an empty dynamic slice.
  return value.replace(/%/g, '%%cd:~,%')
}

function quoteBatchArgument(arg: string): string {
  assertSafeBatchToken(arg)
  let quoted = '"'
  let backslashes = 0
  for (const char of arg) {
    if (char === '\\') {
      backslashes += 1
      continue
    }
    if (char === '"') {
      // Double quotes are doubled inside "..." so cmd.exe's second parse (e.g. %* / "%~1") keeps quoting balanced.
      quoted += '\\'.repeat(backslashes * 2) + '""'
    } else {
      quoted += '\\'.repeat(backslashes) + char
    }
    backslashes = 0
  }
  return escapeBatchPercent(`${quoted}${'\\'.repeat(backslashes * 2)}"`)
}

function buildWindowsBatchCommandLine(file: string, args: readonly string[]): string {
  assertSafeBatchToken(file)
  if (file.includes('"')) {
    throw new TypeError('Batch executable path cannot contain double quotes')
  }
  const normalizedFile = win32.normalize(file)
  const quotedCommand = `"${escapeBatchPercent(normalizedFile)}"`
  const quotedArgs = args.map((arg) => quoteBatchArgument(arg))
  return [quotedCommand, ...quotedArgs].join(' ')
}

/**
 * Wraps Windows `.cmd`/`.bat` shims in `cmd.exe /d /e:on /v:off /s /c` with BatBadBut-safe quoting
 * (CVE-2024-24576) so Node/Electron (`spawn`/`execFile`) can launch them without `EINVAL` or injection.
 */
export function prepareExternalCommand(
  file: string,
  args: readonly string[],
  options: PrepareCommandOptions = {}
): PreparedExternalCommand {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32' || !isWindowsBatchFile(file)) {
    return { file, args: [...args] }
  }
  const shellCommand = buildWindowsBatchCommandLine(file, args)
  const cmdExe = resolveWindowsCmdExe({ env: options.env, exists: options.exists })
  return {
    file: cmdExe,
    args: ['/d', '/e:on', '/v:off', '/s', '/c', `"${shellCommand}"`],
    windowsVerbatimArguments: true
  }
}

/**
 * Prepares a command for `node-pty`. For Windows `.cmd`/`.bat` shims, returns a pre-escaped
 * verbatim command-line string so `WindowsPtyAgent.argsToCommandLine` does not re-escape quotes.
 */
export function prepareExternalPtyCommand(
  file: string,
  args: readonly string[],
  options: PrepareCommandOptions = {}
): PreparedExternalPtyCommand {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32' || !isWindowsBatchFile(file)) {
    return { file, args: [...args] }
  }
  const shellCommand = buildWindowsBatchCommandLine(file, args)
  const cmdExe = resolveWindowsCmdExe({ env: options.env, exists: options.exists })
  return {
    file: cmdExe,
    args: `/d /e:on /v:off /s /c "${shellCommand}"`
  }
}

function readEnvCaseInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const direct = env[key]
  if (direct) return direct
  const upper = key.toUpperCase()
  for (const [k, v] of Object.entries(env)) {
    if (k.toUpperCase() === upper && v) return v
  }
  return undefined
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    const stat = statSync(filePath)
    if (!stat.isFile()) return false
    if (platform === 'win32') return true
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function isKnownWrapperScript(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase()
  if (WRAPPER_DIR_SEGMENTS.some((segment) => normalized.includes(`/${segment}/`))) return true
  // Cheap header sniff (first 256 bytes) to detect wrapper shims even outside their default path.
  try {
    const fd = openSync(filePath, 'r')
    try {
      const buf = Buffer.alloc(256)
      const bytes = readSync(fd, buf, 0, buf.length, 0)
      const head = buf.toString('utf8', 0, bytes)
      return (head.startsWith('#!') || isWindowsBatchFile(filePath)) && /super\.engineering|superconductor/i.test(head)
    } finally {
      closeSync(fd)
    }
  } catch {
    return false
  }
}

function executableCandidates(
  dir: string,
  name: string,
  platform: NodeJS.Platform,
  joinPath: (...parts: string[]) => string
): string[] {
  if (platform === 'win32') {
    const ext = /\.(exe|cmd|bat)$/i.test(name) ? [''] : ['.exe', '.cmd', '.bat', '']
    return ext.map((suffix) => joinPath(dir, `${name}${suffix}`))
  }
  return [joinPath(dir, name)]
}

/**
 * Strips Pig-private and third-party wrapper env vars (case-insensitively) so child CLI processes
 * run cleanly as standalone official invocations. On Windows, deduplicates case-colliding keys.
 */
export function sanitizedExternalEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const env: Record<string, string> = {}
  const seenKeys = platform === 'win32' ? new Map<string, string>() : null
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (
      BLOCKED_ENV_KEYS.has(upper) ||
      upper.startsWith('SUPER_ENGINEERING_') ||
      upper.startsWith('SUPERCONDUCTOR_')
    ) {
      continue
    }
    if (seenKeys) {
      const prevKey = seenKeys.get(upper)
      if (prevKey && prevKey !== key) delete env[prevKey]
      seenKeys.set(upper, key)
    }
    env[key] = value
  }
  return env
}

/** Terminal-ready clean env for running an external agent TUI inside Pig's PTY host. */
export function externalAgentTerminalEnv(appVersion: string, baseEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return sanitizedExternalEnv(terminalEnvironment(baseEnv, appVersion))
}

/**
 * Prepends Pig's internal `pig-ctl` bin directory onto a child process's private `PATH` and
 * attaches per-session loopback tool credentials without touching global PATH or shell profiles.
 */
export function withExternalToolEnv(
  baseEnv: Record<string, string>,
  toolEnv?: { binDir: string; vars: Record<string, string> },
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  if (!toolEnv) return baseEnv
  const next: Record<string, string> = { ...baseEnv, ...toolEnv.vars }
  const sep = platform === 'win32' ? ';' : ':'
  const pathKey =
    platform === 'win32'
      ? (Object.keys(next).find((k) => k.toUpperCase() === 'PATH') ?? 'Path')
      : 'PATH'
  const current = next[pathKey]
  next[pathKey] = current ? `${toolEnv.binDir}${sep}${current}` : toolEnv.binDir
  return next
}

export function locateCliBinary(
  name: string,
  customPath?: string | null,
  options: LocateCliBinaryOptions = {}
): { path: string | null; error?: string } {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const home = options.homeDir ?? homedir()
  const checkExec = options.isExecutable ?? ((p: string) => isExecutableFile(p, platform))
  const checkWrapper = options.isWrapper ?? isKnownWrapperScript
  const pathOps = platform === process.platform
    ? { join, resolve, isAbsolute, delimiter }
    : platform === 'win32'
      ? { join: win32.join, resolve: win32.resolve, isAbsolute: win32.isAbsolute, delimiter: ';' }
      : { join: posix.join, resolve: posix.resolve, isAbsolute: posix.isAbsolute, delimiter: ':' }

  const trimmed = customPath?.trim()
  if (trimmed) {
    const resolved = trimmed.startsWith('~/') || trimmed.startsWith('~\\')
      ? pathOps.resolve(home, trimmed.slice(2))
      : pathOps.isAbsolute(trimmed)
        ? trimmed
        : null
    if (!resolved) {
      return { path: null, error: `Custom executable path must be absolute: ${trimmed}` }
    }
    if (!checkExec(resolved)) {
      return { path: null, error: `Configured executable not found or not executable: ${resolved}` }
    }
    return { path: resolved }
  }

  const rawPath = readEnvCaseInsensitive(env, 'PATH') ?? ''
  const pathDirs = rawPath
    .split(pathOps.delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)

  const fallbackDirs: string[] = []
  if (platform === 'win32') {
    if (home) fallbackDirs.push(pathOps.join(home, '.local', 'bin'))
    const appData = readEnvCaseInsensitive(env, 'APPDATA')
    if (appData) fallbackDirs.push(pathOps.join(appData, 'npm'))
    const localAppData = readEnvCaseInsensitive(env, 'LOCALAPPDATA')
    if (localAppData) fallbackDirs.push(pathOps.join(localAppData, 'Microsoft', 'WinGet', 'Links'))
  } else {
    fallbackDirs.push(pathOps.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin')
  }

  const seenDirs = new Set<string>()
  let wrapperFallback: string | null = null

  for (const dir of [...pathDirs, ...fallbackDirs]) {
    const dirKey = platform === 'win32' ? dir.toLowerCase() : dir
    if (seenDirs.has(dirKey)) continue
    seenDirs.add(dirKey)
    for (const candidate of executableCandidates(dir, name, platform, pathOps.join)) {
      if (!checkExec(candidate)) continue
      if (checkWrapper(candidate)) {
        wrapperFallback ??= candidate
        continue
      }
      return { path: candidate }
    }
  }
  return { path: wrapperFallback }
}

export async function probeCliVersion(binaryPath: string, forceRefresh = false): Promise<string | null> {
  let mtimeMs = 0
  let size = 0
  try {
    const stat = statSync(binaryPath)
    mtimeMs = stat.mtimeMs
    size = stat.size
  } catch {
    return null
  }

  const cached = VERSION_CACHE.get(binaryPath)
  if (!forceRefresh && cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    return cached.version
  }

  try {
    const env = sanitizedExternalEnv()
    const prepared = prepareExternalCommand(binaryPath, ['--version'], { env })
    const { stdout } = await execFileAsync(prepared.file, prepared.args, {
      timeout: 5_000,
      env,
      windowsHide: true,
      ...(prepared.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {})
    })
    const line = stdout.trim().split(/\r?\n/)[0]?.trim() || null
    VERSION_CACHE.set(binaryPath, { mtimeMs, size, version: line })
    return line
  } catch {
    VERSION_CACHE.set(binaryPath, { mtimeMs, size, version: null })
    return null
  }
}

export async function resolveCliBinary(
  name: string,
  customPath?: string | null,
  forceRefresh = false
): Promise<ExternalAgentBinaryResolution> {
  const located = locateCliBinary(name, customPath)
  if (!located.path) {
    return { binaryPath: null, version: null, ...(located.error ? { error: located.error } : {}) }
  }
  const version = await probeCliVersion(located.path, forceRefresh)
  return { binaryPath: located.path, version }
}
