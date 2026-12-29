import { registerSessionIpc } from './session'
import { registerBookmarksIpc } from './bookmarks'
import { registerProjectIpc } from './projects'
import { registerSettingsIpc } from './settings'
import { registerSystemIpc } from './system'
import { registerWindowIpc } from './window'
import { registerDiffIpc } from './diff'
import { registerFilesIpc } from './files'
import { registerFeatureIpc } from './features'
import { registerPersonaIpc } from './persona'
import { registerConversationFeaturesIpc } from './conversation-features'
import { registerMcpIpc } from './mcp'
import { registerModelIpc } from './models'
import { registerSkillsIpc } from './skills'
import { registerSubagentIpc } from './subagents'
import { registerBrowserIpc } from './browser'
import { registerTerminalIpc } from './terminal'
import { registerExternalAgentsIpc } from './external-agents'
import { registerRemoteIpc } from './remote'
import { registerVoiceIpc } from './voice'
import { registerUpdaterIpc } from './updater'
import { getLive } from '../pi/session-registry'
import { getRegisteredExternalAgentHost } from '../external-agents/lifecycle'
import { sessionPermission } from '../permissions/store'
import { parseExternalAgentTabId } from '../../shared/tab-ids'
import { registerProcessIpc } from './processes'
import { registerPermissionsIpc } from './permissions'
import { registerSessionAgentIpc } from './session-agent'
import { registerBotIpc } from './bot'
import { registerKanbanIpc } from './kanban'
import { registerProjectSpacesIpc } from './project-spaces'
import { registerWidgetHost } from '../features/widgets/service'

export function registerIpc(): void {
  registerProjectIpc()
  registerProjectSpacesIpc()
  registerSessionIpc()
  registerBookmarksIpc()
  registerKanbanIpc()
  registerSessionAgentIpc()
  registerBotIpc()
  registerSystemIpc()
  registerWindowIpc()
  registerDiffIpc()
  registerFilesIpc()
  registerFeatureIpc()
  registerPersonaIpc()
  registerConversationFeaturesIpc()
  registerMcpIpc()
  registerModelIpc()
  registerSkillsIpc()
  const sessions = {
    sessionWindow: (id: string) => getLive(id)?.win,
    isSessionLive: (id: string) => getLive(id) !== undefined,
    sessionInstance: (id: string) => getLive(id)?.agentSession.sessionManager
  }
  const workspaceSessions = {
    sessionWindow: (id: string) =>
      getLive(id)?.win ?? getRegisteredExternalAgentHost()?.getWorkspaceSession(id)?.win,
    isSessionLive: (id: string) =>
      getLive(id) !== undefined || getRegisteredExternalAgentHost()?.getWorkspaceSession(id) !== undefined,
    sessionScope: (id: string) =>
      getLive(id)?.cwd ?? getRegisteredExternalAgentHost()?.getWorkspaceSession(id)?.cwd,
    // External sessions always run Pig's explicit upload approval card (never Pi's full-access bypass).
    permissionMode: (id: string) =>
      parseExternalAgentTabId(id) ? ('default' as const) : sessionPermission(id).mode
  }
  registerSubagentIpc(getLive)
  registerSettingsIpc(sessions)
  registerWidgetHost(sessions)
  registerTerminalIpc(workspaceSessions)
  registerExternalAgentsIpc()
  registerRemoteIpc()
  registerVoiceIpc()
  registerUpdaterIpc()
  registerBrowserIpc(workspaceSessions)
  registerProcessIpc()
  registerPermissionsIpc()
}
