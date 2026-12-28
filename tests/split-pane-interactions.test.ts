/** Exercise pane lifecycle and pointer boundaries with real stores/editors, without browser E2E. */
import { mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { GroupProps, PanelProps } from 'react-resizable-panels'
import type { HTMLMotionProps } from 'motion/react'
import type { DragEndEvent, DndContextProps } from '@dnd-kit/core'
import type { OpenTab } from '../src/renderer/src/stores/sessions/types'
import type { PaneNode } from '../src/renderer/src/stores/split-layout'
import type { Turn } from '../src/renderer/src/chat/turns'
import { runSelf } from './helpers/subprocess.ts'

async function fixture(scenario: string): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Reflect.deleteProperty(Element.prototype, 'animate')
  const queries: string[] = []
  const orders: string[][] = []
  const closed: string[] = []
  Object.assign(window, {
    api: {
      getCommands: async () => [],
      bookmarks: { list: async () => ({ revision: 0, items: [] }), onChanged: () => () => {} },
      onPluginsChanged: () => () => {},
    conversationFeatures: { onChanged: () => () => {} },
      listSubagents: async () => [],
      onSubagentsChanged: () => () => {},
      processes: { list: async () => [], onChanged: () => () => {} },
      permissions: { getSessionPermission: async () => ({ mode: 'default', overridden: false }), getPermissions: async () => ({ defaultMode: 'default', domains: [], projects: [], sandbox: { state: 'ready' } }), onPermissionsChanged: () => () => {} },
      closeSession: async (id: string) => {
        closed.push(id)
      },
      selectOpenProjectWorkspace: async () => {},
      getSessionFileChanges: async () => ({ leafId: null, files: [], turns: {} }),
      saveOpenProjectChangesTab: async () => {},
      saveOpenStandaloneTabs: async () => {},
      saveOpenToolTabs: async () => {},
      saveOpenSplitLayouts: async () => {},
      suggestFiles: async (cwd: string) => {
        queries.push(cwd)
        return []
      },
      saveOpenProjectTabOrder: async (_cwd: string, ids: string[]) => {
        orders.push(ids)
      }
    }
  })
  const { act, createElement: h, Fragment, useLayoutEffect } = await import('react')
  let injectTransientLayout = false
  let layoutPending = false
  let restoreQueued = false
  const resizeCallbacks = new Set<() => void>()
  const groups = new Map<string, GroupProps>()
  mock.module('react-resizable-panels', () => ({
    Group: (props: GroupProps) => {
      if (injectTransientLayout) { injectTransientLayout = false; layoutPending = true }
      useLayoutEffect(() => {
        if (!layoutPending || restoreQueued) return
        restoreQueued = true
        queueMicrotask(() => {
          layoutPending = false
          restoreQueued = false
          for (const callback of resizeCallbacks) callback()
        })
      })
      groups.set(String(props.id), props)
      return h(
        'div',
        { 'data-group': props.id, 'data-orientation': props.orientation },
        props.children
      )
    },
    Panel: (props: PanelProps) =>
      h('div', { 'data-panel': props.id, 'data-size': props.defaultSize }, props.children),
    Separator: () => h('div')
  }))
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
  useSettingsStore.setState({ locale: 'en', localeSetting: 'en' })
  const { useSessionsStore: sessions } = await import('../src/renderer/src/stores/sessions')
  const { emptyRuntime } = await import('../src/renderer/src/stores/sessions/runtime')
  const {
    useSplitLayoutStore: split,
    collectPaneNodes,
    isSplitNode,
    paneOfTab
  } = await import('../src/renderer/src/stores/split-layout')
  const tabs: OpenTab[] = ['A', 'B', 'C', 'D'].map((id) => ({
    id,
    cwd: '/p',
    kind: 'project',
    title: id,
    loadState: 'ready'
  }))
  sessions.setState({
    openTabs: tabs,
    currentProjectCwd: '/p',
    activeTabId: 'A',
    runtime: Object.fromEntries(tabs.map((tab) => [tab.id, emptyRuntime()])),
    setActive: (id) => {
      sessions.setState({ activeTabId: id })
    }
  })
  const frames = new Map<string, HTMLMotionProps<'div'>>()
  const frameHistory: { id: string; animate: HTMLMotionProps<'div'>['animate'] }[] = []
  let scene: unknown
  let reduced = false
  if (scenario === 'animation' || scenario === 'detach-retain') {
    Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class {
      constructor(private callback: () => void) {}
      observe() { resizeCallbacks.add(this.callback) }
      disconnect() { resizeCallbacks.delete(this.callback) }
    } })
    const original = await import('motion/react')
    mock.module('motion/react', () => ({
      ...original,
      motion: { div: (props: HTMLMotionProps<'div'> & { 'data-pane-id': string }) => {
        frames.set(props['data-pane-id'], props)
        frameHistory.push({ id: props['data-pane-id'], animate: props.animate })
        return h('div', { 'data-pane-id': props['data-pane-id'] }, props.children as import('react').ReactNode)
      } },
      AnimatePresence: (props: { custom: unknown; children: import('react').ReactNode }) => {
        scene = props.custom
        return props.children
      },
      useReducedMotion: () => reduced
    }))
  }
  const { SplitPaneContainer } =
    await import('../src/renderer/src/components/chat/SplitPaneContainer')
  const { createRoot } = await import('react-dom/client')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const renderContainer = () =>
    root.render(h(SplitPaneContainer, { tabId: 'A', renderPane: (node) => h('div', null, node.tabId) }))
  const layoutRoot = () => split.getState().groups[0]?.root ?? null
  const tabIds = () => collectPaneNodes(layoutRoot()).map((pane) => pane.tabId)
  try {
    if (scenario === 'animation') {
      const original = HTMLElement.prototype.getBoundingClientRect
      let direction = 'right'
      const canvasReads = new Map<string, number>()
      HTMLElement.prototype.getBoundingClientRect = function () {
        const tab = this.dataset.paneSlot
        const paneId = this.parentElement?.dataset.paneId
        if (!tab && paneId) canvasReads.set(paneId, (canvasReads.get(paneId) ?? 0) + 1)
        if (!tab || !split.getState().groups.length) return new DOMRect(0, 0, 1000, 800)
        const first = direction === 'left' || direction === 'top' ? 'B' : 'A'
        const horizontal = direction === 'left' || direction === 'right'
        if (tabIds().includes('C') && tab !== 'A') return horizontal
          ? new DOMRect(first === 'B' ? 8 : 504, tab === 'B' ? 8 : 404, 488, 388)
          : new DOMRect(tab === 'B' ? 8 : 504, first === 'B' ? 8 : 404, 488, 388)
        const rect = horizontal ? new DOMRect(tab === first ? 8 : 504, 8, 488, 784)
          : new DOMRect(8, tab === first ? 8 : 404, 984, 388)
        if (layoutPending && tab === 'A') rect.width += 8
        return rect
      }
      try {
        let pass = 0
        for (const position of ['left', 'right', 'top', 'bottom', 'right'] as const) {
          reduced = pass++ === 4
          direction = position
          await act(async () => { root.render(null); split.getState().reset() })
          await act(async () => { renderContainer() })
          await act(async () => { split.getState().splitTab('A', 'B', position) })
          const a = paneOfTab(split.getState().groups, 'A')!
          const b = paneOfTab(split.getState().groups, 'B')!
          const incoming = frames.get(b.id)!
          const expected = position === 'left' ? { left: 8, top: 8, width: 0, height: 784 }
            : position === 'right' ? { left: 992, top: 8, width: 0, height: 784 }
            : position === 'top' ? { left: 8, top: 8, width: 984, height: 0 }
            : { left: 8, top: 792, width: 984, height: 0 }
          assert.deepEqual(incoming.initial, reduced ? false : expected, position + ': the new pane grows from its outer edge')
          const incomingCanvas = host.querySelector<HTMLElement>(`[data-pane-id="${b.id}"]`)!.firstElementChild as HTMLElement
          const incomingTarget = incoming.animate as { left: number; top: number; width: number; height: number }
          assert.equal(incomingCanvas.style.width, reduced ? '' : `${incomingTarget.width - 2}px`, 'the incoming pane keeps its target viewport instead of wrapping from zero width')
          assert.equal(incomingCanvas.style.height, reduced ? '' : `${incomingTarget.height - 2}px`)
          const target = frames.get(a.id)!.animate as { left: number; top: number; width: number; height: number; transition: { duration: number } }
          assert.equal(target.transition.duration, reduced ? 0 : 0.2)
          assert.equal('scale' in target || 'x' in target || 'y' in target, false, 'no text scaling or full-page translation')
          const existingCanvas = host.querySelector<HTMLElement>(`[data-pane-id="${a.id}"]`)!.firstElementChild as HTMLElement
          assert.equal(existingCanvas.style.width, '', 'existing content follows the frame width throughout the animation')
          assert.equal(existingCanvas.style.height, '', 'existing content follows the frame height throughout the animation')
          const beforeCompletion = existingCanvas.getAttribute('style')
          await act(async () => { frames.get(a.id)!.onAnimationComplete?.({}) })
          assert.equal(existingCanvas.getAttribute('style'), beforeCompletion, 'completion must not switch content dimensions')
          if (!reduced) {
            const half = frames.get(a.id)!.animate as typeof target
            const reads = canvasReads.get(a.id) ?? 0
            const horizontal = position === 'left' || position === 'right'
            const historyStart = frameHistory.length
            injectTransientLayout = true
            await act(async () => { split.getState().splitPane(b.id, 'C', horizontal ? 'bottom' : 'right') })
            for (const frame of frameHistory.slice(historyStart).filter(frame => frame.id === a.id)) {
              const rect = frame.animate as typeof target
              assert.deepEqual([rect.left, rect.top, rect.width, rect.height], [half.left, half.top, half.width, half.height], 'a transient resize-tree layout must never reach the untouched pane')
            }
            const c = paneOfTab(split.getState().groups, 'C')!
            const untouched = frames.get(a.id)!.animate as typeof target
            assert.deepEqual({ ...untouched, transition: half.transition }, half, 'the other half keeps its exact rectangle')
            assert.equal(untouched.transition.duration, 0, 'the other half must not participate in the third-pane animation')
            assert.equal((frames.get(b.id)!.animate as typeof target).transition.duration, 0.2)
            const shrinkingCanvas = host.querySelector<HTMLElement>(`[data-pane-id="${b.id}"]`)!.firstElementChild as HTMLElement
            assert.equal(shrinkingCanvas.style.width, '', 'the previously incoming pane now resizes its content continuously')
            assert.equal(shrinkingCanvas.style.height, '')
            assert.deepEqual(frames.get(c.id)!.initial, horizontal
              ? { left: position === 'left' ? 8 : 504, top: 792, width: 488, height: 0 }
              : { left: 992, top: position === 'top' ? 8 : 404, width: 0, height: 388 })
            assert.equal(canvasReads.get(a.id) ?? 0, reads, 'the unrelated half does not force a layout read to freeze its canvas')
            await act(async () => { split.getState().closePane(c.id) })
            assert.equal((frames.get(a.id)!.animate as typeof target).transition.duration, 0, 'removing a quarter also leaves the unrelated half alone')
            assert.equal((frames.get(b.id)!.animate as typeof target).transition.duration, 0.2)
            assert.equal(canvasReads.get(a.id) ?? 0, reads, 'the unrelated half is not frozen on quarter removal either')
          }
          const exit = frames.get(b.id)!.variants!.exit as (custom: unknown) => object
          await act(async () => { split.getState().closePane(b.id) })
          assert.deepEqual(exit(scene), { ...expected, transition: { duration: reduced ? 0 : 0.2 } }, position + ': removal retracts toward the same edge using the new survivor bounds')
        }
      } finally { HTMLElement.prototype.getBoundingClientRect = original }
    } else if (scenario === 'loading') {
      mock.module('../src/renderer/src/components/ChatView', () => ({
        ChatView: () => h('div', { 'data-chat': true })
      }))
      mock.module('../src/renderer/src/components/Composer', () => ({
        Composer: () => h('div', { 'data-composer': true })
      }))
      mock.module('../src/renderer/src/components/diff/ChangesView', () => ({
        ChangesView: () => null
      }))
      mock.module('../src/renderer/src/components/panel/WorkspacePanel', () => ({
        WorkspacePanel: () => null
      }))
      const { PaneViewContent } = await import('../src/renderer/src/App')
      let requests = 0
      const update = (loadState: OpenTab['loadState']) =>
        sessions.setState({
          openTabs: [{ ...tabs[0], loadState, loadError: 'Unreadable session' }]
        })
      sessions.setState({
        runtime: {},
        activateTab: async () => {
          requests++
          update('opening')
          await Promise.resolve()
          update('error')
        }
      })
      update('cold')
      const render = () =>
        root.render(
          h(PaneViewContent, {
            node: { id: 'pane-A', tabId: 'A' },
            isActive: true,
            composerWorkspace: null
          })
        )
      await act(async () => {
        render()
      })
      assert.equal(requests, 1)
      assert.equal(host.querySelector('[role="alert"]')?.textContent, 'Unreadable session')
      assert.equal(host.querySelector('[data-composer]'), null)
      await act(async () => {
        update('error')
        render()
        await Bun.sleep(20)
      })
      assert.equal(requests, 1, 'a failed load must not automatically retry')
      await act(async () => {
        root.render(null)
      })
      await act(async () => {
        render()
      })
      assert.equal(requests, 1, 'remounting an error pane must not retry either')
      await act(async () => {
        host.querySelector<HTMLButtonElement>('button')!.click()
      })
      assert.equal(requests, 2, 'only the explicit retry performs another load')
    } else if (scenario === 'memory-readiness') {
      const failures: string[] = []
      mock.module('sonner', () => ({
        Toaster: () => null,
        toast: { error: (message: string) => { failures.push(message) } }
      }))
      mock.module('../src/renderer/src/components/ChatView', () => ({ ChatView: () => null }))
      mock.module('../src/renderer/src/components/diff/ChangesView', () => ({ ChangesView: () => null }))
      mock.module('../src/renderer/src/components/panel/WorkspacePanel', () => ({ WorkspacePanel: () => null }))
      const { PaneViewContent } = await import('../src/renderer/src/App')
      const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
      const memoryQueries: string[] = []
      const memoryDetails: string[] = []
      const pluginListeners = new Set<() => void>()
      const failure = Object.assign(new Error('Plugin registry cannot be read'), { code: 'EACCES' })
      let failQuery = false
      let registered = false
      let register!: () => void
      const opening = new Promise<void>((resolve) => { register = resolve })
      const meta: NonNullable<OpenTab['meta']> = {
        id: 'B', path: '/sessions/B.jsonl', cwd: '/p', size: 1, firstMessage: 'Restored',
        created: '2026-01-01', modified: '2026-01-01'
      }
      Object.assign(window.api, {
        openSession: async (path: string) => {
          assert.equal(path, meta.path)
          await opening
          registered = true
          return {
            sessionId: 'B', cwd: '/p',
            display: { leafId: null, turns: [], startIndex: 0, totalTurns: 0 }
          }
        },
        getControls: async () => ({
          model: null, thinkingLevel: 'off', thinkingLevels: ['off'], contextUsage: null,
          followUpMessages: [], steeringMessages: []
        }),
        isMemoryEnabled: async (sessionId: string) => {
          memoryQueries.push(sessionId)
          if (sessionId === 'B' && !registered) {
            throw Object.assign(new Error('Session is not registered'), { code: 'ERR_SESSION_NOT_FOUND' })
          }
          if (sessionId === 'B' && failQuery) throw failure
          return true
        },
        getMemoryDetail: async (sessionId: string) => {
          memoryDetails.push(sessionId)
          return {
            passive: false,
            counts: {
              observationsRecorded: 1, observationsDropped: 0, observationsActive: 1,
              observationsVisible: 1, observationsPendingAdd: 0, observationsPendingDrop: 0,
              reflectionsRecorded: 0, reflectionsVisible: 0, reflectionsPendingAdd: 0
            },
            triggers: {
              observation: { current: 0, target: 10_000 },
              reflection: { current: 0, target: 40_000 },
              compaction: { current: 0, target: 140_000, kind: 'context' as const }
            },
            pools: {
              observerBacklogTokens: 0, visibleObservationTokens: 20, visibleObservationMaxTokens: 24_000,
              activeObservationTokens: 20, activeObservationTargetTokens: 12_000, reflectionTokens: 0
            },
            inFlight: { consolidation: false, autoCompaction: false, compactionHook: false },
            errors: {},
            observations: [{ id: 'bbbbbbbbbbbb', content: 'Visible memory for B', timestamp: '2026-12-15 09:00', relevance: 'medium' as const, tokenCount: 20, sourceCount: 1, state: 'visible' as const }],
            reflections: []
          }
        },
        getTokenStats: async () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }),
        conversationFeatures: { onChanged: (listener: () => void) => {
          pluginListeners.add(listener)
          return () => { pluginListeners.delete(listener) }
        } }
      })
      sessions.setState({
        openTabs: [tabs[0], { ...tabs[1], loadState: 'cold', meta }],
        runtime: { A: emptyRuntime() }
      })
      const b = split.getState().splitTab('A', 'B', 'right')
      await act(async () => {
        root.render(h(TooltipProvider, null, h(SplitPaneContainer, { tabId: 'A',
          renderPane: (node, isActive) => h(PaneViewContent, { node, isActive, composerWorkspace: null })
        })))
      })
      const pane = host.querySelector<HTMLElement>(`[data-pane-id="${b}"]`)!
      const meter = pane.querySelector<HTMLButtonElement>('[aria-label="Context window"]')!
      assert.ok(meter, 'the restored pane mounts its composer while opening')
      assert.equal(sessions.getState().openTabs.find((tab) => tab.id === 'B')?.loadState, 'opening')
      assert.deepEqual(memoryQueries.filter((id) => id === 'B'), [], 'opening tabs must not query main before registration')
      assert.equal(meter.disabled, true)
      await act(async () => { register() })
      assert.equal(sessions.getState().openTabs.find((tab) => tab.id === 'B')?.loadState, 'ready')
      assert.deepEqual(memoryQueries.filter((id) => id === 'B'), ['B'], 'readiness triggers the query without a plugin-change event')
      assert.equal(meter.disabled, false)
      assert.deepEqual(failures, [])
      await act(async () => { meter.click() })
      const memoryButton = document.querySelector<HTMLButtonElement>('[aria-label="Session memory"]')
      assert.ok(memoryButton)
      await act(async () => { memoryButton.click() })
      assert.deepEqual(memoryDetails, ['B'])
      assert.ok(document.querySelector('[data-slot="dialog-content"]'))
      const recordsTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((el) => el.textContent?.includes('Records'))!
      assert.ok(recordsTab)
      await act(async () => {
        recordsTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
        recordsTab.click()
      })
      assert.ok(document.body.textContent?.includes('Visible memory for B'))
      failQuery = true
      await act(async () => { for (const listener of pluginListeners) listener() })
      assert.deepEqual(failures, [`Could not load memory: ${failure.message}`], 'unexpected failures are reported at the toolbar UI boundary')
      assert.ok(document.querySelector('[data-slot="dialog-content"]'), 'query failures must not masquerade as disabling memory')
    } else if (scenario === 'drafts') {
      const { WorkspaceLayout, useWorkspaceVisible } = await import('../src/renderer/src/components/WorkspaceLayout')
      let settingsOpen = false
      const { EditorContent } = await import('@tiptap/react')
      const { useComposer } = await import('../src/renderer/src/components/composer/useComposer')
      const drafts: Record<string, ReturnType<typeof useComposer>> = {}
      function DraftPane({ node, isActive }: { node: PaneNode; isActive: boolean }) {
        const visible = useWorkspaceVisible()
        const state = useComposer(undefined, undefined, node.tabId, isActive && visible)
        drafts[node.tabId] = state
        return h('div', { 'data-editor': node.tabId }, h(EditorContent, { editor: state.editor }))
      }
      const render = () =>
        root.render(
          h(WorkspaceLayout, { settingsOpen, leftCollapsed: false, rightCollapsed: false,
            leftFloating: false, rightFloating: false, left: null, right: null,
            renderSettings: () => h('div', { 'data-settings': '' }),
            children: h(SplitPaneContainer, { tabId: 'A',
              renderPane: (node, isActive) => h(DraftPane, { node, isActive })
            })
          })
        )
      await act(async () => {
        render()
      })
      const standalone = drafts.A.editor
      await act(async () => { split.getState().splitTab('A', 'B', 'right') })
      const a = paneOfTab(split.getState().groups, 'A')!.id
      assert.equal(drafts.A.editor, standalone, 'entering split view retains the standalone editor')
      await act(async () => {
        drafts.A.editor!.commands.insertContent('unsent A')
        drafts.B.editor!.commands.insertContent('unsent B')
        drafts.A.attachments.restore([
          { id: 'image-A', mimeType: 'image/png', data: 'AA==', url: 'blob:old' }
        ])
      })
      const original = drafts.A.editor
      const beforeSettingsB = drafts.B.editor
      const editorNode = host.querySelector('[data-editor="A"]')
      await act(async () => { original!.commands.insertContentAt(1, {
        type: 'pastedText', attrs: { id: 'preview', text: 'Long attachment preview', byteSize: 23, filename: 'draft-preview.txt' }
      }) })
      const documentBeforeSettings = original!.getJSON()
      const previewTrigger = editorNode!.querySelector<HTMLButtonElement>('button[aria-label="draft-preview.txt"]')!
      assert.ok(previewTrigger, 'use the real Tiptap node view, not an isolated preview component')
      await act(async () => { previewTrigger.click() })
      const preview = document.querySelector('[data-slot="popover-content"]')!
      assert.ok(preview && !host.contains(preview), 'the attachment preview is portalled outside the workspace')
      const copyButton = preview.querySelector('button')!
      settingsOpen = true
      await act(async () => { render(); await new Promise(resolve => setTimeout(resolve, 20)) })
      assert.ok(host.querySelector('[data-workspace-content]')!.classList.contains('hidden'))
      assert.equal(original!.isDestroyed, false, 'settings must not run Tiptap destruction cleanup')
      assert.ok(!document.querySelector('[data-slot="popover-content"]'), 'settings remove the editor-node Portal immediately')
      assert.equal(copyButton.isConnected, false, 'the old preview is not interactive over settings')
      assert.notEqual(document.activeElement, previewTrigger, 'closing a preview must not focus its hidden editor trigger')
      settingsOpen = false
      await act(async () => { render() })
      assert.equal(drafts.A.editor, original)
      assert.equal(drafts.B.editor, beforeSettingsB)
      assert.equal(host.querySelector('[data-editor="A"]'), editorNode)
      assert.deepEqual(original!.getJSON(), documentBeforeSettings, 'closing the Portal leaves the draft untouched')
      assert.ok(!document.querySelector('[data-slot="popover-content"]'), 'returning does not reopen the preview')
      await act(async () => { previewTrigger.click() })
      assert.ok(document.querySelector('[data-slot="popover-content"]'), 'the preview can be explicitly opened again')
      await act(async () => { original!.commands.deleteRange({ from: 1, to: 2 }) })
      assert.equal(drafts.A.editor!.getText(), 'unsent A')
      assert.equal(drafts.B.editor!.getText(), 'unsent B')
      await act(async () => {
        split.getState().splitPane(a, 'C', 'bottom')
      })
      assert.equal(
        drafts.A.editor,
        original,
        'changing the resize tree must not remount the existing editor'
      )
      assert.equal(drafts.A.editor!.getText(), 'unsent A')
      assert.equal(drafts.B.editor!.getText(), 'unsent B')
      assert.equal(drafts.A.attachments.images[0].data, 'AA==')
      assert.equal(drafts.A.attachments.images[0].url, 'data:image/png;base64,AA==')
      await act(async () => {
        split
          .getState()
          .closePane(collectPaneNodes(layoutRoot()).find((pane) => pane.tabId === 'C')!.id)
      })
      assert.equal(
        drafts.A.editor!.getText(),
        'unsent A',
        'collapsing the split also preserves the draft'
      )
      assert.equal(drafts.A.editor, original, 'collapsing the tree also retains the editor')
      assert.equal(drafts.A.attachments.images.length, 1)
      const shortcut = () =>
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'l', code: 'KeyL', metaKey: true, cancelable: true })
        )
      await act(async () => {
        split.getState().setActivePane(a)
        shortcut()
        await Bun.sleep(50)
      })
      assert.equal(
        document.activeElement?.closest('[data-editor]')?.getAttribute('data-editor'),
        'A'
      )
      const b = collectPaneNodes(layoutRoot()).find((pane) => pane.tabId === 'B')!.id
      await act(async () => {
        split.getState().setActivePane(b)
      })
      await act(async () => {
        shortcut()
        await Bun.sleep(50)
      })
      assert.equal(
        document.activeElement?.closest('[data-editor]')?.getAttribute('data-editor'),
        'B'
      )
      // An explicit composer keeps its workspace even if the global selection belongs to a file.
      await act(async () => {
        sessions.setState({
          openTabs: [
            { ...tabs[0], cwd: '/workspace-A' },
            { ...tabs[1], cwd: '/workspace-B' },
            {
              id: 'file',
              cwd: '/other',
              title: 'file',
              kind: 'file',
              loadState: 'ready',
              path: 'x.ts'
            }
          ],
          activeTabId: 'file'
        })
        drafts.A.editor!.commands.setContent({
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '@' }] }]
        })
        drafts.B.editor!.commands.setContent({
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '@' }] }]
        })
        drafts.A.editor!.commands.setTextSelection(2)
        drafts.B.editor!.commands.setTextSelection(2)
      })
      await act(async () => {
        await Bun.sleep(200)
      })
      assert.deepEqual([...new Set(queries)].sort(), ['/workspace-A', '/workspace-B'])
      await act(async () => {
        drafts.A.editor!.commands.setContent({
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '!echo draft' }] }]
        })
      })
      assert.equal(drafts.A.bashMode, true)
      await act(async () => {
        root.render(null)
      })
      await act(async () => {
        render()
      })
      assert.equal(drafts.A.bashMode, true)
      assert.equal(drafts.A.editor!.getText(), 'echo draft')
      await act(async () => {
        drafts.A.editor!.view.dom.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        )
      })
      assert.equal(drafts.A.bashMode, false)
      await act(async () => {
        root.render(null)
      })
      await act(async () => {
        render()
      })
      assert.equal(drafts.A.bashMode, false, 'Esc remains a literal-text choice after remount')
      assert.equal(drafts.A.editor!.getText(), '!echo draft')
      await act(async () => {
        drafts.A.attachments.clear()
        drafts.A.editor!.commands.clearContent()
      })
      await act(async () => {
        root.render(null)
      })
      await act(async () => {
        render()
      })
      assert.equal(drafts.A.editor!.getText(), '')
      assert.equal(drafts.A.attachments.images.length, 0, 'cleared attachments must not reappear')
      const beforeDissolve = drafts.A.editor
      await act(async () => { split.getState().closePane(paneOfTab(split.getState().groups, 'B')!.id) })
      assert.deepEqual(split.getState().groups, [])
      assert.equal(drafts.A.editor, beforeDissolve, 'returning to a standalone pane retains its editor')
    } else if (scenario === 'detach') {
      const b = split.getState().splitTab('A', 'B', 'right')
      const a = paneOfTab(split.getState().groups, 'A')!.id
      const c = split.getState().splitPane(a, 'C', 'bottom')
      sessions.setState({ activeTabId: 'C' })
      await act(async () => { renderContainer() })
      const header = document.createElement('header')
      header.dataset.appHeader = ''
      document.elementsFromPoint = () => [header]
      const detach = async (id: string) => act(async () => {
        host.querySelector(`[data-pane-id="${id}"] [data-pane-header]`)!.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 100, clientY: 200 }))
        window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 100, clientY: 20 }))
        window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 100, clientY: 20 }))
      })
      await detach(b)
      assert.deepEqual(tabIds(), ['A', 'C'])
      assert.equal(sessions.getState().activeTabId, 'C', 'detaching an inactive pane preserves the focused survivor')
      await detach(c)
      assert.deepEqual(split.getState().groups, [])
      assert.equal(sessions.getState().activeTabId, 'A', 'detaching the active pane keeps the remaining standalone tab visible')
      assert.deepEqual(sessions.getState().openTabs.map(tab => tab.id), ['A', 'B', 'C', 'D'])
      assert.ok(sessions.getState().runtime.B && sessions.getState().runtime.C)
      assert.deepEqual(closed, [], 'detaching never closes a tab or its session')
    } else if (scenario === 'headers') {
      const b = split.getState().splitTab('A', 'B', 'right')
      const a = paneOfTab(split.getState().groups, 'A')!.id
      await act(async () => {
        renderContainer()
      })
      const frame = host.firstElementChild as HTMLElement
      assert.ok(frame.classList.contains('p-2'), 'split panes retain equal padding on all four sides')
      host.dataset.paneId = 'A'
      const source = host.querySelector<HTMLElement>(`[data-split-pane][data-pane-id="${a}"]`)!
      const target = host.querySelector<HTMLElement>(`[data-split-pane][data-pane-id="${b}"]`)!
      source.getBoundingClientRect = () => new DOMRect(0, 100, 400, 300)
      target.getBoundingClientRect = () => new DOMRect(400, 100, 400, 300)
      host.getBoundingClientRect = () => new DOMRect(0, 100, 800, 300)
      let hit: Element[] = [source, host]
      document.elementsFromPoint = () => hit
      const down = () =>
        source.querySelector('[data-pane-header]')!.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            button: 0,
            pointerId: 1,
            clientX: 100,
            clientY: 200
          })
        )
      const pointer = (type: string, x = 110, y = 200) =>
        window.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, clientY: y }))
      const original = layoutRoot()
      await act(async () => {
        down()
        pointer('pointermove')
      })
      assert.equal(split.getState().dragOver, null)
      await act(async () => {
        pointer('pointerup')
      })
      assert.equal(
        layoutRoot(),
        original,
        'self and outer wrapper drops cannot reshape the tree'
      )
      hit = [target, host]
      await act(async () => {
        down()
        pointer('pointermove', 600, 380)
      })
      assert.deepEqual(split.getState().dragOver, { paneId: b, position: 'bottom' })
      await act(async () => {
        pointer('pointercancel', 0, 0)
        pointer('pointerup', 600, 380)
      })
      assert.equal(layoutRoot(), original, 'cancellation cannot submit the previewed drop')
      assert.equal(split.getState().dragOver, null)
      const appHeader = document.createElement('header')
      appHeader.dataset.appHeader = ''
      hit = [appHeader]
      await act(async () => {
        down()
        pointer('pointermove', 100, 20)
      })
      assert.ok(split.getState().reintegratingTab)
      await act(async () => {
        pointer('pointercancel', 0, 0)
      })
      assert.equal(layoutRoot(), original)
      assert.equal(split.getState().reintegratingTab, null)
      hit = [target, host]
      await act(async () => {
        down()
        pointer('pointermove', 600, 380)
        pointer('pointerup', 600, 380)
      })
      assert.deepEqual(tabIds(), ['B', 'A'])
      assert.ok(isSplitNode(layoutRoot()!))
      assert.equal((layoutRoot()! as { direction: string }).direction, 'vertical')
      assert.equal(sessions.getState().activeTabId, 'A')

      // Dragging a split browser/terminal pane header into another pane's composer inserts a tab reference
      // without reshaping the split and focuses the target pane.
      const { TAB_REFERENCE_DRAG, TAB_REFERENCE_DROP } = await import('../src/renderer/src/components/composer/tab-reference')
      const termSplitTab = { id: 'terminal:split-1', kind: 'terminal' as const, title: 'Terminal', cwd: '/p', loadState: 'ready' as const }
      sessions.setState({ openTabs: [...sessions.getState().openTabs, termSplitTab] })
      const paneB = collectPaneNodes(layoutRoot()).find((pane) => pane.tabId === 'B')!
      const termPaneId = split.getState().splitPane(paneB.id, termSplitTab.id, 'right')
      sessions.setState({ activeTabId: termSplitTab.id })
      await act(async () => { renderContainer() })
      const termFrame = host.querySelector<HTMLElement>(`[data-split-pane][data-pane-id="${termPaneId}"]`)!
      const targetFrame = host.querySelector<HTMLElement>(`[data-split-pane][data-pane-id="${paneB.id}"]`)!
      const fakeComposer = document.createElement('div')
      fakeComposer.setAttribute('data-tab-reference-target', '')
      const droppedRefs: string[] = []
      fakeComposer.addEventListener(TAB_REFERENCE_DRAG, (ev) => {
        const detail = (ev as CustomEvent<{ reference: { id: string } | null; accepted?: boolean }>).detail
        if (detail.reference?.id === termSplitTab.id) detail.accepted = true
      })
      fakeComposer.addEventListener(TAB_REFERENCE_DROP, (ev) => {
        const detail = (ev as CustomEvent<{ reference: { id: string }; accepted?: boolean }>).detail
        if (detail.reference?.id === termSplitTab.id) {
          detail.accepted = true
          droppedRefs.push(detail.reference.id)
        }
      })
      targetFrame.append(fakeComposer)
      const splitBeforeRefDrop = JSON.stringify(layoutRoot())
      hit = [fakeComposer, targetFrame, host]
      await act(async () => {
        termFrame.querySelector('[data-pane-header]')!.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 9, clientX: 600, clientY: 200 })
        )
        window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 9, clientX: 200, clientY: 320 }))
      })
      assert.equal(split.getState().dragOver, null, 'hovering an accepting composer suppresses split-dock preview')
      await act(async () => {
        window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 9, clientX: 200, clientY: 320 }))
      })
      assert.deepEqual(droppedRefs, [termSplitTab.id], 'dropping split terminal pane header inserts its tab reference')
      assert.equal(JSON.stringify(layoutRoot()), splitBeforeRefDrop, 'tab reference drop preserves split layout')
      assert.equal(sessions.getState().activeTabId, 'B', 'dropping onto another pane composer activates that pane')
      fakeComposer.remove()
      split.getState().closePane(termPaneId)

      const nextA = collectPaneNodes(layoutRoot()).find((pane) => pane.tabId === 'A')!
      const c = split.getState().splitPane(nextA.id, 'C', 'right')
      sessions.setState({ activeTabId: 'C' })
      await act(async () => {
        renderContainer()
      })
      await act(async () => {
        host.querySelector<HTMLButtonElement>(`[data-pane-id="${c}"] button`)!.click()
      })
      assert.equal(
        sessions.getState().activeTabId,
        'B',
        'closing the active pane selects a surviving pane'
      )
      assert.deepEqual(tabIds(), ['B', 'A'])
      assert.deepEqual(closed, ['C'])
      assert.equal(
        sessions.getState().openTabs.some((tab) => tab.id === 'C'),
        false
      )
      assert.equal(sessions.getState().runtime.C, undefined)
      const layout = layoutRoot()!
      assert.ok(isSplitNode(layout))
      await act(async () => {
        groups.get(layout.id)!.onLayoutChanged!(
          { [layout.children[0].id]: 65, [layout.children[1].id]: 35 },
          {
            isUserInteraction: true,
            requestedLayout: { [layout.children[0].id]: 70, [layout.children[1].id]: 30 }
          }
        )
      })
      await act(async () => {
        root.render(null)
      })
      await act(async () => {
        renderContainer()
      })
      assert.equal(
        host.querySelector(`[data-panel="${layout.children[0].id}"]`)!.getAttribute('data-size'),
        '70%'
      )
      assert.equal(
        host.querySelector(`[data-panel="${layout.children[1].id}"]`)!.getAttribute('data-size'),
        '30%'
      )
      await act(async () => {
        groups.get(layout.id)!.onLayoutChanged!(
          { [layout.children[0].id]: 50, [layout.children[1].id]: 50 },
          { isUserInteraction: false }
        )
      })
      assert.deepEqual((layoutRoot()! as { sizes: number[] }).sizes, [70, 30])
    } else if (scenario.startsWith('close-')) {
      const b = split.getState().splitTab('A', 'B', 'right')
      const a = paneOfTab(split.getState().groups, 'A')!.id
      if (scenario === 'close-collapse') {
        sessions.setState({ activeTabId: 'B', activeSessionByCwd: { '/p': 'B' } })
        await act(async () => {
          sessions.getState().closeTab(sessions.getState().activeTabId!)
        })
        assert.deepEqual(split.getState().groups, [], 'a group left with one pane dissolves')
        assert.equal(sessions.getState().activeTabId, 'A')
        await act(async () => {
          sessions.getState().closeTab('A')
        })
        assert.equal(layoutRoot(), null)
        assert.equal(sessions.getState().activeTabId, 'C')
        assert.deepEqual(closed, ['B', 'A'])
      } else if (scenario === 'close-cross-scope') {
        sessions.setState({
          openTabs: tabs.map((tab) =>
            tab.id === 'B' ? { ...tab, kind: 'browser', cwd: '' } : tab
          ),
          activeTabId: 'A',
          activeSessionByCwd: { '/p': 'A' }
        })
        split.getState().setActivePane(a)
        await act(async () => {
          sessions.getState().closeTab('A')
        })
        assert.deepEqual(split.getState().groups, [])
        assert.equal(sessions.getState().activeTabId, 'B')
        assert.equal(sessions.getState().currentProjectCwd, null)
        assert.equal(sessions.getState().activeSessionByCwd['/p'], 'C')
        assert.deepEqual(closed, ['A'])
      } else if (scenario === 'close-file' || scenario === 'close-diff') {
        const kind = scenario === 'close-file' ? 'file' : 'diff'
        sessions.setState({
          openTabs: tabs.map((tab) =>
            tab.id === 'B' ? { ...tab, kind, path: kind === 'file' ? 'x.ts' : undefined } : tab
          ),
          activeTabId: 'B',
          activeSessionByCwd: { '/p': 'C' }
        })
        split.getState().splitPane(b, 'C', 'bottom')
        split.getState().setActivePane(b)
        await act(async () => {
          sessions.getState().closeTab('B')
        })
        assert.deepEqual(tabIds(), ['A', 'C'])
        assert.equal(sessions.getState().activeTabId, 'A')
        assert.equal(sessions.getState().activeSessionByCwd['/p'], 'A')
        assert.deepEqual(closed, [], 'file and diff panes do not own an SDK session')
      } else {
        const c = split.getState().splitPane(b, 'C', 'bottom')
        const selected =
          scenario === 'close-hidden' ? 'D' : scenario === 'close-inactive' ? 'A' : 'C'
        split.getState().setActivePane(selected === 'A' ? a : c)
        sessions.setState({ activeTabId: selected, activeSessionByCwd: { '/p': selected } })
        if (scenario === 'close-sidebar') {
          const { SessionList } = await import('../src/renderer/src/components/sidebar/SessionList')
          function SidebarPane() {
            const openTabs = sessions((state) => state.openTabs)
            return h(
              Fragment,
              null,
              h('div', { 'data-test-sidebar': true }, h(SessionList, { sessions: openTabs })),
              h(SplitPaneContainer, { tabId: 'A', renderPane: (node) => h('div', null, node.tabId) })
            )
          }
          await act(async () => {
            root.render(h(SidebarPane))
          })
          await act(async () => {
            host
              .querySelector<HTMLButtonElement>('[data-test-sidebar] button[aria-label="Close C"]')!
              .click()
          })
          assert.equal(host.querySelector('[data-test-sidebar] button[aria-label="Close C"]'), null)
        } else
          await act(async () => {
            sessions.getState().closeTab('C')
          })
        assert.deepEqual(tabIds(), ['A', 'B'])
        assert.equal(sessions.getState().activeTabId, selected === 'D' ? 'D' : 'A')
        assert.equal(sessions.getState().activeSessionByCwd['/p'], selected === 'D' ? 'D' : 'A')
        assert.deepEqual(closed, ['C'])
        assert.equal(sessions.getState().runtime.C, undefined)
        assert.equal(
          sessions.getState().openTabs.some((tab) => tab.id === 'C'),
          false
        )
        if (selected !== 'D') assert.equal(split.getState().groups[0]?.activePaneId, a)
      }
      assert.equal(sessions.getState().workspaceError, null)
    } else if (scenario === 'sidebar-dnd') {
      const { SessionList } = await import('../src/renderer/src/components/sidebar/SessionList')
      sessions.setState({ activateTab: async id => sessions.getState().setActive(id) })
      await act(async () => root.render(h(SessionList, { sessions: tabs })))
      const pane = document.createElement('div')
      pane.dataset.paneId = 'A'
      pane.getBoundingClientRect = () => new DOMRect(200, 50, 800, 600)
      document.elementsFromPoint = () => [pane]
      const pointer = async (type: string, x: number, y: number, title?: string) => {
        const target = title ? host.querySelector('button[title="' + title + '"]')! : window
        await act(async () => {
          target.dispatchEvent(new PointerEvent(type, {
            bubbles: true, pointerId: 2, pointerType: 'mouse', isPrimary: true, button: 0, clientX: x, clientY: y
          }))
        })
      }
      await pointer('pointerdown', 80, 90, 'B')
      assert.equal(sessions.getState().activeTabId, 'B')
      await pointer('pointermove', 850, 300)
      assert.equal(sessions.getState().activeTabId, 'A')
      assert.deepEqual(split.getState().dragOver, { paneId: 'A', position: 'right' })
      await pointer('pointerup', 850, 300)
      assert.deepEqual(tabIds(), ['A', 'B'])
      assert.equal(sessions.getState().activeTabId, 'B')
      pane.dataset.paneId = paneOfTab(split.getState().groups, 'A')!.id
      await pointer('pointerdown', 80, 120, 'C')
      await pointer('pointermove', 450, 60)
      await pointer('pointercancel', 450, 60)
      assert.equal(split.getState().dragOver, null)
      assert.deepEqual(tabIds(), ['A', 'B'])
      await pointer('pointerdown', 80, 120, 'C')
      await pointer('pointermove', 450, 60)
      await pointer('pointerup', 450, 60)
      assert.deepEqual(tabIds(), ['C', 'A', 'B'])
    } else if (scenario === 'tab-dnd') {
      const core = await import('@dnd-kit/core')
      const OriginalContext = core.DndContext
      let context!: DndContextProps
      mock.module('@dnd-kit/core', () => ({
        ...core,
        DndContext: (props: DndContextProps) => {
          context = props
          return h(OriginalContext, props)
        }
      }))
      const { TabBar } = await import('../src/renderer/src/components/TabBar')
      split.getState().splitTab('A', 'B', 'right')
      const hidden = split.getState().groups[0]
      sessions.setState({ activeTabId: 'C' })
      await act(async () => {
        root.render(h(TabBar, { sidebarTab: 'projects' }))
      })
      const face = host.querySelector<HTMLElement>('[data-tab-key="D"]')!
      let activations = 0
      const setActive = sessions.getState().setActive
      await act(async () => {
        sessions.setState({ setActive: (id) => { activations++; setActive(id) } })
      })
      const mousePress = () => new PointerEvent('pointerdown', {
        bubbles: true, button: 0, pointerType: 'mouse', isPrimary: true
      })
      await act(async () => {
        face.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, button: 0, pointerType: 'touch', isPrimary: true
        }))
      })
      assert.equal(sessions.getState().activeTabId, 'C', 'a touch press can still become a gesture')
      await act(async () => { face.dispatchEvent(mousePress()) })
      assert.equal(sessions.getState().activeTabId, 'D', 'the tab activates before mouse release')
      await act(async () => {
        face.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }))
        face.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
      })
      assert.equal(activations, 1, 'the native click does not activate the tab again')
      await act(async () => { host.querySelector<HTMLElement>('[data-tab-key="C"]')!.click() })
      assert.equal(sessions.getState().activeTabId, 'C', 'click without a pointer press can still activate the tab')
      const press = mousePress()
      await act(async () => { face.dispatchEvent(press) })
      await act(async () => {
        context.onDragStart!({
          active: { id: 'D', data: { current: {} }, rect: { current: { initial: null, translated: null } } },
          activatorEvent: press
        })
      })
      assert.equal(sessions.getState().activeTabId, 'C', 'starting a drag restores the pane that can receive the tab')
      await act(async () => {
        split.getState().setDragOver({ paneId: 'C', position: 'right' })
        context.onDragEnd!({ active: { id: 'D' }, over: null } as DragEndEvent)
        face.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }))
      })
      assert.equal(split.getState().groups[0], hidden, 'a hidden A/B group is not the base of the visible C/D split')
      assert.deepEqual(
        collectPaneNodes(split.getState().groups[1].root).map((pane) => pane.tabId),
        ['C', 'D'],
        'the visible standalone tab starts a second group'
      )
      assert.equal(sessions.getState().activeTabId, 'D')
      const faces = [...host.querySelectorAll<HTMLElement>('[data-session-tab]')]
      assert.deepEqual(faces.map((face) => face.textContent), ['A / B', 'C / D'], 'each group keeps its own merged tab')
      assert.equal(host.querySelectorAll('[data-session-tab] .lucide-layout-panel-left').length, 2)
      const groupsBefore = split.getState().groups
      await act(async () => {
        split.getState().setDragOver({ paneId: paneOfTab(split.getState().groups, 'C')!.id, position: 'left' })
        context.onDragEnd!({ active: { id: 'B' }, over: null } as DragEndEvent)
      })
      assert.equal(split.getState().groups, groupsBefore, 'a merged group tab does not dock its representative alone')
      assert.equal(sessions.getState().activeTabId, 'D')
      await act(async () => {
        sessions.setState({ openTabs: tabs.slice(0, 3), activeTabId: 'B' })
        root.render(h(TabBar, { sidebarTab: 'projects' }))
      })
      await act(async () => {
        context.onDragEnd!({ active: { id: 'C' }, over: { id: 'B' } } as DragEndEvent)
      })
      assert.deepEqual(
        sessions.getState().openTabs.map((tab) => tab.id),
        ['C', 'A', 'B']
      )
      assert.deepEqual(orders.at(-1), ['C', 'A', 'B'])
      await act(async () => {
        context.onDragEnd!({ active: { id: 'B' }, over: { id: 'C' } } as DragEndEvent)
      })
      assert.deepEqual(
        sessions.getState().openTabs.map((tab) => tab.id),
        ['A', 'B', 'C']
      )
      const { computeSplitPosition } =
        await import('../src/renderer/src/components/use-tab-strip-dnd')
      const rect = new DOMRect(0, 100, 800, 400)
      assert.equal(computeSplitPosition(rect, 500, 120), 'top')
      assert.equal(computeSplitPosition(rect, 100, 490), 'bottom')
      assert.equal(computeSplitPosition(rect, 100, 300), 'left')
      assert.equal(computeSplitPosition(rect, 700, 300), 'right')
      assert.equal(computeSplitPosition(rect, 900, 300), null)
      assert.equal(computeSplitPosition(new DOMRect(), 0, 0), null)
      await act(async () => {
        split.getState().reset()
        sessions.setState({ openTabs: tabs, activeTabId: 'A' })
        split.getState().splitTab('A', 'B', 'right')
      })
      const a = paneOfTab(split.getState().groups, 'A')!.id
      const b = paneOfTab(split.getState().groups, 'B')!.id
      let c = ''
      await act(async () => {
        c = split.getState().splitPane(a, 'C', 'bottom')
        sessions.setState({ activeTabId: 'C' })
      })
      const detach = async (tabId: string, paneId: string) => act(async () => {
        context.onDragEnd!({
          active: { id: tabId, data: { current: { sourcePaneId: paneId } }, rect: { current: { initial: null, translated: null } } },
          over: { id: 'C', rect: new DOMRect(), data: { current: {} }, disabled: false },
          activatorEvent: new MouseEvent('pointerup'), collisions: null, delta: { x: 0, y: 0 }
        })
      })
      await detach('B', b)
      assert.deepEqual(tabIds(), ['A', 'C'])
      assert.equal(sessions.getState().activeTabId, 'C', 'strip reintegration keeps focus in the original split')
      await detach('C', c)
      assert.deepEqual(split.getState().groups, [])
      assert.equal(sessions.getState().activeTabId, 'A', 'dissolving the split selects its survivor, not the extracted tab')
      assert.deepEqual(sessions.getState().openTabs.map(tab => tab.id), ['A', 'B', 'C', 'D'])
      assert.deepEqual(closed, [])
    } else if (scenario === 'menus') {
      const copied: string[] = []
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text: string) => { copied.push(text) } }
      })
      const terminal: OpenTab = { id: 'terminal:t', cwd: '/p', kind: 'terminal', title: 'Terminal', loadState: 'ready' }
      sessions.setState({ openTabs: [...tabs, terminal] })
      const { TabBar } = await import('../src/renderer/src/components/TabBar')
      split.getState().splitTab('A', terminal.id, 'right')
      await act(async () => {
        root.render(h(Fragment, null,
          h(TabBar, { sidebarTab: 'projects' }),
          h(SplitPaneContainer, { tabId: 'A', renderPane: (node) => h('div', null, node.tabId) })))
      })
      const merged = host.querySelector<HTMLElement>('[data-tab-active]')!
      assert.ok(merged.querySelector('.lucide-layout-panel-left'), 'a merged tab shows one split icon')
      assert.equal(merged.querySelectorAll('svg.lucide-square-dashed-text, svg.lucide-square-terminal').length, 0, 'member icons are not stacked')
      assert.notEqual(merged.getAttribute('data-slot'), 'context-menu-trigger', 'the merged tab has no context menu')
      const openMenu = async (target: Element) => {
        await act(async () => {
          target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
        })
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
        return [...document.querySelectorAll<HTMLElement>('[data-slot="context-menu-item"]')].map((item) => item)
      }
      const header = (id: string) =>
        [...host.querySelectorAll<HTMLElement>('[data-pane-header]')].find((item) => item.textContent?.includes(id === 'A' ? 'A' : 'Terminal'))!
      assert.ok(header('A').querySelector('.lucide-square-dashed-text'), 'session panes keep their tab icon')
      assert.ok(header(terminal.id).querySelector('.lucide-square-terminal'), 'terminal panes keep their tab icon')
      const terminalItems = await openMenu(header(terminal.id))
      assert.deepEqual(terminalItems.map((item) => item.textContent), ['Copy terminal ID'])
      await act(async () => { terminalItems[0].click() })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
      assert.deepEqual(copied, [terminal.id], 'each pane header copies its own tab')
      const sessionItems = await openMenu(header('A'))
      assert.deepEqual(sessionItems.map((item) => item.textContent), ['Rename', 'Copy session ID', 'Export session'])
      await act(async () => { sessionItems[1].click() })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
      assert.deepEqual(copied, [terminal.id, 'A'])
      await act(async () => {
        sessions.setState({ openTabs: sessions.getState().openTabs.map((tab) => tab.id === 'A' ? { ...tab, title: '' } : tab) })
      })
      const renameItem = (await openMenu(header('A'))).find((item) => item.textContent === 'Rename')!
      await act(async () => { renameItem.click() })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
      const field = header('A')?.querySelector('input') ?? host.querySelector<HTMLInputElement>('[data-pane-header] input')!
      assert.equal(field.value, '', 'an untitled session never starts renaming from its id')
    } else if (scenario === 'timers') {
      const { TurnView } = await import('../src/renderer/src/components/TurnView')
      const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
      const { useWorkBlockMs } = await import('../src/renderer/src/components/turn/useWorkBlockMs')
      const { formatElapsed } = await import('../src/renderer/src/chat/turns')
      const { translate } = await import('../src/shared/i18n')
      const originalNow = Date.now
      Date.now = () => 10_000
      try {
        sessions.setState({
          activeTabId: 'B',
          runtime: {
            A: { ...emptyRuntime(), streamStartedAt: 1_000, streamElapsedMs: 15_000 },
            B: { ...emptyRuntime(), streamStartedAt: 7_000, streamElapsedMs: 1_000 }
          }
        })
        const turn: Turn = {
          id: 'live:clock',
          process: [],
          answer: [{ type: 'text', text: 'done' }],
          hasProcess: true,
          startedAt: 1_000,
          endedAt: 10_000,
          streaming: true,
          waitingForModel: false
        }
        const t = (
          key: Parameters<typeof translate>[1],
          params?: Parameters<typeof translate>[2]
        ) => translate('en', key, params)
        const LiveClockProbe = ({ sessionId }: { sessionId: string }) => {
          const ms = useWorkBlockMs(turn, [], sessionId)
          return h('span', { 'data-live-ms': sessionId }, t('turn.worked', { duration: formatElapsed(ms[0] ?? 0, t) }))
        }
        const liveLabel = (id: string) =>
          host.querySelector(`[data-live-ms="${id}"]`)!.textContent
        const footerLabel = (id: string) =>
          host.querySelector(`[data-clock="${id}"] [data-slot="assistant-message-footer"] > span`)!.textContent
        await act(async () => {
          root.render(
            h(
              Fragment,
              null,
              h(LiveClockProbe, { sessionId: 'A' }),
              h(LiveClockProbe, { sessionId: 'B' })
            )
          )
        })
        assert.equal(liveLabel('A'), t('turn.worked', { duration: formatElapsed(9_000, t) }))
        assert.equal(liveLabel('B'), t('turn.worked', { duration: formatElapsed(3_000, t) }))
        await act(async () => {
          sessions.setState({ activeTabId: null })
        })
        assert.equal(liveLabel('A'), t('turn.worked', { duration: formatElapsed(9_000, t) }))
        await act(async () => {
          root.render(
            h(
              TooltipProvider,
              null,
              h('div', { 'data-clock': 'A' }, h(TurnView, { turn: { ...turn, streaming: false }, sessionId: 'A' })),
              h('div', { 'data-clock': 'B' }, h(TurnView, { turn: { ...turn, streaming: false }, sessionId: 'B' }))
            )
          )
        })
        assert.equal(footerLabel('A'), t('turn.workedFor', { duration: formatElapsed(15_000, t) }))
        assert.equal(footerLabel('B'), t('turn.workedFor', { duration: formatElapsed(1_000, t) }))
      } finally {
        Date.now = originalNow
      }
    } else if (scenario === 'retain-chat-panes') {
      const { useEffect } = await import('react')
      const { useWorkspaceVisible } = await import('../src/renderer/src/components/WorkspaceLayout')
      const mounts = new Map<string, number>()
      const unmounts = new Map<string, number>()
      const firstMount = new Map<string, { visible: boolean; isActive: boolean }>()
      const observed = new Map<string, { visible: boolean; isActive: boolean }>()

      const Probe = ({ id, isActive }: { id: string; isActive: boolean }) => {
        const visible = useWorkspaceVisible()
        if (!firstMount.has(id)) firstMount.set(id, { visible, isActive })
        observed.set(id, { visible, isActive })
        useEffect(() => {
          mounts.set(id, (mounts.get(id) ?? 0) + 1)
          return () => { unmounts.set(id, (unmounts.get(id) ?? 0) + 1) }
        }, [id])
        return h('div', { 'data-probe': id, 'data-visible': String(visible), 'data-active': String(isActive) }, id)
      }

      const mixedTabs: OpenTab[] = [
        { id: 'proj-1', cwd: '/p', kind: 'project', title: 'P1', loadState: 'ready' },
        { id: 'chat-1', cwd: '/c', kind: 'project', title: 'C1', loadState: 'ready' },
        { id: 'file-1', cwd: '/p', kind: 'file', path: 'a.ts', title: 'a.ts', loadState: 'ready' }
      ]
      sessions.setState({ openTabs: mixedTabs, activeTabId: 'proj-1', currentProjectCwd: '/p' })
      const renderTab = async (tabId: string | null, visible = true) => {
        await act(async () => {
          root.render(h(SplitPaneContainer, {
            tabId,
            visible,
            renderPane: (node, isActive) => h(Probe, { id: node.tabId, isActive })
          }))
        })
        await act(async () => { await Promise.resolve() })
      }

      await renderTab('proj-1', true)
      assert.equal(mounts.get('proj-1'), 1)
      assert.deepEqual(firstMount.get('proj-1'), { visible: true, isActive: true }, 'a newly opened chat pane must not mount first as hidden/retained')
      assert.deepEqual(observed.get('proj-1'), { visible: true, isActive: true })

      // Switching from project session to chat session retains proj-1 mounted offscreen with WorkspaceVisibility=false.
      await renderTab('chat-1', true)
      assert.equal(mounts.get('proj-1'), 1)
      assert.equal(unmounts.get('proj-1') ?? 0, 0, 'project chat pane stays mounted when switching to chat')
      assert.equal(mounts.get('chat-1'), 1)
      assert.deepEqual(firstMount.get('chat-1'), { visible: true, isActive: true }, 'a newly opened chat pane mounts directly as visible/active')
      assert.deepEqual(observed.get('proj-1'), { visible: false, isActive: false })
      assert.deepEqual(observed.get('chat-1'), { visible: true, isActive: true })
      const projFrame = host.querySelector<HTMLElement>('[data-pane-id="proj-1"]')!
      assert.equal(projFrame.dataset.paneRetained, 'true')
      assert.ok(projFrame.classList.contains('hidden'))
      assert.ok(projFrame.hasAttribute('inert'))

      // Switching to a home view (tabId=null, visible=false) retains both chat panes without unmounting.
      await renderTab(null, false)
      assert.equal(unmounts.get('proj-1') ?? 0, 0)
      assert.equal(unmounts.get('chat-1') ?? 0, 0)
      assert.deepEqual(observed.get('proj-1'), { visible: false, isActive: false })
      assert.deepEqual(observed.get('chat-1'), { visible: false, isActive: false })

      // Promoting a new session from ProjectSessionHome while another tab is retained must not
      // mount the new tab as retained/inert before measurement, or its one-shot focus handoff burns.
      const { EditorContent } = await import('@tiptap/react')
      const { useComposerEditor } = await import('../src/renderer/src/components/composer/useComposerEditor')
      const { useComposerDraftsStore } = await import('../src/renderer/src/stores/composer-drafts')
      const promotedId = 'promoted-1'
      const promotedDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }] }
      useComposerDraftsStore.getState().setContent(promotedId, promotedDoc)
      useComposerDraftsStore.getState().consumeDraft(promotedId, promotedDoc, [], false, true)
      sessions.setState({
        openTabs: [...mixedTabs, { id: promotedId, cwd: '/p', kind: 'project', title: 'Promoted', loadState: 'ready' }],
        activeTabId: promotedId,
        runtime: { ...sessions.getState().runtime, [promotedId]: emptyRuntime() }
      })
      const EditorPane = ({ id, isActive }: { id: string; isActive: boolean }) => {
        const visible = useWorkspaceVisible()
        if (!firstMount.has(id)) firstMount.set(id, { visible, isActive })
        observed.set(id, { visible, isActive })
        const doc = useComposerEditor({
          sessionId: id,
          isActive: isActive && visible,
          receivePromotionFocus: true,
          onKeyDown: () => false,
          onPasteImages: async () => {}
        })
        return h('div', { 'data-promoted-editor': id }, h(EditorContent, { editor: doc.editor }))
      }
      const pendingMicrotasks: Array<() => void> = []
      const pendingFrames = new Map<number, FrameRequestCallback>()
      let frameSeq = 0
      const origMicrotask = globalThis.queueMicrotask
      const origRaf = globalThis.requestAnimationFrame
      const origCancelRaf = globalThis.cancelAnimationFrame
      // Hold SplitPaneContainer's measure microtask behind a frame boundary to mirror Chromium vsync timing.
      globalThis.queueMicrotask = (fn) => { pendingMicrotasks.push(fn) }
      globalThis.requestAnimationFrame = (cb) => { pendingFrames.set(++frameSeq, cb); return frameSeq }
      globalThis.cancelAnimationFrame = (id) => { pendingFrames.delete(id) }
      try {
        await act(async () => {
          root.render(h(SplitPaneContainer, {
            tabId: promotedId,
            visible: true,
            renderPane: (node, isActive) =>
              node.tabId === promotedId ? h(EditorPane, { id: node.tabId, isActive }) : h(Probe, { id: node.tabId, isActive })
          }))
        })
        // Flush any premature rAF that fired before measurement completed.
        await act(async () => {
          for (const [id, cb] of [...pendingFrames]) { pendingFrames.delete(id); cb(performance.now()) }
        })
        assert.equal(
          useComposerDraftsStore.getState().drafts[promotedId]?.focusAfterPromotion,
          true,
          'unmeasured promoted tab must not mount as retained and burn focusAfterPromotion'
        )
        // Now complete the deferred measurement microtask and then run the promotion focus rAF.
        await act(async () => {
          while (pendingMicrotasks.length) pendingMicrotasks.shift()!()
        })
        assert.deepEqual(firstMount.get(promotedId), { visible: true, isActive: true })
        await act(async () => {
          for (const [id, cb] of [...pendingFrames]) { pendingFrames.delete(id); cb(performance.now()) }
        })
        const promotedDom = host.querySelector<HTMLElement>(`[data-promoted-editor="${promotedId}"] .ProseMirror`)!
        assert.ok(promotedDom, 'promoted editor is mounted')
        assert.equal(document.activeElement, promotedDom, 'promoted editor receives focus after measurement')
        assert.equal(useComposerDraftsStore.getState().drafts[promotedId]?.focusAfterPromotion, false)
      } finally {
        globalThis.queueMicrotask = origMicrotask
        globalThis.requestAnimationFrame = origRaf
        globalThis.cancelAnimationFrame = origCancelRaf
      }
      sessions.setState({ openTabs: mixedTabs, activeTabId: 'proj-1' })

      // Switching back to proj-1 reuses the mounted instance (mount count stays 1).
      await renderTab('proj-1', true)
      assert.equal(mounts.get('proj-1'), 1, 'returning to project pane does not remount it')
      assert.deepEqual(observed.get('proj-1'), { visible: true, isActive: true })

      // Non-chat tabs (file) unmount immediately when switched away rather than being retained.
      await renderTab('file-1', true)
      assert.equal(mounts.get('file-1'), 1)
      await renderTab('proj-1', true)
      assert.equal(unmounts.get('file-1'), 1, 'non-chat tab unmounts when leaving view')

      // Closing a retained chat tab unmounts it immediately.
      await act(async () => {
        sessions.setState({ openTabs: mixedTabs.filter((tab) => tab.id !== 'chat-1') })
      })
      assert.equal(unmounts.get('chat-1'), 1, 'closed retained chat pane unmounts immediately')
    } else if (scenario === 'detach-retain') {
      const { useEffect, useRef } = await import('react')
      const { useWorkspaceVisible } = await import('../src/renderer/src/components/WorkspaceLayout')
      const original = HTMLElement.prototype.getBoundingClientRect
      HTMLElement.prototype.getBoundingClientRect = function () {
        const tab = this.dataset.paneSlot
        if (!tab || !split.getState().groups.length) return new DOMRect(0, 0, 1000, 800)
        return tab === 'A' ? new DOMRect(8, 8, 488, 784) : new DOMRect(504, 8, 488, 784)
      }

      const mounts = new Map<string, number>()
      const unmounts = new Map<string, number>()
      const editors = new Map<string, object>()
      const visibleByTab = new Map<string, boolean>()

      const EditorProbe = ({ id }: { id: string }) => {
        const visible = useWorkspaceVisible()
        visibleByTab.set(id, visible)
        const editorRef = useRef<{ tab: string } | null>(null)
        if (!editorRef.current) editorRef.current = { tab: id }
        editors.set(id, editorRef.current)
        useEffect(() => {
          mounts.set(id, (mounts.get(id) ?? 0) + 1)
          return () => { unmounts.set(id, (unmounts.get(id) ?? 0) + 1) }
        }, [id])
        return h('div', { 'data-editor-probe': id }, id)
      }

      const renderTab = async (tabId: string) => {
        await act(async () => {
          root.render(h(SplitPaneContainer, {
            tabId,
            renderPane: (node) => h(EditorProbe, { id: node.tabId })
          }))
        })
        await act(async () => { await Promise.resolve() })
      }

      try {
        // 1. Normal motion: split [A, B], drag B back to the tab strip -> B collapses toward its edge,
        // settles into retained state on onAnimationComplete, and reselecting B reuses the exact same instance/editor.
        reduced = false
        const bPaneId = split.getState().splitTab('A', 'B', 'right')
        await renderTab('A')
        assert.equal(mounts.get('A'), 1)
        assert.equal(mounts.get('B'), 1)
        const editorBBeforeDetach = editors.get('B')!

        const header = document.createElement('header')
        header.dataset.appHeader = ''
        document.elementsFromPoint = () => [header]
        await act(async () => {
          host.querySelector(`[data-pane-id="${bPaneId}"] [data-pane-header]`)!.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 600, clientY: 20 })
          )
          window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 600, clientY: 10 }))
          window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 600, clientY: 10 }))
        })
        await act(async () => { await Promise.resolve() })

        assert.deepEqual(split.getState().groups, [])
        assert.equal(sessions.getState().activeTabId, 'A', 'detaching B keeps survivor A focused')
        assert.equal(unmounts.get('B') ?? 0, 0, 'B stays mounted during collapse animation')
        assert.equal(visibleByTab.get('B'), false, 'collapsing B receives WorkspaceVisibility=false')
        const collapsingProps = frames.get(bPaneId)!
        assert.equal(
          (collapsingProps as Record<string, unknown>)['data-pane-collapsing'],
          'true',
          'B enters collapsing mode instead of unmounting via AnimatePresence exit'
        )
        assert.deepEqual(
          collapsingProps.animate,
          { left: 992, top: 8, width: 0, height: 784, transition: { duration: 0.2, ease: [0.22, 1, 0.36, 1] } },
          'collapsing B retracts toward its outer edge without scaling'
        )

        // Complete the collapse animation via motion callback (no timer guessing).
        await act(async () => {
          collapsingProps.onAnimationComplete?.({})
        })
        assert.equal(unmounts.get('B') ?? 0, 0, 'B transitions from collapsing to retained without unmounting')
        assert.equal(
          (frames.get(bPaneId) as Record<string, unknown>)['data-pane-retained'],
          'true',
          'B settles into retained hidden state once collapse finishes'
        )

        // Select B back from the tab strip after collapse has completed -> same instance and editor reference!
        await renderTab('B')
        assert.equal(mounts.get('B'), 1, 'reselecting B after collapse does not remount it')
        assert.equal(unmounts.get('B') ?? 0, 0)
        assert.equal(editors.get('B'), editorBBeforeDetach, 'reselecting B keeps the exact same editor instance')
        assert.equal(visibleByTab.get('B'), true)

        // Add B back into A+B split and detach B a second time (landing on the same target topology 'A'):
        // completion state from the first transition must NOT skip the second collapse animation.
        const bSecondPaneId = split.getState().splitTab('A', 'B', 'right')
        await renderTab('A')
        assert.equal(mounts.get('B'), 1)
        await act(async () => {
          host.querySelector(`[data-pane-id="${bSecondPaneId}"] [data-pane-header]`)!.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 2, clientX: 600, clientY: 20 })
          )
          window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: 600, clientY: 10 }))
          window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: 600, clientY: 10 }))
        })
        await act(async () => { await Promise.resolve() })
        const secondCollapseProps = frames.get(bSecondPaneId)!
        assert.equal(
          (secondCollapseProps as Record<string, unknown>)['data-pane-collapsing'],
          'true',
          'second detach back to the same target topology still plays the collapse animation'
        )
        assert.deepEqual(
          secondCollapseProps.animate,
          { left: 992, top: 8, width: 0, height: 784, transition: { duration: 0.2, ease: [0.22, 1, 0.36, 1] } }
        )
        await act(async () => { secondCollapseProps.onAnimationComplete?.({}) })
        assert.equal((frames.get(bSecondPaneId) as Record<string, unknown>)['data-pane-retained'], 'true')
        assert.equal(mounts.get('B'), 1)
        assert.equal(unmounts.get('B') ?? 0, 0)
        assert.equal(editors.get('B'), editorBBeforeDetach)

        // 2. Reduced motion: detaching B from a split goes straight to retained without waiting on collapse animation.
        reduced = true
        const bReducedId = split.getState().splitTab('A', 'B', 'right')
        await renderTab('A')
        await act(async () => { split.getState().closePane(bReducedId) })
        await act(async () => { await Promise.resolve() })
        assert.equal(unmounts.get('B') ?? 0, 0)
        assert.equal((frames.get(bReducedId) as Record<string, unknown>)['data-pane-retained'], 'true')
        await renderTab('B')
        assert.equal(editors.get('B'), editorBBeforeDetach)

        // 3. Bounded cache & closed tab cleanup still apply.
        const extraTab: OpenTab = { id: 'E', cwd: '/p', kind: 'project', title: 'E', loadState: 'ready' }
        sessions.setState({ openTabs: [...tabs, extraTab] })
        await renderTab('C')
        await renderTab('D')
        await renderTab('E')
        await renderTab('A')
        // MRU capacity is 4 (A, E, D, C) -> B is evicted and unmounted cleanly.
        assert.equal(unmounts.get('B'), 1, 'oldest retained chat pane is evicted beyond capacity 4')
      } finally {
        HTMLElement.prototype.getBoundingClientRect = original
      }
    } else throw new Error(`Unknown fixture: ${scenario}`)
  } finally {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    await GlobalRegistrator.unregister()
  }
}

if (process.argv[2] === '--fixture') await fixture(process.argv[3])
else
  for (const scenario of [
    'animation',
    'loading',
    'memory-readiness',
    'drafts',
    'detach',
    'headers',
    'close-active',
    'close-sidebar',
    'close-inactive',
    'close-hidden',
    'close-collapse',
    'close-cross-scope',
    'close-file',
    'close-diff',
    'sidebar-dnd',
    'tab-dnd',
    'menus',
    'timers',
    'retain-chat-panes',
    'detach-retain'
  ]) {
    test(`split pane regressions: ${scenario}`, async () => {
      const { exitCode: code, stdout: out, stderr: err } = await runSelf(
        import.meta.path,
        ['--fixture', scenario],
        { timeoutMs: 12_000 }
      )
      assert.equal(code, 0, err || out)
    }, 15_000)
  }
