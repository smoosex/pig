import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { runSelf } from './helpers/subprocess.ts'

async function fixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const React = await import('react')
  const { act } = React
  const { createRoot } = await import('react-dom/client')
  const { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } = await import(
    '../src/renderer/src/components/ui/tooltip'
  )
  const { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } = await import(
    '../src/renderer/src/components/ui/dialog'
  )
  const {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogTitle,
    AlertDialogTrigger
  } = await import('../src/renderer/src/components/ui/alert-dialog')
  const { Popover, PopoverContent, PopoverTrigger } = await import(
    '../src/renderer/src/components/ui/popover'
  )
  const { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } = await import(
    '../src/renderer/src/components/ui/dropdown-menu'
  )
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const tooltip = () => document.querySelector('[role="tooltip"]')
  const flush = async () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })

  try {
    await act(async () => {
      root.render(
        React.createElement(TooltipProvider, {
          disableHoverableContent: true,
          children: React.createElement(
            Tooltip,
            null,
            React.createElement(TooltipTrigger, { asChild: true }, React.createElement('button', null, 'Trigger')),
            React.createElement(TooltipContent, null, 'Details')
          )
        })
      )
    })
    const trigger = host.querySelector('button')!

    await act(async () => trigger.focus())
    assert.equal(tooltip()?.textContent, 'Details')

    await act(async () => window.dispatchEvent(new Event('blur')))
    assert.equal(tooltip(), null)
    trigger.blur()
    window.dispatchEvent(new Event('focus'))
    await act(async () => trigger.focus())
    assert.equal(tooltip(), null, 'restoring the old active element must not reopen its tooltip')

    await act(async () => trigger.dispatchEvent(new Event('pointermove', { bubbles: true })))
    assert.equal(tooltip()?.textContent, 'Details', 'real pointer intent still opens the tooltip')

    await act(async () => window.dispatchEvent(new Event('blur')))
    assert.equal(tooltip(), null)
    trigger.blur()
    window.dispatchEvent(new Event('focus'))
    await flush()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    await act(async () => trigger.focus())
    assert.equal(tooltip()?.textContent, 'Details', 'keyboard navigation still opens focused tooltips')

    const buttons = ['First', 'Second', 'Last'].map(label => React.createElement(
      Tooltip, { key: label },
      React.createElement(TooltipTrigger, { asChild: true }, React.createElement('button', null, label)),
      React.createElement(TooltipContent, null, label)
    ))
    await act(async () => root.render(React.createElement(TooltipProvider, {
      disableHoverableContent: true, children: buttons
    })))
    const [first, second, last] = host.querySelectorAll('button')
    await act(async () => first!.focus())
    await act(async () => first!.blur())
    // Sweep across adjacent triggers before React commits any of the pointer updates.
    await act(async () => {
      first!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
      first!.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: second! }))
      second!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
      second!.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: last! }))
      last!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    })
    const visibleTips = () => Array.from(document.querySelectorAll('[role="tooltip"]'), node => node.textContent)
    assert.deepEqual(visibleTips(), ['Last'])
    await act(async () => last!.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })))
    assert.deepEqual(visibleTips(), [])

    // Workspace stays mounted; the other stages retain state across Activity hides.
    const { StageTooltip } = await import('../src/renderer/src/components/ui/tooltip')
    let hovered = ''
    const stageButton = (label: string, active: boolean) => React.createElement(StageTooltip, {
      active,
      content: React.createElement(TooltipContent, null, label),
      children: React.createElement('button', {
        ref: (node: HTMLButtonElement | null) => {
          if (node) Object.defineProperty(node, 'matches', {
            configurable: true,
            value: (selector: string) => selector === ':hover' && hovered === label
          })
        }
      }, label)
    })
    const switchStage = async (board: boolean) => act(async () => {
      root.render(React.createElement(TooltipProvider, {
        disableHoverableContent: true,
        children: [
          React.createElement('div', { key: 'workspace', hidden: board }, stageButton('Bot', !board)),
          React.createElement(React.Activity, {
            key: 'board', mode: board ? 'visible' : 'hidden', children: stageButton('Back', board)
          })
        ]
      }))
    })
    await switchStage(false)
    const oldButton = host.querySelector('button')!
    await act(async () => oldButton.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })))
    assert.deepEqual(visibleTips(), ['Bot'])
    await act(async () => oldButton.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' })))
    hovered = 'Back'
    await switchStage(true)
    assert.deepEqual(visibleTips(), ['Back'], 'stationary pointer transfers to the new stage')
    const back = host.querySelectorAll('button')[1]!
    hovered = ''
    await act(async () => back.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })))
    assert.deepEqual(visibleTips(), [])
    await act(async () => back.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
    assert.deepEqual(visibleTips(), ['Back'])
    await switchStage(false)
    assert.deepEqual(visibleTips(), [], 'no stale portal from either retained stage')
    await switchStage(true)
    assert.deepEqual(visibleTips(), [], 'reactivating a hidden Activity must not replay its last hover')

    // Closing in-app overlays restores DOM focus without reopening the trigger's tooltip.
    for (const customRestore of [false, true]) {
      function DialogCase() {
        const [open, setOpen] = React.useState(false)
        const triggerRef = React.useRef<HTMLButtonElement | null>(null)
        const triggerButton = React.createElement(
          'button',
          {
            ref: triggerRef,
            type: 'button',
            'data-dialog-trigger': 'true',
            onClick: customRestore ? () => setOpen(true) : undefined
          },
          'Add project'
        )
        return React.createElement(TooltipProvider, {
          disableHoverableContent: true,
          children: React.createElement(
            React.Fragment,
            null,
            React.createElement(
              Dialog,
              { open, onOpenChange: setOpen },
              React.createElement(
                Tooltip,
                null,
                React.createElement(
                  TooltipTrigger,
                  { asChild: true },
                  customRestore
                    ? triggerButton
                    : React.createElement(DialogTrigger, { asChild: true }, triggerButton)
                ),
                React.createElement(TooltipContent, null, 'Add project')
              ),
              React.createElement(
                DialogContent,
                customRestore
                  ? {
                      onCloseAutoFocus: (event: Event) => {
                        event.preventDefault()
                        triggerRef.current?.focus({ preventScroll: true })
                      }
                    }
                  : null,
                React.createElement(DialogTitle, null, 'Picker'),
                React.createElement(DialogDescription, null, 'Pick a folder'),
                React.createElement(
                  'button',
                  { type: 'button', 'data-dialog-cancel': 'true', onClick: () => setOpen(false) },
                  'Cancel'
                )
              )
            ),
            React.createElement(
              Tooltip,
              null,
              React.createElement(
                TooltipTrigger,
                { asChild: true },
                React.createElement('button', { type: 'button', 'data-sibling-trigger': 'true' }, 'Next')
              ),
              React.createElement(TooltipContent, null, 'Next tooltip')
            )
          )
        })
      }

      await act(async () => root.render(React.createElement(DialogCase)))
      const dialogTrigger = host.querySelector<HTMLButtonElement>('[data-dialog-trigger]')!
      const siblingTrigger = host.querySelector<HTMLButtonElement>('[data-sibling-trigger]')!
      await act(async () => {
        dialogTrigger.focus()
        dialogTrigger.click()
      })
      await flush()
      assert.ok(document.querySelector('[role="dialog"]'))

      const cancel = document.querySelector<HTMLButtonElement>('[data-dialog-cancel]')!
      await act(async () => cancel.click())
      await flush()
      assert.equal(document.activeElement, dialogTrigger, 'dialog close still restores focus to trigger')
      assert.equal(tooltip(), null, `dialog close (${customRestore ? 'custom' : 'default'}) must not reopen trigger tooltip`)

      await act(async () => siblingTrigger.focus())
      assert.equal(tooltip()?.textContent, 'Next tooltip', 'subsequent keyboard focus still opens tooltips')
      await act(async () => root.render(null))
      await flush()
    }

    function AlertAndOverlayCases() {
      const [alertOpen, setAlertOpen] = React.useState(false)
      const [popoverOpen, setPopoverOpen] = React.useState(false)
      const [menuOpen, setMenuOpen] = React.useState(false)
      return React.createElement(TooltipProvider, {
        disableHoverableContent: true,
        children: React.createElement(
          React.Fragment,
          null,
          React.createElement(
            AlertDialog,
            { open: alertOpen, onOpenChange: setAlertOpen },
            React.createElement(
              Tooltip,
              null,
              React.createElement(
                TooltipTrigger,
                { asChild: true },
                React.createElement(
                  AlertDialogTrigger,
                  { asChild: true },
                  React.createElement('button', { type: 'button', 'data-alert-trigger': 'true' }, 'Delete')
                )
              ),
              React.createElement(TooltipContent, null, 'Delete item')
            ),
            React.createElement(
              AlertDialogContent,
              null,
              React.createElement(AlertDialogTitle, null, 'Confirm'),
              React.createElement(AlertDialogDescription, null, 'Are you sure?'),
              React.createElement(AlertDialogCancel, null, 'Cancel')
            )
          ),
          React.createElement(
            Popover,
            { open: popoverOpen, onOpenChange: setPopoverOpen },
            React.createElement(
              Tooltip,
              null,
              React.createElement(
                TooltipTrigger,
                { asChild: true },
                React.createElement(
                  PopoverTrigger,
                  { asChild: true },
                  React.createElement('button', { type: 'button', 'data-popover-trigger': 'true' }, 'Bookmarks')
                )
              ),
              React.createElement(TooltipContent, null, 'Bookmarks')
            ),
            React.createElement(
              PopoverContent,
              null,
              React.createElement(
                'button',
                { type: 'button', 'data-popover-close': 'true', onClick: () => setPopoverOpen(false) },
                'Done'
              )
            )
          ),
          React.createElement(
            DropdownMenu,
            { open: menuOpen, onOpenChange: setMenuOpen },
            React.createElement(
              Tooltip,
              null,
              React.createElement(
                DropdownMenuTrigger,
                { asChild: true },
                React.createElement(
                  TooltipTrigger,
                  { asChild: true },
                  React.createElement('button', { type: 'button', 'data-menu-trigger': 'true' }, 'More')
                )
              ),
              React.createElement(TooltipContent, null, 'More actions')
            ),
            React.createElement(
              DropdownMenuContent,
              null,
              React.createElement(DropdownMenuItem, null, 'Copy')
            )
          )
        )
      })
    }

    await act(async () => root.render(React.createElement(AlertAndOverlayCases)))
    const alertTrigger = host.querySelector<HTMLButtonElement>('[data-alert-trigger]')!
    await act(async () => {
      alertTrigger.focus()
      alertTrigger.click()
    })
    await flush()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]')!.click())
    await flush()
    assert.equal(document.activeElement, alertTrigger, 'alert dialog close restores focus')
    assert.equal(tooltip(), null, 'alert dialog close must not reopen trigger tooltip')

    const popoverTrigger = host.querySelector<HTMLButtonElement>('[data-popover-trigger]')!
    await act(async () => {
      popoverTrigger.focus()
      popoverTrigger.click()
    })
    await flush()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-popover-close]')!.click())
    await flush()
    assert.equal(document.activeElement, popoverTrigger, 'popover close restores focus')
    assert.equal(tooltip(), null, 'popover close must not reopen trigger tooltip')

    const menuTrigger = host.querySelector<HTMLButtonElement>('[data-menu-trigger]')!
    await act(async () => {
      menuTrigger.focus()
      menuTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flush()
    const menuItem = document.querySelector<HTMLElement>('[role="menuitem"]')
    assert.ok(menuItem, 'dropdown menu opened')
    await act(async () => {
      menuItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flush()
    assert.equal(document.activeElement, menuTrigger, 'dropdown menu close restores focus')
    assert.equal(tooltip(), null, 'dropdown menu close must not reopen trigger tooltip')
  } finally {
    await act(async () => root.unmount())
    GlobalRegistrator.unregister()
  }
}

if (process.argv[2] === '--tooltip-window-focus-fixture') {
  await fixture()
} else {
  test('tooltips close on window blur without reopening from restored focus', async () => {
    const { exitCode, stdout, stderr } = await runSelf(import.meta.path, ['--tooltip-window-focus-fixture'], { timeoutMs: 10_000 })
    assert.equal(exitCode, 0, stderr || stdout)
  }, 15_000)
}
