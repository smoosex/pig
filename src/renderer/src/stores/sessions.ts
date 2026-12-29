import { create } from 'zustand'
import { createCatalogSlice } from './sessions/catalog-slice'
import { createConversationSlice } from './sessions/conversation-slice'
import { createTabsSlice } from './sessions/tabs-slice'
import { useSettingsStore } from './settings'
import { useComposerDraftsStore } from './composer-drafts'
import { useSubagentStore } from './subagents'
import { useProcessStore } from './processes'
import { bindExternalAgentTabBridge, useExternalAgentsStore } from './external-agents'
import { api } from '../ipc/api'
import type { SessionsStore } from './sessions/types'
import { toolTabMemberships } from './sessions/tab-order'
import { useSplitLayoutStore } from './split-layout'
import { failureMessage } from '../lib/ipc-error'

export type { ProjectGroup, SessionMeta, WorktreeGroup } from '../ipc/api'
export type { RuntimeState, OpenTab, SessionsStore } from './sessions/types'

/** One store, composed by responsibility so cross-slice updates remain atomic. */
export const useSessionsStore = create<SessionsStore>((...args) => ({
  ...createCatalogSlice(...args),
  ...createConversationSlice(...args),
  ...createTabsSlice(...args)
}))

bindExternalAgentTabBridge(
  (tabId, patch) => useSessionsStore.getState().updateExternalAgentTab(tabId, patch),
  () => useSessionsStore.getState().activeTabId
)

// Placeholder tab titles are stored strings, so a language switch has to rewrite them; every other
// title comes from the session and is language-independent.
useSettingsStore.subscribe((state, previous) => {
  if (state.locale !== previous.locale) useSessionsStore.getState().relabelTabs()
})

// Every path that brings a session to the front (sidebar, tab strip, restore, close fallback) ends
// here, so the unread mark is cleared in one place rather than in each of them.
useSessionsStore.subscribe((state) => {
  const sessionId = selectActiveSessionId(state)
  if (sessionId && state.runtime[sessionId]?.unread) state.markRead(sessionId)
})

// A promotion can still be waiting for its editor to mount when the user leaves the tab.
useSessionsStore.subscribe((state, previous) => {
  if (previous.activeTabId && state.activeTabId !== previous.activeTabId) {
    useComposerDraftsStore.getState().takePromotionFocus(previous.activeTabId)
  }
})

// Browser tabs own native resources and session tabs own per-session subagent/process caches
// even when a project removal or restore bypasses closeTab.
useSessionsStore.subscribe((state, previous) => {
  if (state.openTabs === previous.openTabs) return
  const remaining = new Set(state.openTabs.map((tab) => tab.id))
  for (const tab of previous.openTabs) {
    if (remaining.has(tab.id)) continue
    if (tab.kind === 'browser') {
      void api.browser.close(tab.id).catch((error: unknown) => {
        useSessionsStore.setState({ workspaceError: failureMessage(error) })
      })
    } else if (tab.kind === 'project') {
      useSubagentStore.getState().clearSession(tab.id)
      useProcessStore.getState().clearSession(tab.id)
    } else if (tab.kind === 'external-agent') {
      useExternalAgentsStore.getState().disposeSession(tab.id)
    }
  }
})

// Main records which browser, terminal, and pinned (non-preview) file tabs are open. Nothing is written
// until the restore has merged the saved list, so an early tab cannot replace it; the first write after
// that also drops what did not come back, such as a tab of a worktree since deleted.
let savedToolTabs: string | null = null
let lastToolTabsError: string | null = null
useSessionsStore.subscribe((state, previous) => {
  if (!state.workspaceRestoreReady || (state.openTabs === previous.openTabs && savedToolTabs !== null)) return
  const tabs = toolTabMemberships(state.openTabs)
  const signature = JSON.stringify(tabs)
  if (signature === savedToolTabs) return
  savedToolTabs = signature
  void api.saveOpenToolTabs(tabs).then(
    () => {
      if (lastToolTabsError && useSessionsStore.getState().workspaceError === lastToolTabsError) {
        useSessionsStore.setState({ workspaceError: null })
      }
      lastToolTabsError = null
    },
    (error: unknown) => {
      const message = failureMessage(error)
      lastToolTabsError = message
      useSessionsStore.setState({ workspaceError: message })
    }
  )
})

// The split groups come back too; the same restore gate applies, and the write after it carries whatever
// the restore put on screen.
let savedSplit: string | null = null
let lastSplitError: string | null = null
function saveSplitLayout(): void {
  if (!useSessionsStore.getState().workspaceRestoreReady) return
  const layouts = useSplitLayoutStore.getState().groups.map(({ root, activePaneId }) => ({ root, activePaneId }))
  const signature = JSON.stringify(layouts)
  if (signature === savedSplit) return
  savedSplit = signature
  void api.saveOpenSplitLayouts(layouts).then(
    () => {
      if (lastSplitError && useSessionsStore.getState().workspaceError === lastSplitError) {
        useSessionsStore.setState({ workspaceError: null })
      }
      lastSplitError = null
    },
    (error: unknown) => {
      const message = failureMessage(error)
      lastSplitError = message
      useSessionsStore.setState({ workspaceError: message })
    }
  )
}
useSplitLayoutStore.subscribe((state, previous) => {
  if (state.groups !== previous.groups) saveSplitLayout()
})
useSessionsStore.subscribe((state, previous) => {
  if (state.workspaceRestoreReady && !previous.workspaceRestoreReady) saveSplitLayout()
})

/**
 * The session behind the active tab. A diff or file tab holds the strip without owning a session, so
 * anything that prompts, streams, or reads runtime state asks for this rather than the raw tab id.
 */
export function selectActiveSessionId(state: SessionsStore): string | null {
  const tab = state.openTabs.find((item) => item.id === state.activeTabId)
  return tab?.kind === 'project' ? tab.id : null
}

/** The worktree holding the active session: the same tab the id above comes from, projected to cwd. */
export function selectActiveSessionCwd(state: SessionsStore): string | null {
  const tab = state.openTabs.find((item) => item.id === state.activeTabId)
  return tab?.kind === 'project' ? tab.cwd : null
}
