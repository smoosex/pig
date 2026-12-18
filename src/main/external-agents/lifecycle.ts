/** Quit checks must not load external-agent IPC or Electron modules when never registered. */
let runningCount: () => number = () => 0

export function registerExternalAgentRunningCheck(handler: () => number): void {
  runningCount = handler
}

export function runningExternalAgentCount(): number {
  return runningCount()
}
