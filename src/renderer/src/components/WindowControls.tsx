/** Pig-styled window controls for Windows/Linux so caption buttons match Glass & Solid headers. */
import { useEffect, useState } from 'react'
import { Copy, Minus, Square, X } from 'lucide-react'
import { useT } from '../hooks/useT'
import { api } from '../ipc/api'
import { IS_MAC } from '../lib/platform'
import { cn } from '../lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'

const controlButton =
  'inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-glass-prompt-foreground/75 outline-none transition-colors duration-100 ease-out hover:bg-glass-prompt-foreground/10 hover:text-glass-prompt-foreground active:bg-glass-prompt-foreground/15 focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring motion-reduce:transition-none solid:rounded-[min(var(--radius-md),12px)] solid:text-sidebar-foreground/75 solid:hover:bg-sidebar-accent solid:hover:text-sidebar-foreground solid:active:bg-sidebar-accent'

const closeButton =
  'inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-glass-prompt-foreground/75 outline-none transition-colors duration-100 ease-out hover:bg-destructive/90 hover:text-destructive-foreground active:bg-destructive focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring motion-reduce:transition-none solid:rounded-[min(var(--radius-md),12px)] solid:text-sidebar-foreground/75 solid:hover:bg-destructive solid:hover:text-destructive-foreground solid:active:bg-destructive'

export function WindowControls({
  showDivider = true,
  visible = !IS_MAC
}: {
  showDivider?: boolean
  visible?: boolean
}) {
  const t = useT()
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    if (!visible) return
    const controls = api?.windowControls
    if (!controls) return
    let alive = true
    void controls.getState().then((state) => {
      if (alive) setMaximized(state.maximized)
    }).catch(() => {})
    const unsubscribe = controls.onStateChanged((state) => {
      if (alive) setMaximized(state.maximized)
    })
    return () => {
      alive = false
      unsubscribe()
    }
  }, [visible])

  if (!visible) return null

  const minimize = () => { void api?.windowControls?.minimize() }
  const toggleMaximize = () => {
    const controls = api?.windowControls
    if (!controls) return
    void controls.toggleMaximize().then((state) => setMaximized(state.maximized)).catch(() => {})
  }
  const close = () => { void api?.windowControls?.close() }
  const maximizeLabel = t(maximized ? 'app.windowRestore' : 'app.windowMaximize')

  return (
    <div
      data-window-controls
      onDoubleClick={(event) => event.stopPropagation()}
      className="no-drag absolute top-0 right-0 z-40 flex h-10 items-center pr-3"
    >
      {showDivider ? (
        <span
          aria-hidden="true"
          data-window-controls-divider
          className="mr-2 h-3.5 w-px shrink-0 bg-glass-card-border solid:bg-border/80"
        />
      ) : null}
      <div className="flex items-center gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-window-control="minimize"
              aria-label={t('app.windowMinimize')}
              onClick={minimize}
              className={controlButton}
            >
              <Minus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('app.windowMinimize')}</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-window-control="maximize"
              data-window-maximized={maximized ? '' : undefined}
              aria-label={maximizeLabel}
              onClick={toggleMaximize}
              className={controlButton}
            >
              {maximized ? (
                <Copy className="size-3" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Square className="size-3" strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{maximizeLabel}</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-window-control="close"
              aria-label={t('app.windowClose')}
              onClick={close}
              className={cn(closeButton)}
            >
              <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="end">{t('app.windowClose')}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}
