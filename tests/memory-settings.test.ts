/** File-memory preferences stay independent of session-memory workers. */
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { FileMemorySettingsPatch } from '../src/shared/api'
import { runSelf } from './helpers/subprocess'

async function fixture(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'pig-memory-settings-'))
  const previous = process.env.PIG_DIR
  process.env.PIG_DIR = root
  const { getMemorySettings, setMemorySettings } = await import('../src/main/features/memory-settings')
  const path = join(root, 'memory-settings.json')
  const omPath = join(root, 'observational-memory', 'settings.json')
  try {
    assert.deepEqual(await getMemorySettings(), {}, 'missing settings keep file memory enabled by default')
    await setMemorySettings({ fileMemory: { enabled: false } })
    assert.equal((await stat(path)).mode & 0o777, 0o600)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { fileMemory: { enabled: false } })

    await mkdir(dirname(omPath), { recursive: true })
    await writeFile(omPath, JSON.stringify({ 'observational-memory': {
      model: { provider: 'unused', id: 'unused' }, passive: true
    } }))
    const om = await import('../src/main/features/observational-memory-settings')
    assert.deepEqual(await om.getMemorySettings(), { model: { provider: 'unused', id: 'unused' }, passive: true })
    await om.setMemorySettings({ consolidateWhenIdle: true })
    assert.deepEqual(await getMemorySettings(), { fileMemory: { enabled: false } })
    await writeFile(omPath, '{broken')
    await assert.rejects(om.setMemorySettings({ consolidateWhenIdle: false }), SyntaxError)
    assert.equal(await readFile(omPath, 'utf8'), '{broken')
    assert.deepEqual(await getMemorySettings(), { fileMemory: { enabled: false } }, 'file-memory settings never consult OM worker config')
    await Promise.all([
      setMemorySettings({ fileMemory: { enabled: true } }),
      setMemorySettings({ fileMemory: { enabled: false } })
    ])
    assert.deepEqual(await getMemorySettings(), { fileMemory: { enabled: false } })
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
else test('file-memory settings preserve enablement without loading worker configuration', async () => {
  const result = await runSelf(import.meta.path, ['--memory-settings-fixture'])
  assert.equal(result.exitCode, 0, result.stderr || result.stdout)
})
