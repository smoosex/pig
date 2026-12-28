import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildExternalTaskPrompt,
  BotExternalBackend,
  resolveExternalSkipPermissions
} from '../src/main/bot/external-backend'
import { BotNoticeQueue } from '../src/main/bot/notice-queue'
import { BotProgressMonitor, classifyExternalAgentTool } from '../src/main/bot/progress-monitor'
import { BotStore } from '../src/main/bot/store'
import { BotTaskManager } from '../src/main/bot/task-manager'
import { createBotExtension } from '../src/main/bot/tools'
import { ExternalAgentHost, type ExternalAgentWindow } from '../src/main/external-agents/host'
import type { ExternalTerminalBridge } from '../src/main/external-agents/transports/terminal-bridge'
import type { ExternalAgentGuiHandle, ExternalAgentProvider } from '../src/main/external-agents/types'
import type {
  ExternalAgentEvent,
  ExternalAgentPermissionRequest,
  ExternalAgentProviderStatus,
  ExternalAgentTurn
} from '../src/shared/external-agents'
import { externalAgentTabId } from '../src/shared/tab-ids'

interface StubSessionCtrl {
  externalSessionId: string
  skipPermissions: boolean
  prompts: string[]
  cancelledCount: number
  closed: boolean
  artifacts: Array<{ path: string; name: string; source: 'tool' | 'link'; turnIndex: number }>
  exit: (reason?: Error) => void
  requestPermission: (req: Omit<ExternalAgentPermissionRequest, 'tabId'>) => Promise<string | null>
  settlePrompt: (reply: string, stopReason?: string) => void
}

function createStubProvider(options?: { installed?: boolean; authErrorOnCreate?: boolean }) {
  const controls = new Map<string, StubSessionCtrl>()
  let seq = 0
  const provider: ExternalAgentProvider = {
    id: 'agy',
    name: 'Antigravity',
    description: 'Stub Antigravity CLI',
    defaultBinaryName: 'agy',
    capabilities: {
      gui: true, terminal: true, images: true, fileContext: true,
      slashCommands: false, usage: false, listHistory: true, skipPermissions: true, fork: false
    },
    locateBinary: () => options?.installed === false
      ? { binaryPath: null, error: 'agy not found' }
      : { binaryPath: '/usr/local/bin/agy' },
    resolveBinary: async () => options?.installed === false
      ? { binaryPath: null, version: null, error: 'agy not found' }
      : { binaryPath: '/usr/local/bin/agy', version: '1.0.0' },
    listSessions: async () => [],
    createGuiSession: async (params) => {
      if (options?.authErrorOnCreate) throw new Error('Authentication required: run agy login')
      const externalSessionId = params.externalSessionId ?? `ext-sess-${++seq}`
      const tabId = externalAgentTabId('agy', externalSessionId)
      const turns: ExternalAgentTurn[] = []
      const artifacts: StubSessionCtrl['artifacts'] = []
      const pendingPerms = new Map<string, (optionId: string | null) => void>()
      let resolvePrompt: ((res: { stopReason?: string }) => void) | undefined

      const ctrl: StubSessionCtrl = {
        externalSessionId,
        skipPermissions: Boolean(params.skipPermissions),
        prompts: [],
        cancelledCount: 0,
        closed: false,
        artifacts,
        exit: (reason) => params.callbacks.onExit(reason),
        requestPermission: (req) => new Promise((done) => {
          pendingPerms.set(req.requestId, done)
          params.callbacks.onEvent({ tabId, kind: 'permission-request', request: { ...req, tabId } })
        }),
        settlePrompt: (reply, stopReason = 'end_turn') => {
          const last = turns.at(-1)
          if (last) {
            last.blocks.push({ kind: 'text', text: reply })
            last.streaming = false
          }
          const fn = resolvePrompt
          resolvePrompt = undefined
          fn?.({ stopReason })
        }
      }
      controls.set(externalSessionId, ctrl)

      const configOptions = [
        {
          id: 'model', name: 'Model', category: 'model' as const, currentValue: 'gemini-3-pro',
          options: [{ value: 'gemini-3-pro', name: 'Gemini 3 Pro' }, { value: 'gemini-3-flash', name: 'Gemini 3 Flash' }]
        },
        {
          id: 'thought_level', name: 'Effort', category: 'thought_level' as const, currentValue: 'high',
          options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }]
        }
      ]

      const handle: ExternalAgentGuiHandle = {
        externalSessionId,
        snapshot: {
          externalSessionId, title: 'Stub Session', configOptions, commands: [], usage: null,
          get artifacts() { return artifacts }
        },
        prompt: (payload) => {
          ctrl.prompts.push(payload.text)
          turns.push({ id: `turn-${turns.length + 1}`, userText: payload.text, blocks: [], streaming: true })
          return new Promise((done) => { resolvePrompt = done })
        },
        cancel: async () => {
          ctrl.cancelledCount += 1
          const fn = resolvePrompt
          resolvePrompt = undefined
          fn?.({ stopReason: 'cancelled' })
        },
        setConfigOption: async (configId, value) => {
          for (const opt of configOptions) if (opt.id === configId) opt.currentValue = value
          return configOptions
        },
        replyPermission: (requestId, optionId) => {
          const done = pendingPerms.get(requestId)
          if (!done) return
          pendingPerms.delete(requestId)
          done(optionId)
          params.callbacks.onEvent({ tabId, kind: 'permission-cleared', requestId })
        },
        getTurnWindow: async () => ({ turns, startIndex: 0, totalTurns: turns.length, hasMore: false }),
        getCachedHistory: () => ({ turns, totalTurns: turns.length, fullHistoryLoaded: true }),
        refreshRemoteUpdatedAt: async () => undefined,
        close: async () => { ctrl.closed = true }
      }
      return handle
    },
    terminalLaunchSpec: () => ({ file: '/bin/sh', args: [], env: {} }),
    loginLaunchSpec: () => ({ file: '/bin/sh', args: [], env: {} })
  }
  return { provider, controls }
}

async function createHarness(stubOpts?: { installed?: boolean; authErrorOnCreate?: boolean }) {
  const baseDir = await mkdtemp(join(tmpdir(), 'pig-bot-ext-'))
  const repoDir = join(baseDir, 'repo')
  const botDir = join(baseDir, 'bot')
  await mkdir(repoDir, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@pig.local'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Pig Test'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })

  const { provider, controls } = createStubProvider(stubOpts)
  const win: ExternalAgentWindow = {
    isDestroyed: () => false,
    webContents: { send: (_c, _e: ExternalAgentEvent) => {} }
  }
  const terminalBridge = {
    has: () => false, spawn: async () => {}, write: () => {}, resize: () => {},
    ack: () => {}, close: async () => {}, shutdown: async () => {}
  } as unknown as ExternalTerminalBridge
  const host = new ExternalAgentHost(
    terminalBridge,
    '1.0.0',
    { notifyCompletion: async () => {}, trackApproval: () => {}, retireApproval: () => {}, clearApprovals: () => {} },
    { list: () => [provider], get: () => provider }
  )
  const store = new BotStore(botDir)
  await store.ensureState('bot-session')
  const noticeQueue = new BotNoticeQueue(store.noticesFilePath)
  const progressMonitor = new BotProgressMonitor()

  let manager!: BotTaskManager
  const backend = new BotExternalBackend({
    getHost: () => host,
    getWindow: () => win,
    isTaskActiveForSession: async (tabId) => Boolean(await manager.getManagedSessionInfo(tabId)),
    onProgressEvent: (taskId, runId, event) => progressMonitor.recordExternalAgentEvent(taskId, runId, event),
    onPermissionCreated: async (_taskId, tabId, req) => { await manager.markApprovalBlocked(tabId, req.requestId, req.title) },
    onPermissionCleared: async (_taskId, tabId) => {
      if (host.getPendingPermissions(tabId).length === 0) await manager.markApprovalResolved(tabId)
    },
    onRunSettled: (outcome) => manager.handleExternalRunOutcome(outcome),
    onExternalSessionClosed: (tabId, origin, err) => manager.handleExternalSessionClosed(tabId, origin, err),
    onUserTakeoverInIdleSession: async (tabId) => { await manager.markSessionTakenOverOnUserPrompt(tabId) }
  })
  manager = new BotTaskManager({
    store,
    noticeQueue,
    listOpenedProjects: async () => [repoDir],
    createWorktree: async () => { throw new Error('unexpected worktree') },
    verifyBotWorktree: async () => { throw new Error('unused') },
    removeWorktree: async () => {},
    worktreeDeletionInfo: async () => { throw new Error('unused') },
    launchBackendSession: async (params) => {
      const launched = await backend.launch({
        task: params.task,
        runId: params.run.runId,
        provider: params.executor as 'agy',
        cwd: params.cwd,
        prompt: params.prompt,
        callerPermissionMode: params.callerPermissionMode,
        model: params.externalModel,
        thoughtLevel: params.externalThoughtLevel,
        skipPermissionsOverride: params.externalSkipPermissions
      })
      return { sessionId: launched.tabId, externalMeta: launched.externalMeta, afterRegistered: launched.startPrompt }
    },
    steerBackendSession: (params) => backend.steer(params.sessionId, params.instruction, params.behavior ?? 'followUp'),
    stopSession: (sessionId) => backend.stop(sessionId),
    restoreSessionCapabilities: (sessionId) => backend.releaseOwnership(sessionId)
  })

  const cleanup = async () => {
    backend.dispose()
    progressMonitor.dispose()
    await host.shutdown()
    await rm(baseDir, { recursive: true, force: true })
  }
  return { repoDir, win, host, store, backend, manager, controls, cleanup }
}

async function flush(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 5))
}

describe('Bot external agent execution', () => {
  test('permission ceiling follows full-access provider setting and forces false on default/read-only', () => {
    expect(resolveExternalSkipPermissions('full-access', true)).toBe(true)
    expect(resolveExternalSkipPermissions('full-access', false)).toBe(false)
    expect(resolveExternalSkipPermissions('default', true)).toBe(false)
    expect(resolveExternalSkipPermissions('read-only', true)).toBe(false)
    expect(buildExternalTaskPrompt('Check auth', 'read')).toContain('READ-ONLY TASK')
    expect(buildExternalTaskPrompt('Fix auth', 'write')).toBe('Fix auth')
  })

  test('BotProgressMonitor classifies external ACP events safely without leaking commands', () => {
    const stages: Array<{ stage: string; detail?: string }> = []
    const monitor = new BotProgressMonitor({
      onLiveProgressChanged: (_taskId, progress) => {
        if (progress) stages.push({ stage: progress.stage, detail: progress.detail })
      }
    })
    monitor.trackRun({
      taskId: 't-ext', runId: 'r-ext', sessionId: 'ext:agy:sess-1',
      projectCwd: '/repo', title: 'Refactor auth', mode: 'write', startedAt: Date.now()
    })

    const classified = classifyExternalAgentTool({
      id: 'tc-1', name: 'shell', title: 'Run secret command', kind: 'execute', status: 'in_progress',
      inputText: 'API_KEY=supersecret bun test tests/auth.test.ts', content: []
    })
    expect(classified.stage).toBe('testing')
    expect(classified.detail).toBeUndefined()
    expect(classified.stepLabel).not.toContain('supersecret')

    for (const status of ['in_progress', 'completed'] as const) {
      monitor.recordExternalAgentEvent('t-ext', 'r-ext', {
        tabId: 'ext:agy:sess-1',
        kind: 'tool-call',
        toolCall: {
          id: 'tc-2', name: 'edit_file', title: 'Edit auth.ts', kind: 'edit', status,
          locations: [{ path: '/repo/src/auth.ts', line: 12 }], content: []
        }
      })
    }
    expect(monitor.getRunInspection('t-ext')?.editedFiles).toEqual(['auth.ts'])
    expect(stages.some((s) => s.stage === 'editing' && s.detail === 'auth.ts')).toBe(true)
    monitor.dispose()
  })

  test('BotStore persists delegateExecutor and delegateExternal and rejects malformed entries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pig-bot-ext-store-'))
    try {
      const store = new BotStore(dir)
      await store.ensureState('bot-ext-1')
      await store.updateState((s) => ({
        ...s,
        delegateExecutor: 'agy',
        delegateExternal: { agy: { model: 'gemini-3-pro', thoughtLevel: 'high' } }
      }))
      const reloaded = await store.readState()
      expect(reloaded?.delegateExecutor).toBe('agy')
      expect(reloaded?.delegateExternal).toEqual({ agy: { model: 'gemini-3-pro', thoughtLevel: 'high' } })

      await writeFile(join(dir, 'state.json'), JSON.stringify({ ...reloaded, delegateExecutor: 'unknown-cli' }))
      await expect(store.readState()).rejects.toThrow('Invalid bot state.json')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('end-to-end external delegation: steer without premature settle, mirrored approval, UI lock, idle auto-takeover, and read drift detection', async () => {
    const h = await createHarness()
    try {
      await writeFile(join(h.repoDir, 'existing-dirty.txt'), 'user dirty\n')
      await h.store.updateState((s) => ({
        ...s,
        delegateExecutor: 'agy',
        delegateExternal: { agy: { model: 'gemini-3-flash', thoughtLevel: 'low' } }
      }))

      const ack = await h.manager.delegateTask(
        { projectCwd: h.repoDir, title: 'Inspect auth', intent: 'Analyze auth flow', mode: 'read' },
        'full-access'
      )
      await h.manager.waitForLaunch(ack.runId)

      const running = (await h.manager.getTask(ack.taskId))!
      const tabId = running.runs[0].sessionId!
      const extSessionId = running.runs[0].externalMeta!.externalSessionId
      expect(running.executor).toBe('agy')
      expect(tabId).toBe(externalAgentTabId('agy', extSessionId))
      const ctrl = h.controls.get(extSessionId)!
      expect(ctrl.prompts[0]).toContain('READ-ONLY TASK')

      // Running gate blocks UI prompts and terminal mode switches.
      await expect(h.host.sendPrompt(h.win, tabId, { text: 'hijack' })).rejects.toThrow(/Stop or take over/)
      await expect(h.host.switchMode(h.win, { tabId, mode: 'terminal' })).rejects.toThrow(/Stop or take over/)

      // Approval mirrors to Bot and hydrates when opening the live external tab.
      const permPromise = ctrl.requestPermission({
        requestId: 'perm-1',
        title: 'Run git log',
        kind: 'execute',
        options: [
          { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' }
        ]
      })
      await flush()
      expect((await h.manager.getTask(ack.taskId))?.status).toBe('blocked_approval')
      const mirrored = h.backend.listPendingApprovals(await h.manager.listTasks())
      expect(mirrored.map((m) => [m.source, m.externalRequest?.requestId])).toEqual([['external', 'perm-1']])

      const openedLive = await h.host.openSession(h.win, {
        tabId, provider: 'agy', externalSessionId: extSessionId, cwd: h.repoDir, mode: 'gui'
      })
      expect(openedLive.pendingPermissions?.map((p) => p.requestId)).toEqual(['perm-1'])

      h.backend.replyApproval(tabId, 'perm-1', 'allow_once')
      expect(await permPromise).toBe('allow_once')
      await flush()
      expect((await h.manager.getTask(ack.taskId))?.status).toBe('running')

      // Steer cancels active turn internally without prematurely settling BotRun.
      await h.manager.steerTask(ack.taskId, 'Also check token refresh', 'full-access', undefined, ack.runId, 'steer')
      await flush()
      expect(ctrl.cancelledCount).toBe(1)
      expect(ctrl.prompts).toHaveLength(2)
      expect((await h.manager.getTask(ack.taskId))?.status).toBe('running')

      // Read-mode drift reports only newly modified files and filters unsafe external artifact paths.
      await writeFile(join(h.repoDir, 'unexpected-drift.txt'), 'oops\n')
      ctrl.artifacts.push(
        { path: '/tmp/plan.md', name: 'plan.md', source: 'tool', turnIndex: 0 },
        { path: '/Users/test/.ssh/id_rsa', name: 'id_rsa', source: 'link', turnIndex: 0 }
      )
      ctrl.settlePrompt('Auth flow looks solid.')
      await flush()

      const completed = (await h.manager.getTask(ack.taskId))!
      expect(completed.status).toBe('completed')
      expect(completed.latestReceipt?.changedFiles.map((f) => f.path)).toEqual(['unexpected-drift.txt'])
      expect(completed.latestReceipt?.summary).not.toContain('existing-dirty.txt')
      expect(completed.latestReceipt?.artifactPaths).toEqual(['/tmp/plan.md'])

      // Idle user message triggers automatic takeover; cwd removal closes external session.
      await h.host.sendPrompt(h.win, tabId, { text: 'User takes over now' })
      await flush()
      expect((await h.manager.getTask(ack.taskId))?.status).toBe('taken_over')
      await h.host.closeSessionsForCwd(h.repoDir, 'cwd_removed')
      expect(ctrl.closed).toBe(true)
    } finally {
      await h.cleanup()
    }
  })

  test('missing CLI and auth failures surface coded receipts (EXTERNAL_CLI_MISSING / EXTERNAL_AUTH_REQUIRED)', async () => {
    for (const [opts, expectedCode] of [
      [{ installed: false }, 'EXTERNAL_CLI_MISSING'],
      [{ authErrorOnCreate: true }, 'EXTERNAL_AUTH_REQUIRED']
    ] as const) {
      const h = await createHarness(opts)
      try {
        const ack = await h.manager.delegateTask(
          { projectCwd: h.repoDir, title: 'Check', intent: 'Check', mode: 'read', executor: 'agy' },
          'full-access'
        )
        await h.manager.waitForLaunch(ack.runId)
        const task = await h.manager.getTask(ack.taskId)
        expect(task?.status).toBe('failed')
        expect(task?.latestReceipt?.errorCode).toBe(expectedCode)
      } finally {
        await h.cleanup()
      }
    }
  })

  test('concurrent external tasks stay isolated, process crash settles as failed, and idle followup resumes same external session', async () => {
    const h = await createHarness()
    try {
      const [a, b] = await Promise.all([
        h.manager.delegateTask({ projectCwd: h.repoDir, title: 'Task A', intent: 'Read A', mode: 'read', executor: 'agy' }, 'full-access'),
        h.manager.delegateTask({ projectCwd: h.repoDir, title: 'Task B', intent: 'Read B', mode: 'read', executor: 'agy' }, 'full-access')
      ])
      await Promise.all([h.manager.waitForLaunch(a.runId), h.manager.waitForLaunch(b.runId)])

      const extA = (await h.manager.getTask(a.taskId))!.runs[0].externalMeta!.externalSessionId
      const extB = (await h.manager.getTask(b.taskId))!.runs[0].externalMeta!.externalSessionId
      expect(extA).not.toBe(extB)

      h.controls.get(extB)!.exit(new Error('daemon crashed'))
      await flush()
      expect((await h.manager.getTask(b.taskId))?.status).toBe('failed')
      expect((await h.manager.getTask(a.taskId))?.status).toBe('running')

      h.controls.get(extA)!.settlePrompt('First pass done')
      await flush()
      const followAck = await h.manager.followupTask(a.taskId, 'Now check edge cases', 'full-access')
      await h.manager.waitForLaunch(followAck.runId)
      const resumed = (await h.manager.getTask(a.taskId))!
      expect(resumed.runs).toHaveLength(2)
      expect(resumed.runs[1].externalMeta?.externalSessionId).toBe(extA)
    } finally {
      await h.cleanup()
    }
  })

  test('bot_list_executors and default-mode write confirmation work with external executors', async () => {
    const tools = new Map<string, { execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }> }> }>()
    let beforeStart: ((event: { systemPromptOptions: { sections: Record<string, string> } }) => Promise<void> | void) | undefined
    const piMock = {
      on: (event: string, fn: unknown) => { if (event === 'before_agent_start') beforeStart = fn as typeof beforeStart },
      registerTool: (def: { name: string; execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }> }> }) => { tools.set(def.name, def) },
      getActiveTools: () => [],
      setActiveTools: () => {}
    }
    let confirmCalls = 0
    const delegated: unknown[] = []
    const providers: ExternalAgentProviderStatus[] = [{
      id: 'agy', name: 'Antigravity', description: 'Google Antigravity CLI',
      installed: true, binaryPath: '/usr/local/bin/agy', version: '1.0.0', customPath: null,
      defaultMode: 'gui', skipPermissions: false, builtinBrowser: true, builtinTerminal: true,
      capabilities: { gui: true, terminal: true, images: true, fileContext: true, slashCommands: true, usage: true, listHistory: true, skipPermissions: true },
      cachedConfigOptions: [{ id: 'model', name: 'Model', category: 'model', currentValue: 'gemini-3-pro', options: [{ value: 'gemini-3-pro', name: 'Gemini 3 Pro' }] }]
    }]

    createBotExtension({
      taskManager: {
        delegateTask: async (input) => {
          delegated.push(input)
          return { taskId: 't-1', runId: 'r-1', projectCwd: '/repo', mode: 'write', status: 'starting' }
        },
        listTasks: async () => []
      } as unknown as BotTaskManager,
      getPermissionMode: () => 'default',
      getDefaultExecutor: () => 'agy',
      listExecutors: async () => providers,
      listOpenedProjects: async () => [{ cwd: '/repo', name: 'repo', hasGit: true, branch: 'main' }],
      openProject: async (p) => ({ cwd: p, name: 'repo' }),
      inspectTaskSession: async () => ({ recentMessages: [] }),
      confirmAction: async () => { confirmCalls += 1; return true },
      onSendMessage: async () => {},
      onSideEffect: () => {}
    })(piMock as never)

    const sections: Record<string, string> = {}
    await beforeStart?.({ systemPromptOptions: { sections } })
    expect(sections.bot).toContain('agy (Antigravity)')

    const listRes = JSON.parse((await tools.get('bot_list_executors')!.execute('c1', {})).content[0].text)
    expect(listRes.defaultExecutor).toBe('agy')
    expect(listRes.executors[1].models).toEqual([{ value: 'gemini-3-pro', name: 'Gemini 3 Pro' }])

    await tools.get('bot_start_task')!.execute('c2', {
      projectCwd: '/repo', title: 'Fix bug', intent: 'Fix login bug', mode: 'write', externalModel: 'gemini-3-pro'
    })
    expect(confirmCalls).toBe(1)
    expect((delegated[0] as { externalModel?: string }).externalModel).toBe('gemini-3-pro')
  })

  test('followup migrates external session skipPermissions losslessly and tool enforces confirmation before interrupting', async () => {
    const h = await createHarness()
    try {
      const ack = await h.manager.delegateTask(
        { projectCwd: h.repoDir, title: 'Inspect', intent: 'Initial', mode: 'read', executor: 'agy', externalSkipPermissions: false },
        'full-access'
      )
      await h.manager.waitForLaunch(ack.runId)
      const first = (await h.manager.getTask(ack.taskId))!
      const extId = first.runs[0].externalMeta!.externalSessionId
      expect(first.runs[0].externalMeta?.skipPermissions).toBeUndefined()
      expect(h.controls.get(extId)?.skipPermissions).toBe(false)

      h.controls.get(extId)!.settlePrompt('Done 1')
      await flush()

      // Followup with externalSkipPermissions: true migrates the live session to skip-permissions daemon on same ID.
      const follow1 = await h.manager.followupTask(ack.taskId, 'Continue without prompts', 'full-access', {
        externalSkipPermissions: true
      })
      await h.manager.waitForLaunch(follow1.runId)
      const second = (await h.manager.getTask(ack.taskId))!
      expect(second.runs[1].externalMeta?.externalSessionId).toBe(extId)
      expect(second.runs[1].externalMeta?.skipPermissions).toBe(true)
      expect(h.controls.get(extId)?.skipPermissions).toBe(true)

      h.controls.get(extId)!.settlePrompt('Done 2')
      await flush()

      // Downgrading back to false migrates back cleanly.
      const follow2 = await h.manager.followupTask(ack.taskId, 'Back to prompts', 'full-access', {
        externalSkipPermissions: false
      })
      await h.manager.waitForLaunch(follow2.runId)
      const third = (await h.manager.getTask(ack.taskId))!
      expect(third.runs[2].externalMeta?.skipPermissions).toBeUndefined()
      expect(h.controls.get(extId)?.skipPermissions).toBe(false)

      // Tool-level guard: enabling externalSkipPermissions on an approval-blocked task requires interrupt + confirmation,
      // and declining confirmation leaves the active run untouched without stopping it.
      const tools = new Map<string, { execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }> }> }>()
      let stopCalls = 0
      let allowConfirm = false
      createBotExtension({
        taskManager: {
          getTask: async () => ({
            ...third,
            status: 'blocked_approval',
            activeRunId: follow2.runId
          }),
          stopTaskFromTool: async () => {
            stopCalls += 1
            return {
              task: {
                ...third,
                status: 'stopped',
                runs: third.runs.map((r, i) => (i === third.runs.length - 1 ? { ...r, stopOrigin: 'bot' as const } : r))
              }
            }
          },
          followupTask: async () => ({ taskId: ack.taskId, runId: 'r-next', projectCwd: h.repoDir, mode: 'read', status: 'starting' }),
          listTasks: async () => []
        } as unknown as BotTaskManager,
        getPermissionMode: () => 'full-access',
        getDefaultExecutor: () => 'agy',
        listOpenedProjects: async () => [{ cwd: h.repoDir, name: 'repo', hasGit: true }],
        openProject: async (p) => ({ cwd: p, name: 'repo' }),
        inspectTaskSession: async () => ({ recentMessages: [] }),
        confirmAction: async () => allowConfirm,
        onSendMessage: async () => {},
        onSideEffect: () => {}
      })({
        on: () => {},
        registerTool: (def: { name: string; execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }> }> }) => {
          tools.set(def.name, def)
        },
        getActiveTools: () => [],
        setActiveTools: () => {}
      } as never)

      await expect(
        tools.get('bot_followup_task')!.execute('c-deny', {
          taskId: ack.taskId,
          instruction: 'Switch to skip permissions and continue',
          delivery: 'interrupt',
          externalSkipPermissions: true
        })
      ).rejects.toThrow('User declined skipping external agent permissions')
      expect(stopCalls).toBe(0)

      // Downgrading (false) does not require elevation confirmation.
      allowConfirm = false
      await tools.get('bot_followup_task')!.execute('c-down', {
        taskId: ack.taskId,
        instruction: 'Require approvals',
        delivery: 'interrupt',
        externalSkipPermissions: false
      })
      expect(stopCalls).toBe(1)
    } finally {
      await h.cleanup()
    }
  })
})
