import { test } from 'bun:test'
import assert from 'node:assert/strict'
import type { OpenTab } from '../src/renderer/src/stores/sessions/types'
import { persistableIds, sameScopeTabs, neighbourTab } from '../src/renderer/src/stores/sessions/tab-order'
import { halfSwitch, visibleTabsFor } from '../src/renderer/src/components/tab-strip'
import { runSelf } from './helpers/subprocess.ts'

const tab = (id: string, kind: OpenTab['kind'], cwd = '/project'): OpenTab => ({
  id, kind, cwd, title: id, loadState: 'ready'
})

if (!process.argv.includes('--browser-tabs-fixture')) test('browser and terminal tabs share their strip scope and its saved order', () => {
  const project = tab('project', 'project')
  const browser = tab('browser:project', 'browser')
  const standaloneBrowser = tab('browser:standalone', 'browser', '')
  const other = tab('browser:other', 'browser', '/other')
  const terminal = tab('terminal:project', 'terminal')
  const standaloneTerminal = tab('terminal:standalone', 'terminal', '')
  const pinnedFile: OpenTab = { ...tab('file:/project\u0000README.md', 'file'), path: 'README.md', preview: false }
  const previewFile: OpenTab = { ...tab('file:/project\u0000preview.md', 'file'), path: 'preview.md', preview: true }
  assert.deepEqual(
    persistableIds([project, terminal, standaloneTerminal, pinnedFile, previewFile]),
    ['project', terminal.id, standaloneTerminal.id, pinnedFile.id]
  )
  assert.deepEqual(sameScopeTabs([project, terminal, standaloneBrowser, standaloneTerminal], standaloneTerminal), [standaloneBrowser, standaloneTerminal])
  const tabs = [project, browser, standaloneTerminal, standaloneBrowser, other]
  assert.deepEqual(persistableIds(tabs), tabs.map((item) => item.id))
  assert.deepEqual(sameScopeTabs(tabs, browser), [project, browser])
  assert.deepEqual(sameScopeTabs(tabs, standaloneBrowser), [standaloneTerminal, standaloneBrowser])
  assert.deepEqual(visibleTabsFor(tabs, 'projects', null), [standaloneTerminal, standaloneBrowser])
  assert.deepEqual(visibleTabsFor(tabs, 'projects', '/project'), [project, browser])
  assert.equal(neighbourTab(tabs, standaloneBrowser)?.id, standaloneTerminal.id)
  assert.equal(neighbourTab(tabs, project)?.id, browser.id)
  assert.deepEqual(halfSwitch(tabs, 'projects', standaloneBrowser.id, null, '/project', new Set()), { kind: 'project', cwd: '/project' })
  assert.deepEqual(halfSwitch(tabs, 'kanban', browser.id, '/project', '/project', new Set()), { kind: 'none' })
  assert.deepEqual(halfSwitch(tabs, 'projects', browser.id, '/project', '/project', new Set()), { kind: 'none' })
})

async function fixture() {
  const browserCreates: string[] = []
  const browserScopes: string[] = []
  const browserCloses: string[] = []
  const writes: unknown[] = []
  const toolWrites: unknown[] = []
  const piCalls: string[] = []
  const answers: unknown[][] = []
  let create: (id: string) => Promise<unknown> = async () => ({})
  let acceptPopup: (id: string) => Promise<{ title: string }> = async () => ({ title: 'Popup' })
  const api = new Proxy({
    browser: {
      create: async (id: string, cwd: string) => { browserCreates.push(id); browserScopes.push(cwd); return create(id) },
      close: async (id: string) => { browserCloses.push(id) },
      acceptPopup: (id: string) => acceptPopup(id),
      answerAgentOpen: async (...args: unknown[]) => { answers.push(args) }
    },
    saveOpenProjectTabOrder: async (...args: unknown[]) => { writes.push(args) },
    saveOpenProjectChangesTab: async (...args: unknown[]) => { writes.push(args) },
    selectOpenProjectWorkspace: async (...args: unknown[]) => { writes.push(args) },
    saveOpenStandaloneTabs: async (...args: unknown[]) => { writes.push(args) },
    saveOpenToolTabs: async (...args: unknown[]) => { toolWrites.push(args) },
    saveOpenSplitLayouts: async () => {},
    listWorktreeSessions: async () => []
  }, {
    get(target, key) {
      if (key in target) return Reflect.get(target, key)
      return async () => { piCalls.push(String(key)); throw new Error(`Unexpected Pi call: ${String(key)}`) }
    }
  })
  Object.assign(globalThis, { window: { api } })
  const { useSessionsStore: store, selectActiveSessionId } = await import('../src/renderer/src/stores/sessions')
  const { useSplitLayoutStore: split } = await import('../src/renderer/src/stores/split-layout')
  store.setState({ workspaceRestoreReady: true })
  const state = () => store.getState()
  await state().openBrowserTab('/project')
  const first = state().openTabs[0]
  assert.equal(first.kind, 'browser')
  assert.equal(browserScopes.at(-1), '/project')
  assert.match(first.id, /^browser:/)
  assert.equal(state().activeTabId, first.id)
  assert.equal(selectActiveSessionId(state()), null)
  assert.deepEqual(state().runtime, {})
  await state().openBrowserTab('/project')
  const second = state().openTabs[1]
  assert.notEqual(first.id, second.id)
  store.setState({ openTabs: state().openTabs.map((item) => ({ ...item, loadState: 'cold' })) })
  await state().activateTab(first.id)
  assert.equal(state().activeTabId, first.id)
  assert.deepEqual(state().runtime, {})
  state().reorderTabs([second.id, first.id])
  await state().selectProjectCwd('/other')
  await state().selectProjectCwd('/project')
  assert.equal(state().activeTabId, first.id)
  assert.equal(state().openTabs.length, 2)
  // They come back after a restart: membership goes to main, and order and selection with their strip.
  assert.deepEqual(toolWrites.at(-1), [[
    { id: second.id, kind: 'browser', cwd: '/project', targetSessionId: null },
    { id: first.id, kind: 'browser', cwd: '/project', targetSessionId: null }
  ]])
  assert.ok(writes.some((item) => JSON.stringify(item) === JSON.stringify(['/project', [second.id, first.id]])))
  assert.deepEqual(writes.at(-1), ['/project', null, first.id])

  split.getState().splitTab(first.id, second.id, 'right')
  state().closeTab(first.id)
  assert.equal(state().activeTabId, second.id)
  assert.deepEqual(browserCloses, [first.id])
  state().closeTab(second.id)
  assert.equal(state().openTabs.length, 0)

  let resolve!: (value: unknown) => void
  create = () => new Promise((done) => { resolve = done })
  const pending = state().openBrowserTab('/project')
  await state().openChangesTab('/other')
  const selected = state().activeTabId
  resolve({})
  await pending
  assert.equal(state().activeTabId, selected)
  assert.equal(state().openTabs.filter((item) => item.kind === 'browser').length, 1)
  create = async () => { throw new Error('creation failed') }
  await assert.rejects(state().openBrowserTab('/project'), /creation failed/)
  assert.equal(state().openTabs.filter((item) => item.kind === 'browser').length, 1)

  create = async () => ({})
  const session = tab('real', 'project')
  const dropped = state().openTabs.find((tab) => tab.kind === 'browser')!.id
  store.setState({ openTabs: [session], activeTabId: session.id, activeSessionByCwd: { '/project': session.id } })
  assert.ok(browserCloses.includes(dropped), 'project/catalog removal also disposes browser resources')
  await state().openBrowserTab('/project')
  assert.equal(state().openTabs.at(-1)?.browserTargetSessionId, session.id)
  const { answerBrowserAgentOpen } = await import('../src/renderer/src/hooks/useBrowserAgentRequests')
  const beforeAgent = { active: state().activeTabId, cwd: state().currentProjectCwd }
  await answerBrowserAgentOpen({ requestId: 'r1', sessionId: session.id })
  const agentTab = state().openTabs.at(-1)!
  assert.deepEqual(answers.at(-1), ['r1', { browserId: agentTab.id }])
  assert.equal(agentTab.kind, 'browser')
  assert.equal(agentTab.cwd, '/project', 'agent tabs open in the session worktree')
  assert.equal(agentTab.browserTargetSessionId, session.id)
  assert.deepEqual({ active: state().activeTabId, cwd: state().currentProjectCwd }, beforeAgent, 'agent tabs open in the background')
  await answerBrowserAgentOpen({ requestId: 'activate', sessionId: session.id, action: 'activate', browserId: agentTab.id })
  assert.equal(state().activeTabId, agentTab.id, 'only an explicit activation changes the visible tab')
  assert.deepEqual(answers.at(-1), ['activate', { browserId: agentTab.id }])
  await answerBrowserAgentOpen({ requestId: 'missing', sessionId: session.id, action: 'activate', browserId: 'browser:missing' })
  assert.deepEqual(answers.at(-1), ['missing', { error: 'The browser tab is no longer open' }])
  await answerBrowserAgentOpen({ requestId: 'close', sessionId: 'closed-session', action: 'close', browserId: agentTab.id })
  assert.equal(state().openTabs.some(tab => tab.id === agentTab.id), false, 'authorized cleanup still removes the browser if its requesting session closed')
  assert.ok(browserCloses.includes(agentTab.id))
  assert.deepEqual(answers.at(-1), ['close', { browserId: agentTab.id }])
  await answerBrowserAgentOpen({ requestId: 'closed-again', sessionId: session.id, action: 'close', browserId: agentTab.id })
  assert.deepEqual(answers.at(-1), ['closed-again', { browserId: agentTab.id }], 'late UI cleanup is idempotent')
  await answerBrowserAgentOpen({ requestId: 'r2', sessionId: 'closed-session' })
  assert.deepEqual(answers.at(-1), ['r2', { error: 'The session is not open in this window' }])
  create = async () => { throw new Error('view refused') }
  await answerBrowserAgentOpen({ requestId: 'r3', sessionId: session.id })
  assert.deepEqual(answers.at(-1), ['r3', { error: 'view refused' }])
  create = async () => ({})
  await state().openBrowserTab()
  const chatBrowser = state().openTabs.at(-1)!
  assert.equal(chatBrowser.cwd, '')
  assert.equal(state().currentProjectCwd, null)
  state().reorderTabs([chatBrowser.id])
  state().closeTab(chatBrowser.id)
  assert.equal(state().currentProjectCwd, null)
  assert.deepEqual(piCalls, [])
  assert.deepEqual(state().runtime, {})
  assert.ok(JSON.stringify(toolWrites).includes(chatBrowser.id), 'a chat browser is saved while open')
  assert.ok(!JSON.stringify(toolWrites.at(-1)).includes(chatBrowser.id), 'and dropped once closed')
  assert.equal(new Set(browserCreates).size, browserCreates.length)

  const source = { ...tab('browser:source', 'browser'), browserTargetSessionId: 'real' }
  store.setState({ openTabs: [source], activeTabId: source.id, currentProjectCwd: '/project' })
  const createsBefore = browserCreates.length
  await state().adoptBrowserPopup({ browserId: 'browser:popup', sourceBrowserId: source.id, background: false })
  assert.equal(state().activeTabId, 'browser:popup')
  assert.equal(state().openTabs.at(-1)?.browserTargetSessionId, 'real')
  assert.equal(state().openTabs.at(-1)?.cwd, '/project')
  assert.equal(browserCreates.length, createsBefore, 'adopt the existing native view, never create/replay its navigation')
  await state().adoptBrowserPopup({ browserId: 'browser:bg', sourceBrowserId: source.id, background: false })
  assert.equal(state().activeTabId, 'browser:popup', 'a non-active source cannot steal selection')
  store.setState({ activeTabId: source.id })
  await state().adoptBrowserPopup({ browserId: 'browser:bg-explicit', sourceBrowserId: source.id, background: true })
  assert.equal(state().activeTabId, source.id)
  let finishPopup!: (value: { title: string }) => void
  acceptPopup = () => new Promise(resolve => { finishPopup = resolve })
  const late = state().adoptBrowserPopup({ browserId: 'browser:late', sourceBrowserId: source.id, background: false })
  state().closeTab(source.id)
  finishPopup({ title: 'Late' })
  await late
  assert.ok(browserCloses.includes('browser:late'))
  assert.ok(!state().openTabs.some(tab => tab.id === 'browser:late'))
  assert.deepEqual(state().runtime, {}, 'popups never create or inherit a Pi runtime')

  const terminal = state().openTerminalTab('/project')
  assert.match(terminal, /^terminal:/)
  assert.equal(state().activeTabId, terminal)
  assert.equal(state().currentProjectCwd, '/project')
  assert.deepEqual(writes.at(-1), ['/project', state().activeSessionByCwd['/project'] ?? null, terminal], 'opening a terminal saves it as the selection')
  assert.equal(selectActiveSessionId(state()), null, 'a terminal owns no Pi session')
  state().closeTab(terminal)
  assert.equal(state().openTabs.some((item) => item.id === terminal), false)
  const homeTerminal = state().openTerminalTab(null)
  assert.equal(state().openTabs.find((item) => item.id === homeTerminal)?.cwd, '', 'outside a project the terminal starts at home')
  assert.equal(state().currentProjectCwd, null)
  state().closeTab(homeTerminal)
  assert.deepEqual(piCalls, [])
}

if (process.argv.includes('--browser-tabs-fixture')) {
  await fixture()
} else {
  test('browser lifecycle creates independent views, never Pi sessions, and supports split and stale selection', async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--browser-tabs-fixture'])
    assert.equal(code, 0, stdout + stderr)
  })
}
