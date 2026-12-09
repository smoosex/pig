import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MemorySettingsPatch } from '../src/shared/api'
import { runSelf } from './helpers/subprocess.ts'

async function fixture(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'pig-plugins-'))
  const previousPig = process.env.PIG_DIR
  const previousPi = process.env.PI_CODING_AGENT_DIR
  const previousPassive = process.env.PI_OBSERVATIONAL_MEMORY_PASSIVE
  process.env.PI_OBSERVATIONAL_MEMORY_PASSIVE = 'true'
  process.env.PIG_DIR = join(root, 'pig')
  process.env.PI_CODING_AGENT_DIR = join(root, 'agent')
  const { mock } = await import('bun:test')
  const app = { isPackaged: false, getAppPath: () => process.cwd() }
  mock.module('electron', () => ({ app }))
  const webAccessBundle = join(process.cwd(), 'out', 'system-plugins', 'pig-web', 'index.js')
  const personaBundle = join(process.cwd(), 'out', 'system-plugins', 'pig-persona', 'index.js')
  const settingsPath = join(process.cwd(), 'src', 'main', 'plugins', 'pig-settings', 'index.ts')
  const sessionPath = join(process.cwd(), 'src', 'main', 'plugins', 'pig-session', 'index.ts')
  const kanbanPath = join(process.cwd(), 'src', 'main', 'plugins', 'pig-kanban', 'index.ts')
  const genUiPath = join(process.cwd(), 'src', 'main', 'plugins', 'pig-gen-ui', 'index.ts')
  try {
    const module = { ...await import('../src/main/pi/plugins'), ...await import('../src/main/features/observational-memory-settings') }
    const { sessionToolPath } = await import('../src/main/pi/system-plugin-paths')
    assert.equal(sessionToolPath(), sessionPath)
    const originalResources = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    try {
      app.isPackaged = true
      Object.defineProperty(process, 'resourcesPath', { value: join(root, 'resources'), configurable: true })
      const packagedSession = join(process.resourcesPath, 'system-plugins', 'pig-session', 'index.ts')
      assert.equal(sessionToolPath(), packagedSession)
      assert.deepEqual(module.subagentPluginPaths([packagedSession, '/unrelated.ts']), ['/unrelated.ts'], 'packaged exclusion and permission identity share the same path')
    } finally {
      app.isPackaged = false
      if (originalResources) Object.defineProperty(process, 'resourcesPath', originalResources)
      else Reflect.deleteProperty(process, 'resourcesPath')
    }
    const ui = await import('../src/main/pi/system-plugin-ui')
    const { reviewUI } = await import('../src/main/plugins/pig-ui')
    const sdk = await import('@earendil-works/pi-coding-agent')
    const fixturePlugin = join(root, 'example')
    await mkdir(join(fixturePlugin, 'extensions'), { recursive: true })
    await mkdir(join(fixturePlugin, 'skills', 'plugin-invisible'), { recursive: true })
    await writeFile(join(fixturePlugin, 'skills', 'plugin-invisible', 'SKILL.md'), '---\nname: plugin-invisible\ndescription: test\n---\n')
    await writeFile(join(fixturePlugin, 'extensions', 'entry.ts'), 'export default function () {}')
    await writeFile(join(fixturePlugin, 'package.json'), JSON.stringify({ name: 'example', pi: { extensions: ['./extensions/entry.ts'], skills: ['./skills'] } }))

    assert.deepEqual(await module.getPluginSettings('pig-review'), {})
    const { readReviewSettings } = await import('../src/main/plugins/pig-review/settings')
    const reviewConfigDir = join(root, 'pig', 'plugin-settings')
    const oldReviewConfig = join(reviewConfigDir, 'pi-review.json')
    const reviewConfig = join(reviewConfigDir, 'pig-review.json')
    await mkdir(reviewConfigDir, { recursive: true })
    const oldReviewValues = { provider: 'test', modelId: 'saved-review', thinking: 'high' }
    await writeFile(oldReviewConfig, JSON.stringify({ 'pi-review': oldReviewValues }))
    assert.deepEqual(await module.getPluginSettings('pig-review'), oldReviewValues)
    assert.deepEqual(await readReviewSettings(), { model: { provider: 'test', id: 'saved-review' }, thinking: 'high' })
    await module.setPluginSettings('pig-review', { thinking: 'low' })
    assert.deepEqual(JSON.parse(await readFile(reviewConfig, 'utf8')), { 'pig-review': { ...oldReviewValues, thinking: 'low' } })
    assert.deepEqual(await readReviewSettings(), { model: { provider: 'test', id: 'saved-review' }, thinking: 'low' })
    await writeFile(reviewConfig, '{broken')
    await assert.rejects(module.getPluginSettings('pig-review'), SyntaxError)
    await assert.rejects(module.setPluginSettings('pig-review', { thinking: 'high' }), SyntaxError)
    await assert.rejects(readReviewSettings(), SyntaxError)
    assert.equal(await readFile(reviewConfig, 'utf8'), '{broken')
    await writeFile(reviewConfig, JSON.stringify({ 'pig-review': {} }))
    assert.deepEqual(await readReviewSettings(), {}, 'an explicit reset never restores old model preferences')
    assert.deepEqual(await module.getPluginSettings('pig-review'), {})
    await rm(reviewConfig)
    await writeFile(oldReviewConfig, JSON.stringify({ 'pi-review': [] }))
    await assert.rejects(module.getPluginSettings('pig-review'), /Invalid review settings namespace/)
    await assert.rejects(module.setPluginSettings('pig-review', { thinking: 'high' }), /Invalid review settings namespace/)
    await assert.rejects(readReviewSettings(), /Invalid review settings namespace/)
    assert.equal(existsSync(reviewConfig), false, 'invalid old settings cannot be silently migrated')
    await rm(oldReviewConfig)
    await assert.rejects(module.setPluginSettings('pig-review', { provider: 'test' }), /both provider and model ID/)
    await module.setPluginSettings('pig-review', { provider: ' test ', modelId: ' review-model ', thinking: 'high' })
    assert.deepEqual(await module.getPluginSettings('pig-review'), { provider: 'test', modelId: 'review-model', thinking: 'high' })
    await assert.rejects(module.setPluginSettings('pig-review', { thinking: 'invalid' }), /Invalid choice/)
    await assert.rejects(module.setPluginSettings('pig-review', { provider: null }), /both provider and model ID/)
    await module.setPluginSettings('pig-review', { provider: null, modelId: null })
    assert.deepEqual(await module.getPluginSettings('pig-review'), { thinking: 'high' })
    await module.setPluginSettings('pig-review', { thinking: null })
    assert.deepEqual(await module.getPluginSettings('pig-review'), {})

    const bundledPaths = await module.enabledPluginPaths('project')
    const chatPaths = await module.enabledPluginPaths('chat')
    const anyPaths = await module.enabledPluginPaths('any')
    assert.deepEqual(anyPaths, bundledPaths)
    assert.equal(bundledPaths.some((path) => path.endsWith(join('plugins', 'observational-memory', 'index.ts'))), false)
    assert.equal(bundledPaths.includes(personaBundle), false)
    const reviewBundle = bundledPaths.find((path) => path.endsWith(join('plugins', 'pig-review', 'index.ts')))
    assert.ok(reviewBundle, 'review runs in project workspaces')
    assert.equal(chatPaths.includes(reviewBundle), false, 'review stays project-only')
    const subagentPath = bundledPaths.find((path) => path.endsWith(join('plugins', 'pig-subagent', 'index.ts')))!
    const browserPath = bundledPaths.find((path) => path.endsWith(join('plugins', 'pig-browser', 'index.ts')))!
    const terminalPath = bundledPaths.find((path) => path.endsWith(join('plugins', 'pig-terminal', 'index.ts')))!
    const processPath = bundledPaths.find((path) => path.endsWith(join('plugins', 'pig-process', 'index.ts')))!
    assert.deepEqual(
      chatPaths,
      [webAccessBundle, subagentPath, browserPath, terminalPath, processPath, settingsPath, sessionPath, kanbanPath, genUiPath].filter(existsSync),
      'all built-in plugins except Review are enabled across project and chat scopes'
    )
    const providers = module.toolProvidersByPath()
    assert.deepEqual(providers.get(terminalPath), { kind: 'pig', id: 'pig-terminal', name: 'Terminal' })
    assert.deepEqual(providers.get(processPath), { kind: 'pig', id: 'pig-process', name: 'Background Processes' })
    assert.deepEqual(providers.get(settingsPath), { kind: 'pig', id: 'pig-settings', name: 'Settings' })
    assert.deepEqual(providers.get(genUiPath), { kind: 'pig', id: 'pig-gen-ui', name: 'Interactive UI' })
    await assert.rejects(module.getPluginSettings('pig-settings'), /Plugin not found/, 'only Review exposes plugin settings')
    assert.deepEqual(
      module.subagentPluginPaths(bundledPaths),
      bundledPaths.filter((path) => ![subagentPath, browserPath, terminalPath, processPath, settingsPath, sessionPath, kanbanPath, genUiPath, personaBundle].includes(path)),
      'children cannot alter global mood or settings, spawn, control window tools, pop interactive UI or own processes'
    )
    assert.deepEqual(
      module.botMainPluginPaths(),
      [webAccessBundle, settingsPath, kanbanPath, genUiPath].filter(existsSync),
      'Bot main session includes pig-gen-ui alongside web, settings and kanban'
    )
    assert.equal(bundledPaths.some((path) => path.endsWith(join('system-plugins', 'pig-web', 'index.js'))), existsSync(webAccessBundle))

    // Stale legacy plugins.json files cannot disable fixed built-in plugins or load external plugins.
    const registryFile = join(root, 'pig', 'plugins.json')
    await mkdir(join(root, 'pig'), { recursive: true })
    await writeFile(registryFile, JSON.stringify({
      version: 2,
      reviewScopes: [],
      browserScopes: [],
      terminalScopes: [],
      installed: [{ id: 'legacy', source: fixturePlugin, kind: 'local', scopes: ['project', 'chat'] }]
    }))
    assert.deepEqual(await module.enabledPluginPaths('project'), bundledPaths)
    assert.deepEqual(await module.enabledPluginPaths('chat'), chatPaths)
    assert.deepEqual(
      await module.botManagedPluginPaths({ mode: 'read', browser: true }),
      [webAccessBundle, subagentPath, kanbanPath].filter(existsSync)
    )
    assert.deepEqual(
      await module.botManagedPluginPaths({ mode: 'write', browser: true }),
      [webAccessBundle, subagentPath, kanbanPath, processPath, browserPath].filter(existsSync)
    )

    const { createChatResourceLoader, createNoExtensionsResourceLoader } = await import('../src/main/pi/chat-resources')
    await mkdir(join(root, '.pi', 'skills', 'project-only'), { recursive: true })
    await mkdir(join(root, 'agent', 'skills', 'user-visible'), { recursive: true })
    await writeFile(join(root, 'AGENTS.md'), 'PROJECT_ONLY_INSTRUCTIONS')
    await writeFile(join(root, 'agent', 'AGENTS.md'), 'USER_INSTRUCTIONS')
    await writeFile(join(root, '.pi', 'skills', 'project-only', 'SKILL.md'), '---\nname: project-only\ndescription: project only\n---\n')
    await writeFile(join(root, 'agent', 'skills', 'user-visible', 'SKILL.md'), '---\nname: user-visible\ndescription: user skill\n---\n')
    await writeFile(join(root, '.pi', 'settings.json'), JSON.stringify({ packages: [fixturePlugin] }))
    const approvedExtension = [join(fixturePlugin, 'extensions', 'entry.ts')]
    const chatLoader = await createChatResourceLoader(root, approvedExtension)
    assert.deepEqual(chatLoader.getExtensions().errors, [])
    assert.deepEqual(chatLoader.getExtensions().extensions.map((extension) => extension.path), approvedExtension, 'Chat loads its approved extensions')
    assert.deepEqual(chatLoader.getAgentsFiles().agentsFiles.map((file) => file.path), [join(root, 'agent', 'AGENTS.md')])
    assert.equal(chatLoader.getSkills().skills.some((skill) => skill.name === 'user-visible'), true)
    assert.equal(chatLoader.getSkills().skills.some((skill) => skill.name === 'project-only' || skill.name === 'plugin-invisible'), false)
    assert.match(chatLoader.getAppendSystemPrompt().join('\n'), /This session is a conversation, not a software project/)
    const botLoader = await createChatResourceLoader(root, [], { includeChatPrompt: false })
    assert.deepEqual(botLoader.getAgentsFiles().agentsFiles.map((file) => file.path), [join(root, 'agent', 'AGENTS.md')])
    assert.equal(botLoader.getSkills().skills.some((skill) => skill.name === 'project-only'), false)
    assert.deepEqual(botLoader.getAppendSystemPrompt(), [])
    const privateLoader = await createNoExtensionsResourceLoader(root)
    assert.equal(privateLoader.getSkills().skills.some((skill) => skill.name === 'plugin-invisible'), false)

    const agentSettings = join(root, 'agent', 'settings.json')
    await mkdir(join(root, 'agent'), { recursive: true })
    await writeFile(agentSettings, JSON.stringify({ 'observational-memory': { passive: true, observeAfterTokens: 999 } }))
    assert.deepEqual(await module.getMemorySettings(), {})
    const settingsDirectory = join(root, 'pig', 'plugins', 'observational-memory')
    const settingsFile = join(settingsDirectory, 'settings.json')
    await mkdir(settingsDirectory, { recursive: true })
    const previous = { observeAfterTokens: 800, compactAfterTokensMode: 'ratio', compactAfterTokensRatio: 0.3, compactionCatchUpMaxChunks: 0, passive: true, debugLog: false }
    await writeFile(settingsFile, JSON.stringify({ 'observational-memory': previous }))
    assert.deepEqual(await module.getMemorySettings(), previous)
    const { loadConfig, resolveCompactAfterTokens } = await import('../src/main/features/memory/config')
    const config = loadConfig()
    assert.equal(config.observeAfterTokens, 800)
    assert.equal(config.compactionCatchUpMaxChunks, 0)
    assert.equal(config.passive, true)
    assert.equal(resolveCompactAfterTokens(config, 1_000_000), 300_000)
    assert.equal(resolveCompactAfterTokens(config, undefined), 81_000)
    await assert.rejects(module.setMemorySettings({ compactAfterTokensRatio: 1 }), /Ratio/)
    await assert.rejects(module.setMemorySettings({ observationsPoolTargetTokens: 25_000 }), /smaller/)
    await module.setMemorySettings({ observationsPoolMaxTokens: 30_000, observationsPoolTargetTokens: 25_000 })
    await assert.rejects(module.setMemorySettings({ observationsPoolMaxTokens: null }), /smaller/)
    await module.setMemorySettings({ observationsPoolMaxTokens: null, observationsPoolTargetTokens: null })
    await module.setMemorySettings({ observeAfterTokens: null, passive: null })
    assert.equal(loadConfig().observeAfterTokens, 10_000)
    assert.equal(loadConfig().passive, false)
    assert.equal(config.showWorkerNotifications, false)
    assert.equal(config.showCompactionNotifications, false)
    await module.setMemorySettings({ showWorkerNotifications: true, showCompactionNotifications: true })
    assert.equal(loadConfig().showWorkerNotifications, true)
    assert.equal(loadConfig().showCompactionNotifications, true)
    const piConfigProject = join(root, 'compaction-config-project')
    const piProjectSettings = join(piConfigProject, '.pi', 'settings.json')
    await mkdir(join(piConfigProject, '.pi'), { recursive: true })
    const originalPiSettings = await readFile(agentSettings, 'utf8')
    await writeFile(agentSettings, JSON.stringify({ compaction: { enabled: false } }))
    assert.equal(loadConfig(piConfigProject).piAutoCompactionEnabled, false)
    await writeFile(piProjectSettings, JSON.stringify({ compaction: { enabled: true } }))
    assert.equal(loadConfig(piConfigProject).piAutoCompactionEnabled, true)
    await writeFile(piProjectSettings, '{broken JSON')
    assert.throws(() => loadConfig(piConfigProject), (error: unknown) =>
      error instanceof Error && error.message.includes(piProjectSettings) && error.cause instanceof SyntaxError)
    await rm(piProjectSettings)
    await mkdir(piProjectSettings)
    assert.throws(() => loadConfig(piConfigProject), (error: unknown) =>
      error instanceof Error && error.message.includes(piProjectSettings) && (error.cause as NodeJS.ErrnoException).code === 'EISDIR')
    await rm(piProjectSettings, { recursive: true })
    await writeFile(agentSettings, '{broken JSON')
    assert.throws(() => loadConfig(piConfigProject), (error: unknown) =>
      error instanceof Error && error.message.includes(agentSettings) && error.cause instanceof SyntaxError)
    await writeFile(agentSettings, originalPiSettings)
    assert.equal(loadConfig(piConfigProject).piAutoCompactionEnabled, true)
    const { runObserver } = await import('../src/main/features/memory/agents/observer/agent')
    let observerPrompt = ''
    await runObserver({
      model: { provider: 'test', maxTokens: 1000 } as import('@earendil-works/pi-ai').Model<any>,
      priorReflections: [], priorObservations: [], chunk: '[Source entry id: source] hello', allowedSourceEntryIds: ['source'],
      streamSimple: (() => { throw new Error('No model call expected') }) as import('../src/main/features/memory/agents/worker-stream').WorkerStreamSimple,
      agentLoop: ((_prompts, context) => {
        const system = context.messages.find((message) => message.role === 'system')
        observerPrompt = system?.role === 'system' && typeof system.content === 'string' ? system.content : ''
        return { async *[Symbol.asyncIterator]() {}, result: async () => [] } as unknown as ReturnType<typeof import('@earendil-works/pi-agent-core').agentLoop>
      }) as typeof import('@earendil-works/pi-agent-core').agentLoop
    })
    assert.match(observerPrompt, /observation agent/)
    // The fallback model is written by the settings pane, so the allowlist has to accept it
    // and keep it out of the sibling `model` slot.
    const withFallback = await module.setMemorySettings({ fallbackModel: { provider: 'test', id: 'small', thinking: 'low' } })
    assert.deepEqual(withFallback.fallbackModel, { provider: 'test', id: 'small', thinking: 'low' })
    // Malformed payloads must be rejected at runtime, not just by the type contract.
    const malformed = (value: unknown) => ({ fallbackModel: value }) as MemorySettingsPatch
    await assert.rejects(module.setMemorySettings(malformed({ provider: 'test' })), /Invalid memory model/)
    await assert.rejects(module.setMemorySettings(malformed({ provider: 'test', id: 'small', thinking: 'bogus' })), /Invalid memory model/)
    await module.setMemorySettings({ fallbackModel: null })
    assert.equal((await module.getMemorySettings()).fallbackModel, undefined)
    await module.setMemorySettings({ consolidateWhenIdle: true })
    assert.equal(loadConfig().consolidateWhenIdle, true)
    await module.setMemorySettings({ consolidateWhenIdle: null })
    assert.equal(loadConfig().consolidateWhenIdle, false)

    const requests: { channel: string; payload: any }[] = []
    const sender = { send: (channel: string, payload: any) => { requests.push({ channel, payload }) }, isDestroyed: () => false }
    const win = { webContents: sender, isDestroyed: () => false } as unknown as import('electron').BrowserWindow
    ui.attachSystemUI('one', win)
    const context = reviewUI({ sessionManager: { getSessionId: () => 'one' } })
    const choice = context.choose('preset', [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }])
    const request = requests.at(-1)!.payload
    ui.replyReviewUI({} as import('electron').WebContents, request.id, 'yes')
    ui.replyReviewUI(sender as unknown as import('electron').WebContents, request.id, 'invalid')
    assert.equal(await choice, undefined)
    const pending = context.edit('instructions', 'prefill')
    ui.cancelSystemPrompts('one')
    assert.equal(await pending, undefined)
    assert.equal(requests.at(-1)?.payload.kind, 'dismiss')
    ui.detachSystemUI('one')
    assert.equal(context.available, false)

    const packagedPlugins = join(root, 'resources', 'system-plugins')
    await mkdir(packagedPlugins, { recursive: true })
    for (const name of ['pig-review', 'pig-ui.ts']) {
      await cp(join(process.cwd(), 'src', 'main', 'plugins', name), join(packagedPlugins, name), { recursive: true })
    }
    const builderConfig = await readFile(join(process.cwd(), 'electron-builder.yml'), 'utf8')
    assert.match(builderConfig, /to: system-plugins\/pig-ui\.ts/)
    assert.match(builderConfig, /from: src\/main\/plugins\/pig-terminal-host\.ts\s+to: system-plugins\/pig-terminal-host\.ts/)
    assert.match(builderConfig, /from: src\/main\/plugins\/pig-process-host\.ts\s+to: system-plugins\/pig-process-host\.ts/)
    assert.match(builderConfig, /from: src\/main\/plugins\/pig-settings-host\.ts\s+to: system-plugins\/pig-settings-host\.ts/)
    assert.match(builderConfig, /from: src\/main\/plugins\/pig-settings\s+to: system-plugins\/pig-settings\s+filter:\s+- '\*\*\/\*\.ts'/)
    assert.match(builderConfig, /from: src\/main\/plugins\/pig-gen-ui-host\.ts\s+to: system-plugins\/pig-gen-ui-host\.ts/)
    assert.match(builderConfig, /from: src\/main\/plugins\/pig-gen-ui\s+to: system-plugins\/pig-gen-ui\s+filter:\s+- '\*\*\/\*\.ts'/)
    assert.match(builderConfig, /from: src\/main\/plugins\/pig-process\s+to: system-plugins\/pig-process\s+filter:\s+- '\*\*\/\*\.ts'/)
    assert.match(builderConfig, /from: src\/main\/plugins\/pig-servers\.ts\s+to: system-plugins\/pig-servers\.ts/)
    assert.match(builderConfig, /from: src\/main\/plugins\/pig-terminal\s+to: system-plugins\/pig-terminal\s+filter:\s+- '\*\*\/\*\.ts'/)
    assert.doesNotMatch(builderConfig, /to: system-plugins\/pig-persona/)
    assert.match(builderConfig, /to: licenses\/observational-memory-LICENSE/)
    const { conversationFeatureFactories } = await import('../src/main/features/runtime')
    const memoryLoader = await createNoExtensionsResourceLoader(root, [join(packagedPlugins, 'pig-review', 'index.ts')], {
      extensionFactories: conversationFeatureFactories()
    })
    assert.deepEqual(memoryLoader.getExtensions().errors, [])
    const { session } = await sdk.createAgentSession({
      cwd: root, agentDir: join(root, 'agent'), resourceLoader: memoryLoader,
      settingsManager: sdk.SettingsManager.inMemory({}), noTools: 'all'
    })
    try {
      ui.attachSystemUI(session.sessionId, win)
      await session.bindExtensions({ mode: 'rpc' })
      assert.equal(session.extensionRunner.hasUI(), false)
      const commands = session.extensionRunner.getRegisteredCommands().map((command) => command.invocationName)
      assert.equal(commands.includes('review'), true)
      assert.equal(commands.includes('persona'), false)
      assert.equal(commands.includes('om:status'), false)
      assert.equal(commands.includes('om:view'), false)
      const { memoryStatus, memoryView } = await import('../src/main/features/memory/details')
      assert.match(memoryStatus(session.sessionId, []), /Next observation: ~0 \/ 10,000 tokens/)
      assert.match(memoryView([]), /No visible observations/)
      assert.match(memoryView([], true), /No recorded observations/)
      const observation = { id: '123456789abc', content: 'Pig remembers context', timestamp: '2026-09-28 12:00', relevance: 'high' as const, sourceEntryIds: ['source'], tokenCount: 6 }
      const branch = [
        { type: 'message', id: 'source' },
        { type: 'custom', id: 'memory', customType: 'om.observations.recorded', data: { observations: [observation], coversUpToId: 'source' } }
      ]
      assert.match(memoryView(branch, true), /Pig remembers context/)
      assert.doesNotMatch(memoryView(branch), /Pig remembers context/)
      const { memoryRuntime } = await import('../src/main/features/memory/runtime')
      const runtime = memoryRuntime(session.sessionId)
      assert.ok(runtime)
      runtime.notify('Memory host notification')
      assert.equal(requests.at(-1)?.payload.plugin, 'memory')
      assert.equal(requests.at(-1)?.payload.message, 'Memory host notification')
      runtime.lastObserverError = 'memory worker failed'
      assert.match(memoryStatus(session.sessionId, branch), /memory worker failed/)
      await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' })
      assert.equal(memoryRuntime(session.sessionId), undefined)
    } finally {
      ui.detachSystemUI(session.sessionId)
      session.dispose()
    }

    const { sessionResourceSettings } = await import('../src/main/pi/chat-resources')
    const readOnly = sessionResourceSettings(root, join(root, 'agent'))
    readOnly.setDefaultModelAndProvider('some-provider', 'some-model')
    await readOnly.flush()
    const writeErrors = readOnly.drainErrors()
    assert.equal(writeErrors.length, 1)
    assert.match(String(writeErrors[0]?.error), /read-only in Pig/)
    assert.deepEqual(JSON.parse(await readFile(agentSettings, 'utf8')), { 'observational-memory': { passive: true, observeAfterTokens: 999 } })

    await writeFile(settingsFile, '{corrupt')
    assert.throws(() => loadConfig(), (error: unknown) => error instanceof Error && error.cause instanceof SyntaxError)
    await rm(settingsFile)
    await mkdir(settingsFile)
    assert.throws(() => loadConfig(), (error: unknown) =>
      error instanceof Error && (error.cause as NodeJS.ErrnoException).code === 'EISDIR')
  } finally {
    if (previousPig === undefined) delete process.env.PIG_DIR
    else process.env.PIG_DIR = previousPig
    if (previousPi === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previousPi
    if (previousPassive === undefined) delete process.env.PI_OBSERVATIONAL_MEMORY_PASSIVE
    else process.env.PI_OBSERVATIONAL_MEMORY_PASSIVE = previousPassive
    await rm(root, { recursive: true, force: true })
  }
}

if (process.argv.includes('--plugins-fixture')) {
  await fixture()
} else {
  test('Pig plugin allowlist, private registry, Pi config and UI bridge', async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--plugins-fixture'], {
      cwd: new URL('..', import.meta.url).pathname,
      timeoutMs: 20_000
    })
    assert.equal(code, 0, stderr || stdout)
  })
}
