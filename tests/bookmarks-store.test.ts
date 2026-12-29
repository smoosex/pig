import { mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReplyBookmark } from '../src/shared/bookmarks'
import { runSelf } from './helpers/subprocess'

async function fixture(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'pig-bookmarks-'))
  mock.module('../src/main/pig-dir', () => ({ pigPath: () => join(root, 'bookmarks.json') }))
  const { BookmarkStore } = await import('../src/main/bookmarks')
  const file = join(root, 'bookmarks.json')
  const item = (id: string): ReplyBookmark => ({
    id: `session/${id}`, entryId: id, turnId: `turn-${id}`, kind: 'project', preview: `Reply ${id}`, createdAt: 1,
    session: { id: 'session', path: '/sessions/example.jsonl', cwd: '/project', created: '', modified: '', size: 0, firstMessage: 'Question' }
  })
  const externalItem = (turnIndex: number): ReplyBookmark => ({
    id: `ext:agy:s1/turn-${turnIndex + 1}`,
    entryId: `turn-${turnIndex + 1}`,
    turnId: `turn-${turnIndex + 1}`,
    turnIndex,
    kind: 'external-agent',
    preview: `External reply ${turnIndex}`,
    createdAt: 2,
    externalAgent: {
      id: 'ext:agy:s1',
      provider: 'agy',
      externalSessionId: 's1',
      cwd: '/project',
      title: 'Agy Chat',
      firstMessage: 'Hi agy'
    }
  })
  try {
    const store = new BookmarkStore(() => file)
    assert.deepEqual(await store.list(), { revision: 0, items: [] })
    const recoveredExternal: ReplyBookmark = {
      id: 'ext:codex:old-thread/turn-1',
      entryId: 'turn-1',
      turnId: 'turn-1',
      turnIndex: 0,
      kind: 'external-agent',
      preview: 'Recovered Codex reply',
      createdAt: 3,
      externalAgent: {
        id: 'ext:codex:old-thread',
        provider: 'codex',
        externalSessionId: 'new-thread',
        cwd: '/project',
        title: 'Codex',
        firstMessage: 'Hi codex'
      }
    }
    await Promise.all([store.add(item('a')), store.add(item('b')), store.add(externalItem(2)), store.add(recoveredExternal)])
    assert.deepEqual((await store.list()).items.map(item => item.id), [
      'ext:codex:old-thread/turn-1',
      'ext:agy:s1/turn-3',
      'session/b',
      'session/a'
    ])
    const revision = (await store.list()).revision
    assert.equal((await store.add(item('a'))).revision, revision, 'duplicate adds are idempotent')
    assert.equal((await store.add(externalItem(2))).revision, revision, 'duplicate external-agent adds are idempotent')
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.deepEqual(await new BookmarkStore(() => file).list(), await store.list(), 'restart preserves every reference')
    await Promise.all([store.remove('session/a'), store.add(item('c'))])
    assert.deepEqual((await store.list()).items.map(item => item.entryId), ['c', 'turn-1', 'turn-3', 'b'])
    assert.equal((await store.remove('missing')).revision, (await store.list()).revision)
    for (const invalid of [
      '{SECRET-broken',
      JSON.stringify({ revision: 1, items: [{}] }),
      JSON.stringify({ revision: 1, items: [{ ...externalItem(0), entryId: 'turn-2' }] }),
      JSON.stringify({
        revision: 1,
        items: [{ ...recoveredExternal, externalAgent: { ...recoveredExternal.externalAgent, provider: 'agy' } }]
      })
    ]) {
      await writeFile(file, invalid)
      await assert.rejects(store.list(), /Invalid bookmark/)
      await assert.rejects(store.add(item('d')), /Invalid bookmark/)
      assert.equal(await readFile(file, 'utf8'), invalid, 'bad data must never be overwritten')
    }
    await writeFile(file, JSON.stringify({ revision: 0, items: [] }))
    await store.add(item('recovered'))
    assert.equal((await store.list()).items[0].entryId, 'recovered', 'a failed write does not poison the queue')
  } finally { await rm(root, { recursive: true, force: true }) }
}

if (process.argv.includes('--fixture')) await fixture()
else test('reply bookmarks persist atomically, serialize mutations and reject corrupt data', async () => {
  const result = await runSelf(import.meta.path, ['--fixture'], { timeoutMs: 15_000 })
  assert.equal(result.exitCode, 0, result.stderr || result.stdout)
})
