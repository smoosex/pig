/** Jiti-loaded `pig-gen-ui` tools share main's session-scoped Generative UI service through this registry. */
import type { GenUiAgentHost } from '../../shared/gen-ui'

const key = Symbol.for('pig:gen-ui-agent-host')
type Slot = Record<symbol, GenUiAgentHost | undefined>

export function registerGenUiAgentHost(host: GenUiAgentHost): void {
  ;(globalThis as Slot)[key] = host
}

export function genUiAgentHost(): GenUiAgentHost | undefined {
  return (globalThis as Slot)[key]
}
