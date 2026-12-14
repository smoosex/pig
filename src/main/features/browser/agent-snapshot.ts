/**
 * Accessibility-style page outline for the agent, evaluated in an isolated world of the page's main frame.
 *
 * `snapshotPage` is serialized with Function#toString, so it must stay self-contained: no imports,
 * closures or helpers from this module. Interactive elements get refs (`e1`, `e2`, …) kept in the
 * isolated world, which the page cannot read; full/viewport snapshots replace previous refs, while
 * subtree snapshots merge into the existing ref table without clobbering unrelated refs.
 */
export interface PageSnapshotOptions {
  scope?: 'viewport' | 'full'
  ref?: string
  selector?: string
}

export interface PageSnapshot {
  text: string
  refs: number
  truncated: boolean
  scope: 'viewport' | 'full' | 'subtree'
  omittedOutsideViewport: boolean
}

export const AGENT_WORLD_ID = 1207

export function snapshotPage(limit: number, options?: PageSnapshotOptions): PageSnapshot {
  const scopeObj = globalThis as unknown as { __pigAgentRefs?: Map<string, Element> }
  const targetRef = options?.ref
  const targetSelector = options?.selector
  if (targetRef !== undefined && targetSelector !== undefined) {
    throw new Error('Use a ref or selector, not both')
  }
  const subtree = targetRef !== undefined || targetSelector !== undefined
  const viewportOnly = !subtree && options?.scope === 'viewport'
  let rootNode: Element | null = document.body
  const existingRefs = scopeObj.__pigAgentRefs
  if (targetRef !== undefined) {
    const found = existingRefs?.get(targetRef)
    if (!found || !found.isConnected || found.ownerDocument !== document) {
      throw new Error('Missing or stale browser ref; take a new snapshot')
    }
    rootNode = found
  } else if (targetSelector !== undefined) {
    try { rootNode = document.querySelector(targetSelector) }
    catch { throw new Error('Invalid browser snapshot selector') }
    if (!rootNode) throw new Error('No element matches browser snapshot selector')
  }

  let refs: Map<string, Element>
  const reverseRefs = new Map<Element, string>()
  let nextRefNumber = 1
  if (subtree && existingRefs) {
    refs = existingRefs
    for (const [id, el] of refs) {
      if (!el.isConnected || el.ownerDocument !== document) { refs.delete(id); continue }
      reverseRefs.set(el, id)
      const match = /^e(\d+)$/.exec(id)
      if (match) nextRefNumber = Math.max(nextRefNumber, Number(match[1]) + 1)
    }
  } else {
    refs = new Map<string, Element>()
    scopeObj.__pigAgentRefs = refs
  }
  const assignRef = (el: Element): string => {
    const existing = reverseRefs.get(el)
    if (existing) return existing
    const id = `e${nextRefNumber++}`
    refs.set(id, el)
    reverseRefs.set(el, id)
    return id
  }

  const lines: string[] = []
  let size = 0
  let emittedRefs = 0
  let truncated = false
  let omittedOutsideViewport = false
  const MARGIN = 80
  const clean = (value: string | null | undefined, max: number) => {
    const text = (value ?? '').replace(/[\s\u200B-\u200D\uFEFF]+/g, ' ').trim()
    return text.length > max ? `${text.slice(0, max)}…` : text
  }
  const quote = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  const emit = (depth: number, line: string) => {
    if (truncated) return
    if (size + line.length > limit) { truncated = true; return }
    lines.push(`${'  '.repeat(depth)}- ${line}`)
    size += line.length + depth * 2 + 3
  }
  const interactive = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
    'menuitemradio', 'option', 'combobox', 'listbox', 'textbox', 'searchbox', 'slider', 'spinbutton', 'treeitem', 'interactive'])
  const containers = new Set(['main', 'navigation', 'banner', 'contentinfo', 'form', 'dialog', 'alertdialog', 'list',
    'listitem', 'table', 'row', 'region', 'complementary', 'menu', 'menubar', 'tablist', 'tabpanel', 'tree', 'grid', 'group'])
  const skipTags = new Set(['script', 'style', 'noscript', 'template', 'svg', 'head', 'meta', 'link'])
  const inputRoles: Record<string, string> = {
    checkbox: 'checkbox', radio: 'radio', range: 'slider', number: 'spinbutton', search: 'searchbox',
    submit: 'button', button: 'button', reset: 'button', image: 'button', file: 'button'
  }
  const implicitRole = (el: Element): string => {
    const tag = el.tagName.toLowerCase()
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : ''
    if (tag === 'button' || tag === 'summary') return 'button'
    if (tag === 'input') {
      const type = ((el as HTMLInputElement).type || 'text').toLowerCase()
      return type === 'hidden' ? '' : inputRoles[type] ?? 'textbox'
    }
    if (tag === 'textarea') return 'textbox'
    if (tag === 'select') return (el as HTMLSelectElement).multiple ? 'listbox' : 'combobox'
    if (/^h[1-6]$/.test(tag)) return 'heading'
    if (tag === 'img') return el.getAttribute('alt') ? 'img' : ''
    const roles: Record<string, string> = {
      nav: 'navigation', main: 'main', form: 'form', dialog: 'dialog', ul: 'list', ol: 'list', li: 'listitem',
      table: 'table', tr: 'row', aside: 'complementary', details: 'group', header: 'banner', footer: 'contentinfo'
    }
    if ((tag === 'header' || tag === 'footer') && el.parentElement?.closest('article, section, main, nav, aside')) return ''
    if (tag === 'section') return el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') ? 'region' : ''
    return roles[tag] ?? ''
  }
  const roleOf = (el: Element) => (el.getAttribute('role') ?? '').trim().split(/\s+/)[0] || implicitRole(el)
  const visibleText = (el: Element): string => {
    if (el.childElementCount === 0) return el.textContent ?? ''
    let out = ''
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) { out += ` ${child.textContent ?? ''}`; continue }
      if (!(child instanceof Element)) continue
      const tag = child.tagName.toLowerCase()
      if (skipTags.has(tag) || child.hasAttribute('hidden') || child.getAttribute('aria-hidden') === 'true') continue
      const style = getComputedStyle(child)
      if (style.display === 'none' || style.visibility === 'hidden') continue
      out += ` ${visibleText(child)}`
      if (out.length > 320) break
    }
    return out
  }
  const textOf = (el: Element) => clean(visibleText(el), 160)
  const nameOf = (el: Element, role: string): string => {
    const labelledBy = el.getAttribute('aria-labelledby')
    if (labelledBy) {
      const text = labelledBy.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '').join(' ')
      if (clean(text, 160)) return clean(text, 160)
    }
    const label = el.getAttribute('aria-label')
    if (clean(label, 160)) return clean(label, 160)
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      const labels = Array.from(el.labels ?? []).map((item) => item.textContent).join(' ')
      if (clean(labels, 160)) return clean(labels, 160)
      if (el instanceof HTMLInputElement && ['submit', 'button', 'reset'].includes(el.type)) return clean(el.value, 160)
      return clean(el.getAttribute('placeholder') ?? el.getAttribute('title'), 160)
    }
    if (el.tagName === 'IMG') return clean(el.getAttribute('alt'), 160)
    if (interactive.has(role) || role === 'heading') return textOf(el) || clean(el.getAttribute('title'), 160)
    return clean(el.getAttribute('title'), 160)
  }
  const rectInViewport = (rect: DOMRect): boolean =>
    (rect.width > 0 || rect.height > 0) &&
    rect.bottom >= -MARGIN && rect.top <= innerHeight + MARGIN &&
    rect.right >= -MARGIN && rect.left <= innerWidth + MARGIN
  const inspectVisibility = (el: Element): { hidden: boolean; style: CSSStyleDeclaration | null; rect: DOMRect | null } => {
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return { hidden: true, style: null, rect: null }
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return { hidden: true, style, rect: null }
    if (style.display === 'contents') return { hidden: false, style, rect: null }
    if (el.getClientRects().length === 0) return { hidden: true, style, rect: null }
    return { hidden: false, style, rect: viewportOnly ? el.getBoundingClientRect() : null }
  }
  const describe = (el: Element, role: string, uploadOnly = false): string => {
    const name = uploadOnly
      ? clean(el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.getAttribute('name'), 160)
      : nameOf(el, role)
    let line = name ? `${role} ${quote(name)}` : role
    if (role === 'heading') line += ` [level=${/^H([1-6])$/.exec(el.tagName)?.[1] ?? el.getAttribute('aria-level') ?? '2'}]`
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      if (el.checked) line += ' [checked]'
    } else if (el.getAttribute('aria-checked') === 'true') line += ' [checked]'
    if (el.getAttribute('aria-expanded')) line += ` [expanded=${el.getAttribute('aria-expanded')}]`
    if (el.getAttribute('aria-selected') === 'true') line += ' [selected]'
    if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') line += ' [disabled]'
    if (interactive.has(role)) {
      const ref = assignRef(el)
      emittedRefs++
      line += ` [ref=${ref}]`
    }
    if (el instanceof HTMLInputElement && el.type === 'file') {
      line += ' [type=file]'
      if (el.multiple) line += ' [multiple]'
      if (el.accept) line += ` [accept=${quote(clean(el.accept, 200))}]`
    } else if (el instanceof HTMLInputElement && el.type === 'password') {
      if (el.value) line += ' value=(hidden)'
    } else if ((el instanceof HTMLInputElement && ['textbox', 'searchbox', 'spinbutton', 'slider', 'combobox'].includes(role)) || el instanceof HTMLTextAreaElement) {
      if (el.value) line += ` value=${quote(clean(el.value, 200))}`
    } else if (el instanceof HTMLSelectElement) {
      const selected = Array.from(el.selectedOptions).map((option) => clean(option.textContent, 80)).join(', ')
      if (selected) line += ` value=${quote(selected)}`
    } else if ((el as HTMLElement).isContentEditable && role === 'textbox') {
      line += ` value=${quote(textOf(el))}`
    }
    if (role === 'link') {
      const href = el.getAttribute('href') ?? ''
      if (href && !href.startsWith('javascript:')) line += ` href=${quote(clean(href, 200))}`
    }
    return line
  }
  const walk = (parent: ParentNode, depth: number, pending?: { text: string }, controlsOnly = false) => {
    const buffer = pending ?? { text: '' }
    const flush = () => {
      const value = clean(buffer.text, 400)
      buffer.text = ''
      if (!value) return
      if (viewportOnly && parent instanceof Element && parent !== document.body) {
        const style = getComputedStyle(parent)
        if (style.display !== 'contents' && !rectInViewport(parent.getBoundingClientRect())) {
          omittedOutsideViewport = true
          return
        }
      }
      emit(depth, `text: ${value}`)
    }
    for (const node of Array.from(parent.childNodes)) {
      if (truncated) return
      if (node.nodeType === Node.TEXT_NODE) { if (!controlsOnly) buffer.text += ` ${node.textContent ?? ''}`; continue }
      if (!(node instanceof Element)) continue
      const tag = node.tagName.toLowerCase()
      if (skipTags.has(tag)) continue
      const vis = inspectVisibility(node)
      if (vis.hidden) continue
      if (tag === 'iframe' || tag === 'frame') {
        if (viewportOnly && vis.rect && !rectInViewport(vis.rect)) { omittedOutsideViewport = true; continue }
        flush(); emit(depth, 'iframe (content not included)'); continue
      }
      let role = roleOf(node)
      if (!role && (node as HTMLElement).isContentEditable && !node.parentElement?.isContentEditable) role = 'textbox'
      if (role === 'presentation' || role === 'none') role = ''
      if (!interactive.has(role) && ((node instanceof HTMLElement && node.tabIndex >= 0) ||
          node.hasAttribute('onclick') || typeof (node as HTMLElement).onclick === 'function')) role = 'interactive'
      if (viewportOnly && vis.rect && !rectInViewport(vis.rect)) {
        if (interactive.has(role) || role === 'heading' || role === 'img') {
          omittedOutsideViewport = true
          continue
        }
        const style = vis.style
        const clipping = new Set(['hidden', 'clip', 'scroll', 'auto'])
        const clips = !!style && (clipping.has(style.overflow) || clipping.has(style.overflowY) || clipping.has(style.overflowX))
        const hasBox = vis.rect.width > 0 || vis.rect.height > 0
        const bounded = hasBox &&
          node.scrollHeight <= node.clientHeight + 2 && node.scrollWidth <= node.clientWidth + 2
        if (clips || bounded) {
          omittedOutsideViewport = true
          continue
        }
      }
      if (controlsOnly && !interactive.has(role)) {
        walk(node, depth, undefined, true)
        if (node.shadowRoot) walk(node.shadowRoot, depth, undefined, true)
        continue
      }
      if (interactive.has(role) || role === 'heading' || role === 'img') {
        flush()
        emit(depth, describe(node, role))
        // Keep independently actionable descendants, including controls in open shadow roots.
        if (node.children.length) walk(node, depth + 1, undefined, true)
        if (node.shadowRoot) walk(node.shadowRoot, depth + 1, undefined, true)
        continue
      }
      if (containers.has(role)) {
        flush()
        const name = nameOf(node, role)
        const startIndex = lines.length
        const startSize = size
        emit(depth, name ? `${role} ${quote(name)}` : role)
        walk(node, depth + 1)
        if (node.shadowRoot) walk(node.shadowRoot, depth + 1)
        // Drop empty unnamed containers (common under viewport filtering or layout wrappers).
        if (!truncated && lines.length === startIndex + 1 && !name) {
          lines.length = startIndex
          size = startSize
        } else if (!truncated && !name && role === 'group' && lines.length > startIndex + 1) {
          // Unwrap unnamed single-child group wrappers to cut redundant indentation.
          const childIndent = `${'  '.repeat(depth + 1)}- `
          let directChildren = 0
          for (let i = startIndex + 1; i < lines.length; i++) {
            if (lines[i]!.startsWith(childIndent)) directChildren++
          }
          if (directChildren === 1) {
            lines.splice(startIndex, 1)
            for (let i = startIndex; i < lines.length; i++) lines[i] = lines[i]!.slice(2)
            size = lines.reduce((acc, item) => acc + item.length + 1, 0)
          }
        }
        continue
      }
      // Plain inline wrappers (<b>, <span>…) stay in the surrounding sentence; block boundaries end it.
      const display = vis.style?.display ?? ''
      const inline = !display || display.startsWith('inline')
      if (inline && !node.shadowRoot && (node.childElementCount === 0 ||
          !node.querySelector('a[href],button,input,select,textarea,summary,[role],[contenteditable],[tabindex],img[alt],iframe,h1,h2,h3,h4,h5,h6'))) {
        walk(node, depth, buffer)
        continue
      }
      // Text before a nested element must be emitted before that element's own lines.
      flush()
      walk(node, depth)
      if (node.shadowRoot) walk(node.shadowRoot, depth)
    }
    if (!pending) flush()
  }
  if (rootNode) {
    if (subtree) {
      const vis = inspectVisibility(rootNode)
      if (!vis.hidden) {
        const rootRole = roleOf(rootNode)
        if (interactive.has(rootRole) || rootRole === 'heading' || rootRole === 'img') {
          emit(0, describe(rootNode, rootRole))
          if (rootNode.children.length) walk(rootNode, 1, undefined, true)
          if (rootNode.shadowRoot) walk(rootNode.shadowRoot, 1, undefined, true)
        } else if (containers.has(rootRole)) {
          const name = nameOf(rootNode, rootRole)
          emit(0, name ? `${rootRole} ${quote(name)}` : rootRole)
          walk(rootNode, 1)
          if (rootNode.shadowRoot) walk(rootNode.shadowRoot, 1)
        } else {
          walk(rootNode, 0)
          if (rootNode.shadowRoot) walk(rootNode.shadowRoot, 0)
        }
      }
    } else {
      walk(rootNode, 0)
    }
  }
  // Upload controls are often hidden behind a styled button. Expose only their file-input metadata,
  // not other hidden content; refs still bind the original node rather than a later selector match.
  const outlined = new Set(refs.values())
  const uploads = (root: ParentNode) => {
    if (truncated) return
    for (const element of Array.from(root.querySelectorAll('*'))) {
      if (truncated) break
      if (element instanceof HTMLInputElement && element.type === 'file' && !outlined.has(element)) {
        emit(0, `${describe(element, 'button', true)} [upload-only]`)
        outlined.add(element)
      }
      if (element.shadowRoot) uploads(element.shadowRoot)
    }
  }
  uploads(subtree && rootNode ? rootNode : document)
  return {
    text: lines.join('\n'),
    refs: subtree ? emittedRefs : refs.size,
    truncated,
    scope: subtree ? 'subtree' : viewportOnly ? 'viewport' : 'full',
    omittedOutsideViewport
  }
}
