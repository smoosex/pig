/**
 * xterm instances for terminal tabs. Each one lives as long as its tab, not its React view: switching
 * tabs or moving a pane parks the element off-screen and reattaches it, so scrollback and running
 * programs never need replaying. Agent requests can start a parked terminal before its first mount;
 * both paths share font loading and shell readiness. Closing the tab ends the shell.
 */
import '@xterm/xterm/css/xterm.css'
import './terminal.css'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { api } from '../ipc/api'
import { t } from '../lib/i18n'
import { eventAccelerator, IS_MAC, isShellChord, shortcutBindings } from '../lib/shortcuts'
import { findShortcut, WINDOW_SHORTCUT_ACTIONS } from '../../../shared/shortcuts'
import { useSessionsStore } from '../stores/sessions'
import { registerTerminalInfoReader, useTabMentionMetaStore, type TerminalLiveMeta } from '../stores/tab-mention-meta'
import { TERMINAL_COLS, TERMINAL_ROWS, TERMINAL_MAX_WRITE, type TerminalEvent } from '../../../shared/terminal'
import { failureMessage } from '../lib/ipc-error'

const TERMINAL_ACTIONS = ['terminal.clear', 'terminal.selectAll'] as const

export const TERMINAL_FONT_FAMILY = "'Lilex Nerd Font Mono', monospace"
const FONT_SIZE = 13
const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const

/**
 * Release GPU WebGL contexts from parked terminals after a brief warm-reuse grace window,
 * swapping xterm's RenderService onto a zero-cost no-op renderer instead of DomRenderer.
 * Falling back to DomRenderer while parked would enqueue `DomRenderer.handleResize` into
 * xterm's `_pausedResizeTask` (`requestIdleCallback`), which runs `WidthCache._measure()`
 * (`offsetWidth` forced reflow per unique glyph) and stalls the active tab for several seconds.
 */
const DEFAULT_PARKED_WEBGL_GRACE_MS = 2_000
const MAX_PARKED_WEBGL = 2

interface XtermDimensions {
  css: { canvas: { width: number; height: number }; cell: { width: number; height: number } }
  device: {
    canvas: { width: number; height: number }
    cell: { width: number; height: number }
    char: { width: number; height: number; left: number; top: number }
  }
}

interface XtermRenderer {
  dimensions: XtermDimensions
  onRequestRedraw: (listener: unknown) => { dispose: () => void }
  dispose: () => void
  clear: () => void
  renderRows: (start: number, end: number) => void
  clearTextureAtlas?: () => void
  handleDevicePixelRatioChange: () => void
  handleResize: (cols: number, rows: number) => void
  handleCharSizeChanged: () => void
  handleBlur: () => void
  handleFocus: () => void
  handleSelectionChanged: (start: unknown, end: unknown, columnSelectMode: boolean) => void
  handleCursorMove: () => void
}

interface XtermCoreInternal {
  _renderService?: {
    dimensions?: XtermDimensions
    setRenderer?: (renderer: XtermRenderer) => void
    handleResize?: (cols: number, rows: number) => void
  }
  _createRenderer?: () => XtermRenderer
}

const FALLBACK_DIMENSIONS: XtermDimensions = {
  css: { canvas: { width: 0, height: 0 }, cell: { width: 8, height: 16 } },
  device: { canvas: { width: 0, height: 0 }, cell: { width: 8, height: 16 }, char: { width: 8, height: 16, left: 0, top: 0 } }
}

const NOOP = () => {}
const NOOP_DISPOSABLE = { dispose: NOOP }

function getXtermCore(term: Terminal): XtermCoreInternal | undefined {
  return (term as unknown as { _core?: XtermCoreInternal })._core
}

function snapshotRendererDimensions(core: XtermCoreInternal | undefined): XtermDimensions {
  try {
    return core?._renderService?.dimensions ?? FALLBACK_DIMENSIONS
  } catch {
    return FALLBACK_DIMENSIONS
  }
}

function createParkedNoopRenderer(dimensions: XtermDimensions): XtermRenderer {
  return {
    dimensions,
    onRequestRedraw: () => NOOP_DISPOSABLE,
    dispose: NOOP,
    clear: NOOP,
    renderRows: NOOP,
    clearTextureAtlas: NOOP,
    handleDevicePixelRatioChange: NOOP,
    handleResize: NOOP,
    handleCharSizeChanged: NOOP,
    handleBlur: NOOP,
    handleFocus: NOOP,
    handleSelectionChanged: NOOP,
    handleCursorMove: NOOP
  }
}

/**
 * Runs an xterm operation (`term.open` or `webgl.dispose`) while parked/hidden so xterm installs
 * our zero-cost no-op renderer instead of instantiating `DomRenderer` and thrashing layout.
 */
export function runWithoutDomRendererFallback(term: Terminal, run: () => void): boolean {
  const core = getXtermCore(term)
  const originalCreate = core?._createRenderer
  if (!core || typeof originalCreate !== 'function') {
    run()
    return false
  }
  const dimensions = snapshotRendererDimensions(core)
  let intercepted = false
  core._createRenderer = () => {
    intercepted = true
    return createParkedNoopRenderer(dimensions)
  }
  try {
    run()
  } finally {
    core._createRenderer = originalCreate
  }
  return intercepted
}

/** Restores xterm's real DOM renderer when a visible terminal cannot acquire WebGL. */
export function restoreDomRenderer(term: Terminal): void {
  const core = getXtermCore(term)
  if (!core?._renderService?.setRenderer || typeof core._createRenderer !== 'function') return
  core._renderService.setRenderer(core._createRenderer())
  core._renderService.handleResize?.(term.cols, term.rows)
}

interface Entry {
  term: Terminal
  fit: FitAddon
  webgl: WebglAddon | null
  /** True while `RenderService` holds the zero-cost parked no-op renderer instead of WebGL/DOM. */
  parkedNoop: boolean
  /** True when the document theme changed while parked and must be synced on next attach. */
  themeDirty: boolean
  /** Pending deferred WebGL release while parked; cancelled if re-attached in time. */
  cancelWebglDetach: (() => void) | null
  /** True once two animation frames have elapsed after parking (past paint and IO pause). */
  webglReadyToDetach: boolean
  element: HTMLDivElement
  /** Latest OSC 0/2 title emitted by the running shell or program. */
  title: string
  /** Latest OSC 7 working directory reported by the shell, if any. */
  cwd: string
  status: 'starting' | 'running' | 'ended'
  /** Focus asked for before the font loaded and xterm opened. */
  focusOnOpen: boolean
  ready: Promise<void>
}

const entries = new Map<string, Entry>()

function parseOsc7Cwd(data: string): string {
  if (!data.startsWith('file://')) return ''
  try {
    const parsed = new URL(data)
    if (parsed.protocol !== 'file:') return ''
    const pathname = decodeURIComponent(parsed.pathname)
    return /^\/[a-zA-Z]:\//.test(pathname) ? pathname.slice(1) : pathname
  } catch {
    return ''
  }
}

function readTerminalMeta(id: string): TerminalLiveMeta | null {
  const entry = entries.get(id)
  if (!entry) return null
  return { title: entry.title, cwd: entry.cwd }
}

registerTerminalInfoReader(readTerminalMeta)
const parkedWebglQueue = new Set<Entry>()
let parkedWebglGraceMs = DEFAULT_PARKED_WEBGL_GRACE_MS
let parking: HTMLDivElement | null = null
let fontsReady: Promise<unknown> | null = null

/** Test seam to avoid real multi-second sleeps when verifying deferred WebGL disposal. */
export function setParkedWebglGraceMsForTest(ms: number): void {
  parkedWebglGraceMs = ms
}

export const TERMINAL_THEME_ATTRIBUTES = ['class', 'data-palette', 'data-surface-style', 'style'] as const

/** Palette tokens resolved to literal colours; the background stays clear so the pane surface shows. */
export function readTerminalTheme(): ITheme {
  const style = getComputedStyle(document.documentElement)
  const token = (name: string) => style.getPropertyValue(`--terminal-${name}`).trim()
  const theme: ITheme = {
    background: 'rgba(0, 0, 0, 0)',
    foreground: token('foreground'),
    cursor: token('cursor'),
    cursorAccent: token('foreground'),
    selectionBackground: token('selection')
  }
  const colors = theme as Record<string, string>
  for (const name of ANSI) {
    colors[name] = token(name)
    colors[`bright${name[0].toUpperCase()}${name.slice(1)}`] = token(`bright-${name}`)
  }
  return theme
}

function notice(term: Terminal, text: string): void {
  term.write(`\r\n\x1b[2m${text}\x1b[0m\r\n`)
}

function reportError(id: string, error: unknown): void {
  const entry = entries.get(id)
  if (!entry || entry.status === 'ended') return
  entry.status = 'ended'
  notice(entry.term, t('terminal.failed', { message: failureMessage(error) }))
}

function receive(event: TerminalEvent): void {
  const entry = entries.get(event.terminalId)
  if (!entry) return
  if (event.kind === 'output') {
    // Acknowledge once xterm has parsed the chunk, which is what lets the PTY host release a paused shell.
    entry.term.write(event.data, () => {
      if (entry.status !== 'ended') api.terminal.ack(event.terminalId, event.data.length).catch((error) => reportError(event.terminalId, error))
    })
    return
  }
  if (event.kind === 'clear') {
    entry.term.write('', () => entry.term.clear())
    return
  }
  entry.status = 'ended'
  if (event.kind === 'exit') {
    useSessionsStore.getState().closeTab(event.terminalId)
    return
  }
  notice(entry.term, t('terminal.failed', { message: event.message }))
}

let installed = false
let lastThemeKey = ''
function install(): void {
  if (installed) return
  installed = true
  api.terminal.onEvent(receive)
  // One observer for every instance: palette, appearance and surface style all live on <html>.
  // Skip redundant writes and avoid waking parked terminals (they sync on re-attach).
  lastThemeKey = JSON.stringify(readTerminalTheme())
  new MutationObserver(() => {
    const theme = readTerminalTheme()
    const key = JSON.stringify(theme)
    if (key === lastThemeKey) return
    lastThemeKey = key
    for (const entry of entries.values()) {
      if (isParked(entry)) entry.themeDirty = true
      else entry.term.options.theme = theme
    }
  }).observe(document.documentElement, { attributes: true, attributeFilter: [...TERMINAL_THEME_ATTRIBUTES] })
  // Tabs leave the strip through many paths (close, project removal, window restore); all end here.
  useSessionsStore.subscribe((state, previous) => {
    if (state.openTabs === previous.openTabs) return
    const remaining = new Set(state.openTabs.map((tab) => tab.id))
    for (const id of [...entries.keys()]) if (!remaining.has(id)) dispose(id)
  })
  parking = document.createElement('div')
  parking.setAttribute('aria-hidden', 'true')
  // Keep explicit dimensions for background font measurement while isolating layout/style from the app.
  parking.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;overflow:hidden;visibility:hidden;pointer-events:none;contain:strict'
  document.body.append(parking)
}

function isParked(entry: Entry): boolean {
  return entry.element.parentElement === parking || !entry.element.isConnected
}

function cancelWebglDetach(entry: Entry): void {
  parkedWebglQueue.delete(entry)
  if (!entry.cancelWebglDetach) return
  const cancel = entry.cancelWebglDetach
  entry.cancelWebglDetach = null
  cancel()
}

function flushExcessParkedWebgl(): void {
  for (const candidate of parkedWebglQueue) {
    if (parkedWebglQueue.size <= MAX_PARKED_WEBGL) break
    if (!candidate.webglReadyToDetach) continue
    cancelWebglDetach(candidate)
    if (isParked(candidate)) detachWebgl(candidate)
  }
}

function scheduleWebglDetach(entry: Entry): void {
  if (!entry.webgl || entry.cancelWebglDetach) return
  let cancelled = false
  let frame1 = 0
  let frame2 = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  entry.webglReadyToDetach = false
  parkedWebglQueue.add(entry)
  entry.cancelWebglDetach = () => {
    cancelled = true
    entry.webglReadyToDetach = false
    cancelAnimationFrame(frame1)
    cancelAnimationFrame(frame2)
    if (timer !== null) clearTimeout(timer)
  }
  const finish = () => {
    if (cancelled) return
    cancelWebglDetach(entry)
    if (isParked(entry)) detachWebgl(entry)
  }
  const armGrace = () => {
    if (cancelled) return
    entry.webglReadyToDetach = true
    flushExcessParkedWebgl()
    if (cancelled || !entry.webgl) return
    timer = setTimeout(finish, parkedWebglGraceMs)
  }
  frame1 = requestAnimationFrame(() => {
    if (cancelled) return
    frame2 = requestAnimationFrame(armGrace)
  })
}

function installParkedNoopRenderer(entry: Entry): void {
  if (entry.parkedNoop || !entry.term.element) return
  const core = getXtermCore(entry.term)
  if (!core?._renderService?.setRenderer) return
  core._renderService.setRenderer(createParkedNoopRenderer(snapshotRendererDimensions(core)))
  entry.parkedNoop = true
}

/**
 * Keep GPU WebGL contexts only for visible (and briefly parked) terminals: parked tabs release
 * WebGL onto a zero-cost no-op renderer while still parsing PTY output and ACKing normally, then
 * re-attach WebGL (or fall back to DOM only once visible) when brought back on screen.
 */
function attachWebgl(entry: Entry): void {
  cancelWebglDetach(entry)
  if (entry.webgl || !entry.term.element || isParked(entry)) return
  try {
    const webgl = new WebglAddon()
    webgl.onContextLoss(() => {
      cancelWebglDetach(entry)
      detachWebgl(entry, webgl)
    })
    entry.term.loadAddon(webgl)
    entry.webgl = webgl
    entry.parkedNoop = false
  } catch (error) {
    // No WebGL context (GPU blocklist, too many contexts): restore DOM renderer now that it is visible.
    if (entry.parkedNoop) {
      entry.parkedNoop = false
      restoreDomRenderer(entry.term)
    }
    console.warn('Terminal WebGL renderer unavailable:', error)
  }
}

function detachWebgl(entry: Entry, target = entry.webgl): void {
  if (!target || entry.webgl !== target) return
  entry.webgl = null
  if (typeof target.dispose !== 'function') return
  if (isParked(entry)) {
    if (runWithoutDomRendererFallback(entry.term, () => target.dispose())) {
      entry.parkedNoop = true
    }
    return
  }
  target.dispose()
}

function dispose(id: string): void {
  const entry = entries.get(id)
  if (!entry) return
  entries.delete(id)
  useTabMentionMetaStore.getState().bumpTerminalRevision()
  cancelWebglDetach(entry)
  // Dispose the terminal before WebGL cleanup so WebglAddon sees `_isDisposed` and skips creating a throwaway DomRenderer.
  entry.term.dispose()
  detachWebgl(entry)
  entry.element.remove()
  api.terminal.close(id).catch((error: unknown) => {
    useSessionsStore.setState({ workspaceError: failureMessage(error) })
  })
}

function create(id: string, cwd: string | null, host: HTMLElement): Entry {
  const element = document.createElement('div')
  element.className = 'size-full'
  host.append(element)
  const term = new Terminal({
    fontFamily: TERMINAL_FONT_FAMILY,
    fontSize: FONT_SIZE,
    lineHeight: 1.2,
    cursorBlink: true,
    allowTransparency: true,
    allowProposedApi: true,
    scrollback: 5000,
    macOptionIsMeta: false,
    theme: readTerminalTheme()
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  term.loadAddon(new WebLinksAddon((event, uri) => {
    // Plain clicks select text; the modifier opens, as in VS Code. Main routes window.open to the system browser.
    if (event.metaKey || event.ctrlKey) window.open(uri, '_blank')
  }))
  term.attachCustomKeyEventHandler((event) => {
    const accelerator = eventAccelerator(event)
    const bindings = shortcutBindings()
    const action = findShortcut(bindings, accelerator, TERMINAL_ACTIONS)
    if (action) {
      if (event.type === 'keydown' && action === 'terminal.clear') {
        if (entry.status === 'running') api.terminal.clear(id).catch((error: unknown) => {
          if (entries.get(id) === entry) notice(term, t('terminal.failed', { message: failureMessage(error) }))
        })
        else term.clear()
      } else if (event.type === 'keydown') {
        term.selectAll()
      }
      // Returning false only keeps the key from xterm; a bound Tab would still move focus.
      event.preventDefault()
      return false
    }
    // Window shortcuts bubble to the app, except Control chords, which stay shell input.
    if (!isShellChord(event) && findShortcut(bindings, accelerator, WINDOW_SHORTCUT_ACTIONS)) return false
    // Command never types into the shell: copy and paste stay with xterm, the rest is ignored.
    if (IS_MAC && event.metaKey && !event.ctrlKey && !event.altKey) {
      return event.key.toLowerCase() === 'c' || event.key.toLowerCase() === 'v'
    }
    return true
  })
  term.resize(120, 30)
  const entry: Entry = {
    term, fit, webgl: null, parkedNoop: false, themeDirty: false, cancelWebglDetach: null, webglReadyToDetach: false,
    element, title: '', cwd: '', status: 'starting', focusOnOpen: false, ready: Promise.resolve()
  }
  entries.set(id, entry)
  term.onTitleChange((nextTitle) => {
    const cleaned = nextTitle.trim()
    if (cleaned === entry.title) return
    entry.title = cleaned
    useTabMentionMetaStore.getState().bumpTerminalRevision()
  })
  term.parser.registerOscHandler(7, (data) => {
    const nextCwd = parseOsc7Cwd(data)
    if (nextCwd && nextCwd !== entry.cwd) {
      entry.cwd = nextCwd
      useTabMentionMetaStore.getState().bumpTerminalRevision()
    }
    return false
  })
  const sendInput = (data: string, binary = false): void => {
    if (entry.status !== 'running') return
    // Invoke messages preserve send order, including the next key after a paste. Never split a surrogate pair.
    for (let offset = 0; offset < data.length;) {
      let end = Math.min(offset + TERMINAL_MAX_WRITE, data.length)
      const last = data.charCodeAt(end - 1)
      if (end < data.length && last >= 0xd800 && last <= 0xdbff && data.charCodeAt(end) >= 0xdc00 && data.charCodeAt(end) <= 0xdfff) end--
      // A rejected input request is an operation error, not evidence that the shell exited.
      api.terminal.write(id, data.slice(offset, end), binary).catch((error: unknown) => {
        if (entries.get(id) !== entry) return
        notice(term, t('terminal.writeFailed', { message: failureMessage(error) }))
      })
      offset = end
    }
  }
  term.onData((data) => sendInput(data))
  term.onBinary((data) => sendInput(data, true))
  term.onResize(({ cols, rows }) => {
    if (entry.status === 'running') api.terminal.resize(id, cols, rows).catch((error) => reportError(id, error))
  })

  fontsReady ??= Promise.all(['400', '700'].map((weight) => document.fonts.load(`${weight} ${FONT_SIZE}px 'Lilex Nerd Font Mono'`)))
  const fonts = fontsReady
  entry.ready = fonts.then(() => null, (error: unknown) => {
    // Let the next terminal retry instead of every later pane inheriting this rejection.
    if (fontsReady === fonts) fontsReady = null
    return error
  }).then(async (fontError) => {
    if (entries.get(id) !== entry) throw new Error('Terminal closed during startup')
    // The grid is measured from the font, so the shell must not start before it settled.
    // Parked background terminals open with the zero-cost no-op renderer so they never build DomRenderer offscreen.
    if (isParked(entry)) {
      if (runWithoutDomRendererFallback(term, () => term.open(element))) {
        entry.parkedNoop = true
      }
    } else {
      term.open(element)
    }
    // xterm falls back to the next monospace family; the failure is shown rather than leaving a blank pane.
    if (fontError) notice(term, t('terminal.fontFailed', { message: fontError instanceof Error ? fontError.message : String(fontError) }))
    attachWebgl(entry)
    fitVisible(entry)
    if (entry.focusOnOpen) term.focus()
    try {
      await api.terminal.create(id, cwd, term.cols, term.rows)
    } catch (error) {
      if (entries.get(id) === entry) {
        entry.status = 'ended'
        notice(term, t('terminal.startFailed', { message: failureMessage(error) }))
      }
      throw error
    }
    if (entries.get(id) !== entry || entry.status !== 'starting') throw new Error('Terminal ended during startup')
    entry.status = 'running'
    // The pane may have been resized while the shell was starting.
    if (fitVisible(entry)) api.terminal.resize(id, term.cols, term.rows).catch((error) => reportError(id, error))
  }).catch((error: unknown) => {
    reportError(id, error)
    throw error
  })
  // Mount-only callers display startup failures in xterm; agent callers also await the rejection.
  void entry.ready.catch(() => {})
  return entry
}

/** Fits the grid to its element; a parked or collapsed element has no size to fit. */
function fitVisible(entry: Entry): boolean {
  if (entry.element.parentElement === parking || !entry.element.isConnected || !entry.term.element || !entry.element.clientWidth || !entry.element.clientHeight) return false
  const dimensions = entry.fit.proposeDimensions()
  if (!dimensions) return false
  if (!Number.isFinite(dimensions.cols) || !Number.isFinite(dimensions.rows)) throw new Error('Invalid terminal dimensions')
  // Clamp before xterm emits onResize so the grid and PTY always use the same accepted dimensions.
  const cols = Math.max(TERMINAL_COLS.min, Math.min(TERMINAL_COLS.max, Math.floor(dimensions.cols)))
  const rows = Math.max(TERMINAL_ROWS.min, Math.min(TERMINAL_ROWS.max, Math.floor(dimensions.rows)))
  if (entry.term.cols !== cols || entry.term.rows !== rows) entry.term.resize(cols, rows)
  return true
}

/** Starts a background tab without selecting it or requesting focus; output is parsed and ACKed normally. */
export function ensureTerminal(id: string, cwd: string | null): Promise<void> {
  install()
  return (entries.get(id) ?? create(id, cwd, parking!)).ready
}

/** Shows the tab's terminal inside `host`, creating it on first use; returns the detach function. */
export function attachTerminal(id: string, cwd: string | null, host: HTMLElement): () => void {
  install()
  const entry = entries.get(id) ?? create(id, cwd, host)
  host.append(entry.element)
  if (entry.themeDirty) {
    entry.themeDirty = false
    entry.term.options.theme = readTerminalTheme()
  }
  attachWebgl(entry)
  fitVisible(entry)
  let frame = 0
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => fitVisible(entry))
  })
  observer.observe(host)
  return () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
    if (entries.get(id) === entry && entry.element.parentElement === host) {
      entry.focusOnOpen = false
      parking!.append(entry.element)
      if (entry.webgl) scheduleWebglDetach(entry)
      else installParkedNoopRenderer(entry)
    }
  }
}

export function setTerminalActive(id: string, active: boolean): void {
  const entry = entries.get(id)
  if (!entry) return
  entry.focusOnOpen = active && !entry.term.element
  if (active && entry.term.element) entry.term.focus()
}
