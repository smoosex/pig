/** Verify built-in theme contrast/contracts, Pig JSON theme parsing/CSS compilation, and SettingsService custom-theme lifecycle. */
import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BUILT_IN_PALETTES,
  BUILT_IN_THEME_BY_ID,
  compileCustomThemesCss,
  contrastRatio,
  createStarterThemeTemplate,
  customThemeToDocument,
  parsePigThemeJson,
  THEME_COLOR_TOKENS
} from '../src/shared/themes'
import { runSelf } from './helpers/subprocess.ts'

async function serviceFixture(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'pig-themes-service-'))
  process.env.PIG_DIR = join(root, 'pig')
  mock.module('electron', () => ({ app: { isPackaged: false } }))
  mock.module(fileURLToPath(new URL('../src/main/i18n.ts', import.meta.url)), () => ({ systemLocale: () => 'en' }))
  mock.module(fileURLToPath(new URL('../src/main/pi/model-settings.ts', import.meta.url)), () => ({
    startModelRuntime: async () => {},
    availableModels: () => [],
    readDefaultSettings: async () => ({
      stored: { model: null, thinkingLevel: null },
      modelThinkingLevel: null,
      revision: 'd'.repeat(64),
      effective: { model: null, thinkingLevel: null, thinkingLevels: [] }
    }),
    updateDefaultSettings: async () => { throw new Error('unused') }
  }))
  mock.module(fileURLToPath(new URL('../src/main/pi/plugins.ts', import.meta.url)), () => ({
    pluginScopes: async () => ({}),
    updatePluginScopes: async () => ({}),
    listPlugins: async () => []
  }))
  mock.module(fileURLToPath(new URL('../src/main/mcp/settings.ts', import.meta.url)), () => ({
    mcpEnabled: async () => ({}),
    updateMcpEnabled: async () => ({}),
    configuredServers: async () => []
  }))
  try {
    const { SettingsService } = await import('../src/main/settings/service')
    const published: unknown[] = []
    const appliedThemes: unknown[] = []
    const service = new SettingsService({
      prepareSolid: async () => ({ finish() {} }),
      applyTheme: (theme) => appliedThemes.push(theme),
      applyLocale: () => {},
      applyShortcuts: () => {},
      publish: (event) => published.push(event),
      isDark: () => true,
      pluginsChanged: async () => {},
      mcpChanged: async () => {}
    })

    // 1. Built-in themes switch cleanly.
    await service.updateUi('theme', { lightTheme: 'catppuccin', darkTheme: 'tokyo-night' })
    let ui = await service.getUi()
    assert.equal(ui.lightTheme, 'catppuccin')
    assert.equal(ui.darkTheme, 'tokyo-night')
    assert.deepEqual(ui.customThemes, [])
    assert.equal(ui.customThemesError, null)

    // 2. Import a dark-only custom theme; duplicate import without replace fails.
    const darkOnlyJson = JSON.stringify({
      schemaVersion: 1,
      id: 'midnight-violet',
      name: 'Midnight Violet',
      dark: {
        background: '#141221',
        foreground: '#eceaf8',
        card: '#1d1a30',
        primary: '#b695ff'
      }
    })
    const imported = await service.importCustomTheme(darkOnlyJson)
    assert.equal(imported.replaced, false)
    assert.equal(imported.theme.id, 'custom:midnight-violet')
    assert.equal(imported.theme.light, undefined)
    assert.ok(imported.theme.dark)
    await assert.rejects(service.importCustomTheme(darkOnlyJson), /already exists/)

    // 3. Catalog exposes custom theme only in darkTheme; assigning it to lightTheme is rejected.
    const catalog = await service.list({ group: 'theme' })
    const themeGroup = catalog.groups.find((g) => g.id === 'theme')!
    const lightValues = themeGroup.fields.find((f) => f.key === 'lightTheme')!.values!
    const darkValues = themeGroup.fields.find((f) => f.key === 'darkTheme')!.values!
    assert.ok(!lightValues.includes('custom:midnight-violet'))
    assert.ok(darkValues.includes('custom:midnight-violet'))
    await assert.rejects(service.updateUi('theme', { lightTheme: 'custom:midnight-violet' }), /Invalid lightTheme/)

    // 4. Selecting the custom dark theme works and persists.
    await service.updateUi('theme', { darkTheme: 'custom:midnight-violet' })
    ui = await service.getUi()
    assert.equal(ui.darkTheme, 'custom:midnight-violet')

    // 5. Replacing it with a dual-mode version works, then replacing back to light-only resets darkTheme to pig.
    const dualJson = JSON.stringify({
      schemaVersion: 1,
      id: 'midnight-violet',
      name: 'Midnight Violet Dual',
      light: { background: '#efeaf8', foreground: '#26213b', card: '#faf8ff', primary: '#6341b8' },
      dark: { background: '#141221', foreground: '#eceaf8', card: '#1d1a30', primary: '#b695ff' }
    })
    const replaced = await service.importCustomTheme(dualJson, { replace: true })
    assert.equal(replaced.replaced, true)
    assert.ok(replaced.theme.light && replaced.theme.dark)
    await service.updateUi('theme', { lightTheme: 'custom:midnight-violet' })

    const lightOnlyJson = JSON.stringify({
      schemaVersion: 1,
      id: 'midnight-violet',
      name: 'Violet Light Only',
      light: { background: '#efeaf8', foreground: '#26213b', card: '#faf8ff', primary: '#6341b8' }
    })
    const shrunk = await service.importCustomTheme(lightOnlyJson, { replace: true })
    assert.equal(shrunk.darkTheme, 'pig', 'dropping dark variant resets orphaned darkTheme to pig')
    assert.equal(shrunk.lightTheme, 'custom:midnight-violet')

    // 6. Deleting an active custom theme falls back to pig and publishes the update.
    const removed = await service.deleteCustomTheme('custom:midnight-violet')
    assert.deepEqual(removed.customThemes, [])
    assert.equal(removed.lightTheme, 'pig')
    assert.equal(removed.darkTheme, 'pig')
    assert.ok(published.length > 0)
    assert.ok(appliedThemes.length > 0)

    // 7. Corrupt themes.json is never overwritten on write, and tolerant read surfaces customThemesError.
    const themesPath = join(process.env.PIG_DIR, 'themes.json')
    await writeFile(themesPath, '{not valid json', 'utf8')
    const degraded = await service.getUi()
    assert.deepEqual(degraded.customThemes, [])
    assert.ok(degraded.customThemesError, 'corrupt themes.json reports an error to UI')
    await assert.rejects(service.importCustomTheme(darkOnlyJson))
    assert.equal(await readFile(themesPath, 'utf8'), '{not valid json', 'strict write must not overwrite bad themes.json')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function uiFixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register()
  try {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
    })
    const setThemeCalls: unknown[] = []
    let storedCustomThemes: import('../src/shared/themes').CustomThemeRecord[] = []
    let rev = 1
    const apiMock = {
      supportsGlass: true,
      getSettings: async () => ({
        settingsRevision: rev,
        appearance: 'light' as const,
        surfaceStyle: 'solid' as const,
        lightTheme: 'pig' as const,
        darkTheme: 'pig' as const,
        sendShortcut: 'enter' as const,
        shortcuts: {},
        completionNotifications: true,
        approvalNotifications: true,
        localeSetting: 'en' as const,
        systemLocale: 'en' as const,
        defaultModel: null,
        defaultThinkingLevel: null,
        thinkingLevels: [],
        customThemes: storedCustomThemes,
        customThemesError: null,
        providers: []
      }),
      setTheme: async (patch: Record<string, unknown>) => {
        setThemeCalls.push(patch)
        return {
          appearance: 'light',
          surfaceStyle: 'solid',
          lightTheme: (patch.lightTheme as string) ?? 'pig',
          darkTheme: (patch.darkTheme as string) ?? 'pig',
          settingsRevision: ++rev
        }
      },
      importCustomTheme: async (json: string) => {
        const parsed = parsePigThemeJson(json)
        const record: import('../src/shared/themes').CustomThemeRecord = {
          id: parsed.id,
          name: parsed.name,
          ...(parsed.light ? { light: parsed.light } : {}),
          ...(parsed.dark ? { dark: parsed.dark } : {}),
          updatedAt: new Date().toISOString()
        }
        storedCustomThemes = [...storedCustomThemes.filter((t) => t.id !== record.id), record]
        return {
          theme: record,
          customThemes: storedCustomThemes,
          replaced: false,
          lightTheme: 'pig' as const,
          darkTheme: 'pig' as const,
          settingsRevision: ++rev
        }
      },
      deleteCustomTheme: async (id: string) => {
        storedCustomThemes = storedCustomThemes.filter((t) => t.id !== id)
        return {
          customThemes: storedCustomThemes,
          lightTheme: 'pig' as const,
          darkTheme: 'pig' as const,
          settingsRevision: ++rev
        }
      },
      pickThemeFile: async () => null,
      exportThemeFile: async () => null,
      onSettingsChanged: () => () => {},
      onSettingsSurface: () => () => {},
      replySettingsSurface: async () => {}
    }
    Object.defineProperty(window, 'api', { value: apiMock, configurable: true })

    const React = await import('react')
    const { act } = React
    const { createRoot } = await import('react-dom/client')
    const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
    const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
    const { ThemePane } = await import('../src/renderer/src/components/settings/ThemePane')
    const { applyCustomThemesCss } = await import('../src/renderer/src/lib/theme')

    await useSettingsStore.getState().load()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    await act(async () => {
      root.render(React.createElement(TooltipProvider, null, React.createElement(ThemePane)))
    })

    const lightCards = host.querySelectorAll('[data-theme-grid="light"] [data-theme-option]')
    const darkCards = host.querySelectorAll('[data-theme-grid="dark"] [data-theme-option]')
    assert.equal(lightCards.length, BUILT_IN_PALETTES.length, 'renders all 8 built-in light theme cards')
    assert.equal(darkCards.length, BUILT_IN_PALETTES.length, 'renders all 8 built-in dark theme cards')

    // Click Catppuccin in light grid -> switches lightTheme immediately.
    const catppuccinLight = host.querySelector<HTMLButtonElement>('[data-theme-grid="light"] [data-theme-option="catppuccin"]')!
    await act(async () => { catppuccinLight.click() })
    assert.equal(setThemeCalls.length, 1)
    assert.deepEqual(setThemeCalls[0], { lightTheme: 'catppuccin' })

    // Import a dark-only custom theme through the store -> injects <style>, mirrors localStorage, shows only in dark grid.
    let paletteMutations = 0
    const observer = new MutationObserver(() => { paletteMutations++ })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-palette'] })
    await act(async () => {
      await useSettingsStore.getState().importCustomTheme(JSON.stringify({
        schemaVersion: 1,
        id: 'midnight-test',
        name: 'Midnight Test',
        dark: { background: '#111118', foreground: '#ececf4', card: '#191926', primary: '#8ab4f8' }
      }))
    })
    assert.equal(host.querySelectorAll('[data-theme-grid="light"] [data-theme-option="custom:midnight-test"]').length, 0)
    assert.equal(host.querySelectorAll('[data-theme-grid="dark"] [data-theme-option="custom:midnight-test"]').length, 1)
    const styleEl = document.getElementById('pig-custom-themes')
    assert.ok(styleEl?.textContent?.includes("html.dark[data-palette='custom:midnight-test']"))
    assert.equal(localStorage.getItem('pig.customThemesCss'), styleEl?.textContent)

    // Updating custom theme CSS re-asserts data-palette so MutationObserver fires for active listeners.
    paletteMutations = 0
    const updated = parsePigThemeJson({
      schemaVersion: 1,
      id: 'midnight-test',
      name: 'Midnight Test',
      dark: { background: '#10141c', foreground: '#eef2f8', card: '#171d29', primary: '#7aa2f7' }
    })
    applyCustomThemesCss([{ id: updated.id, name: updated.name, dark: updated.dark, updatedAt: '2026-01-02T00:00:00.000Z' }])
    await Promise.resolve()
    assert.ok(paletteMutations > 0, 'updating active custom theme CSS notifies data-palette observers')

    observer.disconnect()
    await act(async () => { root.unmount() })
  } finally {
    await GlobalRegistrator.unregister()
  }
}

if (process.argv[2] === '--fixture') {
  await serviceFixture()
} else if (process.argv[2] === '--ui-fixture') {
  await uiFixture()
} else {
  test('all 8 built-in themes satisfy WCAG contrast and match preview metadata', async () => {
    const expectedKeys = [...THEME_COLOR_TOKENS, 'composer-input-background', 'dot-base'].sort()
    for (const id of BUILT_IN_PALETTES) {
      const css = await Bun.file(new URL(`../src/renderer/src/themes/theme-${id}.css`, import.meta.url)).text()
      const blocks = [...css.matchAll(/(html[^{}]+)\{([^{}]+)\}/g)]
      expect(blocks).toHaveLength(2)
      for (const [, selector, body] of blocks) {
        const mode = selector.includes('.dark') ? 'dark' : 'light'
        const map = new Map([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
        expect([...map.keys()].sort()).toEqual(expectedKeys)
        const fg = map.get('foreground')!
        for (const surface of ['background', 'card', 'popover', 'sidebar', 'muted', 'accent', 'tab-bar-background', 'tab-active-background', 'tab-hover-background']) {
          expect(contrastRatio(fg, map.get(surface)!), `${id} ${mode} fg/${surface}`).toBeGreaterThanOrEqual(4.5)
        }
        expect(contrastRatio(map.get('muted-foreground')!, map.get('card')!), `${id} ${mode} muted/card`).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(map.get('primary-foreground')!, map.get('primary')!), `${id} ${mode} primaryFg/primary`).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(map.get('destructive-foreground')!, map.get('destructive')!), `${id} ${mode} destructiveFg/destructive`).toBeGreaterThanOrEqual(4.5)
        const preview = BUILT_IN_THEME_BY_ID[id][mode]
        expect(map.get('background')).toBe(preview.background)
        expect(map.get('card')).toBe(preview.card)
        expect(map.get('primary')).toBe(preview.primary)
        expect(map.get('foreground')).toBe(preview.foreground)
      }
    }
  })

  test('parsePigThemeJson derives complete tokens, slugs non-ASCII names, and rejects unsafe or malformed input', () => {
    const starter = createStarterThemeTemplate()
    const parsedStarter = parsePigThemeJson(JSON.stringify(starter))
    expect(parsedStarter.id).toBe('custom:ocean-breeze')
    expect(parsedStarter.light).toBeDefined()
    expect(parsedStarter.dark).toBeDefined()
    expect(Object.keys(parsedStarter.light!.tokens).sort()).toEqual([...THEME_COLOR_TOKENS].sort())
    expect(parsedStarter.warnings).toEqual([])

    const roundTrip = customThemeToDocument({
      id: parsedStarter.id,
      name: parsedStarter.name,
      description: parsedStarter.description,
      light: parsedStarter.light,
      dark: parsedStarter.dark,
      updatedAt: '2026-01-01T00:00:00.000Z'
    })
    expect(parsePigThemeJson(JSON.stringify(roundTrip)).light!.tokens).toEqual(parsedStarter.light!.tokens)

    // Non-ASCII names without explicit id derive a deterministic custom:theme-<hash> slug.
    const cjk = parsePigThemeJson({
      schemaVersion: 1,
      name: '深海蓝',
      dark: { background: '#0e1726', foreground: '#e2e8f0', card: '#162238', primary: '#60a5fa' }
    })
    expect(cjk.id).toMatch(/^custom:theme-[0-9a-f]{8}$/)
    expect(cjk.light).toBeUndefined()
    expect(cjk.dark).toBeDefined()

    // Reject CSS injection, disallowed glass tokens, invalid hex, and missing variants.
    expect(() => parsePigThemeJson({ schemaVersion: 2, name: 'Bad', dark: { background: '#000000', foreground: '#ffffff', card: '#111111', primary: '#222222' } })).toThrow(/schemaVersion/)
    expect(() => parsePigThemeJson({ schemaVersion: 1, name: 'Empty' })).toThrow(/at least one/)
    expect(() => parsePigThemeJson({
      schemaVersion: 1,
      name: 'Inject',
      dark: { background: '#000000; } body { display: none', foreground: '#ffffff', card: '#111111', primary: '#222222' }
    })).toThrow(/hex color/)
    expect(() => parsePigThemeJson({
      schemaVersion: 1,
      name: 'GlassOverride',
      dark: {
        background: '#111111', foreground: '#ffffff', card: '#222222', primary: '#88ccff',
        tokens: { 'glass-background': '#000000' } as never
      }
    })).toThrow(/Unsupported theme token/)

    // Compiled CSS only uses strict custom selectors and hex tokens.
    const css = compileCustomThemesCss([{
      id: cjk.id,
      name: cjk.name,
      dark: cjk.dark,
      updatedAt: '2026-01-01T00:00:00.000Z'
    }])
    expect(css).toContain(`html.dark[data-palette='${cjk.id}']`)
    expect(css).not.toContain('--glass-')
    expect(css).toContain('--composer-input-background: color-mix(in srgb,')
  })

  test('SettingsService custom theme persistence, fallback, and corruption safety', async () => {
    const { exitCode: code, stdout: output, stderr: errors } = await runSelf(
      import.meta.path,
      ['--fixture'],
      { timeoutMs: 10_000 }
    )
    assert.equal(code, 0, output + errors)
  }, 15_000)

  test('ThemePane renders 8 built-in swatch grids, dynamically injects custom themes, and scopes single-mode imports', async () => {
    const { exitCode: code, stdout: output, stderr: errors } = await runSelf(
      import.meta.path,
      ['--ui-fixture'],
      { timeoutMs: 10_000 }
    )
    assert.equal(code, 0, output + errors)
  }, 15_000)
}
