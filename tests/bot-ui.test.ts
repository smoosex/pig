/**
 * Simulated DOM & store tests for Phase 5 Bot UI:
 * - Cold-start lastSurface restoration & radial reveal reduced-motion fallback
 * - Anti-stacking BotPeekBubble (2-line clamp, +N unread coalescing, approval pinning, data-bot-overlay)
 * - BotLiveTaskBar priority ordering (blocked_approval > starting > running) and 3-slot overflow folding
 * - BotManagedBanner visibility for active Bot-managed sessions
 * - Reset context clears timeline while preserving background task ledger
 */
import { mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { runSelf } from './helpers/subprocess.ts'
import type { BotSnapshot, BotTask } from '../src/shared/bot'

function makeTask(overrides: Partial<BotTask> & { taskId: string; status: BotTask['status'] }): BotTask {
  return {
    title: `Task ${overrides.taskId}`,
    summary: `Summary ${overrides.taskId}`,
    intent: 'test intent',
    projectCwd: '/repo/pig',
    mode: 'write',
    workspace: { kind: 'worktree', cwd: `/wt/${overrides.taskId}`, branch: `bot/fix-${overrides.taskId}` },
    activeRunId: overrides.status === 'running' || overrides.status === 'starting' || overrides.status === 'blocked_approval' ? `run-${overrides.taskId}` : undefined,
    runs: [{
      runId: `run-${overrides.taskId}`,
      taskId: overrides.taskId,
      sessionId: overrides.status === 'starting' ? undefined : `session-${overrides.taskId}`,
      cwd: `/wt/${overrides.taskId}`,
      status: overrides.status === 'completed' ? 'completed' : 'running',
      startedAt: 1_000
    }],
    delivery: { state: 'pending' },
    createdAt: 1_000,
    updatedAt: 2_000,
    ...overrides
  }
}

async function fixture() {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

  let surfacePersisted: string | null = null
  const preferencePatches: Array<import('../src/shared/bot').BotPreferencesPatch> = []
  let failPreferenceSave: Error | null = null
  let deferPreferenceSave = false
  let resolvePreferenceSave: (() => void) | undefined
  const setModelCalls: Array<{ provider: string; id: string }> = []
  const setThinkingCalls: string[] = []
  const sends: Array<Parameters<import('../src/shared/bot').BotApi['sendMessage']>[0]> = []
  let abortTurnCalls = 0
  let exportCalls = 0
  let deferExport = false
  let resolveExport: (() => void) | undefined
  let push: ((event: import('../src/shared/bot').BotEvent) => void) | undefined
  let rejectSend: ((error: Error) => void) | undefined
  let deferSend = false
  const claudeModel = {
    provider: 'anthropic',
    id: 'claude-sonnet-4-5',
    name: 'Claude Sonnet 4.5',
    providerName: 'Anthropic',
    contextWindow: 200_000,
    reasoning: true,
    thinkingLevels: ['off', 'low', 'medium', 'high'] as const
  }
  const geminiModel = {
    provider: 'google',
    id: 'gemini-2.5-pro',
    name: 'Gemini 2.5 Pro',
    providerName: 'Google',
    contextWindow: 1_000_000,
    reasoning: true,
    thinkingLevels: ['off', 'low', 'medium', 'high'] as const
  }
  const mockBotApi = {
    getSnapshot: async (): Promise<BotSnapshot> => {
      push?.({ cursor: 2, type: 'timeline_item', item: { id: 'live-init', kind: 'user', text: 'live', createdAt: 2000 } })
      return {
      eventCursor: 1,
      state: {
        version: 1,
        sessionId: 'bot-session-1',
        cwd: '/pig/bot/workspace',
        lastSurface: 'bot',
        archivedSessions: [],
        createdAt: 1000,
        updatedAt: 1000
      },
      timeline: [],
      tasks: [],
      streaming: false,
      unreadCount: 0,
      approvals: [],
      controls: null,
      permissionMode: 'full-access'
      }
    },
    setSurface: async (surface: 'workspace' | 'bot') => {
      surfacePersisted = surface
      return {
        version: 1 as const,
        sessionId: 'bot-session-1',
        cwd: '/pig/bot/workspace',
        lastSurface: surface,
        archivedSessions: [],
        createdAt: 1000,
        updatedAt: 2000
      }
    },
    updatePreferences: async (patch: import('../src/shared/bot').BotPreferencesPatch) => {
      preferencePatches.push(patch)
      if (deferPreferenceSave) {
        await new Promise<void>((resolve) => { resolvePreferenceSave = resolve })
      }
      if (failPreferenceSave) {
        const err = failPreferenceSave
        failPreferenceSave = null
        throw err
      }
      const prev = useBotStore.getState().state ?? {
        version: 1 as const,
        sessionId: 'bot-session-1',
        cwd: '/pig/bot/workspace',
        lastSurface: 'bot' as const,
        archivedSessions: [],
        createdAt: 1000,
        updatedAt: 1000
      }
      const next = {
        ...prev,
        ...(patch.avatar !== undefined ? { avatar: patch.avatar } : {}),
        updatedAt: Date.now()
      }
      if (patch.delegateModel === null) {
        delete next.delegateModel
        delete next.delegateThinkingLevel
      } else if (patch.delegateModel !== undefined) {
        next.delegateModel = patch.delegateModel
      }
      if (patch.delegateThinkingLevel === null) delete next.delegateThinkingLevel
      else if (patch.delegateThinkingLevel !== undefined) next.delegateThinkingLevel = patch.delegateThinkingLevel
      return next
    },
    sendMessage: async (input: Parameters<import('../src/shared/bot').BotApi['sendMessage']>[0]) => {
      sends.push(input)
      if (deferSend) await new Promise<void>((_resolve, reject) => { rejectSend = reject })
      return {
        id: `u-${Date.now()}`,
        kind: 'user' as const,
        text: input.text,
        ...(input.images?.length ? { images: input.images } : {}),
        ...(input.textAttachments?.length ? { textAttachments: input.textAttachments } : {}),
        ...(input.fileMentions?.length ? { fileMentions: input.fileMentions } : {}),
        ...(input.projectMentions?.length ? { projectMentions: input.projectMentions } : {}),
        ...(input.issueMentions?.length ? { issueMentions: input.issueMentions } : {}),
        createdAt: Date.now()
      }
    },
    retryLastMessage: async () => null,
    abortCurrentTurn: async () => { abortTurnCalls++ },
    setPermissionMode: async (mode: 'read-only' | 'default' | 'full-access') => mode,
    setModel: async (provider: string, id: string) => {
      setModelCalls.push({ provider, id })
      const picked = id === geminiModel.id ? geminiModel : claudeModel
      return {
        model: { ...picked, thinkingLevels: [...picked.thinkingLevels] },
        thinkingLevel: 'medium' as const,
        modelThinkingLevel: null,
        thinkingLevels: [...picked.thinkingLevels],
        contextUsage: null,
        steeringMessages: [],
        followUpMessages: []
      }
    },
    setThinking: async (level: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max') => {
      setThinkingCalls.push(level)
      const current = useBotStore.getState().controls
      return current ? { ...current, thinkingLevel: level } : null
    },
    exportSession: async () => {
      exportCalls += 1
      if (deferExport) {
        await new Promise<void>((resolve) => { resolveExport = resolve })
      }
      return { path: '/tmp/bot-session.html' }
    },
    listTasks: async () => [],
    getTask: async () => null,
    stopTask: async (taskId: string) => makeTask({ taskId, status: 'stopped' }),
    takeOverTask: async (taskId: string) => makeTask({ taskId, status: 'taken_over' }),
    followupTask: async (taskId: string) => ({
      taskId, runId: 'r-2', projectCwd: '/repo/pig', mode: 'write' as const, status: 'starting' as const
    }),
    checkWorktreeCleanup: async () => ({ branch: 'bot/fix-1', dirty: false, unmerged: false, needsForceConfirm: false }),
    cleanupWorktree: async () => ({ cleaned: true, branch: 'bot/fix-1' }),
    getManagedSessionInfo: async () => null,
    onEvent: (listener: NonNullable<typeof push>) => {
      push = listener
      return () => { push = undefined }
    }
  }

  const openProjectCalls: string[] = []
  const openedExternalFiles: string[] = []
  Object.assign(window, {
    api: {
      bot: mockBotApi,
      openLocalFileExternally: async (path: string) => {
        openedExternalFiles.push(path)
      },
      openProject: async (path: string) => {
        openProjectCalls.push(path)
        return {
          cwd: path,
          name: path.split('/').pop() || 'demo',
          sessions: []
        }
      },
      getScopedModels: async () => ({
        patterns: [],
        selections: [],
        missingProviderPatterns: [],
        models: [],
        warnings: []
      }),
      onScopedModelsChanged: () => () => {}
    }
  })

  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { MotionGlobalConfig } = await import('motion/react')
  MotionGlobalConfig.skipAnimations = true
  const { sortLiveBotTasks, useBotStore } = await import('../src/renderer/src/stores/bot')
  const { BotLiveTaskBar } = await import('../src/renderer/src/components/bot/BotLiveTaskBar')
  const { BotPeekBubble } = await import('../src/renderer/src/components/bot/BotPeekBubble')
  const { BotManagedBanner } = await import('../src/renderer/src/components/bot/BotManagedBanner')

  // 1. Cold-start lastSurface restoration & default full-access permission
  await useBotStore.getState().init()
  assert.deepEqual(useBotStore.getState().timeline.map((item) => item.id), ['live-init'])
  useBotStore.setState({ timeline: [] })
  assert.equal(useBotStore.getState().open, true, 'restores lastSurface=bot on boot')
  assert.equal(useBotStore.getState().permissionMode, 'full-access', 'defaults to full-access')

  // 2. Closing Bot persists workspace surface and allows peek bubbles with anti-stacking
  useBotStore.getState().closeBot()
  assert.equal(useBotStore.getState().open, false)
  assert.equal(surfacePersisted, 'workspace')

  useBotStore.getState().applyEvent({
    type: 'peek',
    message: { id: 'p1', kind: 'message', text: '第一条消息', createdAt: 100 }
  })
  useBotStore.getState().applyEvent({
    type: 'peek',
    message: { id: 'p2', kind: 'message', text: '第二条消息', createdAt: 200 }
  })
  assert.equal(useBotStore.getState().peek?.message.id, 'p2')
  assert.equal(useBotStore.getState().peek?.extraCount, 1, 'coalesces rapid peeks without stacking')

  // Render BotPeekBubble and verify data-bot-overlay + line-clamp-2
  const peekHost = document.createElement('div')
  document.body.append(peekHost)
  const peekRoot = createRoot(peekHost)
  await act(async () => { peekRoot.render(h(BotPeekBubble)) })
  const bubble = document.body.querySelector<HTMLElement>('[data-bot-peek-bubble]')
  assert.ok(bubble, 'BotPeekBubble portals to body when workspace is active')
  assert.ok(bubble.hasAttribute('data-bot-overlay'), 'BotPeekBubble registers native browser occlusion')
  assert.ok(bubble.innerHTML.includes('line-clamp-2'), 'BotPeekBubble enforces 2-line clamp')
  assert.ok(bubble.textContent?.includes('第二条消息'))

  // Approval peek stays until approvals_changed removes its requestId
  await act(async () => {
    useBotStore.getState().applyEvent({
      type: 'peek',
      message: { id: 'pa', kind: 'approval', requestId: 'req-9', text: 'Approve rm?', createdAt: 300 }
    })
  })
  assert.equal(useBotStore.getState().peek?.message.kind, 'approval')
  await act(async () => {
    useBotStore.getState().applyEvent({ type: 'approvals_changed', approvals: [] })
  })
  assert.equal(useBotStore.getState().peek, null, 'resolved approval clears pinned approval peek')
  await act(async () => { peekRoot.unmount() })

  // 3. Priority sorting and 3-slot overflow folding in BotLiveTaskBar
  const tasks: BotTask[] = [
    makeTask({ taskId: 'done', status: 'completed', updatedAt: 9000 }),
    makeTask({ taskId: 'run-old', status: 'running', updatedAt: 1000 }),
    makeTask({ taskId: 'run-new', status: 'running', updatedAt: 5000 }),
    makeTask({ taskId: 'start-1', status: 'starting', updatedAt: 2000 }),
    makeTask({ taskId: 'appr-1', status: 'blocked_approval', updatedAt: 500 })
  ]
  const sorted = sortLiveBotTasks(tasks)
  assert.deepEqual(
    sorted.map((item) => item.taskId),
    ['appr-1', 'start-1', 'run-new', 'run-old'],
    'orders blocked_approval > starting > running (newest first) and excludes terminal tasks'
  )

  useBotStore.setState({ tasks })
  const barHost = document.createElement('div')
  document.body.append(barHost)
  const barRoot = createRoot(barHost)
  await act(async () => { barRoot.render(h(BotLiveTaskBar, { onOpenSession: () => {} })) })
  const capsules = barHost.querySelectorAll('[data-live-task-capsule]')
  const overflow = barHost.querySelector('[data-live-task-overflow]')
  assert.equal(capsules.length, 2, 'renders 2 capsules when >3 active tasks exist')
  assert.ok(overflow, 'renders +M overflow capsule in the 3rd slot')
  assert.ok(overflow.textContent?.includes('2'), 'overflow capsule counts remaining 2 tasks')
  assert.equal(barHost.querySelector('[data-queued-report-capsule]'), null, 'no queued-report capsule when queue is empty')

  // Held-back completed tasks surface a calm queued-report capsule in BotLiveTaskBar and clear once delivered
  const doneTask2 = makeTask({ taskId: 'done-2', status: 'completed', updatedAt: 6_000 })
  await act(async () => {
    useBotStore.setState({ tasks: [tasks[0], doneTask2] })
    useBotStore.getState().applyEvent({ type: 'queued_reports_changed', taskIds: ['done', 'done-2'] })
  })
  const queuedCapsule = barHost.querySelector<HTMLButtonElement>('[data-queued-report-capsule]')
  assert.ok(queuedCapsule, 'renders queued-report capsule when completed tasks are held back for conversation')
  assert.ok(queuedCapsule.textContent?.includes('2'), 'summarizes count of held completed tasks')
  await act(async () => { queuedCapsule.click() })
  assert.equal(useBotStore.getState().drawerOpen, true)
  assert.equal(useBotStore.getState().focusedTaskId, 'done')
  await act(async () => {
    useBotStore.setState({ drawerOpen: false, focusedTaskId: null })
    useBotStore.getState().applyEvent({ type: 'queued_reports_changed', taskIds: [] })
  })
  assert.equal(barHost.querySelector('[data-queued-report-capsule]'), null, 'clears queued-report capsule once delivered')

  // Live ephemeral stage updates render in BotLiveTaskBar and clear when the task finishes; silent timeline items do not bump unreadCount.
  const singleRunning = makeTask({ taskId: 'run-live', status: 'running', updatedAt: 7_000 })
  await act(async () => {
    useBotStore.setState({ tasks: [singleRunning], open: false, unreadCount: 0 })
    useBotStore.getState().applyEvent({
      type: 'task_progress_changed',
      taskId: 'run-live',
      progress: {
        taskId: 'run-live',
        runId: 'run-run-live',
        stage: 'editing',
        detail: 'ImagePreview.tsx',
        updatedAt: 7_500
      }
    })
  })
  const liveStageEl = barHost.querySelector('[data-live-task-stage]')
  assert.ok(liveStageEl, 'renders live task stage inside running capsule')
  assert.ok(liveStageEl.textContent?.includes('ImagePreview.tsx'), 'displays safe edited file basename in live stage')

  await act(async () => {
    useBotStore.getState().applyEvent({
      type: 'timeline_item',
      silent: true,
      item: {
        id: 'progress-msg-1',
        kind: 'assistant',
        messageType: 'text',
        content: '刚改完图片预览组件，正在跑单测。',
        createdAt: 7_600
      }
    })
  })
  assert.equal(useBotStore.getState().unreadCount, 0, 'silent progress check-in never increments unreadCount outside Bot page')

  await act(async () => {
    useBotStore.getState().applyEvent({
      type: 'task_updated',
      task: { ...singleRunning, status: 'completed', updatedAt: 8_000 }
    })
  })
  assert.equal(useBotStore.getState().taskProgress['run-live'], undefined, 'clears ephemeral taskProgress once task settles')
  await act(async () => { useBotStore.setState({ tasks, open: true }) })

  // 4. BotManagedBanner shows for active managed session and hides for unrelated session
  const bannerHost = document.createElement('div')
  document.body.append(bannerHost)
  const bannerRoot = createRoot(bannerHost)
  await act(async () => { bannerRoot.render(h(BotManagedBanner, { sessionId: 'session-run-new' })) })
  assert.ok(bannerHost.querySelector('[data-bot-managed-banner="run-new"]'), 'shows managed banner for Bot-managed session')
  await act(async () => { bannerRoot.render(h(BotManagedBanner, { sessionId: 'unrelated-session' })) })
  assert.equal(bannerHost.querySelector('[data-bot-managed-banner]'), null, 'hides banner for normal session')

  // 6. Stage radial reveal drives inner clip-path and outer complementary mask in lockstep across
  // Workspace / Kanban / Bot, and reverses smoothly from the exact current interpolated radius.
  const {
    cancelStageRadialReveal,
    getStageRevealState,
    requestStageReveal,
    syncStageRadialReveal
  } = await import('../src/renderer/src/lib/radial-reveal')
  const { readFileSync } = await import('node:fs')
  const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
  assert.match(
    css,
    /html\[data-stage-reveal\] \[data-app-surface\] > \[data-reveal-role='outer'\]\s*\{[\s\S]*mask-image:\s*radial-gradient\(/,
    'applies complementary radial mask to the outer stage so glass mode never double-exposes'
  )
  assert.match(
    css,
    /html\[data-stage-reveal\] \[data-app-surface\] > \[data-reveal-role='inner'\]\s*\{[\s\S]*clip-path:\s*circle\(/,
    'clips the inner stage inside the radial reveal circle without ViewTransition snapshots'
  )

  const root = document.documentElement
  const wsShellEl = document.createElement('div')
  const kanbanShellEl = document.createElement('div')
  const botShellEl = document.createElement('div')
  const stageEls = { workspace: wsShellEl, kanban: kanbanShellEl, bot: botShellEl }
  interface FakeRevealAnim {
    target: HTMLElement
    frames: PropertyIndexedKeyframes
    options: KeyframeAnimationOptions
    progress: number
    cancelled: boolean
    onfinish: (() => void) | null
    oncancel: (() => void) | null
    effect: { getComputedTiming: () => { progress: number } }
    cancel: () => void
  }
  const createdAnims: FakeRevealAnim[] = []
  const origProtoAnimate = HTMLElement.prototype.animate
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    value(this: HTMLElement, frames: PropertyIndexedKeyframes, options: KeyframeAnimationOptions) {
      const anim: FakeRevealAnim = {
        target: this,
        frames,
        options,
        progress: 0,
        cancelled: false,
        onfinish: null,
        oncancel: null,
        effect: { getComputedTiming: () => ({ progress: anim.progress }) },
        cancel: () => { anim.cancelled = true }
      }
      createdAnims.push(anim)
      return anim as unknown as Animation
    }
  })

  try {
    const expectedCorner = Math.ceil(
      Math.hypot(Math.max(112, window.innerWidth - 112), Math.max(20, window.innerHeight - 20))
    ) + 2

    // Full expand workspace -> bot 0 -> maxRadius
    requestStageReveal('workspace', 'bot', { x: 112, y: 20 })
    syncStageRadialReveal(stageEls, getStageRevealState())
    assert.equal(root.dataset.stageReveal, 'expand')
    assert.equal(botShellEl.dataset.revealRole, 'inner')
    assert.equal(wsShellEl.dataset.revealRole, 'outer')
    assert.equal(root.style.getPropertyValue('--stage-reveal-x'), '112px')
    assert.equal(root.style.getPropertyValue('--stage-reveal-y'), '20px')
    assert.equal(createdAnims.length, 2, 'animates inner and outer stages in lockstep')
    for (const anim of createdAnims) {
      const [start, end] = (anim.frames['--stage-reveal-radius'] as string[]).map(parseFloat)
      assert.equal(start, 0)
      assert.equal(end, expectedCorner)
    }
    const [firstBotAnim, firstWsAnim] = createdAnims

    // Mid-flight click at 50% expand reverses directly from exact current radius (expectedCorner * 0.5 -> 0)
    firstBotAnim.progress = 0.5
    requestStageReveal('bot', 'workspace', { x: 112, y: 20 })
    syncStageRadialReveal(stageEls, getStageRevealState())
    assert.equal(root.dataset.stageReveal, 'collapse')
    assert.equal(firstBotAnim.cancelled, true, 'cancels in-flight expand animation on reversal')
    assert.equal(firstWsAnim.cancelled, true)
    assert.equal(createdAnims.length, 4)
    const [revCollapseBot, revCollapseWs] = createdAnims.slice(2)
    for (const anim of [revCollapseBot, revCollapseWs]) {
      const [start, end] = (anim.frames['--stage-reveal-radius'] as string[]).map(parseFloat)
      assert.equal(start, expectedCorner * 0.5, 'starts collapse reversal from exact current radius')
      assert.equal(end, 0)
      assert.ok((anim.options.duration as number) < 300, 'scales reversal duration proportionally to remaining distance')
    }

    // Reversing a second time at 50% of the collapse (radius = 25% of corner) resumes outward from there
    revCollapseBot.progress = 0.5
    requestStageReveal('workspace', 'bot', { x: 112, y: 20 })
    syncStageRadialReveal(stageEls, getStageRevealState())
    assert.equal(root.dataset.stageReveal, 'expand')
    assert.equal(revCollapseBot.cancelled, true)
    assert.equal(createdAnims.length, 6)
    const [revExpandBot] = createdAnims.slice(4)
    const [reStart, reEnd] = (revExpandBot.frames['--stage-reveal-radius'] as string[]).map(parseFloat)
    assert.equal(reStart, expectedCorner * 0.25, 'resumes expand from exact collapsed radius without jumping')
    assert.equal(reEnd, expectedCorner)

    // Finishing the latest animation clears data-stage-reveal and revealRole attributes
    revExpandBot.onfinish?.()
    assert.equal(root.dataset.stageReveal, undefined)
    assert.equal(botShellEl.dataset.revealRole, undefined)
    assert.equal(wsShellEl.dataset.revealRole, undefined)
    assert.equal(getStageRevealState().active, false)

    // Direct Bot <-> Kanban reveal assigns Kanban as inner and Bot as outer, reversing smoothly mid-flight
    requestStageReveal('bot', 'kanban', { x: 84, y: 20 })
    syncStageRadialReveal(stageEls, getStageRevealState())
    assert.equal(root.dataset.stageReveal, 'expand')
    assert.equal(kanbanShellEl.dataset.revealRole, 'inner')
    assert.equal(botShellEl.dataset.revealRole, 'outer')
    const [botToKanbanInner] = createdAnims.slice(6)
    botToKanbanInner.progress = 0.5
    requestStageReveal('kanban', 'bot', { x: 112, y: 20 })
    syncStageRadialReveal(stageEls, getStageRevealState())
    assert.equal(root.dataset.stageReveal, 'collapse', 'reversing in-flight Bot -> Kanban collapses Kanban back')
    assert.equal(kanbanShellEl.dataset.revealRole, 'inner')
    assert.equal(botShellEl.dataset.revealRole, 'outer')
    createdAnims[8].onfinish?.()
    assert.equal(root.dataset.stageReveal, undefined)
  } finally {
    cancelStageRadialReveal()
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value: origProtoAnimate
    })
  }

  // 7. BotComposer reuses workspace ModelPicker & ThinkingPicker controls without session-only pin
  class NoopResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.assign(globalThis, { ResizeObserver: NoopResizeObserver })
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
  const { useModelCatalogStore } = await import('../src/renderer/src/stores/model-catalog')
  const { BotComposer } = await import('../src/renderer/src/components/bot/BotComposer')
  const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
  useSessionsStore.setState({ projects: [
    { cwd: '/repo/pig', name: 'Pig', sessions: [] },
    { cwd: '/repo/other', name: 'Other', sessions: [] }
  ] })
  useModelCatalogStore.setState({
    models: [
      { ...claudeModel, thinkingLevels: [...claudeModel.thinkingLevels] },
      { ...geminiModel, thinkingLevels: [...geminiModel.thinkingLevels] }
    ],
    revision: 1,
    refreshing: false
  })
  useBotStore.setState({
    controls: {
      model: { ...claudeModel, thinkingLevels: [...claudeModel.thinkingLevels] },
      thinkingLevel: 'medium',
      modelThinkingLevel: null,
      thinkingLevels: [...claudeModel.thinkingLevels],
      contextUsage: null,
      steeringMessages: [],
      followUpMessages: []
    }
  })
  const composerHost = document.createElement('div')
  document.body.append(composerHost)
  const composerRoot = createRoot(composerHost)
  await act(async () => {
    composerRoot.render(h(TooltipProvider, null, h(BotComposer)))
  })
  assert.ok(
    composerHost.querySelector('.\\@container\\/composer-tools'),
    'wraps BotComposer toolbar controls in @container/composer-tools so labels match workspace ComposerToolbar'
  )
  const modelTrigger = composerHost.querySelector<HTMLButtonElement>('button[aria-label="Claude Sonnet 4.5"]')
  assert.ok(modelTrigger, 'renders workspace ModelPicker trigger with active Bot model')
  assert.equal(modelTrigger.dataset.variant, 'ghost')
  await act(async () => { modelTrigger.click() })
  const geminiOption = document.querySelector<HTMLButtonElement>('button[data-model="google::gemini-2.5-pro"]')
  assert.ok(geminiOption, 'opens workspace searchable model popover')
  await act(async () => { geminiOption.click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(setModelCalls, [{ provider: 'google', id: 'gemini-2.5-pro' }])

  const thinkingTrigger = composerHost.querySelector<HTMLButtonElement>('button[aria-label="Medium"]')
  assert.ok(thinkingTrigger, 'renders workspace ThinkingPicker trigger with active thinking level')
  await act(async () => { thinkingTrigger.click() })
  assert.equal(
    document.querySelector('button[aria-label="Remember thinking level for this model"]'),
    null,
    'omits session-only remember-thinking pin in BotComposer'
  )
  const highOption = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-hover-highlight-row]'))
    .find((btn) => btn.textContent?.includes('High'))
  assert.ok(highOption, 'lists thinking levels in workspace ThinkingPicker popover')
  await act(async () => { highOption.click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(setThinkingCalls, ['high'])

  // Receiving controls_changed(null) clears BotComposer's selected model and resets/disables thinking.
  await act(async () => {
    useBotStore.getState().applyEvent({ type: 'controls_changed', controls: null })
  })
  assert.equal(composerHost.querySelector('button[aria-label="Claude Sonnet 4.5"]'), null, 'clears previous model button when controls become null')
  const clearedModelTrigger = composerHost.querySelector<HTMLButtonElement>('button[aria-label="Model"]')
  assert.ok(clearedModelTrigger, 'renders fallback model label when controls become null')
  const clearedThinkingTrigger = composerHost.querySelector<HTMLButtonElement>('button[aria-label="Off"]')
  assert.ok(clearedThinkingTrigger, 'resets thinking picker to Off when controls become null')
  assert.equal(clearedThinkingTrigger.disabled, true, 'disables thinking picker when controls become null')

  const input = composerHost.querySelector<HTMLElement>('[data-slot="input-group-control"]')!
  assert.ok(input, 'Bot renders the shared Tiptap composer editor control')
  const surface = input.closest('[data-slot="input-group"]')!
  assert.ok(surface, 'Bot uses the workspace prompt surface')
  assert.ok(surface.classList.contains('solid:bg-composer-input-background'))
  assert.equal(input.dataset.slot, 'input-group-control')
  assert.ok(surface.querySelector('[data-slot="input-group-addon"][data-align="block-end"] button[data-size="icon-xs"]'))
  const press = (key: string, isComposing = false) => input.dispatchEvent(new KeyboardEvent('keydown', {
    key, isComposing, bubbles: true, cancelable: true
  }))
  const pasteIntoBot = (text: string, files: File[] = []) => {
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true })
    Object.assign(pasteEvent, {
      clipboardData: {
        files,
        items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
        getData: (type: string) => (type === 'text/plain' ? text : '')
      }
    })
    input.dispatchEvent(pasteEvent)
  }
  await act(async () => {
    input.focus()
    pasteIntoBot('看看 @pi')
  })
  const options = () => [...document.querySelectorAll('[role="listbox"] [role="option"]')]
  assert.equal(options().length, 1, 'typed @ filters the composer-wide project panel')
  assert.ok(options()[0].textContent?.includes('Pig'))
  await act(async () => { press('Enter', true) })
  assert.equal(options().length, 1)
  await act(async () => { press('Enter') })
  assert.equal(options().length, 0)
  assert.equal(useBotStore.getState().draftInput, '看看 ')
  assert.equal(sends.length, 0, 'accepting a mention does not send')
  const mentionButton = composerHost.querySelector<HTMLButtonElement>('button[aria-expanded="false"][aria-label*="project" i]')!
  assert.ok(mentionButton)
  await act(async () => mentionButton.click())
  assert.equal(options().length, 2, 'toolbar opens the same unfiltered list')
  await act(async () => { press('Escape') })
  assert.equal(options().length, 0)
  await act(async () => { press('Enter') })
  assert.deepEqual(sends.at(-1), { text: '看看', projectMentions: ['/repo/pig'] })

  // Long paste (>20 lines) turns into an inline PastedTextChip in BotComposer and sends inline textAttachments
  const longText = Array.from({ length: 24 }, (_, idx) => `log line ${idx + 1}`).join('\n')
  await act(async () => {
    pasteIntoBot(longText)
  })
  assert.ok(
    composerHost.querySelector('[data-node-view-wrapper]'),
    'long paste renders as an inline PastedTextChip inside BotComposer'
  )
  await act(async () => { press('Enter') })
  const longSent = sends.at(-1)!
  assert.equal(longSent.text, longText)
  assert.equal(longSent.textAttachments?.length, 1)
  assert.equal(longSent.textAttachments?.[0]?.start, 0)
  assert.equal(longSent.textAttachments?.[0]?.end, longText.length)

  // Pasting an image into BotComposer renders a thumbnail and sends base64 image payload
  const pngBytes = new Uint8Array([137, 80, 78, 71])
  const pngFile = new File([pngBytes], 'bot-paste.png', { type: 'image/png' })
  await act(async () => {
    pasteIntoBot('', [pngFile])
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  assert.ok(composerHost.querySelector('img'), 'pasted image renders preview thumbnail in BotComposer')
  await act(async () => { press('Enter') })
  const imageSent = sends.at(-1)!
  assert.equal(imageSent.images?.length, 1)
  assert.equal(imageSent.images?.[0]?.mimeType, 'image/png')
  assert.ok((imageSent.images?.[0]?.data.length ?? 0) > 0)

  // Dropping an external OS file onto BotComposer inserts a FileMentionChip and sends fileMentions
  const externalSpec = new File(['# spec'], 'spec.md', { type: 'text/markdown' })
  const winApi = (window as unknown as { api: Record<string, unknown> }).api
  winApi.getPathForFile = (file: File) => (file === externalSpec ? '/outside/spec.md' : '')
  winApi.localFileMentionInfo = async (path: string) => ({ kind: 'file', absolutePath: path, modifiedAt: 1, lineCount: 5 })
  const dropSpec = new Event('drop', { bubbles: true, cancelable: true })
  Object.assign(dropSpec, {
    dataTransfer: { types: ['Files'], files: [externalSpec], items: [], getData: () => '' },
    clientX: 0,
    clientY: 0
  })
  await act(async () => {
    input.dispatchEvent(dropSpec)
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
  assert.equal(dropSpec.defaultPrevented, true)
  assert.equal(useBotStore.getState().draftInput, '@/outside/spec.md ')
  await act(async () => { press('Enter') })
  const fileSent = sends.at(-1)!
  assert.equal(fileSent.text, '@/outside/spec.md')
  assert.deepEqual(fileSent.fileMentions, [{ path: '/outside/spec.md', start: 0, end: 17 }])

  deferSend = true
  await act(async () => { useBotStore.getState().setDraftInput('first draft') })
  await act(async () => { press('Enter') })
  await act(async () => { useBotStore.getState().setDraftInput('next draft') })
  await act(async () => { rejectSend!(new Error('send failed')) })
  assert.equal(useBotStore.getState().draftInput, 'next draft')
  assert.equal(input.textContent, 'next draft')
  deferSend = false

  // Single-slot send/stop replacement matching workspace ComposerToolbar:
  // streaming + empty draft -> stop button; streaming + non-empty draft -> send button; idle + empty -> disabled send button.
  const trailingButtons = () => surface.querySelectorAll<HTMLButtonElement>('[data-slot="input-group-addon"][data-align="block-end"] button[data-size="icon-xs"]')
  await act(async () => {
    useBotStore.setState({ streaming: false, draftInput: '' })
  })
  assert.equal(trailingButtons().length, 1, 'renders a single trailing action slot when idle')
  assert.equal(trailingButtons()[0].dataset.variant, 'default')
  assert.equal(trailingButtons()[0].disabled, true)

  await act(async () => {
    useBotStore.setState({ streaming: true, draftInput: '' })
  })
  assert.equal(trailingButtons().length, 1, 'replaces send with stop instead of rendering both buttons side by side')
  assert.equal(trailingButtons()[0].dataset.variant, 'secondary')
  assert.equal(trailingButtons()[0].disabled, false)
  await act(async () => { trailingButtons()[0].click() })
  assert.equal(abortTurnCalls, 1, 'clicking stop slot aborts current Bot turn')

  await act(async () => {
    useBotStore.setState({ streaming: true, draftInput: '追问一句' })
  })
  assert.equal(trailingButtons().length, 1, 'keeps a single trailing action slot while typing during streaming')
  assert.equal(trailingButtons()[0].dataset.variant, 'default', 'switches back to send button once draft has text')
  assert.equal(trailingButtons()[0].disabled, false)

  await act(async () => {
    barRoot.unmount()
    bannerRoot.unmount()
    composerRoot.unmount()
  })

  // 8. BotTaskCard distinguishes bot-stopped vs user-stopped, hides cleanup/diff after worktree cleanup & on read-only tasks
  const { BotTaskCard } = await import('../src/renderer/src/components/bot/BotTaskCard')
  const cardHost = document.createElement('div')
  document.body.append(cardHost)
  const cardRoot = createRoot(cardHost)
  const botStoppedTask = makeTask({
    taskId: 'bot-stop-1',
    status: 'stopped',
    workspace: { kind: 'worktree', cwd: '/wt/bot-stop-1', branch: 'bot/clean-1', cleanedUpAt: 5000 },
    runs: [{
      runId: 'r-bs1',
      taskId: 'bot-stop-1',
      sessionId: 'sess-bs1',
      cwd: '/wt/bot-stop-1',
      status: 'stopped',
      stopOrigin: 'bot',
      startedAt: 1000,
      endedAt: 2000
    }]
  })
  const readTaskWithDirtyReceipt = makeTask({
    taskId: 'read-dirty-1',
    status: 'completed',
    mode: 'read',
    workspace: { kind: 'project', cwd: '/repo/pig' },
    latestReceipt: {
      summary: 'read ok',
      changedFiles: [{ path: 'preexisting.md', status: 'added' }],
      totalAdded: 10,
      totalRemoved: 0,
      collectedAt: 3000
    }
  })
  const noopNav = { onOpenSession: () => {}, onViewChanges: () => {} }
  await act(async () => {
    cardRoot.render(
      h('div', null,
        h(BotTaskCard, { task: botStoppedTask, navigation: noopNav }),
        h(BotTaskCard, { task: readTaskWithDirtyReceipt, navigation: noopNav })
      )
    )
  })
  const stoppedCard = cardHost.querySelector('[data-bot-task-card="bot-stop-1"]')!
  assert.ok(stoppedCard.textContent?.includes('Stopped'), 'renders generic Stopped for bot-initiated stop')
  assert.ok(!stoppedCard.textContent?.includes('Stopped by you'), 'does not misattribute bot stop to user')
  assert.ok(!stoppedCard.textContent?.includes('Clean up worktree'), 'hides cleanup button once cleanedUpAt is set')
  assert.ok(!stoppedCard.textContent?.includes('View changes'), 'hides view-changes button once worktree is cleaned up')

  const readCard = cardHost.querySelector('[data-bot-task-card="read-dirty-1"]')!
  assert.ok(!readCard.textContent?.includes('1 files'), 'hides spurious changed-file count on read-only task')
  assert.ok(!readCard.textContent?.includes('View changes'), 'hides view-changes button on read-only task')

  // Unpinned / Bot-created project replaces Open session & View changes with Add project & view until added
  const openedSessions: string[] = []
  const unpinnedTask = makeTask({
    taskId: 'unpinned-1',
    status: 'completed',
    projectCwd: '/pig_projects/demo-site',
    workspace: { kind: 'worktree', cwd: '/wt/unpinned-1', branch: 'bot/init-demo' }
  })
  await act(async () => {
    cardRoot.render(
      h(BotTaskCard, {
        task: unpinnedTask,
        navigation: {
          onOpenSession: (task) => { openedSessions.push(task.taskId) },
          onViewChanges: () => {}
        }
      })
    )
  })
  const unpinnedCard = cardHost.querySelector('[data-bot-task-card="unpinned-1"]')!
  const addAndViewBtn = unpinnedCard.querySelector<HTMLButtonElement>('[data-bot-add-and-view]')
  assert.ok(addAndViewBtn, 'renders Add project & view button when task.projectCwd is not in Pig sidebar')
  assert.ok(addAndViewBtn.textContent?.includes('Add project & view'))
  assert.ok(!unpinnedCard.textContent?.includes('Open session'), 'hides Open session before project is added to Pig')
  assert.ok(!unpinnedCard.textContent?.includes('View changes'), 'hides View changes before project is added to Pig')

  await act(async () => { addAndViewBtn.click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(openProjectCalls, ['/pig_projects/demo-site'], 'adds project to Pig via openProject')
  assert.deepEqual(openedSessions, ['unpinned-1'], 'jumps to task session immediately after adding project')
  assert.equal(unpinnedCard.querySelector('[data-bot-add-and-view]'), null, 'replaces Add project & view once project is in Pig')
  assert.ok(unpinnedCard.textContent?.includes('Open session'), 'shows Open session once project is added to Pig')

  // 9. BotPage deduplicates stacked task cards across multiple timeline bubbles & shows post-approval continuation hint
  const { BotOrbButton } = await import('../src/renderer/src/components/bot/BotOrbButton')
  const { getBotOrbAnchor } = await import('../src/renderer/src/stores/bot')
  const orbHost = document.createElement('div')
  document.body.append(orbHost)
  const orbRoot = createRoot(orbHost)
  await act(async () => {
    useBotStore.setState({ open: false, tasks: [], approvals: [], unreadCount: 0, streaming: false })
    orbRoot.render(h(TooltipProvider, null, h(BotOrbButton, { registerAnchor: true })))
  })
  const orbBtn = orbHost.querySelector<HTMLButtonElement>('[data-bot-orb-button]')
  assert.ok(orbBtn, 'renders BotOrbButton trigger')
  assert.ok(orbBtn.classList.contains('size-7'), 'preserves 28px (size-7) click target')
  const orbShell = orbBtn.querySelector<HTMLElement>('[data-bot-orb-shell]')
  assert.ok(orbShell?.classList.contains('bg-glass-orb-background') && orbShell.classList.contains('shadow-glass-orb') && orbShell.classList.contains('solid:hidden'), 'encases Bot avatar in a translucent glass orb shell in Glass only')
  assert.equal(orbBtn.getAttribute('aria-expanded'), 'false')
  assert.equal(getBotOrbAnchor(), orbBtn, 'registers BotOrbButton as radial-reveal anchor')
  const orbAvatar = orbBtn.querySelector<HTMLCanvasElement>('[data-bot-avatar="clover"]')
  assert.ok(orbAvatar, 'renders bot-avatars clover canvas inside BotOrbButton')
  assert.equal(orbAvatar.dataset.state, 'default')
  assert.equal(orbAvatar.getAttribute('aria-hidden'), 'true', 'hides decorative canvas from screen readers')
  assert.ok(orbAvatar.classList.contains('pointer-events-none'), 'prevents 1.5x overscan canvas from expanding hit area')
  assert.equal(orbBtn.querySelector('svg'), null, 'no longer renders pixel-pig SVG icon')
  assert.equal(orbBtn.querySelector('[data-bot-orb-badge]'), null, 'omits corner badge when idle')

  await act(async () => {
    useBotStore.setState({ streaming: true, unreadCount: 2 })
  })
  assert.equal(orbBtn.querySelector<HTMLCanvasElement>('[data-bot-avatar="clover"]')?.dataset.state, 'working', 'switches clover avatar to working state while streaming')
  assert.equal(orbBtn.querySelector('[data-bot-orb-badge]')?.getAttribute('data-bot-orb-badge'), 'unread')

  await act(async () => {
    useBotStore.setState({
      streaming: false,
      unreadCount: 0,
      tasks: [makeTask({ taskId: 'run-orb', status: 'running' })]
    })
  })
  assert.equal(orbBtn.querySelector<HTMLCanvasElement>('[data-bot-avatar="clover"]')?.dataset.state, 'working', 'running task switches avatar to working state')
  assert.equal(orbBtn.querySelector('[data-bot-orb-badge]'), null, 'running state relies on avatar animation without adding a redundant corner dot')

  await act(async () => {
    useBotStore.setState({
      streaming: false,
      tasks: [makeTask({ taskId: 'failed-orb', status: 'failed' })]
    })
  })
  const attentionBadge = orbBtn.querySelector<HTMLElement>('[data-bot-orb-badge]')
  const attentionAura = orbBtn.querySelector<HTMLElement>('[data-bot-orb-aura]')
  assert.equal(attentionBadge?.getAttribute('data-bot-orb-badge'), 'attention', 'failed undelivered task takes priority over unread')
  assert.ok(attentionAura && !attentionAura.classList.contains('ring-2'), 'attention cue uses soft glow instead of a hard ring around the avatar')
  assert.ok(attentionBadge?.classList.contains('size-1.5') && !attentionBadge.classList.contains('ring-2'), 'corner badge stays compact without an opaque glass ring')
  assert.match(orbBtn.getAttribute('aria-label') ?? '', /failed|失败/)

  await act(async () => {
    useBotStore.setState({
      streaming: false,
      approvals: [{ requestId: 'req-orb', sessionId: 's-orb', summary: 'Approve?', createdAt: 1000 }]
    })
  })
  assert.equal(orbBtn.querySelector('[data-bot-orb-badge]')?.getAttribute('data-bot-orb-badge'), 'approval', 'approval badge takes priority over attention and unread')
  await act(async () => { orbBtn.click() })
  assert.equal(useBotStore.getState().open, true, 'clicking BotOrbButton toggles Bot open')
  assert.equal(orbBtn.getAttribute('aria-expanded'), 'true')
  await act(async () => {
    useBotStore.setState({ tasks: [], approvals: [], unreadCount: 0, streaming: false })
  })
  assert.equal(orbBtn.innerHTML.includes('ring-bot-orb-ring'), false, 'BotOrbButton does not draw a ring around itself in Bot mode')
  await act(async () => { orbRoot.unmount() })

  const { BotPage, resolveWorkspaceFileTarget } = await import('../src/renderer/src/components/bot/BotPage')
  const jumpCalls: Array<import('../src/renderer/src/components/bot/BotPage').BotWorkspaceJumpOptions> = []
  let copiedClipboard = ''
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (value: string) => {
        copiedClipboard = value
      }
    }
  })
  useSessionsStore.setState({
    projects: [{
      cwd: '/repo/pig',
      name: 'Pig',
      sessions: [],
      worktrees: [
        { cwd: '/wt/perm-1', branch: 'bot/fix-perm-1', head: 'abc', isPrimary: false, locked: false, missing: false, managed: true, sessions: [] },
        { cwd: '/wt/gone', branch: 'bot/gone', head: 'def', isPrimary: false, locked: false, missing: true, managed: true, sessions: [] }
      ]
    }]
  })
  const runningPermTask = makeTask({ taskId: 'perm-1', status: 'blocked_approval', title: 'Perm check' })
  await act(async () => {
    useBotStore.setState({
      open: true,
      streaming: false,
      tasks: [runningPermTask],
      approvals: [{
        requestId: 'req-perm-1',
        sessionId: 'session-perm-1',
        taskId: 'perm-1',
        taskTitle: 'Perm check',
        projectCwd: '/repo/pig',
        projectName: 'pig',
        summary: 'Allow write?',
        createdAt: 1000
      }],
      timeline: [
        { id: 'u-0', kind: 'user', text: '这个项目做了什么工作', projectMentions: ['/repo/lumina'], createdAt: 500 },
        { id: 'm-1', kind: 'assistant', messageType: 'delivery', content: '卡在审批上', taskIds: ['perm-1'], createdAt: 1000 },
        {
          id: 'm-2',
          kind: 'assistant',
          messageType: 'delivery',
          content: '审批说明 **重点**',
          taskIds: ['perm-1'],
          attachments: [
            { path: '/wt/perm-1/src/export.ts', name: 'export.ts', exists: true, size: 2048 },
            { path: '/tmp/external.md', name: 'external.md', exists: true, size: 512 },
            { path: '/Users/smoose/pig_projects/unadded/phone.png', name: 'phone.png', exists: true, size: 1024 },
            { path: '/repo/pig/deleted.ts', name: 'deleted.ts', exists: false }
          ],
          createdAt: 2000
        }
      ]
    })
  })
  const pageHost = document.createElement('div')
  document.body.append(pageHost)
  const pageRoot = createRoot(pageHost)
  await act(async () => {
    pageRoot.render(h(TooltipProvider, null, h(BotPage, { onJumpToWorkspace: (opts) => jumpCalls.push(opts) })))
  })
  assert.equal(
    pageHost.querySelectorAll('[data-bot-task-card="perm-1"]').length,
    1,
    'renders only one task card in the timeline under the latest referencing bubble'
  )

  // Header tasks orb button sits immediately to the left of BotOrbButton, uses glass-orb styling, and opens the left-anchored drawer.
  const tasksTrigger = pageHost.querySelector<HTMLButtonElement>('[data-bot-tasks-trigger]')!
  const pageOrbBtn = pageHost.querySelector<HTMLButtonElement>('[data-bot-orb-button]')!
  assert.ok(tasksTrigger && pageOrbBtn, 'renders both tasks trigger and BotOrbButton in BotPage header')
  assert.equal(
    Boolean(tasksTrigger.compareDocumentPosition(pageOrbBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    true,
    'places tasks trigger button to the left of BotOrbButton'
  )
  assert.equal(tasksTrigger.textContent?.trim(), '', 'renders compact icon-only tasks trigger button')
  assert.ok(tasksTrigger.className.includes('shadow-glass-orb') && tasksTrigger.className.includes('rounded-full'), 'uses glass-orb style matching SurfaceStyleToggle')
  assert.ok(tasksTrigger.getAttribute('aria-label'), 'exposes accessible label for tasks trigger')
  assert.equal(tasksTrigger.querySelector('[data-bot-tasks-badge]')?.getAttribute('data-bot-tasks-badge'), 'approval')
  assert.ok(tasksTrigger.querySelector('[data-bot-tasks-badge="approval"]')?.classList.contains('ring-warning/75'), 'tasks trigger approval cue uses a perimeter halo instead of a corner dot')
  assert.equal(tasksTrigger.getAttribute('aria-expanded'), 'false')
  await act(async () => { tasksTrigger.click() })
  assert.equal(useBotStore.getState().drawerOpen, true, 'clicking tasks trigger opens task drawer')
  assert.equal(tasksTrigger.getAttribute('aria-expanded'), 'true')
  const taskDrawer = pageHost.querySelector<HTMLElement>('[data-bot-task-drawer]')
  assert.ok(taskDrawer, 'renders task drawer when opened')
  assert.ok(taskDrawer.className.includes('left-2') && !taskDrawer.className.includes('right-2'), 'anchors task drawer on the left side')
  assert.ok(taskDrawer.classList.contains('bg-glass-overlay-background') && taskDrawer.classList.contains('shadow-glass-overlay') && !taskDrawer.className.includes('backdrop-'), 'uses translucent glass overlay tokens without backdrop-filter')
  assert.equal(pageHost.querySelector<HTMLElement>('[data-bot-stage]')?.getAttribute('data-overlay-clip'), 'left', 'clips underlying bot stage while drawer is open')
  await act(async () => { tasksTrigger.click() })
  assert.equal(useBotStore.getState().drawerOpen, false, 'clicking tasks trigger again closes task drawer')
  assert.equal(pageHost.querySelector<HTMLElement>('[data-bot-stage]')?.getAttribute('data-overlay-clip'), null, 'clears bot stage clip once drawer closes')

  // Resolving the mirrored approval while task keeps running shows post-approval continuation hint
  await act(async () => {
    useBotStore.setState({
      tasks: [makeTask({ taskId: 'perm-1', status: 'running', title: 'Perm check' })],
      approvals: []
    })
  })
  assert.equal(tasksTrigger.querySelector('[data-bot-tasks-badge]')?.getAttribute('data-bot-tasks-badge'), 'running')
  assert.equal(tasksTrigger.querySelector('[data-bot-tasks-badge="running"]')?.tagName.toLowerCase(), 'svg', 'running tasks trigger renders a smooth perimeter spinner arc')
  const postApprovalHint = pageHost.querySelector('[data-bot-post-approval-hint="perm-1"]')
  assert.ok(postApprovalHint, 'shows post-approval continuation hint while background task resumes')
  assert.ok(postApprovalHint.textContent?.includes('Perm check'))

  // Arriving reply clears the post-approval continuation hint
  await act(async () => {
    useBotStore.getState().applyEvent({
      type: 'timeline_item',
      item: { id: 'm-3', kind: 'assistant', messageType: 'delivery', content: '跑完了', taskIds: ['perm-1'], createdAt: 3000 }
    })
  })
  assert.equal(pageHost.querySelector('[data-bot-post-approval-hint="perm-1"]'), null, 'clears post-approval hint once Bot replies')

  const { botColumn } = await import('../src/renderer/src/chat/layout')
  const scrollerRoot = pageHost.querySelector<HTMLElement>('[data-slot="message-scroller"]')!
  const scrollerViewport = pageHost.querySelector<HTMLElement>('[data-slot="message-scroller-viewport"]')!
  const scrollerContent = pageHost.querySelector<HTMLElement>('[data-slot="message-scroller-content"]')!
  const liveTaskBar = pageHost.querySelector<HTMLElement>('[data-bot-live-task-bar]')!
  const composerColumn = pageHost.querySelector<HTMLElement>('[data-bot-composer]')?.parentElement
  assert.ok(scrollerRoot && scrollerViewport && scrollerContent && liveTaskBar && composerColumn, 'renders live task bar, message column, and composer column')
  assert.ok(scrollerRoot.classList.contains('py-2'), 'matches workspace vertical scroller breathing room')
  assert.equal(scrollerViewport.classList.contains('px-4'), false, 'keeps horizontal padding off the full-width viewport so border-box max-w matches')
  assert.ok(scrollerViewport.className.includes('[--chat-edge-fade:1rem]'), 'applies workspace edge-fade mask')
  assert.ok(scrollerContent.classList.contains('py-(--chat-edge-fade)'), 'binds top/bottom content inset to --chat-edge-fade')
  assert.ok(composerColumn.classList.contains('pb-3.5'), 'matches workspace composer bottom spacing')
  for (const token of botColumn.split(' ')) {
    assert.ok(liveTaskBar.classList.contains(token), `live task bar includes ${token}`)
    assert.ok(scrollerContent.classList.contains(token), `message scroller content includes ${token}`)
    assert.ok(composerColumn.classList.contains(token), `composer column includes ${token}`)
  }

  // User bubble reuses workspace Bubble glass/solid surface; assistant stacks avatar above full-width reply card and deduplicates grouped headers.
  const userBubble = pageHost.querySelector<HTMLElement>('[data-bot-user-bubble]')!
  assert.ok(userBubble, 'renders workspace-style user bubble')
  assert.equal(userBubble.getAttribute('data-slot'), 'bubble')
  assert.ok(userBubble.classList.contains('*:data-[slot=bubble-content]:bg-glass-popover-background'))
  assert.ok(userBubble.classList.contains('*:data-[slot=bubble-content]:shadow-glass-bubble'))
  assert.ok(userBubble.classList.contains('solid:*:data-[slot=bubble-content]:bg-user-message-background'))
  const userScrollerItem = userBubble.closest<HTMLElement>('[data-slot="message-scroller-item"]')!
  assert.ok(
    userScrollerItem.classList.contains('[content-visibility:visible]'),
    'disables content-visibility paint containment so glass bubble outer ring and shadows are not clipped'
  )
  assert.ok(userBubble.textContent?.includes('@lumina') && userBubble.textContent?.includes('这个项目做了什么工作'))

  const assistantBubbles = pageHost.querySelectorAll<HTMLElement>('[data-bot-assistant-bubble]')
  assert.equal(assistantBubbles.length, 3, 'renders all three consecutive assistant bubbles')
  assert.equal(
    pageHost.querySelectorAll('[data-bot-assistant-header]').length,
    3,
    'renders avatar alongside every assistant Bubble'
  )
  for (const bubbleEl of assistantBubbles) {
    assert.equal(bubbleEl.dataset.slot, 'bubble', 'assistant reply uses shadcn Bubble component')
    assert.equal(bubbleEl.dataset.variant, 'muted', 'assistant Bubble uses muted variant')
    assert.ok(bubbleEl.classList.contains('w-fit'), 'assistant Bubble hugs content width cleanly')
    const bodyEl = bubbleEl.querySelector<HTMLElement>('[data-bot-assistant-body]')!
    assert.ok(bodyEl, 'renders assistant Markdown body inside BubbleContent')
    assert.equal(bodyEl.dataset.slot, 'bubble-content')
  }

  // Message hover toolbars expose copy + timestamp on both user and assistant messages.
  const userActions = pageHost.querySelector<HTMLElement>('[data-bot-message-actions="end"]')!
  const assistantActions = pageHost.querySelectorAll<HTMLElement>('[data-bot-message-actions="start"]')
  assert.ok(userActions && assistantActions.length === 3, 'renders message action bars with timestamps for user and assistant rows')
  assert.ok(userActions.querySelector('time'), 'renders formatted timestamp on user message')
  const secondReplyCopyBtn = assistantActions[1].querySelector<HTMLButtonElement>('[data-bot-copy-button]')!
  await act(async () => { secondReplyCopyBtn.click() })
  assert.equal(copiedClipboard, '审批说明 **重点**', 'copies assistant reply Markdown on click')

  // Interactive attachment chips: longest-prefix workspace file jump, external path copy fallback, and missing file state.
  assert.deepEqual(
    resolveWorkspaceFileTarget('/repo/pig/.worktrees/sub/a.ts', ['/repo/pig/.worktrees/sub'], useSessionsStore.getState().projects, []),
    { cwd: '/repo/pig/.worktrees/sub', relativePath: 'a.ts' },
    'prefers longest matching worktree root over parent project root'
  )
  assert.equal(
    resolveWorkspaceFileTarget('/wt/gone/x.ts', [], useSessionsStore.getState().projects, []),
    null,
    'skips missing worktrees when resolving attachment targets'
  )
  assert.equal(
    resolveWorkspaceFileTarget(
      '/Users/smoose/pig_projects/unadded/phone.png',
      ['/Users/smoose/pig_projects/unadded'],
      useSessionsStore.getState().projects,
      [makeTask({ taskId: 'unadded-1', status: 'completed', projectCwd: '/Users/smoose/pig_projects/unadded', workspace: { kind: 'project', cwd: '/Users/smoose/pig_projects/unadded' } })]
    ),
    null,
    'does not treat unopened Bot task projects as workspace tabs'
  )

  const worktreeAttBtn = pageHost.querySelector<HTMLButtonElement>('[data-bot-attachment="/wt/perm-1/src/export.ts"]')!
  const externalAttBtn = pageHost.querySelector<HTMLButtonElement>('[data-bot-attachment="/tmp/external.md"]')!
  const externalImgAttBtn = pageHost.querySelector<HTMLButtonElement>('[data-bot-attachment="/Users/smoose/pig_projects/unadded/phone.png"]')!
  const missingAttBtn = pageHost.querySelector<HTMLButtonElement>('[data-bot-attachment="/repo/pig/deleted.ts"]')!
  assert.ok(worktreeAttBtn && externalAttBtn && externalImgAttBtn && missingAttBtn, 'renders interactive attachment chips')
  assert.ok(worktreeAttBtn.textContent?.includes('2 KB'), 'formats attachment byte size')
  assert.equal(missingAttBtn.getAttribute('aria-disabled'), 'true', 'marks missing attachment aria-disabled')
  assert.ok(missingAttBtn.innerHTML.includes('line-through'), 'strikes through missing attachment filename')

  await act(async () => { missingAttBtn.click() })
  assert.equal(jumpCalls.length, 0, 'clicking missing attachment does not navigate')

  await act(async () => { externalImgAttBtn.click() })
  assert.equal(useBotStore.getState().open, true, 'clicking unopened-project image attachment stays in Bot')
  assert.equal(jumpCalls.length, 0, 'clicking unopened-project image attachment does not jump to workspace')
  assert.ok(
    document.body.querySelector('img[src^="pig-file://local/"]'),
    'opens inline ImagePreview for image attachments outside opened workspaces'
  )
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })

  await act(async () => { externalAttBtn.click() })
  assert.deepEqual(openedExternalFiles, ['/tmp/external.md'], 'clicking non-image attachment outside workspace opens it externally')
  assert.equal(useBotStore.getState().open, true, 'opening external attachment keeps Bot open')
  assert.equal(jumpCalls.length, 0)

  await act(async () => { worktreeAttBtn.click() })
  assert.equal(useBotStore.getState().open, false, 'clicking workspace attachment closes Bot overlay')
  assert.deepEqual(jumpCalls, [{ cwd: '/wt/perm-1', openFilePath: 'src/export.ts' }], 'jumps to workspace and opens target file tab')

  // Top-right header contains only the export session button (no start-fresh reset button), guarding duplicate clicks and disabling on empty timeline.
  const exportBtn = pageHost.querySelector<HTMLButtonElement>('[data-bot-export-session]')!
  const headerTrailingButtons = pageHost.querySelectorAll<HTMLButtonElement>('[data-bot-header] > .no-drag button')
  assert.equal(headerTrailingButtons.length, 1, 'renders only export button in top-right header without a reset menu')
  assert.equal(headerTrailingButtons[0], exportBtn)
  assert.ok(exportBtn.classList.contains('bg-glass-orb-background') && exportBtn.classList.contains('shadow-glass-orb') && exportBtn.classList.contains('rounded-full'), 'uses glass-orb style matching SurfaceStyleToggle')
  assert.equal(exportBtn.disabled, false, 'enables export button when timeline has items')
  deferExport = true
  await act(async () => { exportBtn.click() })
  assert.equal(exportCalls, 1, 'invokes api.bot.exportSession on click')
  assert.equal(exportBtn.disabled, true, 'disables export button while save dialog / export is in progress')
  await act(async () => { exportBtn.click() })
  assert.equal(exportCalls, 1, 'prevents duplicate export invocations while pending')
  deferExport = false
  await act(async () => {
    resolveExport?.()
    resolveExport = undefined
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  assert.equal(exportBtn.disabled, false, 're-enables export button once export finishes')

  await act(async () => {
    useBotStore.setState({ timeline: [] })
  })
  assert.equal(exportBtn.disabled, true, 'disables export button when Bot timeline is empty')

  // Streaming thinking row reuses workspace rotating humorous WaitLine phrases initially,
  // switches phrase pools on thinking / tool phases, and hands off smoothly to live streaming replies.
  const { WaitLine, WAIT_LINE_KEYS, BOT_ACTIVITY_LINE_KEYS } = await import('../src/renderer/src/components/turn/WaitLine')
  const { t } = await import('../src/renderer/src/lib/i18n')
  const expectedPhrases = new Set(WAIT_LINE_KEYS.map((key) => t(key)))
  const thinkingPhrases = new Set(BOT_ACTIVITY_LINE_KEYS.thinking.map((key) => t(key)))
  const webToolPhrases = new Set(BOT_ACTIVITY_LINE_KEYS.tool_web.map((key) => t(key)))
  const delegateToolPhrases = new Set(BOT_ACTIVITY_LINE_KEYS.tool_delegate.map((key) => t(key)))
  await act(async () => {
    useBotStore.setState({
      streaming: true,
      activityPhase: 'waiting',
      streamingReply: null,
      timeline: [{ id: 'u-wait', kind: 'user', text: 'think', createdAt: 4000 }]
    })
  })
  const botWaitEl = pageHost.querySelector<HTMLElement>('[data-wait-line]')
  assert.ok(botWaitEl, 'renders rotating WaitLine inside BotPage streaming hint')
  assert.equal(botWaitEl.dataset.waitPhase, 'waiting')
  assert.ok(expectedPhrases.has(botWaitEl.textContent ?? ''), 'displays one of the workspace humorous waiting lines initially')

  await act(async () => {
    useBotStore.getState().applyEvent({ type: 'activity_changed', activityPhase: 'thinking' })
  })
  assert.equal(botWaitEl.dataset.waitPhase, 'thinking')
  assert.ok(thinkingPhrases.has(botWaitEl.textContent ?? ''), 'switches to humorous thinking phrases during reasoning')

  await act(async () => {
    useBotStore.getState().applyEvent({ type: 'activity_changed', activityPhase: 'tool_web' })
  })
  assert.equal(botWaitEl.dataset.waitPhase, 'tool_web')
  assert.ok(webToolPhrases.has(botWaitEl.textContent ?? ''), 'switches to web-scouting phrases for open-world tools')

  await act(async () => {
    useBotStore.getState().applyEvent({ type: 'activity_changed', activityPhase: 'tool_delegate' })
  })
  assert.equal(botWaitEl.dataset.waitPhase, 'tool_delegate')
  assert.ok(delegateToolPhrases.has(botWaitEl.textContent ?? ''), 'switches to workspace-dispatch phrases for delegation tools')

  // Streaming send_message reply renders live Markdown and atomically hands off to the committed timeline item
  await act(async () => {
    useBotStore.getState().applyEvent({
      type: 'reply_stream',
      reply: {
        id: 'stream-reply-1',
        toolCallId: 'call-send-1',
        messageType: 'text',
        content: '正在实时流式回复第一段…',
        createdAt: 4100
      }
    })
  })
  assert.equal(pageHost.querySelector('[data-wait-line]'), null, 'hides WaitLine row once live reply stream appears')
  const liveReplyEl = pageHost.querySelector<HTMLElement>('[data-bot-streaming-reply]')
  assert.ok(liveReplyEl, 'renders live streaming assistant reply bubble')
  assert.ok(liveReplyEl.textContent?.includes('正在实时流式回复第一段…'))

  await act(async () => {
    useBotStore.getState().applyEvent({
      type: 'timeline_item',
      item: {
        id: 'stream-reply-1',
        kind: 'assistant',
        messageType: 'text',
        content: '正在实时流式回复第一段，已完成！',
        createdAt: 4100
      }
    })
    useBotStore.getState().applyEvent({ type: 'streaming_changed', streaming: false, activityPhase: 'waiting' })
  })
  assert.equal(useBotStore.getState().streamingReply, null, 'clears streamingReply atomically when matching timeline_item lands')
  assert.equal(pageHost.querySelector('[data-bot-streaming-reply]'), null)
  assert.equal(pageHost.querySelectorAll('[data-bot-assistant-bubble]').length, 1, 'renders single committed assistant bubble without duplication')
  assert.ok(pageHost.querySelector('[data-bot-assistant-bubble]')?.textContent?.includes('正在实时流式回复第一段，已完成！'))

  const waitHost = document.createElement('div')
  document.body.append(waitHost)
  const waitRoot = createRoot(waitHost)
  await act(async () => {
    waitRoot.render(h(WaitLine, { streaming: true, intervalMs: 15 }))
  })
  const firstPhrase = waitHost.querySelector('[data-wait-line]')?.textContent ?? ''
  assert.ok(expectedPhrases.has(firstPhrase))
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25))
  })
  const nextPhrase = waitHost.querySelector('[data-wait-line]')?.textContent ?? ''
  assert.ok(expectedPhrases.has(nextPhrase))
  assert.notEqual(nextPhrase, firstPhrase, 'rotates to a different humorous phrase on each tick')
  await act(async () => {
    waitRoot.unmount()
  })

  await act(async () => {
    cardRoot.unmount()
    pageRoot.unmount()
  })

  // 10. BotPane saves avatar & delegateModel (without thinking picker), propagates avatar across header & BotPage, and surfaces errors.
  const { botAvatarTypes } = await import('bot-avatars')
  const { BotPane } = await import('../src/renderer/src/components/settings/BotPane')
  const settingsHost = document.createElement('div')
  document.body.append(settingsHost)
  const settingsRoot = createRoot(settingsHost)
  const syncOrbHost = document.createElement('div')
  document.body.append(syncOrbHost)
  const syncOrbRoot = createRoot(syncOrbHost)
  const syncPageHost = document.createElement('div')
  document.body.append(syncPageHost)
  const syncPageRoot = createRoot(syncPageHost)

  await act(async () => {
    useBotStore.setState({
      loaded: true,
      loading: false,
      error: null,
      open: true,
      streaming: true,
      approvals: [],
      tasks: [],
      timeline: [{ id: 'a-avatar', kind: 'assistant', messageType: 'text', content: 'hi', createdAt: 1000 }],
      state: {
        version: 1,
        sessionId: 'bot-session-1',
        cwd: '/pig/bot/workspace',
        lastSurface: 'bot',
        archivedSessions: [],
        createdAt: 1000,
        updatedAt: 1000
      }
    })
    settingsRoot.render(h(TooltipProvider, null, h(BotPane, { active: true })))
    syncOrbRoot.render(h(TooltipProvider, null, h(BotOrbButton, { registerAnchor: true })))
    syncPageRoot.render(h(TooltipProvider, null, h(BotPage, { onJumpToWorkspace: () => {} })))
  })

  const avatarOptions = settingsHost.querySelectorAll<HTMLButtonElement>('[data-bot-avatar-option]')
  assert.equal(avatarOptions.length, botAvatarTypes.length, 'lists every avatar supported by bot-avatars')
  assert.equal(
    settingsHost.querySelector('[data-bot-avatar-option="clover"]')?.getAttribute('aria-checked'),
    'true',
    'defaults Bot avatar to clover'
  )
  // Standard radiogroup keyboard semantics: single Tab stop, arrow key move+select, focus preserved and duplicate writes prevented during async save.
  const tabbableAvatars = Array.from(avatarOptions).filter((btn) => btn.tabIndex === 0)
  assert.equal(tabbableAvatars.length, 1, 'avatar radiogroup exposes a single Tab stop')
  assert.equal(tabbableAvatars[0].dataset.botAvatarOption, 'clover', 'selected avatar holds tabIndex=0')
  assert.ok(
    Array.from(avatarOptions).filter((btn) => btn.tabIndex === -1).length === avatarOptions.length - 1,
    'non-selected avatars use roving tabIndex=-1'
  )

  const cloverOption = settingsHost.querySelector<HTMLButtonElement>('[data-bot-avatar-option="clover"]')!
  const secondAvatarId = avatarOptions[1].dataset.botAvatarOption!
  const thirdAvatarId = avatarOptions[2].dataset.botAvatarOption!
  deferPreferenceSave = true
  const patchesBeforeArrow = preferencePatches.length
  cloverOption.focus()
  await act(async () => {
    cloverOption.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
  })
  assert.equal(preferencePatches.length, patchesBeforeArrow + 1, 'ArrowRight selects and saves next avatar')
  assert.deepEqual(preferencePatches.at(-1), { avatar: secondAvatarId })
  assert.equal(
    document.activeElement,
    avatarOptions[1],
    'ArrowRight moves focus to the next avatar and keeps focus during async save'
  )
  assert.equal(avatarOptions[1].getAttribute('aria-disabled'), 'true', 'marks options aria-disabled instead of dropping focus')

  // While async save is pending, additional arrow keys or clicks must not trigger duplicate writes or lose focus.
  await act(async () => {
    avatarOptions[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    settingsHost.querySelector<HTMLButtonElement>(`[data-bot-avatar-option="${thirdAvatarId}"]`)!.click()
  })
  assert.equal(preferencePatches.length, patchesBeforeArrow + 1, 'blocks duplicate writes while async avatar save is pending')
  assert.equal(document.activeElement, avatarOptions[1], 'preserves focus on active radio option during async save')

  deferPreferenceSave = false
  await act(async () => {
    resolvePreferenceSave?.()
    resolvePreferenceSave = undefined
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  assert.equal(avatarOptions[1].getAttribute('aria-checked'), 'true', 'updates checked state after async save settles')
  assert.equal(avatarOptions[1].tabIndex, 0, 'moves roving tabIndex=0 to newly selected avatar')
  assert.equal(cloverOption.tabIndex, -1, 'sets previous avatar back to tabIndex=-1')
  assert.equal(document.activeElement, avatarOptions[1], 'keeps focus on the selected avatar after save completes')

  assert.ok(
    settingsHost.textContent?.includes('Use <model> for this task') || settingsHost.textContent?.includes('这次用某某模型执行'),
    'documents per-turn model override hint in Bot settings UI'
  )

  // Switch avatar to 'cat' -> saves and updates header BotOrbButton & BotPage (both paused history and working row).
  const catOption = settingsHost.querySelector<HTMLButtonElement>('[data-bot-avatar-option="cat"]')!
  await act(async () => { catOption.click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(preferencePatches.at(-1), { avatar: 'cat' })
  assert.equal(catOption.getAttribute('aria-checked'), 'true')
  assert.ok(syncOrbHost.querySelector('[data-bot-avatar="cat"]'), 'header BotOrbButton follows saved avatar')
  const pageCatAvatars = syncPageHost.querySelectorAll<HTMLCanvasElement>('[data-bot-avatar="cat"]')
  assert.ok(pageCatAvatars.length >= 2, 'BotPage history & working rows follow saved avatar')
  assert.ok(
    Array.from(pageCatAvatars).some((el) => el.dataset.state === 'working'),
    'preserves working animation state on BotPage status row'
  )

  // Open default execution model picker: unlocks default switch, saves model and thinking level, then resets to default.
  const modelPickerBtn = Array.from(settingsHost.querySelectorAll<HTMLButtonElement>('button'))
    .find((btn) => btn.textContent?.includes('Default'))!
  assert.ok(modelPickerBtn, 'renders model picker defaulting to Pig global default')
  await act(async () => { modelPickerBtn.click() })
  const defaultSwitch = document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Default"]')!
  assert.ok(defaultSwitch, 'exposes Default toggle inside model picker')
  await act(async () => { defaultSwitch.click() })
  const geminiChoice = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-hover-highlight-row]'))
    .find((btn) => btn.textContent?.includes('Gemini 2.5 Pro'))!
  assert.ok(geminiChoice, 'unlocks available models after turning off Default toggle')
  await act(async () => { geminiChoice.click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(preferencePatches.at(-1), {
    delegateModel: { provider: 'google', id: 'gemini-2.5-pro' },
    delegateThinkingLevel: null
  })

  // Step thinking level up inside ModelThinkingPicker and verify delegateThinkingLevel persists.
  const thinkingUpBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Raise thinking effort"]')!
  assert.ok(thinkingUpBtn, 'renders thinking-level controls for Bot default execution model')
  await act(async () => { thinkingUpBtn.click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(preferencePatches.at(-1), { delegateThinkingLevel: 'off' })

  // Turning Default switch back on clears both delegateModel and delegateThinkingLevel.
  await act(async () => { defaultSwitch.click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(preferencePatches.at(-1), { delegateModel: null, delegateThinkingLevel: null })

  // Save failure preserves store error and surfaces alert in BotPane.
  failPreferenceSave = new Error('Disk full while saving Bot state')
  const starOption = settingsHost.querySelector<HTMLButtonElement>('[data-bot-avatar-option="star"]')!
  await act(async () => { starOption.click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.ok(useBotStore.getState().error?.includes('Disk full'), 'preserves failure message in store error')
  assert.ok(settingsHost.querySelector('[role="alert"]')?.textContent?.includes('Disk full'), 'displays save error alert in BotPane')

  await act(async () => {
    settingsRoot.unmount()
    syncOrbRoot.unmount()
    syncPageRoot.unmount()
  })
}

async function staleSnapshotFixture() {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })

  let snapshotCalls = 0
  let resolveSecond!: (snapshot: BotSnapshot) => void
  const staleWorkspaceSnapshot = (cursor: number): BotSnapshot => ({
    eventCursor: cursor,
    state: {
      version: 1,
      sessionId: 'bot-session-race',
      cwd: '/pig/bot/workspace',
      lastSurface: 'workspace',
      archivedSessions: [],
      createdAt: 1000,
      updatedAt: 1000
    },
    timeline: [],
    tasks: [],
    streaming: false,
    unreadCount: 0,
    approvals: [],
    controls: null,
    permissionMode: 'full-access'
  })

  Object.assign(window, {
    api: {
      bot: {
        getSnapshot: async () => {
          snapshotCalls += 1
          if (snapshotCalls === 1) throw new Error('Initial snapshot failed')
          return new Promise<BotSnapshot>((resolve) => { resolveSecond = resolve })
        },
        setSurface: async (surface: 'workspace' | 'bot') => ({
          version: 1 as const,
          sessionId: 'bot-session-race',
          cwd: '/pig/bot/workspace',
          lastSurface: surface,
          archivedSessions: [],
          createdAt: 1000,
          updatedAt: 2000
        }),
        onEvent: () => () => {}
      }
    }
  })

  const { useBotStore } = await import('../src/renderer/src/stores/bot')

  // 1. Initial boot snapshot fails; store stays unloaded & closed.
  await useBotStore.getState().init()
  assert.equal(useBotStore.getState().loaded, false)
  assert.equal(useBotStore.getState().open, false)
  assert.ok(useBotStore.getState().error)

  // 2. User manually opens Bot, triggering a retry init() whose stale snapshot still says lastSurface='workspace'.
  useBotStore.getState().openBot()
  assert.equal(useBotStore.getState().open, true)
  assert.equal(snapshotCalls, 2)

  resolveSecond(staleWorkspaceSnapshot(1))
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(useBotStore.getState().loaded, true)
  assert.equal(useBotStore.getState().open, true, 'stale workspace snapshot must not close Bot after user opened it')
}

async function botPaneLoadRetryFixture() {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

  let snapshotCalls = 0
  const savedSnapshot: BotSnapshot = {
    eventCursor: 3,
    state: {
      version: 1,
      sessionId: 'bot-session-saved',
      cwd: '/pig/bot/workspace',
      lastSurface: 'bot',
      avatar: 'cat',
      delegateModel: { provider: 'google', id: 'gemini-2.5-pro' },
      delegateThinkingLevel: 'high',
      archivedSessions: [],
      createdAt: 1000,
      updatedAt: 2000
    },
    timeline: [],
    tasks: [],
    streaming: false,
    unreadCount: 0,
    approvals: [],
    controls: null,
    permissionMode: 'full-access'
  }

  Object.assign(window, {
    api: {
      bot: {
        getSnapshot: async () => {
          snapshotCalls += 1
          if (snapshotCalls === 1) throw new Error('Snapshot store unavailable')
          return savedSnapshot
        },
        onEvent: () => () => {}
      },
      getScopedModels: async () => ({
        patterns: [],
        selections: [],
        missingProviderPatterns: [],
        models: [],
        warnings: []
      }),
      onScopedModelsChanged: () => () => {}
    }
  })

  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
  const { useBotStore } = await import('../src/renderer/src/stores/bot')
  const { useModelCatalogStore } = await import('../src/renderer/src/stores/model-catalog')
  const { BotPane } = await import('../src/renderer/src/components/settings/BotPane')

  useModelCatalogStore.setState({
    models: [{
      provider: 'google',
      id: 'gemini-2.5-pro',
      name: 'Gemini 2.5 Pro',
      providerName: 'Google',
      contextWindow: 1_000_000,
      reasoning: true,
      thinkingLevels: ['off', 'low', 'medium', 'high']
    }]
  })

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)

  await act(async () => {
    root.render(h(TooltipProvider, null, h(BotPane, { active: true })))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  // 1. Initial load failure surfaces alert + visible retry action, hides default editable controls, and does not auto-retry loop.
  assert.equal(snapshotCalls, 1, 'initial BotPane load does not enter an automatic retry loop on failure')
  assert.equal(useBotStore.getState().loaded, false)
  assert.ok(host.querySelector('[role="alert"]')?.textContent?.includes('Snapshot store unavailable'))
  assert.equal(host.querySelectorAll('[data-bot-avatar-option]').length, 0, 'does not render default avatar options before load succeeds')
  assert.equal(host.querySelector('[role="radiogroup"]'), null, 'hides avatar editor while snapshot is unloaded')

  const retryBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
    .find((btn) => btn.textContent?.includes('Retry') || btn.textContent?.includes('重试'))
  assert.ok(retryBtn, 'exposes a visible retry button when initial snapshot fails')

  // 2. Manual retry loads saved settings without restoring lastSurface='bot' to navigate away from Settings.
  await act(async () => { retryBtn.click() })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  assert.equal(snapshotCalls, 2, 'manual retry calls getSnapshot once')
  assert.equal(useBotStore.getState().loaded, true)
  assert.equal(useBotStore.getState().open, false, 'retrying from BotPane must not restore lastSurface=bot and navigate away')
  assert.equal(host.querySelector('[role="alert"]'), null, 'clears load error alert after retry succeeds')
  assert.equal(
    host.querySelector('[data-bot-avatar-option="cat"]')?.getAttribute('aria-checked'),
    'true',
    'renders saved avatar after retry succeeds'
  )
  assert.ok(host.textContent?.includes('Gemini 2.5 Pro'), 'renders saved delegateModel after retry succeeds')
  assert.ok(
    host.textContent?.includes('High') || host.textContent?.includes('高'),
    'renders saved delegateThinkingLevel after retry succeeds'
  )

  await act(async () => { root.unmount() })
}

async function botTransitionFixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const noop = () => {}

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      media: '',
      onchange: null,
      addListener: noop,
      removeListener: noop,
      addEventListener: noop,
      removeEventListener: noop,
      dispatchEvent: () => false
    })
  })
  Object.assign(globalThis, { requestIdleCallback: () => 0, cancelIdleCallback: noop })
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })

  const botSnapshot = {
    state: {
      version: 1 as const,
      sessionId: 'bot-session-transition',
      cwd: '/pig/bot/workspace',
      lastSurface: 'workspace' as const,
      avatar: 'clover' as const,
      archivedSessions: [],
      createdAt: 1000,
      updatedAt: 1000
    },
    timeline: [{ id: 'm-1', kind: 'assistant' as const, messageType: 'text' as const, content: 'Ready', createdAt: 1000 }],
    tasks: [],
    streaming: false,
    activityPhase: 'idle' as const,
    streamingReply: null,
    unreadCount: 0,
    approvals: [],
    controls: {
      model: null,
      thinkingLevel: 'off' as const,
      thinkingLevels: ['off' as const],
      sessionName: null,
      contextUsage: null,
      followUpMessages: [],
      steeringMessages: []
    },
    permissionMode: 'full-access' as const
  }

  Object.assign(window, {
    api: {
      platform: 'darwin',
      supportsGlass: true,
      notifyStartupReady: noop,
      saveOpenToolTabs: async () => {},
      saveOpenSplitLayouts: async () => {},
      getSettings: async () => ({}),
      onSettingsChanged: () => noop,
      onSettingsSurface: () => noop,
      onSettingsAgentUpdated: () => noop,
      undoAgentSettingsUpdate: async () => ({ ok: true }),
      onQuitConfirm: () => noop,
      onNotificationClick: () => noop,
      setVisibleNotificationSessions: async () => {},
      getCommands: async () => [],
      isMemoryEnabled: async () => false,
      listSubagents: async () => [],
      onSubagentsChanged: () => noop,
      onMcpChanged: () => noop,
      onPluginsChanged: () => noop,
      onScopedModelsChanged: () => noop,
      listModels: async () => [],
      getModelSettings: async () => ({ defaultModel: null, thinkingLevel: 'off', scopedModels: [] }),
      browser: { onShortcutRequested: () => noop },
      bookmarks: { list: async () => ({ revision: 0, items: [] }), onChanged: () => noop },
      processes: { list: async () => [], onChanged: () => noop },
      permissions: {
        getSessionPermission: async () => ({ mode: 'default', overridden: false }),
        getPermissions: async () => ({ defaultMode: 'default', domains: [], projects: [], sandbox: { state: 'ready' } }),
        onPermissionsChanged: () => noop
      },
      conversationFeatures: { onChanged: () => noop },
      getSidebarPrefs: async () => ({ sidebarTab: 'projects', split: 0.5, reviewOpen: false }),
      setSidebarPrefs: async () => ({ sidebarTab: 'projects', split: 0.5, reviewOpen: false }),
      kanban: { getSnapshot: async () => ({ version: 1, nextNumber: 1, items: [] }), onChanged: () => noop },
      bot: {
        getSnapshot: async () => botSnapshot,
        onEvent: () => noop,
        setSurface: async () => {},
        updatePreferences: async () => botSnapshot.state
      }
    }
  })

  for (const name of [
    'useEventBridge',
    'useSessionNames',
    'useSessionWindows',
    'useWorktreeDeletions',
    'useBrowserAgentRequests',
    'useTerminalAgentRequests',
    'useSessionAgentRequests',
    'useModelCatalog'
  ]) {
    mock.module(`../src/renderer/src/hooks/${name}`, () => ({ [name]: noop }))
  }
  const reactModule = await import('react')
  mock.module('../src/renderer/src/components/sidebar/use-sidebar-preferences', () => ({
    useSidebarPreferences: () => {
      const [tab, setTab] = reactModule.useState<'projects' | 'kanban'>('projects')
      return { tab, setTab, ready: true, error: null }
    }
  }))
  mock.module('../src/renderer/src/components/sidebar/use-space-workspace-sync', () => ({
    useSpaceWorkspaceSync: () => ({ activeSpace: null, spaceProjects: [] })
  }))
  for (const [path, name] of [
    ['Sidebar', 'Sidebar'],
    ['Composer', 'Composer'],
    ['SessionGreeting', 'SessionGreeting'],
    ['ChatView', 'ChatView'],
    ['panel/WorkspacePanel', 'WorkspacePanel'],
    ['ProjectSessionHome', 'ProjectSessionHome'],
    ['SystemPluginUI', 'SystemPluginUI'],
    ['ExtensionUI', 'ExtensionUI'],
    ['projects/ProjectPickerDialog', 'ProjectPickerDialog'],
    ['projects/MoveProjectDialog', 'MoveProjectDialog'],
    ['subagents/SubagentTranscriptDialog', 'SubagentTranscriptDialog'],
    ['subagents/SubagentCloseConfirm', 'SubagentCloseConfirm'],
    ['kanban/KanbanView', 'KanbanView'],
    ['kanban/KanbanHeader', 'KanbanHeader'],
    ['QuitConfirm', 'QuitConfirm']
  ]) {
    mock.module(`../src/renderer/src/components/${path}`, () => ({ [name]: () => null }))
  }
  mock.module('../src/renderer/src/lib/highlight', () => ({ prewarmHighlighter: noop, useHighlightHtml: () => undefined }))
  mock.module('react-resizable-panels', () => ({
    Group: ({ children }: { children?: unknown }) => children ?? null,
    Panel: ({ children }: { children?: unknown }) => children ?? null,
    Separator: () => null
  }))

  let startViewTransitionCalls = 0
  Object.defineProperty(document, 'startViewTransition', {
    configurable: true,
    value: () => {
      startViewTransitionCalls += 1
      throw new Error('Bot radial reveal must not invoke document.startViewTransition')
    }
  })
  interface TransitionAnim {
    target: HTMLElement
    frames: PropertyIndexedKeyframes
    options: KeyframeAnimationOptions
    progress: number
    cancelled: boolean
    onfinish: (() => void) | null
    oncancel: (() => void) | null
    effect: { getComputedTiming: () => { progress: number } }
    cancel: () => void
  }
  const transitionAnims: TransitionAnim[] = []
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    value(this: HTMLElement, frames: PropertyIndexedKeyframes, options: KeyframeAnimationOptions) {
      const anim: TransitionAnim = {
        target: this,
        frames,
        options,
        progress: 0,
        cancelled: false,
        onfinish: null,
        oncancel: null,
        effect: { getComputedTiming: () => ({ progress: anim.progress }) },
        cancel: () => { anim.cancelled = true }
      }
      if ('--stage-reveal-radius' in frames) transitionAnims.push(anim)
      return anim as unknown as Animation
    }
  })

  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
  const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
  const { useDiffStore } = await import('../src/renderer/src/stores/diff')
  const { getBotOrbAnchor, useBotStore } = await import('../src/renderer/src/stores/bot')

  useSettingsStore.setState({ locale: 'en', localeSetting: 'en', loaded: true, load: async () => {} })
  useDiffStore.setState({ reviewReady: true, loadReviewPrefs: async () => {} })
  useSessionsStore.setState({
    projects: [],
    openTabs: [],
    activeTabId: null,
    currentProjectCwd: null,
    workspaceRestoreReady: true,
    initializeProjectWorkspaces: async () => {}
  })
  useBotStore.setState({
    loaded: true,
    loading: false,
    open: false,
    state: botSnapshot.state,
    timeline: botSnapshot.timeline,
    tasks: [],
    approvals: [],
    controls: botSnapshot.controls,
    init: async () => {}
  })

  const { default: App } = await import('../src/renderer/src/App')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)

  try {
    await act(async () => { root.render(h(App)) })

    const wsShell = host.querySelector<HTMLElement>('[data-workspace-shell]')!
    const wsOrb = wsShell.querySelector<HTMLButtonElement>('[data-bot-orb-button]')!
    assert.ok(wsShell && !wsShell.classList.contains('hidden'), 'starts in workspace')
    assert.equal(getBotOrbAnchor(), wsOrb, 'workspace orb owns radial anchor before entering Bot')

    // 1. Workspace -> Bot starts two-layer live radial reveal without calling document.startViewTransition.
    await act(async () => {
      useBotStore.getState().openBot(wsOrb)
    })
    assert.equal(startViewTransitionCalls, 0, 'never uses document.startViewTransition for stage reveals')
    const botPage = host.querySelector<HTMLElement>('[data-bot-page]')
    assert.ok(botPage, 'mounts BotPage immediately without blank/crash')
    assert.equal(document.documentElement.dataset.stageReveal, 'expand')
    assert.equal(botPage.dataset.revealRole, 'inner')
    assert.equal(wsShell.dataset.revealRole, 'outer')
    assert.equal(botPage.classList.contains('hidden'), false)
    assert.equal(wsShell.classList.contains('hidden'), false, 'keeps both shells stacked during radial reveal')
    assert.equal(botPage.hasAttribute('data-bot-overlay'), true)
    assert.equal(botPage.hasAttribute('data-stage-overlay'), true)
    assert.equal(transitionAnims.length, 2)
    const [expandBotAnim] = transitionAnims
    const botOrb = botPage.querySelector<HTMLButtonElement>('[data-bot-orb-button]')!
    assert.equal(getBotOrbAnchor(), botOrb, 'BotPage orb takes radial anchor once expanding')

    // 2. Clicking mid-expand (at 40% progress) reverses smoothly from the exact current radius back to Workspace.
    expandBotAnim.progress = 0.4
    const [, fullRadius] = (expandBotAnim.frames['--stage-reveal-radius'] as string[]).map(parseFloat)
    await act(async () => {
      useBotStore.getState().closeBot(botOrb)
    })
    assert.equal(document.documentElement.dataset.stageReveal, 'collapse')
    assert.equal(expandBotAnim.cancelled, true)
    assert.equal(transitionAnims.length, 4)
    const [collapseBotAnim] = transitionAnims.slice(2)
    const [revFrom, revTo] = (collapseBotAnim.frames['--stage-reveal-radius'] as string[]).map(parseFloat)
    assert.ok(Math.abs(revFrom - fullRadius * 0.4) < 0.01, 'reverses from exact mid-flight radius')
    assert.equal(revTo, 0)
    assert.equal(botPage.classList.contains('hidden'), false, 'keeps BotPage visible while shrinking back')
    assert.equal(getBotOrbAnchor(), wsOrb, 'workspace orb reclaims radial anchor while collapsing')

    // 3. Finishing the collapse settles cleanly: BotPage stays mounted hidden & inert without overlay attrs.
    await act(async () => {
      collapseBotAnim.onfinish?.()
    })
    assert.equal(document.documentElement.dataset.stageReveal, undefined)
    assert.equal(host.querySelector('[data-bot-page]'), botPage, 'keeps BotPage mounted while hidden')
    assert.equal(botPage.classList.contains('hidden'), true)
    assert.equal(botPage.getAttribute('aria-hidden'), 'true')
    assert.equal(botPage.hasAttribute('data-bot-overlay'), false, 'hidden BotPage never triggers native browser occlusion')
    assert.equal(botPage.hasAttribute('data-stage-overlay'), false)
    assert.equal(wsShell.classList.contains('hidden'), false)

    // 4. Re-entering Bot reuses the exact retained DOM node and finishes cleanly into Bot mode.
    await act(async () => {
      useBotStore.getState().openBot(wsOrb)
    })
    assert.equal(host.querySelector('[data-bot-page]'), botPage, 'reuses retained BotPage instance without remounting')
    assert.equal(transitionAnims.length, 6)
    await act(async () => {
      transitionAnims[4].onfinish?.()
    })
    assert.equal(document.documentElement.dataset.stageReveal, undefined)
    assert.equal(botPage.classList.contains('hidden'), false)
    assert.equal(wsShell.classList.contains('hidden'), true)

    // 5. Bot -> Kanban expands full-window KanbanPage directly over BotPage (never flashing Workspace).
    const botKanbanBtn = botPage.querySelector<HTMLButtonElement>('[data-bot-open-kanban]')!
    assert.ok(botKanbanBtn, 'BotPage renders Kanban toggle button')
    await act(async () => {
      botKanbanBtn.click()
    })
    assert.equal(useBotStore.getState().open, false, 'opening Kanban from Bot closes Bot')
    const kanbanPage = host.querySelector<HTMLElement>('[data-kanban-page]')!
    assert.ok(kanbanPage, 'mounts full-window KanbanPage sibling')
    assert.equal(document.documentElement.dataset.stageReveal, 'expand')
    assert.equal(kanbanPage.dataset.revealRole, 'inner')
    assert.equal(botPage.dataset.revealRole, 'outer')
    assert.equal(wsShell.classList.contains('hidden'), true, 'Workspace stays hidden during Bot -> Kanban reveal')
    assert.equal(transitionAnims.length, 8)
    await act(async () => {
      transitionAnims[6].onfinish?.()
    })
    assert.equal(document.documentElement.dataset.stageReveal, undefined)
    assert.equal(kanbanPage.classList.contains('hidden'), false)
    assert.equal(botPage.classList.contains('hidden'), true)
    assert.equal(kanbanPage.hasAttribute('data-stage-overlay'), true)

    // 6. Kanban filter drawer lists only projects that have issues, activates primary orb tint, and clips stage.
    const { useKanbanStore } = await import('../src/renderer/src/stores/kanban')
    await act(async () => {
      useSessionsStore.setState({
        projects: [
          { cwd: '/repo/with-issue', name: 'with-issue', sessions: [] },
          { cwd: '/repo/empty-proj', name: 'empty-proj', sessions: [] }
        ]
      })
      useKanbanStore.setState({
        loaded: true,
        items: [{
          id: 'issue-1',
          number: 1,
          title: 'Active task',
          description: '',
          status: 'todo',
          priority: 'medium',
          projectCwd: '/repo/with-issue',
          labels: [],
          images: [],
          linkedSessions: [],
          linkedBotTaskIds: [],
          sortOrder: 1000,
          createdAt: 1000,
          updatedAt: 1000,
          completedAt: null
        }]
      })
    })
    const filterTrigger = kanbanPage.querySelector<HTMLButtonElement>('[data-kanban-filter-trigger]')!
    const kanbanStage = kanbanPage.querySelector<HTMLElement>('[data-kanban-stage]')!
    assert.ok(filterTrigger && kanbanStage)
    assert.equal(kanbanStage.getAttribute('data-overlay-clip'), null)
    assert.equal(filterTrigger.hasAttribute('data-kanban-filter-active'), false)
    await act(async () => {
      filterTrigger.click()
    })
    const drawer = kanbanPage.querySelector<HTMLElement>('[data-kanban-filter-drawer]')!
    assert.ok(drawer, 'opens slide-over Kanban filter drawer')
    assert.ok(drawer.querySelector('[data-kanban-scope="/repo/with-issue"]'), 'lists projects with Kanban issues')
    assert.equal(drawer.querySelector('[data-kanban-scope="/repo/empty-proj"]'), null, 'omits projects without Kanban issues')
    assert.equal(drawer.querySelector('[data-kanban-scope="unassigned"]'), null, 'omits unassigned when no unassigned issues exist')
    assert.equal(kanbanStage.getAttribute('data-overlay-clip'), 'left', 'clips Kanban stage beneath filter drawer')
    await act(async () => {
      drawer.querySelector<HTMLButtonElement>('[data-kanban-scope="/repo/with-issue"]')!.click()
    })
    assert.equal(filterTrigger.hasAttribute('data-kanban-filter-active'), true, 'marks filter trigger active when filtered')
    assert.ok(filterTrigger.classList.contains('bg-primary'), 'uses tinted primary glass orb instead of overlaid dot')
    assert.equal(filterTrigger.querySelector('[data-kanban-filter-dot]'), null)
    await act(async () => {
      useKanbanStore.getState().clearFilters()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    assert.equal(kanbanStage.getAttribute('data-overlay-clip'), null, 'Escape closes filter drawer while staying on Kanban')
    assert.equal(kanbanPage.classList.contains('hidden'), false)

    // 7. Kanban -> Bot expands Bot directly over Kanban; exiting Bot returns to Workspace.
    const kanbanBotOrb = kanbanPage.querySelector<HTMLButtonElement>('[data-bot-orb-button]')!
    assert.equal(getBotOrbAnchor(), kanbanBotOrb, 'KanbanPage orb owns radial anchor while Kanban is active')
    await act(async () => {
      kanbanBotOrb.click()
    })
    assert.equal(useBotStore.getState().open, true)
    assert.equal(document.documentElement.dataset.stageReveal, 'expand')
    assert.equal(botPage.dataset.revealRole, 'inner')
    assert.equal(kanbanPage.dataset.revealRole, 'outer')
    assert.equal(wsShell.classList.contains('hidden'), true)
    assert.equal(transitionAnims.length, 10)
    await act(async () => {
      transitionAnims[8].onfinish?.()
    })
    assert.equal(botPage.classList.contains('hidden'), false)
    assert.equal(kanbanPage.classList.contains('hidden'), true)

    await act(async () => {
      useBotStore.getState().closeBot(botOrb)
    })
    await act(async () => {
      transitionAnims[10].onfinish?.()
    })
    assert.equal(useBotStore.getState().open, false)
    assert.equal(wsShell.classList.contains('hidden'), false, 'exiting Bot returns to Workspace')
    assert.equal(kanbanPage.classList.contains('hidden'), true)

    // 8. Workspace -> Kanban -> Workspace uses radial expand/collapse and retains the KanbanPage DOM node.
    const wsKanbanBtn = wsShell.querySelector<HTMLButtonElement>('[data-kanban-toggle]')!
    await act(async () => {
      wsKanbanBtn.click()
    })
    assert.equal(host.querySelector('[data-kanban-page]'), kanbanPage, 'reuses retained KanbanPage instance without remounting')
    assert.equal(document.documentElement.dataset.stageReveal, 'expand')
    assert.equal(kanbanPage.dataset.revealRole, 'inner')
    assert.equal(wsShell.dataset.revealRole, 'outer')
    await act(async () => {
      transitionAnims[12].onfinish?.()
    })
    assert.equal(kanbanPage.classList.contains('hidden'), false)
    assert.equal(wsShell.classList.contains('hidden'), true)

    const backBtn = kanbanPage.querySelector<HTMLButtonElement>('[data-kanban-back]')!
    await act(async () => {
      backBtn.click()
    })
    assert.equal(document.documentElement.dataset.stageReveal, 'collapse')
    assert.equal(kanbanPage.dataset.revealRole, 'inner')
    assert.equal(wsShell.dataset.revealRole, 'outer')
    await act(async () => {
      transitionAnims[14].onfinish?.()
    })
    assert.equal(wsShell.classList.contains('hidden'), false)
    assert.equal(kanbanPage.classList.contains('hidden'), true)
    assert.equal(kanbanPage.hasAttribute('data-stage-overlay'), false)
    assert.equal(useBotStore.getState().open, false)
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    await GlobalRegistrator.unregister()
  }
}

async function botWindowFixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const noop = () => {}

  const allItems: import('../src/shared/bot').BotTimelineItem[] = Array.from({ length: 120 }, (_, i) =>
    i % 2 === 0
      ? { id: `m-${i}`, kind: 'user', text: `User prompt ${i}`, createdAt: 1000 + i }
      : { id: `m-${i}`, kind: 'assistant', messageType: 'text', content: `Bot reply ${i}`, createdAt: 1000 + i }
  )
  const pageRequests: Array<{ before: number; limit?: number }> = []
  let deferNextPage: ((page: import('../src/shared/bot').BotTimelinePage) => void) | null = null
  const reactionCalls: Array<{ messageId: string; emoji: string }> = []
  let failNextReaction = false
  const windowSends: Array<Parameters<import('../src/shared/bot').BotApi['sendMessage']>[0]> = []

  Object.assign(window, {
    api: {
      platform: 'darwin',
      supportsGlass: false,
      onSettingsChanged: () => noop,
      onSettingsAgentUpdated: () => noop,
      undoAgentSettingsUpdate: async () => ({ ok: true }),
      onScopedModelsChanged: () => noop,
      listModels: async () => [],
      getModelSettings: async () => ({ defaultModel: null, thinkingLevel: 'off', scopedModels: [] }),
      kanban: { getSnapshot: async () => ({ version: 1, nextNumber: 1, items: [] }), onChanged: () => noop },
      bot: {
        getSnapshot: async (): Promise<BotSnapshot> => ({
          state: {
            version: 1,
            sessionId: 'bot-window-session',
            cwd: '/pig/bot/workspace',
            lastSurface: 'bot',
            avatar: 'clover',
            archivedSessions: [],
            createdAt: 1000,
            updatedAt: 1000
          },
          timeline: allItems.slice(60),
          timelineStart: 60,
          timelineTotal: 120,
          tasks: [],
          streaming: false,
          activityPhase: 'waiting',
          streamingReply: null,
          unreadCount: 0,
          approvals: [],
          controls: {
            model: null,
            thinkingLevel: 'off',
            thinkingLevels: ['off'],
            contextUsage: null,
            followUpMessages: [],
            steeringMessages: []
          },
          permissionMode: 'full-access'
        }),
        getTimelinePage: async (opts: { before: number; limit?: number }) => {
          pageRequests.push(opts)
          if (deferNextPage) {
            return new Promise<import('../src/shared/bot').BotTimelinePage>((resolve) => {
              deferNextPage = resolve
            })
          }
          const limit = opts.limit ?? 60
          const end = Math.min(allItems.length, opts.before)
          const start = Math.max(0, end - limit)
          return { items: allItems.slice(start, end), start, total: allItems.length }
        },
        onEvent: () => noop,
        setSurface: async () => {},
        setComposerActivity: async () => {},
        updatePreferences: async () => ({}),
        toggleReaction: async (messageId: string, emoji: import('../src/shared/bot').BotReactionEmoji) => {
          reactionCalls.push({ messageId, emoji })
          if (failNextReaction) {
            failNextReaction = false
            throw new Error('reaction write failed')
          }
          const current = useBotStore.getState().timeline.find((i) => i.id === messageId)
          return (current && (current.kind === 'user' || current.kind === 'assistant') ? current.reactions : undefined) ?? []
        },
        sendMessage: async (input: Parameters<import('../src/shared/bot').BotApi['sendMessage']>[0]) => {
          windowSends.push(input)
          return {
            id: `sent-${windowSends.length}`,
            kind: 'user' as const,
            text: input.text,
            ...(input.replyTo ? { replyTo: input.replyTo } : {}),
            createdAt: 5000 + windowSends.length
          }
        }
      }
    }
  })

  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
  const { useBotStore } = await import('../src/renderer/src/stores/bot')
  const { BotPage } = await import('../src/renderer/src/components/bot/BotPage')
  const { BOT_INITIAL_ITEMS, BOT_WINDOW_ITEMS } = await import('../src/renderer/src/components/bot/useBotTimelineScroll')

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)

  try {
    await act(async () => {
      await useBotStore.getState().init({ restoreSurface: true })
    })
    assert.equal(useBotStore.getState().timeline.length, 60, 'initial snapshot holds 60-item tail')
    assert.equal(useBotStore.getState().timelineStart, 60)

    await act(async () => {
      root.render(h(TooltipProvider, null, h(BotPage, { onJumpToWorkspace: noop })))
    })

    const mountedIds = () =>
      [...host.querySelectorAll<HTMLElement>('[data-bot-row-id]')].map((el) => el.dataset.botRowId!)

    // 1. Initial DOM mounts only BOT_INITIAL_ITEMS (24) from the tail, not all 60 or 120.
    let ids = mountedIds()
    assert.equal(ids.length, BOT_INITIAL_ITEMS, 'mounts only initial tail slice in DOM')
    assert.equal(ids[0], 'm-96')
    assert.equal(ids.at(-1), 'm-119')
    assert.ok(host.querySelector('[data-bot-load-older]'), 'shows Load older button above tail slice')
    assert.equal(host.querySelector('[data-bot-scroll-down]'), null)

    // 2. Clicking Load older slides mounted window upward without exceeding BOT_WINDOW_ITEMS (48).
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-bot-load-older]')!.click()
    })
    ids = mountedIds()
    assert.equal(ids.length, BOT_WINDOW_ITEMS)
    assert.equal(ids[0], 'm-72')
    assert.equal(ids.at(-1), 'm-119')

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-bot-load-older]')!.click()
    })
    ids = mountedIds()
    assert.equal(ids.length, BOT_WINDOW_ITEMS, 'slides window instead of growing DOM unboundedly')
    assert.equal(ids[0], 'm-60')
    assert.equal(ids.at(-1), 'm-107')
    assert.ok(host.querySelector('[data-bot-scroll-down]'), 'shows scroll-down hint when tail is slid off-screen')
    assert.equal(pageRequests.length, 0, 'does not hit IPC while buffered items remain above')

    // 3. Clicking Load older at visibleStart=0 with timelineStart=60 fetches older page over IPC.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-bot-load-older]')!.click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    assert.deepEqual(pageRequests, [{ before: 60, limit: 60 }])
    assert.equal(useBotStore.getState().timelineStart, 0)
    assert.equal(useBotStore.getState().timeline.length, 120)
    ids = mountedIds()
    assert.equal(ids.length, BOT_WINDOW_ITEMS, 'keeps DOM bounded after prepending disk page')
    assert.equal(ids[0], 'm-36', 'mounts one slide above the previous top item seamlessly')

    // 4. Sending a new user message while scrolled up snaps window straight back to the newest tail.
    await act(async () => {
      useBotStore.getState().applyEvent({
        type: 'timeline_item',
        item: { id: 'm-120', kind: 'user', text: 'Fresh prompt', createdAt: 9999 }
      })
    })
    ids = mountedIds()
    assert.equal(ids.length, BOT_INITIAL_ITEMS)
    assert.equal(ids.at(-1), 'm-120')
    assert.equal(host.querySelector('[data-bot-scroll-down]'), null)

    // 5. Stale in-flight getTimelinePage response after timeline_replaced (reset) is discarded.
    await act(async () => {
      useBotStore.setState({ timeline: allItems.slice(60), timelineStart: 60 })
    })
    let resolveStale!: (page: import('../src/shared/bot').BotTimelinePage) => void
    deferNextPage = (page) => { resolveStale(page) }
    const pendingLoad = useBotStore.getState().loadOlderTimeline()
    resolveStale = deferNextPage
    await act(async () => {
      useBotStore.getState().applyEvent({ type: 'timeline_replaced', timeline: [] })
    })
    await act(async () => {
      resolveStale({ items: allItems.slice(0, 60), start: 0, total: 120 })
      await pendingLoad
    })
    assert.equal(useBotStore.getState().timeline.length, 0, 'discards stale older page after reset')
    assert.equal(useBotStore.getState().timelineStart, 0)

    // 6. Multi-task delivery (`>= 2` taskIds) folds cards behind a single summary disclosure; single-task stays expanded.
    const tA = makeTask({
      taskId: 'merge-a',
      title: 'Fix parser',
      status: 'completed',
      latestReceipt: { summary: 'ok', changedFiles: [{ path: 'a.ts', status: 'modified', added: 12, removed: 4 }], totalAdded: 12, totalRemoved: 4, collectedAt: 100 }
    })
    const tB = makeTask({
      taskId: 'merge-b',
      title: 'Fix lexer',
      status: 'completed',
      latestReceipt: { summary: 'ok', changedFiles: [{ path: 'b.ts', status: 'modified', added: 8, removed: 3 }], totalAdded: 8, totalRemoved: 3, collectedAt: 100 }
    })
    const tSingle = makeTask({
      taskId: 'single-c',
      title: 'Single check',
      status: 'completed'
    })
    await act(async () => {
      useBotStore.setState({
        tasks: [tA, tB, tSingle],
        timeline: [
          {
            id: 'deliv-single',
            kind: 'assistant',
            messageType: 'delivery',
            content: '单项检查完了。',
            taskIds: ['single-c'],
            createdAt: 2000
          },
          {
            id: 'deliv-merged',
            kind: 'assistant',
            messageType: 'delivery',
            content: '两件事都弄妥了！',
            taskIds: ['merge-a', 'merge-b'],
            createdAt: 2001
          }
        ],
        timelineStart: 0
      })
    })
    const singleRow = host.querySelector('[data-bot-row-id="deliv-single"]')!
    const mergedRow = host.querySelector('[data-bot-row-id="deliv-merged"]')!
    assert.equal(singleRow.querySelector('[data-bot-merged-tasks]'), null, 'single-task delivery renders card directly')
    assert.ok(singleRow.textContent?.includes('Single check'))

    const mergedTrigger = mergedRow.querySelector<HTMLButtonElement>('[data-bot-merged-tasks-trigger]')
    assert.ok(mergedTrigger, 'multi-task delivery renders folded summary trigger')
    assert.equal(mergedTrigger.getAttribute('aria-expanded'), 'false', 'multi-task cards start collapsed to avoid flooding chat')
    assert.ok(mergedTrigger.textContent?.includes('+20') && mergedTrigger.textContent?.includes('−7'), 'aggregates diff counts across merged tasks')
    assert.equal(mergedRow.textContent?.includes('Fix parser'), false)
    await act(async () => { mergedTrigger.click() })
    assert.equal(mergedTrigger.getAttribute('aria-expanded'), 'true')
    assert.ok(mergedRow.textContent?.includes('Fix parser') && mergedRow.textContent?.includes('Fix lexer'), 'expanding reveals individual task cards')

    // 7. Notice-reporting turn shows task-specific completion copy instead of playful WaitLine jokes.
    await act(async () => {
      useBotStore.getState().applyEvent({
        type: 'streaming_changed',
        streaming: true,
        activityPhase: 'thinking',
        reportingTaskIds: ['merge-a']
      })
    })
    const reportingHint = host.querySelector('[data-bot-reporting-hint]')
    assert.ok(reportingHint, 'renders task-reporting hint when reportingTaskIds is non-empty')
    assert.equal(host.querySelector('[data-wait-line]'), null, 'suppresses generic WaitLine jokes during task report')
    assert.ok(reportingHint.textContent?.includes('Fix parser'), 'names the completed task being reported')

    await act(async () => {
      useBotStore.getState().applyEvent({
        type: 'streaming_changed',
        streaming: true,
        activityPhase: 'thinking',
        reportingTaskIds: ['merge-a', 'merge-b']
      })
    })
    assert.ok(host.querySelector('[data-bot-reporting-hint]')?.textContent?.includes('2'), 'summarizes multi-task report count')

    await act(async () => {
      useBotStore.getState().applyEvent({
        type: 'streaming_changed',
        streaming: true,
        activityPhase: 'thinking'
      })
    })
    assert.equal(host.querySelector('[data-bot-reporting-hint]'), null, 'normal user turn uses WaitLine instead of reporting hint')
    assert.ok(host.querySelector('[data-wait-line]'))

    await act(async () => {
      useBotStore.getState().applyEvent({
        type: 'streaming_changed',
        streaming: false,
        activityPhase: 'waiting'
      })
    })

    // 8. Bidirectional Tapback reactions via shadcn Bubble + BubbleReactions + full/partial quote-reply + jump-to-message.
    const assistantBubble = host.querySelector<HTMLElement>('[data-bot-row-id="deliv-single"] [data-slot="bubble"][data-bot-assistant-bubble]')
    assert.ok(assistantBubble, 'renders Bot reply inside shadcn Bubble component')

    await act(async () => {
      useBotStore.getState().applyEvent({
        type: 'reaction_updated',
        messageId: 'deliv-single',
        reactions: [{ emoji: '👍', actor: 'bot', createdAt: 2100 }]
      })
    })
    const bubbleReactions = host.querySelector<HTMLElement>('[data-bot-row-id="deliv-single"] [data-slot="bubble-reactions"]')
    assert.ok(bubbleReactions, 'mounts shadcn BubbleReactions cluster onto Bot Bubble')
    let pill = host.querySelector<HTMLButtonElement>('[data-bot-row-id="deliv-single"] [data-bot-reaction-pill="👍"]')
    assert.ok(pill, 'renders Bot reaction inside BubbleReactions')
    assert.equal(pill.hasAttribute('data-bot-reacted'), true)
    assert.equal(pill.hasAttribute('data-user-reacted'), false)
    assert.equal(host.querySelector('[data-bot-row-id="deliv-single"] [data-bot-reaction-count]'), null, 'single reaction omits +N suffix')

    // User clicks existing emoji inside BubbleReactions -> joins reaction (+1 suffix)
    await act(async () => { pill!.click() })
    pill = host.querySelector<HTMLButtonElement>('[data-bot-row-id="deliv-single"] [data-bot-reaction-pill="👍"]')
    assert.ok(pill)
    assert.equal(pill.hasAttribute('data-user-reacted'), true)
    assert.equal(pill.hasAttribute('data-bot-reacted'), true)
    assert.equal(
      host.querySelector('[data-bot-row-id="deliv-single"] [data-bot-reaction-count]')?.textContent?.trim(),
      '+1',
      'displays +N count inside BubbleReactions when multiple reactions exist beyond visible unique slots'
    )
    assert.deepEqual(reactionCalls.at(-1), { messageId: 'deliv-single', emoji: '👍' })

    // 5 reactions across 5 emojis -> shows 3 inline emojis + "+2" overflow badge (matching BubbleReactions demo)
    await act(async () => {
      useBotStore.getState().applyEvent({
        type: 'reaction_updated',
        messageId: 'deliv-single',
        reactions: [
          { emoji: '👍', actor: 'user', createdAt: 2100 },
          { emoji: '🔥', actor: 'user', createdAt: 2101 },
          { emoji: '👀', actor: 'user', createdAt: 2102 },
          { emoji: '❤️', actor: 'bot', createdAt: 2103 },
          { emoji: '🎉', actor: 'bot', createdAt: 2104 }
        ]
      })
    })
    assert.equal(
      host.querySelectorAll('[data-bot-row-id="deliv-single"] [data-bot-reaction-pill]').length,
      3,
      'caps inline emojis inside BubbleReactions to 3'
    )
    assert.equal(
      host.querySelector('[data-bot-row-id="deliv-single"] [data-bot-reaction-overflow]')?.textContent?.trim(),
      '+2',
      'renders +2 overflow count for remaining reactions'
    )

    // Failed reaction toggle rolls back optimistic state cleanly
    await act(async () => {
      useBotStore.getState().applyEvent({
        type: 'reaction_updated',
        messageId: 'deliv-single',
        reactions: [{ emoji: '👍', actor: 'bot', createdAt: 2100 }]
      })
    })
    failNextReaction = true
    await act(async () => {
      await useBotStore.getState().toggleReaction('deliv-single', '🔥').catch(() => {})
    })
    assert.equal(
      host.querySelector('[data-bot-row-id="deliv-single"] [data-bot-reaction-pill="🔥"]'),
      null,
      'rolls back optimistic reaction pill when IPC fails'
    )

    // Full-message quote (no selection) + clear button
    const singleReplyBtn = host.querySelector<HTMLButtonElement>('[data-bot-row-id="deliv-single"] [data-bot-reply-button]')!
    await act(async () => { singleReplyBtn.click() })
    assert.deepEqual(useBotStore.getState().replyTarget, {
      id: 'deliv-single',
      kind: 'assistant',
      excerpt: '单项检查完了。',
      taskIds: ['single-c'],
      projectCwds: ['/repo/pig']
    })
    assert.ok(host.querySelector('[data-bot-composer-reply="deliv-single"]'), 'renders quote preview bar in composer')
    assert.equal(host.querySelector('[data-bot-composer-reply-partial]'), null, 'full quote omits partial badge')

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-bot-composer-reply-clear]')!.click()
    })
    assert.equal(useBotStore.getState().replyTarget, null)
    assert.equal(host.querySelector('[data-bot-composer-reply]'), null)

    // Partial text-selection quote inside `deliv-merged`
    const mergedQuotable = host.querySelector<HTMLElement>('[data-bot-row-id="deliv-merged"] [data-bot-quotable]')!
    const walker = document.createTreeWalker(mergedQuotable, NodeFilter.SHOW_TEXT)
    const firstTextNode = walker.nextNode()
    assert.ok(firstTextNode && firstTextNode.textContent && firstTextNode.textContent.length >= 3)
    const sel = window.getSelection()!
    const range = document.createRange()
    range.setStart(firstTextNode, 0)
    range.setEnd(firstTextNode, 3)
    sel.removeAllRanges()
    sel.addRange(range)
    await act(async () => {
      document.dispatchEvent(new Event('selectionchange'))
    })
    const mergedReplyBtn = host.querySelector<HTMLButtonElement>('[data-bot-row-id="deliv-merged"] [data-bot-reply-button]')!
    assert.equal(mergedReplyBtn.hasAttribute('data-selection-active'), true, 'marks Reply button active when message text is selected')

    await act(async () => { mergedReplyBtn.click() })
    assert.deepEqual(useBotStore.getState().replyTarget, {
      id: 'deliv-merged',
      kind: 'assistant',
      excerpt: '两件事',
      partial: true,
      taskIds: ['merge-a', 'merge-b'],
      projectCwds: ['/repo/pig']
    })
    assert.ok(host.querySelector('[data-bot-composer-reply-partial]'), 'partial selection quote renders partial badge')

    // Send reply -> forwards replyTo over IPC, clears composer quote bar, and renders clickable quote inside user bubble
    await act(async () => {
      useBotStore.getState().setDraftInput('顺手跑一下构建')
    })
    const sendBtn = host.querySelector<HTMLButtonElement>('[data-bot-composer] button[aria-label="发送"], [data-bot-composer] button[aria-label="Send"]')!
    await act(async () => { sendBtn.click() })
    assert.equal(windowSends.length, 1)
    assert.deepEqual(windowSends[0].replyTo, {
      id: 'deliv-merged',
      kind: 'assistant',
      excerpt: '两件事',
      partial: true,
      taskIds: ['merge-a', 'merge-b'],
      projectCwds: ['/repo/pig']
    })
    assert.equal(host.querySelector('[data-bot-composer-reply]'), null, 'clears composer quote bar after sending')

    // Prepend 35 older messages so `early-msg-0` sits outside the 24-item mounted tail slice, then click quote to jump & highlight!
    const earlyItems: import('../src/shared/bot').BotTimelineItem[] = Array.from({ length: 35 }, (_, idx) => ({
      id: `early-msg-${idx}`,
      kind: idx % 2 === 0 ? 'assistant' : 'user',
      ...(idx % 2 === 0
        ? { messageType: 'text' as const, content: `Early message ${idx}` }
        : { text: `Early user ${idx}` }),
      createdAt: 500 + idx
    })) as import('../src/shared/bot').BotTimelineItem[]
    await act(async () => {
      useBotStore.setState((prev) => ({
        timeline: [
          ...earlyItems,
          ...prev.timeline,
          {
            id: 'quote-early-user',
            kind: 'user',
            text: '回看最早那条',
            replyTo: { id: 'early-msg-0', kind: 'assistant', excerpt: 'Early message 0' },
            createdAt: 6000
          }
        ]
      }))
    })
    assert.equal(host.querySelector('[data-bot-row-id="early-msg-0"]'), null, 'early target starts unmounted outside tail slice')
    const quoteCardBtn = host.querySelector<HTMLButtonElement>('[data-bot-row-id="quote-early-user"] [data-bot-reply-quote="early-msg-0"]')!
    assert.ok(quoteCardBtn, 'renders clickable quote preview block inside user bubble')
    await act(async () => { quoteCardBtn.click() })
    const jumpedTarget = host.querySelector<HTMLElement>('[data-bot-row-id="early-msg-0"]')
    assert.ok(jumpedTarget, 'clicking quote slides window to mount off-screen target row')
    assert.equal(jumpedTarget.hasAttribute('data-bot-highlighted'), true, 'pulses highlight ring on jumped target row')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    await GlobalRegistrator.unregister()
  }
}

if (process.argv[2] === '--bot-ui-fixture') {
  await fixture()
} else if (process.argv[2] === '--bot-stale-snapshot-fixture') {
  await staleSnapshotFixture()
} else if (process.argv[2] === '--bot-pane-load-retry-fixture') {
  await botPaneLoadRetryFixture()
} else if (process.argv[2] === '--bot-transition-fixture') {
  await botTransitionFixture()
} else if (process.argv[2] === '--bot-window-fixture') {
  await botWindowFixture()
} else {
  test('Bot UI store, live task bar, peek bubble, managed banner, and reset context preserve invariants', async () => {
    const { exitCode, stdout, stderr } = await runSelf(
      import.meta.path,
      ['--bot-ui-fixture'],
      { cwd: new URL('..', import.meta.url).pathname, timeoutMs: 15_000 }
    )
    assert.equal(exitCode, 0, stderr || stdout)
  })

  test('manual openBot after initial snapshot failure is not reverted by stale workspace snapshot', async () => {
    const { exitCode, stdout, stderr } = await runSelf(
      import.meta.path,
      ['--bot-stale-snapshot-fixture'],
      { cwd: new URL('..', import.meta.url).pathname, timeoutMs: 15_000 }
    )
    assert.equal(exitCode, 0, stderr || stdout)
  })

  test('BotPane hides defaults on initial load failure, retries without restoring surface, and shows saved settings', async () => {
    const { exitCode, stdout, stderr } = await runSelf(
      import.meta.path,
      ['--bot-pane-load-retry-fixture'],
      { cwd: new URL('..', import.meta.url).pathname, timeoutMs: 15_000 }
    )
    assert.equal(exitCode, 0, stderr || stdout)
  })

  test('Workspace <-> Bot radial transition renders synchronously without crashing and retains mounted BotPage', async () => {
    const { exitCode, stdout, stderr } = await runSelf(
      import.meta.path,
      ['--bot-transition-fixture'],
      { cwd: new URL('..', import.meta.url).pathname, timeoutMs: 15_000 }
    )
    assert.equal(exitCode, 0, stderr || stdout)
  })

  test('BotPage bounds mounted DOM with a sliding window, pages older timeline over IPC, and ignores stale pages after reset', async () => {
    const { exitCode, stdout, stderr } = await runSelf(
      import.meta.path,
      ['--bot-window-fixture'],
      { cwd: new URL('..', import.meta.url).pathname, timeoutMs: 15_000 }
    )
    assert.equal(exitCode, 0, stderr || stdout)
  })
}
