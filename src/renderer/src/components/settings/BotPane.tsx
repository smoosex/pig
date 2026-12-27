/**
 * Bot settings pane:
 * 1) Bot avatar style chosen from the bundled `bot-avatars` catalog (defaults to clover)
 * 2) Default execution model for delegated & follow-up project runs (inherits Pig global default when unset)
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { BotAvatar, botAvatarTypes, type BotAvatarType } from 'bot-avatars'
import { ArrowUpRight, LoaderCircle, RotateCw } from 'lucide-react'
import { toast } from 'sonner'
import {
  BOT_AVATAR_TYPES,
  DEFAULT_BOT_AVATAR,
  isBotAvatarId,
  type BotAvatarId,
  type BotExecutorKind,
  type BotPreferencesPatch
} from '../../../../shared/bot'
import { EXTERNAL_AGENT_PROVIDERS, type ExternalAgentProviderId } from '../../../../shared/external-agents'
import type { MessageKey } from '../../../../shared/i18n'
import { api } from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { useWindowActive } from '../../hooks/useWindowActive'
import { failureMessage } from '../../lib/ipc-error'
import { cn } from '../../lib/utils'
import { useBotStore } from '../../stores/bot'
import { useExternalAgentsStore } from '../../stores/external-agents'
import { useModelCatalogStore } from '../../stores/model-catalog'
import { useSettingsStore } from '../../stores/settings'
import { ExternalAgentIcon } from '../external-agents/ExternalAgentIcon'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '../ui/alert'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { ModelThinkingPicker, supportedThinking } from '../ModelThinkingPicker'
import { SettingsCard, SettingsCardSkeleton, SettingsRow } from './SettingsFields'

// Compile-time check keeping shared BotAvatarId aligned with the installed `bot-avatars` package.
const _SUPPORTED_CHECK: readonly BotAvatarType[] = BOT_AVATAR_TYPES
void _SUPPORTED_CHECK

const AVATAR_OPTIONS: BotAvatarId[] = botAvatarTypes.filter(isBotAvatarId)

function avatarLabelKey(id: BotAvatarId): MessageKey {
  return `bot.settings.avatars.${id}` as MessageKey
}

const EXTERNAL_DEFAULT_SENTINEL = '__external_default__'

function ExternalOptionSelect({
  value,
  defaultLabel,
  ariaLabel,
  dataAttr,
  options,
  disabled,
  onChange
}: {
  value: string | undefined
  defaultLabel: string
  ariaLabel: string
  dataAttr: string
  options: ReadonlyArray<{ value: string; name: string }>
  disabled: boolean
  onChange: (value: string | null) => void
}) {
  return (
    <Select
      value={value ?? EXTERNAL_DEFAULT_SENTINEL}
      disabled={disabled}
      onValueChange={(next) => onChange(next === EXTERNAL_DEFAULT_SENTINEL ? null : next)}
    >
      <SelectTrigger {...{ [dataAttr]: '' }} size="sm" className="min-w-44" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        <SelectItem value={EXTERNAL_DEFAULT_SENTINEL}>{defaultLabel}</SelectItem>
        {options.map((choice) => (
          <SelectItem key={choice.value} value={choice.value}>{choice.name}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function BotPane({
  active = true,
  onOpenExternalAgents
}: {
  active?: boolean
  onOpenExternalAgents?: () => void
}) {
  const t = useT()
  const loaded = useBotStore((s) => s.loaded)
  const loading = useBotStore((s) => s.loading)
  const state = useBotStore((s) => s.state)
  const storeError = useBotStore((s) => s.error)
  const initBot = useBotStore((s) => s.init)
  const updatePreferences = useBotStore((s) => s.updatePreferences)

  const models = useModelCatalogStore((s) => s.models)
  const defaultModel = useSettingsStore((s) => s.defaultModel)
  const externalProviders = useExternalAgentsStore((s) => s.providers)
  const externalProvidersLoaded = useExternalAgentsStore((s) => s.providersLoaded)
  const loadExternalProviders = useExternalAgentsStore((s) => s.loadProviders)
  const probeExternalOptions = useExternalAgentsStore((s) => s.probeProviderConfigOptions)

  const [saving, setSaving] = useState(false)
  const [probingProvider, setProbingProvider] = useState<ExternalAgentProviderId | null>(null)
  const [errorKind, setErrorKind] = useState<'load' | 'save'>('load')
  const savingRef = useRef(false)
  const mountedRef = useRef(true)
  const attemptedLoadRef = useRef(false)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // Trigger initial load at most once when entering Settings; never restore lastSurface into Bot view.
  useEffect(() => {
    if (active && !loaded && !loading && !storeError && !attemptedLoadRef.current) {
      attemptedLoadRef.current = true
      setErrorKind('load')
      void initBot({ restoreSurface: false })
    }
  }, [active, loaded, loading, storeError, initBot])

  useEffect(() => {
    if (active && !externalProvidersLoaded && typeof api?.externalAgents?.listProviders === 'function') {
      void loadExternalProviders()
    }
  }, [active, externalProvidersLoaded, loadExternalProviders])

  const retryLoad = () => {
    if (loading) return
    attemptedLoadRef.current = true
    setErrorKind('load')
    void initBot({ restoreSurface: false })
  }

  const windowActive = useWindowActive()
  const ready = loaded && state !== null
  const selectedAvatar: BotAvatarId = state?.avatar ?? DEFAULT_BOT_AVATAR
  const activeAvatarIndex = Math.max(0, AVATAR_OPTIONS.indexOf(selectedAvatar))
  const delegateModelRef = state?.delegateModel
  const delegateModel = delegateModelRef
    ? models.find((item) => item.provider === delegateModelRef.provider && item.id === delegateModelRef.id) ?? null
    : null
  const delegateExecutor: BotExecutorKind = state?.delegateExecutor ?? 'pi'
  const selectedExternalProviderId: ExternalAgentProviderId | null =
    delegateExecutor === 'pi' ? null : delegateExecutor
  const selectedExternalProvider = selectedExternalProviderId
    ? externalProviders.find((item) => item.id === selectedExternalProviderId) ?? null
    : null
  const selectedExternalName = selectedExternalProvider?.name ?? selectedExternalProviderId ?? ''
  const selectedExternalDefaults = selectedExternalProviderId
    ? state?.delegateExternal?.[selectedExternalProviderId]
    : undefined
  const externalModelOption = selectedExternalProvider?.cachedConfigOptions?.find((opt) => opt.category === 'model')
  const externalThoughtOption = selectedExternalProvider?.cachedConfigOptions?.find((opt) => opt.category === 'thought_level')

  const handleProbeExternalOptions = async (providerId: ExternalAgentProviderId) => {
    if (probingProvider) return
    setProbingProvider(providerId)
    try {
      await probeExternalOptions(providerId)
    } catch (error) {
      toast.error(failureMessage(error))
    } finally {
      if (mountedRef.current) setProbingProvider(null)
    }
  }

  const save = async (patch: BotPreferencesPatch) => {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setErrorKind('save')
    try {
      await updatePreferences(patch)
    } catch {
      // Store retains the formatted failure message for alert rendering.
    } finally {
      savingRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  const handleAvatarKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (index + 1) % AVATAR_OPTIONS.length
        break
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (index - 1 + AVATAR_OPTIONS.length) % AVATAR_OPTIONS.length
        break
      case 'Home':
        nextIndex = 0
        break
      case 'End':
        nextIndex = AVATAR_OPTIONS.length - 1
        break
      default:
        return
    }
    event.preventDefault()
    if (savingRef.current) return
    optionRefs.current[nextIndex]?.focus()
    const nextAvatar = AVATAR_OPTIONS[nextIndex]
    if (nextAvatar && nextAvatar !== selectedAvatar) {
      void save({ avatar: nextAvatar })
    }
  }

  const defaultDescription = defaultModel
    ? t('bot.settings.delegateModelDefaultWith', { model: defaultModel.name })
    : t('bot.settings.delegateModelDefault')

  return (
    <div className="flex flex-col gap-8" aria-busy={saving || loading}>
      {storeError ? (
        <Alert variant="destructive">
          <AlertTitle>{t(errorKind === 'save' ? 'bot.settings.saveError' : 'bot.settings.loadError')}</AlertTitle>
          <AlertDescription>{storeError}</AlertDescription>
          {!ready ? (
            <AlertAction>
              <Button type="button" variant="outline" size="xs" disabled={loading} onClick={retryLoad}>
                <RotateCw data-icon="inline-start" />
                {t('common.retry')}
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      ) : null}

      {!ready ? (
        !storeError ? (
          <SettingsCardSkeleton rows={3} label={t('bot.settings.loading')} />
        ) : null
      ) : (
        <>
          <div>
            <p className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {t('bot.settings.appearance')}
            </p>
            <SettingsCard>
              <div className="flex items-center gap-4 px-4 py-4">
                <BotAvatar
                  type={selectedAvatar}
                  size={40}
                  paused={!active || !windowActive}
                  interactive={false}
                  aria-hidden="true"
                  className="pointer-events-none shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{t('bot.settings.avatar')}</div>
                  <p className="text-xs text-muted-foreground">{t('bot.settings.avatarDescription')}</p>
                </div>
                <Badge variant="secondary" className="shrink-0 font-normal">
                  {t(avatarLabelKey(selectedAvatar))}
                </Badge>
              </div>
              <div
                role="radiogroup"
                aria-label={t('bot.settings.avatar')}
                className="grid grid-cols-3 gap-2 p-4 sm:grid-cols-6"
              >
                {AVATAR_OPTIONS.map((avatarId, index) => {
                  const selected = avatarId === selectedAvatar
                  const label = t(avatarLabelKey(avatarId))
                  return (
                    <button
                      key={avatarId}
                      ref={(el) => { optionRefs.current[index] = el }}
                      type="button"
                      role="radio"
                      tabIndex={index === activeAvatarIndex ? 0 : -1}
                      aria-checked={selected}
                      aria-disabled={saving || undefined}
                      aria-label={label}
                      data-bot-avatar-option={avatarId}
                      onKeyDown={(event) => handleAvatarKeyDown(event, index)}
                      onClick={() => {
                        if (savingRef.current || selected) return
                        void save({ avatar: avatarId })
                      }}
                      className={cn(
                        'flex flex-col items-center gap-1.5 rounded-xl border px-1.5 pt-3.5 pb-2 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring aria-disabled:opacity-60',
                        selected
                          ? 'border-primary bg-primary/10 text-foreground'
                          : 'border-transparent bg-glass-prompt-foreground/4 text-muted-foreground hover:bg-glass-prompt-foreground/8 hover:text-foreground solid:bg-muted/40 solid:hover:bg-accent solid:hover:text-accent-foreground'
                      )}
                    >
                      <BotAvatar
                        type={avatarId}
                        size={28}
                        paused={!active || !windowActive || !selected}
                        interactive={false}
                        aria-hidden="true"
                        className="pointer-events-none"
                      />
                      <span className="w-full truncate text-xs font-normal">{label}</span>
                    </button>
                  )
                })}
              </div>
            </SettingsCard>
          </div>

          <div>
            <p className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {t('bot.settings.backgroundTasks')}
            </p>
            <SettingsCard>
              <SettingsRow
                title={t('bot.settings.delegateExecutor')}
                description={t('bot.settings.delegateExecutorDescription')}
              >
                <Select
                  value={delegateExecutor}
                  disabled={saving}
                  onValueChange={(value) => {
                    if (value === delegateExecutor) return
                    void save({ delegateExecutor: value as BotExecutorKind })
                  }}
                >
                  <SelectTrigger
                    data-bot-executor-select
                    size="sm"
                    className="min-w-44"
                    aria-label={t('bot.settings.delegateExecutor')}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="end">
                    <SelectItem value="pi">{t('bot.settings.delegateExecutorPi')}</SelectItem>
                    {EXTERNAL_AGENT_PROVIDERS.map((providerId) => {
                      const info = externalProviders.find((item) => item.id === providerId)
                      const label = info?.name ?? providerId
                      const installed = info ? info.installed : true
                      return (
                        <SelectItem key={providerId} value={providerId}>
                          <span className="inline-flex items-center gap-1.5">
                            <ExternalAgentIcon provider={providerId} className="size-3.5" />
                            <span>{label}</span>
                            {!installed ? (
                              <span className="text-[11px] text-muted-foreground">
                                ({t('bot.settings.delegateExecutorNotInstalled')})
                              </span>
                            ) : null}
                          </span>
                        </SelectItem>
                      )
                    })}
                  </SelectContent>
                </Select>
              </SettingsRow>

              {selectedExternalProviderId === null ? (
                <SettingsRow
                  title={t('bot.settings.delegateModel')}
                  description={t('bot.settings.delegateModelDescription')}
                >
                  <ModelThinkingPicker
                    model={delegateModel}
                    models={models}
                    label={delegateModelRef ? `${delegateModelRef.provider}/${delegateModelRef.id}` : undefined}
                    thinking={delegateModelRef ? (state.delegateThinkingLevel ?? null) : null}
                    disabled={saving}
                    defaultOption={{
                      active: !delegateModelRef,
                      description: defaultDescription,
                      onSelect: () => void save({ delegateModel: null, delegateThinkingLevel: null })
                    }}
                    onModelChange={(item) => {
                      const nextThinking = supportedThinking(item, state.delegateThinkingLevel ?? null)
                      void save({
                        delegateModel: { provider: item.provider, id: item.id },
                        delegateThinkingLevel: nextThinking
                      })
                    }}
                    onThinkingChange={(level) => {
                      if (delegateModelRef) void save({ delegateThinkingLevel: level })
                    }}
                  />
                </SettingsRow>
              ) : (
                <>
                  <SettingsRow
                    title={t('bot.settings.delegateExternalModel', { name: selectedExternalName })}
                    description={t('bot.settings.delegateExternalModelDescription', { name: selectedExternalName })}
                  >
                    <div className="flex items-center gap-2">
                      {externalModelOption ? (
                        <ExternalOptionSelect
                          value={selectedExternalDefaults?.model}
                          defaultLabel={t('bot.settings.delegateExternalDefault', { name: selectedExternalName })}
                          ariaLabel={t('bot.settings.delegateExternalModel', { name: selectedExternalName })}
                          dataAttr="data-bot-external-model-select"
                          options={externalModelOption.options}
                          disabled={saving}
                          onChange={(model) => void save({ delegateExternal: { [selectedExternalProviderId]: { model } } })}
                        />
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          {selectedExternalDefaults?.model ?? t('bot.settings.delegateExternalDefault', { name: selectedExternalName })}
                        </span>
                      )}
                      {selectedExternalProvider?.installed && typeof api?.externalAgents?.probeProviderConfigOptions === 'function' ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={probingProvider === selectedExternalProviderId}
                          onClick={() => void handleProbeExternalOptions(selectedExternalProviderId)}
                        >
                          {probingProvider === selectedExternalProviderId ? (
                            <LoaderCircle className="size-3 animate-spin" data-icon="inline-start" />
                          ) : (
                            <RotateCw className="size-3" data-icon="inline-start" />
                          )}
                          {t(
                            probingProvider === selectedExternalProviderId
                              ? 'bot.settings.delegateExternalProbing'
                              : 'bot.settings.delegateExternalProbe'
                          )}
                        </Button>
                      ) : null}
                    </div>
                  </SettingsRow>

                  {externalThoughtOption ? (
                    <SettingsRow
                      title={t('bot.settings.delegateExternalThought', { name: selectedExternalName })}
                      description={t('bot.settings.delegateExternalThoughtDescription', { name: selectedExternalName })}
                    >
                      <ExternalOptionSelect
                        value={selectedExternalDefaults?.thoughtLevel}
                        defaultLabel={t('bot.settings.delegateExternalDefault', { name: selectedExternalName })}
                        ariaLabel={t('bot.settings.delegateExternalThought', { name: selectedExternalName })}
                        dataAttr="data-bot-external-thought-select"
                        options={externalThoughtOption.options}
                        disabled={saving}
                        onChange={(thoughtLevel) => void save({ delegateExternal: { [selectedExternalProviderId]: { thoughtLevel } } })}
                      />
                    </SettingsRow>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-muted-foreground">
                    <span>{t('bot.settings.delegateExecutorExternalHint', { name: selectedExternalName })}</span>
                    {onOpenExternalAgents ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="shrink-0"
                        onClick={onOpenExternalAgents}
                      >
                        {t('bot.settings.delegateExternalConfigureLink')}
                        <ArrowUpRight className="size-3" data-icon="inline-end" />
                      </Button>
                    ) : null}
                  </div>
                </>
              )}
            </SettingsCard>
          </div>
        </>
      )}
    </div>
  )
}
