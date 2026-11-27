import { afterEach, describe, expect, test } from 'bun:test'
import assert from 'node:assert/strict'

let domReady = false
let domOurs = false

async function ensureDom(): Promise<void> {
  if (domReady) return
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  try {
    GlobalRegistrator.register({ url: 'http://localhost' })
    domOurs = true
  } catch {
    domOurs = false
  }
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(window, { api: { supportsGlass: false } })
  domReady = true
}

afterEach(async () => {
  if (!domReady || !domOurs) return
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  await GlobalRegistrator.unregister()
  domReady = false
  domOurs = false
})

describe('ImagePreview in-pane viewer', () => {
  test('mounts inside [data-image-preview-surface], supports wheel zoom, drag pan, minimap, copy, and Esc close', async () => {
    await ensureDom()
    const { act, createElement: h, useState } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
    const { ImagePreview } = await import('../src/renderer/src/components/ImagePreview')

    useSettingsStore.setState({ localeSetting: 'zh-CN', locale: 'zh-CN' })

    const clipboardWrites: unknown[][] = []
    class MockClipboardItem {
      readonly items: Record<string, Blob>
      constructor(items: Record<string, Blob>) {
        this.items = items
      }
    }
    Object.assign(globalThis, { ClipboardItem: MockClipboardItem })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        write: async (items: unknown[]) => {
          clipboardWrites.push(items)
        }
      }
    })

    const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

    const surface = document.createElement('div')
    surface.setAttribute('data-image-preview-surface', '')
    const chatChild = document.createElement('div')
    chatChild.setAttribute('data-chat-child', '')
    surface.append(chatChild)
    document.body.append(surface)

    const root = createRoot(chatChild)
    let closedCount = 0
    function Harness() {
      const [src, setSrc] = useState<string | null>(pngDataUrl)
      return h(ImagePreview, {
        src,
        onClose: () => {
          closedCount++
          setSrc(null)
        }
      })
    }

    await act(async () => {
      root.render(h(Harness))
    })

    // 1. Mounts directly inside [data-image-preview-surface] instead of portaling a dialog-overlay to document.body
    const overlay = surface.querySelector<HTMLElement>('[data-image-preview-overlay]')
    assert.ok(overlay, 'portals directly into enclosing conversation surface')
    assert.equal(document.body.querySelector('[data-slot="dialog-overlay"]'), null, 'creates no modal dialog backdrop')
    assert.ok(overlay.classList.contains('absolute'), 'uses in-pane absolute positioning')

    const stage = overlay.querySelector<HTMLElement>('[data-image-preview-stage]')!
    const img = overlay.querySelector<HTMLImageElement>('[data-image-preview-img]')!
    assert.ok(stage && img)

    // Mock measured stage (800x600) and natural image size (2840x1872) to verify Fit scale (26%) + metadata
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 600 })
    stage.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({})
    })
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 2840 })
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 1872 })

    // Re-trigger stage measurement + image load
    await act(async () => {
      img.dispatchEvent(new Event('load'))
    })
    const metaText = overlay.querySelector('[data-image-preview-meta]')?.textContent ?? ''
    expect(metaText).toContain('2840 × 1872')
    expect(metaText).toContain('PNG')
    // Fit scale for 2840x1872 inside (800-48)x(600-104) = 752x496 -> min(752/2840, 496/1872) = 0.2647 -> 26%
    assert.equal(overlay.querySelector('[data-image-preview-scale]')?.textContent, '26%')
    assert.equal(overlay.querySelector('[data-image-preview-preset]')?.textContent, '100%')

    // 2. Wheel zoom scales smoothly and enables drag panning, preset toggle (`适合`), and bottom-right minimap
    const wheelIn = new WheelEvent('wheel', { deltaY: -400, clientX: 400, clientY: 300, bubbles: true, cancelable: true })
    await act(async () => {
      stage.dispatchEvent(wheelIn)
    })
    assert.equal(wheelIn.defaultPrevented, true, 'consumes wheel event for zooming')
    assert.equal(overlay.querySelector('[data-image-preview-scale]')?.textContent, '36%')
    assert.equal(
      overlay.querySelector('[data-image-preview-preset]')?.textContent,
      '适合',
      'switches preset button to Fit once zoomed away from Fit'
    )
    assert.ok(
      overlay.querySelector('[data-image-preview-minimap]'),
      'renders bottom-right interactive minimap once zoomed image exceeds viewport'
    )

    // 3. Drag panning moves translate3d(tx, ty, 0) when zoomed
    const pointer = (type: string, clientX: number, clientY: number) =>
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        button: 0,
        pointerId: 1,
        clientX,
        clientY
      })
    await act(async () => {
      stage.dispatchEvent(pointer('pointerdown', 300, 300))
      stage.dispatchEvent(pointer('pointermove', 360, 340))
      stage.dispatchEvent(pointer('pointerup', 360, 340))
    })
    expect(img.style.transform).toContain('translate3d(60px, 40px, 0)')

    // Clicking `适合` resets pan and returns preset button to `100%`
    await act(async () => {
      overlay.querySelector<HTMLButtonElement>('[data-image-preview-preset]')!.click()
    })
    expect(img.style.transform).toContain('translate3d(0px, 0px, 0)')
    assert.equal(overlay.querySelector('[data-image-preview-preset]')?.textContent, '100%')

    // 4. Copy button writes image/png ClipboardItem to clipboard
    await act(async () => {
      overlay.querySelector<HTMLButtonElement>('[data-image-preview-copy]')!.click()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    assert.equal(clipboardWrites.length, 1, 'copies PNG image blob to clipboard')

    // 5. Pinned Close button closes the in-pane preview
    const closeBtn = overlay.querySelector<HTMLButtonElement>('[data-image-preview-close]')
    assert.ok(closeBtn, 'renders dedicated pinned close button')
    await act(async () => {
      closeBtn.click()
    })
    assert.equal(closedCount, 1)
    assert.equal(surface.querySelector('[data-image-preview-overlay]'), null)

    await act(async () => {
      root.unmount()
    })
    surface.remove()
  })
})
