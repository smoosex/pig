/**
 * IPC boundary for Pig local real-time voice input (Qwen3-ASR MLX + Apple Native Speech).
 * Verifies the owning UI main frame so guest browser views cannot access microphone streams or ASR workers.
 */
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  clampVoicePauseMs,
  isVoiceEngineId,
  isVoiceLanguage,
  type VoiceEvent,
  type VoiceSettingsPatch
} from '../../shared/voice'
import { assertBrowserSender } from '../features/browser/validation'
import { voiceService } from '../voice/service'
import { sendToAllWindows } from './send'
import { windowForEvent } from './window'

const MAX_PCM_BASE64_LENGTH = 8 * 1024 * 1024

function assertUiMainFrame(event: IpcMainInvokeEvent): void {
  assertBrowserSender(event, windowForEvent(event))
}

function broadcastEvent(event: VoiceEvent): void {
  sendToAllWindows('voice:event', event)
}

export function registerVoiceIpc(): void {
  let subscribed = false
  const ensureSubscribed = () => {
    if (subscribed) return
    subscribed = true
    voiceService().subscribe(broadcastEvent)
  }

  ipcMain.handle('voice:status', async (event) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    return voiceService().getStatus()
  })

  ipcMain.handle('voice:update-settings', async (event, rawPatch: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
      throw new Error('Invalid voice settings patch')
    }
    const r = rawPatch as Record<string, unknown>
    const patch: VoiceSettingsPatch = {}
    for (const key of Object.keys(r)) {
      if (key === 'engine') {
        if (!isVoiceEngineId(r.engine)) throw new Error('Invalid voice engine')
        patch.engine = r.engine
      } else if (key === 'language') {
        if (!isVoiceLanguage(r.language)) throw new Error('Invalid voice language')
        patch.language = r.language
      } else if (key === 'pauseMs') {
        if (typeof r.pauseMs !== 'number' || !Number.isFinite(r.pauseMs)) {
          throw new Error('pauseMs must be a finite number')
        }
        patch.pauseMs = clampVoicePauseMs(r.pauseMs)
      } else {
        throw new Error(`Unknown voice setting: ${key}`)
      }
    }
    return voiceService().updateSettings(patch)
  })

  ipcMain.handle('voice:request-mic-permission', async (event) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    return voiceService().requestMicPermission()
  })

  ipcMain.handle('voice:open-privacy-settings', async (event, rawPane: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (rawPane !== undefined && rawPane !== 'microphone' && rawPane !== 'speech') {
      throw new Error('Invalid voice privacy pane')
    }
    await voiceService().openPrivacySettings(rawPane)
  })

  ipcMain.handle('voice:install-qwen', async (event) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    return voiceService().installQwen()
  })

  ipcMain.handle('voice:cancel-install-qwen', async (event) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    return voiceService().cancelInstallQwen()
  })

  ipcMain.handle('voice:remove-qwen', async (event) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    return voiceService().removeQwen()
  })

  ipcMain.handle('voice:warm-qwen', async (event) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    await voiceService().warmQwen()
  })

  ipcMain.handle('voice:transcribe-qwen', async (event, rawInput: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      throw new Error('Invalid transcription request')
    }
    const r = rawInput as Record<string, unknown>
    if (typeof r.pcm16Base64 !== 'string' || r.pcm16Base64.length > MAX_PCM_BASE64_LENGTH) {
      throw new Error('Invalid PCM audio payload')
    }
    if (!isVoiceLanguage(r.language)) {
      throw new Error('Invalid voice language')
    }
    return voiceService().transcribeQwen({
      pcm16Base64: r.pcm16Base64,
      language: r.language,
      preview: Boolean(r.preview)
    })
  })

  ipcMain.handle('voice:start-apple', async (event, rawInput: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      throw new Error('Invalid Apple voice start request')
    }
    const r = rawInput as Record<string, unknown>
    if (typeof r.sessionToken !== 'string' || !r.sessionToken.trim()) {
      throw new Error('sessionToken is required')
    }
    if (!isVoiceLanguage(r.language)) {
      throw new Error('Invalid voice language')
    }
    const pauseMs = typeof r.pauseMs === 'number' ? clampVoicePauseMs(r.pauseMs) : 1300
    await voiceService().startApple({
      sessionToken: r.sessionToken.trim(),
      language: r.language,
      pauseMs
    })
  })

  ipcMain.handle('voice:stop-apple', async (event, sessionToken: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (sessionToken !== undefined && typeof sessionToken !== 'string') {
      throw new Error('sessionToken must be a string')
    }
    await voiceService().stopApple(sessionToken)
  })

  ipcMain.handle('voice:commit-apple-now', async (event, sessionToken: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof sessionToken !== 'string' || !sessionToken.trim()) {
      throw new Error('sessionToken is required')
    }
    voiceService().commitAppleNow(sessionToken.trim())
  })

  ipcMain.handle('voice:discard-apple', async (event, sessionToken: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof sessionToken !== 'string' || !sessionToken.trim()) {
      throw new Error('sessionToken is required')
    }
    voiceService().discardApple(sessionToken.trim())
  })

  ipcMain.handle('voice:set-apple-paused', async (event, sessionToken: unknown, paused: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof sessionToken !== 'string' || !sessionToken.trim() || typeof paused !== 'boolean') {
      throw new Error('Invalid pause parameters')
    }
    voiceService().setApplePaused(sessionToken.trim(), paused)
  })
}
