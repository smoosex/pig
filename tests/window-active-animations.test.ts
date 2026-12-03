/**
 * Verifies Batch 1 animation gating:
 * - `useWindowActive` pauses on `window.blur` and `document.hidden`, resuming on `window.focus`
 * - `BotOrbButton` pauses its 2D canvas at idle rest, animates on hover or active Bot work, and drops hover/settle state when hidden
 * - `SessionRunningOrb` (`ThinkingOrb`) pauses when the window loses focus or hides
 * - `BotAvatar` and `ThinkingOrb` patches honor the latest entry in batched `IntersectionObserver` callbacks
 */
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { runSelf } from './helpers/subprocess.ts'

async function fixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

  const { mock } = await import('bun:test')
  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')

  mock.module('bot-avatars', () => ({
    BotAvatar: ({ paused, pose, state }: { paused?: boolean; pose?: object; state?: string }) =>
      h('canvas', {
        'data-bot-avatar-mock': '',
        'data-paused': String(Boolean(paused)),
        'data-rest-pose': String(Boolean(pose)),
        'data-state': state ?? 'default'
      })
  }))
  mock.module('thinking-orbs', () => ({
    ThinkingOrb: ({ paused, state }: { paused?: boolean; state?: string }) =>
      h('canvas', { 'data-thinking-orb-mock': '', 'data-paused': String(Boolean(paused)), 'data-state': state ?? 'working' })
  }))

  let focused = true
  Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => focused })
  let hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })

  Object.defineProperty(window, 'api', { configurable: true, value: { supportsGlass: true } })
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
  const { BotOrbButton } = await import('../src/renderer/src/components/bot/BotOrbButton')
  const { SessionRunningOrb } = await import('../src/renderer/src/components/RunningSpinners')
  const { useBotStore } = await import('../src/renderer/src/stores/bot')

  useBotStore.setState({ open: false, streaming: false, unreadCount: 0, tasks: [], approvals: [] })

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)

  try {
    await act(async () => {
      root.render(h(TooltipProvider, null,
        h(BotOrbButton, { registerAnchor: true }),
        h(SessionRunningOrb)
      ))
    })

    const avatar = () => host.querySelector<HTMLElement>('[data-bot-avatar-mock]')!
    const orbBtn = () => host.querySelector<HTMLElement>('[data-bot-orb-button]')!
    const runningOrb = () => host.querySelector<HTMLElement>('[data-thinking-orb-mock]')!

    // Idle BotOrbButton stays paused at rest in its neutral pose; SessionRunningOrb animates while window is focused.
    assert.equal(avatar().dataset.paused, 'true', 'idle BotOrbButton pauses its canvas loop at rest')
    assert.equal(avatar().dataset.restPose, 'true', 'paused BotOrbButton pins neutral rest pose instead of freezing mid-frame')
    assert.equal(runningOrb().dataset.paused, 'false', 'SessionRunningOrb animates while window is focused')

    // Popping up a BotPeekBubble message keeps BotOrbButton unpaused without mid-frame freeze until dismissed + settled.
    await act(async () => {
      useBotStore.setState({
        unreadCount: 1,
        peek: {
          message: { id: 'm1', kind: 'message', text: 'Done!', createdAt: 1000 },
          extraCount: 0
        }
      })
    })
    assert.equal(avatar().dataset.paused, 'false', 'message peek popup keeps BotOrbButton animating')
    assert.equal(avatar().dataset.restPose, 'false', 'animating BotOrbButton clears rest pose override')
    await act(async () => {
      useBotStore.setState({ peek: null })
      await new Promise((resolve) => setTimeout(resolve, 400))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1600))
    })
    assert.equal(avatar().dataset.paused, 'true', 'BotOrbButton pauses again after peek closes and landing settles')
    assert.equal(avatar().dataset.restPose, 'true', 're-paused BotOrbButton returns cleanly to rest pose')

    // Hovering BotOrbButton resumes the avatar animation; leaving settles then pauses back to rest pose.
    await act(async () => {
      orbBtn().dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true }))
    })
    assert.equal(avatar().dataset.paused, 'false', 'hovering BotOrbButton unpauses the avatar')
    await act(async () => {
      orbBtn().dispatchEvent(new window.PointerEvent('pointerout', { bubbles: true }))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1600))
    })
    assert.equal(avatar().dataset.paused, 'true', 'leaving idle BotOrbButton pauses the avatar after settling')

    // Hiding a hovered BotOrbButton (registerAnchor: true -> false) resets hover & blocks delayed pointerout from arming a background settle timer.
    await act(async () => {
      orbBtn().dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true }))
    })
    assert.equal(avatar().dataset.paused, 'false', 'hovering active BotOrbButton resumes animation before hiding')
    await act(async () => {
      root.render(h(TooltipProvider, null,
        h(BotOrbButton, { registerAnchor: false }),
        h(SessionRunningOrb)
      ))
    })
    assert.equal(avatar().dataset.paused, 'true', 'hiding BotOrbButton pauses immediately')
    await act(async () => {
      orbBtn().dispatchEvent(new window.PointerEvent('pointerout', { bubbles: true }))
    })
    await act(async () => {
      root.render(h(TooltipProvider, null,
        h(BotOrbButton, { registerAnchor: true }),
        h(SessionRunningOrb)
      ))
    })
    assert.equal(avatar().dataset.paused, 'true', 're-entering idle BotOrbButton does not inherit a stale hover or background settle timer')
    assert.equal(avatar().dataset.restPose, 'true', 're-entering idle BotOrbButton stays in neutral rest pose until hovered')

    // Active streaming unpauses BotOrbButton, then window blur pauses BOTH BotOrbButton and SessionRunningOrb.
    await act(async () => { useBotStore.setState({ streaming: true }) })
    assert.equal(avatar().dataset.paused, 'false', 'working BotOrbButton animates while window is focused')

    focused = false
    await act(async () => { window.dispatchEvent(new window.Event('blur')) })
    assert.equal(avatar().dataset.paused, 'true', 'window blur pauses working BotOrbButton')
    assert.equal(runningOrb().dataset.paused, 'true', 'window blur pauses SessionRunningOrb')

    // Focusing restores both; document hidden pauses both again.
    focused = true
    await act(async () => { window.dispatchEvent(new window.Event('focus')) })
    assert.equal(avatar().dataset.paused, 'false', 'window focus resumes working BotOrbButton')
    assert.equal(runningOrb().dataset.paused, 'false', 'window focus resumes SessionRunningOrb')

    hidden = true
    await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')) })
    assert.equal(avatar().dataset.paused, 'true', 'hidden document pauses BotOrbButton')
    assert.equal(runningOrb().dataset.paused, 'true', 'hidden document pauses SessionRunningOrb')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    await GlobalRegistrator.unregister()
  }
}

async function intersectionPatchFixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')

  type IoCb = (entries: Array<{ target: Element; isIntersecting: boolean }>, obs: IntersectionObserver) => void
  const observers: Array<{ cb: IoCb; target: Element | null }> = []
  class FakeIntersectionObserver {
    private record: { cb: IoCb; target: Element | null }
    constructor(cb: IoCb) {
      this.record = { cb, target: null }
      observers.push(this.record)
    }
    observe(target: Element) { this.record.target = target }
    unobserve() {}
    disconnect() { this.record.target = null }
    takeRecords() { return [] }
  }
  Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: FakeIntersectionObserver })
  Object.defineProperty(window, 'IntersectionObserver', { configurable: true, value: FakeIntersectionObserver })

  const activeRafs = new Map<number, FrameRequestCallback>()
  let nextRafId = 1
  const fakeRaf = (cb: FrameRequestCallback) => {
    const id = nextRafId++
    activeRafs.set(id, cb)
    return id
  }
  const fakeCancelRaf = (id: number) => { activeRafs.delete(id) }
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: fakeRaf })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, value: fakeCancelRaf })
  Object.defineProperty(window, 'requestAnimationFrame', { configurable: true, value: fakeRaf })
  Object.defineProperty(window, 'cancelAnimationFrame', { configurable: true, value: fakeCancelRaf })

  const noopCtx = new Proxy<Record<string, unknown>>(
    {},
    { get: (_target, prop) => (prop === 'canvas' ? null : () => {}) }
  )
  Object.defineProperty(window.HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => noopCtx
  })

  const { BotAvatar } = await import('bot-avatars')
  const { ThinkingOrb } = await import('thinking-orbs')

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)

  try {
    await act(async () => {
      root.render(h('div', null,
        h(BotAvatar, { type: 'clover', size: 22, shading: 'flat', paused: false }),
        h(ThinkingOrb, { state: 'working', size: 20, paused: false })
      ))
    })

    const activeObservers = observers.filter((o) => o.target !== null)
    assert.equal(activeObservers.length, 2, 'both BotAvatar and ThinkingOrb register an IntersectionObserver')

    // Deliver a batched [false, true] callback matching radial reveal's 0px -> expanded clip-path transition.
    for (const obs of activeObservers) {
      obs.cb(
        [
          { target: obs.target!, isIntersecting: false },
          { target: obs.target!, isIntersecting: true }
        ],
        {} as IntersectionObserver
      )
    }
    assert.equal(activeRafs.size, 2, 'batched [false, true] IntersectionObserver delivery keeps both rAF loops active')

    // Deliver a batched [true, false] callback when leaving the viewport -> both rAF loops stop.
    for (const obs of activeObservers) {
      obs.cb(
        [
          { target: obs.target!, isIntersecting: true },
          { target: obs.target!, isIntersecting: false }
        ],
        {} as IntersectionObserver
      )
    }
    assert.equal(activeRafs.size, 0, 'batched [true, false] IntersectionObserver delivery pauses both rAF loops')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    await GlobalRegistrator.unregister()
  }
}

if (process.argv.includes('--fixture')) await fixture()
else if (process.argv.includes('--io-patch-fixture')) await intersectionPatchFixture()
else {
  test('window focus and idle state gate continuous canvas animations', async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--fixture'], { timeoutMs: 8000 })
    assert.equal(code, 0, `${stdout}\n${stderr}`)
  })

  test('bot-avatars and thinking-orbs patches use the latest IntersectionObserver entry in batched deliveries', async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--io-patch-fixture'], { timeoutMs: 8000 })
    assert.equal(code, 0, `${stdout}\n${stderr}`)
  })
}
