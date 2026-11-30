/**
 * Verifies Batch 1 animation gating:
 * - `useWindowActive` pauses on `window.blur` and `document.hidden`, resuming on `window.focus`
 * - `BotOrbButton` pauses its 2D canvas at idle rest and animates on hover or active Bot work
 * - `SessionRunningOrb` (`ThinkingOrb`) pauses when the window loses focus or hides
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

if (process.argv.includes('--fixture')) await fixture()
else {
  test('window focus and idle state gate continuous canvas animations', async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--fixture'], { timeoutMs: 8000 })
    assert.equal(code, 0, `${stdout}\n${stderr}`)
  })
}
