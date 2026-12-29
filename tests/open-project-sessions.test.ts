import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import * as atomicWrite from '../src/main/atomic-write'

mock.module('electron', () => ({ app: { isPackaged: false } }))
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

type StateModule = typeof import('../src/main/open-project-sessions')

let root = ''
let state: StateModule
const previousPigDir = process.env.PIG_DIR

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pig-open-project-sessions-'))
  process.env.PIG_DIR = root
  state = await import('../src/main/open-project-sessions')
})

beforeEach(async () => {
  await rm(join(root, 'open-project-sessions.json'), { force: true, recursive: true })
  await rm(join(root, 'open-project-sessions.json.corrupt'), { force: true })
})

afterAll(async () => {
  if (previousPigDir === undefined) delete process.env.PIG_DIR
  else process.env.PIG_DIR = previousPigDir
  await rm(root, { recursive: true, force: true })
})

describe('open project sessions', () => {
  test('serializes concurrent opens and keeps workspace order', async () => {
    const cwd = join(root, 'project')
    await Promise.all([
      state.rememberOpenProjectSession(cwd, 'one'),
      state.rememberOpenProjectSession(cwd, 'two')
    ])
    await state.selectOpenProjectWorkspace(cwd, 'two', 'two')

    expect(await state.loadOpenProjectSessions()).toEqual({
      currentCwd: resolve(cwd),
      workspaces: [{
        cwd: resolve(cwd),
        sessionIds: ['one', 'two'],
        activeSessionId: 'two',
        changesOpen: false,
        activeTabId: 'two',
        tabOrder: ['one', 'two']
      }],
      standaloneOrder: [],
      activeStandaloneTabId: null, tools: []
    })
  })

  test('closing is not deletion and picks the last remaining session', async () => {
    const cwd = join(root, 'project')
    await state.rememberOpenProjectSession(cwd, 'one')
    await state.rememberOpenProjectSession(cwd, 'two')
    await state.selectOpenProjectWorkspace(cwd, 'two', 'two')
    await state.forgetOpenProjectSession('two')

    expect(await state.loadOpenProjectSessions()).toEqual({
      currentCwd: resolve(cwd),
      workspaces: [{
        cwd: resolve(cwd),
        sessionIds: ['one'],
        activeSessionId: 'one',
        changesOpen: false,
        activeTabId: 'one',
        tabOrder: ['one']
      }],
      standaloneOrder: [],
      activeStandaloneTabId: null, tools: []
    })
  })

  test('removes deleted worktrees and their current selection', async () => {
    const first = join(root, 'first')
    const second = join(root, 'second')
    await state.rememberOpenProjectSession(first, 'one')
    await state.rememberOpenProjectSession(second, 'two')
    await state.selectOpenProjectWorkspace(first, 'one', 'one')
    await state.removeOpenProjectWorkspaces([first])

    expect(await state.loadOpenProjectSessions()).toEqual({
      currentCwd: null,
      workspaces: [{
        cwd: resolve(second),
        sessionIds: ['two'],
        activeSessionId: 'two',
        changesOpen: false,
        activeTabId: 'two',
        tabOrder: ['two']
      }],
      standaloneOrder: [],
      activeStandaloneTabId: null, tools: []
    })
  })

  // The strip's selection is not the active session: a worktree can be left reading its changes tab, and
  // that is what has to come back — not the session behind it.
  test('remembers a changes tab as the active tab of its worktree', async () => {
    const cwd = join(root, 'project')
    await state.rememberOpenProjectSession(cwd, 'one')
    await state.selectOpenProjectWorkspace(cwd, 'one', `diff:${resolve(cwd)}`)

    expect(await state.loadOpenProjectSessions()).toEqual({
      currentCwd: resolve(cwd),
      workspaces: [{
        cwd: resolve(cwd),
        sessionIds: ['one'],
        activeSessionId: 'one',
        changesOpen: false,
        activeTabId: `diff:${resolve(cwd)}`,
        tabOrder: ['one']
      }],
      standaloneOrder: [],
      activeStandaloneTabId: null, tools: []
    })
  })

  test('normalizes malformed persisted state without throwing', async () => {
    await writeFile(join(root, 'open-project-sessions.json'), JSON.stringify({
      version: 1,
      currentCwd: 42,
      workspaces: [
        { cwd: join(root, 'project'), sessionIds: ['one', 'one', null], activeSessionId: 'missing' },
        { cwd: '', sessionIds: ['bad'] }
      ]
    }))

    expect(await state.loadOpenProjectSessions()).toEqual({
      currentCwd: null,
      workspaces: [{
        cwd: resolve(join(root, 'project')),
        sessionIds: ['one'],
        activeSessionId: 'one',
        changesOpen: false,
        activeTabId: 'one',
        tabOrder: ['one']
      }],
      standaloneOrder: [],
      activeStandaloneTabId: null, tools: []
    })
  })

  test('a version 1 file restores with no changes tab and keeps the active session', async () => {
    const cwd = join(root, 'legacy')
    await writeFile(join(root, 'open-project-sessions.json'), JSON.stringify({
      version: 1,
      currentCwd: cwd,
      workspaces: [{ cwd, sessionIds: ['one'], activeSessionId: 'one' }]
    }))

    expect(await state.loadOpenProjectSessions()).toEqual({
      currentCwd: resolve(cwd),
      workspaces: [{
        cwd: resolve(cwd),
        sessionIds: ['one'],
        activeSessionId: 'one',
        changesOpen: false,
        activeTabId: 'one',
        tabOrder: ['one']
      }],
      standaloneOrder: [],
      activeStandaloneTabId: null, tools: []
    })
  })

  test('keeps an open changes tab for a worktree that has no session left', async () => {
    const cwd = join(root, 'changes-only')
    await state.saveOpenProjectChangesTab(cwd, true, `diff:${cwd}`)

    const loaded = await state.loadOpenProjectSessions()
    expect(loaded.currentCwd).toBe(resolve(cwd))
    expect(loaded.workspaces).toEqual([{
      cwd: resolve(cwd),
      sessionIds: [],
      activeSessionId: null,
      changesOpen: true,
      activeTabId: `diff:${cwd}`,
      tabOrder: [`diff:${resolve(cwd)}`]
    }])

    await state.forgetOpenProjectSession('nothing')
    expect((await state.loadOpenProjectSessions()).workspaces).toHaveLength(1)

    await state.saveOpenProjectChangesTab(cwd, false, null)
    await state.forgetOpenProjectSession('nothing')
    expect((await state.loadOpenProjectSessions()).workspaces).toEqual([])
  })

  test('a version 2 file restores its diff tabs as one open changes tab', async () => {
    const cwd = join(root, 'legacy-diffs')
    await writeFile(join(root, 'open-project-sessions.json'), JSON.stringify({
      version: 2,
      currentCwd: cwd,
      workspaces: [{
        cwd,
        sessionIds: [],
        activeSessionId: null,
        diffTabs: [{ path: 'src/a.ts', scope: 'unstaged' }],
        activeTabId: 'diff:unstaged:src/a.ts'
      }],
      standaloneOrder: [],
      activeStandaloneTabId: null, tools: []
    }))

    expect(await state.loadOpenProjectSessions()).toEqual({
      currentCwd: resolve(cwd),
      workspaces: [{
        cwd: resolve(cwd),
        sessionIds: [],
        activeSessionId: null,
        changesOpen: true,
        activeTabId: 'diff:unstaged:src/a.ts',
        tabOrder: [`diff:${resolve(cwd)}`]
      }],
      standaloneOrder: [],
      activeStandaloneTabId: null, tools: []
    })
  })

  test('an unreadable file fails the write instead of replacing it', async () => {
    const path = join(root, 'open-project-sessions.json')
    await mkdir(path)

    await expect(state.rememberOpenProjectSession(join(root, 'project'), 'one')).rejects.toThrow()
    await expect(state.loadOpenProjectSessions()).rejects.toThrow()
    expect((await stat(path)).isDirectory()).toBe(true)
  })

  // The order a strip was dragged into is only an arrangement of the tabs that can come back: writing it
  // must never be a way to open or close one, and a file never written here must not disturb the rest.
  test('a dragged order arranges the members it has and ignores the ones it does not', async () => {
    const cwd = join(root, 'project')
    await state.rememberOpenProjectSession(cwd, 'one')
    await state.rememberOpenProjectSession(cwd, 'two')
    await state.saveOpenProjectChangesTab(cwd, true, null)
    await state.saveOpenProjectTabOrder(cwd, ['two', 'file:' + resolve(cwd) + '\u0000src/a.ts', 'ghost', `diff:${resolve(cwd)}`, 'one'])

    expect((await state.loadOpenProjectSessions()).workspaces[0].tabOrder).toEqual([
      'two',
      `diff:${resolve(cwd)}`,
      'one'
    ])

    // A member the order never mentioned is appended rather than dropped, so a stale drag cannot close a tab.
    await state.rememberOpenProjectSession(cwd, 'three')
    expect((await state.loadOpenProjectSessions()).workspaces[0]).toMatchObject({
      sessionIds: ['one', 'two', 'three'],
      tabOrder: ['two', `diff:${resolve(cwd)}`, 'one', 'three']
    })
  })

  test('a worktree nobody dragged reads back the shape ordering never existed in', async () => {
    const cwd = join(root, 'legacy-order')
    await writeFile(join(root, 'open-project-sessions.json'), JSON.stringify({
      version: 3,
      currentCwd: cwd,
      workspaces: [{
        cwd,
        sessionIds: ['one', 'two'],
        activeSessionId: 'one',
        changesOpen: true,
        activeTabId: `diff:${cwd}`
      }]
    }))

    expect(await state.loadOpenProjectSessions()).toEqual({
      currentCwd: resolve(cwd),
      workspaces: [{
        cwd: resolve(cwd),
        sessionIds: ['one', 'two'],
        activeSessionId: 'one',
        changesOpen: true,
        activeTabId: `diff:${resolve(cwd)}`,
        // sessions in arrival order, then the changes tab: exactly what the restore built before dragging.
        tabOrder: ['one', 'two', `diff:${resolve(cwd)}`]
      }],
      standaloneOrder: [],
      activeStandaloneTabId: null, tools: []
    })
  })

    test('closing a worktree’s changes tab takes it out of the order with it', async () => {
    const cwd = join(root, 'project')
    await state.rememberOpenProjectSession(cwd, 'one')
    await state.saveOpenProjectChangesTab(cwd, true, `diff:${resolve(cwd)}`)
    await state.saveOpenProjectTabOrder(cwd, [`diff:${resolve(cwd)}`, 'one'])
    await state.saveOpenProjectChangesTab(cwd, false, 'one')

    expect((await state.loadOpenProjectSessions()).workspaces[0].tabOrder).toEqual(['one'])
  })

  test('standalone tool tabs keep their order, membership and active selection', async () => {
    await state.saveOpenToolTabs([
      { id: 'browser:a', kind: 'browser', cwd: '' },
      { id: 'terminal:b', kind: 'terminal', cwd: '' }
    ])
    await state.saveOpenStandaloneTabs(['terminal:b', 'browser:a', 'terminal:b'], 'browser:a')
    expect(await state.loadOpenProjectSessions()).toMatchObject({
      standaloneOrder: ['terminal:b', 'browser:a'],
      activeStandaloneTabId: 'browser:a'
    })

    // An active tab that is not among the open ones is cleared; unknown IDs are ignored.
    await state.saveOpenStandaloneTabs(['terminal:b', 'non-tool'], 'gone')
    expect(await state.loadOpenProjectSessions()).toMatchObject({
      standaloneOrder: ['terminal:b'],
      activeStandaloneTabId: null
    })

    // Clearing the tool tabs clears standalone order and active selection.
    await state.saveOpenToolTabs([])
    await state.saveOpenStandaloneTabs([], null)
    expect(await state.loadOpenProjectSessions()).toMatchObject({ standaloneOrder: [], activeStandaloneTabId: null })
  })

  test('a corrupt file is reported and set aside rather than silently overwritten', async () => {
    const path = join(root, 'open-project-sessions.json')
    await writeFile(path, '{"version": 1, "workspaces": [')

    await expect(state.loadOpenProjectSessions()).rejects.toThrow('Invalid open-project-sessions JSON')
    expect((await readFile(`${path}.corrupt`, 'utf8')).startsWith('{"version": 1')).toBe(true)

    await state.rememberOpenProjectSession(join(root, 'project'), 'one')
    expect(JSON.parse(await readFile(path, 'utf8')).workspaces).toEqual([{
      cwd: resolve(join(root, 'project')),
      sessionIds: ['one'],
      activeSessionId: 'one',
      changesOpen: false,
      activeTabId: 'one',
      tabOrder: ['one']
    }])
  })

  test('browser and terminal tabs join the end of their strip and keep the page main last saw', async () => {
    const cwd = resolve(join(root, 'project'))
    await state.rememberOpenProjectSession(cwd, 'one')
    await state.saveOpenToolTabs([
      { id: 'browser:b', kind: 'browser', cwd, targetSessionId: 'one' },
      { id: 'terminal:t', kind: 'terminal', cwd: '' }
    ])
    // Pages commit in bursts; the latest one wins and an unregistered browser is not a member yet.
    await Promise.all([
      state.saveBrowserTabUrl('browser:b', 'https://a.test/1'),
      state.saveBrowserTabUrl('browser:b', 'https://a.test/2'),
      state.saveBrowserTabUrl('browser:unknown', 'https://a.test/x')
    ])
    await state.rememberOpenProjectSession(cwd, 'two')
    await state.selectOpenProjectWorkspace(cwd, 'one', 'browser:b')

    let loaded = await state.loadOpenProjectSessions()
    expect(loaded.tools).toEqual([
      { id: 'browser:b', kind: 'browser', cwd, url: 'https://a.test/2', targetSessionId: 'one' },
      { id: 'terminal:t', kind: 'terminal', cwd: '' }
    ])
    expect(loaded.workspaces[0]).toMatchObject({ tabOrder: ['one', 'browser:b', 'two'], activeTabId: 'browser:b' })
    expect(loaded.standaloneOrder).toEqual(['terminal:t'])

    // The renderer never states a URL, so restating membership keeps it; closing drops the tab everywhere.
    await state.saveOpenToolTabs([{ id: 'browser:b', kind: 'browser', cwd, targetSessionId: null }])
    loaded = await state.loadOpenProjectSessions()
    expect(loaded.tools).toEqual([{ id: 'browser:b', kind: 'browser', cwd, url: 'https://a.test/2', targetSessionId: null }])
    expect(loaded.standaloneOrder).toEqual([])

    await state.forgetOpenProjectSession('one')
    await state.forgetOpenProjectSession('two')
    expect((await state.loadOpenProjectSessions()).workspaces.map((item) => item.tabOrder)).toEqual([['browser:b']])
    await state.removeOpenProjectWorkspaces([cwd])
    await state.forgetBrowserTabUrl('browser:unknown')
    expect(await state.loadOpenProjectSessions()).toMatchObject({ workspaces: [], tools: [] })
  })

  test('a failed read does not stop later browser pages from being saved', async () => {
    const path = join(root, 'open-project-sessions.json')
    await state.saveOpenToolTabs([{ id: 'browser:read-retry', kind: 'browser', cwd: '' }])
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    const saved = await readFile(path, 'utf8')
    await rm(path)
    await mkdir(path)
    await expect(state.saveBrowserTabUrl('browser:read-retry', 'https://a.test/lost')).rejects.toThrow()
    await rm(path, { recursive: true })
    await writeFile(path, saved)
    await state.saveOpenToolTabs([{ id: 'browser:read-retry', kind: 'browser', cwd: '' }])
    expect((await state.loadOpenProjectSessions()).tools[0].url).toBe('https://a.test/lost')
    await state.saveBrowserTabUrl('browser:read-retry', 'https://a.test/kept')
    expect((await state.loadOpenProjectSessions()).tools).toEqual([
      { id: 'browser:read-retry', kind: 'browser', cwd: '', url: 'https://a.test/kept', targetSessionId: null }
    ])
  })

  test('a popup page committed before membership survives unrelated snapshots and restores on registration', async () => {
    const tab = { id: 'browser:popup', kind: 'browser' as const, cwd: '' }
    await state.saveBrowserTabUrl(tab.id, 'https://a.test/popup?q=1#section')
    await state.saveOpenToolTabs([])
    expect((await state.loadOpenProjectSessions()).tools).toEqual([])
    await state.saveOpenToolTabs([tab])
    expect((await state.loadOpenProjectSessions()).tools).toEqual([
      { ...tab, targetSessionId: null, url: 'https://a.test/popup?q=1#section' }
    ])
  })

  test('an explicit null clears the saved URL without persisting a null field', async () => {
    const tab = { id: 'browser:blank', kind: 'browser' as const, cwd: '' }
    await state.saveOpenToolTabs([tab])
    await state.saveBrowserTabUrl(tab.id, 'https://a.test/old')
    await state.saveBrowserTabUrl(tab.id, null)
    await state.saveOpenToolTabs([tab])
    expect((await state.loadOpenProjectSessions()).tools[0]).not.toHaveProperty('url')
    expect(JSON.parse(await readFile(join(root, 'open-project-sessions.json'), 'utf8')).tools[0]).not.toHaveProperty('url')

    const early = { ...tab, id: 'browser:early-blank' }
    await state.saveBrowserTabUrl(early.id, 'https://a.test/obsolete')
    await state.saveBrowserTabUrl(early.id, null)
    await state.saveOpenToolTabs([tab, early])
    expect((await state.loadOpenProjectSessions()).tools[1]).not.toHaveProperty('url')
    expect(() => state.saveBrowserTabUrl(tab.id, 'about:blank')).toThrow('Invalid browser URL')
    expect(() => state.saveBrowserTabUrl(tab.id, 'file:///etc/passwd')).toThrow('Invalid browser URL')
  })

  for (const removal of ['workspace', 'membership'] as const) {
    test(`failed ${removal} removal preserves browser membership and future URL writes`, async () => {
      const tab = { id: `browser:failed-${removal}-removal`, kind: 'browser' as const, cwd: join(root, removal), targetSessionId: null }
      await state.saveOpenToolTabs([tab])
      await state.saveBrowserTabUrl(tab.id, 'https://example.test/before')
      const failure = Object.assign(new Error('Injected persistence failure'), { code: 'EIO' })
      const write = spyOn(atomicWrite, 'writeFileAtomic').mockRejectedValueOnce(failure)
      try {
        await expect(removal === 'workspace'
          ? state.removeOpenProjectWorkspaces([tab.cwd])
          : state.saveOpenToolTabs([])).rejects.toMatchObject({ code: 'EIO' })
      } finally {
        write.mockRestore()
      }
      expect((await state.loadOpenProjectSessions()).tools).toEqual([{ ...tab, url: 'https://example.test/before' }])
      await state.saveBrowserTabUrl(tab.id, 'https://example.test/after')
      await state.saveOpenToolTabs([tab])
      expect((await state.loadOpenProjectSessions()).tools).toEqual([{ ...tab, url: 'https://example.test/after' }])
    })
  }

  test('pending pages and clears remain retryable after an atomic write fails', async () => {
    const tab = { id: 'browser:write-retry', kind: 'browser' as const, cwd: '' }
    await state.saveOpenToolTabs([tab])
    for (const url of ['https://a.test/retry', null]) {
      const before = await readFile(join(root, 'open-project-sessions.json'), 'utf8')
      const write = spyOn(atomicWrite, 'writeFileAtomic').mockRejectedValueOnce(new Error('write failed'))
      try {
        await expect(state.saveBrowserTabUrl(tab.id, url)).rejects.toThrow('write failed')
      } finally {
        write.mockRestore()
      }
      expect(await readFile(join(root, 'open-project-sessions.json'), 'utf8')).toBe(before)
      await state.saveOpenToolTabs([tab])
      const restored = (await state.loadOpenProjectSessions()).tools[0]
      if (url === null) expect(restored).not.toHaveProperty('url')
      else expect(restored.url).toBe(url)
    }
  })

  test('forgetting a popup before registration rejects queued and late commits and stale membership', async () => {
    const tab = { id: 'browser:closed-popup', kind: 'browser' as const, cwd: '' }
    const commit = state.saveBrowserTabUrl(tab.id, 'https://a.test/queued')
    const membership = state.saveOpenToolTabs([tab])
    const closed = state.forgetBrowserTabUrl(tab.id)
    await Promise.all([commit, membership, closed])
    await state.saveBrowserTabUrl(tab.id, 'https://a.test/late')
    await state.saveOpenToolTabs([tab])
    expect((await state.loadOpenProjectSessions()).tools).toEqual([])
  })

  test('forget clears an existing URL and membership or project removal rejects late persistence', async () => {
    const tab = { id: 'browser:closed-member', kind: 'browser' as const, cwd: '' }
    await state.saveOpenToolTabs([tab])
    await state.saveBrowserTabUrl(tab.id, 'https://a.test/old')
    await state.forgetBrowserTabUrl(tab.id)
    await state.saveBrowserTabUrl(tab.id, 'https://a.test/late')
    expect((await state.loadOpenProjectSessions()).tools[0]).not.toHaveProperty('url')
    await state.saveOpenToolTabs([])

    const removed = { ...tab, id: 'browser:removed-member' }
    await state.saveOpenToolTabs([removed])
    await state.saveOpenToolTabs([])
    await state.saveBrowserTabUrl(removed.id, 'https://a.test/late')
    await state.saveOpenToolTabs([removed])
    expect((await state.loadOpenProjectSessions()).tools).toEqual([])

    const project = { ...tab, id: 'browser:removed-project', cwd: join(root, 'removed-project') }
    await state.saveOpenToolTabs([project])
    await state.saveBrowserTabUrl(project.id, 'https://a.test/old')
    const removal = state.removeOpenProjectWorkspaces([project.cwd])
    const late = state.saveBrowserTabUrl(project.id, 'https://a.test/late')
    await Promise.all([removal, late])
    await state.saveOpenToolTabs([project])
    expect((await state.loadOpenProjectSessions()).tools).toEqual([])
  })

  test('the split groups are written whole, cleared when unsplit, and refused when malformed', async () => {
    const layout = {
      root: { id: 's', direction: 'vertical' as const, sizes: [50, 50], children: [{ id: 'p1', tabId: 'browser:a' }, { id: 'p2', tabId: 'one' }] },
      activePaneId: 'p2'
    }
    const other = {
      root: { id: 't', direction: 'horizontal' as const, sizes: [40, 60], children: [{ id: 'q1', tabId: 'two' }, { id: 'q2', tabId: 'three' }] },
      activePaneId: 'q1'
    }
    await state.saveOpenSplitLayouts([layout, other])
    expect((await state.loadOpenProjectSessions()).splits).toEqual([layout, other])
    for (const invalid of [
      null,
      layout,
      [{ ...layout, activePaneId: 'missing' }],
      [{ root: { id: 'p1', tabId: 'one' }, activePaneId: null }],
      [{ ...layout, root: { ...layout.root, sizes: [50] } }],
      [{ ...layout, root: { ...layout.root, children: [{ id: 'p1', tabId: 'a' }, { id: 'p1', tabId: 'b' }] } }],
      [layout, { ...other, root: { ...other.root, children: [{ id: 'p1', tabId: 'two' }, { id: 'q2', tabId: 'three' }] } }],
      [layout, { ...other, root: { ...other.root, children: [{ id: 'q1', tabId: 'one' }, { id: 'q2', tabId: 'three' }] } }]
    ]) expect(() => state.saveOpenSplitLayouts(invalid)).toThrow('Invalid split layout')
    await state.saveOpenSplitLayouts([])
    expect(await state.loadOpenProjectSessions()).not.toHaveProperty('splits')

    const path = join(root, 'open-project-sessions.json')
    await writeFile(path, JSON.stringify({ version: 5, split: layout }))
    expect((await state.loadOpenProjectSessions()).splits, 'the single split of an older file is its only group').toEqual([layout])
    await writeFile(path, JSON.stringify({ version: 5, split: { ...layout, root: { ...layout.root, direction: 'diagonal' } } }))
    expect(await state.loadOpenProjectSessions(), 'a damaged saved layout reads as no split').not.toHaveProperty('splits')
  })

  test('a saved tool tab that navigation would refuse does not come back as one', async () => {
    await writeFile(join(root, 'open-project-sessions.json'), JSON.stringify({
      version: 5, currentCwd: null, workspaces: [], activeStandaloneTabId: null,
      standaloneOrder: ['browser:gone', 'browser:ok'],
      tools: [
        { id: 'browser:ok', kind: 'browser', cwd: '', url: 'file:///etc/passwd' },
        { id: 'browser:gone', kind: 'terminal', cwd: '' },
        { id: 'not-a-tab', kind: 'browser', cwd: '' }
      ]
    }))
    expect(await state.loadOpenProjectSessions()).toMatchObject({
      standaloneOrder: ['browser:ok'],
      tools: [{ id: 'browser:ok', kind: 'browser', cwd: '', targetSessionId: null }]
    })
    expect((await state.loadOpenProjectSessions()).tools[0]).not.toHaveProperty('url')
    expect(() => state.saveOpenToolTabs([{ id: 'terminal:x', kind: 'browser', cwd: '' }])).toThrow('Invalid open tool tabs')
  })

  test('pinned file tabs persist per worktree, keep strip order, and refuse invalid paths', async () => {
    const cwd = resolve(join(root, 'file-project'))
    const readmeId = `file:${cwd}\u0000README.md`
    const srcId = `file:${cwd}\u0000src/index.ts`

    await state.rememberOpenProjectSession(cwd, 'one')
    await state.saveOpenToolTabs([
      { id: readmeId, kind: 'file', cwd, path: 'README.md' },
      { id: srcId, kind: 'file', cwd, path: 'src/index.ts' }
    ])
    await state.saveOpenProjectTabOrder(cwd, [srcId, 'one', `file:${cwd}\u0000preview.ts`, readmeId])
    await state.selectOpenProjectWorkspace(cwd, 'one', srcId)

    let loaded = await state.loadOpenProjectSessions()
    expect(loaded.tools).toEqual([
      { id: readmeId, kind: 'file', cwd, path: 'README.md' },
      { id: srcId, kind: 'file', cwd, path: 'src/index.ts' }
    ])
    expect(loaded.workspaces[0]).toMatchObject({
      activeTabId: srcId,
      tabOrder: [srcId, 'one', readmeId]
    })

    // Closing the session keeps the workspace alive while pinned file tabs remain; closing all files drops it.
    await state.forgetOpenProjectSession('one')
    expect((await state.loadOpenProjectSessions()).workspaces[0].tabOrder).toEqual([srcId, readmeId])
    await state.saveOpenToolTabs([])
    expect(await state.loadOpenProjectSessions()).toMatchObject({ workspaces: [], tools: [] })

    // Invalid file entries (empty cwd, traversal, absolute path, NUL, or id mismatch) are rejected.
    for (const invalid of [
      { id: `file:\u0000a.ts`, kind: 'file' as const, cwd: '', path: 'a.ts' },
      { id: `file:${cwd}\u0000../secret`, kind: 'file' as const, cwd, path: '../secret' },
      { id: `file:${cwd}\u0000/etc/passwd`, kind: 'file' as const, cwd, path: '/etc/passwd' },
      { id: `file:${cwd}\u0000a\u0000b`, kind: 'file' as const, cwd, path: 'a\u0000b' },
      { id: `file:${cwd}\u0000other.ts`, kind: 'file' as const, cwd, path: 'a.ts' }
    ]) {
      expect(() => state.saveOpenToolTabs([invalid])).toThrow('Invalid open tool tabs')
    }

    // Malformed file tabs on disk are silently dropped on load while valid ones survive.
    await writeFile(join(root, 'open-project-sessions.json'), JSON.stringify({
      version: 5,
      currentCwd: cwd,
      workspaces: [{ cwd, sessionIds: [], activeSessionId: null, changesOpen: false, activeTabId: readmeId, tabOrder: [readmeId] }],
      standaloneOrder: [readmeId],
      activeStandaloneTabId: readmeId,
      tools: [
        { id: readmeId, kind: 'file', cwd, path: 'README.md' },
        { id: `file:${cwd}\u0000../escape.ts`, kind: 'file', cwd, path: '../escape.ts' },
        { id: `file:\u0000standalone.ts`, kind: 'file', cwd: '', path: 'standalone.ts' }
      ]
    }))
    loaded = await state.loadOpenProjectSessions()
    expect(loaded.tools).toEqual([{ id: readmeId, kind: 'file', cwd, path: 'README.md' }])
    expect(loaded.standaloneOrder).toEqual([])
    expect(loaded.activeStandaloneTabId).toBeNull()
  })

  test('persists external-agent tabs whose externalSessionId changed after recovery while rejecting invalid provider/id pairs', async () => {
    const cwd = resolve(join(root, 'codex-project'))
    const recoveredTab = {
      id: 'ext:codex:thread-old-1',
      kind: 'external-agent' as const,
      cwd,
      provider: 'codex' as const,
      externalSessionId: 'thread-new-2',
      mode: 'gui' as const,
      title: 'Codex'
    }
    await state.saveOpenToolTabs([recoveredTab])
    const loaded = await state.loadOpenProjectSessions()
    expect(loaded.tools).toEqual([recoveredTab])

    for (const invalid of [
      { ...recoveredTab, id: 'ext:agy:thread-old-1' },
      { ...recoveredTab, id: 'not-an-ext-id' },
      { ...recoveredTab, externalSessionId: '../bad/id' }
    ]) {
      expect(() => state.saveOpenToolTabs([invalid])).toThrow('Invalid open tool tabs')
    }
  })
})

test('terminal records survive only for the terminal tabs that will come back', async () => {
  const { pruneTerminalHistories, terminalHistoryPath } = await import('../src/main/features/terminal/history')
  const kept = terminalHistoryPath('terminal:kept')
  const gone = terminalHistoryPath('terminal:gone')
  expect(kept).toBe(join(root, 'terminals', 'kept.json'))
  await mkdir(join(root, 'terminals'), { recursive: true })
  await writeFile(kept, '{}')
  await writeFile(gone, '{}')
  await writeFile(`${gone}.123.tmp`, '{}')
  await pruneTerminalHistories(['terminal:kept'])
  expect(await readFile(kept, 'utf8')).toBe('{}')
  await expect(stat(gone)).rejects.toThrow()
  await expect(stat(`${gone}.123.tmp`)).rejects.toThrow()
  await rm(join(root, 'terminals'), { recursive: true })
  await pruneTerminalHistories([])
})
