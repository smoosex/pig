// Local playback over real Pig captures. Only the thread and timing are scripted.
const player = document.querySelector('.showcase')
const find = selector => player.querySelector(selector)
const timeline = find('input')
const play = find('.play')
const toggle = find('.switch')
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const root = document.documentElement
const copy = {
  en: ['Check the homepage in dark mode, then run the terminal and browser input tests.', 'I’ll switch to dark mode and check the navigation and download buttons first.', 'Both buttons are readable. I’ll run the three tests in the terminal now.', 'All three passed: terminal input, terminal snapshots and browser address input.', '▶ Play', 'Ⅱ Pause'],
  zh: ['帮我检查文档页的暗色模式，再跑一下终端和浏览器的输入测试。', '我先切换到暗色，看看文档导航和下载链接在深色背景上是否清晰。', '导航和下载链接都能看清。接下来我在终端跑三项测试。', '三项测试都通过了：终端输入、终端快照和浏览器地址栏输入。', '▶ 播放', 'Ⅱ 暂停']
}
const duration = Number(timeline.max)
let time = reduced.matches ? 19000 : 0
let playing = !reduced.matches
let visible = false
let timer, manualView, manualDark

function stream(selector, phrase, start, length) {
  const count = Math.ceil(phrase.length * Math.max(0, (time - start) / length))
  const el = find(selector)
  const text = phrase.slice(0, count)
  if (el.textContent !== text) el.textContent = text
}
// Match TabBar: a split group occupies one slot, and dragging floats a name-sized copy.
const strip = find('.demo-strip')
const terminalTab = find('.terminal-tab')
const ghost = terminalTab.cloneNode(true)
ghost.className = 'drag-tab'
ghost.setAttribute('aria-hidden', 'true')
ghost.hidden = true
strip.after(ghost)

function renderDrag(split, lang) {
  const cursor = find('.drag-cursor')
  const approaching = !manualView && !split && time >= 8500
  const dragging = approaching && time >= 9200
  const terminal = terminalTab.textContent.trim()
  const title = lang === 'zh' ? '检查官网 / 浏览器' : 'Website check / Browser'
  const label = split ? title + ' / ' + terminal : title
  const groupTitle = find('.group-title')
  if (groupTitle.textContent !== label) groupTitle.textContent = label
  strip.classList.toggle('split', split)
  strip.classList.toggle('pressed', approaching && time >= 9050 && !dragging)
  strip.classList.toggle('moving', dragging)
  terminalTab.hidden = split
  ghost.hidden = !dragging
  cursor.toggleAttribute('hidden', !approaching)
  find('.drop-zone').hidden = !dragging || time < 9900
  if (!approaching) return
  const ease = (start, length) => {
    const t = Math.min(1, Math.max(0, (time - start) / length))
    return t * t * (3 - 2 * t)
  }
  const grab = ease(8500, 550)
  const move = ease(9200, 1000)
  const x = 57.875 + 16.125 * move - 3 * Math.sin(move * Math.PI)
  const y = 2.5 + 72 * move
  if (dragging) {
    const name = ghost.querySelector('span')
    if (name.textContent !== terminal) name.textContent = terminal
    ghost.style.left = x + '%'
    ghost.style.top = y + '%'
  }
  cursor.style.left = (x + .6 + 8 * (1 - grab)) + '%'
  cursor.style.top = (y + 15 * (1 - grab)) + '%'
}
function render() {
  const lang = root.lang === 'en' ? 'en' : 'zh'
  const words = copy[lang]
  const terminal = manualView ? manualView === 'terminal' : time >= 10500
  const dark = manualDark ?? (time >= 7400)
  timeline.value = time
  timeline.setAttribute('aria-valuetext', `${Math.floor(time / 1000)} / 21 s`)
  const label = words[playing ? 5 : 4]
  if (play.textContent !== label) play.textContent = label
  stream('.question', words[0], -900, 3200)
  stream('.answer', words[1], 2700, 2600)
  stream('.inspection', words[2], 7800, 2500)
  stream('.result', words[3], 16500, 2200)
  find('[data-call=browser]').hidden = time < 5400
  find('[data-call=terminal]').hidden = time < 10500
  find('[data-call=browser]').classList.toggle('done', time >= 7800)
  find('[data-call=terminal]').classList.toggle('done', time >= 16500)
  find('.shell').hidden = !terminal
  renderDrag(terminal, lang)
  find('.stage').classList.toggle('follow', manualView != null || (time >= 5400 && time < 16500))
  for (const button of player.querySelectorAll('[data-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === (terminal ? 'terminal' : 'browser')))
  }
  const page = find('.page-shot')
  const src = `./assets/browser-${lang}-${dark ? 'dark' : 'light'}.webp`
  if (page.getAttribute('src') !== src) page.src = src
  toggle.setAttribute('aria-pressed', String(dark))
  toggle.classList.toggle('hit', !manualView && time >= 6900 && time < 7700)
  if (terminal) {
    // Reveal the captured output at line boundaries.
    const cuts = [96, 92, 81, 71, 66, 63, 59, 48, 38, 33, 30, 26, 15, 5, 0]
    const line = manualView ? 14 : Math.min(14, Math.floor((time - 10500) / 340))
    const output = find('.output img')
    output.style.clipPath = `inset(0 0 ${cuts[line]}% 0)`
    // The lower pane fits two thirds of the terminal capture.
    output.style.transform = `translateY(-${Math.max(0, 33 - cuts[line])}%)`
  }
}
function schedule() {
  cancelAnimationFrame(timer)
  if (!visible || !playing || document.hidden) return
  let previous = performance.now()
  function tick(now) {
    timer = requestAnimationFrame(tick)
    if (now - previous < 50 && (time < 8300 || time > 10500)) return
    time = (time + now - previous) % duration
    previous = now
    render()
  }
  timer = requestAnimationFrame(tick)
}
function seek(position, run) {
  time = position
  playing = run
  manualView = manualDark = undefined
  render()
  schedule()
}
function takeOver(view) {
  playing = false
  manualView = view
  render()
  schedule()
}
for (const button of player.querySelectorAll('[data-view], [data-call]')) {
  button.onclick = () => takeOver(button.dataset.view || button.dataset.call)
}
toggle.onclick = () => {
  manualDark = toggle.getAttribute('aria-pressed') !== 'true'
  takeOver(find('.shell').hidden ? 'browser' : 'terminal')
}
play.onclick = () => seek(time, !playing)
find('.replay').onclick = () => seek(0, true)
timeline.oninput = () => seek(Number(timeline.value), false)
reduced.onchange = () => seek(reduced.matches ? 19000 : 0, !reduced.matches)
document.addEventListener('visibilitychange', schedule)
new IntersectionObserver(([entry]) => {
  visible = entry.intersectionRatio >= 0.35
  schedule()
}, { threshold: 0.35 }).observe(player)
function sync() {
  find('.output img').src = `./assets/test-run-${root.classList.contains('dark') ? 'dark' : 'light'}.webp`
  render()
}
new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ['lang', 'class'] })
sync()
