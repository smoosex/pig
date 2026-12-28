/**
 * Official OpenAI Codex CLI (`codex`) external agent provider.
 * Uses only public `codex app-server --stdio` (JSON-RPC 2.0 over stdio), `codex resume <id>` /
 * `codex login` (PTY), and `codex --version`. Never reads Codex credentials or SQLite directly.
 */
import { externalAgentTerminalEnv, locateCliBinary, resolveCliBinary, withExternalToolEnv } from '../../binary'
import { createCodexGuiSession, probeCodexConfigOptions, sharedCodexDaemonPool } from '../../transports/codex-session'
import type { ExternalAgentProvider } from '../../types'

export const codexProvider: ExternalAgentProvider = {
  id: 'codex',
  name: 'Codex',
  description: 'OpenAI Codex CLI (codex)',
  defaultBinaryName: 'codex',
  liveSkipPermissions: true,
  capabilities: {
    gui: true,
    terminal: true,
    images: true,
    fileContext: true,
    slashCommands: true,
    usage: true,
    listHistory: true,
    skipPermissions: true,
    accountQuota: true,
    fork: true
  },
  locateBinary(customPath) {
    const found = locateCliBinary('codex', customPath)
    return { binaryPath: found.path, ...(found.error ? { error: found.error } : {}) }
  },
  resolveBinary(customPath, forceRefresh) {
    return resolveCliBinary('codex', customPath, forceRefresh)
  },
  warm(binaryPath, appVersion, _skipPermissions, toolSlotFactory) {
    if (toolSlotFactory) {
      return sharedCodexDaemonPool.warmStandby(binaryPath, appVersion, toolSlotFactory)
    }
    return sharedCodexDaemonPool.acquire(binaryPath, appVersion).warm()
  },
  drainStaleDaemons(retiredBinaryPath) {
    sharedCodexDaemonPool.drainStale(retiredBinaryPath)
  },
  shutdown() {
    return sharedCodexDaemonPool.closeAll()
  },
  probeConfigOptions(binaryPath, appVersion) {
    return probeCodexConfigOptions(binaryPath, appVersion)
  },
  listSessions(binaryPath, appVersion, cwd) {
    return sharedCodexDaemonPool.acquire(binaryPath, appVersion).listSessions(cwd)
  },
  getAccountQuota(binaryPath) {
    return sharedCodexDaemonPool.acquire(binaryPath, '0.0.0').getAccountQuota()
  },
  createGuiSession(params) {
    return createCodexGuiSession(params)
  },
  terminalLaunchSpec({ binaryPath, externalSessionId, appVersion, skipPermissions, isEmptySession, model, thoughtLevel, toolEnv }) {
    return {
      file: binaryPath,
      args: [
        ...(!isEmptySession && externalSessionId ? ['resume', externalSessionId] : []),
        ...(skipPermissions ? ['--dangerously-bypass-approvals-and-sandbox'] : []),
        ...(model ? ['--model', model] : []),
        ...(thoughtLevel ? ['-c', `model_reasoning_effort=${JSON.stringify(thoughtLevel)}`] : [])
      ],
      env: withExternalToolEnv(externalAgentTerminalEnv(appVersion), toolEnv)
    }
  },
  loginLaunchSpec({ binaryPath, appVersion }) {
    return { file: binaryPath, args: ['login'], env: externalAgentTerminalEnv(appVersion) }
  }
}
