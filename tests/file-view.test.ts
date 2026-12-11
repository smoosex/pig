/**
 * The file tab against a stubbed bridge and a stubbed editor: what the editable surface is handed when
 * the tab switches. The editor reads its bytes once, when its surface mounts, so the surface's identity —
 * not the header — decides which file is being typed into. Revision numbers count from zero inside each
 * document, so two files that were each read once both sit at 1: a surface keyed by the revision alone
 * hands the tab it comes back to the editor of the file it left, and the next ⌘S writes those bytes over
 * it. The editor itself is stubbed because happy-dom cannot lay one out; what matters here is the file
 * object the surface was given, which is exactly what the store and the remount key produce.
 *
 * Each case runs in its own process, like the other store fixtures: the bridge is bound once per process
 * by whichever test file imports a store first, so a stub installed here has to stay out of everyone
 * else's.
 */
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import type { FileReadResult, SessionApi } from '../src/shared/api'
import { runSelf } from './helpers/subprocess.ts'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function runFixture(name: string): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

  let disk: Record<string, string> = { 'a.ts': 'AAA alpha\n', 'b.ts': 'BBB bravo\n', 'README.md': '# Title\n', 'docs/guide.md': '# Guide\n' }
  let stamps = { 'a.ts': 1, 'b.ts': 2, 'README.md': 4, 'docs/guide.md': 5 }
  let change: ((cwd: string) => void) | null = null
  const api: Partial<SessionApi> = {
    readFile: async (_cwd, path): Promise<FileReadResult> => {
      if (!(path in disk)) return { kind: 'missing' }
      return { kind: 'text', contents: disk[path], mtimeMs: stamps[path as keyof typeof stamps], size: disk[path].length }
    },
    onDiffChanged: (listener) => {
      change = listener
      return () => {}
    }
  }
  Object.defineProperty(window, 'api', { value: api, configurable: true })

  const React = await import('react')
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
  // Component copy comes from the dictionary: pin it to the wording the assertions below spell out.
  useSettingsStore.setState({ localeSetting: 'zh-CN', locale: 'zh-CN' })
  const painted: { name: string; contents: string }[] = []
  const mounted: string[] = []
  let latestOnEditChange: ((event: { file: { contents: string } }) => void) | null = null
  const { mock } = await import('bun:test')
  mock.module('@pierre/diffs/edit', () => ({ Editor: class {} }))
  mock.module('../src/renderer/src/components/FileMarkdownText', () => ({
    // The preview's own link and image renderers are what this file tests, so the stub renders them.
    FileMarkdownText: (props: { text: string; overrides: Record<string, React.ElementType> }) => React.createElement('div', { 'data-rendered': '' },
      props.text,
      React.createElement(props.overrides.a, { href: './docs/guide.md' }, 'guide'),
      React.createElement(props.overrides.a, { href: 'https://example.com' }, 'site'),
      React.createElement(props.overrides.a, { href: '../outside.md' }, 'outside'),
      React.createElement(props.overrides.img, { src: 'docs/logo.png', alt: 'logo' }),
      React.createElement('picture', null,
        React.createElement(props.overrides.source, { media: '(prefers-color-scheme: dark)', srcSet: 'docs/logo-dark.webp' }),
        React.createElement(props.overrides.source, { media: '(prefers-color-scheme: light)', srcSet: '../escape.webp' })
      ),
      React.createElement(props.overrides.a, { href: '#fn-1' }, 'note'),
      React.createElement('h2', null, 'Getting Started'),
      React.createElement(props.overrides.a, { href: '#getting-started' }, 'start'),
      React.createElement('li', { id: 'user-content-fn-1' }, 'footnote'))
  }))
  mock.module('@pierre/diffs/react', () => ({
    EditProvider: (props: { children?: unknown }) => React.createElement('div', null, props.children as never),
    Virtualizer: (props: { children?: unknown; className?: string }) =>
      React.createElement('div', { 'data-virtualizer': '', className: props.className }, props.children as never),
    File: (props: { file: { name: string; contents: string }; edit?: boolean; onEditChange?: (event: { file: { contents: string } }) => void }) => {
      assert.equal(props.edit, true, 'file surface remains editable even in preview mode')
      latestOnEditChange = props.onEditChange ?? null
      painted.push({ name: props.file.name, contents: props.file.contents })
      React.useEffect(() => {
        mounted.push(props.file.name)
      }, [])
      return React.createElement('div', { 'data-file': props.file.name }, props.file.contents)
    }
  }))

  const { createRoot } = await import('react-dom/client')
  const { fileKey, useFilesStore } = await import('../src/renderer/src/stores/files')
  const { default: FileView } = await import('../src/renderer/src/components/files/FileView')

  const cwd = '/view'
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)

  const open = async (path: string) => {
    await React.act(async () => {
      root.render(React.createElement(FileView, { cwd, path }))
    })
    await settle(path)
  }
  const settle = async (path: string) => {
    for (let i = 0; i < 200; i++) {
      if (useFilesStore.getState().documents[fileKey(cwd, path)]?.status === 'ready') break
      await React.act(async () => {
        await sleep(5)
      })
    }
    await React.act(async () => {
      await sleep(5)
    })
  }
  const shown = () => painted.at(-1)

  if (name === 'switch') {
    await open('a.ts')
    assert.deepEqual(shown(), { name: 'a.ts', contents: 'AAA alpha\n' })

    await open('b.ts')
    assert.deepEqual(shown(), { name: 'b.ts', contents: 'BBB bravo\n' })

    // Back to a tab whose document is already in memory: no notice renders in between, so only the
    // surface's key decides whether the editor is rebuilt for that file or handed the old one.
    await open('a.ts')
    assert.deepEqual(
      shown(),
      { name: 'a.ts', contents: 'AAA alpha\n' },
      'the surface belongs to the file the tab names, not to whichever file was read last'
    )

    // Editing inside a preview file tab updates the draft and automatically pins the tab.
    const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
    await useSessionsStore.getState().openFileTab(cwd, 'a.ts', { preview: true })
    assert.equal(useSessionsStore.getState().openTabs[0]?.preview, true)
    await React.act(async () => {
      latestOnEditChange?.({ file: { contents: 'AAA alpha edited\n' } })
    })
    assert.equal(useFilesStore.getState().documents[fileKey(cwd, 'a.ts')]?.text, 'AAA alpha edited\n')
    assert.equal(useSessionsStore.getState().openTabs[0]?.preview, false, 'editing a preview file promotes its tab to pinned')
    return
  }

  if (name === 'reload') {
    await open('a.ts')
    const before = mounted.length
    const scroller = container.querySelector<HTMLElement>('[data-virtualizer]')!
    scroller.scrollTop = 240
    scroller.dispatchEvent(new window.Event('scroll'))

    disk = { ...disk, 'a.ts': 'AAA alpha and more\n' }
    stamps = { ...stamps, 'a.ts': 3 }
    assert.ok(change, 'the store subscribes to worktree changes when a file tab mounts')
    await React.act(async () => {
      change!(cwd)
    })
    await settle('a.ts')

    assert.deepEqual(shown(), { name: 'a.ts', contents: 'AAA alpha and more\n' })
    assert.equal(mounted.length, before, 'external disk updates refresh in place without tearing down the scroll surface')
    assert.equal(container.querySelector('[data-virtualizer]'), scroller)
    assert.equal(scroller.scrollTop, 240, 'in-place disk refresh preserves scroll position')
    return
  }

  if (name === 'scroll-retention') {
    await open('a.ts')
    const scrollerA = container.querySelector<HTMLElement>('[data-virtualizer]')!
    Object.defineProperty(scrollerA, 'clientHeight', { value: 300, configurable: true })
    Object.defineProperty(scrollerA, 'scrollHeight', { value: 2000, configurable: true })
    scrollerA.scrollTop = 420
    scrollerA.scrollLeft = 36
    scrollerA.dispatchEvent(new window.Event('scroll'))

    // Simulate switching away from the file tab (unmount) and switching back (remount).
    await React.act(async () => {
      root.render(React.createElement('div', { 'data-other-tab': '' }))
    })
    assert.equal(container.querySelector('[data-virtualizer]'), null)

    await open('a.ts')
    const restoredA = container.querySelector<HTMLElement>('[data-virtualizer]')!
    assert.equal(restoredA.scrollTop, 420, 'returning to a code tab restores vertical scroll position')
    assert.equal(restoredA.scrollLeft, 36, 'returning to a code tab restores horizontal scroll position')

    // Closing the clean file tab releases its document and clears saved scroll offsets.
    await React.act(async () => {
      root.render(React.createElement('div'))
      useFilesStore.getState().releaseDocument(cwd, 'a.ts')
    })
    await open('a.ts')
    assert.equal(container.querySelector<HTMLElement>('[data-virtualizer]')!.scrollTop, 0, 'reopening a closed clean tab starts at top')

    // Markdown preview also retains scroll offset across tab unmount/remount and disk updates,
    // and remembers source/preview mode across tab unmounts.
    await open('README.md')
    const mdPreview = container.querySelector<HTMLElement>('[data-markdown-preview]')!
    Object.defineProperty(mdPreview, 'clientHeight', { value: 300, configurable: true })
    Object.defineProperty(mdPreview, 'scrollHeight', { value: 1800, configurable: true })
    mdPreview.scrollTop = 310
    mdPreview.dispatchEvent(new window.Event('scroll'))

    disk = { ...disk, 'README.md': '# Title\n\nUpdated paragraph\n' }
    stamps = { ...stamps, 'README.md': 9 }
    await React.act(async () => {
      change!(cwd)
    })
    await settle('README.md')
    assert.equal(container.querySelector<HTMLElement>('[data-markdown-preview]')!.scrollTop, 310, 'markdown preview keeps scroll across disk update')

    await React.act(async () => {
      root.render(React.createElement('div', { 'data-other-tab': '' }))
    })
    await open('README.md')
    assert.equal(container.querySelector<HTMLElement>('[data-markdown-preview]')!.scrollTop, 310, 'markdown preview restores scroll after switching tabs')

    // Switch README.md to source mode, unmount tab, and return: stays in source mode.
    await React.act(async () => {
      container.querySelector<HTMLButtonElement>('[data-markdown-view-toggle]')!.click()
    })
    assert.equal(container.querySelector('[data-markdown-preview]'), null)
    await React.act(async () => {
      root.render(React.createElement('div', { 'data-other-tab': '' }))
    })
    await open('README.md')
    assert.equal(container.querySelector('[data-markdown-preview]'), null, 'markdown source mode survives tab unmount and remount')
    return
  }

  if (name === 'refresh-failure') {
    const failing = new Set<string>()
    api.readFile = async (_cwd, path): Promise<FileReadResult> => {
      if (failing.has(path)) {
        throw new Error("Error invoking remote method 'files:read': Error: EACCES: permission denied")
      }
      if (!(path in disk)) return { kind: 'missing' }
      return { kind: 'text', contents: disk[path], mtimeMs: stamps[path as keyof typeof stamps], size: disk[path].length }
    }
    await open('a.ts')
    assert.doesNotMatch(container.textContent ?? '', /读取失败/)

    // The worktree changed and the read did not come back: main names only the worktree, so the tab says
    // what happened rather than calling this file changed — and offers no 覆盖, since nothing is known
    // about the bytes on disk.
    failing.add('a.ts')
    await React.act(async () => {
      change!(cwd)
    })
    await React.act(async () => {
      await sleep(5)
    })
    assert.match(container.textContent ?? '', /读取失败：EACCES: permission denied/)
    assert.match(container.textContent ?? '', /重新加载/)
    assert.doesNotMatch(container.textContent ?? '', /覆盖/)
    assert.deepEqual(shown(), { name: 'a.ts', contents: 'AAA alpha\n' }, 'the surface keeps the bytes it has')

    // Another file has its own document, and its own answer about it.
    await open('b.ts')
    assert.doesNotMatch(container.textContent ?? '', /读取失败/)

    // Asking again is the bar's own button. When that read fails too the tab says why and still offers
    // it: nothing about the file itself says it is unreadable, so the reader is not made to close it.
    await open('a.ts')
    const askAgain = [...container.querySelectorAll('button')].find((button) => button.textContent === '重新加载')
    assert.ok(askAgain, 'a refresh that failed can be asked for again')
    await React.act(async () => {
      askAgain.click()
      await sleep(5)
    })
    assert.match(container.textContent ?? '', /EACCES: permission denied/)
    assert.doesNotMatch(container.textContent ?? '', /覆盖/)

    disk = { ...disk, 'a.ts': 'AAA alpha again\n' }
    failing.delete('a.ts')
    const again = [...container.querySelectorAll('button')].find((button) => button.textContent === '重新加载')
    assert.ok(again, 'the failed read can be asked for again without closing the tab')
    await React.act(async () => {
      again.click()
    })
    await settle('a.ts')
    assert.deepEqual(shown(), { name: 'a.ts', contents: 'AAA alpha again\n' })
    return
  }

  if (name === 'open-failure') {
    let asked = 0
    api.openFileExternally = async () => {
      asked += 1
      throw new Error("Error invoking remote method 'files:open-externally': Error: 没有找到能打开它的程序")
    }
    await open('a.ts')
    const directOpen = container.querySelector<HTMLButtonElement>('button[aria-label="用默认应用打开"]')
    assert.ok(directOpen, 'the split pill offers a direct default-app icon button')
    await React.act(async () => {
      directOpen.click()
      await sleep(0)
    })
    assert.equal(asked, 1, 'clicking the primary icon asks main to open the file directly')
    assert.match(container.textContent ?? '', /打开失败：没有找到能打开它的程序/)

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="打开方式…"]')
    assert.ok(trigger, 'the header hands the file to the desktop via the split menu trigger')
    await React.act(async () => {
      trigger.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    })
    const item = [...document.querySelectorAll('[role="menuitem"]')].find(
      (node) => node.textContent === '用默认应用打开'
    )
    assert.ok(item, 'the menu opened')
    await React.act(async () => {
      // What a mouse does to a menu item: the press, the release, and then the click the browser sends
      // after them. Radix synthesizes that click only when the press did not happen, so leaving it out
      // would fire the item twice.
      for (const type of ['pointerdown', 'pointerup'] as const) {
        item.dispatchEvent(new window.PointerEvent(type, { bubbles: true, button: 0 }))
      }
      item.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await sleep(0)
    })
    assert.equal(asked, 2, 'the menu item asks main to open the file')
    assert.match(container.textContent ?? '', /打开失败：没有找到能打开它的程序/, 'a refusal that arrives late is still said')

    // The pane is not remounted when the tab switches, so the message has to leave with the file.
    await open('b.ts')
    assert.doesNotMatch(container.textContent ?? '', /打开失败/)
    return
  }

  if (name === 'markdown') {
    const preview = () => container.querySelector('[data-markdown-preview]')
    const editorHidden = () => container.querySelector('[data-virtualizer]')!.classList.contains('invisible')
    const button = () => container.querySelector<HTMLButtonElement>('[data-markdown-view-toggle]')!
    const toggle = (label: string) => {
      assert.equal(button().getAttribute('aria-label'), label, 'one button names the view it switches to')
      return button()
    }

    await open('a.ts')
    assert.equal(container.querySelector('[data-markdown-view-toggle]'), null, 'only markdown offers a preview')

    const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
    const { worktreeFileUrl } = await import('../src/shared/worktree-files')
    const followed: string[] = []
    useSessionsStore.setState({ openFileTab: async (_cwd, target) => { followed.push(target) } })

    await open('README.md')
    assert.ok(preview(), 'markdown opens on its preview')
    const link = (text: string) => [...preview()!.querySelectorAll('a')].find((a) => a.textContent === text)!
    assert.equal(preview()!.querySelector('img')!.getAttribute('src'), worktreeFileUrl(cwd, 'docs/logo.png'), 'images resolve against the file')
    const sources = [...preview()!.querySelectorAll('source')]
    assert.equal(sources.length, 1, 'blocked picture sources are omitted so the browser falls back cleanly')
    assert.equal(sources[0].getAttribute('srcset'), worktreeFileUrl(cwd, 'docs/logo-dark.webp'), 'picture sources resolve against the file')
    assert.equal(sources[0].getAttribute('media'), '(prefers-color-scheme: dark)')
    assert.equal(link('site').getAttribute('target'), '_blank', 'only external links leave the app')
    assert.equal(link('guide').getAttribute('target'), null)
    await React.act(async () => { link('guide').click() })
    await React.act(async () => { link('outside').click() })
    assert.deepEqual(followed, ['docs/guide.md'], 'a relative link opens its file tab and a path out of the worktree does nothing')
    const scrolled: string[] = []
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { scrolled.push(this.id || this.textContent || '') }
    await React.act(async () => { link('note').click() })
    await React.act(async () => { link('start').click() })
    assert.deepEqual(scrolled, ['user-content-fn-1', 'Getting Started'], 'anchors land on an id first, then on a heading slug')
    assert.ok(editorHidden(), 'the editor stays laid out under the preview instead of leaving the layout')
    assert.ok(button().querySelector('.lucide-code'))
    const surfaces = mounted.length
    await React.act(async () => { toggle('查看源码').click() })
    assert.equal(preview(), null)
    assert.ok(!editorHidden())
    assert.ok(button().querySelector('.lucide-eye'), 'the icon follows the view')

    await React.act(async () => { useFilesStore.getState().setDraft(cwd, 'README.md', '# Edited\n') })
    await React.act(async () => { toggle('查看预览').click() })
    assert.ok(preview()!.textContent!.startsWith('# Edited\n'), 'the preview renders the unsaved draft')
    assert.equal(mounted.length, surfaces, 'switching views keeps the editor and its unsaved state mounted')

    await React.act(async () => { useFilesStore.getState().revealLine(cwd, 'README.md', 1) })
    assert.equal(preview(), null, 'a line reveal shows the source it lands in')
    await React.act(async () => { useFilesStore.getState().clearReveal() })
    assert.equal(preview(), null, 'and stays there once the reveal is done')

    await open('b.ts')
    await open('README.md')
    assert.equal(preview(), null, 'the chosen view belongs to the file')

    await open('docs/guide.md')
    assert.ok(preview(), 'another markdown file has its own choice')
    await React.act(async () => { toggle('查看源码').click() })
    await React.act(async () => { toggle('查看预览').click() })
    await open('README.md')
    assert.equal(preview(), null, 'choosing a view in one file leaves the others alone')
    return
  }

  if (name === 'settings-roundtrip') {
    const { WorkspaceLayout, useWorkspaceVisible } = await import('../src/renderer/src/components/WorkspaceLayout')
    const { SplitPaneContainer } = await import('../src/renderer/src/components/chat/SplitPaneContainer')
    const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
    const { emptyRuntime } = await import('../src/renderer/src/stores/sessions/runtime')
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function () { return new window.DOMRect(0, 0, 900, 600) }
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class {
        observe() {}
        disconnect() {}
      }
    })
    let childVisible = true
    function VisibilityProbe() {
      childVisible = useWorkspaceVisible()
      return null
    }
    const fileTab = { id: 'file:README.md', cwd, kind: 'file' as const, path: 'README.md', title: 'README.md', loadState: 'ready' as const }
    const chatTab = { id: 'chat-1', cwd: '/c', kind: 'project' as const, title: 'Chat', loadState: 'ready' as const }
    useSessionsStore.setState({
      openTabs: [fileTab, chatTab],
      activeTabId: fileTab.id,
      currentProjectCwd: cwd,
      runtime: { [chatTab.id]: emptyRuntime() }
    })

    const renderLayout = async (settingsOpen: boolean, tabId: string) => {
      await React.act(async () => {
        root.render(React.createElement(WorkspaceLayout, {
          settingsOpen,
          leftCollapsed: false,
          rightCollapsed: true,
          leftFloating: false,
          rightFloating: false,
          left: React.createElement('aside'),
          right: null,
          renderSettings: () => React.createElement('div', { 'data-settings': '' }, 'Settings'),
          children: React.createElement(SplitPaneContainer, {
            tabId,
            renderPane: (node) => node.tabId === fileTab.id
              ? React.createElement(React.Fragment, null,
                  React.createElement(VisibilityProbe),
                  React.createElement(FileView, { cwd, path: 'README.md' }))
              : React.createElement('div', { 'data-chat-tab': node.tabId }, 'chat')
          })
        }))
      })
      await React.act(async () => { await Promise.resolve() })
    }

    try {
      await renderLayout(false, fileTab.id)
      await settle('README.md')
      const preview = () => container.querySelector('[data-markdown-preview]')
      const editorHidden = () => container.querySelector('[data-virtualizer]')!.classList.contains('invisible')
      const toggle = () => container.querySelector<HTMLButtonElement>('[data-markdown-view-toggle]')!

      assert.ok(preview(), 'markdown starts in preview mode')
      await React.act(async () => { toggle().click() })
      assert.equal(preview(), null, 'switched to source mode')
      assert.ok(!editorHidden())
      const surfaceNode = container.querySelector<HTMLElement>('[data-file="README.md"]')!
      const textNode = surfaceNode.firstChild!
      const range = document.createRange()
      range.setStart(textNode, 2)
      range.setEnd(textNode, 7)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      const mountsBeforeSettings = mounted.length

      // Entering Settings hides the workspace and signals WorkspaceVisibility=false without unmounting FileView.
      await renderLayout(true, fileTab.id)
      assert.equal(childVisible, false, 'workspace children receive WorkspaceVisibility=false while Settings is open')
      assert.equal(container.querySelector('[data-file="README.md"]'), surfaceNode, 'FileView stays mounted while Settings covers the workspace')
      assert.equal(mounted.length, mountsBeforeSettings)

      // Returning from Settings preserves source mode, the same editor DOM node, and its text selection.
      await renderLayout(false, fileTab.id)
      assert.equal(childVisible, true)
      assert.equal(preview(), null, 'returns in source mode instead of falling back to preview')
      assert.ok(!editorHidden())
      assert.equal(container.querySelector('[data-file="README.md"]'), surfaceNode, 'same FileView instance returns')
      assert.equal(mounted.length, mountsBeforeSettings, 'editor was never remounted across Settings roundtrip')
      assert.equal(window.getSelection()!.toString(), 'Title', 'text selection survives Settings roundtrip')

      // Switching to another tab still unmounts the file tab (no cross-tab caching expansion for files).
      await renderLayout(false, chatTab.id)
      assert.equal(container.querySelector('[data-file="README.md"]'), null, 'file tab unmounts when switching to another tab')
      await renderLayout(false, fileTab.id)
      assert.ok(mounted.length > mountsBeforeSettings, 'returning from another tab mounts FileView freshly')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalRect
    }
    return
  }

  if (name === 'idle-editor-warmup') {
    const idleQueue: IdleRequestCallback[] = []
    Object.defineProperty(window, 'requestIdleCallback', {
      configurable: true,
      value: (cb: IdleRequestCallback) => {
        idleQueue.push(cb)
        return idleQueue.length
      }
    })
    Object.defineProperty(window, 'cancelIdleCallback', {
      configurable: true,
      value: () => {}
    })

    try {
      await open('README.md')
      assert.ok(container.querySelector('[data-markdown-preview]'), 'markdown preview renders immediately')
      assert.equal(container.querySelector('[data-virtualizer]'), null, 'hidden source editor waits for idle callback instead of blocking preview commit')

      await React.act(async () => {
        for (const cb of idleQueue.splice(0)) cb({ didTimeout: false, timeRemaining: () => 16 })
      })
      assert.ok(container.querySelector('[data-virtualizer]')?.classList.contains('invisible'), 'hidden source editor warms up on idle')
    } finally {
      Reflect.deleteProperty(window, 'requestIdleCallback')
      Reflect.deleteProperty(window, 'cancelIdleCallback')
    }
    return
  }

  if (name === 'image-preview') {
    const { worktreeFileUrl } = await import('../src/shared/worktree-files')
    let pngStamp = { mtimeMs: 10, size: 3_500_000 }
    disk = { ...disk, 'icons/mark.svg': '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>\n' }
    stamps = { ...stamps, 'icons/mark.svg': 7 } as typeof stamps
    api.readFile = async (_cwd, path): Promise<FileReadResult> => {
      if (path === '美术/人物/P003.png') {
        return { kind: 'image', mimeType: 'image/png', ...pngStamp }
      }
      if (path === 'huge.png') {
        return { kind: 'too-large', size: 120 * 1024 * 1024 }
      }
      if (!(path in disk)) return { kind: 'missing' }
      return { kind: 'text', contents: disk[path], mtimeMs: stamps[path as keyof typeof stamps], size: disk[path].length }
    }

    await open('美术/人物/P003.png')
    const img = () => container.querySelector<HTMLImageElement>('[data-file-image-preview]')
    assert.ok(img(), 'large raster image opens in the image preview instead of refusing past 2 MB')
    assert.equal(img()!.getAttribute('src'), worktreeFileUrl(cwd, '美术/人物/P003.png', 1))
    assert.equal(
      [...container.querySelectorAll('button')].some((button) => button.textContent === '保存'),
      false,
      'raster images do not render a disabled text Save button'
    )

    Object.defineProperty(img()!, 'naturalWidth', { value: 2048, configurable: true })
    Object.defineProperty(img()!, 'naturalHeight', { value: 3072, configurable: true })
    await React.act(async () => {
      img()!.dispatchEvent(new window.Event('load'))
    })
    assert.equal(
      container.querySelector('[data-file-image-meta]')?.textContent,
      '2048 × 3072 · 3.3 MB',
      'header shows decoded dimensions and file size'
    )

    // Zoom in and toggle transparency grid; both persist across disk refreshes and tab switches.
    const zoomIn = container.querySelector<HTMLButtonElement>('button[aria-label="放大"]')!
    const gridToggle = container.querySelector<HTMLButtonElement>('[data-file-image-grid-toggle]')!
    await React.act(async () => {
      zoomIn.click()
      gridToggle.click()
    })
    assert.match(img()!.style.transform, /scale\(1\.25\)/)
    assert.equal(gridToggle.getAttribute('aria-pressed'), 'true')

    pngStamp = { mtimeMs: 22, size: 3_600_000 }
    await React.act(async () => {
      change!(cwd)
    })
    await settle('美术/人物/P003.png')
    assert.equal(
      img()!.getAttribute('src'),
      worktreeFileUrl(cwd, '美术/人物/P003.png', 2),
      'disk changes bust the cached pig-file URL'
    )
    assert.match(img()!.style.transform, /scale\(1\.25\)/, 'in-place refresh preserves zoom')

    // Switch to an SVG file: starts on image preview, offers source toggle, and previews unsaved SVG drafts.
    await open('icons/mark.svg')
    assert.ok(img(), 'SVG opens on image preview by default')
    assert.equal(img()!.getAttribute('src'), worktreeFileUrl(cwd, 'icons/mark.svg', 1))
    const toggle = () => container.querySelector<HTMLButtonElement>('[data-markdown-view-toggle]')!
    assert.ok(toggle(), 'SVG <= 2 MB offers preview/source toggle')
    await React.act(async () => {
      toggle().click()
    })
    assert.equal(img(), null, 'switching SVG to source hides the image preview')
    await React.act(async () => {
      useFilesStore.getState().setDraft(cwd, 'icons/mark.svg', '<svg viewBox="0 0 32 32"></svg>\n')
      toggle().click()
    })
    assert.ok(img()!.getAttribute('src')?.startsWith('data:image/svg+xml;charset=utf-8,'), 'dirty SVG previews unsaved draft')

    // Returning to the raster image tab restores its zoom and grid toggle.
    await open('美术/人物/P003.png')
    assert.match(img()!.style.transform, /scale\(1\.25\)/)
    assert.equal(container.querySelector('[data-file-image-grid-toggle]')?.getAttribute('aria-pressed'), 'true')

    // Images past the 100 MB cap report the 100 MB image limit rather than the 2 MB text limit.
    await open('huge.png')
    assert.match(container.textContent ?? '', /图片超过 100 MB/)
    return
  }

  throw new Error(`Unknown fixture: ${name}`)
}

if (process.argv[2] === '--file-view-fixture') {
  await runFixture(process.argv[3])
} else {
  for (const [name, description] of Object.entries({
    switch: 'a tab that comes back to an open file gives the surface that file\'s bytes',
    reload: 'an external change updates the surface in place and preserves scroll position',
    'scroll-retention': 'code and markdown tabs retain scroll position and view mode across tab switches and disk updates',
    'refresh-failure': 'a refresh that could not read says so and offers only a retry',
    'open-failure': 'a file the desktop will not open reports the reason on the tab',
    markdown: 'markdown toggles between a preview of the draft and the mounted source editor',
    'settings-roundtrip': 'settings roundtrip preserves markdown source mode and selection without caching files across tabs',
    'idle-editor-warmup': 'warms hidden markdown source editor on idle without blocking preview commit',
    'image-preview': 'previews raster and SVG images past 2 MB with zoom, grid, live refresh, and SVG source toggle'
  })) {
    test(`file view: ${description}`, async () => {
      const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--file-view-fixture', name])
      assert.equal(code, 0, stdout + stderr)
    })
  }
}
