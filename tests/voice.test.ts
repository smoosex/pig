import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  VOICE_DEFAULT_PAUSE_MS,
  VOICE_MAX_PAUSE_MS,
  VOICE_MIN_PAUSE_MS,
  clampVoicePauseMs,
  cleanVoiceTranscript
} from '../src/shared/voice'
import {
  AdaptiveVoiceVad,
  VOICE_SAMPLE_RATE,
  concatInt16Tail,
  downsampleTo16kPcm16,
  pcm16ToBase64
} from '../src/renderer/src/lib/voice-audio'
import { VoiceStore } from '../src/main/voice/store'
import { VoiceService } from '../src/main/voice/service'

function toneFrame(samples: number, amplitude: number, freqHz = 440, sampleRate = VOICE_SAMPLE_RATE): Int16Array {
  const out = new Int16Array(samples)
  for (let i = 0; i < samples; i++) {
    const val = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amplitude
    out[i] = Math.round(val * 32767)
  }
  return out
}

function silenceFrame(samples: number, noiseAmp = 0.002): Int16Array {
  const out = new Int16Array(samples)
  for (let i = 0; i < samples; i++) {
    out[i] = Math.round(((i % 2 === 0 ? 1 : -1) * noiseAmp) * 32767)
  }
  return out
}

describe('voice shared helpers', () => {
  test('clamps pauseMs within allowed bounds', () => {
    expect(clampVoicePauseMs(100)).toBe(VOICE_MIN_PAUSE_MS)
    expect(clampVoicePauseMs(1300)).toBe(1300)
    expect(clampVoicePauseMs(9999)).toBe(VOICE_MAX_PAUSE_MS)
    expect(clampVoicePauseMs(Number.NaN)).toBe(VOICE_DEFAULT_PAUSE_MS)
  })

  test('filters punctuation-only and hallucination artifacts while preserving mixed ZH/EN text', () => {
    expect(cleanVoiceTranscript('   ...  ？！ ')).toBe('')
    expect(cleanVoiceTranscript('嗯。')).toBe('')
    expect(cleanVoiceTranscript('Thanks for watching!')).toBe('')
    expect(cleanVoiceTranscript('  帮我把   App.tsx 里的 bug 修一下  ')).toBe('帮我把 App.tsx 里的 bug 修一下')
  })
})

describe('voice DSP and AdaptiveVoiceVad', () => {
  test('downsamples 48kHz audio to 16kHz PCM16 and round-trips base64', () => {
    const input = new Float32Array(4800)
    for (let i = 0; i < input.length; i++) {
      input[i] = Math.sin((2 * Math.PI * 300 * i) / 48000) * 0.5
    }
    const pcm = downsampleTo16kPcm16(input, 48000)
    expect(pcm.length).toBe(1600)
    const b64 = pcm16ToBase64(pcm)
    const decoded = Buffer.from(b64, 'base64')
    expect(decoded.byteLength).toBe(pcm.byteLength)
    expect(decoded.readInt16LE(20)).toBe(pcm[10])
  })

  test('ignores short transient clicks and commits real utterances with pre-roll after pauseMs', () => {
    const vad = new AdaptiveVoiceVad({
      pauseMs: 600,
      preRollMs: 200,
      minSpeechMs: 300
    })
    const frameSize = 1600 // 100ms at 16kHz

    // Establish quiet ambient noise floor
    for (let i = 0; i < 4; i++) {
      const res = vad.process(silenceFrame(frameSize))
      expect(res.speaking).toBe(false)
      expect(res.utterance).toBeNull()
    }

    // Short 100ms click followed by silence should be ignored (< minSpeechMs)
    vad.process(toneFrame(frameSize, 0.2))
    let committed: Int16Array | null = null
    for (let i = 0; i < 8; i++) {
      const res = vad.process(silenceFrame(frameSize))
      if (res.utterance) committed = res.utterance
    }
    expect(committed).toBeNull()

    // Speak 400ms, pause 300ms (mid-sentence breath), speak another 300ms -> should stay ONE utterance
    for (let i = 0; i < 4; i++) {
      const res = vad.process(toneFrame(frameSize, 0.25))
      expect(res.utterance).toBeNull()
    }
    expect(vad.isSpeaking).toBe(true)

    for (let i = 0; i < 3; i++) {
      const res = vad.process(silenceFrame(frameSize))
      expect(res.utterance).toBeNull()
      expect(res.speaking).toBe(true)
    }

    for (let i = 0; i < 3; i++) {
      const res = vad.process(toneFrame(frameSize, 0.25))
      expect(res.utterance).toBeNull()
      expect(res.pauseProgress).toBe(0)
    }

    // Now pause 600ms -> should emit utterance with pre-roll preserved and reset to idle
    for (let i = 0; i < 6; i++) {
      const res = vad.process(silenceFrame(frameSize))
      if (res.utterance) committed = res.utterance
    }
    expect(committed).not.toBeNull()
    // 200ms pre-roll + 400ms + 300ms + 300ms + ~180ms tail kept
    expect(committed!.length).toBeGreaterThanOrEqual(16000)
    expect(vad.isSpeaking).toBe(false)
  })

  test('supports immediate flushNow and discard', () => {
    const vad = new AdaptiveVoiceVad({ pauseMs: 1300, minSpeechMs: 250 })
    const frameSize = 1600
    for (let i = 0; i < 4; i++) vad.process(toneFrame(frameSize, 0.25))
    const flushed = vad.flushNow()
    expect(flushed).not.toBeNull()
    expect(vad.isSpeaking).toBe(false)

    for (let i = 0; i < 4; i++) vad.process(toneFrame(frameSize, 0.25))
    expect(vad.isSpeaking).toBe(true)
    vad.discard()
    expect(vad.isSpeaking).toBe(false)
    expect(vad.flushNow()).toBeNull()
  })

  test('concatInt16Tail and bounded getCurrentSpeechPcm cap preview length without dropping full utterance', () => {
    const tail = concatInt16Tail([new Int16Array([1, 2, 3]), new Int16Array([4, 5, 6, 7])], 5)
    expect(Array.from(tail)).toEqual([3, 4, 5, 6, 7])

    const vad = new AdaptiveVoiceVad({ pauseMs: 2000, preRollMs: 0, minSpeechMs: 200 })
    const frameSize = 1600 // 100ms
    for (let i = 0; i < 10; i++) vad.process(toneFrame(frameSize, 0.25)) // 1000ms speech
    const bounded = vad.getCurrentSpeechPcm(400)
    expect(bounded).not.toBeNull()
    expect(bounded!.length).toBe(6400) // 400ms at 16kHz
    const full = vad.flushNow()
    expect(full).not.toBeNull()
    expect(full!.length).toBe(16000) // full 1000ms preserved on final commit
  })
})

describe('VoiceStore and VoiceService persistence', () => {
  test('reads defaults, persists updates atomically, and fails fast on corrupt JSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pig-voice-test-'))
    try {
      const store = new VoiceStore(dir)
      const initial = await store.read()
      expect(initial).toEqual({
        engine: 'qwen3-asr',
        language: 'zh',
        pauseMs: VOICE_DEFAULT_PAUSE_MS
      })

      const updated = await store.update({ engine: 'apple-native', language: 'auto', pauseMs: 900 })
      expect(updated).toEqual({ engine: 'apple-native', language: 'auto', pauseMs: 900 })
      expect(await store.read()).toEqual(updated)

      await writeFile(join(dir, 'settings.json'), '{not-valid-json', 'utf8')
      await expect(store.read()).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('VoiceService exposes status, updates settings, and emits status events', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pig-voice-svc-'))
    const service = new VoiceService(dir)
    const events: string[] = []
    const unsub = service.subscribe((event) => {
      events.push(event.kind)
    })
    try {
      const status = await service.getStatus()
      expect(status.supported).toBe(process.platform === 'darwin')
      expect(status.settings.engine).toBe('qwen3-asr')
      expect(status.qwen.installed).toBe(false)

      const next = await service.updateSettings({ engine: 'apple-native', pauseMs: 2000 })
      expect(next.settings.engine).toBe('apple-native')
      expect(next.settings.pauseMs).toBe(2000)
      expect(events).toContain('status')
    } finally {
      unsub()
      await service.shutdown()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
