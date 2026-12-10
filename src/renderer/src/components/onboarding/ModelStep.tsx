/**
 * Step 2 of the onboarding wizard: featured popular provider cards, full provider search,
 * custom OpenAI/Anthropic-compatible gateway setup, and immediate default model selection.
 */
import { useEffect, useMemo, useState } from 'react'
import { Check, KeyRound, LogIn, Plus, Search, SlidersHorizontal, Sparkles } from 'lucide-react'
import {
  api,
  type CustomProviderInput,
  type CustomProviderView,
  type ProviderAuthType,
  type SettingsProvider
} from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { failureMessage } from '../../lib/ipc-error'
import { selectPopularProviders } from '../../lib/onboarding'
import { cn } from '../../lib/utils'
import { useModelCatalogStore } from '../../stores/model-catalog'
import { useSettingsStore } from '../../stores/settings'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { AddProviderDialog } from '../settings/AddProviderDialog'
import { ProviderAuthDialog } from '../settings/AuthDialog'
import { CustomProviderDialog } from '../settings/CustomProviderDialog'
import { ModelThinkingPicker } from '../settings/ModelThinkingPicker'
import { providerSourceLabel, useProviderAuth } from '../settings/use-provider-auth'
import { StepHeader } from './demo-primitives'
import { glassCardConnected, glassCardInteractive, glassCardSurface } from './glass-surfaces'

export function ModelStep() {
  const t = useT()
  const providers = useSettingsStore((s) => s.providers)
  const defaultModel = useSettingsStore((s) => s.defaultModel)
  const defaultThinkingLevel = useSettingsStore((s) => s.defaultThinkingLevel)
  const thinkingLevels = useSettingsStore((s) => s.thinkingLevels)
  const setDefaultModel = useSettingsStore((s) => s.setDefaultModel)
  const setDefaultThinking = useSettingsStore((s) => s.setDefaultThinking)
  const models = useModelCatalogStore((s) => s.models)

  const [allDialogOpen, setAllDialogOpen] = useState(false)
  const [customDialogOpen, setCustomDialogOpen] = useState(false)
  const [customProviders, setCustomProviders] = useState<CustomProviderView[]>([])
  const [customBusy, setCustomBusy] = useState(false)
  const [customError, setCustomError] = useState<string | null>(null)

  const auth = useProviderAuth()

  useEffect(() => {
    void api.getCustomModels().then(
      (next) => {
        setCustomProviders(next.providers)
        setCustomError(null)
      },
      (err) => setCustomError(failureMessage(err))
    )
  }, [])

  const startLogin = (provider: SettingsProvider, method: ProviderAuthType) => {
    setAllDialogOpen(false)
    void auth.startLogin(provider, method)
  }

  const saveCustomProvider = async (input: CustomProviderInput) => {
    setCustomBusy(true)
    setCustomError(null)
    try {
      const next = await api.saveCustomProvider(input)
      setCustomProviders(next.providers)
      setCustomDialogOpen(false)
      await Promise.all([useSettingsStore.getState().load(), useModelCatalogStore.getState().load()])
    } catch (err) {
      setCustomError(failureMessage(err))
      throw err
    } finally {
      setCustomBusy(false)
    }
  }

  const popularProviders = useMemo(() => selectPopularProviders(providers), [providers])
  const configuredBuiltin = useMemo(() => providers.filter((item) => item.configured), [providers])
  const extraConfigured = useMemo(() => {
    const popularIds = new Set(popularProviders.map((item) => item.id))
    return configuredBuiltin.filter((item) => !popularIds.has(item.id))
  }, [configuredBuiltin, popularProviders])

  const locked = auth.busy || auth.removing !== null || customBusy
  const readyCount = configuredBuiltin.length + customProviders.length

  return (
    <div className="flex flex-col gap-5">
      <StepHeader
        title={t('onboarding.modelTitle')}
        subtitle={t('onboarding.modelSubtitle')}
        trailing={
          readyCount > 0 ? (
            <Badge variant="secondary" className="gap-1 bg-success/12 text-success">
              <Check className="size-3" aria-hidden="true" />
              {t('onboarding.modelReadyBadge', { count: readyCount })}
            </Badge>
          ) : null
        }
      />

      {auth.actionError || customError ? (
        <p role="alert" className="text-xs text-destructive">
          {auth.actionError ?? customError}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {popularProviders.map((provider) => {
          const canOAuth = Boolean(provider.oauth)
          const canApiKey = Boolean(provider.apiKey?.canLogin)
          return (
            <div
              key={provider.id}
              data-onboarding-provider={provider.id}
              className={cn(
                'flex flex-col justify-between gap-3 rounded-xl p-3.5',
                provider.configured ? glassCardConnected : glassCardInteractive
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-foreground">{provider.name}</div>
                  <div className="mt-0.5 truncate text-xs text-muted-foreground">
                    {provider.configured
                      ? providerSourceLabel(t, provider)
                      : canOAuth && canApiKey
                        ? t('onboarding.providerAuthBoth')
                        : canOAuth
                          ? t('providers.subscriptionLogin')
                          : t('providers.apiKey')}
                  </div>
                </div>
                {provider.configured ? (
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-success/15 text-success">
                    <Check className="size-3" aria-hidden="true" />
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {canOAuth ? (
                  <Button
                    type="button"
                    size="xs"
                    variant={provider.configured ? 'outline' : 'default'}
                    disabled={locked}
                    onClick={() => startLogin(provider, 'oauth')}
                  >
                    <LogIn data-icon="inline-start" />
                    {t(provider.using === 'oauth' ? 'providers.signInAgain' : 'providers.signIn')}
                  </Button>
                ) : null}
                {canApiKey ? (
                  <Button
                    type="button"
                    size="xs"
                    variant={canOAuth || provider.configured ? 'outline' : 'default'}
                    disabled={locked}
                    onClick={() => startLogin(provider, 'api_key')}
                  >
                    <KeyRound data-icon="inline-start" />
                    {t(provider.using === 'api_key' ? 'providers.updateKey' : 'providers.setKey')}
                  </Button>
                ) : !canOAuth && provider.apiKey ? (
                  <span className="text-[11px] text-muted-foreground">
                    {t('providers.environmentNote', { name: provider.apiKey.name })}
                  </span>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={locked} onClick={() => setAllDialogOpen(true)}>
          <Search data-icon="inline-start" />
          {t('onboarding.allProvidersButton')}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={locked} onClick={() => setCustomDialogOpen(true)}>
          <SlidersHorizontal data-icon="inline-start" />
          {t('onboarding.customProviderButton')}
        </Button>
        {extraConfigured.map((provider) => (
          <Badge key={provider.id} variant="secondary" className="gap-1">
            <Check className="size-3 text-success" aria-hidden="true" />
            {provider.name}
          </Badge>
        ))}
        {customProviders.map((provider) => (
          <Badge key={`custom:${provider.id}`} variant="secondary" className="gap-1">
            <Plus className="size-3 text-primary" aria-hidden="true" />
            {provider.name || provider.id}
          </Badge>
        ))}
      </div>

      {models.length > 0 ? (
        <div className={cn('flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3', glassCardSurface)}>
          <div className="flex min-w-0 items-center gap-2.5">
            <Sparkles className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0">
              <div className="text-sm font-medium text-foreground">{t('settings.defaultModel')}</div>
              <div className="truncate text-xs text-muted-foreground">{t('onboarding.defaultModelHint')}</div>
            </div>
          </div>
          <ModelThinkingPicker
            model={defaultModel ? { ...defaultModel, thinkingLevels } : null}
            models={models}
            thinking={defaultThinkingLevel ?? thinkingLevels[0] ?? null}
            onModelChange={(item) => void setDefaultModel(item.provider, item.id)}
            onThinkingChange={(level) => void setDefaultThinking(level)}
          />
        </div>
      ) : null}

      <AddProviderDialog
        open={allDialogOpen}
        onOpenChange={setAllDialogOpen}
        providers={providers}
        onConnect={startLogin}
      />
      <ProviderAuthDialog auth={auth} />
      <CustomProviderDialog
        open={customDialogOpen}
        busy={customBusy}
        onSave={saveCustomProvider}
        onClose={() => setCustomDialogOpen(false)}
      />
    </div>
  )
}
