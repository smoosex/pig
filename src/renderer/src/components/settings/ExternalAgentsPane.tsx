/**
 * Settings pane for external CLI coding agents (e.g. Antigravity / agy).
 * Displays detected local binaries, allows per-provider default view mode, opt-in skip-permissions,
 * and custom binary paths, while documenting isolation from Pig's built-in Pi runtime.
 */
import { useEffect, useState } from 'react'
import { Check, MessageSquare, RotateCw, SquareTerminal } from 'lucide-react'
import type {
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
import { Input } from '../ui/input'
import { Switch } from '../ui/switch'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { ExternalAgentIcon } from '../external-agents/ExternalAgentIcon'
import { SettingsCard, SettingsCardSkeleton, SettingsRow } from './SettingsFields'

function ProviderSettingsCard({
  provider,
  refreshing,
  onRefresh,
  onUpdate
}: {
  provider: ExternalAgentProviderStatus
  refreshing: boolean
  onRefresh: () => void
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
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ExternalAgentIcon provider={provider.id} className="size-4 text-muted-foreground" />
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{provider.name}</p>
          {provider.version ? (
            <Badge variant="outline" className="h-4.5 px-1.5 font-mono text-[10px] font-normal">
              v{provider.version}
            </Badge>
          ) : null}
        </div>
        <Button type="button" size="xs" variant="ghost" disabled={refreshing} onClick={onRefresh}>
          <RotateCw data-icon="inline-start" className={cn(refreshing && 'animate-spin')} />
          {t('externalAgents.refreshDetection')}
        </Button>
      </div>

      <SettingsCard>
        <SettingsRow
          title={provider.installed ? t('externalAgents.statusDetected') : t('externalAgents.statusNotFound')}
          description={provider.installed && provider.binaryPath ? provider.binaryPath : (provider.error ?? provider.description)}
        >
          <span className={cn('text-xs font-medium', provider.installed ? 'text-success' : 'text-muted-foreground')}>
            {provider.installed ? t('externalAgents.available') : t('externalAgents.unavailable')}
          </span>
        </SettingsRow>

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
                if (value && value !== provider.defaultMode) void save('mode', { defaultMode: value as ExternalAgentViewMode })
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
              className="h-8 flex-1 font-mono text-xs"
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
      </SettingsCard>
    </div>
  )
}

export function ExternalAgentsPane() {
  const t = useT()
  const providers = useExternalAgentsStore((s) => s.providers)
  const providersLoaded = useExternalAgentsStore((s) => s.providersLoaded)
  const providersLoading = useExternalAgentsStore((s) => s.providersLoading)
  const providersError = useExternalAgentsStore((s) => s.providersError)
  const loadProviders = useExternalAgentsStore((s) => s.loadProviders)
  const updateProviderSettings = useExternalAgentsStore((s) => s.updateProviderSettings)

  useEffect(() => {
    if (!providersLoaded && !providersLoading) void loadProviders()
  }, [loadProviders, providersLoaded, providersLoading])

  if (!providersLoaded && providersLoading) {
    return (
      <div className="flex flex-col gap-6">
        <SettingsCardSkeleton rows={3} label={t('settings.sectionExternalAgents')} />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-8">
      {providersError ? <p role="alert" className="text-xs text-destructive">{providersError}</p> : null}
      {providers.map((provider) => (
        <ProviderSettingsCard
          key={provider.id}
          provider={provider}
          refreshing={providersLoading}
          onRefresh={() => void loadProviders(true)}
          onUpdate={(patch) => updateProviderSettings(provider.id, patch)}
        />
      ))}
      <p className="text-xs leading-relaxed text-muted-foreground">{t('externalAgents.settingsDisclaimer')}</p>
    </div>
  )
}
