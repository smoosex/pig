/** The outline script runs serialized in an isolated world; this evaluates the serialized source in a DOM. */
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { runSelf } from './helpers/subprocess.ts'

async function fixture() {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  const { snapshotPage } = await import('../src/main/features/browser/agent-snapshot')
  document.body.innerHTML = `
    <header><nav aria-label="Primary"><a href="/docs">Docs</a></nav></header>
    <main>
      <h1>Welcome</h1>
      <p>Click <b>here</b> now. <span>Then <a href="/next">continue</a> later.</span></p>
      <form>
        <label for="email">Email</label><input id="email" value="me@example.com">
        <label>Password <input type="password" value="hunter2"></label>
        <input type="checkbox" aria-label="Remember" checked>
        <select aria-label="Plan"><option>Free</option><option selected>Pro</option></select>
        <button disabled>Sign in</button>
      </form>
      <div style="display:none"><button>Ghost</button></div>
      <div aria-hidden="true">Secret banner</div>
      <img alt="Logo"><img alt="">
      <iframe></iframe>
      <script>ignored()</script>
    </main>`
  // The tool serializes the function; evaluating its source proves it has no module dependencies.
  const run = new Function(`return (${snapshotPage.toString()})(${10_000})`) as () => ReturnType<typeof snapshotPage>
  const page = run()
  const lines = page.text.split('\n')
  const expected = [
    '- banner',
    '  - navigation "Primary"',
    '    - link "Docs" [ref=e1] href="/docs"',
    '- main',
    '  - heading "Welcome" [level=1]',
    '  - text: Click here now.',
    '  - text: Then',
    '  - link "continue" [ref=e2] href="/next"',
    '  - text: later.',
    '  - form',
    '    - text: Email',
    '    - textbox "Email" [ref=e3] value="me@example.com"',
    '    - text: Password',
    '    - textbox "Password" [ref=e4] value=(hidden)',
    '    - checkbox "Remember" [checked] [ref=e5]',
    '    - combobox "Plan" [ref=e6] value="Pro"',
    '    - button "Sign in" [disabled] [ref=e7]',
    '  - img "Logo"',
    '  - iframe (content not included)'
  ]
  assert.deepEqual(lines, expected)
  assert.ok(!page.text.includes('hunter2'), 'password values never leave the page')
  assert.ok(!page.text.includes('Ghost') && !page.text.includes('Secret'), 'hidden content is skipped')
  assert.equal(page.refs, 7)
  assert.equal(page.truncated, false)
  const refs = (globalThis as unknown as { __pigAgentRefs: Map<string, Element> }).__pigAgentRefs
  assert.equal(refs.get('e3'), document.getElementById('email'), 'refs resolve to the outlined elements')

  document.body.innerHTML = '<p>Before <span>Shown <b>bold</b><span hidden>SECRET</span><span aria-hidden="true">ARIA_SECRET</span><span style="display:none">CSS_SECRET</span><script>code()</script><style>style()</style></span> after.</p>'
  const filtered = run()
  assert.equal(filtered.text, '- text: Before Shown bold after.', 'inline descendants use the same hidden and script filters without breaking sentences')

  document.body.innerHTML = '<input type="file" aria-label="Visible upload" multiple accept="image/*"><div hidden><span id="secret-label">HIDDEN_SECRET</span><input type="file" aria-label="Hidden upload" aria-labelledby="secret-label"></div><div role="button" id="upload-host">Custom upload</div>'
  const fileInput = document.querySelector('input')!
  Object.defineProperty(fileInput, 'value', { value: 'C:\\fakepath\\SECRET_FILE.txt' })
  const shadow = document.getElementById('upload-host')!.attachShadow({ mode: 'open' })
  shadow.innerHTML = '<input type="file" style="display:none" aria-label="Shadow upload">'
  const uploadPage = run()
  assert.ok(uploadPage.text.includes('button "Visible upload" [ref=e1] [type=file] [multiple] [accept="image/*"]'))
  assert.ok(uploadPage.text.includes('"Hidden upload"') && uploadPage.text.includes('[upload-only]'))
  assert.ok(uploadPage.text.includes('"Shadow upload"'))
  assert.ok(!uploadPage.text.includes('SECRET'), 'file values and unrelated hidden content stay out of upload metadata')
  const uploadRefs = (globalThis as unknown as { __pigAgentRefs: Map<string, Element> }).__pigAgentRefs
  assert.ok([...uploadRefs.values()].includes(shadow.querySelector('input')!))

  document.body.innerHTML = '<div tabindex="0">Focusable menu</div><span onclick="void 0">Inline action</span><div id="handler">Assigned action</div><div role="menuitem">Menu item</div><div role="button">Parent<span>label</span><button>Nested action</button></div><div hidden tabindex="0">Hidden action</div>'
  ;(document.getElementById('handler') as HTMLElement).onclick = () => {}
  const custom = run()
  assert.match(custom.text, /interactive "Focusable menu" \[ref=e1\]/)
  assert.match(custom.text, /interactive "Inline action" \[ref=e2\]/)
  assert.match(custom.text, /interactive "Assigned action" \[ref=e3\]/)
  assert.match(custom.text, /menuitem "Menu item" \[ref=e4\]/)
  assert.match(custom.text, /button "Nested action" \[ref=e6\]/)
  assert.ok(!custom.text.includes('text: label') && !custom.text.includes('Hidden action'))

  document.body.innerHTML = '<p>' + 'visible text '.repeat(100) + '</p>'
  const small = snapshotPage(120)
  assert.equal(small.truncated, true)
  assert.ok(small.text.length <= 160)
  assert.ok(!(globalThis as unknown as { __pigAgentRefs: Map<string, Element> }).__pigAgentRefs.has('e7'), 'a new snapshot replaces old refs')

  // Viewport scoping filters off-screen elements, drops empty unnamed containers, and unwraps single-child unnamed groups.
  document.body.innerHTML = `
    <main id="page">
      <div role="group"><button id="in-view">Visible Action</button></div>
      <section id="off-section"><button id="off-view">Offscreen Action</button></section>
      <ul id="empty-list"><li><span id="off-item">Far away</span></li></ul>
      <div id="drawer" role="region" aria-label="Details"><button id="drawer-btn">Expand</button></div>
    </main>`
  const setBox = (id: string, top: number, height = 40) => {
    const el = document.getElementById(id)!
    el.getBoundingClientRect = () => ({ x: 0, y: top, left: 0, top, right: 200, bottom: top + height, width: 200, height, toJSON() {} })
  }
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 })
  setBox('page', 0, 2000)
  setBox('in-view', 50)
  setBox('off-section', 1400)
  setBox('off-view', 1410)
  setBox('empty-list', 1600)
  setBox('off-item', 1610)
  setBox('drawer', 120, 80)
  setBox('drawer-btn', 130)
  const vp = snapshotPage(10_000, { scope: 'viewport' })
  assert.equal(vp.scope, 'viewport')
  assert.equal(vp.omittedOutsideViewport, true)
  assert.ok(vp.text.includes('button "Visible Action" [ref=e1]'))
  assert.ok(!vp.text.includes('group'), 'unnamed single-child group wrapper is unwrapped')
  assert.ok(!vp.text.includes('Offscreen Action'), 'off-screen controls are omitted in viewport mode')
  assert.ok(!vp.text.includes('- list'), 'empty unnamed containers are pruned')
  const prevRefs = (globalThis as unknown as { __pigAgentRefs: Map<string, Element> }).__pigAgentRefs
  assert.equal(prevRefs.get('e1'), document.getElementById('in-view'))
  // Subtree snapshot expands off-screen selector without clobbering existing refs.
  const sub = snapshotPage(10_000, { selector: '#off-section' })
  assert.equal(sub.scope, 'subtree')
  assert.ok(sub.text.includes('button "Offscreen Action" [ref=e3]'))
  assert.equal(prevRefs.get('e1'), document.getElementById('in-view'), 'subtree snapshot preserves prior refs')
  assert.equal(prevRefs.get('e3'), document.getElementById('off-view'))
  const sameRefSub = snapshotPage(10_000, { ref: 'e2' })
  assert.ok(sameRefSub.text.includes('button "Expand" [ref=e2]'), 'existing element keeps its ref ID')
  assert.throws(() => snapshotPage(10_000, { ref: 'e1', selector: '#page' }), /not both/)
  assert.throws(() => snapshotPage(10_000, { ref: 'e999' }), /stale/)
  await GlobalRegistrator.unregister()
}

if (process.argv[2] === '--snapshot-fixture') {
  await fixture()
} else {
  test('browser agent snapshot outlines roles, names, values and refs without hidden or secret content', async () => {
    const { exitCode: code, stdout, stderr } = await runSelf(import.meta.path, ['--snapshot-fixture'])
    assert.equal(code, 0, stderr || stdout)
  })
}
