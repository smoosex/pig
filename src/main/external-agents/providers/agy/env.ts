/**
 * Read-only environment inspection for Antigravity (`agy`) using only official public CLI commands.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { ExternalAgentEnvironmentInfo, ExternalAgentMcpServerInfo } from '../../../../shared/external-agents'
import { sanitizedExternalEnv } from '../../binary'

const execFileAsync = promisify(execFile)

/** Parses the tabular output of `agy mcp list` (`NAME  TYPE  STATUS  COMMAND/URL`). */
export function parseAgyMcpListOutput(stdout: string): ExternalAgentMcpServerInfo[] {
  const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (lines.length === 0) return []
  const servers: ExternalAgentMcpServerInfo[] = []
  for (const line of lines) {
    if (/^NAME\s+TYPE\s+STATUS/i.test(line)) continue
    if (/^no\s+mcp\s+servers/i.test(line)) continue
    const match = /^(\S+)\s+(\S+)\s+(\S+)\s+(.+)$/.exec(line)
    if (!match) continue
    servers.push({
      name: match[1],
      type: match[2],
      status: match[3],
      target: match[4].trim()
    })
  }
  return servers
}

export async function inspectAgyEnvironment(binaryPath: string): Promise<ExternalAgentEnvironmentInfo> {
  try {
    const { stdout } = await execFileAsync(binaryPath, ['mcp', 'list'], {
      timeout: 8_000,
      env: sanitizedExternalEnv(),
      windowsHide: true
    })
    return { provider: 'agy', mcpServers: parseAgyMcpListOutput(stdout) }
  } catch (error) {
    return {
      provider: 'agy',
      mcpServers: [],
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
