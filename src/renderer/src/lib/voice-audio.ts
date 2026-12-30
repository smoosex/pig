/**
 * Pure audio resampling, PCM16 encoding, and adaptive energy VAD for continuous local voice input.
 * Keeps browser AudioContext wiring separate from deterministic DSP/VAD logic so both are testable.
 */

export const VOICE_SAMPLE_RATE = 16_000

/** Downsamples mono Float32 audio from any device sample rate to 16kHz signed 16-bit PCM. */
export function downsampleTo16kPcm16(input: Float32Array, inputSampleRate: number): Int16Array {
  if (input.length === 0) return new Int16Array(0)
  if (!Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
    throw new Error(`Invalid inputSampleRate: ${inputSampleRate}`)
  }

  if (Math.abs(inputSampleRate - VOICE_SAMPLE_RATE) < 1) {
    const out = new Int16Array(input.length)
    for (let i = 0; i < input.length; i++) {
      const clamped = Math.max(-1, Math.min(1, input[i]))
      out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767)
    }
    return out
  }

  const ratio = inputSampleRate / VOICE_SAMPLE_RATE
  const outLength = Math.max(1, Math.floor(input.length / ratio))
  const out = new Int16Array(outLength)
  let offsetBuffer = 0

  for (let i = 0; i < outLength; i++) {
    const nextOffset = Math.min(input.length, Math.round((i + 1) * ratio))
    let accum = 0
    let count = 0
    for (let j = offsetBuffer; j < nextOffset; j++) {
      accum += input[j]
      count++
    }
    offsetBuffer = nextOffset
    const sample = count > 0 ? accum / count : 0
    const clamped = Math.max(-1, Math.min(1, sample))
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767)
  }

  return out
}

/** Encodes a 16-bit little-endian PCM array to base64 in chunks to avoid call-stack limits. */
export function pcm16ToBase64(samples: Int16Array): string {
  if (samples.length === 0) return ''
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

export function concatInt16(chunks: readonly Int16Array[], maxSamples?: number): Int16Array {
  let total = 0
  for (const chunk of chunks) total += chunk.length
  const target = maxSamples !== undefined ? Math.min(total, maxSamples) : total
  const out = new Int16Array(target)
  let offset = 0
  for (const chunk of chunks) {
    if (offset >= target) break
    const copyLen = Math.min(chunk.length, target - offset)
    out.set(chunk.subarray(0, copyLen), offset)
    offset += copyLen
  }
  return out
}

/** Concatenates the trailing `maxSamples` across chunks so long previews stay bounded in cost. */
export function concatInt16Tail(chunks: readonly Int16Array[], maxSamples: number): Int16Array {
  let total = 0
  for (const chunk of chunks) total += chunk.length
  if (total <= maxSamples) return concatInt16(chunks)
  let skip = total - maxSamples
  const out = new Int16Array(maxSamples)
  let offset = 0
  for (const chunk of chunks) {
    if (skip >= chunk.length) {
      skip -= chunk.length
      continue
    }
    const slice = skip > 0 ? chunk.subarray(skip) : chunk
    skip = 0
    const copyLen = Math.min(slice.length, maxSamples - offset)
    out.set(slice.subarray(0, copyLen), offset)
    offset += copyLen
    if (offset >= maxSamples) break
  }
  return out
}

export interface AdaptiveVadOptions {
  sampleRate?: number
  pauseMs?: number
  preRollMs?: number
  minSpeechMs?: number
  maxUtteranceMs?: number
  initialNoiseFloor?: number
}

export interface VadStepResult {
  /** Visual meter level normalized to 0..1. */
  level: number
  /** True while an utterance is actively being captured (speech or short mid-phrase pause). */
  speaking: boolean
  /** 0..1 countdown progress towards automatic utterance commit. */
  pauseProgress: number
  /** Non-null when an utterance finished on silence or max duration and is ready to transcribe. */
  utterance: Int16Array | null
  /** True on the frame a new utterance begins (useful for resetting stale interim text). */
  startedSpeech: boolean
}

/**
 * Adaptive ambient-noise energy VAD with pre-roll ring buffer and hysteresis thresholds.
 * Captures the onset syllable cleanly, ignores short clicks/bumps, and commits automatically
 * once silence persists for `pauseMs`.
 */
export class AdaptiveVoiceVad {
  private readonly sampleRate: number
  private readonly preRollSamples: number
  private readonly minSpeechSamples: number
  private readonly maxUtteranceSamples: number
  private readonly trailingKeepSamples: number
  private pauseSamples: number

  private noiseFloor: number
  private preRollChunks: Int16Array[] = []
  private preRollCount = 0

  private inSpeech = false
  private speechChunks: Int16Array[] = []
  private speechTotalSamples = 0
  private activeVoiceSamples = 0
  private silenceSamples = 0
  private onsetSamples = 0

  constructor(options: AdaptiveVadOptions = {}) {
    this.sampleRate = options.sampleRate ?? VOICE_SAMPLE_RATE
    this.pauseSamples = Math.round(((options.pauseMs ?? 1300) / 1000) * this.sampleRate)
    this.preRollSamples = Math.round(((options.preRollMs ?? 320) / 1000) * this.sampleRate)
    this.minSpeechSamples = Math.round(((options.minSpeechMs ?? 300) / 1000) * this.sampleRate)
    this.maxUtteranceSamples = Math.round(((options.maxUtteranceMs ?? 45_000) / 1000) * this.sampleRate)
    this.trailingKeepSamples = Math.round(0.18 * this.sampleRate)
    this.noiseFloor = options.initialNoiseFloor ?? 0.008
  }

  setPauseMs(pauseMs: number): void {
    this.pauseSamples = Math.round((Math.max(500, pauseMs) / 1000) * this.sampleRate)
  }

  get isSpeaking(): boolean {
    return this.inSpeech
  }

  get speechSamplesCount(): number {
    return this.speechTotalSamples
  }

  /** Returns the current in-progress utterance PCM (optionally capped to the trailing window for fast previews). */
  getCurrentSpeechPcm(maxTailMs?: number): Int16Array | null {
    if (!this.inSpeech || this.speechTotalSamples < this.minSpeechSamples) return null
    if (maxTailMs !== undefined && maxTailMs > 0) {
      const maxSamples = Math.round((maxTailMs / 1000) * this.sampleRate)
      return concatInt16Tail(this.speechChunks, maxSamples)
    }
    return concatInt16(this.speechChunks)
  }

  /** Immediately commits whatever speech has been buffered so far without waiting for `pauseMs`. */
  flushNow(): Int16Array | null {
    if (!this.inSpeech || this.activeVoiceSamples < this.minSpeechSamples) {
      this.resetUtterance()
      return null
    }
    const pcm = concatInt16(this.speechChunks)
    this.resetUtterance()
    return pcm
  }

  discard(): void {
    this.resetUtterance()
  }

  resetAll(): void {
    this.resetUtterance()
    this.preRollChunks = []
    this.preRollCount = 0
  }

  process(pcm16: Int16Array): VadStepResult {
    if (pcm16.length === 0) {
      return {
        level: 0,
        speaking: this.inSpeech,
        pauseProgress: 0,
        utterance: null,
        startedSpeech: false
      }
    }

    let sumSq = 0
    for (let i = 0; i < pcm16.length; i++) {
      const s = pcm16[i] / 32768
      sumSq += s * s
    }
    const rms = Math.sqrt(sumSq / pcm16.length)
    const startThreshold = Math.max(0.016, this.noiseFloor * 2.8)
    const continueThreshold = Math.max(0.011, this.noiseFloor * 1.9)
    const level = Math.min(1, Math.pow(Math.max(0, (rms - this.noiseFloor * 0.6) * 14), 0.72))

    let startedSpeech = false

    if (!this.inSpeech) {
      this.pushPreRoll(pcm16)
      if (rms >= startThreshold) {
        this.onsetSamples += pcm16.length
        // Require ~50ms above threshold to filter out single-frame keyboard clicks.
        if (this.onsetSamples >= Math.round(0.05 * this.sampleRate)) {
          this.inSpeech = true
          startedSpeech = true
          this.speechChunks = [...this.preRollChunks]
          this.speechTotalSamples = this.preRollCount
          this.activeVoiceSamples = this.onsetSamples
          this.silenceSamples = 0
          this.preRollChunks = []
          this.preRollCount = 0
          this.onsetSamples = 0
        }
      } else {
        this.onsetSamples = 0
        // Adapt slowly to room ambience while idle; cap upper bound so loud bursts cannot deafen VAD.
        const clampedRms = Math.min(rms, 0.04)
        this.noiseFloor = this.noiseFloor * 0.96 + clampedRms * 0.04
      }
      return {
        level,
        speaking: this.inSpeech,
        pauseProgress: 0,
        utterance: null,
        startedSpeech
      }
    }

    // Active utterance capture
    this.speechChunks.push(pcm16)
    this.speechTotalSamples += pcm16.length

    if (rms >= continueThreshold) {
      this.activeVoiceSamples += pcm16.length
      this.silenceSamples = 0
    } else {
      this.silenceSamples += pcm16.length
    }

    const hitPause = this.silenceSamples >= this.pauseSamples
    const hitMax = this.speechTotalSamples >= this.maxUtteranceSamples

    if (hitPause || hitMax) {
      let utterance: Int16Array | null = null
      if (this.activeVoiceSamples >= this.minSpeechSamples) {
        const trimTrailing = Math.max(0, this.silenceSamples - this.trailingKeepSamples)
        const keepSamples = Math.max(this.minSpeechSamples, this.speechTotalSamples - trimTrailing)
        utterance = concatInt16(this.speechChunks, keepSamples)
      }
      this.resetUtterance()
      return {
        level,
        speaking: false,
        pauseProgress: 0,
        utterance,
        startedSpeech: false
      }
    }

    const pauseProgress =
      this.silenceSamples > Math.round(0.18 * this.sampleRate)
        ? Math.min(1, this.silenceSamples / this.pauseSamples)
        : 0

    return {
      level,
      speaking: true,
      pauseProgress,
      utterance: null,
      startedSpeech: false
    }
  }

  private pushPreRoll(chunk: Int16Array): void {
    this.preRollChunks.push(chunk)
    this.preRollCount += chunk.length
    while (this.preRollCount > this.preRollSamples && this.preRollChunks.length > 1) {
      const removed = this.preRollChunks.shift()!
      this.preRollCount -= removed.length
    }
  }

  private resetUtterance(): void {
    this.inSpeech = false
    this.speechChunks = []
    this.speechTotalSamples = 0
    this.activeVoiceSamples = 0
    this.silenceSamples = 0
    this.onsetSamples = 0
  }
}
