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
import { TERMINAL_COLS, TERMINAL_ROWS, TERMINAL_MAX_WRITE, type TerminalEvent } from '../../../shared/terminal'
import { failureMessage } from '../lib/ipc-error'

const TERMINAL_ACTIONS = ['terminal.clear', 'terminal.selectAll'] as const

export const TERMINAL_FONT_FAMILY = "'Lilex Nerd Font Mono', monospace"
const FONT_SIZE = 13
const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const

/**
 * Release GPU WebGL contexts from parked terminals only after the switch frame has painted and
 * xterm's IntersectionObserver has paused RenderService; synchronous disposal during unmount would
 * fall back to DomRenderer while still unpaused and thrash layout via WidthCache on every glyph.
 */
const DEFAULT_PARKED_WEBGL_GRACE_MS = 2_000
const MAX_PARKED_WEBGL = 2

interface Entry {
  term: Terminal
  fit: FitAddon
  webgl: WebglAddon | null
  /** Pending deferred WebGL release while parked; cancelled if re-attached in time. */
  cancelWebglDetach: (() => void) | null
  /** True once two animation frames have elapsed after parking (past paint and IO pause). */
  webglReadyToDetach: boolean
  element: HTMLDivElement
  status: 'starting' | 'running' | 'ended'
  /** Focus asked for before the font loaded and xterm opened. */
  focusOnOpen: boolean
  ready: Promise<void>
}

const entries = new Map<string, Entry>()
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
function install(): void {
  if (installed) return
  installed = true
  api.terminal.onEvent(receive)
  // One observer for every instance: palette, appearance and surface style all live on <html>.
  new MutationObserver(() => {
    const theme = readTerminalTheme()
    for (const entry of entries.values()) entry.term.options.theme = theme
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

/**
 * Keep GPU WebGL contexts only for visible (and briefly parked) terminals: parked tabs release
 * WebGL after paint and xterm's IntersectionObserver pause, while still parsing PTY output and
 * ACKing normally, then re-attach WebGL when brought back on screen.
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
  } catch (error) {
    // No WebGL context (GPU blocklist, too many contexts): xterm keeps its DOM renderer.
    console.warn('Terminal WebGL renderer unavailable:', error)
  }
}

function detachWebgl(entry: Entry, target = entry.webgl): void {
  if (!target || entry.webgl !== target) return
  entry.webgl = null
  if (typeof target.dispose === 'function') target.dispose()
}

function dispose(id: string): void {
  const entry = entries.get(id)
  if (!entry) return
  entries.delete(id)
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
    term, fit, webgl: null, cancelWebglDetach: null, webglReadyToDetach: false,
    element, status: 'starting', focusOnOpen: false, ready: Promise.resolve()
  }
  entries.set(id, entry)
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
    term.open(element)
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
      scheduleWebglDetach(entry)
    }
  }
}

export function setTerminalActive(id: string, active: boolean): void {
  const entry = entries.get(id)
  if (!entry) return
  entry.focusOnOpen = active && !entry.term.element
  if (active && entry.term.element) entry.term.focus()
}
