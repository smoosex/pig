import { test } from 'bun:test'
import assert from 'node:assert/strict'
import type { MemorySettings, MemorySettingsPatch, SubagentSettings, SubagentSettingsPatch, WebSearchSettingsState } from '../src/shared/api'
import { PERSONA_FILES, type PersonaSnapshot } from '../src/shared/persona'
import { runSelf } from './helpers/subprocess.ts'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

async function fixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const patches: MemorySettingsPatch[] = []
  let reviewConfig: Record<string, string | number | boolean> = {}
  const reviewPatches: Record<string, string | number | boolean | null>[] = []
  let subagentConfig: SubagentSettings = { maxConcurrent: 3, timeoutMinutes: 10, maxTurns: 30 }
  const subagentPatches: SubagentSettingsPatch[] = []
  const webState: WebSearchSettingsState = {
    settings: { provider: 'duckduckgo', addedProviders: ['duckduckgo'], maxInlineContentChars: null },
    providers: [{ id: 'duckduckgo', name: 'DuckDuckGo', kind: 'none', source: null, apiKey: '', apiKeySource: 'config', envAvailable: false }],
    error: null
  }
  let memoryConfig: MemorySettings = { consolidateWhenIdle: false }
  let memorySaveFailure: 'write' | 'apply' | undefined
  let memoryReadFails = false
  let memoryWait: Promise<void> | undefined
  let normalizeMemoryThinking = false
  const persona: PersonaSnapshot = {
    active: false,
    files: PERSONA_FILES.map((name) => ({ name, content: '', revision: null })),
    mood: { pleasantness: 0.15, activation: 0.35, energy: 0.75, feeling: '', description: '', automatic: true, observer: { enabled: true }, history: [] }
  }
  Object.assign(window, { api: {
    persona: {
      get: async () => persona,
      observerUsage: async (range: number) => ({
        range, models: [],
        totals: { requests: 0, measured: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 0, durationMs: 0, estimatedInput: 0 },
        outcomes: { changed: 0, unchanged: 0, invalid: 0, error: 0, timeout: 0, aborted: 0 }
      }),
      onChanged: () => () => {}
    },
    getScopedModels: async () => ({ patterns: [], selections: [], warnings: [], missingProviderPatterns: [] }),
    setScopedModels: async () => ({ patterns: [], selections: [], warnings: [], missingProviderPatterns: [] }),
    onScopedModelsChanged: () => () => {},
    onPluginsChanged: () => () => {},
    getReviewSettings: async () => reviewConfig,
    setReviewSettings: async (patch: Record<string, string | number | boolean | null>) => {
      reviewPatches.push(patch)
      reviewConfig = Object.fromEntries(Object.entries({ ...reviewConfig, ...patch }).filter(([, value]) => value !== null)) as typeof reviewConfig
      return reviewConfig
    },
    getWebSearchSettings: async () => webState,
    setWebSearchSettings: async () => webState,
    testWebSearch: async () => ({ ok: true, message: 'OK' }),
    getSubagentSettings: async () => subagentConfig,
    setSubagentSettings: async (patch: SubagentSettingsPatch) => {
      subagentPatches.push(patch)
      subagentConfig = {
        ...subagentConfig,
        ...(patch.model === null ? { model: undefined } : patch.model !== undefined ? { model: patch.model } : {}),
        ...(patch.thinkingLevel === null ? { thinkingLevel: undefined } : patch.thinkingLevel !== undefined ? { thinkingLevel: patch.thinkingLevel } : {}),
        ...(patch.maxConcurrent !== undefined ? { maxConcurrent: patch.maxConcurrent } : {}),
        ...(patch.timeoutMinutes !== undefined ? { timeoutMinutes: patch.timeoutMinutes } : {}),
        ...(patch.maxTurns !== undefined ? { maxTurns: patch.maxTurns } : {})
      }
      return subagentConfig
    },
    getMemorySettings: async () => ({}),
    getMemoryDefaults: async () => ({ observeAfterTokens: 10000, compactAfterTokensRatio: 0.7, compactionCatchUpMaxChunks: 0 }),
    getObservationalMemorySettings: async () => {
      if (memoryReadFails) throw new Error('Memory read failed')
      return memoryConfig
    },
    setObservationalMemorySettings: async (patch: MemorySettingsPatch) => {
      patches.push(patch)
      await memoryWait
      if (memorySaveFailure === 'write') throw new Error('Memory save failed')
      memoryConfig = Object.fromEntries(Object.entries({ ...memoryConfig, ...patch }).filter(([, value]) => value !== null)) as MemorySettings
      if (normalizeMemoryThinking && memoryConfig.model) memoryConfig.model = { ...memoryConfig.model, thinking: 'low' }
      if (memorySaveFailure === 'apply') throw new Error('Memory apply failed')
      return memoryConfig
    }
  } })
  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
  const { useModelCatalogStore } = await import('../src/renderer/src/stores/model-catalog')
  useSettingsStore.setState({ localeSetting: 'zh-CN', locale: 'zh-CN', systemLocale: 'zh-CN' })
  useModelCatalogStore.setState({ revision: 1, refreshing: false, models: [
    { id: 'm1', name: 'M1', provider: 'test', providerName: 'Test', contextWindow: 100000, reasoning: true, thinkingLevels: ['low', 'medium', 'high'] },
    { id: 'm2', name: 'M2', provider: 'test', providerName: 'Test', contextWindow: 100000, reasoning: true, thinkingLevels: ['off', 'low'] }
  ] })
  const { GeneralPane } = await import('../src/renderer/src/components/settings/GeneralPane')
  const { MemorySettings } = await import('../src/renderer/src/components/settings/MemorySettings')
  const { PersonaMemoryPane } = await import('../src/renderer/src/components/settings/PersonaMemoryPane')
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const flush = async () => { await act(async () => { await new Promise((done) => setTimeout(done, 15)) }) }
  try {
    await act(async () => { root.render(h(TooltipProvider, null, h(MemorySettings))) })
    await flush()
    assert.equal(document.querySelector('[data-slot="dialog-content"]'), null)
    const threshold = () => host.querySelector<HTMLInputElement>('[aria-label="观察阈值（token）"]')!
    assert.equal(threshold().placeholder, '10000')
    assert.equal(host.querySelector<HTMLInputElement>('[aria-label="上下文比例（0～1）"]')?.placeholder, '0.7')
    assert.equal(host.querySelector<HTMLInputElement>('[aria-label="最多补观察次数"]')?.placeholder, '0')
    assert.equal(host.querySelector('[aria-label="在项目对话中启用"]')?.getAttribute('aria-checked'), 'true')
    assert.ok(host.querySelector('[aria-label="压缩阈值模式"]'))
    assert.ok(host.querySelector('[aria-label="被动模式"]'))
    assert.ok(host.querySelector('[aria-label="调试日志"]'))
    const editThreshold = async (value: string) => {
      const input = threshold()
      await act(async () => {
        input.focus()
        input.value = value
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      await flush()
    }
    await editThreshold('900')
    assert.deepEqual(patches.at(-1), { observeAfterTokens: 900 })
    assert.equal(threshold().value, '900')
    await editThreshold('')
    assert.deepEqual(patches.at(-1), { observeAfterTokens: null })
    assert.equal(threshold().value, '')
    patches.length = 0
    for (const label of ['记忆任务通知', '压缩通知']) {
      const toggle = host.querySelector(`[aria-label="${label}"]`)
      assert.ok(toggle)
      assert.equal(toggle.getAttribute('aria-checked'), 'false')
    }
    const idleSwitch = document.querySelector<HTMLButtonElement>('[aria-label="仅在空闲时运行"]')!
    assert.equal(idleSwitch.getAttribute('aria-checked'), 'false')
    assert.equal(host.textContent?.includes('保存设置'), false)
    const writeGate = deferred()
    memoryWait = writeGate.promise
    await act(async () => { idleSwitch.click() })
    assert.deepEqual(patches, [{ consolidateWhenIdle: true }])
    assert.equal(idleSwitch.disabled, true, 'controls are locked during persistence')
    await act(async () => { writeGate.resolve() })
    memoryWait = undefined
    assert.equal(idleSwitch.getAttribute('aria-checked'), 'true')
    const buttons = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].filter((button) => button.textContent === label)
    const picker = buttons('默认')[0]
    assert.ok(picker, 'an unset memory model shows the default choice')
    await act(async () => { picker.click() })
    await flush()
    const popover = () => document.querySelector<HTMLElement>('[data-slot="popover-content"]')!
    const lockedOption = [...popover().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('M1'))!
    assert.equal(lockedOption.disabled, true, 'the default choice locks the model list')
    const defaultToggle = popover().querySelector<HTMLButtonElement>('[role="switch"][aria-label="默认"]')!
    assert.equal(defaultToggle.getAttribute('aria-checked'), 'true')
    await act(async () => { defaultToggle.click() })
    const option = [...popover().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('M1'))!
    assert.equal(option.disabled, false, 'turning the default off unlocks the list')
    await act(async () => { option.click() })
    await flush()
    assert.ok(picker.textContent?.includes('M1'))
    assert.ok(popover(), 'choosing a model keeps the menu open for the thinking level')
    const slider = popover().querySelector<HTMLElement>('[role="slider"]')!
    assert.equal(slider.getAttribute('aria-valuemax'), '2', 'levels follow the model')
    assert.equal(slider.getAttribute('aria-valuetext'), '未指定')
    assert.deepEqual(patches.at(-1), { model: { provider: 'test', id: 'm1' } })
    const memoryRaise = popover().querySelector<HTMLButtonElement>('[aria-label="提高思考强度"]')!
    memorySaveFailure = 'write'
    await act(async () => { memoryRaise.click() })
    assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /Memory save failed/)
    assert.equal(picker.textContent, 'M1', 'failed writes display the persisted model')
    memorySaveFailure = 'apply'
    normalizeMemoryThinking = true
    await act(async () => { memoryRaise.click() })
    assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /Memory apply failed/)
    assert.equal(picker.textContent, 'M1低', 'an apply failure can still have persisted the update')
    assert.ok(
      [...picker.querySelectorAll('span')].find((el) => el.textContent === '低')?.classList.contains('text-primary'),
      'field picker renders thinking effort in theme primary color'
    )
    memorySaveFailure = undefined
    normalizeMemoryThinking = false
    await flush()
    if (picker.getAttribute('aria-expanded') === 'true') await act(async () => { picker.click() })
    await flush()

    const fallbackPicker = host.querySelectorAll<HTMLButtonElement>('[data-slot="popover-trigger"]')[1]!
    await act(async () => { fallbackPicker.click() })
    await flush()
    await act(async () => { popover().querySelector<HTMLButtonElement>('[role="switch"][aria-label="默认"]')!.click() })
    await act(async () => { [...popover().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Test · test/m1'))!.click() })
    const fallbackRaise = popover().querySelector<HTMLButtonElement>('[aria-label="提高思考强度"]')!
    for (let step = 0; step < 2; step++) await act(async () => { fallbackRaise.click() })
    assert.equal(popover().querySelector('[role="slider"]')?.getAttribute('aria-valuetext'), '中')
    await act(async () => { [...popover().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Test · test/m2'))!.click() })
    assert.equal(popover().querySelector('[role="slider"]')?.getAttribute('aria-valuetext'), '未指定', 'switching models clears unsupported thinking')
    assert.deepEqual(patches.at(-1), { fallbackModel: { provider: 'test', id: 'm2' } }, 'saving a fallback does not resend the main model')
    await act(async () => { fallbackPicker.click() })
    await flush()
    for (const [index, key] of ['model', 'fallbackModel'].entries()) {
      const trigger = host.querySelectorAll<HTMLButtonElement>('[data-slot="popover-trigger"]')[index]!
      await act(async () => { trigger.click() })
      await flush()
      await act(async () => { popover().querySelector<HTMLButtonElement>('[role="switch"][aria-label="默认"]')!.click() })
      assert.deepEqual(patches.at(-1), { [key]: null })
      await act(async () => { trigger.click() })
      await flush()
    }
    memoryReadFails = true
    memorySaveFailure = 'write'
    await act(async () => { idleSwitch.click() })
    assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /Memory read failed/)
    assert.equal(idleSwitch.disabled, true)
    memoryReadFails = false
    memorySaveFailure = undefined
    await act(async () => { buttons('重新读取')[0]!.click() })
    await flush()
    assert.equal(idleSwitch.disabled, false)
    assert.equal(idleSwitch.getAttribute('aria-checked'), 'true')

    // GeneralPane hosts Review, Web, and Subagents built-in feature configuration dialogs with live summaries.
    await act(async () => { root.render(h(TooltipProvider, null, h(GeneralPane))) })
    await flush()
    assert.ok(host.textContent?.includes('内置功能'))
    assert.ok(host.textContent?.includes('DuckDuckGo · 无需 API Key'))
    assert.ok(host.textContent?.includes('跟随当前会话 · 并发上限 3'))

    const openReview = document.querySelector<HTMLButtonElement>('[aria-label="配置 Review"]')!
    await act(async () => { openReview.click() })
    await flush()
    assert.equal(document.querySelector('[aria-label="Provider"]'), null, 'provider must not be a text input')
    assert.equal(document.querySelector('[aria-label="Model ID"]'), null, 'model ID must not be a text input')
    const dialogContent = () => document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!
    const dialogButtons = (label: string) => [...dialogContent().querySelectorAll<HTMLButtonElement>('button')].filter((button) => button.textContent === label)
    const reviewPicker = dialogButtons('默认')[0]
    assert.ok(reviewPicker)
    await act(async () => { reviewPicker.click() })
    await flush()
    await act(async () => { popover().querySelector<HTMLButtonElement>('[role="switch"][aria-label="默认"]')!.click() })
    const reviewOption = [...popover().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Test · test/m1'))!
    assert.ok(reviewOption, 'one picker lists both provider and model')
    await act(async () => { reviewOption.click() })
    await flush()
    const raise = popover().querySelector<HTMLButtonElement>('[aria-label="提高思考强度"]')!
    for (let step = 0; step < 3; step++) await act(async () => { raise.click() })
    await flush()
    assert.equal(raise.disabled, true, 'the highest level ends the slider')
    assert.equal(popover().querySelector('[role="slider"]')?.getAttribute('aria-valuetext'), '高')
    assert.equal(reviewPicker.textContent, 'M1高')
    const saveReview = () => dialogButtons('保存设置')[0]
    await act(async () => { saveReview().click() })
    await flush()
    assert.deepEqual(reviewPatches[0], { provider: 'test', modelId: 'm1', thinking: 'high' })
    assert.ok(host.textContent?.includes('M1 · 高'), 'Review summary reflects saved model and thinking level')
    await act(async () => { openReview.click() })
    await flush()
    const savedReview = dialogButtons('M1高')[0]
    assert.ok(savedReview, 'the trigger shows the saved model and level')
    await act(async () => { useModelCatalogStore.setState({ models: [] }) })
    await act(async () => { savedReview.click() })
    await flush()
    assert.ok(savedReview.textContent?.includes('test/m1'), 'an unavailable configured model keeps its identity')
    assert.ok(popover().textContent?.includes('该模型不可用'))
    assert.ok(!popover().textContent?.includes('请先选择模型'))
    await act(async () => { popover().querySelector<HTMLButtonElement>('[role="switch"][aria-label="默认"]')!.click() })
    assert.equal(savedReview.textContent, '默认')
    await act(async () => { saveReview().click() })
    await flush()
    assert.deepEqual(reviewPatches[1], { provider: null, modelId: null, thinking: null }, 'the default choice clears both model and thinking')
    assert.ok(host.textContent?.includes('跟随当前会话的模型和思考强度'))

    const openWeb = document.querySelector<HTMLButtonElement>('[aria-label="配置 Web"]')!
    await act(async () => { openWeb.click() })
    await flush()
    assert.equal(dialogContent().dataset.feature, 'web')
    await act(async () => { dialogButtons('取消')[0]!.click() })
    await flush()

    const openSubagents = document.querySelector<HTMLButtonElement>('[aria-label="配置 Subagents"]')!
    await act(async () => { openSubagents.click() })
    await flush()
    const maxConcurrent = dialogContent().querySelector<HTMLInputElement>('[aria-label="后台并发上限"]')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setValue.call(maxConcurrent, '5')
      maxConcurrent.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { dialogButtons('保存设置')[0]!.click() })
    await flush()
    assert.equal(subagentPatches.at(-1)?.maxConcurrent, 5)
    assert.ok(host.textContent?.includes('跟随当前会话 · 并发上限 5'), 'Subagents summary updates after saving')

    let dirty = false
    await act(async () => { root.render(h(TooltipProvider, null, h(PersonaMemoryPane, { onDirtyChange: value => { dirty = value } }))) })
    await flush()
    assert.equal(document.querySelector('textarea'), null, 'persona files are not shown inline')
    const configure = host.querySelector<HTMLButtonElement>('[aria-label="配置灵魂"]')!
    const aboutYou = host.querySelector<HTMLButtonElement>('[aria-label="配置关于你"]')!
    assert.equal(configure.textContent, '灵魂')
    assert.equal(aboutYou.textContent, '关于你')
    const featureTabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    const switchFeature = async (label: string) => {
      await act(async () => {
        featureTabs().find(button => button.textContent === label)!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      })
      await flush()
    }
    const header = host.querySelector('[role="tablist"]')!.parentElement!
    assert.ok(header.contains(configure) && header.contains(aboutYou), 'both buttons share the tab header')
    assert.equal(host.querySelector('[role="tabpanel"]')!.contains(configure), false, 'old configuration rows are removed')
    await act(async () => { configure.click() })
    await flush()
    assert.equal(document.querySelector('[role="dialog"] h2')?.textContent, '灵魂')
    assert.ok(document.getElementById('persona-SOUL.md'))
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '取消')!.click() })
    await flush()
    assert.equal(document.querySelector('[role="dialog"]'), null)
    await switchFeature('会话记忆')
    assert.ok(configure.closest('[hidden]'), 'persona actions are hidden on the memory tab')
    const projectToggle = host.querySelector<HTMLButtonElement>('[aria-label="在项目对话中启用"]')!
    assert.ok(header.contains(projectToggle), 'project session toggle sits on the right side of the memory tab bar')
    assert.equal(projectToggle.closest('[hidden]'), null)
    assert.equal(projectToggle.getAttribute('aria-checked'), 'true')
    const idleDraft = host.querySelector<HTMLButtonElement>('[aria-label="仅在空闲时运行"]')!
    const previousIdle = idleDraft.getAttribute('aria-checked')
    await act(async () => { idleDraft.click() })
    assert.equal(dirty, false, 'instant memory settings do not create unsaved drafts')
    await switchFeature('人格')
    assert.equal(dirty, false)
    assert.equal(configure.closest('[hidden]'), null)
    assert.ok(projectToggle.closest('[hidden]'), 'memory tab bar toggle hides when leaving the memory tab')
    await switchFeature('会话记忆')
    assert.equal(idleDraft.getAttribute('aria-checked'), previousIdle === 'true' ? 'false' : 'true')
    assert.equal(document.querySelector('[aria-label="人格 默认启用范围"]'), null)
    assert.equal(document.querySelector('[aria-label="记忆 默认启用范围"]'), null)
    assert.equal(host.textContent?.includes('人格与表达状态由所有会话共用'), false)
    assert.equal(host.textContent?.includes('观测记忆从会话上下文提炼信息'), false)
    const mood = document.getElementById('persona-pleasantness')!
    assert.ok(configure.compareDocumentPosition(mood) & Node.DOCUMENT_POSITION_FOLLOWING, 'file buttons are in the header above the mood card')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    await GlobalRegistrator.unregister()
  }
}

if (process.argv.includes('--plugins-pane-fixture')) {
  await fixture()
} else {
  test('GeneralPane built-in feature dialogs, MemorySettings, and PersonaMemoryPane persist Pig-only global config', async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--plugins-pane-fixture'], { timeoutMs: 12_000 })
    assert.equal(code, 0, stderr || stdout)
  }, 14_000)
}
