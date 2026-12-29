/** Settings navigation is global-only and must not depend on the project catalog. */
import { mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { translate } from '../src/shared/i18n'
import { runSelf } from './helpers/subprocess.ts'

async function fixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(window, { api: { supportsGlass: false } })
  const { act, createElement: h } = await import('react')
  let featureCallbacks: {
    onDirtyChange?(value: boolean): void
    onBusyChange?(value: boolean): void
    requestedTab?: { tab: string; token: number } | null
    expandRequestedToken?: number
  } = {}
  let latestPersonaTab: string | null = null
  let latestExternalExpandToken = 0
  const panes = [
    ['GeneralPane', 'settings.sectionGeneral', 'settings.sectionGeneralDescription'],
    ['ThemePane', 'settings.sectionTheme', 'settings.sectionThemeDescription'],
    ['ProvidersPane', 'settings.sectionProviders', 'settings.sectionProvidersDescription'],
    ['ExternalAgentsPane', 'settings.sectionExternalAgents', 'settings.sectionExternalAgentsDescription'],
    ['BotPane', 'settings.sectionBot', 'settings.sectionBotDescription'],
    ['PersonaMemoryPane', 'features.title', 'features.description'],
    ['ShortcutsPane', 'shortcuts.title', 'shortcuts.description'],
    ['McpPane', 'mcp.title', 'mcp.description'],
    ['SkillsPane', 'skills.title', 'skills.description'],
    ['PermissionsPane', 'permissions.title', 'permissions.description'],
    ['RemotePane', 'settings.sectionRemote', 'settings.sectionRemoteDescription']
  ] as const
  for (const [name] of panes) {
    mock.module(`../src/renderer/src/components/settings/${name}`, () => ({
      [name]: (props: typeof featureCallbacks) => {
        if (name === 'PersonaMemoryPane') {
          featureCallbacks = props
          if (props.requestedTab) latestPersonaTab = props.requestedTab.tab
          return h(
            'div',
            { 'data-settings-pane': name },
            h('div', { 'data-settings-row': translate('en', 'dream.title') }, translate('en', 'dream.title'))
          )
        }
        if (name === 'ExternalAgentsPane') {
          if (typeof props.expandRequestedToken === 'number') latestExternalExpandToken = props.expandRequestedToken
          return h(
            'div',
            { 'data-settings-pane': name },
            h(
              'div',
              { 'data-settings-row': translate('en', 'externalAgents.builtinBrowser') },
              translate('en', 'externalAgents.builtinBrowser')
            )
          )
        }
        return h('span', { 'data-settings-pane': name }, name)
      },
      ...(name === 'ShortcutsPane' ? { ShortcutsResetAll: () => h('button', { type: 'button', 'data-shortcuts-reset': '' }, 'Reset') } : {}),
      ...(name === 'ExternalAgentsPane' ? { ExternalAgentsRefreshButton: () => h('button', { type: 'button', 'data-external-refresh': '' }, 'Refresh') } : {})
    }))
  }
  mock.module('../src/renderer/src/stores/sessions', () => ({
    useSessionsStore: () => {
      throw new Error('Settings navigation must not read projects')
    }
  }))
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
  useSettingsStore.setState({
    localeSetting: 'en',
    locale: 'en',
    error: null,
    load: async () => {}
  })
  const { searchSettings } = await import('../src/renderer/src/components/settings/settings-search')
  const { SettingsPage } = await import('../src/renderer/src/components/settings/SettingsPage')
  const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
  const { createRoot } = await import('react-dom/client')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  let closes = 0
  try {
    // Pure bilingual search index matches Chinese/English queries and dynamic shortcuts.
    assert.ok(
      searchSettings('做梦', 'zh-CN').some((hit) => hit.entry.id === 'long-term:dream' && hit.entry.personaTab === 'long-term'),
      'finds Dream under Persona & Memory in Chinese'
    )
    assert.ok(
      searchSettings('builtin browser', 'en').some((hit) => hit.entry.id === 'external:builtin-browser'),
      'finds built-in browser setting in English'
    )
    assert.ok(
      searchSettings('sandbox', 'zh-CN').some((hit) => hit.entry.section === 'permissions'),
      'matches English keywords even when UI locale is Chinese'
    )
    assert.ok(
      searchSettings('bot', 'en').some((hit) => hit.entry.section === 'shortcuts' && hit.entry.id.startsWith('shortcut:bot.')),
      'dynamically indexes keyboard shortcuts'
    )

    await act(async () => {
      root.render(h(TooltipProvider, null, h(SettingsPage, { onClose: () => { closes++ } })))
    })
    const surface = host.querySelector<HTMLElement>('[data-settings-surface]')!
    assert.ok(surface.hasAttribute('data-app-surface'), 'settings participate in the surface transition handoff')
    for (const token of ['bg-glass-background', 'shadow-glass-panel', 'ring-glass-border', 'solid:bg-card', 'solid:shadow-none', 'solid:ring-0', 'duration-200', 'motion-reduce:transition-none']) {
      assert.ok(surface.classList.contains(token), token)
    }
    assert.ok(!surface.classList.contains('bg-card') && !surface.className.includes('backdrop-'))

    // Header owns back orb, breadcrumb, and search input; left nav only renders section rows.
    const back = host.querySelector<HTMLButtonElement>('[data-settings-back]')!
    const breadcrumb = host.querySelector<HTMLElement>('[data-settings-breadcrumb]')!
    const searchInput = host.querySelector<HTMLInputElement>('[data-settings-search-input]')!
    assert.ok(back && breadcrumb && searchInput, 'renders back button, breadcrumb, and search input in settings header')
    assert.equal(back.getAttribute('aria-label'), translate('en', 'settings.back'))
    assert.equal(
      breadcrumb.textContent,
      `${translate('en', 'sidebar.settings')}/${translate('en', 'settings.sectionGeneral')}`
    )

    const navigation = host.querySelector('nav')!
    const buttons = [...navigation.querySelectorAll<HTMLButtonElement>('button')]
    assert.deepEqual(
      buttons.map((button) => button.textContent),
      panes.map(([, key, desc]) => `${translate('en', key)}${translate('en', desc)}`)
    )
    assert.equal(navigation.querySelector('[data-slot="collapsible"]'), null)
    const paneNodes = new Map<string, Element>()
    const initialGeneral = host.querySelector('[data-settings-pane="GeneralPane"]')
    assert.ok(initialGeneral, 'initial section mounts immediately')
    paneNodes.set('GeneralPane', initialGeneral)
    for (const [name] of panes.slice(1)) {
      assert.equal(host.querySelector(`[data-settings-pane="${name}"]`), null, `${name} stays unmounted until first visit`)
    }
    const navButton = (key: (typeof panes)[number][1], desc: (typeof panes)[number][2]) =>
      buttons.find((button) => button.textContent === `${translate('en', key)}${translate('en', desc)}`)!
    // Hovering or focusing a section pre-mounts it hidden so clicking reveals ready content without switching early.
    await act(async () => {
      navButton('features.title', 'features.description').dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    })
    assert.equal(host.querySelector('h1')!.textContent, translate('en', 'settings.sectionGeneral'))
    const premountedPersona = host.querySelector('[data-settings-pane="PersonaMemoryPane"]')
    assert.ok(premountedPersona, 'pointerenter pre-mounts the hovered pane')
    assert.equal(premountedPersona!.parentElement!.classList.contains('hidden'), true)
    paneNodes.set('PersonaMemoryPane', premountedPersona)
    await act(async () => {
      navButton('permissions.title', 'permissions.description').focus()
    })
    assert.equal(host.querySelector('h1')!.textContent, translate('en', 'settings.sectionGeneral'))
    const premountedPermissions = host.querySelector('[data-settings-pane="PermissionsPane"]')
    assert.ok(premountedPermissions, 'focus pre-mounts the focused pane')
    assert.equal(premountedPermissions!.parentElement!.classList.contains('hidden'), true)
    paneNodes.set('PermissionsPane', premountedPermissions)
    for (const [name, key, desc] of [...panes, panes[0]]) {
      await act(async () => {
        navButton(key, desc).click()
      })
      assert.equal(host.querySelector('h1')!.textContent, translate('en', key))
      assert.equal(
        host.querySelector('[data-settings-breadcrumb]')!.textContent,
        `${translate('en', 'sidebar.settings')}/${translate('en', key)}`
      )
      assert.equal(
        Boolean(host.querySelector('[data-header-trailing] [data-shortcuts-reset]')),
        name === 'ShortcutsPane',
        'renders section action beside search in the settings header when active'
      )
      assert.equal(
        Boolean(host.querySelector('[data-header-trailing] [data-external-refresh]')),
        name === 'ExternalAgentsPane',
        'renders external agents refresh action beside search in the settings header when active'
      )
      assert.equal(host.querySelector('[data-settings-surface]'), surface, 'navigation retains the shared glass backplate')
      for (const button of navigation.querySelectorAll('[data-sidebar-hover-row]')) {
        const selected = button.textContent === `${translate('en', key)}${translate('en', desc)}`
        assert.equal(button.hasAttribute('data-sidebar-selected'), selected)
      }
      const activeNode = host.querySelector(`[data-settings-pane="${name}"]`)
      assert.ok(activeNode, `${name} mounts when visited`)
      if (!paneNodes.has(name)) paneNodes.set(name, activeNode)
      for (const [pane] of panes) {
        const node = host.querySelector(`[data-settings-pane="${pane}"]`)
        if (paneNodes.has(pane)) {
          assert.equal(node, paneNodes.get(pane), 'navigation retains previously mounted panes')
          assert.equal(node!.parentElement!.classList.contains('hidden'), pane !== name)
        } else {
          assert.equal(node, null, `unvisited ${pane} remains unmounted`)
        }
      }
    }

    // Settings search: typing shows popover results, first Esc clears search without closing Settings,
    // and selecting a result switches section + sub-tab and highlights the matching row.
    const setInputValue = async (value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      await act(async () => {
        searchInput.focus()
        setter.call(searchInput, value)
        searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }

    await setInputValue('zzzz-nonexistent')
    assert.ok(host.querySelector('[data-settings-search-empty]'), 'shows empty state when no setting matches')
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    assert.equal(searchInput.value, '', 'first Escape clears active search query')
    assert.equal(host.querySelector('[data-settings-search-results]'), null, 'closes search dropdown on Escape')
    assert.equal(closes, 0, 'clearing search with Escape must not close Settings')

    await setInputValue('Dream')
    const dreamOption = host.querySelector<HTMLButtonElement>('[data-settings-search-item="long-term:dream"]')!
    assert.ok(dreamOption, 'lists Dream search result')
    await act(async () => {
      dreamOption.click()
    })
    assert.equal(host.querySelector('h1')!.textContent, translate('en', 'features.title'))
    assert.equal(latestPersonaTab, 'long-term', 'activates the matching PersonaMemory sub-tab on jump')
    assert.equal(
      host.querySelector('[data-settings-row="Dream"]')?.getAttribute('data-settings-search-hit'),
      'true',
      'highlights the matched setting row after jumping'
    )
    assert.equal(searchInput.value, '', 'clears query after selecting a search result')

    // Keyboard Enter submits the highlighted search result.
    await setInputValue('Use Pig built-in browser')
    assert.ok(host.querySelector('[data-settings-search-item="external:builtin-browser"]'))
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    assert.equal(host.querySelector('h1')!.textContent, translate('en', 'settings.sectionExternalAgents'))
    assert.ok(latestExternalExpandToken > 0, 'requests ExternalAgentsPane to auto-expand on row search jump')
    assert.equal(
      host.querySelector(`[data-settings-row="${translate('en', 'externalAgents.builtinBrowser')}"]`)?.getAttribute('data-settings-search-hit'),
      'true',
      'highlights matched row after keyboard Enter selection'
    )

    // Dirty/busy guards still apply to the top-bar back button.
    await act(async () => { featureCallbacks.onBusyChange?.(true) })
    assert.equal(back.disabled, true, 'in-flight saves cannot be interrupted by closing settings')
    await act(async () => { back.click() })
    assert.equal(closes, 0)
    await act(async () => { featureCallbacks.onBusyChange?.(false); featureCallbacks.onDirtyChange?.(true) })
    await act(async () => { back.click() })
    assert.equal(closes, 0)
    assert.ok(document.querySelector('[role="alertdialog"]'))
    const action = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === text)!
    await act(async () => { action(translate('en', 'persona.keepEditing')).click() })
    assert.equal(closes, 0)
    await act(async () => { back.click() })
    await act(async () => { action(translate('en', 'persona.discard')).click() })
    assert.equal(closes, 1)

    // Both navigationTarget and headerTarget portal cleanly out of the settings surface.
    const navigationTarget = document.createElement('div')
    const headerTarget = document.createElement('div')
    host.append(navigationTarget, headerTarget)
    await act(async () => root.render(h(TooltipProvider, null, h(SettingsPage, {
      onClose: () => { closes++ }, navigationTarget, headerTarget, active: false
    }))))
    assert.ok(navigationTarget.querySelector('nav'), 'navigation can share the workspace rail through a portal')
    assert.ok(headerTarget.querySelector('[data-settings-back]'), 'back button portals into the shared app titlebar')
    assert.ok(headerTarget.querySelector('[data-settings-search-input]'), 'search input portals into the shared app titlebar')
    assert.equal(host.querySelector('[data-settings-surface] nav'), null)
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    assert.equal(closes, 1, 'an exiting settings page must no longer handle Escape')
  } finally {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    await GlobalRegistrator.unregister()
  }
}

async function externalPaneFixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(window, { api: { supportsGlass: false } })
  const { act, createElement: h } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
  const { useExternalAgentsStore } = await import('../src/renderer/src/stores/external-agents')
  const { ExternalAgentsPane, formatProviderVersion } = await import(
    '../src/renderer/src/components/settings/ExternalAgentsPane'
  )

  assert.equal(formatProviderVersion('1.6.4'), 'v1.6.4')
  assert.equal(formatProviderVersion('codex-cli 0.180.0'), 'v0.180.0')
  assert.equal(formatProviderVersion('2.1.335 (Claude Code)'), 'v2.1.335')
  assert.equal(formatProviderVersion(null), null)
  assert.equal(formatProviderVersion('   '), null)

  useSettingsStore.setState({ localeSetting: 'en', locale: 'en', error: null, load: async () => {} })
  const baseCaps = {
    gui: true,
    terminal: true,
    images: true,
    fileContext: true,
    slashCommands: true,
    usage: true,
    listHistory: true,
    fork: true,
    skipPermissions: true
  }
  const providers: import('../src/shared/external-agents').ExternalAgentProviderStatus[] = [
    {
      id: 'agy',
      name: 'Antigravity',
      description: 'Antigravity CLI',
      installed: false,
      binaryPath: null,
      customPath: null,
      version: null,
      defaultMode: 'gui',
      skipPermissions: false,
      builtinBrowser: true,
      builtinTerminal: true,
      capabilities: baseCaps,
      error: 'agy not found'
    },
    {
      id: 'codex',
      name: 'Codex',
      description: 'OpenAI Codex CLI',
      installed: true,
      binaryPath: '/opt/homebrew/bin/codex',
      customPath: null,
      version: 'codex-cli 0.180.0',
      defaultMode: 'gui',
      skipPermissions: true,
      builtinBrowser: true,
      builtinTerminal: true,
      capabilities: baseCaps
    }
  ]
  useExternalAgentsStore.setState({
    providers,
    providersLoaded: true,
    providersLoading: false,
    providersError: null,
    loadProviders: async () => providers,
    updateProviderSettings: async (id) => providers.find((p) => p.id === id) ?? providers[0]!
  })

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(h(ExternalAgentsPane, { expandRequestedToken: 0 }))
    })
    const agyCard = host.querySelector<HTMLElement>('[data-external-agent-card="agy"]')!
    const codexCard = host.querySelector<HTMLElement>('[data-external-agent-card="codex"]')!
    assert.equal(agyCard.getAttribute('data-state'), 'closed', 'cards start collapsed')
    assert.equal(codexCard.getAttribute('data-state'), 'closed', 'cards start collapsed')
    assert.ok(codexCard.textContent?.includes('v0.180.0'), 'normalizes CLI version badge')
    assert.ok(!codexCard.textContent?.includes('vcodex-cli'), 'does not double-prefix CLI name in version badge')

    // Manual expand / collapse
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-external-agent-toggle="agy"]')!.click()
    })
    assert.equal(agyCard.getAttribute('data-state'), 'open')
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-external-agent-toggle="agy"]')!.click()
    })
    assert.equal(agyCard.getAttribute('data-state'), 'closed')

    // Search jump expands first installed provider (codex) once; later refresh must not re-open a collapsed card.
    await act(async () => {
      root.render(h(ExternalAgentsPane, { expandRequestedToken: 1 }))
    })
    assert.equal(codexCard.getAttribute('data-state'), 'open', 'auto-expands first installed provider on search jump')
    assert.equal(agyCard.getAttribute('data-state'), 'closed')

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-external-agent-toggle="codex"]')!.click()
    })
    assert.equal(codexCard.getAttribute('data-state'), 'closed')

    await act(async () => {
      useExternalAgentsStore.setState({ providers: [...providers] })
    })
    assert.equal(
      codexCard.getAttribute('data-state'),
      'closed',
      'refreshing providers does not re-open a card collapsed after an earlier search jump'
    )
  } finally {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    await GlobalRegistrator.unregister()
  }
}

if (process.argv.includes('--fixture')) await fixture()
else if (process.argv.includes('--external-pane-fixture')) await externalPaneFixture()
else {
  test('settings navigation, top bar, and search stay global-only without a project catalog dependency', async () => {
    const { exitCode: code, stdout: output, stderr: errors } = await runSelf(import.meta.path, ['--fixture'], { timeoutMs: 6000 })
    assert.equal(code, 0, errors || output)
  }, 8000)

  test('ExternalAgentsPane defaults collapsed, normalizes version badges, and auto-expands once per search jump', async () => {
    const { exitCode: code, stdout: output, stderr: errors } = await runSelf(
      import.meta.path,
      ['--external-pane-fixture'],
      { timeoutMs: 6000 }
    )
    assert.equal(code, 0, errors || output)
  }, 8000)
}
