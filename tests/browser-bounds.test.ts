/** Isolated Happy DOM + real React hook; native IPC and the paint clock are the only stand-ins. */
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import type { BrowserBounds, BrowserFrame } from '../src/shared/browser'
import { runSelf } from './helpers/subprocess.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

async function fixture(scenario: string) {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  let nextFrame = 0
  const frames = new Map<number, FrameRequestCallback>()
  const request = (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame }
  const cancel = (id: number) => { frames.delete(id) }
  for (const target of [globalThis, window]) {
    Object.defineProperty(target, 'requestAnimationFrame', { configurable: true, value: request })
    Object.defineProperty(target, 'cancelAnimationFrame', { configurable: true, value: cancel })
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class {
    observe() {} unobserve() {} disconnect() {}
  } })

  const image: BrowserFrame = { page: 'data:image/jpeg;base64,YWJj', devtools: 'data:image/jpeg;base64,ZGV2dG9vbHM=' }
  const calls: (BrowserBounds | null)[] = []
  const freezes: { frame: BrowserFrame | null; signal: AbortSignal }[] = []
  const errors: unknown[] = []
  let viewportWidth = 400
  let viewportX = 100
  let viewportY = 100
  let native: BrowserBounds | null = null
  let still: BrowserFrame | null = null
  let snapshots = 0
  let snapshot: () => Promise<BrowserFrame> = async () => image
  let write: (bounds: BrowserBounds | null) => Promise<void> = async () => {}
  let freeze: (frame: BrowserFrame | null, signal: AbortSignal) => Promise<void> = async () => {}
  Object.defineProperty(window, 'api', { configurable: true, value: { browser: {
    snapshot: async () => { snapshots++; return snapshot() },
    setBounds: async (_id: string, bounds: BrowserBounds | null) => {
      calls.push(bounds)
      await write(bounds?.occluded ? null : bounds)
      native = bounds?.occluded ? null : bounds
    }
  } } })
  const { act, createElement, useRef } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useBrowserBounds } = await import('../src/renderer/src/components/browser/useBrowserBounds')
  const report = (error: unknown) => { errors.push(error) }
  const onFreeze = async (frame: BrowserFrame | null, signal: AbortSignal) => {
    freezes.push({ frame, signal })
    await freeze(frame, signal)
    if (!signal.aborted) still = frame
  }
  function Probe() {
    const viewport = useRef<HTMLDivElement>(null)
    useBrowserBounds('bounds-probe', true, viewport, report, onFreeze)
    const content = createElement('div', { ref: (node: HTMLDivElement | null) => {
      viewport.current = node
      if (node) node.getBoundingClientRect = () => new DOMRect(viewportX, viewportY, viewportWidth, 300)
    } })
    return scenario === 'split-corners' ? createElement('div', {
      'data-split-pane': 'true',
      style: { border: '1px solid', borderRadius: '8px' },
      ref: (node: HTMLDivElement | null) => {
        if (node) node.getBoundingClientRect = () => new DOMRect(99, 70, 402, 331)
      }
    }, content) : scenario === 'equal-size-swap'
      ? createElement('div', { 'data-pane-frame': '', 'data-probe-pane': '' }, content) : content
  }
  const container = document.createElement('div')
  let surfaceLeft = 100
  if (scenario === 'corners' || scenario === 'split-corners') {
    container.setAttribute('data-content-surface', '')
    container.style.borderRadius = '12px'
    container.getBoundingClientRect = () => new DOMRect(surfaceLeft, 50, 500 - surfaceLeft, 350)
  }
  document.body.append(container)
  const root = createRoot(container)
  const drain = async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
  const paint = async () => {
    await drain()
    const pending = [...frames.values()]
    frames.clear()
    await act(async () => { for (const callback of pending) callback(performance.now()) })
    await drain()
  }
  const settle = async () => { for (let i = 0; i < 6; i++) await paint() }
  const hideCount = () => calls.filter(bounds => bounds === null || bounds.occluded).length
  const clearCount = () => freezes.filter(entry => entry.frame === null).length
  const overlay = () => {
    const element = document.createElement('div')
    element.setAttribute('data-slot', 'popover-content')
    element.setAttribute('data-state', 'open')
    element.getBoundingClientRect = () => new DOMRect(150, 150, 100, 80)
    document.body.append(element)
    return element
  }

  try {
    await act(async () => { root.render(createElement(Probe)) })
    await settle()
    assert.equal(calls.at(-1)?.width, 400, 'the real hook initially shows the native viewport')
    calls.length = 0
    freezes.length = 0

    if (scenario === 'equal-size-swap') {
      const pane = container.querySelector<HTMLElement>('[data-probe-pane]')!
      const assertPosition = (x: number, y: number) => {
        assert.equal(native?.x, x)
        assert.equal(native?.y, y)
        assert.equal(native?.width, 400, 'only position changes, without a ResizeObserver notification')
        assert.equal(native?.height, 300)
      }
      viewportX = 300
      pane.style.left = '200px'
      await settle()
      assertPosition(300, 100)
      viewportX = 600
      pane.style.left = '500px'
      await settle()
      assertPosition(600, 100)

      // The opposite pane moves too, but must not wake this browser's synchronization.
      const other = document.createElement('div')
      other.setAttribute('data-pane-frame', '')
      document.body.append(other)
      await settle()
      const before = calls.length
      viewportX = 650
      other.style.left = '1px'
      await settle()
      assert.equal(calls.length, before, 'unrelated pane movement does not measure this viewport')
      other.remove()

      // CSS/WAAPI motion may move without inline style writes between frames.
      let running = true
      pane.getAnimations = () => running ? [{ playState: 'running' } as Animation] : []
      pane.dispatchEvent(new Event('transitionrun', { bubbles: true }))
      await paint()
      assertPosition(650, 100)
      viewportY = 180
      await paint()
      assertPosition(650, 180)
      running = false
      viewportX = 700
      viewportY = 200
      pane.dispatchEvent(new Event('transitionend', { bubbles: true }))
      await settle()
      assertPosition(700, 200)
      assert.equal(frames.size, 0, 'bounds tracking stops after the final position and paint handoff')
      assert.equal(snapshots, 0, 'pane movement is not an occluding overlay')
    } else if (scenario === 'split-corners') {
      assert.equal((native as BrowserBounds | null)?.bottomLeftRadius, 7, 'the pane border reduces the inner corner radius')
      assert.equal((native as BrowserBounds | null)?.bottomRightRadius, 7)
      const viewport = container.querySelector('[data-split-pane]')!.firstElementChild as HTMLElement
      assert.equal(viewport.style.borderBottomLeftRadius, '7px', 'the frozen frame uses the same pane corners')
      assert.equal(viewport.style.borderBottomRightRadius, '7px')
    } else if (scenario === 'corners') {
      assert.equal((native as BrowserBounds | null)?.bottomLeftRadius, 12)
      assert.equal((native as BrowserBounds | null)?.bottomRightRadius, 12)
      assert.equal(container.firstElementChild?.getAttribute('style')?.includes('12px'), true)
      surfaceLeft = 50
      window.dispatchEvent(new Event('resize'))
      await settle()
      assert.equal((native as BrowserBounds | null)?.bottomLeftRadius, 0, 'an internal split edge stays square')
      assert.equal((native as BrowserBounds | null)?.bottomRightRadius, 12)
      assert.equal((container.firstElementChild as HTMLElement).style.borderBottomLeftRadius, '0px')
      assert.equal((container.firstElementChild as HTMLElement).style.borderBottomRightRadius, '12px')
    } else if (scenario === 'wrapper') {
      const wrapper = document.createElement('div')
      wrapper.setAttribute('data-radix-popper-content-wrapper', '')
      wrapper.getBoundingClientRect = () => new DOMRect(100, 100, 400, 300)
      document.body.append(wrapper)
      await settle()
      assert.equal(hideCount(), 0, 'a positioning wrapper is not itself an occluder')
      assert.equal(snapshots, 0)
      const content = overlay()
      wrapper.append(content)
      let overlaps = false
      content.getBoundingClientRect = () => new DOMRect(overlaps ? 150 : 700, 150, 100, 80)
      await settle()
      assert.equal(hideCount(), 0, 'actual content outside the viewport does not hide it')
      overlaps = true
      wrapper.style.transform = 'translate(10px, 0)'
      await settle()
      assert.equal(hideCount(), 1, 'wrapper style mutations must remeasure actual content')
      assert.equal(still, image)
      assert.equal(native, null)
      wrapper.remove()
    } else if (scenario === 'animated-menu') {
      const content = overlay()
      content.setAttribute('role', 'menu')
      let overlaps = false
      let running = true
      content.getBoundingClientRect = () => new DOMRect(150, overlaps ? 30 : 15, 100, 80)
      content.getAnimations = () => running ? [{ playState: 'running' } as Animation] : []
      await settle()
      assert.equal(hideCount(), 0, 'the entering menu initially ends above the split page')
      overlaps = true
      await settle()
      assert.equal(hideCount(), 1, 'animation movement alone must trigger a fresh intersection check')
      assert.equal(still, image)
      assert.equal(native, null)
      running = false
      await settle()
      assert.equal(frames.size, 0, 'no polling remains once the overlay animation stops')
      content.remove()
      await settle()
      assert.ok(native)
    } else if (scenario === 'animated-sidebar') {
      const content = document.createElement('div')
      content.setAttribute('data-sidebar-overlay', '')
      const rail = document.createElement('aside')
      content.append(rail)
      let width = 0
      let running = false
      content.getBoundingClientRect = () => new DOMRect(8, 8, width, 500)
      content.getAnimations = (options) => options?.subtree && running
        ? [{ playState: 'running' } as Animation] : []
      document.body.append(content)
      await settle()
      assert.ok(native)
      assert.equal(frames.size, 0)
      running = true
      rail.dispatchEvent(new Event('transitionrun', { bubbles: true }))
      await paint()
      assert.ok(frames.size > 0, 'a descendant transition starts subtree animation polling')
      width = 248
      await settle()
      assert.equal(native, null, 'the expanding sidebar hides the native page once they overlap')
      assert.equal(still, image)
      running = false
      rail.dispatchEvent(new Event('transitionend', { bubbles: true }))
      await settle()
      assert.equal(frames.size, 0)
      content.remove()
      await settle()
      assert.ok(native)
    } else if (scenario === 'infinite-overlay-animation') {
      const botOverlay = document.createElement('div')
      botOverlay.setAttribute('data-bot-overlay', '')
      botOverlay.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 800)
      botOverlay.getAnimations = (options) => options?.subtree
        ? [{
            playState: 'running',
            effect: { getComputedTiming: () => ({ iterations: Infinity }) }
          } as unknown as Animation]
        : []
      document.body.append(botOverlay)
      botOverlay.dispatchEvent(new Event('animationstart', { bubbles: true }))
      await settle()
      assert.equal(native, null, 'an overlapping overlay still hides the native page')
      assert.equal(frames.size, 0, 'infinite decorative animations inside an overlay must not lock rAF polling')
      botOverlay.remove()
      await settle()
      assert.ok(native)
    } else if (scenario === 'split-preview') {
      // The pane drop preview is DOM; a native page above it would hide where the tab lands.
      const preview = document.createElement('div')
      preview.setAttribute('data-split-drop-preview', '')
      preview.getBoundingClientRect = () => new DOMRect(300, 100, 200, 300)
      document.body.append(preview)
      await settle()
      assert.equal(hideCount(), 1)
      assert.equal(still, image)
      preview.remove()
      await settle()
      assert.equal((native as BrowserBounds | null)?.width, 400)
    } else if (scenario === 'devtools') {
      // A zero-height marker inside the viewport: the native DevTools take what lies below it.
      const viewport = container.firstElementChild as HTMLElement
      const divider = document.createElement('div')
      divider.setAttribute('data-devtools-divider', '')
      let top = 250
      divider.getBoundingClientRect = () => new DOMRect(100, top, 400, 0)
      viewport.append(divider)
      await settle()
      assert.deepEqual((native as BrowserBounds | null)?.devtools, { height: 150 })
      top = 200
      divider.style.setProperty('--devtools-ratio', '0.66')
      await settle()
      assert.deepEqual((native as BrowserBounds | null)?.devtools, { height: 200 }, 'a new ratio on the marker remeasures')
      divider.remove()
      await settle()
      assert.equal((native as BrowserBounds | null)?.devtools, undefined)
    } else if (scenario === 'invisible') {
      const content = overlay()
      content.style.opacity = '0'
      await settle()
      assert.equal(hideCount(), 0, 'opacity-zero content must not hide the native view')
      content.hidden = true
      content.style.opacity = '1'
      await settle()
      assert.equal(hideCount(), 0, 'hidden content is not an occluder')
      content.hidden = false
      content.setAttribute('data-state', 'closed')
      await settle()
      assert.equal(hideCount(), 0, 'closed content is not an occluder')
      content.setAttribute('data-state', 'open')
      content.style.visibility = 'hidden'
      await settle()
      assert.equal(hideCount(), 0, 'visibility-hidden content is not an occluder')
      content.style.visibility = 'visible'
      await settle()
      assert.equal(hideCount(), 1, 'visible overlapping content does hide the native view')
    } else if (scenario === 'occluded-resize') {
      const content = overlay()
      await settle()
      assert.equal(native, null)
      const captures = snapshots
      viewportWidth = 650
      const resized: BrowserFrame = { page: 'data:image/png;base64,bmV3', devtools: null }
      snapshot = async () => {
        assert.equal(calls.at(-1)?.width, 650, 'hidden layout is resized before recapture')
        assert.equal(calls.at(-1)?.occluded, true)
        assert.equal(native, null, 'recapture must never reveal the native page')
        return resized
      }
      window.dispatchEvent(new Event('resize'))
      await settle()
      assert.equal(snapshots, captures + 1)
      assert.equal(still, resized, 'a sidebar resize replaces the old still with the new responsive layout')
      content.remove()
      await settle()
      assert.equal((native as BrowserBounds | null)?.width, 650)
      assert.equal(still, null)
    } else if (scenario === 'occluded-resize-roundtrip' || scenario === 'occluded-resize-roundtrip-freeze') {
      const content = overlay()
      await settle()
      assert.equal(still, image)
      const resized: BrowserFrame = { page: 'data:image/png;base64,bmV3', devtools: null }
      const ready = deferred<void>()
      const captures = snapshots
      let first = true
      snapshot = async () => {
        if (first && scenario === 'occluded-resize-roundtrip') await ready.promise
        first = false
        return resized
      }
      let firstFreeze = true
      freeze = async frame => {
        if (frame !== null && firstFreeze && scenario === 'occluded-resize-roundtrip-freeze') {
          firstFreeze = false
          await ready.promise
        }
      }
      viewportWidth = 650
      window.dispatchEvent(new Event('resize'))
      await paint()
      assert.equal(calls.at(-1)?.width, 650, 'native layout is applied before the pending capture commits')
      assert.equal(snapshots, captures + 1)
      for (const width of [700, 650]) {
        viewportWidth = width
        window.dispatchEvent(new Event('resize'))
        await paint()
      }
      ready.resolve()
      await settle()
      assert.equal(snapshots, captures + 2, 'returning to applied native bounds still recaptures a discarded frame')
      assert.equal(still, resized, 'the final 650 layout replaces the original 400 placeholder')
      assert.equal(calls.at(-1)?.width, 650)
      assert.equal(native, null, 'the page remains hidden throughout the resize sequence')
      assert.equal(errors.length, 0)
      content.remove()
    } else if (scenario === 'occluded-resize-stale') {
      const content = overlay()
      await settle()
      const capture = deferred<BrowserFrame>()
      snapshot = () => capture.promise
      viewportWidth = 650
      window.dispatchEvent(new Event('resize'))
      await settle()
      assert.equal(native, null)
      const commits = freezes.length
      content.remove()
      await paint()
      capture.resolve({ page: 'data:image/png;base64,b2Jzb2xldGU=', devtools: null })
      await settle()
      assert.equal(freezes.slice(commits).filter(entry => entry.frame !== null).length, 0,
        'a hidden recapture that finishes after the menu closes must not replace the placeholder')
      assert.equal((native as BrowserBounds | null)?.width, 650)
      assert.equal(still, null)
    } else if (scenario === 'freeze-barrier') {
      const ready = deferred<void>()
      freeze = async frame => { if (frame !== null) await ready.promise }
      overlay()
      await settle()
      assert.equal(snapshots, 1)
      assert.equal(freezes.length, 1)
      assert.equal(freezes[0]!.frame, image)
      assert.ok(freezes[0]!.signal instanceof AbortSignal)
      assert.equal(hideCount(), 0, 'native view stays visible while decoding/mounting/painting the still')
      assert.ok(native)
      ready.resolve()
      await settle()
      assert.equal(still, image)
      assert.equal(hideCount(), 1, 'hide follows the fulfilled onFreeze paint barrier')
      assert.equal(native, null)
    } else if (scenario === 'stale-snapshot') {
      const capture = deferred<BrowserFrame>()
      snapshot = () => capture.promise
      const content = overlay()
      await settle()
      assert.equal(snapshots, 1)
      assert.equal(hideCount(), 0)
      content.remove()
      await paint()
      capture.resolve(image)
      await settle()
      assert.equal(hideCount(), 0, 'a completed obsolete snapshot must never hide the restored viewport')
      assert.equal(freezes.filter(entry => entry.frame !== null).length, 0, 'obsolete captures must not mount a still')
      assert.ok(native)
      assert.equal(still, null)
    } else if (scenario === 'restore-paint') {
      const content = overlay()
      await settle()
      assert.equal(still, image)
      assert.equal(native, null)
      const clears = clearCount()
      content.remove()
      await paint() // Layout update + successful native restore, but no subsequent paint yet.
      assert.ok(native, 'native bounds are restored before clearing the placeholder')
      assert.equal(still, image)
      assert.equal(clearCount(), clears, 'setBounds success alone must not clear the still')
      const again = overlay()
      await paint()
      await settle()
      assert.equal(clearCount(), clears, 'a reblocked obsolete restore must not clear the still')
      assert.equal(native, null)
      assert.equal(still, image)
      again.remove()
      await paint()
      assert.equal(still, image)
      await paint()
      assert.equal(still, image, 'one RAF is not the two-frame paint barrier')
      await paint()
      await settle()
      assert.ok(native)
      assert.equal(still, null, 'a current restore clears the still after painting')
      assert.equal(clearCount(), clears + 1)
    } else if (scenario === 'frame-readiness') {
      const { decodeBrowserFrame, waitForBrowserPaint } = await import('../src/renderer/src/components/browser/browser-frame')
      const originalImage = globalThis.Image
      let decoded = deferred<void>()
      Object.defineProperty(globalThis, 'Image', { configurable: true, value: class {
        src = ''
        decode() { return decoded.promise }
      } })
      try {
        let ready = false
        const decoding = decodeBrowserFrame(image.page, new AbortController().signal).then(() => { ready = true })
        await drain()
        assert.equal(ready, false, 'a frame cannot be committed before image decoding finishes')
        decoded.resolve()
        await decoding
        assert.equal(ready, true)
        decoded = deferred<void>()
        const cancelled = new AbortController()
        const pending = decodeBrowserFrame(image.page, cancelled.signal)
        cancelled.abort()
        await pending
        decoded.reject(new Error('late discarded decode failure'))
        await drain()
        decoded = deferred<void>()
        const decodeError = new Error('invalid snapshot image')
        const invalid = decodeBrowserFrame(image.page, new AbortController().signal)
        const rejection = assert.rejects(invalid, error => error === decodeError)
        decoded.reject(decodeError)
        await rejection
      } finally {
        Object.defineProperty(globalThis, 'Image', { configurable: true, value: originalImage })
      }
      const controller = new AbortController()
      let painted = false
      const pendingPaint = waitForBrowserPaint(controller.signal).then(() => { painted = true })
      await paint()
      assert.equal(painted, false)
      controller.abort()
      await pendingPaint
      assert.equal(frames.size, 0, 'cancellation releases suspended RAF callbacks')
      let hidden = false
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
      painted = false
      const backgroundPaint = waitForBrowserPaint(new AbortController().signal).then(() => { painted = true })
      hidden = true
      document.dispatchEvent(new Event('visibilitychange'))
      await backgroundPaint
      assert.equal(painted, true, 'a hidden window cannot strand the native bounds queue')
      assert.equal(frames.size, 0)
      await waitForBrowserPaint(new AbortController().signal)
      assert.equal(frames.size, 0, 'an already-hidden window does not schedule RAF')
    } else if (scenario === 'failures-retry') {
      const captureError = new Error('snapshot unavailable')
      const boundsError = new Error('native bounds rejected')
      snapshot = async () => { throw captureError }
      let rejectHide = true
      write = async bounds => {
        if (bounds === null && rejectHide) { rejectHide = false; throw boundsError }
      }
      const content = overlay()
      await settle()
      assert.equal(hideCount(), 1, 'snapshot failure must still attempt mandatory hiding')
      assert.ok(native, 'a rejected bounds write did not hide the native view')
      assert.ok(errors.includes(captureError), 'snapshot failure is reported even if hiding also fails')
      assert.ok(errors.includes(boundsError), 'bounds failure is reported')
      window.dispatchEvent(new Event('resize'))
      await settle()
      assert.equal(hideCount(), 2, 'failed native bounds must not cache the target as applied')
      assert.equal(native, null, 'same-layout resize retries and successfully hides despite snapshot failure')
      snapshot = async () => image
      let rejectShow = true
      write = async bounds => {
        if (bounds && rejectShow) { rejectShow = false; throw boundsError }
      }
      content.remove()
      await settle()
      assert.equal(native, null)
      const shows = calls.filter(bounds => bounds && !bounds.occluded).length
      window.dispatchEvent(new Event('resize'))
      await settle()
      assert.equal(calls.filter(bounds => bounds && !bounds.occluded).length, shows + 1, 'failed restores also permit same-layout retries')
      assert.ok(native)
    } else {
      throw new Error(`Unknown scenario: ${scenario}`)
    }
  } finally {
    await act(async () => { root.unmount() })
    await drain()
    container.remove()
    await GlobalRegistrator.unregister()
  }
}

const scenarios = {
  'equal-size-swap': 'equal-size pane movement tracks intermediate/final positions without resize or unrelated-pane work',
  corners: 'native bounds and frozen frame inherit only the outer panel bottom corners',
  'split-corners': 'native bounds and frozen frame use the split pane inner bottom corners',
  wrapper: 'positioning wrapper is ignored but its style remeasures real overlapping content',
  'animated-menu': 'an entering menu crossing into a split page is remeasured without DOM mutations',
  'animated-sidebar': 'sidebar child width transitions remeasure native page occlusion',
  'infinite-overlay-animation': 'infinite decorative animations inside overlays do not keep polling rAF',
  'split-preview': 'the split drop preview over a page swaps it for its still until the drag leaves',
  devtools: 'docked DevTools take the viewport below their marker and follow it when it moves',
  invisible: 'transparent, hidden and closed overlays do not occlude the viewport',
  'occluded-resize': 'sidebar resize under an open menu relayouts hidden views and replaces the still',
  'occluded-resize-stale': 'closing the menu discards an in-flight hidden resize capture',
  'occluded-resize-roundtrip': 'returning to applied bounds recaptures a cancelled screenshot',
  'occluded-resize-roundtrip-freeze': 'returning to applied bounds recaptures a cancelled frame handoff',
  'freeze-barrier': 'hide awaits the asynchronous still-frame paint barrier',
  'stale-snapshot': 'an obsolete snapshot cannot hide the viewport',
  'restore-paint': 'restore retains the still until two paints and never clears it after reblocking',
  'failures-retry': 'snapshot failure still hides/reports and rejected bounds can retry unchanged layout',
  'frame-readiness': 'frame decoding, cancellation and hidden windows release paint barriers without swallowing failures'
}

if (process.argv[2] === '--browser-bounds-fixture') {
  await fixture(process.argv[3]!)
} else {
  for (const [scenario, description] of Object.entries(scenarios)) {
    test(`browser bounds: ${description}`, async () => {
      const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--browser-bounds-fixture', scenario], { timeoutMs: 8_000 })
      assert.equal(code, 0, stderr || stdout)
    }, 10_000)
  }
}
