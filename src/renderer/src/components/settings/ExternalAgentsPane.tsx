/**
 * Settings pane for external CLI coding agents (`agy`, `codex`, `claude`).
 * Renders each provider as a compact collapsible card showing live availability, version, path,
 * and active mode summary at a glance, expanding on demand for per-provider preferences.
 */
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, MessageSquare, RotateCw, SquareTerminal } from 'lucide-react'
import type {
  ExternalAgentProviderId,
  ExternalAgentProviderSettingsPatch,
  ExternalAgentProviderStatus,
  ExternalAgentViewMode
} from '../../../../shared/external-agents'
import { useExternalAgentsStore } from '../../stores/external-agents'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { failureMessage } from '../../lib/ipc-error'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible'
import { Input } from '../ui/input'
import { Switch } from '../ui/switch'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { ExternalAgentIcon } from '../external-agents/ExternalAgentIcon'
import { SettingsCardSkeleton, SettingsRow } from './SettingsFields'

const SEMVER_RE = /\bv?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)\b/

export function formatProviderVersion(raw: string | null): string | null {
  const trimmed = raw?.trim()
  if (!trimmed) return null
  const match = SEMVER_RE.exec(trimmed)
  return match ? `v${match[1]}` : trimmed
}

/** Lives in the settings top bar beside Search so one action re-detects all local CLIs. */
export function ExternalAgentsRefreshButton() {
  const t = useT()
  const loading = useExternalAgentsStore((s) => s.providersLoading)
  const loadProviders = useExternalAgentsStore((s) => s.loadProviders)

  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="text-glass-prompt-foreground/80 solid:text-muted-foreground"
      disabled={loading}
      onClick={() => void loadProviders(true)}
    >
      <RotateCw data-icon="inline-start" className={cn(loading && 'animate-spin')} />
      {t('externalAgents.refreshDetection')}
    </Button>
  )
}

function ProviderSettingsCard({
  provider,
  open,
  onOpenChange,
  onUpdate
}: {
  provider: ExternalAgentProviderStatus
  open: boolean
  onOpenChange: (open: boolean) => void
  onUpdate: (patch: ExternalAgentProviderSettingsPatch) => Promise<unknown>
}) {
  const t = useT()
  const [pathDraft, setPathDraft] = useState(provider.customPath ?? '')
  const [saving, setSaving] = useState<'path' | 'mode' | 'skip' | 'browser' | 'terminal' | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setPathDraft(provider.customPath ?? '')
  }, [provider.customPath])

  const trimmedDraft = pathDraft.trim()
  const savedValue = provider.customPath ?? ''
  const pathDirty = trimmedDraft !== savedValue
  const versionBadge = formatProviderVersion(provider.version)

  const save = async (
    field: 'path' | 'mode' | 'skip' | 'browser' | 'terminal',
    patch: ExternalAgentProviderSettingsPatch
  ) => {
    setSaving(field)
    setError(null)
    try {
      await onUpdate(patch)
    } catch (err) {
      setError(failureMessage(err))
    } finally {
      setSaving(null)
    }
  }

  return (
    <Collapsible
      open={open}
      onOpenChange={onOpenChange}
      data-external-agent-card={provider.id}
      className="overflow-hidden rounded-xl border border-foreground/10"
    >
      <CollapsibleTrigger
        data-external-agent-toggle={provider.id}
        className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-colors duration-100 outline-none hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring motion-reduce:transition-none"
      >
        <ExternalAgentIcon
          provider={provider.id}
          className={cn('size-4.5 shrink-0', provider.installed ? 'text-foreground' : 'text-muted-foreground')}
        />

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium text-foreground">{provider.name}</span>
            {versionBadge ? (
              <Badge variant="outline" className="h-4.5 shrink-0 px-1.5 font-mono text-[10px] font-normal">
                {versionBadge}
              </Badge>
            ) : null}
            {provider.installed && provider.skipPermissions ? (
              <Badge
                variant="outline"
                className="h-4.5 shrink-0 border-warning/40 bg-warning-background px-1.5 text-[10px] font-normal text-warning"
              >
                {t('externalAgents.skipPermissions')}
              </Badge>
            ) : null}
          </div>
          <p
            className={cn(
              'mt-0.5 truncate text-xs text-muted-foreground',
              provider.installed && provider.binaryPath && 'font-mono text-[11px]'
            )}
          >
            {provider.installed && provider.binaryPath
              ? provider.binaryPath
              : (provider.error ?? provider.description)}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {!open && provider.installed && provider.capabilities.gui && provider.capabilities.terminal ? (
            <Badge variant="secondary" className="h-5 gap-1 px-1.5 text-[11px] font-normal">
              {provider.defaultMode === 'gui' ? (
                <MessageSquare className="size-3" aria-hidden="true" />
              ) : (
                <SquareTerminal className="size-3" aria-hidden="true" />
              )}
              <span>{provider.defaultMode === 'gui' ? t('externalAgents.modeGui') : t('externalAgents.modeTerminal')}</span>
            </Badge>
          ) : null}

          <span
            className={cn(
              'inline-flex items-center gap-1.5 text-xs font-medium',
              provider.installed ? 'text-success' : 'text-muted-foreground'
            )}
          >
            <span
              aria-hidden="true"
              className={cn('size-1.5 rounded-full', provider.installed ? 'bg-success' : 'bg-muted-foreground/45')}
            />
            {provider.installed ? t('externalAgents.available') : t('externalAgents.unavailable')}
          </span>

          <ChevronRight
            aria-hidden="true"
            className={cn(
              'size-4 shrink-0 text-muted-foreground transition-transform duration-100 motion-reduce:transition-none',
              open && 'rotate-90'
            )}
          />
        </div>
      </CollapsibleTrigger>

      <CollapsibleContent>
        <div className="border-t border-border/50 [&>*+*]:relative [&>*+*]:before:absolute [&>*+*]:before:inset-x-4 [&>*+*]:before:top-0 [&>*+*]:before:h-px [&>*+*]:before:bg-border/50 [&>*+*]:before:content-['']">
          {provider.capabilities.gui && provider.capabilities.terminal ? (
            <SettingsRow title={t('externalAgents.defaultMode')} description={t('externalAgents.defaultModeDesc')}>
              <ToggleGroup
                type="single"
                variant="outline"
                size="xs"
                spacing={0.5}
                value={provider.defaultMode}
                disabled={saving === 'mode'}
                onValueChange={(value) => {
                  if (value && value !== provider.defaultMode) {
                    void save('mode', { defaultMode: value as ExternalAgentViewMode })
                  }
                }}
              >
                <ToggleGroupItem value="gui" aria-label={t('externalAgents.modeGui')}>
                  <MessageSquare className="size-3" />
                  <span>{t('externalAgents.modeGui')}</span>
                </ToggleGroupItem>
                <ToggleGroupItem value="terminal" aria-label={t('externalAgents.modeTerminal')}>
                  <SquareTerminal className="size-3" />
                  <span>{t('externalAgents.modeTerminal')}</span>
                </ToggleGroupItem>
              </ToggleGroup>
            </SettingsRow>
          ) : null}

          {provider.capabilities.skipPermissions ? (
            <SettingsRow
              title={t('externalAgents.skipPermissionsDefault')}
              description={t('externalAgents.skipPermissionsDefaultDesc')}
            >
              <Switch
                aria-label={t('externalAgents.skipPermissionsDefault')}
                checked={provider.skipPermissions}
                disabled={saving === 'skip'}
                onCheckedChange={(checked) => {
                  if (checked !== provider.skipPermissions) void save('skip', { skipPermissions: checked })
                }}
              />
            </SettingsRow>
          ) : null}

          {provider.capabilities.gui || provider.capabilities.terminal ? (
            <>
              <SettingsRow
                title={t('externalAgents.builtinBrowser')}
                description={t('externalAgents.builtinBrowserDesc')}
              >
                <Switch
                  aria-label={t('externalAgents.builtinBrowser')}
                  checked={provider.builtinBrowser}
                  disabled={saving === 'browser'}
                  onCheckedChange={(checked) => {
                    if (checked !== provider.builtinBrowser) void save('browser', { builtinBrowser: checked })
                  }}
                />
              </SettingsRow>

              <SettingsRow
                title={t('externalAgents.builtinTerminal')}
                description={t('externalAgents.builtinTerminalDesc')}
              >
                <Switch
                  aria-label={t('externalAgents.builtinTerminal')}
                  checked={provider.builtinTerminal}
                  disabled={saving === 'terminal'}
                  onCheckedChange={(checked) => {
                    if (checked !== provider.builtinTerminal) void save('terminal', { builtinTerminal: checked })
                  }}
                />
              </SettingsRow>
            </>
          ) : null}

          <div className="flex flex-col gap-2 px-4 py-3">
            <div>
              <div className="text-sm font-medium">{t('externalAgents.customPath')}</div>
              <p className="text-xs text-muted-foreground">{t('externalAgents.customPathDesc', { command: provider.id })}</p>
            </div>
            <div className="flex items-center gap-2">
              <Input
                value={pathDraft}
                onChange={(event) => setPathDraft(event.target.value)}
                placeholder={provider.binaryPath ?? provider.id}
                className="h-8 flex-1 font-mono text-xs md:text-xs"
                disabled={saving === 'path'}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing && pathDirty) {
                    event.preventDefault()
                    void save('path', { binaryPath: trimmedDraft || null })
                  }
                }}
              />
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={saving === 'path' || !pathDirty}
                onClick={() => void save('path', { binaryPath: trimmedDraft || null })}
              >
                <Check data-icon="inline-start" />
                {t('common.save')}
              </Button>
              {savedValue ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={saving === 'path'}
                  onClick={() => void save('path', { binaryPath: null })}
                >
                  {t('externalAgents.resetPath')}
                </Button>
              ) : null}
            </div>
            {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function ExternalAgentsPane({
  expandRequestedToken = 0
}: {
  expandRequestedToken?: number
}) {
  const t = useT()
  const providers = useExternalAgentsStore((s) => s.providers)
  const providersLoaded = useExternalAgentsStore((s) => s.providersLoaded)
  const providersLoading = useExternalAgentsStore((s) => s.providersLoading)
  const providersError = useExternalAgentsStore((s) => s.providersError)
  const loadProviders = useExternalAgentsStore((s) => s.loadProviders)
  const updateProviderSettings = useExternalAgentsStore((s) => s.updateProviderSettings)
  const [openIds, setOpenIds] = useState<ReadonlySet<ExternalAgentProviderId>>(() => new Set())
  const lastHandledExpandTokenRef = useRef(0)

  useEffect(() => {
    if (!providersLoaded && !providersLoading) void loadProviders()
  }, [loadProviders, providersLoaded, providersLoading])

  // Auto-expand the first installed provider once per Settings Search jump to a row inside this pane.
  useEffect(() => {
    if (!expandRequestedToken || providers.length === 0) return
    if (lastHandledExpandTokenRef.current === expandRequestedToken) return
    lastHandledExpandTokenRef.current = expandRequestedToken
    setOpenIds((prev) => {
      if (prev.size > 0) return prev
      const target = providers.find((item) => item.installed) ?? providers[0]
      return target ? new Set([target.id]) : prev
    })
  }, [expandRequestedToken, providers])

  if (!providersLoaded && providersLoading) {
    return (
      <div className="flex flex-col gap-6">
        <SettingsCardSkeleton rows={3} label={t('settings.sectionExternalAgents')} />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {providersError ? <p role="alert" className="text-xs text-destructive">{providersError}</p> : null}
      {providers.map((provider) => (
        <ProviderSettingsCard
          key={provider.id}
          provider={provider}
          open={openIds.has(provider.id)}
          onOpenChange={(next) => {
            setOpenIds((prev) => {
              const updated = new Set(prev)
              if (next) updated.add(provider.id)
              else updated.delete(provider.id)
              return updated
            })
          }}
          onUpdate={(patch) => updateProviderSettings(provider.id, patch)}
        />
      ))}
      <p className="pt-2 text-xs leading-relaxed text-muted-foreground">{t('externalAgents.settingsDisclaimer')}</p>
    </div>
  )
}
