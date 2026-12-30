/**
 * Serializable voice-input contracts shared across main, preload, and renderer.
 * Supports two Pig-managed local macOS ASR backends:
 * - `qwen3-asr`: Qwen3-ASR 0.6B (MLX, Apple Silicon) in `$PIG_DIR/voice/`
 * - `apple-native`: On-device macOS Speech framework (`SFSpeechRecognizer`)
 */

export type VoiceEngineId = 'qwen3-asr' | 'apple-native'
export type VoiceLanguage = 'zh' | 'auto' | 'en'
export type VoiceMicPermission = 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown'
export type VoiceInstallStage = 'venv' | 'packages' | 'model'

export const VOICE_DEFAULT_PAUSE_MS = 1300
export const VOICE_MIN_PAUSE_MS = 800
export const VOICE_MAX_PAUSE_MS = 2500
export const VOICE_QWEN_MODEL_REPO = 'mlx-community/Qwen3-ASR-0.6B-bf16'
export const VOICE_QWEN_MODEL_DIR_NAME = 'qwen3-asr-0.6b-bf16'

export interface VoiceSettings {
  engine: VoiceEngineId
  language: VoiceLanguage
  pauseMs: number
}

export interface VoiceSettingsPatch {
  engine?: VoiceEngineId
  language?: VoiceLanguage
  pauseMs?: number
}

export interface VoiceQwenStatus {
  /** Model weights and Python MLX environment are installed under `$PIG_DIR/voice/`. */
  installed: boolean
  uvFound: boolean
  installing: boolean
  stage: VoiceInstallStage | null
  message: string | null
  error: string | null
  workerReady: boolean
  workerStarting: boolean
  diskBytes: number | null
}

export interface VoiceAppleStatus {
  available: boolean
  swiftcFound: boolean
  helperCompiled: boolean
  compiling: boolean
  error: string | null
}

export interface VoiceStatus {
  supported: boolean
  appleSilicon: boolean
  settings: VoiceSettings
  micPermission: VoiceMicPermission
  qwen: VoiceQwenStatus
  apple: VoiceAppleStatus
  activeEngine: VoiceEngineId | null
  appleListening: boolean
}

export interface VoiceTranscribeRequest {
  /** Base64-encoded 16kHz mono signed 16-bit little-endian PCM samples. */
  pcm16Base64: string
  language: VoiceLanguage
  preview?: boolean
}

export interface VoiceTranscribeResult {
  text: string
  language?: string
  durationMs: number
}

export interface VoiceAppleStartRequest {
  sessionToken: string
  language: VoiceLanguage
  pauseMs: number
}

export type VoiceAppleErrorCode =
  | 'mic-denied'
  | 'speech-denied'
  | 'on-device-unavailable'
  | 'helper-error'

export type VoiceEvent =
  | { kind: 'status'; status: VoiceStatus }
  | { kind: 'apple-ready'; sessionToken: string; deviceName?: string }
  | { kind: 'apple-partial'; sessionToken: string; text: string }
  | {
      kind: 'apple-level'
      sessionToken: string
      level: number
      speaking: boolean
      pauseProgress: number
    }
  | { kind: 'apple-commit'; sessionToken: string; text: string }
  | { kind: 'apple-error'; sessionToken: string; code: VoiceAppleErrorCode; message: string }
  | { kind: 'apple-stopped'; sessionToken: string }

export type VoicePrivacyPane = 'microphone' | 'speech'

export interface VoiceApi {
  getStatus: () => Promise<VoiceStatus>
  updateSettings: (patch: VoiceSettingsPatch) => Promise<VoiceStatus>
  requestMicPermission: () => Promise<{ granted: boolean; status: VoiceMicPermission }>
  openPrivacySettings: (pane?: VoicePrivacyPane) => Promise<void>
  installQwen: () => Promise<VoiceStatus>
  cancelInstallQwen: () => Promise<VoiceStatus>
  removeQwen: () => Promise<VoiceStatus>
  warmQwen: () => Promise<void>
  transcribeQwen: (input: VoiceTranscribeRequest) => Promise<VoiceTranscribeResult>
  startApple: (input: VoiceAppleStartRequest) => Promise<void>
  stopApple: (sessionToken?: string) => Promise<void>
  commitAppleNow: (sessionToken: string) => Promise<void>
  discardApple: (sessionToken: string) => Promise<void>
  setApplePaused: (sessionToken: string, paused: boolean) => Promise<void>
  onEvent: (listener: (event: VoiceEvent) => void) => () => void
}

export function clampVoicePauseMs(value: number): number {
  if (!Number.isFinite(value)) return VOICE_DEFAULT_PAUSE_MS
  return Math.min(VOICE_MAX_PAUSE_MS, Math.max(VOICE_MIN_PAUSE_MS, Math.round(value)))
}

export function isVoiceEngineId(value: unknown): value is VoiceEngineId {
  return value === 'qwen3-asr' || value === 'apple-native'
}

export function isVoiceLanguage(value: unknown): value is VoiceLanguage {
  return value === 'zh' || value === 'auto' || value === 'en'
}

const PURE_PUNCTUATION_OR_SPACE = /^[\s\p{P}\p{S}]+$/u
const NOISE_ONLY_PHRASES = new Set([
  '嗯',
  '啊',
  '呃',
  '额',
  '哦',
  '噢',
  'uh',
  'um',
  'hmm',
  'mm',
  'thank you for watching',
  'thanks for watching',
  '字幕由',
  '请不吝点赞',
  '感谢观看'
])

/** Normalizes an ASR transcript and returns `''` for silence artifacts or punctuation-only output. */
export function cleanVoiceTranscript(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  if (!collapsed) return ''
  if (PURE_PUNCTUATION_OR_SPACE.test(collapsed)) return ''
  const stripped = collapsed.replace(/[\s\p{P}\p{S}]+$/gu, '').replace(/^[\s\p{P}\p{S}]+/gu, '').toLowerCase()
  if (!stripped || NOISE_ONLY_PHRASES.has(stripped)) return ''
  return collapsed
}
