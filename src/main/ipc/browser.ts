/** Independent browser panes belong to the creating UI window, never to a Pi session or page guest. */
import { t } from '../i18n'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, clipboard, shell, ipcMain, session, View, WebContentsView, BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { BrowserHost } from '../features/browser/host'
import { BrowserCacheController } from '../features/browser/cache'
import { BrowserCookieImporter } from '../features/browser/cookies/importer'
import { BrowserAgentController } from '../features/browser/agent'
import { registerBrowserAgentHost, registerBrowserSessionCleanup } from '../features/browser/agent-host'
import { assertBrowserSender, isBrowserUrl, normalizeBrowserUrl } from '../features/browser/validation'
import { saveBrowserTabUrl, forgetBrowserTabUrl } from '../open-project-sessions'
import { browserHistory as history, BrowserHistoryRecorder } from '../features/browser/history'
import { fetchFavicon } from '../features/browser/favicon'
import { sendToAllWindows } from './send'
import { windowForEvent } from './window'
import { requestReply, type PendingReply } from './pending-reply'
import { BROWSER_CLOSE_TAB_CHANNEL } from '../../shared/browser'
import type { BrowserBounds, BrowserPickerOptions, BrowserCookieScope, BrowserAgentOpenRequest, BrowserPopupRequest } from '../../shared/browser'
import type { PermissionMode } from '../../shared/permissions'

/** Live Pi and GUI external-agent sessions, for agent browser control. Without it the browser tools report the browser unavailable. */
export interface BrowserSessions {
  sessionWindow(sessionId: string): BrowserWindow | undefined
  isSessionLive(sessionId: string): boolean
  /** Exact worktree path, empty for Chat, undefined if no longer live. */
  sessionScope(sessionId: string): string | undefined
  permissionMode?(sessionId: string): PermissionMode
}

interface PendingOpen extends PendingReply<{ browserId: string } | { error: string }> {
  win: BrowserWindow
  sessionId: string
  action?: 'activate' | 'close'
  browserId?: string
}

export function registerBrowserIpc(sessions?: BrowserSessions): void {
  const visits = new BrowserHistoryRecorder(history, fetchFavicon)
  const owners = new Map<string, BrowserWindow>()
  const scopes = new Map<string, string>()
  const pendingOpens = new Map<string, PendingOpen>()
  const pendingPopups = new Map<string, { win: BrowserWindow; sourceId: string; timer: ReturnType<typeof setTimeout> }>()
  const watched = new WeakSet<BrowserWindow>()
  const reloading = new WeakSet<BrowserWindow>()
  const browserSession = session.fromPartition('persist:pig-browser')
  const cookies = new BrowserCookieImporter(browserSession.cookies)
  const cache = new BrowserCacheController(
    () => app.getPath('userData'),
    () => browserSession,
    () => session.defaultSession
  )
  // DevTools front-end gets a default sandboxed view; only the inspected page uses the guest preload.
  const webPreferences: Electron.WebPreferences = {
    preload: join(dirname(fileURLToPath(import.meta.url)), '../preload/browser-guest.cjs'),
    partition: 'persist:pig-browser', sandbox: true, contextIsolation: true,
    nodeIntegration: false, webSecurity: true, webviewTag: false
  }
  const host = new BrowserHost((kind, contents) => kind === 'devtools' ? new WebContentsView()
    : new WebContentsView(contents ? { webContents: contents } : { webPreferences }), (sessionId) => sessions?.isSessionLive(sessionId) ?? false, () => new View(), (browserId, url) => {
    // Page events have no caller to hand a failed write to; navigation goes on and main logs it.
    void saveBrowserTabUrl(browserId, url).catch((error) => console.error('Browser URL persistence failed:', error))
  }, visits, { webPreferences, opened: (win, sourceId, browserId, background) => {
    if (reloading.has(win) || owners.get(sourceId) !== win || !scopes.has(sourceId)) {
      throw new Error('Browser popup source is no longer available')
    }
    owners.set(browserId, win)
    scopes.set(browserId, scopes.get(sourceId)!)
    const timer = setTimeout(() => discardPopup(browserId), 15_000)
    pendingPopups.set(browserId, { win, sourceId, timer })
    const request: BrowserPopupRequest = { browserId, sourceBrowserId: sourceId, background }
    try { win.webContents.send('browser:popup-request', request) }
    catch (error) { discardPopup(browserId); throw error }
  }, closed: (win, id) => {
    closeBrowser(win, id)
    win.webContents.send(BROWSER_CLOSE_TAB_CHANNEL, id)
  } })
  function discardPopup(id: string): void {
    const pending = pendingPopups.get(id)
    if (!pending) return
    clearTimeout(pending.timer)
    pendingPopups.delete(id)
    if (pending.win.isDestroyed() || pending.win.webContents.isDestroyed()) host.closeWindow(pending.win)
    else host.close(pending.win, id)
    owners.delete(id)
    scopes.delete(id)
    visits.forget(id)
    void forgetBrowserTabUrl(id).catch(error => console.error('Browser URL cleanup failed:', error))
  }
  function closeBrowser(win: BrowserWindow, id: string): void {
    for (const [popupId, pending] of pendingPopups) {
      if (popupId === id || (pending.win === win && pending.sourceId === id)) discardPopup(popupId)
    }
    host.close(win, id)
    owners.delete(id)
    scopes.delete(id)
    visits.forget(id)
    void forgetBrowserTabUrl(id).catch(error => console.error('Browser URL cleanup failed:', error))
  }
  registerBrowserSessionCleanup((sessionId) => {
    for (const [id, win] of owners) {
      if (!win.isDestroyed() && host.agentOf(win, id) === sessionId) host.setAgent(win, id, null)
    }
  })
  function requestTab(win: BrowserWindow, sessionId: string, signal?: AbortSignal, change?: { action: 'activate' | 'close'; browserId: string }): Promise<string> {
    if (reloading.has(win) || win.isDestroyed() || win.webContents.isDestroyed()) throw new Error('Browser UI is reloading')
    return requestReply(pendingOpens, { win, sessionId, ...change }, requestId => {
      const cwd = change ? undefined : sessions?.sessionScope(sessionId)
      const request: BrowserAgentOpenRequest = change
        ? { requestId, sessionId, ...change }
        : { requestId, sessionId, ...(cwd !== undefined ? { cwd } : {}) }
      win.webContents.send('browser:agent-open-request', request)
    }, { signal, timeoutMs: 15_000, timeoutMessage: 'The window did not open a browser tab in time' }).then(result => {
      if ('error' in result) throw new Error(result.error)
      return result.browserId
    })
  }
  if (sessions) {
    registerBrowserAgentHost(new BrowserAgentController({
      host, requestTab,
      activateTab: async (win, sessionId, browserId, signal) => { await requestTab(win, sessionId, signal, { action: 'activate', browserId }) },
      closeTab: async (win, sessionId, browserId, signal) => {
        signal?.throwIfAborted()
        // Retire main ownership before asking UI to remove the tab: no other agent can acquire it
        // while the renderer round-trip is pending. A late UI close remains idempotent.
        closeBrowser(win, browserId)
        await requestTab(win, sessionId, signal, { action: 'close', browserId })
      },
      sessionWindow: sessions.sessionWindow,
      isSessionLive: sessions.isSessionLive,
      ...(sessions.permissionMode ? { permissionMode: sessions.permissionMode } : {}),
      browsers: (win, sessionId) => {
        const scope = sessions.sessionScope(sessionId)
        return scope === undefined ? [] : [...owners]
          .filter(([id, owner]) => owner === win && scopes.get(id) === scope).map(([id]) => id)
      }
    }))
  }
  function ui(event: IpcMainInvokeEvent, id: string): BrowserWindow {
    const win = windowForEvent(event)
    assertBrowserSender(event, win)
    if (reloading.has(win)) throw new Error('Browser UI is reloading')
    if (typeof id !== 'string' || !/^browser:[a-z\d-]{1,128}$/i.test(id)) throw new Error('Invalid browser id')
    return win
  }
  function owner(event: IpcMainInvokeEvent, id: string): BrowserWindow {
    const win = ui(event, id)
    if (owners.get(id) !== win) throw new Error('Browser pane does not belong to this window')
    return win
  }
  ipcMain.handle('browser:create', (event, id: string, cwd: unknown, url?: unknown) => {
    const win = ui(event, id)
    if (owners.has(id) && owners.get(id) !== win) throw new Error('Browser pane belongs to another window')
    if (typeof cwd !== 'string') throw new Error('Invalid browser worktree scope')
    if (scopes.has(id) && scopes.get(id) !== cwd) throw new Error('Browser pane belongs to another worktree scope')
    const restored = url === undefined ? undefined : normalizeBrowserUrl(url)
    owners.set(id, win)
    scopes.set(id, cwd)
    if (restored) host.retainUrl(win, id, restored)
    if (!watched.has(win)) {
      watched.add(win)
      const clear = () => {
        for (const [id, owner] of owners) {
          if (owner !== win) continue
          owners.delete(id)
          scopes.delete(id)
          visits.forget(id)
        }
        for (const [id, pending] of pendingPopups) if (pending.win === win) discardPopup(id)
        for (const pending of [...pendingOpens.values()]) if (pending.win === win) pending.fail(new Error('Browser UI was reloaded or closed'))
        host.closeWindow(win)
      }
      // Renderer teardown cannot reliably run React cleanup. Native panes must not outlive
      // their owning UI document, including DevTools and previews hidden in the LRU cache.
      win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
        if (!isMainFrame || isInPlace) return
        reloading.add(win)
        clear()
      })
      win.webContents.on('render-process-gone', () => {
        reloading.add(win)
        clear()
      })
      win.webContents.on('dom-ready', () => reloading.delete(win))
      win.once('closed', clear)
    }
    return host.getState(win, id)
  })
  function cookieContext(event: IpcMainInvokeEvent, id: string): () => string {
    owner(event, id)
    // Revalidate after every asynchronous read/write so a reload/close cannot authorize late imports.
    return () => host.getState(owner(event, id), id).url
  }
  ipcMain.handle('browser:list-cookie-sources', (event, id: string) => cookies.list(cookieContext(event, id)))
  ipcMain.handle('browser:preview-cookies', (event, id: string, sourceId: string, scope: BrowserCookieScope) => cookies.preview(cookieContext(event, id), sourceId, scope))
  ipcMain.handle('browser:import-cookies', (event, id: string, sourceId: string, scope: BrowserCookieScope, expectedSite: string | null) => cookies.import(cookieContext(event, id), sourceId, scope, expectedSite))
  ipcMain.handle('browser:clear-site-cookies', (event, id: string, expectedSite: string) => cookies.clear(cookieContext(event, id), expectedSite))
  ipcMain.handle('browser:accept-popup', (event, id: string, sourceId: string) => {
    const win = owner(event, id)
    const pending = pendingPopups.get(id)
    if (!pending || pending.win !== win || pending.sourceId !== sourceId ||
      owners.get(sourceId) !== win || scopes.get(id) !== scopes.get(sourceId)) {
      throw new Error('Browser popup is no longer available')
    }
    const state = host.acceptPopup(win, id)
    clearTimeout(pending.timer)
    pendingPopups.delete(id)
    return state
  })
  ipcMain.handle('browser:get-state', (event, id: string) => host.getState(owner(event, id), id))
  ipcMain.handle('browser:navigate', async (event, id: string, url: string, fromAddressBar?: unknown) => {
    const win = owner(event, id)
    if (fromAddressBar !== true) return host.navigate(win, id, url)
    await visits.typedNavigation(id, () => host.navigate(win, id, url))
  })
  ipcMain.handle('browser:back', (event, id: string) => host.history(owner(event, id), id, 'back'))
  ipcMain.handle('browser:forward', (event, id: string) => host.history(owner(event, id), id, 'forward'))
  ipcMain.handle('browser:reload', (event, id: string) => host.history(owner(event, id), id, 'reload'))
  ipcMain.handle('browser:set-bounds', (event, id: string, bounds: BrowserBounds | null) => {
    // Cleanup can arrive after the tab closed; hiding never creates a page or crosses windows.
    if (bounds === null) {
      const win = ui(event, id)
      if (owners.has(id) && owners.get(id) !== win) throw new Error('Browser pane belongs to another window')
      return host.setBounds(win, id, null)
    }
    return host.setBounds(owner(event, id), id, bounds)
  })
  ipcMain.handle('browser:set-selecting', (event, id: string, selecting: boolean, options?: BrowserPickerOptions) => host.setSelecting(owner(event, id), id, selecting, options))
  ipcMain.handle('browser:remove-annotations', (event, id: string, ids: string[]) => host.removeAnnotations(owner(event, id), id, ids))
  ipcMain.handle('browser:capture', (event, id: string) => host.capture(owner(event, id), id))
  ipcMain.handle('browser:snapshot', (event, id: string) => host.snapshot(owner(event, id), id))
  function currentUrl(event: IpcMainInvokeEvent, id: string): string {
    const url = host.getState(owner(event, id), id).url
    if (!isBrowserUrl(url)) throw new Error('No HTTP(S) page is open')
    return url
  }
  ipcMain.handle('browser:copy-url', (event, id: string) => clipboard.writeText(currentUrl(event, id)))
  ipcMain.handle('browser:open-external', (event, id: string) => shell.openExternal(currentUrl(event, id)))
  ipcMain.handle('browser:release-agent', (event, id: string, expectedSessionId?: string) => {
    const win = owner(event, id)
    if (expectedSessionId !== undefined && host.agentOf(win, id) !== expectedSessionId) throw new Error(t('browser.agentControlChanged'))
    host.setAgent(win, id, null)
  })
  ipcMain.handle('browser:take-over-agent', (event, id: string, expectedSessionId?: string) => {
    const win = owner(event, id)
    if (expectedSessionId !== undefined && host.agentOf(win, id) !== expectedSessionId) throw new Error(t('browser.agentControlChanged'))
    host.setAgentControlMode(win, id, 'user')
  })
  ipcMain.handle('browser:return-agent', (event, id: string, expectedSessionId?: string) => {
    const win = owner(event, id)
    if (expectedSessionId !== undefined && host.agentOf(win, id) !== expectedSessionId) throw new Error(t('browser.agentControlChanged'))
    host.setAgentControlMode(win, id, 'agent')
  })
  ipcMain.handle('browser:agent-open-answer', (event, requestId: string, result: { browserId: string } | { error: string }) => {
    const win = windowForEvent(event)
    assertBrowserSender(event, win)
    const pending = typeof requestId === 'string' ? pendingOpens.get(requestId) : undefined
    if (!pending || pending.win !== win) throw new Error('Unknown browser open request')
    if (result && typeof result === 'object' && 'error' in result && typeof result.error === 'string') {
      pending.settle({ error: result.error.slice(0, 1000) })
    } else if (result && typeof result === 'object' && 'browserId' in result && typeof result.browserId === 'string'
      && (pending.browserId === undefined || result.browserId === pending.browserId)
      && (owners.get(result.browserId) === win || (pending.action === 'close' && !owners.has(result.browserId)))) {
      if (!sessions?.isSessionLive(pending.sessionId) || sessions.sessionWindow(pending.sessionId) !== win) {
        pending.fail(new Error('The requesting session is no longer open'))
      } else if (pending.action !== 'close' && scopes.get(result.browserId) !== sessions.sessionScope(pending.sessionId)) {
        pending.fail(new Error('Browser tab belongs to another worktree or Chat scope'))
      } else if (pending.action === 'activate' && host.agentOf(win, result.browserId) !== pending.sessionId) {
        pending.fail(new Error('Browser control was released or transferred'))
      } else {
        pending.settle({ browserId: result.browserId })
      }
    } else {
      pending.fail(new Error('Invalid browser open answer'))
      throw new Error('Invalid browser open answer')
    }
  })
  ipcMain.handle('browser:inspect', (event, id: string) => host.inspect(owner(event, id), id))
  ipcMain.handle('browser:allow-certificate', (event, id: string, fingerprint: unknown) => host.allowCertificate(owner(event, id), id, fingerprint))
  ipcMain.handle('browser:close', (event, id: string) => {
    const win = ui(event, id)
    if (owners.has(id) && owners.get(id) !== win) throw new Error('Browser pane belongs to another window')
    closeBrowser(win, id)
  })
  ipcMain.handle('browser:history-query', (event, text: unknown, limit: unknown) => {
    assertBrowserSender(event, windowForEvent(event))
    return history.query(text, limit)
  })
  ipcMain.handle('browser:history-list', (event, text: unknown, cursor: unknown, limit: unknown) => {
    assertBrowserSender(event, windowForEvent(event))
    return history.list(text, cursor, limit)
  })
  ipcMain.handle('browser:history-remove', (event, url: unknown) => {
    assertBrowserSender(event, windowForEvent(event))
    return history.remove(url)
  })
  ipcMain.handle('browser:focus-page', (event, id: string) => host.focusPage(owner(event, id), id))
  ipcMain.handle('browser:blur-page', (event, id: string) => {
    const win = ui(event, id)
    if (owners.has(id) && owners.get(id) !== win) throw new Error('Browser pane belongs to another window')
    if (owners.get(id) === win) host.blurPage(win, id)
  })
  ipcMain.handle('browser:history-top', (event, limit: unknown) => {
    assertBrowserSender(event, windowForEvent(event))
    return history.top(limit)
  })
  ipcMain.handle('browser:history-clear', (event) => {
    assertBrowserSender(event, windowForEvent(event))
    return history.clear()
  })
  ipcMain.handle('browser:cache-stats', (event) => {
    assertBrowserSender(event, windowForEvent(event))
    return cache.getStats()
  })
  ipcMain.handle('browser:cache-clear', (event) => {
    assertBrowserSender(event, windowForEvent(event))
    return cache.clear()
  })
  ipcMain.handle('browser:history-recording', (event) => {
    assertBrowserSender(event, windowForEvent(event))
    return history.isRecording()
  })
  ipcMain.handle('browser:history-set-recording', (event, enabled: unknown) => {
    assertBrowserSender(event, windowForEvent(event))
    return history.setRecording(enabled)
  })
  history.onChange(() => {
    sendToAllWindows('browser:history-changed')
  })
}
