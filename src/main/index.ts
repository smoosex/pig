import { app, BrowserWindow, nativeTheme, protocol } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import { createMainWindow, createStartupMainWindow } from './window'
import { attachStartupScreen } from './startup-window'
import { installTabCloseMenu } from './tab-close-menu'
import { applyWindowSurfaceStyle } from './window-surface'
import { shutdownDream } from './features/memory/dream/lifecycle'
import { shutdownBotService } from './bot/lifecycle'
import { initializeRemoteGateway, shutdownRemoteGateway } from './remote/gateway'
import { shutdownVoiceService, voiceService } from './voice/service'
import { exitAfterCleanup } from './shutdown'
import { initLocale } from './i18n'
import { loadPigSettings } from './pig-settings'
import { applyShortcutOverrides } from './shortcuts'
import { forwardSessionNames } from './session-names'
import { prewarmSessionHistory } from './pi/session-history'
import { worktrees } from './project-worktrees'
import { handleSessionImages, sessionImageScheme } from './session-image-protocol'
import { handleMcpIcons, mcpIconScheme } from './mcp/icon-protocol'
import { handleWorktreeFiles, worktreeFileScheme } from './worktree-file-protocol'
import { flushOpenProjectSessions, loadOpenProjectSessions, removeOpenProjectWorkspaces } from './open-project-sessions'
import { flushStartupBlueprint } from './startup-blueprint'
import { flushBrowserHistory } from './features/browser/history'
import { pruneTerminalHistories } from './features/terminal/history'
import { pigDir } from './pig-dir'
import { importShellEnvironment } from './shell-env'

// Pig-dir resolution needs Electron, but bundled extensions load through a module loader that
// cannot resolve 'electron'. Publish the resolved directory so extensions stay dependency-free.
process.env.PIG_DIR ??= pigDir()
// Keep Pig's Pi SDK state (auth, models, settings, sessions, skills, AGENTS.md) inside PIG_DIR
// rather than sharing `~/.pi/agent` with the standalone Pi CLI.
process.env.PI_CODING_AGENT_DIR = join(process.env.PIG_DIR, 'agent')

// A GUI launch inherits launchd's minimal environment, so the user's shell PATH and API keys are
// imported before anything reads process.env. Started here to overlap Electron's own boot.
const shellEnvironment = importShellEnvironment()

// The renderer loads persisted images, cached catalog icons and worktree images for the markdown
// preview through these schemes. Electron allows only one registerSchemesAsPrivileged call before ready.
protocol.registerSchemesAsPrivileged([sessionImageScheme, mcpIconScheme, worktreeFileScheme])

// Dev keeps its Electron profile and instance lock beside its project data, separate from the
// packaged app's profile. setPath requires the directory to exist and must precede the lock.
if (!app.isPackaged) {
  const userData = join(app.getAppPath(), '.electron-user-data')
  mkdirSync(userData, { recursive: true })
  app.setPath('userData', userData)
}

// A second copy sharing this profile could sweep the first one's unsent chat. Use app.exit rather
// than app.quit: the latter would run teardown against state this process never loaded.
if (!app.requestSingleInstanceLock()) {
  console.warn('Another Pig is already running; this launch exits.')
  app.exit(0)
}

interface DeferredServices {
  ipc: typeof import('./ipc/index')
  terminal: typeof import('./ipc/terminal')
  externalAgents: typeof import('./ipc/external-agents')
  updater: typeof import('./ipc/updater')
  processes: typeof import('./features/processes/index')
  quit: typeof import('./quit-confirmation')
  registry: typeof import('./pi/session-registry')
  sessionRemoval: typeof import('./pi/session-removal')
  modelSettings: typeof import('./pi/model-settings')
  modelCatalog: typeof import('./pi/model-catalog')
  mcpManager: typeof import('./mcp/manager')
  mcpSettings: typeof import('./mcp/settings')
  sandbox: typeof import('./sandbox/service')
}

let services: DeferredServices | null = null
let servicesPromise: Promise<DeferredServices> | null = null

function loadDeferredServices(): Promise<DeferredServices> {
  servicesPromise ??= Promise.all([
    import('./ipc/index'),
    import('./ipc/terminal'),
    import('./ipc/external-agents'),
    import('./ipc/updater'),
    import('./features/processes/index'),
    import('./quit-confirmation'),
    import('./pi/session-registry'),
    import('./pi/session-removal'),
    import('./pi/model-settings'),
    import('./pi/model-catalog'),
    import('./mcp/manager'),
    import('./mcp/settings'),
    import('./sandbox/service')
  ]).then(([ipc, terminal, externalAgents, updater, processes, quit, registry, sessionRemoval, modelSettings, modelCatalog, mcpManager, mcpSettings, sandbox]) => {
    services = { ipc, terminal, externalAgents, updater, processes, quit, registry, sessionRemoval, modelSettings, modelCatalog, mcpManager, mcpSettings, sandbox }
    return services
  })
  return servicesPromise
}

let isDisposing = false
const startupCancelled = new Error('Startup cancelled by quit')

// A quit during the loading screen must not let a late initialization step reopen the app.
async function duringStartup<T>(operation: Promise<T>): Promise<T> {
  const result = await operation
  if (isDisposing) throw startupCancelled
  return result
}

function openMainWindow(): void {
  if (isDisposing) return
  createMainWindow()
}

app.whenReady().then(async () => {
  if (isDisposing) return
  electronApp.setAppUserModelId('dev.pig.desktop')
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
    window.on('closed', () => {
      void services?.registry.closeSessionsForWindow(window).catch(() => {})
      if (BrowserWindow.getAllWindows().length === 0) {
        void voiceService().stopApple().catch(() => {})
      }
    })
    // Off macOS the last window's close is the quit, and by before-quit it is already gone.
    window.on('close', (event) => {
      if (process.platform === 'darwin' || isDisposing || BrowserWindow.getAllWindows().length > 1) return
      if (!services?.quit.needsQuitConfirmation()) return
      event.preventDefault()
      void services.quit.confirmQuit(openMainWindow, window).then((ok) => { if (ok && !window.isDestroyed()) window.close() })
    })
  })
  const startup = createStartupMainWindow()
  const startupScreen = attachStartupScreen(startup.window)
  // Evaluate SDK-backed main modules and prewarm history workers while the inline startup screen
  // loads and the shell probe runs.
  const deferredReady = loadDeferredServices()
  prewarmSessionHistory()
  handleSessionImages()
  handleMcpIcons()
  handleWorktreeFiles()
  await duringStartup(startupScreen.ready)
  startup.window.show()

  const [loaded] = await duringStartup(Promise.all([deferredReady, shellEnvironment]))
  // Start warming any restored GUI external-agent daemons immediately once PATH is imported so
  // their ~2.5s CLI/MCP cold-start overlaps settings, renderer boot, and workspace scanning.
  void loadOpenProjectSessions()
    .then(({ tools }) => {
      if (!isDisposing) loaded.externalAgents.prewarmExternalAgentTabs(tools)
    })
    .catch(() => {})
  const settings = await duringStartup(loadPigSettings())
  nativeTheme.themeSource = settings.appearance
  applyShortcutOverrides(settings.shortcuts)
  applyWindowSurfaceStyle(settings.surfaceStyle)
  startupScreen.setSurfaceStyle?.(settings.surfaceStyle)

  const [deletions] = await duringStartup(
    Promise.all([
      worktrees.startDeletionWorker(async (cwd) => {
        await loaded.registry.closeSessionsForCwd(cwd)
        await loaded.sessionRemoval.removeProjectSessions(cwd)
        await removeOpenProjectWorkspaces([cwd])
      }),
      initLocale(settings.locale)
    ])
  )
  const pendingDeletions = Array.isArray(deletions) ? deletions : await duringStartup(worktrees.listDeletions())
  if (pendingDeletions.length > 0) {
    await duringStartup(removeOpenProjectWorkspaces(pendingDeletions.map((job) => job.cwd)))
  }
  await duringStartup(
    loadOpenProjectSessions().then(({ tools }) =>
      pruneTerminalHistories(tools.filter((tool) => tool.kind === 'terminal').map((tool) => tool.id))
    )
  )
  // Reads the catalog from disk and refreshes it in the background: the first paint must not wait
  // on the network, but whatever the refresh finds is pushed to the window when it lands.
  void loaded.modelSettings.startModelRuntime()
    .then(() => loaded.modelCatalog.startModelCatalog())
    .catch((error) => console.error('Model runtime initialization failed:', error))
  loaded.ipc.registerIpc()
  void initializeRemoteGateway().catch((error) => console.error('Remote gateway initialization failed:', error))
  loaded.updater.startAutoUpdateChecks()
  loaded.quit.registerQuitConfirmIpc()
  forwardSessionNames()
  installTabCloseMenu()
  // The window may have been closed while it showed only the startup screen.
  if (startup.window.isDestroyed()) openMainWindow()
  else startup.loadApp()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openMainWindow()
  })
  // Only an initialized process may create another window or reopen its sessions.
  app.on('second-instance', () => {
    if (isDisposing) return
    const [window] = BrowserWindow.getAllWindows()
    if (!window) return void openMainWindow()
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  })
}).catch((error: unknown) => {
  if (isDisposing) return
  // Persistent-state initialization can fail on corrupt JSON or unreadable storage. This process
  // boundary reports a fatal startup failure and exits; it must not expose a partially restored UI.
  console.error('Pig startup failed:', error)
  app.exit(1)
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Teardown waits on sessions and naming jobs, and any of them can stay pending: a turn that never
// settles, a build still starting, a hook nobody answers. The quit must not inherit that, so the
// chain is raced against a deadline and the process exits on its own terms.
const QUIT_DEADLINE_MS = 5_000

app.on('before-quit', (event) => {
  event.preventDefault()
  if (isDisposing) return
  if (services?.quit.needsQuitConfirmation()) {
    void services.quit.confirmQuit(openMainWindow).then((ok) => { if (ok) app.quit() })
    return
  }
  isDisposing = true
  for (const window of BrowserWindow.getAllWindows()) window.hide()
  const teardown = Promise.allSettled([
    shutdownDream(),
    shutdownRemoteGateway(),
    shutdownVoiceService(),
    shutdownBotService(),
    worktrees.shutdown(),
    flushOpenProjectSessions(),
    flushStartupBlueprint(),
    flushBrowserHistory(),
    services ? services.mcpManager.cancelMcpOperations() : Promise.resolve(),
    services ? services.mcpSettings.flushToolMutations() : Promise.resolve()
  ])
    .then(() => (services ? services.registry.disposeAll() : Promise.resolve()))
    .catch(() => {})
  const sessionsStopped = Promise.race([
    teardown,
    new Promise((resolve) => setTimeout(resolve, QUIT_DEADLINE_MS))
  ])
  const mandatory = loadDeferredServices()
    .then((loaded) => {
      loaded.updater.shutdownUpdater()
      return Promise.allSettled([
        loaded.terminal.shutdownTerminals(),
        loaded.externalAgents.shutdownExternalAgents(),
        loaded.processes.shutdownProcesses(),
        sessionsStopped
      ])
    })
    .then(async (results) => {
      const sandbox = services ? await Promise.allSettled([services.sandbox.shutdownSandbox()]) : []
      const errors = [...results, ...sandbox].flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
      if (errors.length) throw new AggregateError(errors, 'Pig cleanup failed')
    })
  void exitAfterCleanup(mandatory, sessionsStopped, (code) => {
    if (code === 0) services?.updater.launchPendingUpdateInstaller()
    app.exit(code)
  })
})
