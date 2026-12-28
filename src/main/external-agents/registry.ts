/** Central registry of built-in external CLI agent providers (`agy`, `codex`, `claude`). */
import type { ExternalAgentProviderId } from '../../shared/external-agents'
import { agyProvider } from './providers/agy'
import { claudeProvider } from './providers/claude'
import { codexProvider } from './providers/codex'
import type { ExternalAgentProvider } from './types'

const PROVIDERS: readonly ExternalAgentProvider[] = [agyProvider, codexProvider, claudeProvider]

const BY_ID = new Map<ExternalAgentProviderId, ExternalAgentProvider>(
  PROVIDERS.map((provider) => [provider.id, provider])
)

export function listExternalAgentProviders(): readonly ExternalAgentProvider[] {
  return PROVIDERS
}

export function getExternalAgentProvider(id: ExternalAgentProviderId): ExternalAgentProvider {
  const provider = BY_ID.get(id)
  if (!provider) throw new Error(`Unknown external agent provider: ${id}`)
  return provider
}
