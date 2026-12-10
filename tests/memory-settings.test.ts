/** File-memory, OM, review, subagents, and app settings share `$PIG_DIR/settings.json` via one serialized queue. */
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FileMemorySettingsPatch } from '../src/shared/api'
import { runSelf } from './helpers/subprocess'

async function fixture(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'pig-memory-settings-'))
  const previous = process.env.PIG_DIR
  process.env.PIG_DIR = root
  const { getMemorySettings, setMemorySettings } = await import('../src/main/features/memory-settings')
  const om = await import('../src/main/features/observational-memory-settings')
  const { updatePigSettings, loadPigSettings } = await import('../src/main/pig-settings')
  const { setReviewSettings, getReviewSettings } = await import('../src/main/features/review/settings')
  const { writeSubagentSettings, readSubagentSettings } = await import('../src/main/features/subagents/settings')
  const path = join(root, 'settings.json')
  try {
    assert.deepEqual(await getMemorySettings(), {}, 'missing settings keep file memory enabled by default')
    await setMemorySettings({ fileMemory: { enabled: false } })
    assert.equal((await stat(path)).mode & 0o777, 0o600)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { version: 1, fileMemory: { enabled: false } })

    // Concurrent updates across all consolidated namespaces preserve every sibling field.
    await Promise.all([
      updatePigSettings(() => ({ appearance: 'dark', locale: 'en' })),
      om.setMemorySettings({ model: { provider: 'unused', id: 'unused' }, passive: true, consolidateWhenIdle: true }),
      setReviewSettings({ provider: 'rev', modelId: 'm1', thinking: 'high' }),
      writeSubagentSettings({ maxConcurrent: 6, timeoutMinutes: 20, maxTurns: 40 }),
      setMemorySettings({ fileMemory: { enabled: true } }),
      setMemorySettings({ fileMemory: { enabled: false } })
    ])
    assert.equal((await loadPigSettings(true)).appearance, 'dark')
    assert.equal((await loadPigSettings(true)).locale, 'en')
    assert.deepEqual(await getMemorySettings(), { fileMemory: { enabled: false } })
    assert.deepEqual(await om.getMemorySettings(), { model: { provider: 'unused', id: 'unused' }, passive: true, consolidateWhenIdle: true })
    assert.deepEqual(await getReviewSettings(), { provider: 'rev', modelId: 'm1', thinking: 'high' })
    assert.deepEqual(await readSubagentSettings(), { maxConcurrent: 6, timeoutMinutes: 20, maxTurns: 40 })

    // An invalid OM namespace does not break file-memory reads, and valid writes leave unrelated namespaces intact.
    const saved = JSON.parse(await readFile(path, 'utf8'))
    await writeFile(path, JSON.stringify({ ...saved, 'observational-memory': [] }))
    await assert.rejects(om.setMemorySettings({ consolidateWhenIdle: false }), /Invalid observational-memory namespace/)
    assert.deepEqual(await getMemorySettings(), { fileMemory: { enabled: false } }, 'file-memory settings never consult OM worker config')

    await writeFile(path, JSON.stringify({ version: 1, fileMemory: { enabled: false } }))
    assert.deepEqual(await setMemorySettings({ fileMemory: null }), {})
    assert.deepEqual(await getMemorySettings(), {})

    for (const patch of [
      { observeAfterTokens: 900 }, { model: { provider: 'x', id: 'y' } },
      { fileMemory: { enabled: true, model: {} } }, { fileMemory: { enabled: 'false' } }
    ]) await assert.rejects(setMemorySettings(patch as FileMemorySettingsPatch), /Unknown memory setting|Invalid/)
    const broken = '{broken'
    await writeFile(path, broken)
    await assert.rejects(getMemorySettings(), SyntaxError)
    await assert.rejects(setMemorySettings({ fileMemory: { enabled: true } }), SyntaxError)
    await assert.rejects(om.setMemorySettings({ consolidateWhenIdle: false }), SyntaxError)
    assert.equal(await readFile(path, 'utf8'), broken)
    await rm(path)
    assert.deepEqual(await getMemorySettings(), {}, 'failed reads do not poison the queue')
    await mkdir(path)
    await assert.rejects(getMemorySettings(), { code: 'EISDIR' })
  } finally {
    if (previous === undefined) delete process.env.PIG_DIR
    else process.env.PIG_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
}

if (process.argv.includes('--memory-settings-fixture')) await fixture()
else test('consolidated settings.json preserves sibling namespaces and isolates invalid sections', async () => {
  const result = await runSelf(import.meta.path, ['--memory-settings-fixture'])
  assert.equal(result.exitCode, 0, result.stderr || result.stdout)
})
