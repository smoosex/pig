/**
 * Composer microphone toggle and live voice status bar shared by BotComposer and Workspace Composer.
 * Uses semantic theme tokens only, GPU-only transforms for audio level & pause countdown bars,
 * and zero backdrop-filter or layout-property transitions.
 */
import { memo, useEffect } from 'react'
import { Download, Loader2, Mic, MicOff, RotateCcw, SendHorizontal, X } from 'lucide-react'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import {
  sameVoiceTarget,
  useVoiceStore,
  type VoiceCommitHandler,
  type VoiceTarget
} from '../../stores/voice'
import { Button } from '../ui/button'
import { InputGroupButton } from '../ui/input-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'

/** Center-weighted envelope so outer bars taper smoothly like a live voice recorder waveform. */
const WAVE_ENVELOPE = [
  0.42, 0.56, 0.72, 0.85, 0.94, 1.0, 0.96, 0.88,
  0.92, 1.0, 0.95, 0.86, 0.74, 0.62, 0.5, 0.38
] as const

/** Isolated 20fps waveform meter subscribing only to waveBars so text/buttons avoid frequent re-renders. */
const VoiceWaveform = memo(function VoiceWaveform({
  busy,
  paused,
  speaking,
  hasError,
  deviceName
}: {
  busy: boolean
  paused: boolean
  speaking: boolean
  hasError: boolean
  deviceName: string | null
}) {
  const waveBars = useVoiceStore((s) => s.waveBars)

  if (busy) {
    return (
      <div className="flex h-5 w-14 shrink-0 items-center justify-center" aria-hidden="true">
        <Loader2 className="size-3.5 animate-spin text-primary" />
      </div>
    )
  }

  return (
    <div
      title={deviceName ?? undefined}
      aria-hidden="true"
      className="flex h-5 w-14 shrink-0 items-center justify-center gap-0.5"
    >
      {WAVE_ENVELOPE.map((weight, idx) => {
        const raw = paused || hasError ? 0 : (waveBars[idx] ?? 0)
        // Combine live sample with a gentle floor so the waveform is always crisp and responsive.
        const active = raw > 0.05
        const scale = paused || hasError
          ? 0.14
          : Math.min(1, Math.max(0.14, 0.14 + raw * weight * 0.95))
        return (
          <span
            key={idx}
            className={cn(
              'h-4 w-0.5 origin-center rounded-full transition-transform duration-75 motion-reduce:transition-none',
              hasError
                ? 'bg-destructive/50'
                : paused
                  ? 'bg-muted-foreground/35'
                  : active || speaking
                    ? 'bg-primary'
                    : 'bg-primary/40'
            )}
            style={{ transform: `scaleY(${scale.toFixed(2)})` }}
          />
        )
      })}
    </div>
  )
})

export const VoiceToggleButton = memo(function VoiceToggleButton({
  target,
  disabled = false,
  onCommit
}: {
  target: VoiceTarget
  disabled?: boolean
  onCommit: VoiceCommitHandler
}) {
  const t = useT()
  const init = useVoiceStore((s) => s.init)
  const supported = useVoiceStore((s) => s.status?.supported ?? false)
  const activeTarget = useVoiceStore((s) => s.target)
  const phase = useVoiceStore((s) => s.phase)
  const paused = useVoiceStore((s) => s.paused)
  const toggleForTarget = useVoiceStore((s) => s.toggleForTarget)

  useEffect(() => {
    void init()
  }, [init])

  if (!supported) return null

  const isHere = sameVoiceTarget(activeTarget, target) && phase !== 'idle'
  const label = isHere ? t('voice.stopTooltip') : t('voice.startTooltip')

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <InputGroupButton
          type="button"
          size="icon-xs"
          variant={isHere ? 'secondary' : 'ghost'}
          disabled={disabled}
          aria-label={label}
          aria-pressed={isHere}
          data-voice-toggle
          onClick={() => void toggleForTarget(target, onCommit)}
          className={cn(
            'relative rounded-full',
            isHere && !paused && 'text-primary',
            isHere && paused && 'text-muted-foreground'
          )}
        >
          {isHere && paused ? <MicOff className="size-3.5" /> : <Mic className="size-3.5" />}
          {isHere && !paused ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0.5 right-0.5 size-1.5 rounded-full bg-destructive"
            />
          ) : null}
        </InputGroupButton>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
})

export const VoiceLiveBar = memo(function VoiceLiveBar({
  target,
  isStreaming,
  onCommit
}: {
  target: VoiceTarget
  isStreaming: boolean
  onCommit: VoiceCommitHandler
}) {
  const t = useT()
  const status = useVoiceStore((s) => s.status)
  const activeTarget = useVoiceStore((s) => s.target)
  const pendingSetupTarget = useVoiceStore((s) => s.pendingSetupTarget)
  const phase = useVoiceStore((s) => s.phase)
  const paused = useVoiceStore((s) => s.paused)
  const speaking = useVoiceStore((s) => s.speaking)
  const deviceName = useVoiceStore((s) => s.deviceName)
  const pauseProgress = useVoiceStore((s) => s.pauseProgress)
  const partialText = useVoiceStore((s) => s.partialText)
  const lastSentText = useVoiceStore((s) => s.lastSentText)
  const lastSentMode = useVoiceStore((s) => s.lastSentMode)
  const error = useVoiceStore((s) => s.error)
  const errorAction = useVoiceStore((s) => s.errorAction)
  const stop = useVoiceStore((s) => s.stop)
  const setPaused = useVoiceStore((s) => s.setPaused)
  const commitNow = useVoiceStore((s) => s.commitNow)
  const discardCurrent = useVoiceStore((s) => s.discardCurrent)
  const installQwen = useVoiceStore((s) => s.installQwen)
  const cancelInstallQwen = useVoiceStore((s) => s.cancelInstallQwen)
  const startForTarget = useVoiceStore((s) => s.startForTarget)
  const clearError = useVoiceStore((s) => s.clearError)

  const isHere = sameVoiceTarget(activeTarget, target) && phase !== 'idle'
  const showSetupOrError = sameVoiceTarget(pendingSetupTarget, target) && (Boolean(error) || Boolean(status?.qwen.installing))

  if (!isHere && !showSetupOrError) return null

  const engine = status?.settings.engine ?? 'qwen3-asr'
  const engineShort = engine === 'qwen3-asr' ? 'Qwen3' : 'Apple'
  const installing = Boolean(status?.qwen.installing)
  const canCommitOrDiscard = isHere && !paused && (Boolean(partialText.trim()) || speaking)

  const statusText = (() => {
    if (installing) {
      return status?.qwen.stage === 'model'
        ? t('voice.installStageModel')
        : status?.qwen.stage === 'packages'
          ? t('voice.installStagePackages')
          : t('voice.installStageVenv')
    }
    if (error && !isHere) return t('voice.stateError')
    if (phase === 'starting') return t('voice.stateStarting')
    if (phase === 'transcribing') return t('voice.stateTranscribing')
    if (paused) return t('voice.statePaused')
    if (isStreaming) return t('voice.stateSteerReady')
    return t('voice.stateListening')
  })()

  return (
    <div
      role="status"
      aria-live="polite"
      data-voice-live-bar
      className="relative mb-2 overflow-hidden rounded-xl border border-glass-card-border bg-glass-pane-background/85 px-3 py-2 text-xs shadow-glass-card solid:border-border solid:bg-card solid:shadow-xs"
    >
      <div className="flex items-center gap-2.5">
        {/* Live scrolling voice waveform / loading spinner */}
        <VoiceWaveform
          busy={phase === 'starting' || phase === 'transcribing' || installing}
          paused={paused}
          speaking={speaking}
          hasError={Boolean(error) && !isHere}
          deviceName={deviceName}
        />

        {/* Status badge + live transcript / feedback / setup guidance */}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className={cn(
              'shrink-0 font-medium',
              error ? 'text-destructive' : isStreaming && !paused && isHere ? 'text-primary' : 'text-foreground'
            )}
          >
            {statusText}
          </span>

          {installing ? (
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {status?.qwen.message ?? t('voice.downloadingHint')}
            </span>
          ) : error ? (
            <span className="min-w-0 flex-1 truncate text-destructive" title={error}>
              {error}
            </span>
          ) : partialText ? (
            <span className="min-w-0 flex-1 truncate text-foreground" title={partialText}>
              {partialText}
            </span>
          ) : lastSentText ? (
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {lastSentMode === 'steer'
                ? t('voice.sentSteerEcho', { text: lastSentText })
                : t('voice.sentEcho', { text: lastSentText })}
            </span>
          ) : (
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {paused ? t('voice.pausedHint') : t('voice.listeningHint')}
            </span>
          )}
        </div>

        {/* Quick actions */}
        <div className="flex shrink-0 items-center gap-1">
          {installing ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => void cancelInstallQwen()}
            >
              {t('common.cancel')}
            </Button>
          ) : null}

          {!installing && errorAction === 'install-qwen' ? (
            <Button
              type="button"
              size="xs"
              variant="default"
              onClick={() => void installQwen()}
              className="gap-1"
            >
              <Download className="size-3" />
              {t('voice.downloadQwen')}
            </Button>
          ) : null}

          {!installing && (errorAction === 'install-qwen' || errorAction === 'switch-apple') && status?.apple.available ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void startForTarget(target, onCommit, 'apple-native')}
            >
              {t('voice.useAppleNow')}
            </Button>
          ) : null}

          {isHere ? (
            <>
              <button
                type="button"
                title={t('voice.switchEngineHint')}
                onClick={() => {
                  const nextEngine = engine === 'qwen3-asr' ? 'apple-native' : 'qwen3-asr'
                  void startForTarget(target, onCommit, nextEngine)
                }}
                className="rounded-md bg-accent/70 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                {engineShort}
              </button>

              {canCommitOrDiscard ? (
                <>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={t('voice.sendNow')}
                        onClick={commitNow}
                        className="rounded-md p-1 text-primary transition-colors hover:bg-accent"
                      >
                        <SendHorizontal className="size-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top">{t('voice.sendNow')}</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={t('voice.discardPhrase')}
                        onClick={discardCurrent}
                        className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        <RotateCcw className="size-3.5" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top">{t('voice.discardPhrase')}</TooltipContent>
                  </Tooltip>
                </>
              ) : null}

              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={paused ? t('voice.resume') : t('voice.pause')}
                    onClick={() => setPaused(!paused)}
                    className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    {paused ? <Mic className="size-3.5" /> : <MicOff className="size-3.5" />}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">{paused ? t('voice.resume') : t('voice.pause')}</TooltipContent>
              </Tooltip>
            </>
          ) : null}

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t('voice.stopTooltip')}
                onClick={() => {
                  if (isHere) void stop()
                  else clearError()
                }}
                className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">{t('voice.stopTooltip')}</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* Silence countdown progress line (GPU scaleX only, zero layout reflow) */}
      {isHere && pauseProgress > 0.02 ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-0 bottom-0 left-0 h-0.5 origin-left bg-primary"
          style={{ transform: `scaleX(${Math.min(1, Math.max(0, pauseProgress)).toFixed(3)})` }}
        />
      ) : null}
    </div>
  )
})
