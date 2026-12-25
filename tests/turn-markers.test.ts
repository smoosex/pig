import { mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { buildTurn, groupTurns } from '../src/renderer/src/chat/turns'
import type { ProcessItem, ToolStep, Turn } from '../src/renderer/src/chat/turns'
import { runSelf } from './helpers/subprocess.ts'

async function runFixture(name: string): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(window, 'api', { value: {}, configurable: true })
  // Renderer modules must evaluate after DOM/IPC installation and the ThinkingOrb mock.
  const { Activity, act, createElement } = await import('react')
  mock.module('thinking-orbs', () => ({
    ThinkingOrb: ({ size, state, theme, paused, className }: Record<string, unknown>) =>
      createElement('span', {
        'data-testid': 'thinking-orb',
        'data-size': size,
        'data-state': state,
        'data-theme': theme,
        'data-paused': String(Boolean(paused)),
        className
      })
  }))
  const { createRoot } = await import('react-dom/client')
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
  // Component copy comes from the dictionary: pin it to the wording the assertions below spell out.
  useSettingsStore.setState({ localeSetting: 'zh-CN', locale: 'zh-CN' })
  const { TurnView } = await import('../src/renderer/src/components/TurnView')
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
  type Message = Parameters<typeof groupTurns>[0][number]
  const sourceUser: Message = { role: 'user', content: 'run tools', timestamp: 1_000 }
  const sourceRequest: Extract<Message, { role: 'assistant' }> = {
    role: 'assistant', timestamp: 1_500, api: 'openai-completions', provider: 'synthetic', model: 'synthetic',
    stopReason: 'toolUse',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    content: [
      { type: 'toolCall', id: 'completed', name: 'read', arguments: { path: '/project/completed.ts' } },
      { type: 'text', text: 'pre-tool text' }
    ]
  }
  const sourceResult: Extract<Message, { role: 'toolResult' }> = {
    role: 'toolResult', timestamp: 2_000, toolCallId: 'completed', toolName: 'read',
    content: [{ type: 'text', text: 'file contents' }], isError: false
  }
  const style = document.createElement('style')
  style.textContent = `
    [data-slot="collapsible-content"] { animation-duration: 0.3s; }
    [data-slot="collapsible-content"][data-state="open"] { animation-name: collapsible-down; }
    [data-slot="collapsible-content"][data-state="closed"] { animation-name: collapsible-up; }
  `
  document.head.append(style)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const makeTurn = (patch: Partial<Turn> = {}): Turn => ({
    id: 'marker-test',
    process: [],
    answer: [],
    startedAt: 1_000,
    endedAt: 4_000,
    streaming: true,
    waitingForModel: false,
    ...patch
  })
  const render = async (
    turn: Turn,
    onNeedProcess?: (id: string) => Promise<void>,
    sessionId?: string
  ) => {
    await act(async () => {
      root.render(createElement(
        TooltipProvider,
        null,
        createElement(TurnView, { turn, onNeedProcess, sessionId })
      ))
    })
  }
  const processTrigger = () => {
    const button = container.querySelector<HTMLButtonElement>('button[data-turn-process-trigger]')
    assert.ok(button)
    return button
  }
  const bottomCollapse = () => container.querySelector<HTMLButtonElement>('button[data-process-collapse-bottom]')
  const shimmerText = () => [...container.querySelectorAll('.shimmer')].map((el) => el.textContent)
  const activeOrb = () =>
    container.querySelector<HTMLElement>('[data-testid="thinking-orb"][data-paused="false"]')
  const activeOrbState = () => activeOrb()?.getAttribute('data-state') ?? null
  const readTool = (id: string, done = false): ToolStep => ({
    id,
    name: 'read',
    args: { path: `/project/${id}.ts` },
    ...(done ? {
      result: {
        role: 'toolResult' as const,
        toolCallId: id,
        toolName: 'read',
        content: [{ type: 'text' as const, text: 'file contents' }],
        isError: false,
        timestamp: 2_000
      }
    } : {})
  })

  try {
    if (name === 'wait') {
      await render(makeTurn({ waitingForModel: true }))
      assert.equal(activeOrbState(), 'composing')
      assert.ok(container.textContent?.trim(), 'initial wait still displays witty WaitLine copy')
      // Pig themes with the root `dark` class alone; an orb resolved from prefers-color-scheme
      // would paint dark ink on a light palette when the appearance is forced to light.
      assert.equal(activeOrb()?.getAttribute('data-theme'), 'light')
      document.documentElement.classList.add('dark')
      await act(async () => {})
      assert.equal(activeOrb()?.getAttribute('data-theme'), 'dark')
      document.documentElement.classList.remove('dark')
      await render(makeTurn({ errorMessage: 'aborted' }))
      assert.equal(activeOrb(), null)
      await render(makeTurn({ streaming: false }))
      assert.equal(activeOrb(), null)
    } else if (name === 'thinking') {
      const { ThinkingRow } = await import('../src/renderer/src/components/turn/ProcessText')
      await render(makeTurn({ process: [{ kind: 'thinking', text: '', durationMs: 0, live: true }] }))
      assert.deepEqual(shimmerText(), ['思考中...'])
      assert.equal(activeOrbState(), 'composing')

      const process: ProcessItem[] = [{ kind: 'thinking', text: '完整思考正文', durationMs: 0, live: true }]
      await render(makeTurn({ process }))
      assert.equal(container.querySelector('[data-outline-work]')?.textContent, '思考中 · 完整思考正文')
      assert.deepEqual(shimmerText(), ['完整思考正文'])
      assert.equal(activeOrbState(), 'composing')
      assert.equal(container.querySelector('.shimmer')!.classList.contains('shimmer-once'), false)
      assert.equal(container.querySelector('.shimmer')!.children.length, 0)
      assert.equal(container.querySelector('.shimmer svg'), null)
      assert.equal(container.querySelectorAll('[data-outline-work]').length, 1)
      assert.ok(container.querySelector('[data-outline-work]')!.className.includes('h-7'))
      assert.equal(container.querySelector('pre'), null)

      await render(makeTurn({ process: [{ ...process[0], durationMs: 1_000, live: false } as ProcessItem] }))
      assert.deepEqual(shimmerText(), [])
      assert.equal(activeOrb(), null)
      assert.equal(container.querySelector('[data-outline-work]')?.textContent, '已思考 1 秒 · 完整思考正文')

      // Settled turn opens ProcessList where ThinkingRow shows truncated preview and remains expandable.
      await render(makeTurn({ streaming: false, process: [{ ...process[0], durationMs: 1_000, live: false } as ProcessItem] }))
      assert.equal(processTrigger().textContent, '已思考 1 秒')
      await act(async () => { await Bun.sleep(350); processTrigger().click() })
      assert.ok(bottomCollapse(), 'expanded settled process shows bottom collapse button')
      const thinking = [...container.querySelectorAll<HTMLButtonElement>('button:not([data-turn-process-trigger])')]
        .find((button) => button.textContent?.startsWith('已思考'))!
      assert.ok(thinking)
      assert.equal(thinking.textContent, '已思考 1 秒 · 完整思考正文')
      assert.ok(thinking.querySelector('[data-step-icon="thinking"] svg'), 'ThinkingRow carries its leading Brain icon')
      assert.equal(thinking.getAttribute('aria-expanded'), 'false')
      await act(async () => { thinking.click() })
      assert.equal(thinking.getAttribute('aria-expanded'), 'true')
      assert.equal(container.querySelector('pre')?.textContent, '完整思考正文')
      await act(async () => { thinking.click() })
      assert.equal(thinking.getAttribute('aria-expanded'), 'false')
      assert.equal(
        thinking
          .closest('[data-slot="collapsible"]')
          ?.querySelector('[data-slot="collapsible-content"]')
          ?.getAttribute('data-state'),
        'closed'
      )

      // Direct ThinkingRow keeps live follow-scroll behavior intact.
      const rowHost = document.createElement('div')
      document.body.append(rowHost)
      const rowRoot = createRoot(rowHost)
      try {
        await act(async () => {
          rowRoot.render(createElement(ThinkingRow, { text: '完整思考正文', live: true, streaming: true }))
        })
        const liveBtn = rowHost.querySelector('button')!
        await act(async () => { liveBtn.click() })
        const liveBody = rowHost.querySelector('pre')!
        assert.equal(liveBody.textContent, '完整思考正文')
        assert.equal(liveBody.closest('.shimmer'), null)
        assert.ok(liveBody.className.includes('max-h-60'))
        Object.defineProperty(liveBody, 'scrollHeight', { value: 1_000, configurable: true })
        Object.defineProperty(liveBody, 'clientHeight', { value: 0, configurable: true })
        await act(async () => {
          liveBody.scrollTop = 0
          liveBody.dispatchEvent(new Event('scroll'))
        })
        await act(async () => {
          rowRoot.render(createElement(ThinkingRow, { text: '完整思考正文，继续推理', live: true, streaming: true }))
        })
        const scrolled = rowHost.querySelector('pre')!
        assert.equal(scrolled.scrollTop, 0)
        Object.defineProperty(scrolled, 'scrollHeight', { value: 2_000, configurable: true })
        await act(async () => {
          scrolled.scrollTop = 2_000
          scrolled.dispatchEvent(new Event('scroll'))
        })
        await act(async () => {
          rowRoot.render(createElement(ThinkingRow, { text: '完整思考正文，继续推理。', live: true, streaming: true }))
        })
        assert.equal(rowHost.querySelector('pre')!.scrollTop, 2_000)
      } finally {
        await act(async () => { rowRoot.unmount() })
        rowHost.remove()
      }
    } else if (name === 'thinking-segments') {
      const first = { type: 'thinking' as const, thinking: '第一段思考' }
      const second = { type: 'thinking' as const, thinking: '第二段思考' }
      const workRow = () => container.querySelector<HTMLElement>('[data-outline-work]')
      const thoughts = () => [...container.querySelectorAll<HTMLButtonElement>('button:not([data-turn-process-trigger])')]
        .filter((button) => /^(思考中|已思考)/.test(button.textContent ?? ''))
      for (const withTools of [false, true]) {
        const prefix: Message[] = withTools
          ? [sourceUser, { ...sourceRequest, content: sourceRequest.content.slice(0, 1) }, sourceResult]
          : [sourceUser]
        const show = async (
          content: typeof sourceRequest.content,
          type: string,
          contentIndex: number,
          durations: Record<string, number>
        ) => {
          await render(groupTurns([...prefix, {
            ...sourceRequest, timestamp: 4_000, stopReason: 'stop', content,
            streamEvent: { type, contentIndex }
          }], true, durations)[0])
          assert.equal(container.querySelectorAll('[data-outline-work]').length, 1)
        }
        await show([first], 'thinking_delta', 0, {})
        assert.equal(workRow()?.textContent, '思考中 · 第一段思考')
        assert.deepEqual(shimmerText(), ['第一段思考'])
        assert.equal(activeOrbState(), 'composing')
        await show([first], 'thinking_end', 0, { '4000:0': 15_000 })
        assert.equal(workRow()?.textContent, '已思考 15 秒 · 第一段思考')
        assert.deepEqual(shimmerText(), [])
        assert.equal(activeOrbState(), 'composing')
        await show([first, { type: 'thinking', thinking: '' }], 'thinking_start', 1, { '4000:0': 15_000 })
        assert.equal(activeOrbState(), 'composing')
        await show([first, second], 'thinking_delta', 1, { '4000:0': 15_000 })
        assert.deepEqual(shimmerText(), ['第一段思考 第二段思考'], 'elapsed time from the first piece cannot settle the second')
        assert.equal(activeOrbState(), 'composing')
        const durations = { '4000:0': 15_000, '4000:1': 13_000 }
        await show([first, second], 'thinking_end', 1, durations)
        assert.equal(workRow()?.textContent, '已思考 28 秒 · 第一段思考 第二段思考')
        assert.deepEqual(shimmerText(), [])
        assert.equal(activeOrbState(), 'composing')
        await show([first, second], 'thinking_end', 1, { '4000:0': 100, '4000:1': 100 })
        assert.equal(workRow()?.textContent, '已思考 1 秒 · 第一段思考 第二段思考', 'the duration floor applies once to the merged row')
        const invisible = { type: 'thinking' as const, thinking: '' }
        await show([first, second, invisible], 'thinking_start', 2, durations)
        assert.equal(activeOrbState(), 'composing', 'invisible thoughts still keep an active orb')
        await show([first, second, invisible], 'thinking_end', 2, durations)
        assert.equal(activeOrbState(), 'composing')
        const reasoning = [first, second, invisible, invisible]
        await show(reasoning, 'thinking_start', 3, durations)
        assert.equal(activeOrbState(), 'composing')
        await show([...reasoning, { type: 'text', text: '' }], 'text_start', 4, durations)
        assert.equal(activeOrbState(), 'composing')
        const content: typeof sourceRequest.content = [...reasoning, { type: 'text', text: '最终回答' }]
        await render(groupTurns([...prefix, {
          ...sourceRequest, timestamp: 4_000, stopReason: 'stop', content,
          streamEvent: { type: 'text_delta', contentIndex: 4 }
        }], true, durations)[0])
        assert.equal(processTrigger().getAttribute('aria-expanded'), 'false',
          'reasoning collapses immediately once final answer starts streaming')
        assert.equal(processTrigger().textContent, withTools ? '读取了 1 个文件' : '已思考 28 秒')
        assert.ok(container.textContent?.includes('最终回答'))
        assert.equal(activeOrb(), null)
        await render(groupTurns([...prefix, { ...sourceRequest, timestamp: 4_000, content }], false, durations)[0])
        assert.equal(processTrigger().textContent, withTools ? '读取了 1 个文件' : '已思考 28 秒')
        await act(async () => { await Bun.sleep(350); processTrigger().click() })
        assert.equal(container.textContent?.includes('read ×'), false, 'no intermediate ActivityGroup wrapper')
        if (withTools) {
          assert.ok(container.textContent?.includes('completed.ts'), 'tool rows are directly visible upon expanding')
        }
        assert.equal(thoughts().length, 1, 'the historical process keeps the same merged row')
        assert.equal(thoughts()[0].textContent, '已思考 28 秒 · 第一段思考 第二段思考')
        await act(async () => { thoughts()[0].click() })
        assert.equal(container.querySelector('pre')?.textContent, '第一段思考\n\n第二段思考')
        assert.deepEqual(shimmerText(), [])
        assert.equal(activeOrb(), null)
      }
    } else if (name === 'tools') {
      const process: ProcessItem[] = [
        { kind: 'tools', tools: [readTool('previous', true)] },
        { kind: 'text', text: '继续检查' },
        { kind: 'tools', tools: [readTool('done', true), readTool('pending'), readTool('current')] }
      ]
      await render(makeTurn({ process }))
      assert.equal(shimmerText().length, 1)
      assert.equal(activeOrbState(), 'solving')
      assert.ok(shimmerText()[0]?.includes('current.ts'))
      const shimmer = container.querySelector('.shimmer')!
      assert.equal(shimmer.classList.contains('shimmer-once'), false)
      assert.equal(shimmer.previousElementSibling?.textContent, '读取')
      assert.equal(shimmer.previousElementSibling?.classList.contains('shimmer'), false)
      assert.ok(shimmer.parentElement?.classList.contains('truncate'))
      assert.equal(container.querySelector('[data-outline-lead]'), null, 'post-tool text is never hoisted above work')
      const followUp = container.querySelector<HTMLElement>('[data-outline-followup]')!
      const workRows = container.querySelectorAll<HTMLElement>('[data-outline-work]')
      assert.equal(followUp.textContent?.trim(), '继续检查')
      assert.equal(workRows.length, 1, 'live outline renders only one fixed-height work row')
      assert.ok(workRows[0].compareDocumentPosition(followUp) & Node.DOCUMENT_POSITION_FOLLOWING, 'work stays above post-tool text')
      assert.equal(container.textContent?.includes('previous.ts'), false)
      assert.equal(container.textContent?.includes('done.ts'), false)
      await render(makeTurn({ process, errorMessage: 'request failed' }))
      assert.deepEqual(shimmerText(), [])
      assert.equal(activeOrb(), null)
      assert.ok(container.textContent?.includes('current.ts'))
    } else if (name === 'tool-wait') {
      const messages: Message[] = [sourceUser, sourceRequest]
      await render(groupTurns(messages, true)[0])
      assert.equal(activeOrbState(), 'solving')
      messages.push(sourceResult)
      await render(groupTurns(messages, true)[0])
      assert.equal(activeOrbState(), 'solving', 'post-tool model wait keeps the displayed tool orb instead of shaping')
      assert.deepEqual(shimmerText(), [], 'completed tools and their old trailing text stay settled')
      assert.ok(container.textContent?.includes('pre-tool text'))

      const nextAssistant = { ...sourceRequest, timestamp: 4_000, content: [] }
      await render(groupTurns([...messages, nextAssistant], true)[0])
      assert.equal(activeOrbState(), 'solving')
      await render(groupTurns([...messages, { ...nextAssistant, content: [{ type: 'thinking', thinking: 'new reasoning' }] }], true)[0])
      assert.equal(activeOrbState(), 'composing', 'new thinking switches orb to composing')
      await render(groupTurns([...messages, { ...nextAssistant, content: [{ type: 'text', text: 'new assistant output' }] }], true)[0])
      assert.equal(activeOrb(), null, 'new text pauses completed work orb')
      await render(groupTurns([...messages, { ...nextAssistant, content: [{ type: 'toolCall', id: 'next', name: 'web_search', arguments: { query: 'pig' } }] }], true)[0])
      assert.equal(activeOrbState(), 'solving', 'all tool calls unify on solving orb')

      const parallel: typeof sourceRequest = {
        ...sourceRequest,
        content: [
          { type: 'toolCall', id: 'slow', name: 'bash', arguments: { command: 'slow' } },
          { type: 'toolCall', id: 'fast', name: 'read', arguments: { path: '/project/fast.ts' } }
        ]
      }
      await render(groupTurns([sourceUser, parallel, { ...sourceResult, toolCallId: 'fast' }], true)[0])
      assert.equal(activeOrbState(), 'solving', 'another pending tool keeps its active solving orb')
      await render(groupTurns([...messages, { ...nextAssistant, errorMessage: 'aborted' }], true)[0])
      assert.equal(activeOrb(), null)
      await render(groupTurns(messages, false)[0])
      assert.equal(activeOrb(), null)
    } else if (name === 'retry-tool-wait') {
      const failed: typeof sourceRequest = {
        ...sourceRequest, stopReason: 'error', errorMessage: 'context length exceeded',
        content: [{ type: 'toolCall', id: 'reused', name: 'read', arguments: { path: '/project/failed.ts' } }]
      }
      const retried: typeof sourceRequest = {
        ...sourceRequest, timestamp: 4_000,
        content: [
          { type: 'toolCall', id: 'reused', name: 'read', arguments: { path: '/project/retry-slow.ts' } },
          { type: 'toolCall', id: 'fast', name: 'read', arguments: { path: '/project/retry-fast.ts' } },
          { type: 'text', text: 'retry trailing text' }
        ]
      }
      const compactions: Parameters<typeof groupTurns>[4] = [{
        id: 'k1', reason: 'threshold', startedAt: 2_500, endedAt: 3_500, afterMessageCount: 2,
        workMsBefore: 1_500, status: 'done', summary: 'preserved context', tokensBefore: 42
      }]
      const fast = { ...sourceResult, timestamp: 4_500, toolCallId: 'fast' }
      const messages: Message[] = [sourceUser, failed, retried, fast]
      await render(groupTurns(messages, true, {}, {}, compactions)[0])
      assert.equal(activeOrbState(), 'solving', 'the reused ID still belongs to a pending retry tool')

      messages.push({ ...sourceResult, timestamp: 5_000, toolCallId: 'reused' })
      await render(groupTurns(messages, true, {}, {}, compactions)[0])
      const orb = activeOrb()
      assert.equal(orb?.getAttribute('data-state'), 'solving')
      assert.deepEqual(shimmerText(), [])
      const priorTrigger = container.querySelector<HTMLButtonElement>('button[data-turn-process-trigger]')!
      assert.equal(priorTrigger.parentElement?.contains(orb), false, 'the failed attempt is not active')
      assert.ok(container.querySelector('[data-process-outline]')?.contains(orb), 'waiting belongs to the retry interval')
      if (priorTrigger.getAttribute('aria-expanded') === 'false') await act(async () => { priorTrigger.click() })
      assert.ok(container.textContent?.includes('failed.ts'), 'the unexecuted call remains visible as history')
      assert.deepEqual(shimmerText(), [], 'opening the failed attempt does not reactivate its calls')

      await render(groupTurns([...messages, { ...sourceRequest, timestamp: 6_000, content: [] }], true, {}, {}, compactions)[0])
      assert.equal(activeOrbState(), 'solving')
      for (const stopReason of ['error', 'aborted'] as const) {
        await render(groupTurns([
          sourceUser, { ...failed, errorMessage: undefined, stopReason }, ...messages.slice(2)
        ], true, {}, {}, compactions)[0])
        assert.equal(activeOrbState(), 'solving', `${stopReason} calls are unexecuted even without an error message`)
      }
      const healthy: typeof sourceRequest = {
        ...failed, errorMessage: undefined, stopReason: 'toolUse',
        content: [{ type: 'toolCall', id: 'prior-healthy', name: 'read', arguments: { path: '/project/prior-healthy.ts' } }]
      }
      await render(groupTurns([sourceUser, healthy, ...messages.slice(2)], true, {}, {}, compactions)[0])
      assert.equal(activeOrb(), null, 'compaction does not abandon unfinished healthy calls')
    } else if (name === 'compaction-wait') {
      const originalNow = Date.now
      const originalInterval = window.setInterval.bind(window)
      const originalClear = window.clearInterval.bind(window)
      const ticks = new Map<number, () => void>()
      let now = 10_000
      let timerId = 100_000
      Date.now = () => now
      window.setInterval = ((callback: () => void, delay: number) => {
        if (delay !== 200) return originalInterval(callback, delay)
        const id = ++timerId
        ticks.set(id, callback)
        return id
      }) as typeof window.setInterval
      window.clearInterval = ((id: number) => {
        if (!ticks.delete(id)) originalClear(id)
      }) as typeof window.clearInterval
      try {
        const measured = { ...sourceRequest, generation: {
          outputTokens: 20, durationMs: 500, measuredCalls: 1, totalCalls: 1, models: ['synthetic/synthetic']
        } }
        const messages = [sourceUser, measured, sourceResult]
        const running = {
          id: 'k1', reason: 'threshold' as const, startedAt: 5_000, afterMessageCount: messages.length,
          workMsBefore: 2_000, endedAt: null, status: 'running' as const
        }
        await render(groupTurns(messages, true, {}, {}, [running])[0])
        assert.equal(activeOrb(), null)
        assert.ok(container.textContent?.includes('正在压缩'))
        assert.equal(container.querySelectorAll('button[data-turn-process-trigger]').length, 1,
          'preceding work renders as a collapsed block while compaction runs')
        assert.equal(container.querySelectorAll('[data-slot="marker"][data-variant="separator"]').length, 1,
          'only the compaction landmark uses a separator')
        assert.equal(container.querySelector('[data-process-outline]'), null)
        const done = { ...running, endedAt: 7_000, status: 'done' as const, summary: 'preserved context', tokensBefore: 42 }
        await render(groupTurns(messages, true, {}, {}, [done])[0])
        const orb = activeOrb()
        assert.equal(orb?.getAttribute('data-state'), 'composing')
        const priorWork = container.querySelector<HTMLButtonElement>('button[data-turn-process-trigger]')!
        const compactionBtn = container.querySelector<HTMLButtonElement>('button[data-slot="marker"][data-variant="separator"]')!
        const postOutline = container.querySelector<HTMLElement>('[data-process-outline]')!
        assert.ok(priorWork && compactionBtn && postOutline, 'old work, compaction, and active post-compaction outline')
        assert.ok(orb && compactionBtn.compareDocumentPosition(orb) & Node.DOCUMENT_POSITION_FOLLOWING)
        assert.ok(postOutline.contains(orb), 'waiting belongs to the interval after compaction')

        const next = { ...sourceRequest, timestamp: 8_000, content: [{ type: 'text' as const, text: 'new assistant output' }] }
        await render(groupTurns([...messages, next], true, {}, {}, [done])[0])
        assert.equal(activeOrb(), null)
        assert.ok(container.querySelector('[data-process-outline]')?.textContent?.includes('new assistant output'))
        await render(groupTurns([...messages, next], false, {}, {}, [done])[0])
        assert.equal(activeOrb(), null)
      } finally {
        Date.now = originalNow
        window.setInterval = originalInterval
        window.clearInterval = originalClear
      }
    } else if (name === 'tool-live') {
      const { ToolRow } = await import('../src/renderer/src/components/turn/ToolDetails')
      let steps: ToolStep[] = [
        { id: 'first', name: 'task', args: { command: 'echo first' } },
        { id: 'second', name: 'task', args: { command: 'echo second' } }
      ]
      const update = (step: ToolStep, text: string): ToolStep => ({
        ...step, partialResult: { content: [{ type: 'text', text }] }
      })
      const finish = (step: ToolStep, text: string, isError = false): ToolStep => ({
        ...step,
        result: {
          role: 'toolResult', toolCallId: step.id, toolName: step.name,
          content: text ? [{ type: 'text', text }] : [], isError, timestamp: 3_000
        }
      })

      // Live TurnView keeps a single h-7 work row and lifts trailing text without shimmering settled steps.
      await render(makeTurn({ process: [{ kind: 'tools', tools: steps }] }))
      assert.equal(container.querySelectorAll('[data-outline-work]').length, 1)
      assert.equal(shimmerText().length, 1)

      const settledSteps = [finish(steps[0], 'Command aborted', true), finish(steps[1], '')]
      await render(makeTurn({ process: [{ kind: 'tools', tools: settledSteps }, { kind: 'text', text: '继续回答' }] }))
      assert.equal(container.querySelector('[data-outline-lead]'), null)
      assert.equal(container.querySelector('[data-outline-followup]')?.textContent?.trim(), '继续回答')
      assert.equal(container.querySelectorAll('[data-outline-work]').length, 1)
      assert.ok(
        container.querySelector('[data-outline-work]')!.compareDocumentPosition(
          container.querySelector('[data-outline-followup]')!
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
        'tool row never renders underneath the streaming reply'
      )
      assert.deepEqual(shimmerText(), [])

      // Direct ToolRow preserves open disclosures through snapshots, error results and completion.
      const rowHost = document.createElement('div')
      document.body.append(rowHost)
      const rowRoot = createRoot(rowHost)
      const renderRows = async (currentSteps: ToolStep[], activeIdx: number) => {
        await act(async () => {
          rowRoot.render(createElement('div', null,
            currentSteps.map((step, i) =>
              createElement(ToolRow, {
                key: step.id,
                step,
                active: i === activeIdx,
                live: !step.result
              })
            )
          ))
        })
      }
      const buttons = () => [...rowHost.querySelectorAll('button')].filter((button) => button.textContent?.includes('task'))
      try {
        await renderRows(steps, 1)
        const [first, second] = buttons()
        assert.equal(first.getAttribute('aria-expanded'), 'false')
        assert.equal(second.getAttribute('aria-expanded'), 'false')
        await act(async () => { first.click(); second.click() })
        assert.equal(first.getAttribute('aria-expanded'), 'true')
        assert.equal(second.getAttribute('aria-expanded'), 'true')
        assert.ok(rowHost.textContent?.includes('$ echo first'))
        assert.ok(rowHost.textContent?.includes('$ echo second'))

        steps = [update(steps[0], 'first output'), update(steps[1], 'second output')]
        await renderRows(steps, 1)
        steps = [update(steps[0], 'first output\nnext line'), steps[1]]
        await renderRows(steps, 1)
        assert.equal(buttons()[0], first)
        assert.equal(first.getAttribute('aria-expanded'), 'true')
        assert.equal(second.getAttribute('aria-expanded'), 'true')
        assert.equal([...rowHost.querySelectorAll('pre')].filter((element) => element.textContent === 'first output').length, 0)
        assert.ok(rowHost.textContent?.includes('first output\nnext line'))
        assert.ok(rowHost.textContent?.includes('second output'))

        steps = [finish(steps[0], 'Command aborted', true), steps[1]]
        await renderRows(steps, 1)
        assert.equal(buttons()[0], first)
        assert.equal(first.getAttribute('aria-expanded'), 'true')
        assert.ok(first.querySelector('.text-destructive'))
        assert.equal(first.querySelector('.shimmer'), null)
        assert.ok(rowHost.textContent?.includes('Command aborted'))
        assert.equal(rowHost.textContent?.includes('first output'), false)
        steps = [steps[0], finish(steps[1], '')]
        await renderRows(steps, -1)
        assert.equal(buttons()[0], first)
        assert.equal(buttons()[1], second)
        assert.equal(first.getAttribute('aria-expanded'), 'true')
        assert.equal(second.getAttribute('aria-expanded'), 'true')
        assert.equal(rowHost.textContent?.includes('second output'), false)
      } finally {
        await act(async () => { rowRoot.unmount() })
        rowHost.remove()
      }
    } else if (name === 'failure') {
      const running: ProcessItem = {
        kind: 'bash',
        message: {
          role: 'bashExecution',
          command: 'echo done',
          output: '',
          exitCode: undefined,
          cancelled: false,
          truncated: false,
          timestamp: 2_000
        }
      }
      await render(makeTurn({ process: [running] }))
      assert.equal(shimmerText().length, 1)
      assert.equal(activeOrbState(), 'solving')
      await render(makeTurn({ process: [{ ...running, message: { ...running.message, exitCode: 0 } }] }))
      assert.deepEqual(shimmerText(), [])
      assert.equal(activeOrb(), null)
      for (const cancelled of [false, true]) {
        const process: ProcessItem[] = [{
          kind: 'bash',
          message: {
            role: 'bashExecution',
            command: 'exit 1',
            output: 'failed',
            exitCode: cancelled ? undefined : 1,
            cancelled,
            truncated: false,
            timestamp: 2_000
          }
        }]
        await render(makeTurn({ process }))
        assert.deepEqual(shimmerText(), [])
        assert.equal(activeOrb(), null)
        assert.ok(container.querySelector('[data-outline-work] .text-destructive'))
      }
    } else if (name === 'finish') {
      const turn = makeTurn({ process: [{ kind: 'tools', tools: [readTool('current')] }] })
      await render(turn)
      assert.equal(container.querySelector('[data-variant="separator"]'), null, 'no top separator bar')
      assert.equal(container.querySelector('[data-turn-process-trigger]'), null, 'compact streaming has no top header')
      const liveRow = container.querySelector<HTMLElement>('[data-outline-work]')
      const content = container.querySelector<HTMLElement>('[data-slot="collapsible-content"]')!
      await act(async () => { await Bun.sleep(30) })
      await render({ ...turn, streaming: false })
      assert.equal(container.querySelector('[data-variant="separator"]'), null)
      assert.equal(processTrigger().getAttribute('aria-expanded'), 'false')
      assert.equal(processTrigger().textContent, '读取了 1 个文件')
      assert.equal(content.getAttribute('data-state'), 'closed')
      assert.equal(liveRow?.isConnected, false)
      assert.deepEqual(shimmerText(), [])
      assert.equal(activeOrb(), null)
      await render(turn)
      await act(async () => { await Bun.sleep(350) })
      assert.equal(container.querySelector('[data-turn-process-trigger]'), null)
      assert.equal(shimmerText().length, 1)
      await render({ ...turn, streaming: false })
      await act(async () => { await Bun.sleep(350) })
      assert.deepEqual(shimmerText(), [])
      assert.equal(container.textContent?.includes('正在使用工具'), false)
      await act(async () => { processTrigger().click() })
      assert.equal(processTrigger().getAttribute('aria-expanded'), 'true')
      assert.ok(bottomCollapse())
      assert.deepEqual(shimmerText(), [])
    } else if (name === 'command-continuation') {
      const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
      const { emptyRuntime } = await import('../src/renderer/src/stores/sessions/runtime')
      useSessionsStore.setState({
        activeTabId: 'repair',
        openTabs: [{ id: 'repair', cwd: '/project', title: 'repair', kind: 'project', loadState: 'ready' }],
        runtime: { repair: emptyRuntime() }
      })
      const actions = useSessionsStore.getState()
      const ticks = new Map<number, () => void>()
      const originalNow = Date.now
      const originalInterval = window.setInterval.bind(window)
      const originalClear = window.clearInterval.bind(window)
      let now = 10_000
      let timerId = 100_000
      Date.now = () => now
      window.setInterval = ((callback: () => void, delay: number) => {
        if (delay !== 200) return originalInterval(callback, delay)
        const id = ++timerId
        ticks.set(id, callback)
        return id
      }) as typeof window.setInterval
      window.clearInterval = ((id: number) => {
        if (!ticks.delete(id)) originalClear(id)
      }) as typeof window.clearInterval
      try {
        const command = { role: 'user' as const, content: '/end-review', timestamp: now }
        const revision = useSessionsStore.getState().runtime.repair.agentRunRevision
        actions.beginPrompt('repair', command)
        actions.setStreaming('repair', true)
        function LiveTurn() {
          const state = useSessionsStore((s) => s.runtime.repair)
          const [turn] = groupTurns(state.liveMessages, state.isStreaming, state.thinkingDurations, state.toolUpdates)
          return turn ? createElement(TurnView, { turn: { ...turn, id: 'live:repair', workedMs: state.streamElapsedMs ?? undefined } }) : null
        }
        await act(async () => {
          root.render(createElement(TooltipProvider, null, createElement(LiveTurn)))
        })
        await act(async () => {
          actions.rollbackPrompt('repair', command, revision)
          actions.appendLiveMessage('repair', { role: 'user', content: 'Implement findings', timestamp: now })
          actions.appendLiveMessage('repair', { role: 'assistant', timestamp: now, content: [{ type: 'thinking', thinking: 'Planning the repair' }] } as Parameters<typeof actions.appendLiveMessage>[1])
        })
        assert.equal(ticks.size, 0, 'no top elapsed separator timer runs while streaming')
        assert.equal(container.querySelector('[data-variant="separator"]'), null)
        assert.equal(container.querySelector('[data-outline-work]')?.textContent, '思考中 · Planning the repair')
        assert.deepEqual(shimmerText(), ['Planning the repair'])
        // Expandable during streaming, and collapsible from the bottom button.
        await act(async () => { container.querySelector<HTMLButtonElement>('[data-outline-work]')!.click() })
        assert.equal(processTrigger().getAttribute('aria-expanded'), 'true')
        assert.ok(bottomCollapse())
        await act(async () => { bottomCollapse()!.click() })
        assert.equal(container.querySelector('[data-turn-process-trigger]'), null)
        now += 4_400
        await act(async () => {
          actions.appendLiveMessage('repair', { role: 'assistant', timestamp: now, content: [{ type: 'text', text: 'Repair applied.' }] } as Parameters<typeof actions.appendLiveMessage>[1])
          actions.setStreaming('repair', false)
        })
        assert.deepEqual(shimmerText(), [])
        assert.equal(processTrigger().getAttribute('aria-expanded'), 'false')
        const footer = container.querySelector<HTMLElement>('[data-slot="assistant-message-footer"]')!
        const worked = footer.querySelector<HTMLElement>(':scope > span')!
        assert.equal(worked.textContent, '耗时 4 秒')
        assert.ok(footer.classList.contains('flex-wrap') && footer.classList.contains('min-h-7') && !footer.classList.contains('h-7'), 'narrow footers wrap instead of overflowing a fixed row height')
        assert.ok(worked.classList.contains('shrink-0') && worked.classList.contains('whitespace-nowrap'), 'worked duration stays single-line in narrow split panes')
      } finally {
        Date.now = originalNow
        window.setInterval = originalInterval
        window.clearInterval = originalClear
      }
    } else if (name === 'compaction') {
      const process: ProcessItem[] = [
        { kind: 'tools', tools: [readTool('done', true)] },
        { kind: 'compaction', text: '- 保留这条记忆', tokensBefore: 523_400, afterAnswer: false, workMsBefore: 0, durationMs: 0 }
      ]
      await render(makeTurn({ process, streaming: false }))
      assert.equal(container.querySelectorAll('button[data-turn-process-trigger]').length, 1)
      const markers = [...container.querySelectorAll<HTMLButtonElement>('button[data-slot="marker"][data-variant="separator"]')]
      assert.equal(markers.length, 1)
      const compaction = markers[0]
      assert.equal(compaction.getAttribute('aria-expanded'), 'false')
      assert.ok(compaction.textContent?.includes('上下文已压缩'))
      assert.ok(compaction.textContent?.includes('压缩前 523.4k tokens'))
      assert.equal(container.textContent?.includes('保留这条记忆'), false)
      await act(async () => { compaction.click(); await Bun.sleep(0) })
      assert.equal(compaction.getAttribute('aria-expanded'), 'true')
      assert.ok(container.textContent?.includes('保留这条记忆'))
      assert.equal(compaction.classList.contains('aria-expanded:bg-transparent'), true)
      assert.equal(compaction.classList.contains('solid:aria-expanded:bg-transparent'), true)
      assert.equal(compaction.classList.contains('solid:aria-expanded:bg-muted'), false)
      const box = [...container.querySelectorAll('li')]
        .find((element) => element.textContent === '保留这条记忆')
        ?.closest('[data-slot="collapsible-content"]')?.firstElementChild
      assert.ok(box)
      assert.deepEqual([...box.classList].filter((name) => name.startsWith('bg-')), [])
      // A turn that carries nothing but a compaction has no work block to head.
      await render(makeTurn({
        process: [{ kind: 'compaction', text: '只有压缩', tokensBefore: 1, afterAnswer: false, workMsBefore: 0, durationMs: 0 }],
        streaming: false,
        hasProcess: false
      }))
      assert.equal(container.textContent?.includes('耗时'), false)
      assert.ok(container.textContent?.includes('上下文已压缩'))
      // A completed compaction does not settle the run: an otherwise empty turn still waits for model output.
      await render(makeTurn({
        process: [{ kind: 'compaction', text: '已整理上下文', tokensBefore: 1, afterAnswer: false, workMsBefore: 0, durationMs: 0 }],
        streaming: true,
        waitingForModel: true
      }))
      assert.equal(activeOrbState(), 'composing')
      // A compaction that arrived after the answer reads below it, not above the work.
      await render(makeTurn({
        process: [
          { kind: 'tools', tools: [readTool('before', true)] },
          { kind: 'compaction', text: '尾压缩', tokensBefore: 999, afterAnswer: true, workMsBefore: 0, durationMs: 0 }
        ],
        answer: [{ type: 'text', text: '回答正文' }],
        streaming: false
      }))
      const text = container.textContent ?? ''
      assert.ok(text.indexOf('回答正文') < text.indexOf('上下文已压缩'), text)
      assert.equal(container.textContent?.includes('尾压缩'), false)
      const trailing = [...container.querySelectorAll<HTMLButtonElement>('button[data-slot="marker"][data-variant="separator"]')].pop()
      assert.ok(trailing)
      assert.equal(trailing.closest('[data-slot="collapsible-content"]'), null)
      await act(async () => { trailing.click(); await Bun.sleep(0) })
      assert.ok(container.textContent?.includes('尾压缩'))
      // A loaded process carries the landmarks in position, so the projection's copies are dropped
      // instead of rendering every compaction twice.
      await render(makeTurn({
        process: [
          { kind: 'tools', tools: [readTool('loaded', true)] },
          { kind: 'compaction', text: '流内压缩', tokensBefore: 42, afterAnswer: false, workMsBefore: 0, durationMs: 0 }
        ],
        compactions: [
          { kind: 'compaction', text: '投影压缩', tokensBefore: 42, afterAnswer: false, workMsBefore: 0, durationMs: 0 }
        ],
        streaming: false
      }))
      const notices = [...container.querySelectorAll<HTMLButtonElement>('button[data-slot="marker"][data-variant="separator"]')]
      assert.equal(container.querySelectorAll('button[data-turn-process-trigger]').length, 1)
      assert.equal(notices.length, 1, 'only one landmark, not the projection copy too')
      await act(async () => { notices[0].click(); await Bun.sleep(0) })
      assert.ok(container.textContent?.includes('流内压缩'))
      assert.equal(container.textContent?.includes('投影压缩'), false)
      await act(async () => { notices[0].click(); await Bun.sleep(0) })
      // A process that carries no landmark of its own is a partial one: it must not swallow the
      // projection's copy, or a turn whose work was read from a stream without the compaction loses
      // the marker entirely.
      await render(makeTurn({
        process: [{ kind: 'text', text: '读到的过程' }],
        compactions: [
          { kind: 'compaction', text: '投影压缩', tokensBefore: 42, afterAnswer: false, workMsBefore: 0, durationMs: 0 }
        ],
        streaming: false
      }))
      const partial = [...container.querySelectorAll<HTMLButtonElement>('button[data-slot="marker"][data-variant="separator"]')]
      assert.equal(container.querySelectorAll('button[data-turn-process-trigger]').length, 1)
      assert.equal(partial.length, 1, 'the projection landmark stays visible alongside the work trigger')
      await act(async () => { partial[0].click(); await Bun.sleep(0) })
      assert.ok(container.textContent?.includes('投影压缩'))
    } else if (name === 'branch-summary') {
      const { displayTurnsFromEntries, turnMessagesFromEntries } = await import('../src/main/pi/session-display-model')
      const { toTurn } = await import('../src/renderer/src/chat/display-turns')
      const message = (id: string, value: Message) => ({
        type: 'message', id, parentId: null, timestamp: new Date(value.timestamp).toISOString(), message: value
      })
      const handoff = {
        type: 'branch_summary', id: 'handoff', parentId: null, timestamp: new Date(4_000).toISOString(),
        summary: '## Review findings\n\nFix the return race.', fromId: 'review'
      }
      const entries = [
        message('user', sourceUser), message('request', sourceRequest), message('result', sourceResult),
        message('answer', { ...sourceRequest, timestamp: 3_000, content: [{ type: 'text', text: '最后回答' }] }),
        handoff
      ] as unknown as Parameters<typeof displayTurnsFromEntries>[1]
      const [display] = displayTurnsFromEntries('session', entries)
      const canonical = buildTurn(turnMessagesFromEntries(entries, display.id) as Message[], false)
      const process = canonical.process
      const requested: string[] = []
      const load = async (id: string) => {
        requested.push(id)
        root.render(createElement(TooltipProvider, null, createElement(TurnView, { turn: toTurn(display, process), onNeedProcess: load })))
      }
      const workHeaders = () => [...container.querySelectorAll<HTMLButtonElement>('button[data-turn-process-trigger]')]
      const summaryHeaders = () => [...container.querySelectorAll<HTMLButtonElement>('button[data-slot="marker"]')]
        .filter((button) => button.textContent?.includes('分支摘要'))
      await render(canonical)
      assert.equal(summaryHeaders().length, 1, 'a message-built turn also has a standalone summary')
      await render(toTurn(display, []), load)
      assert.equal(workHeaders().length, 1)
      const work = workHeaders()[0]
      assert.equal(work.getAttribute('aria-expanded'), 'false')
      assert.equal(summaryHeaders().length, 1, 'the summary is visible before process loading')
      const summary = summaryHeaders()[0]
      assert.equal(summary.closest('[data-slot="collapsible-content"]'), null)
      assert.equal(summary.classList.contains('solid:aria-expanded:bg-transparent'), true)
      assert.equal(summary.classList.contains('solid:aria-expanded:bg-muted'), false)
      assert.ok(container.textContent!.indexOf('最后回答') < container.textContent!.indexOf('分支摘要'))
      assert.equal(container.textContent?.includes('Fix the return race.'), false)
      await act(async () => { summary.click(); await Bun.sleep(0) })
      assert.equal(container.querySelector('h2')?.textContent, 'Review findings')
      assert.ok(container.textContent?.includes('Fix the return race.'))
      assert.equal(work.getAttribute('aria-expanded'), 'false')
      assert.deepEqual(requested, [], 'opening the summary does not load tool history')
      await act(async () => { work.click(); await Bun.sleep(0) })
      assert.deepEqual(requested, [display.id])
      assert.equal(summaryHeaders().length, 1, 'loading the process does not duplicate the summary')
      assert.equal(summaryHeaders()[0], summary)
      assert.equal(summary.getAttribute('aria-expanded'), 'true')
      const workBody = document.getElementById(work.getAttribute('aria-controls')!)!
      assert.ok(workBody.textContent?.trim())
      assert.equal(workBody.textContent?.includes('分支摘要'), false)
      await act(async () => { work.click(); await Bun.sleep(0) })
      assert.ok(container.textContent?.includes('Fix the return race.'))
      const [summaryOnly] = displayTurnsFromEntries('session', [handoff] as unknown as Parameters<typeof displayTurnsFromEntries>[1])
      await render(toTurn(summaryOnly, []), load)
      assert.equal(workHeaders().length, 0, 'a summary alone has no fake work disclosure')
      assert.equal(summaryHeaders().length, 1)
      assert.deepEqual(requested, [display.id])
    } else if (name === 'summary-order') {
      const { displayTurnsFromEntries, turnMessagesFromEntries } = await import('../src/main/pi/session-display-model')
      const { toTurn } = await import('../src/renderer/src/chat/display-turns')
      const message = (id: string, value: Message) => ({
        type: 'message', id, parentId: null, timestamp: new Date(value.timestamp).toISOString(), message: value
      })
      const answer = message('answer', { ...sourceRequest, timestamp: 3_000, content: [{ type: 'text', text: '回答正文' }] })
      // Equal timestamps ensure ordering comes from the source stream, not a timestamp sort.
      const branch = (id: string) => ({
        type: 'branch_summary', id, parentId: null, timestamp: new Date(4_000).toISOString(), summary: id, fromId: 'review'
      })
      const compact = (id: string) => ({
        type: 'compaction', id, parentId: null, timestamp: new Date(4_000).toISOString(), summary: id, tokensBefore: 42
      })
      for (const resumed of [false, true]) {
        for (const notes of [
          [branch('branch-1')],
          [branch('branch-1'), compact('compact-1'), branch('branch-2'), compact('compact-2')],
          [compact('compact-1'), branch('branch-1'), compact('compact-2'), branch('branch-2')]
        ]) {
          const entries = [
            message('user', sourceUser), answer, ...notes,
            ...(resumed ? [message('resumed', { ...sourceRequest, timestamp: 5_000, content: [{ type: 'text', text: '后续回答' }] })] : [])
          ] as unknown as Parameters<typeof displayTurnsFromEntries>[1]
          const [display] = displayTurnsFromEntries('session', entries)
          const canonical = buildTurn(turnMessagesFromEntries(entries, display.id) as Message[], false)
          const expectedSummaries = notes.flatMap((note, index) => note.type === 'branch_summary' ? [{
            text: note.summary, afterAnswer: !resumed,
            compactionsBefore: notes.slice(0, index).filter((before) => before.type === 'compaction').length
          }] : [])
          assert.deepEqual(display.branchSummaries, expectedSummaries)
          assert.deepEqual(canonical.branchSummaries, expectedSummaries)
          const expected = notes.map((note) => note.type === 'branch_summary' ? '分支摘要' : '上下文已压缩')
          for (const turn of [toTurn(display, []), toTurn(display, canonical.process), canonical]) {
            await render(turn)
            const markers = [...container.querySelectorAll<HTMLButtonElement>('button[data-slot="marker"]')]
            assert.deepEqual(markers.map((button) => button.textContent?.startsWith('分支摘要') ? '分支摘要' : '上下文已压缩'), expected)
            const text = container.textContent!
            if (resumed) assert.ok(text.indexOf('后续回答') > text.lastIndexOf(expected.at(-1)!))
            else assert.ok(text.indexOf('回答正文') < text.indexOf(expected[0]))
            assert.ok(markers.every((button) => button.closest('[data-slot="collapsible-content"]') === null))
            if (resumed && turn.process.length > 0) {
              const work = container.querySelector<HTMLButtonElement>('button[data-turn-process-trigger]')!
              assert.ok(work)
              if (work.getAttribute('aria-expanded') === 'false') await act(async () => { work.click(); await Bun.sleep(0) })
              const body = document.getElementById(work.getAttribute('aria-controls')!)!
              assert.ok(body.textContent?.includes('回答正文'), 'loading history preserves the earlier reply')
              assert.equal(body.textContent?.includes('后续回答'), false)
            }
          }
        }
      }
    } else if (name === 'compaction-unloaded' || name === 'compaction-retry-text') {
      const retryText = name === 'compaction-retry-text'
      const { displayTurnsFromEntries, turnMessagesFromEntries } = await import('../src/main/pi/session-display-model')
      const { toTurn } = await import('../src/renderer/src/chat/display-turns')
      const message = (id: string, time: number, value: Record<string, unknown>) => ({
        type: 'message', id, parentId: null, timestamp: new Date(time).toISOString(), message: { timestamp: time, ...value }
      })
      const call = (id: string) => ({ type: 'toolCall', id, name: 'read', arguments: { path: `/project/${id}.ts` } })
      const result = (id: string) => ({ role: 'toolResult', toolCallId: id, toolName: 'read', content: [{ type: 'text', text: 'file contents' }], isError: false })
      const entries = [
        message('user', 1_000, { role: 'user', content: 'question' }),
        message('a1', 2_000, { role: 'assistant', content: [call('before')] }),
        message('r1', 2_000, result('before')),
        { type: 'compaction', id: 'k1', parentId: null, timestamp: new Date(3_000).toISOString(), summary: '已落盘的压缩', tokensBefore: 42 },
        ...(retryText ? [
          message('a2', 4_000, { role: 'assistant', content: [{ type: 'text', text: '不完整的回答' }], errorMessage: 'overloaded' }),
          message('a3', 6_000, { role: 'assistant', content: [{ type: 'text', text: '最后回答' }] })
        ] : [
          message('a2', 4_000, { role: 'assistant', content: [call('after')] }),
          message('r2', 4_500, result('after')),
          message('a3', 6_000, { role: 'assistant', content: [{ type: 'text', text: '最后回答' }] })
        ])
      ] as unknown as Parameters<typeof displayTurnsFromEntries>[1]
      const [display] = displayTurnsFromEntries('session', entries)
      const process = buildTurn(turnMessagesFromEntries(entries, display.id) as Parameters<typeof buildTurn>[0], false).process
      const unloaded = () => toTurn(display, [])
      const requested: string[] = []
      const load = async (id: string) => {
        requested.push(id)
        root.render(createElement(
          TooltipProvider,
          null,
          createElement(TurnView, { turn: toTurn(display, process), onNeedProcess: load })
        ))
      }
      const headers = () => [...container.querySelectorAll<HTMLButtonElement>('button[data-turn-process-trigger]')]
      const assertUnloaded = () => {
        assert.deepEqual(
          headers().map((button) => button.textContent),
          retryText ? ['读取了 1 个文件'] : ['读取了 1 个文件', '读取了 1 个文件']
        )
        assert.ok(headers().every((button) => button.getAttribute('aria-expanded') === 'false'))
        assert.ok(container.textContent?.includes('上下文已压缩'))
        assert.ok(container.textContent?.includes('最后回答'))
      }
      await render({ ...toTurn(display, process), streaming: true })
      await render(unloaded(), load)
      assertUnloaded()
      assert.deepEqual(requested, [])
      // Opening the last work block first must keep its header and reveal a nonempty body.
      const original = headers()
      const target = original.length - 1
      await act(async () => { original[target].click(); await Bun.sleep(0) })
      assert.deepEqual(requested, [display.id])
      assert.equal(headers().length, original.length)
      assert.ok(headers().every((button, index) => button === original[index]))
      assert.deepEqual(headers().map((button) => button.getAttribute('aria-expanded')), original.map((_, index) => index === target ? 'true' : 'false'))
      const body = document.getElementById(original[target].getAttribute('aria-controls')!)
      assert.ok(body?.textContent?.trim())
      if (original.length > 1) {
        await act(async () => { original[0].click(); await Bun.sleep(0) })
        assert.deepEqual(headers().map((button) => button.getAttribute('aria-expanded')), ['true', 'true'])
        await act(async () => { original[0].click(); await Bun.sleep(0) })
        assert.deepEqual(headers().map((button) => button.getAttribute('aria-expanded')), ['false', 'true'])
      }
      assert.equal(requested.length, 1)
      // Reopening starts with no cached process, but the summary still has the complete layout.
      await act(async () => { root.render(null) })
      await render(unloaded(), load)
      assertUnloaded()
      assert.equal(requested.length, 1)
    } else if (name === 'compaction-empty-blocks') {
      const compaction = (workMsBefore: number) => ({ kind: 'compaction' as const, text: '压缩', tokensBefore: 42, afterAnswer: false, workMsBefore, durationMs: 1_000 })
      const blockRows = () => [...container.querySelectorAll<HTMLButtonElement>('button[data-turn-process-trigger], button[data-slot="marker"][data-variant="separator"]')]
      await render(makeTurn({ streaming: false, hasProcess: true, workBlocks: [true, false], compactions: [compaction(1_000)] }))
      assert.deepEqual(blockRows().map((button) => button.hasAttribute('data-turn-process-trigger')), [true, false])
      const landmarks = [compaction(0), compaction(1_000)]
      const turn = makeTurn({
        streaming: false,
        hasProcess: true,
        workBlocks: [false, false, true],
        compactions: landmarks,
        answer: [{ type: 'text', text: 'done' }],
        endedAt: 9_000
      })
      await render(turn)
      assert.deepEqual(blockRows().map((button) => button.hasAttribute('data-turn-process-trigger')), [false, false, true])
      assert.equal(container.querySelector('[data-slot="assistant-message-footer"] > span')?.textContent, '耗时 6 秒')
      await render({ ...turn, process: [...landmarks, { kind: 'tools', tools: [readTool('after', true)] }] })
      assert.equal(container.querySelector('[data-slot="assistant-message-footer"] > span')?.textContent, '耗时 6 秒')
      await render(makeTurn({ streaming: false, hasProcess: false, workBlocks: [false], compactions: [{ ...compaction(0), afterAnswer: true }] }))
      assert.equal(blockRows().length, 1)
      assert.equal(container.querySelector('button[data-turn-process-trigger]'), null)
    } else if (name === 'compaction-ids') {
      await render(makeTurn({
        streaming: true,
        process: [
          { kind: 'tools', tools: [readTool('first', true)] },
          { kind: 'compaction', text: '中间压缩', tokensBefore: 42, afterAnswer: false, workMsBefore: 0, durationMs: 0 },
          { kind: 'tools', tools: [readTool('second', true)] }
        ]
      }))
      await act(async () => { processTrigger().click() })
      const ids = [...container.querySelectorAll<HTMLElement>('[id]')].map((element) => element.id)
      assert.equal(new Set(ids).size, ids.length, ids.join(','))
      const controls = processTrigger().getAttribute('aria-controls')
      assert.ok(controls)
      assert.equal(document.querySelectorAll(`[id="${controls}"]`).length, 1)
    } else if (name === 'compaction-live') {
      const running = {
        kind: 'compaction' as const,
        text: '',
        tokensBefore: 0,
        afterAnswer: false,
        workMsBefore: 2_000,
        durationMs: 0,
        live: {
          id: 'k1', reason: 'threshold' as const, startedAt: Date.now() - 3_000, afterMessageCount: 0, workMsBefore: 2_000,
          endedAt: null, status: 'running' as const
        }
      }
      await render(makeTurn({
        process: [{ kind: 'tools', tools: [readTool('before', true)] }, running]
      }))
      const headers = () => [...container.querySelectorAll<HTMLButtonElement>('button[data-turn-process-trigger]')]
      assert.equal(headers().length, 1, 'the work before the summary has a collapsed trigger of its own')
      assert.deepEqual(shimmerText(), ['上下文接近上限，正在压缩'])
      assert.equal(container.querySelectorAll('button[data-slot="marker"]').length, 0, 'a summary in progress has nothing to open')
      const row = container.querySelector<HTMLElement>('[data-slot="marker"][data-variant="separator"]:not(button)')
      assert.ok(row?.textContent?.includes('上下文接近上限，正在压缩'), row?.textContent ?? '')
      assert.ok(row?.textContent?.includes('3 秒'), `the summary counts its own time: ${row?.textContent}`)

      const done = {
        ...running,
        text: '- 保留这条记忆',
        tokensBefore: 523_400,
        durationMs: 1_000,
        live: {
          ...running.live, endedAt: 3_000, status: 'done' as const,
          summary: '- 保留这条记忆', tokensBefore: 523_400
        }
      }
      await render(makeTurn({
        process: [
          { kind: 'tools', tools: [readTool('before', true)] },
          done,
          { kind: 'tools', tools: [readTool('after', true)] }
        ],
        answer: [{ type: 'text', text: 'done' }],
        workedMs: 5_000,
        streaming: false
      }))
      assert.deepEqual(shimmerText(), [])
      assert.equal(container.querySelector('[data-slot="assistant-message-footer"] > span')?.textContent, '耗时 4 秒')
      const [first, second] = headers()
      assert.equal(first.getAttribute('aria-expanded'), 'false')
      assert.equal(second.getAttribute('aria-expanded'), 'false')
      await act(async () => { second.click(); await Bun.sleep(0) })
      assert.equal(second.getAttribute('aria-expanded'), 'true')
      assert.equal(first.getAttribute('aria-expanded'), 'false', 'each block opens on its own')
      await act(async () => { first.click(); await Bun.sleep(0) })
      assert.equal(first.getAttribute('aria-expanded'), 'true')
      assert.equal(second.getAttribute('aria-expanded'), 'true')
      // The landmark between them stays a landmark: it opens the summary, not the work.
      const notice = [...container.querySelectorAll<HTMLButtonElement>('button[data-slot="marker"]')]
        .find((button) => button.textContent?.includes('上下文已压缩'))
      assert.ok(notice)
      assert.equal(container.textContent?.includes('保留这条记忆'), false)
      await act(async () => { notice!.click(); await Bun.sleep(0) })
      assert.ok(container.textContent?.includes('保留这条记忆'))
    } else if (name === 'tps') {
      const generation = (
        outputTokens: number, durationMs: number, models = ['synthetic/synthetic'], measuredCalls = 1, totalCalls = 1
      ) => ({ outputTokens, durationMs, models, measuredCalls, totalCalls })
      const usage = { input: 50, output: 40, cacheRead: 0, cacheWrite: 0, total: 90, calls: 3 }
      const first = { ...sourceRequest, generation: generation(10, 500) }
      const second = {
        ...sourceRequest,
        timestamp: 2_500,
        stopReason: 'stop' as const,
        generation: generation(30, 500)
      }
      const skipped = { ...sourceRequest, timestamp: 2_100, content: [], generation: generation(0, 0, [], 0, 1) }
      const turn = buildTurn([sourceUser, first, sourceResult, skipped, second], false)
      assert.deepEqual(turn.generation, generation(40, 1_000, ['synthetic/synthetic'], 2, 3))

      const openUsagePopover = async (label = '用量') => {
        const usageBtn = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
        await act(async () => {
          usageBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
          usageBtn.click()
          await Bun.sleep(0)
        })
        const content = document.querySelector('[data-slot="popover-content"]')!.textContent ?? ''
        await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
        return content
      }

      await render({ ...turn, id: 'tps', usage, workedMs: 3_000 })
      assert.equal(container.querySelector('[data-variant="separator"]'), null, 'no top separator bar for timing/tps')
      assert.equal(container.querySelector('[data-slot="assistant-message-footer"]')?.textContent?.includes('tok/s'), false)
      const popoverText = await openUsagePopover()
      assert.ok(popoverText.includes('Token/秒40.0'), popoverText)

      const mixed = buildTurn([
        sourceUser,
        { ...first, generation: generation(10, 500, ['a/one']) },
        sourceResult,
        skipped,
        { ...second, generation: generation(30, 500, ['b/two']) }
      ], false)
      assert.deepEqual(mixed.generation, generation(40, 1_000, ['a/one', 'b/two'], 2, 3))

      for (const [outputTokens, durationMs, expectedSpeed] of [
        [7, 500, null],
        [20, 99, null],
        [3441, 1, null],
        [5001, 500, null],
        [1001, 100, null],
        [Infinity, 500, null],
        [20, 100, '200.0'],
        [400, 200, '2000.0'],
        [1000, 100, '10000.0']
      ] as const) {
        await render(makeTurn({
          process: [{ kind: 'tools', tools: [readTool('sample', true)] }],
          answer: [{ type: 'text', text: 'sample answer' }],
          usage,
          streaming: false,
          workedMs: 1_000,
          generation: generation(outputTokens, durationMs)
        }))
        const details = await openUsagePopover()
        assert.equal(details.includes('Token/秒'), expectedSpeed !== null)
        if (expectedSpeed !== null) assert.ok(details.includes(`Token/秒${expectedSpeed}`), details)
      }

      await render(makeTurn({
        answer: [{ type: 'text', text: 'buffered answer' }],
        usage,
        streaming: false,
        generation: generation(0, 0, [], 0, 1)
      }))
      assert.equal(container.querySelector('[data-slot="marker"][data-variant="separator"]'), null)
      assert.equal((await openUsagePopover()).includes('Token/秒'), false)

      await act(async () => { useSettingsStore.setState({ localeSetting: 'en', locale: 'en' }) })
      await render({ ...turn, id: 'tps-en', usage, workedMs: 3_000 })
      assert.ok((await openUsagePopover('Usage')).includes('Tokens/sec40.0'))

      await render({ ...turn, id: 'ext-no-calls', usage: { ...usage, calls: 0 }, workedMs: 3_000 })
      const externalUsageText = await openUsagePopover('Usage')
      assert.ok(externalUsageText.includes('Total'), externalUsageText)
      assert.equal(externalUsageText.includes('Calls'), false, externalUsageText)
    } else if (name === 'user-timestamp') {
      const timestamp = new Date(2026, 8, 28, 22, 57, 11).getTime()
      await render(makeTurn({
        id: 'user-entry',
        user: { role: 'user', content: '再来', timestamp },
        streaming: false
      }), undefined, 'session-one')
      const time = container.querySelector<HTMLElement>('time')!
      assert.equal(time.textContent, '22:57')
      assert.equal(time.tabIndex, 0)
      assert.equal(time.getAttribute('datetime'), new Date(timestamp).toISOString())
      await act(async () => { time.focus(); await Bun.sleep(0) })
      const tooltip = () => document.querySelector('[role="tooltip"]')!
      assert.match(tooltip().textContent ?? '', /^2026年9月28日\s*星期一 22:57:11$/)
      assert.equal(time.getAttribute('aria-label'), tooltip().textContent)
      assert.equal(tooltip().closest('[data-slot="tooltip-content"]')?.getAttribute('data-side'), 'top')
      await act(async () => { useSettingsStore.setState({ localeSetting: 'en', locale: 'en' }) })
      assert.equal(time.textContent, '22:57')
      assert.equal(tooltip().textContent, 'Monday, September 28, 2026 at 22:57:11')
    } else if (name === 'user-actions') {
      const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
      const forks: Array<[string, string]> = []
      const retries: Array<[string, string]> = []
      const edits: unknown[] = []
      let releaseFork!: () => void
      const pendingFork = new Promise<void>((resolve) => { releaseFork = resolve })
      useSessionsStore.setState({
        forkSession: async (sessionId, userEntryId) => {
          forks.push([sessionId, userEntryId])
          await pendingFork
        },
        retryUserMessage: async (sessionId, userEntryId) => { retries.push([sessionId, userEntryId]) },
        viewBranch: async (...args) => { edits.push(args); return true }
      })
      let copied = ''
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (text: string) => { copied = text } },
        configurable: true
      })
      await render(makeTurn({
        id: 'user-entry',
        user: { role: 'user', content: '**需要复制和分支**', timestamp: 1_000 },
        streaming: false
      }), undefined, 'session-one')
      const copy = container.querySelector<HTMLButtonElement>('button[aria-label="复制"]')!
      const toolbar = container.querySelector('[data-slot="user-message-actions"]')!
      const retry = toolbar.querySelector<HTMLButtonElement>('button[aria-label="重新生成"]')!
      const edit = toolbar.querySelector<HTMLButtonElement>('button[aria-label="编辑"]')!
      const more = toolbar.querySelector<HTMLButtonElement>('button[aria-label="更多操作"]')!
      assert.deepEqual([...toolbar.querySelectorAll('button')].map((button) => button.getAttribute('aria-label')),
        ['复制', '重新生成', '编辑', '更多操作'])
      assert.equal(toolbar.querySelector('time')?.getAttribute('datetime'), new Date(1_000).toISOString())
      assert.ok(toolbar.className.includes('group-hover/user-message:opacity-100'))
      const messageRow = toolbar.closest('[data-turn-user]')!
      assert.ok(messageRow.classList.contains('group/user-message'))
      assert.ok(messageRow.classList.contains('w-full'), 'the hover group covers the full row, including blank space left of the bubble')
      assert.equal(toolbar.closest('[data-slot="message-content"]')?.classList.contains('group/user-message'), false)
      await act(async () => { copy.click() })
      assert.equal(copied, '**需要复制和分支**')
      assert.ok(container.querySelector('button[aria-label="已复制"]'))
      await act(async () => { retry.click() })
      assert.deepEqual(retries, [['session-one', 'user-entry']])
      await act(async () => { edit.click() })
      assert.deepEqual(edits, [['session-one', 'user-entry', { restoreUserInput: true }]])
      async function openMenu() {
        await act(async () => {
          more.focus()
          more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
          await Bun.sleep(0)
        })
      }
      await openMenu()
      const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      assert.deepEqual(items.map((item) => item.textContent), ['复制为 Markdown', '复制为纯文本', '创建分支'])
      assert.ok(toolbar.classList.contains('opacity-100'), 'the toolbar stays visible while its portal menu is open')
      copied = ''
      await act(async () => { items[0].click(); await Bun.sleep(0) })
      assert.equal(copied, '**需要复制和分支**', 'Markdown copy preserves the original source')
      await openMenu()
      const plainCopy = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent === '复制为纯文本')!
      await act(async () => { plainCopy.click(); await Bun.sleep(0) })
      assert.equal(copied, '需要复制和分支', 'plain-text copy removes Markdown presentation')
      await openMenu()
      const fork = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent === '创建分支')!
      await act(async () => { fork.click(); await Bun.sleep(0) })
      assert.deepEqual(forks, [['session-one', 'user-entry']])
      assert.equal(retry.disabled, true)
      assert.equal(edit.disabled, true)
      await act(async () => { releaseFork() })
      assert.equal(retry.disabled, false)
      assert.equal(edit.disabled, false)
    } else if (name === 'reply-actions') {
      const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
      const forks: unknown[] = []
      const retries: unknown[] = []
      useSessionsStore.setState({
        forkSession: async (...args) => { forks.push(args) },
        retryUserMessage: async (...args) => { retries.push(args) }
      })
      const { useSubagentStore } = await import('../src/renderer/src/stores/subagents')
      const child = (id: string, parentTurnId: string, total: number) => ({
        id, parentTurnId, parentSessionId: 'session-one', toolCallId: id, title: `任务 ${id}`, prompt: 'p',
        background: true, status: 'completed' as const, createdAt: 0, turns: 1, maxTurns: 0, turnTools: [],
        toolCounts: {}, editedFiles: [], cost: 0,
        usage: { input: total, output: 0, cacheRead: 0, cacheWrite: 0, total, calls: 1 }
      })
      useSubagentStore.setState({
        ensure: () => {},
        bySession: { 'session-one': [child('a', 'user-entry', 1_000), child('b', 'other-entry', 5_000)] }
      })
      let copied = ''
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (text: string) => { copied = text } },
        configurable: true
      })
      const reply = makeTurn({
        id: 'user-entry',
        lastEntryId: 'reply-entry',
        replyEntryId: 'reply-entry',
        user: { role: 'user', content: '问题', timestamp: 1_000 },
        answer: [{ type: 'text', text: '**第一段**' }, { type: 'text', text: '第二段' }],
        usage: { input: 100, output: 20, cacheRead: 300, cacheWrite: 0, total: 420, calls: 2 },
        streaming: false
      })
      const { useBookmarksStore } = await import('../src/renderer/src/stores/bookmarks')
      const { replyBookmarkId } = await import('../src/shared/bookmarks')
      let bookmarkAdds = 0
      useBookmarksStore.setState({ ready: true, add: async (sessionId, turnId, entryId) => {
        bookmarkAdds++
        useBookmarksStore.setState({ items: [{
          id: replyBookmarkId(sessionId, entryId), turnId, entryId, preview: 'saved', createdAt: 1,
          kind: 'project', session: { id: sessionId, path: '/session.jsonl', cwd: '/project', created: '', modified: '', size: 0, firstMessage: '' }
        }] })
      }, remove: async () => { useBookmarksStore.setState({ items: [] }) } })
      await render(reply, undefined, 'session-one')
      const toolbar = () => container.querySelector('[data-slot="assistant-message-actions"]')!
      const button = (label: string) => toolbar().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
      assert.deepEqual([...toolbar().querySelectorAll('button')].map((item) => item.getAttribute('aria-label')),
        ['添加书签', '复制', '重新生成', '用量', '更多操作'])
      assert.ok(toolbar().className.includes('group-hover/agent-reply:opacity-100'))
      assert.equal(container.querySelector('[data-bookmarked]'), null)
      await act(async () => button('添加书签').click())
      assert.equal(button('移除书签').getAttribute('aria-pressed'), 'true')
      assert.ok(button('移除书签').querySelector('svg')?.classList.contains('fill-current'))
      assert.ok(toolbar().classList.contains('opacity-100'), 'saved replies keep their bookmark visible')
      assert.ok(container.querySelector('[data-bookmarked]')?.classList.contains('shadow-sm'))
      assert.ok(container.querySelector('[data-bookmarked]')?.contains(container.querySelector('[data-slot="assistant-message-footer"]')), 'the bookmark surface includes the action buttons and timing footer')
      const { displayTurnsFromEntries } = await import('../src/main/pi/session-display-model')
      const { toTurn } = await import('../src/renderer/src/chat/display-turns')
      const entries = [
        { type: 'message', id: 'user-entry', parentId: null, timestamp: new Date(1_000).toISOString(),
          message: { role: 'user', content: '问题', timestamp: 1_000 } },
        { type: 'message', id: 'reply-entry', parentId: 'user-entry', timestamp: new Date(4_000).toISOString(),
          message: { role: 'assistant', content: reply.answer, stopReason: 'stop', timestamp: 4_000 } },
        { type: 'compaction', id: 'manual-compaction', parentId: 'reply-entry', timestamp: new Date(5_000).toISOString(),
          summary: 'Compacted context', firstKeptEntryId: 'user-entry', tokensBefore: 100 }
      ] as Parameters<typeof displayTurnsFromEntries>[1]
      const compacted = toTurn(displayTurnsFromEntries('session-one', entries)[0], [])
      assert.equal(compacted.lastEntryId, 'manual-compaction')
      await render(compacted, undefined, 'session-one')
      assert.equal(button('移除书签').getAttribute('aria-pressed'), 'true', 'compaction keeps the bookmark selected')
      assert.ok(button('移除书签').querySelector('svg')?.classList.contains('fill-current'))
      assert.ok(container.querySelector('[data-bookmarked]'), 'compaction keeps the reply highlighted')
      assert.equal(useBookmarksStore.getState().items[0].entryId, 'reply-entry')
      await act(async () => button('移除书签').click())
      assert.equal(bookmarkAdds, 1, 'the second toggle removes the existing bookmark instead of adding a duplicate')
      assert.equal(useBookmarksStore.getState().items.length, 0)
      await render(reply, undefined, 'session-one')
      assert.equal(container.querySelector('[data-bookmarked]'), null)
      assert.equal(button('添加书签').getAttribute('aria-pressed'), 'false')
      const footer = container.querySelector('[data-slot="assistant-message-footer"]')!
      assert.match(footer.textContent ?? '', /耗时/, 'the duration stays visible beside the hover actions')
      assert.equal(toolbar().querySelector('time')?.getAttribute('datetime'), new Date(4_000).toISOString())

      await act(async () => { button('复制').click() })
      assert.equal(copied, '**第一段**\n\n第二段', 'copy takes only the answer, as Markdown')
      await act(async () => { button('重新生成').click(); await Bun.sleep(0) })
      assert.deepEqual(retries, [['session-one', 'user-entry']])

      await act(async () => {
        button('用量').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
        button('用量').click()
        await Bun.sleep(0)
      })
      const usage = document.querySelector('[data-slot="popover-content"]')!.textContent ?? ''
      for (const part of ['输入 Token100', '缓存读取300', '缓存命中率75%', '总 Token420', '模型调用2 次']) {
        assert.ok(usage.includes(part), part)
      }
      for (const part of ['子 agent（1 个）', '任务 a1,000', '子 agent 合计1,000', '总计（含子 agent）1,420']) {
        assert.ok(usage.includes(part), part)
      }
      assert.ok(!usage.includes('任务 b'), 'subagents of other turns stay out')
      await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })

      await act(async () => {
        button('更多操作').focus()
        button('更多操作').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        await Bun.sleep(0)
      })
      const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      assert.deepEqual(items.map((item) => item.textContent), ['复制为 Markdown', '复制为纯文本', '创建分支'])
      await act(async () => { items[2].click(); await Bun.sleep(0) })
      assert.deepEqual(forks, [['session-one', 'reply-entry', 'at']], 'a reply forks at its last entry, keeping the turn')

      await render({ ...reply, id: 'live:pending', lastEntryId: undefined, user: undefined, usage: undefined }, undefined, 'session-one')
      assert.equal(button('重新生成').getAttribute('aria-disabled'), 'true', 'a prompt-less or unsaved turn cannot regenerate')
      assert.equal(button('用量').disabled, true)
      assert.equal(button('添加书签').disabled, true, 'unsaved replies cannot be bookmarked')
      await act(async () => { button('重新生成').click(); await Bun.sleep(0) })
      assert.equal(retries.length, 1)

      await render({ ...reply, streaming: true }, undefined, 'session-one')
      assert.equal(container.querySelector('[data-slot="assistant-message-actions"]'), null, 'no toolbar while the reply is streaming')
    } else if (name === 'retained-disclosure') {
      const turn = makeTurn({
        streaming: false, hasProcess: true,
        workBlocks: [true],
        process: [{ kind: 'tools', tools: [readTool('saved', true)] }]
      })
      const requests: string[] = []
      const onNeedProcess = async (id: string) => { requests.push(id) }
      const show = (mode: 'visible' | 'hidden', current = turn) => act(async () => {
        root.render(createElement(TooltipProvider, null,
          createElement(Activity, { mode, children: createElement(TurnView, { turn: current, onNeedProcess }) })))
      })
      await show('visible')
      const button = processTrigger()
      await act(async () => { button.click() })
      assert.equal(button.getAttribute('aria-expanded'), 'true')
      await show('hidden')
      await show('visible')
      assert.equal(processTrigger(), button)
      assert.equal(button.getAttribute('aria-expanded'), 'true', 'a retained turn keeps its disclosure')
      assert.deepEqual(requests, [], 'loaded work is reused')
      const refreshed = { ...turn, process: [] }
      await show('hidden', refreshed)
      await show('visible', refreshed)
      assert.equal(button.getAttribute('aria-expanded'), 'true')
      assert.deepEqual(requests, [turn.id], 'an expanded turn reads its work again after a history refresh')
      await show('visible')
      assert.match(container.textContent ?? '', /saved\.ts/)
      assert.deepEqual(requests, [turn.id], 'restored work is reused')
      await show('visible', { ...turn, id: 'new-turn' })
      assert.equal(processTrigger().getAttribute('aria-expanded'), 'false', 'a different turn starts collapsed')
    } else if (name === 'disclosure') {
      let requested: string | undefined
      let release!: () => void
      const pending = new Promise<void>((resolve) => { release = resolve })
      await render(makeTurn({ streaming: false, hasProcess: true }), async (id) => {
        requested = id
        await pending
      })
      assert.equal(container.querySelector('[data-variant="separator"]'), null, 'no separator line on work disclosure')
      const button = processTrigger()
      assert.equal(button.type, 'button')
      assert.equal(button.tabIndex, 0)
      assert.equal(container.querySelector('button button'), null)
      assert.equal(button.getAttribute('aria-expanded'), 'false')
      assert.equal(button.getAttribute('aria-controls'), null)
      assert.equal(bottomCollapse(), null)
      button.focus()
      assert.equal(document.activeElement, button)
      await act(async () => { button.click() })
      assert.equal(requested, 'marker-test')
      assert.equal(button.disabled, true)
      assert.equal(button.getAttribute('aria-expanded'), 'false')
      await act(async () => { release() })
      assert.equal(button.disabled, false)
      assert.equal(button.getAttribute('aria-expanded'), 'true')
      const contentId = button.getAttribute('aria-controls')
      assert.ok(contentId && document.getElementById(contentId))
      assert.ok(bottomCollapse(), 'expanded work block renders bottom collapse button')
      await act(async () => { bottomCollapse()!.click() })
      assert.equal(button.getAttribute('aria-expanded'), 'false')
      assert.equal(bottomCollapse(), null, 'bottom collapse button unmounts immediately on instant collapse')
      assert.deepEqual(shimmerText(), [])
    } else if (name === 'outline-three-zones') {
      // 1. Empty text before real lead text is ignored; first non-empty text pins to the top with no separator.
      await render(makeTurn({
        process: [
          { kind: 'text', text: '   \n  ' },
          { kind: 'text', text: '我先读取对话，确认做到哪一步。' },
          { kind: 'tools', tools: [readTool('step-a')] }
        ]
      }))
      const lead = () => container.querySelector<HTMLElement>('[data-outline-lead]')
      const work = () => container.querySelector<HTMLElement>('[data-outline-work]')
      const followUp = () => container.querySelector<HTMLElement>('[data-outline-followup]')
      const exiting = () => container.querySelector<HTMLElement>('[data-outline-followup-exiting]')

      assert.equal(container.querySelector('[data-variant="separator"]'), null)
      assert.equal(lead()?.textContent?.trim(), '我先读取对话，确认做到哪一步。')
      assert.equal(container.querySelectorAll('[data-outline-work]').length, 1)
      assert.ok(work()?.className.includes('h-7'))
      assert.equal(work()?.tagName, 'BUTTON', 'live work row is clickable to expand reasoning')
      assert.ok(work()?.textContent?.includes('step-a.ts'))
      assert.equal(followUp(), null, 'no follow-up slot before a second non-empty text')

      // 2. Second non-empty text appears below the single h-7 work row; lead text stays pinned above.
      const multiStepProcess: ProcessItem[] = [
        { kind: 'text', text: '我先读取对话，确认做到哪一步。' },
        { kind: 'tools', tools: [readTool('step-a', true)] },
        { kind: 'text', text: '已确认前序步骤，准备对比改动。' },
        { kind: 'tools', tools: [readTool('step-b', true), readTool('step-c')] }
      ]
      await render(makeTurn({ process: multiStepProcess }))
      assert.equal(lead()?.textContent?.trim(), '我先读取对话，确认做到哪一步。')
      assert.equal(container.querySelectorAll('[data-outline-work]').length, 1, 'multiple tools still occupy a single row')
      assert.ok(work()?.textContent?.includes('step-c.ts'))
      assert.equal(followUp()?.textContent?.trim(), '已确认前序步骤，准备对比改动。')
      assert.ok(lead()!.compareDocumentPosition(work()!) & Node.DOCUMENT_POSITION_FOLLOWING)
      assert.ok(work()!.compareDocumentPosition(followUp()!) & Node.DOCUMENT_POSITION_FOLLOWING)

      // 2b. Streaming reasoning can be expanded mid-run, and collapsed from BOTH bottom and top buttons.
      await act(async () => { (work() as HTMLButtonElement).click() })
      assert.equal(container.querySelector('[data-process-outline]'), null)
      assert.ok(container.querySelector('[data-live-process-list]'))
      assert.equal(processTrigger().getAttribute('aria-expanded'), 'true')
      assert.ok(bottomCollapse(), 'expanded streaming reasoning renders bottom collapse button')
      assert.ok(container.textContent?.includes('step-a.ts'))
      assert.ok(container.textContent?.includes('已确认前序步骤，准备对比改动。'))
      await act(async () => { bottomCollapse()!.click() })
      assert.ok(container.querySelector('[data-process-outline]'), 'bottom button collapses back to 3-zone outline')
      assert.equal(bottomCollapse(), null)
      await act(async () => { (work() as HTMLButtonElement).click() })
      assert.ok(container.querySelector('[data-live-process-list]'))
      await act(async () => { processTrigger().click() })
      assert.ok(container.querySelector('[data-process-outline]'), 'top trigger also collapses back to 3-zone outline')

      // 3. Empty or whitespace-only text never replaces the active follow-up text.
      await render(makeTurn({
        process: [
          { kind: 'text', text: '我先读取对话，确认做到哪一步。' },
          { kind: 'tools', tools: [readTool('step-a', true)] },
          { kind: 'text', text: '已确认前序步骤，准备对比改动。' },
          { kind: 'tools', tools: [readTool('step-b', true), readTool('step-c', true)] },
          { kind: 'text', text: '' },
          { kind: 'text', text: '   \n\t  ' }
        ]
      }))
      assert.equal(followUp()?.textContent?.trim(), '已确认前序步骤，准备对比改动。')
      assert.equal(exiting(), null)

      // Even if a caller mutates the trailing follow-up text to empty in place, the previous text stays.
      await render(makeTurn({
        process: [
          { kind: 'text', text: '我先读取对话，确认做到哪一步。' },
          { kind: 'tools', tools: [readTool('step-a', true)] },
          { kind: 'text', text: '   ' }
        ]
      }))
      assert.equal(followUp()?.textContent?.trim(), '已确认前序步骤，准备对比改动。')

      // 4. A new non-empty text smoothly crossfades over the previous follow-up text, then cleans up.
      await render(makeTurn({
        process: [
          { kind: 'text', text: '我先读取对话，确认做到哪一步。' },
          { kind: 'tools', tools: [readTool('step-a', true)] },
          { kind: 'text', text: '已确认前序步骤，准备对比改动。' },
          { kind: 'tools', tools: [readTool('step-b', true), readTool('step-c', true)] },
          { kind: 'text', text: '三组改动已接上，正在补回归测试。' }
        ]
      }))
      assert.equal(lead()?.textContent?.trim(), '我先读取对话，确认做到哪一步。')
      assert.equal(followUp()?.textContent?.trim(), '三组改动已接上，正在补回归测试。')
      assert.ok(followUp()?.classList.contains('outline-followup-enter'))
      assert.equal(exiting()?.textContent?.trim(), '已确认前序步骤，准备对比改动。')
      assert.equal(exiting()?.getAttribute('aria-hidden'), 'true')
      assert.ok(exiting()?.classList.contains('outline-followup-exit'))

      await act(async () => { await Bun.sleep(220) })
      assert.equal(exiting(), null, 'exiting copy unmounts after crossfade completes')
      assert.equal(container.textContent?.includes('已确认前序步骤，准备对比改动。'), false)

      // 5. Final reply after tools or thinking NEVER renders a tool/thinking row at the bottom.
      await render(makeTurn({
        id: 'tools-then-final',
        process: [
          { kind: 'tools', tools: [readTool('step-a', true)] },
          { kind: 'text', text: '这是无前导文本直接调用工具后的最终回复。' }
        ]
      }))
      assert.equal(lead(), null)
      assert.equal(followUp()?.textContent?.trim(), '这是无前导文本直接调用工具后的最终回复。')
      assert.ok(work()!.compareDocumentPosition(followUp()!) & Node.DOCUMENT_POSITION_FOLLOWING,
        'tool row stays above final reply when tools preceded the first text')

      await render(makeTurn({
        id: 'thinking-then-final',
        process: [
          { kind: 'thinking', text: '思考分析', durationMs: 2_000, live: false },
          { kind: 'text', text: '这是仅包含前置思考后的直接最终回复。' }
        ]
      }))
      assert.equal(lead()?.textContent?.trim(), '这是仅包含前置思考后的直接最终回复。')
      assert.ok(work()!.compareDocumentPosition(lead()!) & Node.DOCUMENT_POSITION_FOLLOWING,
        'settled pre-reply thinking stays above direct final reply, never at the bottom')

      // 6. Settlement collapses cleanly into a comma-joined action summary and expanding reveals full ProcessList + bottom collapse button.
      await render(makeTurn({
        id: 'settled-three-zones',
        streaming: false,
        answer: [{ type: 'text', text: '最终答复正文。' }],
        process: [
          { kind: 'text', text: '我先读取对话，确认做到哪一步。' },
          { kind: 'tools', tools: [readTool('step-a', true)] },
          { kind: 'text', text: '已确认前序步骤，准备对比改动。' },
          { kind: 'tools', tools: [readTool('step-b', true), readTool('step-c', true)] },
          { kind: 'text', text: '三组改动已接上，正在补回归测试。' }
        ]
      }))
      assert.equal(processTrigger().textContent, '读取了 3 个文件')
      assert.equal(processTrigger().querySelectorAll('svg').length, 1, 'only trailing chevron svg, no leading icon')
      await act(async () => { await Bun.sleep(350); processTrigger().click() })
      assert.ok(container.textContent?.includes('我先读取对话，确认做到哪一步。'))
      assert.ok(container.textContent?.includes('已确认前序步骤，准备对比改动。'))
      assert.ok(container.textContent?.includes('三组改动已接上，正在补回归测试。'))
      assert.ok(container.textContent?.includes('最终答复正文。'))
      assert.ok(bottomCollapse())
      await act(async () => { bottomCollapse()!.click() })
      assert.equal(processTrigger().getAttribute('aria-expanded'), 'false')

      // 7. Mixed tool categories format in canonical impact order matching design spec.
      await render(makeTurn({
        id: 'settled-summary-mixed',
        streaming: false,
        hasProcess: true,
        workBlocks: [true],
        workBlockCounts: [{ read: 23, grep: 3, find: 1, edit: 11, bash: 9 }],
        answer: [{ type: 'text', text: '全部完成。' }]
      }))
      assert.equal(
        processTrigger().textContent,
        '运行了 9 条命令, 编辑了 11 个文件, 读取了 23 个文件, 搜索了 4 次'
      )
      await act(async () => { useSettingsStore.setState({ localeSetting: 'en', locale: 'en' }) })
      assert.equal(
        processTrigger().textContent,
        'Ran 9 commands, edited 11 files, read 23 files, searched 4 times'
      )
      await act(async () => { useSettingsStore.setState({ localeSetting: 'zh-CN', locale: 'zh-CN' }) })

      // 8. Two-state ThinkingOrb (`composing` for thinking/waiting, `solving` for everything else) & flat expanded rows.
      for (const toolName of [
        'grep',
        'tool_search',
        'web_search',
        'edit',
        'bash',
        'process_list',
        'web_fetch',
        'spawn',
        'codemode',
        'read'
      ] as const) {
        await render(makeTurn({
          id: `orb-${toolName}`,
          process: [{ kind: 'tools', tools: [{ id: `t-${toolName}`, name: toolName, args: {} }] }]
        }))
        assert.equal(activeOrbState(), 'solving', `${toolName} uses solving orb while executing`)
        await render(makeTurn({
          id: `orb-wait-${toolName}`,
          waitingForModel: true,
          process: [{
            kind: 'tools',
            tools: [{
              id: `t-${toolName}`,
              name: toolName,
              args: {},
              result: {
                role: 'toolResult',
                toolCallId: `t-${toolName}`,
                toolName,
                content: [{ type: 'text', text: 'ok' }],
                isError: false,
                timestamp: 2_000
              }
            }]
          }]
        }))
        assert.equal(activeOrbState(), 'solving', `${toolName} keeps solving orb while waiting for model`)
      }

      await render(makeTurn({
        id: 'flat-codemode',
        streaming: false,
        answer: [{ type: 'text', text: '嘿嘿，这回签不一样啦！' }],
        process: [
          { kind: 'thinking', text: '分析签文', durationMs: 7_000, live: false },
          {
            kind: 'tools',
            tools: [{
              id: 'cm-1',
              name: 'codemode',
              args: { code: 'return 1' },
              result: {
                role: 'toolResult',
                toolCallId: 'cm-1',
                toolName: 'codemode',
                content: [{ type: 'text', text: '1' }],
                isError: false,
                timestamp: 3_000
              }
            }]
          }
        ]
      }))
      await act(async () => { await Bun.sleep(350); processTrigger().click() })
      assert.equal(container.textContent?.includes('codemode × 1'), false, 'secondary ActivityGroup wrapper is gone')
      const stepButtons = [...container.querySelectorAll<HTMLButtonElement>(
        '[data-slot="collapsible-content"] button:not([data-process-collapse-bottom])'
      )]
      assert.deepEqual(stepButtons.map((b) => b.textContent), ['已思考 7 秒 · 分析签文', '调用 codemode'])
      assert.equal(stepButtons.every((b) => Boolean(b.querySelector('[data-step-icon] svg'))), true,
        'every expanded step carries a leading icon')
      await act(async () => { stepButtons[1].click() })
      assert.ok(container.textContent?.includes('return 1'), 'individual tool row expands directly')

      // 9. Streaming final answer collapses reasoning immediately instead of leaving `已思考 1 秒` stuck above it.
      const streamStep1: Extract<Message, { role: 'assistant' }> = {
        ...sourceRequest,
        timestamp: 1_200,
        stopReason: 'toolUse',
        content: [
          { type: 'text', text: '这一回我换几件没用过的家伙。' },
          { type: 'toolCall', id: 'ts-1', name: 'tool_search', arguments: { query: 'kanban' } }
        ]
      }
      const streamRes1: Extract<Message, { role: 'toolResult' }> = {
        role: 'toolResult',
        timestamp: 1_500,
        toolCallId: 'ts-1',
        toolName: 'tool_search',
        content: [{ type: 'text', text: 'kanban_list' }],
        isError: false
      }
      // 9a. OpenAI/Codex `final_answer` phase (`stopReason: 'stop'`) collapses on the very first token.
      const codexFinal: Extract<Message, { role: 'assistant' }> = {
        ...sourceRequest,
        timestamp: 2_000,
        stopReason: 'stop',
        content: [
          { type: 'thinking', thinking: '整理汇报' },
          { type: 'text', text: '老大，这一轮用的东西看清楚了吗？' }
        ],
        streamEvent: { type: 'text_delta', contentIndex: 1 }
      }
      await render({
        ...groupTurns([sourceUser, streamStep1, streamRes1, codexFinal], true, { '2000:0': 1_000 })[0],
        id: 'live:codex-final'
      })
      assert.equal(processTrigger().getAttribute('aria-expanded'), 'false',
        'reasoning block collapses immediately when final_answer starts streaming')
      assert.equal(processTrigger().textContent, '搜索了 1 次')
      assert.ok(container.textContent?.includes('老大，这一轮用的东西看清楚了吗？'))

      // 9b. Pending streams (Claude/Gemini) keep brief commentary in outline, then collapse once structured body starts.
      const pendingCommentary: Extract<Message, { role: 'assistant' }> = {
        ...sourceRequest,
        timestamp: 2_000,
        stopReason: 'pending',
        content: [{ type: 'text', text: '先检查看板列表。' }],
        streamEvent: { type: 'text_delta', contentIndex: 0 }
      }
      await render({
        ...groupTurns([sourceUser, streamStep1, streamRes1, pendingCommentary], true)[0],
        id: 'live:pending-stream'
      })
      assert.equal(container.querySelector('[data-turn-process-trigger]'), null, 'brief pending commentary stays in 3-zone outline')
      assert.equal(followUp()?.textContent?.trim(), '先检查看板列表。')

      const pendingStructuredFinal: Extract<Message, { role: 'assistant' }> = {
        ...pendingCommentary,
        content: [{ type: 'text', text: '检查结果如下：\n- 第一项正常\n- 第二项正常' }]
      }
      await render({
        ...groupTurns([sourceUser, streamStep1, streamRes1, pendingStructuredFinal], true)[0],
        id: 'live:pending-stream'
      })
      assert.equal(processTrigger().getAttribute('aria-expanded'), 'false',
        'structured pending answer promotes to <Answer> and collapses reasoning mid-stream')
      assert.ok(container.textContent?.includes('第一项正常'))
      assert.equal(container.querySelector('[data-slot="assistant-streaming-indicator"]'), null,
        'active token streaming does not show a redundant orb immediately')
      await render({
        ...groupTurns([sourceUser, streamStep1, streamRes1, { ...pendingStructuredFinal, streamEvent: { type: 'text_end', contentIndex: 0 } }], true)[0],
        id: 'live:pending-stream'
      })
      const answerOrb = container.querySelector('[data-slot="assistant-streaming-indicator"] [data-testid="thinking-orb"]')
      assert.equal(answerOrb?.getAttribute('data-state'), 'composing',
        'waiting after a promoted streaming answer keeps an active orb until the turn settles')
      assert.equal(answerOrb?.getAttribute('data-paused'), 'false')
      await render({
        ...groupTurns([sourceUser, streamStep1, streamRes1, { ...pendingStructuredFinal, stopReason: 'stop' }], false)[0],
        id: 'live:pending-stream'
      })
      assert.equal(container.querySelector('[data-slot="assistant-streaming-indicator"]'), null,
        'streaming answer indicator clears once the turn completes')
    } else {
      assert.fail(`Unknown fixture: ${name}`)
    }
  } finally {
    await act(async () => { root.unmount() })
    await GlobalRegistrator.unregister()
  }
}

if (process.argv[2] === '--marker-fixture') {
  await runFixture(process.argv[3])
} else {
  const fixtures = {
    wait: 'initial model waiting shows a working orb and clears on failure or settlement',
    thinking: 'thinking marker preserves the body and completed thinking remains expandable',
    'thinking-segments': 'adjacent thoughts merge while stream gaps and invisible reasoning keep a waiting orb',
    tools: 'only the current tool text shimmers while its action prefix stays static',
    'tool-wait': 'completed tools show model waiting until visible work resumes, without overlapping execution or old blocks',
    'retry-tool-wait': 'failed unexecuted calls remain history without blocking retries or hiding genuinely pending tools',
    'compaction-wait': 'waiting and resumed output belong after compaction while the old work clock stays frozen',
    'tool-live': 'running tools stay expandable through snapshots, final results and later assistant text',
    failure: 'completed, failed and cancelled commands stop shimmering',
    finish: 'shimmer stops during the 300ms collapse and restart cancels stale cleanup',
    'command-continuation': 'a command continuation keeps live thinking, locked work headers and a ticking clock until settlement',
    compaction: 'a compaction renders as its own landmark outside the collapsed work block',
    'branch-summary': 'review handoffs expand independently before process loading and never become work',
    'summary-order': 'review handoffs and compactions keep source order before and after process loading',
    'compaction-live': 'a live compaction splits the turn into two blocks that time themselves alone',
    'compaction-unloaded': 'all persisted work headers survive settlement, lazy loading and reopening',
    'compaction-retry-text': 'partial-text retries after compaction create no empty or disappearing work header',
    'compaction-empty-blocks': 'empty compaction intervals create no work header or timing offset',
    'compaction-ids': 'each work block split by a compaction owns a unique content id',
    tps: 'completed model calls show weighted output speed and hide noisy short samples',
    'user-timestamp': 'user timestamps show a localized full date, weekday and seconds in an upper tooltip',
    'user-actions': 'user toolbar has four actions and its more menu contains both copy formats and native fork',
    'reply-actions': 'reply toolbar copies the answer, regenerates the prompt, shows summed usage and forks at the reply',
    disclosure: 'separator stays one focusable button with lazy loading and no hover highlight',
    'retained-disclosure': 'a retained turn keeps its disclosure while a different turn starts collapsed',
    'outline-three-zones': 'live outline pins lead text, locks 1-row work height, and smoothly replaces non-empty follow-up text'
  }
  for (const [name, title] of Object.entries(fixtures)) {
    test(title, async () => {
      const { exitCode, stdout, stderr } = await runSelf(import.meta.path, ['--marker-fixture', name], { timeoutMs: 10_000 })
      assert.equal(exitCode, 0, stderr || stdout)
    }, 15_000)
  }

}
