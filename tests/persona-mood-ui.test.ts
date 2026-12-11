/**
 * Verifies persona mood UI feedback:
 * - Pure mood-to-avatar visual mapping (sleepy low energy, working precedence, bright/subdued optics)
 * - Mood store transitions: observer events trigger avatar reaction + whisper bubble; manual events update avatar silently
 * - BotOrbButton + BotPeekBubble integration: mood whisper renders beneath the orb, click only dismisses,
 *   never increments unread, and always yields priority to Bot messages and approvals
 */
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { classifyMoodShift, moodToAvatarVisual } from '../src/renderer/src/lib/persona-mood'
import { runSelf } from './helpers/subprocess.ts'

async function uiFixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

  const { mock } = await import('bun:test')
  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { MotionGlobalConfig } = await import('motion/react')
  MotionGlobalConfig.skipAnimations = true

  mock.module('bot-avatars', () => ({
    BotAvatar: ({
      paused,
      pose,
      state,
      face,
      brightness,
      saturation
    }: {
      paused?: boolean
      pose?: object
      state?: string
      face?: string
      brightness?: number
      saturation?: number
    }) =>
      h('canvas', {
        'data-bot-avatar-mock': '',
        'data-paused': String(Boolean(paused)),
        'data-rest-pose': String(Boolean(pose)),
        'data-state': state ?? 'default',
        'data-face': face ?? 'eyes',
        'data-brightness': brightness === undefined ? '' : String(brightness),
        'data-saturation': saturation === undefined ? '' : String(saturation)
      })
  }))

  Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })

  Object.defineProperty(window, 'api', { configurable: true, value: { supportsGlass: true } })
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
  const { BotOrbButton } = await import('../src/renderer/src/components/bot/BotOrbButton')
  const { BotPeekBubble } = await import('../src/renderer/src/components/bot/BotPeekBubble')
  const { useBotStore } = await import('../src/renderer/src/stores/bot')
  const { usePersonaMoodStore } = await import('../src/renderer/src/stores/persona-mood')
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')

  useSettingsStore.setState({ localeSetting: 'zh-CN', locale: 'zh-CN' })
  useBotStore.setState({ open: false, streaming: false, unreadCount: 0, tasks: [], approvals: [], peek: null })
  usePersonaMoodStore.setState({ loaded: true, active: true, mood: { pleasantness: 0.15, activation: 0.35, energy: 0.8 }, feeling: '', reaction: null, notice: null })

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)

  try {
    await act(async () => {
      root.render(h(TooltipProvider, null,
        h(BotOrbButton, { registerAnchor: true }),
        h(BotPeekBubble)
      ))
    })

    const avatar = () => host.querySelector<HTMLElement>('[data-bot-avatar-mock]')!
    const orbBtn = () => host.querySelector<HTMLElement>('[data-bot-orb-button]')!
    const moodBubble = () => document.body.querySelector<HTMLButtonElement>('[data-bot-mood-bubble]')

    assert.equal(avatar().dataset.paused, 'true', 'starts paused at idle rest')
    assert.equal(moodBubble(), null, 'no mood bubble at rest')

    // 1. Manual mood change (e.g. Settings slider) updates avatar expression immediately without popping a bubble.
    await act(async () => {
      usePersonaMoodStore.getState().applyMoodEvent({
        source: 'manual',
        before: { pleasantness: 0.15, activation: 0.35, energy: 0.8 },
        after: { pleasantness: 0.1, activation: 0.2, energy: 0.15 },
        feeling: '',
        timestamp: 1000
      })
    })
    assert.equal(avatar().dataset.state, 'sleeping', 'low energy puts idle Bot avatar to sleep')
    assert.equal(moodBubble(), null, 'manual slider changes never pop a whisper bubble')

    // 2. Observer mood shift wakes the orb, updates visual tone, shows natural whisper, and never bumps unread.
    await act(async () => {
      usePersonaMoodStore.getState().applyMoodEvent({
        source: 'observer',
        before: { pleasantness: 0.1, activation: 0.35, energy: 0.8 },
        after: { pleasantness: 0.58, activation: 0.62, energy: 0.8 },
        feeling: '聊得真顺手，干活都更有劲儿了。',
        timestamp: 2000
      })
    })
    assert.equal(avatar().dataset.paused, 'false', 'observer mood shift wakes BotOrbButton animation')
    assert.equal(avatar().dataset.state, 'working', 'bright shift plays lively avatar motion')
    assert.equal(avatar().dataset.face, 'mouth', 'warm mood reveals expressive mouth')
    assert.equal(orbBtn().dataset.botMoodTone, 'warm')
    assert.equal(useBotStore.getState().unreadCount, 0, 'mood shift never adds unread badge count')
    assert.equal(moodBubble()?.textContent?.trim(), '聊得真顺手，干活都更有劲儿了。')

    // 3. Clicking the mood whisper bubble only dismisses it without opening Bot.
    await act(async () => {
      moodBubble()!.click()
    })
    assert.equal(usePersonaMoodStore.getState().notice, null, 'clicking mood bubble dismisses it')
    assert.equal(useBotStore.getState().open, false, 'clicking mood bubble does not open Bot')

    // 4. Empty observer feeling falls back to a natural localized whisper sentence, never raw metric labels.
    await act(async () => {
      usePersonaMoodStore.getState().applyMoodEvent({
        source: 'observer',
        before: { pleasantness: 0.5, activation: 0.6, energy: 0.8 },
        after: { pleasantness: -0.35, activation: 0.3, energy: 0.8 },
        feeling: '   ',
        timestamp: 3000
      })
    })
    const fallbackText = usePersonaMoodStore.getState().notice?.text ?? ''
    assert.ok(fallbackText.length > 0 && !fallbackText.includes('↑') && !fallbackText.includes('↓'), 'uses natural fallback sentence without arrows')
    assert.equal(orbBtn().dataset.botMoodTone, 'subdued')

    // 5. Bot approval/message peek always takes precedence over the mood whisper bubble.
    await act(async () => {
      useBotStore.setState({
        peek: {
          message: { id: 'approval-1', kind: 'approval', text: 'Need permission', createdAt: 4000 },
          extraCount: 0
        }
      })
    })
    assert.ok(document.body.querySelector('[data-bot-peek-bubble]'), 'renders priority approval peek')
    assert.equal(moodBubble(), null, 'mood whisper yields to Bot peek bubble')

    // 6. Deactivating SOUL clears active mood state and notice cleanly.
    usePersonaMoodStore.getState().clearReaction()
    await act(async () => {
      usePersonaMoodStore.getState().applySnapshot({
        active: false,
        files: [],
        mood: {
          pleasantness: 0.15,
          activation: 0.35,
          energy: 0.8,
          feeling: '',
          description: '',
          automatic: true,
          observer: { enabled: true },
          history: []
        }
      })
    })
    assert.equal(usePersonaMoodStore.getState().active, false)
    assert.equal(usePersonaMoodStore.getState().notice, null)
    assert.equal(orbBtn().dataset.botMoodTone, 'neutral')
  } finally {
    usePersonaMoodStore.getState().clearReaction()
    await act(async () => {
      root.unmount()
    })
    host.remove()
  }
}

if (process.argv[2] === '--mood-ui-fixture') {
  await uiFixture()
  process.exit(0)
}

test('persona mood projection maps 3-axis mood shifts into avatar states and optics', () => {
  assert.equal(
    classifyMoodShift({ pleasantness: 0.1, activation: 0.3, energy: 0.8 }, { pleasantness: 0.34, activation: 0.3, energy: 0.8 }),
    'bright'
  )
  assert.equal(
    classifyMoodShift({ pleasantness: 0.2, activation: 0.3, energy: 0.8 }, { pleasantness: -0.04, activation: 0.3, energy: 0.8 }),
    'subdued'
  )
  assert.equal(
    classifyMoodShift({ pleasantness: 0.15, activation: 0.3, energy: 0.8 }, { pleasantness: 0.15, activation: 0.54, energy: 0.8 }),
    'lively'
  )
  assert.equal(
    classifyMoodShift({ pleasantness: 0.15, activation: 0.6, energy: 0.8 }, { pleasantness: 0.15, activation: 0.36, energy: 0.8 }),
    'calm'
  )
  assert.equal(
    classifyMoodShift({ pleasantness: 0.15, activation: 0.35, energy: 0.3 }, { pleasantness: 0.15, activation: 0.35, energy: 0.2 }),
    'tired'
  )

  const warm = moodToAvatarVisual({ pleasantness: 0.7, activation: 0.6, energy: 0.9 })
  const subdued = moodToAvatarVisual({ pleasantness: -0.6, activation: 0.2, energy: 0.7 })
  const sleepy = moodToAvatarVisual({ pleasantness: 0.1, activation: 0.2, energy: 0.15 })
  const busyWhileSleepy = moodToAvatarVisual({ pleasantness: 0.1, activation: 0.2, energy: 0.15 }, { working: true })

  assert.ok(warm.brightness > subdued.brightness && warm.saturation > subdued.saturation, 'warm mood renders brighter and richer than subdued mood')
  assert.equal(warm.face, 'mouth')
  assert.equal(sleepy.state, 'sleeping', 'very low energy transitions idle avatar to sleeping')
  assert.equal(busyWhileSleepy.state, 'working', 'active Bot work always overrides sleepy mood state')
})

test('persona mood UI: BotOrbButton and BotPeekBubble react to observer mood shifts and dismiss cleanly on click', async () => {
  const { exitCode, stdout, stderr } = await runSelf(import.meta.path, ['--mood-ui-fixture'], { timeoutMs: 15_000 })
  assert.equal(exitCode, 0, stderr || stdout)
})
