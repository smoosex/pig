/** CDP requests frames before capture, unlike capturePage's early surface-availability check. */
import type { Debugger, WebContents } from 'electron'
import { withBrowserDebugger } from './browser-debugger'

export interface HiddenCaptureClip {
  x: number
  y: number
  width: number
  height: number
  scale: number
}

export function captureHiddenPage(contents: WebContents, clip?: HiddenCaptureClip): Promise<string> {
  return withBrowserDebugger(contents, api => captureHiddenFrame(api, clip))
}

/** Also usable inside an existing queue operation; never recursively acquire the queue. */
export async function captureHiddenFrame(debuggerApi: Debugger, clip?: HiddenCaptureClip): Promise<string> {
  const result = await debuggerApi.sendCommand('Page.captureScreenshot', {
    format: 'png', fromSurface: true, captureBeyondViewport: false,
    ...(clip ? { clip } : {})
  })
  if (typeof result.data !== 'string' || !result.data) throw new Error('Browser screenshot is empty')
  return result.data
}

/** Minimal 1×1 JPEG request to trigger Chromium's first compositor frame without full-viewport PNG encoding. */
export async function primeHiddenFrame(debuggerApi: Debugger): Promise<void> {
  const result = await debuggerApi.sendCommand('Page.captureScreenshot', {
    format: 'jpeg', quality: 1, fromSurface: true, captureBeyondViewport: false,
    clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 }
  })
  if (typeof result.data !== 'string' || !result.data) throw new Error('Browser frame prime is empty')
}
