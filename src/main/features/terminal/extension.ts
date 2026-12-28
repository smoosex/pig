/** Deferred tools for the same terminal tabs the user sees; shell and control state stay in main. */
import { defineTool, type ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { terminalAgentHost, type TerminalToolResult } from './agent-host'
import { TERMINAL_NAMESPACE, TERMINAL_TOOL_SPECS } from './tools-spec'
import { listPigServer } from '../servers'

function host() {
  const found = terminalAgentHost()
  if (!found) throw new Error('The built-in terminal is unavailable in this host')
  return found
}

function result(value: TerminalToolResult) {
  return { content: [{ type: 'text' as const, text: value.text }], details: undefined }
}

const shared = { exposure: 'deferred' as const, namespace: TERMINAL_NAMESPACE }

export default function terminalExtension(pi: ExtensionAPI) {
  const sessionId = (ctx: { sessionManager: { getSessionId(): string } }) => ctx.sessionManager.getSessionId()
  listPigServer(pi, TERMINAL_NAMESPACE)
  const endTurn = (_event: unknown, ctx: Parameters<typeof sessionId>[0]) => terminalAgentHost()?.onAgentEnd(sessionId(ctx))
  pi.on('agent_end', endTurn)
  pi.on('agent_settled', endTurn)

  for (const spec of TERMINAL_TOOL_SPECS) {
    pi.registerTool(
      defineTool({
        ...shared,
        name: spec.name,
        label: spec.label,
        description: spec.description,
        parameters: spec.parameters,
        async execute(_id, params, signal, _update, ctx) {
          return result(await spec.run(params, { host: host(), sessionId: sessionId(ctx), signal }))
        }
      })
    )
  }

  // Resource reload also emits shutdown; the controller only releases sessions no longer live.
  pi.on('session_shutdown', async (_event, ctx) => {
    terminalAgentHost()?.sessionClosed(sessionId(ctx))
  })
}
