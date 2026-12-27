/**
 * UI-main-frame IPC endpoints for external CLI agents (`agy` and future providers).
 * Validates window ownership, directory paths, terminal dimensions, and cleans up all child
 * processes when the owning window navigates, reloads, or closes.
 */
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, ipcMain, shell, utilityProcess, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { FileStamp, FollowUpAction, PromptStreamingBehavior } from '../../shared/api'
import {
  isExternalAgentProviderId,
  type ExternalAgentPromptPayload,
  type ExternalAgentProviderId,
  type ExternalAgentProviderSettingsPatch,
  type ExternalAgentTerminalSize,
  type ExternalAgentViewMode
} from '../../shared/external-agents'
import { EXTERNAL_AGENT_SESSION_ID_PATTERN, parseExternalAgentTabId } from '../../shared/tab-ids'
import { TERMINAL_COLS, TERMINAL_MAX_WRITE, TERMINAL_ROWS } from '../../shared/terminal'
import { assertBrowserSender } from '../features/browser/validation'
import type { PtyHostProcess } from '../features/terminal/host'
import { ExternalAgentHost } from '../external-agents/host'
import { registerExternalAgentHost, registerExternalAgentRunningCheck } from '../external-agents/lifecycle'
import { readExternalAgentSnapshot } from '../external-agents/snapshots'
import { getExternalAgentProvider } from '../external-agents/registry'
import { loadExternalAgentsSettings } from '../external-agents/settings'
import { ExternalTerminalBridge } from '../external-agents/transports/terminal-bridge'
import { saveFileWithDialog } from '../files/save-as'
import { windowForEvent } from './window'

function forkExternalPtyHost(): PtyHostProcess {
  const child = utilityProcess.fork(fileURLToPath(new URL('./pty-host-worker.js', import.meta.url)), [], {
    serviceName: 'Pig external agent terminal',
    stdio: 'inherit'
  })
  return child as unknown as PtyHostProcess
}

function assertObject<T extends object>(value: unknown, label: string): T {
  if (!value || typeof value !== 'object') throw new Error(`Invalid ${label}`)
  return value as T
}

function assertProvider(value: unknown): ExternalAgentProviderId {
  if (!isExternalAgentProviderId(value)) throw new Error('Unknown external agent provider')
  return value
}

function assertMode(value: unknown): ExternalAgentViewMode {
  if (value !== 'gui' && value !== 'terminal') throw new Error('Invalid external agent view mode')
  return value
}

function assertTabId(value: unknown): string {
  if (typeof value !== 'string' || !parseExternalAgentTabId(value)) throw new Error('Invalid external agent tab id')
  return value
}

function assertDirectory(value: unknown): string {
  if (typeof value !== 'string' || !isAbsolute(value) || !statSync(value).isDirectory()) {
    throw new Error('Invalid working directory')
  }
  return value
}

function assertSize(value: unknown, range: { min: number; max: number }): number {
  if (!Number.isInteger(value) || (value as number) < range.min || (value as number) > range.max) {
    throw new Error('Invalid terminal size')
  }
  return value as number
}

function optionalTerminalSize(params: ExternalAgentTerminalSize): ExternalAgentTerminalSize {
  return {
    ...(params.cols !== undefined ? { cols: assertSize(params.cols, TERMINAL_COLS) } : {}),
    ...(params.rows !== undefined ? { rows: assertSize(params.rows, TERMINAL_ROWS) } : {})
  }
}

function optionalSkipPermissions(value: unknown): { skipPermissions?: boolean } {
  if (value === undefined) return {}
  if (typeof value !== 'boolean') throw new Error('Invalid skipPermissions flag')
  return { skipPermissions: value }
}

let externalAgentHost: ExternalAgentHost | undefined

/**
 * Starts resident ACP daemons for restored GUI external-agent tabs as soon as the main process
 * has the user's shell PATH, overlapping the ~2.5s CLI cold-start with renderer boot and git scans.
 */
export function prewarmExternalAgentTabs(
  tools: ReadonlyArray<{
    kind: string
    provider?: ExternalAgentProviderId
    mode?: ExternalAgentViewMode
    skipPermissions?: boolean
  }>
): void {
  const guiTabs = tools.filter(
    (
      tool
    ): tool is {
      kind: 'external-agent'
      provider: ExternalAgentProviderId
      mode?: ExternalAgentViewMode
      skipPermissions?: boolean
    } => tool.kind === 'external-agent' && isExternalAgentProviderId(tool.provider) && tool.mode !== 'terminal'
  )
  if (guiTabs.length === 0) return
  void loadExternalAgentsSettings()
    .then((settings) => {
      const seen = new Set<string>()
      const version = app.getVersion()
      for (const tab of guiTabs) {
        const provider = getExternalAgentProvider(tab.provider)
        if (!provider.warm) continue
        const pref = settings.providers[provider.id]
        const skip = Boolean(
          provider.capabilities.skipPermissions && (tab.skipPermissions ?? pref?.skipPermissions ?? false)
        )
        const key = `${provider.id}:${skip ? 'skip' : 'std'}`
        if (seen.has(key)) continue
        seen.add(key)
        const located = provider.locateBinary ? provider.locateBinary(pref?.binaryPath) : null
        if (located?.binaryPath) {
          void provider.warm(located.binaryPath, version, skip).catch(() => {})
        } else {
          void provider
            .resolveBinary(pref?.binaryPath)
            .then(({ binaryPath }) => (binaryPath ? provider.warm?.(binaryPath, version, skip) : undefined))
            .catch(() => {})
        }
      }
    })
    .catch(() => {})
}

export function getExternalAgentHost(): ExternalAgentHost | undefined {
  return externalAgentHost
}

export function shutdownExternalAgents(): Promise<void> {
  return externalAgentHost ? externalAgentHost.shutdown() : Promise.resolve()
}

export function registerExternalAgentsIpc(): void {
  const host = (externalAgentHost = new ExternalAgentHost(
    new ExternalTerminalBridge(forkExternalPtyHost),
    app.getVersion()
  ))
  registerExternalAgentHost(host)
  registerExternalAgentRunningCheck(() => host.runningSessionCount())
  const watched = new WeakSet<BrowserWindow>()

  const owningWindow = (event: IpcMainInvokeEvent): BrowserWindow => {
    const win = windowForEvent(event)
    assertBrowserSender(event, win)
    if (!watched.has(win)) {
      watched.add(win)
      const cleanup = () => { void host.closeWindow(win) }
      win.on('closed', cleanup)
      win.webContents.on('render-process-gone', cleanup)
      win.webContents.on('did-start-navigation', (_navEvent, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) cleanup()
      })
    }
    return win
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handle = <Args extends any[]>(channel: string, fn: (win: BrowserWindow, ...args: Args) => unknown) => {
    ipcMain.handle(channel, (event, ...args: Args) => fn(owningWindow(event), ...args))
  }

  handle('external-agent:list-providers', (_win, refresh?: boolean) => host.listProviders(Boolean(refresh)))
  handle('external-agent:probe-provider-options', (_win, provider: ExternalAgentProviderId) =>
    host.probeProviderConfigOptions(assertProvider(provider))
  )
  handle('external-agent:update-provider-settings', (_win, provider: ExternalAgentProviderId, patch: ExternalAgentProviderSettingsPatch) =>
    host.updateProviderSettings(assertProvider(provider), assertObject(patch, 'settings patch'))
  )
  handle('external-agent:warm-provider', (_win, provider: ExternalAgentProviderId, skipPermissions?: boolean) =>
    host.warmProvider(assertProvider(provider), optionalSkipPermissions(skipPermissions).skipPermissions)
  )
  handle('external-agent:list-sessions', (_win, provider: ExternalAgentProviderId, cwd?: string) =>
    host.listSessions(assertProvider(provider), cwd !== undefined ? assertDirectory(cwd) : undefined)
  )
  handle('external-agent:get-account-quota', (_win, provider: ExternalAgentProviderId, refresh?: boolean) =>
    host.getAccountQuota(assertProvider(provider), refresh === true)
  )

  handle('external-agent:create-session', (win, raw: unknown) => {
    const p = assertObject<Record<string, unknown>>(raw, 'create session request')
    return host.createSession(win, {
      provider: assertProvider(p.provider),
      cwd: assertDirectory(p.cwd),
      ...(p.mode !== undefined ? { mode: assertMode(p.mode) } : {}),
      ...optionalSkipPermissions(p.skipPermissions),
      ...optionalTerminalSize(p as ExternalAgentTerminalSize)
    })
  })

  handle('external-agent:open-session', (win, raw: unknown) => {
    const p = assertObject<Record<string, unknown>>(raw, 'open session request')
    const tabId = assertTabId(p.tabId)
    const parsed = parseExternalAgentTabId(tabId)!
    const provider = assertProvider(p.provider)
    if (parsed.provider !== provider || parsed.externalSessionId !== p.externalSessionId) {
      throw new Error('External agent tab id mismatch')
    }
    return host.openSession(win, {
      tabId,
      provider,
      externalSessionId: parsed.externalSessionId,
      cwd: assertDirectory(p.cwd),
      mode: assertMode(p.mode),
      ...optionalSkipPermissions(p.skipPermissions),
      ...optionalTerminalSize(p as ExternalAgentTerminalSize)
    })
  })

  handle('external-agent:get-turn-window', (win, tabId: string, from: number, count: number) => {
    if (!Number.isInteger(from) || from < 0 || !Number.isInteger(count) || count < 1 || count > 200) {
      throw new Error('Invalid turn window range')
    }
    return host.getTurnWindow(win, assertTabId(tabId), from, count)
  })
  handle('external-agent:fork-session', (win, tabId: string, turnIndex: number) => {
    if (!Number.isInteger(turnIndex) || turnIndex < 0) {
      throw new Error('Invalid turn index')
    }
    return host.forkSession(win, assertTabId(tabId), turnIndex)
  })

  handle('external-agent:switch-mode', (win, raw: unknown) => {
    const p = assertObject<Record<string, unknown>>(raw, 'switch mode request')
    return host.switchMode(win, {
      tabId: assertTabId(p.tabId),
      mode: assertMode(p.mode),
      ...optionalTerminalSize(p as ExternalAgentTerminalSize)
    })
  })

  handle(
    'external-agent:send-prompt',
    (win, tabId: string, prompt: ExternalAgentPromptPayload, behavior?: PromptStreamingBehavior) => {
      const p = assertObject<ExternalAgentPromptPayload>(prompt, 'prompt payload')
      if (typeof p.text !== 'string') throw new Error('Invalid prompt payload')
      if (behavior !== undefined && behavior !== 'followUp' && behavior !== 'steer') {
        throw new Error('Invalid prompt streaming behavior')
      }
      return host.sendPrompt(win, assertTabId(tabId), p, behavior)
    }
  )
  handle('external-agent:queue-action', (win, tabId: string, queueId: string, action: FollowUpAction) => {
    if (typeof queueId !== 'string' || !queueId) throw new Error('Invalid queue item id')
    if (action !== 'steer' && action !== 'edit' && action !== 'dismiss') {
      throw new Error('Invalid follow-up action')
    }
    return host.queueAction(win, assertTabId(tabId), queueId, action)
  })
  handle('external-agent:cancel-turn', (win, tabId: string) => host.cancelTurn(win, assertTabId(tabId)))
  handle('external-agent:set-config-option', (win, tabId: string, configId: string, value: string) => {
    if (typeof configId !== 'string' || !configId || typeof value !== 'string') throw new Error('Invalid config option')
    return host.setConfigOption(win, assertTabId(tabId), configId, value)
  })
  handle('external-agent:reply-permission', (win, tabId: string, requestId: string, optionId: string | null) => {
    if (typeof requestId !== 'string' || !requestId) throw new Error('Invalid permission request id')
    if (optionId !== null && typeof optionId !== 'string') throw new Error('Invalid permission option')
    host.replyPermission(win, assertTabId(tabId), requestId, optionId)
  })

  handle('external-agent:terminal-write', (win, tabId: string, data: string, binary?: boolean) => {
    if (typeof data !== 'string' || data.length > TERMINAL_MAX_WRITE) throw new Error('Invalid terminal input')
    if (binary !== undefined && typeof binary !== 'boolean') throw new Error('Invalid terminal input encoding')
    host.terminalWrite(win, assertTabId(tabId), data, binary)
  })
  handle('external-agent:terminal-resize', (win, tabId: string, cols: number, rows: number) => {
    host.terminalResize(win, assertTabId(tabId), assertSize(cols, TERMINAL_COLS), assertSize(rows, TERMINAL_ROWS))
  })
  handle('external-agent:terminal-ack', (win, tabId: string, length: number) => {
    if (!Number.isInteger(length) || length < 0) throw new Error('Invalid terminal ack')
    host.terminalAck(win, assertTabId(tabId), length)
  })
  handle('external-agent:start-login-terminal', (win, raw: unknown) => {
    const p = assertObject<Record<string, unknown>>(raw, 'login terminal request')
    return host.startLoginTerminal(win, {
      tabId: assertTabId(p.tabId),
      provider: assertProvider(p.provider),
      cwd: assertDirectory(p.cwd),
      cols: assertSize(p.cols, TERMINAL_COLS),
      rows: assertSize(p.rows, TERMINAL_ROWS)
    })
  })

  const assertArtifactPath = (value: unknown): string => {
    if (typeof value !== 'string' || !value.trim() || value.length > 4096) throw new Error('Invalid artifact path')
    return value
  }

  handle('external-agent:close-session', (win, tabId: string) => host.closeSession(win, assertTabId(tabId)))
  handle('external-agent:read-artifact', (win, tabId: string, path: string) =>
    host.readArtifact(win, assertTabId(tabId), assertArtifactPath(path))
  )
  handle(
    'external-agent:write-artifact',
    (
      win,
      tabId: string,
      path: string,
      contents: string,
      options?: { expected?: FileStamp; overwrite?: boolean }
    ) => {
      if (typeof contents !== 'string') throw new Error('Invalid artifact contents')
      const opts = options && typeof options === 'object' ? options : undefined
      return host.writeArtifact(win, assertTabId(tabId), assertArtifactPath(path), contents, opts)
    }
  )
  handle('external-agent:watch-artifact', (win, tabId: string, path: string) =>
    host.watchArtifact(win, assertTabId(tabId), assertArtifactPath(path))
  )
  handle('external-agent:unwatch-artifact', (win, tabId: string, path: string) => {
    host.unwatchArtifact(win, assertTabId(tabId), assertArtifactPath(path))
  })
  handle('external-agent:open-artifact-externally', async (win, tabId: string, path: string) => {
    const failure = await shell.openPath(await host.resolveOpenableArtifactPath(win, assertTabId(tabId), assertArtifactPath(path)))
    if (failure) throw new Error(failure)
  })
  handle('external-agent:reveal-artifact-externally', async (win, tabId: string, path: string) => {
    shell.showItemInFolder(await host.resolveArtifactPath(win, assertTabId(tabId), assertArtifactPath(path)))
  })
  handle('external-agent:save-artifact-as', async (win, tabId: string, path: string) => {
    const resolved = await host.resolveArtifactPath(win, assertTabId(tabId), assertArtifactPath(path))
    return saveFileWithDialog(win, resolved)
  })
  handle('external-agent:read-snapshot', (_win, provider: ExternalAgentProviderId, externalSessionId: string) => {
    if (typeof externalSessionId !== 'string' || !EXTERNAL_AGENT_SESSION_ID_PATTERN.test(externalSessionId)) {
      throw new Error('Invalid external agent session id')
    }
    return readExternalAgentSnapshot(assertProvider(provider), externalSessionId)
  })
}
