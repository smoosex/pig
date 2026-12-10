import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runSelf } from './helpers/subprocess.ts'

const PASSING_TURNS = 120
const PADDING = 20_000

/** A real JSONL with more turns than the tail window covers, so opening has to stay provisional. */
async function writeSession(
  file: string,
  cwd: string,
  id = 'tail-session',
  turns = PASSING_TURNS,
  padding = PADDING
): Promise<void> {
  const lines = [
    JSON.stringify({ type: 'session', version: 3, id, cwd, timestamp: '2026-01-01T00:00:00.000Z' })
  ]
  let parent: string | null = null
  for (let i = 0; i < turns; i++) {
    const stamp = `2026-01-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`
    lines.push(
      JSON.stringify({
        type: 'message', id: `u${i}`, parentId: parent, timestamp: stamp,
        message: { role: 'user', content: `question ${i}`, timestamp: i * 1000 }
      })
    )
    lines.push(
      JSON.stringify({
        type: 'message', id: `a${i}`, parentId: `u${i}`, timestamp: stamp,
        message: {
          role: 'assistant', provider: 'acme', model: 'one', stopReason: 'stop',
          content: [{ type: 'text', text: `answer ${i} ${'x'.repeat(padding)}` }],
          usage: { input: 5, output: 1, cacheRead: 0, cacheWrite: 0 },
          timestamp: i * 1000 + 1
        }
      })
    )
    parent = `a${i}`
  }
  await writeFile(file, `${lines.join('\n')}\n`)
}

/** A session whose mid-file row passes the probe but no parser can read: only the SDK can judge it. */
function corruptSessionText(id: string, cwd: string, corrupt: string): string {
  return `${[
    JSON.stringify({ type: 'session', version: 3, id, cwd, timestamp: '2026-01-01T00:00:00.000Z' }),
    JSON.stringify({ type: 'message', id: 'u0', parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'user', content: 'q0' } }),
    JSON.stringify({
      type: 'message', id: 'a0', parentId: 'u0', timestamp: '2026-01-01T00:00:02.000Z',
      message: {
        role: 'assistant', provider: 'test', model: 'recorder', stopReason: 'stop',
        content: [{ type: 'text', text: 'first' }],
        usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 }
      }
    }),
    corrupt,
    JSON.stringify({ type: 'message', id: 'u1', parentId: 'm1', timestamp: '2026-01-01T00:00:04.000Z', message: { role: 'user', content: 'q1' } }),
    JSON.stringify({
      type: 'message', id: 'a1', parentId: 'u1', timestamp: '2026-01-01T00:00:05.000Z',
      message: {
        role: 'assistant', provider: 'test', model: 'recorder', stopReason: 'stop',
        content: [{ type: 'text', text: 'second' }],
        usage: { input: 20, output: 3, cacheRead: 0, cacheWrite: 0 }
      }
    })
  ].join('\n')}\n`
}

/** A trailing comma: the probe only sees a well-shaped line that ends in `}`. */
const CORRUPT_MODEL_CHANGE =
  '{"type":"model_change","id":"m1","parentId":"a0","timestamp":"2026-01-01T00:00:03.000Z","provider":"test","modelId":"reasoner",}'

/** Let a queued main-thread task run. */
async function settleIndex(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
  await new Promise<void>((resolve) => setImmediate(resolve))
}

async function runFixture(): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'pig-open-window-')))
  const cwd = join(root, 'project')
  const file = join(cwd, 'session.jsonl')
  const previous = process.env.PIG_DIR
  const { mock } = await import('bun:test')
  let registry: typeof import('../src/main/pi/session-registry') | undefined
  try {
    await import('node:fs/promises').then(({ mkdir }) => mkdir(cwd, { recursive: true }))
    process.env.PIG_DIR = join(root, 'pig')
    await writeSession(file, cwd)

    // The IPC layer is exercised through the handlers it registers, so the validation guards can be
    // tested where they run rather than through a copy of them.
    const handlers = new Map<string, (...args: any[]) => any>()
    mock.module('electron', () => ({
      app: { isPackaged: false, getAppPath: () => process.cwd() },
      ipcMain: { handle: (channel: string, handler: (...args: any[]) => any) => { handlers.set(channel, handler) } },
      dialog: {},
      nativeTheme: { shouldUseDarkColors: false },
      BrowserWindow: { fromWebContents: () => ({}), getAllWindows: () => [] },
      // The branch namer forks a worker process; no handler under test reaches it.
      utilityProcess: {}
    }))
    mock.module(fileURLToPath(new URL('../src/main/project-worktrees.ts', import.meta.url)), () => ({
      worktrees: { assertAvailable() {} }
    }))
    mock.module(fileURLToPath(new URL('../src/main/pi/session-resources.ts', import.meta.url)), () => ({
      sessionResourceSettings: () => resourceSettings,
      createIsolatedResourceLoader: async () => ({ getExtensions: () => ({ extensions: [], errors: [] }) }),
      createNoExtensionsResourceLoader: async () => ({ getExtensions: () => ({ extensions: [], errors: [] }) }),
      sessionSkillChoices: () => []
    }))
    // Bun rebinds the module's exports when a mock is registered, so the real function has to be
    // captured as a value before the mock replaces it.
    const realTreeViews = (await import('../src/main/pi/session-tree')).buildSessionTreeViews
    let treeBuilds = 0
    mock.module(fileURLToPath(new URL('../src/main/pi/session-tree.ts', import.meta.url)), () => ({
      buildSessionTreeViews: (...args: Parameters<typeof realTreeViews>) => {
        treeBuilds += 1
        return realTreeViews(...args)
      }
    }))
    // The model runtime is faked so the controls read has a deterministic picker; the session file
    // readers stay real, because that is what these cases are about.
    const models = [
      { id: 'reasoner', provider: 'test', name: 'Reasoner', reasoning: true, contextWindow: 1000 },
      { id: 'recorder', provider: 'test', name: 'Recorder', reasoning: true, contextWindow: 500 },
      { id: 'plain', provider: 'test', name: 'Plain', reasoning: false, contextWindow: 200 }
    ]
    const sdk = await import('@earendil-works/pi-coding-agent')
    const resourceSettings = sdk.SettingsManager.fromStorage({ withLock(_scope, fn) { assert.equal(fn('{"packages":[]}'), undefined) } })
    mock.module('@earendil-works/pi-coding-agent', () => ({
      ...sdk,
      ModelRuntime: { create: async () => ({
        refresh: async () => {},
        getModel: (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id),
        getProvider: () => ({ name: 'Test' }),
        getAvailableSnapshot: () => models
      }) },
      SettingsManager: { create: () => ({
        getDefaultProvider: () => 'test',
        getDefaultModel: () => 'plain',
        getModelThinkingLevel: () => 'medium',
        getDefaultThinkingLevel: () => 'low', getCompactionSettings: () => ({ enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 })
      }) },
      createAgentSession: async ({ sessionManager }: { sessionManager: import('@earendil-works/pi-coding-agent').SessionManager }) => {
        const session = {
          sessionId: sessionManager.getSessionId(),
          sessionFile: sessionManager.getSessionFile(),
          sessionManager,
          model: models[0],
          thinkingLevel: 'medium',
          async setModel(model: (typeof models)[number]) { session.model = model },
          setThinkingLevel(level: string) { session.thinkingLevel = level },
          getAvailableThinkingLevels: () => ['low', 'medium'],
          getContextUsage: () => null,
          getFollowUpMessages: () => [],
          getSteeringMessages: () => [],
          agent: { streamFunction: () => { throw new Error('Unexpected model request') } },
          subscribe: () => () => {},
          bindExtensions: async () => {},
          abort: async () => {},
          dispose() {},
          extensionRunner: { emit: async () => {} }
        }
        return { session }
      }
    }))
    const history = await import('../src/main/pi/session-history')
    const readHistory = history.readSessionHistory
    let delayedIndex: { path: string; started(): void } | undefined
    mock.module(fileURLToPath(new URL('../src/main/pi/session-history.ts', import.meta.url)), () => ({
      ...history,
      readSessionHistory: (...args: Parameters<typeof readHistory>) => {
        const [operation, input, signal] = args
        if (operation === 'treeViews') treeBuilds += 1
        if (operation === 'index' && 'path' in input && delayedIndex?.path === input.path) {
          const { started } = delayedIndex
          return new Promise<never>((_resolve, reject) => {
            signal!.throwIfAborted()
            signal!.addEventListener('abort', () => reject(signal!.reason), { once: true })
            started()
          })
        }
        return readHistory(...args)
      }
    }))
    const pushes: Array<{ channel: string; update: Record<string, unknown> }> = []
    const windows = new EventEmitter()
    const waitForIndex = (sessionId: string, from: number) => {
      if (pushes.slice(from).some(({ update }) => update.sessionId === sessionId)) return
      return new Promise<void>((resolve) => { windows.once(sessionId, resolve) })
    }
    const win = {
      isDestroyed: () => false,
      webContents: Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        send: (channel: string, update: Record<string, unknown>) => {
          pushes.push({ channel, update })
          windows.emit(String(update.sessionId))
        }
      })
    } as unknown as import('electron').BrowserWindow

    registry = await import('../src/main/pi/session-registry')
    const [preview, concurrent] = await Promise.all([registry.openSession(file, win), registry.openSession(file, win)])
    assert.deepEqual(concurrent, preview, 'concurrent opens share the provisional window')
    assert.equal(preview.sessionId, 'tail-session')
    assert.equal(preview.display.indexPending, true, 'opening must not wait for the branch index')
    assert.equal(preview.display.startIndex, 0)
    assert.equal(preview.display.turns.length, 20, 'the tail window is what the first paint shows')
    assert.equal(preview.display.summary, undefined, 'the third place stays provisional too')
    assert.equal(pushes.length, 0, 'nothing is pushed before the index exists')

    // The index is built after the reply; its window replaces the provisional counts.
    await waitForIndex('tail-session', 0)
    assert.equal(pushes.length, 1, 'the deferred index announces exactly one window')
    assert.equal(pushes[0]!.channel, 'session:window')
    const update = pushes[0]!.update as {
      sessionId: string; startIndex: number; totalTurns: number; summary: { bytes: number }[]
    }
    assert.equal(update.sessionId, 'tail-session')
    assert.equal(update.totalTurns, PASSING_TURNS)
    assert.equal(update.startIndex, PASSING_TURNS - 20, 'the tail sits at the end of the branch')
    assert.equal(update.summary.length, PASSING_TURNS, 'the minimap gets one weight per turn')
    assert.ok(update.summary[0]!.bytes > 0)

    // A second open of the same session answers from the index it already built.
    const again = await registry.openSession(file, win)
    assert.equal(again.display.startIndex, PASSING_TURNS - 60)
    assert.equal(again.display.indexPending, undefined)
    assert.equal(again.display.summary?.length, PASSING_TURNS)

    const { getTurnWindow } = await import('../src/main/pi/session-display')
    const older = await getTurnWindow('tail-session', 0, 5)
    assert.equal(older.startIndex, 0)
    assert.deepEqual(older.turns.map((turn) => turn.id), ['u0', 'u1', 'u2', 'u3', 'u4'])

    // A row the byte index accepted but no parser can read: the index counts it, the SDK does not.
    const brokenDir = join(root, 'broken')
    const broken = join(brokenDir, 'session.jsonl')
    await mkdir(brokenDir, { recursive: true })
    await writeFile(broken, `${[
      JSON.stringify({ type: 'session', version: 3, id: 'broken-session', cwd, timestamp: '2026-01-01T00:00:00.000Z' }),
      JSON.stringify({ type: 'message', id: 'u0', parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'user', content: 'q0' } }),
      JSON.stringify({ type: 'message', id: 'a0', parentId: 'u0', timestamp: '2026-01-01T00:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }),
      // A trailing comma: the probe only sees a well-shaped line that ends with `}`.
      '{"type":"message","id":"u1","parentId":"a0","timestamp":"2026-01-01T00:00:03.000Z","message":{"role":"user","content":"q1",}}',
      JSON.stringify({ type: 'message', id: 'a1', parentId: 'u1', timestamp: '2026-01-01T00:00:04.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'second' }] } })
    ].join('\n')}\n`)
    const brokenMark = pushes.length
    const brokenPreview = await registry.openSession(broken, win)
    assert.equal(brokenPreview.sessionId, 'broken-session')
    await waitForIndex('broken-session', brokenMark)
    const indexUpdate = pushes[brokenMark]!.update as { totalTurns: number }
    assert.equal(indexUpdate.totalTurns, 2, 'the byte index counts the row a parser drops')

    const { getDisplayTurns } = await import('../src/main/pi/session-display')
    const { managerSource } = await import('../src/main/pi/session-source')
    const { displayWindow } = await import('../src/main/pi/session-source')
    const { SessionManager } = await import('@earendil-works/pi-coding-agent')
    // The SDK is the source of truth for a file the index cannot reproduce, whatever it makes of it.
    const expected = displayWindow(managerSource(SessionManager.open(broken)))
    const downgraded = await getDisplayTurns('broken-session')
    assert.deepEqual(downgraded.turns.map((turn) => turn.id), expected.turns.map((turn) => turn.id))
    assert.equal(downgraded.totalTurns, expected.totalTurns)
    const correction = pushes[pushes.length - 1]!.update as { totalTurns: number; startIndex: number }
    assert.equal(correction.totalTurns, expected.totalTurns, 'the renderer is told the corrected window')
    assert.equal(correction.startIndex, expected.startIndex)
    // Every later read stays on the manager the file was downgraded to.
    const after = await getDisplayTurns('broken-session')
    assert.deepEqual(after.turns.map((turn) => turn.id), expected.turns.map((turn) => turn.id))
    assert.equal(after.totalTurns, expected.totalTurns)

    // A tail that already reached the file start must not be relabelled as a slice of the branch.
    const smallDir = join(root, 'small')
    const small = join(smallDir, 'session.jsonl')
    await mkdir(smallDir, { recursive: true })
    await writeSession(small, cwd, 'small-session', 100, 0)
    const smallMark = pushes.length
    const smallPreview = await registry.openSession(small, win)
    assert.equal(smallPreview.sessionId, 'small-session')
    assert.equal(smallPreview.display.turns.length, 100)
    assert.equal(smallPreview.display.indexPending, false, 'the tail already covered the whole file')
    await waitForIndex('small-session', smallMark)
    const smallUpdate = pushes[smallMark]!.update as { startIndex: number; totalTurns: number }
    assert.equal(smallUpdate.startIndex, 0, 'a window that holds every turn keeps its first turn')
    assert.equal(smallUpdate.totalTurns, 100)

    // The controls read is the picker's only source, and it reads the same rows the index does: a
    // row the probe accepted but the parser refuses must degrade to the SDK instead of rejecting.
    const controlsDir = join(root, 'controls')
    const controlsFile = join(controlsDir, 'session.jsonl')
    const controlsId = 'controls-session'
    await mkdir(controlsDir, { recursive: true })
    await writeFile(controlsFile, corruptSessionText(controlsId, cwd, CORRUPT_MODEL_CHANGE))
    const controlsMark = pushes.length
    assert.equal((await registry.openSession(controlsFile, win)).sessionId, controlsId)
    await waitForIndex(controlsId, controlsMark)
    const controlsUpdate = pushes[controlsMark]!.update as { error?: string; totalTurns: number }
    assert.equal(controlsUpdate.error, undefined, 'the index accepted a line it cannot parse')
    assert.equal(controlsUpdate.totalTurns, 2, 'the index counts the row a parser drops')
    const controls = await registry.getSessionControls(controlsId)
    assert.equal(controls.model?.id, 'recorder', 'the SDK answers for the file the index disagreed with')
    assert.ok(controls.thinkingLevels.length > 0, 'the picker is filled instead of left at defaults')

    // Lightbox images read the same file: a row no parser can read is an absent image, not a
    // rejected protocol request that renders as a broken picture.
    const imageDir = join(root, 'image')
    const imageFile = join(imageDir, 'session.jsonl')
    const imageId = 'image-session'
    await mkdir(imageDir, { recursive: true })
    await writeFile(imageFile, corruptSessionText(imageId, cwd, CORRUPT_MODEL_CHANGE))
    const imageMark = pushes.length
    assert.equal((await registry.openSession(imageFile, win)).sessionId, imageId)
    await waitForIndex(imageId, imageMark)
    assert.equal((await registry.sessionEntryLookup(imageId, 'a0'))?.id, 'a0', 'a readable entry still resolves')
    assert.equal(await registry.sessionEntryLookup(imageId, 'm1'), undefined,
      'the unrelated row is an absent image, and the read does not throw')

    // A choice made while the file was still readable has to survive the fallback that a later read
    // triggers: the replacement session carries it, so the picker does not silently reset.
    const carryDir = join(root, 'carry')
    const carryFile = join(carryDir, 'session.jsonl')
    const carryId = 'carry-session'
    await mkdir(carryDir, { recursive: true })
    await writeFile(carryFile, `${[
      JSON.stringify({ type: 'session', version: 3, id: carryId, cwd, timestamp: '2026-01-01T00:00:00.000Z' }),
      JSON.stringify({ type: 'message', id: 'u0', parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'user', content: 'q0' } }),
      JSON.stringify({
        type: 'message', id: 'a0', parentId: 'u0', timestamp: '2026-01-01T00:00:02.000Z',
        message: { role: 'assistant', provider: 'test', model: 'recorder', stopReason: 'stop', content: [{ type: 'text', text: 'first' }], usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 } }
      }),
      '{"type":"message","id":"u1","parentId":"a0","timestamp":"2026-01-01T00:00:03.000Z","message":{"role":"user","content":"q1",}}',
      JSON.stringify({
        type: 'message', id: 'a1', parentId: 'u1', timestamp: '2026-01-01T00:00:04.000Z',
        message: { role: 'assistant', provider: 'test', model: 'recorder', stopReason: 'stop', content: [{ type: 'text', text: 'second' }], usage: { input: 20, output: 3, cacheRead: 0, cacheWrite: 0 } }
      })
    ].join('\n')}\n`)
    const carryMark = pushes.length
    assert.equal((await registry.openSession(carryFile, win)).sessionId, carryId)
    await waitForIndex(carryId, carryMark)
    // Controls only read the last model/thinking/assistant rows, so this pick succeeds untouched.
    assert.equal((await registry.setSessionModel(carryId, 'test', 'reasoner')).model?.id, 'reasoner')
    // Reading the tree walks every branch row, finds the corrupt one, and falls back to the SDK.
    await registry.getSessionTrees(carryId)
    assert.equal((await registry.getSessionControls(carryId)).model?.id, 'reasoner',
      'the model the user picked before the fallback is not replaced by the file default')

    // The prompt path can promote a pending file session before its deferred scan runs: the scan has
    // nobody left to answer, and its file-index window must not overwrite the live session's view.
    const guardDir = join(root, 'guard')
    const guardFile = join(guardDir, 'session.jsonl')
    await mkdir(guardDir, { recursive: true })
    await writeFile(guardFile, `${[
      JSON.stringify({ type: 'session', version: 3, id: 'guard-session', cwd, timestamp: '2026-01-01T00:00:00.000Z' }),
      JSON.stringify({ type: 'message', id: 'u0', parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'user', content: 'q0' } }),
      '{"type":"message","id":"a0","parentId":"u0","timestamp":"2026-01-01T00:00:02.000Z","message":{"role":"assistant","content":[{"type":"text","text":"x",}],}}',
      JSON.stringify({ type: 'message', id: 'u1', parentId: 'u0', timestamp: '2026-01-01T00:00:03.000Z', message: { role: 'user', content: 'q1' } })
    ].join('\n')}\n`)
    const guardMark = pushes.length
    assert.equal((await registry.openSession(guardFile, win)).sessionId, 'guard-session')
    await registry.prepareSession('guard-session')
    // The SDK owns the file now, and the queued scan has to stand down rather than read anything:
    // removing the file is how the test tells "did not scan" apart from "scanned and stayed quiet".
    await rm(guardFile, { force: true })
    const guardErrors: unknown[][] = []
    const originalGuardError = console.error
    console.error = (...args: unknown[]) => { guardErrors.push(args) }
    try {
      await settleIndex()
    } finally {
      console.error = originalGuardError
    }
    assert.deepEqual(guardErrors, [], 'a promoted session is not scanned by the index it no longer needs')
    assert.deepEqual(pushes.slice(guardMark), [], 'a promoted session is not answered by a file index')

    const handoffId = 'handoff-session'
    const handoffFile = join(root, 'handoff.jsonl')
    await writeSession(handoffFile, cwd, handoffId)
    const indexing = new Promise<void>((started) => { delayedIndex = { path: handoffFile, started } })
    await registry.openSession(handoffFile, win)
    const handoffReads = Promise.all([
      getTurnWindow(handoffId, 0, 2),
      registry.getSessionControls(handoffId)
    ])
    // Attach rejection handling before activation, so a broken handoff fails this assertion cleanly.
    void handoffReads.catch(() => {})
    await indexing
    await registry.prepareSession(handoffId)
    const [handoffPage, handoffControls] = await handoffReads
    assert.deepEqual(handoffPage.turns.map(turn => turn.id), ['u0', 'u1'], 'paging continues through SDK activation')
    assert.equal(handoffControls.model?.id, 'reasoner', 'suspended control reads use the activated SDK state')

    const handoffWriteId = 'handoff-write-session'
    const handoffWriteFile = join(root, 'handoff-write.jsonl')
    await writeSession(handoffWriteFile, cwd, handoffWriteId, 4, 0)
    const writeIndexing = new Promise<void>((started) => { delayedIndex = { path: handoffWriteFile, started } })
    await registry.openSession(handoffWriteFile, win)
    const handoffWrites = Promise.all([
      registry.setSessionModel(handoffWriteId, 'test', 'recorder'),
      registry.setSessionLabel(handoffWriteId, 'u0', 'marked')
    ])
    void handoffWrites.catch(() => {})
    await writeIndexing
    await registry.prepareSession(handoffWriteId)
    const [updatedControls] = await handoffWrites
    assert.equal(updatedControls.model?.id, 'recorder', 'suspended model updates hand off to the activated session')
    assert.equal((await registry.getSessionControls(handoffWriteId)).model?.id, 'recorder')
    const labeled = await registry.getSessionTrees(handoffWriteId, ['labeled-only'])
    assert.ok(labeled['labeled-only']?.some((row) => row.id === 'u0' && row.label === 'marked'),
      'suspended label updates hand off to the activated session')

    let finishRead!: () => void
    const waitForRead = new Promise<void>((resolve) => { finishRead = resolve })
    let startedRead!: () => void
    const readStarted = new Promise<void>((resolve) => { startedRead = resolve })
    const staleRead = registry.withSource(handoffId, async (source) => {
      startedRead()
      await waitForRead
      return source.leafId()
    })
    const staleOutcome = assert.rejects(staleRead, /Session changed while reading/)
    await readStarted
    await registry.closeSession(handoffId)
    delayedIndex = undefined
    await registry.openSession(handoffFile, win)
    await registry.prepareSession(handoffId)
    finishRead()
    await staleOutcome

    // Two readers of the same pending file share one tree build: the index cannot change while it is
    // pending, so a second walk would only duplicate work.
    treeBuilds = 0
    const [treeA, treeB] = await Promise.all([
      registry.getSessionTrees('tail-session'),
      registry.getSessionTrees('tail-session')
    ])
    assert.equal(treeBuilds, 1, 'concurrent tree reads build the tree once')
    assert.ok(treeA.default && treeA.default.length > 0)
    assert.deepEqual(
      treeA.default?.map((row) => row.id),
      treeB.default?.map((row) => row.id)
    )
    assert.equal(treeBuilds, 1, 'a cached tree is not rebuilt')

    // A window request is the one read with numeric arguments: a NaN start must not reach the reader
    // (it would make the renderer's own offset NaN and paging would silently stop), and a fat count
    // must not turn into one huge read.
    const ipcDir = join(root, 'ipc')
    const ipcFile = join(ipcDir, 'session.jsonl')
    await mkdir(ipcDir, { recursive: true })
    await writeSession(ipcFile, cwd, 'ipc-session', 260, 0)
    const ipcMark = pushes.length
    assert.equal((await registry.openSession(ipcFile, win)).sessionId, 'ipc-session')
    await waitForIndex('ipc-session', ipcMark)
    const { registerSessionIpc } = await import('../src/main/ipc/session')
    registerSessionIpc()
    const turnWindow = handlers.get('session:get-turn-window')!
    assert.ok(turnWindow, 'the window handler is registered')
    await assert.rejects(turnWindow({}, 'ipc-session', Number.NaN, 10), /non-negative integer/)
    await assert.rejects(turnWindow({}, 'ipc-session', -1, 10), /non-negative integer/)
    await assert.rejects(turnWindow({}, 'ipc-session', 1.5, 10), /non-negative integer/)
    await assert.rejects(turnWindow({}, 'ipc-session', 0, Number.NaN), /must be a number/)
    const clamped = (await turnWindow({}, 'ipc-session', 0, 5000)) as { turns: unknown[]; startIndex: number }
    assert.equal(clamped.startIndex, 0)
    assert.equal(clamped.turns.length, 200, 'one request never reads more than the page cap')
    const tiny = (await turnWindow({}, 'ipc-session', 0, 0)) as { turns: unknown[] }
    assert.equal(tiny.turns.length, 1, 'a count below one still reads one turn')
    const tail = (await turnWindow({}, 'ipc-session', 1000, 5)) as { turns: unknown[] }
    assert.equal(tail.turns.length, 0, 'a start beyond the branch is an empty window, not an error')

    // A session file that stops being one before the deferred index runs must surface as a reported
    // failure instead of escaping as an unhandled rejection: the reader refuses it and the SDK
    // fallback throws on it.
    const doomedDir = join(root, 'doomed')
    const doomed = join(doomedDir, 'session.jsonl')
    await mkdir(doomedDir, { recursive: true })
    await writeSession(doomed, cwd, 'doomed-session', 80, 0)
    const reported: unknown[][] = []
    const previousError = console.error
    // The index is queued with setImmediate: replacing the file inside the wrapper provably happens
    // before the queued task, whichever order the runtime dispatches its callbacks in.
    const immediate = globalThis.setImmediate
    globalThis.setImmediate = ((callback: (...args: never[]) => void, ...args: never[]) =>
      immediate(() => {
        writeFileSync(doomed, 'not a session anymore\n')
        callback(...args)
      })) as unknown as typeof globalThis.setImmediate
    console.error = (...args: unknown[]) => { reported.push(args) }
    const beforeDoomed = pushes.length
    try {
      await registry.openSession(doomed, win)
      await waitForIndex('doomed-session', beforeDoomed)
      assert.equal(reported.length, 1, 'the failed background index is reported once')
      assert.match(String(reported[0]), /Failed to index session/)
      // The renderer waits on this index: it has to hear that it will never arrive.
      assert.equal(pushes.length, beforeDoomed + 1, 'the failure reaches the renderer as well')
      const failure = pushes[beforeDoomed]!.update as { sessionId: string; error?: string }
      assert.equal(failure.sessionId, 'doomed-session')
      assert.match(String(failure.error), /not a valid/, 'the push carries the reason')
    } finally {
      console.error = previousError
      globalThis.setImmediate = immediate
    }

    // A failed scan is not a verdict on the file: reopening it asks for the index again, so a reader
    // who reopens a session whose first scan died is not left with a provisional window forever.
    await writeSession(doomed, cwd, 'doomed-session', 80, 0)
    const retryMark = pushes.length
    const retriedPreview = await registry.openSession(doomed, win)
    assert.equal(retriedPreview.sessionId, 'doomed-session')
    assert.equal(retriedPreview.display.turns.length, 80, 'the tail answers again while the index is rebuilt')
    await waitForIndex('doomed-session', retryMark)
    const retried = pushes[retryMark]!.update as { error?: string; totalTurns: number }
    assert.equal(retried.error, undefined, 'the second scan reports the index instead of another failure')
    assert.equal(retried.totalTurns, 80)

    const closingFile = join(root, 'closing.jsonl')
    await writeSession(closingFile, cwd, 'closing-session')
    const opening = registry.openSession(closingFile, win)
    const outcome = assert.rejects(opening, /Session is closing/)
    await registry.closeSession('closing-session')
    await outcome
    assert.throws(() => registry?.sessionState('closing-session'), /Session not found/)
    const reopened = await registry.openSession(closingFile, win)
    assert.equal(reopened.display.turns.length, 20,
      'a cancelled tail cannot prevent a later open')
    const imageLookup = registry.sessionEntryLookup('closing-session', reopened.display.turns.at(-1)!.id)
    await registry.closeSession('closing-session')
    assert.equal(await imageLookup, undefined, 'closing a pending image lookup makes the image absent')
  } finally {
    if (previous === undefined) delete process.env.PIG_DIR
    else process.env.PIG_DIR = previous
    await registry?.disposeAll()
    await rm(root, { recursive: true, force: true })
  }
}

if (process.argv.includes('--open-window-fixture')) {
  await runFixture()
} else {
  test('opening shows the tail before the branch index exists', async () => {
    const { exitCode, stdout, stderr } = await runSelf(import.meta.path, ['--open-window-fixture'], {
      cwd: new URL('..', import.meta.url).pathname,
      timeoutMs: 25_000
    })
    assert.equal(exitCode, 0, stderr || stdout)
  }, 30_000)
}
