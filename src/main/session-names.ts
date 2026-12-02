import { sendToAllWindows } from './ipc/send'
import { onSessionNamesResolved } from './pi/session-loader'

/**
 * A session's name can sit megabytes past the prefix its listing reads, so it is found after that
 * listing was answered. Every window that already rendered the row gets the name as soon as it is
 * known; a session no window lists is simply ignored there.
 */
export function forwardSessionNames(): void {
  onSessionNamesResolved((updates) => {
    sendToAllWindows('session:names', updates)
  })
}
