import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { GLASS_SURFACE_ARGUMENT } from '../shared/surface-style'
import type { DiffScope, DiffWatchError, FileStamp, ModelCatalog, SessionApi, WindowState, WorktreeDeletionJob, SessionNameUpdate, SessionTreeView, SessionWindowMessage, SettingsAuthEvent, SystemUIEvent, FileMemorySettingsPatch, MemorySettingsPatch, WebSearchSettingsPatch, ExtensionUIEvent, SubagentListUpdate, SubagentSettingsPatch } from '../shared/api'

/** Keep the IPC channel allowlist here; the renderer never receives ipcRenderer itself. */
const api: SessionApi = {
  windowControls: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    getState: () => ipcRenderer.invoke('window:get-state'),
    onStateChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, state: WindowState) => listener(state)
      ipcRenderer.on('window:state-changed', handler)
      return () => ipcRenderer.off('window:state-changed', handler)
    }
  },
  bookmarks: {
    list: () => ipcRenderer.invoke('bookmarks:list'),
    add: (sessionId, turnId, entryId, title) => ipcRenderer.invoke('bookmarks:add', sessionId, turnId, entryId, title),
    remove: (id) => ipcRenderer.invoke('bookmarks:remove', id),
    locate: (id) => ipcRenderer.invoke('bookmarks:locate', id),
    onChanged: (listener) => {
      const handler = () => listener()
      ipcRenderer.on('bookmarks:changed', handler)
      return () => ipcRenderer.off('bookmarks:changed', handler)
    }
  },
  kanban: {
    getSnapshot: () => ipcRenderer.invoke('kanban:snapshot'),
    create: (input) => ipcRenderer.invoke('kanban:create', input),
    update: (input) => ipcRenderer.invoke('kanban:update', input),
    delete: (number) => ipcRenderer.invoke('kanban:delete', number),
    copyIssue: (number) => ipcRenderer.invoke('kanban:copy', number),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: import('../shared/kanban').KanbanSnapshot) => listener(snapshot)
      ipcRenderer.on('kanban:changed', handler)
      return () => ipcRenderer.off('kanban:changed', handler)
    }
  },
  spaces: {
    getSnapshot: () => ipcRenderer.invoke('spaces:snapshot'),
    select: (spaceId) => ipcRenderer.invoke('spaces:select', spaceId),
    create: (input) => ipcRenderer.invoke('spaces:create', input),
    update: (input) => ipcRenderer.invoke('spaces:update', input),
    remove: (id) => ipcRenderer.invoke('spaces:remove', id),
    assignProject: (cwd, spaceId) => ipcRenderer.invoke('spaces:assign-project', cwd, spaceId),
    forgetProject: (cwd) => ipcRenderer.invoke('spaces:forget-project', cwd),
    rememberCwd: (spaceId, cwd) => ipcRenderer.invoke('spaces:remember-cwd', spaceId, cwd),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: import('../shared/project-spaces').ProjectSpacesSnapshot) => listener(snapshot)
      ipcRenderer.on('spaces:changed', handler)
      return () => ipcRenderer.off('spaces:changed', handler)
    }
  },
  sessionAgent: {
    onRequest: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, request: import('../shared/session-agent').SessionAgentUiRequest) => listener(request)
      ipcRenderer.on('session:agent-request', handler)
      return () => ipcRenderer.off('session:agent-request', handler)
    },
    answer: (requestId, answer) => ipcRenderer.invoke('session:agent-answer', requestId, answer)
  },
  bot: {
    getSnapshot: () => ipcRenderer.invoke('bot:snapshot'),
    getTimelinePage: (options) => ipcRenderer.invoke('bot:timeline-page', options),
    setSurface: (surface) => ipcRenderer.invoke('bot:set-surface', surface),
    setComposerActivity: (activity) => ipcRenderer.invoke('bot:composer-activity', activity),
    updatePreferences: (patch) => ipcRenderer.invoke('bot:update-preferences', patch),
    sendMessage: (input) => ipcRenderer.invoke('bot:send', input),
    toggleReaction: (messageId, emoji) => ipcRenderer.invoke('bot:toggle-reaction', messageId, emoji),
    retryLastMessage: () => ipcRenderer.invoke('bot:retry-last'),
    abortCurrentTurn: () => ipcRenderer.invoke('bot:abort'),
    setPermissionMode: (mode) => ipcRenderer.invoke('bot:set-permission', mode),
    setModel: (provider, id) => ipcRenderer.invoke('bot:set-model', provider, id),
    setThinking: (level) => ipcRenderer.invoke('bot:set-thinking', level),
    exportSession: () => ipcRenderer.invoke('bot:export'),
    listTasks: (filter) => ipcRenderer.invoke('bot:list-tasks', filter),
    getTask: (taskId) => ipcRenderer.invoke('bot:get-task', taskId),
    stopTask: (taskId) => ipcRenderer.invoke('bot:stop-task', taskId),
    takeOverTask: (taskId) => ipcRenderer.invoke('bot:takeover-task', taskId),
    followupTask: (taskId, instruction) => ipcRenderer.invoke('bot:followup-task', taskId, instruction),
    checkWorktreeCleanup: (taskId) => ipcRenderer.invoke('bot:check-worktree-cleanup', taskId),
    cleanupWorktree: (taskId, confirmation) => confirmation === undefined
      ? ipcRenderer.invoke('bot:cleanup-worktree', taskId)
      : ipcRenderer.invoke('bot:cleanup-worktree', taskId, confirmation),
    getManagedSessionInfo: (sessionId) => ipcRenderer.invoke('bot:managed-session', sessionId),
    replyExternalApproval: (tabId, requestId, optionId) =>
      ipcRenderer.invoke('bot:reply-external-approval', tabId, requestId, optionId),
    onEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, event: import('../shared/bot').BotEvent) => listener(event)
      ipcRenderer.on('bot:event', handler)
      return () => ipcRenderer.off('bot:event', handler)
    }
  },
  remote: {
    getStatus: () => ipcRenderer.invoke('remote:status'),
    updateSettings: (patch) => ipcRenderer.invoke('remote:update-settings', patch),
    createPairing: () => ipcRenderer.invoke('remote:create-pairing'),
    cancelPairing: () => ipcRenderer.invoke('remote:cancel-pairing'),
    revokeDevice: (deviceId) => ipcRenderer.invoke('remote:revoke-device', deviceId),
    onStatusChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, status: import('../shared/remote-protocol').RemoteStatus) => listener(status)
      ipcRenderer.on('remote:status-changed', handler)
      return () => ipcRenderer.off('remote:status-changed', handler)
    }
  },
  voice: {
    getStatus: () => ipcRenderer.invoke('voice:status'),
    updateSettings: (patch) => ipcRenderer.invoke('voice:update-settings', patch),
    requestMicPermission: () => ipcRenderer.invoke('voice:request-mic-permission'),
    openPrivacySettings: (pane) => ipcRenderer.invoke('voice:open-privacy-settings', pane),
    installQwen: () => ipcRenderer.invoke('voice:install-qwen'),
    cancelInstallQwen: () => ipcRenderer.invoke('voice:cancel-install-qwen'),
    removeQwen: () => ipcRenderer.invoke('voice:remove-qwen'),
    warmQwen: () => ipcRenderer.invoke('voice:warm-qwen'),
    transcribeQwen: (input) => ipcRenderer.invoke('voice:transcribe-qwen', input),
    startApple: (input) => ipcRenderer.invoke('voice:start-apple', input),
    stopApple: (sessionToken) => ipcRenderer.invoke('voice:stop-apple', sessionToken),
    commitAppleNow: (sessionToken) => ipcRenderer.invoke('voice:commit-apple-now', sessionToken),
    discardApple: (sessionToken) => ipcRenderer.invoke('voice:discard-apple', sessionToken),
    setApplePaused: (sessionToken, paused) => ipcRenderer.invoke('voice:set-apple-paused', sessionToken, paused),
    onEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, event: import('../shared/voice').VoiceEvent) => listener(event)
      ipcRenderer.on('voice:event', handler)
      return () => ipcRenderer.off('voice:event', handler)
    }
  },
  browser: {
    create: (browserId, cwd, url) => url === undefined
      ? ipcRenderer.invoke('browser:create', browserId, cwd)
      : ipcRenderer.invoke('browser:create', browserId, cwd, url),
    getState: (browserId) => ipcRenderer.invoke('browser:get-state', browserId),
    navigate: (browserId, url, typed) => typed
      ? ipcRenderer.invoke('browser:navigate', browserId, url, true)
      : ipcRenderer.invoke('browser:navigate', browserId, url),
    back: (browserId) => ipcRenderer.invoke('browser:back', browserId),
    forward: (browserId) => ipcRenderer.invoke('browser:forward', browserId),
    reload: (browserId) => ipcRenderer.invoke('browser:reload', browserId),
    setBounds: (browserId, bounds) => ipcRenderer.invoke('browser:set-bounds', browserId, bounds),
    setSelecting: (browserId, selecting, options) => ipcRenderer.invoke('browser:set-selecting', browserId, selecting, options),
    removeAnnotations: (browserId, ids) => ipcRenderer.invoke('browser:remove-annotations', browserId, ids),
    capture: (browserId) => ipcRenderer.invoke('browser:capture', browserId),
    snapshot: (browserId) => ipcRenderer.invoke('browser:snapshot', browserId),
    copyUrl: (browserId) => ipcRenderer.invoke('browser:copy-url', browserId),
    openExternal: (browserId) => ipcRenderer.invoke('browser:open-external', browserId),
    inspect: (browserId) => ipcRenderer.invoke('browser:inspect', browserId),
    allowCertificate: (browserId, fingerprint) => ipcRenderer.invoke('browser:allow-certificate', browserId, fingerprint),
    close: (browserId) => ipcRenderer.invoke('browser:close', browserId),
    listCookieSources: (browserId) => ipcRenderer.invoke('browser:list-cookie-sources', browserId),
    previewCookies: (browserId, sourceId, scope) => ipcRenderer.invoke('browser:preview-cookies', browserId, sourceId, scope),
    importCookies: (browserId, sourceId, scope, expectedSite) => ipcRenderer.invoke('browser:import-cookies', browserId, sourceId, scope, expectedSite),
    clearSiteCookies: (browserId, expectedSite) => ipcRenderer.invoke('browser:clear-site-cookies', browserId, expectedSite),
    queryHistory: (text, limit) => ipcRenderer.invoke('browser:history-query', text, limit ?? 8),
    listHistory: (text, cursor, limit) => ipcRenderer.invoke('browser:history-list', text, cursor, limit ?? 50),
    removeHistory: (url) => ipcRenderer.invoke('browser:history-remove', url),
    focusPage: (browserId) => ipcRenderer.invoke('browser:focus-page', browserId),
    blurPage: (browserId) => ipcRenderer.invoke('browser:blur-page', browserId),
    topSites: (limit) => ipcRenderer.invoke('browser:history-top', limit ?? 8),
    clearHistory: () => ipcRenderer.invoke('browser:history-clear'),
    getCacheStats: () => ipcRenderer.invoke('browser:cache-stats'),
    clearCache: () => ipcRenderer.invoke('browser:cache-clear'),
    getHistoryRecording: () => ipcRenderer.invoke('browser:history-recording'),
    setHistoryRecording: (enabled) => ipcRenderer.invoke('browser:history-set-recording', enabled),
    onHistoryChanged: (listener) => {
      const handler = () => listener()
      ipcRenderer.on('browser:history-changed', handler)
      return () => ipcRenderer.off('browser:history-changed', handler)
    },
    onCloseRequested: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, browserId: string) => listener(browserId)
      ipcRenderer.on('browser:close-tab-requested', handler)
      return () => ipcRenderer.off('browser:close-tab-requested', handler)
    },
    onDevtoolsResize: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, browserId: string, clientY: number) => listener(browserId, clientY)
      ipcRenderer.on('browser:devtools-resize', handler)
      return () => ipcRenderer.off('browser:devtools-resize', handler)
    },
    onShortcutRequested: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, action: import('../shared/browser').BrowserHostShortcut) => listener(action)
      ipcRenderer.on('browser:host-shortcut-requested', handler)
      return () => ipcRenderer.off('browser:host-shortcut-requested', handler)
    },
    releaseAgent: (browserId, expectedSessionId) => ipcRenderer.invoke('browser:release-agent', browserId, expectedSessionId),
    takeOverAgent: (browserId, expectedSessionId) => ipcRenderer.invoke('browser:take-over-agent', browserId, expectedSessionId),
    returnAgent: (browserId, expectedSessionId) => ipcRenderer.invoke('browser:return-agent', browserId, expectedSessionId),
    onAgentTakeoverRequested: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, event: import('../shared/browser').BrowserAgentControlEvent) => listener(event)
      ipcRenderer.on('browser:agent-takeover', handler)
      return () => ipcRenderer.off('browser:agent-takeover', handler)
    },
    acceptPopup: (browserId, sourceBrowserId) => ipcRenderer.invoke('browser:accept-popup', browserId, sourceBrowserId),
    onPopupRequest: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, request: import('../shared/browser').BrowserPopupRequest) => listener(request)
      ipcRenderer.on('browser:popup-request', handler)
      return () => ipcRenderer.off('browser:popup-request', handler)
    },
    onAgentOpenRequest: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, request: import('../shared/browser').BrowserAgentOpenRequest) => listener(request)
      ipcRenderer.on('browser:agent-open-request', handler)
      return () => ipcRenderer.off('browser:agent-open-request', handler)
    },
    answerAgentOpen: (requestId, result) => ipcRenderer.invoke('browser:agent-open-answer', requestId, result),
    onState: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, state: import('../shared/browser').BrowserState) => listener(state)
      ipcRenderer.on('browser:state', handler)
      return () => ipcRenderer.off('browser:state', handler)
    },
    onSelection: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, selection: import('../shared/browser').BrowserSelection) => listener(selection)
      ipcRenderer.on('browser:selection', handler)
      return () => ipcRenderer.off('browser:selection', handler)
    }
  },
  dream: {
    list: offset => ipcRenderer.invoke('memory:dream:list', offset),
    read: id => ipcRenderer.invoke('memory:dream:read', id),
    start: request => ipcRenderer.invoke('memory:dream:start', request),
    status: () => ipcRenderer.invoke('memory:dream:status'),
    stop: () => ipcRenderer.invoke('memory:dream:stop'),
    auditProjects: () => ipcRenderer.invoke('memory:dream:audit-projects')
  },
  longTermMemory: {
    list: () => ipcRenderer.invoke('memory:files:list'),
    read: path => ipcRenderer.invoke('memory:files:read', path),
    save: (path, content, revision) => ipcRenderer.invoke('memory:files:save', path, content, revision),
    delete: (path, revision) => ipcRenderer.invoke('memory:files:delete', path, revision),
  },
  conversationFeatures: {
    onChanged: (listener) => {
      const handler = () => listener()
      ipcRenderer.on('conversation-features:changed', handler)
      return () => ipcRenderer.off('conversation-features:changed', handler)
    }
  },
  persona: {
    get: () => ipcRenderer.invoke('persona:get'),
    saveFile: (document) => ipcRenderer.invoke('persona:save-file', document),
    setMood: (values) => ipcRenderer.invoke('persona:set-mood', values),
    setObserver: (settings) => ipcRenderer.invoke('persona:set-observer', settings),
    setAutomatic: (enabled) => ipcRenderer.invoke('persona:set-automatic', enabled),
    observerUsage: (range) => ipcRenderer.invoke('persona:observer-usage', range),
    clearObserverUsage: () => ipcRenderer.invoke('persona:clear-observer-usage'),
    onChanged: (listener) => {
      const handler = () => listener()
      ipcRenderer.on('persona:changed', handler)
      return () => ipcRenderer.off('persona:changed', handler)
    },
    onMoodChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value)
      ipcRenderer.on('persona:mood-changed', handler)
      return () => ipcRenderer.off('persona:mood-changed', handler)
    }
  },
  permissions: {
    getPermissions: () => ipcRenderer.invoke('permissions:get'),
    setDefaultPermissionMode: (mode) => ipcRenderer.invoke('permissions:set-default-mode', mode),
    removePermissionDomain: (project, domain) => ipcRenderer.invoke('permissions:remove-domain', project, domain),
    setMcpApproval: (server, approval) => ipcRenderer.invoke('permissions:set-mcp-approval', server, approval),
    getSessionPermission: (sessionId) => ipcRenderer.invoke('permissions:get-session', sessionId),
    setSessionPermission: (sessionId, mode) => ipcRenderer.invoke('permissions:set-session', sessionId, mode),
    onPermissionsChanged: (listener) => {
      const handler = () => listener()
      ipcRenderer.on('permissions:changed', handler)
      return () => ipcRenderer.off('permissions:changed', handler)
    }
  },
  processes: {
    list: (sessionId) => ipcRenderer.invoke('processes:list', sessionId),
    stop: (sessionId, processId) => ipcRenderer.invoke('processes:stop', sessionId, processId),
    remove: (sessionId, processId) => ipcRenderer.invoke('processes:remove', sessionId, processId),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, update: import('../shared/processes').BackgroundProcessUpdate) => listener(update)
      ipcRenderer.on('processes:changed', handler)
      return () => ipcRenderer.off('processes:changed', handler)
    }
  },
  terminal: {
    create: (terminalId, cwd, cols, rows) => ipcRenderer.invoke('terminal:create', terminalId, cwd, cols, rows),
    write: (terminalId, data, binary) => binary === undefined
      ? ipcRenderer.invoke('terminal:write', terminalId, data)
      : ipcRenderer.invoke('terminal:write', terminalId, data, binary),
    clear: (terminalId) => ipcRenderer.invoke('terminal:clear', terminalId),
    resize: (terminalId, cols, rows) => ipcRenderer.invoke('terminal:resize', terminalId, cols, rows),
    ack: (terminalId, length) => ipcRenderer.invoke('terminal:ack', terminalId, length),
    close: (terminalId) => ipcRenderer.invoke('terminal:close', terminalId),
    getAgentState: (terminalId) => ipcRenderer.invoke('terminal:get-agent-state', terminalId),
    setAgentControl: (terminalId, expectedSessionId, mode) => ipcRenderer.invoke('terminal:set-agent-control', terminalId, expectedSessionId, mode),
    releaseAgent: (terminalId, expectedSessionId) => ipcRenderer.invoke('terminal:release-agent', terminalId, expectedSessionId),
    answerAgentOpen: (requestId, result) => ipcRenderer.invoke('terminal:agent-open-answer', requestId, result),
    onAgentOpenRequest: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, request: import('../shared/terminal-agent').TerminalAgentOpenRequest) => listener(request)
      ipcRenderer.on('terminal:agent-open-request', handler)
      return () => ipcRenderer.off('terminal:agent-open-request', handler)
    },
    onAgentState: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, state: import('../shared/terminal-agent').TerminalAgentState) => listener(state)
      ipcRenderer.on('terminal:agent-state', handler)
      return () => ipcRenderer.off('terminal:agent-state', handler)
    },
    onEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, event: import('../shared/terminal').TerminalEvent) => listener(event)
      ipcRenderer.on('terminal:event', handler)
      return () => ipcRenderer.off('terminal:event', handler)
    }
  },
  externalAgents: {
    listProviders: (refresh) => ipcRenderer.invoke('external-agent:list-providers', refresh),
    probeProviderConfigOptions: (provider) => ipcRenderer.invoke('external-agent:probe-provider-options', provider),
    updateProviderSettings: (provider, patch) => ipcRenderer.invoke('external-agent:update-provider-settings', provider, patch),
    warmProvider: (provider, skipPermissions) => ipcRenderer.invoke('external-agent:warm-provider', provider, skipPermissions),
    listSessions: (provider, cwd) => ipcRenderer.invoke('external-agent:list-sessions', provider, cwd),
    getAccountQuota: (provider, refresh) => ipcRenderer.invoke('external-agent:get-account-quota', provider, refresh),
    createSession: (params) => ipcRenderer.invoke('external-agent:create-session', params),
    openSession: (params) => ipcRenderer.invoke('external-agent:open-session', params),
    getTurnWindow: (tabId, from, count) => ipcRenderer.invoke('external-agent:get-turn-window', tabId, from, count),
    forkSession: (tabId, turnIndex) => ipcRenderer.invoke('external-agent:fork-session', tabId, turnIndex),
    switchMode: (params) => ipcRenderer.invoke('external-agent:switch-mode', params),
    sendPrompt: (tabId, prompt, behavior) => ipcRenderer.invoke('external-agent:send-prompt', tabId, prompt, behavior),
    queueAction: (tabId, queueId, action) => ipcRenderer.invoke('external-agent:queue-action', tabId, queueId, action),
    cancelTurn: (tabId) => ipcRenderer.invoke('external-agent:cancel-turn', tabId),
    setConfigOption: (tabId, configId, value) => ipcRenderer.invoke('external-agent:set-config-option', tabId, configId, value),
    replyPermission: (tabId, requestId, optionId) => ipcRenderer.invoke('external-agent:reply-permission', tabId, requestId, optionId),
    terminalWrite: (tabId, data, binary) => ipcRenderer.invoke('external-agent:terminal-write', tabId, data, binary),
    terminalResize: (tabId, cols, rows) => ipcRenderer.invoke('external-agent:terminal-resize', tabId, cols, rows),
    terminalAck: (tabId, length) => ipcRenderer.invoke('external-agent:terminal-ack', tabId, length),
    startLoginTerminal: (params) => ipcRenderer.invoke('external-agent:start-login-terminal', params),
    closeSession: (tabId) => ipcRenderer.invoke('external-agent:close-session', tabId),
    readArtifact: (tabId, path) => ipcRenderer.invoke('external-agent:read-artifact', tabId, path),
    writeArtifact: (tabId, path, contents, options) =>
      ipcRenderer.invoke('external-agent:write-artifact', tabId, path, contents, options),
    watchArtifact: (tabId, path) => ipcRenderer.invoke('external-agent:watch-artifact', tabId, path),
    unwatchArtifact: (tabId, path) => ipcRenderer.invoke('external-agent:unwatch-artifact', tabId, path),
    openArtifactExternally: (tabId, path) => ipcRenderer.invoke('external-agent:open-artifact-externally', tabId, path),
    revealArtifactExternally: (tabId, path) => ipcRenderer.invoke('external-agent:reveal-artifact-externally', tabId, path),
    saveArtifactAs: (tabId, path) => ipcRenderer.invoke('external-agent:save-artifact-as', tabId, path),
    readSnapshot: (provider, externalSessionId) => ipcRenderer.invoke('external-agent:read-snapshot', provider, externalSessionId),
    onEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, event: import('../shared/external-agents').ExternalAgentEvent) => listener(event)
      ipcRenderer.on('external-agent:event', handler)
      return () => ipcRenderer.off('external-agent:event', handler)
    }
  },
  updater: {
    getState: () => ipcRenderer.invoke('updater:get-state'),
    check: (manual) => ipcRenderer.invoke('updater:check', manual),
    download: () => ipcRenderer.invoke('updater:download'),
    cancelDownload: () => ipcRenderer.invoke('updater:cancel-download'),
    install: () => ipcRenderer.invoke('updater:install'),
    openReleasePage: () => ipcRenderer.invoke('updater:open-release-page'),
    setAutoCheck: (enabled) => ipcRenderer.invoke('updater:set-auto-check', enabled),
    skipVersion: (version) => ipcRenderer.invoke('updater:skip-version', version),
    onStateChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, state: import('../shared/updater').UpdateState) => listener(state)
      ipcRenderer.on('updater:state-changed', handler)
      return () => ipcRenderer.off('updater:state-changed', handler)
    }
  },
  listProjects: () => ipcRenderer.invoke('session:list-projects'),
  discoverOpenedWorktrees: () => ipcRenderer.invoke('project:discover-opened-worktrees'),
  listWorktreeSessions: (projectCwd: string, cwd: string) =>
    ipcRenderer.invoke('project:list-worktree-sessions', projectCwd, cwd),
  listProject: (cwd: string) => ipcRenderer.invoke('session:list-project', cwd),
  browseProjectDirectories: (path, showHidden, includeFiles) => ipcRenderer.invoke('project:browse-directories', path, showHidden, includeFiles),
  searchProjectDirectories: (path, query, showHidden) => ipcRenderer.invoke('project:search-directories', path, query, showHidden),
  cancelProjectDirectorySearch: () => ipcRenderer.invoke('project:cancel-directory-search'),
  openProject: (path) => ipcRenderer.invoke('session:open-project', path),
  renameProject: (cwd: string, name: string) => ipcRenderer.invoke('project:rename', cwd, name),
  relocateProject: (oldCwd: string, newPath: string) => ipcRenderer.invoke('project:relocate', oldCwd, newPath),
  moveProject: (input) => ipcRenderer.invoke('project:move', input),
  onRequestMoveProject: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, target: import('../shared/api').MoveProjectDialogTarget) => listener(target)
    ipcRenderer.on('projects:request-move', handler)
    return () => ipcRenderer.off('projects:request-move', handler)
  },
  unpinProject: (cwd: string) => ipcRenderer.invoke('session:unpin-project', cwd),
  reorderProjects: (cwds: string[]) =>
    ipcRenderer.invoke('session:reorder-projects', cwds),
  getDefaultProjectsLocation: () => ipcRenderer.invoke('project:default-location'),
  createSession: (cwd: string, sessionId?: string) =>
    ipcRenderer.invoke('session:create', cwd, sessionId),
  promoteSession: (sessionId: string) => ipcRenderer.invoke('session:promote', sessionId),
  discardDraftSession: (sessionId: string) => ipcRenderer.invoke('session:discard-draft', sessionId),
  openSession: (path: string) =>
    ipcRenderer.invoke('session:open', path),
  prepareSession: (sessionId: string) =>
    ipcRenderer.invoke('session:prepare', sessionId),
  closeSession: (sessionId: string) => ipcRenderer.invoke('session:close', sessionId),
  worktreeCreateInfo: (projectCwd: string) => ipcRenderer.invoke('project:worktree-create-info', projectCwd),
  createWorktree: (projectCwd: string, options?: { initGit?: boolean }) =>
    ipcRenderer.invoke('project:create-worktree', projectCwd, options),
  worktreeDeletionInfo: (projectCwd: string, cwd: string) =>
    ipcRenderer.invoke('project:worktree-deletion-info', projectCwd, cwd),
  deleteWorktree: (projectCwd, cwd, confirmation) => confirmation === undefined
    ? ipcRenderer.invoke('project:delete-worktree', projectCwd, cwd)
    : ipcRenderer.invoke('project:delete-worktree', projectCwd, cwd, confirmation),
  listWorktreeDeletions: () => ipcRenderer.invoke('project:list-worktree-deletions'),
  retryWorktreeDeletion: (cwd: string) => ipcRenderer.invoke('project:retry-worktree-deletion', cwd),
  onWorktreeDeletionsChanged: (listener: (jobs: WorktreeDeletionJob[]) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, jobs: WorktreeDeletionJob[]) => listener(jobs)
    ipcRenderer.on('worktrees:deletions-changed', handler)
    return () => ipcRenderer.off('worktrees:deletions-changed', handler)
  },
  retryWorktreeNaming: (projectCwd: string, cwd: string) =>
    ipcRenderer.invoke('project:retry-worktree-naming', projectCwd, cwd),
  onProjectsChanged: (listener: (projectCwd: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, cwd: string) => listener(cwd)
    ipcRenderer.on('projects:changed', handler)
    return () => ipcRenderer.off('projects:changed', handler)
  },
  onSessionNames: (listener: (updates: SessionNameUpdate[]) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, updates: SessionNameUpdate[]) => listener(updates)
    ipcRenderer.on('session:names', handler)
    return () => ipcRenderer.off('session:names', handler)
  },
  onDiffChanged: (listener: (cwd: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, cwd: string) => listener(cwd)
    ipcRenderer.on('diff:changed', handler)
    return () => ipcRenderer.off('diff:changed', handler)
  },
  onDiffWatchError: (listener: (error: DiffWatchError) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, error: DiffWatchError) => listener(error)
    ipcRenderer.on('diff:watch-error', handler)
    return () => ipcRenderer.off('diff:watch-error', handler)
  },
  deleteSession: (sessionId: string, path: string, cwd: string) =>
    ipcRenderer.invoke('session:delete', sessionId, path, cwd),
  renameSession: (sessionId: string, name: string, path?: string) =>
    ipcRenderer.invoke('session:rename', sessionId, name, path),
  prompt: (
    sessionId: string,
    text: string,
    images?: Parameters<SessionApi['prompt']>[2],
    textAttachments?: Parameters<SessionApi['prompt']>[3],
    streamingBehavior?: Parameters<SessionApi['prompt']>[4],
    fileMentions?: Parameters<SessionApi['prompt']>[5],
    skillMentions?: Parameters<SessionApi['prompt']>[6]
  ) => ipcRenderer.invoke('session:prompt', sessionId, text, images, textAttachments, streamingBehavior, fileMentions, skillMentions),
  abort: (sessionId: string) => ipcRenderer.invoke('session:abort', sessionId),
  executeBash: (sessionId: string, command: string, id: string) =>
    ipcRenderer.invoke('session:execute-bash', sessionId, command, id),
  abortBash: (sessionId: string) => ipcRenderer.invoke('session:abort-bash', sessionId),
  abortCompaction: (sessionId: string) => ipcRenderer.invoke('session:abort-compaction', sessionId),
  abortBranchSummary: (sessionId: string) => ipcRenderer.invoke('session:abort-branch-summary', sessionId),
  compactSession: (sessionId: string, instructions?: string) =>
    ipcRenderer.invoke('session:compact', sessionId, instructions),
  getSessionFileChanges: (sessionId: string) => ipcRenderer.invoke('session:file-changes', sessionId),
  getTurnFileChanges: (sessionId: string, turnId: string) => ipcRenderer.invoke('session:turn-file-changes', sessionId, turnId),
  getDisplayTurns: (sessionId: string) =>
    ipcRenderer.invoke('session:get-display-turns', sessionId),
  getTurnWindow: (sessionId: string, start: number, count: number) =>
    ipcRenderer.invoke('session:get-turn-window', sessionId, start, count),
  getTurnMessages: (sessionId: string, turnId: string) =>
    ipcRenderer.invoke('session:get-turn-messages', sessionId, turnId),
  getSessionTrees: (sessionId: string, views?: SessionTreeView[]) =>
    ipcRenderer.invoke('session:get-trees', sessionId, views),
  setSessionLabel: (sessionId: string, targetId: string, label: string, path?: string) =>
    ipcRenderer.invoke('session:set-label', sessionId, targetId, label, path),
  viewBranch: (sessionId: string, tipId: string, options?: Parameters<SessionApi['viewBranch']>[2]) =>
    ipcRenderer.invoke('session:view-branch', sessionId, tipId, options),
  forkSession: (sessionId, entryId, position) =>
    ipcRenderer.invoke('session:fork', sessionId, entryId, position),
  getSessionCapabilities: (sessionId) => ipcRenderer.invoke('session:capabilities', sessionId),
  setSessionCapability: (sessionId, group, id, enabled) => ipcRenderer.invoke('session:set-capability', sessionId, group, id, enabled),
  getControls: (sessionId: string) =>
    ipcRenderer.invoke('session:get-controls', sessionId),
  getScopedModels: () => ipcRenderer.invoke('models:get-scoped'),
  setScopedModels: (patterns: string[]) => ipcRenderer.invoke('models:set-scoped', patterns),
  onScopedModelsChanged: (listener: () => void) => {
    const handler = (): void => listener()
    ipcRenderer.on('models:scope-changed', handler)
    return () => { ipcRenderer.off('models:scope-changed', handler) }
  },
  getModelCatalog: () => ipcRenderer.invoke('models:get-catalog'),
  refreshModelCatalog: () => ipcRenderer.invoke('models:refresh-catalog'),
  getCustomModels: () => ipcRenderer.invoke('models:custom-get'),
  saveCustomProvider: (input) => ipcRenderer.invoke('models:custom-save-provider', input),
  removeCustomProvider: (providerId) => ipcRenderer.invoke('models:custom-remove-provider', providerId),
  saveCustomModel: (providerId, model) => ipcRenderer.invoke('models:custom-save-model', providerId, model),
  removeCustomModel: (providerId, modelId) => ipcRenderer.invoke('models:custom-remove-model', providerId, modelId),
  discoverCustomModels: (input) => ipcRenderer.invoke('models:custom-discover', input),
  getTokenStats: (sessionId: string) =>
    ipcRenderer.invoke('session:get-token-stats', sessionId),
  getCommands: (sessionId: string) =>
    ipcRenderer.invoke('session:get-commands', sessionId),
  exportSession: (sessionId: string) =>
    ipcRenderer.invoke('session:export', sessionId),
  setModel: (sessionId: string, provider: string, id: string) =>
    ipcRenderer.invoke('session:set-model', sessionId, provider, id),
  setThinking: (sessionId: string, level: string) =>
    ipcRenderer.invoke('session:set-thinking', sessionId, level),
  setModelThinkingPreference: (sessionId, remember) =>
    ipcRenderer.invoke('session:set-model-thinking-preference', sessionId, remember),
  followUpAction: (sessionId, index, action, mode) =>
    ipcRenderer.invoke('session:follow-up-action', sessionId, index, action, mode),
  getSidebarPrefs: () => ipcRenderer.invoke('system:get-sidebar-prefs'),
  readDirectory: (cwd: string, path: string) => ipcRenderer.invoke('files:read-directory', cwd, path),
  suggestFiles: (cwd: string, query: string) => ipcRenderer.invoke('files:suggest', cwd, query),
  searchFiles: (cwd, query, hideIgnored) => ipcRenderer.invoke('files:search', cwd, query, hideIgnored),
  cancelFileSearch: () => ipcRenderer.invoke('files:cancel-search'),
  fileMentionInfo: (cwd: string, path: string) => ipcRenderer.invoke('files:mention-info', cwd, path),
  localFileMentionInfo: (path: string) => ipcRenderer.invoke('files:local-mention-info', path),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  readFile: (cwd: string, path: string) => ipcRenderer.invoke('files:read', cwd, path),
  writeFile: (
    cwd: string,
    path: string,
    contents: string,
    options: { expected?: FileStamp; overwrite?: boolean }
  ) => ipcRenderer.invoke('files:write', cwd, path, contents, options),
  openFileExternally: (cwd: string, path: string) =>
    ipcRenderer.invoke('files:open-externally', cwd, path),
  openLocalFileExternally: (path: string) =>
    ipcRenderer.invoke('files:open-local-externally', path),
  revealFileExternally: (cwd: string, path: string) =>
    ipcRenderer.invoke('files:reveal-externally', cwd, path),
  saveFileAs: (cwd: string, path: string) =>
    ipcRenderer.invoke('files:save-as', cwd, path),
  openPreviewImageExternally: (url: string) =>
    ipcRenderer.invoke('files:open-preview-image-externally', url),
  revealPreviewImageExternally: (url: string) =>
    ipcRenderer.invoke('files:reveal-preview-image-externally', url),
  savePreviewImageAs: (payload) =>
    ipcRenderer.invoke('files:save-preview-image-as', payload),
  createFile: (cwd: string, path: string) => ipcRenderer.invoke('files:create-file', cwd, path),
  createDirectory: (cwd: string, path: string) =>
    ipcRenderer.invoke('files:create-directory', cwd, path),
  renameEntry: (cwd: string, path: string, name: string) =>
    ipcRenderer.invoke('files:rename', cwd, path, name),
  trashEntry: (cwd: string, path: string) => ipcRenderer.invoke('files:trash', cwd, path),
  copyPath: (cwd: string, path: string) => ipcRenderer.invoke('files:copy-path', cwd, path),
  readWorktreeDiff: (cwd: string) => ipcRenderer.invoke('diff:read-worktree', cwd),
  countUntrackedFiles: (cwd: string, paths: string[]) => ipcRenderer.invoke('diff:count-untracked', cwd, paths),
  readWorktreePatch: (cwd: string, scope: DiffScope) =>
    ipcRenderer.invoke('diff:read-patch', cwd, scope),
  readUntrackedFile: (cwd: string, path: string) =>
    ipcRenderer.invoke('diff:read-untracked', cwd, path),
  watchWorktreeDiff: (cwd: string) => ipcRenderer.invoke('diff:watch', cwd),
  unwatchWorktreeDiff: (cwd: string, leaseId: string) => ipcRenderer.invoke('diff:unwatch', cwd, leaseId),
  setSidebarPrefs: (patch: unknown) =>
    ipcRenderer.invoke('system:set-sidebar-prefs', patch),
  getOpenProjectSessions: () => ipcRenderer.invoke('system:get-open-project-sessions'),
  saveOpenProjectChangesTab: (cwd: string, open: boolean, activeTabId: string | null) =>
    ipcRenderer.invoke('system:save-open-project-changes-tab', cwd, open, activeTabId),
  selectOpenProjectWorkspace: (cwd: string, sessionId: string | null, activeTabId: string | null) =>
    ipcRenderer.invoke('system:select-open-project-workspace', cwd, sessionId, activeTabId),
  saveOpenProjectTabOrder: (cwd: string, tabIds: string[]) =>
    ipcRenderer.invoke('system:save-open-project-tab-order', cwd, tabIds),
  saveOpenStandaloneTabs: (tabIds: string[], activeTabId: string | null) =>
    ipcRenderer.invoke('system:save-open-standalone-tabs', tabIds, activeTabId),
  saveOpenToolTabs: (tabs) => ipcRenderer.invoke('system:save-open-tool-tabs', tabs),
  saveOpenSplitLayouts: (layouts) => ipcRenderer.invoke('system:save-open-split-layouts', layouts),
  getMcpSettings: () => ipcRenderer.invoke('mcp:get'),
  saveMcpServer: (name, config, replace, icon) => ipcRenderer.invoke('mcp:save', name, config, replace, icon),
  removeMcpServer: (name) => ipcRenderer.invoke('mcp:remove', name),
  setMcpEnabled: (name, enabled) => ipcRenderer.invoke('mcp:enable', name, enabled),
  previewMcpImport: (json, name) => ipcRenderer.invoke('mcp:preview', json, name),
  importMcpServers: (json, replaceNames, name, icon) => ipcRenderer.invoke('mcp:import', json, replaceNames, name, icon),
  searchMcpMarket: (query) => ipcRenderer.invoke('mcp:search', query),
  testMcpServer: (name) => ipcRenderer.invoke('mcp:test', name),
  loginMcpServer: (name) => ipcRenderer.invoke('mcp:login', name),
  logoutMcpServer: (name) => ipcRenderer.invoke('mcp:logout', name),
  cancelMcpLogin: () => ipcRenderer.invoke('mcp:cancel-login'),
  replyExtensionUI: (id, value, reason) => ipcRenderer.invoke('extensions:reply', id, value, reason),
  onExtensionUI: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, value: ExtensionUIEvent) => listener(value)
    ipcRenderer.on('extensions:ui', handler)
    return () => ipcRenderer.off('extensions:ui', handler)
  },
  onMcpChanged: (listener) => {
    const handler = () => listener()
    ipcRenderer.on('mcp:changed', handler)
    return () => ipcRenderer.off('mcp:changed', handler)
  },
  supportsGlass: process.argv.includes(GLASS_SURFACE_ARGUMENT),
  notifyStartupReady: () => ipcRenderer.send('window:startup-ready'),
  saveStartupBlueprint: (blueprint) => ipcRenderer.invoke('system:save-startup-blueprint', blueprint),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  onSettingsChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, update: import('../shared/settings').SettingsChanged) => listener(update)
    ipcRenderer.on('settings:changed', handler)
    return () => ipcRenderer.off('settings:changed', handler)
  },
  onSettingsSurface: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, request: import('../shared/settings').SettingsSurfaceRequest) => listener(request)
    ipcRenderer.on('settings:surface', handler)
    return () => ipcRenderer.off('settings:surface', handler)
  },
  onSettingsAgentUpdated: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, event: import('../shared/settings').SettingsAgentUpdatedEvent) => listener(event)
    ipcRenderer.on('settings:agent-updated', handler)
    return () => ipcRenderer.off('settings:agent-updated', handler)
  },
  undoAgentSettingsUpdate: (undoId) => ipcRenderer.invoke('settings:undo-agent-update', undoId),
  onQuitConfirm: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, request: import('../shared/quit').QuitConfirmRequest) => listener(request)
    ipcRenderer.on('quit:confirm', handler)
    void ipcRenderer.invoke('quit:listen')
    return () => {
      ipcRenderer.off('quit:confirm', handler)
      void ipcRenderer.invoke('quit:unlisten')
    }
  },
  ackQuitConfirm: (requestId) => ipcRenderer.invoke('quit:ack', requestId),
  replyQuitConfirm: (requestId, confirmed) => ipcRenderer.invoke('quit:reply', requestId, confirmed),
  replySettingsSurface: (requestId, error) => error === undefined
    ? ipcRenderer.invoke('settings:surface-reply', requestId)
    : ipcRenderer.invoke('settings:surface-reply', requestId, error),
  listSkills: () => ipcRenderer.invoke('skills:list'),
  checkSkillUpdate: (id) => ipcRenderer.invoke('skills:check-update', id),
  updateSkill: (id) => ipcRenderer.invoke('skills:update', id),
  setSkillEnabled: (id, enabled) => ipcRenderer.invoke('skills:enable', id, enabled),
  removeSkill: (id) => ipcRenderer.invoke('skills:remove', id),
  readSkill: (id) => ipcRenderer.invoke('skills:read', id),
  openSkillDirectory: (id) => ipcRenderer.invoke('skills:open-directory', id),
  probeSkills: (source) => ipcRenderer.invoke('skills:probe', source),
  discardSkillProbe: (token) => ipcRenderer.invoke('skills:discard-probe', token),
  installSkills: (token, paths) => ipcRenderer.invoke('skills:install', token, paths),
  searchSkillMarket: (query) => ipcRenderer.invoke('skills:search', query),
  onSkillsChanged: (listener) => {
    const handler = () => listener()
    ipcRenderer.on('skills:changed', handler)
    return () => ipcRenderer.off('skills:changed', handler)
  },
  isMemoryEnabled: (sessionId: string) => ipcRenderer.invoke('memory:enabled', sessionId),
  getMemorySettings: () => ipcRenderer.invoke('memory:get'),
  setMemorySettings: (patch: FileMemorySettingsPatch) => ipcRenderer.invoke('memory:set', patch),
  getMemoryDefaults: () => ipcRenderer.invoke('memory:defaults'),
  getObservationalMemorySettings: () => ipcRenderer.invoke('memory:observational:get'),
  setObservationalMemorySettings: (patch: MemorySettingsPatch) => ipcRenderer.invoke('memory:observational:set', patch),
  getMemoryDetail: (sessionId: string) => ipcRenderer.invoke('memory:detail', sessionId),
  getReviewSettings: () => ipcRenderer.invoke('review:config-get'),
  setReviewSettings: (patch: Record<string, string | number | boolean | null>) => ipcRenderer.invoke('review:config-set', patch),
  getWebSearchSettings: () => ipcRenderer.invoke('plugins:web-search-get'),
  setWebSearchSettings: (patch: WebSearchSettingsPatch) => ipcRenderer.invoke('plugins:web-search-set', patch),
  testWebSearch: (provider: string | null) => ipcRenderer.invoke('plugins:web-search-test', provider),
  replyReviewUI: (id: string, value: string | null) => ipcRenderer.invoke('system-plugins:review-reply', id, value),
  onSystemUI: (listener: (event: SystemUIEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: SystemUIEvent) => listener(value)
    ipcRenderer.on('system-plugins:ui', handler)
    return () => ipcRenderer.off('system-plugins:ui', handler)
  },
  onPluginsChanged: (listener: () => void): (() => void) => {
    const handler = () => listener()
    ipcRenderer.on('plugins:changed', handler)
    return () => ipcRenderer.off('plugins:changed', handler)
  },
  listSubagents: (parentSessionId: string) => ipcRenderer.invoke('subagents:list', parentSessionId),
  abortSubagent: (parentSessionId: string, id: string) => ipcRenderer.invoke('subagents:abort', parentSessionId, id),
  abortAllSubagents: (parentSessionId: string) => ipcRenderer.invoke('subagents:abort-all', parentSessionId),
  clearFinishedSubagents: (parentSessionId: string) => ipcRenderer.invoke('subagents:clear-finished', parentSessionId),
  getSubagentTranscript: (parentSessionId: string, id: string) => ipcRenderer.invoke('subagents:transcript', parentSessionId, id),
  getSubagentSettings: () => ipcRenderer.invoke('subagents:settings-get'),
  setSubagentSettings: (patch: SubagentSettingsPatch) => ipcRenderer.invoke('subagents:settings-set', patch),
  onSubagentsChanged: (listener: (update: SubagentListUpdate) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: SubagentListUpdate) => listener(value)
    ipcRenderer.on('subagents:changed', handler)
    return () => ipcRenderer.off('subagents:changed', handler)
  },
  setSendShortcut: (shortcut: string) =>
    ipcRenderer.invoke('settings:set-send-shortcut', shortcut),
  setShortcuts: (patch: unknown) => ipcRenderer.invoke('settings:set-shortcuts', patch),
  setCompletionNotifications: (enabled: boolean) =>
    ipcRenderer.invoke('settings:set-completion-notifications', enabled),
  setApprovalNotifications: (enabled: boolean) =>
    ipcRenderer.invoke('settings:set-approval-notifications', enabled),
  setLocaleSetting: (locale: string) => ipcRenderer.invoke('settings:set-locale', locale),
  setTheme: (patch: unknown) => ipcRenderer.invoke('settings:set-theme', patch),
  setOnboarding: (patch: unknown) => ipcRenderer.invoke('settings:set-onboarding', patch),
  importCustomTheme: (json, options) => ipcRenderer.invoke('settings:import-theme', json, options),
  deleteCustomTheme: (id) => ipcRenderer.invoke('settings:delete-theme', id),
  pickThemeFile: () => ipcRenderer.invoke('settings:pick-theme-file'),
  exportThemeFile: (defaultFileName, json) => ipcRenderer.invoke('settings:export-theme-file', defaultFileName, json),
  setDefaultModelSetting: (provider: string, id: string) =>
    ipcRenderer.invoke('settings:set-default-model', provider, id),
  setDefaultThinkingSetting: (level: string) =>
    ipcRenderer.invoke('settings:set-default-thinking', level),
  listProviders: () => ipcRenderer.invoke('settings:list-providers'),
  loginProvider: (providerId: string, authType: string) =>
    ipcRenderer.invoke('settings:login', providerId, authType),
  logoutProvider: (providerId: string) =>
    ipcRenderer.invoke('settings:logout', providerId),
  replyAuthPrompt: (id: string, value: string | null) =>
    ipcRenderer.invoke('settings:auth-reply', id, value),
  cancelLogin: () => ipcRenderer.invoke('settings:cancel-login'),
  onEvent: (listener: (event: unknown) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: unknown): void => listener(event)
    ipcRenderer.on('pi:event', handler)
    return () => {
      ipcRenderer.off('pi:event', handler)
    }
  },
  setVisibleNotificationSessions: (sessionIds: string[]): Promise<void> =>
    ipcRenderer.invoke('notification:set-visible-sessions', sessionIds),
  onNotificationClick: (listener: (sessionId: string) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, sessionId: string): void => listener(sessionId)
    ipcRenderer.on('notification:click', handler)
    return () => ipcRenderer.off('notification:click', handler)
  },
  onSessionWindow: (listener: (update: SessionWindowMessage) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, update: SessionWindowMessage): void => listener(update)
    ipcRenderer.on('session:window', handler)
    return () => {
      ipcRenderer.off('session:window', handler)
    }
  },
  onSessionBranchChanged: (listener: (sessionId: string, leafId: string | null) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string, leafId: string | null): void => listener(sessionId, leafId)
    ipcRenderer.on('session:branch-changed', handler)
    return () => {
      ipcRenderer.off('session:branch-changed', handler)
    }
  },
  onAuthEvent: (listener: (event: SettingsAuthEvent) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: SettingsAuthEvent): void => listener(event)
    ipcRenderer.on('settings:auth-event', handler)
    return () => {
      ipcRenderer.off('settings:auth-event', handler)
    }
  },
  onModelCatalog: (listener: (catalog: ModelCatalog) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, catalog: ModelCatalog): void => listener(catalog)
    ipcRenderer.on('models:changed', handler)
    return () => {
      ipcRenderer.off('models:changed', handler)
    }
  }
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('api', api)
} else {
  Object.assign(window, { api })
}
