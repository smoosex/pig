/**
 * Minimal voice-input configuration card under Settings -> General (macOS only).
 * Keeps setup low-friction: choose Qwen3-ASR (local MLX) or Apple Native, language, and pause delay.
 */
import { useEffect, useState } from 'react'
import { Download, Loader2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { VoiceEngineId, VoiceLanguage } from '../../../../shared/voice'
import { useT } from '../../hooks/useT'
import { failureMessage } from '../../lib/ipc-error'
import { useVoiceStore } from '../../stores/voice'
import { Button } from '../ui/button'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../ui/select'
import { SettingsCard, SettingsRow } from './SettingsFields'

const PAUSE_PRESETS = [900, 1300, 2000] as const

function formatSize(bytes: number | null): string {
  if (!bytes || bytes <= 0) return ''
  const gb = bytes / (1024 * 1024 * 1024)
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${Math.round(bytes / (1024 * 1024))} MB`
}

function closestPausePreset(pauseMs: number): string {
  let best: number = PAUSE_PRESETS[1]
  let bestDiff = Math.abs(pauseMs - best)
  for (const preset of PAUSE_PRESETS) {
    const diff = Math.abs(pauseMs - preset)
    if (diff < bestDiff) {
      best = preset
      bestDiff = diff
    }
  }
  return String(best)
}

export function VoiceSettingsCard() {
  const t = useT()
  const status = useVoiceStore((s) => s.status)
  const refreshStatus = useVoiceStore((s) => s.refreshStatus)
  const updateSettings = useVoiceStore((s) => s.updateSettings)
  const installQwen = useVoiceStore((s) => s.installQwen)
  const cancelInstallQwen = useVoiceStore((s) => s.cancelInstallQwen)
  const removeQwen = useVoiceStore((s) => s.removeQwen)
  const [removing, setRemoving] = useState(false)

  useEffect(() => {
    void refreshStatus().catch(() => {})
  }, [refreshStatus])

  if (!status?.supported) return null

  const { settings, qwen, apple, appleSilicon } = status
  const selectedEngine = settings.engine

  const qwenStatusText = (() => {
    if (!appleSilicon) return t('voice.qwenAppleSiliconOnly')
    if (qwen.installing) {
      const stage =
        qwen.stage === 'model'
          ? t('voice.installStageModel')
          : qwen.stage === 'packages'
            ? t('voice.installStagePackages')
            : t('voice.installStageVenv')
      return qwen.message ? `${stage} · ${qwen.message}` : stage
    }
    if (qwen.installed) {
      const size = formatSize(qwen.diskBytes)
      return size
        ? t('voice.qwenInstalledWithSize', { size })
        : t('voice.qwenInstalled')
    }
    if (!qwen.uvFound) return t('voice.qwenNeedsUv')
    return t('voice.qwenNotInstalledDesc')
  })()

  const handleEngineChange = async (value: string) => {
    try {
      await updateSettings({ engine: value as VoiceEngineId })
    } catch (error) {
      toast.error(failureMessage(error))
    }
  }

  const handleLanguageChange = async (value: string) => {
    try {
      await updateSettings({ language: value as VoiceLanguage })
    } catch (error) {
      toast.error(failureMessage(error))
    }
  }

  const handlePauseChange = async (value: string) => {
    const parsed = Number(value)
    if (!Number.isFinite(parsed)) return
    try {
      await updateSettings({ pauseMs: parsed })
    } catch (error) {
      toast.error(failureMessage(error))
    }
  }

  const handleRemoveQwen = async () => {
    setRemoving(true)
    try {
      await removeQwen()
      toast.success(t('voice.qwenRemoved'))
    } catch (error) {
      toast.error(failureMessage(error))
    } finally {
      setRemoving(false)
    }
  }

  return (
    <div>
      <p className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t('voice.settingsSection')}
      </p>
      <SettingsCard>
        <SettingsRow
          title={t('voice.engineTitle')}
          description={t('voice.engineDescription')}
        >
          <Select value={selectedEngine} onValueChange={(v) => void handleEngineChange(v)}>
            <SelectTrigger size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              <SelectGroup>
                <SelectItem value="qwen3-asr" disabled={!appleSilicon}>
                  {t('voice.engineQwen')}
                </SelectItem>
                <SelectItem value="apple-native" disabled={!apple.available}>
                  {t('voice.engineApple')}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingsRow>

        {selectedEngine === 'qwen3-asr' ? (
          <SettingsRow
            title={t('voice.qwenModelTitle')}
            description={qwen.error ? `${qwenStatusText} · ${qwen.error}` : qwenStatusText}
          >
            <div className="flex items-center gap-2">
              {qwen.installing ? (
                <>
                  <Loader2 className="size-3.5 animate-spin text-primary" />
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => void cancelInstallQwen()}
                  >
                    {t('common.cancel')}
                  </Button>
                </>
              ) : qwen.installed ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={removing}
                  onClick={() => void handleRemoveQwen()}
                  className="gap-1 text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="size-3" />
                  {t('voice.removeQwen')}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  disabled={!appleSilicon || !qwen.uvFound}
                  onClick={() => void installQwen()}
                  className="gap-1"
                >
                  <Download className="size-3" />
                  {t('voice.downloadQwen')}
                </Button>
              )}
            </div>
          </SettingsRow>
        ) : null}

        <SettingsRow
          title={t('voice.languageTitle')}
          description={t('voice.languageDescription')}
        >
          <Select value={settings.language} onValueChange={(v) => void handleLanguageChange(v)}>
            <SelectTrigger size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              <SelectGroup>
                <SelectItem value="zh">{t('voice.langZh')}</SelectItem>
                <SelectItem value="auto">{t('voice.langAuto')}</SelectItem>
                <SelectItem value="en">{t('voice.langEn')}</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingsRow>

        <SettingsRow
          title={t('voice.pauseTitle')}
          description={t('voice.pauseDescription')}
        >
          <Select
            value={closestPausePreset(settings.pauseMs)}
            onValueChange={(v) => void handlePauseChange(v)}
          >
            <SelectTrigger size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              <SelectGroup>
                <SelectItem value="900">{t('voice.pauseFast')}</SelectItem>
                <SelectItem value="1300">{t('voice.pauseStandard')}</SelectItem>
                <SelectItem value="2000">{t('voice.pauseRelaxed')}</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsCard>
    </div>
  )
}
