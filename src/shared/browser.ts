/** Host-owned browser panes and immutable element selections, independent of Pi session lifetimes. */
export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
  bottomLeftRadius?: number
  bottomRightRadius?: number
  /** Keep layout current while DOM overlays hide the native views. */
  occluded?: boolean
  /** Open DevTools take this much of the bottom of these bounds. */
  devtools?: { height: number }
}

export interface BrowserCertificateError {
  /** The URL that failed to load; allowing the certificate reloads it. */
  url: string
  /** host[:port] the exception applies to. */
  host: string
  /** Chromium error, e.g. net::ERR_CERT_AUTHORITY_INVALID. */
  error: string
  issuer: string
  subject: string
  /** Seconds since the epoch. */
  validExpiry: number
  /** SHA-256 fingerprint as reported by Chromium ("sha256/..."). */
  fingerprint: string
}

export interface BrowserState {
  browserId: string
  documentId: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  selecting: boolean
  /** The page's DevTools are docked below it inside the same pane. */
  devtools: boolean
  /** Transient push when the native webpage takes focus; not persisted in page state. */
  focused?: boolean
  annotations: BrowserAnnotation[]
  error: string | null
  /** The main document failed certificate verification; only the user can allow it from the pane. */
  certificate: BrowserCertificateError | null
  /** The Pi session whose agent controls this page through the browser tools, if any. */
  agentSessionId: string | null
  /** Who currently holds interactive control when an agent session is attached: 'agent' or paused for 'user'. */
  agentControlMode?: BrowserAgentControlMode
  /** True while the paired agent is actively running on this tab or paused in user-takeover mode. */
  agentActive?: boolean
}

export type BrowserAgentControlMode = 'agent' | 'user'
export type BrowserAgentOverlayAction = 'takeover' | 'return' | 'stop'
export interface BrowserAgentControlEvent {
  browserId: string
  action: 'return' | 'stop'
  sessionId: string
}

/** Agent tab changes round-trip through the owning UI, which holds tab-strip state. */
export type BrowserAgentOpenRequest = { requestId: string; sessionId: string } & (
  | { action?: 'open'; cwd?: string }
  | { action: 'activate' | 'close'; browserId: string }
)

/** A native popup already created by main; UI adopts it without replaying its navigation. */
export interface BrowserPopupRequest {
  browserId: string
  sourceBrowserId: string
  background: boolean
}

/** One page in the global browser history, deduplicated by exact URL. */
export interface BrowserHistoryEntry {
  url: string
  title: string
  visitCount: number
  /** Visits the user started from the address bar; they weigh more when ranking. */
  typedCount: number
  lastVisitAt: number
  /** The origin's favicon as a PNG data URL, when one was fetched. */
  icon?: string
}

/** Where the next page of the newest-first list starts. */
export interface BrowserHistoryCursor {
  lastVisitAt: number
  url: string
}

export interface BrowserHistoryPage {
  entries: BrowserHistoryEntry[]
  next: BrowserHistoryCursor | null
}

/** Decoded together before hiding the two independent native views. */
export interface BrowserFrame {
  page: string
  devtools: string | null
}

export interface BrowserScreenshot {
  mimeType: 'image/png'
  data: string
}

export interface BrowserElement {
  selector: string
  tagName: string
  role: string
  name: string
  text: string
  bounds: BrowserBounds
  styles: Record<string, string>
}

export interface BrowserSelection {
  id: string
  browserId: string
  documentId: string
  url: string
  title: string
  element: BrowserElement
  capturedAt: number
}

export interface BrowserAnnotation extends BrowserSelection {
  ordinal: number
  comment: string
}

export interface BrowserMarker {
  id: string
  ordinal: number
  documentId: string
  selector: string
  comment: string
}

export interface BrowserPickerOptions {
  labels: { comment: string; add: string; cancel: string; remove: string; update: string }
  theme: {
    background: string; foreground: string; border: string; muted: string
    primary: string; primaryForeground: string; input: string; inputBorder: string; inputPlaceholder: string; ring: string; shadow: string; destructive: string
  }
}

export interface BrowserAgentOverlayRect {
  x: number
  y: number
  width: number
  height: number
}

export type BrowserAgentPulseKind = 'click' | 'hover' | 'type' | 'press' | 'scroll' | 'select'

/** Main → page guest: visual-only overlay while an agent controls (or is paused on) the page. */
export interface BrowserAgentOverlayState {
  documentId: string
  active: boolean
  mode?: BrowserAgentControlMode
  /** Temporarily hidden during screenshot capture so the overlay never leaks into images. */
  hidden?: boolean
  label?: string
  cursor?: { x: number; y: number }
  target?: BrowserAgentOverlayRect
  pulse?: { seq: number; kind: BrowserAgentPulseKind }
  labels?: {
    controlling: string
    userControl: string
    takeOver: string
    returnToAgent: string
    stop: string
    browsing: string
  }
  theme?: BrowserPickerOptions['theme']
}

export type BrowserCookieScope = 'site' | 'all'

export interface BrowserCookieSource {
  id: string
  browser: 'chrome'
  name: string
}

export interface BrowserCookieSkips {
  expired: number
  partitioned: number
  unsupported: number
}

export interface BrowserCookieSources {
  supported: boolean
  site: string | null
  sources: BrowserCookieSource[]
}

/** Cookie names and values never cross the host/UI boundary. Preview counts may change before import. */
export interface BrowserCookiePreview {
  site: string | null
  count: number
  domains: { domain: string; count: number }[]
  skipped: BrowserCookieSkips
}

export interface BrowserCookieImportResult {
  imported: number
  failed: number
  skipped: BrowserCookieSkips
}

export interface BrowserCookieClearResult {
  removed: number
  failed: number
}

export interface BrowserCacheStats {
  bytes: number
}

export interface BrowserCacheClearResult {
  beforeBytes: number
  afterBytes: number
  freedBytes: number
}

/** Only the Pig UI can create/control these panes; page guests never receive this API. */
export interface BrowserApi {
  /** `cwd` is the owning worktree, or empty for Chat; a saved URL loads on first showing. */
  create(browserId: string, cwd: string, url?: string): Promise<BrowserState>
  getState(browserId: string): Promise<BrowserState>
  /** `typed` marks input the user entered in the address bar, for history ranking. */
  navigate(browserId: string, url: string, typed?: boolean): Promise<void>
  back(browserId: string): Promise<void>
  forward(browserId: string): Promise<void>
  reload(browserId: string): Promise<void>
  setBounds(browserId: string, bounds: BrowserBounds | null): Promise<void>
  setSelecting(browserId: string, selecting: boolean, options?: BrowserPickerOptions): Promise<void>
  removeAnnotations(browserId: string, ids: string[]): Promise<void>
  capture(browserId: string): Promise<BrowserScreenshot>
  /** Best-effort still frame shown while DOM overlays force the native view hidden; null when not ready. */
  snapshot(browserId: string): Promise<BrowserFrame | null>
  copyUrl(browserId: string): Promise<void>
  openExternal(browserId: string): Promise<void>
  inspect(browserId: string): Promise<void>
  /** Trusts the page's untrusted certificate for its host until Pig quits, then reloads it. */
  allowCertificate(browserId: string, fingerprint: string): Promise<void>
  close(browserId: string): Promise<void>
  listCookieSources(browserId: string): Promise<BrowserCookieSources>
  previewCookies(browserId: string, sourceId: string, scope: BrowserCookieScope): Promise<BrowserCookiePreview>
  importCookies(browserId: string, sourceId: string, scope: BrowserCookieScope, expectedSite: string | null): Promise<BrowserCookieImportResult>
  clearSiteCookies(browserId: string, expectedSite: string): Promise<BrowserCookieClearResult>
  /** Best history matches for address bar input, most relevant first. */
  queryHistory(text: string, limit?: number): Promise<BrowserHistoryEntry[]>
  /** Newest first; `text` keeps entries whose URL or title contains every term. */
  listHistory(text: string, cursor: BrowserHistoryCursor | null, limit?: number): Promise<BrowserHistoryPage>
  removeHistory(url: string): Promise<void>
  /** Gives the page keyboard focus once it is visible; for tab switches and loads started from controls that disappear. */
  focusPage(browserId: string): Promise<void>
  /** Returns native keyboard focus to the host UI if this browser's page or docked DevTools currently hold it. */
  blurPage?(browserId: string): Promise<void>
  /** Most frecent sites for a blank tab, one page per site. */
  topSites(limit?: number): Promise<BrowserHistoryEntry[]>
  clearHistory(): Promise<void>
  getCacheStats(): Promise<BrowserCacheStats>
  clearCache(): Promise<BrowserCacheClearResult>
  getHistoryRecording(): Promise<boolean>
  setHistoryRecording(enabled: boolean): Promise<void>
  /** Any history change, recording included; carries no data so listeners re-read what they show. */
  onHistoryChanged(listener: () => void): () => void
  onCloseRequested(listener: (browserId: string) => void): () => void
  /** Pointer position (renderer CSS px) while the user drags the top edge of docked DevTools. */
  onDevtoolsResize(listener: (browserId: string, clientY: number) => void): () => void
  onShortcutRequested(listener: (action: BrowserHostShortcut) => void): () => void
  /** Ends agent control of the page; the agent must call browser_open again to resume. */
  releaseAgent(browserId: string, expectedSessionId?: string): Promise<void>
  /** Pauses agent control and hands the page to the user without dropping the session pairing. */
  takeOverAgent?(browserId: string, expectedSessionId?: string): Promise<void>
  /** Hands a user-paused tab back to its paired agent session. */
  returnAgent?(browserId: string, expectedSessionId?: string): Promise<void>
  /** In-page Agent overlay Return/Stop button clicked; handled by the owning panel. */
  onAgentTakeoverRequested?(listener: (event: BrowserAgentControlEvent) => void): () => void
  onPopupRequest(listener: (request: BrowserPopupRequest) => void): () => void
  acceptPopup(browserId: string, sourceBrowserId: string): Promise<BrowserState>
  onAgentOpenRequest(listener: (request: BrowserAgentOpenRequest) => void): () => void
  /** Answers an agent open request with the created tab, or the reason it could not be created. */
  answerAgentOpen(requestId: string, result: { browserId: string } | { error: string }): Promise<void>
  onState(listener: (state: BrowserState) => void): () => void
  onSelection(listener: (selection: BrowserSelection) => void): () => void
}

/** Window-wide shortcuts pressed where the renderer cannot see them: browser guests and the app menu. */
export type BrowserHostShortcut = import('./shortcuts').HostShortcutAction
export const BROWSER_SHORTCUT_CHANNEL = 'browser:host-shortcut-requested'
export const BROWSER_CLOSE_TAB_CHANNEL = 'browser:close-tab-requested'
export const BROWSER_DEVTOOLS_RESIZE_CHANNEL = 'browser:devtools-resize'
/** Main → page guest: height in CSS pixels of the transparent DevTools resize edge, or zero to remove it. */
export const BROWSER_DEVTOOLS_PAGE_EDGE_CHANNEL = 'browser:devtools-page-edge'
export const BROWSER_DEVTOOLS_PAGE_EDGE_STATE_CHANNEL = 'browser:devtools-page-edge-state'
export const BROWSER_PICKER_CHANNEL = 'browser:picker'
export const BROWSER_SELECTION_CHANNEL = 'browser:element-selected'
export const BROWSER_PICKER_CANCEL_CHANNEL = 'browser:picker-cancelled'
export const BROWSER_MARKER_REMOVE_CHANNEL = 'browser:marker-remove'
export const BROWSER_MARKER_UPDATE_CHANNEL = 'browser:marker-update'
export const BROWSER_AGENT_OVERLAY_CHANNEL = 'browser:agent-overlay'
export const BROWSER_AGENT_TAKEOVER_CHANNEL = 'browser:agent-takeover'
