/**
 * Subtle Liquid Glass / Solid capsule above the left sidebar footer when a new stable release
 * is available (or actively downloading/ready). Matches QuickStartSidebarPill's visual grammar.
 */
import { ArrowUpCircle, X } from 'lucide-react'
import { hasVisibleUpdate } from '../../../../shared/updater'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { useUpdaterStore } from '../../stores/updater'
import { useWidgetStore } from '../../stores/widgets'
import { glassPillInteractive, glassProgressTrack } from '../onboarding/glass-surfaces'

export function UpdateSidebarPill({
  onOpenSettings,
  onPreloadSettings
}: {
  onOpenSettings: () => void
  onPreloadSettings?: () => void
}) {
  const t = useT()
  const state = useUpdaterStore((s) => s.state)
  const skipVersion = useUpdaterStore((s) => s.skipVersion)

  if (!state?.release) return null
  const downloading = state.status === 'downloading' || state.status === 'verifying'
  if (!downloading && !hasVisibleUpdate(state)) return null

  const { release, status, progress } = state
  const label = downloading
    ? t('updates.pillDownloading')
    : status === 'downloaded'
      ? t('updates.pillReady')
      : t('updates.pillAvailable')

  const openUpdateCard = () => {
    useUpdaterStore.getState().requestScrollToCard()
    useWidgetStore.getState().requestSettings({ section: 'general' })
    onOpenSettings()
  }

  return (
    <div className="px-1 pb-1.5">
      <div
        data-update-pill
        className={cn(
          'group flex w-full items-center gap-1.5 rounded-full py-1 pr-1.5 pl-3 text-xs text-glass-prompt-foreground solid:rounded-xl solid:border-sidebar-border solid:bg-sidebar-accent/70 solid:text-sidebar-foreground solid:hover:bg-sidebar-accent',
          glassPillInteractive
        )}
      >
        <button
          type="button"
          onClick={openUpdateCard}
          onPointerEnter={onPreloadSettings}
          onFocus={onPreloadSettings}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-0.5 text-left outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring"
        >
          <ArrowUpCircle className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
          {downloading && progress ? (
            <span aria-hidden="true" className={cn('h-1.5 w-8 shrink-0', glassProgressTrack)}>
              <span
                className="block size-full rounded-full bg-primary"
                style={{ transform: `translateX(-${100 - progress.percent}%)` }}
              />
            </span>
          ) : (
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
              v{release.version}
            </span>
          )}
        </button>
        {!downloading ? (
          <button
            type="button"
            aria-label={t('updates.skipVersion')}
            onClick={() => void skipVersion(release.version)}
            className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-60 outline-none hover:bg-foreground/10 hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring"
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  )
}
