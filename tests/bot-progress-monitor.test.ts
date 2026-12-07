import { describe, expect, test } from 'bun:test'
import {
  BotProgressMonitor,
  classifyBackendTool,
  type BotProgressCheckinOutcome
} from '../src/main/bot/progress-monitor'
import { formatProgressCheckinPrompt, type BotProgressCheckinItem } from '../src/main/bot/prompt'
import type { BotTaskLiveProgress } from '../src/shared/bot'

describe('classifyBackendTool', () => {
  test('classifies file reads/edits with safe basenames and never leaks raw shell commands or URLs', () => {
    expect(classifyBackendTool('read', { path: '/Users/dev/pig/src/main/index.ts' })).toEqual({
      stage: 'reading',
      detail: 'index.ts',
      stepLabel: 'read index.ts'
    })

    expect(classifyBackendTool('edit', { file_path: 'src/renderer/ImagePreview.tsx' })).toEqual({
      stage: 'editing',
      detail: 'ImagePreview.tsx',
      stepLabel: 'edited ImagePreview.tsx',
      editedFile: 'ImagePreview.tsx'
    })

    const testCmd = classifyBackendTool('bash', {
      command: 'API_KEY=super-secret-token bun test tests/image-preview.test.ts'
    })
    expect(testCmd).toEqual({ stage: 'testing', stepLabel: 'ran tests' })
    expect(testCmd.detail).toBeUndefined()
    expect(JSON.stringify(testCmd)).not.toContain('super-secret-token')

    const buildCmd = classifyBackendTool('bash', {
      command: 'TOKEN=abc123 bun run typecheck'
    })
    expect(buildCmd).toEqual({ stage: 'building', stepLabel: 'ran build/typecheck' })
    expect(JSON.stringify(buildCmd)).not.toContain('abc123')

    const webCall = classifyBackendTool('web_fetch', {
      url: 'https://example.com/private?token=secret123'
    })
    expect(webCall).toEqual({ stage: 'browsing', stepLabel: 'checked web' })
    expect(webCall.detail).toBeUndefined()
    expect(JSON.stringify(webCall)).not.toContain('secret123')
  })
})

describe('BotProgressMonitor', () => {
  test('emits deduplicated live progress, enriches run inspection, and protects generational runId on stop', () => {
    let clock = 1_000
    const emitted: Array<{ taskId: string; progress: BotTaskLiveProgress | null }> = []
    const stopped: Array<{ taskId: string; runId: string }> = []

    const monitor = new BotProgressMonitor({
      now: () => clock,
      thinkingResetDelayMs: 0,
      onLiveProgressChanged: (taskId, progress) => emitted.push({ taskId, progress }),
      onTrackedRunStopped: (taskId, runId) => stopped.push({ taskId, runId })
    })

    monitor.trackRun({
      taskId: 't-1',
      runId: 'r-1',
      sessionId: 's-1',
      projectCwd: '/repo/pig',
      title: 'Fix CORS copy',
      mode: 'write',
      startedAt: clock
    })
    expect(emitted).toHaveLength(1)
    expect(emitted[0].progress?.stage).toBe('thinking')

    clock += 2_000
    monitor.recordSessionEvent('t-1', 'r-1', {
      type: 'tool_execution_start',
      toolCallId: 'tc-1',
      toolName: 'edit',
      args: { path: '/repo/pig/src/main/index.ts' }
    })
    // Duplicate same-stage/detail turn_start while activeTool exists does not spam emits.
    monitor.recordSessionEvent('t-1', 'r-1', { type: 'turn_start' })
    expect(emitted).toHaveLength(2)
    expect(emitted[1].progress).toMatchObject({ stage: 'editing', detail: 'index.ts' })

    clock += 3_000
    monitor.recordSessionEvent('t-1', 'r-1', {
      type: 'tool_execution_end',
      toolCallId: 'tc-1',
      toolName: 'edit',
      isError: false
    })
    expect(emitted).toHaveLength(3)
    expect(emitted[2].progress?.stage).toBe('thinking')

    clock += 1_000
    monitor.recordSessionEvent('t-1', 'r-1', {
      type: 'tool_execution_start',
      toolCallId: 'tc-2',
      toolName: 'bash',
      args: { command: 'bun test tests/image-preview.test.ts' }
    })
    clock += 4_000
    monitor.recordSessionEvent('t-1', 'r-1', {
      type: 'tool_execution_end',
      toolCallId: 'tc-2',
      toolName: 'bash',
      isError: true
    })

    const inspection = monitor.getRunInspection('t-1')
    expect(inspection?.editedFiles).toEqual(['index.ts'])
    expect(inspection?.recentSteps).toEqual(['edited index.ts', 'ran tests (failed)'])

    // Stale runId stop does not clear a newer follow-up run.
    monitor.trackRun({
      taskId: 't-1',
      runId: 'r-2',
      sessionId: 's-2',
      projectCwd: '/repo/pig',
      title: 'Fix CORS copy',
      mode: 'write',
      startedAt: clock
    })
    monitor.stopTrackingRun('t-1', 'r-1')
    expect(monitor.getLiveProgressSnapshot()['t-1']?.runId).toBe('r-2')

    monitor.stopTrackingRun('t-1', 'r-2')
    expect(monitor.getLiveProgressSnapshot()['t-1']).toBeUndefined()
    expect(emitted.at(-1)).toEqual({ taskId: 't-1', progress: null })
    expect(stopped).toEqual([{ taskId: 't-1', runId: 'r-2' }])
    monitor.dispose()
  })

  test('tracks nested codemode tool calls for live stage and inspection, and holds last concrete stage across brief thinking gaps', async () => {
    let clock = 5_000
    const emitted: Array<{ taskId: string; progress: BotTaskLiveProgress | null }> = []

    const monitor = new BotProgressMonitor({
      now: () => clock,
      thinkingResetDelayMs: 30,
      onLiveProgressChanged: (taskId, progress) => emitted.push({ taskId, progress })
    })

    monitor.trackRun({
      taskId: 't-code',
      runId: 'r-code',
      sessionId: 's-code',
      projectCwd: '/repo/matheme',
      title: 'Read codebase',
      mode: 'read',
      startedAt: clock
    })

    // Top-level codemode followed by nested read/edit/test calls with parentToolCallId set
    monitor.recordSessionEvent('t-code', 'r-code', {
      type: 'tool_execution_start',
      toolCallId: 'cm-1',
      toolName: 'codemode',
      args: { code: 'await read("main.go")' }
    })
    monitor.recordSessionEvent('t-code', 'r-code', {
      type: 'tool_execution_start',
      toolCallId: 'cm-1/1',
      parentToolCallId: 'cm-1',
      toolName: 'read',
      args: { path: '/repo/matheme/main.go' }
    })
    monitor.recordSessionEvent('t-code', 'r-code', {
      type: 'tool_execution_end',
      toolCallId: 'cm-1/1',
      parentToolCallId: 'cm-1',
      toolName: 'read',
      isError: false
    })
    monitor.recordSessionEvent('t-code', 'r-code', {
      type: 'tool_execution_start',
      toolCallId: 'cm-1/2',
      parentToolCallId: 'cm-1',
      toolName: 'edit',
      args: { path: '/repo/matheme/pkg/apply.go' }
    })
    monitor.recordSessionEvent('t-code', 'r-code', {
      type: 'tool_execution_end',
      toolCallId: 'cm-1/2',
      parentToolCallId: 'cm-1',
      toolName: 'edit',
      isError: true
    })
    monitor.recordSessionEvent('t-code', 'r-code', {
      type: 'tool_execution_end',
      toolCallId: 'cm-1',
      toolName: 'codemode',
      isError: false
    })

    // Immediately after fast codemode ends, last concrete stage stays visible instead of blinking back to thinking.
    expect(monitor.getLiveProgressSnapshot()['t-code']).toMatchObject({
      stage: 'editing',
      detail: 'apply.go'
    })
    // Placeholder `used codemode` was replaced by the real nested steps.
    const inspection = monitor.getRunInspection('t-code')
    expect(inspection?.editedFiles).toEqual(['apply.go'])
    expect(inspection?.recentSteps).toEqual(['read main.go', 'edited apply.go (failed)'])

    // Once pure LLM thinking persists past thinkingResetDelayMs, stage transitions cleanly to thinking.
    await Bun.sleep(50)
    expect(monitor.getLiveProgressSnapshot()['t-code']?.stage).toBe('thinking')
    expect(emitted.map((e) => e.progress ? `${e.progress.stage}${e.progress.detail ? `:${e.progress.detail}` : ''}` : 'null')).toEqual([
      'thinking',
      'running_command',
      'reading:main.go',
      'editing:apply.go',
      'thinking'
    ])
    monitor.dispose()
  })

  test('enforces tiered backoff (60s -> +150s -> +300s, max 3), anti-noise fingerprint gate, and single long-step alert', async () => {
    let clock = 100_000
    const deliveries: BotProgressCheckinItem[][] = []
    let nextOutcome: BotProgressCheckinOutcome = 'delivered'

    const monitor = new BotProgressMonitor({
      now: () => clock,
      firstCheckinMs: 60_000,
      secondCheckinIntervalMs: 150_000,
      longRunCheckinIntervalMs: 300_000,
      maxCheckinsPerRun: 3,
      minGlobalGapMs: 60_000,
      longStepThresholdMs: 90_000,
      surfaceGraceMs: 10_000,
      deliverCheckin: async (items) => {
        deliveries.push(items)
        return nextOutcome
      }
    })
    monitor.setSurface('bot')
    monitor.setWindowFocused(true)
    clock += 15_000 // past initial surface grace

    monitor.trackRun({
      taskId: 't-1',
      runId: 'r-1',
      sessionId: 's-1',
      projectCwd: '/repo/pig',
      title: 'Refactor build pipeline',
      mode: 'write',
      startedAt: clock
    })

    // No tool steps or assistant notes yet at 60s -> skip silently (anti-noise).
    clock += 60_000
    expect(await monitor.tick()).toBe('none')
    expect(deliveries).toHaveLength(0)

    // Record real progress -> Check-in #1 fires immediately!
    monitor.recordSessionEvent('t-1', 'r-1', {
      type: 'tool_execution_start',
      toolCallId: 'tc-edit',
      toolName: 'edit',
      args: { path: 'src/build.ts' }
    })
    monitor.recordSessionEvent('t-1', 'r-1', {
      type: 'tool_execution_end',
      toolCallId: 'tc-edit',
      toolName: 'edit',
      isError: false
    })
    expect(await monitor.tick()).toBe('delivered')
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0][0].checkinNumber).toBe(1)
    expect(deliveries[0][0].isFinalCheckin).toBe(false)
    expect(deliveries[0][0].editedFiles).toEqual(['build.ts'])
    expect(formatProgressCheckinPrompt(deliveries[0])).toContain('do NOT pass `taskIds`')

    // Advance 150s with ZERO new events -> fingerprint unchanged, no active long tool -> skip!
    clock += 150_000
    expect(await monitor.tick()).toBe('none')
    expect(deliveries).toHaveLength(1)

    // Start a long-running build command; at +30s it's new progress -> Check-in #2 fires!
    monitor.recordSessionEvent('t-1', 'r-1', {
      type: 'tool_execution_start',
      toolCallId: 'tc-build',
      toolName: 'bash',
      args: { command: 'bun run build' }
    })
    expect(await monitor.tick()).toBe('delivered')
    expect(deliveries).toHaveLength(2)
    expect(deliveries[1][0].checkinNumber).toBe(2)
    expect(deliveries[1][0].stage).toBe('building')

    // Command stays stuck for +300s (same fingerprint, same active tool >= 90s) -> ONE long-step final Check-in #3 fires!
    clock += 300_000
    expect(await monitor.tick()).toBe('delivered')
    expect(deliveries).toHaveLength(3)
    expect(deliveries[2][0].checkinNumber).toBe(3)
    expect(deliveries[2][0].isFinalCheckin).toBe(true)
    expect(deliveries[2][0].activeToolDurationMs).toBeGreaterThanOrEqual(300_000)

    // Cap reached (3/3): even with new progress and +600s later, never fires a 4th check-in.
    clock += 600_000
    monitor.recordSessionEvent('t-1', 'r-1', {
      type: 'tool_execution_end',
      toolCallId: 'tc-build',
      toolName: 'bash',
      isError: false
    })
    expect(await monitor.tick()).toBe('none')
    expect(deliveries).toHaveLength(3)

    // Verify skipped check-in doesn't spin or burn checkinCount, and same long tool isn't repeated.
    nextOutcome = 'skipped'
    monitor.trackRun({
      taskId: 't-2',
      runId: 'r-2',
      sessionId: 's-2',
      projectCwd: '/repo/pig',
      title: 'Long command',
      mode: 'read',
      startedAt: clock
    })
    monitor.recordSessionEvent('t-2', 'r-2', {
      type: 'tool_execution_start',
      toolCallId: 'tc-slow',
      toolName: 'bash',
      args: { command: 'bun run test' }
    })
    clock += 100_000
    expect(await monitor.tick()).toBe('skipped')
    // Still same stuck tool 200s later -> reportedLongStepToolCallId already recorded -> no repeat!
    clock += 200_000
    expect(await monitor.tick()).toBe('none')

    monitor.dispose()
  })

  test('stays completely silent outside BotPage, when unfocused, typing, holding draft, blocked on approval, or chatting; bundles multi-task runs', async () => {
    let clock = 50_000
    let busy = false
    let focused = false
    const deliveries: BotProgressCheckinItem[][] = []

    const monitor = new BotProgressMonitor({
      now: () => clock,
      firstCheckinMs: 60_000,
      idleConversationGapMs: 45_000,
      surfaceGraceMs: 10_000,
      typingGraceMs: 6_000,
      isWindowFocused: () => focused,
      isBotBusy: () => busy,
      deliverCheckin: async (items) => {
        deliveries.push(items)
        return 'delivered'
      }
    })

    // Start two concurrent tasks while user is on Workspace.
    monitor.trackRun({
      taskId: 't-a',
      runId: 'r-a',
      sessionId: 's-a',
      projectCwd: '/repo/a',
      title: 'Task A',
      mode: 'write',
      startedAt: clock
    })
    monitor.trackRun({
      taskId: 't-b',
      runId: 'r-b',
      sessionId: 's-b',
      projectCwd: '/repo/b',
      title: 'Task B',
      mode: 'read',
      startedAt: clock + 5_000
    })
    monitor.recordSessionEvent('t-a', 'r-a', {
      type: 'tool_execution_start',
      toolCallId: 'tc-a1',
      toolName: 'read',
      args: { path: 'a.ts' }
    })
    monitor.recordSessionEvent('t-b', 'r-b', {
      type: 'tool_execution_start',
      toolCallId: 'tc-b1',
      toolName: 'grep'
    })

    // 1. Off Bot page -> silent even after 90s.
    clock += 90_000
    expect(await monitor.tick()).toBe('none')

    // 2. Switch to Bot page while window unfocused -> still silent.
    monitor.setSurface('bot')
    expect(await monitor.tick()).toBe('none')

    // 3. Window focuses -> honors 10s surface/focus grace period before speaking.
    focused = true
    monitor.setWindowFocused(true)
    expect(await monitor.tick()).toBe('waiting')
    clock += 10_000

    // 4. Draft or active typing -> held back.
    monitor.setComposerActivity({ hasDraft: true, typing: true })
    expect(await monitor.tick()).toBe('none')
    monitor.setComposerActivity({ hasDraft: false, typing: true })
    expect(await monitor.tick()).toBe('waiting')
    clock += 6_000
    monitor.setComposerActivity({ hasDraft: false, typing: false })

    // 5. Bot busy -> held back.
    busy = true
    expect(await monitor.tick()).toBe('none')
    busy = false

    // 6. Recent unrelated user chat -> held back for 45s quiet gap.
    monitor.onUserTurnStarted()
    monitor.onAssistantReply()
    clock += 20_000
    expect(await monitor.tick()).toBe('waiting')
    clock += 25_000

    // 7. Task B blocked on approval -> only Task A is included when delivering.
    monitor.setTaskBlockedApproval('t-b', true)
    expect(await monitor.tick()).toBe('delivered')
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0].map((i) => i.taskId)).toEqual(['t-a'])

    // 8. Unblock Task B + advance past global gap & Task B's firstCheckinMs -> bundles both running tasks together!
    monitor.setTaskBlockedApproval('t-b', false)
    clock += 60_000
    expect(await monitor.tick()).toBe('delivered')
    expect(deliveries).toHaveLength(2)
    expect(deliveries[1].map((i) => i.taskId).sort()).toEqual(['t-a', 't-b'])

    monitor.dispose()
  })
})
