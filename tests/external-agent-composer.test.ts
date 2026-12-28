import { afterEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import type { FollowUpAction, PromptStreamingBehavior } from '../src/shared/api'
import type {
  ExternalAgentCapabilities,
  ExternalAgentCommand,
  ExternalAgentPromptPayload,
  ExternalAgentQueuedItem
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
    // Avoid happy-dom's incomplete native Animation.cancel() rejection on Framer Motion unmount.
    Reflect.deleteProperty(Element.prototype, 'animate')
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
        selectOpenProjectWorkspace: async () => {},
        saveStandaloneTabs: async () => {},
        browser: {
          onState: () => () => {},
          getState: async (browserId: string) => ({
            browserId,
            url: browserId === 'browser:b1' ? 'https://pig.dev/docs' : '',
            title: browserId === 'browser:b1' ? 'Pig Docs' : ''
          }),
          close: async () => {}
        },
        terminal: {
          close: async () => {}
        },
        externalAgents: {
          closeSession: async () => {}
        }
      }
    })

    const { act, createElement } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { ExternalAgentComposer } = await import('../src/renderer/src/components/external-agents/ExternalAgentComposer')
    const { ExternalAgentPermissionCard, formatExternalPermissionDetails } = await import(
      '../src/renderer/src/components/external-agents/ExternalAgentPrompts'
    )
    const { fileDragProps } = await import('../src/renderer/src/components/composer/file-drag')
    const { IS_MAC } = await import('../src/renderer/src/lib/shortcuts')
    const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
    const { useComposerDraftsStore } = await import('../src/renderer/src/stores/composer-drafts')
    const { useKanbanStore } = await import('../src/renderer/src/stores/kanban')

    useKanbanStore.setState({ loaded: true, items: [] })

    const sent: Array<{
      payload: ExternalAgentPromptPayload
      behavior?: PromptStreamingBehavior
      userDisplay?: PastedTextDisplayMetadata
    }> = []
    const queueActions: Array<{ queueId: string; action: FollowUpAction }> = []
    const tabId = 'ext:agy:composer-test'
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    const renderComposer = async (
      active = true,
      opts?: { isRunning?: boolean; followUpQueue?: ExternalAgentQueuedItem[]; approvalPrompt?: ReturnType<typeof createElement> }
    ) => {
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
              followUpQueue: opts?.followUpQueue ?? [],
              approvalPrompt: opts?.approvalPrompt,
              isRunning: opts?.isRunning ?? false,
              disabled: false,
              active,
              onSend: async (payload, options) => {
                sent.push({ payload, behavior: options?.behavior, userDisplay: options?.userDisplay })
              },
              onQueueAction: async (queueId, action) => {
                queueActions.push({ queueId, action })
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

    // 6. While running, typing switches Stop -> Queue, Enter queues followUp, and Tab submits steer.
    await renderComposer(true, {
      isRunning: true,
      followUpQueue: [{ id: 'q-1', text: 'Next step' }]
    })
    expect(container.querySelector('[data-slot="follow-up-queue"]')?.textContent).toContain('Next step')
    const pasteWhileRunning = (text: string) => {
      const ev = new Event('paste', { bubbles: true, cancelable: true })
      Object.assign(ev, {
        clipboardData: { files: [], items: [], getData: (type: string) => (type === 'text/plain' ? text : '') }
      })
      return ev
    }
    await act(async () => { control!.dispatchEvent(pasteWhileRunning('queued follow-up')) })
    await act(async () => {
      control!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(sent).toHaveLength(2)
    expect(sent[1].payload.text).toBe('queued follow-up')
    expect(sent[1].behavior).toBe('followUp')

    await act(async () => { control!.dispatchEvent(pasteWhileRunning('urgent steer')) })
    await act(async () => {
      control!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    })
    expect(sent).toHaveLength(3)
    expect(sent[2].payload.text).toBe('urgent steer')
    expect(sent[2].behavior).toBe('steer')

    // 7. Permission details filter noisy tool-call metadata, and approval replaces the composer via `hidden` while preserving draft text.
    expect(
      formatExternalPermissionDetails({
        requestId: 'p0',
        tabId,
        title: 'Run echo "hi" && pwd',
        description: JSON.stringify({
          CommandLine: 'echo "hi" && pwd',
          WaitMsBeforeAsync: 5000,
          toolSummary: 'Run meaningless command'
        }),
        options: []
      })
    ).toBeUndefined()
    expect(
      formatExternalPermissionDetails({
        requestId: 'p0b',
        tabId,
        title: 'Run command',
        description: JSON.stringify({
          CommandLine: 'rm -rf dist',
          Cwd: '/repo',
          WaitMsBeforeAsync: 5000
        }),
        options: []
      })
    ).toBe('CommandLine: rm -rf dist\nCwd: /repo')

    await act(async () => { control!.dispatchEvent(pasteWhileRunning('keep my draft')) })
    const approvalReplies: Array<string | null> = []
    const origPerfNow = performance.now.bind(performance)
    let fakeNow = 10_000
    performance.now = () => fakeNow
    try {
      await renderComposer(true, {
        isRunning: true,
        approvalPrompt: createElement(ExternalAgentPermissionCard, {
          request: {
            requestId: 'perm-1',
            tabId,
            title: 'Run echo "hi" && pwd',
            kind: 'execute',
            description: JSON.stringify({ CommandLine: 'echo "hi" && pwd', WaitMsBeforeAsync: 5000 }),
            options: [
              { optionId: 'opt-allow', name: 'Allow', kind: 'allow_once' },
              { optionId: 'opt-deny', name: 'Deny', kind: 'reject_once' }
            ]
          },
          cwd: '/repo',
          queuedCount: 2,
          onReply: async (optionId) => { approvalReplies.push(optionId) }
        })
      })
      const composerBox = container.querySelector<HTMLElement>('[data-startup-composer]')!
      const approvalCard = container.querySelector<HTMLFormElement>('[data-approval-prompt]')!
      expect(composerBox.hidden).toBe(true)
      expect(approvalCard).not.toBeNull()
      expect(approvalCard.textContent).toContain('+1')
      const choiceLabels = [...approvalCard.querySelectorAll('label')].map((el) => el.textContent)
      expect(choiceLabels).toEqual(['1Allow', '2Deny'])
      expect(approvalCard.querySelector('[aria-label="Approval details"]')).toBeNull()

      // Escape maps to reject_once after the arm delay.
      fakeNow += 1000
      await act(async () => {
        approvalCard.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(approvalReplies).toEqual(['opt-deny'])
    } finally {
      performance.now = origPerfNow
    }

    // Clearing the approval restores the composer surface with the in-progress draft intact.
    await renderComposer(true, { isRunning: true })
    expect(container.querySelector<HTMLElement>('[data-startup-composer]')!.hidden).toBe(false)
    expect(container.querySelector('[data-approval-prompt]')).toBeNull()
    expect(control!.textContent).toContain('keep my draft')

    // Dragging browser/terminal tabs onto ExternalAgentComposer inserts tab references and respects provider switches.
    const { dropTabReference, hoverTabReference } = await import('../src/renderer/src/components/composer/tab-reference')
    const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
    const { useExternalAgentsStore } = await import('../src/renderer/src/stores/external-agents')
    const { useTabMentionMetaStore } = await import('../src/renderer/src/stores/tab-mention-meta')
    const composerTarget = container.querySelector<HTMLElement>('[data-tab-reference-target]')!
    expect(composerTarget).not.toBeNull()
    const browserTab = { id: 'browser:b1', kind: 'browser' as const, title: 'Browser', cwd: '/repo', loadState: 'ready' as const }
    const otherCwdBrowser = { id: 'browser:b2', kind: 'browser' as const, title: 'Other', cwd: '/other', loadState: 'ready' as const }
    const termTab = { id: 'terminal:t1', kind: 'terminal' as const, title: 'Terminal', cwd: '/repo', loadState: 'ready' as const }
    const extTab = {
      id: tabId,
      kind: 'external-agent' as const,
      title: 'Antigravity',
      cwd: '/repo',
      loadState: 'ready' as const,
      externalAgent: { provider: 'agy' as const, externalSessionId: 's-1', mode: 'gui' as const }
    }
    const openTabs = [extTab, browserTab, otherCwdBrowser, termTab]
    const prevCleanup = cleanup
    cleanup = async () => {
      await act(async () => { root.unmount() })
      container.remove()
      useComposerDraftsStore.getState().discard(tabId)
      useSessionsStore.setState({ openTabs: [], activeTabId: null })
      useExternalAgentsStore.setState({ providers: [] })
      useTabMentionMetaStore.setState({ browsers: {}, highlightedTabId: null })
      await GlobalRegistrator.unregister()
    }
    void prevCleanup
    await act(async () => {
      useSessionsStore.setState({ openTabs })
      useTabMentionMetaStore.setState({
        browsers: { 'browser:b1': { title: 'Pig Docs', url: 'https://pig.dev/docs' } }
      })
      useExternalAgentsStore.setState({
        providers: [
          {
            id: 'agy',
            name: 'Antigravity',
            description: 'Antigravity CLI',
            installed: true,
            binaryPath: '/usr/local/bin/agy',
            version: '1.6.4',
            customPath: null,
            defaultMode: 'gui',
            skipPermissions: false,
            builtinBrowser: true,
            builtinTerminal: false,
            capabilities: AGY_CAPS
          }
        ]
      })
    })

    let accepted = false
    await act(async () => {
      accepted = hoverTabReference(composerTarget, browserTab, openTabs)
    })
    expect(accepted).toBe(true)
    expect(container.querySelector('[data-composer-drop-hint="tab"]')).not.toBeNull()

    await act(async () => {
      expect(hoverTabReference(composerTarget, termTab, openTabs)).toBe(false)
      expect(hoverTabReference(composerTarget, otherCwdBrowser, openTabs)).toBe(false)
    })

    let dropped = false
    await act(async () => {
      dropped = dropTabReference(composerTarget, browserTab, 10, 10, openTabs)
    })
    expect(dropped).toBe(true)
    const chip = control!.querySelector<HTMLButtonElement>('[data-tab-mention-chip="browser:b1"]')
    expect(chip).not.toBeNull()
    expect(chip!.textContent).toBe('Pig Docs')
    expect(chip!.title).toContain('pig.dev/docs')

    // Hovering a composer tab chip highlights that tab for visual location; clicking activates it.
    await act(async () => {
      chip!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    })
    expect(useTabMentionMetaStore.getState().highlightedTabId).toBe('browser:b1')
    await act(async () => {
      chip!.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }))
    })
    expect(useTabMentionMetaStore.getState().highlightedTabId).toBeNull()
    await act(async () => {
      chip!.click()
    })
    expect(useSessionsStore.getState().activeTabId).toBe('browser:b1')
  })
})
