/**
 * Official Anthropic Claude Code CLI (`claude`) external agent provider.
 * Uses only public `claude -p --input-format stream-json --output-format stream-json
 * --permission-prompt-tool stdio`, `claude --resume <id>` / `claude auth login` (PTY),
 * `claude --version`, and read-only `~/.claude/projects/` conversation JSONL logs for
 * cross-CLI history listing & terminal-to-GUI replay (never reads credentials or auth state).
 */
import { externalAgentTerminalEnv, locateCliBinary, resolveCliBinary, withExternalToolEnv } from '../../binary'
import { createClaudeGuiSession, fetchClaudeAccountQuota, probeClaudeConfigOptions } from '../../transports/claude-session'
import type { ExternalAgentProvider } from '../../types'
import { hasClaudeSessionFileSync, listClaudeSessions } from './history'

export const claudeProvider: ExternalAgentProvider = {
  id: 'claude',
  name: 'Claude Code',
  description: 'Anthropic Claude Code CLI (claude)',
  defaultBinaryName: 'claude',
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
    const found = locateCliBinary('claude', customPath)
    return { binaryPath: found.path, ...(found.error ? { error: found.error } : {}) }
  },
  resolveBinary(customPath, forceRefresh) {
    return resolveCliBinary('claude', customPath, forceRefresh)
  },
  probeConfigOptions(binaryPath) {
    return probeClaudeConfigOptions(binaryPath)
  },
  listSessions(_binaryPath, _appVersion, cwd) {
    return listClaudeSessions(cwd)
  },
  getAccountQuota(binaryPath) {
    return fetchClaudeAccountQuota(binaryPath)
  },
  createGuiSession(params) {
    return createClaudeGuiSession(params)
  },
  terminalLaunchSpec({ binaryPath, cwd, externalSessionId, appVersion, skipPermissions, isEmptySession, model, thoughtLevel, toolEnv }) {
    const resumeExisting = !isEmptySession || hasClaudeSessionFileSync(externalSessionId, cwd)
    return {
      file: binaryPath,
      args: [
        resumeExisting ? '--resume' : '--session-id',
        externalSessionId,
        ...(skipPermissions ? ['--dangerously-skip-permissions'] : []),
        ...(model && model !== 'default' ? ['--model', model] : []),
        ...(thoughtLevel ? ['--effort', thoughtLevel] : [])
      ],
      env: withExternalToolEnv(externalAgentTerminalEnv(appVersion), toolEnv)
    }
  },
  loginLaunchSpec({ binaryPath, appVersion }) {
    return { file: binaryPath, args: ['auth', 'login'], env: externalAgentTerminalEnv(appVersion) }
  }
}
