import { describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OnboardingState, ProjectGroup, SessionModelInfo, SettingsProvider } from '../src/shared/api'
import {
  deriveChecklistItems,
  resolveAutoOpenOnboarding,
  selectPopularProviders,
  shouldShowChecklist
} from '../src/renderer/src/lib/onboarding'

function makeProvider(overrides: Partial<SettingsProvider> & { id: string; name: string }): SettingsProvider {
  return {
    oauth: null,
    apiKey: { name: 'API Key', canLogin: true },
    configured: false,
    using: null,
    ...overrides
  }
}

function makeModel(provider = 'custom', id = 'gpt-test'): SessionModelInfo {
  return {
    provider,
    providerName: provider,
    id,
    name: id,
    reasoning: false,
    thinkingLevels: ['off'],
    contextWindow: 128_000
  }
}

function makeProject(cwd = '/tmp/demo', sessionsCount = 0): ProjectGroup {
  return {
    cwd,
    name: 'demo',
    sessions: Array.from({ length: sessionsCount }, (_, idx) => ({
      path: `${cwd}/s-${idx}.jsonl`,
      id: `s-${idx}`,
      cwd,
      created: '2026-12-10T00:00:00.000Z',
      modified: '2026-12-10T00:00:00.000Z',
      size: 120,
      firstMessage: 'hello'
    }))
  }
}

describe('onboarding persistence', () => {
  test('persists under settings.json#onboarding while preserving sibling namespaces and rejecting bad JSON', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pig-onboarding-'))
    const previous = process.env.PIG_DIR
    process.env.PIG_DIR = root
    try {
      const { loadOnboardingState, updateOnboardingState } = await import('../src/main/onboarding')
      expect(await loadOnboardingState()).toEqual({ completed: false, checklistDismissed: false })

      await writeFile(
        join(root, 'settings.json'),
        JSON.stringify({ version: 1, appearance: 'dark', review: { provider: 'openai', modelId: 'gpt-5' } })
      )

      const saved = await updateOnboardingState({ completed: true, triedBot: true })
      expect(saved).toEqual({ completed: true, checklistDismissed: false, triedBot: true })

      const disk = JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'))
      expect(disk.appearance).toBe('dark')
      expect(disk.review).toEqual({ provider: 'openai', modelId: 'gpt-5' })
      expect(disk.onboarding).toEqual({ completed: true, checklistDismissed: false, triedBot: true })

      await expect(updateOnboardingState({ unknownKey: true } as unknown as Partial<OnboardingState>)).rejects.toThrow(/Unknown onboarding setting/)
      await expect(updateOnboardingState({ completed: 'yes' } as unknown as Partial<OnboardingState>)).rejects.toThrow(/Expected boolean/)

      // Corrupted settings.json must never be overwritten on write, while read-only load falls back safely.
      await writeFile(join(root, 'settings.json'), '{ broken json')
      expect(await loadOnboardingState(false)).toEqual({ completed: false, checklistDismissed: false })
      await expect(updateOnboardingState({ checklistDismissed: true })).rejects.toThrow()
      expect(await readFile(join(root, 'settings.json'), 'utf8')).toBe('{ broken json')
    } finally {
      if (previous === undefined) delete process.env.PIG_DIR
      else process.env.PIG_DIR = previous
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('onboarding gating and checklist derivation', () => {
  const freshOnboarding: OnboardingState = { completed: false, checklistDismissed: false }

  test('resolves cold-start auto-open with fast-skip for returning users and waits only when needed', () => {
    const base = {
      settingsSettled: true,
      settingsLoaded: true,
      workspaceSettled: true,
      workspaceRestoreReady: true,
      modelCatalogLoaded: true,
      onboarding: freshOnboarding,
      providers: [makeProvider({ id: 'anthropic', name: 'Anthropic' })],
      models: [] as SessionModelInfo[],
      projects: [] as ProjectGroup[]
    }

    expect(resolveAutoOpenOnboarding({ ...base, settingsSettled: false })).toBe('wait')
    expect(resolveAutoOpenOnboarding({ ...base, workspaceSettled: false })).toBe('wait')
    expect(resolveAutoOpenOnboarding({ ...base, modelCatalogLoaded: false })).toBe('wait')
    expect(resolveAutoOpenOnboarding({ ...base, settingsLoaded: false })).toBe('skip')
    expect(resolveAutoOpenOnboarding({ ...base, workspaceRestoreReady: false })).toBe('skip')
    expect(resolveAutoOpenOnboarding(base)).toBe('open')

    // Shell-inherited env keys (e.g. DEEPSEEK_API_KEY) do NOT count as prior Pig usage.
    expect(
      resolveAutoOpenOnboarding({
        ...base,
        providers: [makeProvider({ id: 'deepseek', name: 'DeepSeek', configured: true, using: 'api_key', source: 'DEEPSEEK_API_KEY' })],
        models: [makeModel('deepseek', 'deepseek-chat')]
      })
    ).toBe('open')

    // Completed or existing users with Pig-stored credentials or projects fast-skip even before modelCatalogLoaded.
    expect(resolveAutoOpenOnboarding({ ...base, modelCatalogLoaded: false, onboarding: { completed: true, checklistDismissed: false } })).toBe('skip')
    expect(
      resolveAutoOpenOnboarding({
        ...base,
        modelCatalogLoaded: false,
        providers: [makeProvider({ id: 'anthropic', name: 'Anthropic', configured: true, using: 'api_key', source: 'stored' })]
      })
    ).toBe('skip')
    expect(
      resolveAutoOpenOnboarding({
        ...base,
        modelCatalogLoaded: false,
        providers: [makeProvider({ id: 'anthropic', name: 'Anthropic', configured: true, using: 'oauth', source: 'stored' })]
      })
    ).toBe('skip')
    expect(resolveAutoOpenOnboarding({ ...base, modelCatalogLoaded: false, projects: [makeProject()] })).toBe('skip')
    expect(resolveAutoOpenOnboarding({ ...base, models: [makeModel()] })).toBe('skip')
  })

  test('selects featured popular providers in curated order and skips unsupported entries', () => {
    const picked = selectPopularProviders([
      makeProvider({ id: 'deepseek', name: 'DeepSeek' }),
      makeProvider({ id: 'anthropic', name: 'Anthropic' }),
      makeProvider({ id: 'random-provider', name: 'Random' }),
      makeProvider({ id: 'openai', name: 'OpenAI', apiKey: null, oauth: null })
    ])
    expect(picked.map((item) => item.id)).toEqual(['anthropic', 'deepseek'])
  })

  test('derives live checklist completion and exempts upgraded veteran users', () => {
    const onboarding: OnboardingState = { completed: true, checklistDismissed: false }
    const partialItems = deriveChecklistItems({
      onboarding,
      providers: [makeProvider({ id: 'anthropic', name: 'Anthropic', configured: true })],
      models: [],
      projects: [makeProject('/tmp/demo', 0)],
      botOpen: false
    })
    expect(partialItems).toEqual([
      { id: 'model', done: true },
      { id: 'project', done: true },
      { id: 'firstChat', done: false },
      { id: 'bot', done: false },
      { id: 'explore', done: false }
    ])
    expect(shouldShowChecklist({
      settingsLoaded: true,
      workspaceRestoreReady: true,
      modelCatalogLoaded: true,
      onboarding,
      items: partialItems
    })).toBe(true)

    // Dismissed or fully completed hides the checklist.
    expect(shouldShowChecklist({
      settingsLoaded: true,
      workspaceRestoreReady: true,
      modelCatalogLoaded: true,
      onboarding: { ...onboarding, checklistDismissed: true },
      items: partialItems
    })).toBe(false)

    const allDone = deriveChecklistItems({
      onboarding: { completed: true, checklistDismissed: false, triedBot: true, exploredExtras: true },
      providers: [],
      models: [makeModel()],
      projects: [makeProject('/tmp/demo', 1)],
      botOpen: false
    })
    expect(allDone.every((item) => item.done)).toBe(true)
    expect(shouldShowChecklist({
      settingsLoaded: true,
      workspaceRestoreReady: true,
      modelCatalogLoaded: true,
      onboarding,
      items: allDone
    })).toBe(false)

    // Upgraded veteran user (never saw onboarding, already has model + project + sessions) stays quiet.
    const veteranItems = deriveChecklistItems({
      onboarding: freshOnboarding,
      providers: [makeProvider({ id: 'openai', name: 'OpenAI', configured: true })],
      models: [makeModel('openai', 'gpt-5')],
      projects: [makeProject('/tmp/demo', 2)],
      botOpen: false
    })
    expect(shouldShowChecklist({
      settingsLoaded: true,
      workspaceRestoreReady: true,
      modelCatalogLoaded: true,
      onboarding: freshOnboarding,
      items: veteranItems
    })).toBe(false)
  })
})
