import { expect, mock, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SpawnRequest } from '../src/main/features/subagents/host'
import { SPAWN_GUIDELINES, SPAWN_SNIPPET } from '../src/main/features/subagents/prompts'

test('the jiti-loaded spawn tool reaches the host registered by main', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pig-subagent-ext-'))
  const previousPig = process.env.PIG_DIR
  const previousPi = process.env.PI_CODING_AGENT_DIR
  process.env.PIG_DIR = join(root, 'pig')
  process.env.PI_CODING_AGENT_DIR = join(root, 'agent')
  mock.module('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }))
  try {
    const { createNoExtensionsResourceLoader } = await import('../src/main/pi/session-resources')
    const { buildFeatureExtensions, inlineFeaturePath } = await import('../src/main/features/registry')
    const { registerSubagentHost } = await import('../src/main/features/subagents/host')
    const path = inlineFeaturePath('subagents')
    const loader = await createNoExtensionsResourceLoader(root, { extensionFactories: buildFeatureExtensions(() => ['subagents']) })
    expect(loader.getExtensions().errors).toEqual([])
    const extension = loader.getExtensions().extensions.find((item) => item.path === path)!
    const spawn = extension.tools.get('spawn')!.definition
    expect(spawn.executionMode).toBe('parallel')
    expect(spawn.promptGuidelines).toEqual(SPAWN_GUIDELINES)
    expect(spawn.promptSnippet).toBe(SPAWN_SNIPPET)

    const requests: SpawnRequest[] = []
    registerSubagentHost({
      spawn: async (request) => {
        requests.push(request)
        return { id: 'abcd1234', text: 'report', isError: false }
      },
      restart: async () => ({ id: 'abcd1234', text: 'resuming', isError: false }),
      attach: () => {},
      detach: () => {}
    })
    const controller = new AbortController()
    const ctx = {
      cwd: root,
      sessionManager: {
        getSessionId: () => 'parent', getSessionFile: () => '/sessions/parent.jsonl',
        getBranch: () => [
          { id: 'older-user', type: 'message', message: { role: 'user' } },
          { id: 'current-user', type: 'message', message: { role: 'user' } },
          { id: 'tool-round', type: 'message', message: { role: 'assistant' } }
        ]
      },
      model: { provider: 'p', id: 'm' },
      thinkingLevel: 'high'
    }
    await extension.handlers.get('agent_start')![0]({ type: 'agent_start' }, ctx as never)
    const result = await spawn.execute('call-1', { title: 'Map', prompt: 'Do it', background: false }, controller.signal, undefined, ctx as never)
    expect(result).toEqual({ content: [{ type: 'text', text: 'report' }], details: { subagentId: 'abcd1234' }, isError: false })
    expect(requests[0]).toMatchObject({
      parentSessionId: 'parent', parentTurnId: 'current-user', parentSessionFile: '/sessions/parent.jsonl', toolCallId: 'call-1', cwd: root, title: 'Map', prompt: 'Do it', background: false,
      parentModel: { provider: 'p', id: 'm' }, parentThinkingLevel: 'high', signal: controller.signal
    })
    await spawn.execute('call-2', { title: 'Bg', prompt: 'Later', background: true }, controller.signal, undefined, ctx as never)
    expect(requests[1].signal).toBeUndefined()
    expect(requests[1].parentTurnId).toBe('current-user')
    const restart = extension.tools.get('subagent_restart')!.definition
    const resumed = await restart.execute('call-3', { id: 'abcd1234' }, controller.signal, undefined, ctx as never)
    expect(resumed.content).toEqual([{ type: 'text', text: 'resuming' }])
    registerSubagentHost(undefined)
  } finally {
    if (previousPig === undefined) delete process.env.PIG_DIR
    else process.env.PIG_DIR = previousPig
    if (previousPi === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previousPi
    await rm(root, { recursive: true, force: true })
  }
})
