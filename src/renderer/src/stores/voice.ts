/**
 * Global coordinator store for Pig's continuous local voice input.
 *
 * Guarantees:
 * - At most one active listening target globally (Bot or one workspace session).
 * - AudioWorklet batches ~100ms chunks and downsamples to 16kHz PCM16 off the main thread,
 *   handing buffers across via Transferable ArrayBuffers (zero-copy, ~10 msgs/sec vs 375/sec).
 * - High-frequency waveform & pause-progress meters stream over a lightweight non-React channel
 *   so canvas/DOM meters update smoothly without triggering 20fps React re-renders.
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
import {
  AdaptiveVoiceVad,
  VOICE_SAMPLE_RATE,
  downsampleTo16kPcm16,
  pcm16ToBase64
} from '../lib/voice-audio'

export type VoiceTarget =
  | { kind: 'bot' }
  | { kind: 'session'; sessionId: string }

export type VoiceCommitOutcome = 'send' | 'steer' | 'ignored' | void
export type VoiceCommitHandler = (text: string) => Promise<VoiceCommitOutcome> | VoiceCommitOutcome
export type VoiceErrorAction = 'install-qwen' | 'switch-apple' | 'open-mic-settings' | 'open-speech-settings' | null

export const VOICE_WAVE_BAR_COUNT = 16

export interface VoiceMeterSnapshot {
  level: number
  bars: Float32Array
  pauseProgress: number
  speaking: boolean
}

const meterBars = new Float32Array(VOICE_WAVE_BAR_COUNT)
const meterState: VoiceMeterSnapshot = {
  level: 0,
  bars: meterBars,
  pauseProgress: 0,
  speaking: false
}
const meterListeners = new Set<(snapshot: VoiceMeterSnapshot) => void>()

function emitMeter(level: number, pauseProgress: number, speaking: boolean): void {
  const clamped = Math.min(1, Math.max(0, level))
  meterBars.copyWithin(0, 1)
  meterBars[VOICE_WAVE_BAR_COUNT - 1] = clamped
  meterState.level = clamped
  meterState.pauseProgress = Math.min(1, Math.max(0, pauseProgress))
  meterState.speaking = speaking
  for (const listener of meterListeners) listener(meterState)
}

function resetMeter(): void {
  meterBars.fill(0)
  meterState.level = 0
  meterState.pauseProgress = 0
  meterState.speaking = false
  for (const listener of meterListeners) listener(meterState)
}

/** Subscribes a canvas/ref meter to live audio levels without triggering React state updates. */
export function subscribeVoiceMeter(listener: (snapshot: VoiceMeterSnapshot) => void): () => void {
  meterListeners.add(listener)
  listener(meterState)
  return () => {
    meterListeners.delete(listener)
  }
}

export interface VoiceState {
  status: VoiceStatus | null
  statusLoaded: boolean
  target: VoiceTarget | null
  phase: 'idle' | 'starting' | 'listening' | 'transcribing'
  paused: boolean
  speaking: boolean
  deviceName: string | null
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
  openPrivacySettings: (pane?: 'microphone' | 'speech') => Promise<void>
  clearError: () => void
}

export function sameVoiceTarget(a: VoiceTarget | null, b: VoiceTarget | null): boolean {
  if (!a || !b) return false
  if (a.kind !== b.kind) return false
  if (a.kind === 'bot') return true
  return a.sessionId === (b as { kind: 'session'; sessionId: string }).sessionId
}

const PREVIEW_FAST_INTERVAL_MS = 1200
const PREVIEW_LONG_INTERVAL_MS = 2500
const PREVIEW_LONG_THRESHOLD_SAMPLES = 12 * VOICE_SAMPLE_RATE
const PREVIEW_MAX_TAIL_MS = 15_000
const PREVIEW_MIN_GROWTH_SAMPLES = 6400

// Batches ~100ms of audio and downsamples to 16kHz Int16 PCM inside the audio thread,
// transferring the buffer without cloning (~10 messages/sec instead of 375/sec).
const WORKLET_CODE = `
class PigVoiceCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.batchFrames = Math.max(1024, Math.round(sampleRate * 0.1));
    this.buf = new Float32Array(this.batchFrames);
    this.pos = 0;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || channel.length === 0) return true;
    let offset = 0;
    while (offset < channel.length) {
      const take = Math.min(channel.length - offset, this.batchFrames - this.pos);
      this.buf.set(channel.subarray(offset, offset + take), this.pos);
      this.pos += take;
      offset += take;
      if (this.pos >= this.batchFrames) {
        this.flush();
      }
    }
    return true;
  }
  flush() {
    const len = this.pos;
    this.pos = 0;
    if (len === 0) return;
    let pcm;
    if (Math.abs(sampleRate - this.targetRate) < 1) {
      pcm = new Int16Array(len);
      for (let i = 0; i < len; i++) {
        const s = Math.max(-1, Math.min(1, this.buf[i]));
        pcm[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
      }
    } else {
      const ratio = sampleRate / this.targetRate;
      const outLen = Math.max(1, Math.floor(len / ratio));
      pcm = new Int16Array(outLen);
      let start = 0;
      for (let i = 0; i < outLen; i++) {
        const end = Math.min(len, Math.round((i + 1) * ratio));
        let sum = 0;
        let count = 0;
        for (let j = start; j < end; j++) {
          sum += this.buf[j];
          count++;
        }
        start = end;
        const s = Math.max(-1, Math.min(1, count > 0 ? sum / count : 0));
        pcm[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
      }
    }
    this.port.postMessage(pcm, [pcm.buffer]);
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
  lastSpeaking: boolean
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
    if (capture.workletNode) {
      capture.workletNode.port.onmessage = null
      capture.workletNode.port.close()
      capture.workletNode.disconnect()
    }
  } catch {
    // Already disconnected.
  }
  try {
    if (capture.scriptNode) {
      capture.scriptNode.onaudioprocess = null
      capture.scriptNode.disconnect()
    }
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
  if (capture.audioContext && capture.audioContext.state !== 'closed') {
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
        emitMeter(event.level, event.pauseProgress, event.speaking)
        if (capture.lastSpeaking !== event.speaking) {
          capture.lastSpeaking = event.speaking
          set({ speaking: event.speaking })
        }
      } else if (event.kind === 'apple-commit') {
        emitMeter(meterState.level, 0, false)
        capture.lastSpeaking = false
        set({ partialText: '', speaking: false })
        void dispatchCommittedText(capture, event.text)
      } else if (event.kind === 'apple-error') {
        activeCapture = null
        resetMeter()
        const appleSilicon = get().status?.appleSilicon ?? false
        const action: VoiceErrorAction =
          event.code === 'on-device-unavailable' || (event.code === 'helper-error' && appleSilicon)
            ? 'install-qwen'
            : event.code === 'mic-denied'
              ? 'open-mic-settings'
              : event.code === 'speech-denied'
                ? 'open-speech-settings'
                : null
        pendingSetupCommit = { target: capture.target, onCommit: capture.onCommit }
        set({
          target: null,
          phase: 'idle',
          speaking: false,
          deviceName: null,
          partialText: '',
          error: event.message,
          errorAction: action,
          pendingSetupTarget: capture.target
        })
      } else if (event.kind === 'apple-stopped') {
        if (activeCapture === capture) {
          activeCapture = null
          resetMeter()
          set({
            target: null,
            phase: 'idle',
            paused: false,
            speaking: false,
            deviceName: null,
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
    capture.lastSpeaking = false
    emitMeter(0, 0, false)
    set({ phase: 'transcribing', partialText: '', speaking: false })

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
    const sampleCount = capture.vad.speechSamplesCount
    const interval =
      sampleCount >= PREVIEW_LONG_THRESHOLD_SAMPLES
        ? PREVIEW_LONG_INTERVAL_MS
        : PREVIEW_FAST_INTERVAL_MS
    const now = performance.now()
    if (now - capture.lastPreviewAt < interval) return
    if (sampleCount - capture.lastPreviewSamples < PREVIEW_MIN_GROWTH_SAMPLES) return
    const pcm16 = capture.vad.getCurrentSpeechPcm(PREVIEW_MAX_TAIL_MS)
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
          const prefix = sampleCount >= PREVIEW_LONG_THRESHOLD_SAMPLES ? '…' : ''
          set({ partialText: `${prefix}${result.text}` })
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

    const handlePcm16 = (pcm16: Int16Array) => {
      if (activeCapture !== capture) return
      if (get().paused) {
        emitMeter(0, 0, false)
        if (capture.lastSpeaking) {
          capture.lastSpeaking = false
          set({ speaking: false })
        }
        return
      }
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
      emitMeter(step.level, step.pauseProgress, step.speaking)
      if (capture.lastSpeaking !== step.speaking) {
        capture.lastSpeaking = step.speaking
        set({ speaking: step.speaking })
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
        node.port.onmessage = (event: MessageEvent<Int16Array>) => {
          if (event.data instanceof Int16Array) handlePcm16(event.data)
        }
        source.connect(node)
        node.connect(silentSink)
      } catch {
        // Fallback to ScriptProcessorNode if worklet module loading is unavailable.
      }
    }

    if (!capture.workletNode) {
      const processor = audioContext.createScriptProcessor(4096, 1, 1)
      capture.scriptNode = processor
      processor.onaudioprocess = (event) => {
        const data = event.inputBuffer.getChannelData(0)
        if (data.length > 0) handlePcm16(downsampleTo16kPcm16(data, audioContext.sampleRate))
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
    deviceName: null,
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
      resetMeter()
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
        lastSpeaking: false
      }
      activeCapture = capture
      set({
        target,
        phase: 'starting',
        paused: false,
        speaking: false,
        deviceName: null,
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
          resetMeter()
          const message = failureMessage(error)
          const micDenied =
            message === t('voice.errorMicDenied') || /mic|microphone|permission/i.test(message)
          set({
            target: null,
            phase: 'idle',
            paused: false,
            speaking: false,
            deviceName: null,
            partialText: '',
            error: message,
            errorAction: micDenied ? 'open-mic-settings' : engine === 'qwen3-asr' ? 'switch-apple' : null,
            pendingSetupTarget: target
          })
        }
      }
    },

    stop: async () => {
      const capture = activeCapture
      activeCapture = null
      pendingSetupCommit = null
      resetMeter()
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
        deviceName: null,
        partialText: '',
        pendingSetupTarget: null
      })
    },

    setPaused: (paused) => {
      const capture = activeCapture
      if (!capture) return
      capture.lastSpeaking = false
      resetMeter()
      set({ paused, speaking: false, partialText: '' })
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
      capture.lastSpeaking = false
      resetMeter()
      set({ partialText: '', speaking: false })
      if (capture.engine === 'qwen3-asr') {
        capture.vad?.discard()
        capture.utteranceSeq += 1
      } else {
        void api?.voice?.discardApple?.(capture.token).catch(() => {})
      }
    },

    openPrivacySettings: async (pane = 'microphone') => {
      await api?.voice?.openPrivacySettings?.(pane).catch(() => {})
    },

    clearError: () => {
      pendingSetupCommit = null
      set({ error: null, errorAction: null, pendingSetupTarget: null })
    }
  }
})
