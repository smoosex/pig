/**
 * Essential unit and protocol tests for external CLI agents:
 * - Wrapper-skipping binary lookup and sanitized child environment
 * - ACP configOptions and command/skill normalization
 * - ACP JSON-RPC stdio multiplexing, tail paging, session/resume + lazy session/load, permissions, cancel
 * - ExternalAgentHost ownership, GUI <-> terminal mutual exclusion, skip-permissions daemon isolation, teardown
 * - Renderer reducer, replay reconciliation, snapshot compaction, turn-adapter, and persisted tool tabs
 */
import { describe, expect, mock, test } from 'bun:test'
mock.module('electron', () => ({ app: { isPackaged: false } }))
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isWindowsBatchFile,
  locateCliBinary,
  prepareExternalCommand,
  prepareExternalPtyCommand,
  sanitizedExternalEnv
} from '../src/main/external-agents/binary'
import { ExternalAgentHost, type ExternalAgentWindow } from '../src/main/external-agents/host'
import { classifyAgyCommands, parseAgyUsageJson } from '../src/main/external-agents/providers/agy/index'
import { readExternalAgentSnapshot, writeExternalAgentSnapshot } from '../src/main/external-agents/snapshots'
import { AcpDaemonPool } from '../src/main/external-agents/transports/acp-daemon'
import {
  createAcpGuiSession,
  extractAcpTurnUsage,
  isAcpAuthError,
  listAcpSessions,
  MAX_TOOL_DIFF_CHARS,
  MAX_TOOL_TEXT_CHARS,
  normalizeAcpCommands,
  normalizeAcpConfigOptions,
  normalizeToolContent
} from '../src/main/external-agents/transports/acp-session'
import { ExternalTerminalBridge } from '../src/main/external-agents/transports/terminal-bridge'
import type { PtyHostProcess } from '../src/main/features/terminal/host'
import type { PtyHostMessage, PtyHostRequest } from '../src/shared/terminal'
import { loadOpenProjectSessions, saveOpenToolTabs } from '../src/main/open-project-sessions'
import type { ExternalAgentSessionState } from '../src/renderer/src/stores/external-agents'
import {
  EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE,
  type ExternalAgentEvent,
  type ExternalAgentSessionSnapshot,
  type ExternalAgentTurn
} from '../src/shared/external-agents'
import {
  coalesceExternalStreamEvent,
  externalPathComparisonKey,
  extractExternalArtifacts,
  extractExternalTurnForkMessageId,
  isSafeExternalArtifactPath,
  matchExternalArtifact,
  reduceTurnEvents,
  sameExternalPath
} from '../src/shared/external-agents-reducer'
import { externalAgentTabId, externalArtifactTabId, parseExternalAgentTabId } from '../src/shared/tab-ids'

interface RpcLogEntry {
  pid: number
  args: string[]
  method: string
  sessionId?: string
  forkMessageId?: string
}

function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'pig-ext-agent-'))
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }))
}

function withTempPigDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  return withTempDir(async (dir) => {
    const prevPigDir = process.env.PIG_DIR
    process.env.PIG_DIR = join(dir, 'pig-data')
    mkdirSync(process.env.PIG_DIR, { recursive: true })
    try {
      return await fn(dir)
    } finally {
      if (prevPigDir === undefined) delete process.env.PIG_DIR
      else process.env.PIG_DIR = prevPigDir
    }
  })
}

function readRpcLog(logPath: string): RpcLogEntry[] {
  return readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as RpcLogEntry)
}

function makeTurn(
  id: string,
  userText: string,
  answerText: string,
  extra: Partial<ExternalAgentTurn> = {}
): ExternalAgentTurn {
  return {
    id,
    userText,
    blocks: [{ kind: 'text', text: answerText }],
    streaming: false,
    ...extra
  }
}

function makeSnapshot(
  turns: ExternalAgentTurn[],
  extra: Partial<ExternalAgentSessionSnapshot> = {}
): ExternalAgentSessionSnapshot {
  return {
    version: 1,
    updatedAt: Date.now(),
    turns,
    configOptions: [],
    commands: [],
    usage: null,
    ...extra
  }
}

function createFakeAcpExecutable(dir: string): { binPath: string; logPath: string } {
  const jsPath = join(dir, 'fake-acp.mjs')
  const binPath = join(dir, 'fake-agy')
  const logPath = join(dir, 'rpc-log.jsonl')
  writeFileSync(
    jsPath,
    `
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const LOG_PATH = ${JSON.stringify(logPath)}
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('9.9.9'); process.exit(0) }
if (args[0] === 'usage' && args[1] === '--json') {
  appendFileSync(LOG_PATH, JSON.stringify({ pid: process.pid, args, method: 'cli/usage' }) + '\\n', 'utf8')
  console.log(JSON.stringify({
    command: {
      name: 'usage',
      data: {
        groups: [{
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.87, reset_time: '2026-12-15T12:00:00Z' },
            { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.84, reset_time: '2026-12-20T07:00:00Z' }
          ]
        }]
      }
    }
  }))
  process.exit(0)
}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')
const ok = (id, result) => send({ jsonrpc: '2.0', id, result })
const upd = (sessionId, update) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } })
const chunk = (sessionUpdate, text, messageId) => ({
  sessionUpdate,
  content: { type: 'text', text },
  ...(messageId ? { messageId } : {})
})
const logRpc = (method, extra = {}) =>
  appendFileSync(LOG_PATH, JSON.stringify({ pid: process.pid, args, method, ...extra }) + '\\n', 'utf8')

let currentModel = 'model-a'
let currentThought = 'high'
let currentMode = 'default'
let activePrompt = null
let pendingPermission = null
let msgSeq = 0
let forkSeq = 0
const nextMsgId = () => 'msg-step-' + (++msgSeq)

const configOptions = () => [
  { id: 'model', name: 'Model', category: 'model', currentValue: currentModel, options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }] },
  { id: 'thought_level', name: 'Thinking Level', category: 'thought_level', currentValue: currentThought, options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra' }] },
  { id: 'mode', name: 'Mode', category: 'mode', currentValue: currentMode, options: [{ value: 'default', name: 'Default' }, { value: 'accept-edits', name: 'Accept edits' }, { value: 'plan', name: 'Plan' }] }
]
const sendCommands = (sid) => upd(sid, { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: 'Review diff' }] })

createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.id !== undefined && !msg.method) {
    if (pendingPermission?.id === msg.id) {
      const done = pendingPermission.resolve
      pendingPermission = null
      done(msg.result)
    }
    return
  }

  const { id, method, params } = msg
  if (method) {
    const forkMessageId = params?._meta?.jetbrains?.air?.fork?.messageId
    logRpc(method, { sessionId: params?.sessionId, ...(forkMessageId ? { forkMessageId } : {}) })
  }

  if (method === 'initialize') {
    return ok(id, {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {}, list: {}, close: {}, fork: {} } }
    })
  }
  if (method === 'session/list') {
    const cwd = params?.cwd || '/tmp/project'
    return ok(id, {
      sessions: [
        { sessionId: 'sess-alpha-1', cwd, title: 'Alpha task', updatedAt: '2026-12-15T00:00:00.000Z' },
        { sessionId: 'sess-big-35', cwd, title: 'Big 35 turns', updatedAt: '2026-12-15T06:00:00.000Z' }
      ]
    })
  }
  if (method === 'session/resume') {
    currentModel = 'model-a'
    currentThought = 'high'
    sendCommands(params.sessionId)
    return ok(id, { sessionId: params.sessionId, configOptions: configOptions() })
  }
  if (method === 'session/fork') {
    const forkMessageId = params?._meta?.jetbrains?.air?.fork?.messageId
    if (forkMessageId !== undefined && (typeof forkMessageId !== 'string' || !forkMessageId.startsWith('msg-'))) {
      return send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid fork point messageId' } })
    }
    const sid = 'sess-fork-' + (++forkSeq)
    sendCommands(sid)
    return ok(id, {
      sessionId: sid,
      configOptions: configOptions(),
      _meta: { antigravity: { tier: { name: 'Google AI Ultra' } } }
    })
  }
  if (method === 'session/new' || method === 'session/load') {
    currentModel = 'model-a'
    currentThought = 'high'
    const sid = method === 'session/load' ? params.sessionId : 'sess-new-1'
    if (method === 'session/load') {
      if (sid === 'sess-big-35') {
        for (let i = 1; i <= 35; i++) {
          upd(sid, chunk('user_message_chunk', 'Question ' + i))
          upd(sid, chunk('agent_message_chunk', 'Answer ' + i, 'msg-replay-' + i))
        }
      } else {
        upd(sid, chunk('user_message_chunk', 'Previous question'))
        upd(sid, chunk('agent_message_chunk', 'Previous answer', 'msg-replay-prev'))
      }
    }
    sendCommands(sid)
    return ok(id, {
      sessionId: sid,
      configOptions: configOptions(),
      _meta: { antigravity: { tier: { name: 'Google AI Ultra' } } }
    })
  }
  if (method === 'session/set_config_option') {
    if (params.configId === 'model') {
      currentModel = params.value
      // Mimic real agy ACP resetting thought_level back to default when model changes.
      currentThought = 'high'
    }
    if (params.configId === 'thought_level') currentThought = params.value
    if (params.configId === 'mode') currentMode = params.value
    return ok(id, { configOptions: configOptions() })
  }
  if (method === 'session/prompt') {
    const sid = params.sessionId
    const text = (params.prompt || []).map((b) => b.text || '').join(' ')
    if (text.includes('SILENT_ONCE')) {
      globalThis.__silentOnceCount = (globalThis.__silentOnceCount || 0) + 1
      if (globalThis.__silentOnceCount === 1) {
        activePrompt = { id, sessionId: sid }
        return
      }
      upd(sid, chunk('agent_message_chunk', 'Recovered after retry', nextMsgId()))
      return ok(id, { stopReason: 'end_turn' })
    }
    if (text.includes('STALL_IGNORE_CANCEL')) {
      // Simulates a wedged ACP process that neither streams nor honors session/cancel.
      return
    }
    if (text.includes('HOLD_TURN')) {
      activePrompt = { id, sessionId: sid }
      return upd(sid, chunk('agent_thought_chunk', 'Working...'))
    }
    if (text.includes('DELAY_TURN')) {
      activePrompt = { id, sessionId: sid }
      upd(sid, chunk('agent_thought_chunk', 'Running delayed step'))
      setTimeout(() => {
        if (activePrompt?.id === id) {
          activePrompt = null
          upd(sid, chunk('agent_message_chunk', 'Delayed done', nextMsgId()))
          ok(id, { stopReason: 'end_turn' })
        }
      }, 90)
      return
    }
    if (text.startsWith('WRITE_ARTIFACT:')) {
      const artifactPath = text.slice('WRITE_ARTIFACT:'.length).trim()
      upd(sid, {
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-artifact-1',
        name: 'write_file',
        title: 'Write plan',
        kind: 'edit',
        status: 'completed',
        locations: [{ path: artifactPath }]
      })
      upd(sid, chunk('agent_message_chunk', 'Created [plan.md](file://' + artifactPath + ')'))
      return ok(id, { stopReason: 'end_turn' })
    }
    upd(sid, chunk('agent_thought_chunk', 'Planning fix'))
    upd(sid, {
      sessionUpdate: 'tool_call', toolCallId: 'tool-1', name: 'edit_file', title: 'Edit src/app.ts',
      kind: 'edit', status: 'in_progress', locations: [{ path: 'src/app.ts', line: 10 }]
    })
    if (text.includes('ASK_PERM')) {
      const reqId = 9001
      pendingPermission = {
        id: reqId,
        resolve: (permResult) => {
          const outcome = permResult?.outcome?.optionId || 'cancelled'
          upd(sid, {
            sessionUpdate: 'tool_call_update', toolCallId: 'tool-1',
            status: outcome === 'allow-once' ? 'completed' : 'failed',
            content: [{ type: 'content', content: { type: 'text', text: 'decision:' + outcome } }]
          })
          upd(sid, chunk('agent_message_chunk', 'Done:' + outcome))
          upd(sid, {
            sessionUpdate: 'usage_update',
            used: 1200,
            size: 100000,
            _meta: { antigravity: { turnUsage: { inputTokens: 800, cachedReadTokens: 300, cachedWriteTokens: 0, outputTokens: 100, thoughtTokens: 40, totalTokens: 1200 } } }
          })
          ok(id, {
            stopReason: 'end_turn',
            usage: { inputTokens: 800, cachedReadTokens: 300, cachedWriteTokens: 0, outputTokens: 100, thoughtTokens: 40, totalTokens: 1200 }
          })
        }
      }
      return send({
        jsonrpc: '2.0', id: reqId, method: 'session/request_permission',
        params: {
          sessionId: sid,
          toolCall: { toolCallId: 'tool-1', title: 'Run tests', kind: 'execute', status: 'pending' },
          options: [
            { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }
          ]
        }
      })
    }
    upd(sid, chunk('agent_message_chunk', 'Echo:' + text, nextMsgId()))
    return ok(id, {
      stopReason: 'end_turn',
      usage: { inputTokens: 200, cachedReadTokens: 50, cachedWriteTokens: 0, outputTokens: 30, totalTokens: 280 }
    })
  }
  if (method === 'session/cancel') {
    if (activePrompt) { const pid = activePrompt.id; activePrompt = null; ok(pid, { stopReason: 'cancelled' }) }
    return
  }
  if (method === 'session/close') return ok(id, {})
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } })
})
`,
    'utf8'
  )
  writeFileSync(binPath, `#!/bin/sh\nexec "${process.execPath}" "${jsPath}" "$@"\n`, 'utf8')
  chmodSync(binPath, 0o755)
  return { binPath, logPath }
}

describe('external agent binary resolution and env sanitization', () => {
  test('sanitizedExternalEnv strips Pig and third-party wrapper variables', () => {
    const clean = sanitizedExternalEnv({
      PATH: '/usr/bin',
      HOME: '/Users/tester',
      PIG_DIR: '/tmp/pig',
      PI_CODING_AGENT_DIR: '/tmp/pi',
      ELECTRON_RUN_AS_NODE: '1',
      SC_AGENT_WRAPPER_HOP: '1',
      SC_RUNTIME_ROOT: '/tmp/sc',
      SUPER_ENGINEERING_SESSION: 'abc',
      SUPERCONDUCTOR_SOCKET: '/tmp/sock'
    })
    expect(clean).toEqual({ PATH: '/usr/bin', HOME: '/Users/tester' })
  })

  test('locateCliBinary skips third-party wrapper shims and validates custom paths', async () => {
    await withTempDir((dir) => {
      const wrapperDir = join(dir, '.super.engineering', 'bin')
      const realDir = join(dir, 'real-bin')
      mkdirSync(wrapperDir, { recursive: true })
      mkdirSync(realDir, { recursive: true })
      const wrapperBin = join(wrapperDir, 'agy-test-cli')
      const realBin = join(realDir, 'agy-test-cli')
      writeFileSync(wrapperBin, '#!/bin/sh\n# super.engineering wrapper\nexit 0\n', 'utf8')
      writeFileSync(realBin, '#!/bin/sh\necho real\n', 'utf8')
      chmodSync(wrapperBin, 0o755)
      chmodSync(realBin, 0o755)

      const prevPath = process.env.PATH
      process.env.PATH = `${wrapperDir}:${realDir}`
      try {
        expect(locateCliBinary('agy-test-cli').path).toBe(realBin)
      } finally {
        process.env.PATH = prevPath
      }

      const rel = locateCliBinary('agy-test-cli', 'relative/path')
      expect(rel.path).toBeNull()
      expect(rel.error).toContain('absolute')
      expect(locateCliBinary('agy-test-cli', realBin).path).toBe(realBin)
    })
  })
})

describe('ACP configOptions and command normalization', () => {
  test('normalizeAcpConfigOptions handles modern grouped options and legacy models/modes fallback', async () => {
    const grouped = normalizeAcpConfigOptions({
      configOptions: [{
        id: 'model',
        name: 'Model',
        category: 'model',
        currentValue: 'gemini-3-pro',
        options: [{
          group: 'gemini',
          name: 'Gemini',
          options: [
            { value: 'gemini-3-pro', name: 'Gemini 3 Pro' },
            { value: 'gemini-3-flash', name: 'Gemini 3 Flash' }
          ]
        }]
      }]
    })
    expect(grouped).toHaveLength(1)
    expect(grouped[0].options.map((o) => o.value)).toEqual(['gemini-3-pro', 'gemini-3-flash'])

    const legacy = normalizeAcpConfigOptions({
      models: { currentModelId: 'm1', availableModels: [{ modelId: 'm1', name: 'Legacy M1' }] },
      modes: { currentModeId: 'plan', availableModes: [{ id: 'plan', name: 'Plan' }] }
    })
    expect(legacy.map((o) => `${o.id}:${o.currentValue}`)).toEqual(['model:m1', 'mode:plan'])
    expect(isAcpAuthError(new Error('401 Unauthorized: please run agy login'))).toBe(true)
    expect(isAcpAuthError(new Error('ENOENT file not found'))).toBe(false)

    // ACP command normalization preserves explicit metadata, keeps same-named command+skill pairs,
    // dedupes within a category, and distinguishes shared standard skills from provider-owned ones.
    await withTempDir((dir) => {
      const sharedSkillDir = join(dir, '.agents', 'skills', 'git-commit')
      mkdirSync(sharedSkillDir, { recursive: true })
      writeFileSync(join(sharedSkillDir, 'SKILL.md'), '---\nname: git-commit\n---\n', 'utf8')

      const classified = normalizeAcpCommands(
        [
          { name: 'plan', description: 'Plan carefully' },
          { name: 'grill-me', description: 'Built-in interview' },
          { name: 'git-commit', description: 'Commit helper' },
          { name: 'agy-customizations', description: 'Provider skill' },
          { name: 'grill-me', description: 'Skill interview' },
          { name: 'git-commit', description: 'Duplicate skill entry' },
          { name: 'custom-tpl', description: 'Explicit template', category: 'template' }
        ],
        (cmds) => classifyAgyCommands(cmds, { cwd: dir, homeDir: dir })
      )
      expect(classified).toEqual([
        { name: 'plan', description: 'Plan carefully', category: 'command' },
        { name: 'grill-me', description: 'Built-in interview', category: 'command' },
        { name: 'git-commit', description: 'Commit helper', category: 'skill', origin: 'shared' },
        { name: 'agy-customizations', description: 'Provider skill', category: 'skill', origin: 'provider' },
        { name: 'grill-me', description: 'Skill interview', category: 'skill', origin: 'provider' },
        { name: 'custom-tpl', description: 'Explicit template', category: 'prompt' }
      ])
    })

    // Turn usage extraction and `agy usage --json` quota parser
    expect(extractAcpTurnUsage({
      usage: { inputTokens: 1000, cachedReadTokens: 400, cachedWriteTokens: 50, outputTokens: 120, thoughtTokens: 30, totalTokens: 1570 }
    })).toEqual({ input: 1000, cacheRead: 400, cacheWrite: 50, output: 120, thought: 30, total: 1570 })
    expect(extractAcpTurnUsage({ stopReason: 'end_turn' })).toBeNull()
    expect(parseAgyUsageJson('not json')).toEqual([])
    expect(parseAgyUsageJson(JSON.stringify({
      command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'g5', name: '5h', window: '5h', remaining_fraction: 1.5, reset_time: '2026-12-15T12:00:00Z' }] }] } }
    }))).toEqual([{
      name: 'Gemini Models',
      buckets: [{ id: 'g5', name: '5h', window: '5h', remainingFraction: 1, resetTime: '2026-12-15T12:00:00Z' }]
    }])
  })
})

describe('ACP JSON-RPC stdio transport end-to-end', () => {
  test('reuses one resident daemon across list/sessions, reduces replay into tail pages, and handles permissions/cancel', async () => {
    await withTempDir(async (dir) => {
      const { binPath, logPath } = createFakeAcpExecutable(dir)
      const pool = new AcpDaemonPool()
      try {
        const listed = await listAcpSessions({
          provider: 'agy', binaryPath: binPath, args: ['acp'], cwd: dir, appVersion: '0.0.4-test', pool
        })
        expect(listed).toHaveLength(2)
        expect(listed[0].sessionId).toBe('sess-alpha-1')

        const events: ExternalAgentEvent[] = []
        let handleRef: Awaited<ReturnType<typeof createAcpGuiSession>> | null = null
        const handle = await createAcpGuiSession({
          tabId: 'ext:agy:sess-alpha-1',
          binaryPath: binPath,
          args: ['acp'],
          cwd: dir,
          externalSessionId: 'sess-alpha-1',
          appVersion: '0.0.4-test',
          pool,
          callbacks: {
            onEvent: (event) => {
              events.push(event)
              if (event.kind === 'permission-request') {
                void handleRef?.replyPermission(event.request.requestId, 'allow-once')
              }
            },
            onExit: () => {}
          }
        })
        handleRef = handle

        try {
          expect(handle.externalSessionId).toBe('sess-alpha-1')
          expect(handle.snapshot.configOptions.find((o) => o.id === 'model')?.currentValue).toBe('model-a')
          expect(handle.snapshot.commands[0]?.name).toBe('review')
          expect(handle.snapshot.turnPage?.turns).toHaveLength(1)
          expect(handle.snapshot.turnPage?.turns[0].userText).toBe('Previous question')
          expect(handle.snapshot.turnPage?.turns[0].blocks).toEqual([
            { kind: 'text', text: 'Previous answer', messageId: 'msg-replay-prev' }
          ])

          // Open a second large 35-turn session concurrently on the SAME resident daemon: returns last 20 turns only.
          const bigHandle = await createAcpGuiSession({
            tabId: 'ext:agy:sess-big-35',
            binaryPath: binPath,
            args: ['acp'],
            cwd: dir,
            externalSessionId: 'sess-big-35',
            appVersion: '0.0.4-test',
            pool,
            callbacks: { onEvent: () => {}, onExit: () => {} }
          })
          try {
            const page = bigHandle.snapshot.turnPage!
            expect(page.totalTurns).toBe(35)
            expect(page.startIndex).toBe(15)
            expect(page.hasMore).toBe(true)
            expect(page.turns).toHaveLength(20)
            expect(page.turns[0].userText).toBe('Question 16')
            expect(page.turns[19].userText).toBe('Question 35')
            expect(page.summary).toHaveLength(35)

            const older = await bigHandle.getTurnWindow(0, 15)
            expect(older.startIndex).toBe(0)
            expect(older.hasMore).toBe(false)
            expect(older.turns).toHaveLength(15)
            expect(older.turns[0].userText).toBe('Question 1')
          } finally {
            await bigHandle.close()
          }

          const updatedConfig = await handle.setConfigOption('model', 'model-b')
          expect(updatedConfig.find((o) => o.id === 'model')?.currentValue).toBe('model-b')

          const permTurn = await handle.prompt({ text: 'Please ASK_PERM now' })
          expect(permTurn.stopReason).toBe('end_turn')
          expect(events.some((e) => e.kind === 'permission-request')).toBe(true)
          expect(events.some((e) => e.kind === 'permission-cleared')).toBe(true)
          expect(events.some((e) => e.kind === 'text-chunk' && e.text === 'Done:allow-once')).toBe(true)
          expect(events.some((e) => e.kind === 'usage' && e.usage.used === 1200)).toBe(true)
          // PromptResponse.usage accumulates once per settled turn (never double-counted with usage_update._meta.turnUsage) and keeps tier.
          expect(handle.snapshot.usage).toEqual({
            used: 1200,
            size: 100000,
            tier: 'Google AI Ultra',
            tokens: { input: 800, cacheRead: 300, cacheWrite: 0, output: 100, thought: 40, total: 1200 }
          })
          const secondTurn = await handle.prompt({ text: 'Second turn' })
          expect(secondTurn.usage).toEqual({
            input: 200,
            cacheRead: 50,
            cacheWrite: 0,
            output: 30,
            total: 280
          })
          expect(handle.getCachedHistory().turns.at(-1)?.usage).toEqual(secondTurn.usage)
          expect(handle.snapshot.usage?.tokens).toEqual({
            input: 1000,
            cacheRead: 350,
            cacheWrite: 0,
            output: 130,
            thought: 40,
            total: 1480
          })

          const pendingTurn = handle.prompt({ text: 'HOLD_TURN' })
          await new Promise((r) => setTimeout(r, 80))
          await handle.cancel()
          expect((await pendingTurn).stopReason).toBe('cancelled')
        } finally {
          await handle.close()
        }

        // Verify all RPCs shared ONE resident ACP child process (single PID, single initialize).
        const rpcs = readRpcLog(logPath)
        expect(new Set(rpcs.map((r) => r.pid)).size).toBe(1)
        expect(rpcs.filter((r) => r.method === 'initialize')).toHaveLength(1)
      } finally {
        await pool.closeAll()
      }
    })
  }, 15_000)

  test('uses session/resume when snapshot remoteUpdatedAt matches and lazily runs session/load on older scroll', async () => {
    await withTempDir(async (dir) => {
      const { binPath, logPath } = createFakeAcpExecutable(dir)
      const pool = new AcpDaemonPool()
      try {
        // Overlapping daemon.warm() + getRemoteUpdatedAt() coalesces into a single session/list RPC.
        const daemon = pool.acquire(binPath, ['acp'], '0.0.4-test')
        const warmTask = daemon.warm('agy')
        const updatedAt = await daemon.getRemoteUpdatedAt('agy', 'sess-big-35', dir)
        await warmTask
        expect(updatedAt).toBe('2026-12-15T06:00:00.000Z')
        expect(readRpcLog(logPath).filter((r) => r.method === 'session/list')).toHaveLength(1)

        const tailTurns = Array.from({ length: 10 }, (_, idx) =>
          makeTurn(`turn-${26 + idx}`, `Question ${26 + idx}`, `Answer ${26 + idx}`)
        )
        const handle = await createAcpGuiSession({
          tabId: 'ext:agy:sess-big-35',
          binaryPath: binPath,
          args: ['acp'],
          cwd: dir,
          externalSessionId: 'sess-big-35',
          appVersion: '0.0.4-test',
          cachedSnapshot: makeSnapshot(tailTurns, {
            remoteUpdatedAt: '2026-12-15T06:00:00.000Z',
            totalTurns: 35,
            truncated: true
          }),
          allowResume: true,
          pool,
          callbacks: { onEvent: () => {}, onExit: () => {} }
        })
        try {
          expect(handle.snapshot.turnPage?.fromResume).toBe(true)
          expect(handle.snapshot.turnPage?.startIndex).toBe(25)
          expect(handle.snapshot.turnPage?.totalTurns).toBe(35)
          expect(handle.snapshot.turnPage?.hasMore).toBe(true)
          expect(handle.snapshot.turnPage?.turns).toHaveLength(10)

          const beforeScrollRpcs = readRpcLog(logPath)
          expect(beforeScrollRpcs.some((r) => r.method === 'session/resume')).toBe(true)
          expect(beforeScrollRpcs.some((r) => r.method === 'session/load')).toBe(false)

          const older = await handle.getTurnWindow(10, 15)
          expect(older.startIndex).toBe(10)
          expect(older.totalTurns).toBe(35)
          expect(older.hasMore).toBe(true)
          expect(older.turns).toHaveLength(15)
          expect(older.turns[0].userText).toBe('Question 11')
          expect(older.summary).toHaveLength(35)
          expect(readRpcLog(logPath).filter((r) => r.method === 'session/load')).toHaveLength(1)
        } finally {
          await handle.close()
        }
      } finally {
        await pool.closeAll()
      }
    })
  }, 15_000)

  test('drains stale daemon on binary upgrade while preserving active sessions and launching new sessions on the upgraded binary', async () => {
    await withTempDir(async (dir) => {
      const { binPath, logPath } = createFakeAcpExecutable(dir)
      const pool = new AcpDaemonPool()
      try {
        // 1. Start an active session on v1 binary.
        const oldSession = await createAcpGuiSession({
          tabId: 'ext:agy:old',
          binaryPath: binPath,
          args: ['acp'],
          cwd: dir,
          appVersion: '0.1.0',
          pool,
          callbacks: { onEvent: () => {}, onExit: () => {} }
        })
        const v1Pid = readRpcLog(logPath).find((r) => r.method === 'session/new')!.pid
        const v1Daemon = pool.acquire(binPath, ['acp'], '0.1.0')
        expect(v1Daemon.isAlive).toBe(true)

        // 2. Atomically replace the CLI binary on disk (simulating an in-place CLI upgrade).
        const stagedBin = `${binPath}.new`
        writeFileSync(stagedBin, `${readFileSync(binPath, 'utf8')}\n# upgraded v2\n`, 'utf8')
        chmodSync(stagedBin, 0o755)
        renameSync(stagedBin, binPath)

        // 3. New session immediately spawns a fresh daemon on the upgraded binary, while the old session keeps working undisturbed.
        const newSession = await createAcpGuiSession({
          tabId: 'ext:agy:new',
          binaryPath: binPath,
          args: ['acp'],
          cwd: dir,
          appVersion: '0.1.0',
          pool,
          callbacks: { onEvent: () => {}, onExit: () => {} }
        })
        const newPids = readRpcLog(logPath).filter((r) => r.method === 'session/new').map((r) => r.pid)
        expect(new Set(newPids).size).toBe(2)
        expect(newPids[1]).not.toBe(v1Pid)

        // Old session still finishes prompts cleanly on the draining v1 daemon.
        await oldSession.prompt({ text: 'still alive on v1' })
        expect(v1Daemon.isAlive).toBe(true)

        // Closing the last session on the draining v1 daemon closes v1 immediately without waiting for IDLE_TTL_MS.
        await oldSession.close()
        for (let i = 0; i < 40 && v1Daemon.isAlive; i++) {
          await new Promise((r) => setTimeout(r, 25))
        }
        expect(v1Daemon.isAlive).toBe(false)

        // Idle daemon is closed immediately by drainStale() when binary changes again.
        await newSession.close()
        const v2Daemon = pool.acquire(binPath, ['acp'], '0.1.0')
        expect(v2Daemon.isAlive).toBe(true)
        const stagedV3 = `${binPath}.v3`
        writeFileSync(stagedV3, `${readFileSync(binPath, 'utf8')}\n# upgraded v3\n`, 'utf8')
        chmodSync(stagedV3, 0o755)
        renameSync(stagedV3, binPath)
        pool.drainStale()
        for (let i = 0; i < 40 && v2Daemon.isAlive; i++) {
          await new Promise((r) => setTimeout(r, 25))
        }
        expect(v2Daemon.isAlive).toBe(false)
      } finally {
        await pool.closeAll()
      }
    })
  }, 15_000)

  test('first-response watchdog auto-retries once on silent hang, disarms on early activity, and fails cleanly if cancel is ignored', async () => {
    await withTempDir(async (dir) => {
      const { binPath, logPath } = createFakeAcpExecutable(dir)
      const pool = new AcpDaemonPool()
      const events: ExternalAgentEvent[] = []
      try {
        const session = await createAcpGuiSession({
          tabId: 'ext:agy:watchdog',
          binaryPath: binPath,
          args: ['acp'],
          cwd: dir,
          appVersion: '0.1.0',
          firstResponseTimeoutMs: 60,
          stallCancelGraceMs: 60,
          pool,
          callbacks: { onEvent: (e) => events.push(e), onExit: () => {} }
        })

        // 1. Silent hang on attempt 0 -> watchdog sends session/cancel -> auto-retries once -> succeeds.
        const recovered = await session.prompt({ text: 'SILENT_ONCE' })
        expect(recovered.stopReason).toBe('end_turn')
        const rpcsAfterRetry = readRpcLog(logPath)
        expect(rpcsAfterRetry.filter((r) => r.method === 'session/prompt')).toHaveLength(2)
        expect(rpcsAfterRetry.filter((r) => r.method === 'session/cancel')).toHaveLength(1)
        expect(session.getCachedHistory().turns).toHaveLength(1)
        expect(session.getCachedHistory().turns[0]!.blocks.some((b) => b.kind === 'text' && b.text === 'Recovered after retry')).toBe(true)

        // 2. Early activity (DELAY_TURN emits thought immediately and finishes at 90ms > 60ms timeout) -> watchdog disarms, no cancel!
        const delayed = await session.prompt({ text: 'DELAY_TURN' })
        expect(delayed.stopReason).toBe('end_turn')
        expect(readRpcLog(logPath).filter((r) => r.method === 'session/cancel')).toHaveLength(1)

        // 3. Process ignores session/cancel -> grace timeout rejects cleanly without hanging forever.
        await expect(session.prompt({ text: 'STALL_IGNORE_CANCEL' })).rejects.toThrow(/ignored cancel/i)
        await session.close()
      } finally {
        await pool.closeAll()
      }
    })
  }, 15_000)
})

describe('ExternalAgentHost lifecycle, window ownership, and mode switching', () => {
  test('enforces window ownership, blocks mode switch while running, and switches cleanly when idle', async () => {
    await withTempPigDir(async (dir) => {
      const { binPath, logPath } = createFakeAcpExecutable(dir)
      const spawnedRequests: Array<Extract<PtyHostRequest, { type: 'spawn' }>> = []
      const closedTerminals: string[] = []
      const bridge = new ExternalTerminalBridge(() => {
        const messageListeners: Array<(msg: PtyHostMessage) => void> = []
        const exitListeners: Array<(code: number) => void> = []
        const emit = (msg: PtyHostMessage) => { for (const l of messageListeners) l(msg) }
        const worker: PtyHostProcess = {
          on: ((event: string, listener: (...args: unknown[]) => void) => {
            if (event === 'message') messageListeners.push(listener as (msg: PtyHostMessage) => void)
            if (event === 'exit') exitListeners.push(listener as (code: number) => void)
            return worker
          }) as PtyHostProcess['on'],
          postMessage: (req) => {
            if (req.type === 'spawn') {
              spawnedRequests.push(req)
              queueMicrotask(() => {
                emit({ type: 'spawned', id: req.id, pid: 1234, cwd: req.cwd ?? dir })
                emit({ type: 'output', id: req.id, data: 'TUI started\r\n' })
              })
            } else if (req.type === 'close') {
              expect(req.notifyClosed).toBe(true)
              expect(req.signal).toBe('SIGTERM')
              closedTerminals.push(req.id)
              queueMicrotask(() => emit({ type: 'closed', id: req.id }))
            } else if (req.type === 'shutdown') {
              queueMicrotask(() => emit({ type: 'shutdown-complete' }))
            }
          },
          kill: () => { for (const l of exitListeners) l(0); return true }
        }
        return worker
      })

      const eventsA: ExternalAgentEvent[] = []
      const winA: ExternalAgentWindow = {
        isDestroyed: () => false,
        webContents: { send: (_ch, ev) => eventsA.push(ev) }
      }
      const winB: ExternalAgentWindow = {
        isDestroyed: () => false,
        webContents: { send: () => {} }
      }

      const completionNotices: Array<{ sessionId: string; title: string; reply: string; aborted: boolean }> = []
      const trackedApprovals: Array<{ sessionId: string; id: string; title: string; sessionTitle?: string; options: string[]; reply: (opt: string) => void }> = []
      const retiredApprovals: Array<{ sessionId: string; id: string }> = []
      const clearedApprovals: string[] = []
      const host = new ExternalAgentHost(bridge, '0.0.4-test', {
        async notifyCompletion(sessionId, _win, signal, content) {
          completionNotices.push({ sessionId, ...content, aborted: signal.aborted })
        },
        trackApproval(sessionId, _win, notice) {
          trackedApprovals.push({
            sessionId,
            id: notice.id,
            title: notice.title,
            sessionTitle: notice.sessionTitle,
            options: notice.options,
            reply: notice.reply
          })
        },
        retireApproval(sessionId, id) {
          retiredApprovals.push({ sessionId, id })
        },
        clearApprovals(sessionId) {
          clearedApprovals.push(sessionId)
        }
      })
      try {
        const status = await host.updateProviderSettings('agy', { binaryPath: binPath, defaultMode: 'gui' })
        expect(status.installed).toBe(true)
        expect(status.version).toBe('9.9.9')

        // Account quota fetches official `agy usage --json`, caches within TTL, and refetches on refresh=true.
        const quota1 = await host.getAccountQuota('agy')
        expect(quota1.groups).toHaveLength(1)
        expect(quota1.groups[0].buckets[0].remainingFraction).toBe(0.87)
        const quotaCached = await host.getAccountQuota('agy')
        expect(quotaCached.fetchedAt).toBe(quota1.fetchedAt)
        await host.getAccountQuota('agy', true)
        expect(readRpcLog(logPath).filter((r) => r.method === 'cli/usage')).toHaveLength(2)

        const opened = await host.createSession(winA, { provider: 'agy', cwd: dir, mode: 'gui' })
        expect(opened.tabId).toBe(externalAgentTabId('agy', 'sess-new-1'))
        expect(opened.mode).toBe('gui')

        // Another window must not hijack or mutate winA's tab
        await expect(host.switchMode(winB, { tabId: opened.tabId, mode: 'terminal' })).rejects.toThrow('belongs to another window')

        // Start a held turn: switching modes while running must fail cleanly
        await host.sendPrompt(winA, opened.tabId, { text: 'HOLD_TURN' })
        await new Promise((r) => setTimeout(r, 80))
        await expect(host.switchMode(winA, { tabId: opened.tabId, mode: 'terminal' })).rejects.toThrow(/finish or stop/i)

        await host.cancelTurn(winA, opened.tabId)
        await new Promise((r) => setTimeout(r, 120))

        // Idle switch GUI -> Terminal spawns official `agy --resume <id>` with `history: null`
        const switchedToTerm = await host.switchMode(winA, { tabId: opened.tabId, mode: 'terminal', cols: 100, rows: 30 })
        expect(switchedToTerm.mode).toBe('terminal')
        expect(spawnedRequests).toHaveLength(1)
        expect(spawnedRequests[0].file).toBe(binPath)
        expect(spawnedRequests[0].args).toEqual(['--resume', 'sess-new-1'])
        expect(spawnedRequests[0].history).toBeNull()
        await new Promise((r) => setTimeout(r, 10))
        expect(eventsA.some((e) => e.kind === 'terminal-output' && e.data.includes('TUI started'))).toBe(true)

        // Switch Terminal -> GUI tears down PTY and reloads ACP session
        const switchedToGui = await host.switchMode(winA, { tabId: opened.tabId, mode: 'gui' })
        expect(switchedToGui.mode).toBe('gui')
        expect(closedTerminals).toContain(opened.tabId)
        const modeChoices = switchedToGui.configOptions.find((o) => o.id === 'mode')?.options.map((c) => c.value)
        expect(modeChoices).toContain('skip-permissions')
        expect(modeChoices).not.toContain('plan')

        // Opting into `skip-permissions` re-attaches in parallel on an isolated `--dangerously-skip-permissions` daemon.
        // A prompt sent while the switch is in flight is queued and dispatched on the new daemon once ready.
        const skipSwitch = host.setConfigOption(winA, opened.tabId, 'mode', 'skip-permissions')
        await host.sendPrompt(winA, opened.tabId, { text: 'QUEUED_DURING_SKIP' })
        const skipOpts = await skipSwitch
        expect(skipOpts.find((o) => o.id === 'mode')?.currentValue).toBe('skip-permissions')
        // Wait for the queued prompt to settle on the skip-permissions daemon before switching to terminal.
        await new Promise((r) => setTimeout(r, 120))
        expect(eventsA.some((e) => e.kind === 'text-chunk' && e.text === 'Echo:QUEUED_DURING_SKIP')).toBe(true)

        const switchedSkipTerm = await host.switchMode(winA, { tabId: opened.tabId, mode: 'terminal', cols: 100, rows: 30 })
        expect(switchedSkipTerm.skipPermissions).toBe(true)
        expect(spawnedRequests[1].args).toEqual(['--resume', 'sess-new-1', '--dangerously-skip-permissions'])

        // Switching back to GUI + leaving `skip-permissions` returns to the normal daemon with the chosen mode.
        // A prompt queued during the switch and cancelled before completion must never resurrect.
        await host.switchMode(winA, { tabId: opened.tabId, mode: 'gui' })
        const promptsBeforeLeave = readRpcLog(logPath).filter((r) => r.method === 'session/prompt').length
        const leaveSwitch = host.setConfigOption(winA, opened.tabId, 'mode', 'accept-edits')
        await host.sendPrompt(winA, opened.tabId, { text: 'CANCEL_WHILE_SWITCHING' })
        await host.cancelTurn(winA, opened.tabId)
        const backToAcceptEdits = await leaveSwitch
        expect(backToAcceptEdits.find((o) => o.id === 'mode')?.currentValue).toBe('accept-edits')
        await new Promise((r) => setTimeout(r, 80))

        const hostRpcs = readRpcLog(logPath)
        const skipPrompts = hostRpcs.filter((r) => r.method === 'session/prompt' && r.args.includes('--dangerously-skip-permissions'))
        expect(skipPrompts).toHaveLength(1)
        expect(hostRpcs.filter((r) => r.method === 'session/prompt')).toHaveLength(promptsBeforeLeave)
        const acpRpcs = hostRpcs.filter((r) => r.args[0] === 'acp')
        const normalPids = new Set(acpRpcs.filter((r) => !r.args.includes('--dangerously-skip-permissions')).map((r) => r.pid))
        const skipPids = new Set(acpRpcs.filter((r) => r.args.includes('--dangerously-skip-permissions')).map((r) => r.pid))
        expect(normalPids.size).toBeGreaterThanOrEqual(1)
        expect(skipPids.size).toBeGreaterThanOrEqual(1)
        for (const pid of normalPids) expect(skipPids.has(pid)).toBe(false)

        // Out-of-workspace artifacts emitted via ACP enter the session allowlist for bounded read/write
        // with conflict checks, while unauthorized paths, cross-window reads, and symlinks are refused.
        const outsideDir = mkdtempSync(join(tmpdir(), 'pig-ext-outside-'))
        try {
          const planPath = join(outsideDir, 'implementation_plan.md')
          const secretPath = join(outsideDir, 'unmentioned.md')
          const linkPath = join(outsideDir, 'link_plan.md')
          writeFileSync(planPath, '# Initial Plan\n', 'utf8')
          writeFileSync(secretPath, 'not allowlisted', 'utf8')
          symlinkSync(planPath, linkPath)

          await host.sendPrompt(winA, opened.tabId, { text: `WRITE_ARTIFACT:${planPath}` })
          await new Promise((r) => setTimeout(r, 100))
          expect(eventsA.some((e) => e.kind === 'artifacts' && e.artifacts.some((a) => a.path === planPath))).toBe(true)

          const initialRead = await host.readArtifact(winA, opened.tabId, planPath)
          expect(initialRead.kind).toBe('text')
          if (initialRead.kind === 'text') {
            expect(initialRead.contents).toBe('# Initial Plan\n')
            const saved = await host.writeArtifact(winA, opened.tabId, planPath, '# Updated Plan\n', {
              expected: { mtimeMs: initialRead.mtimeMs, size: initialRead.size }
            })
            expect(saved.kind).toBe('written')
            expect(readFileSync(planPath, 'utf8')).toBe('# Updated Plan\n')

            // Stale stamp reports conflict instead of clobbering; overwrite=true forces write.
            const conflict = await host.writeArtifact(winA, opened.tabId, planPath, '# Clobber\n', {
              expected: { mtimeMs: initialRead.mtimeMs - 10_000, size: 1 }
            })
            expect(conflict.kind).toBe('conflict')
            expect(readFileSync(planPath, 'utf8')).toBe('# Updated Plan\n')

            const forced = await host.writeArtifact(winA, opened.tabId, planPath, '# Forced Plan\n', {
              expected: { mtimeMs: initialRead.mtimeMs - 10_000, size: 1 },
              overwrite: true
            })
            expect(forced.kind).toBe('written')
            expect(readFileSync(planPath, 'utf8')).toBe('# Forced Plan\n')
          }

          // Single-file disk watcher emits `artifact-changed` on external modifications and cleans up on unwatch.
          await host.watchArtifact(winA, opened.tabId, planPath)
          const changeEventsBefore = eventsA.filter((e) => e.kind === 'artifact-changed' && e.path === planPath).length
          writeFileSync(planPath, '# Externally Edited\n', 'utf8')
          await new Promise((r) => setTimeout(r, 250))
          expect(eventsA.filter((e) => e.kind === 'artifact-changed' && e.path === planPath).length).toBeGreaterThan(
            changeEventsBefore
          )
          host.unwatchArtifact(winA, opened.tabId, planPath)

          await expect(host.readArtifact(winA, opened.tabId, secretPath)).rejects.toThrow(/not authorized/i)
          await expect(host.readArtifact(winB, opened.tabId, planPath)).rejects.toThrow(/another window/i)

          // Even if an ACP event mentions a symlink, read/write/open refuse to follow it.
          await host.sendPrompt(winA, opened.tabId, { text: `WRITE_ARTIFACT:${linkPath}` })
          await new Promise((r) => setTimeout(r, 100))
          expect((await host.readArtifact(winA, opened.tabId, linkPath)).kind).toBe('link')
          await expect(host.writeArtifact(winA, opened.tabId, linkPath, 'nope')).rejects.toThrow()
          await expect(host.resolveOpenableArtifactPath(winA, opened.tabId, linkPath)).rejects.toThrow()
        } finally {
          rmSync(outsideDir, { recursive: true, force: true })
        }

        // Closing the window cleans up the managed session
        await host.closeWindow(winA)
        await expect(host.cancelTurn(winA, opened.tabId)).rejects.toThrow('Unknown external agent session')

        // Prompts submitted while `openSession` is still connecting queue and dispatch immediately on attach,
        // while cancelling a queued prompt keeps the session in `connecting` and skips ACP dispatch.
        const earlyTab = externalAgentTabId('agy', 'sess-alpha-1')
        const promptsBeforeEarly = readRpcLog(logPath).filter((r) => r.method === 'session/prompt').length
        const openQueued = host.openSession(winA, {
          tabId: earlyTab,
          provider: 'agy',
          externalSessionId: 'sess-alpha-1',
          cwd: dir,
          mode: 'gui'
        })
        await host.sendPrompt(winA, earlyTab, { text: 'QUEUED_DURING_CONNECT' })
        const earlyOpened = await openQueued
        expect(earlyOpened.running).toBe(true)
        await new Promise((r) => setTimeout(r, 120))
        expect(readRpcLog(logPath).filter((r) => r.method === 'session/prompt')).toHaveLength(promptsBeforeEarly + 1)
        await host.closeSession(winA, earlyTab)

        const cancelTab = externalAgentTabId('agy', 'sess-big-35')
        const eventsBeforeCancel = eventsA.length
        const openCancelled = host.openSession(winA, {
          tabId: cancelTab,
          provider: 'agy',
          externalSessionId: 'sess-big-35',
          cwd: dir,
          mode: 'gui'
        })
        await host.sendPrompt(winA, cancelTab, { text: 'CANCEL_DURING_CONNECT' })
        await host.cancelTurn(winA, cancelTab)
        expect(
          eventsA.slice(eventsBeforeCancel).some((e) => e.tabId === cancelTab && e.kind === 'state' && e.state === 'connecting')
        ).toBe(true)
        const cancelOpened = await openCancelled
        expect(cancelOpened.running).toBeUndefined()
        await new Promise((r) => setTimeout(r, 80))
        expect(readRpcLog(logPath).filter((r) => r.method === 'session/prompt')).toHaveLength(promptsBeforeEarly + 1)
        await host.closeSession(winA, cancelTab)

        // Session-scoped model & thought_level persist per session (surviving model switch, skipPermissions
        // daemon swap, terminal <-> GUI switch with --model/--effort, and reopen), while brand-new sessions
        // keep agy's own defaults untouched.
        const prefTab = externalAgentTabId('agy', 'sess-alpha-1')
        await host.openSession(winA, {
          tabId: prefTab,
          provider: 'agy',
          externalSessionId: 'sess-alpha-1',
          cwd: dir,
          mode: 'gui'
        })
        const afterThought = await host.setConfigOption(winA, prefTab, 'thought_level', 'xhigh')
        expect(afterThought.find((o) => o.id === 'thought_level')?.currentValue).toBe('xhigh')

        // Switching models preserves the session's selected thought_level even though ACP resets it.
        const afterModel = await host.setConfigOption(winA, prefTab, 'model', 'model-b')
        expect(afterModel.find((o) => o.id === 'model')?.currentValue).toBe('model-b')
        expect(afterModel.find((o) => o.id === 'thought_level')?.currentValue).toBe('xhigh')

        // Switching to skip-permissions daemon reapplies both model and thought_level.
        const afterSkip = await host.setConfigOption(winA, prefTab, 'mode', EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE)
        expect(afterSkip.find((o) => o.id === 'model')?.currentValue).toBe('model-b')
        expect(afterSkip.find((o) => o.id === 'thought_level')?.currentValue).toBe('xhigh')

        // Switching to terminal passes official --model and --effort flags, and returning to GUI restores them.
        const spawnsBeforePrefTerm = spawnedRequests.length
        await host.switchMode(winA, { tabId: prefTab, mode: 'terminal' })
        const termArgs = spawnedRequests[spawnsBeforePrefTerm]?.args ?? []
        expect(termArgs).toContain('--model')
        expect(termArgs[termArgs.indexOf('--model') + 1]).toBe('model-b')
        expect(termArgs).toContain('--effort')
        expect(termArgs[termArgs.indexOf('--effort') + 1]).toBe('xhigh')

        const backToGui = await host.switchMode(winA, { tabId: prefTab, mode: 'gui' })
        expect(backToGui.configOptions.find((o) => o.id === 'model')?.currentValue).toBe('model-b')
        expect(backToGui.configOptions.find((o) => o.id === 'thought_level')?.currentValue).toBe('xhigh')

        // Wait briefly for background snapshot write, close session, and reopen: saved model & effort load back.
        await new Promise((r) => setTimeout(r, 80))
        await host.closeSession(winA, prefTab)
        const reopenedPref = await host.openSession(winA, {
          tabId: prefTab,
          provider: 'agy',
          externalSessionId: 'sess-alpha-1',
          cwd: dir,
          mode: 'gui'
        })
        expect(reopenedPref.configOptions.find((o) => o.id === 'model')?.currentValue).toBe('model-b')
        expect(reopenedPref.configOptions.find((o) => o.id === 'thought_level')?.currentValue).toBe('xhigh')

        // Creating a fresh session still starts with provider defaults (never inherits another session's overrides).
        const fresh = await host.createSession(winA, { provider: 'agy', cwd: dir, mode: 'gui' })
        expect(fresh.configOptions.find((o) => o.id === 'model')?.currentValue).toBe('model-a')
        expect(fresh.configOptions.find((o) => o.id === 'thought_level')?.currentValue).toBe('high')

        // Follow-up queueing (FIFO drain + dismiss/edit), interrupting steer (cancel + immediate dispatch),
        // and explicit user Stop (pauses auto-drain without discarding queued rows).
        const qTab = fresh.tabId
        const promptsBeforeQueue = readRpcLog(logPath).filter((r) => r.method === 'session/prompt').length
        const delayRes = await host.sendPrompt(winA, qTab, { text: 'DELAY_TURN' })
        expect(delayRes.status).toBe('dispatched')
        const f1 = await host.sendPrompt(winA, qTab, { text: 'FOLLOW_1' }, 'followUp')
        const fDrop = await host.sendPrompt(winA, qTab, { text: 'DROP_ME' }, 'followUp')
        const fEdit = await host.sendPrompt(winA, qTab, { text: 'EDIT_ME' }, 'followUp')
        expect(f1.status).toBe('queued')
        expect(fDrop.status).toBe('queued')
        expect(fEdit.status).toBe('queued')
        expect(await host.queueAction(winA, qTab, fDrop.queueId!, 'dismiss')).toBeNull()
        expect(await host.queueAction(winA, qTab, fEdit.queueId!, 'edit')).toEqual({ text: 'EDIT_ME' })

        // Wait for DELAY_TURN -> FOLLOW_1 automatic drain.
        const completionsBeforeQueue = completionNotices.length
        await new Promise((r) => setTimeout(r, 220))
        expect(readRpcLog(logPath).filter((r) => r.method === 'session/prompt')).toHaveLength(promptsBeforeQueue + 2)
        expect(eventsA.some((e) => e.tabId === qTab && e.kind === 'queue-dispatched' && e.queueId === f1.queueId)).toBe(true)
        // Queued follow-ups notify once after the whole queue settles, not mid-queue.
        expect(completionNotices.length).toBe(completionsBeforeQueue + 1)
        expect(completionNotices.at(-1)?.sessionId).toBe(qTab)
        expect(completionNotices.at(-1)?.reply).toBe('Echo:FOLLOW_1')

        // Interrupting steer cancels active HOLD_TURN, dispatches steer first, then drains queued followUp.
        const promptsBeforeSteer = readRpcLog(logPath).filter((r) => r.method === 'session/prompt').length
        await host.sendPrompt(winA, qTab, { text: 'HOLD_TURN' })
        await new Promise((r) => setTimeout(r, 40))
        const afterSteer = await host.sendPrompt(winA, qTab, { text: 'AFTER_STEER' }, 'followUp')
        const urgentSteer = await host.sendPrompt(winA, qTab, { text: 'URGENT_STEER' }, 'steer')
        expect(afterSteer.status).toBe('queued')
        expect(urgentSteer.status).toBe('queued')
        await new Promise((r) => setTimeout(r, 180))
        const dispatchedOrder = eventsA
          .filter((e): e is Extract<ExternalAgentEvent, { kind: 'queue-dispatched' }> =>
            e.tabId === qTab && e.kind === 'queue-dispatched' && (e.queueId === urgentSteer.queueId || e.queueId === afterSteer.queueId)
          )
          .map((e) => e.payload.text)
        expect(dispatchedOrder).toEqual(['URGENT_STEER', 'AFTER_STEER'])
        expect(readRpcLog(logPath).filter((r) => r.method === 'session/prompt')).toHaveLength(promptsBeforeSteer + 3)

        // Explicit user Stop cancels active turn and pauses auto-drain, leaving queued rows actionable.
        const promptsBeforeStop = readRpcLog(logPath).filter((r) => r.method === 'session/prompt').length
        const completionsBeforeStop = completionNotices.length
        await host.sendPrompt(winA, qTab, { text: 'HOLD_TURN' })
        await new Promise((r) => setTimeout(r, 40))
        const kept = await host.sendPrompt(winA, qTab, { text: 'STAY_QUEUED' }, 'followUp')
        await host.cancelTurn(winA, qTab)
        await new Promise((r) => setTimeout(r, 100))
        expect(readRpcLog(logPath).filter((r) => r.method === 'session/prompt')).toHaveLength(promptsBeforeStop + 1)
        expect(completionNotices.length).toBe(completionsBeforeStop)
        // Clicking steer on the retained row while idle dispatches it immediately.
        await host.queueAction(winA, qTab, kept.queueId!, 'steer')
        await new Promise((r) => setTimeout(r, 100))
        expect(readRpcLog(logPath).filter((r) => r.method === 'session/prompt')).toHaveLength(promptsBeforeStop + 2)
        expect(completionNotices.length).toBe(completionsBeforeStop + 1)

        // Approval request notifies with refuse-only option and retires once answered via notification action.
        const approvalsBefore = trackedApprovals.length
        const retiredBefore = retiredApprovals.length
        await host.sendPrompt(winA, qTab, { text: 'ASK_PERMISSION' })
        await new Promise((r) => setTimeout(r, 80))
        expect(trackedApprovals.length).toBe(approvalsBefore + 1)
        const approval = trackedApprovals.at(-1)!
        expect(approval.sessionId).toBe(qTab)
        expect(approval.options).toEqual(['Reject'])
        approval.reply('Reject')
        await new Promise((r) => setTimeout(r, 120))
        expect(retiredApprovals.length).toBe(retiredBefore + 1)
        expect(retiredApprovals.at(-1)?.id).toBe(approval.id)

        // Per-turn Fork on an earlier turn sends ACP `_meta.jetbrains.air.fork.messageId` and trims history;
        // tail Fork on the final turn omits `_meta` and preserves the full conversation.
        const forkedEarly = await host.forkSession(winA, qTab, 0)
        expect(forkedEarly.tabId).toMatch(/^ext:agy:sess-fork-/)
        expect(forkedEarly.tabId).not.toBe(qTab)
        expect(forkedEarly.turnPage?.totalTurns).toBe(1)
        expect(forkedEarly.turnPage?.turns).toHaveLength(1)
        const forkRpcsAfterEarly = readRpcLog(logPath).filter((r) => r.method === 'session/fork')
        expect(forkRpcsAfterEarly).toHaveLength(1)
        expect(forkRpcsAfterEarly[0].forkMessageId).toMatch(/^msg-step-/)

        // Forking the final turn omits `_meta` (universal tail fork) and works on the forked session itself.
        const forkedTail = await host.forkSession(winA, forkedEarly.tabId, 0)
        expect(forkedTail.tabId).toMatch(/^ext:agy:sess-fork-/)
        expect(forkedTail.turnPage?.totalTurns).toBe(1)
        const forkRpcsAfterTail = readRpcLog(logPath).filter((r) => r.method === 'session/fork')
        expect(forkRpcsAfterTail).toHaveLength(2)
        expect(forkRpcsAfterTail[1].forkMessageId).toBeUndefined()

        // External-agent bookmarks read/locate settled GUI turns and reject terminal mode.
        const bmTurn = await host.readBookmarkTurn(winA, qTab, 0, 'Fresh Agy')
        expect(bmTurn.externalAgent.id).toBe(qTab)
        expect(bmTurn.externalAgent.title).toBe('Fresh Agy')
        expect(bmTurn.preview.length).toBeGreaterThan(0)
        expect(await host.locateBookmarkTurn(winA, qTab, 0)).toEqual({ turnIndex: 0 })
        await expect(host.locateBookmarkTurn(winA, qTab, 999)).rejects.toThrow(/no longer exists/)
        const clearedBeforeTerm = clearedApprovals.length
        await host.switchMode(winA, { tabId: qTab, mode: 'terminal', cols: 80, rows: 24 })
        await expect(host.forkSession(winA, qTab, 0)).rejects.toThrow(/GUI mode/)
        expect(clearedApprovals.length).toBeGreaterThan(clearedBeforeTerm)
        expect(clearedApprovals.at(-1)).toBe(qTab)
        await expect(host.readBookmarkTurn(winA, qTab, 0, 'Fresh Agy')).rejects.toThrow(/terminal mode/)
        await expect(host.locateBookmarkTurn(winA, qTab, 0)).rejects.toThrow(/terminal mode/)
      } finally {
        await host.shutdown()
      }
    })
  }, 15_000)
})

describe('renderer reducer and persisted external-agent tool tabs', () => {
  test('reduceExternalAgentEvent and reconcileReplayedTurns handle streaming, approvals, timestamps, and diffs', async () => {
    const hadWindow = 'window' in globalThis
    const prevWindow = (globalThis as Record<string, unknown>).window
    if (!hadWindow) (globalThis as Record<string, unknown>).window = { api: {} }
    try {
      const { reduceExternalAgentEvent, reconcileReplayedTurns } = await import('../src/renderer/src/stores/external-agents')
      const initial: ExternalAgentSessionState = {
        tabId: 'ext:agy:s1',
        provider: 'agy',
        externalSessionId: 's1',
        cwd: '/repo',
        mode: 'gui',
        state: 'running',
        error: null,
        authRequired: false,
        turns: [{ id: 't1', userText: 'Hi', optimistic: true, blocks: [], streaming: true }],
        turnStart: 0,
        totalTurns: 1,
        hasMoreTurns: false,
        turnSummary: [],
        loadingOlder: false,
        loadOlderError: null,
        configOptions: [],
        commands: [],
        artifacts: [],
        artifactRevision: 0,
        artifactFileRevisions: {},
        usage: null,
        pendingPermissions: [],
        steeringQueue: [],
        followUpQueue: [],
        terminalExit: null,
        unread: false,
        initialized: true
      }

      // Echo of optimistic prompt deduplicates instead of creating a second turn
      let next = reduceExternalAgentEvent(initial, { kind: 'user-chunk', tabId: 'ext:agy:s1', text: 'Hi' }, false)
      expect(next.turns).toHaveLength(1)
      expect(next.turns[0].optimistic).toBe(false)

      next = reduceExternalAgentEvent(next, { kind: 'thought-chunk', tabId: 'ext:agy:s1', text: 'Thinking ' }, false)
      next = reduceExternalAgentEvent(next, { kind: 'thought-chunk', tabId: 'ext:agy:s1', text: 'deeply' }, false)
      next = reduceExternalAgentEvent(next, { kind: 'text-chunk', tabId: 'ext:agy:s1', text: 'Answer' }, false)
      expect(next.turns[0].blocks).toMatchObject([
        { kind: 'thought', text: 'Thinking deeply' },
        { kind: 'text', text: 'Answer' }
      ])
      const thoughtBlock = next.turns[0].blocks[0]
      expect(thoughtBlock.kind === 'thought' && typeof thoughtBlock.startedAt === 'number' && typeof thoughtBlock.endedAt === 'number').toBe(true)

      next = reduceExternalAgentEvent(next, {
        kind: 'permission-request',
        tabId: 'ext:agy:s1',
        request: {
          tabId: 'ext:agy:s1',
          requestId: 'req-1',
          toolCallId: 'tc-1',
          title: 'Run bash',
          kind: 'execute',
          options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }]
        }
      }, false)
      expect(next.pendingPermissions).toHaveLength(1)

      next = reduceExternalAgentEvent(next, { kind: 'permission-cleared', tabId: 'ext:agy:s1', requestId: 'req-1' }, false)
      expect(next.pendingPermissions).toHaveLength(0)

      next = reduceExternalAgentEvent(next, { kind: 'state', tabId: 'ext:agy:s1', state: 'ready', mode: 'gui' }, false)
      next = reduceExternalAgentEvent(next, {
        kind: 'turn-complete',
        tabId: 'ext:agy:s1',
        stopReason: 'end_turn',
        usage: { input: 500, cacheRead: 200, cacheWrite: 0, output: 80, total: 780 }
      }, false)
      expect(next.state).toBe('ready')
      expect(next.unread).toBe(true)
      expect(next.turns[0].streaming).toBe(false)
      expect(next.turns[0].usage).toEqual({ input: 500, cacheRead: 200, cacheWrite: 0, output: 80, total: 780 })

      next = reduceExternalAgentEvent(next, {
        kind: 'queue-update',
        tabId: 'ext:agy:s1',
        steering: [{ id: 's-1', text: 'Steer now' }],
        followUp: [{ id: 'f-1', text: 'Then do this' }]
      }, false)
      expect(next.steeringQueue).toEqual([{ id: 's-1', text: 'Steer now' }])
      expect(next.followUpQueue).toEqual([{ id: 'f-1', text: 'Then do this' }])
      next = reduceExternalAgentEvent(next, {
        kind: 'queue-dispatched',
        tabId: 'ext:agy:s1',
        queueId: 's-1',
        payload: { text: 'Steer now' }
      }, false)
      expect(next.turns).toHaveLength(2)
      expect(next.turns[1].userText).toBe('Steer now')
      expect(next.turns[1].streaming).toBe(true)

      // Reconciliation preserves live timestamps and per-turn usage when content matches, appends new turns, and detects plan/location changes.
      const settledA = makeTurn('t-local-1', 'Hello', 'World', {
        startedAt: 1000,
        endedAt: 2000,
        usage: { input: 300, cacheRead: 100, cacheWrite: 0, output: 50, total: 450 },
        blocks: [
          { kind: 'thought', text: 'Think', startedAt: 1000, endedAt: 1500 },
          { kind: 'text', text: 'World' }
        ]
      })
      const replayedSame = makeTurn('turn-1', 'Hello', 'World', {
        blocks: [{ kind: 'thought', text: 'Think' }, { kind: 'text', text: 'World' }]
      })
      const replayedNew = makeTurn('turn-2', 'From terminal', 'Reply from terminal')
      const sameList = [settledA]
      expect(reconcileReplayedTurns(sameList, [replayedSame])).toBe(sameList)
      expect(reconcileReplayedTurns(sameList, [replayedSame])[0].usage).toEqual(settledA.usage)
      // Reconciling a replayed turn that adds missing messageIds upgrades the cached turn without losing timestamps/usage.
      const replayedWithMessageId = makeTurn('turn-1', 'Hello', 'World', {
        blocks: [
          { kind: 'thought', text: 'Think', messageId: 'msg-t1' },
          { kind: 'text', text: 'World', messageId: 'msg-a1' }
        ]
      })
      const upgraded = reconcileReplayedTurns(sameList, [replayedWithMessageId])
      expect(upgraded[0].startedAt).toBe(1000)
      expect(upgraded[0].usage).toEqual(settledA.usage)
      expect(extractExternalTurnForkMessageId(upgraded[0])).toBe('msg-a1')
      const appended = reconcileReplayedTurns(sameList, [replayedSame, replayedNew])
      expect(appended).toHaveLength(2)
      expect(appended[0]).toBe(settledA)
      expect(appended[1]).toBe(replayedNew)

      const withUpdatedPlan = makeTurn('turn-1', 'Hello', 'World', {
        blocks: replayedSame.blocks,
        plan: [{ content: 'Step 1', status: 'completed' }]
      })
      expect(reconcileReplayedTurns(sameList, [withUpdatedPlan])[0]).toBe(withUpdatedPlan)

      // Trailing partial snapshot (`turn-253`, `turn-254`) keeps references when reconciled into a larger page.
      const tail253 = makeTurn('turn-253', 'Q253', 'A253')
      const tail254 = makeTurn('turn-254', 'Q254', 'A254')
      const fullWindow = [makeTurn('turn-252', 'Q252', 'A252'), makeTurn('turn-253', 'Q253', 'A253'), makeTurn('turn-254', 'Q254', 'A254')]
      const reconciledTail = reconcileReplayedTurns([tail253, tail254], fullWindow)
      expect(reconciledTail).toHaveLength(3)
      expect(reconciledTail[1]).toBe(tail253)
      expect(reconciledTail[2]).toBe(tail254)

      // Reconciliation preserves renderer-only inline chip display metadata when replay updates blocks for the same prompt.
      const withDisplay = makeTurn('turn-1', '@src/a.ts check', 'Old reply', {
        userDisplay: {
          body: '@src/a.ts check',
          attachments: [],
          segments: [
            { type: 'file', path: 'src/a.ts', text: '@src/a.ts' },
            { type: 'text', text: ' check' }
          ]
        }
      })
      const replayedUpdated = makeTurn('turn-1', '@src/a.ts check', 'Updated reply')
      const preserved = reconcileReplayedTurns([withDisplay], [replayedUpdated])
      expect(preserved[0].userDisplay).toEqual(withDisplay.userDisplay)
      expect(preserved[0].blocks).toEqual(replayedUpdated.blocks)

      // hydrateOpenResult keeps running state and trailing optimistic turn when a queued prompt ran on attach.
      const { useExternalAgentsStore } = await import('../src/renderer/src/stores/external-agents')
      const queuedTabId = 'ext:agy:queued-hydrate'
      useExternalAgentsStore.setState((state) => ({
        sessions: {
          ...state.sessions,
          [queuedTabId]: {
            ...initial,
            tabId: queuedTabId,
            externalSessionId: 'queued-hydrate',
            state: 'running',
            initialized: false,
            turns: [
              makeTurn('turn-1', 'Old Q', 'Old A'),
              { id: 'turn-2', userText: 'Early prompt', optimistic: true, blocks: [], streaming: true, startedAt: 5000 }
            ],
            totalTurns: 2
          }
        }
      }))
      useExternalAgentsStore.getState().hydrateOpenResult({
        tabId: queuedTabId,
        provider: 'agy',
        externalSessionId: 'queued-hydrate',
        cwd: '/repo',
        title: 'Queued',
        mode: 'gui',
        running: true,
        configOptions: [],
        commands: [],
        usage: null,
        turnPage: {
          turns: [makeTurn('turn-1', 'Old Q', 'Old A')],
          startIndex: 0,
          totalTurns: 1,
          hasMore: false,
          fromResume: true
        }
      })
      const hydrated = useExternalAgentsStore.getState().sessions[queuedTabId]
      expect(hydrated.state).toBe('running')
      expect(hydrated.initialized).toBe(true)
      expect(hydrated.turns).toHaveLength(2)
      expect(hydrated.turns[1].userText).toBe('Early prompt')
      expect(hydrated.turns[1].streaming).toBe(true)
      useExternalAgentsStore.getState().disposeSession(queuedTabId)
    } finally {
      if (!hadWindow) delete (globalThis as Record<string, unknown>).window
      else (globalThis as Record<string, unknown>).window = prevWindow
    }
  })

  test('local snapshot cache persists bounded turns without image blobs and tolerates missing/corrupt files', async () => {
    await withTempPigDir(async () => {
      expect(await readExternalAgentSnapshot('agy', 'missing-session')).toBeNull()
      await writeExternalAgentSnapshot(
        'agy',
        'sess-snap-1',
        makeSnapshot(
          [
            makeTurn('t1', 'With image', 'Cached answer', {
              userImages: [{ data: 'AAAA', mimeType: 'image/png' }],
              usage: { input: 400, cacheRead: 150, cacheWrite: 10, output: 90, total: 650 },
              streaming: true,
              startedAt: 1000,
              endedAt: 2000
            })
          ],
          { updatedAt: 12345, commands: [{ name: 'review', description: 'Review diff' }], usage: { used: 500, size: 10000 } }
        )
      )
      const loaded = await readExternalAgentSnapshot('agy', 'sess-snap-1')
      expect(loaded?.turns).toHaveLength(1)
      expect(loaded?.turns[0].userImages).toBeUndefined()
      expect(loaded?.turns[0].usage).toEqual({ input: 400, cacheRead: 150, cacheWrite: 10, output: 90, total: 650 })
      expect(loaded?.turns[0].streaming).toBe(false)
      expect(loaded?.turns[0].blocks).toEqual([{ kind: 'text', text: 'Cached answer' }])
      expect(loaded?.commands).toEqual([{ name: 'review', description: 'Review diff' }])
      expect(loaded?.usage).toEqual({ used: 500, size: 10000 })

      // Compacts huge tool outputs across 30 turns instead of evicting turns down to 1-2,
      // and never drops a giant >512KB single-turn session.
      const hugeToolTurns = Array.from({ length: 30 }, (_, idx) =>
        makeTurn(`turn-${idx + 1}`, `Turn ${idx + 1}`, `Reply ${idx + 1}`, {
          blocks: [
            {
              kind: 'tool',
              toolCall: {
                id: `tc-${idx}`, name: 'read', title: 'Read giant file', kind: 'read', status: 'completed',
                content: [{ type: 'text', text: 'X'.repeat(40_000) }]
              }
            },
            { kind: 'text', text: `Reply ${idx + 1}` }
          ]
        })
      )
      await writeExternalAgentSnapshot(
        'agy',
        'sess-huge-tools',
        makeSnapshot(hugeToolTurns, { remoteUpdatedAt: '2026-12-15T06:00:00.000Z', totalTurns: 254, truncated: true })
      )
      const compacted = await readExternalAgentSnapshot('agy', 'sess-huge-tools')
      expect(compacted?.turns).toHaveLength(30)
      expect(compacted?.totalTurns).toBe(254)
      expect(compacted?.truncated).toBe(true)
      expect(compacted?.remoteUpdatedAt).toBe('2026-12-15T06:00:00.000Z')

      await writeExternalAgentSnapshot(
        'agy',
        'sess-giant-single',
        makeSnapshot([
          makeTurn('turn-1', 'Giant single turn', 'Summary done', {
            blocks: [
              {
                kind: 'tool',
                toolCall: {
                  id: 'tc-huge', name: 'bash', title: 'Dump logs', kind: 'execute', status: 'completed',
                  content: [{ type: 'text', text: 'L'.repeat(700_000) }]
                }
              },
              { kind: 'text', text: 'Summary done' }
            ]
          })
        ])
      )
      expect((await readExternalAgentSnapshot('agy', 'sess-giant-single'))?.turns).toHaveLength(1)

      // Config-only snapshots persist session model/effort even before the first turn, and reject flag-like values.
      await writeExternalAgentSnapshot('agy', 'sess-config-only', {
        version: 1,
        updatedAt: Date.now(),
        turns: [],
        configOptions: [],
        commands: [],
        usage: null,
        savedConfig: { model: 'gemini-4-neon', thoughtLevel: 'xhigh' }
      })
      expect((await readExternalAgentSnapshot('agy', 'sess-config-only'))?.savedConfig).toEqual({
        model: 'gemini-4-neon',
        thoughtLevel: 'xhigh'
      })
      await writeExternalAgentSnapshot('agy', 'sess-bad-config', {
        version: 1,
        updatedAt: Date.now(),
        turns: [],
        configOptions: [],
        commands: [],
        usage: null,
        savedConfig: { model: '--inject', thoughtLevel: '--danger' }
      })
      expect(await readExternalAgentSnapshot('agy', 'sess-bad-config')).toBeNull()
    })
  })

  test('externalTurnToPigTurn projects thoughts, tools/diffs, lead text, and final answer into native Pig Turn', async () => {
    const { externalTurnToPigTurn } = await import('../src/renderer/src/components/external-agents/turn-adapter')
    const turn = externalTurnToPigTurn({
      id: 'ext-turn-1',
      userText: 'Fix app.ts',
      startedAt: 10_000,
      endedAt: 15_000,
      streaming: false,
      blocks: [
        { kind: 'thought', text: 'Inspecting file', startedAt: 10_000, endedAt: 11_500 },
        { kind: 'text', text: 'Let me update the handler.' },
        {
          kind: 'tool',
          toolCall: {
            id: 'tc-run', name: 'run_shell', title: 'Run tests', kind: 'execute', status: 'completed',
            inputText: JSON.stringify({ cmd: 'bun test' }),
            content: [{ type: 'text', text: '10 pass' }]
          }
        },
        {
          kind: 'tool',
          toolCall: {
            id: 'tc-edit', name: 'replace_file', title: 'Edit src/app.ts', kind: 'edit', status: 'completed',
            locations: [{ path: 'src/app.ts', line: 4 }],
            content: [{ type: 'diff', path: 'src/app.ts', oldText: 'old()', newText: 'new()' }]
          }
        },
        { kind: 'text', text: 'Fixed and verified.' }
      ]
    }, 4)

    expect(turn.user).toEqual({ role: 'user', content: 'Fix app.ts', timestamp: 10_000 })
    expect(turn.replyEntryId).toBe('turn-5')
    expect(turn.lastEntryId).toBe('turn-5')
    expect(turn.workedMs).toBe(5_000)
    expect(turn.answer).toEqual([{ type: 'text', text: 'Fixed and verified.' }])
    expect(turn.process).toHaveLength(3)
    expect(turn.process[0]).toEqual({ kind: 'thinking', text: 'Inspecting file', durationMs: 1_500, live: false })
    expect(turn.process[1]).toEqual({ kind: 'text', text: 'Let me update the handler.' })
    const toolsItem = turn.process[2]
    expect(toolsItem.kind).toBe('tools')
    if (toolsItem.kind === 'tools') {
      expect(toolsItem.tools[0].name).toBe('bash')
      expect(toolsItem.tools[0].args.command).toBe('bun test')
      expect(toolsItem.tools[0].result?.isError).toBe(false)
      expect(toolsItem.tools[1].name).toBe('edit')
      expect(toolsItem.tools[1].args.path).toBe('src/app.ts')
      expect(toolsItem.tools[1].args.edits).toEqual([{ oldText: 'old()', newText: 'new()' }])
    }

    // Streaming turn with pending tool keeps result undefined so TurnView/ThinkingOrb animate it
    const live = externalTurnToPigTurn({
      id: 'ext-turn-2',
      userText: 'Check logs',
      startedAt: 20_000,
      streaming: true,
      blocks: [{
        kind: 'tool',
        toolCall: {
          id: 'tc-live', name: 'read_file', title: 'Read server.log', kind: 'read', status: 'in_progress',
          locations: [{ path: 'server.log' }],
          content: [{ type: 'text', text: 'line 1' }]
        }
      }]
    }, 5)
    expect(live.replyEntryId).toBeUndefined()
    expect(live.waitingForModel).toBe(false)
    expect(live.answer).toEqual([])
    const liveTools = live.process[0]
    expect(liveTools.kind).toBe('tools')
    if (liveTools.kind === 'tools') {
      expect(liveTools.tools[0].name).toBe('read')
      expect(liveTools.tools[0].result).toBeUndefined()
      expect(liveTools.tools[0].partialResult?.content).toEqual([{ type: 'text', text: 'line 1' }])
    }

    // Unchanged tool calls retain identical ToolStep/args/result references across streaming deltas
    // so ToolRow memo skips re-rendering and EditDiffBody skips re-diffing on unrelated chunks.
    const settledEdit = {
      id: 'tc-settled-edit', name: 'edit_file', title: 'Edit a.ts', kind: 'edit' as const, status: 'completed' as const,
      locations: [{ path: 'src/a.ts' }],
      content: [{ type: 'diff' as const, path: 'src/a.ts', oldText: 'a', newText: 'b' }]
    }
    const frame1 = externalTurnToPigTurn({
      id: 'ext-turn-3',
      userText: 'Refactor',
      startedAt: 30_000,
      streaming: true,
      blocks: [
        { kind: 'tool', toolCall: settledEdit },
        { kind: 'thought', text: 'Step 1' }
      ]
    })
    const frame2 = externalTurnToPigTurn({
      id: 'ext-turn-3',
      userText: 'Refactor',
      startedAt: 30_000,
      streaming: true,
      blocks: [
        { kind: 'tool', toolCall: settledEdit },
        { kind: 'thought', text: 'Step 1 continues' }
      ]
    })
    expect(frame1.process[0].kind === 'tools' && frame2.process[0].kind === 'tools').toBe(true)
    if (frame1.process[0].kind === 'tools' && frame2.process[0].kind === 'tools') {
      expect(frame2.process[0].tools[0]).toBe(frame1.process[0].tools[0])
      expect(frame2.process[0].tools[0].args).toBe(frame1.process[0].tools[0].args)
      expect(frame2.process[0].tools[0].result).toBe(frame1.process[0].tools[0].result)
    }

    // Brief progress commentary emitted while still running stays in `process` with `waitingForModel: true`
    // so ProcessOutline stays open and ThinkingOrb keeps animating instead of collapsing like a settled turn.
    const waitingCommentary = externalTurnToPigTurn({
      id: 'ext-turn-4',
      userText: 'Remove feature and verify',
      startedAt: 40_000,
      streaming: true,
      blocks: [
        { kind: 'tool', toolCall: settledEdit },
        { kind: 'text', text: '已删除相关代码，正在等待后端单测与前端 verify 结束。' }
      ]
    })
    expect(waitingCommentary.answer).toEqual([])
    expect(waitingCommentary.waitingForModel).toBe(true)
    expect(waitingCommentary.process).toHaveLength(2)
    expect(waitingCommentary.process[1]).toEqual({ kind: 'text', text: '已删除相关代码，正在等待后端单测与前端 verify 结束。' })

    // Structured trailing text promotes to `answer` only when no tool is still active.
    const structuredWhileActive = externalTurnToPigTurn({
      id: 'ext-turn-5',
      userText: 'Run checks',
      startedAt: 50_000,
      streaming: true,
      blocks: [
        {
          kind: 'tool',
          toolCall: {
            id: 'tc-running', name: 'run_shell', title: 'bun run verify', kind: 'execute', status: 'in_progress',
            content: []
          }
        },
        { kind: 'text', text: '检查进展：\n- 第一项完成\n- 第二项进行中' }
      ]
    })
    expect(structuredWhileActive.answer).toEqual([])
    expect(structuredWhileActive.waitingForModel).toBe(false)

    const structuredPromoted = externalTurnToPigTurn({
      id: 'ext-turn-6',
      userText: 'Summarize',
      startedAt: 60_000,
      streaming: true,
      blocks: [
        { kind: 'tool', toolCall: settledEdit },
        { kind: 'text', text: '检查结果如下：\n- 后端测试通过\n- 前端验证通过' }
      ]
    })
    expect(structuredPromoted.answer).toEqual([{ type: 'text', text: '检查结果如下：\n- 后端测试通过\n- 前端验证通过' }])
    expect(structuredPromoted.waitingForModel).toBe(false)

    // Inline chip display metadata and per-turn usage propagate into PigUserMessage / Turn.usage.
    const chipTurn = externalTurnToPigTurn({
      id: 'ext-turn-7',
      userText: '/grill-me @src/app.ts',
      userDisplay: {
        body: '/grill-me @src/app.ts',
        attachments: [],
        segments: [
          { type: 'skill', name: 'grill-me', text: '/grill-me', command: '/grill-me', provider: 'agy' },
          { type: 'text', text: ' ' },
          { type: 'file', path: 'src/app.ts', text: '@src/app.ts' }
        ]
      },
      usage: { input: 800, cacheRead: 300, cacheWrite: 0, output: 100, total: 1200 },
      startedAt: 70_000,
      streaming: false,
      blocks: [{ kind: 'text', text: 'Done' }]
    })
    expect(chipTurn.user?.pastedText?.segments).toHaveLength(3)
    expect(chipTurn.usage).toEqual({
      input: 800,
      cacheRead: 300,
      cacheWrite: 0,
      output: 100,
      total: 1200,
      calls: 0
    })
  })

  test('normalizeToolContent caps oversized tool outputs/diffs and stream coalescing deduplicates bursts', () => {
    const hugeExec = 'HEAD\n' + 'x'.repeat(MAX_TOOL_TEXT_CHARS + 5000) + '\nTAIL'
    const execContent = normalizeToolContent([{ type: 'text', text: hugeExec }], undefined, 'execute')
    expect(execContent).toHaveLength(1)
    expect(execContent[0].type).toBe('text')
    if (execContent[0].type === 'text') {
      expect(execContent[0].text.length).toBeLessThanOrEqual(MAX_TOOL_TEXT_CHARS + 64)
      expect(execContent[0].text.endsWith('\nTAIL')).toBe(true)
    }

    const hugeRead = 'START\n' + 'y'.repeat(MAX_TOOL_TEXT_CHARS + 5000) + '\nEND'
    const readContent = normalizeToolContent([{ type: 'text', text: hugeRead }], undefined, 'read')
    expect(readContent[0].type).toBe('text')
    if (readContent[0].type === 'text') {
      expect(readContent[0].text.startsWith('START\n')).toBe(true)
      expect(readContent[0].text.length).toBeLessThanOrEqual(MAX_TOOL_TEXT_CHARS + 64)
    }

    const hugeDiff = normalizeToolContent(
      [{ type: 'diff', path: 'big.ts', oldText: 'a'.repeat(MAX_TOOL_DIFF_CHARS + 1000), newText: 'b'.repeat(MAX_TOOL_DIFF_CHARS + 1000) }],
      undefined,
      'edit'
    )
    expect(hugeDiff[0].type).toBe('diff')
    if (hugeDiff[0].type === 'diff') {
      expect((hugeDiff[0].oldText ?? '').length).toBeLessThanOrEqual(MAX_TOOL_DIFF_CHARS + 64)
      expect(hugeDiff[0].newText.length).toBeLessThanOrEqual(MAX_TOOL_DIFF_CHARS + 64)
    }

    // Stream coalescing merges adjacent thought/text chunks and collapses repeated tool updates by id.
    const queue: ExternalAgentEvent[] = []
    const tabId = 'ext:agy:s1'
    expect(coalesceExternalStreamEvent(queue, { tabId, kind: 'thought-chunk', text: 'A' })).toBe(true)
    expect(coalesceExternalStreamEvent(queue, { tabId, kind: 'thought-chunk', text: 'B' })).toBe(true)
    expect(coalesceExternalStreamEvent(queue, {
      tabId, kind: 'tool-call',
      toolCall: { id: 'tc1', name: 'run', title: 'Run', kind: 'execute', status: 'in_progress', content: [{ type: 'text', text: '1' }] }
    })).toBe(true)
    expect(coalesceExternalStreamEvent(queue, {
      tabId, kind: 'tool-call',
      toolCall: { id: 'tc1', name: 'run', title: 'Run', kind: 'execute', status: 'completed', content: [{ type: 'text', text: '123' }] }
    })).toBe(true)
    expect(coalesceExternalStreamEvent(queue, { tabId, kind: 'text-chunk', text: 'Hi ' })).toBe(true)
    expect(coalesceExternalStreamEvent(queue, { tabId, kind: 'text-chunk', text: 'there' })).toBe(true)
    expect(coalesceExternalStreamEvent(queue, { tabId, kind: 'turn-complete' })).toBe(false)
    expect(queue).toHaveLength(3)
    expect(queue[0]).toEqual({ tabId, kind: 'thought-chunk', text: 'AB' })
    expect(queue[1].kind === 'tool-call' && queue[1].toolCall.status === 'completed').toBe(true)
    expect(queue[2]).toEqual({ tabId, kind: 'text-chunk', text: 'Hi there' })

    const batchTurns = reduceTurnEvents(
      [{ id: 't1', userText: 'Go', blocks: [], streaming: true, startedAt: 100 }],
      queue,
      true
    )
    expect(batchTurns?.[0].blocks).toMatchObject([
      { kind: 'thought', text: 'AB' },
      { kind: 'tool', toolCall: { id: 'tc1', status: 'completed' } },
      { kind: 'text', text: 'Hi there' }
    ])
  })

  test('extractExternalArtifacts filters out-of-workspace documents and blocks sensitive or traversal paths', () => {
    expect(isSafeExternalArtifactPath('/Users/alice/.gemini/antigravity-cli/brain/id/plan.md')).toBe(
      '/Users/alice/.gemini/antigravity-cli/brain/id/plan.md'
    )
    expect(isSafeExternalArtifactPath('file:///Users/alice/.gemini/antigravity-cli/brain/id/plan.md#L10')).toBe(
      '/Users/alice/.gemini/antigravity-cli/brain/id/plan.md'
    )
    expect(isSafeExternalArtifactPath('/Users/alice/.gemini/antigravity-cli/brain/id/.system_generated/log.txt')).toBeNull()
    expect(isSafeExternalArtifactPath('/Users/alice/.ssh/config.txt')).toBeNull()
    expect(isSafeExternalArtifactPath('/Users/alice/docs/.env.local')).toBeNull()
    expect(isSafeExternalArtifactPath('/Users/alice/docs/key.pem')).toBeNull()
    expect(isSafeExternalArtifactPath('/Users/alice/docs/data.db')).toBeNull()
    expect(isSafeExternalArtifactPath('/Users/alice/docs/../secret.md')).toBeNull()

    const turns: ExternalAgentTurn[] = [
      {
        id: 't0',
        userText: 'Plan it',
        streaming: false,
        blocks: [
          {
            kind: 'tool',
            toolCall: {
              id: 'tc-1',
              name: 'write_file',
              title: 'Write plan',
              kind: 'edit',
              status: 'completed',
              locations: [
                { path: '/Users/alice/.gemini/antigravity-cli/brain/c1/plan.md' },
                { path: '/repo/README.md' }
              ],
              content: []
            }
          },
          {
            kind: 'text',
            text: 'See [walkthrough](file:///Users/alice/.gemini/antigravity-cli/brain/c1/walkthrough.md#L1) and [env](file:///Users/alice/.env) and [in-repo](file:///repo/docs/spec.md).'
          }
        ]
      }
    ]

    const artifacts = extractExternalArtifacts(turns, '/repo', 0)
    expect(artifacts).toEqual([
      {
        path: '/Users/alice/.gemini/antigravity-cli/brain/c1/plan.md',
        name: 'plan.md',
        source: 'tool',
        turnIndex: 0
      },
      {
        path: '/Users/alice/.gemini/antigravity-cli/brain/c1/walkthrough.md',
        name: 'walkthrough.md',
        source: 'link',
        turnIndex: 0
      }
    ])
    expect(matchExternalArtifact(artifacts, '/private/Users/alice/.gemini/antigravity-cli/brain/c1/plan.md')?.name).toBe('plan.md')
    expect(externalArtifactTabId('ext:agy:c1', '/Users/alice/plan.md')).toBe('ext-doc:ext:agy:c1\u0000/Users/alice/plan.md')
  })

  test('Windows compatibility: BatBadBut-safe .cmd/.bat wrapping, case-insensitive env/PATH lookup, and path matching', () => {
    expect(isWindowsBatchFile('C:\\Users\\Alice\\AppData\\Roaming\\npm\\agy.cmd')).toBe(true)
    expect(isWindowsBatchFile('C:\\Tools\\agy.BAT . ')).toBe(true)
    expect(isWindowsBatchFile('C:\\Tools\\agy.exe')).toBe(false)

    // Non-Windows or native .exe launches directly without cmd.exe.
    expect(prepareExternalCommand('/usr/local/bin/agy', ['acp'], { platform: 'darwin' })).toEqual({
      file: '/usr/local/bin/agy',
      args: ['acp']
    })
    expect(prepareExternalCommand('C:\\Tools\\agy.exe', ['acp'], { platform: 'win32' })).toEqual({
      file: 'C:\\Tools\\agy.exe',
      args: ['acp']
    })

    // Windows .cmd shims wrap through cmd.exe with BatBadBut-safe quoting and windowsVerbatimArguments.
    const winEnv = { COMSPEC: 'C:\\Windows\\System32\\cmd.exe' }
    const winExists = (p: string) => p.toLowerCase() === 'c:\\windows\\system32\\cmd.exe'
    const cmdPrepared = prepareExternalCommand(
      'C:/Program Files/My Tools/agy.cmd',
      ['--resume', 'sess-1', '--model', 'a&calc "quoted" %PATH%\\'],
      { platform: 'win32', env: winEnv, exists: winExists }
    )
    expect(cmdPrepared.file).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(cmdPrepared.windowsVerbatimArguments).toBe(true)
    expect(cmdPrepared.args.slice(0, 5)).toEqual(['/d', '/e:on', '/v:off', '/s', '/c'])
    expect(cmdPrepared.args[5]).toBe(
      '""C:\\Program Files\\My Tools\\agy.cmd" "--resume" "sess-1" "--model" "a&calc ""quoted"" %%cd:~,%PATH%%cd:~,%\\\\""'
    )

    // PTY launch produces a single verbatim command-line string for node-pty WindowsPtyAgent.
    const ptyPrepared = prepareExternalPtyCommand(
      'C:\\Users\\Alice\\AppData\\Roaming\\npm\\agy.cmd',
      ['--resume', 'sess-1'],
      { platform: 'win32', env: winEnv, exists: winExists }
    )
    expect(ptyPrepared.file).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(ptyPrepared.args).toBe(
      '/d /e:on /v:off /s /c ""C:\\Users\\Alice\\AppData\\Roaming\\npm\\agy.cmd" "--resume" "sess-1""'
    )
    expect(prepareExternalPtyCommand('C:\\Tools\\agy.exe', ['login'], { platform: 'win32' })).toEqual({
      file: 'C:\\Tools\\agy.exe',
      args: ['login']
    })

    // Reject CR/LF/NUL injection and embedded quotes in batch file path.
    expect(() => prepareExternalCommand('C:\\agy.cmd', ['ok\ncalc'], { platform: 'win32', env: winEnv, exists: winExists })).toThrow(TypeError)
    expect(() => prepareExternalCommand('C:\\agy.cmd', ['ok\rcalc'], { platform: 'win32', env: winEnv, exists: winExists })).toThrow(TypeError)
    expect(() => prepareExternalCommand('C:\\bad"name.cmd', ['acp'], { platform: 'win32', env: winEnv, exists: winExists })).toThrow(TypeError)

    // Case-insensitive env sanitization + Windows key collision deduplication.
    const cleanWinEnv = sanitizedExternalEnv(
      {
        Path: 'C:\\Old',
        PATH: 'C:\\New',
        pig_dir: 'C:\\pig',
        Pi_Coding_Agent_Dir: 'C:\\pi',
        Electron_Run_As_Node: '1',
        Super_Engineering_Session: 'x',
        superconductor_id: 'y',
        USERPROFILE: 'C:\\Users\\Alice'
      },
      'win32'
    )
    expect(cleanWinEnv).toEqual({ PATH: 'C:\\New', USERPROFILE: 'C:\\Users\\Alice' })

    // Windows PATH parsing (mixed-case `Path`, quoted entries, wrapper skipping, npm/WinGet fallback dirs).
    const existingWinFiles = new Set([
      'c:\\users\\alice\\.super.engineering\\bin\\agy.cmd',
      'c:\\users\\alice\\appdata\\roaming\\npm\\agy.cmd'
    ])
    const foundFallback = locateCliBinary('agy', null, {
      platform: 'win32',
      homeDir: 'C:\\Users\\Alice',
      env: {
        Path: '"C:\\Users\\Alice\\.super.engineering\\bin";C:\\Empty',
        APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming'
      },
      isExecutable: (p) => existingWinFiles.has(p.toLowerCase()),
      isWrapper: (p) => p.toLowerCase().includes('.super.engineering')
    })
    expect(foundFallback.path).toBe('C:\\Users\\Alice\\AppData\\Roaming\\npm\\agy.cmd')

    // Windows drive/folder case-insensitive cwd & artifact matching.
    expect(externalPathComparisonKey('C:\\Users\\Alice\\Repo\\')).toBe('c:/users/alice/repo')
    expect(externalPathComparisonKey('C:\\')).toBe('c:/')
    expect(sameExternalPath('C:\\Users\\Alice\\Repo\\', 'c:/users/alice/repo')).toBe(true)
    expect(sameExternalPath('C:\\Users\\Alice\\Repo', 'C:\\Users\\Alice\\Repo2')).toBe(false)

    const winTurns: ExternalAgentTurn[] = [
      {
        id: 't0',
        userText: 'Plan on Windows',
        streaming: false,
        blocks: [
          {
            kind: 'tool',
            toolCall: {
              id: 'tc-win-1',
              name: 'write_file',
              title: 'Write plan',
              kind: 'edit',
              status: 'completed',
              locations: [
                { path: 'C:\\Users\\Alice\\.gemini\\antigravity-cli\\brain\\c1\\plan.md' },
                { path: 'c:/users/alice/repo/src/index.ts' }
              ],
              content: []
            }
          },
          {
            kind: 'text',
            text: 'Updated [plan](file:///c:/users/alice/.gemini/antigravity-cli/brain/c1/plan.md#L2).'
          }
        ]
      }
    ]
    const winArtifacts = extractExternalArtifacts(winTurns, 'C:\\Users\\Alice\\Repo', 0)
    expect(winArtifacts).toEqual([
      {
        path: 'C:/Users/Alice/.gemini/antigravity-cli/brain/c1/plan.md',
        name: 'plan.md',
        source: 'tool',
        turnIndex: 0
      }
    ])
    expect(matchExternalArtifact(winArtifacts, 'c:\\users\\alice\\.gemini\\antigravity-cli\\brain\\c1\\plan.md')?.path).toBe(
      'C:/Users/Alice/.gemini/antigravity-cli/brain/c1/plan.md'
    )
    expect(matchExternalArtifact(winArtifacts, 'file:///C:/Users/ALICE/.gemini/antigravity-cli/brain/c1/plan.md')?.name).toBe('plan.md')
  })

  test('tab-id helpers and open-project-sessions persist valid external-agent tabs and reject malformed ones', async () => {
    const id = externalAgentTabId('agy', 'conv-123_abc')
    expect(parseExternalAgentTabId(id)).toEqual({ provider: 'agy', externalSessionId: 'conv-123_abc' })
    expect(parseExternalAgentTabId('ext:unknown:123')).toBeNull()
    expect(parseExternalAgentTabId('ext:agy:bad/id')).toBeNull()

    await withTempPigDir(async () => {
      const validTab = {
        id,
        kind: 'external-agent' as const,
        cwd: '/repo',
        provider: 'agy' as const,
        externalSessionId: 'conv-123_abc',
        title: 'Fix auth flow',
        mode: 'gui' as const,
        skipPermissions: true
      }
      expect(() => saveOpenToolTabs([{ ...validTab, id: 'ext:codex:conv-123_abc' }])).toThrow('Invalid open tool tabs')
      expect(() => saveOpenToolTabs([{ ...validTab, id: 'ext:agy:bad/id' }])).toThrow('Invalid open tool tabs')
      expect(() => saveOpenToolTabs([{ ...validTab, externalSessionId: 'bad/id' }])).toThrow('Invalid open tool tabs')
      const recoveredTab = { ...validTab, id: 'ext:agy:orig-id' }
      await saveOpenToolTabs([validTab, recoveredTab])
      expect((await loadOpenProjectSessions()).tools).toEqual([validTab, recoveredTab])
    })
  })
})
