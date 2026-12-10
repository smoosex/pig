import { mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSelf } from './helpers/subprocess.ts'

async function fixture(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'pig-subagent-tools-'))
  process.env.PIG_DIR = join(root, 'pig')
  process.env.PI_CODING_AGENT_DIR = join(root, 'agent')
  process.env.PI_OFFLINE = '1'
  mock.module('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() }, BrowserWindow: { getAllWindows: () => [] } }))
  const { AgentSession, ModelRuntime } = await import('@earendil-works/pi-coding-agent')
  const runtime = await ModelRuntime.create({ refreshOnCreate: false, modelsPath: null })
  mock.module('../src/main/pi/model-settings', () => ({ startModelRuntime: async () => runtime, availableModels: () => [] }))
  const { saveSessionCapability, readSessionCapabilities } = await import('../src/main/pi/session-capabilities')
  const { obj } = await import('@earendil-works/pi-schema')
  const realRegistry = await import('../src/main/features/registry')
  mock.module('../src/main/features/registry', () => ({
    ...realRegistry,
    enabledFeatureIds: () => ['web' as const],
    buildFeatureExtensions: () => [{
      name: 'fixture',
      factory: (pi: import('@earendil-works/pi-coding-agent').ExtensionAPI) => {
        for (const name of ['fixture_deferred', 'spawn']) pi.registerTool({
          name, label: name, description: name, exposure: name === 'spawn' ? 'direct' : 'deferred',
          parameters: obj({}, { open: true }), execute: async () => ({ content: [], details: {} })
        })
      }
    }]
  }))
  const { createSdkRunner } = await import('../src/main/features/subagents/sdk-runner')
  saveSessionCapability('parent', 'tools', 'read', false)
  saveSessionCapability('parent', 'tools', 'codemode', false)
  saveSessionCapability('parent', 'tools', 'fixture_deferred', false)
  saveSessionCapability('parent', 'tools', 'spawn', true)
  const originalPrompt = AgentSession.prototype.prompt
  let calls = 0
  AgentSession.prototype.prompt = async function () {
    calls++
    const disabled = calls === 1
    for (const name of ['read', 'codemode', 'fixture_deferred']) {
      const names = name === 'codemode' ? this.getActiveToolNames() : this.getCallableToolNames()
      assert.equal(names.includes(name), !disabled, name)
    }
    assert.equal(this.getCallableToolNames().includes('spawn'), false, 'spawn is forbidden even if another plugin registers it')
    assert.equal(this.getAllTools().some((tool) => tool.name === 'spawn'), true, 'the fixture exercises forced hiding, not just plugin exclusion')
    // Parent edits after launch do not change the child factory's captured restrictions.
    saveSessionCapability('parent', 'tools', 'read', null)
    const blocked = await this.extensionRunner.emitToolCall({ type: 'tool_call', toolCallId: 'probe', toolName: 'read', input: {} })
    assert.equal(blocked?.block === true, disabled)
    const spawn = await this.extensionRunner.emitToolCall({ type: 'tool_call', toolCallId: 'spawn-probe', toolName: 'spawn', input: {} })
    assert.equal(spawn?.block, true)
  }
  try {
    const runner = createSdkRunner()
    const run = () => runner.start({ id: 'child', parentSessionId: 'parent', title: 'Test child', cwd: root, prompt: 'test', sessionDir: join(root, 'children') }, () => {})
    const first = await run()
    assert.deepEqual(await first.done, {})
    for (const name of ['codemode', 'fixture_deferred']) saveSessionCapability('parent', 'tools', name, null)
    const second = await run()
    assert.deepEqual(await second.done, {})
    assert.equal(calls, 2)
    assert.equal(readSessionCapabilities('parent').tools.spawn, true, 'child restrictions never overwrite parent preferences')
  } finally {
    AgentSession.prototype.prompt = originalPrompt
    await rm(root, { recursive: true, force: true })
  }
}

if (process.argv.includes('--fixture')) await fixture()
else test('subagents inherit parent tool restrictions at launch and always block spawn', async () => {
  const { exitCode: code, stdout: out, stderr: err } = await runSelf(import.meta.path, ['--fixture'], { timeoutMs: 15_000 })
  assert.equal(code, 0, err || out)
}, 20_000)
