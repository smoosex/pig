/**
 * First-run onboarding and progressive checklist state stored under `onboarding` in `$PIG_DIR/settings.json`.
 * Shares the atomic serialized queue in `settings/json-file.ts` and stays outside the Agent allowlist.
 */
import type { OnboardingPatch, OnboardingState } from '../shared/api'
import { readPigSettingsObject, updatePigSettingsObject } from './settings/json-file'

const OPTIONAL_KEYS = ['triedBot', 'triedStarterPrompt', 'exploredExtras'] as const
const ALLOWED_KEYS = new Set<keyof OnboardingState>(['completed', 'checklistDismissed', ...OPTIONAL_KEYS])

export const DEFAULT_ONBOARDING: OnboardingState = {
  completed: false,
  checklistDismissed: false
}

function normalize(value: unknown, strict: boolean): OnboardingState {
  if (value === undefined) return { ...DEFAULT_ONBOARDING }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    if (strict) throw new Error('Invalid onboarding settings')
    return { ...DEFAULT_ONBOARDING }
  }
  const raw = value as Record<string, unknown>
  const state: OnboardingState = {
    completed: raw.completed === true,
    checklistDismissed: raw.checklistDismissed === true
  }
  for (const key of OPTIONAL_KEYS) {
    if (raw[key] === true) state[key] = true
  }
  return state
}

export async function loadOnboardingState(strict = false): Promise<OnboardingState> {
  try {
    return normalize((await readPigSettingsObject()).onboarding, strict)
  } catch (error) {
    if (strict) throw error
    return { ...DEFAULT_ONBOARDING }
  }
}

export function updateOnboardingState(patch: OnboardingPatch): Promise<OnboardingState> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return Promise.reject(new Error('Invalid onboarding patch'))
  }
  const entries = Object.entries(patch)
  if (!entries.length) {
    return Promise.reject(new Error('Onboarding patch cannot be empty'))
  }
  for (const [key, value] of entries) {
    if (!ALLOWED_KEYS.has(key as keyof OnboardingState)) {
      return Promise.reject(new Error(`Unknown onboarding setting: ${key}`))
    }
    if (typeof value !== 'boolean') {
      return Promise.reject(new Error(`Expected boolean for onboarding.${key}`))
    }
  }
  return updatePigSettingsObject((raw) => {
    const next = normalize({ ...normalize(raw.onboarding, true), ...patch }, true)
    raw.onboarding = next
    return next
  })
}
