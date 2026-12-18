/**
 * Software updates card inside General Settings: shows current version, automatic check toggle,
 * localized bilingual release notes, verified download progress, and platform-appropriate install actions.
 */
import { useEffect, useRef } from 'react'
import { Download, ExternalLink, FolderOpen, RotateCw, X } from 'lucide-react'
import { localizedReleaseNotes } from '../../../../shared/updater'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { useSettingsStore } from '../../stores/settings'
import { useUpdaterStore } from '../../stores/updater'
import { MarkdownText } from '../MarkdownText'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Progress } from '../ui/progress'
import { Switch } from '../ui/switch'
import { SettingsCard, SettingsRow } from './SettingsFields'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(0)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(1)} MB`
  return `${(mb / 1024).toFixed(2)} GB`
}

export function UpdateSettingsCard() {
  const t = useT()
  const locale = useSettingsStore((s) => s.locale)
  const updateState = useUpdaterStore((s) => s.state)
  const actionError = useUpdaterStore((s) => s.actionError)
  const scrollToken = useUpdaterStore((s) => s.scrollToken)
  const consumeScrollToCard = useUpdaterStore((s) => s.consumeScrollToCard)
  const load = useUpdaterStore((s) => s.load)
  const sectionRef = useRef<HTMLDivElement>(null)
  const check = useUpdaterStore((s) => s.check)
  const download = useUpdaterStore((s) => s.download)
  const cancelDownload = useUpdaterStore((s) => s.cancelDownload)
  const install = useUpdaterStore((s) => s.install)
  const openReleasePage = useUpdaterStore((s) => s.openReleasePage)
  const setAutoCheck = useUpdaterStore((s) => s.setAutoCheck)
  const skipVersion = useUpdaterStore((s) => s.skipVersion)

  useEffect(() => {
    if (!updateState) void load()
  }, [load, updateState])

  useEffect(() => {
    if (!scrollToken || !updateState) return
    sectionRef.current?.scrollIntoView({ block: 'nearest' })
    consumeScrollToCard()
  }, [consumeScrollToCard, scrollToken, updateState])

  if (!updateState) return null

  const { currentVersion, installMode, status, release, progress, error, preferences } = updateState
  const isBusy = status === 'checking' || status === 'downloading' || status === 'verifying' || status === 'installing'
  const isSkipped = Boolean(release && preferences.skippedVersion === release.version)
  const displayError = actionError ?? error

  const statusDescription = (() => {
    switch (status) {
      case 'checking':
        return t('updates.statusChecking')
      case 'up-to-date':
        return t('updates.statusUpToDate')
      case 'available':
        return release
          ? t(isSkipped ? 'updates.statusSkipped' : 'updates.statusAvailable', { version: release.version })
          : t('updates.statusIdle')
      case 'downloading':
        return release ? t('updates.statusDownloading', { version: release.version }) : t('updates.statusChecking')
      case 'verifying':
        return t('updates.statusVerifying')
      case 'downloaded':
        return release ? t('updates.statusDownloaded', { version: release.version }) : t('updates.statusUpToDate')
      case 'installing':
        return t('updates.statusInstalling')
      default:
        return t('updates.statusIdle')
    }
  })()

  const notesMarkdown = release ? localizedReleaseNotes(release.notes, locale) : ''
  const releaseDate = release?.publishedAt ? release.publishedAt.slice(0, 10) : null

  return (
    <div ref={sectionRef}>
      <p className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t('updates.sectionTitle')}
      </p>
      <SettingsCard>
        <SettingsRow
          title={`${t('updates.currentVersion')} · ${t('updates.versionBadge', { version: currentVersion })}`}
          description={statusDescription}
        >
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={isBusy}
            onClick={() => void check(true)}
          >
            <RotateCw data-icon="inline-start" className={cn(status === 'checking' && 'animate-spin')} />
            {status === 'checking' ? t('updates.checking') : t('updates.checkNow')}
          </Button>
        </SettingsRow>

        <SettingsRow
          title={t('updates.autoCheck')}
          description={t('updates.autoCheckDescription')}
        >
          <Switch
            aria-label={t('updates.autoCheck')}
            checked={preferences.autoCheck}
            onCheckedChange={(checked) => void setAutoCheck(checked)}
          />
        </SettingsRow>

        {release ? (
          <div className="flex flex-col gap-3 px-4 py-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-sm font-medium">{t('updates.releaseNotesTitle')}</span>
                <Badge variant="outline" className="h-4.5 px-1.5 font-mono text-[10px] font-normal">
                  {t('updates.versionBadge', { version: release.version })}
                </Badge>
                {releaseDate ? (
                  <span className="text-xs text-muted-foreground">{releaseDate}</span>
                ) : null}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => void openReleasePage()}
              >
                <ExternalLink data-icon="inline-start" />
                {t('updates.viewRelease')}
              </Button>
            </div>

            <div className="max-h-56 overflow-y-auto rounded-lg border border-foreground/10 bg-foreground/4 px-3 py-2.5 solid:bg-muted/40">
              {notesMarkdown ? (
                <MarkdownText text={notesMarkdown} className="text-xs leading-relaxed" />
              ) : (
                <p className="text-xs text-muted-foreground">{t('updates.noReleaseNotes')}</p>
              )}
            </div>

            {(status === 'downloading' || status === 'verifying') && progress ? (
              <div className="flex flex-col gap-1.5">
                <Progress value={progress.percent} />
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {status === 'verifying'
                      ? t('updates.statusVerifying')
                      : progress.total > 0
                        ? t('updates.progressWithTotal', {
                            loaded: formatBytes(progress.transferred),
                            total: formatBytes(progress.total),
                            percent: String(progress.percent)
                          })
                        : t('updates.progressLoaded', { loaded: formatBytes(progress.transferred) })}
                  </span>
                  {status === 'downloading' ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => void cancelDownload()}
                    >
                      <X data-icon="inline-start" />
                      {t('updates.cancel')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {status === 'downloaded' ? (
              <p className="text-xs text-muted-foreground">
                {installMode === 'macos-dmg' ? t('updates.dmgHint') : t('updates.windowsInstallHint')}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              {status === 'available' ? (
                <>
                  {installMode === 'external' ? (
                    <Button type="button" size="xs" onClick={() => void openReleasePage()}>
                      <ExternalLink data-icon="inline-start" />
                      {t('updates.openReleasePage')}
                    </Button>
                  ) : (
                    <Button type="button" size="xs" onClick={() => void download()}>
                      <Download data-icon="inline-start" />
                      {t('updates.download')}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => void skipVersion(isSkipped ? null : release.version)}
                  >
                    {isSkipped ? t('updates.unskipVersion') : t('updates.skipVersion')}
                  </Button>
                </>
              ) : null}

              {status === 'downloaded' ? (
                <Button type="button" size="xs" onClick={() => void install()}>
                  {installMode === 'macos-dmg' ? (
                    <FolderOpen data-icon="inline-start" />
                  ) : (
                    <Download data-icon="inline-start" />
                  )}
                  {installMode === 'macos-dmg' ? t('updates.openDmg') : t('updates.installWindows')}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {displayError ? (
          <div className="px-4 py-2.5">
            <p role="alert" className="text-xs text-destructive">{displayError}</p>
          </div>
        ) : null}
      </SettingsCard>
    </div>
  )
}
