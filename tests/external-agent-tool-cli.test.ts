/**
 * Tests for the `pig-ctl` CLI, static SKILL.md runtime materialization, loopback tool bridge
 * security/lifecycle, and ExternalAgentHost GUI + Terminal built-in tool integration.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { ExternalAgentEvent, ExternalAgentPermissionRequest } from '../src/shared/external-agents'
import { withExternalToolEnv } from '../src/main/external-agents/binary'
import { ExternalAgentHost, type ExternalAgentWindow } from '../src/main/external-agents/host'
import { ExternalAgentToolBridge, type ExternalToolEnv, type ExternalToolSlot } from '../src/main/external-agents/tool-bridge'
import type { ExternalTerminalBridge } from '../src/main/external-agents/transports/terminal-bridge'
import type { ExternalAgentGuiHandle, ExternalAgentProvider } from '../src/main/external-agents/types'
import {
  registerBrowserAgentHost,
  registerBrowserSessionCleanup,
  type BrowserAgentHost,
  type BrowserUploadContext
} from '../src/main/features/browser/agent-host'
import { registerTerminalAgentHost, type TerminalAgentHost } from '../src/main/features/terminal/agent-host'

function runPigCtl(
  toolEnv: ExternalToolEnv,
  args: string[],
  stdin?: string
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const env = withExternalToolEnv({ PATH: process.env.PATH ?? '' }, toolEnv)
    const bin = join(toolEnv.binDir, process.platform === 'win32' ? 'pig-ctl.cmd' : 'pig-ctl')
    const child = execFile(bin, args, { env, timeout: 10_000 }, (error, stdout, stderr) => {
      const code = error && typeof (error as { code?: unknown }).code === 'number'
        ? ((error as { code: number }).code)
        : error ? 1 : 0
      resolve({ code, stdout: String(stdout), stderr: String(stderr) })
    })
    if (stdin !== undefined) {
      child.stdin?.write(stdin)
      child.stdin?.end()
    }
  })
}

function postRaw(
  urlStr: string,
  headers: Record<string, string>,
  body: string
): Promise<{ status: number; body: string }> {
  const url = new URL(urlStr)
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
      }
    )
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

function makeFakeBrowserHost(overrides: Partial<BrowserAgentHost> = {}): BrowserAgentHost {
  return {
    tabs: async () => ({ text: 'tabs-ok' }),
    open: async () => ({ text: 'open-ok' }),
    navigate: async () => ({ text: 'nav-ok' }),
    history: async () => ({ text: 'hist-ok' }),
    snapshot: async () => ({ text: 'snap-ok' }),
    screenshot: async () => ({
      text: 'Viewport: 800x600\nScreenshotId: shot-1',
      image: { data: Buffer.from('fake-png-bytes').toString('base64'), mimeType: 'image/png' }
    }),
    console: async (_sid, errorsOnly) => ({ text: `console:${errorsOnly}` }),
    annotations: async () => ({ text: 'ann-ok' }),
    interact: async (_sid, req) => ({ text: `interact:${req.action}:${'text' in req ? req.text : ''}` }),
    wait: async () => ({ text: 'wait-ok' }),
    switchTab: async () => ({ text: 'switch-ok' }),
    release: async () => ({ text: 'release-ok' }),
    close: async () => ({ text: 'close-ok' }),
    network: async () => ({ text: 'net-ok' }),
    networkCapture: async () => ({ text: 'cap-ok' }),
    networkRequests: async () => ({ text: 'req-ok' }),
    networkDetail: async () => ({ text: 'detail-ok' }),
    upload: async () => ({ text: 'upload-ok' }),
    onAgentEnd: () => {},
    ...overrides
  }
}

function makeFakeTerminalHost(overrides: Partial<TerminalAgentHost> = {}): TerminalAgentHost {
  return {
    tabs: async () => ({ text: 'term-tabs' }),
    open: async () => ({ text: 'term-open' }),
    read: async (_sid, lines) => ({ text: `term-read:${lines}` }),
    type: async (_sid, text, submit) => ({ text: `term-type:${text}:${submit}` }),
    press: async (_sid, key) => ({ text: `term-press:${key}` }),
    wait: async () => ({ text: 'term-wait' }),
    switchTab: async () => ({ text: 'term-switch' }),
    close: async () => ({ text: 'term-close' }),
    release: async () => ({ text: 'term-release' }),
    onAgentEnd: () => {},
    sessionClosed: () => {},
    ...overrides
  }
}

describe('ExternalAgentToolBridge & pig-ctl CLI', () => {
  const dirs: string[] = []
  const bridges: ExternalAgentToolBridge[] = []

  afterEach(async () => {
    while (bridges.length > 0) await bridges.pop()!.shutdown()
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  test('executes browser/terminal subcommands via pig-ctl, persists & cleans screenshots, enforces Host/Bearer/flags/abort', async () => {
    const runtimeDir = mkdtempSync(join(tmpdir(), 'pig-tool-cli-'))
    dirs.push(runtimeDir)

    let waitAborted = false
    const seenSessions: string[] = []
    const browserHost = makeFakeBrowserHost({
      tabs: async (sid) => { seenSessions.push(sid); return { text: `tabs:${sid}` } },
      wait: async (_sid, _opts, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            waitAborted = true
            reject(new Error('aborted-by-revoke'))
          })
        })
    })
    const terminalHost = makeFakeTerminalHost()

    const bridge = new ExternalAgentToolBridge({
      runtimeDir,
      getBrowserHost: () => browserHost,
      getTerminalHost: () => terminalHost
    })
    bridges.push(bridge)

    const slot = await bridge.createSlot()
    expect(slot).not.toBeNull()
    expect(existsSync(slot!.browserSkillPath)).toBe(true)
    expect(existsSync(slot!.terminalSkillPath)).toBe(true)
    expect(readFileSync(slot!.browserSkillPath, 'utf8')).toContain('pig-ctl browser')

    const toolUrl = `${slot!.env.vars.PIG_TOOL_URL}/tool`
    const authHeader = { Authorization: `Bearer ${slot!.env.vars.PIG_TOOL_TOKEN}`, 'Content-Type': 'application/json' }

    // Security: bad token -> 401; non-loopback Host -> 403; unbound slot -> 409.
    expect((await postRaw(toolUrl, { Authorization: 'Bearer bad.tok', 'Content-Type': 'application/json' }, '{}')).status).toBe(401)
    expect((await postRaw(toolUrl, { ...authHeader, Host: 'evil.test:80' }, '{}')).status).toBe(403)
    expect((await runPigCtl(slot!.env, ['browser', 'tabs'])).code).toBe(1)

    // Bind slot with browser enabled, terminal disabled.
    slot!.bind('ext:agy:sess-1', { browser: true, terminal: false })

    const tabs = await runPigCtl(slot!.env, ['browser', 'tabs'])
    expect(tabs.code).toBe(0)
    expect(tabs.stdout.trim()).toBe('tabs:ext:agy:sess-1')
    expect(seenSessions).toEqual(['ext:agy:sess-1'])

    // Disabled category is refused cleanly.
    const termDenied = await runPigCtl(slot!.env, ['terminal', 'tabs'])
    expect(termDenied.code).toBe(1)
    expect(termDenied.stderr).toContain('disabled')

    // Enable terminal dynamically on the same standby slot.
    slot!.setFlags({ browser: true, terminal: true })
    const termRead = await runPigCtl(slot!.env, ['terminal', 'read', '--lines', '42'])
    expect(termRead.code).toBe(0)
    expect(termRead.stdout.trim()).toBe('term-read:42')

    // Stdin typing and raw JSON `call` subcommand.
    const typed = await runPigCtl(slot!.env, ['terminal', 'type', '--stdin', '--submit'], 'echo "hi"\n')
    expect(typed.code).toBe(0)
    expect(typed.stdout.trim()).toBe('term-type:echo "hi"\n:true')

    const rawCall = await runPigCtl(slot!.env, ['call', 'browser_console', '{"errorsOnly":true}'])
    expect(rawCall.code).toBe(0)
    expect(rawCall.stdout.trim()).toBe('console:true')

    // Screenshot saves a PNG under runtime/screenshots and returns its path.
    const shot = await runPigCtl(slot!.env, ['browser', 'screenshot'])
    expect(shot.code).toBe(0)
    const match = /Screenshot saved to: (.+\.png)/.exec(shot.stdout)
    expect(match).not.toBeNull()
    const shotPath = match![1]!
    expect(existsSync(shotPath)).toBe(true)

    // Revoking aborts in-flight calls, removes temp screenshots, and invalidates token.
    const pendingWait = runPigCtl(slot!.env, ['browser', 'wait'])
    await new Promise((r) => setTimeout(r, 120))
    slot!.revoke()
    const aborted = await pendingWait
    expect(waitAborted).toBe(true)
    expect(aborted.code).toBe(1)
    expect(aborted.stderr).toContain('aborted-by-revoke')

    await new Promise((r) => setTimeout(r, 30))
    expect(existsSync(shotPath)).toBe(false)
    expect((await postRaw(toolUrl, authHeader, JSON.stringify({ tool: 'browser_tabs', args: {} }))).status).toBe(401)
  })
})

describe('ExternalAgentHost CLI + Skill integration', () => {
  let pigDir: string
  let prevPigDir: string | undefined
  let host: ExternalAgentHost | undefined

  afterEach(async () => {
    await host?.shutdown()
    host = undefined
    registerBrowserAgentHost(undefined)
    registerTerminalAgentHost(undefined)
    registerBrowserSessionCleanup(() => {})
    if (prevPigDir === undefined) delete process.env.PIG_DIR
    else process.env.PIG_DIR = prevPigDir
    if (pigDir) rmSync(pigDir, { recursive: true, force: true })
  })

  test('injects skill guidance & tool slots in GUI and Terminal modes, confirms browser_upload via Pig approval card, and cleans up', async () => {
    prevPigDir = process.env.PIG_DIR
    pigDir = mkdtempSync(join(tmpdir(), 'pig-ext-cli-host-'))
    process.env.PIG_DIR = pigDir

    const events: ExternalAgentEvent[] = []
    const fakeWin = {
      isDestroyed: () => false,
      isFocused: () => true,
      webContents: {
        send: (_channel: 'external-agent:event', event: ExternalAgentEvent) => events.push(event)
      }
    } as unknown as ExternalAgentWindow & BrowserWindow

    const claimedSlots: Array<{ slot: ExternalToolSlot | null; prompt?: string }> = []
    const terminalEnvs: Array<Record<string, string>> = []
    const livePtys = new Set<string>()
    let counter = 0

    const provider: ExternalAgentProvider = {
      id: 'agy',
      name: 'Antigravity',
      description: 'test',
      defaultBinaryName: 'agy',
      capabilities: {
        gui: true, terminal: true, images: true, fileContext: true,
        slashCommands: false, usage: false, listHistory: true, skipPermissions: true, fork: false
      },
      locateBinary: () => ({ binaryPath: '/usr/local/bin/agy' }),
      resolveBinary: async () => ({ binaryPath: '/usr/local/bin/agy', version: '1.6.4' }),
      listSessions: async () => [],
      createGuiSession: async (params) => {
        const slot = params.toolSlotFactory ? await params.toolSlotFactory() : null
        const prepared = slot ? params.prepareToolSlot?.(slot) : undefined
        claimedSlots.push({ slot, prompt: prepared?.systemPromptAppend })
        const sid = params.externalSessionId ?? `sid-${++counter}`
        const handle: ExternalAgentGuiHandle = {
          externalSessionId: sid,
          snapshot: { externalSessionId: sid, title: 'Test', configOptions: [], commands: [], usage: null },
          prompt: async () => ({ stopReason: 'end_turn' }),
          cancel: async () => {},
          setConfigOption: async () => [],
          replyPermission: () => {},
          getTurnWindow: async () => ({ turns: [], startIndex: 0, totalTurns: 0, hasMore: false }),
          getCachedHistory: () => ({ turns: [], totalTurns: 0, fullHistoryLoaded: true }),
          refreshRemoteUpdatedAt: async () => undefined,
          close: async () => { slot?.revoke() }
        }
        return handle
      },
      terminalLaunchSpec: ({ toolEnv }) => ({
        file: '/bin/sh',
        args: [],
        env: withExternalToolEnv({ PATH: process.env.PATH ?? '' }, toolEnv)
      }),
      loginLaunchSpec: () => ({ file: '/bin/sh', args: [], env: {} })
    }

    const terminalBridge = {
      has: (id: string) => livePtys.has(id),
      spawn: async (id: string, spec: { env: Record<string, string> }) => {
        livePtys.add(id)
        terminalEnvs.push(spec.env)
      },
      write: () => {},
      resize: () => {},
      ack: () => {},
      close: async (id: string) => { livePtys.delete(id) },
      shutdown: async () => { livePtys.clear() }
    } as unknown as ExternalTerminalBridge

    const browserEnded: string[] = []
    const browserClosed: string[] = []
    const terminalEnded: string[] = []
    const terminalClosed: string[] = []
    let receivedUploadCtx: BrowserUploadContext | undefined

    registerBrowserSessionCleanup((sid) => browserClosed.push(sid))
    registerBrowserAgentHost(
      makeFakeBrowserHost({
        onAgentEnd: (sid) => browserEnded.push(sid),
        upload: async (_sid, _ref, _files, context, signal) => {
          receivedUploadCtx = context
          const answer = await context.ui?.select(
            'Upload file?',
            ['Allow once', 'Deny'],
            { signal, approval: { message: 'Uploading /tmp/a.txt to https://example.com' } } as never
          )
          if (answer !== 'Allow once') throw new Error('The user did not allow this operation.')
          return { text: 'uploaded-after-approval' }
        }
      })
    )
    registerTerminalAgentHost(
      makeFakeTerminalHost({
        onAgentEnd: (sid) => terminalEnded.push(sid),
        sessionClosed: (sid) => terminalClosed.push(sid)
      })
    )

    host = new ExternalAgentHost(
      terminalBridge,
      '0.0.11-test',
      {
        notifyCompletion: async () => {},
        trackApproval: () => {},
        retireApproval: () => {},
        clearApprovals: () => {}
      },
      { list: () => [provider], get: () => provider }
    )

    // 1. Default GUI session gets skill prompt & live tool slot.
    const opened = await host.createSession(fakeWin, { provider: 'agy', cwd: pigDir, mode: 'gui' })
    const first = claimedSlots[0]!
    expect(first.slot).not.toBeNull()
    expect(first.prompt).toContain('pig-browser/SKILL.md')
    expect(first.prompt).toContain('pig-terminal/SKILL.md')
    expect(host.getWorkspaceSession(opened.tabId)?.cwd).toBe(pigDir)

    // 2. `pig-ctl browser upload` pops Pig-local confirmation card and succeeds once allowed.
    const uploadRun = runPigCtl(first.slot!.env, ['browser', 'upload', '--ref', 'e1', '/tmp/a.txt'])
    let permReq: ExternalAgentPermissionRequest | undefined
    for (let i = 0; i < 60; i++) {
      const found = events.find((e) => e.kind === 'permission-request')
      if (found && found.kind === 'permission-request') {
        permReq = found.request
        break
      }
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(permReq).toBeDefined()
    expect(permReq!.requestId.startsWith('pig-local:')).toBe(true)
    host.replyManagedPermission(opened.tabId, permReq!.requestId, permReq!.options[0]!.optionId)
    const uploadRes = await uploadRun
    expect(uploadRes.code).toBe(0)
    expect(uploadRes.stdout.trim()).toBe('uploaded-after-approval')
    expect(receivedUploadCtx?.cwd).toBe(pigDir)

    // 3. Turn settlement triggers `onAgentEnd`.
    await host.sendPrompt(fakeWin, opened.tabId, { text: 'hi' })
    await new Promise((r) => setTimeout(r, 30))
    expect(browserEnded).toContain(opened.tabId)
    expect(terminalEnded).toContain(opened.tabId)

    // 4. Switching to terminal mode revokes GUI slot, releases old lease, and gives PTY its own live `pig-ctl` env!
    await host.switchMode(fakeWin, { tabId: opened.tabId, mode: 'terminal' })
    expect(browserClosed).toContain(opened.tabId)
    expect(terminalClosed).toContain(opened.tabId)
    expect((await runPigCtl(first.slot!.env, ['browser', 'tabs'])).code).toBe(1)

    expect(terminalEnvs).toHaveLength(1)
    expect(terminalEnvs[0]!.PIG_TOOL_TOKEN).toBeTruthy()
    expect(host.getWorkspaceSession(opened.tabId)?.cwd).toBe(pigDir)

    // Terminal mode can run `pig-ctl browser tabs`, but `browser_upload` is explicitly refused in terminal mode.
    const ptyToolEnv: ExternalToolEnv = {
      binDir: first.slot!.env.binDir,
      vars: {
        PIG_TOOL_URL: terminalEnvs[0]!.PIG_TOOL_URL,
        PIG_TOOL_TOKEN: terminalEnvs[0]!.PIG_TOOL_TOKEN,
        PIG_ELECTRON_EXEC: terminalEnvs[0]!.PIG_ELECTRON_EXEC
      }
    }
    const ptyTabs = await runPigCtl(ptyToolEnv, ['browser', 'tabs'])
    expect(ptyTabs.code).toBe(0)
    expect(ptyTabs.stdout.trim()).toBe('tabs-ok')
    const ptyUpload = await runPigCtl(ptyToolEnv, ['browser', 'upload', '--ref', 'e1', '/tmp/a.txt'])
    expect(ptyUpload.code).toBe(1)
    expect(ptyUpload.stderr).toContain('GUI mode')

    // 5. Disabling both switches omits tool slot allocation completely.
    await host.updateProviderSettings('agy', { builtinBrowser: false, builtinTerminal: false })
    const second = await host.createSession(fakeWin, { provider: 'agy', cwd: pigDir, mode: 'gui' })
    expect(claimedSlots.at(-1)!.slot).toBeNull()
    await host.closeSession(fakeWin, opened.tabId)
    await host.closeSession(fakeWin, second.tabId)
  })
})
