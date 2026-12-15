import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  computeTcScale,
  encodeBlueprintItem,
  parseStartupBlueprint,
  projectBlueprintItem,
  workspaceRegionBox
} from '../src/shared/startup-blueprint'
import { runStartupScene } from '../src/main/startup-scene'
import { runSelf } from './helpers/subprocess.ts'

function assignRect(
  el: Element,
  rect: { x: number; y: number; width: number; height: number }
): void {
  const domRect = {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    top: rect.y,
    left: rect.x,
    right: rect.x + rect.width,
    bottom: rect.y + rect.height,
    toJSON: () => rect
  }
  el.getBoundingClientRect = () => domRect as DOMRect
}

async function domFixture(): Promise<void> {
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator')
  GlobalRegistrator.register({ url: 'http://localhost' })
  const { captureStartupBlueprint } = await import('../src/renderer/src/lib/startup-blueprint')

  // 1. Empty Home state in Glass mode ([Sidebar, Kanban | BotOrb], trailing orbs, bottom sidebar orbs)
  document.documentElement.dataset.surfaceStyle = 'glass'
  document.body.innerHTML = `
    <div data-workspace-shell>
      <header data-app-header>
        <div data-header-leading>
          <button aria-label="Sidebar" class="bg-glass-orb-background"></button>
          <button aria-label="Board" data-kanban-toggle class="bg-glass-orb-background"></button>
          <button aria-label="Bot" data-bot-orb-button><span data-bot-orb-shell></span></button>
        </div>
        <div data-header-tabs></div>
        <div data-header-trailing>
          <button aria-label="New" class="bg-glass-orb-background"></button>
          <button aria-label="Right" class="bg-glass-orb-background"></button>
        </div>
      </header>
      <div data-workspace-left-rail>
        <div data-slot="toggle-group">
          <span data-sidebar-mode-pill aria-hidden="true"></span>
        </div>
        <div data-slot="scroll-area-viewport">
          <p id="empty-projects">Add a project to get started</p>
          <div hidden><button id="hidden-chat">Hidden chat</button></div>
        </div>
        <div id="sidebar-footer">
          <button id="btn-settings" class="bg-glass-orb-background"></button>
          <button id="btn-surface" role="switch" class="bg-glass-orb-background"></button>
        </div>
      </div>
      <div data-content-surface>
        <div data-content-inner>
          <div data-slot="empty">
            <svg id="greeting-svg" aria-hidden="true"></svg>
            <p id="greeting-text">Yesterday is history, tomorrow is a mystery.</p>
          </div>
          <div data-tab-reference-target id="home-composer">
            <div data-slot="input-group-addon">
              <button id="model-chip"></button>
              <button id="send-btn"></button>
            </div>
          </div>
        </div>
      </div>
      <div data-workspace-right-rail></div>
    </div>
  `

  assignRect(document.querySelector('[data-workspace-shell]')!, { x: 0, y: 0, width: 1100, height: 760 })
  assignRect(document.querySelector('[data-app-header]')!, { x: 0, y: 0, width: 1100, height: 40 })
  const leadBtns = document.querySelectorAll('[data-header-leading] button')
  assignRect(leadBtns[0]!, { x: 83, y: 9, width: 22, height: 22 })
  assignRect(leadBtns[1]!, { x: 115, y: 9, width: 22, height: 22 })
  assignRect(leadBtns[2]!, { x: 157, y: 6, width: 28, height: 28 })
  const trailBtns = document.querySelectorAll('[data-header-trailing] button')
  assignRect(trailBtns[0]!, { x: 1031, y: 9, width: 22, height: 22 })
  assignRect(trailBtns[1]!, { x: 1063, y: 9, width: 22, height: 22 })

  assignRect(document.querySelector('[data-workspace-left-rail]')!, { x: 0, y: 40, width: 248, height: 720 })
  assignRect(document.querySelector('[data-slot="toggle-group"]')!, { x: 12, y: 48, width: 156, height: 30 })
  assignRect(document.querySelector('[data-sidebar-mode-pill]')!, { x: 14, y: 50, width: 84, height: 26 })
  assignRect(document.querySelector('[data-slot="scroll-area-viewport"]')!, { x: 0, y: 82, width: 248, height: 600 })
  assignRect(document.querySelector('#empty-projects')!, { x: 16, y: 92, width: 152, height: 18 })
  assignRect(document.querySelector('#hidden-chat')!, { x: 16, y: 120, width: 140, height: 24 })
  assignRect(document.querySelector('#btn-settings')!, { x: 15, y: 727, width: 22, height: 22 })
  assignRect(document.querySelector('#btn-surface')!, { x: 219, y: 727, width: 22, height: 22 })

  assignRect(document.querySelector('[data-content-inner]')!, { x: 256, y: 48, width: 836, height: 704 })
  assignRect(document.querySelector('[data-slot="empty"]')!, { x: 256, y: 48, width: 836, height: 310 })
  assignRect(document.querySelector('#greeting-svg')!, { x: 650, y: 170, width: 48, height: 48 })
  assignRect(document.querySelector('#greeting-text')!, { x: 480, y: 242, width: 388, height: 24 })
  assignRect(document.querySelector('#home-composer')!, { x: 384, y: 360, width: 580, height: 112 })
  assignRect(document.querySelector('[data-slot="input-group-addon"]')!, { x: 384, y: 436, width: 580, height: 36 })
  assignRect(document.querySelector('#model-chip')!, { x: 396, y: 442, width: 118, height: 22 })
  assignRect(document.querySelector('#send-btn')!, { x: 928, y: 440, width: 26, height: 26 })

  const bp = captureStartupBlueprint(document, { leftOpen: true, rightOpen: false })
  assert.ok(bp, 'captures a valid blueprint for the settled empty home workspace')
  const headerLeadingItems = bp.items.filter((it) => it.region === 0 && it.anchor === 'tl')
  assert.equal(headerLeadingItems.length, 3, 'captures sidebar, kanban, and Bot orb in leading header')
  assert.equal(headerLeadingItems[0]!.kind, 'pill', 'captures sidebar button as circular glass orb in Glass mode')
  assert.equal(headerLeadingItems[1]!.kind, 'pill', 'captures kanban button as circular glass orb, never misclassified as Bot orb')
  assert.equal(headerLeadingItems[2]!.kind, 'orb', 'captures data-bot-orb-button as the Bot orb at slot 3')
  assert.equal(headerLeadingItems[2]!.w, 24, 'captures Glass Bot crystal orb at 24px')
  const headerTrailingItems = bp.items.filter((it) => it.region === 0 && it.anchor === 'tr')
  assert.ok(headerTrailingItems.every((it) => it.kind === 'pill' && it.w === 22 && it.r === 11), 'captures trailing Glass header orbs as 22px circles')
  const footerItems = bp.items.filter((it) => it.region === 1 && it.anchor === 'bl')
  assert.ok(footerItems.every((it) => it.kind === 'pill' && it.w === 22 && it.r === 11), 'captures Glass footer buttons as 22px circles')

  // In Solid mode, icon buttons revert to 15px ghosts and Bot orb to 18px while the surface switch stays a 22px pill
  document.documentElement.dataset.surfaceStyle = 'solid'
  assignRect(leadBtns[0]!, { x: 80, y: 6, width: 28, height: 28 })
  assignRect(leadBtns[1]!, { x: 112, y: 6, width: 28, height: 28 })
  assignRect(trailBtns[0]!, { x: 1028, y: 6, width: 28, height: 28 })
  assignRect(trailBtns[1]!, { x: 1060, y: 6, width: 28, height: 28 })
  assignRect(document.querySelector('#btn-settings')!, { x: 12, y: 724, width: 28, height: 28 })
  const solidBp = captureStartupBlueprint(document, { leftOpen: true, rightOpen: false })!
  const solidLeading = solidBp.items.filter((it) => it.region === 0 && it.anchor === 'tl')
  assert.equal(solidLeading[0]!.kind, 'ghost')
  assert.equal(solidLeading[1]!.kind, 'ghost')
  assert.equal(solidLeading[2]!.kind, 'orb')
  assert.equal(solidLeading[2]!.w, 18, 'Solid Bot orb stays 18px without crystal shell')
  const solidFooter = solidBp.items.filter((it) => it.region === 1 && it.anchor === 'bl')
  assert.equal(solidFooter[0]!.kind, 'ghost', 'Solid settings button captures as flat ghost')
  assert.equal(solidFooter[1]!.kind, 'pill', 'Solid surface style switch stays circular pill')
  assert.equal(bp.leftOpen, true)
  assert.equal(bp.rightOpen, false)
  assert.equal(
    bp.items.some((it) => it.region === 0 && it.anchor === 'tc'),
    false,
    'does not invent a centered TabBar when zero tabs are open'
  )
  const leftBars = bp.items.filter((it) => it.region === 1 && it.kind === 'bar')
  assert.equal(leftBars.length, 1, 'captures only the visible empty-project line and ignores hidden Activity tabs')
  assert.equal(
    bp.items.some((it) => it.region === 1 && it.kind === 'pill'),
    true,
    'captures the active sidebar mode pill despite aria-hidden="true"'
  )
  assert.equal(
    bp.items.some((it) => it.region === 2 && it.kind === 'ghost'),
    true,
    'captures the greeting SVG emblem despite aria-hidden="true"'
  )

  const composerCapsule = bp.items.find((it) => it.region === 2 && it.kind === 'capsule')
  assert.ok(composerCapsule, 'captures the centered home composer capsule')
  assert.equal(composerCapsule.anchor, 'cc', 'uses center-column proportional anchor for centered composer')

  // Verify 1:1 round-trip projection at identical window dimensions (1100 x 760)
  const centerBox = workspaceRegionBox(2, 1100, 760, bp.leftOpen, bp.rightOpen)
  const projectedComposer = projectBlueprintItem(composerCapsule, centerBox, bp.refCardW)
  assert.ok(Math.abs(projectedComposer.x - 384) <= 1, `expected composer x ~384, got ${projectedComposer.x}`)
  assert.ok(Math.abs(projectedComposer.y - 360) <= 1, `expected composer y ~360, got ${projectedComposer.y}`)
  assert.equal(projectedComposer.w, 580)
  assert.equal(projectedComposer.h, 112)

  // 2. Hidden shell (e.g. BotPage covering workspace) never overwrites the workspace blueprint
  document.querySelector('[data-workspace-shell]')!.setAttribute('hidden', '')
  assert.equal(captureStartupBlueprint(document, { leftOpen: true, rightOpen: false }), null)

  // 3. Full-window Kanban Board view (no permanent left/right rails)
  document.body.innerHTML = `
    <div data-workspace-shell class="hidden" aria-hidden="true"></div>
    <div data-kanban-page>
      <header data-kanban-header>
        <div data-header-leading>
          <button aria-label="Back to workspace" class="bg-glass-orb-background"></button>
          <button aria-label="Filter issues" class="bg-glass-orb-background"></button>
          <button aria-label="Bot" data-bot-orb-button><span data-bot-orb-shell></span></button>
        </div>
        <div data-header-trailing>
          <button aria-label="Search"></button>
          <button aria-label="View"></button>
          <button aria-label="New"></button>
        </div>
      </header>
      <div data-content-surface>
        <div data-kanban-stage data-content-inner>
          <div id="col-todo" data-kanban-column="todo">
            <div id="col-todo-hdr"><svg></svg><span id="col-todo-title">Todo</span></div>
            <div id="card-1" data-kanban-card="1">Fix shortcut focus</div>
            <div id="card-2" data-kanban-card="2">Custom models GUI</div>
          </div>
          <div id="col-doing" data-kanban-column="in_progress">
            <div id="col-doing-hdr"><svg></svg><span id="col-doing-title">In progress</span></div>
            <div id="card-3" data-kanban-card="3">Kanban startup skeleton</div>
          </div>
          <button id="col-hidden" data-kanban-hidden-column="canceled">Canceled</button>
          <div class="hidden">
            <div data-tab-reference-target id="hidden-composer"></div>
          </div>
        </div>
      </div>
    </div>
  `
  assignRect(document.querySelector('[data-kanban-page]')!, { x: 0, y: 0, width: 1200, height: 760 })
  assignRect(document.querySelector('[data-kanban-header]')!, { x: 0, y: 0, width: 1200, height: 40 })
  assignRect(document.querySelector('[data-content-inner]')!, { x: 8, y: 40, width: 1184, height: 712 })
  assignRect(document.querySelector('#col-todo')!, { x: 20, y: 52, width: 288, height: 680 })
  assignRect(document.querySelector('#col-todo-title')!, { x: 50, y: 64, width: 42, height: 16 })
  assignRect(document.querySelector('#card-1')!, { x: 28, y: 96, width: 272, height: 84 })
  assignRect(document.querySelector('#card-2')!, { x: 28, y: 188, width: 272, height: 76 })
  assignRect(document.querySelector('#col-doing')!, { x: 320, y: 52, width: 288, height: 680 })
  assignRect(document.querySelector('#col-doing-title')!, { x: 350, y: 64, width: 78, height: 16 })
  assignRect(document.querySelector('#card-3')!, { x: 328, y: 96, width: 272, height: 92 })
  assignRect(document.querySelector('#col-hidden')!, { x: 640, y: 76, width: 200, height: 36 })
  assignRect(document.querySelector('#hidden-composer')!, { x: 380, y: 600, width: 580, height: 112 })

  const kanbanBp = captureStartupBlueprint(document, { leftOpen: true, rightOpen: false })
  assert.ok(kanbanBp, 'captures full-window Kanban board blueprint')
  assert.equal(kanbanBp.leftOpen, false, 'Kanban blueprint never reserves a left sidebar')
  assert.equal(kanbanBp.rightOpen, false, 'Kanban blueprint never reserves a right sidebar')
  const kanbanCenterCapsules = kanbanBp.items.filter((it) => it.region === 2 && it.kind === 'capsule')
  assert.equal(kanbanCenterCapsules.length, 3, 'captures 2 visible swimlane columns + 1 collapsed hidden-column pill')
  const kanbanCards = kanbanBp.items.filter((it) => it.region === 2 && it.kind === 'pill')
  assert.equal(kanbanCards.length, 3, 'captures all 3 issue cards across parallel columns')
  assert.equal(kanbanBp.items.filter((it) => it.region === 1).length, 0, 'captures no left-rail items for Kanban')

  // 4. Greeting <img> (<PigIcon>), space switcher footer buttons, and inline-merged project row labels
  document.documentElement.dataset.surfaceStyle = 'solid'
  document.body.innerHTML = `
    <div data-workspace-shell>
      <header data-app-header>
        <div data-header-leading></div>
        <div data-header-tabs>
          <div data-tab-strip="true">
            <div data-session-tab-list>
              <div id="tab-1" data-session-tab="true" data-tab-active="true">Chat</div>
              <div id="tab-2" data-session-tab="true">Browser</div>
            </div>
          </div>
        </div>
        <div data-header-trailing></div>
      </header>
      <div data-workspace-left-rail>
        <div data-slot="scroll-area-viewport">
          <button id="proj-row"><span id="proj-avatar">P</span><span id="proj-name">raycast-extensions</span></button>
        </div>
        <div id="sidebar-footer">
          <button id="footer-settings"></button>
          <button id="footer-space" data-space-id="default"></button>
          <button id="footer-space-create" data-space-create=""></button>
          <button id="footer-surface" role="switch" class="bg-glass-orb-background"></button>
        </div>
      </div>
      <div data-content-surface>
        <div data-content-inner>
          <div data-slot="empty">
            <img id="greeting-img" alt="Pig" />
            <p id="greeting-quote">Yesterday is history.</p>
          </div>
          <div data-tab-reference-target id="img-home-composer"></div>
        </div>
      </div>
      <div data-workspace-right-rail></div>
    </div>
  `
  assignRect(document.querySelector('[data-workspace-shell]')!, { x: 0, y: 0, width: 1420, height: 936 })
  assignRect(document.querySelector('[data-app-header]')!, { x: 0, y: 0, width: 1420, height: 40 })
  assignRect(document.querySelector('[data-tab-strip="true"]')!, { x: 484, y: 4, width: 452, height: 32 })
  assignRect(document.querySelector('#tab-1')!, { x: 486, y: 6, width: 224, height: 28 })
  assignRect(document.querySelector('#tab-2')!, { x: 710, y: 6, width: 224, height: 28 })
  assignRect(document.querySelector('[data-workspace-left-rail]')!, { x: 0, y: 40, width: 248, height: 896 })
  assignRect(document.querySelector('[data-slot="scroll-area-viewport"]')!, { x: 0, y: 48, width: 248, height: 780 })
  assignRect(document.querySelector('#proj-row')!, { x: 12, y: 50, width: 224, height: 28 })
  // Simulate Chromium Range.getClientRects returning avatar + project name on the same visual line
  const origCreateRange = document.createRange.bind(document)
  document.createRange = () => {
    const range = origCreateRange()
    const origSelect = range.selectNodeContents.bind(range)
    let selected: Node | null = null
    range.selectNodeContents = (node: Node) => {
      selected = node
      origSelect(node)
    }
    range.getClientRects = () => {
      if (selected === document.querySelector('#proj-row')) {
        return [
          { x: 17, y: 54, width: 20, height: 20, top: 54, left: 17, right: 37, bottom: 74, toJSON: () => ({}) },
          { x: 43, y: 57, width: 108, height: 14, top: 57, left: 43, right: 151, bottom: 71, toJSON: () => ({}) }
        ] as unknown as DOMRectList
      }
      return [] as unknown as DOMRectList
    }
    return range
  }
  assignRect(document.querySelector('#footer-settings')!, { x: 12, y: 900, width: 28, height: 28 })
  assignRect(document.querySelector('#footer-space')!, { x: 85, y: 904, width: 20, height: 20 })
  assignRect(document.querySelector('#footer-space-create')!, { x: 181, y: 904, width: 20, height: 20 })
  assignRect(document.querySelector('#footer-surface')!, { x: 219, y: 903, width: 22, height: 22 })
  assignRect(document.querySelector('[data-content-inner]')!, { x: 256, y: 48, width: 1156, height: 880 })
  assignRect(document.querySelector('[data-slot="empty"]')!, { x: 256, y: 48, width: 1156, height: 340 })
  assignRect(document.querySelector('#greeting-img')!, { x: 810, y: 200, width: 48, height: 48 })
  assignRect(document.querySelector('#greeting-quote')!, { x: 640, y: 270, width: 380, height: 24 })
  assignRect(document.querySelector('#img-home-composer')!, { x: 450, y: 420, width: 768, height: 128 })

  const imgHomeBp = captureStartupBlueprint(document, { leftOpen: true, rightOpen: false })!
  document.createRange = origCreateRange
  assert.ok(imgHomeBp)
  const tabItems = imgHomeBp.items.filter((it) => it.region === 0 && it.anchor === 'tc')
  assert.equal(tabItems.some((it) => it.kind === 'capsule'), true, 'captures tab strip capsule')
  assert.equal(tabItems.some((it) => it.kind === 'pill'), true, 'captures active tab pill')
  assert.equal(tabItems.some((it) => it.kind === 'bar'), true, 'captures inactive data-session-tab as bar')
  const projBars = imgHomeBp.items.filter((it) => it.region === 1 && it.kind === 'bar')
  assert.equal(projBars.length, 1)
  assert.ok(projBars[0]!.w >= 130, `expected merged avatar + label width >= 130, got ${projBars[0]!.w}`)
  const footerPills = imgHomeBp.items.filter((it) => it.region === 1 && it.anchor === 'bl' && it.kind === 'pill')
  assert.equal(footerPills.length, 1, 'only the surface switch renders as a bright pill, never space-create at x=181')
  assert.ok(
    imgHomeBp.items.some((it) => it.region === 2 && it.kind === 'ghost' && it.anchor === 'cc'),
    'captures <img> PigIcon greeting emblem'
  )

  // 5. Split-pane layout (Chat left + Browser right, plus a hidden retained pane that must be ignored)
  document.body.innerHTML = `
    <div data-workspace-shell>
      <header data-app-header>
        <div data-header-leading></div>
        <div data-header-tabs></div>
        <div data-header-trailing></div>
      </header>
      <div data-workspace-left-rail></div>
      <div data-content-surface>
        <div data-content-inner>
          <div id="pane-left" data-pane-frame data-split-pane="true">
            <div id="pane-left-hdr" data-pane-header="true"><span id="pane-left-title">Chat</span></div>
            <div id="pane-left-scroll" data-slot="message-scroller-viewport">
              <div id="pane-left-bubble" data-slot="bubble-content">hello</div>
            </div>
            <div id="pane-left-composer" data-tab-reference-target>
              <div id="pane-left-addon" data-slot="input-group-addon">
                <button id="pane-left-model"></button>
                <button id="pane-left-send"></button>
              </div>
            </div>
          </div>
          <div id="pane-right" data-pane-frame data-split-pane="true">
            <div id="pane-right-hdr" data-pane-header="true"><span id="pane-right-title">Browser</span></div>
            <section>
              <form id="browser-toolbar">
                <button id="browser-back"></button>
                <button id="browser-fwd"></button>
                <input id="browser-url" />
                <button id="browser-inspect"></button>
              </form>
            </section>
          </div>
          <div id="pane-retained" data-pane-frame data-split-pane="true" data-pane-retained="true" class="hidden">
            <div data-tab-reference-target id="retained-composer"></div>
          </div>
        </div>
      </div>
      <div data-workspace-right-rail></div>
    </div>
  `
  assignRect(document.querySelector('[data-workspace-shell]')!, { x: 0, y: 0, width: 1420, height: 936 })
  assignRect(document.querySelector('[data-app-header]')!, { x: 0, y: 0, width: 1420, height: 40 })
  assignRect(document.querySelector('[data-workspace-left-rail]')!, { x: 0, y: 40, width: 248, height: 896 })
  assignRect(document.querySelector('[data-content-inner]')!, { x: 256, y: 48, width: 1156, height: 880 })
  assignRect(document.querySelector('#pane-left')!, { x: 264, y: 56, width: 566, height: 864 })
  assignRect(document.querySelector('#pane-left-hdr')!, { x: 264, y: 56, width: 566, height: 28 })
  assignRect(document.querySelector('#pane-left-title')!, { x: 288, y: 63, width: 42, height: 14 })
  assignRect(document.querySelector('#pane-left-scroll')!, { x: 264, y: 84, width: 566, height: 688 })
  assignRect(document.querySelector('#pane-left-bubble')!, { x: 640, y: 120, width: 160, height: 42 })
  assignRect(document.querySelector('#pane-left-composer')!, { x: 296, y: 778, width: 502, height: 128 })
  assignRect(document.querySelector('#pane-left-addon')!, { x: 296, y: 866, width: 502, height: 36 })
  assignRect(document.querySelector('#pane-left-model')!, { x: 308, y: 874, width: 120, height: 22 })
  assignRect(document.querySelector('#pane-left-send')!, { x: 762, y: 872, width: 24, height: 24 })
  assignRect(document.querySelector('#pane-right')!, { x: 838, y: 56, width: 566, height: 864 })
  assignRect(document.querySelector('#pane-right-hdr')!, { x: 838, y: 56, width: 566, height: 28 })
  assignRect(document.querySelector('#pane-right-title')!, { x: 862, y: 63, width: 56, height: 14 })
  assignRect(document.querySelector('#browser-toolbar')!, { x: 838, y: 84, width: 566, height: 40 })
  assignRect(document.querySelector('#browser-back')!, { x: 846, y: 90, width: 28, height: 28 })
  assignRect(document.querySelector('#browser-fwd')!, { x: 876, y: 90, width: 28, height: 28 })
  assignRect(document.querySelector('#browser-url')!, { x: 912, y: 90, width: 440, height: 28 })
  assignRect(document.querySelector('#browser-inspect')!, { x: 1362, y: 90, width: 28, height: 28 })
  assignRect(document.querySelector('#pane-retained')!, { x: 264, y: 56, width: 566, height: 864 })
  assignRect(document.querySelector('#retained-composer')!, { x: 296, y: 778, width: 502, height: 128 })

  const splitBp = captureStartupBlueprint(document, { leftOpen: true, rightOpen: false })!
  assert.ok(splitBp)
  const centerItems = splitBp.items.filter((it) => it.region === 2)
  assert.ok(centerItems.every((it) => it.anchor === 'box'), 'all split-pane items use proportional box anchor')
  const rightHalfItems = centerItems.filter((it) => it.a >= 0.49)
  assert.ok(
    rightHalfItems.some((it) => it.kind === 'capsule' && it.w > 0.4 && it.h > 0.8),
    'captures right split pane outer frame'
  )
  assert.ok(
    rightHalfItems.some((it) => it.kind === 'pill'),
    'captures right Browser pane address pill instead of leaving the right half blank'
  )
  const splitOrbs = centerItems.filter((it) => it.kind === 'orb')
  assert.equal(splitOrbs.length, 1, 'ignores hidden retained chat pane composer')

  // 6. Vertical split (Chat top + Terminal bottom): captures Terminal pane frame + line stubs
  document.body.innerHTML = `
    <div data-workspace-shell>
      <header data-app-header>
        <div data-header-leading></div>
        <div data-header-tabs></div>
        <div data-header-trailing></div>
      </header>
      <div data-workspace-left-rail></div>
      <div data-content-surface>
        <div data-content-inner>
          <div id="pane-top" data-pane-frame data-split-pane="true">
            <div id="pane-top-hdr" data-pane-header="true"><span>Chat</span></div>
            <div id="pane-top-empty" data-slot="empty">
              <img id="pane-top-img" alt="Pig" />
              <p id="pane-top-quote">Ready</p>
            </div>
            <div id="pane-top-comp" data-tab-reference-target></div>
          </div>
          <div id="pane-bot" data-pane-frame data-split-pane="true">
            <div id="pane-bot-hdr" data-pane-header="true"><span>Terminal</span></div>
            <div id="pane-bot-term" data-terminal-panel></div>
          </div>
        </div>
      </div>
      <div data-workspace-right-rail></div>
    </div>
  `
  assignRect(document.querySelector('[data-workspace-shell]')!, { x: 0, y: 0, width: 1420, height: 936 })
  assignRect(document.querySelector('[data-app-header]')!, { x: 0, y: 0, width: 1420, height: 40 })
  assignRect(document.querySelector('[data-workspace-left-rail]')!, { x: 0, y: 40, width: 248, height: 896 })
  assignRect(document.querySelector('[data-content-inner]')!, { x: 256, y: 48, width: 1156, height: 880 })
  assignRect(document.querySelector('#pane-top')!, { x: 264, y: 56, width: 1140, height: 640 })
  assignRect(document.querySelector('#pane-top-hdr')!, { x: 264, y: 56, width: 1140, height: 28 })
  assignRect(document.querySelector('#pane-top-empty')!, { x: 264, y: 84, width: 1140, height: 340 })
  assignRect(document.querySelector('#pane-top-img')!, { x: 810, y: 200, width: 48, height: 48 })
  assignRect(document.querySelector('#pane-top-quote')!, { x: 760, y: 270, width: 148, height: 20 })
  assignRect(document.querySelector('#pane-top-comp')!, { x: 450, y: 550, width: 768, height: 128 })
  assignRect(document.querySelector('#pane-bot')!, { x: 264, y: 704, width: 1140, height: 216 })
  assignRect(document.querySelector('#pane-bot-hdr')!, { x: 264, y: 704, width: 1140, height: 28 })
  assignRect(document.querySelector('#pane-bot-term')!, { x: 264, y: 732, width: 1140, height: 188 })

  const vSplitBp = captureStartupBlueprint(document, { leftOpen: true, rightOpen: false })!
  assert.ok(vSplitBp)
  assert.ok(
    vSplitBp.items.some((it) => it.region === 2 && it.kind === 'ghost' && it.b < 0.5),
    'captures empty chat greeting emblem inside top split pane'
  )
  const bottomPaneBars = vSplitBp.items.filter((it) => it.region === 2 && it.kind === 'bar' && it.b > 0.78)
  assert.ok(bottomPaneBars.length >= 3, 'captures Terminal line stubs inside bottom split pane')

  // 7. 5-pane split including a Markdown file pane + image file preview pane
  document.body.innerHTML = `
    <div data-workspace-shell>
      <header data-app-header>
        <div data-header-leading></div>
        <div data-header-tabs></div>
        <div data-header-trailing></div>
      </header>
      <div data-workspace-left-rail></div>
      <div data-content-surface>
        <div data-content-inner>
          <div id="p1" data-pane-frame data-split-pane="true">
            <div id="p1-hdr" data-pane-header="true"><span>Chat</span></div>
            <div id="p1-comp" data-tab-reference-target></div>
          </div>
          <div id="p2" data-pane-frame data-split-pane="true">
            <div id="p2-hdr" data-pane-header="true"><span>Terminal</span></div>
            <div id="p2-term" data-terminal-panel></div>
          </div>
          <div id="p3" data-pane-frame data-split-pane="true">
            <div id="p3-hdr" data-pane-header="true"><span>Changes</span></div>
            <diffs-container></diffs-container>
          </div>
          <div id="p4" data-pane-frame data-split-pane="true">
            <div id="p4-hdr" data-pane-header="true"><span>Browser</span></div>
            <form id="p4-form"><input id="p4-url" /></form>
          </div>
          <div id="p5" data-pane-frame data-split-pane="true">
            <div id="p5-hdr" data-pane-header="true"><span>README.md</span></div>
            <header id="p5-file-hdr"><span>README.md</span></header>
            <div id="p5-md" data-markdown-preview>
              <img id="p5-logo" alt="Pig" />
              <h1 id="p5-h1">Pig</h1>
              <p id="p5-p1">Personal AI Agent desktop workbench.</p>
            </div>
          </div>
        </div>
      </div>
      <div data-workspace-right-rail></div>
    </div>
  `
  assignRect(document.querySelector('[data-workspace-shell]')!, { x: 0, y: 0, width: 1200, height: 900 })
  assignRect(document.querySelector('[data-app-header]')!, { x: 0, y: 0, width: 1200, height: 40 })
  assignRect(document.querySelector('[data-workspace-left-rail]')!, { x: 0, y: 40, width: 248, height: 860 })
  assignRect(document.querySelector('[data-content-inner]')!, { x: 256, y: 48, width: 936, height: 844 })
  assignRect(document.querySelector('#p1')!, { x: 264, y: 56, width: 450, height: 400 })
  assignRect(document.querySelector('#p1-hdr')!, { x: 264, y: 56, width: 450, height: 28 })
  assignRect(document.querySelector('#p1-comp')!, { x: 284, y: 340, width: 410, height: 100 })
  assignRect(document.querySelector('#p2')!, { x: 722, y: 56, width: 220, height: 400 })
  assignRect(document.querySelector('#p2-hdr')!, { x: 722, y: 56, width: 220, height: 28 })
  assignRect(document.querySelector('#p2-term')!, { x: 722, y: 84, width: 220, height: 372 })
  assignRect(document.querySelector('#p3')!, { x: 950, y: 56, width: 234, height: 400 })
  assignRect(document.querySelector('#p3-hdr')!, { x: 950, y: 56, width: 234, height: 28 })
  assignRect(document.querySelector('#p4')!, { x: 264, y: 464, width: 450, height: 420 })
  assignRect(document.querySelector('#p4-hdr')!, { x: 264, y: 464, width: 450, height: 28 })
  assignRect(document.querySelector('#p4-form')!, { x: 264, y: 492, width: 450, height: 36 })
  assignRect(document.querySelector('#p4-url')!, { x: 310, y: 496, width: 320, height: 28 })
  assignRect(document.querySelector('#p5')!, { x: 722, y: 464, width: 462, height: 420 })
  assignRect(document.querySelector('#p5-hdr')!, { x: 722, y: 464, width: 462, height: 28 })
  assignRect(document.querySelector('#p5-file-hdr')!, { x: 722, y: 492, width: 462, height: 36 })
  assignRect(document.querySelector('#p5-md')!, { x: 722, y: 528, width: 462, height: 356 })
  assignRect(document.querySelector('#p5-logo')!, { x: 905, y: 550, width: 96, height: 96 })
  assignRect(document.querySelector('#p5-h1')!, { x: 920, y: 662, width: 66, height: 26 })
  assignRect(document.querySelector('#p5-p1')!, { x: 750, y: 704, width: 360, height: 18 })

  const fivePaneBp = captureStartupBlueprint(document, { leftOpen: true, rightOpen: false })!
  assert.ok(fivePaneBp)
  const fifthPaneItems = fivePaneBp.items.filter((it) => it.region === 2 && it.a >= 0.48 && it.b >= 0.48)
  assert.ok(
    fifthPaneItems.some((it) => it.kind === 'capsule' && it.w > 0.4 && it.h > 0.4),
    'captures the 5th split pane outer frame instead of slicing at 4 panes'
  )
  assert.ok(
    fifthPaneItems.some((it) => it.kind === 'ghost'),
    'captures square Markdown preview logo inside the 5th file pane'
  )
  assert.ok(
    fifthPaneItems.filter((it) => it.kind === 'bar').length >= 3,
    'captures Markdown file pane header and heading/body lines'
  )

  // External CLI agent chat (uses `data-startup-composer` instead of Pi's `data-tab-reference-target`)
  document.body.innerHTML = `
    <div data-workspace-shell>
      <header data-app-header></header>
      <div data-workspace-left-rail></div>
      <div data-content-surface>
        <div data-content-inner>
          <div data-slot="message-scroller-viewport" id="ext-scroller">
            <div data-slot="bubble-content" id="ext-user">Hello agy</div>
            <div data-slot="message-content"><p id="ext-reply">Ready to help.</p></div>
          </div>
          <div data-startup-composer id="ext-composer">
            <div data-slot="input-group-addon">
              <button id="ext-model"></button>
              <button id="ext-send"></button>
            </div>
          </div>
        </div>
      </div>
      <div data-workspace-right-rail></div>
    </div>
  `
  assignRect(document.querySelector('[data-workspace-shell]')!, { x: 0, y: 0, width: 1100, height: 760 })
  assignRect(document.querySelector('[data-content-inner]')!, { x: 256, y: 48, width: 836, height: 704 })
  assignRect(document.querySelector('#ext-scroller')!, { x: 256, y: 48, width: 836, height: 576 })
  assignRect(document.querySelector('#ext-user')!, { x: 760, y: 96, width: 180, height: 34 })
  assignRect(document.querySelector('#ext-reply')!, { x: 320, y: 156, width: 320, height: 20 })
  assignRect(document.querySelector('#ext-composer')!, { x: 314, y: 632, width: 720, height: 104 })
  assignRect(document.querySelector('[data-slot="input-group-addon"]')!, { x: 314, y: 700, width: 720, height: 36 })
  assignRect(document.querySelector('#ext-model')!, { x: 326, y: 706, width: 120, height: 22 })
  assignRect(document.querySelector('#ext-send')!, { x: 998, y: 705, width: 24, height: 24 })

  const extBp = captureStartupBlueprint(document, { leftOpen: true, rightOpen: false })
  assert.ok(extBp, 'captures startup blueprint for external agent chat')
  const extCenter = extBp.items.filter((it) => it.region === 2)
  assert.ok(
    extCenter.some((it) => it.kind === 'capsule' && it.anchor === 'cb' && it.w >= 700),
    'captures bottom ComposerSurface capsule for external agent sessions'
  )
  assert.ok(
    extCenter.some((it) => it.kind === 'orb' && it.anchor === 'cb'),
    'captures send button orb inside external agent composer'
  )
  assert.ok(
    extCenter.some((it) => it.kind === 'capsule' && it.w === 180),
    'captures external agent transcript bubble alongside the composer'
  )
}

if (process.argv[2] === '--dom-fixture') {
  await domFixture()
  process.exit(0)
}

test('startup blueprint: captures exact home geometry and ignores hidden elements', async () => {
  const { exitCode, stdout, stderr } = await runSelf(import.meta.path, ['--dom-fixture'], { timeoutMs: 10_000 })
  assert.equal(exitCode, 0, stderr || stdout)
})

test('startup blueprint: anchor projection adapts cleanly when reopening at 1100x760 after maximizing', () => {
  // Simulate capturing a bottom composer and trailing header button on a 1600x960 maximized window
  const header1600 = workspaceRegionBox(0, 1600, 960, true, true)
  const trailingIcon = encodeBlueprintItem({ x: 1564, y: 12, w: 15, h: 15 }, header1600, 0, 'ghost', 'tr', 4.5)
  const header1100 = workspaceRegionBox(0, 1100, 760, true, true)
  const projectedTrailing = projectBlueprintItem(trailingIcon, header1100, 1084)
  assert.equal(projectedTrailing.x, 1064, 'top-right icon stays 21px from the right edge of the 1100px window')

  const card1600 = workspaceRegionBox(2, 1600, 960, true, false)
  const bottomComposer = encodeBlueprintItem(
    { x: card1600.x + (card1600.w - 720) * 0.5, y: card1600.y + card1600.h - 126, w: 720, h: 112 },
    card1600,
    2,
    'capsule',
    'cb',
    16
  )
  const card1100 = workspaceRegionBox(2, 1100, 760, true, false)
  const projectedBottom = projectBlueprintItem(bottomComposer, card1100, card1600.w)
  assert.equal(
    Math.round((card1100.y + card1100.h) - (projectedBottom.y + projectedBottom.h)),
    14,
    'bottom composer stays pinned 14px above the bottom of the resized card'
  )
})

test('startup blueprint: narrow window scales header tab strip and active pill together without overflow', () => {
  const header1420 = workspaceRegionBox(0, 1420, 936, true, false)
  const stripCapsule = encodeBlueprintItem({ x: 484, y: 4, w: 452, h: 32 }, header1420, 0, 'capsule', 'tc', 16)
  const activeTabPill = encodeBlueprintItem({ x: 486, y: 6, w: 224, h: 28 }, header1420, 0, 'pill', 'tc', 14)
  const inactiveTabBar = encodeBlueprintItem({ x: 764, y: 16, w: 96, h: 8 }, header1420, 0, 'bar', 'tc', 4)
  const headerItems = [stripCapsule, activeTabPill, inactiveTabBar]

  const header847 = workspaceRegionBox(0, 847, 936, true, false)
  const tcScale = computeTcScale(headerItems, 0, header847.w)
  const projStrip = projectBlueprintItem(stripCapsule, header847, 1156, tcScale)
  const projActive = projectBlueprintItem(activeTabPill, header847, 1156, tcScale)
  const projInactive = projectBlueprintItem(inactiveTabBar, header847, 1156, tcScale)

  assert.ok(projActive.x >= projStrip.x, `active tab (${projActive.x}) must not protrude left of strip (${projStrip.x})`)
  assert.ok(
    projActive.x + projActive.w <= projStrip.x + projStrip.w + 0.1,
    'active tab must stay inside tab strip right edge'
  )
  assert.ok(projInactive.x >= projStrip.x && projInactive.x + projInactive.w <= projStrip.x + projStrip.w + 0.1)
})

test('startup blueprint: box-anchored orbs and emblems stay circular/square across aspect changes', () => {
  const card1156 = workspaceRegionBox(2, 1420, 936, true, false)
  const sendOrb = encodeBlueprintItem({ x: 762, y: 872, w: 24, h: 24 }, card1156, 2, 'orb', 'box', 12)
  const emblem = encodeBlueprintItem({ x: 500, y: 200, w: 48, h: 48 }, card1156, 2, 'ghost', 'box', 10)

  const card583 = workspaceRegionBox(2, 847, 936, true, false)
  const projNarrowOrb = projectBlueprintItem(sendOrb, card583, card1156.w)
  assert.equal(projNarrowOrb.w, projNarrowOrb.h, 'send orb stays circular on narrow window')
  assert.equal(projNarrowOrb.w, 24, 'send orb keeps natural 24px size on narrow window')
  const expectedRight = card583.x + (sendOrb.a + sendOrb.w) * card583.w
  assert.ok(Math.abs((projNarrowOrb.x + projNarrowOrb.w) - expectedRight) <= 0.1, 'send orb stays right-aligned inside composer')

  const card1800 = workspaceRegionBox(2, 2064, 936, true, false)
  const projWideOrb = projectBlueprintItem(sendOrb, card1800, card1156.w)
  assert.equal(projWideOrb.w, projWideOrb.h, 'send orb stays circular on wide window')
  assert.equal(projWideOrb.w, 24, 'send orb does not bloat horizontally on wide window')

  const projEmblem = projectBlueprintItem(emblem, card583, card1156.w)
  assert.equal(projEmblem.w, projEmblem.h, 'greeting emblem stays square on narrow split pane')
})

test('startup scene: serialized runStartupScene projects narrow tab pill inside strip and circular orb', () => {
  const header1420 = workspaceRegionBox(0, 1420, 936, true, false)
  const card1156 = workspaceRegionBox(2, 1420, 936, true, false)
  const drawnRects: Array<{ x: number; y: number; w: number; h: number }> = []

  class FakePath2D {
    rect?: { x: number; y: number; w: number; h: number }
    roundRect(x: number, y: number, w: number, h: number) {
      this.rect = { x, y, w, h }
    }
  }
  const noop = () => {}
  const fakeGrad = { addColorStop: noop }
  const fakeCtx = {
    setTransform: noop,
    clearRect: noop,
    save: noop,
    restore: noop,
    fillRect: noop,
    clip: noop,
    beginPath: noop,
    arc: noop,
    setLineDash: noop,
    createLinearGradient: () => fakeGrad,
    createRadialGradient: () => fakeGrad,
    fill(path?: FakePath2D) {
      if (path?.rect) drawnRects.push(path.rect)
    },
    stroke: noop
  }
  const fakeCanvas = { width: 0, height: 0, style: { opacity: '1' }, getContext: () => fakeCtx }
  const fakeWindow = {
    devicePixelRatio: 1,
    innerWidth: 847,
    innerHeight: 936,
    addEventListener: noop
  }
  const runner = new Function(
    'window',
    'document',
    'matchMedia',
    'Path2D',
    'performance',
    'requestAnimationFrame',
    'innerWidth',
    'innerHeight',
    'addEventListener',
    `(${runStartupScene.toString()})(560, arguments[9])`
  )
  runner(
    fakeWindow,
    { querySelector: () => fakeCanvas },
    () => ({ matches: false, addEventListener: noop }),
    FakePath2D,
    { now: () => 0 },
    noop,
    847,
    936,
    noop,
    {
      surfaceStyle: 'solid',
      blueprint: {
        version: 1,
        leftOpen: true,
        rightOpen: false,
        refCardW: card1156.w,
        items: [
          encodeBlueprintItem({ x: 484, y: 4, w: 452, h: 32 }, header1420, 0, 'capsule', 'tc', 16),
          encodeBlueprintItem({ x: 486, y: 6, w: 224, h: 28 }, header1420, 0, 'pill', 'tc', 14),
          encodeBlueprintItem({ x: 762, y: 872, w: 24, h: 24 }, card1156, 2, 'orb', 'box', 12)
        ]
      }
    }
  )

  const headerDraws = drawnRects.filter((r) => r.y >= 0 && r.y < 40)
  assert.equal(headerDraws.length, 2, 'renders header tab strip capsule and active pill')
  const [strip, pill] = headerDraws
  assert.ok(pill!.x >= strip!.x, `scene active pill (${pill!.x}) stays inside strip (${strip!.x})`)
  assert.ok(pill!.x + pill!.w <= strip!.x + strip!.w + 0.1, 'scene active pill stays inside strip right edge')

  const orbDraw = drawnRects.find((r) => r.y > 400 && r.w <= 30)
  assert.ok(orbDraw, 'renders box-anchored send orb')
  assert.equal(orbDraw.w, orbDraw.h, 'scene renders send orb as a circle rather than a squished oval')
})

test('startup blueprint: atomic persistence validates schema and rejects malformed payloads', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pig-blueprint-'))
  const prevPigDir = process.env.PIG_DIR
  process.env.PIG_DIR = dir
  try {
    const { flushStartupBlueprint, readStartupBlueprintSync, saveStartupBlueprint } = await import(
      '../src/main/startup-blueprint'
    )
    assert.equal(readStartupBlueprintSync(dir), null)
    await saveStartupBlueprint({ version: 99, invalid: true })
    assert.equal(readStartupBlueprintSync(dir), null, 'ignores malformed payloads')

    const valid = parseStartupBlueprint({
      version: 1,
      leftOpen: true,
      rightOpen: true,
      refCardW: 580,
      items: [{ region: 2, kind: 'capsule', anchor: 'cb', a: 0, b: 16, w: 520, h: 104, r: 16 }]
    })
    assert.ok(valid)
    await saveStartupBlueprint(valid)
    await flushStartupBlueprint()

    const loaded = readStartupBlueprintSync(dir)
    assert.deepEqual(loaded, valid)
  } finally {
    if (prevPigDir === undefined) delete process.env.PIG_DIR
    else process.env.PIG_DIR = prevPigDir
    await rm(dir, { recursive: true, force: true })
  }
})
