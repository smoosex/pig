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

  test('sets crossOrigin="anonymous" only for pig schemes, reads size via fetch, and converts fetched non-PNG blobs without taint', async () => {
    await ensureDom()
    const { act, createElement: h } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
    const { ImagePreview } = await import('../src/renderer/src/components/ImagePreview')

    useSettingsStore.setState({ localeSetting: 'zh-CN', locale: 'zh-CN' })

    const clipboardWrites: Array<{ items: Record<string, Blob> }> = []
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
        write: async (items: Array<{ items: Record<string, Blob> }>) => {
          clipboardWrites.push(...items)
        }
      }
    })

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 5, 6, 7, 8])
    const originalFetch = globalThis.fetch
    const originalCreateObjectURL = URL.createObjectURL
    const originalRevokeObjectURL = URL.revokeObjectURL
    const originalImage = globalThis.Image
    const originalCreateElement = document.createElement.bind(document)
    const revokedUrls: string[] = []

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === 'pig-image://kanban/pic.png') {
        return new Response(pngBytes, { headers: { 'content-type': 'image/png' } })
      }
      if (url === 'https://example.com/photo.jpg') {
        return new Response(jpegBytes, { headers: { 'content-type': 'image/jpeg' } })
      }
      return new Response(null, { status: 404 })
    }) as typeof fetch

    URL.createObjectURL = () => 'blob:converted-test'
    URL.revokeObjectURL = (url: string) => {
      revokedUrls.push(url)
    }

    class FakeDecodedImage {
      naturalWidth = 64
      naturalHeight = 48
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      private _src = ''
      get src() {
        return this._src
      }
      set src(value: string) {
        this._src = value
        queueMicrotask(() => this.onload?.())
      }
    }
    Object.assign(globalThis, { Image: FakeDecodedImage })

    // Simulate a tainted canvas on the external <img> (no crossOrigin), while same-origin blob Image succeeds.
    document.createElement = ((tagName: string, options?: ElementCreationOptions) => {
      const el = originalCreateElement(tagName, options)
      if (tagName.toLowerCase() === 'canvas') {
        let drawnSource: unknown = null
        Object.assign(el, {
          getContext: () => ({
            drawImage: (source: unknown) => {
              drawnSource = source
            }
          }),
          toBlob: (callback: (blob: Blob | null) => void, type?: string) => {
            if (!(drawnSource instanceof FakeDecodedImage)) {
              throw new DOMException(
                "Failed to execute 'toBlob' on 'HTMLCanvasElement': Tainted canvases may not be exported.",
                'SecurityError'
              )
            }
            callback(new Blob([pngBytes], { type: type ?? 'image/png' }))
          }
        })
      }
      return el
    }) as typeof document.createElement

    const surface = document.createElement('div')
    surface.setAttribute('data-image-preview-surface', '')
    const host = document.createElement('div')
    surface.append(host)
    document.body.append(surface)
    const root = createRoot(host)

    try {
      // 1. Custom pig-image scheme: sets crossOrigin="anonymous", shows fetched byte size, and copies PNG directly
      await act(async () => {
        root.render(h(ImagePreview, { src: 'pig-image://kanban/pic.png', onClose: () => {} }))
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
      const pigImg = surface.querySelector<HTMLImageElement>('[data-image-preview-img]')!
      assert.equal(pigImg.getAttribute('crossorigin'), 'anonymous')
      expect(surface.querySelector('[data-image-preview-meta]')?.textContent ?? '').toContain('8 B')

      await act(async () => {
        surface.querySelector<HTMLButtonElement>('[data-image-preview-copy]')!.click()
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
      assert.equal(clipboardWrites.length, 1)
      assert.equal(clipboardWrites[0].items['image/png'].type, 'image/png')
      assert.equal(clipboardWrites[0].items['image/png'].size, pngBytes.byteLength)

      // 2. External https URL: omits crossOrigin, and falls back to object-URL conversion when preview img taints canvas
      await act(async () => {
        root.render(h(ImagePreview, { src: 'https://example.com/photo.jpg', onClose: () => {} }))
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
      const extImg = surface.querySelector<HTMLImageElement>('[data-image-preview-img]')!
      assert.equal(extImg.getAttribute('crossorigin'), null)
      Object.defineProperty(extImg, 'naturalWidth', { configurable: true, value: 64 })
      Object.defineProperty(extImg, 'naturalHeight', { configurable: true, value: 48 })

      await act(async () => {
        surface.querySelector<HTMLButtonElement>('[data-image-preview-copy]')!.click()
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
      assert.equal(clipboardWrites.length, 2)
      assert.equal(clipboardWrites[1].items['image/png'].type, 'image/png')
      assert.deepEqual(revokedUrls, ['blob:converted-test'])
    } finally {
      globalThis.fetch = originalFetch
      URL.createObjectURL = originalCreateObjectURL
      URL.revokeObjectURL = originalRevokeObjectURL
      Object.assign(globalThis, { Image: originalImage })
      document.createElement = originalCreateElement
      await act(async () => {
        root.unmount()
      })
      surface.remove()
    }
  })

  test('UserMessageImages caps collage at 6 tiles with +N pill and ImagePreview flips across all images', async () => {
    await ensureDom()
    const { act, createElement: h, useState } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
    const { UserMessageImages } = await import('../src/renderer/src/components/UserMessageImages')
    const { ImagePreview } = await import('../src/renderer/src/components/ImagePreview')

    useSettingsStore.setState({ localeSetting: 'zh-CN', locale: 'zh-CN' })

    const makeImg = (n: number) => `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==#${n}`
    const tenImages = Array.from({ length: 10 }, (_, idx) => ({ key: idx, src: makeImg(idx) }))
    const srcs = tenImages.map((item) => item.src)

    const surface = document.createElement('div')
    surface.setAttribute('data-image-preview-surface', '')
    const host = document.createElement('div')
    surface.append(host)
    document.body.append(surface)
    const root = createRoot(host)

    function Harness() {
      const [previewIndex, setPreviewIndex] = useState<number | null>(null)
      return h(
        'div',
        null,
        h(UserMessageImages, {
          images: tenImages,
          attachedToText: true,
          onSelect: (index: number) => setPreviewIndex(index)
        }),
        h(ImagePreview, {
          src: previewIndex !== null ? srcs[previewIndex] : null,
          images: srcs,
          initialIndex: previewIndex ?? 0,
          onClose: () => setPreviewIndex(null)
        })
      )
    }

    try {
      await act(async () => {
        root.render(h(Harness))
      })

      const galleryEl = host.querySelector<HTMLElement>('[data-user-images]')!
      assert.ok(galleryEl, 'renders glass-framed user image gallery')
      assert.ok(galleryEl.className.includes('rounded-t-2xl') && galleryEl.className.includes('rounded-b-sm'), 'links bottom corners with tight seam radius when attached above text')
      assert.equal(galleryEl.querySelectorAll('[data-user-image-tile]').length, 6, 'caps visible collage tiles at 6')
      assert.equal(galleryEl.querySelector('[data-user-images-overflow]')?.textContent, '+4', 'renders +4 overflow pill on the 6th tile')

      // Click the 6th tile (index 5) -> opens ImagePreview at 6 / 10, then navigate into hidden image 7 / 10 via Next button and ArrowRight.
      await act(async () => {
        galleryEl.querySelector<HTMLButtonElement>('[data-user-image-tile="5"]')!.click()
      })
      assert.equal(surface.querySelector('[data-image-preview-counter]')?.textContent, '6 / 10')
      assert.equal(surface.querySelector<HTMLImageElement>('[data-image-preview-img]')?.getAttribute('src'), srcs[5])

      await act(async () => {
        surface.querySelector<HTMLButtonElement>('[data-image-preview-next]')!.click()
      })
      assert.equal(surface.querySelector('[data-image-preview-counter]')?.textContent, '7 / 10')
      assert.equal(surface.querySelector<HTMLImageElement>('[data-image-preview-img]')?.getAttribute('src'), srcs[6])

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
      })
      assert.equal(surface.querySelector('[data-image-preview-counter]')?.textContent, '6 / 10')
    } finally {
      await act(async () => {
        root.unmount()
      })
      surface.remove()
    }
  })

  test('UserBubble constrains text bubble to the paired image width without affecting text-only messages', async () => {
    await ensureDom()
    const { act, createElement: h } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
    const { UserBubble } = await import('../src/renderer/src/components/turn/TurnMessages')

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    try {
      const renderCaption = (text: string, imageCount = 1) => act(async () => {
        root.render(
          h(
            TooltipProvider,
            null,
            h(UserBubble, {
              message: {
                role: 'user',
                timestamp: 1000,
                content: [
                  ...Array.from({ length: imageCount }, () => ({
                    type: 'image' as const,
                    mimeType: 'image/png',
                    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
                  })),
                  { type: 'text', text }
                ]
              }
            })
          )
        )
      })
      await renderCaption('请检查这个页面')

      const stack = host.querySelector<HTMLElement>('[data-user-media-stack]')
      assert.ok(stack, 'wraps paired images and text in a shared media stack')
      assert.ok(stack.querySelector('[data-user-images]'), 'keeps UserMessageImages inside the stack')
      const pairedBubble = stack.querySelector<HTMLElement>('[data-slot="bubble"]')
      assert.ok(pairedBubble, 'keeps paired text bubble inside the stack')
      const pairedClasses = pairedBubble.className.split(/\s+/)
      assert.ok(pairedClasses.includes('w-0') && pairedClasses.includes('min-w-full'), 'bubble fills stack width without contributing intrinsic max-content width')
      const pairedBubbleContent = pairedBubble.querySelector<HTMLElement>('[data-slot="bubble-content"]')!
      assert.ok(
        pairedBubbleContent.className.includes('rounded-t-sm') && pairedBubbleContent.className.includes('rounded-b-2xl'),
        'uses tight top seam radius paired with the image bottom edge'
      )
      assert.equal(stack.querySelector('[data-slot="user-message-actions"]'), null, 'keeps action bar outside the media stack')
      const grid = stack.querySelector<HTMLElement>('[data-user-images] > div')!
      assert.ok(grid.classList.contains('max-w-80'), 'short captions keep the compact image')
      await renderCaption('文'.repeat(200))
      assert.equal(grid.style.width, '30rem')
      assert.ok(grid.classList.contains('max-w-full'), 'narrow panes still constrain the gallery')
      await renderCaption('文'.repeat(600))
      assert.equal(grid.style.width, '40rem')
      const image = grid.querySelector('img')!
      assert.ok(image.classList.contains('w-full') && image.classList.contains('h-auto'))
      assert.doesNotMatch(image.className, /\bmax-h-/, 'a height cap would leave gutters beside the scaled image')

      await renderCaption('文'.repeat(600), 6)
      assert.equal(grid.style.width, '40rem')
      assert.ok(grid.classList.contains('grid-cols-3'))
      const tiles = grid.querySelectorAll('[data-user-image-tile]')
      assert.equal(tiles.length, 6)
      for (const tile of tiles) {
        assert.doesNotMatch(tile.className, /aspect-\[/)
        assert.ok(tile.querySelector('img')?.classList.contains('h-auto'))
      }

      await act(async () => {
        root.render(
          h(
            TooltipProvider,
            null,
            h(UserBubble, {
              message: {
                role: 'user',
                timestamp: 1000,
                content: 'text only prompt'
              }
            })
          )
        )
      })

      assert.equal(host.querySelector('[data-user-media-stack]'), null, 'does not wrap text-only bubble in media stack')
      const textOnlyBubble = host.querySelector<HTMLElement>('[data-slot="bubble"]')!
      const textOnlyClasses = textOnlyBubble.className.split(/\s+/)
      assert.ok(textOnlyClasses.includes('w-fit') && !textOnlyClasses.includes('w-0'), 'text-only bubble keeps intrinsic fit width')
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })

  test('Answer scopes left/right image gallery strictly to images inside the same message', async () => {
    await ensureDom()
    const { act, createElement: h } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
    const { Answer } = await import('../src/renderer/src/components/turn/TurnMessages')

    const surface = document.createElement('div')
    surface.setAttribute('data-image-preview-surface', '')
    document.body.append(surface)
    const root = createRoot(surface)

    const imgA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const imgB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
    const imgC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const otherMsgImg = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='

    try {
      await act(async () => {
        root.render(
          h(
            TooltipProvider,
            null,
            h(Answer, {
              blocks: [
                { type: 'text', text: `![first](${imgA})\n\n![second](${imgB})` },
                { type: 'image', image: { type: 'image', mimeType: 'image/png', data: imgC.split(',')[1]! } }
              ]
            }),
            h(Answer, {
              blocks: [{ type: 'text', text: `![other](${otherMsgImg})` }]
            })
          )
        )
      })

      const imgs = [...surface.querySelectorAll<HTMLImageElement>('img[data-gallery-image-src]')]
      assert.equal(imgs.length, 4)

      await act(async () => {
        imgs[0]!.click()
      })
      assert.equal(surface.querySelector('[data-image-preview-counter]')?.textContent, '1 / 3')
      assert.equal(surface.querySelector<HTMLImageElement>('[data-image-preview-img]')?.getAttribute('src'), imgA)

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      })
      assert.equal(surface.querySelector('[data-image-preview-counter]')?.textContent, '2 / 3')
      assert.equal(surface.querySelector<HTMLImageElement>('[data-image-preview-img]')?.getAttribute('src'), imgB)

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      })
      assert.equal(surface.querySelector('[data-image-preview-counter]')?.textContent, '3 / 3')
      assert.equal(surface.querySelector<HTMLImageElement>('[data-image-preview-img]')?.getAttribute('src'), imgC)
    } finally {
      await act(async () => {
        root.unmount()
      })
      surface.remove()
    }
  })

  test('KanbanIssueDialog switches across all images attached to the same issue with left/right navigation', async () => {
    await ensureDom()
    const { act, createElement: h } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
    const { kanbanImageUrl } = await import('../src/shared/kanban')
    const { useKanbanStore } = await import('../src/renderer/src/stores/kanban')
    const { KanbanIssueDialog } = await import('../src/renderer/src/components/kanban/KanbanIssueDialog')

    const img1 = kanbanImageUrl('img-1')
    const img2 = kanbanImageUrl('img-2')
    useKanbanStore.setState({
      items: [
        {
          id: 'issue-1',
          number: 42,
          title: 'Multi-image issue',
          description: '',
          status: 'todo',
          priority: 'none',
          labels: [],
          projectCwd: null,
          images: [
            { id: 'img-1', mimeType: 'image/png', size: 128, name: 'issue-1.png' },
            { id: 'img-2', mimeType: 'image/png', size: 256, name: 'issue-2.png' }
          ],
          linkedSessions: [],
          linkedBotTaskIds: [],
          sortOrder: 0,
          createdAt: 1000,
          updatedAt: 1000,
          completedAt: null
        }
      ],
      dialog: { mode: 'edit', number: 42 }
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    try {
      await act(async () => {
        root.render(h(TooltipProvider, null, h(KanbanIssueDialog)))
      })

      const thumbs = [...document.body.querySelectorAll<HTMLButtonElement>('button.cursor-zoom-in')]
      assert.equal(thumbs.length, 2, 'renders both issue image thumbnails')

      await act(async () => {
        thumbs[1]!.click()
      })

      const previewDialog = document.body.querySelector<HTMLElement>('[data-kanban-image-preview-dialog]')
      assert.ok(previewDialog, 'opens kanban image preview dialog')
      assert.equal(previewDialog.querySelector('[data-image-preview-counter]')?.textContent, '2 / 2')
      assert.equal(previewDialog.querySelector<HTMLImageElement>('[data-image-preview-img]')?.getAttribute('src'), img2)

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
      })
      assert.equal(previewDialog.querySelector('[data-image-preview-counter]')?.textContent, '1 / 2')
      assert.equal(previewDialog.querySelector<HTMLImageElement>('[data-image-preview-img]')?.getAttribute('src'), img1)
    } finally {
      await act(async () => {
        useKanbanStore.setState({ dialog: null })
        root.unmount()
      })
      host.remove()
    }
  })

  test('ImagePreview top-right bar shows compact open/reveal/save-as split pill for file-backed images and save-as for data URLs', async () => {
    await ensureDom()
    const { act, createElement: h } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { ImagePreview } = await import('../src/renderer/src/components/ImagePreview')

    const { api } = await import('../src/renderer/src/ipc/api')
    const openedExternally: string[] = []
    const savedPayloads: Array<{ url?: string; bytes?: Uint8Array; suggestedName?: string }> = []
    const mutableApi = api as unknown as Record<string, unknown>
    const prevOpen = mutableApi.openPreviewImageExternally
    const prevReveal = mutableApi.revealPreviewImageExternally
    const prevSave = mutableApi.savePreviewImageAs
    mutableApi.openPreviewImageExternally = async (url: string) => {
      openedExternally.push(url)
    }
    mutableApi.revealPreviewImageExternally = async () => {}
    mutableApi.savePreviewImageAs = async (payload: { url?: string; bytes?: Uint8Array; suggestedName?: string }) => {
      savedPayloads.push(payload)
      return { saved: true, path: '/tmp/saved.png' }
    }

    const surface = document.createElement('div')
    surface.setAttribute('data-image-preview-surface', '')
    document.body.append(surface)
    const root = createRoot(surface)

    try {
      const localUrl = 'pig-file://local/%2Ftmp%2Fwallpaper.png'
      await act(async () => {
        root.render(h(ImagePreview, { src: localUrl, onClose: () => {} }))
      })

      const openDefaultBtn = surface.querySelector<HTMLButtonElement>('[data-image-preview-open-default]')
      const openMenuBtn = surface.querySelector<HTMLButtonElement>('[data-image-preview-open-menu]')
      const copyBtn = surface.querySelector<HTMLButtonElement>('[data-image-preview-copy]')
      const closeBtn = surface.querySelector<HTMLButtonElement>('[data-image-preview-close]')
      assert.ok(openDefaultBtn && openMenuBtn, 'renders FileView-style split open/menu pill for file-backed image')
      assert.ok(copyBtn?.className.includes('size-6') && closeBtn?.className.includes('size-6'), 'uses compact size-6 controls')

      await act(async () => {
        openDefaultBtn.click()
      })
      assert.deepEqual(openedExternally, [localUrl])

      const dataUrl =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
      await act(async () => {
        root.render(h(ImagePreview, { src: dataUrl, onClose: () => {} }))
      })

      assert.equal(surface.querySelector('[data-image-preview-open-default]'), null, 'omits external file open for embedded data URL')
      const saveAsBtn = surface.querySelector<HTMLButtonElement>('[data-image-preview-save-as]')
      assert.ok(saveAsBtn, 'renders direct Save As button for embedded data URL')
      await act(async () => {
        saveAsBtn.click()
      })
      assert.equal(savedPayloads.length, 1)
      assert.ok(savedPayloads[0]?.bytes instanceof Uint8Array && savedPayloads[0].bytes.byteLength > 0)
      assert.equal(savedPayloads[0]?.suggestedName, 'image.png')
    } finally {
      mutableApi.openPreviewImageExternally = prevOpen
      mutableApi.revealPreviewImageExternally = prevReveal
      mutableApi.savePreviewImageAs = prevSave
      await act(async () => {
        root.unmount()
      })
      surface.remove()
    }
  })

  test('switching gallery images never reuses prior dimensions/zoom and keeps cached images at exact fit scale on frame 1', async () => {
    await ensureDom()
    const { act, createElement: h } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { ImagePreview } = await import('../src/renderer/src/components/ImagePreview')

    const imgA = 'pig-image://kanban/a.png'
    const imgB = 'pig-image://kanban/b.png'
    const originalFetch = globalThis.fetch
    const originalImage = globalThis.Image

    // Keep preload Image instances inert until we explicitly test uncached vs cached switching.
    class InertImage {
      naturalWidth = 0
      naturalHeight = 0
      crossOrigin: string | null = null
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      src = ''
    }
    globalThis.fetch = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch
    Object.assign(globalThis, { Image: InertImage })

    const surface = document.createElement('div')
    surface.setAttribute('data-image-preview-surface', '')
    document.body.append(surface)
    const root = createRoot(surface)

    try {
      await act(async () => {
        root.render(h(ImagePreview, { src: imgA, images: [imgA, imgB], initialIndex: 0, onClose: () => {} }))
      })

      const overlay = surface.querySelector<HTMLElement>('[data-image-preview-overlay]')!
      const stage = overlay.querySelector<HTMLElement>('[data-image-preview-stage]')!
      Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 800 })
      Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 600 })
      stage.getBoundingClientRect = () => ({
        left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({})
      })

      const firstImg = overlay.querySelector<HTMLImageElement>('[data-image-preview-img]')!
      Object.defineProperty(firstImg, 'naturalWidth', { configurable: true, value: 2000 })
      Object.defineProperty(firstImg, 'naturalHeight', { configurable: true, value: 1000 })
      await act(async () => {
        firstImg.dispatchEvent(new Event('load'))
      })
      // 752 / 2000 = 0.376 -> 38%
      assert.equal(overlay.querySelector('[data-image-preview-scale]')?.textContent, '38%')

      // Zoom Image A to 100% before switching to Image B
      await act(async () => {
        overlay.querySelector<HTMLButtonElement>('[data-image-preview-preset]')!.click()
      })
      assert.equal(overlay.querySelector('[data-image-preview-scale]')?.textContent, '100%')

      // Switch to uncached Image B: must drop Image A's width/height and zoom synchronously on frame 1,
      // using the symmetric calc fallback that matches fitScale's 48px / 104px margins.
      await act(async () => {
        overlay.querySelector<HTMLButtonElement>('[data-image-preview-next]')!.click()
      })
      const secondImg = overlay.querySelector<HTMLImageElement>('[data-image-preview-img]')!
      assert.equal(secondImg.getAttribute('src'), imgB)
      assert.equal(secondImg.style.width, '')
      assert.equal(secondImg.style.height, '')
      assert.equal(secondImg.style.transform, 'translate3d(0px, 0px, 0) scale(1)')
      assert.ok(secondImg.className.includes('max-h-[calc(100%-104px)]'))
      assert.ok(secondImg.className.includes('max-w-[calc(100%-48px)]'))

      // Load Image B (1000x2000 -> fitScale = 496/2000 = 25%)
      Object.defineProperty(secondImg, 'naturalWidth', { configurable: true, value: 1000 })
      Object.defineProperty(secondImg, 'naturalHeight', { configurable: true, value: 2000 })
      await act(async () => {
        secondImg.dispatchEvent(new Event('load'))
      })
      assert.equal(overlay.querySelector('[data-image-preview-scale]')?.textContent, '25%')

      // Switch back to cached Image A: must hit cached natural dimensions on frame 1 with NO 100% flash!
      await act(async () => {
        overlay.querySelector<HTMLButtonElement>('[data-image-preview-prev]')!.click()
      })
      const backImg = overlay.querySelector<HTMLImageElement>('[data-image-preview-img]')!
      assert.equal(backImg.getAttribute('src'), imgA)
      assert.equal(backImg.style.width, '2000px')
      assert.equal(backImg.style.height, '1000px')
      assert.equal(overlay.querySelector('[data-image-preview-scale]')?.textContent, '38%')
    } finally {
      globalThis.fetch = originalFetch
      Object.assign(globalThis, { Image: originalImage })
      await act(async () => {
        root.unmount()
      })
      surface.remove()
    }
  })

  test('sent and returned message images support right-click context menu copy', async () => {
    await ensureDom()
    const { act, createElement: h } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
    const { UserMessageImages } = await import('../src/renderer/src/components/UserMessageImages')
    const { Answer } = await import('../src/renderer/src/components/turn/TurnMessages')

    useSettingsStore.setState({ localeSetting: 'zh-CN', locale: 'zh-CN' })

    const clipboardWrites: Array<{ items: Record<string, Blob> }> = []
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
        write: async (items: Array<{ items: Record<string, Blob> }>) => {
          clipboardWrites.push(...items)
        }
      }
    })

    const sentPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const answerBlockB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const markdownPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    const rightClickAndCopy = async (target: Element) => {
      await act(async () => {
        target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
      })
      const item = document.body.querySelector<HTMLElement>('[data-image-context-copy]')
      assert.ok(item, 'opens right-click context menu with Copy image item')
      assert.equal(item.textContent?.trim(), '复制图片')
      await act(async () => {
        item.click()
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
    }

    try {
      await act(async () => {
        root.render(
          h(
            'div',
            null,
            h(UserMessageImages, {
              images: [{ key: 'u1', src: sentPng }],
              attachedToText: false,
              onSelect: () => {}
            }),
            h(Answer, {
              blocks: [
                { type: 'text', text: `![reply](${markdownPng})` },
                { type: 'image', image: { type: 'image', mimeType: 'image/png', data: answerBlockB64 } }
              ]
            })
          )
        )
      })

      // 1. Sent user image tile
      const userTile = host.querySelector<HTMLElement>('[data-user-image-tile="0"]')
      assert.ok(userTile)
      await rightClickAndCopy(userTile)
      assert.equal(clipboardWrites.length, 1)
      assert.equal(clipboardWrites[0]!.items['image/png']!.type, 'image/png')

      // 2. Returned inline Markdown image & returned image block
      const replyImages = [...host.querySelectorAll<HTMLImageElement>('img[data-gallery-image-src]')]
      assert.equal(replyImages.length, 2)
      await rightClickAndCopy(replyImages[0]!)
      assert.equal(clipboardWrites.length, 2)
      await rightClickAndCopy(replyImages[1]!)
      assert.equal(clipboardWrites.length, 3)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })
})
