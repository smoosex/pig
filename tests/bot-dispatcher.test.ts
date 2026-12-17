import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotDispatcher, BotSteerExpiredError, type BotPromptRequest } from '../src/main/bot/dispatcher'
import { BotNoticeQueue } from '../src/main/bot/notice-queue'
import { BotSpeakingTiming, DEFAULT_QUIET_LULL_MS } from '../src/main/bot/speaking-timing'
import { classifyBotToolPhase, projectTimelineItemToPeek, stripHiddenBotTags, stripStreamingBotTags } from '../src/main/bot/projection'
import type { BotActivityPhase, BotNotice, BotTimelineItem } from '../src/shared/bot'

const tempDirs: string[] = []
const activeQueues: BotNoticeQueue[] = []

afterEach(async () => {
  for (const q of activeQueues.splice(0)) q.dispose()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function deferred<T = void>() {
  let resolve!: (v: T | PromiseLike<T>) => void
  let reject!: (e?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('BotDispatcher', () => {
  test('lands user bubble immediately with clean prompt text and skips reprompt when send_message is called', async () => {
    const timeline: BotTimelineItem[] = []
    const prompts: BotPromptRequest[] = []
    let streamingEvents: boolean[] = []
    let idleCount = 0

    let dispatcher!: BotDispatcher
    dispatcher = new BotDispatcher({
      sendPrompt: async (req) => {
        prompts.push(req)
        dispatcher.markSideEffect('send_message')
      },
      abortCurrent: async () => {},
      appendTimeline: async (item) => { timeline.push(item) },
      onStreamingChanged: (s) => { streamingEvents.push(s) },
      onUserIdle: () => { idleCount++ }
    })

    const landed = await dispatcher.handleUserMessage({ text: '帮我看看测试' })
    expect(landed.kind).toBe('user')
    expect(timeline).toHaveLength(1)
    await dispatcher.waitForIdle()

    expect(prompts).toHaveLength(1)
    expect(prompts[0].text).toBe('帮我看看测试')
    expect(streamingEvents).toEqual([true, false])
    expect(idleCount).toBe(1)
    // No fallback card created
    expect(timeline.filter((i) => i.kind === 'system_fallback')).toHaveLength(0)
  })

  test('preempts side-effect-free thinking and merges burst user inputs cleanly', async () => {
    const timeline: BotTimelineItem[] = []
    const prompts: BotPromptRequest[] = []
    let abortCount = 0
    const firstTurn = deferred()
    let callIdx = 0

    let dispatcher!: BotDispatcher
    dispatcher = new BotDispatcher({
      sendPrompt: async (req) => {
        prompts.push(req)
        callIdx++
        if (callIdx === 1) {
          await firstTurn.promise
          return
        }
        dispatcher.markSideEffect('send_message')
      },
      abortCurrent: async () => {
        abortCount++
        firstTurn.resolve()
      },
      appendTimeline: async (item) => { timeline.push(item) },
      onStreamingChanged: () => {},
      onUserIdle: () => {}
    })

    await dispatcher.handleUserMessage({ text: '第一句' })
    // Rapid follow-up while Bot is still thinking with NO side effects
    await dispatcher.handleUserMessage({ text: '对了再加个条件' })
    await dispatcher.waitForIdle()

    expect(abortCount).toBe(1)
    expect(timeline.filter((i) => i.kind === 'user')).toHaveLength(2)
    expect(prompts).toHaveLength(2)
    expect(prompts[1].text).toContain('第一句')
    expect(prompts[1].text).toContain('对了再加个条件')
  })

  test('uses steer injection instead of preempting once a side effect has occurred', async () => {
    const prompts: BotPromptRequest[] = []
    let abortCount = 0
    const turn = deferred()

    let dispatcher!: BotDispatcher
    dispatcher = new BotDispatcher({
      sendPrompt: async (req) => {
        prompts.push(req)
        if (!req.streamingBehavior) {
          dispatcher.markSideEffect('bot_start_task')
          dispatcher.markSideEffect('send_message')
          await turn.promise
        }
      },
      abortCurrent: async () => { abortCount++ },
      appendTimeline: async () => {},
      onStreamingChanged: () => {},
      onUserIdle: () => {}
    })

    await dispatcher.handleUserMessage({ text: '修一下导出' })
    await dispatcher.handleUserMessage({ text: '顺便看下日志' })
    turn.resolve()
    await dispatcher.waitForIdle()

    expect(abortCount).toBe(0)
    expect(prompts.some((p) => p.streamingBehavior === 'steer' && p.text.includes('顺便看下日志'))).toBe(true)
  })

  test('runs at most 1 reprompt on zero-message turn and falls back to system card if still silent', async () => {
    const timeline: BotTimelineItem[] = []
    const prompts: BotPromptRequest[] = []

    const dispatcher = new BotDispatcher({
      sendPrompt: async (req) => {
        prompts.push(req)
        // Deliberately never calls markSideEffect('send_message')
      },
      abortCurrent: async () => {},
      appendTimeline: async (item) => { timeline.push(item) },
      onStreamingChanged: () => {},
      onUserIdle: () => {}
    })

    await dispatcher.handleUserMessage({ text: '在吗' })
    await dispatcher.waitForIdle()

    expect(prompts).toHaveLength(2) // initial + 1 reprompt
    const fallback = timeline.find((i) => i.kind === 'system_fallback')
    expect(fallback).toBeDefined()
    expect(fallback?.kind === 'system_fallback' && fallback.reason).toBe('no_message')
  })

  test('a user message during correction keeps both kinds of attachments in the merged prompt', async () => {
    const correcting = deferred()
    const resume = deferred()
    const prompts: BotPromptRequest[] = []
    const dispatcher = new BotDispatcher({
      sendPrompt: async (prompt) => {
        prompts.push(prompt)
        if (prompts.length === 2) {
          correcting.resolve()
          await resume.promise
        }
        if (prompts.length === 3) dispatcher.markSideEffect('send_message')
      },
      abortCurrent: async () => { resume.resolve() },
      appendTimeline: async () => {},
      onStreamingChanged: () => {},
      onUserIdle: () => {}
    })
    await dispatcher.handleUserMessage({ text: 'first' })
    await correcting.promise
    const images = [{ type: 'image' as const, data: 'YQ==', mimeType: 'image/png' }]
    const textAttachments = [{ id: 'a', text: 'attachment' }] as NonNullable<BotPromptRequest['textAttachments']>
    await dispatcher.handleUserMessage({ text: 'second', images, textAttachments })
    await dispatcher.waitForIdle()
    expect(prompts[2].images).toEqual(images)
    expect(prompts[2].textAttachments).toEqual(textAttachments)
    expect(prompts[2].text).toContain('first\n\nsecond')
  })

  test('emits delivery fallback card for terminal notices without re-running tasks when Bot errors or stays silent', async () => {
    const timeline: BotTimelineItem[] = []
    const states: Array<{ taskId: string; runId: string; state: string }> = []

    const dispatcher = new BotDispatcher({
      sendPrompt: async () => { throw new Error('model offline') },
      abortCurrent: async () => {},
      appendTimeline: async (item) => { timeline.push(item) },
      onStreamingChanged: () => {},
      onUserIdle: () => {},
      onDeliveryState: async (taskId, runId, state) => { states.push({ taskId, runId, state }) }
    })

    const notice: BotNotice = {
      noticeId: 'n-1',
      kind: 'task_stopped_by_user',
      taskId: 'task-1',
      runId: 'run-1',
      projectCwd: '/repo/pig',
      stopOrigin: 'user',
      summary: 'Stopped midway after editing 2 files',
      createdAt: Date.now(),
      state: 'pending'
    }

    const res = await dispatcher.deliverNotices([notice])
    expect(res.state).toBe('fallback')
    expect(states).toEqual([{ taskId: 'task-1', runId: 'run-1', state: 'fallback' }])
    const fallback = timeline.find((i) => i.kind === 'system_fallback')
    expect(fallback?.kind === 'system_fallback' && fallback.reason).toBe('delivery_fallback')
    expect(fallback?.kind === 'system_fallback' && fallback.text).toContain('Stopped by user')
  })

  test('stripHiddenBotTags removes hidden reminder/notice blocks and peek projects clean text', () => {
    const raw = '搞定啦！\n<system_reminder>secret prompt</system_reminder>\n<host_notice>internal</host_notice>'
    expect(stripHiddenBotTags(raw)).toBe('搞定啦！')

    const peek = projectTimelineItemToPeek({
      id: 'm1',
      kind: 'assistant',
      messageType: 'delivery',
      content: raw,
      createdAt: 123
    }, { statusBadge: 'completed', projectName: 'pig', taskId: 't1' })
    expect(peek.text).toBe('搞定啦！')
    expect(peek.kind).toBe('delivery')
    expect(peek.projectName).toBe('pig')
  })

  test('hides thinking indicator immediately after send_message lands and stays quiet during post-reply wind-down', async () => {
    const streamingEvents: boolean[] = []
    const windDown = deferred()

    let dispatcher!: BotDispatcher
    dispatcher = new BotDispatcher({
      sendPrompt: async () => {
        dispatcher.markSideEffect('bot_start_task')
        dispatcher.markSideEffect('send_message')
        // Simulate LLM taking extra time to emit its empty end-of-turn completion after send_message
        expect(dispatcher.isStreaming()).toBe(false)
        await windDown.promise
      },
      abortCurrent: async () => {},
      appendTimeline: async () => {},
      onStreamingChanged: (s) => { streamingEvents.push(s) },
      onUserIdle: () => {}
    })

    await dispatcher.handleUserMessage({ text: '派一个只读任务' })
    expect(streamingEvents).toEqual([true, false])
    expect(dispatcher.isStreaming()).toBe(false)
    // Fast-ack delegation does not flicker thinking back on; substantive tool preparation & activity do.
    dispatcher.markToolPreparation('bot_start_task')
    expect(dispatcher.isStreaming()).toBe(false)
    dispatcher.markToolActivity('bot_start_task')
    expect(dispatcher.isStreaming()).toBe(false)
    dispatcher.markToolPreparation('show_widget', undefined, 'ui')
    expect(dispatcher.isStreaming()).toBe(true)
    expect(dispatcher.getActivityPhase()).toBe('tool_ui')
    dispatcher.markToolActivity('read')
    expect(dispatcher.isStreaming()).toBe(true)
    windDown.resolve()
    await dispatcher.waitForIdle()
    expect(streamingEvents).toEqual([true, false, true, false])
  })

  test('includes @project mentions in prompts sent to the Bot model and distinguishes bot-stopped fallback cards', async () => {
    const prompts: BotPromptRequest[] = []
    const timeline: BotTimelineItem[] = []
    let dispatcher!: BotDispatcher
    dispatcher = new BotDispatcher({
      sendPrompt: async (req) => {
        prompts.push(req)
        if (req.text.includes('看看状态')) dispatcher.markSideEffect('send_message')
      },
      abortCurrent: async () => {},
      appendTimeline: async (item) => { timeline.push(item) },
      onStreamingChanged: () => {},
      onUserIdle: () => {}
    })

    await dispatcher.handleUserMessage({
      text: '看看状态',
      projectMentions: ['/repo/lumina']
    })
    await dispatcher.waitForIdle()
    expect(prompts[0].text).toContain('[Referenced projects: /repo/lumina]')

    const botStoppedNotice: BotNotice = {
      noticeId: 'n-bot-stop',
      kind: 'task_stopped',
      taskId: 't-bot',
      runId: 'r-bot',
      projectCwd: '/repo/lumina',
      stopOrigin: 'bot',
      summary: 'Stopped by bot',
      createdAt: Date.now(),
      state: 'pending'
    }
    const res = await dispatcher.deliverNotices([botStoppedNotice])
    expect(res.state).toBe('fallback')
    const card = timeline.find((i) => i.kind === 'system_fallback')
    expect(card?.kind === 'system_fallback' && card.text).toContain('[Stopped] Stopped by bot')
    expect(card?.kind === 'system_fallback' && card.text).not.toContain('Stopped by user')

    const takeover = await dispatcher.deliverNotices([{
      ...botStoppedNotice, noticeId: 'n-takeover', kind: 'task_taken_over', stopOrigin: 'takeover', summary: 'Partial work'
    }])
    expect(takeover.state).toBe('fallback')
    const takeoverCard = timeline.at(-1)
    expect(takeoverCard?.kind === 'system_fallback' && takeoverCard.text).toContain('[Taken over] Partial work')
  })

  test('sending a user message during an in-flight notice turn lets the notice reply finish without triggering delivery_fallback, then runs the user turn', async () => {
    const timeline: BotTimelineItem[] = []
    const prompts: BotPromptRequest[] = []
    let abortCount = 0
    const noticeStarted = deferred()
    const releaseNotice = deferred()

    let dispatcher!: BotDispatcher
    dispatcher = new BotDispatcher({
      sendPrompt: async (req) => {
        prompts.push(req)
        if (req.text.includes('<host_notice>')) {
          noticeStarted.resolve()
          await releaseNotice.promise
          dispatcher.markSideEffect('send_message')
          await timeline.push({
            id: 'bot-lumina-reply',
            kind: 'assistant',
            messageType: 'delivery',
            content: 'lumina 梳理完啦！',
            taskIds: ['task-lumina'],
            createdAt: Date.now()
          })
          return
        }
        if (req.text.includes('matheme')) {
          dispatcher.markSideEffect('bot_start_task')
          dispatcher.markSideEffect('send_message')
          timeline.push({
            id: 'bot-matheme-reply',
            kind: 'assistant',
            messageType: 'text',
            content: '我去翻一下 matheme！',
            createdAt: Date.now()
          })
        }
      },
      abortCurrent: async () => { abortCount++ },
      appendTimeline: async (item) => { timeline.push(item) },
      onStreamingChanged: () => {},
      onUserIdle: () => {}
    })

    const notice: BotNotice = {
      noticeId: 'n-lumina',
      kind: 'task_completed',
      taskId: 'task-lumina',
      runId: 'run-lumina',
      projectCwd: '/repo/lumina',
      summary: '## 1. 一句话定位 **Lumina 是一个个人数字花园**',
      createdAt: Date.now(),
      state: 'pending'
    }

    const deliveryPromise = dispatcher.deliverNotices([notice])
    await noticeStarted.promise

    // User sends a new message right while Bot is digesting lumina's completion notice before send_message!
    const userItem = await dispatcher.handleUserMessage({
      text: '这个项目做了什么工作',
      projectMentions: ['/repo/matheme']
    })
    expect(userItem.kind).toBe('user')
    // User bubble lands immediately without aborting the notice turn
    expect(abortCount).toBe(0)
    expect(timeline.some((i) => i.kind === 'user')).toBe(true)

    releaseNotice.resolve()
    const noticeResult = await deliveryPromise
    await dispatcher.waitForIdle()

    expect(noticeResult.state).toBe('delivered')
    expect(timeline.filter((i) => i.kind === 'system_fallback')).toHaveLength(0)
    expect(prompts).toHaveLength(2)
    expect(prompts[0].text).toContain('<host_notice>')
    expect(prompts[1].text).toContain('/repo/matheme')
    expect(timeline.map((i) => i.id)).toContain('bot-lumina-reply')
    expect(timeline.map((i) => i.id)).toContain('bot-matheme-reply')
  })

  test('explicitly aborting an in-flight notice turn defers the notice instead of emitting a false delivery_fallback card', async () => {
    const timeline: BotTimelineItem[] = []
    const noticeStarted = deferred()
    const releaseAbortedPrompt = deferred()

    const dispatcher = new BotDispatcher({
      sendPrompt: async () => {
        noticeStarted.resolve()
        await releaseAbortedPrompt.promise
      },
      abortCurrent: async () => {
        releaseAbortedPrompt.resolve()
      },
      appendTimeline: async (item) => { timeline.push(item) },
      onStreamingChanged: () => {},
      onUserIdle: () => {}
    })

    const deliveryPromise = dispatcher.deliverNotices([{
      noticeId: 'n-abort',
      kind: 'task_completed',
      taskId: 'task-1',
      runId: 'run-1',
      projectCwd: '/repo/lumina',
      summary: 'Completed work',
      createdAt: Date.now(),
      state: 'pending'
    }])
    await noticeStarted.promise
    await dispatcher.abortActiveTurn()
    const res = await deliveryPromise

    expect(res.state).toBe('deferred')
    expect(timeline.filter((i) => i.kind === 'system_fallback')).toHaveLength(0)
  })

  test('preserves inline pasted-text and file-mention ranges on user timeline item without duplicating inline text in prompt', async () => {
    const timeline: BotTimelineItem[] = []
    const prompts: BotPromptRequest[] = []

    let dispatcher!: BotDispatcher
    dispatcher = new BotDispatcher({
      sendPrompt: async (req) => {
        prompts.push(req)
        dispatcher.markSideEffect('send_message')
      },
      abortCurrent: async () => {},
      appendTimeline: async (item) => { timeline.push(item) },
      onStreamingChanged: () => {},
      onUserIdle: () => {}
    })

    const longBlock = Array.from({ length: 22 }, (_, i) => `line ${i + 1}`).join('\n')
    const text = `看下 @/outside/spec.md 和日志 ${longBlock}`
    const fileStart = text.indexOf('@/outside/spec.md')
    const pasteStart = text.indexOf(longBlock)
    const landed = await dispatcher.handleUserMessage({
      text,
      textAttachments: [{ id: 'paste-1', text: longBlock, byteSize: longBlock.length, start: pasteStart, end: pasteStart + longBlock.length }],
      fileMentions: [{ path: '/outside/spec.md', start: fileStart, end: fileStart + '@/outside/spec.md'.length }],
      projectMentions: ['/repo/pig']
    })
    await dispatcher.waitForIdle()

    expect(landed.kind).toBe('user')
    if (landed.kind === 'user') {
      expect(landed.text).toBe(text)
      expect(landed.textAttachments).toHaveLength(1)
      expect(landed.fileMentions).toEqual([{ path: '/outside/spec.md', start: fileStart, end: fileStart + '@/outside/spec.md'.length }])
    }
    expect(prompts).toHaveLength(1)
    expect(prompts[0].text).toBe(`[Referenced projects: /repo/pig]\n${text}`)
    expect(prompts[0].textAttachments).toBeUndefined()
  })

  test('classifies tool attributes into activity phases, transitions waiting -> thinking -> tool_*, and steers once reply streams visibly', async () => {
    expect(classifyBotToolPhase('memory_read', { readOnlyHint: true }, 'memory')).toBe('tool_memory')
    expect(classifyBotToolPhase('persona_soul', { readOnlyHint: false }, 'persona')).toBe('tool_memory')
    expect(classifyBotToolPhase('bot_start_task')).toBe('tool_delegate')
    expect(classifyBotToolPhase('web_search', { readOnlyHint: true, openWorldHint: true })).toBe('tool_web')
    expect(classifyBotToolPhase('mcp__docs__search', { readOnlyHint: true, openWorldHint: true }, 'mcp__docs')).toBe('tool_web')
    expect(classifyBotToolPhase('bot_list_projects', { readOnlyHint: true, openWorldHint: false })).toBe('tool_read')
    expect(classifyBotToolPhase('kanban_update', { readOnlyHint: false, destructiveHint: false })).toBe('tool_write')
    expect(classifyBotToolPhase('show_widget', { readOnlyHint: false }, 'ui')).toBe('tool_ui')

    expect(stripStreamingBotTags('你好 **老大** ')).toBe('你好 **老大** ')
    expect(stripStreamingBotTags('<system_reminder>secret</system_reminder>收到啦 <system_rem')).toBe('收到啦 ')
    expect(stripStreamingBotTags('正常内容 <host_notice>未闭合隐藏块')).toBe('正常内容 ')

    const streamingEvents: Array<{ streaming: boolean; phase: BotActivityPhase }> = []
    const phases: BotActivityPhase[] = []
    const prompts: BotPromptRequest[] = []
    let abortCount = 0
    const hold = deferred()

    let dispatcher!: BotDispatcher
    dispatcher = new BotDispatcher({
      sendPrompt: async (req) => {
        prompts.push(req)
        if (!req.streamingBehavior) {
          expect(dispatcher.getActivityPhase()).toBe('waiting')
          dispatcher.markThinkingActivity()
          dispatcher.markToolPreparation('web_search', { readOnlyHint: true, openWorldHint: true })
          dispatcher.markThinkingActivity()
          dispatcher.markToolActivity('bot_start_task')
          dispatcher.markStreamingReplyVisible()
          await hold.promise
          // First reply lands while the steered follow-up is still queued: streaming must stay active.
          dispatcher.markSideEffect('send_message')
          expect(dispatcher.isStreaming()).toBe(true)
          expect(dispatcher.getActivityPhase()).toBe('waiting')
          // SDK consumes the steered follow-up and begins reasoning for it.
          dispatcher.markSteeredUserMessageStarted()
          dispatcher.markThinkingActivity()
          expect(dispatcher.isStreaming()).toBe(true)
          expect(dispatcher.getActivityPhase()).toBe('thinking')
          // Second reply answers the follow-up; now streaming ends and post-reply wind-down stays quiet.
          dispatcher.markSideEffect('send_message')
          expect(dispatcher.isStreaming()).toBe(false)
          dispatcher.markThinkingActivity()
          expect(dispatcher.isStreaming()).toBe(false)
        }
      },
      abortCurrent: async () => { abortCount++ },
      appendTimeline: async () => {},
      onStreamingChanged: (streaming, phase) => {
        streamingEvents.push({ streaming, phase })
        phases.push(phase)
      },
      onActivityChanged: (phase) => { phases.push(phase) },
      onUserIdle: () => {}
    })

    await dispatcher.handleUserMessage({ text: '查下资料顺便开干' })
    // Follow-up while send_message is already visibly streaming must steer rather than aborting mid-reply
    await dispatcher.handleUserMessage({ text: '补充一句要求' })
    hold.resolve()
    await dispatcher.waitForIdle()

    expect(abortCount).toBe(0)
    expect(prompts.some((p) => p.streamingBehavior === 'steer' && p.text.includes('补充一句要求'))).toBe(true)
    expect(streamingEvents).toEqual([
      { streaming: true, phase: 'waiting' },
      { streaming: false, phase: 'waiting' }
    ])
    expect(phases).toEqual(['waiting', 'thinking', 'tool_web', 'thinking', 'tool_delegate', 'waiting', 'thinking', 'waiting'])
  })

  test('hands off an expired steer to a fresh user burst without dropping streaming or triggering a false reprompt', async () => {
    const prompts: BotPromptRequest[] = []
    const streamingHistory: Array<{ streaming: boolean; phase: BotActivityPhase }> = []
    const phases: BotActivityPhase[] = []
    const turnOneEnd = deferred()
    const steerGate = deferred()
    let primaryCount = 0

    let dispatcher!: BotDispatcher
    dispatcher = new BotDispatcher({
      sendPrompt: async (req) => {
        prompts.push(req)
        if (req.streamingBehavior === 'steer') {
          await steerGate.promise
          throw new BotSteerExpiredError()
        }
        primaryCount++
        if (primaryCount === 1) {
          dispatcher.markSideEffect('bot_start_task')
          dispatcher.markSideEffect('send_message')
          await turnOneEnd.promise
          return
        }
        expect(dispatcher.isStreaming()).toBe(true)
        dispatcher.markThinkingActivity()
        dispatcher.markSideEffect('send_message')
      },
      abortCurrent: async () => {},
      appendTimeline: async () => {},
      onStreamingChanged: (streaming, phase) => {
        streamingHistory.push({ streaming, phase })
        phases.push(phase)
      },
      onActivityChanged: (phase) => { phases.push(phase) },
      onUserIdle: () => {}
    })

    await dispatcher.handleUserMessage({ text: '好' })
    // Second message arrives right as turn 1 finishes; its async steer expires after turn 1 settles.
    await dispatcher.handleUserMessage({ text: '来大姨妈吃什么好一些' })
    turnOneEnd.resolve()
    await Promise.resolve()
    steerGate.resolve()
    await dispatcher.waitForIdle()

    expect(primaryCount).toBe(2)
    expect(prompts.filter((p) => !p.streamingBehavior).map((p) => p.text)).toEqual([
      expect.stringContaining('好'),
      expect.stringContaining('来大姨妈吃什么好一些')
    ])
    expect(phases).toContain('thinking')
    expect(streamingHistory.at(-1)).toEqual({ streaming: false, phase: 'waiting' })
  })
})

describe('Bot speaking timing, piggybacking, and urgency tiers', () => {
  async function createTimingHarness(opts?: {
    siblingCoalesceMs?: number
    settledCoalesceMs?: number
    quietLullMs?: number
    typingGraceMs?: number
  }) {
    const dir = await mkdtemp(join(tmpdir(), 'pig-bot-timing-'))
    tempDirs.push(dir)
    let now = 10_000
    let activeTasks = 0
    const queuedSnapshots: string[][] = []
    const deliveredTasks: Array<{ taskId: string; runId: string; state: string }> = []
    const prompts: Array<{ kind: 'user' | 'notice'; req: BotPromptRequest }> = []
    const timeline: BotTimelineItem[] = []

    const queue = new BotNoticeQueue(join(dir, 'notices.jsonl'), 15, () => now)
    activeQueues.push(queue)
    const timing = new BotSpeakingTiming({
      siblingCoalesceMs: opts?.siblingCoalesceMs ?? 80,
      settledCoalesceMs: opts?.settledCoalesceMs ?? 15,
      quietLullMs: opts?.quietLullMs ?? 90_000,
      typingGraceMs: opts?.typingGraceMs ?? 6_000,
      hasActiveTasks: () => activeTasks > 0
    })
    timing.setSurface('bot')

    let customSendPrompt: ((req: BotPromptRequest, dispatcher: BotDispatcher) => Promise<void>) | null = null

    let dispatcher!: BotDispatcher
    dispatcher = new BotDispatcher({
      sendPrompt: async (req) => {
        const isNoticeTurn = req.text.trimStart().startsWith('<host_notice>')
        prompts.push({ kind: isNoticeTurn ? 'notice' : 'user', req })
        if (customSendPrompt) {
          await customSendPrompt(req, dispatcher)
          return
        }
        dispatcher.markSideEffect('send_message')
        await timeline.push({
          id: `a-${prompts.length}`,
          kind: 'assistant',
          messageType: isNoticeTurn ? 'delivery' : 'text',
          content: 'ok',
          createdAt: now
        })
        timing.onAssistantReply(now)
      },
      abortCurrent: async () => {},
      appendTimeline: async (item) => {
        timeline.push(item)
        if (item.kind === 'assistant') timing.onAssistantReply(now)
      },
      onStreamingChanged: () => {},
      onUserTurnStarted: () => timing.onUserTurnStarted(now),
      onTaskTopicTouched: () => timing.onTaskTopicTouched(now),
      claimPendingNotices: () => queue.claimPendingForUserTurn(),
      settleClaimedNotices: (ids, outcome) => queue.settleClaimedNotices(ids, outcome),
      onUserIdle: () => queue.notifyUserIdle(),
      onDeliveryState: async (taskId, runId, state) => {
        deliveredTasks.push({ taskId, runId, state })
      }
    })

    queue.setDeliverer({
      isUserBusy: () => dispatcher.isUserBusy(),
      evaluateTiming: (pending, ts) => timing.evaluate(pending, ts),
      onQueuedReportTasksChanged: (ids) => { queuedSnapshots.push(ids) },
      deliverBatch: (notices) => dispatcher.deliverNotices(notices)
    })

    return {
      queue,
      timing,
      dispatcher,
      prompts,
      timeline,
      queuedSnapshots,
      deliveredTasks,
      getNow: () => now,
      advanceTime: (ms: number) => { now += ms },
      setActiveTasks: (count: number) => {
        activeTasks = count
        queue.notifyStateChanged()
      },
      setSendPrompt: (fn: typeof customSendPrompt) => { customSendPrompt = fn }
    }
  }

  test('Direct-Expectation coalesces back-to-back task completions into ONE single delivery instead of spamming', async () => {
    expect(DEFAULT_QUIET_LULL_MS).toBe(15_000)
    const h = await createTimingHarness({ siblingCoalesceMs: 120, settledCoalesceMs: 15 })

    // Turn 1: user delegates 3 tasks (`bot_start_task` touches task topic).
    h.setSendPrompt(async (_req, d) => {
      d.markSideEffect('bot_start_task')
      d.markSideEffect('send_message')
      h.timing.onAssistantReply(h.getNow())
    })
    h.setActiveTasks(3)
    await h.dispatcher.handleUserMessage({ text: '把三个模块都跑一遍测试，好了喊我' })
    await h.dispatcher.waitForIdle()
    h.setSendPrompt(null)
    expect(h.prompts).toHaveLength(1)

    // Task 1 finishes first while Tasks 2 & 3 are still running -> waits in sibling coalesce window.
    h.advanceTime(5_000)
    h.setActiveTasks(2)
    await h.queue.enqueue({
      noticeId: 'c-1',
      kind: 'task_completed',
      taskId: 't-1',
      runId: 'r-1',
      projectCwd: '/repo/a',
      summary: 'Module A green'
    })
    await Bun.sleep(25)
    expect(h.prompts).toHaveLength(1)

    // Task 2 and Task 3 finish right behind it -> activeTasks hits 0 -> all 3 coalesce into ONE notice prompt!
    h.advanceTime(20)
    h.setActiveTasks(1)
    await h.queue.enqueue({
      noticeId: 'c-2',
      kind: 'task_completed',
      taskId: 't-2',
      runId: 'r-2',
      projectCwd: '/repo/b',
      summary: 'Module B green'
    })
    h.advanceTime(10)
    h.setActiveTasks(0)
    await h.queue.enqueue({
      noticeId: 'c-3',
      kind: 'task_completed',
      taskId: 't-3',
      runId: 'r-3',
      projectCwd: '/repo/c',
      summary: 'Module C green'
    })

    // Advance clock past micro-coalesce and let timer drain.
    h.advanceTime(30)
    await Bun.sleep(35)
    await h.dispatcher.waitForIdle()

    const noticePrompts = h.prompts.filter((p) => p.kind === 'notice')
    expect(noticePrompts).toHaveLength(1)
    expect(noticePrompts[0].req.text).toContain('Multiple project runs (3) settled together')
    expect(noticePrompts[0].req.text).toContain('taskId=t-1')
    expect(noticePrompts[0].req.text).toContain('taskId=t-2')
    expect(noticePrompts[0].req.text).toContain('taskId=t-3')
    expect(h.deliveredTasks.map((d) => d.taskId)).toEqual(['t-1', 't-2', 't-3'])
  })

  test('Hot-Chat holds completed task without interrupting, piggybacks onto next user burst (preserving across preemption), and recovers on abort', async () => {
    const h = await createTimingHarness({ quietLullMs: 90_000 })

    // Turn 1: delegate Task 1.
    h.setSendPrompt(async (_req, d) => {
      d.markSideEffect('bot_start_task')
      d.markSideEffect('send_message')
      h.timing.onAssistantReply(h.getNow())
    })
    h.setActiveTasks(1)
    await h.dispatcher.handleUserMessage({ text: '帮我重构登录页' })
    await h.dispatcher.waitForIdle()
    h.setSendPrompt(null)

    // Turn 2: user starts chatting about an unrelated topic (no bot_* task tools called!).
    h.advanceTime(8_000)
    await h.dispatcher.handleUserMessage({ text: '顺便聊聊新吉祥物叫什么名字？' })
    await h.dispatcher.waitForIdle()
    expect(h.prompts).toHaveLength(2)

    // 10s later (well within 90s hot-chat window), Task 1 completes -> MUST hold quietly without interrupting!
    h.advanceTime(10_000)
    h.setActiveTasks(0)
    await h.queue.enqueue({
      noticeId: 'hot-1',
      kind: 'task_completed',
      taskId: 'task-login',
      runId: 'run-login',
      projectCwd: '/repo/pig',
      summary: 'Login refactored'
    })
    await Bun.sleep(30)
    expect(h.prompts).toHaveLength(2)
    expect(h.queue.queuedReportTaskIds()).toEqual(['task-login'])
    expect(h.queuedSnapshots.at(-1)).toEqual(['task-login'])

    // First test abort safety: if user starts Turn 3 and manually aborts before Bot replies, notice returns to pending!
    const holdAbort = deferred()
    h.setSendPrompt(async () => { await holdAbort.promise })
    await h.dispatcher.handleUserMessage({ text: '我想了一下' })
    await Bun.sleep(10)
    await h.dispatcher.abortActiveTurn()
    holdAbort.resolve()
    await h.dispatcher.waitForIdle()
    expect(h.queue.list().find((n) => n.noticeId === 'hot-1')?.state).toBe('pending')

    // Now test rapid 2-message burst preemption: claimed notice stays attached to the merged user burst and settles once!
    const holdPreempt = deferred()
    let turnAttempt = 0
    h.setSendPrompt(async (_req, d) => {
      turnAttempt++
      if (turnAttempt === 1) {
        await holdPreempt.promise
        return
      }
      d.markSideEffect('send_message')
      h.timing.onAssistantReply(h.getNow())
    })
    await h.dispatcher.handleUserMessage({ text: '名字偏酷一点' })
    await Bun.sleep(10)
    await h.dispatcher.handleUserMessage({ text: '最好两个字' })
    holdPreempt.resolve()
    await h.dispatcher.waitForIdle()

    const lastPrompt = h.prompts.at(-1)!
    expect(lastPrompt.kind).toBe('user')
    expect(lastPrompt.req.text).toContain('名字偏酷一点\n\n最好两个字')
    expect(lastPrompt.req.text).toContain('taskId=task-login')
    expect(lastPrompt.req.text).toContain('Address the user\'s message FIRST')
    expect(h.deliveredTasks).toEqual([{ taskId: 'task-login', runId: 'run-login', state: 'delivered' }])
    expect(h.queue.queuedReportTaskIds()).toEqual([])
    expect(h.queue.pendingCount()).toBe(0)
  })

  test('Quiet Lull releases held tasks together after inactivity, while bot_list_tasks re-enters Direct-Expectation immediately', async () => {
    const h = await createTimingHarness({ quietLullMs: 80, settledCoalesceMs: 10 })

    // Turn 1: delegate; Turn 2: unrelated chat.
    h.setSendPrompt(async (_req, d) => {
      d.markSideEffect('bot_start_task')
      d.markSideEffect('send_message')
      h.timing.onAssistantReply(h.getNow())
    })
    await h.dispatcher.handleUserMessage({ text: '跑一下构建' })
    await h.dispatcher.waitForIdle()
    h.setSendPrompt(null)

    h.advanceTime(1_000)
    await h.dispatcher.handleUserMessage({ text: '今天天气不错' })
    await h.dispatcher.waitForIdle()

    // Enqueue 2 completed tasks while chat is still hot (10ms < 80ms lull).
    h.advanceTime(10)
    await h.queue.enqueue({
      noticeId: 'lull-1',
      kind: 'task_completed',
      taskId: 't-a',
      runId: 'r-a',
      projectCwd: '/repo/a',
      summary: 'Build A done'
    })
    await h.queue.enqueue({
      noticeId: 'lull-2',
      kind: 'task_completed',
      taskId: 't-b',
      runId: 'r-b',
      projectCwd: '/repo/b',
      summary: 'Build B done'
    })
    await Bun.sleep(20)
    expect(h.prompts.filter((p) => p.kind === 'notice')).toHaveLength(0)
    expect(h.queue.queuedReportTaskIds()).toEqual(['t-a', 't-b'])

    // Wait out the 80ms quiet lull -> both drain together in a single batch!
    h.advanceTime(90)
    await Bun.sleep(85)
    await h.dispatcher.waitForIdle()
    const lullNotices = h.prompts.filter((p) => p.kind === 'notice')
    expect(lullNotices).toHaveLength(1)
    expect(lullNotices[0].req.text).toContain('taskId=t-a')
    expect(lullNotices[0].req.text).toContain('taskId=t-b')

    // Now chat unrelated in Turn 3, then ask about tasks (`bot_list_tasks`) in Turn 4 -> re-enters Direct-Expectation!
    h.advanceTime(1_000)
    await h.dispatcher.handleUserMessage({ text: '再闲聊一句' })
    await h.dispatcher.waitForIdle()

    h.setSendPrompt(async (_req, d) => {
      d.markToolActivity('bot_list_tasks', { readOnlyHint: true })
      d.markSideEffect('send_message')
      h.timing.onAssistantReply(h.getNow())
    })
    h.advanceTime(1_000)
    await h.dispatcher.handleUserMessage({ text: '还有一个任务跑完没？' })
    await h.dispatcher.waitForIdle()
    h.setSendPrompt(null)

    h.advanceTime(5)
    await h.queue.enqueue({
      noticeId: 'reentry-1',
      kind: 'task_completed',
      taskId: 't-c',
      runId: 'r-c',
      projectCwd: '/repo/c',
      summary: 'Build C done'
    })
    h.advanceTime(15)
    await Bun.sleep(25)
    await h.dispatcher.waitForIdle()
    // Delivered right away without waiting for quietLullMs!
    expect(h.deliveredTasks.some((d) => d.taskId === 't-c')).toBe(true)
  })

  test('Composer draft holds normal completions, urgent failures bypass hot-chat/draft hold, and silent notices never wake LLM alone', async () => {
    const h = await createTimingHarness({ quietLullMs: 90_000, settledCoalesceMs: 10, typingGraceMs: 60 })

    // 1. Silent notices (`task_blocked_approval`, `task_taken_over`, `task_stopped_by_user`) NEVER wake LLM on their own.
    await h.queue.enqueue({
      noticeId: 'sil-appr',
      kind: 'task_blocked_approval',
      taskId: 't-sil',
      runId: 'r-sil',
      sessionId: 'sess-sil',
      projectCwd: '/repo/pig',
      summary: 'Needs network permission'
    })
    await h.queue.enqueue({
      noticeId: 'sil-stop',
      kind: 'task_stopped_by_user',
      taskId: 't-stop',
      runId: 'r-stop',
      projectCwd: '/repo/pig',
      stopOrigin: 'user',
      summary: 'Stopped in drawer'
    })
    await h.queue.enqueue({
      noticeId: 'sil-takeover',
      kind: 'task_taken_over',
      taskId: 't-take',
      runId: 'r-take',
      projectCwd: '/repo/pig',
      stopOrigin: 'takeover',
      summary: 'Taken over in workspace'
    })
    await Bun.sleep(30)
    expect(h.prompts).toHaveLength(0)
    expect(h.queue.queuedReportTaskIds()).toEqual([])

    // Resolving approval dismisses stale `task_blocked_approval` while keeping manual stop/takeover awareness for next user turn.
    await h.queue.dismissPendingSilentNotices({ sessionId: 'sess-sil', kinds: ['task_blocked_approval'] })
    expect(h.queue.list().find((n) => n.noticeId === 'sil-appr')?.state).toBe('delivered')

    // 2. Composer has unsent draft on Bot surface -> holds normal `task_completed` until draft clears or surface switches to workspace!
    h.timing.setComposerActivity({ hasDraft: true, typing: false }, h.getNow())
    await h.queue.enqueue({
      noticeId: 'draft-hold-1',
      kind: 'task_completed',
      taskId: 't-draft',
      runId: 'r-draft',
      projectCwd: '/repo/pig',
      summary: 'Done while user has draft'
    })
    await Bun.sleep(25)
    expect(h.prompts).toHaveLength(0)
    expect(h.queue.queuedReportTaskIds()).toEqual(['t-draft'])

    // Urgent `task_failed` bypasses static draft hold immediately!
    await h.queue.enqueue({
      noticeId: 'urgent-fail-1',
      kind: 'task_failed',
      taskId: 't-boom',
      runId: 'r-boom',
      projectCwd: '/repo/pig',
      summary: 'Unit test crashed'
    })
    await Bun.sleep(25)
    await h.dispatcher.waitForIdle()
    expect(h.prompts.filter((p) => p.kind === 'notice')).toHaveLength(1)
    expect(h.deliveredTasks.some((d) => d.taskId === 't-boom')).toBe(true)

    // Silent notices (`sil-stop`, `sil-takeover`) were NOT mixed into standalone notice turn; they fold into next user message!
    expect(h.queue.list().find((n) => n.noticeId === 'sil-stop')?.state).toBe('pending')
    await h.dispatcher.handleUserMessage({ text: '接下来怎么弄？' })
    await h.dispatcher.waitForIdle()
    const userPrompt = h.prompts.find((p) => p.kind === 'user')!
    expect(userPrompt.req.text).toContain('task_stopped_by_user')
    expect(userPrompt.req.text).toContain('task_taken_over')
    expect(h.queue.list().find((n) => n.noticeId === 'sil-stop')?.state).toBe('delivered')
    expect(h.queue.list().find((n) => n.noticeId === 'sil-takeover')?.state).toBe('delivered')
  })

  test('guards multi-project deictic references across piggybacked notices, 15s lull interjections, parallel mentions, and natural-language tool switches', async () => {
    const h = await createTimingHarness({ quietLullMs: 60, settledCoalesceMs: 10 })

    // 1. Turn 1: natural-language request (no @mention) touches `/repo/alpha` via `recordTurnProject`.
    h.setSendPrompt(async (_req, d) => {
      d.markSideEffect('bot_start_task')
      d.recordTurnProject('/repo/alpha')
      d.markSideEffect('send_message')
      h.timing.onAssistantReply(h.getNow())
    })
    await h.dispatcher.handleUserMessage({ text: '帮我跑一下 alpha 的全量测试' })
    await h.dispatcher.waitForIdle()
    h.setSendPrompt(null)

    // 2. Turn 2: user explicitly switches to `@beta` (`/repo/beta`).
    h.advanceTime(2_000)
    await h.dispatcher.handleUserMessage({
      text: '帮我看下 README',
      projectMentions: ['/repo/beta']
    })
    await h.dispatcher.waitForIdle()
    // Explicit @mention turn has no ambiguity, so no redundant focus reminder was added.
    expect(h.prompts.at(-1)!.req.text).toBe('[Referenced projects: /repo/beta]\n帮我看下 README')

    // 3. `/repo/alpha` finishes while user is still in hot-chat on `/repo/beta` -> piggybacked onto Turn 3 (no @mention)!
    h.advanceTime(10)
    await h.queue.enqueue({
      noticeId: 'deictic-piggy',
      kind: 'task_completed',
      taskId: 't-alpha-1',
      runId: 'r-alpha-1',
      projectCwd: '/repo/alpha',
      summary: 'Alpha tests passed'
    })
    await Bun.sleep(15)
    await h.dispatcher.handleUserMessage({ text: '给这个项目加个测试脚本' })
    await h.dispatcher.waitForIdle()

    const piggyPrompt = h.prompts.at(-1)!.req.text
    expect(piggyPrompt).toContain('DEICTIC ISOLATION')
    expect(piggyPrompt).toContain('Most recently discussed project is /repo/beta')

    // 4. Now `/repo/alpha` finishes a second run and flushes via 15s Quiet Lull as an interjected standalone report!
    h.advanceTime(80)
    await h.queue.enqueue({
      noticeId: 'deictic-interject',
      kind: 'task_completed',
      taskId: 't-alpha-2',
      runId: 'r-alpha-2',
      projectCwd: '/repo/alpha',
      summary: 'Alpha build finished'
    })
    h.advanceTime(20)
    await Bun.sleep(30)
    await h.dispatcher.waitForIdle()
    expect(h.prompts.at(-1)!.kind).toBe('notice')

    // User replies without @mention right after `/repo/alpha` report landed -> gets cross-project disambiguation note!
    await h.dispatcher.handleUserMessage({ text: '把这个项目的配置也改一下' })
    await h.dispatcher.waitForIdle()
    const interjectedUserPrompt = h.prompts.at(-1)!.req.text
    expect(interjectedUserPrompt).toContain('Before the latest task report (/repo/alpha) appeared, the conversation was on /repo/beta')
    expect(interjectedUserPrompt).toContain('mode="write"')

    // 5. Parallel multi-project turn (`@alpha` + `@beta`), followed by unmentioned "这个项目" -> gets multi-project check!
    await h.dispatcher.handleUserMessage({
      text: '对比下这两个项目的构建脚本',
      projectMentions: ['/repo/alpha', '/repo/beta']
    })
    await h.dispatcher.waitForIdle()

    await h.dispatcher.handleUserMessage({ text: '把这个项目的依赖升一下' })
    await h.dispatcher.waitForIdle()
    expect(h.prompts.at(-1)!.req.text).toContain('Multiple projects were discussed in the previous turn (/repo/alpha, /repo/beta)')

    // 6. Resetting focus clears stale project state so fresh chat prompts stay clean.
    h.dispatcher.resetProjectFocus()
    await h.dispatcher.handleUserMessage({ text: '重新开始聊' })
    await h.dispatcher.waitForIdle()
    expect(h.prompts.at(-1)!.req.text).toBe('重新开始聊')

    // 7. Notice-delivery streaming emits `reportingTaskIds` and clears them when transitioning to a user turn.
    const streamTransitions: Array<{ streaming: boolean; reporting?: string[] }> = []
    const holdNotice = deferred()
    let noticeD!: BotDispatcher
    noticeD = new BotDispatcher({
      sendPrompt: async (req) => {
        if (req.text.startsWith('<host_notice>')) {
          expect(noticeD.getReportingTaskIds()).toEqual(['task-rep-1', 'task-rep-2'])
          await holdNotice.promise
          noticeD.markSideEffect('send_message')
          return
        }
        expect(noticeD.getReportingTaskIds()).toEqual([])
        noticeD.markSideEffect('send_message')
      },
      abortCurrent: async () => {},
      appendTimeline: async () => {},
      onStreamingChanged: (streaming, _phase, reportingTaskIds) => {
        streamTransitions.push({ streaming, reporting: reportingTaskIds })
      },
      onUserIdle: () => {}
    })
    const noticeWork = noticeD.deliverNotices([
      {
        noticeId: 'rep-1',
        kind: 'task_completed',
        taskId: 'task-rep-1',
        runId: 'run-rep-1',
        projectCwd: '/repo/a',
        createdAt: 1,
        state: 'delivering'
      },
      {
        noticeId: 'rep-2',
        kind: 'task_completed',
        taskId: 'task-rep-2',
        runId: 'run-rep-2',
        projectCwd: '/repo/b',
        createdAt: 2,
        state: 'delivering'
      }
    ])
    await noticeD.handleUserMessage({ text: '紧接着问一句' })
    holdNotice.resolve()
    await noticeWork
    await noticeD.waitForIdle()
    expect(streamTransitions[0]).toEqual({ streaming: true, reporting: ['task-rep-1', 'task-rep-2'] })
    expect(streamTransitions.some((s) => s.streaming && s.reporting === undefined)).toBe(true)
    expect(streamTransitions.at(-1)).toEqual({ streaming: false, reporting: undefined })
  })

  test('emoji-only react_message satisfies user sign-offs cleanly while notice/reportable turns still require send_message', async () => {
    const timeline: BotTimelineItem[] = []
    const prompts: string[] = []
    let mode: 'emoji_only' | 'silent' = 'emoji_only'

    let dispatcher!: BotDispatcher
    dispatcher = new BotDispatcher({
      sendPrompt: async (req) => {
        prompts.push(req.text)
        if (mode === 'emoji_only') {
          dispatcher.markSideEffect('react_message')
        }
      },
      abortCurrent: async () => {},
      appendTimeline: async (item) => { timeline.push(item) },
      onStreamingChanged: () => {},
      onUserIdle: () => {}
    })

    // 1. User closing banter: Bot reacts via react_message without send_message -> zero reprompt, zero fallback card!
    const landed = await dispatcher.handleUserMessage({ text: '辛苦啦，我先去忙了！' })
    expect(dispatcher.getLatestUserMessageId()).toBe(landed.id)
    await dispatcher.waitForIdle()
    expect(prompts).toHaveLength(1)
    expect(timeline.filter((i) => i.kind === 'system_fallback')).toHaveLength(0)

    // 2. Notice delivery turn: react_message alone is NOT enough -> triggers reprompt and delivery_fallback!
    prompts.length = 0
    const outcome = await dispatcher.deliverNotices([
      {
        noticeId: 'n-emoji-insufficient',
        kind: 'task_completed',
        taskId: 't-1',
        runId: 'r-1',
        projectCwd: '/repo/pig',
        summary: 'Tests green',
        createdAt: 100,
        state: 'delivering'
      }
    ])
    expect(prompts).toHaveLength(2)
    expect(outcome.state).toBe('fallback')
    expect(timeline.some((i) => i.kind === 'system_fallback' && i.reason === 'delivery_fallback')).toBe(true)

    // 3. Piggybacked reportable task notice on a user turn also requires send_message (not just react_message).
    const piggyPrompts: string[] = []
    let piggyCall = 0
    let piggyD!: BotDispatcher
    piggyD = new BotDispatcher({
      sendPrompt: async (req) => {
        piggyPrompts.push(req.text)
        piggyCall++
        if (piggyCall === 1) {
          piggyD.markSideEffect('react_message')
        } else {
          piggyD.markSideEffect('send_message')
        }
      },
      abortCurrent: async () => {},
      appendTimeline: async () => {},
      onStreamingChanged: () => {},
      onUserIdle: () => {},
      claimPendingNotices: async () =>
        piggyCall === 0
          ? [{
              noticeId: 'n-piggy-req',
              kind: 'task_completed',
              taskId: 't-piggy',
              runId: 'r-piggy',
              projectCwd: '/repo/pig',
              summary: 'Done',
              createdAt: 200,
              state: 'delivering'
            }]
          : []
    })
    await piggyD.handleUserMessage({ text: '好嘞' })
    await piggyD.waitForIdle()
    expect(piggyPrompts).toHaveLength(2)
  })

  test('folds pending user reactions silently into next turn reminder and inherits project focus from replyTo quotes', async () => {
    const timeline: BotTimelineItem[] = []
    const prompts: string[] = []

    let dispatcher!: BotDispatcher
    dispatcher = new BotDispatcher({
      sendPrompt: async (req) => {
        prompts.push(req.text)
        dispatcher.markSideEffect('send_message')
      },
      abortCurrent: async () => {},
      appendTimeline: async (item) => { timeline.push(item) },
      onStreamingChanged: () => {},
      onUserIdle: () => {}
    })

    // User clicks ❤️ on a-1, clicks 😂 on a-2, then toggles 😂 OFF before speaking -> zero immediate LLM prompts!
    dispatcher.recordUserReaction({
      messageId: 'a-1',
      targetKind: 'assistant',
      emoji: '❤️',
      excerpt: '批量渲染分片已经改好啦',
      active: true
    })
    dispatcher.recordUserReaction({
      messageId: 'a-2',
      targetKind: 'assistant',
      emoji: '😂',
      excerpt: '乌龟网速',
      active: true
    })
    dispatcher.recordUserReaction({
      messageId: 'a-2',
      targetKind: 'assistant',
      emoji: '😂',
      excerpt: '乌龟网速',
      active: false
    })
    expect(prompts).toHaveLength(0)

    // User sends a partial-selection quote reply referencing a delivery message from `/repo/lumina` without typing @lumina
    const userItem = await dispatcher.handleUserMessage({
      text: '顺手把这里的单测框架也搭起来吧',
      replyTo: {
        id: 'a-1',
        kind: 'assistant',
        excerpt: 'frontend/package.json 里连测试脚本都没有',
        partial: true,
        taskIds: ['task-lumina-1'],
        projectCwds: ['/repo/lumina']
      }
    })
    await dispatcher.waitForIdle()

    expect(userItem.kind === 'user' && userItem.replyTo?.partial).toBe(true)
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('[Replying to your earlier message (selected excerpt) [related taskIds: task-lumina-1] [related projects: /repo/lumina]: "frontend/package.json 里连测试脚本都没有"]')
    expect(prompts[0]).toContain('reacted ❤️ to your message "批量渲染分片已经改好啦"')
    expect(prompts[0]).not.toContain('😂')

    // Subsequent unmentioned deictic follow-up automatically resolves to `/repo/lumina` inherited from the quote!
    await dispatcher.handleUserMessage({ text: '再看看这个项目的 tsconfig' })
    await dispatcher.waitForIdle()
    expect(prompts[1]).toContain('Most recently discussed project is /repo/lumina')
    expect(prompts[1]).not.toContain('reacted ❤️')
  })

  test('ephemeral progress check-in stays invisible before send_message, never reprompts/falls back, and yields immediately to user or notice', async () => {
    const timeline: BotTimelineItem[] = []
    const streamingEvents: boolean[] = []
    const prompts: string[] = []
    let abortCalls = 0
    let progressEndedCalls = 0

    let holdProgress = deferred()
    let mode: 'silent' | 'error' | 'hold' | 'reply' = 'silent'

    let dispatcher!: BotDispatcher
    dispatcher = new BotDispatcher({
      sendPrompt: async (req) => {
        prompts.push(req.text)
        if (mode === 'silent') return
        if (mode === 'error') throw new Error('transient network timeout')
        if (mode === 'hold') {
          await holdProgress.promise
          return
        }
        dispatcher.markSideEffect('send_message')
      },
      abortCurrent: async () => {
        abortCalls++
        holdProgress.resolve()
      },
      appendTimeline: async (item) => { timeline.push(item) },
      onStreamingChanged: (streaming) => { streamingEvents.push(streaming) },
      onProgressTurnEnded: () => { progressEndedCalls++ },
      onUserIdle: () => {}
    })

    const checkinItem = {
      taskId: 't-1',
      runId: 'r-1',
      title: 'Fix export perf',
      projectCwd: '/repo/pig',
      mode: 'write' as const,
      elapsedMs: 65_000,
      stage: 'testing' as const,
      editedFiles: ['export.ts'],
      recentSteps: ['edited export.ts', 'ran tests'],
      checkinNumber: 1,
      isFinalCheckin: false
    }

    // 1. Model chooses silence -> skipped, zero reprompt, zero fallback card, zero WaitLine streaming flash.
    expect(await dispatcher.deliverProgressCheckin([checkinItem])).toBe('skipped')
    expect(prompts).toHaveLength(1)
    expect(timeline).toHaveLength(0)
    expect(streamingEvents).toEqual([])

    // 2. Model errors -> skipped silently, zero fallback error card.
    mode = 'error'
    expect(await dispatcher.deliverProgressCheckin([checkinItem])).toBe('skipped')
    expect(timeline).toHaveLength(0)
    expect(streamingEvents).toEqual([])

    // 3. User sends a message while progress check-in is thinking -> preempted immediately and user turn runs cleanly!
    mode = 'hold'
    holdProgress = deferred()
    const inFlight = dispatcher.deliverProgressCheckin([checkinItem])
    await Bun.sleep(5)
    expect(dispatcher.isProgressCheckinTurn()).toBe(true)

    mode = 'reply'
    await dispatcher.handleUserMessage({ text: '进度咋样了' })
    expect(await inFlight).toBe('aborted')
    await dispatcher.waitForIdle()
    expect(abortCalls).toBe(1)
    expect(prompts.at(-1)).toBe('进度咋样了')

    // 4. Stale progress check-in aborts cleanly when target run stops or a real notice arrives.
    mode = 'hold'
    holdProgress = deferred()
    const staleFlight = dispatcher.deliverProgressCheckin([checkinItem])
    await Bun.sleep(5)
    dispatcher.abortProgressCheckinIfStale(() => false)
    expect(await staleFlight).toBe('aborted')
    expect(abortCalls).toBe(2)
    expect(progressEndedCalls).toBeGreaterThanOrEqual(4)
  })

  test('extractTrailingAssistantError surfaces Pi assistant error outcomes without leaking credentials or stale errors', async () => {
    const { extractTrailingAssistantError } = await import('../src/main/bot/projection')
    const priorFailed = { role: 'assistant', stopReason: 'error', errorMessage: 'old error' }
    const userMsg = { role: 'user', content: [{ type: 'text', text: 'hello' }] }

    // Unchanged history must not re-report a previous turn's error.
    expect(extractTrailingAssistantError([priorFailed], priorFailed)).toBeNull()

    // A failed assistant outcome appended during this turn surfaces its sanitized message.
    const oauthErr = {
      role: 'assistant',
      stopReason: 'error',
      errorMessage: 'OAuth refresh failed (401) using Bearer eyJhbGciOiJIUzI1NiJ9.secret and sk-1234567890abcdef1234'
    }
    const surfaced = extractTrailingAssistantError([priorFailed, userMsg, oauthErr], priorFailed)
    expect(surfaced).toContain('OAuth refresh failed (401)')
    expect(surfaced).not.toContain('eyJhbGciOiJIUzI1NiJ9.secret')
    expect(surfaced).not.toContain('sk-1234567890abcdef1234')

    // If Pi retried after an error and the final assistant message succeeded, return null.
    const recovered = { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '' }] }
    expect(extractTrailingAssistantError([priorFailed, userMsg, oauthErr, recovered], priorFailed)).toBeNull()

    // Fallback text when provider omits errorMessage.
    expect(extractTrailingAssistantError([userMsg, { role: 'assistant', stopReason: 'error' }], undefined)).toBe(
      'The model request failed'
    )
  })
})
