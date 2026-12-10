/**
 * Lightweight shared UI/motion primitives and mood presets used by both the onboarding
 * wizard chunk and the Settings Persona & Memory guide dialog, without coupling their bundles.
 */
import type { ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { MessageKey } from '../../../../shared/i18n'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { glassProgressTrack } from './glass-surfaces'

export interface MoodPreset {
  id: 'upbeat' | 'calm' | 'tired'
  labelKey: MessageKey
  triggerKey: MessageKey
  replyKey: MessageKey
  shortReplyKey: MessageKey
  pleasantness: number
  activation: number
  energy: number
}

export const MOOD_PRESETS: readonly MoodPreset[] = [
  { id: 'upbeat', labelKey: 'onboarding.moodPresetUpbeat', triggerKey: 'onboarding.moodTriggerUpbeat', replyKey: 'onboarding.moodReplyUpbeat', shortReplyKey: 'onboarding.moodReplyUpbeatShort', pleasantness: 0.72, activation: 0.76, energy: 0.9 },
  { id: 'calm', labelKey: 'onboarding.moodPresetCalm', triggerKey: 'onboarding.moodTriggerCalm', replyKey: 'onboarding.moodReplyCalm', shortReplyKey: 'onboarding.moodReplyCalmShort', pleasantness: 0.15, activation: 0.35, energy: 0.75 },
  { id: 'tired', labelKey: 'onboarding.moodPresetTired', triggerKey: 'onboarding.moodTriggerTired', replyKey: 'onboarding.moodReplyTired', shortReplyKey: 'onboarding.moodReplyTiredShort', pleasantness: -0.42, activation: 0.22, energy: 0.28 }
]

export function FadeSwap({
  motionKey,
  className,
  duration = 0.16,
  enterY = 4,
  exitY = -4,
  children
}: {
  motionKey: string | number
  className?: string
  duration?: number
  enterY?: number
  exitY?: number
  children: ReactNode
}) {
  const reduced = useReducedMotion()
  return (
    <AnimatePresence mode="wait">
      {children != null ? (
        <motion.div
          key={motionKey}
          initial={reduced ? false : { opacity: 0, y: enterY }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduced ? undefined : { opacity: 0, y: exitY }}
          transition={{ duration, ease: 'easeOut' }}
          className={className}
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

export function MoodMeters({ preset, showValues = false, className }: { preset: MoodPreset; showValues?: boolean; className?: string }) {
  const t = useT()
  const reduced = useReducedMotion()
  const meters = [
    { label: t('persona.pleasantness'), value: preset.pleasantness.toFixed(2), pct: Math.round(((preset.pleasantness + 1) / 2) * 100) },
    { label: t('persona.activation'), value: preset.activation.toFixed(2), pct: Math.round(preset.activation * 100) },
    { label: t('persona.energy'), value: preset.energy.toFixed(2), pct: Math.round(preset.energy * 100) }
  ]
  return (
    <div className={cn('grid grid-cols-3', showValues ? 'gap-3' : 'gap-2', className)}>
      {meters.map((meter) => (
        <div key={meter.label} className="space-y-1">
          {showValues ? (
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-muted-foreground">{meter.label}</span>
              <span className="font-mono text-foreground tabular-nums">{meter.value}</span>
            </div>
          ) : (
            <div className="text-[10px] text-muted-foreground">{meter.label}</div>
          )}
          <div className={cn('h-1.5', glassProgressTrack)}>
            <motion.div
              className="h-full rounded-full bg-primary"
              animate={{ width: `${meter.pct}%` }}
              transition={reduced ? { duration: 0 } : { duration: 0.28, ease: 'easeOut' }}
            />
          </div>
        </div>
      ))}
    </div>
  )
}

export function StepHeader({ title, subtitle, trailing }: { title: string; subtitle: string; trailing?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-semibold tracking-tight text-foreground">{title}</h2>
        {trailing}
      </div>
      <p className="text-sm text-muted-foreground">{subtitle}</p>
    </div>
  )
}
