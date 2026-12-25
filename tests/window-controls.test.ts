/** Custom non-macOS window controls: main-frame-gated IPC and renderer maximize/restore state sync. */
import { mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { runSelf } from './helpers/subprocess.ts'

async function ipcFixture(): Promise<void> {
  const handlers = new Map<string, (...args: any[]) => any>()
  const actions: string[] = []
  let maximized = false
  const mainFrame = {}
  const webContents = { mainFrame, isDestroyed: () => false }
  const win = {
    webContents,
    isDestroyed: () => false,
    isMaximized: () => maximized,
    minimize: () => { actions.push('minimize') },
    maximize: () => { maximized = true; actions.push('maximize') },
    unmaximize: () => { maximized = false; actions.push('unmaximize') },
    close: () => { actions.push('close') }
  }
  mock.module('electron', () => ({
    ipcMain: { handle: (channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler) },
    BrowserWindow: { fromWebContents: (sender: unknown) => sender === webContents ? win : null }
  }))

  const { registerWindowIpc } = await import('../src/main/ipc/window')
  registerWindowIpc()

  const uiEvent = { sender: webContents, senderFrame: mainFrame }
  const guestEvent = { sender: webContents, senderFrame: {} }

  assert.deepEqual(handlers.get('window:get-state')!(uiEvent), { maximized: false })
  assert.deepEqual(handlers.get('window:toggle-maximize')!(uiEvent), { maximized: true })
  assert.deepEqual(handlers.get('window:toggle-maximize')!(uiEvent), { maximized: false })
  handlers.get('window:minimize')!(uiEvent)
  handlers.get('window:close')!(uiEvent)
  assert.deepEqual(actions, ['maximize', 'unmaximize', 'minimize', 'close'])

  for (const channel of ['window:get-state', 'window:minimize', 'window:toggle-maximize', 'window:close']) {
    assert.throws(() => handlers.get(channel)!(guestEvent), /owning UI main frame/, `${channel} rejects non-main-frame senders`)
  }
}

async function uiFixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

  let maximized = false
  let listener: ((state: { maximized: boolean }) => void) | null = null
  const calls: string[] = []
  Object.assign(window, {
    api: {
      supportsGlass: false,
      windowControls: {
        getState: async () => ({ maximized }),
        minimize: async () => { calls.push('minimize') },
        toggleMaximize: async () => {
          maximized = !maximized
          calls.push(maximized ? 'maximize' : 'restore')
          return { maximized }
        },
        close: async () => { calls.push('close') },
        onStateChanged: (cb: (state: { maximized: boolean }) => void) => {
          listener = cb
          return () => { if (listener === cb) listener = null }
        }
      }
    }
  })

  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
  useSettingsStore.setState({ locale: 'zh-CN', localeSetting: 'zh-CN' })
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
  const { WindowControls } = await import('../src/renderer/src/components/WindowControls')

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const flush = () => act(async () => { await Bun.sleep(0) })
  try {
    // Hidden on macOS.
    await act(async () => { root.render(h(TooltipProvider, null, h(WindowControls, { visible: false }))) })
    assert.equal(host.querySelector('[data-window-controls]'), null)

    // Visible on Windows/Linux with divider and live maximize/restore sync.
    await act(async () => { root.render(h(TooltipProvider, null, h(WindowControls, { visible: true, showDivider: true }))) })
    await flush()
    assert.ok(host.querySelector('[data-window-controls-divider]'), 'renders group divider when trailing actions exist')

    const minBtn = host.querySelector<HTMLButtonElement>('[data-window-control="minimize"]')!
    const maxBtn = host.querySelector<HTMLButtonElement>('[data-window-control="maximize"]')!
    const closeBtn = host.querySelector<HTMLButtonElement>('[data-window-control="close"]')!
    assert.equal(maxBtn.getAttribute('aria-label'), '最大化')

    await act(async () => { minBtn.click() })
    await act(async () => { maxBtn.click() })
    await flush()
    assert.equal(maxBtn.getAttribute('aria-label'), '还原窗口')
    assert.equal(maxBtn.hasAttribute('data-window-maximized'), true)

    // External OS maximize/unmaximize (double-click titlebar, Win+Down) stays in sync.
    await act(async () => { listener?.({ maximized: false }) })
    assert.equal(maxBtn.getAttribute('aria-label'), '最大化')
    assert.equal(maxBtn.hasAttribute('data-window-maximized'), false)

    await act(async () => { closeBtn.click() })
    assert.deepEqual(calls, ['minimize', 'maximize', 'close'])

    // Settings mode omits the trailing divider when no app controls sit to the left.
    await act(async () => { root.render(h(TooltipProvider, null, h(WindowControls, { visible: true, showDivider: false }))) })
    assert.equal(host.querySelector('[data-window-controls-divider]'), null)
  } finally {
    await act(async () => { root.unmount() })
    assert.equal(listener, null, 'unsubscribes window state listener on unmount')
    host.remove()
    await GlobalRegistrator.unregister()
  }
}

if (process.argv.includes('--ipc-fixture')) {
  await ipcFixture()
} else if (process.argv.includes('--ui-fixture')) {
  await uiFixture()
} else {
  test('window control IPC controls the owning window and rejects non-main-frame callers', async () => {
    const result = await runSelf(import.meta.path, ['--ipc-fixture'], { timeoutMs: 12_000 })
    assert.equal(result.exitCode, 0, result.stderr || result.stdout)
  })

  test('WindowControls renders Pig-styled buttons on non-macOS and tracks maximize state', async () => {
    const result = await runSelf(import.meta.path, ['--ui-fixture'], { timeoutMs: 12_000 })
    assert.equal(result.exitCode, 0, result.stderr || result.stdout)
  })
}
