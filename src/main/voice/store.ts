/**
 * Atomic, fail-fast persistence for Pig voice settings under `$PIG_DIR/voice/settings.json`.
 * Malformed JSON throws rather than silently overwriting user preferences with defaults.
 */
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  VOICE_DEFAULT_PAUSE_MS,
  clampVoicePauseMs,
  isVoiceEngineId,
  isVoiceLanguage,
  type VoiceSettings,
  type VoiceSettingsPatch
} from '../../shared/voice'
import { writeFileAtomic } from '../atomic-write'
import { pigDir } from '../pig-dir'

interface StoredVoiceSettings {
  version: 1
  engine: VoiceSettings['engine']
  language: VoiceSettings['language']
  pauseMs: number
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  engine: 'qwen3-asr',
  language: 'zh',
  pauseMs: VOICE_DEFAULT_PAUSE_MS
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === code
}

function validateStoredSettings(raw: unknown): VoiceSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid voice settings: expected object')
  }
  const r = raw as Record<string, unknown>
  if (
    r.version !== 1 ||
    !isVoiceEngineId(r.engine) ||
    !isVoiceLanguage(r.language) ||
    typeof r.pauseMs !== 'number' ||
    !Number.isFinite(r.pauseMs)
  ) {
    throw new Error('Invalid voice settings schema')
  }
  return {
    engine: r.engine,
    language: r.language,
    pauseMs: clampVoicePauseMs(r.pauseMs)
  }
}

export class VoiceStore {
  private readonly dir: string
  private readonly filePath: string
  private queue: Promise<unknown> = Promise.resolve()

  constructor(baseDir?: string) {
    this.dir = baseDir ?? join(pigDir(), 'voice')
    this.filePath = join(this.dir, 'settings.json')
  }

  get baseDir(): string {
    return this.dir
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn)
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }

  async read(): Promise<VoiceSettings> {
    try {
      const text = await readFile(this.filePath, 'utf8')
      return validateStoredSettings(JSON.parse(text))
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return { ...DEFAULT_VOICE_SETTINGS }
      throw error
    }
  }

  async update(patch: VoiceSettingsPatch): Promise<VoiceSettings> {
    return this.enqueue(async () => {
      const current = await this.read()
      const next: VoiceSettings = {
        engine: patch.engine ?? current.engine,
        language: patch.language ?? current.language,
        pauseMs: patch.pauseMs !== undefined ? clampVoicePauseMs(patch.pauseMs) : current.pauseMs
      }
      const stored: StoredVoiceSettings = { version: 1, ...next }
      await mkdir(this.dir, { recursive: true, mode: 0o700 })
      await writeFileAtomic(this.filePath, `${JSON.stringify(stored, null, 2)}\n`)
      return next
    })
  }
}
