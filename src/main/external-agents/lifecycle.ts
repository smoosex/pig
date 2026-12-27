/** Quit checks and Bot delegation lookup must not load external-agent IPC or Electron modules when never registered. */
import type { ExternalAgentHost } from './host'

let runningCount: () => number = () => 0
let hostInstance: ExternalAgentHost | undefined

export function registerExternalAgentRunningCheck(handler: () => number): void {
  runningCount = handler
}

export function runningExternalAgentCount(): number {
  return runningCount()
}

export function registerExternalAgentHost(host: ExternalAgentHost | undefined): void {
  hostInstance = host
}

export function getRegisteredExternalAgentHost(): ExternalAgentHost | undefined {
  return hostInstance
}
