import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { translate } from '../src/shared/i18n'
import type { Turn } from '../src/renderer/src/chat/turns'
import { summaryMinimapItem, turnMinimapItem, type MinimapItems } from '../src/renderer/src/chat/minimap'
import { runSelf } from './helpers/subprocess.ts'

/** The labels this file spells out are the Chinese ones, so the translator is pinned to zh-CN. */
const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate('zh-CN', key, params)

async function fixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(window, { api: { supportsGlass: false } })
  const matchMedia = window.matchMedia.bind(window)
  window.matchMedia = (query) => {
    const media = matchMedia(query)
    if (query === '(prefers-reduced-motion)') Object.defineProperty(media, 'matches', { value: true })
    return media
  }
  const matches = HTMLElement.prototype.matches
  Object.defineProperty(HTMLElement.prototype, 'matches', {
    configurable: true,
    value(this: HTMLElement, selector: string) {
      return selector === ':focus-visible' ? this === document.activeElement : matches.call(this, selector)
    }
  })
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.assign(globalThis, { ResizeObserver: ResizeObserverStub })
  // The minimap virtualizes inside a scrollable navigation box; give it a measurable height.
  const navigationHeight = (element: HTMLElement) => element.getAttribute('role') === 'navigation' ? 100 : 0
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() { return navigationHeight(this) }
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() { return 120 }
  })
  // Virtualizer measures the scroll viewport via client dimensions, not its border box.
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get() { return navigationHeight(this) }
  })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() { return 120 }
  })
  HTMLElement.prototype.getBoundingClientRect = function () {
    const height = Number.parseFloat(this.style.height) || navigationHeight(this)
    return new DOMRect(0, 0, 120, height)
  }
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { TurnMinimap } = await import('../src/renderer/src/components/chat/TurnMinimap')
  const { MessageScrollerProvider } = await import('../src/renderer/src/components/ui/message-scroller')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const rows: Partial<Turn>[] = [
    { user: { role: 'user', content: '第一条问题', timestamp: 0 } },
    { user: { role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: 'AA==' }], timestamp: 0 } },
    { answer: [{ type: 'text', text: '模型的回复' }] }
  ]
  const turns: Turn[] = rows.map((item, index) => ({
    id: String(index), process: [], answer: [], startedAt: 0, endedAt: 1, streaming: false, waitingForModel: false, ...item
  }))
  // A row the renderer never loaded keeps its bar through the summary alone.
  const mapped = [
    ...turns.map((turn, index) => turnMinimapItem(turn, index, t)),
    summaryMinimapItem({ id: 'older', bytes: 20, hasImages: true }, 3, t)
  ]
  const items: MinimapItems = {
    count: mapped.length,
    itemAt: (index) => mapped[index],
    indexOfTurn: (turn) => turn,
    maxLength: () => 20
  }
  const jumps: number[] = []
  const renderMinimap = (nextItems: MinimapItems) => createElement(
    MessageScrollerProvider,
    null,
    createElement(TurnMinimap, {
      items: nextItems,
      currentTurn: null,
      pinned: false,
      subscribeReadingPosition: () => () => {},
      sessionId: 's1',
      branchViewId: 'b1',
      indexTrusted: false,
      loadedPreview: () => ({
        question: '预览问题',
        answer: '预览回答',
        hasQuestionImage: false,
        hasAnswerImage: false,
        streaming: false,
        error: false
      }),
      onJump: (index) => jumps.push(index)
    })
  )
  try {
    await act(async () => { root.render(renderMinimap(items)) })
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')]
    const navigation = container.querySelector('[role="navigation"]')!
    assert.equal(buttons.length, 4)
    assert.equal(buttons[0].getAttribute('aria-label'), '第 1 轮：第一条问题')
    assert.equal(buttons[1].getAttribute('aria-label'), '第 2 轮：图片消息')
    assert.equal(buttons[2].getAttribute('aria-label'), '第 3 轮：模型的回复')
    // A row that was never loaded still gets a bar, labelled from the summary alone.
    assert.equal(buttons[3].getAttribute('aria-label'), '第 4 轮：图片消息')
    assert.equal(buttons.filter((button) => button.tabIndex === 0).length, 1)
    await act(async () => {
      navigation.dispatchEvent(new PointerEvent('pointermove', { clientX: 1, clientY: 29, bubbles: true }))
    })
    const previewAnchor = navigation.querySelector<HTMLElement>('[data-slot="hover-card-trigger"]')
    assert.equal(previewAnchor?.style.transform, 'translateY(28px)')
    assert.equal(previewAnchor?.style.transitionDuration, '0ms', 'reduced motion skips preview movement')
    await act(async () => { await Bun.sleep(70) })
    assert.match(document.querySelector('[data-slot="hover-card-content"]')?.textContent ?? '', /预览问题.*预览回答/)
    await act(async () => {
      navigation.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }))
    })
    await act(async () => {
      buttons[0].focus()
      buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    assert.equal(document.activeElement, buttons[1])
    assert.equal(buttons[1].tabIndex, 0)
    await act(async () => { buttons[1].click() })
    assert.deepEqual(jumps, [1])
    await act(async () => { buttons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
    assert.equal(document.activeElement, buttons[3])
    await act(async () => { buttons[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })) })
    assert.equal(document.activeElement, buttons[2])
    await act(async () => { buttons[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })) })
    assert.equal(document.activeElement, buttons[0])
    await act(async () => { buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })) })
    assert.equal(document.activeElement, buttons[0])
    await act(async () => { navigation.dispatchEvent(new MouseEvent('click', { clientY: 29, bubbles: true })) })
    assert.deepEqual(jumps, [1, 2])
    await act(async () => { buttons[2].focus() })
    await act(async () => { root.render(renderMinimap({ ...items, count: 1 })) })
    assert.equal(container.querySelector<HTMLButtonElement>('button')?.tabIndex, 0)
    await act(async () => { root.render(renderMinimap({ ...items, count: 0 })) })
    assert.equal(container.childElementCount, 0)

    await act(async () => { root.render(null) })
    const readIndexes = new Set<number>()
    let scaleReads = 0
    const long: MinimapItems = {
      count: 20000,
      indexOfTurn: (turn) => turn,
      itemAt(index) {
        readIndexes.add(index)
        return summaryMinimapItem({ id: `long-${index}`, bytes: 20, hasImages: false }, index, t)
      },
      maxLength() { scaleReads++; return 20 }
    }
    await act(async () => { root.render(renderMinimap(long)) })
    assert.ok(
      readIndexes.size > 0 && readIndexes.size < 40,
      `opening projects a viewport of 20,000 turns, saw ${readIndexes.size} distinct rows`
    )
    assert.equal(scaleReads, 0, 'opening the pane does not scan the branch weight scale')
    const first = container.querySelector<HTMLButtonElement>('button')!
    await act(async () => {
      first.focus()
      first.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })
    assert.equal((document.activeElement as HTMLElement).dataset.turnIndex, '19999', 'End reaches the final virtual bar')
    const finalBar = document.activeElement as HTMLButtonElement
    const longNavigation = container.querySelector<HTMLElement>('[role="navigation"]')!
    await act(async () => {
      longNavigation.scrollTop = 0
      longNavigation.dispatchEvent(new Event('scroll'))
    })
    assert.equal(document.activeElement, finalBar, 'moving the window past its focused bar keeps the keyboard target')
    await act(async () => { (document.activeElement as HTMLButtonElement).click() })
    assert.equal(jumps.at(-1), 19999, 'the final virtual bar jumps to its branch turn')
  } finally {
    await act(async () => { root.unmount() })
    container.remove()
    await GlobalRegistrator.unregister()
  }
}

if (process.argv[2] === '--minimap-fixture') {
  await fixture()
} else {
  test('turn minimap supports keyboard navigation and activates the exact turn once', async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--minimap-fixture'], { timeoutMs: 10_000 })
    assert.equal(code, 0, stderr || stdout)
  }, 15_000)
}
