/** Core application behavior: interface language, notifications, default models, and built-in feature settings. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GenUiSettingsSubtarget } from '../../../../shared/gen-ui'
import { LOCALES, type Locale, type MessageKey } from '../../../../shared/i18n'
import { useGenUiStore } from '../../stores/gen-ui'
import { useT } from '../../hooks/useT'
import {
  api,
  type LocaleSetting,
  type SessionModelInfo,
  type SubagentSettings as SubagentConfig,
  type ThinkingLevel,
  type WebSearchSettingsState
} from '../../ipc/api'
import { failureMessage } from '../../lib/ipc-error'
import { thinkingLevelKeys } from '../../lib/thinking-levels'
import { useSettingsStore } from '../../stores/settings'
import { useModelCatalogStore } from '../../stores/model-catalog'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../ui/select'
import { ScopedModelsSetting } from './ScopedModelsSetting'
import { ModelThinkingPicker } from './ModelThinkingPicker'
import { ReviewSettings } from './ReviewSettings'
import { SubagentSettings } from './SubagentSettings'
import { WebSearchSettings } from './WebSearchSettings'
import { SettingsCard, SettingsRow } from './SettingsFields'

/** Language names are endonyms, so each locale maps to its own key rather than to a translation. */
const languageLabels: Record<Locale, MessageKey> = {
  'zh-CN': 'settings.languageZh',
  en: 'settings.languageEn'
}

type BuiltInFeatureId = 'pig-review' | 'pig-web' | 'pig-subagent'

const FEATURE_NAMES: Record<BuiltInFeatureId, string> = {
  'pig-review': 'Review',
  'pig-web': 'Web',
  'pig-subagent': 'Subagents'
}

interface FeatureSummaries {
  review: { config?: Record<string, string | number | boolean>; error?: string }
  web: { state?: WebSearchSettingsState; error?: string }
  subagent: { config?: SubagentConfig; error?: string }
}

function modelLabel(
  provider: string,
  id: string,
  thinking: ThinkingLevel | undefined,
  models: SessionModelInfo[],
  t: ReturnType<typeof useT>
): string {
  const matched = models.find((item) => item.provider === provider && item.id === id)
  const base = matched ? matched.name : `${provider}/${id}`
  return thinking && thinking in thinkingLevelKeys
    ? `${base} · ${t(thinkingLevelKeys[thinking])}`
    : base
}

const SUBTARGET_TO_FEATURE: Record<GenUiSettingsSubtarget, BuiltInFeatureId> = {
  review: 'pig-review',
  web: 'pig-web',
  subagents: 'pig-subagent'
}

export function GeneralPane() {
  const t = useT()
  const localeSetting = useSettingsStore((s) => s.localeSetting)
  const systemLocale = useSettingsStore((s) => s.systemLocale)
  const setLocale = useSettingsStore((s) => s.setLocale)
  const defaultModel = useSettingsStore((s) => s.defaultModel)
  const defaultThinkingLevel = useSettingsStore((s) => s.defaultThinkingLevel)
  const thinkingLevels = useSettingsStore((s) => s.thinkingLevels)
  const defaultSettingsError = useSettingsStore((s) => s.defaultSettingsError)
  const models = useModelCatalogStore((s) => s.models)
  const completionNotifications = useSettingsStore((s) => s.completionNotifications)
  const setCompletionNotifications = useSettingsStore((s) => s.setCompletionNotifications)
  const approvalNotifications = useSettingsStore((s) => s.approvalNotifications)
  const setApprovalNotifications = useSettingsStore((s) => s.setApprovalNotifications)
  const setDefaultModel = useSettingsStore((s) => s.setDefaultModel)
  const setDefaultThinking = useSettingsStore((s) => s.setDefaultThinking)

  const [activeFeature, setActiveFeature] = useState<BuiltInFeatureId | null>(null)
  const settingsNav = useGenUiStore((s) => s.settingsNav)
  useEffect(() => {
    if (!settingsNav || settingsNav.subtargetConsumed || settingsNav.target.section !== 'general' || !settingsNav.target.subtarget) return
    setActiveFeature(SUBTARGET_TO_FEATURE[settingsNav.target.subtarget])
    useGenUiStore.getState().markSettingsConsumed('subtarget')
  }, [settingsNav])
  const [summaries, setSummaries] = useState<FeatureSummaries>({ review: {}, web: {}, subagent: {} })
  const summaryRequest = useRef(0)

  const refreshSummaries = useCallback(async () => {
    const request = ++summaryRequest.current
    const [review, web, subagent] = await Promise.all([
      api.getPluginSettings('pig-review').then(
        (config) => ({ config }),
        (failure) => ({ error: failureMessage(failure) })
      ),
      api.getWebSearchSettings().then(
        (state) => ({ state }),
        (failure) => ({ error: failureMessage(failure) })
      ),
      api.getSubagentSettings().then(
        (config) => ({ config }),
        (failure) => ({ error: failureMessage(failure) })
      )
    ])
    if (request === summaryRequest.current) {
      setSummaries({ review, web, subagent })
    }
  }, [])

  useEffect(() => {
    void refreshSummaries()
    const off = api.onPluginsChanged(() => { void refreshSummaries() })
    return () => {
      summaryRequest.current++
      off()
    }
  }, [refreshSummaries])

  const closeFeatureDialog = useCallback(() => {
    setActiveFeature(null)
    void refreshSummaries()
  }, [refreshSummaries])

  const reviewDescription = (() => {
    if (summaries.review.error) return summaries.review.error
    const config = summaries.review.config
    if (!config) return t('plugins.reviewDefault')
    const provider = typeof config.provider === 'string' ? config.provider : ''
    const modelId = typeof config.modelId === 'string' ? config.modelId : ''
    const thinking = typeof config.thinking === 'string' ? config.thinking as ThinkingLevel : undefined
    if (provider && modelId) return modelLabel(provider, modelId, thinking, models, t)
    return t('plugins.reviewDefault')
  })()

  const webDescription = (() => {
    if (summaries.web.error) return summaries.web.error
    const state = summaries.web.state
    if (!state) return t('webSearch.defaultProviderHint')
    if (state.error) return state.error
    const activeId = state.settings.provider ?? 'duckduckgo'
    const provider = state.providers.find((item) => item.id === activeId)
    if (!provider) return activeId
    const status = provider.apiKeySource === 'env'
      ? t(provider.envAvailable ? 'webSearch.usingEnv' : 'webSearch.envMissing', { name: provider.apiKeyEnv ?? '' })
      : t(provider.kind === 'none' ? 'webSearch.noKeyRequired' : provider.apiKey.trim() ? 'webSearch.keyConfigured' : 'webSearch.keyMissing')
    return `${provider.name} · ${status}`
  })()

  const subagentDescription = (() => {
    if (summaries.subagent.error) return summaries.subagent.error
    const config = summaries.subagent.config
    if (!config) return t('plugins.subagentModelDefault')
    const modelPart = config.model
      ? modelLabel(config.model.provider, config.model.id, config.thinkingLevel, models, t)
      : t('plugins.subagentSummaryDefault')
    return t('settings.subagentSummary', { model: modelPart, maxConcurrent: config.maxConcurrent })
  })()

  return (
    <div className="flex flex-col gap-8">
      <div>
        <p className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {t('settings.sectionInterface')}
        </p>
        <SettingsCard>
          <SettingsRow
            title={t('settings.language')}
            description={t('settings.languageDescription')}
          >
            <Select
              value={localeSetting}
              onValueChange={(value) => void setLocale(value as LocaleSetting)}
            >
              <SelectTrigger size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  <SelectItem value="system">
                    {t('settings.languageSystemWith', { language: t(languageLabels[systemLocale]) })}
                  </SelectItem>
                  {LOCALES.map((locale) => (
                    <SelectItem key={locale} value={locale}>
                      {t(languageLabels[locale])}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsCard>
      </div>
      <div>
        <p className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {t('settings.notifications')}
        </p>
        <SettingsCard>
          <SettingsRow
            title={t('settings.completionNotifications')}
            description={t('settings.completionNotificationsDescription')}
          >
            <Select
              value={completionNotifications ? 'on' : 'off'}
              onValueChange={(value) => void setCompletionNotifications(value === 'on')}
            >
              <SelectTrigger size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  <SelectItem value="on">{t('settings.notificationsOn')}</SelectItem>
                  <SelectItem value="off">{t('settings.notificationsOff')}</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingsRow>
          <SettingsRow
            title={t('settings.approvalNotifications')}
            description={t('settings.approvalNotificationsDescription')}
          >
            <Select
              value={approvalNotifications ? 'on' : 'off'}
              onValueChange={(value) => void setApprovalNotifications(value === 'on')}
            >
              <SelectTrigger size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  <SelectItem value="on">{t('settings.notificationsOn')}</SelectItem>
                  <SelectItem value="off">{t('settings.notificationsOff')}</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsCard>
      </div>
      <div>
        <p className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {t('settings.model')}
        </p>
        {defaultSettingsError ? (
          <p role="alert" className="mb-2 text-xs text-destructive">
            {t('settings.defaultModelReadFailed', { message: defaultSettingsError })}
          </p>
        ) : null}
        <SettingsCard>
          <SettingsRow
            title={t('settings.defaultModel')}
            description={t('settings.defaultModelDescription')}
          >
            <ModelThinkingPicker
              model={defaultModel ? { ...defaultModel, thinkingLevels } : null}
              models={models}
              thinking={defaultThinkingLevel ?? thinkingLevels[0] ?? null}
              onModelChange={(item) => void setDefaultModel(item.provider, item.id)}
              onThinkingChange={(level) => void setDefaultThinking(level)}
            />
          </SettingsRow>
          <ScopedModelsSetting />
        </SettingsCard>
      </div>
      <div>
        <p className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {t('settings.builtInFeatures')}
        </p>
        <SettingsCard>
          <SettingsRow title={FEATURE_NAMES['pig-review']} description={reviewDescription}>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label={`${t('plugins.configure')} ${FEATURE_NAMES['pig-review']}`}
              onClick={() => setActiveFeature('pig-review')}
            >
              {t('plugins.configure')}
            </Button>
          </SettingsRow>
          <SettingsRow title={FEATURE_NAMES['pig-web']} description={webDescription}>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label={`${t('plugins.configure')} ${FEATURE_NAMES['pig-web']}`}
              onClick={() => setActiveFeature('pig-web')}
            >
              {t('plugins.configure')}
            </Button>
          </SettingsRow>
          <SettingsRow title={FEATURE_NAMES['pig-subagent']} description={subagentDescription}>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label={`${t('plugins.configure')} ${FEATURE_NAMES['pig-subagent']}`}
              onClick={() => setActiveFeature('pig-subagent')}
            >
              {t('plugins.configure')}
            </Button>
          </SettingsRow>
        </SettingsCard>
      </div>

      <Dialog open={activeFeature !== null} onOpenChange={(open) => { if (!open) closeFeatureDialog() }}>
        <DialogContent
          data-plugin={activeFeature ?? undefined}
          className="flex max-h-[80vh] flex-col overflow-hidden sm:max-w-2xl sm:data-[plugin=pig-web]:max-w-xl data-[plugin=pig-web]:[&>[data-slot=dialog-close]]:top-4 data-[plugin=pig-web]:[&>[data-slot=dialog-close]]:right-4"
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <DialogHeader className={activeFeature === 'pig-web' ? 'min-h-7 min-w-0 justify-center pr-44' : undefined}>
            <DialogTitle className={activeFeature === 'pig-web' ? 'truncate' : undefined}>
              {activeFeature ? `${t('plugins.configure')} · ${FEATURE_NAMES[activeFeature]}` : ''}
            </DialogTitle>
          </DialogHeader>
          {activeFeature === 'pig-review' ? <ReviewSettings onClose={closeFeatureDialog} /> : null}
          {activeFeature === 'pig-web' ? <WebSearchSettings onClose={closeFeatureDialog} /> : null}
          {activeFeature === 'pig-subagent' ? <SubagentSettings onClose={closeFeatureDialog} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
