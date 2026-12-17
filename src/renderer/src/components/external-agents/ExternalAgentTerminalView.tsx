/**
 * Embedded xterm.js terminal view for running an external CLI agent's native interactive TUI
 * (e.g. `agy --resume <id>` or `agy login`). Reuses Pig's terminal theme & font helpers while
 * staying isolated from Pi's shell terminals.
 */
import '@xterm/xterm/css/xterm.css'
import '../../terminal/terminal.css'
import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { MessageSquare, RotateCw } from 'lucide-react'
import { api } from '../../ipc/api'
import { useT } from '../../hooks/useT'
import {
  readTerminalTheme,
  restoreDomRenderer,
  runWithoutDomRendererFallback,
  TERMINAL_FONT_FAMILY,
  TERMINAL_THEME_ATTRIBUTES
} from '../../terminal/runtime'
import { subscribeExternalTerminal } from '../../stores/external-agents'
import { Button } from '../ui/button'

export default function ExternalAgentTerminalView({
  tabId,
  active,
  exited,
  exitCode,
  canSwitchToGui,
  onRestartTerminal,
  onSwitchToGui
}: {
  tabId: string
  active: boolean
  exited: boolean
  exitCode?: number
  canSwitchToGui: boolean
  onRestartTerminal: (cols: number, rows: number) => void
  onSwitchToGui: () => void
}) {
  const t = useT()
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const syncSizeRef = useRef<(() => void) | null>(null)
  const ensureVisibleRendererRef = useRef<(() => void) | null>(null)
  const sizeRef = useRef({ cols: 120, rows: 36 })

  useEffect(() => {
    const container = hostRef.current
    if (!container) return
    let disposed = false
    const term = new Terminal({
      allowProposedApi: true,
      allowTransparency: true,
      fontFamily: TERMINAL_FONT_FAMILY,
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: readTerminalTheme()
    })
    termRef.current = term
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    term.loadAddon(new WebLinksAddon((event, uri) => {
      if (event.metaKey || event.ctrlKey) window.open(uri, '_blank')
    }))

    let webgl: WebglAddon | null = null
    let parkedNoop = false
    const isHidden = () => !container.isConnected || container.clientWidth === 0 || container.clientHeight === 0
    const attachWebgl = () => {
      if (disposed || webgl || !term.element || isHidden()) return
      try {
        const next = new WebglAddon()
        next.onContextLoss(() => {
          if (webgl !== next) return
          webgl = null
          if (isHidden()) {
            if (runWithoutDomRendererFallback(term, () => next.dispose())) parkedNoop = true
          } else {
            next.dispose()
          }
        })
        term.loadAddon(next)
        webgl = next
        parkedNoop = false
      } catch {
        webgl = null
        if (parkedNoop) {
          parkedNoop = false
          restoreDomRenderer(term)
        }
      }
    }
    ensureVisibleRendererRef.current = attachWebgl

    const syncSize = () => {
      if (disposed || isHidden()) return
      fit.fit()
      const cols = Math.max(2, term.cols)
      const rows = Math.max(1, term.rows)
      sizeRef.current = { cols, rows }
      void api.externalAgents.terminalResize(tabId, cols, rows).catch(() => {})
    }
    syncSizeRef.current = syncSize

    const mount = () => {
      if (disposed) return
      if (isHidden()) {
        if (runWithoutDomRendererFallback(term, () => term.open(container))) parkedNoop = true
      } else {
        term.open(container)
      }
      attachWebgl()
      syncSize()
      if (active) term.focus()
    }
    void (document.fonts?.load?.(`13px ${TERMINAL_FONT_FAMILY}`).catch(() => {}) ?? Promise.resolve()).then(mount)

    const onData = term.onData((data) => { void api.externalAgents.terminalWrite(tabId, data, false).catch(() => {}) })
    const onBinary = term.onBinary((data) => { void api.externalAgents.terminalWrite(tabId, data, true).catch(() => {}) })
    const unsubscribe = subscribeExternalTerminal(tabId, (event) => {
      if (disposed) return
      if (event.kind === 'output') {
        term.write(event.data, () => { void api.externalAgents.terminalAck(tabId, event.data.length).catch(() => {}) })
      } else if (event.kind === 'failed') {
        term.write(`\r\n\x1b[2m${event.message}\x1b[0m\r\n`)
      }
    })

    const observer = new ResizeObserver(syncSize)
    observer.observe(container)
    const themeObserver = new MutationObserver(() => {
      if (!disposed) term.options.theme = readTerminalTheme()
    })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: [...TERMINAL_THEME_ATTRIBUTES] })

    return () => {
      disposed = true
      termRef.current = null
      syncSizeRef.current = null
      ensureVisibleRendererRef.current = null
      unsubscribe()
      onData.dispose()
      onBinary.dispose()
      observer.disconnect()
      themeObserver.disconnect()
      // Dispose the terminal before WebGL cleanup so WebglAddon sees `_isDisposed` and skips creating a throwaway DomRenderer.
      term.dispose()
      try { webgl?.dispose() } catch { /* ignore */ }
      webgl = null
    }
  }, [tabId])

  useEffect(() => {
    if (!active) return
    ensureVisibleRendererRef.current?.()
    syncSizeRef.current?.()
    termRef.current?.focus()
  }, [active])

  return (
    <div data-terminal-panel className="relative flex min-h-0 flex-1 flex-col overflow-hidden px-3 pt-2 pb-1">
      <div ref={hostRef} className="min-h-0 min-w-0 flex-1 overflow-hidden" />
      {exited ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-glass-border px-2 py-2 text-xs solid:border-border">
          <span className="text-muted-foreground">{t('externalAgents.terminalExited', { code: exitCode ?? 0 })}</span>
          <div className="flex items-center gap-1.5">
            <Button size="xs" variant="outline" onClick={() => onRestartTerminal(sizeRef.current.cols, sizeRef.current.rows)}>
              <RotateCw data-icon="inline-start" />
              {t('externalAgents.reopenTerminal')}
            </Button>
            {canSwitchToGui ? (
              <Button size="xs" onClick={onSwitchToGui}>
                <MessageSquare data-icon="inline-start" />
                {t('externalAgents.switchToGui')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
