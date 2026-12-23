// The landing page, docs and desktop demo share a language preference.
const assets = new URL('./assets/', document.currentScript.src)
function updateScreenshots() {
  const root = document.documentElement
  const lang = root.lang === 'en' ? 'en' : 'zh'
  const mode = root.classList.contains('dark') ? 'dark' : 'light'
  for (const img of document.querySelectorAll('[data-shot]')) {
    const url = new URL(`${img.dataset.shot}-${lang}-${mode}.webp`, assets)
    if (img.src !== url.href) img.src = url.href
  }
}

const language = document.querySelector('.language')
const translations = [...document.querySelectorAll('[data-zh]')].map(el => [el, el.textContent])
function setLanguage(zh) {
  document.documentElement.lang = zh ? 'zh-CN' : 'en'
  for (const [el, english] of translations) el.textContent = zh ? el.dataset.zh : english
}
let preference
try { preference = localStorage.getItem('pig-web-lang') } catch {}
setLanguage(preference ? preference === 'zh' : /^zh/i.test(navigator.language))
language.addEventListener('click', () => {
  const zh = document.documentElement.lang === 'en'
  setLanguage(zh)
  updateScreenshots()
  try { localStorage.setItem('pig-web-lang', zh ? 'zh' : 'en') } catch {}
})

const theme = document.querySelector('.theme')
if (theme) {
  const root = document.documentElement
  function applyTheme(dark) {
    root.classList.toggle('dark', dark)
    theme.setAttribute('aria-pressed', String(dark))
    updateScreenshots()
    for (const img of document.querySelectorAll('.brand img, .app-icon')) {
      img.src = img.src.replace(/-(light|dark)\.webp$/, dark ? '-dark.webp' : '-light.webp')
    }
  }
  let saved
  try { saved = localStorage.getItem('pig-web-dark') } catch {}
  applyTheme(saved ? saved === '1' : matchMedia('(prefers-color-scheme: dark)').matches)
  theme.addEventListener('click', () => {
    const dark = !root.classList.contains('dark')
    applyTheme(dark)
    try { localStorage.setItem('pig-web-dark', dark ? '1' : '0') } catch {}
  })
}

for (const group of document.querySelectorAll('.tabs')) {
  const tabs = group.querySelectorAll('[data-image]')
  const preview = group.parentElement.querySelector('[data-shot]')
  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      for (const item of tabs) item.setAttribute('aria-pressed', String(item === tab))
      preview.dataset.shot = tab.dataset.image
      updateScreenshots()
    })
  }
}

// Keep the static release links usable if GitHub is unavailable or rate-limited.
const downloads = document.querySelectorAll('[data-os]')
if (downloads.length) {
  fetch('https://api.github.com/repos/smoosex/pig/releases/latest')
    .then(response => response.ok ? response.json() : null)
    .then(release => {
      if (!/^v\d+\.\d+\.\d+$/.test(release?.tag_name)) return
      for (const link of downloads) {
        const name = `Pig-${release.tag_name.slice(1)}-${link.dataset.os}`
        if (release.assets.some(asset => asset.name === name)) {
          link.href = `https://github.com/smoosex/pig/releases/download/${release.tag_name}/${name}`
        }
      }
    }).catch(() => {})
}
