/**
 * Strictly isolated sandboxed iframe renderer for freeform inline widget HTML/CSS/SVG/JS widgets.
 * `sandbox="allow-scripts"` only (no `allow-same-origin`, no `window.api`, offline CSP).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { WIDGET_LIMITS, parseWidgetSettingsTarget } from '../../../../shared/widgets'
import { buildWidgetSandboxSrcDoc, type WidgetHostThemeSnapshot } from '../../../../shared/widget-sandbox'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { copyWidgetText, requestOpenSettings } from '../../stores/widgets'

export interface WidgetDraftState { state?: unknown; summary?: string }

const FONT_SANS = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif'
const FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
const HOST_THEME_VARS = (
  'background foreground card card-foreground popover popover-foreground muted muted-foreground border input ring ' +
  'primary primary-foreground secondary secondary-foreground accent accent-foreground success success-background ' +
  'warning warning-background info info-background destructive destructive-foreground destructive-background link ' +
  'selection-background selection-foreground code-background inline-code-background code-foreground code-border dot-base radius ' +
  'chart-1 chart-2 chart-3 chart-4 chart-5 chart-6 chart-7 glass-card-border glass-button-background ' +
  'glass-button-hover-background glass-button-border glass-border glass-popover-sheen glass-primary-button-shadow glass-switch-thumb'
).split(' ')

const toWidgetVar = (name: string) =>
  `--${name.replace(/^background$/, 'bg').replace(/^foreground$/, 'fg').replace(/-foreground$/, '-fg').replace(/-background$/, '-bg')}`

const mergeFont = (raw: string, fallback: string, tail: string) => {
  const cleaned = raw.trim().replace(new RegExp(`,\\s*${tail}$`, 'i'), '').trim()
  return cleaned ? `${cleaned}, ${fallback}` : fallback
}

function readHostThemeSnapshot(): WidgetHostThemeSnapshot {
  if (typeof document === 'undefined' || typeof window === 'undefined') return { scheme: 'light', surface: 'solid', vars: {} }
  const root = document.documentElement
  const computed = window.getComputedStyle(root)
  const vars: Record<string, string> = {}
  for (const name of HOST_THEME_VARS) {
    const raw = computed.getPropertyValue(`--${name}`).trim()
    if (raw) vars[toWidgetVar(name)] = raw
  }
  vars['--font-sans'] = mergeFont(computed.getPropertyValue('--font-sans'), FONT_SANS, 'sans-serif')
  vars['--font-mono'] = mergeFont(computed.getPropertyValue('--font-mono'), FONT_MONO, 'monospace')
  return { scheme: root.classList.contains('dark') ? 'dark' : 'light', surface: root.getAttribute('data-surface-style') === 'glass' ? 'glass' : 'solid', vars }
}

export function WidgetSandboxFrame({ title, html, initialHeight, expanded = false, onStateChange, onRuntimeError, className }: {
  title: string; html: string; initialHeight?: number; expanded?: boolean
  onStateChange?: (draft: WidgetDraftState | null) => void; onRuntimeError?: (message: string) => void; className?: string
}) {
  const t = useT()
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const cbRef = useRef({ onStateChange, onRuntimeError })
  cbRef.current = { onStateChange, onRuntimeError }

  const token = useMemo(() => crypto.randomUUID(), [])
  const initialTheme = useMemo(() => readHostThemeSnapshot(), [])
  const srcDoc = useMemo(() => buildWidgetSandboxSrcDoc(html, token, initialTheme, { scrollable: expanded }), [html, token, initialTheme, expanded])
  const clampHeight = useCallback(
    (raw: number) => Math.max(WIDGET_LIMITS.minHtmlHeight, Math.min(expanded ? 2400 : WIDGET_LIMITS.maxHtmlHeight, Math.ceil(raw))),
    [expanded]
  )
  const [height, setHeight] = useState(() => clampHeight(initialHeight ?? WIDGET_LIMITS.defaultHtmlHeight))
  const syncTheme = useCallback(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'pig-ui:theme', token, ...readHostThemeSnapshot() }, '*')
  }, [token])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!iframeRef.current?.contentWindow || event.source !== iframeRef.current.contentWindow) return
      const data = event.data as Record<string, unknown> | null
      if (!data || typeof data !== 'object' || data.token !== token) return
      if (data.type === 'pig-ui:resize' && typeof data.height === 'number' && Number.isFinite(data.height)) setHeight(clampHeight(data.height))
      else if (data.type === 'pig-ui:error' && typeof data.message === 'string' && data.message.trim()) cbRef.current.onRuntimeError?.(data.message.trim().slice(0, 400))
      else if (data.type === 'pig-ui:clear-state') cbRef.current.onStateChange?.(null)
      else if (data.type === 'pig-ui:state') {
        const summary = typeof data.summary === 'string' ? data.summary.trim().slice(0, WIDGET_LIMITS.maxWidgetSummaryChars) : undefined
        let safeState = data.state
        if (safeState !== undefined) {
          try { const json = JSON.stringify(safeState); if (json.length > WIDGET_LIMITS.maxWidgetStateChars) return; safeState = JSON.parse(json) } catch { return }
        }
        cbRef.current.onStateChange?.(safeState === undefined && !summary ? null : { state: safeState, ...(summary ? { summary } : {}) })
      } else if (data.type === 'pig-ui:open-settings') {
        try { requestOpenSettings(parseWidgetSettingsTarget(data.section, data.subtarget)) } catch {}
      } else if (data.type === 'pig-ui:copy-text' && typeof data.text === 'string' && data.text.trim()) {
        copyWidgetText(data.text.slice(0, WIDGET_LIMITS.maxTextLength), t('widget.copiedText'))
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [token, clampHeight, t])

  useEffect(() => {
    syncTheme()
    const observer = new MutationObserver(syncTheme)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-palette', 'data-surface-style', 'style'] })
    return () => observer.disconnect()
  }, [syncTheme])

  return (
    <div className={cn('overflow-hidden rounded-lg border border-glass-card-border/70 solid:border-border/80', className)}>
      <iframe
        ref={iframeRef} title={title} sandbox="allow-scripts" loading={expanded ? 'eager' : 'lazy'} srcDoc={srcDoc}
        style={expanded ? { height: `${height}px`, maxHeight: '70vh' } : { height: `${height}px` }}
        onLoad={syncTheme} className="block w-full border-0 bg-transparent"
      />
    </div>
  )
}
