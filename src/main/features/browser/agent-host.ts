/**
 * Shared registry between the inline browser extension and Pig's browser controller in main.
 */
import type { ExtensionUIContext } from '@earendil-works/pi-coding-agent'
import type { BrowserInteraction } from './agent-interaction'

export interface BrowserToolResult {
  text: string
  image?: { data: string; mimeType: string }
}

export const USER_CONTROL_STOP_MESSAGE = [
  'Control of this browser tab was taken over by the user, so browser actions are paused.',
  'This is a hard stop, not an obstacle to route around — do NOT retry, do NOT call browser_switch or browser_open to take control back or open a replacement tab on your own.',
  'Stop immediately and tell the user they are in control and can click "Return to agent" in the browser bar when ready for you to resume.'
].join('\n')

export type BrowserHistoryAction = 'back' | 'forward' | 'reload'
export interface BrowserWaitOptions {
  ref?: string
  selector?: string
  state?: 'visible' | 'hidden' | 'attached' | 'detached'
  timeout?: number
}

export interface BrowserSnapshotOptions {
  scope?: 'viewport' | 'full'
  ref?: string
  selector?: string
}

export interface BrowserNetworkCaptureOptions {
  urlIncludes?: string
  resourceTypes?: string[]
}
export type BrowserNetworkCaptureAction = 'start' | 'stop' | 'clear'

/** The SDK tool context stays in main; only the approval select and workspace are needed. */
export interface BrowserUploadContext {
  cwd: string
  ui?: Pick<ExtensionUIContext, 'select'>
}

export interface BrowserAgentHost {
  tabs(sessionId: string): Promise<BrowserToolResult>
  open(sessionId: string, options: { browserId?: string; url?: string }, signal?: AbortSignal): Promise<BrowserToolResult>
  navigate(sessionId: string, url: string, signal?: AbortSignal): Promise<BrowserToolResult>
  history(sessionId: string, action: BrowserHistoryAction, signal?: AbortSignal): Promise<BrowserToolResult>
  snapshot(sessionId: string, signal?: AbortSignal, options?: BrowserSnapshotOptions): Promise<BrowserToolResult>
  screenshot(sessionId: string, signal?: AbortSignal): Promise<BrowserToolResult>
  console(sessionId: string, errorsOnly: boolean): Promise<BrowserToolResult>
  annotations(sessionId: string): Promise<BrowserToolResult>
  interact(sessionId: string, request: BrowserInteraction, signal?: AbortSignal): Promise<BrowserToolResult>
  wait(sessionId: string, options: BrowserWaitOptions, signal?: AbortSignal): Promise<BrowserToolResult>
  switchTab(sessionId: string, browserId: string, activate: boolean, signal?: AbortSignal): Promise<BrowserToolResult>
  release(sessionId: string): Promise<BrowserToolResult>
  close(sessionId: string, signal?: AbortSignal): Promise<BrowserToolResult>
  network(sessionId: string, errorsOnly: boolean): Promise<BrowserToolResult>
  networkCapture(sessionId: string, action: BrowserNetworkCaptureAction, options: BrowserNetworkCaptureOptions, signal?: AbortSignal): Promise<BrowserToolResult>
  networkRequests(sessionId: string, errorsOnly: boolean): Promise<BrowserToolResult>
  networkDetail(sessionId: string, requestId: string): Promise<BrowserToolResult>
  upload(sessionId: string, ref: string, files: readonly string[], context: BrowserUploadContext, signal?: AbortSignal): Promise<BrowserToolResult>
  /** Called when a session's agent run finishes or settles, clearing active in-page overlay unless user-paused. */
  onAgentEnd?(sessionId: string): void
}

// Session teardown must end opt-in capture even if the plugin is disabled or the tab stays open.
let releaseSessionControl: ((sessionId: string) => void) | undefined
export function registerBrowserSessionCleanup(cleanup: (sessionId: string) => void): void {
  releaseSessionControl = cleanup
}
export function closeSessionBrowserControl(sessionId: string): void {
  releaseSessionControl?.(sessionId)
}

let currentHost: BrowserAgentHost | undefined

export function registerBrowserAgentHost(host: BrowserAgentHost | undefined): void {
  currentHost = host
}

export function browserAgentHost(): BrowserAgentHost | undefined {
  return currentHost
}
