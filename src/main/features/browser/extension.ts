/**
 * Pig browser extension: lets the agent read the same built-in browser tabs the user sees.
 *
 * Tools only forward to Pig's controller (see pig-browser-host); pages, windows and session control
 * live in main. Read and interact with the same page; arbitrary JS and arbitrary network requests are not tools.
 */
import { defineTool, type ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { browserAgentHost, type BrowserToolResult } from './agent-host'
import { BROWSER_NAMESPACE, BROWSER_TOOL_SPECS } from './tools-spec'
import { listPigServer } from '../servers'

function host() {
  const found = browserAgentHost()
  if (!found) throw new Error('The built-in browser is unavailable in this host')
  return found
}

function toolResult(result: BrowserToolResult) {
  return {
    content: [
      { type: 'text' as const, text: result.text },
      ...(result.image ? [{ type: 'image' as const, data: result.image.data, mimeType: result.image.mimeType }] : [])
    ],
    details: undefined
  }
}

// Deferred like an MCP server: the model finds these through tool search instead of paying for
// their schemas on every request, and the namespace groups them in listings.
const shared = { exposure: 'deferred' as const, namespace: BROWSER_NAMESPACE }

export default function browserExtension(pi: ExtensionAPI) {
  const sessionId = (ctx: { sessionManager: { getSessionId(): string } }) => ctx.sessionManager.getSessionId()
  listPigServer(pi, BROWSER_NAMESPACE)
  const onAgentEnd = (_event: unknown, ctx: { sessionManager: { getSessionId(): string } }) => {
    browserAgentHost()?.onAgentEnd?.(sessionId(ctx))
  }
  pi.on('agent_end', onAgentEnd)
  pi.on('agent_settled', onAgentEnd)

  for (const spec of BROWSER_TOOL_SPECS) {
    pi.registerTool(
      defineTool({
        ...shared,
        name: spec.name,
        label: spec.label,
        description: spec.description,
        parameters: spec.parameters,
        async execute(_id, params, signal, _onUpdate, ctx) {
          return toolResult(
            await spec.run(params, {
              host: host(),
              sessionId: sessionId(ctx),
              signal,
              getUploadContext: () => ({ cwd: ctx.cwd, ui: ctx.hasUI ? ctx.ui : undefined })
            })
          )
        }
      })
    )
  }
}
