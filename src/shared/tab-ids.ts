import { isExternalAgentProviderId, type ExternalAgentProviderId } from './external-agents'

/** Changes tabs are persisted by main and restored by the renderer using the same opaque id. */
export function changesTabId(cwd: string): string {
  return `diff:${cwd}`
}

/** One file tab per worktree and path: two worktrees hold a `src/main.ts` each, and they are not the same. */
export function fileTabId(cwd: string, path: string): string {
  return `file:${cwd}\u0000${path}`
}

export const EXTERNAL_AGENT_SESSION_ID_PATTERN = /^[a-zA-Z0-9._-]{1,160}$/

/** Namespaced tab id for external CLI agent sessions, preventing cross-provider ID collisions. */
export function externalAgentTabId(provider: ExternalAgentProviderId, externalSessionId: string): string {
  return `ext:${provider}:${externalSessionId}`
}

/** Transient tab id for an out-of-workspace plan/document created or referenced by an external agent session. */
export function externalArtifactTabId(sourceTabId: string, absolutePath: string): string {
  return `ext-doc:${sourceTabId}\u0000${absolutePath}`
}

export function parseExternalAgentTabId(
  id: string
): { provider: ExternalAgentProviderId; externalSessionId: string } | null {
  if (!id.startsWith('ext:')) return null
  const sep = id.indexOf(':', 4)
  if (sep <= 4) return null
  const provider = id.slice(4, sep)
  const externalSessionId = id.slice(sep + 1)
  if (!isExternalAgentProviderId(provider) || !EXTERNAL_AGENT_SESSION_ID_PATTERN.test(externalSessionId)) {
    return null
  }
  return { provider, externalSessionId }
}
