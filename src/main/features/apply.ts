/** UI and Agent configuration writes share cancellation, notifications and idle application. */
import { sendToAllWindows } from '../ipc/send'
import { notifyPersonaControlsChanged } from './persona/controls'
import { refreshConversationFeatures } from '../pi/session-registry'

export async function applyConversationFeatures(): Promise<void> {
  notifyPersonaControlsChanged()
  sendToAllWindows('conversation-features:changed')
  await refreshConversationFeatures()
}
