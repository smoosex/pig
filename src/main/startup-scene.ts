/**
 * Blueprint-aligned workspace skeleton + Jade Border-Beam startup scene.
 *
 * `runStartupScene` is serialized with Function#toString into the sandboxed startup document, so it
 * must remain completely self-contained (zero external runtime closures). It projects the persisted
 * `StartupBlueprint` (or a clean empty-home fallback on first install) to the live window size so
 * every frosted shape sits 1:1 over the real UI element that sharpens out of blur beneath it.
 */
import type { StartupBlueprint, StartupBlueprintItem } from '../shared/startup-blueprint'

export interface StartupThemeColors {
  background: string
  card: string
  primaryRgb: string
}

export interface StartupSceneConfig {
  surfaceStyle?: 'glass' | 'solid'
  leftOpen?: boolean
  rightOpen?: boolean
  lightTheme?: string
  darkTheme?: string
  lightColors?: StartupThemeColors
  darkColors?: StartupThemeColors
  blueprint?: StartupBlueprint | null
  /** True on a brand-new install so the cold-boot skeleton aligns 1:1 with the centered onboarding stage. */
  onboarding?: boolean
  /** False on Windows/Linux where traffic lights are absent on the left and caption controls sit on the right. */
  isMac?: boolean
}

export function runStartupScene(exitMs: number, initialConfig: StartupSceneConfig = {}): void {
  const canvas = document.querySelector('canvas')!
  const ctx = canvas.getContext('2d')!
  const reducedQuery = matchMedia('(prefers-reduced-motion: reduce)')
  const darkQuery = matchMedia('(prefers-color-scheme: dark)')

  let reduced = reducedQuery.matches
  let dark = darkQuery.matches
  let glass = initialConfig.surfaceStyle === 'glass'
  const bp = initialConfig.blueprint ?? null
  const leftPref = bp ? bp.leftOpen : initialConfig.leftOpen !== false
  const rightPref = bp ? bp.rightOpen : Boolean(initialConfig.rightOpen)
  const refCardW = bp ? bp.refCardW : 836
  const lightTheme = initialConfig.lightTheme ?? 'pig'
  const darkTheme = initialConfig.darkTheme ?? 'pig'
  const lightColors: StartupThemeColors = initialConfig.lightColors ?? (
    lightTheme === 'everforest'
      ? { background: '#efebd4', card: '#fdf6e3', primaryRgb: '67, 84, 22' }
      : { background: '#e5eaf0', card: '#f8f8fa', primaryRgb: '56, 103, 80' }
  )
  const darkColors: StartupThemeColors = initialConfig.darkColors ?? (
    darkTheme === 'everforest'
      ? { background: '#343f44', card: '#2d353b', primaryRgb: '167, 192, 128' }
      : { background: '#282f32', card: '#1e1f21', primaryRgb: '131, 192, 146' }
  )
  let dpr = 1
  let w = 0
  let h = 0

  // First-install fallback calibrated from Pig's real 1100x760 Empty Home DOM (`refCardW = 836`):
  // leading [sidebar, kanban | bot orb], trailing [new, bookmarks, right-panel], left space header +
  // empty-projects hint + bottom sidebar controls, centered greeting emblem + quote, and 768x128
  // (`max-w-3.5xl px-8`) centered composer.
  const isMac = initialConfig.isMac !== false
  const leadShift = isMac ? 0 : 68
  const trailShift = isMac ? 0 : 136
  const makeFallbackItems = (isGlass: boolean): StartupBlueprintItem[] => {
    const icon = (
      region: StartupBlueprintItem['region'],
      anchor: StartupBlueprintItem['anchor'],
      centerA: number,
      centerB: number
    ): StartupBlueprintItem =>
      isGlass
        ? { region, kind: 'pill', anchor, a: centerA - 11, b: centerB - 11, w: 22, h: 22, r: 11 }
        : { region, kind: 'ghost', anchor, a: centerA - 7.5, b: centerB - 7.5, w: 15, h: 15, r: 4.5 }
    return [
      icon(0, 'tl', 94 - leadShift, 20),
      icon(0, 'tl', 126 - leadShift, 20),
      isGlass
        ? { region: 0, kind: 'orb', anchor: 'tl', a: 159 - leadShift, b: 8, w: 24, h: 24, r: 12 }
        : { region: 0, kind: 'orb', anchor: 'tl', a: 162 - leadShift, b: 11, w: 18, h: 18, r: 9 },
      icon(0, 'tr', 90 + trailShift, 20),
      icon(0, 'tr', 58 + trailShift, 20),
      icon(0, 'tr', 26 + trailShift, 20),
      { region: 1, kind: 'bar', anchor: 'tl', a: 16, b: 14, w: 72, h: 10, r: 5 },
      { region: 1, kind: 'bar', anchor: 'tl', a: 16, b: 40, w: 150.6, h: 10, r: 5 },
      icon(1, 'bl', 26, 22),
      icon(1, 'bl', 56, 22),
      { region: 1, kind: 'pill', anchor: 'bl', a: 219, b: 11, w: 22, h: 22, r: 11 },
      { region: 2, kind: 'ghost', anchor: 'cc', a: 0, b: 0.165, w: 42, h: 42, r: 10 },
      { region: 2, kind: 'bar', anchor: 'cc', a: 0, b: 0.252, w: 289.5, h: 12, r: 6 },
      { region: 2, kind: 'bar', anchor: 'cc', a: 0, b: 0.286, w: 303.5, h: 12, r: 6 },
      { region: 2, kind: 'capsule', anchor: 'cc', a: 0, b: 0.505, w: 768, h: 128, r: 16 },
      { region: 2, kind: 'bar', anchor: 'cc', a: -308, b: 0.448, w: 124.6, h: 10, r: 5 },
      { region: 2, kind: 'bar', anchor: 'cc', a: -298, b: 0.558, w: 146.8, h: 9, r: 4.5 },
      { region: 2, kind: 'bar', anchor: 'cc', a: -188, b: 0.558, w: 57.4, h: 9, r: 4.5 },
      { region: 2, kind: 'orb', anchor: 'cc', a: 361, b: 0.558, w: 24, h: 24, r: 12 }
    ]
  }
  const onboardingMode = Boolean(initialConfig.onboarding)
  const makeOnboardingItems = (): StartupBlueprintItem[] => [
    { region: 0, kind: 'pill', anchor: 'tc', a: -118, b: 8, w: 72, h: 24, r: 12 },
    { region: 0, kind: 'bar', anchor: 'tc', a: -38, b: 14, w: 58, h: 12, r: 6 },
    { region: 0, kind: 'bar', anchor: 'tc', a: 36, b: 14, w: 58, h: 12, r: 6 },
    { region: 0, kind: 'bar', anchor: 'tc', a: 112, b: 14, w: 64, h: 12, r: 6 },
    { region: 2, kind: 'pill', anchor: 'cc', a: 0, b: 0.13, w: 56, h: 56, r: 16 },
    { region: 2, kind: 'bar', anchor: 'cc', a: 0, b: 0.26, w: 210, h: 16, r: 8 },
    { region: 2, kind: 'bar', anchor: 'cc', a: 0, b: 0.32, w: 340, h: 10, r: 5 },
    { region: 2, kind: 'capsule', anchor: 'box', a: 0.05, b: 0.42, w: 0.43, h: 0.28, r: 14 },
    { region: 2, kind: 'capsule', anchor: 'box', a: 0.52, b: 0.42, w: 0.43, h: 0.28, r: 14 },
    { region: 2, kind: 'capsule', anchor: 'box', a: 0.05, b: 0.74, w: 0.90, h: 0.13, r: 14 }
  ]
  const hasPersistedItems = Boolean(bp?.items?.length)
  let items = onboardingMode
    ? makeOnboardingItems()
    : hasPersistedItems
      ? bp!.items
      : makeFallbackItems(glass)

  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  const easeOutCubic = (x: number) => 1 - (1 - clamp(x)) ** 3

  const roundRect = (x: number, y: number, rw: number, rh: number, r: number): Path2D => {
    const p = new Path2D()
    const cw = Math.max(0, rw)
    const ch = Math.max(0, rh)
    p.roundRect(x, y, cw, ch, Math.min(Math.max(0, r), cw * 0.5, ch * 0.5))
    return p
  }

  const projectColX = (item: StartupBlueprintItem, bx: number, sw: number): [number, number] => {
    const refColW = Math.max(120, Math.min(832, refCardW) - 64)
    const curColW = Math.max(120, Math.min(832, sw) - 64)
    if (item.w >= refColW * 0.85) {
      const sc = curColW / refColW
      const pw = item.w * sc
      return [bx + sw * 0.5 + item.a * sc - pw * 0.5, pw]
    }
    const pw = Math.min(item.w, curColW)
    const edgeDelta = (curColW - refColW) * 0.5
    const offset = item.a < -refColW * 0.15
      ? item.a - edgeDelta
      : item.a > refColW * 0.15
        ? item.a + edgeDelta
        : item.a
    return [bx + sw * 0.5 + offset - pw * 0.5, pw]
  }

  const computeRegionTcScale = (reg: number, sw: number): number => {
    const avail = reg === 0 ? Math.max(80, sw - 512) : Math.max(80, sw - 32)
    let span = 0
    for (const item of items) {
      if (item.region !== reg || item.anchor !== 'tc') continue
      span = Math.max(span, item.w, 2 * (Math.abs(item.a) + item.w * 0.5))
    }
    return span > avail ? avail / Math.max(1, span) : 1
  }

  const projectItem = (
    item: StartupBlueprintItem,
    bx: number,
    by: number,
    bw: number,
    bh: number,
    tcScale: number
  ): [number, number, number, number] => {
    const sw = Math.max(1, bw)
    const sh = Math.max(1, bh)
    switch (item.anchor) {
      case 'tl':
        return [bx + item.a, by + item.b, Math.min(item.w, Math.max(0, sw - item.a - 4)), item.h]
      case 'tr':
        return [bx + sw - item.a - item.w, by + item.b, item.w, item.h]
      case 'tc': {
        const pw = item.w * tcScale
        return [bx + sw * 0.5 + item.a * tcScale - pw * 0.5, by + item.b, pw, item.h]
      }
      case 'bl':
        return [bx + item.a, by + sh - item.b - item.h, Math.min(item.w, Math.max(0, sw - item.a - 4)), item.h]
      case 'br':
        return [bx + sw - item.a - item.w, by + sh - item.b - item.h, item.w, item.h]
      case 'cc': {
        const [px, pw] = projectColX(item, bx, sw)
        return [px, by + item.b * sh - item.h * 0.5, pw, item.h]
      }
      case 'cb': {
        const [px, pw] = projectColX(item, bx, sw)
        return [px, by + sh - item.b - item.h, pw, item.h]
      }
      case 'box': {
        const rw = item.w * sw
        const rh = item.h * sh
        if (item.kind === 'orb') {
          const target = item.r > 0 ? item.r * 2 : Math.min(rw, rh)
          const d = Math.max(10, Math.min(target, Math.max(rw, rh), Math.max(10, sw - 8), Math.max(10, sh - 8)))
          return [Math.max(bx, bx + item.a * sw + rw - d), by + item.b * sh + (rh - d) * 0.5, d, d]
        }
        if (item.kind === 'ghost') {
          const d = Math.max(8, Math.min(rw, rh))
          return [bx + item.a * sw + (rw - d) * 0.5, by + item.b * sh + (rh - d) * 0.5, d, d]
        }
        const ph = item.kind === 'bar' ? Math.min(14, Math.max(7, rh)) : rh
        return [bx + item.a * sw, by + item.b * sh, rw, ph]
      }
    }
  }

  const pointOnRoundedRect = (
    x: number,
    y: number,
    rw: number,
    rh: number,
    r: number,
    dist: number,
  ): [number, number] => {
    const cr = Math.min(r, rw * 0.5, rh * 0.5)
    const topW = Math.max(0, rw - 2 * cr)
    const sideH = Math.max(0, rh - 2 * cr)
    const arc = 0.5 * Math.PI * cr
    const total = 2 * topW + 2 * sideH + 4 * arc
    if (total <= 0) return [x, y]

    let s = ((dist % total) + total) % total
    if (s < topW) return [x + cr + s, y]
    s -= topW
    if (s < arc) {
      const a = -Math.PI * 0.5 + (s / arc) * (Math.PI * 0.5)
      return [x + rw - cr + Math.cos(a) * cr, y + cr + Math.sin(a) * cr]
    }
    s -= arc
    if (s < sideH) return [x + rw, y + cr + s]
    s -= sideH
    if (s < arc) {
      const a = (s / arc) * (Math.PI * 0.5)
      return [x + rw - cr + Math.cos(a) * cr, y + rh - cr + Math.sin(a) * cr]
    }
    s -= arc
    if (s < topW) return [x + rw - cr - s, y + rh]
    s -= topW
    if (s < arc) {
      const a = Math.PI * 0.5 + (s / arc) * (Math.PI * 0.5)
      return [x + cr + Math.cos(a) * cr, y + rh - cr + Math.sin(a) * cr]
    }
    s -= arc
    if (s < sideH) return [x, y + rh - cr - s]
    s -= sideH
    const a = Math.PI + (s / Math.max(arc, 0.0001)) * (Math.PI * 0.5)
    return [x + cr + Math.cos(a) * cr, y + cr + Math.sin(a) * cr]
  }

  const layout = () => {
    dpr = window.devicePixelRatio || 1
    w = Math.max(1, innerWidth)
    h = Math.max(1, innerHeight)
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
  }

  const start = performance.now()
  let exitAt: number | null = null
  let done = false

  const regionDissolve = (elapsedExit: number, delayMs: number, durationMs: number): number => {
    if (elapsedExit <= delayMs) return 1
    return 1 - easeOutCubic((elapsedExit - delayMs) / durationMs)
  }

  const render = (t: number) => {
    const exiting = exitAt !== null
    const elapsedExit = exiting ? Math.max(0, t - exitAt!) : 0
    const leave = exiting ? clamp(elapsedExit / exitMs) : 0
    const beamFade = 1 - easeOutCubic(leave)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    if (beamFade <= 0.002) return

    const colors = dark ? darkColors : lightColors
    const headerH = 40
    const leftW = onboardingMode ? 0 : (leftPref && w >= 648 ? 248 : 0)
    const rightW = onboardingMode ? 0 : (rightPref && w >= (leftW > 0 ? 896 : 648) ? 248 : 0)
    const cardW = onboardingMode
      ? Math.min(896, Math.max(300, w - 64))
      : Math.max(200, w - leftW - rightW - 16)
    const cardH = onboardingMode
      ? Math.min(548, Math.max(320, h - headerH - 48))
      : Math.max(120, h - headerH - 16)
    const cardX = onboardingMode ? Math.round((w - cardW) * 0.5) : leftW + 8
    const cardY = onboardingMode ? headerH + Math.round(Math.max(16, (h - headerH - cardH) * 0.5)) : headerH + 8
    const cardR = onboardingMode ? 16 : 11.2
    const cardPath = roundRect(cardX, cardY, cardW, cardH, cardR)

    const primaryRgb = colors.primaryRgb

    // 1. Static window & center-card frame (only while underlying real DOM is hidden).
    // Once exit starts, `[data-app-surface]` and `[data-content-surface]` are live at 100% opacity
    // directly underneath at the exact same coordinates, so dropping the canvas fill avoids doubling.
    if (!exiting) {
      if (!glass) {
        ctx.fillStyle = colors.background
        ctx.fillRect(0, 0, w, h)

        ctx.save()
        ctx.shadowColor = dark ? 'rgba(0, 0, 0, 0.24)' : 'rgba(0, 0, 0, 0.08)'
        ctx.shadowBlur = 10
        ctx.shadowOffsetY = 2
        ctx.fillStyle = colors.card
        ctx.fill(cardPath)
        ctx.restore()
      } else {
        ctx.save()
        if (dark) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.018)'
          ctx.fill(cardPath)
          const sheen = ctx.createLinearGradient(0, cardY, 0, cardY + cardH * 0.45)
          sheen.addColorStop(0, 'rgba(255, 255, 255, 0.045)')
          sheen.addColorStop(0.32, 'rgba(255, 255, 255, 0.012)')
          sheen.addColorStop(1, 'rgba(255, 255, 255, 0)')
          ctx.fillStyle = sheen
          ctx.fill(cardPath)
          ctx.strokeStyle = 'rgba(236, 236, 236, 0.08)'
          ctx.lineWidth = 1
          ctx.stroke(cardPath)
        } else {
          ctx.fillStyle = 'rgba(248, 248, 248, 0.50)'
          ctx.fill(cardPath)
          ctx.strokeStyle = 'rgba(41, 41, 41, 0.14)'
          ctx.lineWidth = 1
          ctx.stroke(cardPath)
        }
        ctx.restore()
      }
    }

    // Soft ambient emerald breath
    const breath = reduced ? 0.5 : 0.5 + 0.5 * Math.sin((t / 2600) * Math.PI * 2)
    ctx.save()
    ctx.globalAlpha = beamFade
    const aura = ctx.createRadialGradient(cardX + cardW * 0.26, cardY + cardH * 0.20, 0, cardX + cardW * 0.38, cardY + cardH * 0.42, Math.max(w, h) * 0.65)
    aura.addColorStop(0, `rgba(${primaryRgb}, ${(dark ? 0.038 + breath * 0.015 : 0.022 + breath * 0.010).toFixed(3)})`)
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)')
    ctx.fillStyle = aura
    ctx.fillRect(0, 0, w, h)
    ctx.restore()

    // 2. Render blueprint items grouped by region (`0` header, `1` left, `2` center, `3` right)
    const regionBoxes: Array<[number, number, number, number]> = [
      [0, 0, w, headerH],
      [0, headerH, leftW, Math.max(0, h - headerH)],
      [cardX, cardY, cardW, cardH],
      [w - rightW, headerH, rightW, Math.max(0, h - headerH)]
    ]
    const regionDelays = [0, 80, 160, 240]

    for (let reg = 0; reg < 4; reg++) {
      const [bx, by, bw, bh] = regionBoxes[reg]
      if (bw <= 0 || bh <= 0) continue
      const regAlpha = exiting ? regionDissolve(elapsedExit, regionDelays[reg], 240) : 1
      if (regAlpha <= 0.004) continue

      ctx.save()
      ctx.globalAlpha = regAlpha
      if (reg === 2) ctx.clip(cardPath)
      else ctx.clip(roundRect(bx, by, bw, bh, 0))

      let idx = 0
      const tcScale = computeRegionTcScale(reg, bw)
      for (const item of items) {
        if (item.region !== reg) continue
        const [ix, iy, iw, ih] = projectItem(item, bx, by, bw, bh, tcScale)
        if (iw < 3 || ih < 3) continue
        const wave = reduced ? 0.9 : 0.78 + 0.22 * (0.5 + 0.5 * Math.sin((t / 1900) * Math.PI * 2 - idx * 0.28))
        idx++
        const p = roundRect(ix, iy, iw, ih, item.r)

        switch (item.kind) {
          case 'capsule': {
            ctx.fillStyle = dark
              ? `rgba(255, 255, 255, ${(0.028 * wave).toFixed(4)})`
              : `rgba(41, 43, 48, ${(0.035 * wave).toFixed(4)})`
            ctx.fill(p)
            ctx.strokeStyle = dark ? 'rgba(255, 255, 255, 0.075)' : 'rgba(41, 43, 48, 0.085)'
            ctx.lineWidth = 1
            ctx.stroke(p)
            break
          }
          case 'pill': {
            ctx.fillStyle = dark ? 'rgba(255, 255, 255, 0.072)' : 'rgba(255, 255, 255, 0.72)'
            ctx.fill(p)
            ctx.strokeStyle = dark ? 'rgba(255, 255, 255, 0.13)' : 'rgba(41, 43, 48, 0.08)'
            ctx.lineWidth = 1
            ctx.stroke(p)
            break
          }
          case 'bar': {
            const a = (dark ? 0.056 : 0.068) * wave
            ctx.fillStyle = dark ? `rgba(236, 238, 242, ${a.toFixed(4)})` : `rgba(41, 43, 48, ${a.toFixed(4)})`
            ctx.fill(p)
            break
          }
          case 'ghost': {
            const a = (dark ? 0.068 : 0.078) * wave
            ctx.fillStyle = dark ? `rgba(236, 238, 242, ${a.toFixed(4)})` : `rgba(41, 43, 48, ${a.toFixed(4)})`
            ctx.fill(p)
            break
          }
          case 'orb': {
            const cx = ix + iw * 0.5
            const cy = iy + ih * 0.5
            const rad = Math.min(iw, ih) * 0.5
            if (reg === 0) {
              const glow = ctx.createRadialGradient(cx, cy, 1, cx, cy, rad * 1.55)
              glow.addColorStop(0, `rgba(${primaryRgb}, ${dark ? '0.45' : '0.32'})`)
              glow.addColorStop(1, `rgba(${primaryRgb}, 0)`)
              ctx.fillStyle = glow
              ctx.beginPath()
              ctx.arc(cx, cy, rad * 1.55, 0, Math.PI * 2)
              ctx.fill()
            }
            ctx.fillStyle = `rgba(${primaryRgb}, ${(reg === 0 ? (dark ? 0.72 : 0.62) : (dark ? 0.30 : 0.24)) * wave})`
            ctx.fill(p)
            break
          }
        }
      }
      ctx.restore()
    }

    // 3. Continuous Jade Border-Beam gliding around the Center Card perimeter
    ctx.save()
    ctx.globalAlpha = beamFade
    const crClamped = Math.min(cardR, cardW * 0.5, cardH * 0.5)
    const perimeter = 2 * Math.max(0, cardW - 2 * crClamped) + 2 * Math.max(0, cardH - 2 * crClamped) + 2 * Math.PI * crClamped
    const beamLen = Math.min(320, perimeter * 0.19)
    const lapMs = 3400
    const headDist = reduced
      ? cardW * 0.62
      : cardW * 0.30 + (t / lapMs) * perimeter + easeOutCubic(leave) * 180
    const tailDist = headDist - beamLen

    const [tx, ty] = pointOnRoundedRect(cardX, cardY, cardW, cardH, cardR, tailDist)
    const [hx, hy] = pointOnRoundedRect(cardX, cardY, cardW, cardH, cardR, headDist)
    const safeHx = Math.abs(hx - tx) + Math.abs(hy - ty) < 1 ? hx + 1 : hx
    const beamGrad = ctx.createLinearGradient(tx, ty, safeHx, hy)
    const haloGrad = ctx.createLinearGradient(tx, ty, safeHx, hy)

    if (dark) {
      beamGrad.addColorStop(0, `rgba(${primaryRgb}, 0)`)
      beamGrad.addColorStop(0.55, `rgba(${primaryRgb}, 0.52)`)
      beamGrad.addColorStop(0.88, 'rgba(232, 248, 228, 0.94)')
      beamGrad.addColorStop(1, 'rgba(232, 248, 228, 0)')

      haloGrad.addColorStop(0, `rgba(${primaryRgb}, 0)`)
      haloGrad.addColorStop(0.72, `rgba(${primaryRgb}, 0.15)`)
      haloGrad.addColorStop(0.90, 'rgba(186, 238, 200, 0.26)')
      haloGrad.addColorStop(1, 'rgba(186, 238, 200, 0)')
    } else {
      beamGrad.addColorStop(0, `rgba(${primaryRgb}, 0)`)
      beamGrad.addColorStop(0.55, `rgba(${primaryRgb}, 0.45)`)
      beamGrad.addColorStop(0.88, `rgba(${primaryRgb}, 0.88)`)
      beamGrad.addColorStop(1, `rgba(${primaryRgb}, 0)`)

      haloGrad.addColorStop(0, `rgba(${primaryRgb}, 0)`)
      haloGrad.addColorStop(0.75, `rgba(${primaryRgb}, 0.11)`)
      haloGrad.addColorStop(0.92, `rgba(${primaryRgb}, 0.20)`)
      haloGrad.addColorStop(1, `rgba(${primaryRgb}, 0)`)
    }

    ctx.lineCap = 'round'
    ctx.setLineDash([beamLen, perimeter * 2])
    const wrappedTail = ((tailDist % perimeter) + perimeter) % perimeter
    const offsets = wrappedTail + beamLen > perimeter
      ? [-wrappedTail, perimeter - wrappedTail]
      : [-wrappedTail]

    for (const offset of offsets) {
      ctx.lineDashOffset = offset
      ctx.strokeStyle = haloGrad
      ctx.lineWidth = 5
      ctx.stroke(cardPath)

      ctx.strokeStyle = beamGrad
      ctx.lineWidth = 1.5
      ctx.stroke(cardPath)
    }
    ctx.restore()
  }

  const frame = () => {
    if (done) return
    const t = performance.now() - start
    if (exitAt !== null && t - exitAt >= exitMs) {
      done = true
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      canvas.style.opacity = '0'
      return
    }
    render(t)
    requestAnimationFrame(frame)
  }

  reducedQuery.addEventListener('change', (e) => { reduced = e.matches })
  darkQuery.addEventListener('change', (e) => { dark = e.matches })
  const win = window as unknown as {
    __pigStartupExit: () => void
    __pigStartupSurface: (style: string) => void
  }
  win.__pigStartupExit = () => {
    if (exitAt === null) exitAt = performance.now() - start
  }
  win.__pigStartupSurface = (style: string) => {
    glass = style === 'glass'
    if (!onboardingMode && !hasPersistedItems) items = makeFallbackItems(glass)
  }
  addEventListener('resize', layout)
  layout()
  frame()
}
