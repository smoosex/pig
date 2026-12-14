/** Native previews belong to a window, not the agent runtime. Hidden views are LRU cached;
 * document tokens invalidate delayed guest selections on every main-frame navigation. */
import { randomUUID } from 'node:crypto'
import { BrowserFocusGuard } from './focus-guard'
import { registerBrowserDownloads } from './downloads'
import { t } from '../../i18n'
import type { Debugger, View, WebContentsView, BrowserWindow, IpcMainEvent, Session } from 'electron'
import {
  BROWSER_SHORTCUT_CHANNEL, BROWSER_CLOSE_TAB_CHANNEL, BROWSER_DEVTOOLS_RESIZE_CHANNEL, BROWSER_DEVTOOLS_PAGE_EDGE_CHANNEL, BROWSER_DEVTOOLS_PAGE_EDGE_STATE_CHANNEL, BROWSER_PICKER_CHANNEL, BROWSER_SELECTION_CHANNEL, BROWSER_PICKER_CANCEL_CHANNEL, BROWSER_MARKER_REMOVE_CHANNEL, BROWSER_MARKER_UPDATE_CHANNEL,
  BROWSER_AGENT_OVERLAY_CHANNEL, BROWSER_AGENT_TAKEOVER_CHANNEL,
  type BrowserBounds, type BrowserState, type BrowserFrame, type BrowserScreenshot, type BrowserAnnotation, type BrowserPickerOptions, type BrowserAgentControlMode, type BrowserAgentOverlayState, type BrowserAgentPulseKind
} from '../../../shared/browser'
import { captureHiddenPage, primeHiddenFrame } from './hidden-screenshot'
import { hostShortcutBindings } from '../../shortcuts'
import { findShortcut, HOST_SHORTCUT_ACTIONS, strokeToAccelerator } from '../../../shared/shortcuts'
import { executeBrowserScript } from './browser-script'
import { attachBrowserNetwork, type BrowserNetworkLog, type BrowserNetworkEntry } from './network-log'
import { uploadBrowserFiles, type BrowserUploadFile } from './agent-upload'
import { acquireBrowserDebugger, waitForBrowserOperation, withBrowserDebugger, type BrowserDebuggerLease } from './browser-debugger'
import { attachBrowserNetworkCapture, type BrowserNetworkCapture } from './network-capture'
import { USER_CONTROL_STOP_MESSAGE, type BrowserNetworkCaptureAction, type BrowserNetworkCaptureOptions } from './agent-host'
import { AGENT_WORLD_ID } from './agent-snapshot'
import { waitForBrowserMotion } from './browser-motion'
import { interactWithPage, pinBrowserScreenshot, type BrowserInteraction, type BrowserInteractionVisual, type BrowserPinnedViewport } from './agent-interaction'
import { browserDipBounds, isBrowserElement, isBrowserUrl, normalizeBrowserUrl, validateBounds, validatePickerOptions } from './validation'

/** Page lifecycle the host reports outward; browser history listens here. */
export interface BrowserPageEvents {
  /** A main-frame commit. `status` is the HTTP status of a document load, `null` for same-document navigation. */
  commit(browserId: string, url: string, status: number | null): void
  title(browserId: string, url: string, title: string): void
  /** Icon URLs the page declares, best first as Chromium lists them. */
  icon?(browserId: string, url: string, icons: string[]): void
}

export interface BrowserPopupOptions {
  webPreferences: Electron.WebPreferences
  opened(win: BrowserWindow, sourceId: string, browserId: string, background: boolean): void
  closed(win: BrowserWindow, browserId: string): void
}

interface Page {
  view: WebContentsView
  popup?: boolean
  awaitingPopup?: boolean
  disposeDownloads?: () => void
  devtools?: WebContentsView
  clip?: View
  /** The one view inside `clip`: whichever of the page and DevTools sits at the bottom. */
  clipped?: WebContentsView
  /** Window y and page height (DIP) at the DevTools edge, for translating resize drags. */
  devtoolsTop?: number
  devtoolsPageHeight?: number
  devtoolsPageEdgeCss?: number
  devtoolsDragging?: boolean
  devtoolsPageEdgeBlocked?: boolean
  state: BrowserState
  bounds: BrowserBounds | null
  used: number
  disposed: boolean
  pickerOptions?: BrowserPickerOptions
  annotationLimitReached?: boolean
  /** Latest console messages of the current document, for the agent's browser_console tool. */
  console: BrowserConsoleEntry[]
  network: BrowserNetworkLog
  networkCapture?: BrowserNetworkCapture
  /** Invalidate pending approvals when control, navigation or the native page changes. */
  pendingUploads: Set<AbortController>
  /** Keyboard focus goes to the page once it is next laid out visibly (dialogs hide it meanwhile). */
  focusOnShow?: boolean
  agentScreenshotId?: string
  agentRevision?: number
  inputReadyDocument?: string
  agentDebugger?: BrowserDebuggerLease
  agentDebuggerTimer?: ReturnType<typeof setTimeout>
  agentOverlay?: {
    label?: string
    cursor?: { x: number; y: number }
    target?: { x: number; y: number; width: number; height: number }
    pulse?: { seq: number; kind: BrowserAgentPulseKind }
  }
  agentOverlaySeq?: number
  agentOverlayHidden?: number
  agentOverlayVisible?: boolean
  popups: BrowserPopupRecord[]
}

export interface BrowserPopupRecord {
  seq: number
  browserId: string
  url: string
}

export interface BrowserUploadOptions {
  approve(page: { url: string; title: string }, files: readonly BrowserUploadFile[], signal?: AbortSignal): Promise<void>
  assertPolicy(): void
  signal?: AbortSignal
  loadTimeout: number
}
export interface BrowserConsoleEntry {
  level: 'debug' | 'info' | 'warning' | 'error'
  message: string
  source: string
}
const CONSOLE_LIMIT = 200
/** Height (DIP) of the draggable edges on either side of docked DevTools. */
const DEVTOOLS_EDGE = 10
const DEVTOOLS_PAGE_EDGE = 5
/**
 * User-origin scrollbar defaults matching Pig's 6px hover scrollbar without `!important`,
 * so pages with custom scrollbar CSS or `scrollbar-width` keep their own styling untouched.
 */
const BROWSER_SCROLLBAR_CSS = [
  '::-webkit-scrollbar { width: 6px; height: 6px; }',
  '::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }',
  '::-webkit-scrollbar-thumb { background-color: transparent; border-radius: 9999px; border: 1px solid transparent; background-clip: content-box; }',
  ':hover::-webkit-scrollbar-thumb { background-color: rgba(128, 128, 128, 0.34); }',
  '::-webkit-scrollbar-thumb:hover, ::-webkit-scrollbar-thumb:active { background-color: rgba(128, 128, 128, 0.56); }'
].join('\n')
// A hidden page that was never laid out has no size; agent snapshots and captures need a viewport.
const AGENT_VIEWPORT = { x: 0, y: 0, width: 1280, height: 800 }
/** Keep a warm CDP session between rapid agent actions; detach cleanly once idle. */
const AGENT_DEBUGGER_IDLE_MS = 5_000
const WAIT_FOR_PAINT_SCRIPT = `(() => new Promise((resolve) => {
  if (typeof requestAnimationFrame !== 'function') { resolve(true); return }
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))
}))()`

function cancelUploads(page: Page, reason: string): void {
  for (const controller of page.pendingUploads) controller.abort(new Error(reason))
  page.pendingUploads.clear()
}
interface WindowPages {
  focus: BrowserFocusGuard
  win: BrowserWindow
  pages: Map<string, Page>
  urls: Map<string, string>
  annotations: Map<string, BrowserAnnotation[]>
  ordinals: Map<string, number>
  /** browserId → controlling Pi session; survives LRU eviction like the retained URL. */
  agents: Map<string, string>
  /** browserId → whether the paired session actively controls the tab or is paused for the user. */
  agentModes: Map<string, BrowserAgentControlMode>
  disposed: boolean
}
const securedSessions = new WeakSet<Session>()

function secureSession(session: Session): void {
  if (securedSessions.has(session)) return
  securedSessions.add(session)
  session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  session.setPermissionCheckHandler(() => false)
  session.setDevicePermissionHandler(() => false)
}

/** Electron drops `view.webContents` once it is destroyed, including inside its own 'destroyed' listeners. */
function liveContents(view: WebContentsView): Electron.WebContents | null {
  const contents = view.webContents as Electron.WebContents | undefined
  return contents && !contents.isDestroyed() ? contents : null
}

const certificateKey = (host: string, fingerprint: string) => `${host}\n${fingerprint}`

export function emptyBrowserState(browserId: string): BrowserState {
  return { browserId, documentId: '', url: '', title: '', loading: false, canGoBack: false, canGoForward: false, selecting: false, devtools: false, annotations: [], error: null, certificate: null, agentSessionId: null }
}

export class BrowserHost {
  private windows = new Map<BrowserWindow, WindowPages>()
  private watched = new WeakSet<BrowserWindow>()
  /** host + fingerprint pairs the user allowed; shared by every tab in the one partition, never persisted. */
  private trustedCertificates = new Set<string>()
  private clock = 0
  private popupSeq = 0

  /**
   * `isAgentLive` lets a closed session's control lapse: its page is no longer pinned against eviction.
   * `onCommit` hears every main-frame URL a page commits, which is what a restart reopens.
   */
  constructor(
    private createView: (kind: 'page' | 'devtools', contents?: Electron.WebContents) => WebContentsView,
    private isAgentLive: (sessionId: string) => boolean,
    private createClip: () => View,
    private onCommit: (browserId: string, url: string | null) => void,
    private events?: BrowserPageEvents,
    private popupOptions?: BrowserPopupOptions
  ) {}

  private owner(win: BrowserWindow): WindowPages {
    if (win.isDestroyed() || win.webContents.isDestroyed()) throw new Error('Browser window is closed')
    let owner = this.windows.get(win)
    if (!owner) {
      owner = { focus: new BrowserFocusGuard(win), win, pages: new Map(), urls: new Map(), annotations: new Map(), ordinals: new Map(), agents: new Map(), agentModes: new Map(), disposed: false }
      this.windows.set(win, owner)
      if (!this.watched.has(win)) {
        this.watched.add(win)
        win.once('closed', () => this.closeWindow(win))
        win.on('blur', () => {
          const current = this.windows.get(win)
          if (current) for (const page of current.pages.values()) page.focusOnShow = false
        })
        win.on('resize', () => {
          const current = this.windows.get(win)
          if (current && !current.disposed) for (const page of current.pages.values()) this.layout(current, page)
        })
      }
    }
    return owner
  }

  /** Invalidate async page work before disposal; a reloaded UI gets a fresh window owner. */
  closeWindow(win: BrowserWindow): void {
    const owner = this.windows.get(win)
    if (!owner) return
    owner.disposed = true
    owner.focus.dispose()
    this.windows.delete(win)
    for (const page of owner.pages.values()) this.dispose(owner, page)
    owner.pages.clear()
    owner.urls.clear()
    owner.annotations.clear()
    owner.ordinals.clear()
    owner.agents.clear()
    owner.agentModes.clear()
  }

  private alive(owner: WindowPages, page: Page): boolean {
    return !owner.disposed && !owner.win.isDestroyed() && !owner.win.webContents.isDestroyed() && !page.disposed && !!liveContents(page.view)
  }

  private push(owner: WindowPages, page: Page, focused = false): void {
    if (!this.alive(owner, page)) return
    const wc = page.view.webContents
    page.state.annotations = owner.annotations.get(page.state.browserId) ?? []
    page.state.canGoBack = wc.navigationHistory.canGoBack()
    page.state.canGoForward = wc.navigationHistory.canGoForward()
    owner.win.webContents.send('browser:state', { ...page.state, ...(focused ? { focused: true } : {}) })
  }

  private picker(owner: WindowPages, page: Page, active: boolean): void {
    page.state.selecting = active
    if (this.alive(owner, page)) page.view.webContents.send(BROWSER_PICKER_CHANNEL, {
      active, documentId: page.state.documentId, options: page.pickerOptions,
      markers: (owner.annotations.get(page.state.browserId) ?? []).map(({ id, ordinal, documentId, element, comment }) => ({
        id, ordinal, documentId, selector: element.selector, comment
      }))
    })
  }

  private layout(owner: WindowPages, page: Page): void {
    if (!this.alive(owner, page)) return
    if (!page.bounds) {
      page.devtoolsDragging = false
      page.devtoolsTop = undefined
      page.devtoolsPageHeight = undefined
      this.syncDevtoolsPageEdge(owner, page)
      // Hiding a focused native WebContentsView drops keyboard input into a black hole unless returned to the host.
      this.restoreHostFocus(owner, liveContents(page.view))
      if (page.devtools) this.restoreHostFocus(owner, liveContents(page.devtools))
      page.clip?.setVisible(false)
      page.view.setVisible(false)
      page.devtools?.setVisible(false)
      return
    }
    const visible = !page.bounds.occluded
    // Hide before resizing/reparenting; an overlay must never expose a native frame above itself.
    if (!visible) {
      this.restoreHostFocus(owner, liveContents(page.view))
      if (page.devtools) this.restoreHostFocus(owner, liveContents(page.devtools))
      page.clip?.setVisible(false)
      page.view.setVisible(false)
      page.devtools?.setVisible(false)
    }
    const [width, height] = owner.win.getContentSize()
    const zoom = owner.win.webContents.getZoomFactor()
    const bounds = browserDipBounds(page.bounds, zoom, width, height)
    // The renderer decides the docked DevTools height; the page keeps the rest.
    const dock = page.devtools && page.bounds.devtools
    const tools = dock ? Math.min(Math.round(dock.height * zoom), bounds.height) : 0
    const pageHeight = bounds.height - tools
    const bottom = dock ? page.devtools! : page.view
    const bottomHeight = dock ? tools : bounds.height
    const left = Math.min(Math.round((page.bounds.bottomLeftRadius ?? 0) * zoom), Math.floor(bounds.width / 2), Math.floor(bottomHeight / 2))
    const right = Math.min(Math.round((page.bounds.bottomRightRadius ?? 0) * zoom), Math.floor(bounds.width / 2), Math.floor(bottomHeight / 2))
    const radius = Math.max(left, right)
    if (radius > 0 && !page.clip) {
      const clip = this.createClip()
      // Electron's zero-blur setter creates a transparent compositor layer. Without a layer,
      // View.setBorderRadius only clips ordinary paint, not child WebContentsView layers.
      clip.setBackgroundBlur(0)
      owner.win.contentView.addChildView(clip)
      page.clip = clip
    }
    if (radius === 0 && page.clip) {
      // A zero-radius clip keeps its compositor layer but paints none of its children, which blanked
      // split panes that no longer touch the panel's rounded corners. Square panes go back unclipped.
      const clip = page.clip
      page.clip = undefined
      this.unclip(owner, page, clip)
      owner.win.contentView.removeChildView(clip)
    }
    // Only the bottom view meets the rounded corners. The clip reaches one radius above it, and that
    // transparent strip still paints and takes clicks, so the page is raised above the clip.
    if (page.clip && page.clipped !== bottom) {
      this.unclip(owner, page, page.clip)
      owner.win.contentView.removeChildView(bottom)
      page.clip.addChildView(bottom)
      page.clipped = bottom
      if (bottom !== page.view) owner.win.contentView.addChildView(page.view)
    }
    // Move the upper corners above the clipped view; extend square split-pane edges past the clip.
    const bottomY = bounds.y + bounds.height - bottomHeight
    const resizeable = visible && dock && bounds.width > 0 && tools > 0 && pageHeight > 0
    if (!resizeable) page.devtoolsDragging = false
    page.devtoolsTop = resizeable ? bottomY : undefined
    page.devtoolsPageHeight = resizeable ? pageHeight : undefined
    const offsetX = page.clip && !left ? radius : 0
    const offsetY = page.clip ? radius : 0
    if (page.clip) {
      page.clip.setBounds({
        x: bounds.x - offsetX, y: bottomY - offsetY,
        width: bounds.width + offsetX + (!right ? radius : 0), height: bottomHeight + offsetY
      })
      page.clip.setBorderRadius(radius)
      page.clip.setVisible(visible && bounds.width > 0 && bottomHeight > 0)
    }
    const at = (y: number, h: number, clipped: boolean) => clipped
      ? { x: offsetX, y: offsetY, width: bounds.width, height: h }
      : { x: bounds.x, y, width: bounds.width, height: h }
    const pageVisible = visible && bounds.width > 0 && pageHeight > 0
    if (visible && !pageVisible) this.restoreHostFocus(owner, liveContents(page.view))
    page.view.setBounds(at(bounds.y, pageHeight, page.clipped === page.view))
    page.view.setVisible(pageVisible)
    if (pageVisible && page.focusOnShow) {
      page.focusOnShow = false
      if (owner.win.isFocused()) {
        page.view.webContents.focus()
      }
    }
    if (page.devtools) {
      const toolsVisible = visible && bounds.width > 0 && tools > 0
      if (visible && !toolsVisible) this.restoreHostFocus(owner, liveContents(page.devtools))
      page.devtools.setBounds(at(bottomY, tools, page.clipped === page.devtools))
      page.devtools.setVisible(toolsVisible)
    }
    this.syncDevtoolsPageEdge(owner, page)
  }

  /** The guest owns its transparent cursor surface; sizes cross IPC in the page's CSS pixels. */
  private syncDevtoolsPageEdge(owner: WindowPages, page: Page, force = false): void {
    if (!this.alive(owner, page)) return
    const contents = page.view.webContents
    const height = page.devtoolsPageHeight === undefined ? 0 : DEVTOOLS_PAGE_EDGE / contents.getZoomFactor()
    if (height === 0 && page.devtoolsPageEdgeCss === undefined) return
    if (!force && page.devtoolsPageEdgeCss === height) return
    contents.send(BROWSER_DEVTOOLS_PAGE_EDGE_CHANNEL, height)
    page.devtoolsPageEdgeCss = height
  }

  /** Returns the clipped view, if any, to the window. */
  private unclip(owner: WindowPages, page: Page, clip: View): void {
    if (!page.clipped) return
    clip.removeChildView(page.clipped)
    owner.win.contentView.addChildView(page.clipped)
    page.clipped = undefined
  }

  /** Removes a page's own view from whichever parent holds it. */
  private removeView(owner: WindowPages, page: Page, view: WebContentsView): void {
    if (page.clip && page.clipped === view) {
      page.clip.removeChildView(view)
      page.clipped = undefined
    } else {
      owner.win.contentView.removeChildView(view)
    }
  }

  private restoreHostFocus(owner: WindowPages, contents: Electron.WebContents | null): void {
    if (!owner.win.isDestroyed() && owner.win.isFocused() && !owner.win.webContents.isDestroyed() && contents?.isFocused()) {
      owner.win.webContents.focus()
    }
  }

  private detachDevTools(owner: WindowPages, page: Page): void {
    const devtools = page.devtools
    if (!devtools) return
    this.restoreHostFocus(owner, liveContents(devtools))
    page.devtoolsDragging = false
    page.devtools = undefined
    page.state.devtools = false
    if (!owner.win.isDestroyed()) this.removeView(owner, page, devtools)
    liveContents(devtools)?.close({ waitForBeforeUnload: false })
  }

  private dispose(owner: WindowPages, page: Page): void {
    if (page.disposed) return
    page.disposed = true
    this.releaseAgentDebugger(page)
    page.disposeDownloads?.()
    cancelUploads(page, 'Browser page closed; upload approval cancelled')
    // Removing a focused native view does not return keyboard input to the host renderer.
    this.restoreHostFocus(owner, liveContents(page.view))
    page.network.dispose()
    page.networkCapture?.dispose()
    this.detachDevTools(owner, page)
    if (!owner.win.isDestroyed()) {
      this.removeView(owner, page, page.view)
      if (page.clip) owner.win.contentView.removeChildView(page.clip)
    }
    liveContents(page.view)?.close({ waitForBeforeUnload: false })
  }

  private page(win: BrowserWindow, browserId: string, create = true, popup?: { contents: Electron.WebContents; sourceId: string }): { owner: WindowPages; page: Page | undefined } {
    const owner = this.owner(win)
    let page = owner.pages.get(browserId)
    if (page && (page.disposed || !liveContents(page.view))) {
      this.dispose(owner, page)
      owner.pages.delete(browserId)
      page = undefined
    }
    if (!page && create) {
      if (owner.pages.size >= 4) {
        const candidate = [...owner.pages.entries()].filter(([id, p]) => id !== popup?.sourceId && !p.bounds && !this.pinned(owner, id)).sort((a, b) => a[1].used - b[1].used)[0]
        if (!candidate) throw new Error('No hidden browser preview to evict')
        this.dispose(owner, candidate[1])
        owner.pages.delete(candidate[0])
      }
      const view = this.createView('page', popup?.contents)
      const agentSessionId = owner.agents.get(browserId) ?? null
      const agentControlMode = agentSessionId ? (owner.agentModes.get(browserId) ?? 'agent') : undefined
      page = {
        view, state: { ...emptyBrowserState(browserId), url: owner.urls.get(browserId) ?? '', documentId: randomUUID(), agentSessionId, ...(agentControlMode ? { agentControlMode } : {}), ...(agentSessionId ? { agentActive: true } : {}) },
        popup: !!popup, awaitingPopup: !!popup,
        agentOverlayVisible: !!agentSessionId,
        bounds: null, used: ++this.clock, disposed: false, console: [], network: attachBrowserNetwork(view.webContents), pendingUploads: new Set(), popups: []
      }
      owner.pages.set(browserId, page)
      secureSession(view.webContents.session)
      view.setBounds(AGENT_VIEWPORT)
      view.setVisible(false)
      if (agentSessionId) view.webContents.setBackgroundThrottling(false)
      this.bind(owner, page)
      win.contentView.addChildView(view)
    }
    if (page) page.used = ++this.clock
    return { owner, page }
  }

  private bindHostShortcuts(owner: WindowPages, page: Page, contents: Electron.WebContents): void {
    // Guest events never reach App's keydown listener. Only Pig's shortcuts cross this boundary;
    // editing and page shortcuts remain with the focused guest.
    contents.on('before-input-event', (event, input) => {
      if (!this.alive(owner, page) || contents.isDestroyed()) return
      if (input.type !== 'keyDown' || input.isComposing) return
      const mac = process.platform === 'darwin'
      const accelerator = strokeToAccelerator({ code: input.code, meta: input.meta, ctrl: input.control, alt: input.alt, shift: input.shift }, mac)
      const action = findShortcut(hostShortcutBindings(), accelerator, HOST_SHORTCUT_ACTIONS)
      if (!action) return
      event.preventDefault()
      if (input.isAutoRepeat) return
      // The page's own tab, not whichever one the window considers active.
      if (action === 'tab.close') owner.win.webContents.send(BROWSER_CLOSE_TAB_CHANNEL, page.state.browserId)
      else owner.win.webContents.send(BROWSER_SHORTCUT_CHANNEL, action)
    })
  }

  /**
   * The page and DevTools touch with no gap; both native views lend a few pixels to the resize edge.
   * The shared drag stays anchored across their coordinates and layout changes. Electron's mouse
   * events carry no button-state modifiers, so only mouseUp ends a drag.
   */
  private bindDevtoolsResize(owner: WindowPages, page: Page, contents: Electron.WebContents): void {
    let dragOffset = 0
    let cursorZoom: number | undefined
    let cursorRevision = 0
    let cursorCssKey: string | undefined
    const syncCursor = () => {
      const zoom = contents.getZoomFactor()
      if (zoom === cursorZoom) return
      cursorZoom = zoom
      const revision = cursorRevision
      // Mouse coordinates are DIP, but the injected CSS uses DevTools' own zoomed CSS pixels.
      contents.insertCSS(`html::after { content: ''; position: fixed; inset: 0 0 auto; height: ${DEVTOOLS_EDGE / zoom}px; cursor: row-resize; z-index: 2147483647 }`)
        .then((key) => {
          if (contents.isDestroyed() || revision !== cursorRevision) return
          if (zoom !== cursorZoom) return contents.removeInsertedCSS(key)
          const previous = cursorCssKey
          cursorCssKey = key
          if (previous) return contents.removeInsertedCSS(previous)
          return undefined
        })
        .catch((error: unknown) => {
          if (revision === cursorRevision && zoom === cursorZoom) cursorZoom = undefined
          console.error('DevTools resize edge failed:', error)
        })
    }
    contents.on('dom-ready', () => {
      cursorRevision++
      cursorZoom = undefined
      cursorCssKey = undefined
      syncCursor()
    })
    const onMouse = (event: Electron.Event, mouse: Electron.MouseInputEvent, fromPage: boolean) => {
      if (!this.alive(owner, page) || page.devtools?.webContents !== contents ||
        page.devtoolsTop === undefined || page.devtoolsPageHeight === undefined) {
        page.devtoolsDragging = false
        return
      }
      if (fromPage) this.syncDevtoolsPageEdge(owner, page)
      else syncCursor()
      const relativeY = fromPage ? mouse.y - page.devtoolsPageHeight : mouse.y
      const inEdge = fromPage ? !page.devtoolsPageEdgeBlocked && relativeY >= -DEVTOOLS_PAGE_EDGE && relativeY < 0 : relativeY >= 0 && relativeY < DEVTOOLS_EDGE
      if (!page.devtoolsDragging && mouse.type === 'mouseDown' && mouse.button === 'left' && inEdge) {
        page.devtoolsDragging = true
        dragOffset = relativeY
      } else if (!page.devtoolsDragging) return
      event.preventDefault()
      if (mouse.type === 'mouseUp') page.devtoolsDragging = false
      if (mouse.type !== 'mouseMove') return
      const zoom = owner.win.webContents.getZoomFactor()
      owner.win.webContents.send(BROWSER_DEVTOOLS_RESIZE_CHANNEL, page.state.browserId, (page.devtoolsTop + relativeY - dragOffset) / zoom)
    }
    const pageContents = page.view.webContents
    const onPageMouse = (event: Electron.Event, mouse: Electron.MouseInputEvent) => onMouse(event, mouse, true)
    pageContents.on('before-mouse-event', onPageMouse)
    contents.on('before-mouse-event', (event, mouse) => onMouse(event, mouse, false))
    contents.once('destroyed', () => { pageContents.off('before-mouse-event', onPageMouse) })
  }

  private bind(owner: WindowPages, page: Page): void {
    const wc = page.view.webContents
    this.bindHostShortcuts(owner, page, wc)
    page.disposeDownloads = registerBrowserDownloads(wc, {
      isAlive: () => this.alive(owner, page),
      errorMessage: t('browser.downloadFailed'),
      report: error => { page.state.error = error; this.push(owner, page) }
    })
    wc.setWindowOpenHandler(details => {
      if (!this.popupOptions || !this.alive(owner, page) ||
        !(isBrowserUrl(details.url) || details.url === 'about:blank')) return { action: 'deny' }
      if (owner.pages.size >= 4 && ![...owner.pages].some(([id, candidate]) =>
        candidate !== page && !candidate.bounds && !this.pinned(owner, id))) {
        page.state.error = t('browser.popupLimit')
        this.push(owner, page)
        return { action: 'deny' }
      }
      return {
        action: 'allow', outlivesOpener: true,
        overrideBrowserWindowOptions: { webPreferences: this.popupOptions.webPreferences },
        createWindow: options => {
          if (!this.alive(owner, page)) throw new Error('Browser popup source is closed')
          const id = `browser:${randomUUID()}`
          // Electron 44 has already created the guest; returning a different WebContents is rejected.
          const contents = (options as Electron.BrowserWindowConstructorOptions & { webContents: Electron.WebContents }).webContents
          if (!contents || contents.isDestroyed()) throw new Error('Browser popup guest is unavailable')
          const popup = this.page(owner.win, id, true, { contents, sourceId: page.state.browserId }).page!
          popup.state.url = details.url
          if (isBrowserUrl(details.url)) owner.urls.set(id, details.url)
          try {
            this.popupOptions!.opened(owner.win, page.state.browserId, id,
              details.disposition === 'background-tab' || !owner.win.isFocused() || !page.view.getVisible())
          } catch (error) {
            this.close(owner.win, id)
            throw error
          }
          page.popups.push({ seq: ++this.popupSeq, browserId: id, url: details.url })
          if (page.popups.length > 20) page.popups.splice(0, page.popups.length - 20)
          return popup.view.webContents
        }
      }
    })
    owner.focus.register(wc, () => this.alive(owner, page) && page.view.getVisible(), () => {
      this.push(owner, page, owner.win.isFocused())
    })
    // Also fires when the user closes DevTools from their own toolbar.
    wc.on('devtools-closed', () => {
      if (!page.devtools) return
      this.detachDevTools(owner, page)
      this.layout(owner, page)
      this.push(owner, page)
    })
    wc.on('dom-ready', () => {
      if (!wc.isDestroyed()) {
        void wc.insertCSS(BROWSER_SCROLLBAR_CSS, { cssOrigin: 'user' }).catch(() => {})
      }
      this.picker(owner, page, page.state.selecting)
      this.syncDevtoolsPageEdge(owner, page, true)
      if (this.isAgentOverlayActive(owner, page)) this.pushAgentOverlay(owner, page)
    })
    const allowedNavigation = (url: string) => isBrowserUrl(url) || (page.popup && url === 'about:blank')
    wc.on('will-frame-navigate', event => {
      if (!allowedNavigation(event.url)) event.preventDefault()
    })
    wc.on('will-navigate', (event, url) => {
      if (!allowedNavigation(url)) event.preventDefault()
    })
    wc.on('will-redirect', (event, url) => {
      if (!allowedNavigation(url)) event.preventDefault()
    })
    wc.on('will-attach-webview', event => event.preventDefault())
    wc.on('console-message', (event) => {
      page.console.push({ level: event.level, message: event.message.slice(0, 2000), source: `${event.sourceId}:${event.lineNumber}` })
      if (page.console.length > CONSOLE_LIMIT) page.console.splice(0, page.console.length - CONSOLE_LIMIT)
    })
    wc.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
      if (!isMainFrame) return
      page.agentScreenshotId = undefined
      cancelUploads(page, 'Browser page changed; upload approval cancelled')
      if (!inPlace) {
        page.devtoolsDragging = false
        page.devtoolsPageEdgeBlocked = false
        page.console = []
        page.network.clear()
        page.agentOverlay = this.isAgentOverlayActive(owner, page)
          ? { label: owner.agentModes.get(page.state.browserId) === 'user' ? t('browser.agentOverlayBrowsing') : t('browser.agentActionNavigating') }
          : undefined
      }
      this.picker(owner, page, false)
      page.state.documentId = randomUUID()
      page.annotationLimitReached = false
      page.state.error = null
      page.state.certificate = null
      this.push(owner, page)
    })
    // Chromium shows no interstitial here: without a handler every bad certificate is rejected.
    // Only an exact host + certificate the user allowed passes; subresources are never prompted.
    wc.on('certificate-error', (event, url, error, certificate, callback, isMainFrame) => {
      event.preventDefault()
      const host = new URL(url).host
      if (this.trustedCertificates.has(certificateKey(host, certificate.fingerprint))) {
        callback(true)
        return
      }
      callback(false)
      if (!isMainFrame || !this.alive(owner, page)) return
      page.state.certificate = {
        url, host, error, issuer: certificate.issuerName, subject: certificate.subjectName,
        validExpiry: certificate.validExpiry, fingerprint: certificate.fingerprint
      }
      this.push(owner, page)
    })
    wc.on('did-start-loading', () => { page.state.loading = true; this.push(owner, page) })
    wc.on('did-stop-loading', () => {
      page.state.loading = false
      if (this.isAgentOverlayActive(owner, page) && page.agentOverlay?.label === t('browser.agentActionNavigating')) {
        page.agentOverlay = { ...page.agentOverlay, label: t('browser.agentOverlayBrowsing') }
        this.pushAgentOverlay(owner, page)
      }
      this.push(owner, page)
    })
    wc.on('did-navigate', (_event, url, status) => {
      cancelUploads(page, 'Browser page changed; upload approval cancelled')
      page.state.url = url
      if (isBrowserUrl(url)) {
        owner.urls.set(page.state.browserId, url)
        this.onCommit(page.state.browserId, url)
        this.events?.commit(page.state.browserId, url, status ?? 0)
      } else {
        owner.urls.delete(page.state.browserId)
        this.onCommit(page.state.browserId, null)
      }
      this.syncDevtoolsPageEdge(owner, page, true)
      this.push(owner, page)
    })
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) {
        page.agentScreenshotId = undefined
        cancelUploads(page, 'Browser page changed; upload approval cancelled')
        page.state.url = url
        if (isBrowserUrl(url)) {
          owner.urls.set(page.state.browserId, url)
          this.onCommit(page.state.browserId, url)
          this.events?.commit(page.state.browserId, url, null)
        } else {
          owner.urls.delete(page.state.browserId)
          this.onCommit(page.state.browserId, null)
        }
        this.push(owner, page)
      }
    })
    wc.on('page-title-updated', (_event, title) => {
      page.state.title = title
      this.events?.title(page.state.browserId, page.state.url, title)
      this.push(owner, page)
    })
    wc.on('page-favicon-updated', (_event, icons) => {
      if (page.state.url) this.events?.icon?.(page.state.browserId, page.state.url, icons)
    })
    wc.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return // Superseded navigations are not page errors.
      page.annotationLimitReached = false
      page.state.error = description
      page.state.loading = false
      this.picker(owner, page, false)
      this.push(owner, page)
    })
    wc.on('render-process-gone', (_event, details) => {
      this.releaseAgentDebugger(page)
      cancelUploads(page, 'Browser page closed; upload approval cancelled')
      page.state.loading = false
      page.annotationLimitReached = false
      page.state.error = `Browser process exited: ${details.reason}`
      this.picker(owner, page, false)
      this.push(owner, page)
    })
    wc.on('ipc-message', (event, channel, ...args) => this.guestMessage(owner, page, event, channel, args[0]))
    wc.once('destroyed', () => {
      if (page.disposed) return
      if (page.popup && !owner.disposed && !owner.win.isDestroyed() && !owner.win.webContents.isDestroyed()) {
        this.popupOptions!.closed(owner.win, page.state.browserId)
        return
      }
      page.state.loading = false
      page.state.selecting = false
      page.state.error = 'Browser page was destroyed'
      if (!owner.disposed && !owner.win.isDestroyed() && !owner.win.webContents.isDestroyed()) {
        owner.win.webContents.send('browser:state', { ...page.state })
      }
      this.dispose(owner, page)
      owner.pages.delete(page.state.browserId)
    })
  }

  private guestMessage(owner: WindowPages, page: Page, event: IpcMainEvent, channel: string, payload: unknown): void {
    if (!this.alive(owner, page) || event.sender !== page.view.webContents || event.senderFrame !== page.view.webContents.mainFrame) return
    if (!payload || typeof payload !== 'object' || (payload as { documentId?: unknown }).documentId !== page.state.documentId) return
    if (channel === BROWSER_AGENT_TAKEOVER_CHANNEL) {
      const sessionId = page.state.agentSessionId
      if (!sessionId) return
      const action = (payload as { action?: unknown }).action ?? 'takeover'
      if (action === 'takeover') {
        this.setAgentControlMode(owner.win, page.state.browserId, 'user')
      } else if (action === 'return') {
        this.setAgentControlMode(owner.win, page.state.browserId, 'agent')
        owner.win.webContents.send(BROWSER_AGENT_TAKEOVER_CHANNEL, { browserId: page.state.browserId, action: 'return', sessionId })
      } else if (action === 'stop') {
        owner.win.webContents.send(BROWSER_AGENT_TAKEOVER_CHANNEL, { browserId: page.state.browserId, action: 'stop', sessionId })
      }
      return
    }
    if (channel === BROWSER_DEVTOOLS_PAGE_EDGE_STATE_CHANNEL) {
      const { blocked } = payload as { blocked?: unknown }
      if (typeof blocked !== 'boolean') return
      page.devtoolsPageEdgeBlocked = blocked
      if (blocked) page.devtoolsDragging = false
      return
    }
    if (channel === BROWSER_SELECTION_CHANNEL) {
      const { element, comment } = payload as { element?: unknown; comment?: unknown }
      if (!page.state.selecting || !isBrowserElement(element) || typeof comment !== 'string' || comment.length > 4000) return
      const existing = owner.annotations.get(page.state.browserId) ?? []
      if (existing.length >= 100) {
        page.annotationLimitReached = true
        page.state.error = 'Too many browser annotations. Send or clear the existing markers before adding more.'
        this.picker(owner, page, false)
        this.push(owner, page)
        return
      }
      const ordinal = (owner.ordinals.get(page.state.browserId) ?? 0) + 1
      const annotation: BrowserAnnotation = {
        id: randomUUID(), browserId: page.state.browserId, documentId: page.state.documentId,
        url: page.state.url, title: page.state.title, capturedAt: Date.now(), element,
        ordinal, comment: comment.trim()
      }
      owner.ordinals.set(page.state.browserId, ordinal)
      owner.annotations.set(page.state.browserId, [...existing, annotation])
      this.picker(owner, page, true)
      this.push(owner, page)
      owner.win.webContents.send('browser:selection', annotation)
    } else if (channel === BROWSER_MARKER_REMOVE_CHANNEL) {
      const id = (payload as { id?: unknown }).id
      if (typeof id !== 'string') return
      const annotation = owner.annotations.get(page.state.browserId)?.find((item) => item.id === id && item.documentId === page.state.documentId)
      if (annotation) this.removeAnnotations(owner.win, page.state.browserId, [id])
    } else if (channel === BROWSER_MARKER_UPDATE_CHANNEL) {
      const { id, comment } = payload as { id?: unknown; comment?: unknown }
      if (typeof id !== 'string' || typeof comment !== 'string' || comment.length > 4000) return
      const existing = owner.annotations.get(page.state.browserId) ?? []
      if (!existing.some((item) => item.id === id && item.documentId === page.state.documentId)) return
      owner.annotations.set(page.state.browserId, existing.map((item) => item.id === id ? { ...item, comment: comment.trim() } : item))
      this.picker(owner, page, page.state.selecting)
      this.push(owner, page)
    } else if (channel === BROWSER_PICKER_CANCEL_CHANNEL) {
      this.picker(owner, page, false)
      this.push(owner, page)
    }
  }

  /** A restored tab starts from its saved page without a native view; showing it loads the page. */
  retainUrl(win: BrowserWindow, id: string, url: string): void {
    const owner = this.owner(win)
    if (!owner.pages.has(id) && !owner.urls.has(id)) owner.urls.set(id, url)
  }

  getState(win: BrowserWindow, id: string): BrowserState {
    const { owner, page } = this.page(win, id, false)
    const agentSessionId = owner.agents.get(id) ?? null
    const agentControlMode = agentSessionId ? (owner.agentModes.get(id) ?? 'agent') : undefined
    const agentActive = page ? this.isAgentOverlayActive(owner, page) : !!agentSessionId
    return {
      ...(page?.state ?? { ...emptyBrowserState(id), url: owner.urls.get(id) ?? '', agentSessionId, ...(agentControlMode ? { agentControlMode } : {}), ...(agentActive ? { agentActive: true } : {}) }),
      annotations: [...(owner.annotations.get(id) ?? [])]
    }
  }

  async navigate(win: BrowserWindow, id: string, input: unknown, background = false): Promise<void> {
    const url = normalizeBrowserUrl(input)
    const { owner, page } = this.page(win, id)
    if (!page) return
    owner.urls.set(id, url)
    page.state.error = null
    if (background) owner.focus.protect(page.view.webContents)
    try { await page.view.webContents.loadURL(url) } catch (error) {
      if (!this.alive(owner, page)) return
      if ((error as { code?: string }).code === 'ERR_ABORTED') return
      page.state.error = error instanceof Error ? error.message : String(error)
      this.push(owner, page)
      throw error
    }
  }

  /**
   * Hands the keyboard to the page, as Chrome does after opening one from its new-tab page. The control
   * that started the load usually unmounts with the blank page, leaving no useful host focus behind.
   */
  focusPage(win: BrowserWindow, id: string): void {
    const { owner, page } = this.page(win, id, false)
    if (!page || !win.isFocused()) return
    owner.focus.userIntent(page.view.webContents)
    page.focusOnShow = true
    this.layout(owner, page)
  }

  blurPage(win: BrowserWindow, id: string): void {
    const { owner, page } = this.page(win, id, false)
    if (!page) return
    page.focusOnShow = false
    this.restoreHostFocus(owner, liveContents(page.view))
    if (page.devtools) this.restoreHostFocus(owner, liveContents(page.devtools))
  }

  allowFocus(win: BrowserWindow, id: string): void {
    const { owner, page } = this.page(win, id, false)
    if (page) owner.focus.userIntent(page.view.webContents)
  }

  history(win: BrowserWindow, id: string, action: 'back' | 'forward' | 'reload', background = false): void {
    const { owner, page } = this.page(win, id, false)
    if (!page) return
    if (background) owner.focus.protect(page.view.webContents)
    const wc = page.view.webContents
    if (action === 'reload') { if (isBrowserUrl(wc.getURL())) wc.reload() }
    else if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
    else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
  }

  setBounds(win: BrowserWindow, id: string, bounds: BrowserBounds | null): void {
    if (bounds !== null) validateBounds(bounds)
    const retained = this.page(win, id, false)
    const restoreUrl = !retained.page && bounds !== null ? retained.owner.urls.get(id) : undefined
    const { owner, page } = bounds === null ? retained : this.page(win, id)
    if (!page) return
    page.bounds = bounds
    if (!bounds || bounds.occluded) this.picker(owner, page, false)
    this.layout(owner, page)
    this.push(owner, page)
    if (restoreUrl) this.restorePage(win, id, restoreUrl)
  }

  private restorePage(win: BrowserWindow, id: string, url: string): void {
    // Restoration must not block UI bounds or control changes on network IO. navigate publishes
    // failures as browser state; this background-entry boundary also reports them to the main log.
    void this.navigate(win, id, url).catch(error => console.error('Browser preview restoration failed:', error))
  }

  setSelecting(win: BrowserWindow, id: string, selecting: boolean, options?: BrowserPickerOptions): void {
    if (typeof selecting !== 'boolean') throw new Error('Invalid selecting flag')
    if (options !== undefined) validatePickerOptions(options)
    const { owner, page } = this.page(win, id, false)
    if (!page) { if (selecting) throw new Error('No browser page'); return }
    if (selecting && (!page.bounds || page.bounds.occluded || page.state.loading || page.state.error || !isBrowserUrl(page.state.url))) throw new Error('Browser page is not ready')
    if (options) page.pickerOptions = options
    this.picker(owner, page, selecting)
    if (options && this.isAgentOverlayActive(owner, page)) this.pushAgentOverlay(owner, page)
    this.push(owner, page)
  }

  removeAnnotations(win: BrowserWindow, id: string, ids: string[]): void {
    if (!Array.isArray(ids) || ids.length > 100 || ids.some(value => typeof value !== 'string' || value.length > 128)) throw new Error('Invalid annotation ids')
    const { owner, page } = this.page(win, id, false)
    const remove = new Set(ids)
    owner.annotations.set(id, (owner.annotations.get(id) ?? []).filter(item => !remove.has(item.id)))
    if (page) {
      if (page.annotationLimitReached && (owner.annotations.get(id)?.length ?? 0) < 100) {
        page.annotationLimitReached = false
        page.state.error = null
      }
      this.picker(owner, page, page.state.selecting)
      this.push(owner, page)
    } else {
      win.webContents.send('browser:state', this.getState(win, id))
    }
  }

  async capture(win: BrowserWindow, id: string, sessionId?: string): Promise<BrowserScreenshot & { screenshotId?: string; viewport?: { width: number; height: number } }> {
    const { owner, page } = this.page(win, id, false)
    if (!page || page.state.loading || page.view.webContents.isLoading() || page.state.error || !isBrowserUrl(page.state.url)) throw new Error('Browser page is not ready')
    const documentId = page.state.documentId
    const screenshotId = sessionId ? randomUUID() : undefined
    const assertCurrent = sessionId ? this.agentPage(win, id, sessionId).assertCurrent : () => {}
    const check = () => {
      assertCurrent()
      if (screenshotId !== page.agentScreenshotId) throw new Error('Screenshot invalidated during capture; take a new browser_screenshot')
    }
    let pinned: BrowserPinnedViewport | undefined
    if (screenshotId) {
      page.agentScreenshotId = screenshotId
      this.keepAgentDebugger(page)
      await withBrowserDebugger(page.view.webContents, api => this.prepareAgentPage(page, api, check))
      check()
      pinned = await executeBrowserScript<BrowserPinnedViewport>(page.view.webContents, AGENT_WORLD_ID, `(${pinBrowserScreenshot.toString()})(${JSON.stringify(screenshotId)})`)
      check()
    }
    const data = await this.withoutAgentOverlay(owner, page, async () => {
      if (page.view.getVisible()) {
        const image = await page.view.webContents.capturePage()
        if (image.isEmpty()) throw new Error('Browser screenshot is empty')
        const width = Math.round(pinned?.width ?? 0)
        const height = Math.round(pinned?.height ?? 0)
        const dpr = pinned?.dpr ?? 1
        const scaled = screenshotId && width > 0 && height > 0 && typeof image.resize === 'function' &&
          (dpr > 1 || (typeof image.getSize === 'function' && (image.getSize().width !== width || image.getSize().height !== height)))
          ? image.resize({ width, height, quality: 'good' })
          : image
        return scaled.toPNG().toString('base64')
      }
      const clip = screenshotId && pinned && pinned.width > 0 && pinned.height > 0 && (pinned.dpr ?? 1) > 1
        ? { x: pinned.scrollX ?? 0, y: pinned.scrollY ?? 0, width: pinned.width, height: pinned.height, scale: 1 / pinned.dpr }
        : undefined
      return captureHiddenPage(page.view.webContents, clip)
    })
    if (!this.alive(owner, page) || documentId !== page.state.documentId || page.state.loading) throw new Error('Browser page changed during capture')
    if (screenshotId) {
      const viewport = await executeBrowserScript<BrowserPinnedViewport>(page.view.webContents, AGENT_WORLD_ID,
        `(${pinBrowserScreenshot.toString()})(${JSON.stringify(screenshotId)}, true)`)
      check()
      return { mimeType: 'image/png', data, screenshotId, viewport: { width: viewport.width, height: viewport.height } }
    }
    return { mimeType: 'image/png', data }
  }

  async snapshot(win: BrowserWindow, id: string): Promise<BrowserFrame | null> {
    const { owner, page } = this.page(win, id, false)
    if (!page || page.state.error || !isBrowserUrl(page.state.url)) return null
    if (!page.view.getVisible()) {
      if (!page.bounds?.occluded) return null
      const tools = page.bounds.devtools && page.devtools
      const [image, toolsImage] = await Promise.all([
        captureHiddenPage(page.view.webContents),
        tools ? captureHiddenPage(tools.webContents) : undefined
      ])
      if (!this.alive(owner, page) || (tools && page.devtools !== tools)) return null
      return { page: `data:image/png;base64,${image}`, devtools: toolsImage ? `data:image/png;base64,${toolsImage}` : null }
    }
    const tools = page.devtools?.getVisible() ? page.devtools : undefined
    const [image, toolsImage] = await Promise.all([
      page.view.webContents.capturePage(),
      tools?.webContents.capturePage()
    ])
    if (!this.alive(owner, page) || (tools && page.devtools !== tools) || image.isEmpty()) return null
    if (toolsImage?.isEmpty()) throw new Error('Browser DevTools snapshot is empty')
    return {
      page: `data:image/jpeg;base64,${image.toJPEG(85).toString('base64')}`,
      devtools: toolsImage ? `data:image/jpeg;base64,${toolsImage.toJPEG(85).toString('base64')}` : null
    }
  }

  /** Trusts the certificate the page just rejected, for its host only, and loads the page again. */
  async allowCertificate(win: BrowserWindow, id: string, fingerprint: unknown): Promise<void> {
    const { page } = this.page(win, id, false)
    const certificate = page?.state.certificate
    if (!certificate || typeof fingerprint !== 'string' || fingerprint !== certificate.fingerprint) {
      throw new Error('The certificate to allow is no longer the one this page rejected')
    }
    this.trustedCertificates.add(certificateKey(certificate.host, certificate.fingerprint))
    await this.navigate(win, id, certificate.url)
  }

  /** Toggles DevTools docked inside the pane instead of a separate window. */
  inspect(win: BrowserWindow, id: string): void {
    const { owner, page } = this.page(win, id, false)
    if (!page || !isBrowserUrl(page.state.url)) throw new Error('Browser page is not ready')
    const wc = page.view.webContents
    if (page.devtools) {
      if (wc.isDevToolsOpened()) wc.closeDevTools()
      this.detachDevTools(owner, page)
    } else {
      const devtools = this.createView('devtools')
      owner.focus.register(devtools.webContents, () => this.alive(owner, page) && devtools.getVisible())
      devtools.setVisible(false)
      owner.win.contentView.addChildView(devtools)
      page.devtools = devtools
      page.state.devtools = true
      this.bindHostShortcuts(owner, page, devtools.webContents)
      this.bindDevtoolsResize(owner, page, devtools.webContents)
      // DevTools can still end on their own (a crash or reload); the page then emits devtools-closed.
      devtools.webContents.once('destroyed', () => {
        if (page.devtools !== devtools) return
        this.detachDevTools(owner, page)
        this.layout(owner, page)
        this.push(owner, page)
      })
      // The target must be set before opening and must be a fresh, never-navigated WebContents.
      // With an external target Electron does not move views. A docked mode would make the frontend
      // reserve its own blank area for the page, so it opens detached; the toolbar toggle closes it.
      wc.setDevToolsWebContents(devtools.webContents)
      wc.openDevTools({ mode: 'detach', activate: false })
    }
    this.layout(owner, page)
    this.push(owner, page)
  }

  acceptPopup(win: BrowserWindow, id: string): BrowserState {
    const { owner, page } = this.page(win, id, false)
    if (!page?.awaitingPopup || !this.alive(owner, page)) throw new Error('Browser popup is no longer available')
    page.awaitingPopup = false
    return this.getState(win, id)
  }

  private pinned(owner: WindowPages, id: string): boolean {
    if (owner.pages.get(id)?.awaitingPopup) return true
    const sessionId = owner.agents.get(id)
    return !!sessionId && this.isAgentLive(sessionId)
  }

  agentOf(win: BrowserWindow, id: string): string | null {
    return this.owner(win).agents.get(id) ?? null
  }

  agentControlMode(win: BrowserWindow, id: string): BrowserAgentControlMode | null {
    const owner = this.owner(win)
    if (!owner.agents.has(id)) return null
    return owner.agentModes.get(id) ?? 'agent'
  }

  /** True when the paired session is actively using this tab or paused in user-takeover mode (not idle). */
  isAgentBusy(win: BrowserWindow, id: string): boolean {
    const { owner, page } = this.page(win, id, false)
    if (!owner.agents.has(id)) return false
    if (!page) return true
    return this.isAgentOverlayActive(owner, page)
  }

  /** Switches a paired tab between active agent control and paused user takeover without dropping the session link. */
  setAgentControlMode(win: BrowserWindow, id: string, mode: BrowserAgentControlMode): void {
    const { owner, page } = this.page(win, id, false)
    if (!owner.agents.has(id)) return
    const previous = owner.agentModes.get(id) ?? 'agent'
    if (previous === mode) return
    owner.agentModes.set(id, mode)
    if (!page) return
    page.agentScreenshotId = undefined
    page.agentRevision = (page.agentRevision ?? 0) + 1
    page.state.agentControlMode = mode
    page.state.agentActive = true
    page.agentOverlayVisible = true
    if (mode === 'user') {
      this.releaseAgentDebugger(page)
      cancelUploads(page, USER_CONTROL_STOP_MESSAGE)
      page.agentOverlay = { label: page.agentOverlay?.label }
      owner.focus.userIntent(page.view.webContents)
    } else {
      page.agentOverlay = { label: t('browser.agentOverlayBrowsing') }
    }
    this.pushAgentOverlay(owner, page)
    this.push(owner, page)
  }

  /** Grants or ends agent control. A controlled page exists even while hidden and keeps running at full speed. */
  setAgent(win: BrowserWindow, id: string, sessionId: string | null): void {
    const retained = this.page(win, id, false)
    const restoreUrl = !retained.page && sessionId !== null ? retained.owner.urls.get(id) : undefined
    const { owner, page } = sessionId === null ? retained : this.page(win, id)
    const previous = owner.agents.get(id) ?? null
    const previousMode = owner.agentModes.get(id)
    if (page && (previous !== sessionId || (sessionId !== null && previousMode !== 'agent'))) {
      page.agentScreenshotId = undefined
      page.agentRevision = (page.agentRevision ?? 0) + 1
      this.releaseAgentDebugger(page)
      cancelUploads(page, 'Browser control was released or transferred; upload approval cancelled')
      page.networkCapture?.dispose()
      page.networkCapture = undefined
      page.agentOverlay = undefined
    }
    if (sessionId) {
      owner.agents.set(id, sessionId)
      owner.agentModes.set(id, 'agent')
    } else {
      owner.agents.delete(id)
      owner.agentModes.delete(id)
    }
    if (!page) return
    const wasActive = !!page.agentOverlayVisible
    page.state.agentSessionId = sessionId
    page.agentOverlayVisible = !!sessionId
    if (sessionId) {
      page.state.agentControlMode = 'agent'
      page.state.agentActive = true
    } else {
      delete page.state.agentControlMode
      delete page.state.agentActive
    }
    page.view.webContents.setBackgroundThrottling(!sessionId)
    if (previous !== sessionId || (sessionId !== null && (previousMode !== 'agent' || !wasActive))) this.pushAgentOverlay(owner, page)
    this.push(owner, page)
    if (restoreUrl) this.restorePage(win, id, restoreUrl)
  }

  /** Ends active in-page overlay and warm CDP lease once the session's run finishes, unless paused in user mode. */
  setAgentIdle(win: BrowserWindow, id: string, sessionId: string): void {
    const { owner, page } = this.page(win, id, false)
    if (!page || owner.agents.get(id) !== sessionId) return
    if (owner.agentModes.get(id) === 'user') return
    this.releaseAgentDebugger(page)
    if (!page.agentOverlayVisible && !page.agentOverlay && !page.state.agentActive) return
    page.agentOverlayVisible = false
    page.agentOverlay = undefined
    delete page.state.agentActive
    this.pushAgentOverlay(owner, page)
    this.push(owner, page)
  }

  /** Updates the in-page status pill text while the agent performs non-pointer work (navigate/snapshot/wait). */
  setAgentActivity(win: BrowserWindow, id: string, sessionId: string, label: string): void {
    const { owner, page } = this.page(win, id, false)
    if (!page || owner.agents.get(id) !== sessionId || owner.agentModes.get(id) === 'user' || !this.alive(owner, page)) return
    const text = label.trim().slice(0, 80)
    if (!text) return
    const becameActive = !page.agentOverlayVisible
    page.agentOverlayVisible = true
    page.state.agentActive = true
    page.agentOverlay = { ...page.agentOverlay, label: text }
    this.pushAgentOverlay(owner, page)
    if (becameActive) this.push(owner, page)
  }

  popupEntries(win: BrowserWindow, id: string): BrowserPopupRecord[] {
    return [...(this.page(win, id, false).page?.popups ?? [])]
  }

  private releaseAgentDebugger(page: Page): void {
    if (page.agentDebuggerTimer) {
      clearTimeout(page.agentDebuggerTimer)
      page.agentDebuggerTimer = undefined
    }
    if (page.agentDebugger) {
      const lease = page.agentDebugger
      page.agentDebugger = undefined
      lease.release()
    }
  }

  private keepAgentDebugger(page: Page): void {
    const contents = liveContents(page.view)
    if (page.disposed || !contents) return
    if (page.agentDebugger && !contents.debugger.isAttached()) this.releaseAgentDebugger(page)
    if (!page.agentDebugger) page.agentDebugger = acquireBrowserDebugger(contents)
    if (page.agentDebuggerTimer) clearTimeout(page.agentDebuggerTimer)
    page.agentDebuggerTimer = setTimeout(() => this.releaseAgentDebugger(page), AGENT_DEBUGGER_IDLE_MS)
    page.agentDebuggerTimer.unref?.()
  }

  private formatAgentActionLabel(request: BrowserInteraction, targetName?: string): string {
    const custom = request.label?.trim()
    if (custom) return custom.slice(0, 80)
    if (request.action === 'click') return targetName ? t('browser.agentActionClickTarget', { target: targetName }) : t('browser.agentActionClick')
    if (request.action === 'hover') return targetName ? t('browser.agentActionHoverTarget', { target: targetName }) : t('browser.agentActionHover')
    if (request.action === 'type') return targetName ? t('browser.agentActionTypeTarget', { target: targetName }) : t('browser.agentActionType')
    if (request.action === 'press') return t('browser.agentActionPress', { key: request.key })
    if (request.action === 'scroll') return t('browser.agentActionScroll')
    return targetName ? t('browser.agentActionSelectTarget', { target: targetName }) : t('browser.agentActionSelect')
  }

  private isAgentOverlayActive(owner: WindowPages, page: Page): boolean {
    if (!page.state.agentSessionId) return false
    const mode = owner.agentModes.get(page.state.browserId) ?? 'agent'
    return mode === 'user' || page.agentOverlayVisible === true
  }

  private pushAgentOverlay(owner: WindowPages, page: Page): void {
    if (!this.alive(owner, page)) return
    const active = this.isAgentOverlayActive(owner, page)
    const mode = active ? (owner.agentModes.get(page.state.browserId) ?? 'agent') : undefined
    const overlay = page.agentOverlay
    const payload: BrowserAgentOverlayState = active ? {
      documentId: page.state.documentId,
      active: true,
      mode,
      ...((page.agentOverlayHidden ?? 0) > 0 ? { hidden: true } : {}),
      label: overlay?.label || t('browser.agentOverlayBrowsing'),
      ...(mode === 'agent' && overlay?.cursor ? { cursor: overlay.cursor } : {}),
      ...(mode === 'agent' && overlay?.target ? { target: overlay.target } : {}),
      ...(mode === 'agent' && overlay?.pulse ? { pulse: overlay.pulse } : {}),
      labels: {
        controlling: t('browser.agentOverlayControlling'),
        userControl: t('browser.agentOverlayUserControl'),
        takeOver: t('browser.agentOverlayTakeOver'),
        returnToAgent: t('browser.agentOverlayReturn'),
        stop: t('browser.agentOverlayStop'),
        browsing: t('browser.agentOverlayBrowsing')
      },
      ...(page.pickerOptions?.theme ? { theme: page.pickerOptions.theme } : {})
    } : { documentId: page.state.documentId, active: false }
    page.view.webContents.send(BROWSER_AGENT_OVERLAY_CHANNEL, payload)
  }

  private async withoutAgentOverlay<T>(owner: WindowPages, page: Page, work: () => Promise<T>): Promise<T> {
    if (!this.isAgentOverlayActive(owner, page)) return work()
    page.agentOverlayHidden = (page.agentOverlayHidden ?? 0) + 1
    this.pushAgentOverlay(owner, page)
    if (page.view.getVisible() && this.alive(owner, page)) {
      await executeBrowserScript(page.view.webContents, AGENT_WORLD_ID, WAIT_FOR_PAINT_SCRIPT).catch(() => {})
    }
    try { return await work() }
    finally {
      page.agentOverlayHidden = Math.max(0, (page.agentOverlayHidden ?? 1) - 1)
      if (this.alive(owner, page) && this.isAgentOverlayActive(owner, page)) this.pushAgentOverlay(owner, page)
    }
  }

  private agentPage(win: BrowserWindow, id: string, sessionId: string, signal?: AbortSignal) {
    const { owner, page } = this.page(win, id, false)
    if (!page) throw new Error('Browser page is not open')
    const documentId = page.state.documentId
    const revision = page.agentRevision
    const assertCurrent = () => {
      signal?.throwIfAborted()
      if (!this.alive(owner, page) || documentId !== page.state.documentId) throw new Error('Browser page changed during interaction')
      if (owner.agents.get(id) === sessionId && owner.agentModes.get(id) === 'user') throw new Error(USER_CONTROL_STOP_MESSAGE)
      if (owner.agents.get(id) !== sessionId || page.agentRevision !== revision) throw new Error('Browser control was released or transferred')
      if (!isBrowserUrl(page.state.url) || page.state.error) throw new Error('Browser page is not ready')
    }
    assertCurrent()
    return { owner, page, assertCurrent }
  }

  private async prepareAgentPage(page: Page, api: Debugger, check: () => void): Promise<void> {
    check()
    const documentId = page.state.documentId
    if (page.inputReadyDocument === documentId) return
    // View visibility does not guarantee a compositor frame (e.g. a minimized owner window).
    // A 1×1 clipped JPEG kicks Chromium's compositor without encoding a full-viewport PNG.
    await primeHiddenFrame(api)
    check()
    await waitForBrowserMotion(page.view.webContents, check, { quietMs: 100, initialQuietMs: 35, intervalMs: 25 })
    check()
    page.inputReadyDocument = documentId
  }

  async interact(win: BrowserWindow, id: string, sessionId: string, request: BrowserInteraction, signal?: AbortSignal): Promise<void> {
    const { owner, page, assertCurrent } = this.agentPage(win, id, sessionId, signal)
    const coordinate = (request.action === 'click' || request.action === 'hover') && request.ref === undefined
    if (coordinate && (!request.screenshotId || request.screenshotId !== page.agentScreenshotId)) throw new Error('Missing or stale screenshot; take a new browser_screenshot')
    // Consume on any interaction: a click, key or scroll can change the screenshot's target.
    page.agentScreenshotId = undefined
    this.keepAgentDebugger(page)
    const onVisual = (visual: BrowserInteractionVisual) => {
      if (!this.alive(owner, page) || owner.agents.get(id) !== sessionId) return
      const seq = (page.agentOverlaySeq ?? 0) + 1
      page.agentOverlaySeq = seq
      const becameActive = !page.agentOverlayVisible
      page.agentOverlayVisible = true
      page.state.agentActive = true
      page.agentOverlay = {
        label: this.formatAgentActionLabel(request, visual.targetName),
        cursor: { x: visual.x, y: visual.y },
        target: visual.target,
        pulse: { seq, kind: request.action }
      }
      this.pushAgentOverlay(owner, page)
      if (becameActive) this.push(owner, page)
    }
    await interactWithPage(page.view.webContents, request, signal, assertCurrent,
      api => this.prepareAgentPage(page, api, assertCurrent), onVisual)
  }

  async upload(win: BrowserWindow, id: string, sessionId: string, ref: string, files: readonly string[], options: BrowserUploadOptions): Promise<void> {
    const { page, assertCurrent } = this.agentPage(win, id, sessionId, options.signal)
    page.agentScreenshotId = undefined
    const cancellation = new AbortController()
    page.pendingUploads.add(cancellation)
    const signal = options.signal ? AbortSignal.any([options.signal, cancellation.signal]) : cancellation.signal
    const check = () => { signal.throwIfAborted(); assertCurrent(); options.assertPolicy() }
    try {
      check()
      const loaded = await waitForBrowserOperation(this.waitForLoad(win, id, options.loadTimeout), signal)
      check()
      if (!loaded) throw new Error('Browser page load wait timed out')
      const info = { url: page.state.url, title: page.state.title }
      await uploadBrowserFiles(page.view.webContents, ref, files, (selected, cancel) => options.approve(info, selected, cancel), signal, check)
    } finally {
      page.pendingUploads.delete(cancellation)
    }
  }

  networkEntries(win: BrowserWindow, id: string): BrowserNetworkEntry[] {
    return this.page(win, id, false).page?.network.entries() ?? []
  }

  async networkCaptureAction(win: BrowserWindow, id: string, sessionId: string, action: BrowserNetworkCaptureAction, options: BrowserNetworkCaptureOptions): Promise<void> {
    const { owner, page } = this.page(win, id, false)
    if (!page || owner.agents.get(id) !== sessionId) throw new Error('Browser control was released or transferred')
    const capture = page.networkCapture ??= attachBrowserNetworkCapture(page.view.webContents)
    if (action === 'start') await capture.start(options)
    else if (action === 'stop') await capture.stop()
    else if (action === 'clear') capture.clear()
    else throw new Error('Invalid network capture action')
    if (!this.alive(owner, page) || owner.agents.get(id) !== sessionId) throw new Error('Browser control was released or transferred')
  }

  networkCaptureEntries(win: BrowserWindow, id: string) {
    const capture = this.page(win, id, false).page?.networkCapture
    return { active: capture?.active ?? false, error: capture?.error, entries: capture?.entries() ?? [] }
  }

  networkCaptureDetail(win: BrowserWindow, id: string, requestId: string) {
    const capture = this.page(win, id, false).page?.networkCapture
    if (!capture) throw new Error('No network capture records. Start capture before reproducing the request.')
    return capture.detail(requestId)
  }

  /** Resolves true once the main frame stopped loading, false when `timeout` elapsed first. */
  waitForLoad(win: BrowserWindow, id: string, timeout: number): Promise<boolean> {
    const { owner, page } = this.page(win, id, false)
    if (!page || !this.alive(owner, page)) throw new Error('Browser page is not open')
    const wc = page.view.webContents
    if (!wc.isLoading()) return Promise.resolve(true)
    return new Promise((resolve) => {
      const done = (value: boolean) => { clearTimeout(timer); wc.off('did-stop-loading', stopped); wc.off('destroyed', stopped); resolve(value) }
      const stopped = () => done(true)
      const timer = setTimeout(() => done(false), timeout)
      wc.once('did-stop-loading', stopped)
      wc.once('destroyed', stopped)
    })
  }

  /** Runs code in the agent's isolated world of the main frame; a navigation meanwhile fails the call. */
  async evaluate<T>(win: BrowserWindow, id: string, world: number, code: string): Promise<T> {
    const { owner, page } = this.page(win, id, false)
    if (!page || !this.alive(owner, page) || !isBrowserUrl(page.state.url)) throw new Error('No HTTP(S) page is open')
    const documentId = page.state.documentId
    const result = await executeBrowserScript<T>(page.view.webContents, world, code)
    if (!this.alive(owner, page) || documentId !== page.state.documentId) throw new Error('Browser page navigated while it was being read')
    return result
  }

  consoleEntries(win: BrowserWindow, id: string): BrowserConsoleEntry[] {
    return [...(this.page(win, id, false).page?.console ?? [])]
  }

  close(win: BrowserWindow, id: string): void {
    const { owner, page } = this.page(win, id, false)
    if (page) this.dispose(owner, page)
    owner.agents.delete(id)
    owner.agentModes.delete(id)
    owner.pages.delete(id)
    owner.urls.delete(id)
    owner.annotations.delete(id)
    owner.ordinals.delete(id)
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('browser:state', emptyBrowserState(id))
  }
}
