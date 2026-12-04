/**
 * Tool panels run in a child process so the highlighter mock and fixed locale
 * do not leak into other renderer tests.
 */
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { runSelf } from './helpers/subprocess.ts'

async function runFixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(window, { api: { supportsGlass: false } })
  const { mock } = await import('bun:test')
  const languages: string[] = []
  mock.module('../src/renderer/src/lib/highlight', () => ({
    langFromPath: () => 'plaintext',
    useHighlightHtml: (code: string, lang: string) => {
      languages.push(lang)
      return `<pre><code><span class="token">${code}</span></code></pre>`
    }
  }))
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
  useSettingsStore.setState({ localeSetting: 'en', locale: 'en' })
  const { ToolRow, BashRow } = await import('../src/renderer/src/components/turn/ToolDetails')
  const { ProcessList } = await import('../src/renderer/src/components/turn/TurnProcess')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const step = { id: 'bash-1', name: 'bash', args: { command: 'echo done' } }

  try {
    await act(async () => { root.render(createElement(ToolRow, { step })) })
    await act(async () => { container.querySelector('button')!.click() })
    const panels = () => [...container.querySelectorAll<HTMLElement>('.rounded-lg.solid\\:border-code-border')]
    assert.deepEqual(languages, ['bash'])
    assert.equal(container.textContent?.includes('command'), true)
    assert.equal(container.textContent?.includes('output'), false)
    assert.equal(panels().length, 1)
    assert.equal(panels()[0].textContent, 'echo done')
    assert.ok(panels()[0].querySelector('.token'))
    assert.equal(panels()[0].classList.contains('solid:bg-secondary'), true)

    for (const text of ['first', 'first\nsecond']) {
      await act(async () => {
        root.render(createElement(ToolRow, {
          step: { ...step, partialResult: { content: [{ type: 'text', text }] } }, active: true
        }))
      })
      assert.equal(container.querySelector('button')?.getAttribute('aria-expanded'), 'true')
      assert.deepEqual(panels().map((panel) => panel.textContent), ['echo done', text])
      assert.ok(container.querySelector('.shimmer'))
    }

    await act(async () => {
      root.render(createElement(ToolRow, {
        step: {
          ...step,
          result: {
            role: 'toolResult', toolCallId: step.id, toolName: 'bash',
            content: [{ type: 'text', text: 'first\nsecond' }], isError: false, timestamp: 1
          }
        }
      }))
    })
    assert.equal(container.textContent?.includes('output'), true)
    assert.deepEqual(panels().map((panel) => panel.textContent), ['echo done', 'first\nsecond'])
    assert.ok(panels().every((panel) => panel.classList.contains('solid:bg-secondary')))
    assert.ok(panels().every((panel) => !panel.classList.contains('solid:bg-code-background')))
    assert.equal(panels()[1].querySelector('.token'), null)

    const missingCommand = { id: 'bash-empty', name: 'bash', args: {} }
    await act(async () => { root.render(createElement(ToolRow, { step: missingCommand })) })
    assert.equal(panels().length, 0)
    assert.equal(container.querySelector('pre'), null)
    await act(async () => {
      root.render(createElement(ToolRow, {
        step: {
          ...missingCommand,
          result: {
            role: 'toolResult', toolCallId: missingCommand.id, toolName: 'bash',
            content: [{ type: 'text', text: 'invalid args' }], isError: true, timestamp: 1
          }
        }
      }))
    })
    assert.equal(panels().length, 0)
    assert.equal(container.querySelector('pre')?.textContent, 'invalid args')

    await act(async () => {
      root.render(createElement(BashRow, {
        message: {
          role: 'bashExecution', command: 'echo done', output: 'first\nsecond',
          exitCode: 0, cancelled: false, truncated: false, timestamp: 1
        }
      }))
    })
    await act(async () => { container.querySelector('button')!.click() })
    assert.equal(panels().length, 0)
    assert.equal(container.querySelector('.solid\\:bg-secondary'), null)
    assert.equal(container.querySelector('pre')?.textContent, '$ echo done')
    assert.equal(container.textContent?.includes('command'), false)

    const readId = 'read-1'
    await act(async () => {
      root.render(createElement(ToolRow, {
        step: {
          id: readId, name: 'read', args: { path: 'src/main.ts' },
          result: {
            role: 'toolResult', toolCallId: readId, toolName: 'read',
            content: [{ type: 'text', text: 'file contents' }], isError: false, timestamp: 1
          }
        }
      }))
    })
    await act(async () => { container.querySelector('button')!.click() })
    assert.equal(panels().length, 1)
    assert.equal(panels()[0].classList.contains('solid:bg-code-background'), true)
    assert.equal(panels()[0].classList.contains('solid:border-code-border'), true)
    assert.equal(panels()[0].querySelector('.max-h-80')?.classList.contains('bg-code-background'), false)
    assert.equal(panels()[0].querySelector('.token')?.textContent, 'file contents')

    // ProcessList renders individual ToolRow and BashRow items directly with leading step icons (no secondary cluster layer)
    await act(async () => {
      root.render(createElement(ProcessList, {
        items: [
          {
            kind: 'tools',
            tools: [
              { id: 'bash-c1', name: 'bash', args: { command: 'echo first' } },
              { id: 'bash-c2', name: 'bash', args: { command: 'echo second' } }
            ]
          },
          {
            kind: 'bash',
            message: { role: 'bashExecution', command: 'echo three', output: '3', exitCode: 0, cancelled: false, truncated: false, timestamp: 1 }
          }
        ]
      }))
    })
    const flatBtns = [...container.querySelectorAll('button')]
    assert.equal(flatBtns.length, 3, 'all tool and bash steps render directly without an outer cluster button')
    assert.equal(flatBtns.every((btn) => Boolean(btn.querySelector('[data-step-icon] svg'))), true, 'every step button carries a leading icon')
    assert.equal(flatBtns[0].textContent?.includes('echo first'), true)
    assert.equal(flatBtns[1].textContent?.includes('echo second'), true)
    assert.equal(flatBtns[2].textContent?.includes('echo three'), true)

    // Streaming write code & generic JSON tool input auto-follow bottom, pause on scroll-up, and resume at bottom
    const writeId = 'write-live-1'
    await act(async () => {
      root.render(createElement(ToolRow, {
        step: { id: writeId, name: 'write', args: { path: 'src/app.ts', content: 'line 1\n' } },
        active: true,
        live: true
      }))
    })
    await act(async () => { container.querySelector('button')!.click() })
    const codeViewport = container.querySelector<HTMLDivElement>('.max-h-80')!
    assert.ok(codeViewport)
    Object.defineProperty(codeViewport, 'scrollHeight', { value: 900, configurable: true })
    Object.defineProperty(codeViewport, 'clientHeight', { value: 200, configurable: true })
    await act(async () => {
      root.render(createElement(ToolRow, {
        step: { id: writeId, name: 'write', args: { path: 'src/app.ts', content: 'line 1\nline 2\n' } },
        active: true,
        live: true
      }))
    })
    assert.equal(codeViewport.scrollTop, 900, 'live write input follows streaming content to bottom')

    // User scrolls up -> pauses auto-follow
    await act(async () => {
      codeViewport.scrollTop = 100
      codeViewport.dispatchEvent(new Event('scroll'))
    })
    Object.defineProperty(codeViewport, 'scrollHeight', { value: 1200, configurable: true })
    await act(async () => {
      root.render(createElement(ToolRow, {
        step: { id: writeId, name: 'write', args: { path: 'src/app.ts', content: 'line 1\nline 2\nline 3\n' } },
        active: true,
        live: true
      }))
    })
    assert.equal(codeViewport.scrollTop, 100, 'scrolling up pauses auto-follow during streaming')

    // User scrolls back to bottom -> resumes auto-follow
    await act(async () => {
      codeViewport.scrollTop = 1000
      codeViewport.dispatchEvent(new Event('scroll'))
    })
    Object.defineProperty(codeViewport, 'scrollHeight', { value: 1500, configurable: true })
    await act(async () => {
      root.render(createElement(ToolRow, {
        step: { id: writeId, name: 'write', args: { path: 'src/app.ts', content: 'line 1\nline 2\nline 3\nline 4\n' } },
        active: true,
        live: true
      }))
    })
    assert.equal(codeViewport.scrollTop, 1500, 'scrolling back near bottom resumes auto-follow')

    // Generic JSON tool input panel also auto-follows while streaming arguments
    const customId = 'mcp-live-1'
    await act(async () => {
      root.render(createElement(ToolRow, {
        key: customId,
        step: { id: customId, name: 'custom_tool', args: { query: 'part 1' } },
        active: true,
        live: true
      }))
    })
    await act(async () => { container.querySelector('button')!.click() })
    const inputPre = container.querySelector<HTMLPreElement>('pre')!
    assert.ok(inputPre)
    Object.defineProperty(inputPre, 'scrollHeight', { value: 640, configurable: true })
    Object.defineProperty(inputPre, 'clientHeight', { value: 240, configurable: true })
    await act(async () => {
      root.render(createElement(ToolRow, {
        key: customId,
        step: { id: customId, name: 'custom_tool', args: { query: 'part 1 + part 2' } },
        active: true,
        live: true
      }))
    })
    assert.equal(inputPre.scrollTop, 640, 'generic tool input panel follows streaming JSON args')
  } finally {
    await act(async () => { root.unmount() })
    await GlobalRegistrator.unregister()
  }
}

if (process.argv[2] === '--bash-panel-fixture') {
  await runFixture()
} else {
  test('bash tool panels keep bashExecution unchanged and read panels framed', async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--bash-panel-fixture'], { timeoutMs: 10_000 })
    assert.equal(code, 0, stderr || stdout)
  }, 15_000)
}
