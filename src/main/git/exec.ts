import { execFile } from 'node:child_process'
import { t } from '../i18n'

export interface GitExecOptions {
  optionalLocks?: boolean
  quotePath?: boolean
  literalPathspecs?: boolean
  maxBuffer?: number
  locale?: 'C'
  signal?: AbortSignal
  input?: string
}

export class GitExecError extends Error {
  code?: string | number | null
  stdout?: string
  stderr?: string
  killed?: boolean
  signal?: NodeJS.Signals | null

  constructor(message: string, cause: Error & {
    code?: string | number | null
    stdout?: string
    stderr?: string
    killed?: boolean
    signal?: NodeJS.Signals | null
  }) {
    super(message)
    this.name = 'GitExecError'
    this.code = cause.code
    this.stdout = cause.stdout
    this.stderr = cause.stderr
    this.killed = cause.killed
    this.signal = cause.signal
  }
}

function isXcodeSelectMissingGit(
  code: string | number | null | undefined,
  stderr: string | undefined
): boolean {
  return typeof code === 'number' && /xcode-select:\s*note:\s*no developer tools were found/i.test(stderr ?? '')
}

export function isNotARepoError(error: unknown): boolean {
  return error instanceof GitExecError
    && typeof error.code === 'number'
    && error.stderr?.includes('not a git repository') === true
}

/** True when the `git` binary itself is absent (PATH ENOENT or macOS's uninstalled Xcode CLT shim). */
export function isGitUnavailableError(error: unknown): boolean {
  return error instanceof GitExecError
    && (error.code === 'ENOENT' || isXcodeSelectMissingGit(error.code, error.stderr))
}

export async function execGit(cwd: string, args: string[], options: GitExecOptions = {}): Promise<string> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    ...(process.platform === 'darwin' ? { APPLE_SUPPRESS_DEVELOPER_TOOL_POPUP: '1' } : {})
  }
  if (options.optionalLocks === false) env.GIT_OPTIONAL_LOCKS = '0'
  if (options.locale === 'C') env.LC_ALL = 'C'
  for (const key of Object.keys(env)) {
    if (!key.startsWith('GIT_')) continue
    if (key === 'GIT_TERMINAL_PROMPT') continue
    if (key === 'GIT_OPTIONAL_LOCKS' && options.optionalLocks === false) continue
    delete env[key]
  }

  const commandArgs = ['-C', cwd]
  if (options.quotePath === false) commandArgs.push('-c', 'core.quotepath=false')
  if (options.literalPathspecs) commandArgs.push('--literal-pathspecs')
  commandArgs.push(...args)

  try {
    return await new Promise<string>((resolve, reject) => {
      const child = execFile(
        'git',
        commandArgs,
        {
          env,
          encoding: 'utf8',
          signal: options.signal,
          timeout: 30_000,
          maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024
        },
        (error, stdout, stderr) => {
          if (error) {
            const enriched = error as Error & { stdout?: string; stderr?: string }
            if (enriched.stdout === undefined) enriched.stdout = stdout
            if (enriched.stderr === undefined) enriched.stderr = stderr
            reject(enriched)
            return
          }
          resolve(stdout)
        }
      )
      if (options.input !== undefined && child.stdin) {
        child.stdin.on('error', () => {})
        child.stdin.end(options.input)
      }
    })
  } catch (error) {
    options.signal?.throwIfAborted()
    const cause = error as Error & {
      code?: string | number | null
      stdout?: string
      stderr?: string
      killed?: boolean
      signal?: NodeJS.Signals | null
    }
    const message = cause.code === 'ENOENT' || isXcodeSelectMissingGit(cause.code, cause.stderr)
      ? t('error.gitMissing')
      : cause.stderr?.trim() || cause.message
    throw new GitExecError(message, cause)
  }
}
