/**
 * The preload is the one place where the contract turns into channel names and arguments, and nothing
 * else in the repo runs it: a handler that forgets an argument type-checks and still builds, because a
 * function with fewer parameters is assignable to one with more. These calls are the allowlist's test.
 *
 * The electron mock is process-wide, and other files in the suite need the real module, so the checks
 * run in a child process of this file.
 */
import { mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { SessionApi } from '../src/shared/api'
import { GLASS_SURFACE_ARGUMENT } from '../src/shared/surface-style'
import { runSelf } from './helpers/subprocess.ts'

async function runFixture(supportsGlass: boolean): Promise<void> {
  const invokes: { channel: string; args: unknown[] }[] = []
  const listeners: string[] = []
  let exposed: SessionApi | null = null

  mock.module('electron', () => ({
    contextBridge: {
      exposeInMainWorld: (_key: string, api: SessionApi) => {
        exposed = api
      }
    },
    webUtils: {
      getPathForFile: (file: File) => `/native/${file.name}`
    },
    ipcRenderer: {
      invoke: (channel: string, ...args: unknown[]) => {
        invokes.push({ channel, args })
        return Promise.resolve(channel === 'diff:watch' ? 'lease-1' : null)
      },
      on: (channel: string) => { listeners.push(channel) },
      off: () => {}
    }
  }))
  Object.defineProperty(process, 'contextIsolated', { value: true, configurable: true })
  await import('../src/preload/index')
  assert.ok(exposed, 'the preload exposed its api')

  const api = exposed as SessionApi
  assert.equal(api.supportsGlass, supportsGlass, 'native material capability is synchronous and needs no IPC call')
  assert.equal(api.getPathForFile(new File([''], 'note.md')), '/native/note.md', 'webUtils.getPathForFile resolves local file paths synchronously')
  assert.equal(invokes.length, 0)
  await api.browseProjectDirectories('/home', true)
  await api.searchProjectDirectories('/home', 'web', false)
  await api.cancelProjectDirectorySearch()
  await api.openProject('/home/project')
  await api.renameProject('/home/project', 'Alias')
  await api.relocateProject('/home/old', '/home/project')
  await api.moveProject({ oldCwd: '/home/project', parentDir: '/home/moved', folderName: 'renamed-project' })
  api.onRequestMoveProject(() => {})()
  await api.setModelThinkingPreference('session-1', true)
  await api.readWorktreeDiff('/repo')
  await api.readWorktreePatch('/repo', 'staged')
  await api.readUntrackedFile('/repo', 'src/new.ts')
  const leaseId = await api.watchWorktreeDiff('/repo')
  await api.unwatchWorktreeDiff('/repo', leaseId)
  api.onDiffWatchError(() => {})
  api.onSessionNames(() => {})
  api.onNotificationClick(() => {})
  await api.setCompletionNotifications(false)
  await api.setApprovalNotifications(false)
  await api.compactSession('session-1', 'Preserve decisions')
  await api.compactSession('session-2')
  await api.replyReviewUI('review-request', 'commit')
  api.onSystemUI(() => {})
  // The trailing argument is the one a short signature silently drops: the changes tab it names is what
  // the workspace records as its active tab.
  await api.selectOpenProjectWorkspace('/repo', 'session-1', 'diff:/repo')
  // Both take a whole sequence: a reorder replaces the arrangement rather than editing one tab out of it.
  await api.saveOpenProjectTabOrder('/repo', ['diff:/repo', 'session-1'])
  await api.saveOpenStandaloneTabs(['browser:1', 'terminal:2'], 'terminal:2')
  await api.retryWorktreeNaming('/repo', '/repo-worktree')
  // The tree's own writes: each takes the worktree, the row, and the name a rename is given.
  await api.createFile('/repo', 'src/thing.ts')
  await api.createDirectory('/repo', 'src/nested')
  await api.renameEntry('/repo', 'src/thing.ts', 'entry.ts')
  await api.trashEntry('/repo', 'src/entry.ts')
  await api.copyPath('/repo', 'src/entry.ts')
  await api.localFileMentionInfo('/outside/doc.md')
  await api.openLocalFileExternally('/outside/doc.md')
  await api.browser.create('browser:one', '/repo')
  await api.browser.create('browser:restored', '', 'https://example.test/saved')
  await api.browser.getState('session-1')
  await api.browser.navigate('session-1', 'http://localhost:3000')
  await api.browser.navigate('session-1', 'example.com', true)
  await api.browser.back('session-1')
  await api.browser.forward('session-1')
  await api.browser.reload('session-1')
  await api.browser.setBounds('session-1', { x: 10, y: 20, width: 500, height: 600 })
  await api.browser.setBounds('session-1', null)
  await api.browser.setSelecting('session-1', true)
  await api.browser.removeAnnotations('browser:one', ['note-1', 'note-2'])
  await api.browser.capture('session-1')
  await api.browser.snapshot('browser:one')
  await api.browser.copyUrl('browser:one')
  await api.browser.openExternal('browser:one')
  await api.browser.inspect('browser:one')
  await api.browser.allowCertificate('browser:one', 'sha256/A')
  await api.browser.listCookieSources('browser:one')
  await api.browser.previewCookies('browser:one', 'chrome:profile', 'site')
  await api.browser.importCookies('browser:one', 'chrome:profile', 'all', null)
  await api.browser.clearSiteCookies('browser:one', 'example.com')
  await api.browser.queryHistory('git')
  await api.browser.removeHistory('https://github.com/')
  await api.browser.listHistory('', { lastVisitAt: 1, url: 'https://a.test/' })
  await api.browser.clearHistory()
  await api.browser.getCacheStats()
  await api.browser.clearCache()
  await api.browser.topSites()
  await api.browser.focusPage('session-1')
  await api.browser.blurPage?.('session-1')
  await api.browser.getHistoryRecording()
  await api.browser.setHistoryRecording(false)
  api.browser.onHistoryChanged(() => {})()
  await api.browser.releaseAgent('browser:one', 'session:one')
  await api.browser.answerAgentOpen('request-1', { browserId: 'browser:one' })
  await api.browser.acceptPopup('browser:popup', 'browser:one')
  api.browser.onPopupRequest(() => {})()
  api.browser.onAgentOpenRequest(() => {})()
  await api.browser.close('session-1')
  api.browser.onCloseRequested(() => {})()
  api.browser.onDevtoolsResize(() => {})()
  api.browser.onShortcutRequested(() => {})()
  api.browser.onState(() => {})()
  api.browser.onSelection(() => {})()
  await api.bot.getSnapshot()
  await api.bot.getTimelinePage({ before: 60, limit: 60 })
  await api.bot.setSurface('bot')
  await api.bot.setComposerActivity({ hasDraft: true, typing: true })
  await api.bot.updatePreferences({ avatar: 'cat', delegateModel: { provider: 'openai', id: 'gpt-5' }, delegateThinkingLevel: 'high' })
  await api.bot.sendMessage({ text: 'hello' })
  await api.bot.toggleReaction('msg-1', '👍')
  await api.bot.retryLastMessage()
  await api.bot.abortCurrentTurn()
  await api.bot.setPermissionMode('full-access')
  await api.bot.setModel('openai', 'gpt-5')
  await api.bot.setThinking('medium')
  await api.bot.exportSession()
  await api.bot.listTasks({ status: 'active' })
  await api.bot.getTask('task-1')
  await api.bot.stopTask('task-1')
  await api.bot.takeOverTask('task-1')
  await api.bot.followupTask('task-1', 'continue')
  await api.bot.checkWorktreeCleanup('task-1')
  await api.bot.cleanupWorktree('task-1')
  await api.bot.getManagedSessionInfo('session-1')
  await api.bot.replyExternalApproval('ext:agy:sess-1', 'req-1', 'allow_once')
  api.bot.onEvent(() => {})()
  await api.persona.get()
  await api.persona.saveFile({ name: 'SOUL.md', content: 'persona', revision: null })
  await api.persona.setMood({ pleasantness: 0.6, activation: 0.4, energy: 0.8 })
  await api.persona.setObserver({ enabled: true, provider: 'test', modelId: 'observer' })
  await api.persona.setAutomatic(false)
  api.persona.onChanged(() => {})()
  api.persona.onMoodChanged(() => {})()
  await api.permissions.getPermissions()
  await api.permissions.setDefaultPermissionMode('read-only')
  await api.permissions.removePermissionDomain('/repo/.git', 'example.com')
  await api.permissions.getSessionPermission('session-1')
  await api.permissions.setSessionPermission('session-1', null)
  await api.permissions.setMcpApproval('docs', 'prompt')
  api.permissions.onPermissionsChanged(() => {})()
  await api.processes.list('session-1')
  await api.processes.stop('session-1', 'proc-1')
  await api.processes.remove('session-1', 'proc-1')
  api.processes.onChanged(() => {})()
  await api.terminal.create('terminal:one', '/repo', 80, 24)
  await api.terminal.create('terminal:two', null, 100, 30)
  await api.terminal.write('terminal:one', 'ls\r')
  await api.terminal.write('terminal:one', '\x00\x80\xff', true)
  await api.terminal.write('terminal:one', '中文', false)
  await api.terminal.clear('terminal:one')
  await api.terminal.resize('terminal:one', 120, 40)
  await api.terminal.ack('terminal:one', 512)
  await api.terminal.close('terminal:one')
  await api.terminal.getAgentState('terminal:one')
  await api.terminal.setAgentControl('terminal:one', 'session-1', 'user')
  await api.terminal.releaseAgent('terminal:one', 'session-1')
  await api.terminal.answerAgentOpen('request-1', { terminalId: 'terminal:two' })
  await api.getMemoryDetail('session-1')
  await api.dream.auditProjects()
  await api.dream.start({ audit: true, scope: { kind: 'global' } })
  await api.spaces.getSnapshot()
  await api.spaces.select('space-1')
  await api.spaces.create({ name: 'Work', icon: 'rocket', moveProjectCwd: '/repo' })
  await api.spaces.update({ id: 'space-1', name: 'Renamed', icon: null })
  await api.spaces.remove('space-1')
  await api.spaces.assignProject('/repo', 'default')
  await api.spaces.forgetProject('/repo')
  await api.spaces.rememberCwd('space-1', '/repo')
  await api.getCustomModels()
  await api.saveCustomProvider({ id: 'ollama', api: 'openai-completions', baseUrl: 'http://localhost:11434/v1', authMode: 'none', authHeader: false })
  await api.removeCustomProvider('ollama')
  await api.saveCustomModel('ollama', { id: 'qwen3:32b', reasoning: true, vision: false, contextWindow: 128000, maxTokens: 16384 })
  await api.removeCustomModel('ollama', 'qwen3:32b')
  await api.discoverCustomModels({ api: 'openai-completions', baseUrl: 'http://localhost:11434/v1', authMode: 'none' })
  await api.externalAgents.warmProvider('agy')
  await api.externalAgents.probeProviderConfigOptions('agy')
  await api.externalAgents.getAccountQuota('agy', true)
  await api.externalAgents.getTurnWindow('ext:agy:sess-1', 0, 20)
  await api.externalAgents.readArtifact('ext:agy:sess-1', '/outside/plan.md')
  await api.externalAgents.writeArtifact('ext:agy:sess-1', '/outside/plan.md', '# Plan', {
    expected: { mtimeMs: 123, size: 6 },
    overwrite: false
  })
  await api.externalAgents.watchArtifact('ext:agy:sess-1', '/outside/plan.md')
  await api.externalAgents.unwatchArtifact('ext:agy:sess-1', '/outside/plan.md')
  await api.externalAgents.openArtifactExternally('ext:agy:sess-1', '/outside/plan.md')
  await api.externalAgents.revealArtifactExternally('ext:agy:sess-1', '/outside/plan.md')
  await api.externalAgents.saveArtifactAs('ext:agy:sess-1', '/outside/plan.md')
  await api.saveFileAs('/repo', 'src/entry.ts')
  await api.openPreviewImageExternally('pig-file://local/%2Ftmp%2Fshot.png')
  await api.revealPreviewImageExternally('pig-file://local/%2Ftmp%2Fshot.png')
  await api.savePreviewImageAs({ url: 'pig-file://local/%2Ftmp%2Fshot.png' })
  await api.updater.getState()
  await api.updater.check(true)
  await api.updater.download()
  await api.updater.cancelDownload()
  await api.updater.install()
  await api.updater.openReleasePage()
  await api.updater.setAutoCheck(false)
  await api.updater.skipVersion('0.0.6')
  await api.windowControls.getState()
  await api.windowControls.minimize()
  await api.windowControls.toggleMaximize()
  await api.windowControls.close()
  api.windowControls.onStateChanged(() => {})()
  api.updater.onStateChanged(() => {})()
  api.externalAgents.onEvent(() => {})()
  api.spaces.onChanged(() => {})()
  api.terminal.onAgentOpenRequest(() => {})()
  api.terminal.onAgentState(() => {})()
  api.terminal.onEvent(() => {})()

  assert.deepEqual(invokes, [
    { channel: 'project:browse-directories', args: ['/home', true, undefined] },
    { channel: 'project:search-directories', args: ['/home', 'web', false] },
    { channel: 'project:cancel-directory-search', args: [] },
    { channel: 'session:open-project', args: ['/home/project'] },
    { channel: 'project:rename', args: ['/home/project', 'Alias'] },
    { channel: 'project:relocate', args: ['/home/old', '/home/project'] },
    { channel: 'project:move', args: [{ oldCwd: '/home/project', parentDir: '/home/moved', folderName: 'renamed-project' }] },
    { channel: 'session:set-model-thinking-preference', args: ['session-1', true] },
    { channel: 'diff:read-worktree', args: ['/repo'] },
    { channel: 'diff:read-patch', args: ['/repo', 'staged'] },
    { channel: 'diff:read-untracked', args: ['/repo', 'src/new.ts'] },
    { channel: 'diff:watch', args: ['/repo'] },
    { channel: 'diff:unwatch', args: ['/repo', 'lease-1'] },
    { channel: 'settings:set-completion-notifications', args: [false] },
    { channel: 'settings:set-approval-notifications', args: [false] },
    { channel: 'session:compact', args: ['session-1', 'Preserve decisions'] },
    { channel: 'session:compact', args: ['session-2', undefined] },
    { channel: 'system-plugins:review-reply', args: ['review-request', 'commit'] },
    {
      channel: 'system:select-open-project-workspace',
      args: ['/repo', 'session-1', 'diff:/repo']
    },
    {
      channel: 'system:save-open-project-tab-order',
      args: ['/repo', ['diff:/repo', 'session-1']]
    },
    {
      channel: 'system:save-open-standalone-tabs',
      args: [['browser:1', 'terminal:2'], 'terminal:2']
    },
    { channel: 'project:retry-worktree-naming', args: ['/repo', '/repo-worktree'] },
    { channel: 'files:create-file', args: ['/repo', 'src/thing.ts'] },
    { channel: 'files:create-directory', args: ['/repo', 'src/nested'] },
    { channel: 'files:rename', args: ['/repo', 'src/thing.ts', 'entry.ts'] },
    { channel: 'files:trash', args: ['/repo', 'src/entry.ts'] },
    { channel: 'files:copy-path', args: ['/repo', 'src/entry.ts'] },
    { channel: 'files:local-mention-info', args: ['/outside/doc.md'] },
    { channel: 'files:open-local-externally', args: ['/outside/doc.md'] },
    { channel: 'browser:create', args: ['browser:one', '/repo'] },
    { channel: 'browser:create', args: ['browser:restored', '', 'https://example.test/saved'] },
    { channel: 'browser:get-state', args: ['session-1'] },
    { channel: 'browser:navigate', args: ['session-1', 'http://localhost:3000'] },
    { channel: 'browser:navigate', args: ['session-1', 'example.com', true] },
    { channel: 'browser:back', args: ['session-1'] },
    { channel: 'browser:forward', args: ['session-1'] },
    { channel: 'browser:reload', args: ['session-1'] },
    { channel: 'browser:set-bounds', args: ['session-1', { x: 10, y: 20, width: 500, height: 600 }] },
    { channel: 'browser:set-bounds', args: ['session-1', null] },
    { channel: 'browser:set-selecting', args: ['session-1', true, undefined] },
    { channel: 'browser:remove-annotations', args: ['browser:one', ['note-1', 'note-2']] },
    { channel: 'browser:capture', args: ['session-1'] },
    { channel: 'browser:snapshot', args: ['browser:one'] },
    { channel: 'browser:copy-url', args: ['browser:one'] },
    { channel: 'browser:open-external', args: ['browser:one'] },
    { channel: 'browser:inspect', args: ['browser:one'] },
    { channel: 'browser:allow-certificate', args: ['browser:one', 'sha256/A'] },
    { channel: 'browser:list-cookie-sources', args: ['browser:one'] },
    { channel: 'browser:preview-cookies', args: ['browser:one', 'chrome:profile', 'site'] },
    { channel: 'browser:import-cookies', args: ['browser:one', 'chrome:profile', 'all', null] },
    { channel: 'browser:clear-site-cookies', args: ['browser:one', 'example.com'] },
    { channel: 'browser:history-query', args: ['git', 8] },
    { channel: 'browser:history-remove', args: ['https://github.com/'] },
    { channel: 'browser:history-list', args: ['', { lastVisitAt: 1, url: 'https://a.test/' }, 50] },
    { channel: 'browser:history-clear', args: [] },
    { channel: 'browser:cache-stats', args: [] },
    { channel: 'browser:cache-clear', args: [] },
    { channel: 'browser:history-top', args: [8] },
    { channel: 'browser:focus-page', args: ['session-1'] },
    { channel: 'browser:blur-page', args: ['session-1'] },
    { channel: 'browser:history-recording', args: [] },
    { channel: 'browser:history-set-recording', args: [false] },
    { channel: 'browser:release-agent', args: ['browser:one', 'session:one'] },
    { channel: 'browser:agent-open-answer', args: ['request-1', { browserId: 'browser:one' }] },
    { channel: 'browser:accept-popup', args: ['browser:popup', 'browser:one'] },
    { channel: 'browser:close', args: ['session-1'] },
    { channel: 'bot:snapshot', args: [] },
    { channel: 'bot:timeline-page', args: [{ before: 60, limit: 60 }] },
    { channel: 'bot:set-surface', args: ['bot'] },
    { channel: 'bot:composer-activity', args: [{ hasDraft: true, typing: true }] },
    { channel: 'bot:update-preferences', args: [{ avatar: 'cat', delegateModel: { provider: 'openai', id: 'gpt-5' }, delegateThinkingLevel: 'high' }] },
    { channel: 'bot:send', args: [{ text: 'hello' }] },
    { channel: 'bot:toggle-reaction', args: ['msg-1', '👍'] },
    { channel: 'bot:retry-last', args: [] },
    { channel: 'bot:abort', args: [] },
    { channel: 'bot:set-permission', args: ['full-access'] },
    { channel: 'bot:set-model', args: ['openai', 'gpt-5'] },
    { channel: 'bot:set-thinking', args: ['medium'] },
    { channel: 'bot:export', args: [] },
    { channel: 'bot:list-tasks', args: [{ status: 'active' }] },
    { channel: 'bot:get-task', args: ['task-1'] },
    { channel: 'bot:stop-task', args: ['task-1'] },
    { channel: 'bot:takeover-task', args: ['task-1'] },
    { channel: 'bot:followup-task', args: ['task-1', 'continue'] },
    { channel: 'bot:check-worktree-cleanup', args: ['task-1'] },
    { channel: 'bot:cleanup-worktree', args: ['task-1'] },
    { channel: 'bot:managed-session', args: ['session-1'] },
    { channel: 'bot:reply-external-approval', args: ['ext:agy:sess-1', 'req-1', 'allow_once'] },
    { channel: 'persona:get', args: [] },
    { channel: 'persona:save-file', args: [{ name: 'SOUL.md', content: 'persona', revision: null }] },
    { channel: 'persona:set-mood', args: [{ pleasantness: 0.6, activation: 0.4, energy: 0.8 }] },
    { channel: 'persona:set-observer', args: [{ enabled: true, provider: 'test', modelId: 'observer' }] },
    { channel: 'persona:set-automatic', args: [false] },
    { channel: 'permissions:get', args: [] },
    { channel: 'permissions:set-default-mode', args: ['read-only'] },
    { channel: 'permissions:remove-domain', args: ['/repo/.git', 'example.com'] },
    { channel: 'permissions:get-session', args: ['session-1'] },
    { channel: 'permissions:set-session', args: ['session-1', null] },
    { channel: 'permissions:set-mcp-approval', args: ['docs', 'prompt'] },
    { channel: 'processes:list', args: ['session-1'] },
    { channel: 'processes:stop', args: ['session-1', 'proc-1'] },
    { channel: 'processes:remove', args: ['session-1', 'proc-1'] },
    { channel: 'terminal:create', args: ['terminal:one', '/repo', 80, 24] },
    { channel: 'terminal:create', args: ['terminal:two', null, 100, 30] },
    { channel: 'terminal:write', args: ['terminal:one', 'ls\r'] },
    { channel: 'terminal:write', args: ['terminal:one', '\x00\x80\xff', true] },
    { channel: 'terminal:write', args: ['terminal:one', '中文', false] },
    { channel: 'terminal:clear', args: ['terminal:one'] },
    { channel: 'terminal:resize', args: ['terminal:one', 120, 40] },
    { channel: 'terminal:ack', args: ['terminal:one', 512] },
    { channel: 'terminal:close', args: ['terminal:one'] },
    { channel: 'terminal:get-agent-state', args: ['terminal:one'] },
    { channel: 'terminal:set-agent-control', args: ['terminal:one', 'session-1', 'user'] },
    { channel: 'terminal:release-agent', args: ['terminal:one', 'session-1'] },
    { channel: 'terminal:agent-open-answer', args: ['request-1', { terminalId: 'terminal:two' }] },
    { channel: 'memory:detail', args: ['session-1'] },
    { channel: 'memory:dream:audit-projects', args: [] },
    { channel: 'memory:dream:start', args: [{ audit: true, scope: { kind: 'global' } }] },
    { channel: 'spaces:snapshot', args: [] },
    { channel: 'spaces:select', args: ['space-1'] },
    { channel: 'spaces:create', args: [{ name: 'Work', icon: 'rocket', moveProjectCwd: '/repo' }] },
    { channel: 'spaces:update', args: [{ id: 'space-1', name: 'Renamed', icon: null }] },
    { channel: 'spaces:remove', args: ['space-1'] },
    { channel: 'spaces:assign-project', args: ['/repo', 'default'] },
    { channel: 'spaces:forget-project', args: ['/repo'] },
    { channel: 'spaces:remember-cwd', args: ['space-1', '/repo'] },
    { channel: 'models:custom-get', args: [] },
    { channel: 'models:custom-save-provider', args: [{ id: 'ollama', api: 'openai-completions', baseUrl: 'http://localhost:11434/v1', authMode: 'none', authHeader: false }] },
    { channel: 'models:custom-remove-provider', args: ['ollama'] },
    { channel: 'models:custom-save-model', args: ['ollama', { id: 'qwen3:32b', reasoning: true, vision: false, contextWindow: 128000, maxTokens: 16384 }] },
    { channel: 'models:custom-remove-model', args: ['ollama', 'qwen3:32b'] },
    { channel: 'models:custom-discover', args: [{ api: 'openai-completions', baseUrl: 'http://localhost:11434/v1', authMode: 'none' }] },
    { channel: 'external-agent:warm-provider', args: ['agy', undefined] },
    { channel: 'external-agent:probe-provider-options', args: ['agy'] },
    { channel: 'external-agent:get-account-quota', args: ['agy', true] },
    { channel: 'external-agent:get-turn-window', args: ['ext:agy:sess-1', 0, 20] },
    { channel: 'external-agent:read-artifact', args: ['ext:agy:sess-1', '/outside/plan.md'] },
    {
      channel: 'external-agent:write-artifact',
      args: ['ext:agy:sess-1', '/outside/plan.md', '# Plan', { expected: { mtimeMs: 123, size: 6 }, overwrite: false }]
    },
    { channel: 'external-agent:watch-artifact', args: ['ext:agy:sess-1', '/outside/plan.md'] },
    { channel: 'external-agent:unwatch-artifact', args: ['ext:agy:sess-1', '/outside/plan.md'] },
    { channel: 'external-agent:open-artifact-externally', args: ['ext:agy:sess-1', '/outside/plan.md'] },
    { channel: 'external-agent:reveal-artifact-externally', args: ['ext:agy:sess-1', '/outside/plan.md'] },
    { channel: 'external-agent:save-artifact-as', args: ['ext:agy:sess-1', '/outside/plan.md'] },
    { channel: 'files:save-as', args: ['/repo', 'src/entry.ts'] },
    { channel: 'files:open-preview-image-externally', args: ['pig-file://local/%2Ftmp%2Fshot.png'] },
    { channel: 'files:reveal-preview-image-externally', args: ['pig-file://local/%2Ftmp%2Fshot.png'] },
    { channel: 'files:save-preview-image-as', args: [{ url: 'pig-file://local/%2Ftmp%2Fshot.png' }] },
    { channel: 'updater:get-state', args: [] },
    { channel: 'updater:check', args: [true] },
    { channel: 'updater:download', args: [] },
    { channel: 'updater:cancel-download', args: [] },
    { channel: 'updater:install', args: [] },
    { channel: 'updater:open-release-page', args: [] },
    { channel: 'updater:set-auto-check', args: [false] },
    { channel: 'updater:skip-version', args: ['0.0.6'] },
    { channel: 'window:get-state', args: [] },
    { channel: 'window:minimize', args: [] },
    { channel: 'window:toggle-maximize', args: [] },
    { channel: 'window:close', args: [] }
  ])
  assert.ok(listeners.includes('window:state-changed'))
  assert.ok(listeners.includes('updater:state-changed'))
  assert.ok(listeners.includes('external-agent:event'))
  assert.ok(listeners.includes('spaces:changed'))
  assert.ok(listeners.includes('projects:request-move'))
  assert.ok(listeners.includes('diff:watch-error'), 'the preload exposes watch failures')
  assert.ok(listeners.includes('session:names'), 'the preload exposes names found after a listing')
  assert.ok(listeners.includes('notification:click'), 'the preload exposes completion notification clicks')
  assert.ok(listeners.includes('system-plugins:ui'))
  assert.ok(listeners.includes('browser:close-tab-requested'))
  assert.ok(listeners.includes('browser:devtools-resize'))
  assert.ok(listeners.includes('browser:popup-request'))
  assert.ok(listeners.includes('browser:agent-open-request'))
  assert.ok(listeners.includes('browser:state'))
  assert.ok(listeners.includes('permissions:changed'))
  assert.ok(listeners.includes('bot:event'))
  assert.ok(listeners.includes('persona:changed'), 'open persona settings learn about conversation changes')
  assert.ok(listeners.includes('persona:mood-changed'), 'renderer learns about mood shifts for avatar and whisper feedback')
  assert.ok(listeners.includes('browser:selection'))
  assert.ok(listeners.includes('terminal:event'))
  assert.ok(listeners.includes('processes:changed'))
  assert.ok(listeners.includes('terminal:agent-open-request'))
  assert.ok(listeners.includes('terminal:agent-state'))
  assert.equal('replyPluginUI' in api, false)
  assert.equal('onPluginUI' in api, false)
}

if (process.argv[2] === '--preload-api-fixture') {
  await runFixture(process.argv[3] === 'true')
} else {
  for (const supportsGlass of [false, true]) test(`the preload exposes material support (${supportsGlass}) and forwards IPC arguments`, async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(
      import.meta.path,
      ['--preload-api-fixture', String(supportsGlass), ...(supportsGlass ? [GLASS_SURFACE_ARGUMENT] : [])],
      { cwd: new URL('..', import.meta.url).pathname, timeoutMs: 12_000 }
    )
    assert.equal(code, 0, stderr || stdout)
  })
}
