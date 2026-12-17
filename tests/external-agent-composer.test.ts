import { afterEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import type {
  ExternalAgentCapabilities,
  ExternalAgentCommand,
  ExternalAgentPromptPayload
} from '../src/shared/external-agents'
import type { PastedTextDisplayMetadata } from '../src/shared/pasted-text'

const AGY_CAPS: ExternalAgentCapabilities = {
  gui: true,
  terminal: true,
  images: true,
  fileContext: true,
  slashCommands: true,
  usage: true,
  listHistory: true,
  skipPermissions: true,
  accountQuota: true
}

const COMMANDS: ExternalAgentCommand[] = [
  { name: 'compact', description: 'Compact context', category: 'command' },
  { name: 'grill-me', description: 'Stress-test a plan', category: 'skill', origin: 'provider' },
  { name: 'shared-doc', description: 'Shared skill', category: 'skill', origin: 'shared' }
]

let cleanup: (() => Promise<void>) | undefined
afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
})

describe('ExternalAgentComposer native Tiptap parity', () => {
  test('focuses on blank surface click and Cmd+L, supports inline skills, workspace/OS drops, and long-paste folding', async () => {
    GlobalRegistrator.register({ url: 'http://localhost' })
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    if (!window.ResizeObserver) {
      window.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver
    }

    const fakePaths = new Map<File, string>()
    Object.assign(window, {
      api: {
        suggestFiles: async () => [{ path: 'src/index.ts', isDirectory: false }],
        getCommands: async () => [],
        listSkills: async () => ({ skills: [] }),
        onPluginsChanged: () => () => {},
        getPathForFile: (file: File) => fakePaths.get(file) ?? '',
        localFileMentionInfo: async (path: string) => ({
          kind: 'file' as const,
          absolutePath: path,
          modifiedAt: 1,
          lineCount: 12
        }),
        browser: {
          onState: () => () => {},
          getState: async () => ({ browserId: '', url: '' })
        }
      }
    })

    const { act, createElement } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { ExternalAgentComposer } = await import('../src/renderer/src/components/external-agents/ExternalAgentComposer')
    const { fileDragProps } = await import('../src/renderer/src/components/composer/file-drag')
    const { IS_MAC } = await import('../src/renderer/src/lib/shortcuts')
    const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
    const { useComposerDraftsStore } = await import('../src/renderer/src/stores/composer-drafts')
    const { useKanbanStore } = await import('../src/renderer/src/stores/kanban')

    useKanbanStore.setState({ loaded: true, items: [] })

    const sent: Array<{ payload: ExternalAgentPromptPayload; userDisplay?: PastedTextDisplayMetadata }> = []
    const tabId = 'ext:agy:composer-test'
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    const renderComposer = async (active = true) => {
      await act(async () => {
        root.render(
          createElement(
            TooltipProvider,
            null,
            createElement(ExternalAgentComposer, {
              tabId,
              provider: 'agy',
              providerName: 'Antigravity',
              cwd: '/repo',
              capabilities: AGY_CAPS,
              configOptions: [],
              commands: COMMANDS,
              usage: null,
              isRunning: false,
              disabled: false,
              active,
              onSend: async (payload, userDisplay) => {
                sent.push({ payload, userDisplay })
              },
              onCancel: async () => {},
              onSetConfigOption: async () => {}
            })
          )
        )
      })
    }

    cleanup = async () => {
      await act(async () => { root.unmount() })
      container.remove()
      useComposerDraftsStore.getState().discard(tabId)
      await GlobalRegistrator.unregister()
    }

    await renderComposer(true)

    const control = container.querySelector<HTMLElement>('[data-slot="input-group-control"]')
    expect(control).not.toBeNull()
    expect(container.querySelector('textarea')).toBeNull()

    // 1. Clicking blank surface areas below line 1 or in the toolbar focuses the editor; clicking a button does not steal focus.
    const surfaceBody = control!.closest('.overflow-y-auto') as HTMLElement
    const toolbar = container.querySelector<HTMLElement>('[data-slot="input-group-addon"]')
    expect(surfaceBody).not.toBeNull()
    expect(toolbar).not.toBeNull()

    const outsideButton = document.createElement('button')
    document.body.append(outsideButton)
    outsideButton.focus()
    expect(document.activeElement === outsideButton).toBe(true)

    await act(async () => { surfaceBody.click() })
    expect(document.activeElement === control).toBe(true)

    outsideButton.focus()
    await act(async () => { toolbar!.click() })
    expect(document.activeElement === control).toBe(true)

    // 2. Global `composer.focus` shortcut (Cmd/Ctrl+L) respects the `active` prop.
    outsideButton.focus()
    const focusKey = () =>
      new KeyboardEvent('keydown', {
        key: 'l',
        code: 'KeyL',
        metaKey: IS_MAC,
        ctrlKey: !IS_MAC,
        bubbles: true,
        cancelable: true
      })

    await renderComposer(false)
    outsideButton.focus()
    await act(async () => { window.dispatchEvent(focusKey()) })
    expect(document.activeElement === outsideButton).toBe(true)

    await renderComposer(true)
    outsideButton.focus()
    await act(async () => { window.dispatchEvent(focusKey()) })
    expect(document.activeElement === control).toBe(true)
    outsideButton.remove()

    // 3. Dropping a Pig workspace file and an OS file both insert inline `fileMention` chips (not a top badge list).
    const wsData = new Map<string, string>()
    const wsTransfer = {
      types: [] as string[],
      files: [] as File[],
      items: [],
      effectAllowed: 'all',
      dropEffect: 'none',
      setData(type: string, value: string) {
        wsData.set(type, value)
        this.types.push(type)
      },
      getData: (type: string) => wsData.get(type) ?? ''
    }
    const wsDrag = fileDragProps({ cwd: '/repo', path: 'src/index.ts', isDirectory: false })
    wsDrag.onDragStart({ dataTransfer: wsTransfer } as never)
    const wsDrop = new Event('drop', { bubbles: true, cancelable: true })
    Object.assign(wsDrop, { dataTransfer: wsTransfer, clientX: 0, clientY: 0 })
    await act(async () => { control!.dispatchEvent(wsDrop) })
    wsDrag.onDragEnd()
    expect(wsDrop.defaultPrevented).toBe(true)

    const osFile = new File(['hello'], 'notes.md', { type: 'text/markdown' })
    fakePaths.set(osFile, '/outside/notes.md')
    const osDrop = new Event('drop', { bubbles: true, cancelable: true })
    Object.assign(osDrop, {
      dataTransfer: { types: ['Files'], files: [osFile], items: [], getData: () => '' },
      clientX: 0,
      clientY: 0
    })
    await act(async () => {
      control!.dispatchEvent(osDrop)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(osDrop.defaultPrevented).toBe(true)

    // 4. Pasting long text folds into an inline `pastedText` chip instead of dumping 2500 chars inline.
    const longPaste = Array.from({ length: 25 }, (_, i) => `line-${i + 1}`).join('\n')
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true })
    Object.assign(pasteEvent, {
      clipboardData: {
        files: [],
        items: [],
        getData: (type: string) => (type === 'text/plain' ? longPaste : '')
      }
    })
    await act(async () => { control!.dispatchEvent(pasteEvent) })
    expect(pasteEvent.defaultPrevented).toBe(true)

    expect(container.querySelector('button[aria-label="src/index.ts"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="/outside/notes.md"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label^="pasted_text_"]')).not.toBeNull()

    // 5. Clicking Send emits clean payload text (with inline @mentions + full pasted text) and matching `userDisplay` segments.
    const toolbarSend = [...toolbar!.querySelectorAll<HTMLButtonElement>('button')].at(-1)!
    expect(toolbarSend.disabled).toBe(false)
    await act(async () => { toolbarSend.click() })

    expect(sent).toHaveLength(1)
    expect(sent[0].payload.files).toBeUndefined()
    expect(sent[0].payload.text).toContain('@src/index.ts')
    expect(sent[0].payload.text).toContain('@/outside/notes.md')
    expect(sent[0].payload.text).toContain('line-25')
    expect(sent[0].userDisplay?.body).toBe(sent[0].payload.text)
    expect(sent[0].userDisplay?.segments?.map((seg) => seg.type)).toEqual([
      'file',
      'text',
      'file',
      'text',
      'attachment'
    ])
    expect(container.querySelector('button[aria-label="src/index.ts"]')).toBeNull()
    expect(container.querySelector('button[aria-label^="pasted_text_"]')).toBeNull()
  })
})
