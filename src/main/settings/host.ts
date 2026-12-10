/** Shared allowlisted configuration host used by the inline settings extension and permission display. */
import type { SettingsAgentHost } from '../../shared/settings'

let currentHost: SettingsAgentHost | undefined

export function registerSettingsAgentHost(host: SettingsAgentHost | undefined): void {
  currentHost = host
}

export function settingsAgentHost(): SettingsAgentHost | undefined {
  return currentHost
}
