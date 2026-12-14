import { mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { FSWatcher } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GitExecError, isGitUnavailableError, isNotARepoError } from '../src/main/git/exec'
import { createWorktreeWatchManager } from '../src/main/git/watch-manager'
import {
  POWERSHELL_UTF8_PREFIX,
  resolveDefaultToolNames,
  resolveWindowsBackgroundShell,
  resolveWindowsFallbackShellConfig,
  resolveWindowsInteractiveShell,
  resolveWindowsTaskkill
} from '../src/main/windows-shell'
import { runSelf } from './helpers/subprocess.ts'

async function missingGitFixture(mode: 'enoent' | 'xcode-shim'): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), `pig-missing-git-${mode}-`)))
  const projectDir = join(root, 'plain-project')
  const managedDir = join(root, 'managed-project')
  const fakeBin = join(root, 'fake-bin')
  const pigDir = join(root, 'pig-data')
  const previousPath = process.env.PATH
  const previousPig = process.env.PIG_DIR

  await mkdir(projectDir, { recursive: true })
  await mkdir(managedDir, { recursive: true })
  await writeFile(join(projectDir, 'hello.txt'), 'world\n')
  await mkdir(join(projectDir, 'nested'), { recursive: true })
  await writeFile(join(projectDir, 'nested', 'hello-nested.ts'), 'export const x = 1\n')

  await mkdir(fakeBin, { recursive: true })
  if (mode === 'enoent') {
    // Empty PATH falls back to POSIX _PATH_DEFPATH (/usr/bin:/bin); point to an empty directory instead.
    process.env.PATH = fakeBin
  } else {
    await writeFile(
      join(fakeBin, 'git'),
      [
        '#!/bin/sh',
        'if [ "$(uname)" = "Darwin" ] && [ "$APPLE_SUPPRESS_DEVELOPER_TOOL_POPUP" != "1" ]; then',
        '  printf "missing APPLE_SUPPRESS_DEVELOPER_TOOL_POPUP\\n" >&2',
        '  exit 2',
        'fi',
        'printf "xcode-select: note: No developer tools were found, requesting install.\\n" >&2',
        'exit 1'
      ].join('\n') + '\n',
      { mode: 0o755 }
    )
    process.env.PATH = fakeBin
  }
  process.env.PIG_DIR = pigDir
  mock.module('electron', () => ({
    app: { isPackaged: false, getAppPath: () => process.cwd() },
    BrowserWindow: { getAllWindows: () => [] }
  }))

  const { applyLocaleSetting } = await import('../src/main/i18n')
  applyLocaleSetting('zh-CN')
  const { execGit } = await import('../src/main/git/exec')
  const { canonicalProject, isGitProject, WorktreeService } = await import('../src/main/worktrees')
  const { readDirectory } = await import('../src/main/files/tree')
  const { searchFiles } = await import('../src/main/files/search')
  const { suggestFiles } = await import('../src/main/files/suggest')
  const { readWorktreeDiff, readWorktreePatch } = await import('../src/main/git/diff')
  const { collectWorkspaceReceipt } = await import('../src/main/bot/worktree-policy')
  const { initializeManagedProjectDirectory } = await import('../src/main/project-relocate')

  const service = new WorktreeService(join(pigDir, 'worktrees'))
  try {
    // Direct git calls still surface a clear "install Git" error classified as unavailable.
    await assert.rejects(
      execGit(projectDir, ['--version']),
      (error) => isGitUnavailableError(error) && !isNotARepoError(error) && (error as Error).message === '未找到 Git，请先安装 Git'
    )

    // Non-Git project flows degrade cleanly when Git is missing.
    assert.equal(await isGitProject(projectDir), false)
    assert.equal(await canonicalProject(projectDir), projectDir)
    assert.deepEqual(await service.discover(projectDir), [{
      cwd: projectDir,
      branch: 'plain-project',
      isPrimary: true,
      locked: false,
      missing: false,
      managed: false
    }])

    // Explicit Git-only operations still report that Git must be installed.
    await assert.rejects(
      isGitProject(projectDir, { requireGit: true }),
      (error) => isGitUnavailableError(error) && (error as Error).message === '未找到 Git，请先安装 Git'
    )
    await assert.rejects(
      service.create(projectDir),
      (error) => isGitUnavailableError(error) && (error as Error).message === '未找到 Git，请先安装 Git'
    )

    // File tree, recursive search, and `@` suggestions keep working without Git.
    const listing = await readDirectory(projectDir, '')
    assert.deepEqual(listing.entries.map((entry) => entry.name), ['nested', 'hello.txt'])

    const found = await searchFiles(projectDir, 'hello', true)
    assert.deepEqual(found.entries.map((entry) => entry.path).sort(), ['hello.txt', 'nested/hello-nested.ts'])

    const suggestions = await suggestFiles(projectDir, 'hel')
    assert.deepEqual(suggestions, [{ path: 'hello.txt', isDirectory: false }])

    // Changes panel & patches degrade gracefully and flag missing Git accurately.
    assert.deepEqual(await readWorktreeDiff(projectDir), {
      git: false,
      gitMissing: true,
      staged: [],
      unstaged: [],
      all: []
    })
    assert.deepEqual(await readWorktreePatch(projectDir, 'all'), {
      git: false,
      patch: '',
      truncated: false
    })

    // Bot task receipt collection does not tag non-Git workspaces with a Git receipt failure.
    const receipt = await collectWorkspaceReceipt(projectDir, 'finished')
    assert.equal(receipt.errorCode, undefined)
    assert.deepEqual(receipt.changedFiles, [])

    // Bot managed project initialization skips `git init` instead of deleting the new directory.
    const initialized = await initializeManagedProjectDirectory(managedDir, { initGit: true, createdTarget: true })
    assert.equal(initialized, managedDir)
    assert.equal((await stat(managedDir)).isDirectory(), true)

    // Worktree file watcher skips `.git` watching cleanly and keeps the directory watcher alive.
    let closed = false
    const fakeWatcher = Object.assign(new EventEmitter(), {
      close: () => { closed = true }
    }) as unknown as FSWatcher
    let watchCalls = 0
    const manager = createWorktreeWatchManager({
      watch: () => { watchCalls++; return fakeWatcher },
      runGit: (cwd, args, options) => execGit(cwd, args, { locale: options.locale }),
      dataDir: () => pigDir,
      sendChanged: () => {},
      sendError: () => { throw new Error('missing git must not emit watch errors') },
      createLease: () => 'lease-1'
    })
    const lease = await manager.watchWorktree(projectDir)
    assert.equal(lease, 'lease-1')
    assert.equal(watchCalls, 1)
    assert.equal(closed, false)
    manager.closeWorktreeWatch(projectDir)
  } finally {
    await service.shutdown()
    if (previousPath === undefined) delete process.env.PATH
    else process.env.PATH = previousPath
    if (previousPig === undefined) delete process.env.PIG_DIR
    else process.env.PIG_DIR = previousPig
    await rm(root, { recursive: true, force: true })
  }
}

if (process.argv[2] === '--missing-git') {
  await missingGitFixture(process.argv[3] as 'enoent' | 'xcode-shim')
} else {
  test('git unavailable classification separates missing git and macOS xcode-select shims from non-repo errors', () => {
    const failure = (code: string | number | null, stderr: string) =>
      new GitExecError(stderr, { name: 'Error', message: stderr, code, stderr })

    assert.equal(isGitUnavailableError(failure('ENOENT', '')), true)
    assert.equal(isGitUnavailableError(failure(1, 'xcode-select: note: No developer tools were found, requesting install.')), true)
    assert.equal(isGitUnavailableError(failure(128, 'fatal: not a git repository')), false)
    assert.equal(isGitUnavailableError(failure(128, 'fatal: detected dubious ownership')), false)
    assert.equal(isNotARepoError(failure('ENOENT', 'not a git repository')), false)
    assert.equal(isNotARepoError(failure(1, 'xcode-select: note: No developer tools were found')), false)
  })

  for (const mode of ['enoent', ...(process.platform !== 'win32' ? (['xcode-shim'] as const) : [])] as const) {
    test(`workspace flows degrade cleanly when git is unavailable (${mode})`, async () => {
      const { exitCode, stdout, stderr } = await runSelf(import.meta.path, ['--missing-git', mode], { timeoutMs: 10_000 })
      assert.equal(exitCode, 0, stderr || stdout)
    }, 15_000)
  }

  test('Windows default shell tools fall back to powershell only when Bash is unavailable', () => {
    const base = ['read', 'bash', 'edit', 'write']
    assert.deepEqual(
      resolveDefaultToolNames(undefined, base, undefined, { platform: 'darwin', resolveBash: () => { throw new Error('unused') } }),
      base
    )
    assert.deepEqual(
      resolveDefaultToolNames(undefined, base, undefined, { platform: 'win32', resolveBash: () => ({ shell: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['-c'] }) }),
      base
    )
    assert.deepEqual(
      resolveDefaultToolNames(undefined, base, undefined, { platform: 'win32', resolveBash: () => { throw new Error('No bash shell found') } }),
      ['read', 'powershell', 'edit', 'write']
    )
    assert.deepEqual(
      resolveDefaultToolNames(['read', 'bash'], base, undefined, { platform: 'win32', resolveBash: () => { throw new Error('No bash shell found') } }),
      ['read', 'bash']
    )
  })

  test('Windows shell and taskkill resolution falls back through pwsh, System32 PowerShell, and cmd.exe', () => {
    const env = {
      PATH: 'C:\\Tools;C:\\Custom',
      ProgramFiles: 'C:\\Program Files',
      SystemRoot: 'C:\\Windows',
      COMSPEC: 'C:\\Windows\\System32\\cmd.exe'
    }

    const withPwsh = new Set(['C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'C:\\Windows\\System32\\taskkill.exe'])
    assert.deepEqual(
      resolveWindowsInteractiveShell({ env, exists: (p) => withPwsh.has(p) }),
      { file: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', args: ['-NoLogo'], kind: 'powershell' }
    )
    assert.equal(resolveWindowsTaskkill({ env, exists: (p) => withPwsh.has(p) }), 'C:\\Windows\\System32\\taskkill.exe')

    const onlySystemPowerShell = new Set(['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'])
    assert.deepEqual(
      resolveWindowsInteractiveShell({ env: { ...env, PATH: '' }, exists: (p) => onlySystemPowerShell.has(p) }),
      { file: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', args: ['-NoLogo'], kind: 'powershell' }
    )
    const bgPs = resolveWindowsBackgroundShell('echo hi', { env: { ...env, PATH: '' }, exists: (p) => onlySystemPowerShell.has(p) })
    assert.equal(bgPs.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    assert.equal(bgPs.kind, 'powershell')
    assert.equal(bgPs.args.at(-1), `${POWERSHELL_UTF8_PREFIX}echo hi`)

    const onlyCmd = new Set(['C:\\Windows\\System32\\cmd.exe'])
    assert.deepEqual(
      resolveWindowsInteractiveShell({ env: { ...env, PATH: '' }, exists: (p) => onlyCmd.has(p) }),
      { file: 'C:\\Windows\\System32\\cmd.exe', args: [], kind: 'cmd' }
    )
    assert.deepEqual(
      resolveWindowsBackgroundShell('dir', { env: { ...env, PATH: '' }, exists: (p) => onlyCmd.has(p) }),
      { file: 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/s', '/c', 'dir'], kind: 'cmd' }
    )
    assert.deepEqual(
      resolveWindowsFallbackShellConfig({ env: { ...env, PATH: '' }, exists: (p) => onlyCmd.has(p) }),
      { shell: 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/s', '/c'], kind: 'cmd' }
    )
    assert.equal(resolveWindowsTaskkill({ env: { ...env, PATH: '' }, exists: () => false }), 'taskkill')
  })
}
