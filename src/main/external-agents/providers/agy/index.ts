/**
 * Official Antigravity (`agy`) external agent provider.
 * Uses only public `agy acp` (ACP JSON-RPC over stdio), `agy --resume <id>` / `agy login` (PTY),
 * and `agy --version` / `agy mcp list` (read-only CLI). Never touches internal credentials or state.
 */
import { createAcpProvider } from '../../transports/acp-session'
import { inspectAgyEnvironment } from './env'

export const agyProvider = createAcpProvider({
  id: 'agy',
  name: 'Antigravity',
  description: 'Google Antigravity CLI (agy)',
  defaultBinaryName: 'agy',
  capabilities: {
    gui: true,
    terminal: true,
    images: true,
    fileContext: true,
    slashCommands: true,
    usage: true,
    listHistory: true,
    environmentInfo: true,
    skipPermissions: true
  },
  acpArgs: (skip) => (skip ? ['acp', '--dangerously-skip-permissions'] : ['acp']),
  terminalArgs: (sessionId, skip) =>
    skip ? ['--resume', sessionId, '--dangerously-skip-permissions'] : ['--resume', sessionId],
  loginArgs: ['login'],
  inspectEnvironment: inspectAgyEnvironment
})
