import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { runSelf } from './helpers/subprocess.ts'

async function runFixture(name: string): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(window, { api: { supportsGlass: false } })
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useSettingsStore } = await import('../src/renderer/src/stores/settings')
  // Component copy comes from the dictionary: pin it to the wording the assertions below spell out.
  useSettingsStore.setState({ localeSetting: 'zh-CN', locale: 'zh-CN' })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)

  try {
    if (name === 'editor') {
      const { useComposerEditor } = await import('../src/renderer/src/components/composer/useComposerEditor')
      let state!: ReturnType<typeof useComposerEditor>
      let forwarded = 0
      let imagePastes = 0
      const frames = new Map<number, FrameRequestCallback>()
      let nextFrame = 0
      globalThis.requestAnimationFrame = (callback) => {
        frames.set(++nextFrame, callback)
        return nextFrame
      }
      globalThis.cancelAnimationFrame = (id) => { frames.delete(id) }
      function Probe({ sessionId, isActive = true, disabled = false }: { sessionId: string; isActive?: boolean; disabled?: boolean }) {
        state = useComposerEditor({ sessionId, isActive, disabled, onKeyDown: () => { forwarded++; return true }, onPasteImages: async () => { imagePastes++ } })
        return null
      }
      await act(async () => { root.render(createElement(Probe, { sessionId: 'one' })) })
      assert.ok(state.editor)
      const editor = state.editor
      const props = editor.options.editorProps!
      const keyDown = (init: KeyboardEventInit) => props.handleKeyDown!.call(undefined, editor.view, new KeyboardEvent('keydown', init))
      // During/immediately after IME composition, Enter is swallowed (preventing ProseMirror newline splits)
      // without forwarding to onKeyDown, while non-Enter keys pass through untouched.
      assert.equal(keyDown({ key: 'Enter', isComposing: true }), true)
      assert.equal(keyDown({ key: 'a', isComposing: true }), false)
      assert.equal(keyDown({ key: 'Enter', keyCode: 229 }), true)
      props.handleDOMEvents!.compositionstart!.call(undefined, editor.view, new CompositionEvent('compositionstart'))
      assert.equal(keyDown({ key: 'Enter' }), true)
      props.handleDOMEvents!.compositionend!.call(undefined, editor.view, new CompositionEvent('compositionend'))
      assert.equal(keyDown({ key: 'Enter' }), true)
      assert.equal(forwarded, 0)
      for (const callback of frames.values()) callback(0)
      frames.clear()
      assert.equal(keyDown({ key: 'Enter' }), true)
      assert.equal(forwarded, 1)

      // Windows clipboards hand over CRLF and some clipboard sources only CR. The paste path is our
      // own, so nothing normalizes it for us: every \r that survives lands in the prompt.
      const paste = async (text: string) => {
        let prevented = false
        const event = {
          clipboardData: {
            getData: (type: string) => (type === 'text/plain' ? text : ''),
            files: [],
            items: []
          },
          preventDefault: () => { prevented = true }
        } as unknown as ClipboardEvent
        let handled = false
        await act(async () => {
          handled = Boolean(props.handlePaste!.call(undefined, editor.view, event, editor.state.selection.content(), false))
        })
        assert.equal(handled, true)
        assert.equal(prevented, true)
        return state.getDraft()
      }

      await act(async () => { state.clear() })
      assert.equal((await paste('a\r\nb\r\nc')).text, 'a\nb\nc')
      await act(async () => { state.clear() })
      assert.equal((await paste('a\rb\rc')).text, 'a\nb\nc')

      // Past the line threshold the paste becomes a chip, whose stored text and byte size must be
      // measured on the same LF version the prompt receives. A space follows to keep the caret in text.
      await act(async () => { state.clear() })
      const long = Array.from({ length: 22 }, (_, index) => `line${index}`).join('\r\n')
      const chipped = await paste(long)
      assert.equal(chipped.text, `${long.replace(/\r\n/g, '\n')} `)
      assert.equal(chipped.attachments.length, 1)
      const attachment = chipped.attachments[0]
      assert.equal(chipped.text.slice(attachment.start, attachment.end), attachment.text)
      assert.equal(attachment.byteSize, new TextEncoder().encode(attachment.text).byteLength)
      await act(async () => { state.clear() })

      // What the editor writes to the clipboard has to read back as the same draft: ProseMirror's
      // default block separator is a blank line, which would add one newline per paragraph.
      await act(async () => { state.replaceText('一\n二\n三') })
      await act(async () => { editor.commands.selectAll() })
      const copied = editor.view.serializeForClipboard(editor.view.state.selection.content()).text
      assert.equal(copied, '一\n二\n三')
      assert.equal((await paste(copied)).text, '一\n二\n三')

      // An unfocused drop appends at the end of the content instead of jumping to pos 1, and moves
      // the caret after the inserted content so subsequent typing continues from there.
      await act(async () => { state.clear() })
      await act(async () => { state.replaceText('一\n二') })
      await act(async () => { editor.commands.setTextSelection(1) })
      const dropped = {
        dataTransfer: { getData: (type: string) => (type === 'text/plain' ? '拖\n入' : ''), files: [] },
        clientX: 0,
        clientY: 0,
        preventDefault: () => {}
      } as unknown as DragEvent
      await act(async () => { props.handleDOMEvents!.drop!.call(undefined, editor.view, dropped) })
      assert.equal(state.getDraft().text, '一\n二拖\n入')
      await act(async () => { editor.view.dispatch(editor.view.state.tr.insertText('尾')) })
      assert.equal(state.getDraft().text, '一\n二拖\n入尾')

      // Once focused with an explicit caret, drops insert at the active selection and leave the
      // caret inside the resulting textblock after the dropped text.
      await act(async () => { state.clear() })
      await act(async () => { state.replaceText('一\n二') })
      const originalHasFocus = editor.view.hasFocus.bind(editor.view)
      editor.view.hasFocus = () => true
      await act(async () => { editor.commands.setTextSelection(2) })
      await act(async () => { props.handleDOMEvents!.drop!.call(undefined, editor.view, dropped) })
      editor.view.hasFocus = originalHasFocus
      assert.equal(state.getDraft().text, '一拖\n入\n二')
      assert.equal(editor.view.state.selection.$from.parent.type.name, 'paragraph')
      await act(async () => { editor.view.dispatch(editor.view.state.tr.insertText('尾')) })
      assert.equal(state.getDraft().text, '一拖\n入尾\n二')

      await act(async () => { state.replaceText('编辑\n队列') })
      assert.equal(state.getDraft().text, '编辑\n队列')
      const { useComposerDraftsStore: drafts } = await import('../src/renderer/src/stores/composer-drafts')
      const { textToComposerDocument } = await import('../src/renderer/src/components/composer/document')
      frames.clear()
      let focusCalls = 0
      const originalFocus = editor.view.focus.bind(editor.view)
      editor.view.focus = () => { focusCalls++ }
      await act(async () => {
        drafts.getState().restoreDraft('one', { content: textToComposerDocument('树中恢复\n待发送'), images: [] })
      })
      assert.equal(state.getDraft().text, '树中恢复\n待发送', 'restoration updates an already mounted editor')
      await act(async () => { for (const callback of frames.values()) callback(0) })
      frames.clear()
      assert.equal(focusCalls, 1, 'editing a message moves focus to the active composer')
      await act(async () => { root.render(createElement(Probe, { sessionId: 'one', isActive: false })) })
      await act(async () => {
        drafts.getState().restoreDraft('one', { content: textToComposerDocument('后台恢复'), images: [] })
      })
      await act(async () => { for (const callback of frames.values()) callback(0) })
      frames.clear()
      assert.equal(focusCalls, 1, 'background restorations do not steal keyboard focus')
      editor.view.focus = originalFocus
      await act(async () => {
        state.clear()
        assert.equal(state.getDraft().text, '')
      })
      await act(async () => { state.replaceText('旧会话') })
      await act(async () => { root.render(createElement(Probe, { sessionId: 'two' })) })
      assert.equal(state.getDraft().text, '')
      await act(async () => { state.replaceText('保留草稿') })
      await act(async () => { root.render(createElement(Probe, { sessionId: 'two', disabled: true })) })
      assert.equal(editor.isEditable, false)
      assert.equal(editor.view.dom.getAttribute('contenteditable'), 'false')
      assert.equal(editor.view.dom.getAttribute('aria-disabled'), 'true')
      assert.equal(keyDown({ key: 'Enter' }), false)
      assert.equal(keyDown({ key: 'Tab' }), false)
      assert.equal(forwarded, 1)
      assert.equal((await paste('不应插入')).text, '保留草稿')
      await act(async () => {
        props.handleDOMEvents!.drop!.call(undefined, editor.view, dropped)
        props.handlePaste!.call(undefined, editor.view, {
          clipboardData: { getData: () => '', files: [new File(['image'], 'image.png', { type: 'image/png' })], items: [] },
          preventDefault: () => {}
        } as unknown as ClipboardEvent, editor.state.selection.content(), false)
      })
      assert.equal(state.getDraft().text, '保留草稿')
      assert.equal(imagePastes, 0)
      await act(async () => { root.render(createElement(Probe, { sessionId: 'three' })) })
      assert.equal(editor.isEditable, true, 'another session remains editable')
      await act(async () => { root.render(createElement(Probe, { sessionId: 'two', disabled: true })) })
      assert.equal(editor.isEditable, false)
      assert.equal(state.getDraft().text, '保留草稿')
      await act(async () => { root.render(createElement(Probe, { sessionId: 'two' })) })
      assert.equal(editor.isEditable, true)
      assert.equal(state.getDraft().text, '保留草稿', 'unlocking does not replace the draft')

      // Destroying the underlying Tiptap editor (as happens across React 19 Suspense hide/reappear)
      // must not crash layout hydration, editability updates, or imperative helpers.
      editor.destroy()
      assert.equal(editor.isDestroyed, true)
      await act(async () => {
        state.clear()
        state.replaceText('ignored')
      })
      assert.equal(state.getDraft().text, '')
      await act(async () => { root.render(createElement(Probe, { sessionId: 'four', disabled: true })) })
      assert.equal(state.getDraft().text, '')
    } else {
      const { useComposerImages } = await import('../src/renderer/src/components/composer/useComposerImages')
      const reads: FakeFileReader[] = []
      class FakeFileReader {
        result: string | null = null
        error: Error | null = null
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        readAsDataURL() { reads.push(this) }
        finish(result = 'data:image/png;base64,image') { this.result = result; this.onload?.() }
        fail() { this.error = new Error('read failed'); this.onerror?.() }
      }
      Object.assign(globalThis, { FileReader: FakeFileReader })
      let nextUrl = 0
      const revoked: string[] = []
      URL.createObjectURL = () => `blob:test-${++nextUrl}`
      URL.revokeObjectURL = (url) => { revoked.push(url) }
      let state!: ReturnType<typeof useComposerImages>
      function Probe({ sessionId }: { sessionId: string }) {
        state = useComposerImages(sessionId)
        return null
      }
      const file = () => new File(['image'], 'image.png', { type: 'image/png' })
      await act(async () => { root.render(createElement(Probe, { sessionId: 'one' })) })
      const pending = state.add([file()])
      await act(async () => { root.render(createElement(Probe, { sessionId: 'two' })) })
      await act(async () => { reads[0].finish(); await pending })
      assert.equal(state.images.length, 0)
      assert.deepEqual(revoked, ['blob:test-1'])

      const partial = state.add([file(), file()])
      await act(async () => { reads[1].finish(); reads[2].fail(); await partial })
      assert.equal(state.images.length, 1)
      assert.ok(state.error)
      const activeUrl = state.images[0].url
      const duringSend = state.add([file()])
      await act(async () => { state.clear() })
      await act(async () => { reads[3].finish(); await duringSend })
      assert.equal(state.images.length, 0)
      assert.equal(state.error, null)
      assert.ok(revoked.includes(activeUrl))
      assert.equal(revoked.length, 3)

      // A zero-byte file reads as an empty payload; it has to surface as a failure instead of a
      // thumbnail that can never render, and it must not leak a preview URL.
      const empty = state.add([file()])
      await act(async () => { reads[4].finish('data:image/png;base64,'); await empty })
      assert.equal(state.images.length, 0)
      assert.equal(state.error, '有图片读取失败，请重新粘贴。')
      assert.equal(revoked.length, 3)

      const { useComposerDraftsStore: drafts } = await import('../src/renderer/src/stores/composer-drafts')
      const { textToComposerDocument } = await import('../src/renderer/src/components/composer/document')
      const beforeRestore = state.add([file()])
      await act(async () => {
        drafts.getState().restoreDraft('two', {
          content: textToComposerDocument('恢复图片'),
          images: [{ id: 'restored', mimeType: 'image/png', data: 'restored-data' }]
        })
      })
      assert.deepEqual(state.images.map(({ id, data }) => ({ id, data })), [{ id: 'restored', data: 'restored-data' }])
      await act(async () => { reads[5].finish(); await beforeRestore })
      assert.equal(state.images.length, 1, 'a pending paste cannot escape the replaced draft')
    }
  } finally {
    await act(async () => { root.unmount() })
    container.remove()
    await GlobalRegistrator.unregister()
  }
}

if (process.argv[2] === '--composer-fixture') {
  await runFixture(process.argv[3])
} else {
  for (const [name, title] of Object.entries({
    editor: 'IME confirmation never forwards Enter, and the clipboard round-trips the draft line for line',
    images: 'pending image reads cannot escape their session or cleared draft'
  })) {
    test(`composer lifecycle: ${title}`, async () => {
      const { exitCode, stdout, stderr } = await runSelf(import.meta.path, ['--composer-fixture', name], {
        cwd: new URL('..', import.meta.url).pathname,
        timeoutMs: 12_000
      })
      assert.equal(exitCode, 0, stderr || stdout)
    }, 15_000)
  }
}
