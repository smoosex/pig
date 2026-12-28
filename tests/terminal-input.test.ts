import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { runSelf } from './helpers/subprocess.ts'

if (process.argv.includes('--terminal-input-fixture')) {
  const { mock } = await import('bun:test')
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register()
  const { TERMINAL_MAX_WRITE, TERMINAL_COLS, TERMINAL_ROWS } = await import('../src/shared/terminal')
  let input!: (data: string) => void
  let binaryInput!: (data: string) => void
  let resizeObserver!: () => void
  let resizeListener!: (size: { cols: number; rows: number }) => void
  let measured = { cols: 4000, rows: 2000 }
  let terminal!: FakeTerminal
  let keyHandler!: (event: KeyboardEvent) => boolean
  const clears: string[] = []
  const closedTabs: string[] = []
  const creates: number[][] = []
  let rejectCreate = false
  let receiveEvent!: (event: import('../src/shared/terminal').TerminalEvent) => void
  const acks: number[] = []
  let agentState!: (state: import('../src/shared/terminal-agent').TerminalAgentState) => void
  const resumed: string[] = []
  mock.module('../src/renderer/src/stores/widgets', () => ({
    sendWidgetReply: async (_surface: string, sessionId: string, text: string) => {
      assert.match(text, /屏幕|screen/)
      resumed.push(sessionId)
      return true
    }
  }))
  let streaming = true
  let abortFailure = false
  const aborted: string[] = []
  const released: string[][] = []
  const resizes: number[][] = []
  const binaryWrites: string[] = []
  Object.assign(globalThis, { ResizeObserver: class {
    constructor(callback: () => void) { resizeObserver = callback }
    observe() {}
    disconnect() {}
  } })
  globalThis.requestAnimationFrame = (callback) => { callback(0); return 1 }
  const output: string[] = []
  const writes: string[] = []
  let rejectWrite = false
  class FakeTerminal {
    constructor() { terminal = this }
    unicode = { activeVersion: '' }
    element?: HTMLElement
    cols = 80
    rows = 24
    options = {}
    focuses = 0
    cleared = 0
    clear() { this.cleared++ }
    loadAddon() {}
    attachCustomKeyEventHandler(handler: typeof keyHandler) { keyHandler = handler }
    onData(listener: (data: string) => void) { input = listener }
    onBinary(listener: (data: string) => void) { binaryInput = listener }
    onTitleChange() {}
    parser = { registerOscHandler() {} }
    resizeCallback?: typeof resizeListener
    onResize(listener: typeof resizeListener) { resizeListener = listener; this.resizeCallback = listener }
    resize(cols: number, rows: number) {
      this.cols = cols
      this.rows = rows
      this.resizeCallback?.({ cols, rows })
    }
    open(element: HTMLElement) {
      this.element = element
      Object.defineProperties(element, { clientWidth: { value: 100 }, clientHeight: { value: 100 } })
    }
    write(data: string, callback?: () => void) { output.push(data); callback?.() }
    focus() { this.focuses++ }
  }
  let webglCreated = 0
  let webglDisposed = 0
  mock.module('@xterm/xterm', () => ({ Terminal: FakeTerminal }))
  mock.module('@xterm/addon-fit', () => ({ FitAddon: class { proposeDimensions() { return measured } } }))
  mock.module('@xterm/addon-unicode11', () => ({ Unicode11Addon: class {} }))
  mock.module('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
  mock.module('@xterm/addon-webgl', () => ({ WebglAddon: class {
    constructor() { webglCreated++ }
    onContextLoss() {}
    dispose() { webglDisposed++ }
  } }))
  mock.module('../src/renderer/src/stores/sessions', () => ({ useSessionsStore: Object.assign(
    (selector: (state: { runtime: Record<string, { isStreaming: boolean }> }) => unknown) => selector({ runtime: { owner: { isStreaming: streaming } } }),
    { subscribe() {}, getState: () => ({ closeTab: (id: string) => { closedTabs.push(id) } }) }
  ) }))
  mock.module('../src/renderer/src/ipc/api', () => ({ api: {
    abort: async (id: string) => { aborted.push(id); if (abortFailure) throw new Error('abort failed') },
    terminal: {
    onEvent(listener: typeof receiveEvent) { receiveEvent = listener },
    ack: async (_id: string, length: number) => { acks.push(length) },
    clear: async (id: string) => { clears.push(id) },
    onAgentState(listener: typeof agentState) { agentState = listener; return () => {} },
    setAgentControl: async (terminalId: string, agentSessionId: string, agentControlMode: 'user' | 'agent') => {
      agentState({ terminalId, agentSessionId, agentControlMode, agentActive: true })
    },
    releaseAgent: async (id: string, expected: string) => { released.push([id, expected]) },
    getAgentState: async (terminalId: string) => ({ terminalId, agentSessionId: null, agentActive: false }),
    create: async (_id: string, _cwd: string | null, cols: number, rows: number) => {
      creates.push([cols, rows])
      if (rejectCreate) throw new Error('shell create failed')
      return {}
    },
    resize: async (_id: string, cols: number, rows: number) => { resizes.push([cols, rows]) },
    write: async (_id: string, data: string, binary?: boolean) => {
      if (binary) binaryWrites.push(data)
      assert.ok(data.length <= TERMINAL_MAX_WRITE)
      writes.push(data)
      if (rejectWrite) throw new Error('input rejected')
    }
  } } }))
  let fontLoads = 0
  let fontDelay: Promise<unknown[]> | null = null
  Object.defineProperty(document, 'fonts', { value: { load: async () => {
    if (++fontLoads === 1) throw new Error('font missing')
    return fontDelay ?? []
  } } })
  const { attachTerminal, ensureTerminal, setParkedWebglGraceMsForTest } = await import('../src/renderer/src/terminal/runtime')
  setParkedWebglGraceMsForTest(15)
  const host = document.createElement('div')
  document.body.append(host)
  const detach = attachTerminal('terminal:input', null, host)
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.ok(terminal.element, 'a failed font load still opens the pane')
  assert.ok(output.some((line) => line.includes('font missing')), 'the font failure is visible')
  const maximum = [TERMINAL_COLS.max, TERMINAL_ROWS.max]
  assert.deepEqual(creates, [maximum], 'startup measurements are clamped before create')
  assert.deepEqual([terminal.cols, terminal.rows], maximum)
  measured = { cols: 80, rows: 24 }
  resizeObserver()
  assert.deepEqual(resizes.at(-1), [80, 24])
  measured = { cols: 8000, rows: 3000 }
  resizeObserver()
  assert.deepEqual(resizes.at(-1), maximum, 'subsequent resize remains within the IPC limits')
  assert.deepEqual([terminal.cols, terminal.rows], maximum, 'xterm and the PTY share the same size')
  measured = { cols: 1, rows: 0 }
  resizeObserver()
  assert.deepEqual(resizes.at(-1), [TERMINAL_COLS.min, TERMINAL_ROWS.min])

  const paste = 'x'.repeat(TERMINAL_MAX_WRITE - 1) + '🐷' + 'y'.repeat(TERMINAL_MAX_WRITE * 2)
  input(paste)
  input('next key')
  assert.equal(writes.slice(0, -1).join(''), paste)
  assert.equal(writes.at(-1), 'next key')
  assert.ok(writes.length > 3)
  for (const chunk of writes) {
    assert.ok(!/[\ud800-\udbff]$/.test(chunk), 'no dangling high surrogate')
    assert.ok(!/^[\udc00-\udfff]/.test(chunk), 'no dangling low surrogate')
  }
  rejectWrite = true
  input('rejected key')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.ok(output.some((line) => line.includes('input rejected')), 'the operation failure is visible')
  rejectWrite = false
  input('still usable')
  assert.equal(writes.at(-1), 'still usable', 'an input rejection must not mark the shell ended')
  // Traditional X10 mouse encoding uses binary bytes above 127 for coordinates.
  const mouse = '\x1b[M' + String.fromCharCode(32, 200, 255)
  binaryInput(mouse)
  assert.deepEqual(binaryWrites, [mouse], 'onBinary is forwarded with its encoding flag')
  input('after mouse')
  assert.equal(writes.at(-1), 'after mouse')
  const clearKey = new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, cancelable: true })
  keyHandler(clearKey)
  assert.deepEqual(clears, ['terminal:input'], 'Cmd+K requests a shared parser clear')
  assert.ok(clearKey.defaultPrevented, 'a consumed terminal shortcut keeps its browser default too')
  assert.equal(terminal.cleared, 0, 'local screen waits for the ordered worker marker')
  receiveEvent({ terminalId: 'terminal:input', kind: 'clear' })
  assert.equal(terminal.cleared, 1)
  keyHandler(new KeyboardEvent('keydown', { key: 'K', code: 'KeyK', metaKey: true, shiftKey: true }))
  assert.equal(clears.length, 1, 'Shift variants stay with app shortcuts')
  detach()
  const loadsBefore = fontLoads
  let finishFonts!: () => void
  fontDelay = new Promise((resolve) => { finishFonts = () => resolve([]) })
  const { createElement, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { default: TerminalPanel } = await import('../src/renderer/src/components/terminal/TerminalPanel')
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(host)
  let paneFocuses = 0
  const renderPanel = (active: boolean) => root.render(createElement(TooltipProvider, null, createElement(TerminalPanel, {
    terminalId: 'terminal:retry', cwd: null, active, onFocus: () => { paneFocuses++ }
  })))
  await act(async () => { renderPanel(true) })
  const delayedTerminal = terminal
  assert.ok(fontLoads > loadsBefore, 'a rejected font load is not cached for later terminals')
  assert.equal(delayedTerminal.element, undefined, 'font loading is still pending')
  await act(async () => { renderPanel(false) })
  await act(async () => { finishFonts() })
  assert.ok(delayedTerminal.element, 'the inactive terminal still initializes')
  assert.equal(delayedTerminal.focuses, 0, 'finishing fonts must not focus the pane the user left')
  await act(async () => { renderPanel(true) })
  assert.equal(delayedTerminal.focuses, 1, 'explicitly returning to the pane still focuses it')
  const clickButton = async (pattern: RegExp) => {
    const button = [...document.querySelectorAll('button')].find((node) => pattern.test(node.getAttribute('aria-label') || node.textContent || ''))
    assert.ok(button, `missing button: ${pattern}`)
    await act(async () => { button.click() })
  }
  const control = async (agentSessionId: string | null, agentActive = true) => {
    await act(async () => { agentState({ terminalId: 'terminal:retry', agentSessionId, agentActive }) })
  }
  // Agent controls never steal the pane's focus or forward dialog focus into its activation callback.
  await control('owner')
  assert.ok(document.querySelector('[data-terminal-agent-aura]'))
  assert.ok(document.querySelector('[data-terminal-control-bar]'))
  await clickButton(/^接管$|^Take over$/i)
  assert.ok(document.querySelector('[data-terminal-agent-aura="user"]'))
  assert.deepEqual(aborted, [])
  await clickButton(/^交回 Agent$|^Return to agent$/i)
  assert.deepEqual(resumed, ['owner'])
  await clickButton(/^停止$|^Stop$/i)
  assert.deepEqual(aborted.splice(0), ['owner'])
  assert.deepEqual(released.splice(0), [['terminal:retry', 'owner']])
  await control('owner', false)
  await clickButton(/释放 Agent 控制|Release agent control/i)
  abortFailure = true
  await clickButton(/停止 Agent 并释放|Stop agent and release/i)
  assert.deepEqual(aborted, ['owner'])
  assert.equal(released.length, 0, 'failed stop must preserve control')
  abortFailure = false
  await clickButton(/直接释放|Release directly/i)
  assert.deepEqual(released, [['terminal:retry', 'owner']], 'release includes the confirmed owner')
  assert.equal(aborted.length, 1, 'direct release never stops the agent')
  await clickButton(/释放 Agent 控制|Release agent control/i)
  await control('replacement')
  await clickButton(/停止 Agent 并释放|Stop agent and release/i)
  assert.equal(released.length, 1, 'stale confirmation must not release a new owner')
  assert.equal(aborted.length, 1, 'stale confirmation must not stop a different agent')
  await control('replacement', false)
  assert.equal(document.querySelector('[data-terminal-agent-aura]'), null)
  assert.equal(document.querySelector('[data-terminal-control-bar]'), null)
  streaming = false
  await act(async () => { renderPanel(true) })
  await clickButton(/^取消$|^Cancel$/i)
  assert.equal(released.length, 1, 'idle cancellation preserves control')
  await clickButton(/释放 Agent 控制|Release agent control/i)
  await clickButton(/^释放控制$|^Release control$/i)
  assert.deepEqual(released.at(-1), ['terminal:retry', 'replacement'])
  assert.equal(aborted.length, 1, 'idle release never calls abort')
  await act(async () => { root.unmount() })
  assert.equal(paneFocuses, 0, 'Bot/dialog focus must not activate a pane')
  await new Promise((resolve) => setTimeout(resolve, 30))

  const beforeBackground = creates.length
  const webglBeforeBackground = webglCreated
  const disposedBeforeBackground = webglDisposed
  await ensureTerminal('terminal:background', '/worktree')
  const background = terminal
  assert.equal(webglCreated, webglBeforeBackground, 'parked background terminal must not allocate a WebGL context')
  assert.equal(background.focuses, 0, 'background startup never focuses xterm')
  assert.deepEqual(creates.at(-1), [120, 30], 'parked shells start at a predictable grid size')
  receiveEvent({ terminalId: 'terminal:background', kind: 'output', data: 'background output' })
  assert.equal(acks.at(-1), 'background output'.length, 'unseen terminals still parse and ACK output')
  const detachBackground = attachTerminal('terminal:background', '/worktree', host)
  assert.equal(webglCreated, webglBeforeBackground + 1, 'attaching a parked terminal lazily enables WebGL')
  await ensureTerminal('terminal:background', '/worktree')
  assert.equal(terminal, background, 'later attachment reuses the same xterm')
  assert.equal(creates.length, beforeBackground + 1, 'later attachment never starts a second shell')
  assert.equal(background.focuses, 0, 'attachment alone does not request focus')
  detachBackground()
  assert.equal(background.element?.parentElement?.style.contain, 'strict', 'parking container isolates layout and style from the app')
  assert.equal(webglDisposed, disposedBeforeBackground, 'parking a terminal does not synchronously dispose WebGL during switch commit')
  const reattachBackground = attachTerminal('terminal:background', '/worktree', host)
  assert.equal(webglCreated, webglBeforeBackground + 1, 'quick re-attach reuses the warm WebGL context')
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(webglDisposed, disposedBeforeBackground, 're-attaching cancels the pending WebGL disposal')
  reattachBackground()
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(webglDisposed, disposedBeforeBackground + 1, 'parked terminal disposes its WebGL context after paint and grace window')
  receiveEvent({ terminalId: 'terminal:background', kind: 'output', data: 'exit\r\n' })
  assert.equal(closedTabs.length, 0, 'printing exit does not close a running shell')
  receiveEvent({ terminalId: 'terminal:input', kind: 'exit', exitCode: 0, signal: null })
  receiveEvent({ terminalId: 'terminal:background', kind: 'exit', exitCode: 130, signal: null })
  assert.deepEqual(closedTabs, ['terminal:input', 'terminal:background'], 'actual shell exits close tabs regardless of the exit code')
  receiveEvent({ terminalId: 'terminal:retry', kind: 'failed', message: 'host crashed' })
  assert.equal(closedTabs.length, 2, 'worker failures keep the pane open for diagnosis')
  assert.ok(output.some((line) => line.includes('host crashed')))
  rejectCreate = true
  await assert.rejects(ensureTerminal('terminal:failure', null), /shell create failed/)
  await assert.rejects(ensureTerminal('terminal:failure', null), /shell create failed/, 'readiness failures remain observable')
  assert.equal(closedTabs.length, 2, 'startup failures keep the pane open for diagnosis')
    let domRendererCreations = 0
    let activeRenderer: { dimensions?: unknown; handleResize?: (cols: number, rows: number) => void } = {
      dimensions: { css: { canvas: { width: 800, height: 600 }, cell: { width: 8, height: 16 } }, device: { canvas: { width: 1600, height: 1200 }, cell: { width: 16, height: 32 }, char: { width: 16, height: 32, left: 0, top: 0 } } }
    }
    const fakeTerm = {
      cols: 120,
      rows: 30,
      _core: {
        _renderService: {
          get dimensions() { return activeRenderer.dimensions },
          setRenderer(next: typeof activeRenderer) { activeRenderer = next },
          handleResize(cols: number, rows: number) { activeRenderer.handleResize?.(cols, rows) }
        },
        _createRenderer() {
          domRendererCreations++
          return { dimensions: activeRenderer.dimensions, handleResize() {} }
        }
      }
    }
    const { runWithoutDomRendererFallback, restoreDomRenderer } = await import('../src/renderer/src/terminal/runtime')
    const intercepted = runWithoutDomRendererFallback(fakeTerm as never, () => {
      // Simulate WebglAddon.dispose() falling back to _createRenderer() + handleResize().
      fakeTerm._core._renderService.setRenderer(fakeTerm._core._createRenderer())
      fakeTerm._core._renderService.handleResize(120, 30)
    })
    assert.equal(intercepted, true, 'parked WebGL disposal intercepts _createRenderer')
    assert.equal(domRendererCreations, 0, 'parked WebGL disposal must never construct DomRenderer')
    assert.deepEqual(fakeTerm._core._renderService.dimensions, {
      css: { canvas: { width: 800, height: 600 }, cell: { width: 8, height: 16 } },
      device: { canvas: { width: 1600, height: 1200 }, cell: { width: 16, height: 32 }, char: { width: 16, height: 32, left: 0, top: 0 } }
    }, 'no-op renderer preserves last known dimensions for background xterm writes')
    restoreDomRenderer(fakeTerm as never)
    assert.equal(domRendererCreations, 1, 'visible fallback restores real DomRenderer when WebGL is unavailable')
  GlobalRegistrator.unregister()
} else {
  test('terminal clamps measured sizes, forwards binary mouse events and chunks oversized pastes', async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--terminal-input-fixture'])
    assert.equal(code, 0, stdout + stderr)
  })
}
