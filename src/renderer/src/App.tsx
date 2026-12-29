import { Activity, createElement, lazy, memo, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { PanelLeft, PanelRight, RotateCw } from 'lucide-react'
import { toast } from 'sonner'
import { useIsPresent } from 'motion/react'
import { useSessionsStore, selectActiveSessionId } from './stores/sessions'
import { isSessionEmpty } from './chat/session-empty'
import { useDiffStore } from './stores/diff'
import { useFilesStore } from './stores/files'
import { useT } from './hooks/useT'
import { useFloatingSidebar } from './hooks/useFloatingSidebar'
import { useEventBridge } from './hooks/useEventBridge'
import { useSessionNames } from './hooks/useSessionNames'
import { useWorktreeDeletions } from './hooks/useWorktreeDeletions'
import { useBrowserAgentRequests } from './hooks/useBrowserAgentRequests'
import { useTerminalAgentRequests } from './hooks/useTerminalAgentRequests'
import { useSessionAgentRequests } from './hooks/useSessionAgentRequests'
import { api } from './ipc/api'
import { openNotifiedSession } from './chat/notification-navigation'
import { visibleNotificationSessions } from './chat/notification-visibility'
import { SystemPluginUI } from './components/SystemPluginUI'
import { SubagentCloseConfirm } from './components/subagents/SubagentCloseConfirm'
import { useSubagentStore } from './stores/subagents'
import { QuitConfirm } from './components/QuitConfirm'
import { ExtensionUI } from './components/ExtensionUI'
import { useToolSettingsStore } from './stores/tool-settings'
import { useSessionWindows } from './hooks/useSessionWindows'
import { useModelCatalog } from './hooks/useModelCatalog'
import { useModelCatalogStore } from './stores/model-catalog'
import { Alert, AlertAction, AlertDescription, AlertTitle } from './components/ui/alert'
import { Button } from './components/ui/button'
import { ShortcutKbd } from './components/ShortcutKbd'
import { Empty, EmptyDescription } from './components/ui/empty'
import { StageTooltip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip'
import { Sidebar } from './components/Sidebar'
import { useDreamStore } from './stores/dream'
import { registerKanbanStageBridge, useBotStore } from './stores/bot'
import { usePersonaMoodStore } from './stores/persona-mood'
import { useWidgetStore } from './stores/widgets'
import { useComposerDraftsStore } from './stores/composer-drafts'
import { useKanbanStore } from './stores/kanban'
import { useExternalAgentsStore } from './stores/external-agents'
import { StageSwitcher } from './components/StageSwitcher'
import { BotPage, type BotWorkspaceJumpOptions } from './components/bot/BotPage'
import { BotPeekBubble } from './components/bot/BotPeekBubble'
import { WindowControls } from './components/WindowControls'
import { EmptyProjectsView } from './components/EmptyProjectsView'
import { resolveAutoOpenOnboarding } from './lib/onboarding'
import { KanbanPage } from './components/kanban/KanbanPage'
import type { KanbanCardCallbacks } from './components/kanban/KanbanCard'
import { useSidebarPreferences } from './components/sidebar/use-sidebar-preferences'
import { useSpaceWorkspaceSync } from './components/sidebar/use-space-workspace-sync'
import { glassOrbIconButton, glassOrbSlot } from './components/sidebar/sidebar-surface'
import type { KanbanIssue, SidebarTab } from '../../shared/api'
import { NewTabButton, TabBar, newStripSession } from './components/TabBar'
import { halfSwitch, stripSlots, visibleTabsFor } from './components/tab-strip'
import { isStandaloneTab } from './stores/sessions/tab-order'
import type { OpenTab } from './stores/sessions'
import { ChatView } from './components/ChatView'
import { ReplyBookmarks } from './components/ReplyBookmarks'
import { WorkspacePanel } from './components/panel/WorkspacePanel'
import { WorkspaceLayout } from './components/WorkspaceLayout'
import { Composer } from './components/Composer'
import { ProjectSessionHome } from './components/ProjectSessionHome'
import { SessionGreeting } from './components/SessionGreeting'
import { subscribeSettingsChanges, useSettingsStore } from './stores/settings'
import { subscribeUpdaterEvents } from './stores/updater'
import { applyDocumentTheme } from './lib/theme'
import type { AppStage } from './lib/radial-reveal'
import { prewarmHighlighter } from './lib/highlight'
import { captureStartupBlueprint } from './lib/startup-blueprint'
import { cn } from './lib/utils'
import { TITLEBAR_LEADING_INSET, TITLEBAR_TRAILING_INSET } from './lib/platform'
import { instantPress } from './lib/instant-press'
import { eventAccelerator, isComposingKey, isShortcutRecording, isTerminalShellChord, shortcutBindings } from './lib/shortcuts'
import { findShortcut, HOST_SHORTCUT_ACTIONS, TAB_SELECT_ACTIONS, type HostShortcutAction } from '../../shared/shortcuts'
import { failureMessage } from './lib/ipc-error'

import { useSplitLayoutStore, allPanes, collectPaneNodes, groupOfTab, paneOfTab, type PaneNode } from './stores/split-layout'
import {
  getExternalAgentPane,
  isExternalAgentPaneSettled,
  loadExternalAgentPane,
  subscribeExternalAgentPane
} from './components/external-agents/pane-loader'
import { SplitPaneContainer } from './components/chat/SplitPaneContainer'

// Heavy tab kinds and secondary surfaces load on first open to keep cold-start JS parsing lean.
const FileView = lazy(() => import('./components/files/FileView'))
const TerminalPanel = lazy(() => import('./components/terminal/TerminalPanel'))
const BrowserPanel = lazy(() => import('./components/browser/BrowserPanel').then((m) => ({ default: m.BrowserPanel })))
const ChangesView = lazy(() => import('./components/diff/ChangesView').then((m) => ({ default: m.ChangesView })))
const TurnDiffPanel = lazy(() => import('./components/diff/TurnDiffPanel').then((m) => ({ default: m.TurnDiffPanel })))
const ExternalDocView = lazy(() => import('./components/external-agents/ExternalDocView'))

function ExternalAgentPaneHost({ tab, active }: { tab: OpenTab; active: boolean }) {
  const Pane = useSyncExternalStore(subscribeExternalAgentPane, getExternalAgentPane)
  useEffect(() => {
    if (!Pane) void loadExternalAgentPane().catch(() => {})
  }, [Pane])
  return Pane ? <Pane tab={tab} active={active} /> : null
}
// Resolve full-page chunks outside React.lazy so opening or cold-start reveal never commits a blank Suspense frame.
function createModuleLoader<T>(load: () => Promise<T>) {
  let resolved: T | null = null
  let inflight: Promise<T> | null = null
  return {
    current: () => resolved,
    load: (): Promise<T> => {
      if (resolved) return Promise.resolve(resolved)
      if (!inflight) {
        inflight = load()
          .then((mod) => {
            resolved = mod
            return mod
          })
          .catch((error) => {
            inflight = null
            throw error
          })
      }
      return inflight
    }
  }
}

type SettingsPageComponent = typeof import('./components/settings/SettingsPage').SettingsPage
type OnboardingPageComponent = typeof import('./components/onboarding/OnboardingPage').OnboardingPage
const settingsPageLoader = createModuleLoader<SettingsPageComponent>(() =>
  import('./components/settings/SettingsPage').then((m) => m.SettingsPage)
)
const onboardingPageLoader = createModuleLoader<OnboardingPageComponent>(() =>
  import('./components/onboarding/OnboardingPage').then((m) => m.OnboardingPage)
)
const preloadSettingsPage = () => {
  void settingsPageLoader.load().catch(() => {})
}
const KanbanIssueDialog = lazy(() => import('./components/kanban/KanbanIssueDialog').then((m) => ({ default: m.KanbanIssueDialog })))
const DreamDialogHost = lazy(() => import('./components/settings/DreamSettings').then((m) => ({ default: m.DreamDialogHost })))
const SubagentTranscriptDialog = lazy(() =>
  import('./components/subagents/SubagentTranscriptDialog').then((m) => ({ default: m.SubagentTranscriptDialog }))
)
const ProjectPickerDialog = lazy(() =>
  import('./components/projects/ProjectPickerDialog').then((m) => ({ default: m.ProjectPickerDialog }))
)
const MoveProjectDialog = lazy(() =>
  import('./components/projects/MoveProjectDialog').then((m) => ({ default: m.MoveProjectDialog }))
)

function DreamDialogGate() {
  const open = useDreamStore((s) => s.open)
  if (!open) return null
  return (
    <Suspense fallback={null}>
      <DreamDialogHost />
    </Suspense>
  )
}

function SubagentTranscriptDialogGate() {
  const open = useSubagentStore((s) => s.transcript !== null)
  if (!open) return null
  return (
    <Suspense fallback={null}>
      <SubagentTranscriptDialog />
    </Suspense>
  )
}

function ProjectPickerDialogGate() {
  const open = useSessionsStore((s) => s.projectPickerOpen || s.relocateProjectTarget !== null)
  if (!open) return null
  return (
    <Suspense fallback={null}>
      <ProjectPickerDialog />
    </Suspense>
  )
}

function MoveProjectDialogGate() {
  const open = useSessionsStore((s) => s.moveProjectTarget !== null)
  const openDialog = useSessionsStore((s) => s.openMoveProjectDialog)
  useEffect(() => api.onRequestMoveProject?.((requested) => openDialog(requested)), [openDialog])
  if (!open) return null
  return (
    <Suspense fallback={null}>
      <MoveProjectDialog />
    </Suspense>
  )
}

function KanbanIssueDialogGate(props: {
  callbacks: KanbanCardCallbacks
  isBoardVisible: boolean
  onLocateInBoard: (issue: KanbanIssue) => void
  onOpenLinkedSession: (sessionId: string, cwd: string) => void
}) {
  const open = useKanbanStore((s) => s.dialog !== null || s.deleteConfirmNumber !== null)
  if (!open) return null
  return (
    <Suspense fallback={null}>
      <KanbanIssueDialog {...props} />
    </Suspense>
  )
}

/** Keeps blueprint subscriptions (active message count, kanban state, resize) off the root App tree. */
function StartupBlueprintRecorder({
  startupSettled,
  activeTabSettled,
  activeSessionId,
  activeTabId,
  sidebarTab,
  leftCollapsed,
  rightSurfaceOpen,
  settingsOpen,
  botOpen,
  activeSpaceId,
  spaceProjectsCount,
  projectsCount,
  openTabsCount,
  splitGroups
}: {
  startupSettled: boolean
  activeTabSettled: boolean
  activeSessionId: string | null
  activeTabId: string | null
  sidebarTab: SidebarTab
  leftCollapsed: boolean
  rightSurfaceOpen: boolean
  settingsOpen: boolean
  botOpen: boolean
  activeSpaceId: string | undefined
  spaceProjectsCount: number
  projectsCount: number
  openTabsCount: number
  splitGroups: ReturnType<typeof useSplitLayoutStore.getState>['groups']
}) {
  const activeMessageCount = useSessionsStore((s) => {
    if (!activeSessionId) return 0
    const rt = s.runtime[activeSessionId]
    return (rt?.turns.length ?? 0) + (rt?.liveMessages.length ?? 0)
  })
  const pinnedFilesCount = useSessionsStore((s) =>
    s.openTabs.reduce((count, tab) => count + (tab.kind === 'file' && !tab.preview ? 1 : 0), 0)
  )
  const fileViewSignature = useFilesStore((s) => {
    let sig = ''
    for (const [key, doc] of Object.entries(s.documents)) {
      sig += `${key}:${doc.status}:${doc.preview}:${s.sourceViews[key] ? 1 : 0};`
    }
    return sig
  })
  const externalViewSignature = useExternalAgentsStore((s) => {
    let sig = ''
    for (const [id, ext] of Object.entries(s.sessions)) {
      sig += `${id}:${ext.mode}:${ext.state}:${ext.turns.length};`
    }
    return sig
  })
  const kanbanLoaded = useKanbanStore((s) => s.loaded)
  const kanbanItems = useKanbanStore((s) => s.items)
  const kanbanViewMode = useKanbanStore((s) => s.viewMode)
  const kanbanProjectScope = useKanbanStore((s) => s.projectScope)
  const kanbanHiddenStatuses = useKanbanStore((s) => s.hiddenStatuses)
  const surfaceStyle = useSettingsStore((s) => s.surfaceStyle)
  const lastBlueprintJson = useRef('')

  useEffect(() => {
    if (!startupSettled || !activeTabSettled || settingsOpen || botOpen) return
    const flushBlueprint = () => {
      const bp = captureStartupBlueprint(document, {
        leftOpen: !leftCollapsed,
        rightOpen: rightSurfaceOpen
      })
      if (!bp) return
      const json = JSON.stringify(bp)
      if (json === lastBlueprintJson.current) return
      lastBlueprintJson.current = json
      void api.saveStartupBlueprint?.(bp)?.catch(() => {})
    }
    // Wait past the 500ms centered-to-bottom composer glide when the first message is sent.
    let timer = window.setTimeout(flushBlueprint, 600)
    const onResize = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(flushBlueprint, 600)
    }
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushBlueprint()
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('pagehide', flushBlueprint)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('pagehide', flushBlueprint)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [
    startupSettled,
    activeTabSettled,
    activeTabId,
    sidebarTab,
    leftCollapsed,
    rightSurfaceOpen,
    settingsOpen,
    botOpen,
    activeSpaceId,
    spaceProjectsCount,
    projectsCount,
    openTabsCount,
    splitGroups,
    activeMessageCount,
    pinnedFilesCount,
    fileViewSignature,
    externalViewSignature,
    kanbanLoaded,
    kanbanItems,
    kanbanViewMode,
    kanbanProjectScope,
    kanbanHiddenStatuses,
    surfaceStyle
  ])

  return null
}

function ThemeSync() {
  const appearance = useSettingsStore((s) => s.appearance)
  const lightTheme = useSettingsStore((s) => s.lightTheme)
  const darkTheme = useSettingsStore((s) => s.darkTheme)
  const surfaceStyle = useSettingsStore((s) => s.surfaceStyle)

  useLayoutEffect(() => {
    applyDocumentTheme({ appearance, lightTheme, darkTheme, surfaceStyle })
    if (appearance !== 'system') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => applyDocumentTheme({ appearance, lightTheme, darkTheme, surfaceStyle })
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [appearance, lightTheme, darkTheme, surfaceStyle])

  return null
}

function preloadFileView(): void {
  void import('./components/files/FileView').catch(() => {})
}

function HighlighterWarmup() {
  useEffect(() => {
    const idle = requestIdleCallback(() => {
      prewarmHighlighter()
      preloadFileView()
    }, { timeout: 3000 })
    return () => cancelIdleCallback(idle)
  }, [])

  return null
}

function SidebarToggle({ active, onClick }: { active: boolean; onClick: () => void }) {
  const t = useT()
  return (
    <div className={glassOrbSlot}>
      <StageTooltip
        active={active}
        content={
          <TooltipContent>
            {t('app.sidebarLeft')} <ShortcutKbd action="sidebar.toggleLeft" />
          </TooltipContent>
        }
      >
        <button
          type="button"
          className={cn('no-drag', glassOrbIconButton)}
          {...instantPress(onClick)}
          aria-label={t('app.sidebarLeft')}
        >
          <PanelLeft />
        </button>
      </StageTooltip>
    </div>
  )
}

function BrowserTabContent({ tab, active, surfaceVisible }: { tab: OpenTab; active: boolean; surfaceVisible: boolean }) {
  const present = useIsPresent()
  const targetSessionId = useSessionsStore((state) => {
    const realTarget = (id: string | null | undefined) => state.openTabs.find((item) =>
      item.id === id && item.kind === 'project' &&
      (!tab.cwd || item.cwd === tab.cwd)
    )?.id
    // No guessing: the session the browser was opened from, or one the user picked; otherwise none.
    return realTarget(tab.browserTargetSessionId) ?? null
  })
  // A mounted pane is visible even when another split pane owns keyboard focus.
  return (
    <Suspense fallback={null}>
      <BrowserPanel
        browserId={tab.id}
        targetSessionId={targetSessionId}
        active={present && surfaceVisible}
        focused={active && present && surfaceVisible}
        onFocus={() => {
          const layout = useSplitLayoutStore.getState()
          const pane = paneOfTab(layout.groups, tab.id)
          if (pane) layout.setActivePane(pane.id)
          useSessionsStore.getState().setActive(tab.id)
        }}
      />
    </Suspense>
  )
}

function TerminalTabContent({ tab, active }: { tab: OpenTab; active: boolean }) {
  const present = useIsPresent()
  return (
    <Suspense fallback={null}>
      <TerminalPanel terminalId={tab.id} cwd={tab.cwd || null} active={active && present} onFocus={() => {
        const layout = useSplitLayoutStore.getState()
        const pane = paneOfTab(layout.groups, tab.id)
        if (pane) layout.setActivePane(pane.id)
        if (useSessionsStore.getState().activeTabId !== tab.id) useSessionsStore.getState().setActive(tab.id)
      }} />
    </Suspense>
  )
}

export const PaneViewContent = memo(function PaneViewContent({
  node,
  isActive,
  surfaceVisible = true,
  composerWorkspace
}: {
  node: PaneNode
  isActive: boolean
  surfaceVisible?: boolean
  composerWorkspace: { project: string; branch: string } | null
}) {
  const t = useT()
  const present = useIsPresent()
  const paneTab = useSessionsStore((s) => s.openTabs.find((item) => item.id === node.tabId))
  const hasRuntime = useSessionsStore((s) => s.runtime[node.tabId] !== undefined)
  const empty = useSessionsStore((s) => paneTab?.loadState === 'ready' && isSessionEmpty(s.runtime[node.tabId]))
  const isDiff = paneTab?.kind === 'diff'
  const isFile = paneTab?.kind === 'file'
  const isTurnDiff = paneTab?.kind === 'turn-diff'

  useEffect(() => {
    if (
      paneTab &&
      !isDiff &&
      !isFile &&
      !isTurnDiff &&
      paneTab.kind !== 'browser' &&
      paneTab.kind !== 'terminal' &&
      paneTab.kind !== 'external-agent' &&
      paneTab.kind !== 'external-doc' &&
      paneTab.loadState === 'cold'
    ) {
      void useSessionsStore.getState().activateTab(node.tabId)
    }
  }, [paneTab, isDiff, isFile, isTurnDiff, node.tabId])

  if (!paneTab) return null
  if (paneTab.loadState === 'error') {
    return (
      <Empty>
        <EmptyDescription role="alert">{paneTab.loadError || t('app.loadFailed')}</EmptyDescription>
        <Button variant="outline" size="xs" onClick={() => void useSessionsStore.getState().activateTab(node.tabId)}>
          <RotateCw data-icon="inline-start" />
          {t('common.retry')}
        </Button>
      </Empty>
    )
  }

  return (
    <div
      data-image-preview-surface
      className="relative flex h-full w-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {paneTab?.kind === 'browser' ? (
        <BrowserTabContent tab={paneTab} active={isActive} surfaceVisible={surfaceVisible} />
      ) : paneTab?.kind === 'terminal' ? (
        <TerminalTabContent tab={paneTab} active={isActive && surfaceVisible} />
      ) : paneTab?.kind === 'external-agent' && paneTab.externalAgent ? (
        <ExternalAgentPaneHost tab={paneTab} active={isActive && present && surfaceVisible} />
      ) : paneTab?.kind === 'external-doc' && paneTab.externalDoc ? (
        <Suspense
          fallback={<p className="px-3 py-2 text-xs text-muted-foreground">{t('app.openingFile')}</p>}
        >
          <ExternalDocView
            cwd={paneTab.cwd}
            sourceTabId={paneTab.externalDoc.sourceTabId}
            path={paneTab.externalDoc.path}
          />
        </Suspense>
      ) : isDiff ? (
        <Suspense fallback={null}>
          <ChangesView cwd={paneTab.cwd} />
        </Suspense>
      ) : isTurnDiff && paneTab.turnDiff ? (
        <Suspense fallback={null}>
          <TurnDiffPanel tab={paneTab} />
        </Suspense>
      ) : isFile && paneTab.path ? (
        <Suspense
          fallback={<p className="px-3 py-2 text-xs text-muted-foreground">{t('app.openingFile')}</p>}
        >
          <FileView cwd={paneTab.cwd} path={paneTab.path} />
        </Suspense>
      ) : (
        <>
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {paneTab?.loadState === 'opening' || (paneTab?.loadState === 'cold' && !hasRuntime) ? (
              <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
                {t('app.loadingSession')}
              </div>
            ) : (
              <ChatView explicitSessionId={node.tabId} active={isActive && present && surfaceVisible} />
            )}
          </div>
          <Composer explicitSessionId={node.tabId} isActive={isActive && present} centered={empty} workspace={composerWorkspace} />
          {empty ? <div className="min-h-0 flex-1" /> : null}
        </>
      )}
    </div>
  )
})

/** Reports currently visible sessions to main without forcing App to subscribe to botSessionId. */
const NotificationVisibilitySync = memo(function NotificationVisibilitySync({
  settingsOpen,
  kanbanVisible
}: {
  settingsOpen: boolean
  kanbanVisible: boolean
}) {
  const openTabs = useSessionsStore((s) => s.openTabs)
  const activeTabId = useSessionsStore((s) => s.activeTabId)
  const splitGroups = useSplitLayoutStore((s) => s.groups)
  const botOpen = useBotStore((s) => s.open)
  const botSessionId = useBotStore((s) => s.state?.sessionId ?? null)
  const activeSplit = groupOfTab(splitGroups, activeTabId)
  const splitTabIds = activeSplit ? collectPaneNodes(activeSplit.root).map((pane) => pane.tabId) : []
  const notificationVisibilityKey = JSON.stringify(
    visibleNotificationSessions(
      openTabs,
      activeTabId,
      splitTabIds,
      settingsOpen,
      { open: botOpen, sessionId: botSessionId },
      kanbanVisible
    )
  )
  useEffect(() => {
    void api.setVisibleNotificationSessions(JSON.parse(notificationVisibilityKey) as string[]).catch((error: unknown) => {
      console.error('Could not report visible notification sessions:', error)
    })
  }, [notificationVisibilityKey])
  return null
})

export default function App() {
  const t = useT()
  const initializeProjectWorkspaces = useSessionsStore((s) => s.initializeProjectWorkspaces)
  const acquireProjectDraft = useSessionsStore((s) => s.acquireProjectDraft)
  const releaseProjectDraft = useSessionsStore((s) => s.releaseProjectDraft)
  const openProject = useSessionsStore((s) => s.openProject)
  const closeTab = useSessionsStore((s) => s.closeTab)
  const activeSessionId = useSessionsStore((s) => selectActiveSessionId(s))
  const activeTabId = useSessionsStore((s) => s.activeTabId)
  const openTabs = useSessionsStore((s) => s.openTabs)
  const selectProjectCwd = useSessionsStore((s) => s.selectProjectCwd)
  const projects = useSessionsStore((s) => s.projects)
  const currentProjectCwd = useSessionsStore((s) => s.currentProjectCwd)
  const restoredProjectCwd = useSessionsStore((s) => s.restoredProjectCwd)
  const workspaceRestoreError = useSessionsStore((s) => s.workspaceRestoreError)
  const draftSessionId = useSessionsStore((s) =>
    currentProjectCwd ? (s.draftSessionByCwd[currentProjectCwd] ?? null) : null
  )
  const workspaceRestoreReady = useSessionsStore((s) => s.workspaceRestoreReady)
  const activeTab = useSessionsStore((s) =>
    s.openTabs.find((tab) => tab.id === s.activeTabId)
  )
  const loadSettings = useSettingsStore((s) => s.load)
  const settingsLoaded = useSettingsStore((s) => s.loaded)
  const onboarding = useSettingsStore((s) => s.onboarding)
  const onboardingReopenRequest = useSettingsStore((s) => s.onboardingReopenRequest)
  const providers = useSettingsStore((s) => s.providers)
  const settingsSettled = useSettingsStore((s) => s.loaded || s.error !== null)
  const modelCatalogLoaded = useModelCatalogStore((s) => s.loaded)
  const catalogModels = useModelCatalogStore((s) => s.models)
  const [onboardingView, setOnboardingView] = useState<{
    Page: OnboardingPageComponent
    reopened: boolean
    initialStep: number
  } | null>(null)
  const onboardingOpen = onboardingView !== null
  const [onboardingReady, setOnboardingReady] = useState(false)
  const onboardingAutoCheckedRef = useRef(false)
  const triedBotMarkedRef = useRef(false)
  const loadReviewPrefs = useDiffStore((s) => s.loadReviewPrefs)
  const reviewSettled = useDiffStore((s) => s.reviewReady || s.prefsError !== null)
  const splitGroups = useSplitLayoutStore((s) => s.groups)
  // Only the group holding the active tab is on screen; the others wait behind their merged tabs.
  const activeSplit = groupOfTab(splitGroups, activeTabId)
  const splitPaneNodes = activeSplit ? collectPaneNodes(activeSplit.root) : []

  useEffect(() => {
    const openTabIds = new Set(openTabs.map((t) => t.id))
    for (const pane of allPanes(splitGroups)) {
      if (!openTabIds.has(pane.tabId)) {
        useSplitLayoutStore.getState().closePane(pane.id)
      }
    }
  }, [openTabs, splitGroups])
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const sidebarOpenRef = useRef(sidebarOpen)
  useLayoutEffect(() => {
    sidebarOpenRef.current = sidebarOpen
  }, [sidebarOpen])
  const [autoCollapsed, setAutoCollapsed] = useState(() => {
    const width = window.innerWidth
    const left = width < 648
    const right = width < (left ? 648 : 896)
    return { left, right }
  })
  const floatingSidebar = useFloatingSidebar()
  const hoverSidebar = floatingSidebar.side
  const syncAutoCollapsed = useCallback((width: number, leftOpen: boolean) => {
    setAutoCollapsed((previous) => {
      const left = width < 648 + (previous.left ? 24 : 0)
      const rightLimit = leftOpen && !left ? 896 : 648
      const right = width < rightLimit + (previous.right ? 24 : 0)
      return left === previous.left && right === previous.right ? previous : { left, right }
    })
  }, [])
  useEffect(() => {
    const resize = () => syncAutoCollapsed(window.innerWidth, sidebarOpenRef.current)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [syncAutoCollapsed])
  const { tab: sidebarTab, setTab: setSidebarTab, ready: sidebarReady, error: sidebarPrefsError } = useSidebarPreferences()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsHeaderTarget, setSettingsHeaderTarget] = useState<HTMLDivElement | null>(null)
  const [settingsPage, setSettingsPage] = useState<SettingsPageComponent | null>(() => settingsPageLoader.current())
  const appMountedRef = useRef(true)
  const settingsTransitionSeqRef = useRef(0)
  const settingsOpeningRef = useRef(false)
  useEffect(() => {
    appMountedRef.current = true
    return () => {
      appMountedRef.current = false
      settingsTransitionSeqRef.current++
      settingsOpeningRef.current = false
    }
  }, [])
  const closeSettings = useCallback(() => {
    settingsTransitionSeqRef.current++
    settingsOpeningRef.current = false
    setSettingsOpen(false)
  }, [])
  const openSettings = useCallback(() => {
    const cached = settingsPageLoader.current()
    if (cached) {
      settingsTransitionSeqRef.current++
      settingsOpeningRef.current = false
      setSettingsPage(() => cached)
      setSettingsOpen(true)
      return
    }
    if (settingsOpeningRef.current) return
    const seq = ++settingsTransitionSeqRef.current
    settingsOpeningRef.current = true
    void settingsPageLoader.load().then(
      (Page) => {
        if (!appMountedRef.current || settingsTransitionSeqRef.current !== seq) return
        settingsOpeningRef.current = false
        setSettingsPage(() => Page)
        setSettingsOpen(true)
      },
      (error: unknown) => {
        if (!appMountedRef.current || settingsTransitionSeqRef.current !== seq) return
        settingsOpeningRef.current = false
        toast.error(failureMessage(error))
      }
    )
  }, [])
  const settingsNavToken = useWidgetStore((s) => s.settingsNav?.token ?? 0)
  useEffect(() => {
    if (settingsNavToken) {
      setOnboardingView(null)
      openSettings()
    }
  }, [settingsNavToken, openSettings])

  // Decide once per cold launch whether to show first-run onboarding, holding the startup screen
  // until the onboarding module is resolved and painted so cold start never flashes a blank frame.
  useEffect(() => {
    if (onboardingAutoCheckedRef.current) return
    const decision = resolveAutoOpenOnboarding({
      settingsSettled,
      settingsLoaded,
      workspaceSettled: workspaceRestoreReady || Boolean(workspaceRestoreError),
      workspaceRestoreReady,
      modelCatalogLoaded,
      onboarding,
      providers,
      models: catalogModels,
      projects
    })
    if (decision === 'wait') return
    onboardingAutoCheckedRef.current = true
    if (decision === 'skip') {
      setOnboardingReady(true)
      return
    }
    void onboardingPageLoader.load().then(
      (Page) => {
        if (!appMountedRef.current) return
        setOnboardingView({ Page, reopened: false, initialStep: 0 })
        setOnboardingReady(true)
      },
      () => {
        if (appMountedRef.current) setOnboardingReady(true)
      }
    )
  }, [
    settingsSettled,
    settingsLoaded,
    workspaceRestoreReady,
    workspaceRestoreError,
    modelCatalogLoaded,
    onboarding,
    providers,
    catalogModels,
    projects
  ])

  useEffect(() => {
    if (!onboardingReopenRequest) return
    let cancelled = false
    void onboardingPageLoader.load().then(
      (Page) => {
        if (cancelled || !appMountedRef.current) return
        closeSettings()
        setOnboardingView({ Page, reopened: true, initialStep: onboardingReopenRequest.step })
      },
      (error: unknown) => {
        if (!cancelled && appMountedRef.current) toast.error(failureMessage(error))
      }
    )
    return () => { cancelled = true }
  }, [onboardingReopenRequest, closeSettings])

  const finishOnboarding = useCallback(() => {
    setOnboardingView(null)
    if (!useSettingsStore.getState().onboarding.completed) {
      void useSettingsStore.getState().setOnboarding({ completed: true })
    }
    const sess = useSessionsStore.getState()
    if (!sess.currentProjectCwd && sess.projects.length > 0) {
      void sess.selectProjectCwd(sess.projects[0]!.cwd)
    }
  }, [])

  const toggleSettings = useCallback(() => {
    if (settingsOpen || settingsOpeningRef.current) closeSettings()
    else openSettings()
  }, [settingsOpen, closeSettings, openSettings])
  const botOpen = useBotStore((s) => s.open)
  const botLoaded = useBotStore((s) => s.loaded)
  const initBot = useBotStore((s) => s.init)
  useEffect(() => {
    if (
      !botOpen ||
      !settingsLoaded ||
      !onboardingReady ||
      onboarding.triedBot ||
      onboarding.checklistDismissed ||
      triedBotMarkedRef.current
    ) return
    triedBotMarkedRef.current = true
    void useSettingsStore.getState().setOnboarding({ triedBot: true })
  }, [botOpen, settingsLoaded, onboardingReady, onboarding.triedBot, onboarding.checklistDismissed])
  const kanbanOpen = sidebarTab === 'kanban'
  const botVisible = botOpen && !settingsOpen && !onboardingOpen
  const kanbanVisible = kanbanOpen && !botOpen && !settingsOpen && !onboardingOpen
  const activeStage: AppStage = botVisible ? 'bot' : kanbanVisible ? 'kanban' : 'workspace'
  const workspaceActive = activeStage === 'workspace'
  const [botMounted, setBotMounted] = useState(botVisible)
  if (botVisible && !botMounted) setBotMounted(true)
  const [kanbanMounted, setKanbanMounted] = useState(kanbanVisible)
  if (kanbanVisible && !kanbanMounted) setKanbanMounted(true)
  const projectHome = Boolean(currentProjectCwd && !activeTabId)
  const { activeSpace, spaceProjects } = useSpaceWorkspaceSync()
  /** What the projects half may still return to: a worktree nobody lists is not one of them. */
  const knownProjectCwds = useMemo(
    () =>
      new Set(
        projects.flatMap((project) => [
          project.cwd,
          ...(project.worktrees ?? []).map((worktree) => worktree.cwd)
        ])
      ),
    [projects]
  )
  const activeSpaceWorktreeCwds = useMemo(
    () =>
      new Set(
        spaceProjects.flatMap((project) => [
          project.cwd,
          ...(project.worktrees ?? []).map((worktree) => worktree.cwd)
        ])
      ),
    [spaceProjects]
  )
  const missingProjectCwds = useMemo(
    () =>
      new Set(
        projects.flatMap((project) => [
          ...(project.missing ? [project.cwd] : []),
          ...(project.worktrees ?? []).filter((worktree) => worktree.missing).map((worktree) => worktree.cwd)
        ])
      ),
    [projects]
  )
  const activeWorkspaceCwd =
    currentProjectCwd && !missingProjectCwds.has(currentProjectCwd) ? currentProjectCwd : null

  const toggleLeftSidebar = useCallback(() => {
    if (autoCollapsed.left) {
      floatingSidebar.toggle('left')
      setSidebarOpen(true)
    } else setSidebarOpen((open) => !open)
  }, [autoCollapsed.left, floatingSidebar])
  const toggleRightSidebar = useCallback(() => {
    if (!activeWorkspaceCwd) return
    const diff = useDiffStore.getState()
    if (autoCollapsed.right) {
      floatingSidebar.toggle('right')
      diff.setReviewOpen(true)
    } else diff.setReviewOpen(!diff.reviewOpen)
  }, [activeWorkspaceCwd, autoCollapsed.right, floatingSidebar])
  /** Remembers the last active project worktree across standalone tool tabs or Kanban switches. */
  const projectFocusCwd = useRef<string | null>(null)
  const requestedWorkspaceRestore = useRef(false)
  const sidebarTabRef = useRef(sidebarTab)
  useLayoutEffect(() => {
    sidebarTabRef.current = sidebarTab
  })

  const restoreWorkspaceProject = useCallback(() => {
    const action = halfSwitch(
      openTabs,
      'projects',
      activeTabId,
      currentProjectCwd,
      projectFocusCwd.current ?? restoredProjectCwd,
      activeSpaceWorktreeCwds
    )
    if (action.kind === 'project') void selectProjectCwd(action.cwd)
  }, [openTabs, activeTabId, currentProjectCwd, restoredProjectCwd, activeSpaceWorktreeCwds, selectProjectCwd])

  const openKanban = useCallback((_originEl?: HTMLElement | null) => {
    closeSettings()
    const bot = useBotStore.getState()
    const from: AppStage = bot.open ? 'bot' : sidebarTabRef.current === 'kanban' ? 'kanban' : 'workspace'
    if (from === 'kanban') return
    if (bot.open) bot.closeBot(undefined, { silent: true })
    setSidebarTab('kanban')
  }, [closeSettings, setSidebarTab])

  const closeKanban = useCallback((_originEl?: HTMLElement | null, _options?: { silent?: boolean }) => {
    if (sidebarTabRef.current !== 'kanban') return
    useKanbanStore.getState().setFilterDrawerOpen(false)
    setSidebarTab('projects')
    restoreWorkspaceProject()
  }, [setSidebarTab, restoreWorkspaceProject])

  const toggleKanban = useCallback((originEl?: HTMLElement | null) => {
    closeSettings()
    if (useBotStore.getState().open || sidebarTabRef.current !== 'kanban') openKanban(originEl)
    else closeKanban(originEl)
  }, [closeSettings, openKanban, closeKanban])

  const selectStage = useCallback((stage: AppStage) => {
    closeSettings()
    const bot = useBotStore.getState()
    if (stage === 'bot') {
      if (!bot.open) bot.openBot()
      return
    }
    if (stage === 'kanban') {
      openKanban()
      return
    }
    if (bot.open) bot.closeBot()
    else if (sidebarTabRef.current === 'kanban') closeKanban()
  }, [closeSettings, openKanban, closeKanban])

  useLayoutEffect(() => {
    registerKanbanStageBridge({
      isOpen: () => sidebarTabRef.current === 'kanban',
      closeSilent: () => {
        useKanbanStore.getState().setFilterDrawerOpen(false)
        setSidebarTab('projects')
      }
    })
    return () => registerKanbanStageBridge(null)
  }, [setSidebarTab])
  useEventBridge()
  useSessionWindows()
  useSessionNames()
  useWorktreeDeletions()
  useBrowserAgentRequests()
  useTerminalAgentRequests()
  useSessionAgentRequests()
  useModelCatalog()
  const modelCatalogError = useModelCatalogStore((s) => s.error)
  const modelCatalogLoading = useModelCatalogStore((s) => s.loading)

  useEffect(subscribeSettingsChanges, [])
  useEffect(subscribeUpdaterEvents, [])
  useEffect(() => {
    void usePersonaMoodStore.getState().init()
  }, [])

  useEffect(() => api.onMcpChanged(() => {
    const store = useToolSettingsStore.getState()
    if (store.loaded) void store.load()
  }), [])

  useEffect(() => api.onNotificationClick((sessionId) => {
    const bot = useBotStore.getState()
    openNotifiedSession(
      sessionId,
      sidebarTab,
      (next) => {
        if (next === 'projects') closeKanban()
        else openKanban()
      },
      closeSettings,
      {
        sessionId: bot.state?.sessionId ?? null,
        openBot: () => bot.openBot(),
        closeBot: () => bot.closeBot()
      }
    )
  }), [closeKanban, closeSettings, openKanban, sidebarTab])

  useEffect(() => {
    const selectStripTab = (action: (typeof TAB_SELECT_ACTIONS)[number]) => {
      const { openTabs, currentProjectCwd } = useSessionsStore.getState()
      const layout = useSplitLayoutStore.getState()
      const slots = stripSlots(visibleTabsFor(openTabs, 'projects', currentProjectCwd), layout.groups)
      const slot = action === 'tab.selectLast' ? slots.at(-1) : slots[TAB_SELECT_ACTIONS.indexOf(action)]
      if (!slot) return
      closeSettings()
      useSessionsStore.getState().setActive(slot.tabId)
      const pane = paneOfTab(layout.groups, slot.tabId)
      if (pane) layout.setActivePane(pane.id)
    }
    const runShortcut = (action: HostShortcutAction) => {
      if (onboardingOpen) return
      // The picker handles close requests itself, including its in-flight save lock.
      const sessState = useSessionsStore.getState()
      if (sessState.projectPickerOpen || sessState.relocateProjectTarget || sessState.moveProjectTarget) return
      switch (action) {
        case 'tab.close': {
          if (settingsOpen || settingsOpeningRef.current) closeSettings()
          else if (useBotStore.getState().open) useBotStore.getState().closeBot()
          else if (sidebarTabRef.current === 'kanban') closeKanban()
          else if (activeTabId) closeTab(activeTabId)
          break
        }
        case 'tab.new':
          closeSettings()
          if (activeStage === 'kanban') {
            useKanbanStore.getState().openCreateDialog()
            break
          }
          newStripSession('projects').catch((error: unknown) => {
            useSessionsStore.setState({ workspaceError: failureMessage(error) })
          })
          break
        case 'project.add': void openProject(); break
        case 'bot.toggle':
          closeSettings()
          useBotStore.getState().toggleBot()
          break
        case 'bot.toggleTasks':
          if (useBotStore.getState().open) useBotStore.getState().toggleDrawer()
          break
        case 'kanban.toggle':
          toggleKanban()
          break
        case 'sidebar.toggleLeft': toggleLeftSidebar(); break
        case 'settings.toggle': toggleSettings(); break
        case 'sidebar.toggleRight': {
          if (!activeWorkspaceCwd || activeStage !== 'workspace') break
          toggleRightSidebar()
          break
        }
        default: selectStripTab(action)
      }
    }
    const offBrowserShortcut = api.browser.onShortcutRequested(runShortcut)
    const onKeyDown = (event: KeyboardEvent) => {
      if (onboardingOpen || isShortcutRecording() || isComposingKey(event) || isTerminalShellChord(event)) return
      // The directory dialog owns its shortcuts, including Cmd+W; never close a background tab.
      const sessState = useSessionsStore.getState()
      if (sessState.projectPickerOpen || sessState.relocateProjectTarget || sessState.moveProjectTarget) return
      const action = findShortcut(shortcutBindings(), eventAccelerator(event), HOST_SHORTCUT_ACTIONS)
      if (!action) return
      event.preventDefault()
      if (!event.repeat) runShortcut(action)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      offBrowserShortcut()
    }
  }, [activeStage, activeTabId, activeWorkspaceCwd, closeKanban, closeSettings, closeTab, currentProjectCwd, onboardingOpen, openProject, settingsOpen, toggleKanban, toggleSettings, autoCollapsed.left, autoCollapsed.right])

  useEffect(() => {
    if (!sidebarReady || requestedWorkspaceRestore.current) return
    requestedWorkspaceRestore.current = true
    void initializeProjectWorkspaces()
  }, [initializeProjectWorkspaces, sidebarReady])

  useEffect(() => {
    void loadSettings()
    void loadReviewPrefs()
    void initBot()
    void useKanbanStore.getState().init()
  }, [loadSettings, loadReviewPrefs, initBot])

  const reviewOpen = useDiffStore((s) => s.reviewOpen)
  useEffect(() => {
    syncAutoCollapsed(window.innerWidth, sidebarOpen)
  }, [sidebarOpen, syncAutoCollapsed])
  const leftCollapsed = !sidebarOpen || autoCollapsed.left
  const rightCollapsed = !reviewOpen || autoCollapsed.right
  useEffect(() => {
    if (settingsOpen || (hoverSidebar === 'left' && !leftCollapsed) ||
        (hoverSidebar === 'right' && (!rightCollapsed || !activeWorkspaceCwd))) {
      floatingSidebar.close()
    }
  }, [settingsOpen, hoverSidebar, leftCollapsed, rightCollapsed, activeWorkspaceCwd, floatingSidebar.close])
  const restoreError = !currentProjectCwd && !activeTab ? workspaceRestoreError : null
  const currentProject = currentProjectCwd
    ? projects.find((project) =>
        project.cwd === currentProjectCwd ||
        project.worktrees?.some((worktree) => worktree.cwd === currentProjectCwd)
      )
    : undefined
  const currentWorktree = currentProject?.worktrees?.find(
    (worktree) => worktree.cwd === currentProjectCwd
  )
  const composerProjectName = currentProject?.name ?? null
  const composerBranchName = currentProject ? (currentWorktree?.branch ?? currentProject.name) : null
  const composerWorkspace = useMemo(
    () =>
      composerProjectName && composerBranchName
        ? { project: composerProjectName, branch: composerBranchName }
        : null,
    [composerProjectName, composerBranchName]
  )
  // Keep the last active workspace's right sidebar mounted across brief switches so FileTree / ChangesPanel
  // do not tear down unnecessarily; drop it once that project or chat directory is removed.
  const [retainedRightCwd, setRetainedRightCwd] = useState<string | null>(null)
  if (activeWorkspaceCwd && retainedRightCwd !== activeWorkspaceCwd) {
    setRetainedRightCwd(activeWorkspaceCwd)
  } else if (
    retainedRightCwd &&
    (missingProjectCwds.has(retainedRightCwd) || (!activeWorkspaceCwd && !knownProjectCwds.has(retainedRightCwd)))
  ) {
    setRetainedRightCwd(null)
  }
  const rightPanelCwd = activeWorkspaceCwd ?? retainedRightCwd
  // Defer cross-project right-rail swaps behind the urgent chat pane paint while dropping removed projects immediately.
  const deferredRightPanelCwd = useDeferredValue(rightPanelCwd)
  const effectiveRightPanelCwd =
    rightPanelCwd &&
    deferredRightPanelCwd &&
    !missingProjectCwds.has(deferredRightPanelCwd) &&
    (deferredRightPanelCwd === rightPanelCwd || knownProjectCwds.has(deferredRightPanelCwd))
      ? deferredRightPanelCwd
      : rightPanelCwd
  const rightPanelDefaultTab =
    effectiveRightPanelCwd && knownProjectCwds.has(effectiveRightPanelCwd) ? 'changes' : 'files'
  const rightPanelHidden =
    settingsOpen || !workspaceActive || !activeWorkspaceCwd || (rightCollapsed && hoverSidebar !== 'right')
  // Memoize at App's boundary so tab switches within a project skip re-rendering the right rail.
  const rightPanelElement = useMemo(
    () =>
      effectiveRightPanelCwd ? (
        <WorkspacePanel
          cwd={effectiveRightPanelCwd}
          defaultTab={rightPanelDefaultTab}
          floating={rightCollapsed}
          hidden={rightPanelHidden}
        />
      ) : null,
    [effectiveRightPanelCwd, rightPanelDefaultTab, rightCollapsed, rightPanelHidden]
  )
  const hasRetainableChatTabs = openTabs.some((tab) => tab.kind === 'project' || tab.kind === 'external-agent')

  useEffect(() => {
    if (!projectHome || !currentProjectCwd || missingProjectCwds.has(currentProjectCwd)) return
    const cwd = currentProjectCwd
    acquireProjectDraft(cwd)
    return () => releaseProjectDraft(cwd)
  }, [acquireProjectDraft, currentProjectCwd, projectHome, releaseProjectDraft])

  const kanbanLoaded = useKanbanStore((s) => s.loaded)
  const kanbanError = useKanbanStore((s) => s.error)
  const externalPaneSettled = useSyncExternalStore(subscribeExternalAgentPane, isExternalAgentPaneSettled)
  const hasVisibleExternalAgent = Boolean(
    activeTab?.kind === 'external-agent' ||
      splitPaneNodes.some((pane) => openTabs.find((tab) => tab.id === pane.tabId)?.kind === 'external-agent')
  )
  useEffect(() => {
    if (hasVisibleExternalAgent && !externalPaneSettled) {
      void loadExternalAgentPane().catch(() => {})
    }
  }, [hasVisibleExternalAgent, externalPaneSettled])
  const activeTabSettled =
    (!activeTab || (activeTab.loadState !== 'cold' && activeTab.loadState !== 'opening')) &&
    (!hasVisibleExternalAgent || externalPaneSettled)
  const kanbanSettled = sidebarTab !== 'kanban' || kanbanLoaded || Boolean(kanbanError)
  const startupSettled = Boolean(
    (workspaceRestoreReady || workspaceRestoreError) &&
      sidebarReady &&
      reviewSettled &&
      settingsSettled &&
      onboardingReady &&
      activeTabSettled &&
      kanbanSettled
  )
  const notifiedStartupReady = useRef(false)
  // A failed restore is shown by the app itself, so it lifts the startup screen too.
  useEffect(() => {
    if (!startupSettled || notifiedStartupReady.current) return
    notifiedStartupReady.current = true
    const root = document.documentElement
    root.dataset.startupFocus = '1'
    void root.offsetHeight
    api.notifyStartupReady()
    const timer = window.setTimeout(() => {
      delete root.dataset.startupFocus
    }, 920)
    return () => {
      window.clearTimeout(timer)
      delete root.dataset.startupFocus
    }
  }, [startupSettled])

  // Pre-mount BotPage and KanbanPage while idle after the startup entrance settles so radial reveals
  // swap already-hydrated surfaces instead of cold-mounting heavy trees on first open.
  useEffect(() => {
    if ((botMounted || !botLoaded) && (kanbanMounted || !kanbanLoaded)) return
    if (!startupSettled) return
    let idleId: number | undefined
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    const mountReady = () => {
      if (!botMounted && botLoaded) setBotMounted(true)
      if (!kanbanMounted && kanbanLoaded) setKanbanMounted(true)
    }
    const timer = window.setTimeout(() => {
      if (typeof win.requestIdleCallback === 'function') {
        idleId = win.requestIdleCallback(mountReady, { timeout: 1500 })
      } else {
        mountReady()
      }
    }, 1000)
    return () => {
      window.clearTimeout(timer)
      if (idleId !== undefined) win.cancelIdleCallback?.(idleId)
    }
  }, [botMounted, botLoaded, kanbanMounted, kanbanLoaded, startupSettled])

  // Preload SettingsPage chunk and pre-warm installed external agent daemons while idle after startup
  // settles so opening Settings swaps synchronously and external agent tabs skip the ~2.4s cold boot.
  useEffect(() => {
    if (!startupSettled) return
    let idleId: number | undefined
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    const warmIdle = () => {
      preloadSettingsPage()
      void useExternalAgentsStore.getState().warmInstalledProviders()
    }
    const timer = window.setTimeout(() => {
      if (typeof win.requestIdleCallback === 'function') {
        idleId = win.requestIdleCallback(warmIdle, { timeout: 1000 })
      } else {
        warmIdle()
      }
    }, 250)
    return () => {
      window.clearTimeout(timer)
      if (idleId !== undefined) win.cancelIdleCallback?.(idleId)
    }
  }, [startupSettled])

  const rightSurfaceOpen = Boolean(activeWorkspaceCwd) && !rightCollapsed

  useEffect(() => {
    if (!activeTab) {
      projectFocusCwd.current = currentProjectCwd
      return
    }
    if (!isStandaloneTab(activeTab)) projectFocusCwd.current = activeTab.cwd
  }, [activeTab, currentProjectCwd])

  const handleBotJumpToWorkspace = useCallback(({ cwd, projectCwd, sessionId, openChanges, openFilePath, openFileLine, externalAgent }: BotWorkspaceJumpOptions) => {
    closeSettings()
    if (sidebarTabRef.current !== 'projects') closeKanban(undefined, { silent: true })
    void (async () => {
      const rootCwd = projectCwd ?? cwd
      const findOpenedProject = () =>
        useSessionsStore.getState().projects.find(
          (proj) => proj.cwd === rootCwd || proj.worktrees?.some((wt) => wt.cwd === cwd)
        )
      let initialProject = findOpenedProject()
      if (!initialProject) {
        try {
          await useSessionsStore.getState().openProject(rootCwd, 'preserve')
        } catch (error) {
          toast.error(failureMessage(error))
          return
        }
        initialProject = findOpenedProject()
        if (!initialProject) return
      }
      if (
        initialProject.cwd !== cwd &&
        !initialProject.worktrees?.some((wt) => wt.cwd === cwd)
      ) {
        await useSessionsStore.getState().refreshProject(initialProject.cwd).catch(() => {})
      }
      await selectProjectCwd(cwd)
      const store = useSessionsStore.getState()
      if (openFilePath) {
        await store.openFileTab(cwd, openFilePath, { preview: true })
        if (openFileLine) useFilesStore.getState().revealLine(cwd, openFilePath, openFileLine)
        return
      }
      if (openChanges) {
        await store.openChangesTab(cwd)
        useDiffStore.getState().setReviewOpen(true)
        return
      }
      if (externalAgent) {
        if (externalAgent.startLogin) {
          const authSessionId = externalAgent.externalSessionId || `auth-${crypto.randomUUID()}`
          const tabId = await store.openExternalAgentSessionTab(
            {
              provider: externalAgent.provider,
              sessionId: authSessionId,
              cwd,
              title: externalAgent.title || externalAgent.provider,
              updatedAt: ''
            },
            'terminal'
          )
          void useExternalAgentsStore.getState().startLoginTerminal({
            tabId,
            provider: externalAgent.provider,
            cwd,
            cols: 120,
            rows: 36
          })
          return
        }
        if (externalAgent.externalSessionId) {
          await store.openExternalAgentSessionTab(
            {
              provider: externalAgent.provider,
              sessionId: externalAgent.externalSessionId,
              cwd,
              title: externalAgent.title || externalAgent.provider,
              updatedAt: ''
            },
            'gui',
            externalAgent.skipPermissions ? { skipPermissions: true } : undefined
          )
          return
        }
      }
      if (sessionId) {
        if (store.openTabs.some((tab) => tab.id === sessionId)) {
          await store.activateTab(sessionId)
          return
        }
        const findMeta = () => {
          for (const proj of useSessionsStore.getState().projects) {
            const direct = proj.sessions.find((item) => item.id === sessionId)
            if (direct) return direct
            for (const wt of proj.worktrees ?? []) {
              const inWt = wt.sessions.find((item) => item.id === sessionId)
              if (inWt) return inWt
            }
          }
          return undefined
        }
        let meta = findMeta()
        if (!meta) {
          const targetRoot =
            useSessionsStore.getState().projects.find(
              (proj) => proj.cwd === rootCwd || proj.worktrees?.some((wt) => wt.cwd === cwd)
            )?.cwd ?? rootCwd
          await useSessionsStore.getState().refreshProject(targetRoot).catch(() => {})
          await useSessionsStore.getState().loadWorktreeSessions(cwd).catch(() => {})
          meta = findMeta()
        }
        if (meta) {
          await useSessionsStore.getState().openExisting(meta)
        }
      }
    })()
  }, [closeKanban, closeSettings, selectProjectCwd])

  const openExistingWorkspaceSession = useCallback(async (sessionId: string, cwd: string) => {
    closeSettings()
    if (useBotStore.getState().open) useBotStore.getState().closeBot()
    else if (sidebarTabRef.current === 'kanban') closeKanban()
    const store = useSessionsStore.getState()
    const isOpenedProject = store.projects.some(
      (p) => p.cwd === cwd || p.worktrees?.some((wt) => wt.cwd === cwd)
    )
    if (isOpenedProject) {
      await selectProjectCwd(cwd)
    }
    if (useSessionsStore.getState().openTabs.some((tab) => tab.id === sessionId)) {
      await useSessionsStore.getState().activateTab(sessionId)
      return
    }
    const findMeta = () => {
      for (const proj of useSessionsStore.getState().projects) {
        const found = proj.sessions.find((item) => item.id === sessionId)
        if (found) return found
      }
      return undefined
    }
    let meta = findMeta()
    if (!meta && isOpenedProject) {
      await useSessionsStore.getState().refreshCwd(cwd).catch(() => {})
      meta = findMeta()
    }
    if (meta && isOpenedProject) {
      await useSessionsStore.getState().openExisting(meta)
    }
  }, [closeKanban, closeSettings, selectProjectCwd])

  const kanbanCallbacks = useMemo(() => ({
    onStartInSession: (issue: KanbanIssue) => {
      void (async () => {
        closeSettings()
        const store = useSessionsStore.getState()
        const openedProject = issue.projectCwd
          ? store.projects.find((p) => p.cwd === issue.projectCwd)
          : undefined
        if (!openedProject) {
          useBotStore.getState().addDraftIssueMention(issue.number)
          useBotStore.getState().openBot()
          return
        }
        if (useBotStore.getState().open) useBotStore.getState().closeBot()
        else if (sidebarTabRef.current === 'kanban') closeKanban()
        await selectProjectCwd(openedProject.cwd)
        const targetSessionId = await useSessionsStore.getState().newSession(openedProject.cwd)
        if (targetSessionId) {
          useComposerDraftsStore.getState().restoreDraft(targetSessionId, {
            content: {
              type: 'doc',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    {
                      type: 'issueMention',
                      attrs: {
                        number: issue.number,
                        title: issue.title,
                        status: issue.status,
                        detail: ''
                      }
                    },
                    { type: 'text', text: ' ' }
                  ]
                }
              ]
            },
            images: []
          })
        }
      })().catch((error: unknown) => {
        toast.error(failureMessage(error))
      })
    },
    onSendToBot: (issue: KanbanIssue) => {
      closeSettings()
      useBotStore.getState().addDraftIssueMention(issue.number)
      useBotStore.getState().openBot()
    }
  }), [closeKanban, closeSettings, selectProjectCwd])

  const renderSettings = useCallback(
    (navigationTarget: HTMLElement | null, active: boolean) =>
      settingsPage
        ? createElement(settingsPage, { navigationTarget, headerTarget: settingsHeaderTarget, active, onClose: closeSettings })
        : null,
    [settingsPage, settingsHeaderTarget, closeSettings]
  )

  const renderPane = useCallback(
    (node: PaneNode, isActive: boolean) => (
      <PaneViewContent
        node={node}
        isActive={isActive}
        surfaceVisible={workspaceActive}
        composerWorkspace={composerWorkspace}
      />
    ),
    [workspaceActive, composerWorkspace]
  )

  const leftSidebarOverlayOpen = !settingsOpen && leftCollapsed && hoverSidebar === 'left'
  const rightSidebarOverlayOpen = !settingsOpen && Boolean(activeWorkspaceCwd) && rightCollapsed && hoverSidebar === 'right'
  const contentOverlayClip = leftSidebarOverlayOpen ? 'left' : rightSidebarOverlayOpen ? 'right' : undefined

  return (
    <TooltipProvider disableHoverableContent>
      <ThemeSync />
      <HighlighterWarmup />
      <NotificationVisibilitySync settingsOpen={settingsOpen} kanbanVisible={kanbanVisible} />
      <StartupBlueprintRecorder
        startupSettled={startupSettled}
        activeTabSettled={activeTabSettled}
        activeSessionId={activeSessionId}
        activeTabId={activeTabId}
        sidebarTab={sidebarTab}
        leftCollapsed={kanbanOpen || leftCollapsed}
        rightSurfaceOpen={kanbanOpen ? false : rightSurfaceOpen}
        settingsOpen={settingsOpen || onboardingOpen}
        botOpen={botOpen}
        activeSpaceId={activeSpace?.id}
        spaceProjectsCount={spaceProjects.length}
        projectsCount={projects.length}
        openTabsCount={openTabs.length}
        splitGroups={splitGroups}
      />
      <SystemPluginUI activeSessionId={activeSessionId} />
      <SubagentTranscriptDialogGate />
      <SubagentCloseConfirm />
      <QuitConfirm />
      <ExtensionUI />
      <ProjectPickerDialogGate />
      <MoveProjectDialogGate />
      <KanbanIssueDialogGate
        callbacks={kanbanCallbacks}
        isBoardVisible={kanbanVisible}
        onLocateInBoard={(issue) => {
          useKanbanStore.getState().setProjectScope(issue.projectCwd ?? 'unassigned')
          openKanban()
        }}
        onOpenLinkedSession={(sessionId, cwd) => {
          void openExistingWorkspaceSession(sessionId, cwd)
        }}
      />
      <BotPeekBubble hidden={settingsOpen || onboardingOpen} />
      <div
        data-app-surface
        data-modal-blur-root
        className="relative flex h-full flex-col overflow-hidden solid:bg-background"
      >
        <div
          data-workspace-shell
          inert={!workspaceActive || onboardingOpen}
          aria-hidden={!workspaceActive || onboardingOpen}
          className={cn(
            'min-h-0 flex-1 flex-col',
            workspaceActive && !onboardingOpen ? 'flex' : 'hidden'
          )}
        >
        <header data-app-header className="drag relative flex h-10 min-w-0 shrink-0 items-center justify-between">
          <div
            ref={setSettingsHeaderTarget}
            data-settings-header
            className={cn('h-full min-w-0 flex-1 items-center', settingsOpen ? 'flex' : 'hidden')}
          />
          {!settingsOpen ? (
            <>
              <div data-header-leading className={cn('flex h-full shrink-0 items-center gap-1 pr-3', TITLEBAR_LEADING_INSET, !leftCollapsed ? 'w-62' : 'w-52')}>
                <StageSwitcher activeStage="workspace" visible={workspaceActive && !onboardingOpen} onSelectStage={selectStage} />
                <span aria-hidden="true" className="mx-1 h-3.5 w-px shrink-0 bg-glass-card-border solid:bg-border/80" />
                <SidebarToggle active={workspaceActive && !onboardingOpen} onClick={toggleLeftSidebar} />
              </div>
              {/* Keep both 248px rails and the card's 8px gutters reserved when either sidebar is hidden. */}
              <div data-header-tabs className="absolute inset-x-64 inset-y-1 flex min-w-0 items-center justify-center">
                {currentProjectCwd || activeTabId ? (
                  <TabBar sidebarTab="projects" />
                ) : null}
              </div>
              <div data-header-trailing className={cn('flex h-full shrink-0 items-center gap-1 pl-2', TITLEBAR_TRAILING_INSET)}>
                <NewTabButton sidebarTab="projects" sidebarLayout={`${leftCollapsed}:${rightCollapsed}:${hoverSidebar}:${settingsOpen}`} />
                <ReplyBookmarks onNavigate={() => {}} />
                {activeWorkspaceCwd ? (
                  <div className={glassOrbSlot}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          className={cn('no-drag', glassOrbIconButton)}
                          aria-label={t('app.sidebarRight')}
                          aria-pressed={reviewOpen}
                          {...instantPress(toggleRightSidebar)}
                        >
                          <PanelRight />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>
                        {t('app.sidebarRight')} <ShortcutKbd action="sidebar.toggleRight" />
                      </TooltipContent>
                    </Tooltip>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </header>
        {modelCatalogError ? (
          <Alert variant="destructive">
            <AlertTitle>{t('model.loadFailed')}</AlertTitle>
            <AlertDescription>{modelCatalogError}</AlertDescription>
            <AlertAction>
              <Button
                variant="outline"
                size="xs"
                disabled={modelCatalogLoading}
                onClick={() => void useModelCatalogStore.getState().load()}
              >
                {t('common.retry')}
              </Button>
            </AlertAction>
          </Alert>
        ) : null}
        <div className="relative flex min-h-0 flex-1">
          {!settingsOpen && leftCollapsed && hoverSidebar !== 'left' ? (
            <div className="absolute inset-y-0 left-0 z-20 w-2" onMouseEnter={() => floatingSidebar.hover('left')} />
          ) : null}
          {!settingsOpen && activeWorkspaceCwd && rightCollapsed && hoverSidebar !== 'right' ? (
            <div className="absolute inset-y-0 right-0 z-20 w-2" onMouseEnter={() => floatingSidebar.hover('right')} />
          ) : null}
          <WorkspaceLayout
            settingsOpen={settingsOpen}
            workspaceVisible={workspaceActive && !onboardingOpen}
            leftCollapsed={leftCollapsed}
            rightCollapsed={!activeWorkspaceCwd || rightCollapsed}
            leftFloating={leftCollapsed && hoverSidebar === 'left'}
            rightFloating={Boolean(activeWorkspaceCwd) && rightCollapsed && hoverSidebar === 'right'}
            left={
              <>
                <div
                  className={cn('flex shrink-0', leftCollapsed && 'absolute inset-y-0 left-0 z-30',
                    leftSidebarOverlayOpen && 'p-2',
                    leftCollapsed && hoverSidebar !== 'left' && 'pointer-events-none')}
                  onMouseMoveCapture={(event) => floatingSidebar.trackPointer('left', event)}
                >
                  <div
                    data-sidebar-overlay={leftSidebarOverlayOpen ? '' : undefined}
                    className={cn('flex', leftSidebarOverlayOpen &&
                      'overflow-hidden rounded-xl bg-glass-overlay-background bg-(image:--glass-overlay-sheen) shadow-glass-overlay ring-1 ring-glass-overlay-border solid:bg-sidebar solid:bg-none solid:shadow-md solid:ring-0')}
                  >
                    <Sidebar
                      floating={leftCollapsed}
                      hidden={leftCollapsed && hoverSidebar !== 'left'}
                      onOpenSettings={openSettings}
                      onPreloadSettings={preloadSettingsPage}
                      preferencesError={sidebarPrefsError}
                      workspaceRestoreReady={workspaceRestoreReady}
                    />
                  </div>
                </div>
              </>
            }
            right={effectiveRightPanelCwd ? (
              <>
                <div
                  className={cn('flex shrink-0', rightCollapsed && 'absolute inset-y-0 right-0 z-30',
                    rightSidebarOverlayOpen && 'p-2',
                    (!activeWorkspaceCwd || (rightCollapsed && hoverSidebar !== 'right')) && 'pointer-events-none')}
                  onMouseMoveCapture={(event) => floatingSidebar.trackPointer('right', event)}
                >
                  <div
                    data-sidebar-overlay={rightSidebarOverlayOpen ? '' : undefined}
                    className={cn('flex', rightSidebarOverlayOpen &&
                      'overflow-hidden rounded-xl bg-glass-overlay-background bg-(image:--glass-overlay-sheen) shadow-glass-overlay ring-1 ring-glass-overlay-border solid:bg-sidebar solid:bg-none solid:shadow-md solid:ring-0')}
                  >
                    {rightPanelElement}
                  </div>
                </div>
              </>
            ) : null}
            renderSettings={renderSettings}
          >
            <div
              data-content-surface
              // One material backplate for every tab kind; panes and reading views paint nothing over it in glass.
              className="m-2 flex min-w-96 flex-1 flex-col rounded-xl bg-glass-content-background bg-(image:--glass-content-sheen) shadow-glass-content ring-1 ring-glass-content-border solid:bg-chat-background solid:bg-none solid:shadow-md solid:ring-0"
            >
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl">
                <div
                  data-content-inner
                  data-image-preview-surface
                  data-overlay-clip={contentOverlayClip}
                  className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                >
                  {activeTab || hasRetainableChatTabs ? (
                    <SplitPaneContainer
                      tabId={activeTab ? activeTabId! : null}
                      visible={Boolean(activeTab) && workspaceActive}
                      className={cn('min-h-0 min-w-0 flex-1', !activeTab && 'hidden')}
                      renderPane={renderPane}
                    />
                  ) : null}
                  {activeTab ? null : projectHome ? (
                    <>
                      <SessionGreeting />
                      <Composer
                        draftCwd={currentProjectCwd!}
                        draftSessionId={draftSessionId}
                        centered
                        workspace={composerWorkspace}
                      />
                      <ProjectSessionHome cwd={currentProjectCwd!} draftSessionId={draftSessionId} />
                    </>
                  ) : workspaceRestoreReady && !restoreError ? (
                    onboardingReady || projects.length > 0 ? (
                      <EmptyProjectsView
                        activeSpace={activeSpace}
                        onOpenProject={() => void openProject()}
                        onOpenTerminal={() => useSessionsStore.getState().openTerminalTab(null)}
                        onOpenBot={() => useBotStore.getState().openBot()}
                      />
                    ) : (
                      <div className="min-h-0 flex-1" />
                    )
                  ) : (
                    <Empty className="gap-4">
                      <EmptyDescription>
                        {restoreError
                          ? t('app.restoreFailed', { error: restoreError })
                          : t('app.loadingSession')}
                      </EmptyDescription>
                      {restoreError ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void initializeProjectWorkspaces()}
                        >
                          <RotateCw />
                          {t('app.retryRestore')}
                        </Button>
                      ) : null}
                    </Empty>
                  )}
                </div>
              </div>
            </div>
          </WorkspaceLayout>
        </div>
        </div>
        {onboardingView
          ? createElement(onboardingView.Page, {
              initialStep: onboardingView.initialStep,
              reopened: onboardingView.reopened,
              onOpenProject: () => void openProject(),
              onFinish: finishOnboarding
            })
          : null}
        {kanbanMounted ? (
          <Activity mode={kanbanVisible ? 'visible' : 'hidden'}>
            <KanbanPage
              active={kanbanVisible}
              onSelectStage={selectStage}
              callbacks={kanbanCallbacks}
            />
          </Activity>
        ) : null}
        {botMounted ? (
          <Activity mode={botVisible ? 'visible' : 'hidden'}>
            <BotPage
              active={botVisible}
              onSelectStage={selectStage}
              onJumpToWorkspace={handleBotJumpToWorkspace}
            />
          </Activity>
        ) : null}
        <WindowControls showDivider />
      </div>
      <DreamDialogGate />
    </TooltipProvider>
  )
}
