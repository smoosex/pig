/** Isolated guest picker and DevTools resize edge; DOM references stay in the guest. */
import { ipcRenderer } from 'electron'
import {
  BROWSER_PICKER_CHANNEL, BROWSER_SELECTION_CHANNEL, BROWSER_PICKER_CANCEL_CHANNEL, BROWSER_DEVTOOLS_PAGE_EDGE_CHANNEL, BROWSER_DEVTOOLS_PAGE_EDGE_STATE_CHANNEL,
  BROWSER_MARKER_REMOVE_CHANNEL, BROWSER_MARKER_UPDATE_CHANNEL,
  BROWSER_AGENT_OVERLAY_CHANNEL, BROWSER_AGENT_TAKEOVER_CHANNEL,
  type BrowserAgentOverlayState, type BrowserElement, type BrowserMarker, type BrowserPickerOptions
} from '../shared/browser'

const MAX_SELECTOR = 1024
const STYLE_KEYS = [
  'display', 'position', 'width', 'height', 'margin', 'padding', 'gap',
  'flex-direction', 'align-items', 'justify-content', 'grid-template-columns',
  'font-family', 'font-size', 'font-weight', 'line-height', 'text-align',
  'color', 'background-color', 'border-color', 'border-width', 'border-radius'
] as const
const OMIT_TEXT = 'input, textarea, select, script, style, noscript, [contenteditable]:not([contenteditable="false"])'

function limited(value: string, length: number): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, length)
}

export function elementSelector(element: Element): string {
  const document = element.ownerDocument
  const parts: string[] = []
  for (let node: Element | null = element; node; node = node.parentElement) {
    const tag = node.localName
    if (!/^[a-zA-Z][\w-]*$/.test(tag)) return ''
    const id = node.getAttribute('id')
    if (id && id.length <= 128 && /^[a-zA-Z_][\w-]*$/.test(id)) {
      const anchor = `#${id}`
      const selector = [anchor, ...parts].join(' > ')
      if (selector.length <= MAX_SELECTOR && document.querySelectorAll(anchor).length === 1) return selector
    }
    let index = 1
    for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (sibling.localName === tag) index++
    }
    parts.unshift(`${tag}:nth-of-type(${index})`)
    const selector = parts.join(' > ')
    // Never truncate CSS mid-token; an empty selector is safer than a misleading one.
    if (selector.length > MAX_SELECTOR) return ''
    if (document.querySelectorAll(selector).length === 1) return selector
  }
  return ''
}

function safeText(element: Element): string {
  if (element.closest(OMIT_TEXT)) return ''
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      return node.nodeType === Node.ELEMENT_NODE && (node as Element).matches(OMIT_TEXT)
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    }
  })
  let text = ''
  let count = 0
  for (let node = walker.nextNode(); node && count++ < 512 && text.length < 1000; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) text += ` ${node.nodeValue?.slice(0, 500) ?? ''}`
  }
  return limited(text, 500)
}

export function collectBrowserElement(element: Element): BrowserElement {
  const rect = element.getBoundingClientRect()
  const computed = element.ownerDocument.defaultView!.getComputedStyle(element)
  const styles: Record<string, string> = {}
  for (const key of STYLE_KEYS) styles[key] = limited(computed.getPropertyValue(key), 200)
  const sensitive = !!element.closest('input[type="password" i], [contenteditable]:not([contenteditable="false"])')
  const text = sensitive ? '' : safeText(element)
  return {
    selector: elementSelector(element), tagName: limited(element.localName, 64),
    role: limited(element.getAttribute('role') ?? '', 64),
    name: sensitive ? '' : limited(element.getAttribute('aria-label') ?? text, 160), text,
    bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, styles
  }
}

/** Prefer below the anchor, then above; clamp even in narrow/zoomed visual viewports. */
export function pickerPosition(
  anchor: { x: number; y: number; height: number },
  panel: { width: number; height: number },
  viewport: { x: number; y: number; width: number; height: number }
): { left: number; top: number } {
  const clamp = (value: number, start: number, size: number, extent: number): number =>
    Math.max(start + 8, Math.min(value, start + extent - size - 8))
  const below = anchor.y + anchor.height + 8
  return {
    left: clamp(anchor.x, viewport.x, panel.width, viewport.width),
    top: clamp(below + panel.height <= viewport.y + viewport.height - 8 ? below : anchor.y - panel.height - 8,
      viewport.y, panel.height, viewport.height)
  }
}

function installPicker(): void {
  let documentId: string | null = null
  let active = false
  let markers: BrowserMarker[] = []
  let options: BrowserPickerOptions | undefined
  let hovered: Element | null = null
  let editing: Element | null = null
  let host: HTMLElement | null = null
  let resizeEdge: HTMLElement | null = null
  let resizeEdgeHeight = 0
  let resizeEdgeBlocked = false
  let modalObserver: MutationObserver | null = null
  let shadow: ShadowRoot | null = null
  let outline: HTMLElement | null = null
  let selectorLabel: HTMLElement | null = null
  let editor: HTMLElement | null = null
  let textarea: HTMLTextAreaElement | null = null
  let preview: HTMLElement | null = null
  let previewId: string | null = null
  let pinnedPreview = false
  let composing = false
  let frame: number | null = null
  let mutations: MutationObserver | null = null
  let resize: ResizeObserver | null = null
  let disposed = false
  let agentHost: HTMLElement | null = null
  let agentShadow: ShadowRoot | null = null
  let agentStage: HTMLElement | null = null
  let agentTargetBox: HTMLElement | null = null
  let agentCursor: HTMLElement | null = null
  let agentCursorTag: HTMLElement | null = null
  let agentRipple: HTMLElement | null = null
  let agentDock: HTMLElement | null = null
  let agentDockTitle: HTMLElement | null = null
  let agentDockSub: HTMLElement | null = null
  let agentToggleBtn: HTMLButtonElement | null = null
  let agentStopBtn: HTMLButtonElement | null = null
  let agentState: BrowserAgentOverlayState | null = null
  let agentLastPulseSeq = 0
  let agentDockOffset = { x: 0, y: 0 }
  let agentTargetTimer: ReturnType<typeof setTimeout> | null = null
  const pins = new Map<string, HTMLButtonElement>()
  const markerElements = new Map<string, Element | null>()
  const observed = new Set<Element>()
  const blockedEvents = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu']
  const labels = (): BrowserPickerOptions['labels'] => options?.labels ?? {
    comment: 'Comment (optional)', add: 'Add', cancel: 'Cancel', remove: 'Delete', update: 'Update'
  }

  function closeEditor(): void {
    editing = null
    composing = false
    editor?.remove()
    editor = textarea = null
    schedule()
  }

  function closePreview(): void {
    preview?.remove()
    preview = null
    previewId = null
    pinnedPreview = false
  }

  function cancel(): void {
    const wasActive = active
    active = false
    hovered = null
    closeEditor()
    closePreview()
    if (wasActive && documentId) ipcRenderer.send(BROWSER_PICKER_CANCEL_CHANNEL, { documentId })
  }

  function reset(): void {
    active = false
    hovered = null
    closeEditor()
    closePreview()
    documentId = null
    resizeEdgeBlocked = false
    markers = []
    mutations?.disconnect()
    resize?.disconnect()
    mutations = resize = null
    observed.clear()
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
    host?.remove()
    host = outline = selectorLabel = null
    shadow = null
    pins.clear()
    markerElements.clear()
    document.removeEventListener('DOMContentLoaded', mount)
  }

  function viewport(): { x: number; y: number; width: number; height: number } {
    const v = window.visualViewport
    return { x: v?.offsetLeft ?? 0, y: v?.offsetTop ?? 0, width: v?.width ?? innerWidth, height: v?.height ?? innerHeight }
  }

  function position(panel: HTMLElement, rect: DOMRect): void {
    const v = viewport()
    panel.style.maxWidth = `${Math.max(0, v.width - 16)}px`
    panel.style.maxHeight = `${Math.max(0, v.height - 16)}px`
    const size = panel.getBoundingClientRect()
    const point = pickerPosition(rect, size, v)
    panel.style.left = `${point.left}px`
    panel.style.top = `${point.top}px`
  }

  function resolve(marker: BrowserMarker): Element | null {
    if (marker.documentId !== documentId || !marker.selector || marker.selector.length > MAX_SELECTOR) return null
    if (!markerElements.has(marker.id)) {
      // A malformed/stale selector is untrusted page evidence; it must never break the overlay.
      let element: Element | null = null
      try { element = document.querySelector(marker.selector) } catch (error) {
        if (!(error instanceof DOMException) || error.name !== 'SyntaxError') throw error
      }
      markerElements.set(marker.id, element)
    }
    return markerElements.get(marker.id) ?? null
  }

  function visible(element: Element): DOMRect | null {
    if (!element.isConnected || element === host) return null
    const rect = element.getBoundingClientRect()
    const v = viewport()
    const visibility = getComputedStyle(element).visibility
    if (visibility === 'hidden' || visibility === 'collapse') return null
    return rect.width > 0 && rect.height > 0 && rect.right > v.x && rect.bottom > v.y &&
      rect.left < v.x + v.width && rect.top < v.y + v.height ? rect : null
  }

  function draw(): void {
    frame = null
    if (!host || !documentId) return
    if (!host.isConnected) { cancel(); reset(); return }
    if (editing && !editing.isConnected) closeEditor()
    if (hovered && !hovered.isConnected) hovered = null
    const target = editing ?? (active ? hovered : null)
    const rect = target && visible(target)
    if (outline && selectorLabel) {
      outline.style.display = selectorLabel.style.display = rect ? 'block' : 'none'
      if (rect && target) {
        Object.assign(outline.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` })
        selectorLabel.textContent = elementSelector(target)
        const v = viewport()
        const size = selectorLabel.getBoundingClientRect()
        const point = pickerPosition({ x: rect.x, y: rect.y - size.height - 16, height: 0 }, size, v)
        selectorLabel.style.left = `${point.left}px`
        selectorLabel.style.top = `${point.top}px`
      }
    }
    if (editor) {
      editor.style.display = rect ? 'block' : 'none'
      if (rect) position(editor, rect)
    }
    const nextObserved = new Set<Element>()
    if (target) nextObserved.add(target)
    const liveIds = new Set<string>()
    const occurrences = new Map<Element, number>()
    for (const marker of markers) {
      if (marker.documentId !== documentId) continue
      liveIds.add(marker.id)
      let pin = pins.get(marker.id)
      if (!pin) {
        pin = button('', () => showPreview(marker.id, true))
        pin.className = 'pin'
        pin.dataset.markerId = marker.id
        pin.addEventListener('pointerenter', () => { if (!pinnedPreview) showPreview(marker.id, false) })
        pin.addEventListener('pointerleave', () => { if (!pinnedPreview) closePreview() })
        shadow!.append(pin)
        pins.set(marker.id, pin)
      }
      pin.textContent = String(marker.ordinal)
      pin.setAttribute('aria-label', `${marker.ordinal}: ${marker.comment}`)
      const element = resolve(marker)
      const box = element && visible(element)
      pin.style.display = box ? 'block' : 'none'
      if (element) nextObserved.add(element)
      if (box && element) {
        const offset = occurrences.get(element) ?? 0
        occurrences.set(element, offset + 1)
        const v = viewport()
        pin.style.left = `${Math.max(v.x + 4, Math.min(box.right - 12 + offset * 28, v.x + v.width - 28))}px`
        pin.style.top = `${Math.max(v.y + 4, Math.min(box.y - 12, v.y + v.height - 28))}px`
      }
    }
    for (const [id, pin] of pins) if (!liveIds.has(id)) { pin.remove(); pins.delete(id); markerElements.delete(id) }
    if (previewId) {
      const marker = markers.find((item) => item.id === previewId)
      const element = marker && resolve(marker)
      const box = element && visible(element)
      if (!box || !marker) closePreview()
      else if (preview) {
        // Only the hover preview mirrors main; an open edit form keeps the user's unsaved text.
        const text = preview.querySelector('p')
        if (text) text.textContent = marker.comment
        position(preview, box)
      }
    }
    for (const element of observed) if (!nextObserved.has(element)) { resize?.unobserve(element); observed.delete(element) }
    for (const element of nextObserved) if (!observed.has(element)) { resize?.observe(element); observed.add(element) }
  }

  function schedule(): void {
    if (frame === null && documentId && host) frame = requestAnimationFrame(draw)
  }

  function button(text: string, action: () => void): HTMLButtonElement {
    const node = document.createElement('button')
    node.type = 'button'
    node.textContent = text
    node.addEventListener('click', action)
    return node
  }

  function applyTheme(): void {
    const fallback: BrowserPickerOptions['theme'] = {
      background: 'Canvas', foreground: 'CanvasText', border: 'ButtonBorder', muted: 'GrayText',
      primary: 'Highlight', primaryForeground: 'HighlightText', input: 'Canvas', inputBorder: 'ButtonBorder', inputPlaceholder: 'GrayText', ring: 'Highlight', shadow: '0 6px 24px color-mix(in srgb,CanvasText 22%,transparent)', destructive: 'crimson'
    }
    for (const key of Object.keys(fallback) as (keyof typeof fallback)[]) {
      host?.style.setProperty(`--pig-${key}`, options?.theme[key] ?? fallback[key])
    }
    if (textarea) { textarea.placeholder = labels().comment; textarea.setAttribute('aria-label', labels().comment) }
    if (editor) {
      editor.querySelector('[data-add]')!.textContent = labels().add
      editor.querySelector('[data-cancel]')!.textContent = labels().cancel
    }
    if (preview) {
      for (const [selector, label] of [['[data-remove]', labels().remove], ['[data-cancel]', labels().cancel], ['[data-update]', labels().update]] as const) {
        const node = preview.querySelector(selector)
        if (node) node.textContent = label
      }
      const field = preview.querySelector('textarea')
      if (field) { field.placeholder = labels().comment; field.setAttribute('aria-label', labels().comment) }
    }
  }

  function mount(): void {
    if (!documentId || host || !document.documentElement) return
    host = document.createElement('div')
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;'
    shadow = host.attachShadow({ mode: 'closed' })
    const sheet = new CSSStyleSheet()
    // Constructed styles keep the isolated UI working on pages that reject inline <style> tags.
    sheet.replaceSync(`
      :host { font:13px/1.4 system-ui,sans-serif; color:var(--pig-foreground); }
      * { box-sizing:border-box; }
      /* Page rules targeting the host outrank :host, so fonts are set on shadow-internal nodes. */
      .panel,.pin { font:13px/1.4 system-ui,sans-serif; }
      .outline { position:fixed;pointer-events:none;border:2px solid var(--pig-ring);background:color-mix(in srgb,var(--pig-ring) 10%,transparent); }
      .selector { position:fixed;pointer-events:none;max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 6px;border-radius:4px;background:var(--pig-primary);color:var(--pig-primaryForeground);font:11px/1.5 monospace; }
      .panel { position:fixed;pointer-events:auto;width:280px;padding:10px;border-radius:12px;border:1px solid var(--pig-border);background:var(--pig-background);box-shadow:var(--pig-shadow);overflow:auto;color:var(--pig-foreground); }
      textarea { display:block;resize:vertical;width:100%;min-height:72px;max-height:160px;padding:8px;border:1px solid var(--pig-inputBorder);border-radius:6px;background:var(--pig-input);color:var(--pig-foreground);font:inherit; }
      textarea::placeholder { color:var(--pig-inputPlaceholder); }
      textarea:focus-visible { outline:none; }
      button:focus-visible { outline:2px solid var(--pig-ring);outline-offset:2px; }
      .actions { display:flex;justify-content:flex-end;gap:6px;margin-top:8px; }
      button { pointer-events:auto;cursor:pointer;border:1px solid var(--pig-border);border-radius:6px;padding:4px 10px;background:var(--pig-background);color:var(--pig-foreground);font:inherit; }
      [data-add],[data-update],.pin { background:var(--pig-primary);color:var(--pig-primaryForeground);border-color:transparent; }
      [data-remove] { color:var(--pig-destructive);border-color:color-mix(in srgb,var(--pig-destructive) 35%,transparent);background:color-mix(in srgb,var(--pig-destructive) 8%,var(--pig-background)); }
      .pin { position:fixed;min-width:24px;height:24px;border-radius:12px;padding:0 5px;box-shadow:var(--pig-shadow); }
      p { margin:0 0 8px;white-space:pre-wrap;overflow-wrap:anywhere; }
    `)
    shadow.adoptedStyleSheets = [sheet]
    outline = document.createElement('div')
    outline.className = 'outline'
    selectorLabel = document.createElement('div')
    selectorLabel.className = 'selector'
    outline.style.display = selectorLabel.style.display = 'none'
    shadow.append(outline, selectorLabel)
    // Capture skips this host; stop at the shadow boundary only after controls handle events.
    for (const type of [...blockedEvents, 'keydown', 'keyup', 'keypress', 'input', 'change', 'compositionstart', 'compositionend']) {
      shadow.addEventListener(type, (event) => event.stopPropagation())
    }
    document.documentElement.append(host)
    applyTheme()
    mutations = new MutationObserver(schedule)
    mutations.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true })
    resize = new ResizeObserver(schedule)
    schedule()
  }

  function commit(): void {
    if (!documentId || !active || !editing?.isConnected || !textarea) return
    const element = collectBrowserElement(editing)
    const comment = textarea.value.slice(0, 4000)
    closeEditor()
    hovered = null
    ipcRenderer.send(BROWSER_SELECTION_CHANNEL, { documentId, element, comment })
  }

  function openEditor(element: Element): void {
    closeEditor()
    closePreview()
    editing = element
    hovered = null
    editor = document.createElement('div')
    editor.className = 'panel editor'
    textarea = document.createElement('textarea')
    textarea.maxLength = 4000
    textarea.placeholder = labels().comment
    textarea.setAttribute('aria-label', labels().comment)
    textarea.addEventListener('compositionstart', () => { composing = true })
    textarea.addEventListener('compositionend', () => { composing = false })
    textarea.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !composing && event.keyCode !== 229) {
        event.preventDefault()
        commit()
      }
    })
    const actions = document.createElement('div')
    actions.className = 'actions'
    const add = button(labels().add, commit)
    add.dataset.add = ''
    const cancelButton = button(labels().cancel, closeEditor)
    cancelButton.dataset.cancel = ''
    actions.append(cancelButton, add)
    editor.append(textarea, actions)
    shadow!.append(editor)
    draw()
    textarea.focus({ preventScroll: true })
  }

  /** Hover shows the comment read-only; clicking a pin opens it for update or deletion. */
  function showPreview(id: string, pinned: boolean): void {
    const marker = markers.find((item) => item.id === id && item.documentId === documentId)
    if (!marker) return
    if (previewId === id && pinnedPreview && pinned) { closePreview(); return }
    closePreview()
    previewId = id
    pinnedPreview = pinned
    preview = document.createElement('div')
    preview.className = 'panel preview'
    if (!pinned) {
      const text = document.createElement('p')
      text.textContent = marker.comment
      preview.append(text)
    } else {
      const field = document.createElement('textarea')
      field.maxLength = 4000
      field.value = marker.comment
      field.placeholder = labels().comment
      field.setAttribute('aria-label', labels().comment)
      let typing = false
      const update = () => {
        ipcRenderer.send(BROWSER_MARKER_UPDATE_CHANNEL, { documentId, id, comment: field.value.slice(0, 4000) })
        closePreview()
      }
      field.addEventListener('compositionstart', () => { typing = true })
      field.addEventListener('compositionend', () => { typing = false })
      field.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !typing && event.keyCode !== 229) {
          event.preventDefault()
          update()
        }
      })
      const actions = document.createElement('div')
      actions.className = 'actions'
      const remove = button(labels().remove, () => {
        ipcRenderer.send(BROWSER_MARKER_REMOVE_CHANNEL, { documentId, id })
        closePreview()
      })
      remove.dataset.remove = ''
      const cancelButton = button(labels().cancel, closePreview)
      cancelButton.dataset.cancel = ''
      const save = button(labels().update, update)
      save.dataset.update = ''
      actions.append(remove, cancelButton, save)
      preview.append(field, actions)
    }
    shadow!.append(preview)
    draw()
    preview.querySelector('textarea')?.focus({ preventScroll: true })
  }

  function ownEvent(event: Event): boolean {
    const path = event.composedPath()
    return (!!host && path.includes(host)) || (!!agentHost && path.includes(agentHost))
  }

  function target(event: Event): Element | null {
    const element = event.target
    return !ownEvent(event) && !(resizeEdge && event.composedPath().includes(resizeEdge)) &&
      element instanceof Element && element.ownerDocument === document &&
      element.getRootNode() === document ? element : null
  }

  function onMove(event: Event): void {
    if (!active || editing || ownEvent(event)) return
    hovered = target(event)
    schedule()
  }

  function onClick(event: Event): void {
    if (!active || ownEvent(event)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (event.type !== 'click') return
    const element = target(event)
    if (element?.isConnected && documentId) openEditor(element)
  }

  function onKey(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || (!active && !previewId)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (editing) closeEditor()
    else if (previewId) closePreview()
    else cancel()
    schedule()
  }

  function onCommand(_event: Electron.IpcRendererEvent, command: unknown): void {
    if (disposed || !command || typeof command !== 'object') return
    const { active: enabled, documentId: id, markers: nextMarkers, options: nextOptions } = command as {
      active?: unknown; documentId?: unknown; markers?: BrowserMarker[]; options?: BrowserPickerOptions
    }
    if (typeof enabled !== 'boolean' || typeof id !== 'string' || !id || id.length > 256) return
    if (id !== documentId) reset()
    documentId = id
    active = enabled
    markers = nextMarkers ?? []
    if (nextOptions) options = nextOptions
    if (!active) { hovered = null; closeEditor(); closePreview() }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true })
    else mount()
    applyTheme()
    syncResizeEdge()
    schedule()
  }

  function syncResizeEdge(): void {
    if (resizeEdgeHeight === 0) {
      resizeEdge?.remove()
      resizeEdge = null
      modalObserver?.disconnect()
      modalObserver = null
      document.removeEventListener('DOMContentLoaded', syncResizeEdge)
      return
    }
    if (!document.documentElement) {
      document.addEventListener('DOMContentLoaded', syncResizeEdge, { once: true })
      return
    }
    if (!modalObserver) {
      modalObserver = new MutationObserver(syncResizeEdge)
      modalObserver.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] })
    }
    const blocked = document.querySelector(':modal') !== null
    if (blocked !== resizeEdgeBlocked && documentId) {
      resizeEdgeBlocked = blocked
      ipcRenderer.send(BROWSER_DEVTOOLS_PAGE_EDGE_STATE_CHANNEL, { documentId, blocked })
    }
    if (blocked) {
      resizeEdge?.remove()
      resizeEdge = null
      return
    }
    if (!resizeEdge) {
      resizeEdge = document.createElement('div')
      resizeEdge.dataset.pigDevtoolsResize = ''
      resizeEdge.setAttribute('aria-hidden', 'true')
      resizeEdge.style.cssText = 'all:initial!important;display:block!important;position:fixed!important;left:0!important;right:0!important;bottom:0!important;box-sizing:border-box!important;pointer-events:auto!important;cursor:row-resize!important;background:transparent!important;z-index:2147483647!important;'
    }
    if (resizeEdge.style.height !== `${resizeEdgeHeight}px`) resizeEdge.style.setProperty('height', `${resizeEdgeHeight}px`, 'important')
    if (!resizeEdge.isConnected) document.documentElement.append(resizeEdge)
  }

  function onResizeEdge(_event: Electron.IpcRendererEvent, height: unknown): void {
    if (disposed || typeof height !== 'number' || !Number.isFinite(height) || height < 0) return
    resizeEdgeHeight = height
    syncResizeEdge()
  }

  function applyAgentTheme(theme?: BrowserPickerOptions['theme']): void {
    const resolved = theme ?? options?.theme
    const fallback: BrowserPickerOptions['theme'] = {
      background: 'Canvas', foreground: 'CanvasText', border: 'ButtonBorder', muted: 'GrayText',
      primary: 'Highlight', primaryForeground: 'HighlightText', input: 'Canvas', inputBorder: 'ButtonBorder', inputPlaceholder: 'GrayText', ring: 'Highlight', shadow: '0 6px 24px color-mix(in srgb,CanvasText 22%,transparent)', destructive: 'crimson'
    }
    for (const key of Object.keys(fallback) as (keyof typeof fallback)[]) {
      agentHost?.style.setProperty(`--pig-${key}`, resolved?.[key] ?? fallback[key])
    }
  }

  function unmountAgentOverlay(): void {
    if (agentTargetTimer) { clearTimeout(agentTargetTimer); agentTargetTimer = null }
    document.removeEventListener('DOMContentLoaded', renderAgentOverlay)
    agentHost?.remove()
    agentHost = agentShadow = agentStage = agentTargetBox = agentCursor = agentCursorTag = agentRipple = agentDock = agentDockTitle = agentDockSub = agentToggleBtn = agentStopBtn = null
    agentLastPulseSeq = 0
    agentDockOffset = { x: 0, y: 0 }
  }

  function applyDockPosition(): void {
    if (!agentDock) return
    agentDock.style.transform = `translate3d(calc(-50% + ${agentDockOffset.x}px), ${agentDockOffset.y}px, 0)`
  }

  function mountAgentOverlay(): void {
    if (agentHost || !document.documentElement) return
    agentHost = document.createElement('div')
    agentHost.dataset.pigAgentOverlay = ''
    agentHost.setAttribute('aria-hidden', 'true')
    agentHost.style.cssText = 'all:initial!important;display:block!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483646!important;'
    agentShadow = agentHost.attachShadow({ mode: 'closed' })
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(`
      :host {
        --pig-glow: color-mix(in srgb, var(--pig-primary) 58%, #3b82f6);
        --pig-glow-bright: color-mix(in srgb, var(--pig-primary) 34%, #60a5fa);
        font: 12px/1.4 system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
        color: var(--pig-foreground);
      }
      * { box-sizing: border-box; }
      @keyframes pig-aura-breathe {
        0%, 100% { opacity: 0.82; }
        50% { opacity: 1; }
      }
      @keyframes pig-aura-drift-a {
        0% { transform: translate3d(-12%, -8%, 0) scale(1); opacity: 0.62; }
        33% { transform: translate3d(14%, -4%, 0) scale(1.08); opacity: 0.88; }
        66% { transform: translate3d(8%, 12%, 0) scale(0.96); opacity: 0.7; }
        100% { transform: translate3d(-12%, -8%, 0) scale(1); opacity: 0.62; }
      }
      @keyframes pig-aura-drift-b {
        0% { transform: translate3d(12%, 10%, 0) scale(1.04); opacity: 0.72; }
        50% { transform: translate3d(-14%, 4%, 0) scale(0.95); opacity: 0.92; }
        100% { transform: translate3d(12%, 10%, 0) scale(1.04); opacity: 0.72; }
      }
      @keyframes pig-dots-pulse {
        0%, 100% { opacity: 0.55; }
        50% { opacity: 0.92; }
      }
      @keyframes pig-cursor-idle {
        0%, 100% { transform: translate3d(0, 0, 0); }
        50% { transform: translate3d(0, -4px, 0); }
      }
      @keyframes pig-spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      @keyframes pig-agent-ripple {
        0% { transform: translate(-50%, -50%) scale(0.35); opacity: 0.8; }
        100% { transform: translate(-50%, -50%) scale(2.1); opacity: 0; }
      }
      .stage { position: fixed; inset: 0; pointer-events: none; overflow: hidden; }
      .frame {
        position: fixed; inset: 0; pointer-events: none;
        background:
          linear-gradient(to right, color-mix(in srgb, var(--pig-glow) 56%, transparent) 0%, color-mix(in srgb, var(--pig-glow-bright) 18%, transparent) 28px, transparent 74px),
          linear-gradient(to left, color-mix(in srgb, var(--pig-glow) 56%, transparent) 0%, color-mix(in srgb, var(--pig-glow-bright) 18%, transparent) 28px, transparent 74px),
          linear-gradient(to top, color-mix(in srgb, var(--pig-glow) 60%, transparent) 0%, color-mix(in srgb, var(--pig-glow-bright) 22%, transparent) 34px, transparent 92px),
          linear-gradient(to bottom, color-mix(in srgb, var(--pig-glow) 42%, transparent) 0%, color-mix(in srgb, var(--pig-glow-bright) 12%, transparent) 18px, transparent 48px);
        box-shadow:
          inset 0 0 0 2px color-mix(in srgb, var(--pig-glow-bright) 68%, transparent),
          inset 0 0 26px color-mix(in srgb, var(--pig-glow) 46%, transparent),
          inset 0 0 64px color-mix(in srgb, var(--pig-glow-bright) 24%, transparent);
        animation: pig-aura-breathe 3.2s ease-in-out infinite;
        transition: opacity 280ms ease, box-shadow 280ms ease;
      }
      .lobe {
        position: fixed; pointer-events: none; border-radius: 9999px;
        transition: opacity 280ms ease;
      }
      .lobe-a {
        left: -140px; top: 8%; width: 220px; height: 62%;
        background: radial-gradient(ellipse at center, color-mix(in srgb, var(--pig-glow-bright) 58%, transparent) 0%, transparent 72%);
        animation: pig-aura-drift-a 5.4s ease-in-out infinite;
      }
      .lobe-b {
        right: -140px; bottom: 4%; width: 230px; height: 64%;
        background: radial-gradient(ellipse at center, color-mix(in srgb, var(--pig-glow) 56%, transparent) 0%, transparent 72%);
        animation: pig-aura-drift-b 6.2s ease-in-out infinite;
      }
      .dots {
        position: fixed; left: 0; right: 0; bottom: 0; height: min(260px, 30vh); pointer-events: none;
        background-image: radial-gradient(color-mix(in srgb, var(--pig-glow-bright) 48%, #ffffff) 1.15px, transparent 1.15px);
        background-size: 13px 13px;
        -webkit-mask-image: linear-gradient(to top, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0.34) 46%, transparent 100%);
        mask-image: linear-gradient(to top, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0.34) 46%, transparent 100%);
        animation: pig-dots-pulse 3.6s ease-in-out infinite;
        transition: opacity 280ms ease;
      }
      .stage[data-mode="user"] .frame {
        animation: none;
        opacity: 0.48;
        box-shadow:
          inset 0 0 0 1.5px color-mix(in srgb, var(--pig-glow-bright) 42%, transparent),
          inset 0 0 22px color-mix(in srgb, var(--pig-glow) 26%, transparent);
      }
      .stage[data-mode="user"] .lobe,
      .stage[data-mode="user"] .dots {
        opacity: 0;
        animation: none;
      }
      .target {
        position: fixed; pointer-events: none; border-radius: 8px;
        border: 2px solid color-mix(in srgb, var(--pig-glow-bright) 88%, transparent);
        background: color-mix(in srgb, var(--pig-glow-bright) 13%, transparent);
        box-shadow: 0 0 0 4px color-mix(in srgb, var(--pig-glow-bright) 14%, transparent);
        transition: opacity 220ms ease, left 180ms ease, top 180ms ease, width 180ms ease, height 180ms ease;
        opacity: 0;
      }
      .target.visible { opacity: 1; }
      .cursor {
        position: fixed; left: 0; top: 0; pointer-events: none; will-change: transform;
        opacity: 0;
        transition: transform 340ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease;
      }
      .cursor.visible { opacity: 1; }
      .cursor-inner { position: relative; }
      .cursor.idle .cursor-inner { animation: pig-cursor-idle 2.8s ease-in-out infinite; }
      .cursor svg {
        display: block; width: 22px; height: 22px;
        filter: drop-shadow(0 3px 6px rgba(0, 0, 0, 0.28));
      }
      .cursor-tag {
        position: absolute; left: 16px; top: 18px;
        padding: 5px 12px; border-radius: 999px;
        background: rgba(255, 255, 255, 0.96);
        color: #18191e;
        border: 1px solid rgba(15, 23, 42, 0.08);
        font: 500 12.5px/1.35 system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
        white-space: nowrap; max-width: 240px; overflow: hidden; text-overflow: ellipsis;
        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16), 0 1px 3px rgba(15, 23, 42, 0.08);
      }
      .cursor-tag.flip { left: auto; right: 12px; }
      .ripple {
        position: fixed; left: 0; top: 0; width: 30px; height: 30px; border-radius: 999px;
        border: 2px solid var(--pig-glow-bright);
        box-shadow: 0 0 12px color-mix(in srgb, var(--pig-glow-bright) 55%, transparent);
        pointer-events: none; opacity: 0;
      }
      .ripple.run { animation: pig-agent-ripple 440ms ease-out forwards; }
      .dock {
        position: fixed; left: 50%; bottom: 16px;
        transform: translate3d(-50%, 0, 0);
        pointer-events: auto;
        display: inline-flex; align-items: center; gap: 10px;
        padding: 8px 10px 8px 10px;
        border-radius: 16px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: rgba(28, 30, 36, 0.94);
        color: #f4f5f7;
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.34), 0 2px 8px rgba(0, 0, 0, 0.22);
        max-width: min(460px, calc(100vw - 24px));
        user-select: none;
        font: 500 12.5px/1.35 system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
      }
      .grip {
        display: inline-flex; align-items: center; justify-content: center; gap: 2px;
        width: 12px; height: 28px; flex: none; cursor: grab; opacity: 0.45;
      }
      .grip:active { cursor: grabbing; opacity: 0.8; }
      .grip::before, .grip::after {
        content: ''; width: 1.5px; height: 14px; border-radius: 999px; background: currentColor;
      }
      .badge {
        width: 24px; height: 24px; flex: none;
        display: inline-flex; align-items: center; justify-content: center;
        color: #f4f5f7;
      }
      .badge svg { width: 18px; height: 18px; display: block; }
      .stage[data-mode="agent"] .badge svg { animation: pig-spin 4.2s linear infinite; }
      .meta { display: flex; flex-direction: column; min-width: 0; padding-right: 4px; }
      .title {
        font-size: 12.5px; font-weight: 600; line-height: 1.25; color: #f6f7f9;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 180px;
      }
      .subtitle {
        font-size: 11.5px; font-weight: 500; line-height: 1.25;
        color: color-mix(in srgb, var(--pig-glow-bright) 78%, #93c5fd);
        white-space: nowrap;
      }
      .actions { display: inline-flex; align-items: center; gap: 6px; flex: none; }
      .btn {
        pointer-events: auto; cursor: pointer; flex: none;
        border-radius: 10px; padding: 6px 12px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        font: 500 12px/1.25 system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
        transition: background 140ms ease, border-color 140ms ease;
        white-space: nowrap;
      }
      .btn:focus-visible { outline: 2px solid var(--pig-glow-bright); outline-offset: 2px; }
      .toggle-btn { background: rgba(255, 255, 255, 0.11); color: #f4f5f7; }
      .toggle-btn:hover { background: rgba(255, 255, 255, 0.18); }
      .stage[data-mode="user"] .toggle-btn {
        background: color-mix(in srgb, var(--pig-glow-bright) 24%, rgba(255, 255, 255, 0.08));
        border-color: color-mix(in srgb, var(--pig-glow-bright) 48%, transparent);
        color: #dbeafe;
      }
      .stage[data-mode="user"] .toggle-btn:hover {
        background: color-mix(in srgb, var(--pig-glow-bright) 34%, rgba(255, 255, 255, 0.1));
      }
      .stop-btn {
        background: rgba(239, 68, 68, 0.16);
        border-color: rgba(239, 68, 68, 0.24);
        color: #ff8282;
      }
      .stop-btn:hover { background: rgba(239, 68, 68, 0.26); color: #fca5a5; }
      @media (prefers-reduced-motion: reduce) {
        .frame, .lobe, .dots, .cursor.idle .cursor-inner, .badge svg, .ripple.run { animation: none !important; }
        .frame, .lobe, .dots, .target, .cursor, .btn { transition: none !important; }
      }
    `)
    agentShadow.adoptedStyleSheets = [sheet]
    agentStage = document.createElement('div')
    agentStage.className = 'stage'
    agentStage.dataset.mode = 'agent'
    const frameEl = document.createElement('div')
    frameEl.className = 'frame'
    const lobeA = document.createElement('div')
    lobeA.className = 'lobe lobe-a'
    const lobeB = document.createElement('div')
    lobeB.className = 'lobe lobe-b'
    const dotsEl = document.createElement('div')
    dotsEl.className = 'dots'
    agentTargetBox = document.createElement('div')
    agentTargetBox.className = 'target'
    agentRipple = document.createElement('div')
    agentRipple.className = 'ripple'
    agentCursor = document.createElement('div')
    agentCursor.className = 'cursor'
    const cursorInner = document.createElement('div')
    cursorInner.className = 'cursor-inner'
    const svgNS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(svgNS, 'svg')
    svg.setAttribute('viewBox', '0 0 22 22')
    svg.setAttribute('fill', 'none')
    const pointer = document.createElementNS(svgNS, 'path')
    pointer.setAttribute('d', 'M3 2.5L18.2 10.6L11.4 12.4L8.5 19L3 2.5Z')
    pointer.setAttribute('fill', '#18191e')
    pointer.setAttribute('stroke', '#ffffff')
    pointer.setAttribute('stroke-width', '1.7')
    pointer.setAttribute('stroke-linejoin', 'round')
    svg.append(pointer)
    agentCursorTag = document.createElement('div')
    agentCursorTag.className = 'cursor-tag'
    cursorInner.append(svg, agentCursorTag)
    agentCursor.append(cursorInner)

    agentDock = document.createElement('div')
    agentDock.className = 'dock'
    const grip = document.createElement('div')
    grip.className = 'grip'
    let dragStart: { px: number; py: number; ox: number; oy: number } | null = null
    grip.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !agentDock) return
      event.preventDefault()
      event.stopPropagation()
      dragStart = { px: event.clientX, py: event.clientY, ox: agentDockOffset.x, oy: agentDockOffset.y }
      grip.setPointerCapture?.(event.pointerId)
    })
    grip.addEventListener('pointermove', (event) => {
      if (!dragStart || !agentDock) return
      const rect = agentDock.getBoundingClientRect()
      const maxX = Math.max(0, (innerWidth - rect.width) / 2 - 8)
      const minY = Math.min(0, -(innerHeight - rect.height - 24))
      agentDockOffset = {
        x: Math.max(-maxX, Math.min(maxX, dragStart.ox + (event.clientX - dragStart.px))),
        y: Math.max(minY, Math.min(0, dragStart.oy + (event.clientY - dragStart.py)))
      }
      applyDockPosition()
    })
    const endDrag = () => { dragStart = null }
    grip.addEventListener('pointerup', endDrag)
    grip.addEventListener('pointercancel', endDrag)

    const badge = document.createElement('div')
    badge.className = 'badge'
    const burst = document.createElementNS(svgNS, 'svg')
    burst.setAttribute('viewBox', '0 0 20 20')
    burst.setAttribute('fill', 'none')
    for (let index = 0; index < 8; index++) {
      const angle = (index * Math.PI) / 4
      const line = document.createElementNS(svgNS, 'line')
      line.setAttribute('x1', String(10 + Math.cos(angle) * 4.2))
      line.setAttribute('y1', String(10 + Math.sin(angle) * 4.2))
      line.setAttribute('x2', String(10 + Math.cos(angle) * 7.6))
      line.setAttribute('y2', String(10 + Math.sin(angle) * 7.6))
      line.setAttribute('stroke', 'currentColor')
      line.setAttribute('stroke-width', '1.8')
      line.setAttribute('stroke-linecap', 'round')
      line.setAttribute('opacity', String(0.35 + (index / 7) * 0.65))
      burst.append(line)
    }
    badge.append(burst)

    const meta = document.createElement('div')
    meta.className = 'meta'
    agentDockTitle = document.createElement('div')
    agentDockTitle.className = 'title'
    agentDockSub = document.createElement('div')
    agentDockSub.className = 'subtitle'
    meta.append(agentDockTitle, agentDockSub)

    const actions = document.createElement('div')
    actions.className = 'actions'
    agentToggleBtn = document.createElement('button')
    agentToggleBtn.type = 'button'
    agentToggleBtn.className = 'btn toggle-btn'
    agentToggleBtn.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const currentDocId = agentState?.documentId
      if (!currentDocId) return
      const action = agentState?.mode === 'user' ? 'return' : 'takeover'
      ipcRenderer.send(BROWSER_AGENT_TAKEOVER_CHANNEL, { documentId: currentDocId, action })
    })
    agentStopBtn = document.createElement('button')
    agentStopBtn.type = 'button'
    agentStopBtn.className = 'btn stop-btn'
    agentStopBtn.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const currentDocId = agentState?.documentId
      if (!currentDocId) return
      ipcRenderer.send(BROWSER_AGENT_TAKEOVER_CHANNEL, { documentId: currentDocId, action: 'stop' })
    })
    actions.append(agentToggleBtn, agentStopBtn)
    agentDock.append(grip, badge, meta, actions)
    agentStage.append(frameEl, lobeA, lobeB, dotsEl, agentTargetBox, agentRipple, agentCursor, agentDock)
    agentShadow.append(agentStage)
    for (const type of blockedEvents) {
      agentShadow.addEventListener(type, (event) => event.stopPropagation())
    }
    document.documentElement.append(agentHost)
  }

  function renderAgentOverlay(): void {
    if (disposed || !agentState?.active) {
      unmountAgentOverlay()
      return
    }
    if (!document.documentElement) {
      document.addEventListener('DOMContentLoaded', renderAgentOverlay, { once: true })
      return
    }
    mountAgentOverlay()
    if (!agentHost || !agentShadow || !agentStage) return
    const mode = agentState.mode === 'user' ? 'user' : 'agent'
    agentStage.dataset.mode = mode
    agentHost.style.setProperty('display', agentState.hidden ? 'none' : 'block', 'important')
    applyAgentTheme(agentState.theme)
    const browsing = agentState.labels?.browsing || 'Browsing the web'
    const labelText = agentState.label || browsing
    if (agentDockTitle) agentDockTitle.textContent = labelText
    if (agentDockSub) {
      agentDockSub.textContent = mode === 'user'
        ? (agentState.labels?.userControl || "You're in control")
        : (agentState.labels?.controlling || 'Agent is in control')
    }
    if (agentToggleBtn) {
      agentToggleBtn.textContent = mode === 'user'
        ? (agentState.labels?.returnToAgent || 'Return to agent')
        : (agentState.labels?.takeOver || 'Take over')
    }
    if (agentStopBtn) agentStopBtn.textContent = agentState.labels?.stop || 'Stop'
    applyDockPosition()

    if (mode === 'user') {
      agentTargetBox?.classList.remove('visible')
      agentCursor?.classList.remove('visible', 'idle')
      return
    }

    if (agentTargetBox) {
      if (agentState.target && agentState.target.width > 0 && agentState.target.height > 0) {
        Object.assign(agentTargetBox.style, {
          left: `${agentState.target.x}px`,
          top: `${agentState.target.y}px`,
          width: `${agentState.target.width}px`,
          height: `${agentState.target.height}px`
        })
        agentTargetBox.classList.add('visible')
        if (agentTargetTimer) clearTimeout(agentTargetTimer)
        agentTargetTimer = setTimeout(() => { agentTargetBox?.classList.remove('visible') }, 1200)
      } else {
        agentTargetBox.classList.remove('visible')
      }
    }

    if (agentCursor) {
      const hasExplicitCursor = !!agentState.cursor
      const x = agentState.cursor?.x ?? Math.round((innerWidth || 1000) * 0.6)
      const y = agentState.cursor?.y ?? Math.round((innerHeight || 700) * 0.56)
      agentCursor.style.transform = `translate3d(${x}px, ${y}px, 0)`
      agentCursor.classList.add('visible')
      agentCursor.classList.toggle('idle', !hasExplicitCursor)
      if (agentCursorTag) {
        agentCursorTag.textContent = labelText
        agentCursorTag.classList.toggle('flip', x > Math.max(240, (innerWidth || 1000) - 240))
      }
      if (hasExplicitCursor && agentRipple && agentState.pulse && agentState.pulse.seq !== agentLastPulseSeq) {
        agentLastPulseSeq = agentState.pulse.seq
        if (agentState.pulse.kind !== 'hover' && agentState.pulse.kind !== 'scroll') {
          agentRipple.style.left = `${x}px`
          agentRipple.style.top = `${y}px`
          agentRipple.classList.remove('run')
          // Force reflow so rapid consecutive clicks retrigger the ripple animation cleanly.
          void agentRipple.offsetWidth
          agentRipple.classList.add('run')
        }
      }
    }
  }

  function onAgentOverlay(_event: Electron.IpcRendererEvent, payload: unknown): void {
    if (disposed || !payload || typeof payload !== 'object') return
    const next = payload as Partial<BrowserAgentOverlayState>
    if (typeof next.active !== 'boolean' || typeof next.documentId !== 'string' || !next.documentId || next.documentId.length > 256) return
    agentState = next.active ? (next as BrowserAgentOverlayState) : null
    if (document.readyState === 'loading' && agentState?.active) {
      document.addEventListener('DOMContentLoaded', renderAgentOverlay, { once: true })
    } else {
      renderAgentOverlay()
    }
  }

  function cleanup(): void {
    cancel()
    reset()
    unmountAgentOverlay()
    resizeEdge?.remove()
    resizeEdge = null
    modalObserver?.disconnect()
    modalObserver = null
    document.removeEventListener('DOMContentLoaded', syncResizeEdge)
  }

  function dispose(): void {
    cleanup()
    disposed = true
    agentState = null
    ipcRenderer.removeListener(BROWSER_PICKER_CHANNEL, onCommand)
    ipcRenderer.removeListener(BROWSER_DEVTOOLS_PAGE_EDGE_CHANNEL, onResizeEdge)
    ipcRenderer.removeListener(BROWSER_AGENT_OVERLAY_CHANNEL, onAgentOverlay)
    for (const type of blockedEvents) window.removeEventListener(type, onClick, true)
    window.removeEventListener('pointermove', onMove, true)
    window.removeEventListener('mousemove', onMove, true)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('scroll', schedule, true)
    window.removeEventListener('resize', schedule)
    window.visualViewport?.removeEventListener('resize', schedule)
    window.visualViewport?.removeEventListener('scroll', schedule)
    window.removeEventListener('pagehide', onPageHide)
    window.removeEventListener('pageshow', onPageShow)
    window.removeEventListener('beforeunload', cancel)
  }

  function onPageHide(event: PageTransitionEvent): void {
    // BFCache restores this context; its command listeners survive navigation cleanup.
    if (event.persisted) cleanup()
    else dispose()
  }

  function onPageShow(event: PageTransitionEvent): void {
    if (event.persisted) {
      syncResizeEdge()
      if (agentState?.active) renderAgentOverlay()
    }
  }

  for (const type of blockedEvents) window.addEventListener(type, onClick, { capture: true, passive: false })
  window.addEventListener('pointermove', onMove, true)
  window.addEventListener('mousemove', onMove, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('scroll', schedule, true)
  window.addEventListener('resize', schedule)
  window.visualViewport?.addEventListener('resize', schedule)
  window.visualViewport?.addEventListener('scroll', schedule)
  ipcRenderer.on(BROWSER_PICKER_CHANNEL, onCommand)
  ipcRenderer.on(BROWSER_DEVTOOLS_PAGE_EDGE_CHANNEL, onResizeEdge)
  ipcRenderer.on(BROWSER_AGENT_OVERLAY_CHANNEL, onAgentOverlay)
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('pageshow', onPageShow)
  // beforeunload is cancellable; keep the resize surface until pagehide confirms departure.
  window.addEventListener('beforeunload', cancel)
}

if (process.isMainFrame) installPicker()
