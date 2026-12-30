/**
 * Coordinates Pig's local voice settings, macOS microphone permission checks,
 * Qwen3-ASR (MLX) lifecycle, and Apple Native on-device speech recognition.
 */
import type {
  VoiceAppleStartRequest,
  VoiceEvent,
  VoiceMicPermission,
  VoicePrivacyPane,
  VoiceSettingsPatch,
  VoiceStatus,
  VoiceTranscribeRequest,
  VoiceTranscribeResult
} from '../../shared/voice'
import { AppleVoiceEngine } from './apple-engine'
import { QwenVoiceEngine } from './qwen-engine'
import { VoiceStore } from './store'

type ElectronSystemPreferences = {
  getMediaAccessStatus: (mediaType: 'microphone') => string
  askForMediaAccess: (mediaType: 'microphone') => Promise<boolean>
}

async function getSystemPreferences(): Promise<ElectronSystemPreferences | null> {
  if (process.platform !== 'darwin') return null
  try {
    const mod = await import('electron')
    return (mod.systemPreferences as unknown as ElectronSystemPreferences | undefined) ?? null
  } catch {
    return null
  }
}

function normalizeMicPermission(raw: string | null | undefined): VoiceMicPermission {
  if (raw === 'granted' || raw === 'denied' || raw === 'restricted' || raw === 'not-determined') {
    return raw
  }
  return 'unknown'
}

export class VoiceService {
  private readonly store: VoiceStore
  private readonly qwen: QwenVoiceEngine
  private readonly apple: AppleVoiceEngine
  private readonly listeners = new Set<(event: VoiceEvent) => void>()
  private statusBroadcastQueued = false

  constructor(baseDir?: string) {
    this.store = new VoiceStore(baseDir)
    const notifyStatus = () => this.scheduleStatusBroadcast()
    this.qwen = new QwenVoiceEngine(this.store.baseDir, notifyStatus)
    this.apple = new AppleVoiceEngine(
      this.store.baseDir,
      (event) => this.emit(event),
      notifyStatus
    )
  }

  subscribe(listener: (event: VoiceEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(event: VoiceEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // Ignore subscriber errors.
      }
    }
  }

  private scheduleStatusBroadcast(): void {
    if (this.statusBroadcastQueued || this.listeners.size === 0) return
    this.statusBroadcastQueued = true
    queueMicrotask(() => {
      this.statusBroadcastQueued = false
      void this.getStatus()
        .then((status) => this.emit({ kind: 'status', status }))
        .catch(() => {})
    })
  }

  async getMicPermission(): Promise<VoiceMicPermission> {
    const prefs = await getSystemPreferences()
    if (!prefs) return 'unknown'
    try {
      return normalizeMicPermission(prefs.getMediaAccessStatus('microphone'))
    } catch {
      return 'unknown'
    }
  }

  async requestMicPermission(): Promise<{ granted: boolean; status: VoiceMicPermission }> {
    const prefs = await getSystemPreferences()
    if (!prefs) return { granted: true, status: 'unknown' }
    const current = await this.getMicPermission()
    if (current === 'granted') return { granted: true, status: 'granted' }
    if (current === 'denied' || current === 'restricted') {
      return { granted: false, status: current }
    }
    const granted = await prefs.askForMediaAccess('microphone')
    const status = await this.getMicPermission()
    this.scheduleStatusBroadcast()
    return { granted, status }
  }

  async openPrivacySettings(pane: VoicePrivacyPane = 'microphone'): Promise<void> {
    if (process.platform !== 'darwin') return
    const target =
      pane === 'speech'
        ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition'
        : 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
    try {
      const mod = await import('electron')
      await mod.shell.openExternal(target)
    } catch {
      // Ignore in non-Electron environments.
    }
  }

  async getStatus(): Promise<VoiceStatus> {
    const [settings, qwen, apple, micPermission] = await Promise.all([
      this.store.read(),
      this.qwen.getStatus(),
      this.apple.getStatus(),
      this.getMicPermission()
    ])
    const activeEngine = this.apple.isListening
      ? 'apple-native'
      : qwen.workerReady
        ? 'qwen3-asr'
        : null
    return {
      supported: process.platform === 'darwin',
      appleSilicon: process.platform === 'darwin' && process.arch === 'arm64',
      settings,
      micPermission,
      qwen,
      apple,
      activeEngine,
      appleListening: this.apple.isListening
    }
  }

  async updateSettings(patch: VoiceSettingsPatch): Promise<VoiceStatus> {
    await this.store.update(patch)
    const status = await this.getStatus()
    this.emit({ kind: 'status', status })
    return status
  }

  async installQwen(): Promise<VoiceStatus> {
    await this.qwen.install()
    const status = await this.getStatus()
    this.emit({ kind: 'status', status })
    return status
  }

  async cancelInstallQwen(): Promise<VoiceStatus> {
    await this.qwen.cancelInstall()
    const status = await this.getStatus()
    this.emit({ kind: 'status', status })
    return status
  }

  async removeQwen(): Promise<VoiceStatus> {
    await this.qwen.remove()
    const status = await this.getStatus()
    this.emit({ kind: 'status', status })
    return status
  }

  async warmQwen(): Promise<void> {
    await this.qwen.warm()
  }

  async transcribeQwen(input: VoiceTranscribeRequest): Promise<VoiceTranscribeResult> {
    return this.qwen.transcribe(input)
  }

  async startApple(input: VoiceAppleStartRequest): Promise<void> {
    await this.apple.start(input)
  }

  async stopApple(sessionToken?: string): Promise<void> {
    await this.apple.stop(sessionToken)
  }

  commitAppleNow(sessionToken: string): void {
    this.apple.commitNow(sessionToken)
  }

  discardApple(sessionToken: string): void {
    this.apple.discard(sessionToken)
  }

  setApplePaused(sessionToken: string, paused: boolean): void {
    this.apple.setPaused(sessionToken, paused)
  }

  async shutdown(): Promise<void> {
    await Promise.allSettled([
      this.apple.stop(),
      this.qwen.cancelInstall(),
      this.qwen.stopWorker()
    ])
  }
}

let singleton: VoiceService | null = null

export function voiceService(): VoiceService {
  singleton ??= new VoiceService()
  return singleton
}

export async function shutdownVoiceService(): Promise<void> {
  if (!singleton) return
  await singleton.shutdown()
}
