/** Global Review model and thinking effort dialog body; persists to `$PIG_DIR/plugin-settings/pig-review.json`. */
import { useEffect, useState } from 'react'
import { useT } from '../../hooks/useT'
import { cn, dialogScroll } from '../../lib/utils'
import { api, type ThinkingLevel } from '../../ipc/api'
import { failureMessage } from '../../lib/ipc-error'
import { useModelCatalogStore } from '../../stores/model-catalog'
import { Button } from '../ui/button'
import { DialogFooter } from '../ui/dialog'
import { ModelThinkingPicker, supportedThinking } from './ModelThinkingPicker'
import { SettingsCard, SettingsRow } from './SettingsFields'

const DEFAULT_SENTINEL = '__pig_default__'
const REVIEW_FIELDS = ['provider', 'modelId', 'thinking'] as const

function thinkingOf(value: string | undefined): ThinkingLevel | null {
  return value && value !== 'default' && value !== DEFAULT_SENTINEL ? value as ThinkingLevel : null
}

function toDraft(config: Record<string, string | number | boolean>): Record<string, string> {
  return Object.fromEntries(REVIEW_FIELDS.map((key) => [
    key,
    config[key] === undefined ? DEFAULT_SENTINEL : String(config[key])
  ]))
}

export function ReviewSettings({ onClose }: { onClose: () => void }) {
  const t = useT()
  const models = useModelCatalogStore((s) => s.models)
  const [config, setConfig] = useState<Record<string, string | number | boolean> | null>(null)
  const [draft, setDraft] = useState<Record<string, string>>(() => toDraft({}))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    void api.getPluginSettings('pig-review').then((next) => {
      if (cancelled) return
      setConfig(next)
      setDraft(toDraft(next))
      setError(null)
    }, (failure) => {
      if (!cancelled) setError(failureMessage(failure))
    })
    return () => { cancelled = true }
  }, [])

  const provider = draft.provider ?? DEFAULT_SENTINEL
  const modelId = draft.modelId ?? DEFAULT_SENTINEL
  const hasModel = provider !== DEFAULT_SENTINEL && modelId !== DEFAULT_SENTINEL
  const thinking = thinkingOf(draft.thinking)
  const model = hasModel
    ? models.find((item) => item.provider === provider && item.id === modelId) ?? null
    : null

  const save = async () => {
    if (!config) return
    const patch: Record<string, string | number | boolean | null> = {}
    for (const key of REVIEW_FIELDS) {
      const value = draft[key] ?? DEFAULT_SENTINEL
      const initial = config[key] === undefined ? DEFAULT_SENTINEL : String(config[key])
      if (value === initial) continue
      patch[key] = value === DEFAULT_SENTINEL ? null : value
    }
    setSaving(true)
    setError(null)
    try {
      const saved = await api.setPluginSettings('pig-review', patch)
      setConfig(saved)
      onClose()
    } catch (failure) {
      setError(failureMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className={cn('flex min-h-0 flex-col gap-3 overflow-y-auto', dialogScroll)}>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <SettingsCard>
          <SettingsRow title={t('plugins.reviewModel')} description={t('plugins.reviewModelHint')}>
            <ModelThinkingPicker
              model={model}
              models={models}
              disabled={saving || config === null}
              label={hasModel ? `${provider}/${modelId}` : undefined}
              thinking={hasModel ? thinking : null}
              defaultOption={{
                active: !hasModel,
                description: t('plugins.reviewDefault'),
                onSelect: () => setDraft({
                  provider: DEFAULT_SENTINEL,
                  modelId: DEFAULT_SENTINEL,
                  thinking: DEFAULT_SENTINEL
                })
              }}
              onModelChange={(selected) => setDraft((current) => ({
                ...current,
                provider: selected.provider,
                modelId: selected.id,
                thinking: supportedThinking(selected, thinking) ?? DEFAULT_SENTINEL
              }))}
              onThinkingChange={(level) => setDraft((current) => ({ ...current, thinking: level }))}
            />
          </SettingsRow>
        </SettingsCard>
      </div>
      <DialogFooter>
        <Button variant="ghost" disabled={saving} onClick={onClose}>{t('common.cancel')}</Button>
        <Button disabled={saving || config === null} onClick={() => void save()}>
          {saving ? t('plugins.working') : t('plugins.save')}
        </Button>
      </DialogFooter>
    </>
  )
}
