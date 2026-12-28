/** Native preview with guest-owned comments and explicit batch delivery to real Pi sessions. */
import { Activity, useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { ArrowLeft, ArrowRight, Camera, Check, ChevronDown, Cookie, Copy, Crosshair, ExternalLink, History, LoaderCircle, MessageSquareShare, MousePointer2, RotateCw, Send, ShieldAlert, Trash2 } from 'lucide-react'
import type { BrowserFrame, BrowserScreenshot, BrowserState } from '../../../../shared/browser'
import { parseExternalAgentTabId } from '../../../../shared/tab-ids'
import { api } from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { failureMessage } from '../../lib/ipc-error'
import { eventAccelerator, isComposingKey, isShortcutRecording } from '../../lib/shortcuts'
import { cn } from '../../lib/utils'
import { useComposerDraftsStore } from '../../stores/composer-drafts'
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { useSessionsStore } from '../../stores/sessions'
import { useExternalAgentsStore } from '../../stores/external-agents'
import { sendWidgetReply } from '../../stores/widgets'
import { addBrowserAnnotationsToDraft, browserPickerOptions } from './browser-annotations'
import { Alert, AlertDescription } from '../ui/alert'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { appendBrowserScreenshotDraft } from './browser-draft'
import { useWorkspaceVisible } from '../WorkspaceLayout'
import { useBrowserBounds } from './useBrowserBounds'
import { decodeBrowserFrame, waitForBrowserPaint } from './browser-frame'
import { CookieImportDialog } from './CookieImportDialog'
import { BrowserAddressInput } from './BrowserAddressInput'
import { BrowserHistoryDialog } from './BrowserHistoryDialog'
import { BrowserTopSites } from './BrowserTopSites'

/** Share of the viewport docked DevTools take; the last size the user dragged to applies to every pane. */
let devtoolsRatio = 0.45
const ratioListeners = new Set<() => void>()
const subscribeRatio = (listener: () => void) => {
  ratioListeners.add(listener)
  return () => { ratioListeners.delete(listener) }
}
const setDevtoolsRatio = (ratio: number) => {
  devtoolsRatio = Math.min(0.95, Math.max(0.05, ratio))
  for (const listener of ratioListeners) listener()
}
// Keep 120px of page and of DevTools. The ratio rides on the marker's own style so a change remeasures bounds.
const DOCK_BOTTOM = 'clamp(120px, calc(var(--devtools-ratio) * 100%), calc(100% - 120px))'

const TOOLTIP_TITLE_LENGTH = 24
/** Session titles are often a whole first prompt; tooltips quote only its start. */
function tooltipTitle(title: string) {
  const chars = Array.from(title.replace(/\s+/g, ' ').trim())
  return chars.length > TOOLTIP_TITLE_LENGTH ? `${chars.slice(0, TOOLTIP_TITLE_LENGTH).join('').trimEnd()}…` : chars.join('')
}

interface BrowserPanelProps {
  browserId: string
  targetSessionId: string | null
  active?: boolean
  focused?: boolean
  onFocus?: () => void
}

export function BrowserPanel({ browserId, ...props }: BrowserPanelProps) {
  return <IndependentBrowserPanel key={browserId} browserId={browserId} {...props} />
}

function IndependentBrowserPanel({
  browserId,
  targetSessionId,
  active: paneActive = true,
  focused: paneFocusedProp,
  onFocus
}: BrowserPanelProps) {
  const workspaceVisible = useWorkspaceVisible()
  const active = paneActive && workspaceVisible
  const paneFocused = (paneFocusedProp ?? paneActive) && active
  const t = useT()
  const [state, setState] = useState<BrowserState | null>(null)
  const [address, setAddress] = useState('')
  const [cookieOpen, setCookieOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [controlPending, setControlPending] = useState(false)
  const tRef = useRef(t)
  tRef.current = t
  const releaseLock = useRef(false)
  const reloadCookies = useCallback(async () => {
    if (latest.current?.url) await api.browser.reload(browserId)
  }, [browserId])
  const tabs = useSessionsStore((store) => store.openTabs)
  const browserCwd = tabs.find((tab) => tab.id === browserId)?.cwd || null
  // Inside a project only the browser's own worktree is a sensible target; standalone browsers list any open project/GUI external session.
  const isTargetableSession = (tab: (typeof tabs)[number]) =>
    tab.kind === 'project' || (tab.kind === 'external-agent' && tab.externalAgent?.mode !== 'terminal')
  const destinations = tabs.filter((tab) => (browserCwd ? isTargetableSession(tab) && tab.cwd === browserCwd : isTargetableSession(tab)))
  const [frozen, setFrozen] = useState<BrowserFrame | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  busyRef.current = busy
  const toolbarRef = useRef<HTMLFormElement>(null)
  const pendingTabFocus = useRef(false)
  const wasPaneFocused = useRef(false)
  const viewport = useRef<HTMLDivElement>(null)
  const ratio = useSyncExternalStore(subscribeRatio, () => devtoolsRatio)
  // Main reports the pointer while the user drags the top edge of the native DevTools.
  useEffect(() => api.browser.onDevtoolsResize((id, clientY) => {
    const box = viewport.current?.getBoundingClientRect()
    if (id !== browserId || !box?.height) return
    setDevtoolsRatio((box.bottom - clientY) / box.height)
  }), [browserId])
  const latest = useRef<BrowserState | null>(null)
  const alive = useRef(true)
  const enabled = useRef(active)
  enabled.current = active
  const focus = useRef(onFocus)
  focus.current = onFocus
  const composing = useRef(false)
  // Invalidate captures even if the target switches away and back before capture completes.
  const target = useRef({ id: targetSessionId, revision: 0 })
  if (target.current.id !== targetSessionId) target.current = { id: targetSessionId, revision: target.current.revision + 1 }
  const generation = useRef(0)
  const report = useCallback((reason: unknown) => {
    if (alive.current) setError(failureMessage(reason))
    else console.error('Browser preview:', reason)
  }, [])
  const invalidateCapture = useCallback(() => {
    generation.current++
  }, [])
  const sendReturnPrompt = useCallback(async (sessionId: string, prompt: string) => {
    if (parseExternalAgentTabId(sessionId)) {
      const extStore = useExternalAgentsStore.getState()
      const ext = extStore.sessions[sessionId]
      if (ext) {
        if (ext.mode === 'gui') await extStore.sendPrompt(sessionId, { text: prompt })
      } else {
        await api.externalAgents.sendPrompt(sessionId, { text: prompt })
      }
      return
    }
    if (typeof api.prompt === 'function' && typeof api.prepareSession === 'function') {
      await sendWidgetReply('session', sessionId, prompt)
    }
  }, [])
  const stopAgentControl = useCallback(async (sessionId: string) => {
    if (releaseLock.current) return
    releaseLock.current = true
    if (alive.current) setControlPending(true)
    try {
      if (parseExternalAgentTabId(sessionId)) {
        const running = useExternalAgentsStore.getState().sessions[sessionId]?.state === 'running'
        if (running || !useExternalAgentsStore.getState().sessions[sessionId]) {
          await api.externalAgents.cancelTurn(sessionId)
        }
      } else {
        const running = useSessionsStore.getState().runtime[sessionId]?.isStreaming ?? false
        if (running) await api.abort(sessionId)
      }
      if (latest.current?.agentSessionId !== sessionId) return
      await api.browser.releaseAgent(browserId, sessionId)
    } catch (reason) {
      report(reason)
    } finally {
      releaseLock.current = false
      if (alive.current) setControlPending(false)
    }
  }, [browserId, report])
  const toggleFallbackControl = useCallback(async (sessionId: string, userControlled: boolean) => {
    if (releaseLock.current) return
    releaseLock.current = true
    if (alive.current) setControlPending(true)
    try {
      if (userControlled) {
        await api.browser.returnAgent?.(browserId, sessionId)
        void sendReturnPrompt(sessionId, tRef.current('browser.agentReturnedPrompt')).catch(report)
      } else {
        await api.browser.takeOverAgent?.(browserId, sessionId)
      }
    } catch (reason) {
      report(reason)
    } finally {
      releaseLock.current = false
      if (alive.current) setControlPending(false)
    }
  }, [browserId, report, sendReturnPrompt])

  useEffect(() => {
    alive.current = true
    let pushed = false
    let disposed = false
    const accept = (next: BrowserState) => {
      if (next.browserId !== browserId) return
      const previous = latest.current
      if (previous && (previous.documentId !== next.documentId || previous.url !== next.url || (!previous.loading && next.loading))) invalidateCapture()
      latest.current = next
      setState(next)
      if (!previous || previous.url !== next.url) setAddress(next.url)
      if (pendingTabFocus.current) {
        pendingTabFocus.current = false
        if (next.url && !next.certificate && !toolbarRef.current?.contains(document.activeElement)) {
          void api.browser.focusPage(browserId).catch(report)
        }
      }
    }
    const offState = api.browser.onState((next) => {
      if (next.browserId !== browserId || disposed) return
      pushed = true
      if (next.focused && enabled.current) focus.current?.()
      accept(next)
    })
    const offClose = api.browser.onCloseRequested((id) => {
      if (!disposed && id === browserId) useSessionsStore.getState().closeTab(browserId)
    })
    const offTakeover = api.browser.onAgentTakeoverRequested?.((event) => {
      if (disposed || event.browserId !== browserId) return
      const holder = latest.current?.agentSessionId
      if (!holder || holder !== event.sessionId) return
      if (event.action === 'return') {
        void sendReturnPrompt(event.sessionId, tRef.current('browser.agentReturnedPrompt')).catch(report)
        return
      }
      if (event.action === 'stop') {
        void stopAgentControl(event.sessionId)
      }
    })
    void api.browser.getState(browserId).then((next) => {
      if (!disposed && !pushed) accept(next)
    }).catch(report)
    return () => {
      disposed = true
      alive.current = false
      generation.current++
      offState()
      offClose()
      offTakeover?.()
    }
  }, [browserId, invalidateCapture, report, sendReturnPrompt, stopAgentControl])

  useEffect(() => {
    if (!active) invalidateCapture()
  }, [active, invalidateCapture])
  const freeze = useCallback(async (frame: BrowserFrame | null, signal: AbortSignal) => {
    if (frame !== null) await Promise.all([
      decodeBrowserFrame(frame.page, signal),
      ...(frame.devtools ? [decodeBrowserFrame(frame.devtools, signal)] : [])
    ])
    if (!alive.current || signal.aborted) return
    // Commit the decoded placeholder before its paint barrier; setState alone is not a DOM handoff.
    flushSync(() => setFrozen(frame))
    if (frame !== null) await waitForBrowserPaint(signal)
  }, [])
  const certificate = state?.certificate ?? null
  useBrowserBounds(browserId, active && !!state?.url && !certificate, viewport, report, freeze)

  const pickerOptions = useCallback(() => browserPickerOptions({
    comment: t('browser.commentPlaceholder'), add: t('browser.addMark'),
    cancel: t('browser.cancel'), remove: t('browser.removeMark'), update: t('browser.updateMark')
  }), [t])
  useEffect(() => {
    const sync = () => {
      if (!alive.current || !latest.current?.url) return
      // Theme changes interrupt picking just like a material reveal, but keep saved markers.
      void api.browser.setSelecting(browserId, false, pickerOptions()).catch(report)
    }
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-palette', 'data-surface-style'] })
    sync()
    return () => observer.disconnect()
  }, [browserId, state?.documentId, pickerOptions, report])

  const run = useCallback((operation: () => Promise<void>) => {
    setError(null)
    setBusy(true)
    void operation().catch(report).finally(() => { if (alive.current) setBusy(false) })
  }, [report])

  useEffect(() => {
    const entered = paneFocused && !wasPaneFocused.current
    const left = !paneFocused && wasPaneFocused.current
    wasPaneFocused.current = paneFocused
    if (!paneFocused) {
      pendingTabFocus.current = false
      if (left) void api.browser.blurPage?.(browserId)?.catch(report)
      return
    }
    if (!entered) return
    const current = latest.current
    if (!current) {
      pendingTabFocus.current = true
      return
    }
    pendingTabFocus.current = false
    if (current.url && !current.certificate && !toolbarRef.current?.contains(document.activeElement)) {
      void api.browser.focusPage(browserId).catch(report)
    }
  }, [browserId, paneFocused, report])

  useEffect(() => () => {
    if (wasPaneFocused.current) {
      wasPaneFocused.current = false
      void api.browser.blurPage?.(browserId)?.catch(() => {})
    }
  }, [browserId])

  useEffect(() => {
    if (!paneFocused) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || composing.current || isComposingKey(event) || isShortcutRecording()) return
      const accelerator = eventAccelerator(event)
      if (accelerator !== 'Mod+KeyR' && accelerator !== 'Mod+Shift+KeyR') return
      const activeEl = document.activeElement
      if (
        activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement ||
        (activeEl instanceof HTMLElement && activeEl.isContentEditable)
      ) {
        return
      }
      if (!latest.current?.url || latest.current.certificate) return
      event.preventDefault()
      if (!event.repeat && !busyRef.current) {
        invalidateCapture()
        run(() => api.browser.reload(browserId))
        void api.browser.focusPage(browserId).catch(report)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [browserId, invalidateCapture, paneFocused, report, run])
  const navigate = (operation: () => Promise<void>) => {
    invalidateCapture()
    run(operation)
  }
  const openUrl = (url: string, { typed = false, focus = false }: { typed?: boolean; focus?: boolean }) => {
    if (busy) return
    navigate(() => {
      const load = api.browser.navigate(browserId, url, typed)
      // Sent behind the navigation so main already has the page; it waits for the view to show.
      if (focus) void api.browser.focusPage(browserId).catch(report)
      return load
    })
  }
  const annotations = state?.annotations ?? []
  const selectedDestination = destinations.find((tab) => tab.id === targetSessionId)
  const destinationTitle = selectedDestination ? tooltipTitle(selectedDestination.title) : ''
  // The destination menu is shared; "New chat" also delivers whatever the opening button was about to send.
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuIntent, setMenuIntent] = useState<'screenshot' | 'marks' | null>(null)
  // Only Esc hands focus back to the trigger; otherwise its focus ring and tooltip would pop up after the menu closes.
  const menuEscaped = useRef(false)
  const openMenu = (intent: 'screenshot' | 'marks' | null) => {
    setMenuIntent(intent)
    setMenuOpen(true)
  }
  const createDestination = async (cwd: string | null) => {
    if (!cwd) throw new Error(t('browser.noSessions'))
    const created = await useSessionsStore.getState().newSession(cwd)
    if (!created) throw new Error(t('browser.noSessions'))
    useSessionsStore.getState().setBrowserTarget(browserId, created)
    return created
  }
  const addToDraft = (sessionId: string) => {
    if (sending || !annotations.length) return
    const batch = [...annotations]
    setSending(true)
    setError(null)
    void addBrowserAnnotationsToDraft(browserId, sessionId, batch).catch(report).finally(() => { if (alive.current) setSending(false) })
  }
  const addToNewChat = () => {
    const cwd = browserCwd
    if (sending || !annotations.length) return
    const batch = [...annotations]
    setSending(true)
    setError(null)
    void (async () => {
      const created = await createDestination(cwd)
      await addBrowserAnnotationsToDraft(browserId, created, batch)
    })().catch(report).finally(() => { if (alive.current) setSending(false) })
  }
  /** Null when the page changed or the pane went away while capturing. */
  const takeScreenshot = async () => {
    const documentId = latest.current?.documentId
    const started = generation.current
    const screenshot = await api.browser.capture(browserId)
    return alive.current && enabled.current && generation.current === started && latest.current?.documentId === documentId ? screenshot : null
  }
  const appendScreenshot = (sessionId: string, screenshot: BrowserScreenshot) => {
    const drafts = useComposerDraftsStore.getState()
    drafts.restoreDraft(sessionId, appendBrowserScreenshotDraft(drafts.drafts[sessionId], screenshot))
  }
  const capture = () => {
    if (!target.current.id) {
      openMenu('screenshot')
      return
    }
    run(async () => {
      const destination = target.current
      const screenshot = await takeScreenshot()
      if (screenshot && destination.id && target.current === destination) appendScreenshot(destination.id, screenshot)
    })
  }
  // Capture before creating: the new chat becomes the active tab, which hides this pane.
  const captureToNewChat = () => {
    const cwd = browserCwd
    run(async () => {
      const screenshot = await takeScreenshot()
      if (!screenshot) return
      // Reject an unusable image before a chat is created for it.
      appendBrowserScreenshotDraft(undefined, screenshot)
      appendScreenshot(await createDestination(cwd), screenshot)
    })
  }
  const newChatFromMenu = () => {
    if (menuIntent === 'screenshot') captureToNewChat()
    else if (menuIntent === 'marks') addToNewChat()
    else run(async () => { await createDestination(browserCwd) })
  }
  const iconButton = (label: string, icon: ReactNode, action: () => void, disabled = false, pressed?: boolean, hint = label) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} aria-pressed={pressed} className={cn('[&_svg]:size-3.5!', pressed && 'bg-glass-prompt-foreground/12 text-glass-prompt-foreground solid:bg-accent solid:text-accent-foreground')} disabled={busy || disabled} onClick={action}>{icon}</Button>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  )

  return (
    <Activity mode={workspaceVisible ? 'visible' : 'hidden'}>
    <section className="flex min-h-0 flex-1 flex-col" aria-label={t('tabBar.newBrowser')} hidden={!active}>
      <form ref={toolbarRef} className="flex shrink-0 items-center gap-0.5 border-b border-glass-card-border bg-glass-card-background px-2 py-1.5 text-xs text-glass-prompt-foreground solid:border-border solid:bg-muted/50 solid:text-foreground" onSubmit={(event) => {
        event.preventDefault()
        if (address.trim() && !busy && !composing.current) {
          if (toolbarRef.current?.contains(document.activeElement)) {
            ;(document.activeElement as HTMLElement | null)?.blur?.()
          }
          openUrl(address.trim(), { typed: true, focus: true })
        }
      }}>
        {iconButton(t('browser.back'), <ArrowLeft />, () => navigate(() => api.browser.back(browserId)), !state?.canGoBack)}
        {iconButton(t('browser.forward'), <ArrowRight />, () => navigate(() => api.browser.forward(browserId)), !state?.canGoForward)}
        {iconButton(t('browser.reload'), <RotateCw className={busy || state?.loading ? 'animate-spin' : undefined} />, () => navigate(() => api.browser.reload(browserId)), !state?.url)}
        {iconButton(t('browser.select'), <MousePointer2 />, () => run(() => api.browser.setSelecting(browserId, !state?.selecting, pickerOptions())), !state?.url || state.loading || !!state.error, state?.selecting ?? false)}
        {iconButton(t('browser.screenshot'), <Camera />, capture, !state?.url || state.loading || !!state.error, undefined,
          selectedDestination ? t('browser.screenshotTo', { title: destinationTitle }) : t(targetSessionId ? 'browser.screenshot' : 'browser.chooseSession'))}
        <DropdownMenu open={menuOpen} onOpenChange={(open) => { if (open) setMenuIntent(null); setMenuOpen(open) }}>
          <Tooltip open={menuOpen ? false : undefined}>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="sm" aria-label={t('browser.chooseSession')} disabled={busy || sending}
                  className="relative h-7 gap-0.5 px-1.5 [&_svg]:size-3.5!">
                  <MessageSquareShare />
                  <ChevronDown className="size-3! opacity-60" />
                  {selectedDestination ? null : <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-warning" />}
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>{selectedDestination ? t('browser.destination', { title: destinationTitle }) : t('browser.chooseSession')}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="start" className="w-44"
            onEscapeKeyDown={() => { menuEscaped.current = true }}
            onCloseAutoFocus={(event) => {
              if (!menuEscaped.current) event.preventDefault()
              menuEscaped.current = false
            }}>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>{t('browser.currentChat')}</DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent className="w-64" sideOffset={8}>
                  {destinations.length ? destinations.map((tab) => <DropdownMenuItem key={tab.id} onSelect={() => useSessionsStore.getState().setBrowserTarget(browserId, tab.id)}>
                    {tab.id === selectedDestination?.id ? <Check /> : null}<span className="min-w-0 truncate">{tab.title}</span>
                  </DropdownMenuItem>) : <DropdownMenuItem disabled>{t('browser.noSessions')}</DropdownMenuItem>}
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
            {browserCwd ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={newChatFromMenu}>{t('browser.newChat')}</DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
        {state?.annotations.length ? <>
          <Badge variant="secondary" className="h-5 min-w-5 px-1.5 text-xs" aria-label={t('browser.marksCount', { n: state.annotations.length })}>{state.annotations.length}</Badge>
          {iconButton(t('browser.sendMarks'), sending ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Send />,
            () => selectedDestination ? addToDraft(selectedDestination.id) : openMenu('marks'), sending, undefined,
            selectedDestination ? t('browser.sendMarksTo', { title: destinationTitle }) : t('browser.chooseSession'))}
          {iconButton(t('browser.clearMarks'), <Trash2 />, () => run(() => api.browser.removeAnnotations(browserId, state.annotations.map((mark) => mark.id))))}
        </> : null}
        <BrowserAddressInput value={address} onValueChange={setAddress} composing={composing}
          onPick={(url) => {
            if (toolbarRef.current?.contains(document.activeElement)) {
              ;(document.activeElement as HTMLElement | null)?.blur?.()
            }
            openUrl(url, { typed: true, focus: true })
          }} />
        <div className="flex shrink-0 items-center gap-1">
          {iconButton(t('browser.history'), <History />, () => setHistoryOpen(true))}
          {iconButton(t('browser.cookieImport'), <Cookie />, () => setCookieOpen(true))}
          {iconButton(t('browser.copyUrl'), <Copy />, () => run(() => api.browser.copyUrl(browserId)), !state?.url)}
          {iconButton(t('browser.openExternal'), <ExternalLink />, () => run(() => api.browser.openExternal(browserId)), !state?.url)}
          {iconButton(t('browser.inspect'), <Crosshair />, () => run(() => api.browser.inspect(browserId)), !state?.url, state?.devtools ?? false)}
        </div>
        <span className="sr-only" role="status">{busy || state?.loading || (!state && !error) ? t('browser.loading') : state?.title}</span>
      </form>
      <BrowserHistoryDialog open={historyOpen} onOpenChange={setHistoryOpen}
        onOpenUrl={(url) => openUrl(url, { focus: true })} />
      <CookieImportDialog browserId={browserId} url={state?.url ?? ''} open={cookieOpen} onOpenChange={setCookieOpen} onChanged={reloadCookies} />
      {(error || state?.error) && !certificate ? <Alert variant="destructive" className="mx-2 mt-2 w-auto text-xs"><AlertDescription>{error || state?.error}</AlertDescription></Alert> : null}
      <div ref={viewport} data-browser-viewport className="relative min-h-0 flex-1 overflow-hidden">
        {frozen && state?.url && !certificate ? <>
          <img src={frozen.page} alt="" draggable={false} className="pointer-events-none absolute inset-x-0 top-0 w-full object-contain object-top select-none"
            style={{ '--devtools-ratio': ratio, height: state.devtools ? `calc(100% - ${DOCK_BOTTOM})` : '100%' } as CSSProperties} />
          {frozen.devtools && state.devtools ? <img src={frozen.devtools} alt="" draggable={false} className="pointer-events-none absolute inset-x-0 bottom-0 w-full object-contain object-top select-none"
            style={{ '--devtools-ratio': ratio, height: DOCK_BOTTOM } as CSSProperties} /> : null}
        </> : null}
        {!state?.url && !certificate ? <BrowserTopSites onOpenUrl={(url) => openUrl(url, { focus: true })} /> : null}
        {/* Like Chrome's interstitial; the native page is hidden while it shows, so this replaces it. */}
        {certificate ? <div className="flex size-full items-center justify-center overflow-auto p-6">
          <div className="flex w-full max-w-md flex-col gap-3 text-sm">
            <ShieldAlert className="size-8 text-destructive" />
            <h2 className="text-base font-medium">{t('browser.certificateTitle')}</h2>
            <p className="text-muted-foreground">{t('browser.certificateWarning', { host: certificate.host })}</p>
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-default select-none">{t('browser.certificateDetails')}</summary>
              <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                <dt>{t('browser.certificateError')}</dt><dd className="break-all">{certificate.error}</dd>
                <dt>{t('browser.certificateIssuer')}</dt><dd className="break-all">{certificate.issuer}</dd>
                <dt>{t('browser.certificateExpiry')}</dt><dd>{new Date(certificate.validExpiry * 1000).toLocaleDateString()}</dd>
                <dt>{t('browser.certificateFingerprint')}</dt><dd className="font-mono break-all">{certificate.fingerprint}</dd>
              </dl>
            </details>
            <div className="flex gap-2">
              {state?.canGoBack ? <Button type="button" size="sm" disabled={busy} onClick={() => run(() => api.browser.back(browserId))}>{t('browser.certificateBack')}</Button> : null}
              <Button type="button" size="sm" variant="ghost" className="text-destructive solid:hover:text-destructive" disabled={busy}
                onClick={() => run(() => api.browser.allowCertificate(browserId, certificate.fingerprint))}>{t('browser.certificateProceed')}</Button>
            </div>
          </div>
        </div> : null}
        {/* Marks where the native DevTools begin; their own top edge is the resize handle. */}
        {state?.url && state.devtools ? <div data-devtools-divider aria-hidden
          style={{ '--devtools-ratio': ratio, bottom: DOCK_BOTTOM } as CSSProperties} className="pointer-events-none absolute inset-x-0 h-0" /> : null}
      </div>
      {/* Host-side control fallback when no webpage DOM exists to host the in-page guest overlay. */}
      {state?.agentSessionId && state.agentActive && (!state.url || !!certificate || !!state.error) ? (
        <div data-agent-fallback-dock className="flex shrink-0 items-center justify-center px-3 py-2">
          <div className="inline-flex items-center gap-2.5 rounded-2xl border border-border bg-popover px-3.5 py-2 text-xs text-popover-foreground shadow-md">
            <span className={cn('size-2 shrink-0 rounded-full bg-primary', state.agentControlMode !== 'user' && 'animate-pulse motion-reduce:animate-none')} aria-hidden />
            <span className="font-medium text-primary">
              {t(state.agentControlMode === 'user' ? 'browser.agentOverlayUserControl' : 'browser.agentOverlayControlling')}
            </span>
            <Button type="button" size="sm" variant="secondary" className="h-7 rounded-lg px-2.5 text-xs" disabled={controlPending}
              onClick={() => void toggleFallbackControl(state.agentSessionId!, state.agentControlMode === 'user')}>
              {t(state.agentControlMode === 'user' ? 'browser.agentOverlayReturn' : 'browser.agentOverlayTakeOver')}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-7 rounded-lg px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={controlPending}
              onClick={() => void stopAgentControl(state.agentSessionId!)}>
              {t('browser.agentOverlayStop')}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
    </Activity>
  )
}
