/** Verifies approval-gated mode when no OS sandbox is supported (Windows) vs when sandbox init fails (unavailable). */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PermissionMode, SandboxStatus } from '../src/shared/permissions'
import { realTarget } from '../src/main/sandbox/path'
import { sessionWorkspace } from '../src/main/sandbox/workspace'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'pig-no-sandbox-')))
const workspace = join(root, 'workspace')
const pigDir = join(root, 'pig')
const executed: string[] = []
let currentSandbox: SandboxStatus = { state: 'unsupported' }

mock.module('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }))
mock.module('../src/main/sandbox/service', () => ({
  ensureSandbox: async () => currentSandbox,
  sandboxStatus: () => currentSandbox,
  policyEnvironment: () => ({ home: join(root, 'home'), pigDir, agentDir: join(pigDir, 'agent'), temporary: [join(root, 'tmp')] }),
  realTarget,
  sessionWorkspace,
  onSandboxShutdown: () => {},
  sandboxFilesystemFingerprint: () => '',
  allowSessionHost: () => {},
  forgetSessionHosts: () => {},
  refreshSandboxHosts: () => {},
  shutdownSandbox: async () => {},
  sandboxCommand: async () => { throw new Error('sandboxCommand must not be called when sandbox is not ready') }
}))
mock.module('../src/main/sandbox/shell', () => ({
  guardedShellOperations: (_path: unknown, guard: { check(): void; dispose(): void }) => ({
    exec: async (command: string, _cwd: string, options: { onData(data: Buffer): void }) => {
      guard.check()
      guard.dispose()
      executed.push(command)
      options.onData(Buffer.from('ok'))
      return { exitCode: 0 }
    }
  })
}))

const { permissionsExtension } = await import('../src/main/permissions/extension')
const { forgetSessionGrants } = await import('../src/main/permissions/grants')
const { t } = await import('../src/main/i18n')

type Tool = {
  name: string
  parameters: unknown
  execute(id: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: undefined, ctx: unknown): Promise<{ content: { text: string }[] }>
}
type Handler = (event: unknown, ctx: unknown) => Promise<unknown>

async function load(sessionId: string, mode: () => PermissionMode) {
  const tools = new Map<string, Tool>()
  const handlers = new Map<string, Handler>()
  const pi = {
    registerTool: (tool: Tool) => tools.set(tool.name, tool),
    on: (event: string, handler: Handler) => handlers.set(event, handler),
    getAllTools: () => [...tools.values()].map(({ name, parameters }) => ({ name, parameters })),
    getActiveTools: () => [...tools.keys()],
    setActiveTools: () => {}
  }
  const settingsManager = { getShellPath: () => undefined, getShellCommandPrefix: () => undefined, getDefaultTools: () => undefined }
  await permissionsExtension({ cwd: workspace, settingsManager: settingsManager as never, sessionId, mode })(pi as never)
  return { tools, handlers }
}

type Answer = 'once' | 'session' | 'deny'
function makeCtx(sessionId: string, answer: Answer = 'deny') {
  const prompts: Array<{ title: string; choices: string[]; message: string }> = []
  return {
    prompts,
    ctx: {
      cwd: workspace,
      hasUI: true,
      sessionManager: { getSessionId: () => sessionId, getSessionFile: () => undefined },
      ui: {
        select: async (title: string, choices: string[], options?: { approval?: { message?: string } }) => {
          prompts.push({ title, choices, message: options?.approval?.message ?? '' })
          return choices[answer === 'once' ? 0 : answer === 'session' ? 1 : choices.length - 1]
        }
      }
    }
  }
}

beforeAll(() => {
  mkdirSync(workspace, { recursive: true })
  mkdirSync(join(pigDir, 'agent'), { recursive: true })
  mkdirSync(join(root, 'home'), { recursive: true })
  mkdirSync(join(root, 'tmp'), { recursive: true })
  writeFileSync(join(workspace, 'hello.txt'), 'hello workspace')
  writeFileSync(join(pigDir, 'mcp.json'), 'top-secret')
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

test('unsupported platform (Windows) gates file tools by path without no-sandbox spam and allows read-only reads', async () => {
  currentSandbox = { state: 'unsupported' }
  let mode: PermissionMode = 'default'
  const sessionId = 'win-files'
  const { tools, handlers } = await load(sessionId, () => mode)
  try {
    const quiet = makeCtx(sessionId, 'deny')
    const readRes = await tools.get('read')!.execute('r1', { path: 'hello.txt' }, undefined, undefined, quiet.ctx)
    expect(readRes.content[0]!.text).toContain('hello workspace')
    await tools.get('write')!.execute('w1', { path: 'created.txt', content: 'inside' }, undefined, undefined, quiet.ctx)
    expect(readFileSync(join(workspace, 'created.txt'), 'utf8')).toBe('inside')
    await tools.get('edit')!.execute('e1', { path: 'created.txt', edits: [{ oldText: 'inside', newText: 'edited' }] }, undefined, undefined, quiet.ctx)
    expect(readFileSync(join(workspace, 'created.txt'), 'utf8')).toBe('edited')
    expect(quiet.prompts).toHaveLength(0)

    // Writing outside workspace asks once for the path (never a second no-sandbox prompt).
    const outside = join(root, 'outside.txt')
    await expect(tools.get('write')!.execute('w2', { path: outside, content: 'no' }, undefined, undefined, quiet.ctx)).rejects.toThrow(/did not allow/)
    const approveOutside = makeCtx(sessionId, 'once')
    await tools.get('write')!.execute('w3', { path: outside, content: 'yes' }, undefined, undefined, approveOutside.ctx)
    expect(approveOutside.prompts).toHaveLength(1)
    expect(readFileSync(outside, 'utf8')).toBe('yes')

    // Reading secret path still asks in default mode.
    await expect(tools.get('read')!.execute('r2', { path: join(pigDir, 'mcp.json') }, undefined, undefined, quiet.ctx)).rejects.toThrow(/did not allow/)

    // Read-only allows non-secret reads directly, refuses writes, secrets, and shells.
    mode = 'read-only'
    const ro = makeCtx(sessionId, 'once')
    const roRead = await tools.get('read')!.execute('r3', { path: 'hello.txt' }, undefined, undefined, ro.ctx)
    expect(roRead.content[0]!.text).toContain('hello workspace')
    expect(ro.prompts).toHaveLength(0)
    await expect(tools.get('read')!.execute('r4', { path: join(pigDir, 'mcp.json') }, undefined, undefined, ro.ctx)).rejects.toThrow(/Read-only mode/)
    await expect(tools.get('write')!.execute('w4', { path: 'blocked.txt', content: 'x' }, undefined, undefined, ro.ctx)).rejects.toThrow(/Read-only mode/)
    await expect(tools.get('powershell')!.execute('p1', { command: 'Get-ChildItem' }, undefined, undefined, ro.ctx)).rejects.toThrow(/Read-only mode/)
    await expect(tools.get('bash')!.execute('b1', { command: 'ls' }, undefined, undefined, ro.ctx)).rejects.toThrow(/Read-only mode/)

    // System prompt accurately describes approval-gated mode.
    const sections: Record<string, string> = {}
    await handlers.get('before_agent_start')!({ systemPromptOptions: { sections } }, ro.ctx)
    expect(sections.permissions).toContain('No OS sandbox is available on this platform')
    expect(sections.permissions).toContain('Non-secret read/search file tools run directly')
    mode = 'default'
    await handlers.get('before_agent_start')!({ systemPromptOptions: { sections } }, ro.ctx)
    expect(sections.permissions).toContain('ask the user for approval per command')
  } finally {
    forgetSessionGrants(sessionId)
  }
})

test('unsupported platform approves powershell and bash per exact command and isolates their session grants', async () => {
  currentSandbox = { state: 'unsupported' }
  const sessionId = 'win-shell'
  const { tools } = await load(sessionId, () => 'default')
  executed.length = 0
  try {
    const allowSession = makeCtx(sessionId, 'session')
    await tools.get('powershell')!.execute('p1', { command: 'Get-ChildItem' }, undefined, undefined, allowSession.ctx)
    expect(allowSession.prompts).toHaveLength(1)
    expect(allowSession.prompts[0]!.choices[1]).toBe(t('permissions.allowCommandSession'))

    // Same exact PowerShell command is covered by the session grant.
    const denyOther = makeCtx(sessionId, 'deny')
    await tools.get('powershell')!.execute('p2', { command: 'Get-ChildItem' }, undefined, undefined, denyOther.ctx)
    expect(denyOther.prompts).toHaveLength(0)

    // Different PowerShell command is NOT covered.
    await expect(tools.get('powershell')!.execute('p3', { command: 'Remove-Item foo' }, undefined, undefined, denyOther.ctx)).rejects.toThrow(/did not allow/)
    expect(denyOther.prompts).toHaveLength(1)

    // Bash with the same text is NOT covered by a PowerShell grant.
    await expect(tools.get('bash')!.execute('b1', { command: 'Get-ChildItem' }, undefined, undefined, denyOther.ctx)).rejects.toThrow(/did not allow/)

    // Approving one bash command does not approve another bash command.
    const allowBash = makeCtx(sessionId, 'session')
    await tools.get('bash')!.execute('b2', { command: 'git status' }, undefined, undefined, allowBash.ctx)
    await tools.get('bash')!.execute('b3', { command: 'git status' }, undefined, undefined, denyOther.ctx)
    await expect(tools.get('bash')!.execute('b4', { command: 'rm -rf .' }, undefined, undefined, denyOther.ctx)).rejects.toThrow(/did not allow/)
  } finally {
    forgetSessionGrants(sessionId)
  }
})

test('unavailable sandbox (broken/missing deps) keeps read-only strict and isolates file-tool grant from shell', async () => {
  currentSandbox = { state: 'unavailable', detail: 'bwrap is missing' }
  let mode: PermissionMode = 'read-only'
  const sessionId = 'linux-unavailable'
  const { tools } = await load(sessionId, () => mode)
  try {
    const ro = makeCtx(sessionId, 'once')
    await expect(tools.get('read')!.execute('r1', { path: 'hello.txt' }, undefined, undefined, ro.ctx)).rejects.toThrow(/Read-only mode needs the sandbox/)

    mode = 'default'
    const allowFileSession = makeCtx(sessionId, 'session')
    await tools.get('read')!.execute('r2', { path: 'hello.txt' }, undefined, undefined, allowFileSession.ctx)
    expect(allowFileSession.prompts).toHaveLength(1)
    expect(allowFileSession.prompts[0]!.message).toContain('bwrap is missing')
    expect(allowFileSession.prompts[0]!.choices[1]).toBe(t('permissions.allowFileToolsSession'))

    // Subsequent workspace file read reuses no-sandbox:file, but bash still requires per-command approval.
    const denyShell = makeCtx(sessionId, 'deny')
    await tools.get('read')!.execute('r3', { path: 'hello.txt' }, undefined, undefined, denyShell.ctx)
    expect(denyShell.prompts).toHaveLength(0)
    await expect(tools.get('bash')!.execute('b1', { command: 'ls' }, undefined, undefined, denyShell.ctx)).rejects.toThrow(/did not allow/)
    expect(denyShell.prompts).toHaveLength(1)
    expect(denyShell.prompts[0]!.choices[1]).toBe(t('permissions.allowCommandSession'))
  } finally {
    forgetSessionGrants(sessionId)
  }
})
