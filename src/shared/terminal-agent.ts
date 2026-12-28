/** Window-owned tab requests and live control state for the built-in terminal plugin. */
export interface TerminalAgentState {
  terminalId: string
  agentSessionId: string | null
  /** A retained claim is idle between turns until a terminal tool uses it again. */
  agentActive: boolean
  agentControlMode?: 'agent' | 'user'
}

/** Main asks the owning window to create, activate or remove a tab; the answer echoes the exact id. */
export type TerminalAgentOpenRequest = { requestId: string; sessionId: string } & (
  | { action?: 'open'; cwd?: string }
  | { action: 'activate' | 'close'; terminalId: string }
)

export type TerminalAgentOpenAnswer = { terminalId: string } | { error: string }

export interface TerminalAgentApi {
  getAgentState(terminalId: string): Promise<TerminalAgentState>
  setAgentControl(terminalId: string, expectedSessionId: string, mode: 'agent' | 'user'): Promise<void>
  releaseAgent(terminalId: string, expectedSessionId: string): Promise<void>
  answerAgentOpen(requestId: string, result: TerminalAgentOpenAnswer): Promise<void>
  onAgentOpenRequest(listener: (request: TerminalAgentOpenRequest) => void): () => void
  onAgentState(listener: (state: TerminalAgentState) => void): () => void
}
