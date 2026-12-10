/**
 * Every Pig session replaces the SDK's Pi CLI docs section in place with a concise Pig pointer
 * directing the model to Pig's bundled user guide on demand, without exposing `$PIG_DIR` paths
 * or Pi CLI documentation.
 */
import { mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSelf } from './helpers/subprocess.ts'

async function fixture(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'pig-docs-'))
  const pigRoot = join(root, 'pig')
  const agentRoot = join(root, 'agent')
  process.env.PIG_DIR = pigRoot
  process.env.PI_CODING_AGENT_DIR = agentRoot
  process.env.PI_OFFLINE = '1'
  let packaged = false
  mock.module('electron', () => ({
    app: {
      get isPackaged() { return packaged },
      getAppPath: () => process.cwd()
    }
  }))
  try {
    const { SessionManager } = await import('@earendil-works/pi-coding-agent')
    const { createSessionRuntime } = await import('../src/main/pi/session-runtime')
    const { pigGuidePath } = await import('../src/main/pi/pig-docs')
    const expectedGuide = join(process.cwd(), 'resources', 'pig-guide.md')
    assert.equal(pigGuidePath(), expectedGuide)
    assert.ok(existsSync(expectedGuide), 'bundled pig-guide.md must exist on disk')

    const session = await createSessionRuntime(root, SessionManager.inMemory(root), [])
    await session.bindExtensions({ mode: 'rpc', onError: (error) => { throw new Error(error.error) } })
    const prepare = async () => {
      const run = session as unknown as { _prepareRun(trigger: unknown): Promise<{ role: string; sections?: Record<string, string | null> }[]> }
      const messages = await run._prepareRun({ messageType: 'user', prompt: 'hi', images: [] })
      return messages.find((message) => message.role === 'system')?.sections
    }
    const sections = (await prepare())!
    const docs = sections.docs!
    assert.match(docs, /^<docs>\nYou are running inside Pig, a desktop workspace\./)
    assert.ok(docs.includes(`- Pig guide: ${expectedGuide}`), 'docs points to Pig user guide')
    assert.ok(!docs.includes(pigRoot), 'docs must not expose internal PIG_DIR path')
    assert.ok(!docs.includes(agentRoot), 'docs must not expose internal agent path')
    assert.ok(!docs.includes('Pi documentation'), 'Pi CLI docs must be completely replaced')
    assert.ok(!docs.includes('~/.pi/agent'), 'standalone Pi CLI paths must not appear in docs')
    assert.equal(docs.match(/<docs>/g)?.length, 1)
    const order = Object.keys(sections)
    assert.ok(order.indexOf('rules') < order.indexOf('docs') && order.indexOf('docs') < order.indexOf('cwd'), 'docs keeps its position')
    session.agent.state.messages.push({ role: 'system', content: '', sections: sections as Record<string, string>, timestamp: 1 } as never)
    assert.equal(await prepare(), undefined, 'unchanged path renders identical text, so no patch is sent')
    session.dispose()

    packaged = true
    const originalResourcesPath = process.resourcesPath
    Object.defineProperty(process, 'resourcesPath', { value: join(root, 'Resources'), configurable: true })
    try {
      assert.equal(pigGuidePath(), join(root, 'Resources', 'pig-guide.md'))
    } finally {
      Object.defineProperty(process, 'resourcesPath', { value: originalResourcesPath, configurable: true })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

if (process.argv.includes('--pig-docs-fixture')) await fixture()
else test('Pig sessions replace Pi CLI docs with Pig user guide pointer', async () => {
  const { exitCode: code, stdout: out, stderr: err } = await runSelf(import.meta.path, ['--pig-docs-fixture'], { timeoutMs: 25_000 })
  assert.equal(code, 0, err || out)
}, 30_000)
