/**
 * IPC boundary for Pig Remote Gateway settings, QR pairing, and paired-device management.
 * All endpoints verify the owning Pig UI main frame so untrusted guest views cannot enable remote
 * access, read pairing secrets, or manage trusted mobile devices.
 */
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { RemoteSettingsPatch, RemoteStatus } from '../../shared/remote-protocol'
import { assertBrowserSender } from '../features/browser/validation'
import { remoteGateway } from '../remote/gateway'
import { sendToAllWindows } from './send'
import { windowForEvent } from './window'

function assertUiMainFrame(event: IpcMainInvokeEvent): void {
  assertBrowserSender(event, windowForEvent(event))
}

function broadcastStatus(status: RemoteStatus): void {
  sendToAllWindows('remote:status-changed', status)
}

export function registerRemoteIpc(): void {
  let subscribed = false
  const ensureSubscribed = () => {
    if (subscribed) return
    subscribed = true
    remoteGateway().subscribeStatus(broadcastStatus)
  }

  ipcMain.handle('remote:status', async (event) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    return remoteGateway().getStatus()
  })

  ipcMain.handle('remote:update-settings', async (event, rawPatch: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
      throw new Error('Invalid remote settings patch')
    }
    const r = rawPatch as Record<string, unknown>
    const patch: RemoteSettingsPatch = {}
    for (const key of Object.keys(r)) {
      if (key === 'enabled') {
        if (typeof r.enabled !== 'boolean') throw new Error('enabled must be a boolean')
        patch.enabled = r.enabled
      } else if (key === 'keepAwake') {
        if (typeof r.keepAwake !== 'boolean') throw new Error('keepAwake must be a boolean')
        patch.keepAwake = r.keepAwake
      } else if (key === 'hostName') {
        if (typeof r.hostName !== 'string') throw new Error('hostName must be a string')
        patch.hostName = r.hostName
      } else if (key === 'relayUrl') {
        if (r.relayUrl !== null && typeof r.relayUrl !== 'string') throw new Error('relayUrl must be a string or null')
        patch.relayUrl = r.relayUrl
      } else {
        throw new Error(`Unknown remote setting: ${key}`)
      }
    }
    return remoteGateway().updateSettings(patch)
  })

  ipcMain.handle('remote:create-pairing', async (event) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    return remoteGateway().createPairing()
  })

  ipcMain.handle('remote:cancel-pairing', async (event) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    return remoteGateway().cancelPairing()
  })

  ipcMain.handle('remote:revoke-device', async (event, deviceId: unknown) => {
    assertUiMainFrame(event)
    ensureSubscribed()
    if (typeof deviceId !== 'string' || !deviceId.trim()) {
      throw new Error('deviceId is required')
    }
    return remoteGateway().revokeDevice(deviceId.trim())
  })
}
