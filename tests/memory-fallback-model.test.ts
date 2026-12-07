/*
 * Fallback memory model resolution. `Runtime.resolveModel` takes its registry through
 * `ctx`, so these exercise the real precedence rules without module mocking: the primary
 * (`config.model`, else the session model) wins when it resolves, the configured fallback
 * is tried only after that fails, and a fallback identical to the effective primary is
 * rejected rather than re-running the same failure.
 */
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Runtime } from '../src/main/features/memory/runtime'
import { lowestSupportedThinkingLevel, workerThinkingLevel } from '../src/main/features/memory/hooks/worker-options'
import type { Entry } from '../src/main/features/memory/session-ledger/types'
import { runSelf } from './helpers/subprocess.ts'

type RegistryOptions = {
  /** Models the registry resolves, keyed `provider/id`. */
  models?: Record<string, { provider: string; id: string; contextWindow?: number }>
  /** Providers whose auth resolves to a usable api key. */
  authenticated?: string[]
  hasConfiguredAuth?: (provider: string) => boolean
}

function registry({ models = {}, authenticated = [], hasConfiguredAuth }: RegistryOptions) {
  return {
    find: (provider: string, id: string) => models[`${provider}/${id}`],
    getApiKeyAndHeaders: async (model: { provider: string }) =>
      authenticated.includes(model.provider) ? { ok: true, apiKey: `key-${model.provider}` } : { ok: true },
    isUsingOAuth: () => false,
    hasConfiguredAuth: hasConfiguredAuth ?? (() => false),
  }
}

const sessionModel = { provider: 'session', id: 'big' }
const primary = { provider: 'primary', id: 'p1' }
const fallback = { provider: 'backup', id: 'b1' }

function runtimeWith(config: Record<string, unknown>): Runtime {
  const runtime = new Runtime()
  runtime.configLoaded = true
  Object.assign(runtime.config, config)
  return runtime
}

if (process.argv[2] === '--consolidation-fallback-fixture') {
  await consolidationFallbackFixture()
} else {
test('resolveModel uses the primary without touching the fallback', async () => {
  const runtime = runtimeWith({ fallbackModel: fallback })
  const result = await runtime.resolveModel({
    model: sessionModel,
    modelRegistry: registry({ models: { 'session/big': sessionModel, 'backup/b1': fallback }, authenticated: ['session', 'backup'] }),
  })
  assert.equal(result.ok, true)
  assert.equal((result as any).model, sessionModel)
  assert.equal((result as any).fallbackUsed, undefined)
})

test('resolveModel falls back when the primary has no usable auth', async () => {
  const runtime = runtimeWith({ fallbackModel: fallback })
  const result = await runtime.resolveModel({
    model: sessionModel,
    modelRegistry: registry({ models: { 'session/big': sessionModel, 'backup/b1': fallback }, authenticated: ['backup'] }),
  })
  assert.equal(result.ok, true)
  assert.equal((result as any).model, fallback)
  assert.equal((result as any).fallbackUsed, true)
  assert.match((result as any).primaryFailure, /no API key or auth headers/)
})

test('resolveModel reports the primary reason unchanged when no fallback is configured', async () => {
  const runtime = runtimeWith({})
  const result = await runtime.resolveModel({
    model: sessionModel,
    modelRegistry: registry({ models: { 'session/big': sessionModel } }),
  })
  assert.equal(result.ok, false)
  assert.match((result as any).reason, /no API key or auth headers/)
  assert.doesNotMatch((result as any).reason, /no fallback model configured/)
})

test('resolveModel reports both reasons when a configured fallback also fails', async () => {
  const runtime = runtimeWith({ fallbackModel: fallback })
  const result = await runtime.resolveModel({
    model: sessionModel,
    modelRegistry: registry({ models: { 'session/big': sessionModel, 'backup/b1': fallback } }),
  })
  assert.equal(result.ok, false)
  assert.match((result as any).reason, /no API key or auth headers/)
  assert.match((result as any).reason, /no API key or auth headers for provider "backup"/)
})

test('resolveModel rejects a fallback identical to the effective primary', async () => {
  const runtime = runtimeWith({ fallbackModel: sessionModel })
  const result = await runtime.resolveModel({
    model: sessionModel,
    modelRegistry: registry({ models: { 'session/big': sessionModel } }),
  })
  assert.equal(result.ok, false)
  assert.match((result as any).reason, /identical to the effective primary model/)
})

test('resolveModel compares the fallback against the configured primary, not the session model', async () => {
  // Both the configured primary and the fallback are the same model, and neither
  // authenticates: the guard must reject the fallback as a pointless second attempt.
  const runtime = runtimeWith({ model: primary, fallbackModel: primary })
  const result = await runtime.resolveModel({
    model: sessionModel,
    modelRegistry: registry({ models: { 'primary/p1': primary, 'session/big': sessionModel } }),
  })
  assert.equal(result.ok, false)
  assert.match((result as any).reason, /identical to the effective primary model/)
})

test('resolveModel treats the session model as the effective primary when the configured one is missing', async () => {
  // `config.model` absent from the registry degrades the primary to the session model,
  // so a fallback equal to that session model is the same pointless retry.
  const runtime = runtimeWith({ model: primary, fallbackModel: sessionModel })
  const result = await runtime.resolveModel({
    model: sessionModel,
    modelRegistry: registry({ models: { 'session/big': sessionModel } }),
  })
  assert.equal(result.ok, false)
  assert.match((result as any).reason, /identical to the effective primary model/)
})

test('resolveModel still reaches the fallback when the configured primary is missing and the session model is unusable', async () => {
  // A missing configured model alone does not fail resolution — the session model takes
  // over. Only when that also fails does the fallback get its turn.
  const runtime = runtimeWith({ model: primary, fallbackModel: fallback })
  const result = await runtime.resolveModel({
    model: sessionModel,
    modelRegistry: registry({ models: { 'session/big': sessionModel, 'backup/b1': fallback }, authenticated: ['backup'] }),
  })
  assert.equal(result.ok, true)
  assert.equal((result as any).model, fallback)
  assert.equal((result as any).fallbackUsed, true)
})

test('resolveModel uses the session model when the configured primary is missing but usable', async () => {
  const runtime = runtimeWith({ model: primary, fallbackModel: fallback })
  const result = await runtime.resolveModel({
    model: sessionModel,
    modelRegistry: registry({ models: { 'session/big': sessionModel, 'backup/b1': fallback }, authenticated: ['session', 'backup'] }),
  })
  assert.equal(result.ok, true)
  assert.equal((result as any).model, sessionModel)
  assert.equal((result as any).fallbackUsed, undefined)
})

test('resolveFallbackModel reports why it declined', async () => {
  const unset = await runtimeWith({}).resolveFallbackModel({ model: sessionModel, modelRegistry: registry({}) })
  assert.equal(unset.ok, false)
  assert.match((unset as any).reason, /no fallback model configured/)

  const missing = await runtimeWith({ fallbackModel: fallback }).resolveFallbackModel({
    model: sessionModel,
    modelRegistry: registry({ models: { 'session/big': sessionModel } }),
  })
  assert.equal(missing.ok, false)
  assert.match((missing as any).reason, /backup\/b1 not found/)
})

test('resolveModel falls back to the current session model when both configured primary and fallback fail', async () => {
  const runtime = runtimeWith({ model: primary, fallbackModel: fallback })
  const result = await runtime.resolveModel({
    model: sessionModel,
    modelRegistry: registry({
      models: { 'primary/p1': primary, 'backup/b1': fallback, 'session/big': sessionModel },
      authenticated: ['session'],
    }),
  })
  assert.equal(result.ok, true)
  assert.equal((result as any).model, sessionModel)
  assert.equal((result as any).fallbackUsed, true)
  assert.equal((result as any).sessionFallbackUsed, true)
})

test('resolveModel falls back to the current session model when configured primary fails and no fallbackModel is set', async () => {
  const runtime = runtimeWith({ model: primary })
  const result = await runtime.resolveModel({
    model: sessionModel,
    modelRegistry: registry({
      models: { 'primary/p1': primary, 'session/big': sessionModel },
      authenticated: ['session'],
    }),
  })
  assert.equal(result.ok, true)
  assert.equal((result as any).model, sessionModel)
  assert.equal((result as any).fallbackUsed, true)
  assert.equal((result as any).sessionFallbackUsed, true)
})

test('resolveSessionFallbackModel refuses duplicates when session model was already tried as primary or fallback', async () => {
  const asPrimary = await runtimeWith({}).resolveSessionFallbackModel({
    model: sessionModel,
    modelRegistry: registry({ models: { 'session/big': sessionModel }, authenticated: ['session'] }),
  })
  assert.equal(asPrimary.ok, false)

  const asFallback = await runtimeWith({ model: primary, fallbackModel: sessionModel }).resolveSessionFallbackModel({
    model: sessionModel,
    modelRegistry: registry({
      models: { 'primary/p1': primary, 'session/big': sessionModel },
      authenticated: ['session'],
    }),
  })
  assert.equal(asFallback.ok, false)
})

test('workerThinkingLevel picks each session model’s lowest supported thinking level during session fallback', () => {
  const runtime = runtimeWith({
    model: { ...primary, thinking: 'high' },
    fallbackModel: { ...fallback, thinking: 'medium' },
  })

  assert.equal(lowestSupportedThinkingLevel({ provider: 's', id: 'plain', reasoning: false }), 'off')
  assert.equal(lowestSupportedThinkingLevel({ provider: 's', id: 'claude', reasoning: true }), 'off')
  assert.equal(
    lowestSupportedThinkingLevel({
      provider: 's',
      id: 'min-only',
      reasoning: true,
      thinkingLevelMap: { off: null },
    }),
    'minimal'
  )
  assert.equal(
    lowestSupportedThinkingLevel({
      provider: 's',
      id: 'o3',
      reasoning: true,
      thinkingLevelMap: { off: null, minimal: null },
    }),
    'low'
  )

  assert.equal(
    workerThinkingLevel(runtime, {
      ok: true,
      model: { provider: 's', id: 'o3', reasoning: true, thinkingLevelMap: { off: null, minimal: null } },
      fallbackUsed: true,
      sessionFallbackUsed: true,
    }),
    'low'
  )
  assert.equal(
    workerThinkingLevel(runtime, {
      ok: true,
      model: { provider: 's', id: 'claude', reasoning: true },
      fallbackUsed: true,
      sessionFallbackUsed: true,
    }),
    'off'
  )
  // Configured fallback without sessionFallbackUsed still respects fallbackModel.thinking.
  assert.equal(
    workerThinkingLevel(runtime, {
      ok: true,
      model: { ...fallback, reasoning: true },
      fallbackUsed: true,
    }),
    'medium'
  )
})

test('consolidation cascades primary -> fallback -> session model at lowest supported thinking and caches it for the pass', async () => {
  const { exitCode, stdout, stderr } = await runSelf(import.meta.path, ['--consolidation-fallback-fixture'])
  assert.equal(exitCode, 0, stdout + stderr)
})
}

async function consolidationFallbackFixture(): Promise<void> {
  const { mock } = await import('bun:test')
  class FakeObserverStreamError extends Error {}
  const observerCalls: Array<{ model: { provider: string; id: string }; thinkingLevel?: string }> = []
  const reflectorCalls: Array<{ model: { provider: string; id: string }; thinkingLevel?: string }> = []

  mock.module('../src/main/features/memory/agents/observer/agent.ts', () => ({
    ObserverStreamError: FakeObserverStreamError,
    runObserver: async (args: { model: { provider: string; id: string }; thinkingLevel?: string }) => {
      observerCalls.push({ model: args.model, thinkingLevel: args.thinkingLevel })
      if (args.model.provider !== 'session') throw new FakeObserverStreamError(`${args.model.provider} failed`)
      return [{
        id: 'aaaaaaaaaaaa',
        content: 'Observed via session fallback.',
        timestamp: '2026-01-01T00:00:00.000Z',
        relevance: 'medium',
        sourceEntryIds: ['u1'],
        tokenCount: 50
      }]
    }
  }))
  mock.module('../src/main/features/memory/agents/reflector/agent.ts', () => ({
    ReflectorStreamError: class extends Error {},
    runReflector: async (args: { model: { provider: string; id: string }; thinkingLevel?: string }) => {
      reflectorCalls.push({ model: args.model, thinkingLevel: args.thinkingLevel })
      return [{
        id: 'bbbbbbbbbbbb',
        content: 'Reflected via cached session fallback.',
        supportingObservationIds: ['aaaaaaaaaaaa'],
        tokenCount: 20
      }]
    }
  }))

  const { registerConsolidationTrigger } = await import('../src/main/features/memory/hooks/consolidation-trigger')
  const convModel = {
    provider: 'session',
    id: 'conv-reasoning',
    reasoning: true,
    thinkingLevelMap: { off: null, minimal: null },
    contextWindow: 128_000
  }
  const primaryModel = { provider: 'primary', id: 'p1', reasoning: true, contextWindow: 128_000 }
  const fallbackModel = { provider: 'backup', id: 'b1', reasoning: true, contextWindow: 128_000 }

  const runtime = runtimeWith({
    model: { provider: 'primary', id: 'p1', thinking: 'high' },
    fallbackModel: { provider: 'backup', id: 'b1', thinking: 'medium' },
    observeAfterTokens: 1,
    reflectAfterTokens: 1,
    observationsPoolTargetTokens: 100_000,
    consolidateWhenIdle: false,
    passive: false,
    showWorkerNotifications: false
  })

  const entries: Entry[] = [
    { type: 'message', id: 'u1', message: { role: 'user', content: 'Please remember this important context.', timestamp: 1 } }
  ]
  const handlers = new Map<string, Array<(...args: any[]) => unknown>>()
  const pi = {
    on: (name: string, handler: (...args: any[]) => unknown) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    appendEntry: (customType: string, data: unknown) => {
      entries.push({ type: 'custom', id: `c-${entries.length}`, customType, data })
    }
  } as unknown as ExtensionAPI

  const ctx = {
    cwd: '/project',
    model: convModel,
    modelRegistry: registry({
      models: {
        'primary/p1': primaryModel,
        'backup/b1': fallbackModel,
        'session/conv-reasoning': convModel
      },
      authenticated: ['primary', 'backup', 'session']
    }),
    sessionManager: { getBranch: () => entries, getSessionId: () => 'consolidation-fallback-test' }
  }

  registerConsolidationTrigger(pi, runtime)
  for (const handler of handlers.get('agent_start') ?? []) await handler({}, ctx)
  await runtime.consolidationPromise

  // Observer cascaded: primary (high) -> fallback (medium) -> session model (lowest supported: low)
  assert.deepEqual(
    observerCalls.map((c) => `${c.model.provider}/${c.model.id}:${c.thinkingLevel}`),
    ['primary/p1:high', 'backup/b1:medium', 'session/conv-reasoning:low']
  )
  // Reflector in the same pass reused the cached session fallback directly without re-failing primary/fallback.
  assert.deepEqual(
    reflectorCalls.map((c) => `${c.model.provider}/${c.model.id}:${c.thinkingLevel}`),
    ['session/conv-reasoning:low']
  )
}
