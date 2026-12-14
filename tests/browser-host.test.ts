import { describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { View, BrowserWindow, WebContentsView, IpcMainInvokeEvent } from 'electron'
import { BrowserHost } from '../src/main/features/browser/host'
import { assertBrowserSender, browserDipBounds, isBrowserElement, normalizeBrowserUrl, validateBounds } from '../src/main/features/browser/validation'
import { BROWSER_SHORTCUT_CHANNEL, BROWSER_CLOSE_TAB_CHANNEL, BROWSER_MARKER_REMOVE_CHANNEL, BROWSER_MARKER_UPDATE_CHANNEL, BROWSER_SELECTION_CHANNEL, BROWSER_AGENT_OVERLAY_CHANNEL, BROWSER_AGENT_TAKEOVER_CHANNEL } from '../src/shared/browser'

let nextContentsId = 0
class FakeContents extends EventEmitter {
  id = ++nextContentsId
  networkHandlers = new Map<string, (...args: any[]) => void>()
  dead = false
  url = ''
  loading = false
  mainFrame = {}
  sent: unknown[][] = []
  devTools: unknown[] = []
  session = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {}, setDevicePermissionHandler: () => {},
    webRequest: {
      onBeforeRequest: (listener: (...args: any[]) => void) => { this.networkHandlers.set('before', listener) },
      onCompleted: (listener: (...args: any[]) => void) => { this.networkHandlers.set('completed', listener) },
      onErrorOccurred: (listener: (...args: any[]) => void) => { this.networkHandlers.set('error', listener) },
      onBeforeRedirect: (listener: (...args: any[]) => void) => { this.networkHandlers.set('redirect', listener) }
    }
  })
  navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack: () => {}, goForward: () => {} }
  isDestroyed() { return this.dead }
  focused = false
  focusCalls = 0
  isFocused() { return this.focused }
  focus() { this.focused = true; this.focusCalls++; this.emit('focus') }
  getZoomFactor() { return 1.5 }
  insertedCss: string[] = []
  insertedCssOrigins: Array<string | undefined> = []
  removedCss: string[] = []
  async insertCSS(css: string, options?: Electron.InsertCSSOptions) {
    this.insertedCss.push(css)
    this.insertedCssOrigins.push(options?.cssOrigin)
    return String(this.insertedCss.length)
  }
  async removeInsertedCSS(key: string) { this.removedCss.push(key) }
  getURL() { return this.url }
  isLoading() { return this.loading }
  windowOpen!: (details: Electron.HandlerDetails) => Electron.WindowOpenHandlerResponse
  setWindowOpenHandler(handler: typeof this.windowOpen) { this.windowOpen = handler }
  openDevTools(options: unknown) { this.devTools.push(options); this.devToolsOpen = true }
  devToolsHost: unknown = null
  devToolsOpen = false
  setDevToolsWebContents(contents: unknown) { this.devToolsHost = contents }
  isDevToolsOpened() { return this.devToolsOpen }
  closeDevTools() { this.devToolsOpen = false; this.emit('devtools-closed') }
  send(channel: string, ...payload: unknown[]) { this.sent.push([channel, ...payload]) }
  close() { this.dead = true; this.emit('destroyed') }
  async loadURL(url: string) {
    this.emit('did-start-navigation', {}, url, false, true)
    this.url = url
    this.emit('did-navigate', {}, url)
  }
  async capturePage() { return { isEmpty: () => false, toPNG: () => Buffer.from('png'), toJPEG: () => Buffer.from('jpg') } }
  debuggerAttached = false
  debuggerCommands: unknown[] = []
  debugger = Object.assign(new EventEmitter(), {
    isAttached: () => this.debuggerAttached,
    attach: () => { this.debuggerAttached = true },
    detach: () => { this.debuggerAttached = false },
    sendCommand: async (method: string, params: unknown) => {
      this.debuggerCommands.push([method, params])
      return { data: Buffer.from('png').toString('base64') }
    }
  })
  throttling = true
  setBackgroundThrottling(value: boolean) { this.throttling = value }
  evaluated: Array<[number, string]> = []
  evaluation: () => Promise<unknown> = async () => 'result'
  executeJavaScriptInIsolatedWorld(world: number, scripts: Array<{ code: string }>) {
    this.evaluated.push([world, scripts[0]!.code])
    return this.evaluation().then(value => ({ ok: true, value }))
  }
}
class FakeView {
  constructor(public webContents = new FakeContents()) {}
  visible = false
  bounds: unknown
  setVisible(value: boolean) { this.visible = value }
  getVisible() { return this.visible }
  setBounds(value: unknown) { this.bounds = value }
}
class FakeClip {
  bounds: unknown
  radius = 0
  layered = false
  visible = false
  children: unknown[] = []
  setBounds(value: unknown) { this.bounds = value }
  setBackgroundBlur(value: number) { expect(value).toBe(0); this.layered = true }
  setBorderRadius(value: number) { expect(this.layered).toBe(true); this.radius = value }
  setVisible(value: boolean) { this.visible = value }
  addChildView(view: unknown) { this.children.push(view) }
  removeChildView(view: unknown) { this.children = this.children.filter((child) => child !== view) }
}
function fixture(live: (sessionId: string) => boolean = () => true, onPopup?: (win: BrowserWindow, sourceId: string, id: string, background: boolean) => void) {
  const views: FakeView[] = []
  const clips: FakeClip[] = []
  const removed: unknown[] = []
  const commits: [string, string | null][] = []
  const popupCloses: string[] = []
  const win = Object.assign(new EventEmitter(), {
    webContents: new FakeContents(), dead: false, focused: true,
    isDestroyed() { return this.dead },
    isFocused() { return this.focused },
    getContentSize: () => [600, 400],
    contentView: {
      children: [] as unknown[],
      addChildView(view: unknown) { this.children.push(view) },
      removeChildView(view: unknown) { removed.push(view); this.children = this.children.filter((child) => child !== view) }
    }
  })
  const host = new BrowserHost((_kind, contents) => {
    const view = new FakeView(contents as unknown as FakeContents | undefined)
    views.push(view)
    return view as unknown as WebContentsView
  }, live, () => { const clip = new FakeClip(); clips.push(clip); return clip as unknown as View }, (id, url) => { commits.push([id, url]) }, undefined, onPopup ? {
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true }, opened: onPopup,
    closed: (win, id) => { popupCloses.push(id); host.close(win, id) }
  } : undefined)
  return { host, win, owner: win as unknown as BrowserWindow, views, clips, removed, commits, popupCloses }
}
const bounds = { x: 10, y: 20, width: 300, height: 200 }
const element = { selector: '#x', tagName: 'button', role: 'button', name: 'X', text: 'X', bounds, styles: {} }

describe('browser host', () => {
  test('native popup creation adopts a managed view without replaying POST or blank-page navigation', () => {
    const opened: Array<{ sourceId: string; id: string; background: boolean }> = []
    const { host, owner, views, commits, popupCloses } = fixture(() => true, (_win, sourceId, id, background) => opened.push({ sourceId, id, background }))
    host.setBounds(owner, 'source', bounds)
    const source = views[0].webContents
    const details = (url: string, disposition = 'foreground-tab') => ({
      url, disposition, frameName: '', features: '', referrer: { url: 'https://example.test', policy: 'default' },
      postBody: { data: [{ type: 'rawData', bytes: Buffer.from('form=value') }], contentType: 'application/x-www-form-urlencoded' }
    }) as Electron.HandlerDetails
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'https://user:password@example.test']) {
      expect(source.windowOpen(details(url))).toEqual({ action: 'deny' })
    }
    const response = source.windowOpen(details('https://example.test/post'))
    expect(response.action).toBe('allow')
    expect(response.outlivesOpener).toBe(true)
    expect(response.overrideBrowserWindowOptions?.webPreferences?.sandbox).toBe(true)
    const guest = new FakeContents()
    const contents = response.createWindow!({ webContents: guest } as unknown as Electron.BrowserWindowConstructorOptions)
    expect(contents).toBe(guest as unknown as Electron.WebContents)
    expect(contents).toBe(views[1].webContents as unknown as Electron.WebContents)
    expect(views[1].webContents.url).toBe('')
    expect(opened[0].sourceId).toBe('source')
    expect(opened[0].background).toBe(false)
    expect(host.acceptPopup(owner, opened[0].id).browserId).toBe(opened[0].id)
    expect(() => host.acceptPopup(owner, opened[0].id)).toThrow('no longer available')
    const blank = source.windowOpen(details('about:blank', 'background-tab'))
    const blankGuest = new FakeContents()
    blank.createWindow!({ webContents: blankGuest } as unknown as Electron.BrowserWindowConstructorOptions)
    const blankPage = views[2].webContents
    // document.write on the initial blank document need not emit did-navigate.
    expect(host.acceptPopup(owner, opened[1].id).url).toBe('about:blank')
    expect(host.getState(owner, opened[1].id).url).toBe('about:blank')
    expect(commits).toEqual([])
    blankPage.emit('did-navigate', {}, 'about:blank', 0)
    expect(commits).toEqual([[opened[1].id, null]])
    let blocked = false
    blankPage.emit('will-navigate', { preventDefault: () => { blocked = true } }, 'file:///etc/passwd')
    expect(blocked).toBe(true)
    expect(opened[1].background).toBe(true)
    blankGuest.close()
    expect(popupCloses).toEqual([opened[1].id])
    expect(host.getState(owner, opened[1].id).url).toBe('')
    host.close(owner, 'source')
    expect(views[1].webContents.dead).toBe(false)
    expect(source.windowOpen(details('https://example.test/stale'))).toEqual({ action: 'deny' })
    host.closeWindow(owner)
    expect(views.every(view => view.webContents.dead)).toBe(true)
  })

  test('occluded panes resize and recapture both native views without showing or focusing them', async () => {
    const { host, owner, views } = fixture()
    host.setBounds(owner, 'overlay', bounds)
    await host.navigate(owner, 'overlay', 'https://example.test')
    host.inspect(owner, 'overlay')
    const docked = { ...bounds, devtools: { height: 80 }, occluded: true }
    host.setBounds(owner, 'overlay', docked)
    host.setBounds(owner, 'overlay', { ...docked, width: 350 })
    expect(views[0].bounds).toEqual({ x: 15, y: 30, width: 525, height: 180 })
    expect(views[1].bounds).toEqual({ x: 15, y: 210, width: 525, height: 120 })
    expect(views.every(view => !view.visible && view.webContents.focusCalls === 0)).toBe(true)
    const frame = await host.snapshot(owner, 'overlay')
    expect(frame?.page).toStartWith('data:image/png;base64,')
    expect(frame?.devtools).toStartWith('data:image/png;base64,')
    for (const view of views) {
      expect(view.visible).toBe(false)
      expect(view.webContents.debuggerCommands).toContainEqual(['Page.captureScreenshot', {
        format: 'png', fromSurface: true, captureBeyondViewport: false
      }])
    }
    host.setBounds(owner, 'overlay', null)
    expect(await host.snapshot(owner, 'overlay')).toBeNull()
    host.closeWindow(owner)
  })

  test('native clipping wraps only the bottom view, and the page covers the clip above docked DevTools', async () => {
    const { host, owner, win, views, clips, removed } = fixture()
    win.webContents.getZoomFactor = () => 1.5
    const rounded = { ...bounds, bottomLeftRadius: 12, bottomRightRadius: 12 }
    const docked = { ...rounded, devtools: { height: 100 } }
    host.setBounds(owner, 'rounded', rounded)
    const clip = clips[0]!
    expect(clip.layered).toBe(true)
    expect(clip.radius).toBe(18)
    expect(clip.bounds).toEqual({ x: 15, y: 12, width: 450, height: 318 })
    expect(views[0].bounds).toEqual({ x: 0, y: 18, width: 450, height: 300 })
    expect(clip.children).toEqual([views[0]])
    await host.navigate(owner, 'rounded', 'https://example.test')
    host.inspect(owner, 'rounded')
    expect(views[1].visible, 'DevTools wait for the pane to give them a height').toBe(false)
    expect(clip.children).toEqual([views[0]])
    host.setBounds(owner, 'rounded', docked)
    expect(clip.children, 'DevTools take the rounded corners; the page leaves the clip').toEqual([views[1]])
    expect(win.contentView.children.at(-1), 'the clip reaches one radius above DevTools, so the page goes over it').toBe(views[0])
    expect(views[0].bounds).toEqual({ x: 15, y: 30, width: 450, height: 150 })
    expect(views[1].bounds).toEqual({ x: 0, y: 18, width: 450, height: 150 })
    expect(clip.bounds).toEqual({ x: 15, y: 162, width: 450, height: 168 })
    host.setBounds(owner, 'rounded', { ...docked, bottomLeftRadius: 0 })
    expect(clip.bounds).toEqual({ x: -3, y: 162, width: 468, height: 168 })
    expect(views[1].bounds).toEqual({ x: 18, y: 18, width: 450, height: 150 })
    host.setBounds(owner, 'rounded', null)
    expect(clip.visible).toBe(false)
    expect(views.every((view) => !view.visible)).toBe(true)
    // Electron paints nothing inside a zero-radius clip, so a square split pane leaves it.
    host.setBounds(owner, 'rounded', { ...bounds, devtools: docked.devtools })
    expect(clip.children).toEqual([])
    expect(removed).toContain(clip)
    expect(win.contentView.children).toEqual(expect.arrayContaining([views[0], views[1]]))
    expect(views[0].bounds).toEqual({ x: 15, y: 30, width: 450, height: 150 })
    expect(views[1].bounds).toEqual({ x: 15, y: 180, width: 450, height: 150 })
    expect(views[0].visible && views[1].visible).toBe(true)
    host.setBounds(owner, 'rounded', docked)
    expect(clips).toHaveLength(2)
    expect(clips[1].children).toEqual([views[1]])
    host.inspect(owner, 'rounded')
    expect(clips[1].children, 'closing DevTools hands the corners back to the page').toEqual([views[0]])
    expect(views[0].bounds).toEqual({ x: 0, y: 18, width: 450, height: 300 })
    host.closeWindow(owner)
    expect(clips[1].children).toEqual([])
    expect(removed).toContain(clips[1])
    expect(views.every((view) => view.webContents.dead)).toBe(true)
  })

  test('opt-in capture survives reload and same-owner control but is discarded on transfer/release', async () => {
    const { host, win, views } = fixture()
    const owner = win as unknown as BrowserWindow
    host.setAgent(owner, 'browser:a', 's1')
    await host.networkCaptureAction(owner, 'browser:a', 's1', 'start', { resourceTypes: ['Fetch'] })
    const contents = views[0]!.webContents
    contents.debugger.emit('message', {}, 'Network.requestWillBeSent', {
      requestId: 'r1', timestamp: 1, type: 'Fetch', request: { url: 'https://example.test/api', method: 'GET' }
    })
    await host.navigate(owner, 'browser:a', 'https://example.test/')
    host.setAgent(owner, 'browser:a', 's1')
    expect(host.networkCaptureEntries(owner, 'browser:a')).toMatchObject({ active: true, entries: [{ url: 'https://example.test/api' }] })
    await host.networkCaptureAction(owner, 'browser:a', 's1', 'stop', {})
    expect(host.networkCaptureEntries(owner, 'browser:a').entries).toHaveLength(1)
    host.setAgent(owner, 'browser:a', 's2')
    expect(host.networkCaptureEntries(owner, 'browser:a')).toEqual({ active: false, error: undefined, entries: [] })
    await expect(host.networkCaptureAction(owner, 'browser:a', 's1', 'start', {})).rejects.toThrow('control')
    await host.networkCaptureAction(owner, 'browser:a', 's2', 'start', {})
    host.setAgent(owner, 'browser:a', null)
    expect(host.networkCaptureEntries(owner, 'browser:a')).toEqual({ active: false, error: undefined, entries: [] })
  })

  test('network metadata follows page navigation and disposal without leaking raw URLs', async () => {
    const { host, owner, views } = fixture()
    host.setAgent(owner, 'browser:a', 'session-1')
    await host.navigate(owner, 'browser:a', 'https://example.test')
    const contents = views[0]!.webContents
    const details = { id: 7, webContentsId: contents.id, url: 'https://user:secret@example.test/api?token=secret#secret', method: 'GET', resourceType: 'xhr', timestamp: 100 }
    const responses: object[] = []
    contents.networkHandlers.get('before')!(details, (response: object) => responses.push(response))
    contents.networkHandlers.get('completed')!({ ...details, statusCode: 503, timestamp: 130 })
    expect(responses).toEqual([{}])
    expect(host.networkEntries(owner, 'browser:a')).toMatchObject([{ url: 'https://example.test/api', statusCode: 503, durationMs: 30 }])
    contents.emit('did-start-navigation', {}, 'https://example.test/#part', true, true)
    expect(host.networkEntries(owner, 'browser:a')).toHaveLength(1)
    contents.emit('did-start-navigation', {}, 'https://example.test/next', false, true)
    expect(host.networkEntries(owner, 'browser:a')).toEqual([])
    contents.networkHandlers.get('completed')!({ ...details, statusCode: 200, timestamp: 140 })
    expect(host.networkEntries(owner, 'browser:a')).toEqual([])
    host.close(owner, 'browser:a')
    contents.networkHandlers.get('before')!({ ...details, id: 8 }, () => {})
    expect(host.networkEntries(owner, 'browser:a')).toEqual([])
  })

  test('control IPC rejects guests and subframes', () => {
    const { owner, win } = fixture()
    const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame } as unknown as IpcMainInvokeEvent
    expect(() => assertBrowserSender(event, owner)).not.toThrow()
    expect(() => assertBrowserSender({ ...event, senderFrame: {} } as IpcMainInvokeEvent, owner)).toThrow()
    expect(() => assertBrowserSender({ ...event, sender: new FakeContents() } as unknown as IpcMainInvokeEvent, owner)).toThrow()
    win.dead = true
    expect(() => assertBrowserSender(event, owner)).toThrow()
  })

  test('Cmd+W in the page or docked DevTools cancels window closing and requests its owning tab', async () => {
    const { host, owner, win, views } = fixture()
    host.setBounds(owner, 'browser:owned', bounds)
    await host.navigate(owner, 'browser:owned', 'https://example.test')
    host.inspect(owner, 'browser:owned')
    const input = { type: 'keyDown', key: 'w', code: 'KeyW', meta: true, control: false, alt: false, shift: false, isAutoRepeat: false }
    const requested = () => win.webContents.sent.filter(([channel]) => channel === BROWSER_CLOSE_TAB_CHANNEL)
    const press = (contents: FakeContents, overrides: Partial<typeof input> = {}) => {
      let prevented = false
      contents.emit('before-input-event', { preventDefault() { prevented = true } }, { ...input, ...overrides })
      return prevented
    }
    for (const view of views) {
      expect(press(view.webContents)).toBe(true)
      const count = requested().length
      expect(press(view.webContents, { isAutoRepeat: true })).toBe(true)
      expect(requested()).toHaveLength(count)
      for (const other of [
        { type: 'keyUp' }, { shift: true }, { alt: true }, { control: true },
        { meta: false }, { code: 'KeyR' }, { meta: false, control: true }
      ]) expect(press(view.webContents, other)).toBe(false)
      expect(requested()).toHaveLength(count)
      for (const [code, shift, action] of [
        ['KeyE', false, 'sidebar.toggleLeft'], ['KeyE', true, 'sidebar.toggleRight'],
        ['Comma', false, 'settings.toggle'], ['KeyA', true, 'project.add'],
        ['KeyT', false, 'tab.new'], ['Digit1', false, 'tab.select1'], ['Digit9', false, 'tab.selectLast']
      ] as const) {
        // `key` follows the layout; matching goes by the physical key.
        expect(press(view.webContents, { key: 'ы', code, shift })).toBe(true)
        expect(win.webContents.sent.at(-1)).toEqual([BROWSER_SHORTCUT_CHANNEL, action])
        const sent = win.webContents.sent.length
        expect(press(view.webContents, { code, shift, isAutoRepeat: true })).toBe(true)
        expect(win.webContents.sent).toHaveLength(sent)
      }
      for (const code of ['KeyA', 'KeyC', 'KeyV', 'KeyX', 'KeyZ', 'KeyL']) {
        expect(press(view.webContents, { code })).toBe(false)
      }
    }
    expect(requested()).toEqual([
      [BROWSER_CLOSE_TAB_CHANNEL, 'browser:owned'], [BROWSER_CLOSE_TAB_CHANNEL, 'browser:owned']
    ])
    host.inspect(owner, 'browser:owned')
    expect(press(views[1].webContents)).toBe(false)
    host.closeWindow(owner)
    expect(press(views[0].webContents)).toBe(false)
    expect(requested()).toHaveLength(2)
  })

  test('URL and guest input validation, zoom and clipping', () => {
    expect(normalizeBrowserUrl('localhost:3000/a')).toBe('http://localhost:3000/a')
    expect(normalizeBrowserUrl('example.com')).toBe('https://example.com/')
    expect(normalizeBrowserUrl('example.com:8080/a')).toBe('https://example.com:8080/a')
    expect(normalizeBrowserUrl('https://example.com')).toBe('https://example.com/')
    for (const value of ['file:///tmp/a', 'javascript:alert(1)', 'https://a:b@example.com', 'data:text/html,x']) {
      expect(() => normalizeBrowserUrl(value)).toThrow()
    }
    expect(browserDipBounds({ x: -10, y: 10, width: 1000, height: 20 }, 2, 600, 400)).toEqual({ x: 0, y: 20, width: 600, height: 40 })
    expect(isBrowserElement(element)).toBe(true)
    expect(isBrowserElement({ ...element, bounds: { ...bounds, x: NaN } })).toBe(false)
    for (const devtools of [{ height: 300 }, { height: -1 }, { height: NaN }, {}, null]) {
      expect(() => validateBounds({ ...bounds, devtools } as never)).toThrow('Invalid browser DevTools bounds')
    }
  })

  test('null bounds never create; hidden LRU eviction and window cleanup', () => {
    const { host, owner, win, views } = fixture()
    host.setBounds(owner, 'absent', null)
    host.getState(owner, 'absent')
    expect(views).toHaveLength(0)
    for (const id of ['a', 'b', 'c', 'd']) {
      host.setBounds(owner, id, bounds)
      if (id !== 'd') host.setBounds(owner, id, null)
    }
    expect(views.filter(v => v.visible)).toHaveLength(1)
    expect(views[3].bounds).toEqual({ x: 15, y: 30, width: 450, height: 300 })
    host.setBounds(owner, 'e', bounds)
    expect(views[0].webContents.dead).toBe(true)
    expect(views.filter(v => v.visible && !v.webContents.dead)).toHaveLength(2)
    win.dead = true
    win.emit('closed')
    expect(views.every(v => v.webContents.dead)).toBe(true)
    expect(() => host.getState(owner, 'e')).toThrow()
  })

  test('window reset disposes visible and cached pages, DevTools and in-flight captures without retaining UI state', async () => {
    const { host, owner, win, views, removed } = fixture()
    host.setBounds(owner, 'a', bounds)
    await host.navigate(owner, 'a', 'https://example.test/a')
    host.setSelecting(owner, 'a', true)
    const wc = views[0].webContents
    wc.emit('ipc-message', { sender: wc, senderFrame: wc.mainFrame }, BROWSER_SELECTION_CHANNEL, {
      documentId: host.getState(owner, 'a').documentId, element, comment: 'old document'
    })
    expect(host.getState(owner, 'a').annotations).toHaveLength(1)
    host.inspect(owner, 'a')
    host.setBounds(owner, 'cached', bounds)
    await host.navigate(owner, 'cached', 'https://example.test/cached')
    host.setBounds(owner, 'cached', null)
    const image = await wc.capturePage()
    let finish!: (value: typeof image) => void
    const waiting = new Promise<typeof image>(resolve => { finish = resolve })
    wc.capturePage = () => waiting
    const capture = host.capture(owner, 'a')
    const snapshot = host.snapshot(owner, 'a')
    const pushes = win.webContents.sent.length
    host.closeWindow(owner)
    expect(views).toHaveLength(3)
    expect(views.every(view => view.webContents.dead)).toBe(true)
    expect(removed).toHaveLength(3)
    expect(win.webContents.sent).toHaveLength(pushes)
    host.closeWindow(owner)
    expect(removed).toHaveLength(3)
    finish(image)
    await expect(capture).rejects.toThrow('Browser page changed during capture')
    expect(await snapshot).toBeNull()
    for (const id of ['a', 'cached']) {
      expect(host.getState(owner, id)).toMatchObject({ url: '', documentId: '', annotations: [], devtools: false })
    }
    host.setBounds(owner, 'fresh', bounds)
    await host.navigate(owner, 'fresh', 'https://example.test/new')
    const fresh = views.at(-1)!
    expect(fresh.visible).toBe(true)
    expect(fresh.webContents.dead).toBe(false)
    expect(win.listenerCount('resize')).toBe(1)
    expect(win.listenerCount('closed')).toBe(1)
    fresh.bounds = undefined
    win.emit('resize')
    expect(fresh.bounds).toEqual({ x: 15, y: 30, width: 450, height: 300 })
    win.emit('closed')
    expect(fresh.webContents.dead).toBe(true)
  })

  test('only current-document main-frame selections accepted; navigation cancels picking', async () => {
    const { host, owner, win, views } = fixture()
    host.setBounds(owner, 'a', bounds)
    await host.navigate(owner, 'a', 'localhost:3000')
    host.setSelecting(owner, 'a', true)
    const wc = views[0].webContents
    const documentId = host.getState(owner, 'a').documentId
    const send = (frame: unknown, token: string) => wc.emit('ipc-message', { sender: wc, senderFrame: frame }, BROWSER_SELECTION_CHANNEL, { documentId: token, element, comment: '' })
    send({}, documentId)
    send(wc.mainFrame, 'stale')
    expect(win.webContents.sent.filter(([c]) => c === 'browser:selection')).toHaveLength(0)
    send(wc.mainFrame, documentId)
    expect(host.getState(owner, 'a').selecting).toBe(true)
    const selections = win.webContents.sent.filter(([c]) => c === 'browser:selection')
    expect(selections).toHaveLength(1)
    expect(selections[0][1]).toMatchObject({ browserId: 'a', url: 'http://localhost:3000/', documentId, element })
    host.setSelecting(owner, 'a', true)
    await host.navigate(owner, 'a', 'https://example.com')
    expect(host.getState(owner, 'a').documentId).not.toBe(documentId)
    expect(host.getState(owner, 'a').selecting).toBe(false)
    expect(wc.sent.at(-1)).toEqual(['browser:picker', expect.objectContaining({ active: false, documentId })])
    let prevented = false
    wc.emit('will-frame-navigate', { url: 'file:///tmp/a', preventDefault() { prevented = true } })
    expect(prevented).toBe(true)
  })

  test('multiple markers commit continuously, survive native eviction and remove only selected ids', async () => {
    const { host, owner, views } = fixture()
    await host.navigate(owner, 'a', 'localhost:3000')
    host.setBounds(owner, 'a', bounds)
    host.setSelecting(owner, 'a', true)
    const wc = views[0].webContents
    const documentId = host.getState(owner, 'a').documentId
    const commit = (comment: string) => wc.emit('ipc-message', { sender: wc, senderFrame: wc.mainFrame }, BROWSER_SELECTION_CHANNEL, { documentId, element, comment })
    commit('Fix alignment')
    const first = host.getState(owner, 'a').annotations[0]
    commit('')
    expect(host.getState(owner, 'a').annotations.map(item => item.ordinal)).toEqual([1, 2])
    expect(host.getState(owner, 'a').selecting).toBe(true)
    host.removeAnnotations(owner, 'a', [first.id])
    expect(host.getState(owner, 'a').annotations.map(item => item.ordinal)).toEqual([2])
    host.setSelecting(owner, 'a', false)
    const second = host.getState(owner, 'a').annotations[0]
    const update = (payload: object) => wc.emit('ipc-message', { sender: wc, senderFrame: wc.mainFrame }, BROWSER_MARKER_UPDATE_CHANNEL, payload)
    update({ documentId: 'stale', id: second.id, comment: 'stale' })
    update({ documentId, id: second.id, comment: 'x'.repeat(4001) })
    expect(host.getState(owner, 'a').annotations[0].comment).toBe('')
    update({ documentId, id: second.id, comment: '  Updated  ' })
    expect(host.getState(owner, 'a').annotations[0]).toEqual({ ...second, comment: 'Updated' })
    wc.emit('ipc-message', { sender: wc, senderFrame: wc.mainFrame }, BROWSER_MARKER_REMOVE_CHANNEL, { documentId: 'stale', id: second.id })
    expect(host.getState(owner, 'a').annotations).toHaveLength(1)
    wc.emit('ipc-message', { sender: wc, senderFrame: wc.mainFrame }, BROWSER_MARKER_REMOVE_CHANNEL, { documentId, id: second.id })
    expect(host.getState(owner, 'a').annotations).toHaveLength(0)
    host.setSelecting(owner, 'a', true)
    commit('Preserve this note')
    host.setBounds(owner, 'a', null)
    for (const id of ['b', 'c', 'd', 'e']) host.setBounds(owner, id, bounds)
    expect(wc.dead).toBe(true)
    const pending = host.getState(owner, 'a').annotations
    expect(pending).toHaveLength(1)
    expect(pending[0].comment).toBe('Preserve this note')
    host.removeAnnotations(owner, 'a', [pending[0].id])
    expect(host.getState(owner, 'a').annotations).toHaveLength(0)
  })

  test('a restored tab waits for its first showing to load the page it was saved on', async () => {
    const { host, owner, views, commits } = fixture()
    host.retainUrl(owner, 'r', 'https://example.com/saved')
    expect(views, 'restoring builds no native view').toHaveLength(0)
    expect(host.getState(owner, 'r').url).toBe('https://example.com/saved')
    host.setBounds(owner, 'r', bounds)
    expect(views[0].webContents.getURL()).toBe('https://example.com/saved')
    views[0].webContents.emit('did-navigate', {}, 'https://example.com/next')
    views[0].webContents.emit('did-navigate-in-page', {}, 'https://example.com/next#a', false)
    expect(commits, 'only main-frame commits are what a restart reopens').toEqual([['r', 'https://example.com/saved'], ['r', 'https://example.com/next']])
    host.retainUrl(owner, 'r', 'https://example.com/other')
    expect(host.getState(owner, 'r').url, 'a live page is never overwritten by a restore').toBe('https://example.com/next')
  })

  test('evicted tabs retain their URL and reload only when visible again', async () => {
    const { host, owner, views } = fixture()
    await host.navigate(owner, 'a', 'https://example.com/a')
    const originalDocument = host.getState(owner, 'a').documentId
    const restoredUrl = 'https://example.com/a#section'
    views[0].webContents.emit('did-navigate-in-page', {}, restoredUrl, true)
    for (const id of ['b', 'c', 'd', 'e']) {
      await host.navigate(owner, id, `https://example.com/${id}`)
    }
    expect(views[0].webContents.dead).toBe(true)
    expect(host.getState(owner, 'a').url).toBe(restoredUrl)
    host.setBounds(owner, 'a', null)
    expect(views, 'hiding and reading an evicted tab cannot recreate it').toHaveLength(5)
    host.setBounds(owner, 'a', bounds)
    expect(views).toHaveLength(6)
    expect(views[5].webContents.getURL()).toBe(restoredUrl)
    expect(views[5].visible).toBe(true)
    expect(host.getState(owner, 'a').documentId).not.toBe(originalDocument)
    expect(host.getState(owner, 'a').url).toBe(restoredUrl)
    host.close(owner, 'a')
    expect(host.getState(owner, 'a').url).toBe('')
  })

  test('independent browser panes can remain visible together and close independently', () => {
    const { host, owner, win, views } = fixture()
    host.setBounds(owner, 'a', bounds)
    host.setBounds(owner, 'b', bounds)
    expect(views.filter(view => view.visible)).toHaveLength(2)
    views[0].webContents.emit('focus')
    expect(win.webContents.sent.at(-1)).toEqual(['browser:state', expect.objectContaining({ browserId: 'a', focused: true })])
    host.close(owner, 'a')
    expect(views[0].webContents.dead).toBe(true)
    expect(views[1].webContents.dead).toBe(false)
    expect(host.getState(owner, 'a').url).toBe('')
  })

  test('background creation and late navigation focus restore native ownership without publishing activation', async () => {
    const { host, owner, win, views } = fixture()
    win.webContents.focus()
    const attach = win.contentView.addChildView.bind(win.contentView)
    win.contentView.addChildView = view => {
      attach(view)
      const page = view as FakeView
      page.webContents.focus()
    }
    await host.navigate(owner, 'a', 'https://example.test', true)
    expect(win.webContents.focusCalls).toBe(2)
    const page = views[0].webContents
    await host.navigate(owner, 'a', 'https://example.test', true)
    page.focus()
    expect(win.webContents.focusCalls).toBe(3)
    Object.assign(page, { reload: () => { page.focus() } })
    host.history(owner, 'a', 'reload', true)
    expect(win.webContents.focusCalls).toBe(4)
    expect(win.webContents.sent.filter(([channel, state]) => channel === 'browser:state' && (state as { focused?: boolean }).focused)).toEqual([])
  })

  test('overlay hide and bounds restoration cannot authorize delayed navigation focus', async () => {
    const { host, owner, win, views } = fixture()
    win.webContents.focus()
    host.setBounds(owner, 'a', bounds)
    const page = views[0].webContents
    const pageFocus = page.focus.bind(page)
    page.focus = () => { win.webContents.focused = false; pageFocus() }
    const hostFocus = win.webContents.focus.bind(win.webContents)
    win.webContents.focus = () => { page.focused = false; hostFocus() }
    let complete!: () => void
    page.loadURL = async () => {
      await new Promise<void>(resolve => { complete = resolve })
      page.focus()
    }
    const navigation = host.navigate(owner, 'a', 'https://example.test', true)
    host.setBounds(owner, 'a', null)
    host.setBounds(owner, 'a', bounds)
    expect(views[0].visible).toBe(true)
    complete()
    await navigation
    expect(win.webContents.isFocused()).toBe(true)
    expect(page.isFocused()).toBe(false)
    expect(win.webContents.focusCalls).toBe(2)
    page.focus()
    expect(win.webContents.isFocused()).toBe(true)
    expect(page.isFocused()).toBe(false)
    expect(win.webContents.focusCalls).toBe(3)
    expect(win.webContents.sent.filter(([channel, state]) => channel === 'browser:state' && (state as { focused?: boolean }).focused)).toEqual([])
  })

  test('visible background navigation is guarded until user activation', async () => {
    const { host, owner, win, views } = fixture()
    win.webContents.focus()
    host.setBounds(owner, 'a', bounds)
    await host.navigate(owner, 'a', 'https://example.test', true)
    views[0].webContents.focus()
    expect(win.webContents.focusCalls).toBe(2)
    host.allowFocus(owner, 'a')
    views[0].webContents.focus()
    expect(win.webContents.focusCalls).toBe(2)
    expect(win.webContents.sent.at(-1)).toEqual(['browser:state', expect.objectContaining({ browserId: 'a', focused: true })])
  })

  test('closing a focused page or DevTools returns keyboard focus to the host before disposal', async () => {
    for (const target of ['page', 'devtools'] as const) {
      const { host, owner, win, views } = fixture()
      await host.navigate(owner, 'a', 'https://example.com')
      if (target === 'devtools') host.inspect(owner, 'a')
      const contents = views[target === 'page' ? 0 : 1].webContents
      contents.focus()
      contents.once('destroyed', () => {
        expect(win.webContents.focusCalls).toBe(1)
      })
      host.close(owner, 'a')
      expect(win.webContents.focusCalls).toBe(1)
      expect(contents.dead).toBe(true)
    }
  })

  test('hiding, occluding, or blurring a focused page or DevTools returns keyboard focus to the host without stealing from unfocused panes', async () => {
    for (const target of ['page', 'devtools'] as const) {
      const { host, owner, win, views } = fixture()
      await host.navigate(owner, 'a', 'https://example.com')
      host.setBounds(owner, 'a', bounds)
      if (target === 'devtools') {
        host.inspect(owner, 'a')
        host.setBounds(owner, 'a', { ...bounds, devtools: { height: 80 } })
      }
      const contents = views[target === 'page' ? 0 : 1].webContents
      const focusContents = contents.focus.bind(contents)
      contents.focus = () => { win.webContents.focused = false; focusContents() }
      const focusHost = win.webContents.focus.bind(win.webContents)
      win.webContents.focus = () => { contents.focused = false; focusHost() }

      // Tab switch hide (`bounds = null`) restores host focus before hiding native view
      contents.focus()
      host.setBounds(owner, 'a', null)
      expect(win.webContents.focusCalls).toBe(1)
      expect(win.webContents.isFocused()).toBe(true)
      expect(contents.isFocused()).toBe(false)
      expect(views[0].visible).toBe(false)

      // Overlay occlusion (`occluded = true`) restores host focus before hiding native view
      host.setBounds(owner, 'a', target === 'devtools' ? { ...bounds, devtools: { height: 80 } } : bounds)
      contents.focus()
      host.setBounds(owner, 'a', { ...bounds, occluded: true, ...(target === 'devtools' ? { devtools: { height: 80 } } : {}) })
      expect(win.webContents.focusCalls).toBe(2)
      expect(win.webContents.isFocused()).toBe(true)

      // Explicit blurPage (e.g. split pane focus switch) restores host focus only when this browser holds focus
      host.setBounds(owner, 'a', target === 'devtools' ? { ...bounds, devtools: { height: 80 } } : bounds)
      contents.focus()
      host.blurPage(owner, 'a')
      expect(win.webContents.focusCalls).toBe(3)
      expect(win.webContents.isFocused()).toBe(true)

      // Never steals focus when another browser pane owns keyboard focus
      win.webContents.focused = false
      host.setBounds(owner, 'b', bounds)
      views.at(-1)!.webContents.focus()
      host.blurPage(owner, 'a')
      host.setBounds(owner, 'a', null)
      expect(win.webContents.focusCalls).toBe(3)
    }
  })

  test('closing an unfocused browser does not steal keyboard focus from another pane', async () => {
    const { host, owner, win, views } = fixture()
    await host.navigate(owner, 'a', 'https://example.com')
    host.inspect(owner, 'a')
    host.setBounds(owner, 'b', bounds)
    views[2].webContents.focus()
    host.close(owner, 'a')
    expect(win.webContents.focusCalls).toBe(0)
    expect(views[2].webContents.dead).toBe(false)
  })

  test('background windows never restore native focus or consume a delayed request later', async () => {
    for (const target of ['page', 'devtools'] as const) {
      const { host, owner, win, views } = fixture()
      await host.navigate(owner, 'a', 'https://example.com')
      if (target === 'devtools') host.inspect(owner, 'a')
      views[target === 'page' ? 0 : 1].webContents.focus()
      win.focused = false
      host.close(owner, 'a')
      expect(win.webContents.focusCalls).toBe(0)
    }
    const { host, owner, win, views } = fixture()
    await host.navigate(owner, 'a', 'https://example.com')
    host.focusPage(owner, 'a')
    win.focused = false
    host.setBounds(owner, 'a', bounds)
    expect(views[0].webContents.focusCalls).toBe(0)
    host.focusPage(owner, 'a')
    win.webContents.sent.length = 0
    views[0].webContents.emit('focus')
    expect(win.webContents.sent.at(-1)?.[1]).not.toHaveProperty('focused')
    win.focused = true
    host.setBounds(owner, 'a', { ...bounds, width: 280 })
    expect(views[0].webContents.focusCalls).toBe(0)
    host.setBounds(owner, 'a', null)
    host.focusPage(owner, 'a')
    win.emit('blur')
    host.setBounds(owner, 'a', bounds)
    expect(views[0].webContents.focusCalls).toBe(0)
  })

  test('a page opened from a control that disappears takes focus once it is visible', async () => {
    const { host, owner, views } = fixture()
    await host.navigate(owner, 'a', 'https://example.com')
    host.focusPage(owner, 'a')
    expect(views[0].webContents.focusCalls).toBe(0)
    host.setBounds(owner, 'a', null)
    host.setBounds(owner, 'a', bounds)
    expect(views[0].webContents.focusCalls).toBe(1)
    host.setBounds(owner, 'a', { ...bounds, width: 280 })
    expect(views[0].webContents.focusCalls).toBe(1)
    host.focusPage(owner, 'missing')
  })

  test('untrusted certificates are rejected until the user allows that exact host and certificate', async () => {
    const { host, owner, views } = fixture()
    await host.navigate(owner, 'a', 'https://example.test')
    const contents = views[0]!.webContents
    const verify = (url: string, fingerprint: string, isMainFrame = true) => {
      let trusted: boolean | undefined
      let prevented = false
      contents.emit('certificate-error', { preventDefault: () => { prevented = true } }, url, 'net::ERR_CERT_AUTHORITY_INVALID',
        { fingerprint, issuerName: 'Intranet CA', subjectName: 'intranet.test', validExpiry: 1_900_000_000 }, (value: boolean) => { trusted = value }, isMainFrame)
      expect(prevented).toBe(true)
      return trusted
    }
    await expect(host.allowCertificate(owner, 'a', 'sha256/A')).rejects.toThrow('no longer the one')
    expect(verify('https://intranet.test:8443/sso/login', 'sha256/A')).toBe(false)
    expect(host.getState(owner, 'a').certificate).toEqual({
      url: 'https://intranet.test:8443/sso/login', host: 'intranet.test:8443', error: 'net::ERR_CERT_AUTHORITY_INVALID',
      issuer: 'Intranet CA', subject: 'intranet.test', validExpiry: 1_900_000_000, fingerprint: 'sha256/A'
    })
    expect(verify('https://cdn.test/a.js', 'sha256/B', false), 'subresources are rejected without a prompt').toBe(false)
    expect(host.getState(owner, 'a').certificate?.fingerprint).toBe('sha256/A')
    await expect(host.allowCertificate(owner, 'a', 'sha256/B'), 'a stale dialog cannot allow another certificate').rejects.toThrow('no longer the one')
    await host.allowCertificate(owner, 'a', 'sha256/A')
    expect(contents.url, 'allowing reloads the rejected page').toBe('https://intranet.test:8443/sso/login')
    expect(host.getState(owner, 'a').certificate).toBe(null)
    expect(verify('https://intranet.test:8443/other', 'sha256/A')).toBe(true)
    expect(verify('https://intranet.test:8443/other', 'sha256/C'), 'a changed certificate asks again').toBe(false)
    expect(verify('https://other.test:8443/', 'sha256/A'), 'the exception is per host').toBe(false)
  })

  test('inspect docks the page DevTools below it in the same pane and toggles them off', async () => {
    const { host, owner, views, win } = fixture()
    expect(() => host.inspect(owner, 'a')).toThrow()
    await host.navigate(owner, 'a', 'localhost:3000')
    host.setBounds(owner, 'a', bounds)
    host.inspect(owner, 'a')
    const [page, tools] = views
    expect(page.webContents.devToolsHost).toBe(tools.webContents)
    expect(page.webContents.devTools, 'a docked frontend would reserve its own blank page area').toEqual([{ mode: 'detach', activate: false }])
    expect(host.getState(owner, 'a').devtools).toBe(true)
    const docked = { ...bounds, devtools: { height: 80 } }
    host.setBounds(owner, 'a', docked)
    const pageBox = page.bounds as { y: number; height: number }
    const toolsBox = tools.bounds as { y: number; height: number }
    expect(pageBox.y + pageBox.height, 'no gap between page and DevTools').toBe(toolsBox.y)
    expect(toolsBox.height).toBe(120)
    expect(tools.visible).toBe(true)
    // The top edge of DevTools is the resize handle; main forwards the pointer in renderer CSS px.
    const sent = win.webContents.sent
    const mouse = (type: string, y: number, extra: object = {}, fromPage = false) => {
      let prevented = false
      const contents = fromPage ? page.webContents : tools.webContents
      contents.emit('before-mouse-event', { preventDefault: () => { prevented = true } }, { type, x: 5, y, ...extra })
      return prevented
    }
    const pageEdges = () => page.webContents.sent.filter(([channel]) => channel === 'browser:devtools-page-edge')
    expect(pageEdges().at(-1)).toEqual(['browser:devtools-page-edge', 5 / 1.5])
    expect(mouse('mouseDown', 174, { button: 'left' }, true), 'outside the page edge remains clickable').toBe(false)
    expect(mouse('mouseDown', 177, { button: 'right' }, true)).toBe(false)
    expect(mouse('mouseDown', 177, { button: 'left' }, true), 'the page bottom starts a drag').toBe(true)
    expect(mouse('mouseMove', 177, {}, true)).toBe(true)
    expect(sent.at(-1), 'a page-side drag does not jump').toEqual(['browser:devtools-resize', 'a', 210 / 1.5])
    expect(mouse('mouseMove', 182, {}, true)).toBe(true)
    expect(sent.at(-1)).toEqual(['browser:devtools-resize', 'a', 215 / 1.5])
    host.setBounds(owner, 'a', { ...bounds, devtools: { height: 115 / 1.5 } })
    expect(mouse('mouseMove', 182, {}, true)).toBe(true)
    expect(sent.at(-1), 'the page-side drag tracks layout changes').toEqual(['browser:devtools-resize', 'a', 215 / 1.5])
    expect(mouse('mouseMove', 4)).toBe(true)
    expect(sent.at(-1), 'the same drag continues across into DevTools').toEqual(['browser:devtools-resize', 'a', 222 / 1.5])
    expect(mouse('mouseUp', 4)).toBe(true)
    expect(mouse('mouseMove', 182, {}, true)).toBe(false)
    host.setBounds(owner, 'a', docked)
    page.webContents.getZoomFactor = () => 2
    expect(mouse('mouseMove', 179, {}, true)).toBe(false)
    expect(pageEdges().at(-1), 'the page cursor edge follows page zoom').toEqual(['browser:devtools-page-edge', 2.5])
    page.webContents.emit('dom-ready')
    expect(pageEdges().at(-1), 'the current edge is restored after navigation').toEqual(['browser:devtools-page-edge', 2.5])
    expect(page.webContents.insertedCss.at(-1), 'guest pages receive Pig hover scrollbar defaults').toContain('::-webkit-scrollbar')
    expect(page.webContents.insertedCssOrigins.at(-1), 'guest scrollbar CSS stays at user origin so page styles win').toBe('user')
    const pageModal = (blocked: unknown, documentId = host.getState(owner, 'a').documentId, frame: unknown = page.webContents.mainFrame) => {
      page.webContents.emit('ipc-message', { sender: page.webContents, senderFrame: frame },
        'browser:devtools-page-edge-state', { documentId, blocked })
    }
    pageModal(true, 'stale')
    pageModal(true, host.getState(owner, 'a').documentId, {})
    pageModal('invalid')
    expect(mouse('mouseDown', 177, { button: 'left' }, true), 'invalid modal reports cannot disable resizing').toBe(true)
    pageModal(true)
    expect(mouse('mouseMove', 170, {}, true), 'a modal cancels an existing drag').toBe(false)
    expect(mouse('mouseDown', 177, { button: 'left' }, true), 'the invisible page edge does not swallow modal clicks').toBe(false)
    expect(mouse('mouseDown', 2, { button: 'left' }), 'the DevTools edge remains available').toBe(true)
    expect(mouse('mouseUp', 2)).toBe(true)
    pageModal(false)
    expect(mouse('mouseDown', 177, { button: 'left' }, true), 'closing the modal restores page-side resizing').toBe(true)
    expect(mouse('mouseUp', 177, {}, true)).toBe(true)
    sent.length = 0
    tools.webContents.emit('dom-ready')
    await Promise.resolve()
    const cursorCssKey = String(tools.webContents.insertedCss.length)
    expect(tools.webContents.insertedCss.at(-1)).toContain(`height: ${10 / 1.5}px`)
    expect(tools.webContents.insertedCss.some((css) => css.includes('::-webkit-scrollbar')), 'DevTools keeps its own scrollbars').toBe(false)
    expect(mouse('mouseDown', 10, { button: 'left' }), 'below the edge DevTools get the click').toBe(false)
    expect(mouse('mouseDown', 9, { button: 'right' }), 'right clicks do not start a drag').toBe(false)
    expect(mouse('mouseMove', 10, { button: 'left' })).toBe(false)
    expect(sent.filter(([channel]) => channel === 'browser:devtools-resize')).toEqual([])
    expect(mouse('mouseDown', 9, { button: 'left' }), 'the whole 10 DIP edge starts a drag').toBe(true)
    expect(mouse('mouseMove', 9, { button: 'left' })).toBe(true)
    expect(sent.at(-1), 'the edge does not jump to the pointer when a drag starts').toEqual(['browser:devtools-resize', 'a', 210 / 1.5])
    expect(mouse('mouseMove', 14, { button: 'left' })).toBe(true)
    expect(sent.at(-1)).toEqual(['browser:devtools-resize', 'a', 215 / 1.5])
    host.setBounds(owner, 'a', { ...bounds, devtools: { height: 115 / 1.5 } })
    expect(mouse('mouseMove', 9, { button: 'left' })).toBe(true)
    expect(sent.at(-1), 'a layout update keeps the handle under the pointer').toEqual(['browser:devtools-resize', 'a', 215 / 1.5])
    // Electron mouse events carry no button-state modifiers; a held drag must not end on the first move.
    expect(mouse('mouseMove', -30, { button: 'left' }), 'the drag continues above DevTools').toBe(true)
    expect(sent.at(-1)).toEqual(['browser:devtools-resize', 'a', (215 - 30 - 9) / 1.5])
    expect(mouse('mouseUp', -30, { button: 'left' })).toBe(true)
    expect(mouse('mouseMove', -40, { button: 'left' }), 'after mouseUp hovering no longer resizes').toBe(false)
    tools.webContents.getZoomFactor = () => 2
    expect(mouse('mouseMove', 9)).toBe(false)
    await Promise.resolve()
    await Promise.resolve()
    expect(tools.webContents.insertedCss.at(-1), 'the cursor remains 10 DIP high when DevTools are zoomed').toContain('height: 5px')
    expect(tools.webContents.removedCss).toContain(cursorCssKey)
    expect(mouse('mouseDown', 10, { button: 'left' })).toBe(false)
    expect(mouse('mouseDown', 9, { button: 'left' })).toBe(true)
    expect(mouse('mouseUp', 9, { button: 'left' })).toBe(true)
    expect(mouse('mouseDown', 2, { button: 'left' })).toBe(true)
    host.setBounds(owner, 'a', null)
    expect(tools.visible).toBe(false)
    expect(pageEdges().at(-1), 'hiding the pane removes the page cursor edge').toEqual(['browser:devtools-page-edge', 0])
    expect(mouse('mouseDown', 179, { button: 'left' }, true)).toBe(false)
    host.setBounds(owner, 'a', docked)
    expect(pageEdges().at(-1)).toEqual(['browser:devtools-page-edge', 2.5])
    const resizeMessages = sent.filter(([channel]) => channel === 'browser:devtools-resize').length
    expect(mouse('mouseMove', 15), 'restoring after a lost mouseUp must not resume a drag').toBe(false)
    expect(mouse('mouseDown', 15, { button: 'left' }), 'ordinary clicks after restoring remain usable').toBe(false)
    expect(sent.filter(([channel]) => channel === 'browser:devtools-resize')).toHaveLength(resizeMessages)
    expect(mouse('mouseDown', 177, { button: 'left' }, true)).toBe(true)
    host.setBounds(owner, 'a', null)
    host.setBounds(owner, 'a', docked)
    expect(mouse('mouseMove', 170, {}, true), 'page-side drags also end on hide').toBe(false)
    expect(mouse('mouseDown', 170, { button: 'left' }, true)).toBe(false)
    tools.webContents.close()
    expect(() => { (tools as { webContents?: unknown }).webContents = undefined; page.webContents.emit('devtools-closed') }, 'Electron drops webContents after destruction').not.toThrow()
    expect(host.getState(owner, 'a').devtools, 'the DevTools close button destroys their WebContents').toBe(false)
    expect(pageEdges().at(-1), 'closing DevTools removes the page cursor edge').toEqual(['browser:devtools-page-edge', 0])
    expect(page.webContents.listenerCount('before-mouse-event')).toBe(1)
    host.inspect(owner, 'a')
    expect(page.webContents.listenerCount('before-mouse-event')).toBe(2)
    page.webContents.closeDevTools()
    expect(views[2].webContents.dead, 'closing from DevTools releases the docked view').toBe(true)
    expect(host.getState(owner, 'a').devtools).toBe(false)
    expect((page.bounds as { height: number }).height).toBeGreaterThan(pageBox.height)
    host.inspect(owner, 'a')
    host.inspect(owner, 'a')
    expect(views[3].webContents.dead).toBe(true)
    expect(page.webContents.isDevToolsOpened()).toBe(false)
  })

  test('late cursor styles cannot replace a newer DevTools zoom', async () => {
    const { host, owner, views } = fixture()
    await host.navigate(owner, 'a', 'localhost:3000')
    host.setBounds(owner, 'a', bounds)
    host.inspect(owner, 'a')
    host.setBounds(owner, 'a', { ...bounds, devtools: { height: 80 } })
    const contents = views[1]!.webContents
    let zoom = 1
    const pending: Array<{ css: string; resolve: (key: string) => void }> = []
    contents.getZoomFactor = () => zoom
    contents.insertCSS = (css) => new Promise((resolve) => pending.push({ css, resolve }))
    contents.emit('dom-ready')
    zoom = 2
    contents.emit('before-mouse-event', { preventDefault: () => {} }, { type: 'mouseMove', x: 5, y: 9 })
    expect(pending.map(({ css }) => css.match(/height: [^;]+/)?.[0])).toEqual(['height: 10px', 'height: 5px'])
    pending[1].resolve('new')
    await Promise.resolve()
    pending[0].resolve('old')
    await Promise.resolve()
    expect(contents.removedCss).toEqual(['old'])
    zoom = 1
    contents.emit('before-mouse-event', { preventDefault: () => {} }, { type: 'mouseMove', x: 5, y: 9 })
    pending[2].resolve('latest')
    await Promise.resolve()
    expect(contents.removedCss).toEqual(['old', 'new'])
  })

  test('agent control keeps hidden pages sized, unthrottled and pinned while the session lives', async () => {
    const live = new Set(['session-1'])
    const { host, owner, win, views } = fixture((id) => live.has(id))
    host.setAgent(owner, 'browser:agent', 'session-1')
    const agentView = views[0]!
    expect(agentView.bounds).toEqual({ x: 0, y: 0, width: 1280, height: 800 })
    expect(agentView.visible).toBe(false)
    expect(agentView.webContents.throttling).toBe(false)
    expect(host.getState(owner, 'browser:agent').agentSessionId).toBe('session-1')
    expect(win.webContents.sent.at(-1)).toEqual(['browser:state', expect.objectContaining({ browserId: 'browser:agent', agentSessionId: 'session-1' })])
    for (const id of ['browser:b', 'browser:c', 'browser:d']) await host.navigate(owner, id, 'https://example.test')
    await host.navigate(owner, 'browser:e', 'https://example.test')
    expect(agentView.webContents.dead).toBe(false)
    expect(views[1]!.webContents.dead).toBe(true)
    live.delete('session-1')
    await host.navigate(owner, 'browser:f', 'https://example.test')
    expect(agentView.webContents.dead).toBe(true)
    expect(host.agentOf(owner, 'browser:agent')).toBe('session-1')
    live.add('session-1')
    await host.navigate(owner, 'browser:agent', 'https://example.test')
    const recreated = views.at(-1)!
    expect(recreated.webContents.throttling).toBe(false)
    expect(host.getState(owner, 'browser:agent').agentSessionId).toBe('session-1')
    host.setAgent(owner, 'browser:agent', null)
    expect(recreated.webContents.throttling).toBe(true)
    expect(host.getState(owner, 'browser:agent').agentSessionId).toBeNull()
    host.setAgent(owner, 'browser:agent', 'session-1')
    host.close(owner, 'browser:agent')
    expect(host.agentOf(owner, 'browser:agent')).toBeNull()
  })

  test('agent reads: console per document, isolated evaluation and load waiting', async () => {
    const { host, owner, views } = fixture()
    host.setAgent(owner, 'browser:a', 'session-1')
    const contents = views[0]!.webContents
    await expect(host.evaluate(owner, 'browser:a', 7, 'code')).rejects.toThrow('No HTTP(S) page')
    await host.navigate(owner, 'browser:a', 'https://example.test')
    for (let index = 0; index < 205; index++) contents.emit('console-message', { level: 'error', message: `m${index}`, sourceId: 'app.js', lineNumber: index })
    expect(host.consoleEntries(owner, 'browser:a')).toHaveLength(200)
    expect(host.consoleEntries(owner, 'browser:a')[0]).toEqual({ level: 'error', message: 'm5', source: 'app.js:5' })
    contents.emit('did-start-navigation', {}, 'https://example.test/#x', true, true)
    expect(host.consoleEntries(owner, 'browser:a')).toHaveLength(200)
    contents.emit('did-start-navigation', {}, 'https://example.test/next', false, false)
    expect(host.consoleEntries(owner, 'browser:a')).toHaveLength(200)
    contents.emit('did-start-navigation', {}, 'https://example.test/next', false, true)
    expect(host.consoleEntries(owner, 'browser:a')).toHaveLength(0)

    expect(await host.evaluate(owner, 'browser:a', 7, 'code')).toBe('result')
    expect(contents.evaluated[0]![0]).toBe(7)
    expect(contents.evaluated[0]![1]).toContain('value: await (code)')
    contents.evaluation = async () => { contents.emit('did-start-navigation', {}, 'https://example.test/other', false, true); return 'stale' }
    await expect(host.evaluate(owner, 'browser:a', 7, 'code')).rejects.toThrow('navigated')

    contents.loading = true
    const waiting = host.waitForLoad(owner, 'browser:a', 1000)
    contents.emit('did-stop-loading')
    expect(await waiting).toBe(true)
    expect(await host.waitForLoad(owner, 'browser:a', 5)).toBe(false)
    contents.loading = false
    expect(await host.waitForLoad(owner, 'browser:a', 5)).toBe(true)
    expect(() => host.waitForLoad(owner, 'browser:missing', 5)).toThrow('not open')
  })

  test('page interaction stops before input if control or the document changes during preparation', async () => {
    const { host, owner, views } = fixture()
    host.setAgent(owner, 'browser:a', 'session-1')
    await host.navigate(owner, 'browser:a', 'https://example.test')
    const contents = views[0]!.webContents
    const click = { action: 'click' as const, ref: 'e1' }
    await expect(host.interact(owner, 'browser:a', 'session-2', click)).rejects.toThrow('released')
    expect(contents.evaluated).toHaveLength(0)
    contents.evaluation = async () => {
      host.setAgent(owner, 'browser:a', null)
      return { x: 10, y: 10 }
    }
    const primeCommand = ['Page.captureScreenshot', { format: 'jpeg', quality: 1, fromSurface: true, captureBeyondViewport: false, clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } }]
    await expect(host.interact(owner, 'browser:a', 'session-1', click)).rejects.toThrow('released')
    expect(contents.debuggerCommands).toEqual([primeCommand])
    contents.debuggerCommands = []
    host.setAgent(owner, 'browser:a', 'session-1')
    contents.evaluation = async () => {
      contents.emit('did-start-navigation', {}, 'https://example.test/next', false, true)
      return { x: 10, y: 10 }
    }
    await expect(host.interact(owner, 'browser:a', 'session-1', click)).rejects.toThrow('page changed')
    expect(contents.debuggerCommands).toEqual([primeCommand])
    contents.debuggerCommands = []
    contents.evaluation = async () => contents.evaluated.at(-1)?.[1].includes('browserMotionState') ? 'stable' : { x: 10, y: 10, target: { x: 0, y: 0, width: 20, height: 20 }, targetName: 'Submit' }
    await host.interact(owner, 'browser:a', 'session-1', click)
    expect(contents.debuggerCommands).toEqual([
      primeCommand,
      ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 10 }],
      ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 10, y: 10, button: 'left', clickCount: 1 }],
      ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 10, y: 10, button: 'left', clickCount: 1 }]
    ])
    expect(views[0]!.visible).toBe(false)
    // Warm CDP lease stays attached between rapid agent actions and detaches cleanly on control release.
    expect(contents.debuggerAttached).toBe(true)
    const overlayPush = contents.sent.findLast(([channel]) => channel === BROWSER_AGENT_OVERLAY_CHANNEL)
    expect(overlayPush?.[1]).toMatchObject({ active: true, cursor: { x: 10, y: 10 }, target: { x: 0, y: 0, width: 20, height: 20 } })
    host.setAgent(owner, 'browser:a', null)
    expect(contents.debuggerAttached).toBe(false)
    expect(contents.sent.at(-1)).toEqual([BROWSER_AGENT_OVERLAY_CHANNEL, expect.objectContaining({ active: false })])
  })

  test('agent overlay tracks activity, hides during screenshots, scales retina captures and validates guest takeover', async () => {
    const { host, owner, win, views } = fixture()
    host.setAgent(owner, 'browser:a', 's1')
    await host.navigate(owner, 'browser:a', 'https://example.test/')
    const contents = views[0]!.webContents
    const docId = host.getState(owner, 'browser:a').documentId
    host.setAgentActivity(owner, 'browser:a', 's1', 'Reading page…')
    expect(contents.sent.at(-1)).toEqual([BROWSER_AGENT_OVERLAY_CHANNEL, expect.objectContaining({ active: true, label: 'Reading page…' })])
    // Guest takeover validates frame, documentId and active control; takeover pauses immediately and return/stop notify the host window.
    contents.emit('ipc-message', { sender: contents, senderFrame: {} }, BROWSER_AGENT_TAKEOVER_CHANNEL, { documentId: docId, action: 'takeover' })
    contents.emit('ipc-message', { sender: contents, senderFrame: contents.mainFrame }, BROWSER_AGENT_TAKEOVER_CHANNEL, { documentId: 'stale', action: 'takeover' })
    expect(host.agentControlMode(owner, 'browser:a')).toBe('agent')
    expect(win.webContents.sent.filter(([channel]) => channel === BROWSER_AGENT_TAKEOVER_CHANNEL)).toEqual([])
    contents.emit('ipc-message', { sender: contents, senderFrame: contents.mainFrame }, BROWSER_AGENT_TAKEOVER_CHANNEL, { documentId: docId, action: 'takeover' })
    expect(host.agentControlMode(owner, 'browser:a')).toBe('user')
    expect(host.getState(owner, 'browser:a').agentControlMode).toBe('user')
    expect(contents.sent.findLast(([c]) => c === BROWSER_AGENT_OVERLAY_CHANNEL)?.[1]).toMatchObject({ active: true, mode: 'user' })
    await expect(host.interact(owner, 'browser:a', 's1', { action: 'click', ref: 'e1' })).rejects.toThrow('hard stop')
    contents.emit('ipc-message', { sender: contents, senderFrame: contents.mainFrame }, BROWSER_AGENT_TAKEOVER_CHANNEL, { documentId: docId, action: 'return' })
    expect(host.agentControlMode(owner, 'browser:a')).toBe('agent')
    expect(win.webContents.sent.filter(([channel]) => channel === BROWSER_AGENT_TAKEOVER_CHANNEL)).toEqual([
      [BROWSER_AGENT_TAKEOVER_CHANNEL, { browserId: 'browser:a', action: 'return', sessionId: 's1' }]
    ])
    contents.emit('ipc-message', { sender: contents, senderFrame: contents.mainFrame }, BROWSER_AGENT_TAKEOVER_CHANNEL, { documentId: docId, action: 'stop' })
    expect(win.webContents.sent.filter(([channel]) => channel === BROWSER_AGENT_TAKEOVER_CHANNEL).at(-1)).toEqual(
      [BROWSER_AGENT_TAKEOVER_CHANNEL, { browserId: 'browser:a', action: 'stop', sessionId: 's1' }]
    )
    // Hidden retina agent screenshot scales to CSS pixels via clip.scale = 1/dpr and hides overlay during capture.
    contents.evaluation = async () => {
      const code = contents.evaluated.at(-1)?.[1] ?? ''
      if (code.includes('browserMotionState')) return 'stable'
      if (code.includes('pinBrowserScreenshot')) return { width: 1280, height: 800, scrollX: 0, scrollY: 120, dpr: 2 }
      return true
    }
    const overlayBefore = contents.sent.filter(([c]) => c === BROWSER_AGENT_OVERLAY_CHANNEL).length
    await host.capture(owner, 'browser:a', 's1')
    expect(contents.debuggerCommands.at(-1)).toEqual(['Page.captureScreenshot', {
      format: 'png', fromSurface: true, captureBeyondViewport: false,
      clip: { x: 0, y: 120, width: 1280, height: 800, scale: 0.5 }
    }])
    const overlayAfter = contents.sent.filter(([c]) => c === BROWSER_AGENT_OVERLAY_CHANNEL).slice(overlayBefore)
    expect(overlayAfter.map(([, p]) => (p as { hidden?: boolean }).hidden)).toEqual([true, undefined])
    // Visible retina agent screenshot resizes to CSS viewport pixels.
    let resizedTo: unknown
    contents.capturePage = async () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 2560, height: 1600 }),
      resize: (opts: unknown) => { resizedTo = opts; return { isEmpty: () => false, toPNG: () => Buffer.from('scaled'), toJPEG: () => Buffer.from('jpg') } },
      toPNG: () => Buffer.from('raw'),
      toJPEG: () => Buffer.from('jpg')
    })
    host.setBounds(owner, 'browser:a', bounds)
    const visibleShot = await host.capture(owner, 'browser:a', 's1')
    expect(resizedTo).toEqual({ width: 1280, height: 800, quality: 'good' })
    expect(visibleShot.data).toBe(Buffer.from('scaled').toString('base64'))
    // Ending an agent run hides the in-page overlay and releases the warm CDP lease while keeping the tab paired.
    expect(contents.debuggerAttached).toBe(true)
    expect(host.isAgentBusy(owner, 'browser:a')).toBe(true)
    expect(host.getState(owner, 'browser:a').agentActive).toBe(true)
    host.setAgentIdle(owner, 'browser:a', 's1')
    expect(contents.debuggerAttached).toBe(false)
    expect(host.isAgentBusy(owner, 'browser:a')).toBe(false)
    expect(host.getState(owner, 'browser:a').agentActive).toBeUndefined()
    expect(contents.sent.at(-1)).toEqual([BROWSER_AGENT_OVERLAY_CHANNEL, expect.objectContaining({ active: false })])
    expect(host.agentOf(owner, 'browser:a')).toBe('s1')
    // User-paused control keeps the overlay visible and tab busy when the agent run finishes after hard-stopping.
    host.setAgentControlMode(owner, 'browser:a', 'user')
    expect(host.isAgentBusy(owner, 'browser:a')).toBe(true)
    const beforeIdleInUserMode = contents.sent.length
    host.setAgentIdle(owner, 'browser:a', 's1')
    expect(contents.sent.length).toBe(beforeIdleInUserMode)
    expect(host.isAgentBusy(owner, 'browser:a')).toBe(true)
    host.closeWindow(owner)
  })

  test('pending upload approval is cancelled on navigation, release/reacquire, transfer, destruction and close', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pig-browser-approval-host-'))
    const file = join(dir, 'upload.txt')
    await writeFile(file, 'content')
    try {
      for (const change of ['navigation', 'same-document', 'in-page-commit', 'release-reacquire', 'transfer-reacquire', 'switch', 'close', 'window-close', 'crash'] as const) {
        const { host, owner, views } = fixture()
        host.setAgent(owner, 'browser:a', 'session-1')
        await host.navigate(owner, 'browser:a', 'https://example.test/form?secret=hidden')
        const contents = views[0]!.webContents
        contents.evaluation = async () => [[[0, 'html']]]
        let entered!: () => void, allow!: () => void
        const ready = new Promise<void>(resolve => { entered = resolve })
        const answer = new Promise<void>(resolve => { allow = resolve })
        let approvalSignal: AbortSignal | undefined
        let page: unknown
        const pending = host.upload(owner, 'browser:a', 'session-1', 'e1', [file], {
          loadTimeout: 1000, assertPolicy() {},
          async approve(info, _files, signal) { page = info; approvalSignal = signal; entered(); await answer }
        })
        await ready
        expect(page).toEqual({ url: 'https://example.test/form?secret=hidden', title: '' })
        if (change === 'navigation') contents.emit('did-start-navigation', {}, 'https://example.test/other', false, true)
        if (change === 'same-document') contents.emit('did-start-navigation', {}, 'https://example.test/#other', true, true)
        if (change === 'in-page-commit') contents.emit('did-navigate-in-page', {}, 'https://example.test/#other', true)
        if (change === 'release-reacquire') { host.setAgent(owner, 'browser:a', null); host.setAgent(owner, 'browser:a', 'session-1') }
        if (change === 'transfer-reacquire') { host.setAgent(owner, 'browser:a', 'session-2'); host.setAgent(owner, 'browser:a', 'session-1') }
        if (change === 'switch') { host.setAgent(owner, 'browser:a', null); host.setAgent(owner, 'browser:b', 'session-1') }
        if (change === 'close') host.close(owner, 'browser:a')
        if (change === 'window-close') host.closeWindow(owner)
        if (change === 'crash') contents.emit('render-process-gone', {}, { reason: 'crashed' })
        await expect(pending).rejects.toThrow(/cancelled/)
        expect(approvalSignal?.aborted).toBe(true)
        allow()
        await Promise.resolve()
        expect(contents.debuggerCommands).toEqual([])
        host.closeWindow(owner)
      }
      const { host, owner, views } = fixture()
      host.setAgent(owner, 'browser:a', 'session-1')
      await host.navigate(owner, 'browser:a', 'https://example.test/')
      const contents = views[0]!.webContents
      contents.loading = true
      const pending = host.upload(owner, 'browser:a', 'session-1', 'e1', [file], {
        loadTimeout: 1000, assertPolicy() {}, async approve() { throw new Error('must not ask') }
      })
      host.setAgent(owner, 'browser:a', null)
      host.setAgent(owner, 'browser:a', 'session-1')
      await expect(pending).rejects.toThrow(/cancelled/)
      contents.loading = false
      contents.emit('did-stop-loading')
      expect(contents.evaluated).toEqual([])
      host.closeWindow(owner)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  test('agent takeover reloads the saved URL of an evicted tab without waiting for it to become visible', async () => {
    const { host, owner, views } = fixture()
    await host.navigate(owner, 'browser:a', 'https://example.test/saved')
    const oldDocument = host.getState(owner, 'browser:a').documentId
    for (const id of ['b', 'c', 'd', 'e']) await host.navigate(owner, `browser:${id}`, 'https://example.test/other')
    expect(views[0]!.webContents.dead).toBe(true)
    host.setAgent(owner, 'browser:a', 'session-1')
    const restored = views.at(-1)!
    expect(restored.webContents.url).toBe('https://example.test/saved')
    expect(host.getState(owner, 'browser:a').documentId).not.toBe(oldDocument)
    expect(restored.visible).toBe(false)
    expect(restored.webContents.throttling).toBe(false)
    expect(await host.evaluate(owner, 'browser:a', 1207, 'snapshot')).toBe('result')
    expect(await host.capture(owner, 'browser:a')).toMatchObject({ mimeType: 'image/png' })
    let reloads = 0
    restored.webContents.loadURL = async () => { reloads++ }
    host.setAgent(owner, 'browser:a', 'session-1')
    host.setBounds(owner, 'browser:a', bounds)
    expect(reloads).toBe(0)
  })

  test('never-shown pages request a CDP frame without showing or selecting their view', async () => {
    const { host, owner, views } = fixture()
    host.setAgent(owner, 'browser:hidden', 'session-1')
    await host.navigate(owner, 'browser:hidden', 'https://example.test')
    const view = views[0]!
    view.webContents.capturePage = async () => { throw new Error('Current display surface not available for capture') }
    expect(await host.capture(owner, 'browser:hidden')).toEqual({ mimeType: 'image/png', data: Buffer.from('png').toString('base64') })
    expect(view.visible).toBe(false)
    expect(view.webContents.debuggerAttached).toBe(false)
    expect(view.webContents.debuggerCommands).toEqual([['Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }]])
  })

  test('hidden input produces a frame once per document, retries failures and never activates the view', async () => {
    const { host, owner, views } = fixture()
    host.setAgent(owner, 'hidden', 's1')
    await host.navigate(owner, 'hidden', 'https://example.test/')
    const contents = views[0]!.webContents
    contents.evaluation = async () => contents.evaluated.at(-1)?.[1].includes('browserMotionState') ? 'stable' : { x: 10, y: 20 }
    const click = { action: 'click' as const, ref: 'e1' }
    const send = contents.debugger.sendCommand
    contents.debugger.sendCommand = async () => { throw new Error('frame failed') }
    await expect(host.interact(owner, 'hidden', 's1', click)).rejects.toThrow('frame failed')
    expect(contents.debuggerCommands).toEqual([])
    contents.debugger.sendCommand = send
    await host.interact(owner, 'hidden', 's1', click)
    await host.interact(owner, 'hidden', 's1', { action: 'hover', ref: 'e1' })
    const methods = () => contents.debuggerCommands.map(command => (command as unknown[])[0])
    expect(methods()).toEqual(['Page.captureScreenshot', ...Array(4).fill('Input.dispatchMouseEvent')])
    await host.navigate(owner, 'hidden', 'https://example.test/next')
    await host.interact(owner, 'hidden', 's1', click)
    expect(methods().filter(method => method === 'Page.captureScreenshot')).toHaveLength(2)
    expect(views[0]!.visible).toBe(false)
    expect(contents.focusCalls).toBe(0)
    host.closeWindow(owner)
  })

  test('visible views also produce a frame once per document before agent input', async () => {
    const { host, owner, views } = fixture()
    host.setAgent(owner, 'visible', 's1')
    host.setBounds(owner, 'visible', bounds)
    await host.navigate(owner, 'visible', 'https://example.test/')
    const contents = views[0]!.webContents
    contents.evaluation = async () => contents.evaluated.at(-1)?.[1].includes('browserMotionState') ? 'stable' : { x: 10, y: 20 }
    expect(views[0]!.visible).toBe(true)
    await host.interact(owner, 'visible', 's1', { action: 'click', ref: 'e1' })
    await host.interact(owner, 'visible', 's1', { action: 'hover', ref: 'e1' })
    const methods = contents.debuggerCommands.map(command => (command as unknown[])[0])
    expect(methods).toEqual(['Page.captureScreenshot', ...Array(4).fill('Input.dispatchMouseEvent')])
    expect(contents.focusCalls).toBe(0)
    host.closeWindow(owner)
  })

  test('agent screenshots bind coordinates to one interaction, document and control lease', async () => {
    const { host, owner, views } = fixture()
    host.setAgent(owner, 'a', 's1')
    await host.navigate(owner, 'a', 'https://example.test/')
    const contents = views[0]!.webContents
    contents.evaluation = async () => {
      const code = contents.evaluated.at(-1)?.[1] ?? ''
      return code.includes('browserMotionState') ? 'stable' : code.includes('pinBrowserScreenshot')
        ? { width: 1280, height: 800 } : { x: 10, y: 20 }
    }
    const shot = await host.capture(owner, 'a', 's1')
    const scripts = contents.evaluated.map(([, code]) => code)
    expect(scripts.findIndex(code => code.includes('browserMotionState'))).toBeLessThan(scripts.findIndex(code => code.includes('pinBrowserScreenshot')))
    expect(shot.viewport).toEqual({ width: 1280, height: 800 })
    expect(shot.screenshotId).toBeString()
    const point = { x: 10, y: 20, screenshotId: shot.screenshotId! }
    await host.interact(owner, 'a', 's1', { action: 'hover', ...point })
    await expect(host.interact(owner, 'a', 's1', { action: 'click', ...point })).rejects.toThrow('stale screenshot')
    const released = await host.capture(owner, 'a', 's1')
    host.setAgent(owner, 'a', null)
    host.setAgent(owner, 'a', 's1')
    await expect(host.interact(owner, 'a', 's1', { action: 'click', ...point, screenshotId: released.screenshotId! })).rejects.toThrow('stale screenshot')
    const navigated = await host.capture(owner, 'a', 's1')
    contents.emit('did-navigate-in-page', {}, 'https://example.test/#next', true)
    await expect(host.interact(owner, 'a', 's1', { action: 'click', ...point, screenshotId: navigated.screenshotId! })).rejects.toThrow('stale screenshot')
    let finish!: () => void
    let entered!: () => void
    const started = new Promise<void>(resolve => { entered = resolve })
    contents.capturePage = async () => {
      entered()
      await new Promise<void>(resolve => { finish = resolve })
      return { isEmpty: () => false, toPNG: () => Buffer.from('png'), toJPEG: () => Buffer.from('jpg') }
    }
    host.setBounds(owner, 'a', bounds)
    const pending = host.capture(owner, 'a', 's1')
    await started
    host.setAgent(owner, 'a', null)
    host.setAgent(owner, 'a', 's1')
    finish()
    await expect(pending).rejects.toThrow('released or transferred')
    host.closeWindow(owner)
  })

  test('overlay snapshots include visible DevTools and discard a closed DevTools capture', async () => {
    const { host, owner, views } = fixture()
    await host.navigate(owner, 'a', 'https://example.com')
    host.setBounds(owner, 'a', bounds)
    const pageImage = `data:image/jpeg;base64,${Buffer.from('jpg').toString('base64')}`
    expect(await host.snapshot(owner, 'a')).toEqual({ page: pageImage, devtools: null })
    host.inspect(owner, 'a')
    host.setBounds(owner, 'a', { ...bounds, devtools: { height: 80 } })
    const tools = views[1]!.webContents
    const image = await tools.capturePage()
    tools.capturePage = async () => ({ ...image, toJPEG: () => Buffer.from('tools') })
    expect(await host.snapshot(owner, 'a')).toEqual({
      page: pageImage, devtools: `data:image/jpeg;base64,${Buffer.from('tools').toString('base64')}`
    })
    tools.capturePage = async () => { throw new Error('tools capture failed') }
    await expect(host.snapshot(owner, 'a')).rejects.toThrow('tools capture failed')
    tools.capturePage = async () => ({ ...image, isEmpty: () => true })
    await expect(host.snapshot(owner, 'a')).rejects.toThrow('DevTools snapshot is empty')
    let finish!: (value: typeof image) => void
    tools.capturePage = () => new Promise(resolve => { finish = resolve })
    const pending = host.snapshot(owner, 'a')
    host.inspect(owner, 'a')
    finish(image)
    expect(await pending).toBeNull()
    host.closeWindow(owner)
  })

  test('capture rejects blank/loading pages and returns PNG; capture race rejects', async () => {
    const { host, owner, views } = fixture()
    await expect(host.capture(owner, 'a')).rejects.toThrow()
    host.setBounds(owner, 'a', bounds)
    await expect(host.capture(owner, 'a')).rejects.toThrow()
    await host.navigate(owner, 'a', 'https://example.com')
    views[0].webContents.loading = true
    await expect(host.capture(owner, 'a')).rejects.toThrow()
    views[0].webContents.loading = false
    expect(await host.capture(owner, 'a')).toEqual({ mimeType: 'image/png', data: Buffer.from('png').toString('base64') })
    const capture = host.capture(owner, 'a')
    host.close(owner, 'a')
    await expect(capture).rejects.toThrow()
    expect(await host.snapshot(owner, 'a')).toBeNull()
  })
})
