/**
 * The sidebar shows one list at a time: Projects in the normal workspace view, and KanbanSidebar
 * when the Kanban board is toggled open.
 */
import { afterEach, describe, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createElement, useState } from 'react'
import type { SurfaceStyle } from '../src/shared/api'

let projectListInstances = 0
let kanbanListInstances = 0

mock.module('../src/renderer/src/ipc/api', () => ({
  api: { supportsGlass: true }
}))
mock.module('../src/renderer/src/components/sidebar/ProjectList', () => ({
  ProjectList: () => {
    const [instance] = useState(() => ++projectListInstances)
    return createElement('div', { 'data-stub': 'project-list', 'data-instance': String(instance) })
  }
}))
mock.module('../src/renderer/src/components/kanban/KanbanSidebar', () => ({
  KanbanSidebar: () => {
    const [instance] = useState(() => ++kanbanListInstances)
    return createElement('div', { 'data-stub': 'kanban-list', 'data-instance': String(instance) })
  }
}))
mock.module('../src/renderer/src/components/diff/ChangesPanel', () => ({
  ChangesPanel: () => createElement('div', { 'data-stub': 'changes-panel' })
}))

let domReady = false
let domOurs = false
async function ensureDom(): Promise<void> {
  if (domReady) return
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  try {
    GlobalRegistrator.register({ url: 'http://localhost' })
    domOurs = true
  } catch {
    domOurs = false
  }
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Reflect.deleteProperty(Element.prototype, 'animate')
  domReady = true
}

afterEach(async () => {
  if (!domReady || !domOurs) return
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  await GlobalRegistrator.unregister()
  domReady = false
  domOurs = false
})

describe('sidebar list per view', () => {
  test('floating sidebars close without a width transition; docked sidebars retain it', async () => {
    await ensureDom()
    const { act, createElement: h } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { Sidebar } = await import('../src/renderer/src/components/Sidebar')
    const { WorkspacePanel } = await import('../src/renderer/src/components/panel/WorkspacePanel')
    const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      for (const floating of [false, true]) {
        await act(async () => root.render(h(TooltipProvider, null,
          h(Sidebar, { hidden: true, floating, onOpenSettings: () => {}, tab: 'projects', preferencesError: null }),
          h(WorkspacePanel, { cwd: '/sidebar-transition-test', hidden: true, floating })
        )))
        const rails = container.querySelectorAll('aside')
        assert.equal(rails.length, 2)
        for (const rail of rails) {
          assert.ok(rail.classList.contains('w-0'))
          assert.equal(rail.classList.contains('transition-[width,background-color]'), !floating)
          assert.equal(rail.classList.contains('transition-[background-color]'), floating,
            'a floating rail must reach zero width as soon as its occlusion marker is removed')
        }
      }
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })

  test('each view renders only its own list without a top mode capsule', async () => {
    await ensureDom()
    const { act, createElement: h } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
    const originalSettings = useSettingsStore.getState()
    const styleChanges: SurfaceStyle[] = []
    useSettingsStore.setState({
      localeSetting: 'zh-CN', locale: 'zh-CN', surfaceStyle: 'glass', supportsGlass: true, error: null,
      setTheme: async (patch) => {
        if (!patch.surfaceStyle) return
        styleChanges.push(patch.surfaceStyle)
        useSettingsStore.setState({ surfaceStyle: patch.surfaceStyle })
      }
    })
    const { Sidebar } = await import('../src/renderer/src/components/Sidebar')
    const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')

    for (const tab of ['projects', 'kanban'] as const) {
      const container = document.createElement('div')
      document.body.append(container)
      const root = createRoot(container)
      await act(async () => {
        root.render(
          h(TooltipProvider, null, h(Sidebar, { onOpenSettings: () => {}, tab, preferencesError: null }))
        )
      })
      assert.equal(container.querySelector('[data-sidebar-mode-pill]'), null, 'top mode switch is removed')
      const highlight = container.querySelector('[data-hover-highlight-indicator]')!
      assert.ok(highlight.classList.contains('bg-sidebar-foreground/6'), 'sidebar rows share a sliding foreground tint')
      assert.ok(!highlight.className.includes('backdrop-blur'))
      assert.ok(highlight.classList.contains('solid:bg-sidebar-accent'), 'both styles keep the same sliding layer')
      const sidebar = container.querySelector('aside')!
      assert.ok(sidebar.classList.contains('solid:bg-sidebar'))
      assert.ok(sidebar.classList.contains('w-62'), 'both sidebars share the same width utility')
      assert.ok(sidebar.firstElementChild!.classList.contains('w-62'))
      const switcher = container.querySelector<HTMLButtonElement>('button[role=switch][aria-label="界面风格"]')!
      assert.equal(switcher.getAttribute('aria-checked'), 'true')
      const before = styleChanges.length
      await act(async () => { switcher.click() })
      assert.equal(switcher.getAttribute('aria-checked'), 'false')
      await act(async () => { switcher.click() })
      assert.deepEqual(styleChanges.slice(before), ['solid', 'glass'])
      assert.equal(switcher.getAttribute('aria-checked'), 'true')
      await act(async () => { useSettingsStore.setState({ supportsGlass: false, surfaceStyle: 'solid' }) })
      assert.equal(container.querySelector('[aria-label="界面风格"]'), null, 'unsupported platforms never offer a material switch')
      await act(async () => { useSettingsStore.setState({ supportsGlass: true, surfaceStyle: 'glass' }) })
      const actions = container.querySelectorAll('button[aria-label="设置"], button[aria-label="打开项目"]')
      assert.equal(actions.length, 2)
      for (const button of actions) {
        assert.ok(button.classList.contains('bg-glass-orb-background'))
        assert.ok(button.classList.contains('shadow-glass-orb'))
        assert.ok(button.classList.contains('rounded-full'))
        assert.ok(!button.className.includes('backdrop-blur'))
      }
      assert.equal(
        container.querySelector('[data-stub="project-list"]') !== null,
        tab === 'projects',
        `${tab} tab project list`
      )
      assert.equal(
        container.querySelector('[data-stub="kanban-list"]') !== null,
        tab === 'kanban',
        `${tab} tab kanban list`
      )
      await act(async () => { root.unmount() })
      container.remove()
    }
    useSettingsStore.setState({
      setTheme: originalSettings.setTheme,
      supportsGlass: originalSettings.supportsGlass,
      surfaceStyle: originalSettings.surfaceStyle
    })
  })

  test('switching between projects and kanban lazily mounts once and retains both lists via Activity', async () => {
    await ensureDom()
    const { act, createElement: h } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { Sidebar } = await import('../src/renderer/src/components/Sidebar')
    const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const startProjectInstances = projectListInstances
    const startKanbanInstances = kanbanListInstances
    try {
      await act(async () => {
        root.render(h(TooltipProvider, null, h(Sidebar, { onOpenSettings: () => {}, tab: 'projects', preferencesError: null })))
      })
      assert.equal(projectListInstances, startProjectInstances + 1)
      assert.equal(kanbanListInstances, startKanbanInstances, 'kanban list stays unmounted until first visit')

      await act(async () => {
        root.render(h(TooltipProvider, null, h(Sidebar, { onOpenSettings: () => {}, tab: 'kanban', preferencesError: null })))
      })
      assert.equal(projectListInstances, startProjectInstances + 1, 'projects list stays retained when switching to kanban')
      assert.equal(kanbanListInstances, startKanbanInstances + 1, 'kanban list mounts lazily on first visit')
      const projectNode = container.querySelector<HTMLElement>('[data-stub="project-list"]')!
      const kanbanNode = container.querySelector<HTMLElement>('[data-stub="kanban-list"]')!
      assert.equal(projectNode.style.display, 'none', 'inactive projects list is hidden by Activity')
      assert.notEqual(kanbanNode.style.display, 'none', 'active kanban list is visible')

      await act(async () => {
        root.render(h(TooltipProvider, null, h(Sidebar, { onOpenSettings: () => {}, tab: 'projects', preferencesError: null })))
      })
      assert.equal(projectListInstances, startProjectInstances + 1, 'returning to projects reuses the mounted instance')
      assert.equal(kanbanListInstances, startKanbanInstances + 1, 'leaving kanban retains its mounted instance')
      assert.notEqual(projectNode.style.display, 'none')
      assert.equal(kanbanNode.style.display, 'none')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })

  test('settings button opens a quick menu with appearance, theme, language and bottom settings entry', async () => {
    await ensureDom()
    const { act, createElement: h } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { Sidebar } = await import('../src/renderer/src/components/Sidebar')
    const { TooltipProvider } = await import('../src/renderer/src/components/ui/tooltip')
    const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
    const { deriveThemeVariant } = await import('../src/shared/themes')
    const original = useSettingsStore.getState()
    const themePatches: Array<Record<string, unknown>> = []
    const localeChanges: string[] = []
    let openedSettings = 0
    let preloadedSettings = 0
    const customDark = deriveThemeVariant('dark', {
      background: '#161822',
      foreground: '#e4e8f5',
      card: '#1e2130',
      primary: '#7aa2f7'
    })
    useSettingsStore.setState({
      localeSetting: 'system',
      systemLocale: 'zh-CN',
      locale: 'zh-CN',
      appearance: 'dark',
      lightTheme: 'pig',
      darkTheme: 'pig',
      customThemes: [{ id: 'custom:midnight', name: 'Midnight', dark: customDark, updatedAt: '2026-01-01T00:00:00.000Z' }],
      setTheme: async (patch) => {
        themePatches.push({ ...patch })
        useSettingsStore.setState(patch)
      },
      setLocale: async (locale) => {
        localeChanges.push(locale)
        useSettingsStore.setState({ localeSetting: locale, locale: locale === 'system' ? 'zh-CN' : locale })
      }
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)) }) }
    const openMenu = async () => {
      const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="设置"]')!
      await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }))
      })
      await flush()
      return document.querySelector<HTMLElement>('[data-slot="dropdown-menu-content"]')!
    }
    try {
      await act(async () => {
        root.render(
          h(TooltipProvider, null, h(Sidebar, {
            onOpenSettings: () => { openedSettings++ },
            onPreloadSettings: () => { preloadedSettings++ },
            tab: 'projects',
            preferencesError: null
          }))
        )
      })
      const menu = await openMenu()
      assert.ok(menu, 'clicking settings opens the quick menu instead of jumping directly to SettingsPage')
      assert.equal(openedSettings, 0)
      assert.ok(preloadedSettings >= 1, 'opening the menu preloads SettingsPage')

      const radios = [...menu.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-radio-item"]')]
      assert.deepEqual(radios.map((el) => el.textContent?.trim()), ['系统', '浅色', '暗色'])
      for (const radio of radios) assert.ok(radio.querySelector('svg'), 'each appearance item renders an icon')

      const subTriggers = [...menu.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-sub-trigger"]')]
      assert.deepEqual(subTriggers.map((el) => el.textContent?.trim()), ['主题', '语言'])
      for (const sub of subTriggers) assert.ok(sub.querySelectorAll('svg').length >= 2, 'submenus render leading icon and chevron')

      const bottomItem = menu.querySelector<HTMLElement>('[data-slot="dropdown-menu-item"]')!
      assert.ok(bottomItem.textContent?.includes('设置'))
      assert.ok(bottomItem.querySelector('svg'), 'bottom settings item renders an icon')
      assert.equal(menu.lastElementChild?.contains(bottomItem), true, 'settings item sits at the very bottom')

      // Open Theme submenu in dark mode: includes 8 built-ins + dark-only custom theme.
      await act(async () => {
        subTriggers[0].focus()
        subTriggers[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })
      await flush()
      const themeSub = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-sub-content"]')!
      assert.ok(themeSub.textContent?.includes('暗色主题'))
      const customItem = [...themeSub.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-radio-item"]')]
        .find((el) => el.textContent?.includes('Midnight'))!
      assert.ok(customItem, 'dark-mode theme submenu lists compatible custom themes')
      await act(async () => { customItem.click() })
      await flush()
      assert.deepEqual(themePatches.at(-1), { darkTheme: 'custom:midnight' })

      // Switch directly to Light mode from top-level appearance items.
      const menu2 = await openMenu()
      const lightRadio = [...menu2.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-radio-item"]')]
        .find((el) => el.textContent?.trim() === '浅色')!
      await act(async () => { lightRadio.click() })
      await flush()
      assert.deepEqual(themePatches.at(-1), { appearance: 'light' })
      assert.notEqual(
        document.activeElement,
        container.querySelector('button[aria-label="设置"]'),
        'closing the settings menu does not restore focus to the trigger button'
      )
      assert.equal(
        document.querySelector('[data-slot="tooltip-content"]'),
        null,
        'closing the settings menu does not flash the trigger tooltip'
      )

      // Theme submenu now switches lightTheme and hides dark-only custom theme.
      const menu3 = await openMenu()
      const themeTrigger3 = [...menu3.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-sub-trigger"]')][0]
      await act(async () => {
        themeTrigger3.focus()
        themeTrigger3.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })
      await flush()
      const lightSub = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-sub-content"]')!
      assert.ok(lightSub.textContent?.includes('浅色主题'))
      assert.equal(lightSub.textContent?.includes('Midnight'), false, 'dark-only custom theme is hidden in light mode')
      const everforestItem = [...lightSub.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-radio-item"]')]
        .find((el) => el.textContent?.includes('Everforest'))!
      await act(async () => { everforestItem.click() })
      await flush()
      assert.deepEqual(themePatches.at(-1), { lightTheme: 'everforest' })

      // Language submenu switches locale.
      const menu4 = await openMenu()
      const langTrigger = [...menu4.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-sub-trigger"]')][1]
      await act(async () => {
        langTrigger.focus()
        langTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })
      await flush()
      const langSub = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-sub-content"]')!
      const langRadios = [...langSub.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-radio-item"]')]
      assert.equal(langRadios.length, 3)
      for (const radio of langRadios) assert.ok(radio.querySelector('svg'), 'each language option renders an icon')
      const enItem = langRadios.find((el) => el.textContent?.includes('English'))!
      await act(async () => { enItem.click() })
      await flush()
      assert.deepEqual(localeChanges, ['en'])

      // Bottom Settings entry invokes onOpenSettings.
      const triggerEn = container.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!
      await act(async () => {
        triggerEn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }))
      })
      await flush()
      const menu5 = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-content"]')!
      const settingsEntry = menu5.querySelector<HTMLElement>('[data-slot="dropdown-menu-item"]')!
      await act(async () => { settingsEntry.click() })
      await flush()
      assert.equal(openedSettings, 1)
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      useSettingsStore.setState({
        localeSetting: original.localeSetting,
        systemLocale: original.systemLocale,
        locale: original.locale,
        appearance: original.appearance,
        lightTheme: original.lightTheme,
        darkTheme: original.darkTheme,
        customThemes: original.customThemes,
        setTheme: original.setTheme,
        setLocale: original.setLocale
      })
    }
  })
})
