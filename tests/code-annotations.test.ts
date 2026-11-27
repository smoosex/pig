/**
 * Verification of two-step floating file & diff annotations:
 * 1. Prompt serialization quotes workspace snippets with safe dynamic backtick fences.
 * 2. Selecting lines/text in `FileView` or `DiffBody` renders ONLY a floating trigger button in
 *    `document.body` (never opening the composer immediately and never embedding rows in the file/diff).
 * 3. Clicking the floating trigger opens a portaled floating Popover composer with "Ask Agent"
 *    (open session or new session) and "Add annotation".
 * 4. Right sidebar `AnnotationsPanel` supports live count badges, jumping to file/diff, editing comments,
 *    and single or batch delivery to composer drafts.
 */
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { parseDiffFromFile } from '@pierre/diffs'
import type { FileReadResult, SessionApi } from '../src/shared/api'
import {
  buildCodeAnnotationsPrompt,
  extractFileLinesSnippet,
  formatAnnotationRange
} from '../src/shared/code-annotations'
import { extractDiffSnippet } from '../src/renderer/src/components/annotations/diff-snippet'
import { runSelf } from './helpers/subprocess.ts'

const CWD = '/project'

async function runUiFixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Reflect.deleteProperty(Element.prototype, 'animate')

  const activatedTabs: string[] = []
  const openedFiles: { cwd: string; path: string; preview?: boolean }[] = []
  const openedDiffs: { cwd: string; path?: string; scope?: string }[] = []
  let createdCount = 0

  const sessionState = {
    projects: [{ cwd: CWD, name: 'project', worktrees: [] }],
    openTabs: [
      { id: 'session-1', kind: 'project', cwd: CWD, title: 'Feature discussion', loadState: 'ready' }
    ] as { id: string; kind: string; cwd: string; title: string; path?: string; loadState?: string }[],
    activeTabId: 'session-1' as string | null,
    activateTab: async (tabId: string) => {
      activatedTabs.push(tabId)
      sessionState.activeTabId = tabId
    },
    newSession: async (cwd: string) => {
      const id = `new-session-${++createdCount}`
      sessionState.openTabs = [
        ...sessionState.openTabs,
        { id, kind: 'project', cwd, title: 'New session', loadState: 'ready' }
      ]
      sessionState.activeTabId = id
      return id
    },
    newChat: async () => 'new-chat-1',
    openFileTab: async (cwd: string, path: string, options?: { preview?: boolean }) => {
      openedFiles.push({ cwd, path, preview: options?.preview })
    },
    openChangesTab: async (cwd: string, path?: string, scope?: string) => {
      openedDiffs.push({ cwd, path, scope })
    },
    pinFileTab: () => {}
  }

  const { mock } = await import('bun:test')
  mock.module('../src/renderer/src/stores/sessions', () => ({
    useSessionsStore: Object.assign(
      (select: (state: (typeof sessionState)) => unknown) => select(sessionState),
      { getState: () => sessionState }
    )
  }))

  let fileLineSelectEnd: ((range: { start: number; end: number } | null) => void) | undefined
  let diffLineSelectEnd:
    | ((
        range: {
          start: number
          side?: 'additions' | 'deletions'
          end: number
          endSide?: 'additions' | 'deletions'
        } | null
      ) => void)
    | undefined

  const React = await import('react')
  mock.module('@pierre/diffs/edit', () => ({ Editor: class {} }))
  mock.module('@pierre/diffs/react', () => ({
    EditProvider: ({ children }: { children?: unknown }) =>
      React.createElement('div', null, children as never),
    Virtualizer: ({ children, className }: { children?: unknown; className?: string }) =>
      React.createElement('div', { className }, children as never),
    File: (props: {
      file: { name: string; contents: string }
      options?: { onLineSelectionEnd?: typeof fileLineSelectEnd }
      lineAnnotations?: unknown
      renderAnnotation?: unknown
    }) => {
      assert.equal(props.lineAnnotations, undefined, 'File surface never embeds lineAnnotations rows')
      assert.equal(props.renderAnnotation, undefined, 'File surface never embeds renderAnnotation slots')
      fileLineSelectEnd = props.options?.onLineSelectionEnd
      const lines = props.file.contents.replace(/\n$/, '').split('\n')
      return React.createElement(
        'div',
        { 'data-mock-file': props.file.name },
        lines.map((line, idx) =>
          React.createElement(
            'div',
            { key: idx },
            React.createElement('div', { 'data-column-number': String(idx + 1), 'data-line-index': String(idx) }, String(idx + 1)),
            React.createElement('div', { 'data-line': String(idx + 1), 'data-line-index': String(idx) }, line)
          )
        )
      )
    },
    FileDiff: (props: {
      fileDiff: { name: string }
      options?: { onLineSelectionEnd?: typeof diffLineSelectEnd }
      lineAnnotations?: unknown
      renderAnnotation?: unknown
    }) => {
      assert.equal(props.lineAnnotations, undefined, 'Diff surface never embeds lineAnnotations rows')
      assert.equal(props.renderAnnotation, undefined, 'Diff surface never embeds renderAnnotation slots')
      diffLineSelectEnd = props.options?.onLineSelectionEnd
      return React.createElement(
        'div',
        { 'data-mock-diff': props.fileDiff.name },
        React.createElement('div', { 'data-column-number': '1', 'data-line-type': 'change-deletion', 'data-line-index': '0' }, '1'),
        React.createElement('div', { 'data-line': '1', 'data-line-type': 'change-deletion', 'data-line-index': '0' }, 'const oldVal = 1'),
        React.createElement('div', { 'data-column-number': '1', 'data-line-type': 'change-addition', 'data-line-index': '1' }, '1'),
        React.createElement('div', { 'data-line': '1', 'data-line-type': 'change-addition', 'data-line-index': '1' }, 'const newVal = 10'),
        React.createElement('div', { 'data-column-number': '2', 'data-line-type': 'context', 'data-line-index': '2' }, '2'),
        React.createElement('div', { 'data-line': '2', 'data-alt-line': '2', 'data-line-type': 'context', 'data-line-index': '2' }, 'const keep = 2')
      )
    }
  }))

  const api: Partial<SessionApi> = {
    readFile: async (): Promise<FileReadResult> => ({
      kind: 'text',
      contents: 'const alpha = 1\nconst beta = 2\nconst gamma = 3\n',
      mtimeMs: 1,
      size: 47
    }),
    readWorktreeDiff: async () => ({
      git: true,
      staged: [],
      unstaged: [{ path: 'src/app.ts', status: 'modified', additions: 1, deletions: 1 }],
      all: [{ path: 'src/app.ts', status: 'modified', additions: 1, deletions: 1 }]
    }),
    countUntrackedFiles: async () => ({}),
    watchWorktreeDiff: async () => 'lease',
    unwatchWorktreeDiff: async () => {},
    onDiffChanged: () => () => {},
    onDiffWatchError: () => () => {}
  }
  Object.defineProperty(window, 'api', { value: api, configurable: true })

  const { act, createElement } = React
  const { createRoot } = await import('react-dom/client')
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
  useSettingsStore.setState({ localeSetting: 'zh-CN', locale: 'zh-CN' })
  const { useCodeAnnotationsStore } = await import('../src/renderer/src/stores/code-annotations')
  const { useComposerDraftsStore } = await import('../src/renderer/src/stores/composer-drafts')
  const { useFilesStore } = await import('../src/renderer/src/stores/files')
  const { default: FileView } = await import('../src/renderer/src/components/files/FileView')
  const { default: DiffBody } = await import('../src/renderer/src/components/diff/DiffBody')
  const { WorkspacePanel } = await import('../src/renderer/src/components/panel/WorkspacePanel')

  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)

  const pump = async () => {
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }
  }

  const click = async (element: Element | null | undefined) => {
    assert.ok(element, 'expected target element to exist')
    await act(async () => {
      element!.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      element!.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }))
    })
    await pump()
  }

  const setTextarea = async (textarea: HTMLTextAreaElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(
        textarea,
        value
      )
      textarea.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }

  const sampleDiff = parseDiffFromFile(
    { name: 'src/app.ts', contents: 'const oldVal = 1\nconst keep = 2\n' },
    { name: 'src/app.ts', contents: 'const newVal = 10\nconst keep = 2\n' }
  )

  await act(async () => {
    root.render(
      createElement(
        'div',
        null,
        createElement(FileView, { cwd: CWD, path: 'src/util.ts' }),
        createElement(DiffBody, {
          cwd: CWD,
          path: 'src/app.ts',
          scope: 'unstaged',
          fileDiff: sampleDiff,
          style: 'unified',
          scroll: false
        }),
        createElement(WorkspacePanel, { cwd: CWD })
      )
    )
  })
  await pump()

  // 1. Selecting lines 2-3 in FileView shows ONLY the floating trigger button, NOT the composer.
  assert.ok(fileLineSelectEnd, 'FileView registered line selection handler')
  await act(async () => {
    fileLineSelectEnd!({ start: 2, end: 3 })
  })
  await pump()

  assert.equal(
    document.body.querySelector('[data-annotation-composer]'),
    null,
    'selecting lines does not immediately pop open the comment composer'
  )
  const trigger1 = document.body.querySelector<HTMLButtonElement>('[data-annotation-trigger]')
  assert.ok(trigger1, 'selecting lines renders a floating trigger button')
  assert.equal(
    container.contains(trigger1),
    false,
    'trigger button portals above document layout instead of embedding inside the pane'
  )

  // Clicking the floating trigger opens the floating Popover composer.
  await click(trigger1)
  assert.equal(document.body.querySelector('[data-annotation-trigger]'), null)
  const floatingComposer = document.body.querySelector<HTMLElement>('[data-annotation-composer]')
  assert.ok(floatingComposer, 'clicking the trigger opens the floating composer popover')
  assert.equal(
    container.contains(floatingComposer),
    false,
    'composer popover floats in a portal rather than embedding in the file flow'
  )

  const askInput = floatingComposer!.querySelector<HTMLTextAreaElement>('[data-annotation-input]')!
  await setTextarea(askInput, '这里为什么需要两个常量？')

  await click(floatingComposer!.querySelector('[data-annotation-ask-agent]'))
  const existingItem = document.body.querySelector('[data-annotation-target-session="session-1"]')
  assert.ok(existingItem, 'Ask Agent dropdown lists open session')
  await click(existingItem)

  assert.equal(
    document.body.querySelector('[data-annotation-composer]'),
    null,
    'Ask Agent closes the floating composer'
  )
  assert.equal(
    useCodeAnnotationsStore.getState().byCwd[CWD]?.length ?? 0,
    0,
    'direct Ask Agent does not leave an unsent annotation behind'
  )
  assert.equal(activatedTabs.at(-1), 'session-1', 'switches to chosen open session')
  const session1Draft = JSON.stringify(useComposerDraftsStore.getState().drafts['session-1']?.content)
  assert.match(session1Draft, /这里为什么需要两个常量？/)
  assert.match(session1Draft, /const beta = 2\\nconst gamma = 3/)

  // 2. Add one saved file annotation and one saved diff annotation via two-step trigger -> popover.
  await act(async () => {
    fileLineSelectEnd!({ start: 1, end: 2 })
  })
  await pump()
  await click(document.body.querySelector('[data-annotation-trigger]'))
  const fileComposer2 = document.body.querySelector('[data-annotation-composer]')!
  await setTextarea(
    fileComposer2.querySelector<HTMLTextAreaElement>('[data-annotation-input]')!,
    '提取成配置项'
  )
  await click(fileComposer2.querySelector('[data-annotation-submit]'))

  assert.ok(diffLineSelectEnd, 'DiffBody registered line selection handler')
  await act(async () => {
    diffLineSelectEnd!({ start: 1, side: 'additions', end: 1, endSide: 'additions' })
  })
  await pump()
  assert.equal(
    document.body.querySelector('[data-annotation-composer]'),
    null,
    'diff selection also shows trigger button first rather than auto-opening composer'
  )
  await click(document.body.querySelector('[data-annotation-trigger]'))
  const diffComposer = document.body.querySelector('[data-annotation-composer]')!
  await setTextarea(
    diffComposer.querySelector<HTMLTextAreaElement>('[data-annotation-input]')!,
    '检查默认值变更'
  )
  await click(diffComposer.querySelector('[data-annotation-submit]'))

  assert.equal(useCodeAnnotationsStore.getState().byCwd[CWD]?.length, 2)
  assert.equal(
    container.querySelector('[data-annotations-badge]')?.textContent,
    '2',
    'inactive annotations tab displays live badge count'
  )
  assert.equal(
    container.querySelector('[data-file-annotation-badge]')?.textContent,
    '1',
    'file header shows count badge for saved annotations on that file'
  )
  assert.equal(
    container.querySelector('[data-mock-file="src/util.ts"] [data-line="1"]')?.hasAttribute('data-pig-annotated'),
    true,
    'file line 1 carries in-place annotation highlight marker'
  )
  assert.equal(
    container.querySelector('[data-mock-file="src/util.ts"] [data-column-number="1"]')?.hasAttribute('data-pig-annotation-head'),
    true,
    'file start gutter cell 1 carries clickable annotation comment icon marker'
  )
  assert.equal(
    container.querySelector('[data-mock-file="src/util.ts"] [data-column-number="1"]')?.getAttribute('title'),
    '提取成配置项',
    'file start gutter cell carries comment tooltip'
  )
  assert.equal(
    container.querySelector('[data-mock-file="src/util.ts"] [data-line="3"]')?.hasAttribute('data-pig-annotated'),
    false,
    'unannotated file line 3 has no marker'
  )
  assert.equal(
    container.querySelector('[data-mock-diff="src/app.ts"] [data-column-number="1"][data-line-type="change-addition"]')?.hasAttribute('data-pig-annotation-head'),
    true,
    'diff addition gutter cell 1 carries clickable annotation comment icon marker'
  )
  assert.equal(
    container.querySelector('[data-mock-diff="src/app.ts"] [data-line="1"][data-line-type="change-deletion"]')?.hasAttribute('data-pig-annotated'),
    false,
    'diff deletion line 1 is not marked when only addition side was annotated'
  )

  // Clicking the annotated gutter icon opens the floating inspector popover.
  await click(container.querySelector('[data-mock-file="src/util.ts"] [data-column-number="1"]'))
  assert.ok(
    document.body.querySelector('[data-annotation-inspector]'),
    'clicking the gutter annotation icon opens the floating annotation inspector'
  )
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await pump()

  // 3. Switch right sidebar to 标注 tab, test jump, comment edit, single send, and batch send to New session.
  const annotationsTab = [...container.querySelectorAll('aside header button[role="radio"]')].find(
    (btn) => btn.getAttribute('aria-label') === '标注'
  )
  await click(annotationsTab)
  const items = [...container.querySelectorAll('[data-annotation-item]')]
  assert.equal(items.length, 2, 'sidebar lists both saved annotations')
  for (const card of items) {
    assert.ok(
      card.classList.contains('border-glass-card-border') &&
        card.classList.contains('solid:bg-card'),
      'each annotation renders as a distinct bordered card'
    )
    const snippetBox = card.querySelector('[data-annotation-snippet]')
    assert.ok(snippetBox, 'each card renders a recessed snippet preview')
    assert.ok(
      snippetBox!.classList.contains('bg-glass-prompt-foreground/6') &&
        !snippetBox!.className.includes('bg-code-background/'),
      'snippet preview uses neutral glass tint in glass mode and only uses code-background in solid mode'
    )
  }

  // Click file annotation -> opens file tab & sets reveal line.
  await click(items[0]!.querySelector('button[title="src/util.ts"]'))
  assert.deepEqual(openedFiles.at(-1), { cwd: CWD, path: 'src/util.ts', preview: true })
  assert.equal(useFilesStore.getState().reveal?.line, 1)

  // Click diff annotation -> opens changes tab on its recorded scope ('unstaged').
  await click(items[1]!.querySelector('button[title="src/app.ts"]'))
  assert.deepEqual(openedDiffs.at(-1), { cwd: CWD, path: 'src/app.ts', scope: 'unstaged' })

  // Edit comment on second annotation inside sidebar.
  const secondId = items[1]!.getAttribute('data-annotation-item')!
  await click(container.querySelector(`[data-annotation-edit="${secondId}"]`))
  const editArea = container.querySelector<HTMLTextAreaElement>(
    `[data-annotation-item="${secondId}"] textarea`
  )!
  await setTextarea(editArea, '确认默认值改为 10 是否兼容旧配置')
  await click(
    [...container.querySelectorAll(`[data-annotation-item="${secondId}"] button`)].find(
      (btn) => btn.textContent === '保存'
    )
  )
  assert.equal(
    useCodeAnnotationsStore.getState().byCwd[CWD]?.[1]?.comment,
    '确认默认值改为 10 是否兼容旧配置'
  )

  // Send ONLY the first annotation individually to open session `session-1`; saved annotations stay retained.
  const firstId = items[0]!.getAttribute('data-annotation-item')!
  await click(container.querySelector(`[data-annotation-send-one="${firstId}"]`))
  await click(document.body.querySelector('[data-annotation-target-session="session-1"]'))
  assert.equal(
    useCodeAnnotationsStore.getState().byCwd[CWD]?.length,
    2,
    'sending one annotation retains saved annotations by default'
  )
  const updatedSession1Draft = JSON.stringify(
    useComposerDraftsStore.getState().drafts['session-1']?.content
  )
  assert.match(updatedSession1Draft, /提取成配置项/)

  // Rename file updates annotation path.
  useFilesStore.getState().moveDocument(CWD, 'src/app.ts', 'src/main-app.ts')
  await pump()
  assert.equal(useCodeAnnotationsStore.getState().byCwd[CWD]?.[1]?.path, 'src/main-app.ts')

  // Batch send from sidebar footer to a NEW session (`new-session-1`); saved annotations stay retained until cleared.
  await click(container.querySelector('[data-annotations-send-all]'))
  await click(document.body.querySelector('[data-annotation-target-new]'))

  assert.equal(activatedTabs.at(-1), 'new-session-1', 'batch send to new session activates new tab')
  const newSessionDraft = JSON.stringify(
    useComposerDraftsStore.getState().drafts['new-session-1']?.content
  )
  assert.match(newSessionDraft, /src\/util\.ts/)
  assert.match(newSessionDraft, /src\/main-app\.ts/)
  assert.match(newSessionDraft, /确认默认值改为 10 是否兼容旧配置/)
  assert.match(newSessionDraft, /\+const newVal = 10/)
  assert.equal(
    useCodeAnnotationsStore.getState().byCwd[CWD]?.length,
    2,
    'batch send retains saved annotations until explicitly cleared'
  )

  await click(container.querySelector('button[aria-label="清空全部标注"]'))
  assert.equal(
    useCodeAnnotationsStore.getState().byCwd[CWD],
    undefined,
    'explicit clear button removes all worktree annotations'
  )

  await act(async () => {
    root.unmount()
  })
  container.remove()
  await GlobalRegistrator.unregister()
}

if (process.argv[2] === '--code-annotations-fixture') {
  await runUiFixture()
} else {
  test('code annotations prompt escapes backtick fences and formats ranges', () => {
    const snippetWithBackticks = 'const tpl = ```\ninjected\n```'
    const prompt = buildCodeAnnotationsPrompt([
      {
        id: 'a1',
        cwd: CWD,
        path: 'src/demo.ts',
        source: 'file',
        startLine: 4,
        endLine: 6,
        snippet: snippetWithBackticks,
        comment: 'Check template literal',
        createdAt: 1
      }
    ])
    assert.match(prompt, /Lines: L4-L6/)
    assert.match(prompt, /````ts\nconst tpl = ```\ninjected\n```\n````/)
    assert.equal(
      formatAnnotationRange({
        source: 'diff',
        startSide: 'deletions',
        side: 'additions',
        startLine: 3,
        endLine: 5
      }),
      '-L3 → +L5'
    )
    assert.equal(extractFileLinesSnippet('one\ntwo\nthree\n', 2, 3), 'two\nthree')

    const diff = parseDiffFromFile(
      { name: 'a.ts', contents: 'alpha\nbeta\ngamma\n' },
      { name: 'a.ts', contents: 'alpha\nBETA\ngamma\n' }
    )
    assert.equal(
      extractDiffSnippet(diff, { start: 2, side: 'deletions', end: 2, endSide: 'additions' }),
      '-beta\n+BETA'
    )
  })

  test('file, diff, and sidebar annotations use floating trigger and popover for single/batch delivery', async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(
      import.meta.path,
      ['--code-annotations-fixture'],
      {
        cwd: new URL('..', import.meta.url).pathname,
        timeoutMs: 15_000
      }
    )
    assert.equal(code, 0, stderr || stdout)
  }, 20_000)
}
