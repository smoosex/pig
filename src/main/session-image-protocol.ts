/**
 * The `pig-image` scheme serves images persisted in session entries.
 *
 * Registering it as a standard, secure scheme lets the renderer load `pig-image` URLs like any
 * other subresource, so the browser only loads the images it renders.
 */
import { protocol, type CustomScheme } from 'electron'
import { parseKanbanImageUrl } from '../shared/kanban'
import { SESSION_IMAGE_SCHEME } from '../shared/session-images'

/** Register before app ready; `corsEnabled` lets `file://` renderers fetch and copy images. */
export const sessionImageScheme: CustomScheme = {
  scheme: SESSION_IMAGE_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
}

let handlersPromise: Promise<{
  kanbanImageResponse: typeof import('./features/kanban/service').kanbanImageResponse
  sessionImageResponse: typeof import('./pi/session-images').sessionImageResponse
  sessionEntryLookup: typeof import('./pi/session-registry').sessionEntryLookup
}> | null = null

function loadHandlers() {
  handlersPromise ??= Promise.all([
    import('./features/kanban/service'),
    import('./pi/session-images'),
    import('./pi/session-registry')
  ]).then(([kanban, images, registry]) => ({
    kanbanImageResponse: kanban.kanbanImageResponse,
    sessionImageResponse: images.sessionImageResponse,
    sessionEntryLookup: registry.sessionEntryLookup
  }))
  return handlersPromise
}

export function handleSessionImages(): void {
  protocol.handle(SESSION_IMAGE_SCHEME, async (request) => {
    const handlers = await loadHandlers()
    return parseKanbanImageUrl(request.url)
      ? handlers.kanbanImageResponse(request.url)
      : handlers.sessionImageResponse(request.url, handlers.sessionEntryLookup)
  })
}
