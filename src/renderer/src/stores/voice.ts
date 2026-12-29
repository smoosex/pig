/**
 * Global coordinator store for Pig's continuous local voice input.
 *
 * Guarantees:
 * - At most one active listening target globally (Bot or one workspace session).
 * - Full-duplex pipeline: utterances are transcribed and dispatched asynchronously while
 *   listening continues uninterrupted; commits arriving during streaming automatically steer.
 * - Stale interim previews or late transcription results from a stopped/switched session
 *   are discarded via monotonic `sessionToken` and `utteranceSeq` checks.
 */
import { create } from 'zustand'
import {
  cleanVoiceTranscript,
  type VoiceEngineId,
  type VoiceEvent,
  type VoiceLanguage,
  type VoiceSettingsPatch,
  type VoiceStatus
} from '../../../shared/voice'
import { api } from '../ipc/api'
import { failureMessage } from '../lib/ipc-error'
import { t } from '../lib/i18n'
import { AdaptiveVoiceVad, downsampleTo16kPcm16, pcm16ToBase64 } from '../lib/voice-audio'

export type VoiceTarget =
  | { kind: 'bot' }
  | { kind: 'session'; sessionId: string }

export type VoiceCommitOutcome = 'send' | 'steer' | 'ignored' | void
export type VoiceCommitHandler = (text: string) => Promise<VoiceCommitOutcome> | VoiceCommitOutcome

export type VoiceErrorAction = 'install-qwen' | 'switch-apple' | 'open-settings' | null

export const VOICE_WAVE_BAR_COUNT = 16
const EMPTY_WAVE_BARS: readonly number[] = Array.from({ length: VOICE_WAVE_BAR_COUNT }, () => 0)

function pushWaveBar(bars: readonly number[], level: number): readonly number[] {
  const clamped = Math.min(1, Math.max(0, level))
  const next = bars.slice(1)
  next.push(clamped)
  return next
}

export interface VoiceState {
  status: VoiceStatus | null
  statusLoaded: boolean
  target: VoiceTarget | null
  phase: 'idle' | 'starting' | 'listening' | 'transcribing'
  paused: boolean
  speaking: boolean
  level: number
  waveBars: readonly number[]
  deviceName: string | null
  pauseProgress: number
  partialText: string
  lastSentText: string | null
  lastSentMode: 'send' | 'steer' | null
  error: string | null
  errorAction: VoiceErrorAction
  pendingSetupTarget: VoiceTarget | null

  init: () => Promise<void>
  refreshStatus: () => Promise<VoiceStatus | null>
  updateSettings: (patch: VoiceSettingsPatch) => Promise<VoiceStatus | null>
  installQwen: () => Promise<void>
  cancelInstallQwen: () => Promise<void>
  removeQwen: () => Promise<void>
  toggleForTarget: (target: VoiceTarget, onCommit: VoiceCommitHandler) => Promise<void>
  startForTarget: (
    target: VoiceTarget,
    onCommit: VoiceCommitHandler,
    overrideEngine?: VoiceEngineId
  ) => Promise<void>
  stop: (reason?: string) => Promise<void>
  setPaused: (paused: boolean) => void
  commitNow: () => void
  discardCurrent: () => void
  clearError: () => void
}

export function sameVoiceTarget(a: VoiceTarget | null, b: VoiceTarget | null): boolean {
  if (!a || !b) return false
  if (a.kind !== b.kind) return false
  if (a.kind === 'bot') return true
  return a.sessionId === (b as { kind: 'session'; sessionId: string }).sessionId
}

const PREVIEW_INTERVAL_MS = 1100
const PREVIEW_MIN_GROWTH_SAMPLES = 6400

const WORKLET_CODE = `
class PigVoiceCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel && channel.length > 0) {
      this.port.postMessage(channel.slice());
    }
    return true;
  }
}
registerProcessor('pig-voice-capture', PigVoiceCaptureProcessor);
`

interface ActiveCapture {
  token: string
  engine: VoiceEngineId
  target: VoiceTarget
  onCommit: VoiceCommitHandler
  vad: AdaptiveVoiceVad | null
  utteranceSeq: number
  previewInFlight: boolean
  lastPreviewAt: number
  lastPreviewSamples: number
  inFlightCommits: number
  stream: MediaStream | null
  audioContext: AudioContext | null
  workletNode: AudioWorkletNode | null
  scriptNode: ScriptProcessorNode | null
  workletUrl: string | null
  lastUiFrameAt: number
}

let activeCapture: ActiveCapture | null = null
let ipcUnsubscribe: (() => void) | null = null
let initPromise: Promise<void> | null = null
let lastSentClearTimer: ReturnType<typeof setTimeout> | null = null
let pendingSetupCommit: { target: VoiceTarget; onCommit: VoiceCommitHandler } | null = null

interface ActiveSurfaceEntry {
  id: symbol
  target: VoiceTarget
  onCommit: VoiceCommitHandler
}

const activeSurfaces = new Map<symbol, ActiveSurfaceEntry>()
const surfaceReleaseTimers = new Map<string, ReturnType<typeof setTimeout>>()

function targetKey(target: VoiceTarget): string {
  return target.kind === 'bot' ? 'bot' : `session:${target.sessionId}`
}

/**
 * Tracks active composer surfaces so remounts with the same target (e.g. empty Bot -> timeline Bot,
 * or Home draft -> promoted workspace tab) hand off seamlessly without interrupting the microphone,
 * while tab switches, Settings overlays, or approval cards automatically stop listening.
 */
export function registerVoiceSurface(
  target: VoiceTarget,
  onCommit: VoiceCommitHandler
): () => void {
  const id = Symbol('voice-surface')
  const key = targetKey(target)
  const pendingTimer = surfaceReleaseTimers.get(key)
  if (pendingTimer) {
    clearTimeout(pendingTimer)
    surfaceReleaseTimers.delete(key)
  }
  activeSurfaces.set(id, { id, target, onCommit })
  if (activeCapture && sameVoiceTarget(activeCapture.target, target)) {
    activeCapture.onCommit = onCommit
  }
  if (pendingSetupCommit && sameVoiceTarget(pendingSetupCommit.target, target)) {
    pendingSetupCommit.onCommit = onCommit
  }

  return () => {
    activeSurfaces.delete(id)
    // Check if another active instance for the same target is still mounted.
    for (const entry of activeSurfaces.values()) {
      if (sameVoiceTarget(entry.target, target)) {
        if (activeCapture && sameVoiceTarget(activeCapture.target, target)) {
          activeCapture.onCommit = entry.onCommit
        }
        return
      }
    }
    const existing = surfaceReleaseTimers.get(key)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      surfaceReleaseTimers.delete(key)
      for (const entry of activeSurfaces.values()) {
        if (sameVoiceTarget(entry.target, target)) return
      }
      if (activeCapture && sameVoiceTarget(activeCapture.target, target)) {
        void useVoiceStore.getState().stop()
      }
    }, 80)
    surfaceReleaseTimers.set(key, timer)
  }
}

function clearLastSentLater(set: (partial: Partial<VoiceState>) => void): void {
  if (lastSentClearTimer) clearTimeout(lastSentClearTimer)
  lastSentClearTimer = setTimeout(() => {
    lastSentClearTimer = null
    set({ lastSentText: null, lastSentMode: null })
  }, 2200)
}

function cleanupWebAudio(capture: ActiveCapture): void {
  try {
    capture.workletNode?.port.close()
    capture.workletNode?.disconnect()
  } catch {
    // Already disconnected.
  }
  try {
    capture.scriptNode?.disconnect()
  } catch {
    // Already disconnected.
  }
  if (capture.stream) {
    for (const track of capture.stream.getTracks()) {
      try {
        track.stop()
      } catch {
        // Ignore track teardown errors.
      }
    }
  }
  if (capture.audioContext) {
    void capture.audioContext.close().catch(() => {})
  }
  if (capture.workletUrl) {
    URL.revokeObjectURL(capture.workletUrl)
  }
  capture.workletNode = null
  capture.scriptNode = null
  capture.stream = null
  capture.audioContext = null
  capture.workletUrl = null
}

function makeToken(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export const useVoiceStore = create<VoiceState>((set, get) => {
  const ensureSubscribed = () => {
    if (ipcUnsubscribe || !api?.voice?.onEvent) return
    ipcUnsubscribe = api.voice.onEvent((event: VoiceEvent) => {
      if (event.kind === 'status') {
        set({ status: event.status, statusLoaded: true })
        if (activeCapture?.vad) {
          activeCapture.vad.setPauseMs(event.status.settings.pauseMs)
        }
        return
      }
      const capture = activeCapture
      if (!capture || capture.engine !== 'apple-native' || capture.token !== event.sessionToken) {
        return
      }
      if (event.kind === 'apple-ready') {
        if (event.deviceName) set({ deviceName: event.deviceName })
      } else if (event.kind === 'apple-partial') {
        set({ partialText: event.text, phase: 'listening' })
      } else if (event.kind === 'apple-level') {
        set((state) => ({
          level: event.level,
          waveBars: pushWaveBar(state.waveBars, event.level),
          speaking: event.speaking,
          pauseProgress: event.pauseProgress
        }))
      } else if (event.kind === 'apple-commit') {
        set({ partialText: '', pauseProgress: 0 })
        void dispatchCommittedText(capture, event.text)
      } else if (event.kind === 'apple-error') {
        activeCapture = null
        const appleSilicon = get().status?.appleSilicon ?? false
        const action: VoiceErrorAction =
          event.code === 'on-device-unavailable' || (event.code === 'helper-error' && appleSilicon)
            ? 'install-qwen'
            : event.code === 'mic-denied' || event.code === 'speech-denied'
              ? 'open-settings'
              : null
        pendingSetupCommit = { target: capture.target, onCommit: capture.onCommit }
        set({
          target: null,
          phase: 'idle',
          speaking: false,
          level: 0,
          waveBars: EMPTY_WAVE_BARS,
          deviceName: null,
          pauseProgress: 0,
          partialText: '',
          error: event.message,
          errorAction: action,
          pendingSetupTarget: capture.target
        })
      } else if (event.kind === 'apple-stopped') {
        if (activeCapture === capture) {
          activeCapture = null
          set({
            target: null,
            phase: 'idle',
            paused: false,
            speaking: false,
            level: 0,
            waveBars: EMPTY_WAVE_BARS,
            deviceName: null,
            pauseProgress: 0,
            partialText: ''
          })
        }
      }
    })
  }

  async function dispatchCommittedText(capture: ActiveCapture, rawText: string): Promise<void> {
    const cleaned = cleanVoiceTranscript(rawText)
    if (!cleaned) return
    if (activeCapture !== capture) return
    try {
      const outcome = await capture.onCommit(cleaned)
      if (activeCapture !== capture) return
      if (outcome !== 'ignored') {
        set({
          lastSentText: cleaned,
          lastSentMode: outcome === 'steer' ? 'steer' : 'send'
        })
        clearLastSentLater(set)
      }
    } catch (error) {
      if (activeCapture === capture) {
        set({ error: failureMessage(error), errorAction: null })
      }
    }
  }

  function submitQwenUtterance(
    capture: ActiveCapture,
    pcm16: Int16Array,
    language: VoiceLanguage
  ): void {
    if (pcm16.length === 0 || activeCapture !== capture) return
    capture.utteranceSeq += 1
    capture.lastPreviewSamples = 0
    capture.inFlightCommits += 1
    set({ phase: 'transcribing', partialText: '', pauseProgress: 0 })

    const pcm16Base64 = pcm16ToBase64(pcm16)
    void api.voice
      .transcribeQwen({ pcm16Base64, language, preview: false })
      .then((result) => {
        if (activeCapture !== capture) return
        if (result.text) {
          void dispatchCommittedText(capture, result.text)
        }
      })
      .catch((error) => {
        if (activeCapture !== capture) return
        set({ error: failureMessage(error), errorAction: null })
      })
      .finally(() => {
        if (activeCapture !== capture) return
        capture.inFlightCommits = Math.max(0, capture.inFlightCommits - 1)
        if (capture.inFlightCommits === 0) {
          set({ phase: 'listening' })
        }
      })
  }

  function maybePreviewQwen(capture: ActiveCapture, language: VoiceLanguage): void {
    if (!capture.vad || capture.previewInFlight || capture.inFlightCommits > 0) return
    const now = performance.now()
    if (now - capture.lastPreviewAt < PREVIEW_INTERVAL_MS) return
    const sampleCount = capture.vad.speechSamplesCount
    if (sampleCount - capture.lastPreviewSamples < PREVIEW_MIN_GROWTH_SAMPLES) return
    const pcm16 = capture.vad.getCurrentSpeechPcm()
    if (!pcm16) return

    const seq = capture.utteranceSeq
    capture.previewInFlight = true
    capture.lastPreviewAt = now
    capture.lastPreviewSamples = sampleCount
    const pcm16Base64 = pcm16ToBase64(pcm16)

    void api.voice
      .transcribeQwen({ pcm16Base64, language, preview: true })
      .then((result) => {
        if (activeCapture !== capture || capture.utteranceSeq !== seq) return
        if (result.text) {
          set({ partialText: result.text })
        }
      })
      .catch(() => {
        // Preview errors are non-fatal; final commit surfaces real worker errors.
      })
      .finally(() => {
        if (activeCapture === capture) {
          capture.previewInFlight = false
        }
      })
  }

  async function startQwenCapture(
    capture: ActiveCapture,
    language: VoiceLanguage,
    pauseMs: number
  ): Promise<void> {
    const perm = await api.voice.requestMicPermission()
    if (activeCapture !== capture) return
    if (!perm.granted) {
      throw new Error(t('voice.errorMicDenied'))
    }

    // Warm the MLX worker in parallel with opening the microphone stream.
    const warmPromise = api.voice.warmQwen()

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(t('voice.errorNoAudioDevice'))
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    })
    if (activeCapture !== capture) {
      for (const track of stream.getTracks()) track.stop()
      return
    }

    capture.stream = stream
    const trackLabel = stream.getAudioTracks()[0]?.label?.trim() || null
    if (trackLabel) set({ deviceName: trackLabel })
    const audioContext = new AudioContext()
    capture.audioContext = audioContext
    const source = audioContext.createMediaStreamSource(stream)
    const silentSink = audioContext.createGain()
    silentSink.gain.value = 0
    silentSink.connect(audioContext.destination)

    const vad = new AdaptiveVoiceVad({ pauseMs })
    capture.vad = vad

    const handleFrame = (floatFrame: Float32Array) => {
      if (activeCapture !== capture) return
      if (get().paused) {
        const now = performance.now()
        if (now - capture.lastUiFrameAt >= 100) {
          capture.lastUiFrameAt = now
          set({ level: 0, waveBars: EMPTY_WAVE_BARS, speaking: false, pauseProgress: 0 })
        }
        return
      }
      const pcm16 = downsampleTo16kPcm16(floatFrame, audioContext.sampleRate)
      const step = vad.process(pcm16)
      if (step.startedSpeech) {
        capture.utteranceSeq += 1
        capture.lastPreviewSamples = 0
        set({ partialText: '' })
      }
      if (step.utterance) {
        const lang = get().status?.settings.language ?? language
        submitQwenUtterance(capture, step.utterance, lang)
        return
      }
      if (step.speaking) {
        const lang = get().status?.settings.language ?? language
        maybePreviewQwen(capture, lang)
      }
      const now = performance.now()
      if (now - capture.lastUiFrameAt >= 50) {
        capture.lastUiFrameAt = now
        set((state) => ({
          level: step.level,
          waveBars: pushWaveBar(state.waveBars, step.level),
          speaking: step.speaking,
          pauseProgress: step.pauseProgress
        }))
      }
    }

    if (audioContext.audioWorklet && typeof Blob !== 'undefined' && typeof URL.createObjectURL === 'function') {
      try {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' })
        const url = URL.createObjectURL(blob)
        capture.workletUrl = url
        await audioContext.audioWorklet.addModule(url)
        if (activeCapture !== capture) return
        const node = new AudioWorkletNode(audioContext, 'pig-voice-capture')
        capture.workletNode = node
        node.port.onmessage = (event: MessageEvent<Float32Array>) => {
          if (event.data instanceof Float32Array) handleFrame(event.data)
        }
        source.connect(node)
        node.connect(silentSink)
      } catch {
        // Fallback to ScriptProcessorNode if worklet module loading is unavailable.
      }
    }

    if (!capture.workletNode) {
      const processor = audioContext.createScriptProcessor(2048, 1, 1)
      capture.scriptNode = processor
      processor.onaudioprocess = (event) => {
        const data = event.inputBuffer.getChannelData(0)
        if (data.length > 0) handleFrame(data)
      }
      source.connect(processor)
      processor.connect(silentSink)
    }

    await warmPromise
    if (activeCapture !== capture) return
    set({ phase: 'listening', error: null, errorAction: null })
  }

  return {
    status: null,
    statusLoaded: false,
    target: null,
    phase: 'idle',
    paused: false,
    speaking: false,
    level: 0,
    waveBars: EMPTY_WAVE_BARS,
    deviceName: null,
    pauseProgress: 0,
    partialText: '',
    lastSentText: null,
    lastSentMode: null,
    error: null,
    errorAction: null,
    pendingSetupTarget: null,

    init: async () => {
      if (!api?.voice?.getStatus) return
      ensureSubscribed()
      if (get().statusLoaded) return
      initPromise ??= api.voice
        .getStatus()
        .then((status) => {
          set({ status, statusLoaded: true })
        })
        .catch(() => {
          // Surface voice availability lazily when the user interacts.
        })
        .finally(() => {
          initPromise = null
        })
      return initPromise
    },

    refreshStatus: async () => {
      if (!api?.voice?.getStatus) return null
      ensureSubscribed()
      const status = await api.voice.getStatus()
      set({ status, statusLoaded: true })
      return status
    },

    updateSettings: async (patch) => {
      if (!api?.voice?.updateSettings) return null
      ensureSubscribed()
      const status = await api.voice.updateSettings(patch)
      set({ status, statusLoaded: true })
      if (activeCapture?.vad && patch.pauseMs !== undefined) {
        activeCapture.vad.setPauseMs(status.settings.pauseMs)
      }
      return status
    },

    installQwen: async () => {
      if (!api?.voice?.installQwen) return
      ensureSubscribed()
      set({ error: null, errorAction: null })
      try {
        const status = await api.voice.installQwen()
        set({ status, statusLoaded: true })
        // If the user triggered installation directly from a composer bar, auto-start listening once ready.
        const resume = pendingSetupCommit
        if (resume && status.qwen.installed && !activeCapture) {
          pendingSetupCommit = null
          set({ pendingSetupTarget: null })
          await get().startForTarget(resume.target, resume.onCommit, 'qwen3-asr')
        }
      } catch (error) {
        set({ error: failureMessage(error), errorAction: null })
      }
    },

    cancelInstallQwen: async () => {
      if (!api?.voice?.cancelInstallQwen) return
      const status = await api.voice.cancelInstallQwen()
      set({ status, statusLoaded: true })
    },

    removeQwen: async () => {
      if (!api?.voice?.removeQwen) return
      if (activeCapture?.engine === 'qwen3-asr') {
        await get().stop()
      }
      const status = await api.voice.removeQwen()
      set({ status, statusLoaded: true })
    },

    toggleForTarget: async (target, onCommit) => {
      const current = get().target
      if (sameVoiceTarget(current, target) && get().phase !== 'idle') {
        await get().stop()
        return
      }
      await get().startForTarget(target, onCommit)
    },

    startForTarget: async (target, onCommit, overrideEngine) => {
      if (!api?.voice?.getStatus) return
      ensureSubscribed()
      await get().stop()

      let status = get().status
      try {
        status = await api.voice.getStatus()
        set({ status, statusLoaded: true })
      } catch (error) {
        set({ error: failureMessage(error), errorAction: null, pendingSetupTarget: target })
        return
      }

      if (!status.supported) {
        set({
          error: t('voice.unsupportedPlatform'),
          errorAction: null,
          pendingSetupTarget: target
        })
        return
      }

      const engine = overrideEngine ?? status.settings.engine
      if (overrideEngine && overrideEngine !== status.settings.engine) {
        status = await api.voice.updateSettings({ engine: overrideEngine })
        set({ status })
      }

      if (engine === 'qwen3-asr' && !status.qwen.installed) {
        pendingSetupCommit = { target, onCommit }
        set({
          pendingSetupTarget: target,
          error: status.qwen.installing
            ? null
            : status.appleSilicon
              ? t('voice.qwenNotInstalledHint')
              : t('voice.qwenAppleSiliconOnly'),
          errorAction: status.appleSilicon ? 'install-qwen' : 'switch-apple'
        })
        return
      }

      pendingSetupCommit = null
      const token = makeToken()
      const capture: ActiveCapture = {
        token,
        engine,
        target,
        onCommit,
        vad: null,
        utteranceSeq: 0,
        previewInFlight: false,
        lastPreviewAt: 0,
        lastPreviewSamples: 0,
        inFlightCommits: 0,
        stream: null,
        audioContext: null,
        workletNode: null,
        scriptNode: null,
        workletUrl: null,
        lastUiFrameAt: 0
      }
      activeCapture = capture
      set({
        target,
        phase: 'starting',
        paused: false,
        speaking: false,
        level: 0,
        waveBars: EMPTY_WAVE_BARS,
        deviceName: null,
        pauseProgress: 0,
        partialText: '',
        error: null,
        errorAction: null,
        pendingSetupTarget: null
      })

      try {
        if (engine === 'qwen3-asr') {
          await startQwenCapture(capture, status.settings.language, status.settings.pauseMs)
        } else {
          await api.voice.startApple({
            sessionToken: token,
            language: status.settings.language,
            pauseMs: status.settings.pauseMs
          })
          if (activeCapture === capture) {
            set({ phase: 'listening' })
          }
        }
      } catch (error) {
        if (activeCapture === capture) {
          cleanupWebAudio(capture)
          activeCapture = null
          const message = failureMessage(error)
          const micDenied =
            message === t('voice.errorMicDenied') || /mic|microphone|permission/i.test(message)
          set({
            target: null,
            phase: 'idle',
            paused: false,
            speaking: false,
            level: 0,
            waveBars: EMPTY_WAVE_BARS,
            deviceName: null,
            pauseProgress: 0,
            partialText: '',
            error: message,
            errorAction: micDenied ? 'open-settings' : engine === 'qwen3-asr' ? 'switch-apple' : null,
            pendingSetupTarget: target
          })
        }
      }
    },

    stop: async () => {
      const capture = activeCapture
      activeCapture = null
      pendingSetupCommit = null
      if (capture) {
        cleanupWebAudio(capture)
        if (capture.engine === 'apple-native') {
          await api?.voice?.stopApple?.(capture.token).catch(() => {})
        }
      }
      set({
        target: null,
        phase: 'idle',
        paused: false,
        speaking: false,
        level: 0,
        waveBars: EMPTY_WAVE_BARS,
        deviceName: null,
        pauseProgress: 0,
        partialText: '',
        pendingSetupTarget: null
      })
    },

    setPaused: (paused) => {
      const capture = activeCapture
      if (!capture) return
      set({ paused, speaking: false, level: 0, waveBars: EMPTY_WAVE_BARS, pauseProgress: 0, partialText: '' })
      if (capture.engine === 'qwen3-asr') {
        capture.vad?.discard()
        capture.utteranceSeq += 1
      } else {
        void api?.voice?.setApplePaused?.(capture.token, paused).catch(() => {})
      }
    },

    commitNow: () => {
      const capture = activeCapture
      if (!capture) return
      if (capture.engine === 'qwen3-asr') {
        const pcm = capture.vad?.flushNow()
        if (pcm) {
          const lang = get().status?.settings.language ?? 'zh'
          submitQwenUtterance(capture, pcm, lang)
        }
      } else {
        void api?.voice?.commitAppleNow?.(capture.token).catch(() => {})
      }
    },

    discardCurrent: () => {
      const capture = activeCapture
      if (!capture) return
      set({ partialText: '', pauseProgress: 0, speaking: false })
      if (capture.engine === 'qwen3-asr') {
        capture.vad?.discard()
        capture.utteranceSeq += 1
      } else {
        void api?.voice?.discardApple?.(capture.token).catch(() => {})
      }
    },

    clearError: () => {
      pendingSetupCommit = null
      set({ error: null, errorAction: null, pendingSetupTarget: null })
    }
  }
})
