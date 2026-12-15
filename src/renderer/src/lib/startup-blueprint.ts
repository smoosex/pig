/**
 * Scans the live workspace or Kanban DOM into a compact, privacy-free `StartupBlueprint`.
 *
 * Captures whichever of `[data-workspace-shell]` or `[data-kanban-page]` is active (never transient
 * Settings or Bot overlays). Text elements are measured via `Range.getClientRects()` so skeleton bars
 * match actual glyph line lengths rather than full-width block containers.
 */
import {
  encodeBlueprintItem,
  workspaceRegionBox,
  type BlueprintBox,
  type StartupBlueprint,
  type StartupBlueprintAnchor,
  type StartupBlueprintItem,
  type StartupBlueprintKind,
  type StartupBlueprintRegion
} from '../../../shared/startup-blueprint'

function toBox(r: DOMRectReadOnly): BlueprintBox {
  return { x: r.x, y: r.y, w: r.width, h: r.height }
}

function clipBox(a: BlueprintBox, clip: BlueprintBox): BlueprintBox | null {
  const x1 = Math.max(a.x, clip.x)
  const y1 = Math.max(a.y, clip.y)
  const x2 = Math.min(a.x + a.w, clip.x + clip.w)
  const y2 = Math.min(a.y + a.h, clip.y + clip.h)
  const w = x2 - x1
  const h = y2 - y1
  return w >= 6 && h >= 5 ? { x: x1, y: y1, w, h } : null
}

function isHiddenElement(el: Element): boolean {
  // Decorative elements such as `[data-sidebar-mode-pill]`, `[data-panel-pill]`, and greeting SVGs
  // carry `aria-hidden="true"` while visually rendered; only skip layout-hidden subtrees.
  return Boolean(el.closest('[hidden], [inert], .hidden, [style*="display: none"], [style*="display:none"]'))
}

function centeredGlyphBox(rect: BlueprintBox, size = 15): BlueprintBox {
  const s = Math.min(size, rect.w, rect.h)
  return {
    x: rect.x + (rect.w - s) * 0.5,
    y: rect.y + (rect.h - s) * 0.5,
    w: s,
    h: s
  }
}

function measureTextLines(el: Element, clip: BlueprintBox, maxLines = 3): BlueprintBox[] {
  const doc = el.ownerDocument
  if (typeof doc?.createRange === 'function') {
    const range = doc.createRange()
    range.selectNodeContents(el)
    const rects = Array.from(range.getClientRects())
    const lines: BlueprintBox[] = []
    for (const r of rects) {
      if (r.width < 6 || r.height < 5) continue
      const clipped = clipBox(toBox(r), clip)
      if (!clipped) continue
      const lineY = clipped.y + (clipped.h - 10) * 0.5
      const prev = lines.at(-1)
      // Merge adjacent inline spans (e.g. avatar + label) on the same visual line without bridging flex spacers.
      if (prev && Math.abs(prev.y - lineY) < 8) {
        const hGap = Math.max(clipped.x - (prev.x + prev.w), prev.x - (clipped.x + clipped.w))
        if (hGap <= 24) {
          const right = Math.max(prev.x + prev.w, clipped.x + clipped.w)
          prev.x = Math.min(prev.x, clipped.x)
          prev.w = right - prev.x
        }
      } else {
        if (lines.length >= maxLines) break
        lines.push({ x: clipped.x, y: lineY, w: clipped.w, h: 10 })
      }
    }
    if (lines.length > 0) return lines
  }
  const fallback = clipBox(toBox(el.getBoundingClientRect()), clip)
  if (!fallback) return []
  return [{
    x: fallback.x,
    y: fallback.y + (fallback.h - 10) * 0.5,
    w: Math.min(fallback.w, 180),
    h: 10
  }]
}

function collectRowBars(
  container: Element,
  clip: BlueprintBox,
  limit: number
): BlueprintBox[] {
  const candidates = container.querySelectorAll('p, a, button, [role="button"], [role="treeitem"]')
  const seenBands = new Set<number>()
  const rows: BlueprintBox[] = []
  for (const el of candidates) {
    if (rows.length >= limit) break
    if (isHiddenElement(el)) continue
    const raw = toBox(el.getBoundingClientRect())
    if (raw.w < 16 || raw.h < 10 || raw.h > 56) continue
    const clipped = clipBox(raw, clip)
    if (!clipped) continue
    const band = Math.round(clipped.y / 18)
    if (seenBands.has(band)) continue

    const textLines = measureTextLines(el, clipped, 1)
    const bar = textLines[0] ?? {
      x: clipped.x + 8,
      y: clipped.y + (clipped.h - 10) * 0.5,
      w: Math.max(28, Math.min(176, clipped.w - 16)),
      h: 10
    }
    if (bar.w < 14) continue
    seenBands.add(band)
    rows.push(bar)
  }
  return rows
}

export function captureStartupBlueprint(
  root: ParentNode,
  options: { leftOpen: boolean; rightOpen: boolean }
): StartupBlueprint | null {
  const wsShell = root.querySelector<HTMLElement>('[data-workspace-shell]')
  const kanbanShell = root.querySelector<HTMLElement>('[data-kanban-page]')
  const isKanban = !(wsShell && !isHiddenElement(wsShell)) && Boolean(kanbanShell && !isHiddenElement(kanbanShell))
  const shell = isKanban ? kanbanShell : wsShell
  if (!shell || isHiddenElement(shell)) return null
  const shellRect = shell.getBoundingClientRect()
  const winW = Math.round(shellRect.width)
  const winH = Math.round(shellRect.height)
  if (winW < 320 || winH < 240) return null

  const leftOpen = !isKanban && options.leftOpen && winW >= 648
  const rightOpen = !isKanban && options.rightOpen && winW >= (leftOpen ? 896 : 648)
  const headerBox = workspaceRegionBox(0, winW, winH, leftOpen, rightOpen)
  const leftBox = workspaceRegionBox(1, winW, winH, leftOpen, rightOpen)
  const centerBox = workspaceRegionBox(2, winW, winH, leftOpen, rightOpen)
  const rightBox = workspaceRegionBox(3, winW, winH, leftOpen, rightOpen)

  const items: StartupBlueprintItem[] = []
  const push = (
    rect: BlueprintBox | null,
    box: BlueprintBox,
    region: StartupBlueprintRegion,
    kind: StartupBlueprintKind,
    anchor: StartupBlueprintAnchor,
    radius: number
  ) => {
    if (!rect || rect.w < 5 || rect.h < 5 || items.length >= 136) return
    items.push(encodeBlueprintItem(rect, box, region, kind, anchor, radius))
  }

  const glass = shell.ownerDocument?.documentElement?.dataset?.surfaceStyle === 'glass'
  const isBotOrbButton = (btn: Element) =>
    btn.hasAttribute('data-bot-orb-button') || Boolean(btn.querySelector('[data-bot-orb], [data-bot-orb-shell]'))
  const isGlassOrbBtn = (btn: Element) =>
    btn.classList.contains('bg-glass-orb-background') || btn.getAttribute('role') === 'switch'
  const pushIconButton = (
    btn: Element,
    r: BlueprintBox,
    box: BlueprintBox,
    region: StartupBlueprintRegion,
    anchor: StartupBlueprintAnchor
  ) => {
    const asOrb = (glass && btn.classList.contains('bg-glass-orb-background')) || btn.getAttribute('role') === 'switch'
    if (asOrb) {
      const orb = centeredGlyphBox(r, 22)
      push(orb, box, region, 'pill', anchor, orb.w * 0.5)
    } else {
      push(centeredGlyphBox(r, 15), box, region, 'ghost', anchor, 4.5)
    }
  }

  // 1. Header (`region = 0`)
  const header = shell.querySelector('[data-app-header], [data-kanban-header]')
  if (header && !isHiddenElement(header)) {
    const leadingBtns = Array.from(header.querySelectorAll('[data-header-leading] button')).filter(
      (b) => !isHiddenElement(b)
    )
    for (const btn of leadingBtns) {
      const r = clipBox(toBox(btn.getBoundingClientRect()), headerBox)
      if (!r) continue
      if (isBotOrbButton(btn)) {
        const orb = centeredGlyphBox(r, glass ? 24 : 18)
        push(orb, headerBox, 0, 'orb', 'tl', orb.w * 0.5)
      } else {
        pushIconButton(btn, r, headerBox, 0, 'tl')
      }
    }

    const tabStrip = header.querySelector('[data-header-tabs] [role="tablist"], [data-header-tabs] > div')
    if (tabStrip && !isHiddenElement(tabStrip)) {
      const stripRect = clipBox(toBox(tabStrip.getBoundingClientRect()), headerBox)
      if (stripRect && stripRect.w >= 36) {
        push(stripRect, headerBox, 0, 'capsule', 'tc', Math.min(stripRect.h * 0.5, 16))
        const activeTab = tabStrip.querySelector('[data-tab-active]')
        if (activeTab && !isHiddenElement(activeTab)) {
          const ar = clipBox(toBox(activeTab.getBoundingClientRect()), stripRect)
          if (ar) push(ar, headerBox, 0, 'pill', 'tc', Math.min(ar.h * 0.5, 14))
        }
        const inactiveTabs = Array.from(
          tabStrip.querySelectorAll('[data-session-tab]:not([data-tab-active]), [role="tab"]:not([data-tab-active])')
        )
          .filter((el) => !isHiddenElement(el))
          .slice(0, 4)
        for (const tab of inactiveTabs) {
          const tr = clipBox(toBox(tab.getBoundingClientRect()), stripRect)
          if (tr && tr.w >= 24) {
            const barW = Math.min(96, Math.max(12, tr.w * 0.52))
            push(
              { x: tr.x + (tr.w - barW) * 0.5, y: tr.y + (tr.h - 8) * 0.5, w: barW, h: 8 },
              headerBox,
              0,
              'bar',
              'tc',
              4
            )
          }
        }
      }
    }

    const trailingBtns = Array.from(header.querySelectorAll('[data-header-trailing] button')).filter(
      (b) => !isHiddenElement(b)
    )
    for (const btn of trailingBtns.slice(0, 5)) {
      const r = clipBox(toBox(btn.getBoundingClientRect()), headerBox)
      if (!r) continue
      if (r.w > 40) push(r, headerBox, 0, 'capsule', 'tr', 7)
      else pushIconButton(btn, r, headerBox, 0, 'tr')
    }
  }

  // 2. Left Sidebar (`region = 1`)
  const leftRail = shell.querySelector('[data-workspace-left-rail]')
  if (leftOpen && leftRail && !isHiddenElement(leftRail) && leftBox.w > 0) {
    const modeSwitch = leftRail.querySelector('[data-slot="toggle-group"]')
    if (modeSwitch && !isHiddenElement(modeSwitch)) {
      const mr = clipBox(toBox(modeSwitch.getBoundingClientRect()), leftBox)
      if (mr) push(mr, leftBox, 1, 'capsule', 'tl', mr.h * 0.5)
      const activePill = modeSwitch.querySelector('[data-sidebar-mode-pill]')
      if (activePill && !isHiddenElement(activePill)) {
        const pr = clipBox(toBox(activePill.getBoundingClientRect()), leftBox)
        if (pr) push(pr, leftBox, 1, 'pill', 'tl', pr.h * 0.5)
      }
    }

    const hasTopModeSwitch = Boolean(modeSwitch && !isHiddenElement(modeSwitch))
    const scrollViewport = leftRail.querySelector('[data-slot="scroll-area-viewport"]') ?? leftRail
    const listClip: BlueprintBox = {
      x: leftBox.x,
      y: leftBox.y + (hasTopModeSwitch ? 40 : 6),
      w: leftBox.w,
      h: Math.max(0, leftBox.h - (hasTopModeSwitch ? 84 : 50))
    }
    const activeSidebarRow = scrollViewport.querySelector('[data-sidebar-selected]')
    if (activeSidebarRow && !isHiddenElement(activeSidebarRow)) {
      const ar = clipBox(toBox(activeSidebarRow.getBoundingClientRect()), listClip)
      if (ar) push(ar, leftBox, 1, 'capsule', 'tl', 8)
    }
    for (const bar of collectRowBars(scrollViewport, listClip, 12)) {
      push(bar, leftBox, 1, 'bar', 'tl', 5)
    }

    const footerClip: BlueprintBox = {
      x: leftBox.x,
      y: leftBox.y + leftBox.h - 48,
      w: leftBox.w,
      h: 48
    }
    const footerBtns = Array.from(leftRail.querySelectorAll('button')).filter((b) => {
      if (isHiddenElement(b)) return false
      const r = b.getBoundingClientRect()
      return r.top >= footerClip.y - 4 && r.width >= 12 && r.height >= 16
    })
    for (const btn of footerBtns.slice(0, 10)) {
      const r = clipBox(toBox(btn.getBoundingClientRect()), footerClip)
      if (!r) continue
      if (btn.hasAttribute('data-space-compact-dot')) {
        push(centeredGlyphBox(r, 6), leftBox, 1, 'ghost', 'bl', 3)
      } else if (btn.hasAttribute('data-space-id') || btn.hasAttribute('data-space-create')) {
        push(centeredGlyphBox(r, 10), leftBox, 1, 'ghost', 'bl', 3)
      } else if (isGlassOrbBtn(btn)) {
        pushIconButton(btn, r, leftBox, 1, 'bl')
      } else {
        push(centeredGlyphBox(r, 15), leftBox, 1, 'ghost', 'bl', 4.5)
      }
    }
  }

  // 3. Center Content Card Inner (`region = 2`)
  const contentInner = shell.querySelector('[data-content-inner]')
  if (contentInner && !isHiddenElement(contentInner)) {
    const captureComposer = (comp: Element, clip: BlueprintBox, anchor: StartupBlueprintAnchor): BlueprintBox | null => {
      const cr = clipBox(toBox(comp.getBoundingClientRect()), clip)
      if (!cr) return null
      push(cr, centerBox, 2, 'capsule', anchor, 16)
      push(
        { x: cr.x + 14, y: cr.y + 14, w: Math.min(132, Math.max(48, cr.w * 0.24)), h: 10 },
        centerBox,
        2,
        'bar',
        anchor,
        5
      )
      const addon = comp.querySelector('[data-slot="input-group-addon"]')
      if (addon && !isHiddenElement(addon)) {
        const addonBtns = Array.from(addon.querySelectorAll('button')).filter(
          (b) => !isHiddenElement(b) && b.getBoundingClientRect().width >= 16
        )
        const sendBtn = addonBtns.at(-1)
        for (const chip of addonBtns.slice(0, 2)) {
          if (chip === sendBtn) continue
          const br = clipBox(toBox(chip.getBoundingClientRect()), cr)
          if (br) {
            push(
              { x: br.x + 2, y: br.y + (br.h - 9) * 0.5, w: Math.max(14, br.w - 4), h: 9 },
              centerBox,
              2,
              'bar',
              anchor,
              4.5
            )
          }
        }
        if (sendBtn) {
          const sr = clipBox(toBox(sendBtn.getBoundingClientRect()), cr)
          if (sr) push(sr, centerBox, 2, 'orb', anchor, Math.min(sr.w, sr.h) * 0.5)
        }
      }
      return cr
    }

    const captureGreeting = (container: Element, clip: BlueprintBox, anchor: StartupBlueprintAnchor): void => {
      const emptyBox = container.querySelector('[data-slot="empty"]')
      if (!emptyBox || isHiddenElement(emptyBox)) return
      const emblem = emptyBox.querySelector('img, svg')
      if (emblem && !isHiddenElement(emblem)) {
        const sr = clipBox(toBox(emblem.getBoundingClientRect()), clip)
        if (sr) push(sr, centerBox, 2, 'ghost', anchor, 10)
      }
      const quote = emptyBox.querySelector('p')
      if (quote && !isHiddenElement(quote)) {
        for (const line of measureTextLines(quote, clip, 3)) {
          push({ ...line, h: 12 }, centerBox, 2, 'bar', anchor, 6)
        }
      }
    }

    const captureTranscript = (
      scrollers: Element[],
      clip: BlueprintBox,
      anchor: StartupBlueprintAnchor,
      limit: number
    ): void => {
      const transcriptShapes: Array<{ rect: BlueprintBox; kind: StartupBlueprintKind; r: number }> = []
      for (const scroller of scrollers) {
        const sClip = clipBox(toBox(scroller.getBoundingClientRect()), clip)
        if (!sClip) continue
        const blocks = scroller.querySelectorAll(
          '[data-slot="bubble-content"], [data-slot="message-content"] pre, [data-slot="message-content"] p'
        )
        for (const block of blocks) {
          if (isHiddenElement(block)) continue
          if (block.tagName === 'P' && block.closest('[data-slot="bubble-content"]')) continue
          const br = clipBox(toBox(block.getBoundingClientRect()), sClip)
          if (!br) continue
          if (block.hasAttribute('data-slot') || block.tagName === 'PRE') {
            transcriptShapes.push({ rect: br, kind: 'capsule', r: 12 })
          } else {
            for (const line of measureTextLines(block, sClip, 3)) {
              transcriptShapes.push({ rect: line, kind: 'bar', r: 5 })
            }
          }
        }
      }
      for (const shape of transcriptShapes.slice(-limit)) {
        push(shape.rect, centerBox, 2, shape.kind, anchor, shape.r)
      }
    }

    const captureEmptyState = (emptyBox: Element, clip: BlueprintBox, anchor: StartupBlueprintAnchor): void => {
      const iconBox = emptyBox.querySelector('[data-slot="empty-media"], img, svg')
      if (iconBox && !isHiddenElement(iconBox)) {
        const ir = clipBox(toBox(iconBox.getBoundingClientRect()), clip)
        if (ir) push(ir, centerBox, 2, 'ghost', anchor, 10)
      }
      const texts = Array.from(emptyBox.querySelectorAll('[data-slot="empty-title"], [data-slot="empty-description"], p'))
      const seenTextEls = new Set<Element>()
      for (const textEl of texts) {
        if (seenTextEls.has(textEl) || isHiddenElement(textEl)) continue
        seenTextEls.add(textEl)
        for (const line of measureTextLines(textEl, clip, 2)) {
          push({ ...line, h: 10 }, centerBox, 2, 'bar', anchor, 5)
        }
      }
      const actionBtn = emptyBox.querySelector('button')
      if (actionBtn && !isHiddenElement(actionBtn)) {
        const br = clipBox(toBox(actionBtn.getBoundingClientRect()), clip)
        if (br) push(br, centerBox, 2, 'pill', anchor, 8)
      }
    }

    const pushLineStubs = (
      area: BlueprintBox,
      ratios: readonly number[],
      anchor: StartupBlueprintAnchor,
      maxWidth: number
    ): void => {
      if (area.w < 80 || area.h < 48) return
      const baseW = Math.min(area.w - 32, maxWidth)
      for (let i = 0; i < ratios.length; i++) {
        const y = area.y + 14 + i * 20
        if (y + 9 > area.y + area.h - 10) break
        const w = Math.max(28, baseW * ratios[i]!)
        push({ x: area.x + 16, y, w, h: 9 }, centerBox, 2, 'bar', anchor, 4.5)
      }
    }

    const captureNonChatPane = (
      container: Element,
      clip: BlueprintBox,
      anchor: StartupBlueprintAnchor,
      rowLimit: number
    ): void => {
      const browserForm = container.querySelector('form')
      const addrInput = browserForm && !isHiddenElement(browserForm) ? browserForm.querySelector('input') : null
      if (browserForm && addrInput && !isHiddenElement(addrInput)) {
        const toolbarClip = clipBox(toBox(browserForm.getBoundingClientRect()), clip)
        if (toolbarClip) {
          const inputRect = clipBox(toBox(addrInput.getBoundingClientRect()), toolbarClip)
          const navBtns = Array.from(browserForm.querySelectorAll('button')).filter((b) => !isHiddenElement(b))
          let leading = 0
          let trailing = 0
          for (const btn of navBtns) {
            const br = clipBox(toBox(btn.getBoundingClientRect()), toolbarClip)
            if (!br) continue
            if (inputRect && br.x + br.w <= inputRect.x + 2) {
              if (leading < 3) {
                push(centeredGlyphBox(br, 13), centerBox, 2, 'ghost', anchor, 4)
                leading++
              }
            } else if (inputRect && br.x >= inputRect.x + inputRect.w - 2) {
              if (trailing < 2) {
                push(centeredGlyphBox(br, 13), centerBox, 2, 'ghost', anchor, 4)
                trailing++
              }
            }
          }
          if (inputRect) {
            push(inputRect, centerBox, 2, 'pill', anchor, Math.min(inputRect.h * 0.5, 8))
          }
        }
        return
      }

      const termPanel = container.querySelector('[data-terminal-panel]')
      if (termPanel && !isHiddenElement(termPanel)) {
        const termClip = clipBox(toBox(termPanel.getBoundingClientRect()), clip)
        if (termClip) pushLineStubs(termClip, [0.38, 0.62, 0.48, 0.26], anchor, 420)
        return
      }

      const emptyBox = container.querySelector('[data-slot="empty"]')
      if (emptyBox && !isHiddenElement(emptyBox)) {
        captureEmptyState(emptyBox, clip, anchor === 'box' ? 'box' : 'cc')
        return
      }

      let bodyClip = clip
      const fileHeader = container.querySelector('header')
      if (fileHeader && !isHiddenElement(fileHeader)) {
        const hr = clipBox(toBox(fileHeader.getBoundingClientRect()), clip)
        if (hr && hr.h <= 56) {
          const headerTitle = fileHeader.querySelector('span')
          const titleBar = headerTitle && !isHiddenElement(headerTitle)
            ? measureTextLines(headerTitle, hr, 1)[0]
            : undefined
          push(
            titleBar ?? { x: hr.x + 14, y: hr.y + (hr.h - 9) * 0.5, w: Math.min(160, Math.max(40, hr.w * 0.35)), h: 9 },
            centerBox,
            2,
            'bar',
            anchor,
            4.5
          )
          bodyClip = {
            x: clip.x,
            y: hr.y + hr.h + 4,
            w: clip.w,
            h: Math.max(0, clip.y + clip.h - (hr.y + hr.h + 4))
          }
        }
      }

      const imageStage = container.querySelector('[data-file-image-stage]')
      if (imageStage && !isHiddenElement(imageStage)) {
        const previewImg = imageStage.querySelector('[data-file-image-preview]')
        if (previewImg && !isHiddenElement(previewImg)) {
          const ir = clipBox(toBox(previewImg.getBoundingClientRect()), bodyClip)
          if (ir && ir.w >= 24 && ir.h >= 24) {
            push(ir, centerBox, 2, 'capsule', anchor, 10)
          }
        }
        const toolbar = imageStage.querySelector('[data-file-image-toolbar]')
        if (toolbar && !isHiddenElement(toolbar)) {
          const tr = clipBox(toBox(toolbar.getBoundingClientRect()), bodyClip)
          if (tr) push(tr, centerBox, 2, 'pill', anchor, Math.min(tr.h * 0.5, 14))
        }
        return
      }

      const markdownPreview = container.querySelector('[data-markdown-preview]')
      if (markdownPreview && !isHiddenElement(markdownPreview)) {
        const mdClip = clipBox(toBox(markdownPreview.getBoundingClientRect()), bodyClip) ?? bodyClip
        const imgs = Array.from(markdownPreview.querySelectorAll('img')).filter((el) => !isHiddenElement(el))
        for (const img of imgs.slice(0, 2)) {
          const ir = clipBox(toBox(img.getBoundingClientRect()), mdClip)
          if (!ir || ir.w < 28 || ir.h < 28) continue
          const aspect = ir.w / Math.max(1, ir.h)
          const isSquareLogo = aspect >= 0.75 && aspect <= 1.35 && ir.w <= 128 && ir.h <= 128
          push(ir, centerBox, 2, isSquareLogo ? 'ghost' : 'capsule', anchor, isSquareLogo ? 12 : 10)
        }
        const mdBlocks = Array.from(markdownPreview.querySelectorAll('h1, h2, h3, h4, p, li, pre')).filter(
          (el) => !isHiddenElement(el)
        )
        const seenBands = new Set<number>()
        let count = 0
        for (const block of mdBlocks) {
          if (count >= rowLimit) break
          if (block.tagName === 'PRE') {
            const pr = clipBox(toBox(block.getBoundingClientRect()), mdClip)
            if (pr && pr.h >= 24) {
              push(pr, centerBox, 2, 'capsule', anchor, 10)
              count++
            }
            continue
          }
          const lines = measureTextLines(block, mdClip, 2)
          for (const line of lines) {
            if (count >= rowLimit) break
            const band = Math.round(line.y / 16)
            if (seenBands.has(band)) continue
            seenBands.add(band)
            const h = block.tagName === 'H1' ? 12 : block.tagName === 'H2' ? 11 : 9
            push({ ...line, h }, centerBox, 2, 'bar', anchor, h * 0.5)
            count++
          }
        }
        return
      }

      const cards = Array.from(container.querySelectorAll('pre, [data-slot="card"], [role="region"]')).filter(
        (el) => !isHiddenElement(el)
      )
      for (const card of cards.slice(0, 6)) {
        const cr = clipBox(toBox(card.getBoundingClientRect()), bodyClip)
        if (cr && cr.h >= 28 && cr.w < clip.w * 0.96) {
          push(cr, centerBox, 2, 'capsule', anchor, 10)
        }
      }
      const rows = collectRowBars(container, bodyClip, rowLimit)
      for (const row of rows) {
        push(row, centerBox, 2, 'bar', anchor, 5)
      }
      // Shadow-DOM code/diff editors (`<diffs-container>`) expose no light-DOM text lines.
      if (rows.length === 0 && container.querySelector('diffs-container')) {
        pushLineStubs(bodyClip, [0.42, 0.66, 0.54, 0.72, 0.36], anchor, 440)
      }
    }

    const splitPanes = Array.from(contentInner.querySelectorAll('[data-split-pane="true"]')).filter(
      (el) =>
        !isHiddenElement(el) &&
        !el.hasAttribute('data-pane-retained') &&
        !el.hasAttribute('data-pane-collapsing') &&
        el.getBoundingClientRect().width >= 40 &&
        el.getBoundingClientRect().height >= 40
    )

    if (splitPanes.length > 1) {
      const visibleSplitPanes = splitPanes.slice(0, 8)
      const perPaneShapes = Math.max(4, Math.floor(18 / visibleSplitPanes.length))
      const paneBodies: Array<{ pane: Element; bodyClip: BlueprintBox }> = []

      // Pass 1: capture every split pane's outer frame and header first so dense layouts never drop a pane.
      for (const pane of visibleSplitPanes) {
        const paneClip = clipBox(toBox(pane.getBoundingClientRect()), centerBox)
        if (!paneClip) continue
        push(paneClip, centerBox, 2, 'capsule', 'box', 8)

        let paneBodyClip = paneClip
        const paneHeader = pane.querySelector('[data-pane-header="true"]')
        if (paneHeader && !isHiddenElement(paneHeader)) {
          const hr = clipBox(toBox(paneHeader.getBoundingClientRect()), paneClip)
          if (hr) {
            const titleEl = paneHeader.querySelector('span')
            const titleBar = titleEl && !isHiddenElement(titleEl) ? measureTextLines(titleEl, hr, 1)[0] : undefined
            push(
              titleBar
                ? { ...titleBar, h: 8 }
                : { x: hr.x + 14, y: hr.y + (hr.h - 8) * 0.5, w: Math.min(110, Math.max(28, hr.w * 0.32)), h: 8 },
              centerBox,
              2,
              'bar',
              'box',
              4
            )
            paneBodyClip = {
              x: paneClip.x,
              y: hr.y + hr.h + 2,
              w: paneClip.w,
              h: Math.max(0, paneClip.y + paneClip.h - (hr.y + hr.h + 2))
            }
          }
        }
        paneBodies.push({ pane, bodyClip: paneBodyClip })
      }

      // Pass 2: populate each pane's interior within the shared blueprint budget.
      for (const { pane, bodyClip } of paneBodies) {
        const paneComposer = Array.from(pane.querySelectorAll('[data-startup-composer], [data-tab-reference-target]')).find(
          (el) => !isHiddenElement(el) && el.getBoundingClientRect().width >= 80
        )
        if (paneComposer) {
          captureComposer(paneComposer, bodyClip, 'box')
          const paneScrollers = Array.from(pane.querySelectorAll('[data-slot="message-scroller-viewport"]')).filter(
            (el) => !isHiddenElement(el)
          )
          if (paneScrollers.length > 0) {
            captureTranscript(paneScrollers.slice(0, 1), bodyClip, 'box', perPaneShapes)
          } else {
            captureGreeting(pane, bodyClip, 'box')
          }
        } else {
          captureNonChatPane(pane, bodyClip, 'box', perPaneShapes)
        }
      }
    } else {
      const composers = Array.from(contentInner.querySelectorAll('[data-startup-composer], [data-tab-reference-target]')).filter(
        (el) => !isHiddenElement(el) && el.getBoundingClientRect().width >= 80
      )
      const visiblePanels = Array.from(contentInner.querySelectorAll('[data-panel]')).filter(
        (el) => !isHiddenElement(el)
      )
      const multiPane = composers.length > 1 || visiblePanels.length > 1

      let primaryAnchor: StartupBlueprintAnchor = multiPane ? 'box' : 'cb'
      for (const comp of composers.slice(0, 3)) {
        const rawCr = clipBox(toBox(comp.getBoundingClientRect()), centerBox)
        if (!rawCr) continue
        const isCentered = !multiPane && rawCr.y + rawCr.h < centerBox.y + centerBox.h - 90
        const compAnchor: StartupBlueprintAnchor = multiPane ? 'box' : isCentered ? 'cc' : 'cb'
        if (comp === composers[0]) primaryAnchor = compAnchor
        captureComposer(comp, centerBox, compAnchor)
      }

      if (primaryAnchor === 'cc') {
        captureGreeting(contentInner, centerBox, 'cc')
        const firstComp = composers[0]?.getBoundingClientRect()
        if (firstComp) {
          const belowClip: BlueprintBox = {
            x: centerBox.x,
            y: firstComp.bottom + 12,
            w: centerBox.w,
            h: Math.max(0, centerBox.y + centerBox.h - (firstComp.bottom + 16))
          }
          if (belowClip.h >= 28) {
            for (const row of collectRowBars(contentInner, belowClip, 5)) {
              push(row, centerBox, 2, 'bar', 'cc', 5)
            }
          }
        }
      } else {
        // Active session transcript / kanban / code or diff view
        const scrollers = Array.from(contentInner.querySelectorAll('[data-slot="message-scroller-viewport"]')).filter(
          (el) => !isHiddenElement(el)
        )
        if (scrollers.length > 0) {
          captureTranscript(scrollers.slice(0, 2), centerBox, multiPane ? 'box' : 'cb', 14)
        } else if (composers.length > 0) {
          captureGreeting(contentInner, centerBox, multiPane ? 'box' : 'cc')
        } else {
          const kanbanColumns = Array.from(contentInner.querySelectorAll('[data-kanban-column]')).filter(
            (el) => !isHiddenElement(el)
          )
          const kanbanListRows = Array.from(contentInner.querySelectorAll('[data-kanban-list-row]')).filter(
            (el) => !isHiddenElement(el)
          )

          if (kanbanColumns.length > 0) {
            // Kanban Board view: swimlane columns, column header bars, elevated issue cards, and collapsed rails
            for (const col of kanbanColumns.slice(0, 6)) {
              const colClip = clipBox(toBox(col.getBoundingClientRect()), centerBox)
              if (!colClip || colClip.w < 48) continue
              push(colClip, centerBox, 2, 'capsule', 'tl', 12)

              const headerTitle = col.firstElementChild?.querySelector('span')
              const headerBar = headerTitle && !isHiddenElement(headerTitle)
                ? measureTextLines(headerTitle, colClip, 1)[0]
                : undefined
              push(
                headerBar ?? { x: colClip.x + 12, y: colClip.y + 15, w: Math.min(72, colClip.w - 28), h: 10 },
                centerBox,
                2,
                'bar',
                'tl',
                5
              )

              const cards = Array.from(col.querySelectorAll('[data-kanban-card]')).filter(
                (el) => !isHiddenElement(el)
              )
              for (const card of cards.slice(0, 4)) {
                const cardClip = clipBox(toBox(card.getBoundingClientRect()), colClip)
                if (!cardClip || cardClip.h < 28) continue
                push(cardClip, centerBox, 2, 'pill', 'tl', 8)
                push(
                  {
                    x: cardClip.x + 12,
                    y: cardClip.y + Math.min(34, Math.max(12, cardClip.h * 0.36)),
                    w: Math.max(36, Math.min(cardClip.w - 28, cardClip.w * 0.72)),
                    h: 9
                  },
                  centerBox,
                  2,
                  'bar',
                  'tl',
                  4.5
                )
              }
            }

            const hiddenCols = Array.from(contentInner.querySelectorAll('[data-kanban-hidden-column]')).filter(
              (el) => !isHiddenElement(el)
            )
            for (const pill of hiddenCols.slice(0, 4)) {
              const pr = clipBox(toBox(pill.getBoundingClientRect()), centerBox)
              if (pr && pr.w >= 40) push(pr, centerBox, 2, 'capsule', 'tl', 8)
            }
          } else if (kanbanListRows.length > 0) {
            // Kanban List view: status group containers + issue title rows
            const seenGroups = new Set<Element>()
            for (const row of kanbanListRows) {
              const group = row.parentElement
              if (!group || seenGroups.has(group) || isHiddenElement(group)) continue
              seenGroups.add(group)
              const gr = clipBox(toBox(group.getBoundingClientRect()), centerBox)
              if (gr && gr.h >= 28) push(gr, centerBox, 2, 'capsule', 'box', 12)
              if (seenGroups.size >= 5) break
            }
            for (const row of kanbanListRows.slice(0, 12)) {
              const rr = clipBox(toBox(row.getBoundingClientRect()), centerBox)
              if (!rr) continue
              push(
                {
                  x: rr.x + 14,
                  y: rr.y + (rr.h - 9) * 0.5,
                  w: Math.max(64, Math.min(320, rr.w * 0.45)),
                  h: 9
                },
                centerBox,
                2,
                'bar',
                'box',
                4.5
              )
            }
          } else {
            captureNonChatPane(contentInner, centerBox, 'box', 10)
          }
        }
      }
    }
  }

  // 4. Right Workspace Panel (`region = 3`)
  const rightRail = shell.querySelector('[data-workspace-right-rail]')
  if (rightOpen && rightRail && !isHiddenElement(rightRail) && rightBox.w > 0) {
    const panelSwitch = rightRail.querySelector('[data-slot="toggle-group"]')
    if (panelSwitch && !isHiddenElement(panelSwitch)) {
      const sr = clipBox(toBox(panelSwitch.getBoundingClientRect()), rightBox)
      if (sr) push(sr, rightBox, 3, 'capsule', 'tl', sr.h * 0.5)
      const activePill = panelSwitch.querySelector('[data-panel-pill]')
      if (activePill && !isHiddenElement(activePill)) {
        const pr = clipBox(toBox(activePill.getBoundingClientRect()), rightBox)
        if (pr) push(pr, rightBox, 3, 'pill', 'tl', pr.h * 0.5)
      }
    }
    const rightListClip: BlueprintBox = {
      x: rightBox.x,
      y: rightBox.y + 38,
      w: rightBox.w,
      h: Math.max(0, rightBox.h - 46)
    }
    for (const bar of collectRowBars(rightRail, rightListClip, 12)) {
      push(bar, rightBox, 3, 'bar', 'tl', 4.75)
    }
  }

  if (items.length === 0) return null
  return {
    version: 1,
    leftOpen,
    rightOpen,
    refCardW: centerBox.w,
    items
  }
}
