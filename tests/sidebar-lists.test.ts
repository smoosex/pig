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
})
