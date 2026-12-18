import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { runSelf } from './helpers/subprocess.ts'

async function fixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(window, { api: { supportsGlass: false } })
  const React = await import('react')
  const { act, createElement: h, useState } = React
  const { createRoot } = await import('react-dom/client')
  const { SearchInput } = await import('../src/renderer/src/components/ui/search-input')
  const { Command, CommandInput } = await import('../src/renderer/src/components/ui/command')

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)

  try {
    function SearchCase() {
      const [query, setQuery] = useState('')
      const [disabled, setDisabled] = useState(false)
      return h(
        'div',
        null,
        h(SearchInput, {
          'aria-label': 'Search models',
          value: query,
          disabled,
          onChange: (event: React.ChangeEvent<HTMLInputElement>) => setQuery(event.target.value),
          onClear: () => setQuery('')
        }),
        h('button', { type: 'button', 'data-set': 'true', onClick: () => setQuery('claude') }, 'Set'),
        h('button', { type: 'button', 'data-disable': 'true', onClick: () => setDisabled((v) => !v) }, 'Toggle')
      )
    }

    await act(async () => root.render(h(SearchCase)))
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Search models"]')!
    assert.equal(host.querySelector('[data-slot="search-clear"]'), null, 'hides clear button when empty')

    await act(async () => host.querySelector<HTMLButtonElement>('[data-set]')!.click())
    const clearBtn = host.querySelector<HTMLButtonElement>('[data-slot="search-clear"]')!
    assert.ok(clearBtn, 'mounts clear button once input has text')
    assert.ok(clearBtn.classList.contains('opacity-0'), 'hidden by default until hovered')
    assert.ok(clearBtn.classList.contains('group-hover/search-input:opacity-100'), 'reveals on container hover')
    assert.ok(input.classList.contains('pr-7'), 'reserves trailing space when clear button is present')

    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    clearBtn.dispatchEvent(mouseDown)
    assert.equal(mouseDown.defaultPrevented, true, 'mousedown prevents stealing focus from search input')

    await act(async () => host.querySelector<HTMLButtonElement>('[data-disable]')!.click())
    assert.equal(host.querySelector('[data-slot="search-clear"]'), null, 'hides clear button when disabled')
    await act(async () => host.querySelector<HTMLButtonElement>('[data-disable]')!.click())

    await act(async () => host.querySelector<HTMLButtonElement>('[data-slot="search-clear"]')!.click())
    assert.equal(input.value, '', 'clicking clear resets search input value')
    assert.equal(host.querySelector('[data-slot="search-clear"]'), null, 'removes clear button once cleared')

    // CommandInput supports both uncontrolled and controlled search clearing.
    function CommandCase() {
      const [controlled, setControlled] = useState('openai')
      return h(
        'div',
        null,
        h(
          Command,
          null,
          h(CommandInput, { 'aria-label': 'Controlled search', value: controlled, onValueChange: setControlled })
        ),
        h(Command, null, h(CommandInput, { 'aria-label': 'Uncontrolled search' }))
      )
    }

    await act(async () => root.render(h(CommandCase)))
    const controlledInput = host.querySelector<HTMLInputElement>('input[aria-label="Controlled search"]')!
    const uncontrolledInput = host.querySelector<HTMLInputElement>('input[aria-label="Uncontrolled search"]')!
    const controlledGroup = controlledInput.closest('[data-slot="input-group"]')!
    const uncontrolledGroup = uncontrolledInput.closest('[data-slot="input-group"]')!

    const controlledClear = controlledGroup.querySelector<HTMLButtonElement>('[data-slot="search-clear"]')!
    assert.ok(controlledClear, 'controlled CommandInput renders hover-revealed clear button when non-empty')
    await act(async () => controlledClear.click())
    assert.equal(controlledInput.value, '')
    assert.equal(controlledGroup.querySelector('[data-slot="search-clear"]'), null)

    assert.equal(uncontrolledGroup.querySelector('[data-slot="search-clear"]'), null)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(uncontrolledInput, 'main')
      uncontrolledInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const uncontrolledClear = uncontrolledGroup.querySelector<HTMLButtonElement>('[data-slot="search-clear"]')!
    assert.ok(uncontrolledClear, 'uncontrolled CommandInput renders clear button after typing')
    await act(async () => uncontrolledClear.click())
    assert.equal(uncontrolledInput.value, '')
    assert.equal(uncontrolledGroup.querySelector('[data-slot="search-clear"]'), null)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    GlobalRegistrator.unregister()
  }
}

if (process.argv[2] === '--search-input-fixture') {
  await fixture()
} else {
  test('search inputs show hover-revealed clear button when non-empty and clear without stealing focus', async () => {
    const { exitCode, stdout, stderr } = await runSelf(import.meta.path, ['--search-input-fixture'], { timeoutMs: 10_000 })
    assert.equal(exitCode, 0, stderr || stdout)
  }, 15_000)
}
