/**
 * File-change summaries and turn details stay scoped to the active branch leaf and runtime instance,
 * so switching to a sibling branch without tool calls (or reopening a session) never flashes stale diffs.
 */
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import type { SessionFileChangesSummary, TurnFileChangesResult } from '../src/shared/file-change-api'
import { runSelf } from './helpers/subprocess.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function runFixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

  const summaryRequests: Array<ReturnType<typeof deferred<SessionFileChangesSummary>>> = []
  const turnRequests: Array<ReturnType<typeof deferred<TurnFileChangesResult>>> = []
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      getSessionFileChanges: () => {
        const req = deferred<SessionFileChangesSummary>()
        summaryRequests.push(req)
        return req.promise
      },
      getTurnFileChanges: () => {
        const req = deferred<TurnFileChangesResult>()
        turnRequests.push(req)
        return req.promise
      }
    }
  })

  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
  const { emptyRuntime } = await import('../src/renderer/src/stores/sessions/runtime')
  const {
    useFileChangesStore,
    useLoadSessionFileChanges,
    useSessionFileChanges,
    useTurnFileChangeSummary,
    useTurnFileChanges
  } = await import('../src/renderer/src/stores/file-changes')

  const sessionId = 's1'
  const turnId = 't1'
  const branchASummary: SessionFileChangesSummary = {
    leafId: 'leaf-a',
    files: [{ path: '/p/a.ts', relativePath: 'a.ts', added: 3, removed: 1, unknownOperations: 0, operationCount: 1 }],
    turns: {
      [turnId]: [{ path: '/p/a.ts', relativePath: 'a.ts', added: 3, removed: 1, unknownOperations: 0, operationCount: 1 }]
    }
  }
  const branchBSummary: SessionFileChangesSummary = {
    leafId: 'leaf-b',
    files: [],
    turns: {}
  }

  let runtimeA = { ...emptyRuntime(), leafId: 'leaf-a', branchRequest: 1 }
  useSessionsStore.setState({
    openTabs: [{ id: sessionId, cwd: '/p', title: 'S', kind: 'project', loadState: 'ready' }],
    runtime: { [sessionId]: runtimeA }
  })

  const observed: {
    turnSummary?: ReturnType<typeof useTurnFileChangeSummary>
    sessionSummary?: ReturnType<typeof useSessionFileChanges>
    turnDetails?: ReturnType<typeof useTurnFileChanges>
  } = {}
  const current = () => ({ ...observed })

  function Probe({ warm, readSession, readDetails }: { warm: boolean; readSession: boolean; readDetails: boolean }) {
    useLoadSessionFileChanges(warm ? sessionId : null, false)
    observed.turnSummary = useTurnFileChangeSummary(sessionId, turnId)
    observed.sessionSummary = useSessionFileChanges(readSession ? sessionId : null)
    observed.turnDetails = useTurnFileChanges(sessionId, turnId, readDetails)
    return null
  }

  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)

  try {
    // 1. Warm branch A and verify summary + turn details populate for leaf-a.
    await act(async () => {
      root.render(h(Probe, { warm: true, readSession: false, readDetails: true }))
    })
    assert.equal(summaryRequests.length, 1)
    assert.equal(turnRequests.length, 1)
    await act(async () => {
      summaryRequests[0]!.resolve(branchASummary)
      turnRequests[0]!.resolve({
        leafId: 'leaf-a',
        files: [{ path: '/p/a.ts', relativePath: 'a.ts', added: 3, removed: 1, unknownOperations: 0, operations: [] }]
      })
    })
    assert.equal(current().turnSummary?.length, 1, 'branch A turn summary is visible on leaf-a')
    assert.equal(current().turnDetails?.status, 'ready')

    // 2. Switch to sibling branch B where the shared turn has no process (warm = false).
    // Even without issuing a new summary IPC, branch A's summary and turn details must disappear.
    await act(async () => {
      useSessionsStore.setState({
        runtime: { [sessionId]: { ...runtimeA, leafId: 'leaf-b', branchRequest: 2 } }
      })
      root.render(h(Probe, { warm: false, readSession: false, readDetails: false }))
    })
    assert.equal(summaryRequests.length, 1, 'a branch without tool turns does not fetch on switch')
    assert.equal(current().turnSummary, undefined, 'branch A summary must not leak onto branch B')
    assert.equal(current().turnDetails?.status, 'loading', 'turn details must not leak onto branch B')

    // 3. Hovering a file mention on branch B requests immediately and commits only leaf-b's summary.
    await act(async () => {
      root.render(h(Probe, { warm: false, readSession: true, readDetails: false }))
    })
    assert.equal(summaryRequests.length, 2)
    await act(async () => {
      summaryRequests[1]!.resolve(branchBSummary)
    })
    assert.equal(current().sessionSummary?.leafId, 'leaf-b')
    assert.deepEqual(current().sessionSummary?.files, [])

    // 4. A late summary or turn-details reply from an older branch or closed instance is discarded.
    await act(async () => {
      useSessionsStore.setState({
        runtime: { [sessionId]: { ...runtimeA, leafId: 'leaf-c', branchRequest: 3 } }
      })
      root.render(h(Probe, { warm: true, readSession: false, readDetails: true }))
    })
    assert.equal(summaryRequests.length, 3)
    assert.equal(turnRequests.length, 2)
    const reopened = { ...emptyRuntime(), leafId: 'leaf-c', branchRequest: 1 }
    await act(async () => {
      useSessionsStore.setState({
        runtime: { [sessionId]: reopened }
      })
    })
    await act(async () => {
      summaryRequests[2]!.resolve({ leafId: 'leaf-c', files: branchASummary.files, turns: branchASummary.turns })
      turnRequests[1]!.resolve({
        leafId: 'leaf-c',
        files: [{ path: '/p/a.ts', relativePath: 'a.ts', added: 3, removed: 1, unknownOperations: 0, operations: [] }]
      })
    })
    assert.equal(useFileChangesStore.getState().bySession[sessionId]?.summary, null,
      'stale response from a prior runtime instance must not populate the reopened instance')
    assert.equal(current().turnSummary, undefined)
    assert.equal(current().turnDetails?.status, 'loading')

    // 5. A response whose leafId disagrees with the requested scope is also rejected.
    assert.equal(summaryRequests.length, 4)
    await act(async () => {
      summaryRequests[3]!.resolve(branchASummary)
    })
    assert.equal(useFileChangesStore.getState().bySession[sessionId], undefined,
      'a response whose leafId does not match the current branch scope is cleared')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    await GlobalRegistrator.unregister()
  }
}

if (process.argv.includes('--file-changes-store-fixture')) {
  await runFixture()
} else {
  test('file-change summaries and turn details stay scoped to the active branch leaf and runtime instance', async () => {
    const { exitCode, stdout, stderr } = await runSelf(import.meta.path, ['--file-changes-store-fixture'])
    assert.equal(exitCode, 0, stderr || stdout)
  })
}
