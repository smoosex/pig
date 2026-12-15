import { test } from 'bun:test'
import assert from 'node:assert/strict'
import type { SessionMemoryDetail } from '../src/shared/api'
import { runSelf } from './helpers/subprocess.ts'

function makeDetail(overrides: Partial<SessionMemoryDetail> = {}): SessionMemoryDetail {
  return {
    passive: false,
    counts: {
      observationsRecorded: 2,
      observationsDropped: 0,
      observationsActive: 2,
      observationsVisible: 0,
      observationsPendingAdd: 2,
      observationsPendingDrop: 0,
      reflectionsRecorded: 1,
      reflectionsVisible: 0,
      reflectionsPendingAdd: 1
    },
    triggers: {
      observation: { current: 1_200, target: 10_000 },
      reflection: { current: 800, target: 40_000 },
      compaction: { current: 12_000, target: 140_000, kind: 'context' }
    },
    pools: {
      observerBacklogTokens: 400,
      visibleObservationTokens: 0,
      visibleObservationMaxTokens: 24_000,
      activeObservationTokens: 150,
      activeObservationTargetTokens: 12_000,
      reflectionTokens: 0
    },
    inFlight: {
      consolidation: false,
      autoCompaction: false,
      compactionHook: false
    },
    errors: {},
    observations: [
      { id: '111111111111', content: 'Prefer Bun over npm', timestamp: '2026-12-15 09:00', relevance: 'high', tokenCount: 80, sourceCount: 1, state: 'pending' },
      { id: '222222222222', content: 'Minor formatting note', timestamp: '2026-12-15 09:05', relevance: 'low', tokenCount: 70, sourceCount: 1, state: 'pending' }
    ],
    reflections: [
      { id: 'aaaaaaaaaaaa', content: 'Workspace uses Bun toolchain consistently', tokenCount: 60, supportingCount: 2, visible: false }
    ],
    ...overrides
  }
}

async function fixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const reads: string[] = []
  let payload = makeDetail()
  Object.assign(window, { api: {
    getMemoryDetail: async (id: string) => {
      reads.push(id)
      return payload
    }
  } })
  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
  useSettingsStore.setState({ localeSetting: 'zh-CN', locale: 'zh-CN' })
  const { ContextUsageButton } = await import('../src/renderer/src/components/composer/ContextUsageButton')
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const props = { sessionId: 'draft', memoryAvailable: true, usage: null, tokens: null, onOpen: () => {}, compactBlock: null }
  const button = (name: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent?.trim() === name || item.getAttribute('aria-label') === name
    )
    assert.ok(found, `missing button: ${name}`)
    return found
  }
  const tab = (labelPrefix: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (item) => item.textContent?.includes(labelPrefix)
    )
    assert.ok(found, `missing tab: ${labelPrefix}`)
    return found
  }
  const clickTab = async (labelPrefix: string) => {
    const el = tab(labelPrefix)
    // Radix Tabs activates on mouseDown rather than click alone.
    await act(async () => {
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      el.click()
    })
  }
  const flush = async () => { await act(async () => { await new Promise((done) => setTimeout(done, 15)) }) }
  try {
    await act(async () => { root.render(h(TooltipProvider, null, h(ContextUsageButton, props))) })
    await act(async () => { button('上下文窗口').click() })
    await flush()
    assert.ok(document.querySelector('[data-slot="popover-content"]'))
    // Popover header merges memory status and view into a single entry point.
    assert.equal(document.querySelector('[aria-label="记忆状态"]'), null)
    assert.equal(document.querySelector('[aria-label="查看记忆"]'), null)
    await act(async () => { button('会话记忆').click() })
    await flush()
    assert.ok(document.querySelector('[data-slot="dialog-content"]'))
    assert.deepEqual(reads, ['draft'], 'single fetch loads both overview and records')
    assert.ok(document.body.textContent?.includes('自动触发进度'))
    assert.ok(document.body.textContent?.includes('待生效 +2'))
    assert.ok(document.body.textContent?.includes('~1.2k'))

    // Advanced pool metrics stay collapsed until expanded.
    assert.equal(document.body.textContent?.includes('待观察积压'), false)
    await act(async () => { button('高级池指标').click() })
    await flush()
    assert.ok(document.body.textContent?.includes('待观察积压'))

    // Switching to Records tab makes no extra IPC call and defaults to "全部记录" when visible is 0.
    await clickTab('记忆内容')
    await flush()
    assert.deepEqual(reads, ['draft'])
    assert.ok(document.body.textContent?.includes('Prefer Bun over npm'))
    assert.ok(document.body.textContent?.includes('Workspace uses Bun toolchain consistently'))
    assert.ok(document.body.textContent?.includes('尚未触发压缩'))

    // Filtering by relevance narrows to matching observations and hides reflections.
    await act(async () => { button('重要').click() })
    await flush()
    assert.ok(document.body.textContent?.includes('Prefer Bun over npm'))
    assert.equal(document.body.textContent?.includes('Minor formatting note'), false)
    assert.equal(document.body.textContent?.includes('Workspace uses Bun toolchain consistently'), false)

    // Switching back to "已生效" shows an actionable empty state when only pending items exist.
    await act(async () => { button('已生效 (0)').click() })
    await flush()
    assert.ok(document.body.textContent?.includes('暂无已生效记忆'))
    await act(async () => { button('查看全部记录 (3)').click() })
    await flush()
    assert.ok(document.body.textContent?.includes('Prefer Bun over npm'))

    // Refresh updates data in place.
    payload = makeDetail({
      counts: {
        ...makeDetail().counts,
        observationsVisible: 1,
        observationsPendingAdd: 1
      },
      observations: [
        { id: '111111111111', content: 'Visible decision after compaction', timestamp: '2026-12-15 09:00', relevance: 'high', tokenCount: 80, sourceCount: 1, state: 'visible' },
        { id: '222222222222', content: 'Pending follow-up', timestamp: '2026-12-15 09:05', relevance: 'low', tokenCount: 70, sourceCount: 1, state: 'pending' }
      ],
      reflections: []
    })
    await act(async () => { button('刷新').click() })
    await flush()
    assert.deepEqual(reads, ['draft', 'draft'])
    assert.ok(document.body.textContent?.includes('Visible decision after compaction'))

    // Disabling memory closes the dialog cleanly.
    await act(async () => { root.render(h(TooltipProvider, null, h(ContextUsageButton, { ...props, memoryAvailable: false }))) })
    await flush()
    assert.equal(document.querySelector('[data-slot="dialog-content"]'), null)
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    await GlobalRegistrator.unregister()
  }
}

if (process.argv.includes('--context-memory-fixture')) {
  await fixture()
} else {
  test('unified session memory dialog displays structured overview, records, and filters', async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--context-memory-fixture'], { timeoutMs: 12_000 })
    assert.equal(code, 0, stderr || stdout)
  }, 14_000)
}
