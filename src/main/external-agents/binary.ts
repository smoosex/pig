/**
 * Resolves real external CLI executables (skipping third-party wrapper shims on PATH), caches
 * `--version` by file mtime+size, and builds clean child environments stripped of Pig/wrapper vars.
 */
import { execFile } from 'node:child_process'
import { accessSync, constants, openSync, readSync, closeSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { terminalEnvironment } from '../features/terminal/environment'
import type { ExternalAgentBinaryResolution } from './types'

const execFileAsync = promisify(execFile)

const VERSION_CACHE = new Map<string, { mtimeMs: number; size: number; version: string | null }>()

/** Directories belonging to external multi-agent wrapper shims that should not mask the real CLI. */
const WRAPPER_DIR_SEGMENTS = ['.super.engineering/bin', '.superconductor/bin']

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = statSync(filePath)
    if (!stat.isFile()) return false
    if (process.platform === 'win32') return true
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function isKnownWrapperScript(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/')
  if (WRAPPER_DIR_SEGMENTS.some((segment) => normalized.includes(`/${segment}/`))) return true
  // Cheap header sniff (first 256 bytes) to detect wrapper shims even outside their default path.
  try {
    const fd = openSync(filePath, 'r')
    try {
      const buf = Buffer.alloc(256)
      const bytes = readSync(fd, buf, 0, buf.length, 0)
      const head = buf.toString('utf8', 0, bytes)
      return head.startsWith('#!') && /super\.engineering|superconductor/i.test(head)
    } finally {
      closeSync(fd)
    }
  } catch {
    return false
  }
}

function executableCandidates(dir: string, name: string): string[] {
  if (process.platform === 'win32') {
    const ext = /\.(exe|cmd|bat)$/i.test(name) ? [''] : ['.exe', '.cmd', '.bat', '']
    return ext.map((suffix) => join(dir, `${name}${suffix}`))
  }
  return [join(dir, name)]
}

/**
 * Strips Pig-private and third-party wrapper env vars so child CLI processes run cleanly as
 * standalone official invocations.
 */
export function sanitizedExternalEnv(baseEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue
    if (
      key === 'PIG_DIR' ||
      key === 'PI_CODING_AGENT_DIR' ||
      key === 'ELECTRON_RUN_AS_NODE' ||
      key === 'SC_AGENT_WRAPPER_HOP' ||
      key === 'SC_RUNTIME_ROOT' ||
      key.startsWith('SUPER_ENGINEERING_') ||
      key.startsWith('SUPERCONDUCTOR_')
    ) {
      continue
    }
    env[key] = value
  }
  return env
}

/** Terminal-ready clean env for running an external agent TUI inside Pig's PTY host. */
export function externalAgentTerminalEnv(appVersion: string, baseEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return sanitizedExternalEnv(terminalEnvironment(baseEnv, appVersion))
}

export function locateCliBinary(name: string, customPath?: string | null): { path: string | null; error?: string } {
  const trimmed = customPath?.trim()
  if (trimmed) {
    const resolved = trimmed.startsWith('~/') || trimmed.startsWith('~\\')
      ? resolve(homedir(), trimmed.slice(2))
      : isAbsolute(trimmed)
        ? trimmed
        : null
    if (!resolved) {
      return { path: null, error: `Custom executable path must be absolute: ${trimmed}` }
    }
    if (!isExecutableFile(resolved)) {
      return { path: null, error: `Configured executable not found or not executable: ${resolved}` }
    }
    return { path: resolved }
  }

  const pathDirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const fallbackDirs = process.platform === 'win32'
    ? []
    : [join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
  const seenDirs = new Set<string>()
  let wrapperFallback: string | null = null

  for (const dir of [...pathDirs, ...fallbackDirs]) {
    if (seenDirs.has(dir)) continue
    seenDirs.add(dir)
    for (const candidate of executableCandidates(dir, name)) {
      if (!isExecutableFile(candidate)) continue
      if (isKnownWrapperScript(candidate)) {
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
    const { stdout } = await execFileAsync(binaryPath, ['--version'], {
      timeout: 5_000,
      env: sanitizedExternalEnv(),
      windowsHide: true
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
