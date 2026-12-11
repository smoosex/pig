/**
 * Pure projection from Pig's 3-axis persona mood into `bot-avatars` visuals and natural shift kinds.
 * Keeps `BotOrbButton` and `BotPage` avatars unified without allocating unstable pose references.
 */
import type { BotAvatarFace, BotAvatarState } from 'bot-avatars'
import type { PersonaMoodValues } from '../../../shared/persona'
import type { MessageKey } from '../../../shared/i18n'

export type MoodShiftKind = 'bright' | 'lively' | 'calm' | 'subdued' | 'tired' | 'shifted'
export type MoodAuraTone = 'warm' | 'lively' | 'calm' | 'subdued' | 'tired' | 'neutral'

export interface MoodAvatarPose {
  readonly yaw?: number
  readonly pitch?: number
  readonly roll?: number
}

export interface MoodAvatarVisual {
  state: BotAvatarState
  face: BotAvatarFace
  brightness: number
  saturation: number
  speed: number
  restPose: MoodAvatarPose
  tone: MoodAuraTone
}

// Stable frozen pose objects keep memoized `BotAvatar` canvases from repainting on unrelated renders.
const POSE_NEUTRAL: MoodAvatarPose = Object.freeze({})
const POSE_BRIGHT: MoodAvatarPose = Object.freeze({ pitch: 0.12, roll: 0.08 })
const POSE_SUBDUED: MoodAvatarPose = Object.freeze({ pitch: -0.18, roll: -0.07 })
const POSE_TIRED: MoodAvatarPose = Object.freeze({ pitch: -0.14 })

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))
const round2 = (value: number): number => Math.round(value * 100) / 100

/** Classifies a mood delta into a human-meaningful shift kind for avatar reaction and fallback whispers. */
export function classifyMoodShift(before: PersonaMoodValues, after: PersonaMoodValues): MoodShiftKind {
  const dp = after.pleasantness - before.pleasantness
  const da = after.activation - before.activation
  if (dp >= 0.08) return 'bright'
  if (dp <= -0.08) return 'subdued'
  if (da >= 0.08) return 'lively'
  if (da <= -0.08) return 'calm'
  if (after.energy < 0.25 && before.energy >= 0.25) return 'tired'
  return 'shifted'
}

export function moodWhisperFallbackKey(kind: MoodShiftKind): MessageKey {
  return `persona.moodWhisper.${kind}`
}

/**
 * Maps current mood coordinates and optional transient reaction into `BotAvatar` props.
 * Active Bot work (`working: true`) always takes precedence over sleepy/idle mood states.
 */
export function moodToAvatarVisual(
  mood: PersonaMoodValues,
  options?: { working?: boolean; reaction?: MoodShiftKind | null }
): MoodAvatarVisual {
  const { pleasantness: p, activation: a, energy: e } = mood
  const working = Boolean(options?.working)
  const reaction = options?.reaction ?? null

  const state: BotAvatarState = working
    ? 'working'
    : reaction === 'bright' || reaction === 'lively'
      ? 'working'
      : e < 0.25
        ? 'sleeping'
        : 'default'

  const face: BotAvatarFace =
    p >= 0.35 || p <= -0.25 || reaction !== null ? 'mouth' : 'eyes'

  // Baseline pleasantness is 0.15, energy 0.8; keep neutral close to stock brightness (1.0) and saturation (1.45).
  const brightness = round2(clamp(0.99 + (p - 0.15) * 0.14 + (e - 0.7) * 0.08, 0.82, 1.14))
  const saturation = round2(clamp(1.45 + (p - 0.15) * 0.45 + (a - 0.35) * 0.2, 0.82, 1.9))
  const speed = round2(clamp(0.75 + a * 0.55 - (e < 0.3 ? 0.15 : 0), 0.6, 1.4))

  const restPose =
    e < 0.25
      ? POSE_TIRED
      : p <= -0.25
        ? POSE_SUBDUED
        : p >= 0.45
          ? POSE_BRIGHT
          : POSE_NEUTRAL

  const tone: MoodAuraTone =
    reaction === 'bright'
      ? 'warm'
      : reaction === 'lively'
        ? 'lively'
        : reaction === 'subdued'
          ? 'subdued'
          : reaction === 'tired'
            ? 'tired'
            : reaction === 'calm'
              ? 'calm'
              : e < 0.25
                ? 'tired'
                : p <= -0.25
                  ? 'subdued'
                  : p >= 0.45
                    ? 'warm'
                    : a >= 0.72
                      ? 'lively'
                      : 'neutral'

  return { state, face, brightness, saturation, speed, restPose, tone }
}
