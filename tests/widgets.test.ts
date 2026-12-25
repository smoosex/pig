import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow, WebContents } from 'electron'
import type { SessionEntry } from '@earendil-works/pi-coding-agent'
import { WIDGET_CARD_MARKER, extractWidgetPendingFromToolCall, formatWidgetFormMessage, formatWidgetMessage, parseWidgetTurnCard, validateAndNormalizeWidgetSpec, validateFormSubmission, type WidgetTurnCard } from '../src/shared/widgets'
import { buildWidgetSandboxSrcDoc, measureWidgetRootHeight, unwrapWidgetHtml } from '../src/shared/widget-sandbox'
import { createWidgetService } from '../src/main/features/widgets/service'
import { BotStore } from '../src/main/bot/store'
import { displayTurnsFromEntries } from '../src/main/pi/session-display-model'
import { CURRENT_SESSION_VERSION, indexSessionFile, readTurnEntries } from '../src/main/pi/session-jsonl'
import { openTail } from '../src/main/pi/session-source'
import { buildTurn } from '../src/renderer/src/chat/turns'
import type { PiMessage } from '../src/renderer/src/pi/types'
import { runSelf } from './helpers/subprocess.ts'

const mockWindow = () => {
  const sender = Object.assign(new EventEmitter(), { destroyed: false, isDestroyed() { return this.destroyed } })
  return { win: { webContents: sender as unknown as WebContents, isDestroyed: () => sender.destroyed } as unknown as BrowserWindow, sender }
}
const msgEntry = (id: string, parentId: string | null, message: Record<string, unknown>, ts: number) =>
  ({ type: 'message', id, parentId, timestamp: new Date(ts).toISOString(), message: { ...message, timestamp: ts } })

async function runPackagedPluginFixture(): Promise<void> {
  const { mock } = await import('bun:test')
  mock.module('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }))
  const root = await mkdtemp(join(tmpdir(), 'pig-widgets-ext-'))
  try {
    const { registerWidgetAgentHost } = await import('../src/main/features/widgets/service')
    const { buildFeatureExtensions } = await import('../src/main/features/registry')
    const { createNoExtensionsResourceLoader } = await import('../src/main/pi/session-resources')
    const sdk = await import('@earendil-works/pi-coding-agent')
    const { win } = mockWindow()
    let activeSessionId = '', activeManager: object | undefined
    registerWidgetAgentHost(createWidgetService({
      sessions: { isSessionLive: (id) => id === activeSessionId, sessionWindow: (id) => (id === activeSessionId ? win : undefined), sessionInstance: (id) => (id === activeSessionId ? activeManager : undefined) },
      resolveBotTarget: () => undefined
    }))
    const loader = await createNoExtensionsResourceLoader(root, { extensionFactories: buildFeatureExtensions(() => ['widgets']) })
    assert.deepEqual(loader.getExtensions().errors, [])
    const { session } = await sdk.createAgentSession({ cwd: root, agentDir: join(root, 'agent'), resourceLoader: loader, settingsManager: sdk.SettingsManager.inMemory({}), noTools: 'all' })
    try {
      activeSessionId = session.sessionId; activeManager = session.sessionManager
      await session.bindExtensions({ mode: 'rpc' })
      const tools = session.extensionRunner.getAllRegisteredTools()
      assert.deepEqual(tools.map((item) => item.definition.name), ['show_widget'])
      const widgetTool = tools[0]!.definition
      assert.equal(widgetTool.exposure, 'deferred')
      assert.equal(widgetTool.namespace?.name, 'ui')
      assert.match(widgetTool.description, /CRITICAL contrast rule/)
      assert.match(widgetTool.description, /\.ui-root/)
      assert.throws(() => widgetTool.prepareArguments?.({ title: 123 }), /Invalid show_widget spec.*\/title/)
      assert.throws(
        () => widgetTool.prepareArguments?.({ title: 'x', fields: [{ name: 'p', label: 'P', type: 'switch', required: true }] }),
        /Invalid show_widget spec.*\/fields\/0\/required/
      )

      const ctx = { sessionManager: session.sessionManager } as unknown as Parameters<typeof widgetTool.execute>[4]
      const out = await widgetTool.execute('call-1', {
        title: 'Interactive Theme Explorer', height: 240,
        html: '<div id="app">Hello</div><script>window.pigUI.setState({ theme: "nord" }, "Picked Nord")</script>',
        fields: [{ type: 'choice', name: 'surface', label: 'Surface', options: [{ value: 'glass', label: 'Glass' }, { value: 'solid', label: 'Solid' }] }],
        actions: [{ type: 'open_settings', label: 'Open Theme', section: 'theme' }]
      }, undefined, undefined, ctx)
      const parsed = parseWidgetTurnCard(out.details)
      assert.ok(parsed && parsed.spec.title === 'Interactive Theme Explorer' && parsed.spec.height === 240 && parsed.spec.fields?.length === 1 && parsed.spec.actions?.length === 1)

      await session.extensionRunner.emitToolResult({ type: 'tool_result', toolName: 'show_widget', toolCallId: 'cm-parent/1', parentToolCallId: 'cm-parent', input: {}, content: out.content, details: out.details, isError: false })
      const parentResult = await session.extensionRunner.emitToolResult({
        type: 'tool_result', toolName: 'codemode', toolCallId: 'cm-parent', input: { code: 'await tools.show_widget(...)' },
        content: [{ type: 'text', text: 'Script completed' }], details: { calls: [{ id: 'cm-parent/1', name: 'show_widget', status: 'ok' }] }, isError: false
      })
      const parentDetails = parentResult?.details as { calls?: unknown[]; widgetCards?: unknown[] } | undefined
      assert.equal(parentDetails?.calls?.length, 1)
      assert.equal(parentDetails?.widgetCards?.length, 1)
      assert.deepEqual(parseWidgetTurnCard(parentDetails?.widgetCards?.[0]), parsed)
    } finally { session.dispose() }
  } finally { await rm(root, { recursive: true, force: true }) }
}

if (process.argv.includes('--widgets-fixture')) {
  await runPackagedPluginFixture()
} else {
  test('unified gen-ui spec normalizes html, fields and actions and rejects unsafe shapes', () => {
    const spec = validateAndNormalizeWidgetSpec({
      title: '  Theme & Chart Studio  ', description: 'Preview and pick preferences inline', tone: 'info',
      html: '<svg width="100" height="40"><rect width="100" height="40" fill="var(--primary)"/></svg>', height: 220,
      fields: [
        { type: 'choice', name: 'appearance', label: 'Appearance', defaultValue: 'dark', options: [{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark', swatch: '#1E293B' }] },
        { type: 'multi_choice', name: 'features', label: 'Features', minSelected: 1, maxSelected: 2, options: [{ value: 'notif', label: 'Notifications' }, { value: 'sound', label: 'Sound' }, { value: 'badge', label: 'Badge' }] },
        { type: 'select', name: 'lang', label: 'Language', options: [{ value: 'zh-CN', label: '简体中文' }, { value: 'en', label: 'English' }] },
        { type: 'text', name: 'themeName', label: 'Theme name', required: true, maxLength: 40 },
        { type: 'textarea', name: 'notes', label: 'Notes', rows: 4 },
        { type: 'switch', name: 'glass', label: 'Glass mode', defaultValue: true },
        { type: 'slider', name: 'opacity', label: 'Opacity', min: 10, max: 100, step: 5, unit: '%', defaultValue: 80 },
        { type: 'color', name: 'accent', label: 'Accent', defaultValue: '#3B82F6', presets: ['#3B82F6', '#ef4444'] }
      ],
      actions: [{ type: 'open_settings', label: 'Open Theme', section: 'theme' }, { type: 'open_settings', label: 'Web Search', section: 'general', subtarget: 'web' }, { type: 'fill_prompt', label: 'Use preset', text: 'Apply Nord dark theme' }]
    })
    assert.equal(spec.title, 'Theme & Chart Studio')
    assert.equal(spec.height, 220)
    assert.equal(spec.fields?.[0]?.type === 'choice' && spec.fields[0].options[1]?.swatch, '#1e293b')
    assert.throws(() => validateAndNormalizeWidgetSpec({ title: '' }), /must not be empty/)
    assert.throws(() => validateAndNormalizeWidgetSpec({ title: 'Only title' }), /at least one of html, fields, or actions/)
    assert.throws(() => validateAndNormalizeWidgetSpec({ title: 'x', html: '<p>x</p>', height: 20 }), /between 80 and 900/)
    assert.throws(() => validateAndNormalizeWidgetSpec({ title: 'x', fields: [{ type: 'text', name: 'dup', label: 'A' }, { type: 'text', name: 'dup', label: 'B' }] }), /Duplicate field name/)
    assert.throws(() => validateAndNormalizeWidgetSpec({ title: 'x', actions: [{ type: 'open_settings', label: 'Go', section: 'providers', subtarget: 'web' }] }), /only valid for section "general"/)

    const ok = validateFormSubmission(spec.fields!, { appearance: 'dark', features: ['notif', 'badge', 'notif'], lang: 'zh-CN', themeName: 'Midnight', notes: '', glass: false, opacity: 75, accent: '#ABCDEF' })
    assert.equal(ok.ok, true)
    if (ok.ok) {
      assert.deepEqual(ok.values.features, ['notif', 'badge'])
      assert.equal(ok.values.accent, '#abcdef')
      const message = formatWidgetFormMessage(spec.title, ok.summary, { boolOn: '开启', boolOff: '关闭' })
      assert.match(message, /^「Theme & Chart Studio」/)
      assert.match(message, /#abcdef/)
      assert.match(message, /Glass mode：关闭/)
      assert.doesNotMatch(message, /```json|\[gen-ui:/)
    }
    assert.equal(formatWidgetMessage('开坛宴 · 打铁花小戏台', { summary: '松糖金 · 48 点火花 · 第 12 簇', state: { palette: '松糖金', sparks: 48, burst: 12 } }), '「开坛宴 · 打铁花小戏台」松糖金 · 48 点火花 · 第 12 簇')
    const extraStateMessage = formatWidgetMessage('Chart Filter', { summary: 'Filtered Q4 metrics', state: { quarter: 'Q4', region: 'APAC' } })
    assert.equal(extraStateMessage, '「Chart Filter」Filtered Q4 metrics\n- region：APAC')
    assert.doesNotMatch(extraStateMessage, /```json|\[gen-ui:/)

    const persisted: WidgetTurnCard = { marker: WIDGET_CARD_MARKER, version: 1, id: 'card-1', spec }
    assert.deepEqual(parseWidgetTurnCard(persisted), persisted)
    assert.equal(parseWidgetTurnCard({ marker: 'wrong', version: 1 }), null)
    assert.equal(parseWidgetTurnCard({ marker: WIDGET_CARD_MARKER, version: 1, id: 'x', spec: { title: '' } }), null)
    assert.equal(parseWidgetTurnCard({ marker: WIDGET_CARD_MARKER, version: 1, id: 'legacy-blocks', spec: { title: 'Legacy', blocks: [{ type: 'markdown', text: 'old' }] } }), null)
  })

  test('sandbox srcDoc locks down offline CSP, injects layered Pig theme styles & runtime, and supports viewport fill mode', () => {
    const inlineDoc = buildWidgetSandboxSrcDoc('<div class="ui-root"><div class="ui-card">Hello</div></div>', 'tok-123', { scheme: 'dark', surface: 'glass', vars: { '--fg': '#ececee', '--primary': '#83c092', '--glass-card-border': 'rgb(255 255 255 / 0.12)' } })
    for (const re of [
      /Content-Security-Policy/, /default-src 'none'/, /data-theme="dark"/, /data-surface="glass"/, /@layer pig-base, pig-ui;/,
      /--foreground: var\(--fg\);/, /html\[data-surface="glass"\]/, /\.ui-card, \.ui-panel/, /\.ui-tabs/, /--primary: #83c092;/,
      /window\.pigUI = Object\.freeze/, /CustomEvent\('pig-ui:theme'/, /initTabs\(\)/, /initTooltips\(\)/, /navigator\.userActivation/,
      /:where\(\.ui-btn-group\) \.ui-btn/, /\.ui-btn\.is-destructive:hover:not\(:disabled\)/,
      /<div id="__pig_root__"><div class="ui-root"><div class="ui-card">Hello<\/div><\/div><\/div>/, /pig-ui:error/, /overflow-y: hidden;/
    ]) assert.match(inlineDoc, re)
    assert.doesNotMatch(inlineDoc, /backdrop-filter|doc\.scrollHeight/i)

    const expandedDoc = buildWidgetSandboxSrcDoc('<canvas></canvas>', 'tok-456', { scheme: 'light', vars: { '--fg': '#111111' } }, { scrollable: true })
    for (const re of [/data-surface="solid"/, /overflow-y: auto;/, /height: auto;/, /new ResizeObserver\(scheduleResize\)/]) assert.match(expandedDoc, re)

    const fullDocInput = '<!doctype html><html><head><meta charset="utf-8"><style>.x{color:red}</style></head><body class="night" style="padding:8px"><div class="x">Hi</div><script>const tag="</body>";</script></body></html>'
    assert.deepEqual(unwrapWidgetHtml(fullDocInput), { headStyles: '<style>.x{color:red}</style>', bodyClass: 'night', bodyStyle: 'padding:8px', bodyHtml: '<div class="x">Hi</div><script>const tag="</body>";</script>' })
    const builtFull = buildWidgetSandboxSrcDoc(fullDocInput, 'tok-789', { scheme: 'light', vars: { '--fg': '#111111' } })
    assert.equal(builtFull.match(/<!doctype html>/gi)?.length, 1)
    assert.equal(builtFull.match(/<body\b/gi)?.length, 1)
    assert.match(builtFull, /<style>\.x\{color:red\}<\/style>\s*<script>/)
    assert.match(builtFull, /<div id="__pig_root__" class="night" style="padding:8px"><div class="x">Hi<\/div>/)
    const scriptBody = inlineDoc.match(/<script>([\s\S]*?)<\/script>/)?.[1]
    assert.ok(scriptBody, 'sandbox embeds runtime script')
    new Function(scriptBody)
  })

  test('measureWidgetRootHeight expands out-of-flow fixed/dialog modals without vh feedback loops', () => {
    const fakeStyle = (overrides: Partial<CSSStyleDeclaration> = {}): CSSStyleDeclaration => ({
      display: 'block',
      visibility: 'visible',
      position: 'static',
      paddingTop: '0px',
      paddingBottom: '0px',
      borderTopWidth: '0px',
      borderBottomWidth: '0px',
      rowGap: '0px',
      gap: '0px',
      flexDirection: 'column',
      flexWrap: 'nowrap',
      ...overrides
    } as CSSStyleDeclaration)

    type FakeNode = {
      tagName: string
      hidden?: boolean
      classes?: string[]
      attrs?: Record<string, string>
      rect: { top: number; left: number; width: number; height: number }
      scrollHeight?: number
      style?: Partial<CSSStyleDeclaration>
      children?: FakeNode[]
    }

    const styles = new Map<Element, CSSStyleDeclaration>()
    const build = (spec: FakeNode, parent: Element | null = null): HTMLElement => {
      const children: Element[] = []
      const el = {
        tagName: spec.tagName.toUpperCase(),
        hidden: Boolean(spec.hidden),
        classList: { contains: (name: string) => (spec.classes ?? []).includes(name) },
        hasAttribute: (name: string) => Boolean(spec.attrs && name in spec.attrs),
        getBoundingClientRect: () => ({ ...spec.rect, right: spec.rect.left + spec.rect.width, bottom: spec.rect.top + spec.rect.height } as DOMRect),
        scrollHeight: spec.scrollHeight ?? spec.rect.height,
        parentElement: parent,
        children
      } as unknown as HTMLElement
      styles.set(el, fakeStyle(spec.style))
      for (const child of spec.children ?? []) children.push(build(child, el))
      return el
    }

    const origGetComputedStyle = globalThis.getComputedStyle
    globalThis.getComputedStyle = ((el: Element) => styles.get(el) ?? fakeStyle()) as typeof getComputedStyle
    try {
      // Normal in-flow card keeps exact root height and ignores fixed .ui-tooltip overlays.
      const normalBody = build({
        tagName: 'body', rect: { top: 0, left: 0, width: 600, height: 220 },
        children: [
          { tagName: 'div', rect: { top: 0, left: 0, width: 600, height: 220 }, children: [{ tagName: 'div', rect: { top: 0, left: 0, width: 600, height: 220 } }] },
          { tagName: 'div', classes: ['ui-tooltip'], rect: { top: 0, left: 0, width: 200, height: 400 }, style: { position: 'fixed' } }
        ]
      })
      assert.equal(measureWidgetRootHeight(normalBody.children[0] as HTMLElement, 280), 220)

      // Fixed backdrop + max-height: 90vh clipped modal expands to full intrinsic height and settles cleanly.
      let viewport = 80
      const makeModalBody = () => build({
        tagName: 'body', rect: { top: 0, left: 0, width: 600, height: 40 },
        children: [{
          tagName: 'div', rect: { top: 0, left: 0, width: 600, height: 40 },
          children: [{
            tagName: 'div',
            rect: { top: 0, left: 0, width: 600, height: viewport },
            scrollHeight: viewport,
            style: { position: 'fixed', display: 'flex', paddingTop: '16px', paddingBottom: '16px' },
            children: [{
              tagName: 'div',
              rect: { top: 4, left: 100, width: 400, height: Math.min(262, Math.floor(viewport * 0.9)) },
              scrollHeight: 260,
              style: { borderTopWidth: '1px', borderBottomWidth: '1px' }
            }]
          }]
        }]
      })
      const first = measureWidgetRootHeight(makeModalBody().children[0] as HTMLElement, viewport)
      assert.equal(first, 294, 'expands collapsed 80px viewport to show full modal + backdrop padding')
      viewport = first
      const second = measureWidgetRootHeight(makeModalBody().children[0] as HTMLElement, viewport)
      assert.equal(second, 294, 'converges immediately once the modal fits, with no vh growth loop')

      // Open <dialog> attached to body also expands a collapsed root cleanly.
      const dialogBody = build({
        tagName: 'body', rect: { top: 0, left: 0, width: 600, height: 0 },
        children: [
          { tagName: 'div', rect: { top: 0, left: 0, width: 600, height: 0 } },
          { tagName: 'dialog', attrs: { open: '' }, rect: { top: 20, left: 120, width: 360, height: 240 }, scrollHeight: 240 }
        ]
      })
      assert.equal(measureWidgetRootHeight(dialogBody.children[0] as HTMLElement, 80), 264)
    } finally {
      globalThis.getComputedStyle = origGetComputedStyle
    }
  })

  test('createWidgetService enforces live session instance ownership and routes Bot cards to Bot timeline', async () => {
    const { win } = mockWindow()
    let live = true, sessionManager: object = { id: 'instance-1' }
    const appended: Array<{ card: WidgetTurnCard; notifyVisible?: boolean }> = [], botInstance = { bot: true }
    const service = createWidgetService({
      sessions: { isSessionLive: (id) => live && id === 'sess-1', sessionWindow: (id) => (live && id === 'sess-1' ? win : undefined), sessionInstance: (id) => (live && id === 'sess-1' ? sessionManager : undefined) },
      resolveBotTarget: (sid, inst) => sid === 'bot-1' && inst === botInstance ? { win, appendCard: async (card, opts) => { appended.push({ card, notifyVisible: opts?.notifyVisible }) } } : undefined
    })
    const okSession = await service.render('sess-1', { title: 'Dashboard', html: '<p>Hi</p>' }, sessionManager)
    assert.equal(okSession.ok && okSession.rendered && okSession.card?.spec.title, 'Dashboard')
    const oldInstance = sessionManager; sessionManager = { id: 'instance-2' }
    assert.equal((await service.render('sess-1', { title: 'Stale', html: '<p>x</p>' }, oldInstance)).ok, false)
    live = false
    assert.equal((await service.render('sess-1', { title: 'Closed', html: '<p>x</p>' }, sessionManager)).ok, false)
    const okBot = await service.render('bot-1', { title: 'Provider setup', actions: [{ type: 'open_settings', label: 'Providers', section: 'providers' }] }, botInstance)
    assert.equal(okBot.ok && appended.length === 1 && appended[0]?.notifyVisible && appended[0]?.card.spec.title, 'Provider setup')
  })

  test('ordinary session JSONL projection and live Turn builder extract identical gen-ui cards', () => {
    const card: WidgetTurnCard = {
      marker: WIDGET_CARD_MARKER, version: 1, id: 'gen-1',
      spec: { title: 'Pick Theme', html: '<div>Visual preview</div>', fields: [{ type: 'choice', name: 'theme', label: 'Theme', required: true, options: [{ value: 'nord', label: 'Nord' }] }], actions: [{ type: 'open_settings', label: 'Go to Theme', section: 'theme' }] }
    }
    const ts = Date.parse('2026-12-09T10:00:00.000Z')
    const entries = [
      msgEntry('u1', null, { role: 'user', content: 'Show me a theme picker' }, ts),
      msgEntry('a1', 'u1', { role: 'assistant', content: [{ type: 'toolCall', id: 'tc1', name: 'show_widget', arguments: {} }] }, ts + 1000),
      msgEntry('tr1', 'a1', { role: 'toolResult', toolCallId: 'tc1', toolName: 'show_widget', content: [{ type: 'text', text: '{}' }], details: card, isError: false }, ts + 2000),
      msgEntry('tr2', 'tr1', { role: 'toolResult', toolCallId: 'tc2', toolName: 'show_widget', content: [{ type: 'text', text: '{}' }], details: { corrupted: true }, isError: false }, ts + 3000),
      msgEntry('a2', 'tr2', { role: 'assistant', content: [{ type: 'text', text: 'Pick an option above!' }] }, ts + 4000)
    ] as unknown as SessionEntry[]
    assert.deepEqual(displayTurnsFromEntries('s1', entries)[0]?.uiCards, [card])
    const liveTurn = buildTurn(entries.map((e) => (e as unknown as { message: PiMessage }).message), false)
    assert.deepEqual(liveTurn.uiCards, [card])
    assert.equal(liveTurn.pendingUiCards, undefined)

    const codemodeEntries = [
      msgEntry('u2', null, { role: 'user', content: 'Run codemode show_widget' }, ts),
      msgEntry('a3', 'u2', { role: 'assistant', content: [{ type: 'toolCall', id: 'cm1', name: 'codemode', arguments: { code: 'tools.show_widget(...)' } }] }, ts + 1000),
      msgEntry('tr3', 'a3', { role: 'toolResult', toolCallId: 'cm1', toolName: 'codemode', content: [{ type: 'text', text: 'Script completed' }], details: { calls: [{ id: 'cm1/1', name: 'show_widget', status: 'ok' }], widgetCards: [card, { corrupted: true }] }, isError: false }, ts + 2000)
    ] as unknown as SessionEntry[]
    assert.deepEqual(displayTurnsFromEntries('s2', codemodeEntries)[0]?.uiCards, [card])
    assert.deepEqual(buildTurn(codemodeEntries.map((e) => (e as unknown as { message: PiMessage }).message), false).uiCards, [card])

    const streamingMessages = [{ role: 'user', content: 'Show fireworks', timestamp: ts }, { role: 'assistant', content: [{ type: 'toolCall', id: 'tc-live', name: 'show_widget', arguments: { title: '打铁花小戏台', description: '互动夜空场景', html: '<div>...', height: 320 } }], timestamp: ts + 500 }] as unknown as PiMessage[]
    assert.deepEqual(buildTurn(streamingMessages, true).pendingUiCards, [{ id: 'tc-live', title: '打铁花小戏台', description: '互动夜空场景', height: 320, kind: 'html' }])
    assert.equal(buildTurn(streamingMessages, false).pendingUiCards, undefined)
    assert.deepEqual(extractWidgetPendingFromToolCall('cm-1', 'codemode', { code: 'await tools.show_widget({ title: "配色预览", description: "挑选主题", height: 260, html: "<div>" })' }), { id: 'cm-1', title: '配色预览', description: '挑选主题', height: 260, kind: 'html' })
    assert.equal(extractWidgetPendingFromToolCall('cm-2', 'codemode', { code: 'await tools.settings_get({ group: "theme" })' }), null)
  })

  test('reopening a persisted JSONL session preserves direct and codemode show_widget cards via openTail and indexed reads', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pig-jsonl-widgets-'))
    try {
      const directCard: WidgetTurnCard = { marker: WIDGET_CARD_MARKER, version: 1, id: 'gen-direct', spec: { title: 'Direct Widget', html: '<div>direct</div>' } }
      const nestedCard: WidgetTurnCard = { marker: WIDGET_CARD_MARKER, version: 1, id: 'gen-nested', spec: { title: 'Nested Form', fields: [{ type: 'switch', name: 'ok', label: 'OK', defaultValue: true }] } }
      const ts = Date.parse('2026-12-09T10:00:00.000Z')
      const header = { type: 'session', version: CURRENT_SESSION_VERSION, id: 'sess-disk', timestamp: new Date(ts).toISOString(), cwd: dir }
      const rows = [
        header,
        msgEntry('u1', null, { role: 'user', content: 'Show widget' }, ts),
        msgEntry('a1', 'u1', { role: 'assistant', content: [{ type: 'toolCall', id: 'tc1', name: 'show_widget', arguments: {} }] }, ts + 1000),
        msgEntry('tr1', 'a1', { role: 'toolResult', toolCallId: 'tc1', toolName: 'show_widget', content: [{ type: 'text', text: '{}' }], details: directCard, isError: false }, ts + 2000),
        msgEntry('a2', 'tr1', { role: 'assistant', content: [{ type: 'toolCall', id: 'tc2', name: 'codemode', arguments: { code: 'tools.show_widget(...)' } }] }, ts + 3000),
        msgEntry('tr2', 'a2', { role: 'toolResult', toolCallId: 'tc2', toolName: 'codemode', content: [{ type: 'text', text: 'Script completed' }], details: { widgetCards: [nestedCard] }, isError: false }, ts + 4000),
        msgEntry('a3', 'tr2', { role: 'assistant', content: [{ type: 'text', text: 'Done!' }] }, ts + 5000)
      ]
      const filePath = join(dir, 'session.jsonl')
      await writeFile(filePath, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8')

      const tail = openTail('sess-disk', filePath)
      assert.deepEqual(tail.display.turns[0]?.uiCards, [directCard, nestedCard])

      const index = indexSessionFile(filePath)
      const indexed = displayTurnsFromEntries('sess-disk', readTurnEntries(index, 0, index.turnStarts.length))
      assert.deepEqual(indexed[0]?.uiCards, [directCard, nestedCard])
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  test('BotStore skips incompatible or malformed ui_card entries without failing timeline load', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pig-bot-widgets-'))
    try {
      const validCard: WidgetTurnCard = { marker: WIDGET_CARD_MARKER, version: 1, id: 'card-ok', spec: { title: 'Valid Card', html: '<div>ok</div>' } }
      const lines = [
        { id: 'm1', kind: 'user', text: 'hello', createdAt: 1000 },
        { id: 'ui-legacy-1', kind: 'ui_card', card: { marker: WIDGET_CARD_MARKER, version: 1, kind: 'prompt_result', id: 'legacy-1', title: 'Old' }, createdAt: 1001 },
        { id: 'ui-legacy-2', kind: 'ui_card', card: { marker: WIDGET_CARD_MARKER, version: 1, kind: 'card', id: 'legacy-2', card: { title: 'Old' } }, createdAt: 1002 },
        { id: 'ui-legacy-blocks', kind: 'ui_card', card: { marker: WIDGET_CARD_MARKER, version: 1, id: 'legacy-3', spec: { title: 'Old Blocks', blocks: [{ type: 'markdown', text: 'hi' }] } }, createdAt: 1002 },
        { id: 'ui-ok', kind: 'ui_card', card: validCard, createdAt: 1003 },
        { id: 'm2', kind: 'assistant', text: 'world', createdAt: 1004 }
      ].map((x) => JSON.stringify(x))
      await writeFile(join(dir, 'timeline.jsonl'), `${lines.join('\n')}\n`, 'utf8')
      const timeline = await new BotStore(dir).readTimeline()
      assert.deepEqual(timeline.map((item) => item.id), ['m1', 'ui-ok', 'm2'])
      assert.equal(timeline[1]?.kind === 'ui_card' && timeline[1].card.spec.title, 'Valid Card')
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  test('packaged pig-gen-ui plugin loads in isolation and exposes only show_widget', async () => {
    const { exitCode, stdout, stderr } = await runSelf(import.meta.path, ['--widgets-fixture'], { cwd: new URL('..', import.meta.url).pathname, timeoutMs: 20_000 })
    assert.equal(exitCode, 0, stderr || stdout)
  })
}
