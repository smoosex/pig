// Interactive UI example: a local cubic Bézier editor, no agent or network needed.
const card = document.querySelector('.curve-card')
const plot = card.querySelector('.plot')
const handles = plot.querySelectorAll('circle')
const fields = card.querySelectorAll('input')
const presets = card.querySelectorAll('[data-values]')
const code = card.querySelector('code')
const dot = card.querySelector('.track i')
const copy = card.querySelector('.copy-curve')
const initial = [0.24, 0.06, 0.25, 0.94]
let values = [...initial]
let playback, copyTimer

function feedback(copied) {
  copy.firstElementChild.hidden = copied
  copy.lastElementChild.hidden = !copied
}
function draw() {
  playback?.cancel()
  feedback(false)
  const [x1, y1, x2, y2] = values.map((v, i) => Math.round(200 * (i % 2 ? 1 - v : v)))
  plot.querySelector('.line').setAttribute('d', `M0 200 C${x1} ${y1} ${x2} ${y2} 200 0`)
  plot.querySelector('.guides').setAttribute('d', `M0 200 L${x1} ${y1} M200 0 L${x2} ${y2}`)
  handles.forEach((handle, i) => {
    handle.setAttribute('cx', i ? x2 : x1)
    handle.setAttribute('cy', i ? y2 : y1)
  })
  fields.forEach((field, i) => { field.value = values[i] })
  presets.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.values === values.join(','))))
  code.textContent = `cubic-bezier(${values.join(', ')})`
}
function preview() {
  playback?.cancel()
  playback = dot.animate([{left: '0%'}, {left: '100%'}], {duration: 1100, easing: code.textContent, fill: 'forwards'})
}
const clamp = n => Math.round(Math.min(1, Math.max(0, n)) * 100) / 100
for (const handle of handles) {
  handle.onpointerdown = event => handle.setPointerCapture(event.pointerId)
  handle.onpointermove = event => {
    if (!handle.hasPointerCapture(event.pointerId)) return
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(plot.getScreenCTM().inverse())
    const i = Number(handle.dataset.point)
    values[i] = clamp(point.x / 200)
    values[i + 1] = clamp(1 - point.y / 200)
    draw()
  }
}
fields.forEach((field, i) => {
  field.onchange = () => {
    if (field.value !== '') values[i] = clamp(field.valueAsNumber)
    draw()
  }
})
for (const button of presets) {
  button.onclick = () => {
    values = button.dataset.values.split(',').map(Number)
    draw()
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) preview()
  }
}
card.querySelector('.reset').onclick = () => { values = [...initial]; draw() }
card.querySelector('.preview-motion').onclick = preview
copy.onclick = async () => {
  const text = code.textContent
  try {
    await navigator.clipboard.writeText(text)
    if (code.textContent !== text) return
    feedback(true)
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => feedback(false), 1600)
  } catch {
    window.getSelection().selectAllChildren(code)
  }
}
draw()
