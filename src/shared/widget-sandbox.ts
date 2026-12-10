/** Pure offline sandbox HTML document builder for inline widget freeform HTML/CSS/SVG/JS widgets. */
import { WIDGET_LIMITS } from './widgets'
import { WIDGET_SANDBOX_STYLES } from './widget-styles'

export type WidgetSurfaceStyle = 'glass' | 'solid'
export interface WidgetHostThemeSnapshot { scheme: 'light' | 'dark'; surface?: WidgetSurfaceStyle; vars: Record<string, string> }
export const WIDGET_SANDBOX_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:;"

const cssVars = (vars: Record<string, string>) =>
  Object.entries(vars)
    .filter(([k, v]) => k.startsWith('--') && typeof v === 'string' && v.trim())
    .map(([k, v]) => `${k}: ${v.replace(/[\r\n]+/g, ' ').replace(/<\/style/gi, '')};`)
    .join('\n')

const escapeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
const readAttr = (attrs: string, name: string) => {
  const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'))
  return (m?.[1] ?? m?.[2] ?? '').trim()
}

/** Unwraps full `<!doctype html><html>...` documents if an agent passes one instead of a fragment. */
export function unwrapWidgetHtml(raw: string): { headStyles: string; bodyHtml: string; bodyClass: string; bodyStyle: string } {
  if (!/^\s*(?:<!doctype\b[^>]*>\s*)?<html\b/i.test(raw)) return { headStyles: '', bodyHtml: raw, bodyClass: '', bodyStyle: '' }
  let rest = raw.replace(/^\s*<!doctype\b[^>]*>\s*/i, '').replace(/^\s*<html\b[^>]*>\s*/i, '').replace(/\s*<\/html\s*>\s*$/i, '')
  const head = rest.match(/^\s*<head\b[^>]*>([\s\S]*?)<\/head\s*>/i)
  const headStyles = head ? (head[1]!.match(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi)?.join('\n') ?? '') : ''
  if (head) rest = rest.slice(head[0].length)
  const body = rest.match(/^\s*<body\b([^>]*)>([\s\S]*)<\/body\s*>([\s\S]*)$/i)
  return body
    ? { headStyles, bodyClass: readAttr(body[1] ?? '', 'class'), bodyStyle: readAttr(body[1] ?? '', 'style'), bodyHtml: `${body[2] ?? ''}${body[3] ?? ''}`.trim() }
    : { headStyles, bodyHtml: rest, bodyClass: '', bodyStyle: '' }
}

/** Builds a self-contained offline sandbox HTML document with Pig theme styles, strict CSP, and `window.pigUI` bridge. */
export function buildWidgetSandboxSrcDoc(html: string, token: string, initialTheme: WidgetHostThemeSnapshot, options: { scrollable?: boolean } = {}): string {
  const scrollable = options.scrollable === true
  const surface: WidgetSurfaceStyle = initialTheme.surface === 'glass' ? 'glass' : 'solid'
  const unwrapped = unwrapWidgetHtml(html)
  const rootAttrs = (unwrapped.bodyClass ? ` class="${escapeAttr(unwrapped.bodyClass)}"` : '') + (unwrapped.bodyStyle ? ` style="${escapeAttr(unwrapped.bodyStyle)}"` : '')
  return `<!doctype html>
<html data-theme="${initialTheme.scheme}" data-surface="${surface}">
<head>
<meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="${WIDGET_SANDBOX_CSP}" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<style>${WIDGET_SANDBOX_STYLES}</style>
<style>
:root { color-scheme: ${initialTheme.scheme}; ${cssVars(initialTheme.vars)} }
html, body { height: auto; } html { ${scrollable ? 'overflow-y: auto;' : ''} }
body { overflow-x: hidden; ${scrollable ? 'overflow-y: visible;' : 'overflow-y: hidden;'} }
#__pig_root__ { display: flow-root; width: 100%; }
</style>
${unwrapped.headStyles}
<script>
(() => {
  const TOKEN = ${JSON.stringify(token).replace(/</g, '\\u003c')};
  const post = (p) => { try { window.parent.postMessage({ ...p, token: TOKEN }, '*'); } catch {} };
  let errors = 0, raf = 0, lastH = 0, streak = 0, lastGrow = 0, locked = false;
  const reportError = (raw) => {
    const message = String(raw || 'Unknown widget error').trim().slice(0, 400);
    if (errors < 3 && message) { errors++; post({ type: 'pig-ui:error', message }); }
  };
  window.addEventListener('error', (e) => reportError((e.message || 'Script error') + (e.lineno ? ' (line ' + e.lineno + ')' : '')));
  window.addEventListener('unhandledrejection', (e) => reportError(e.reason?.message || e.reason));
  const reportSize = () => {
    raf = 0; const root = !locked && document.getElementById('__pig_root__'); if (!root) return;
    const h = Math.ceil(root.getBoundingClientRect().height); if (h <= 0 || Math.abs(h - lastH) < 2) return;
    const now = performance.now();
    if (lastH > 0 && h > lastH && now - lastGrow < 250) { if (++streak >= 4) { locked = true; return; } } else streak = 0;
    if (h > lastH) lastGrow = now; lastH = h; post({ type: 'pig-ui:resize', height: h });
  };
  const scheduleResize = () => { if (!locked && !raf) raf = requestAnimationFrame(reportSize); };
  window.addEventListener('message', ({ data }) => {
    if (!data || data.token !== TOKEN || data.type !== 'pig-ui:theme') return;
    const r = document.documentElement;
    if (data.scheme === 'dark' || data.scheme === 'light') { r.dataset.theme = data.scheme; r.style.colorScheme = data.scheme; }
    if (data.surface === 'glass' || data.surface === 'solid') r.dataset.surface = data.surface;
    if (data.vars && typeof data.vars === 'object') for (const [k, v] of Object.entries(data.vars)) if (k.startsWith('--') && typeof v === 'string') r.style.setProperty(k, v);
    window.dispatchEvent(new CustomEvent('pig-ui:theme', { detail: { scheme: r.dataset.theme || 'light', surface: r.dataset.surface || 'solid' } }));
  });
  const activeGesture = () => !navigator.userActivation || navigator.userActivation.isActive;
  window.pigUI = Object.freeze({
    setState(state, summary) { post({ type: 'pig-ui:state', state, summary: typeof summary === 'string' ? summary.slice(0, ${WIDGET_LIMITS.maxWidgetSummaryChars}) : undefined }); },
    clearState() { post({ type: 'pig-ui:clear-state' }); },
    openSettings(section, subtarget) { if (activeGesture()) post({ type: 'pig-ui:open-settings', section, subtarget }); },
    copyText(text) { if (activeGesture() && typeof text === 'string') post({ type: 'pig-ui:copy-text', text: text.slice(0, ${WIDGET_LIMITS.maxTextLength}) }); },
    theme() { return { scheme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light', surface: document.documentElement.dataset.surface === 'glass' ? 'glass' : 'solid' }; },
    resize: scheduleResize
  });
  const initTabs = () => {
    for (const c of document.querySelectorAll('.ui-tabs')) {
      const own = (sel) => Array.from(c.querySelectorAll(sel)).filter((el) => el.closest('.ui-tabs') === c);
      const tabs = own('[data-tab]'), panels = own('[data-tab-panel]');
      if (!tabs.length || !panels.length) continue;
      c.querySelector('.ui-tablist')?.setAttribute('role', 'tablist');
      const activate = (key) => {
        for (const t of tabs) { const on = t.getAttribute('data-tab') === key; t.classList.toggle('is-active', on); t.setAttribute('role', 'tab'); t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; }
        for (const p of panels) { p.setAttribute('role', 'tabpanel'); p.hidden = p.getAttribute('data-tab-panel') !== key; }
        scheduleResize();
      };
      activate((tabs.find((t) => t.classList.contains('is-active') || t.getAttribute('aria-selected') === 'true') || tabs[0]).getAttribute('data-tab') || '');
      tabs.forEach((tab, i) => {
        tab.addEventListener('click', () => activate(tab.getAttribute('data-tab') || ''));
        tab.addEventListener('keydown', (e) => {
          const n = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i - 1 + tabs.length) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
          if (n >= 0) { e.preventDefault(); activate(tabs[n].getAttribute('data-tab') || ''); tabs[n].focus(); }
        });
      });
    }
  };
  const initTooltips = () => {
    let tip = null, active = null;
    const hide = () => { active = null; tip?.remove(); };
    const show = (t) => {
      const text = t.getAttribute('data-tooltip')?.trim(); if (!text) return;
      active = t;
      if (!tip) { tip = document.createElement('div'); tip.className = 'ui-tooltip'; tip.setAttribute('role', 'tooltip'); }
      tip.textContent = text; if (!tip.isConnected) document.body.appendChild(tip);
      const r = t.getBoundingClientRect(), tr = tip.getBoundingClientRect();
      tip.style.top = Math.round(r.top - tr.height - 6 < 8 ? r.bottom + 6 : r.top - tr.height - 6) + 'px';
      tip.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - tr.width - 8, r.left + (r.width - tr.width) / 2))) + 'px';
    };
    const pick = (e) => { const t = e.target?.closest?.('[data-tooltip]'); if (t) show(t); };
    document.addEventListener('pointerover', pick); document.addEventListener('focusin', pick);
    document.addEventListener('pointerout', (e) => { if (active && (!e.relatedTarget || !active.contains(e.relatedTarget))) hide(); });
    document.addEventListener('focusout', hide); window.addEventListener('scroll', hide, true);
  };
  window.addEventListener('DOMContentLoaded', () => {
    initTabs(); initTooltips(); scheduleResize();
    const root = document.getElementById('__pig_root__');
    if (typeof ResizeObserver !== 'undefined' && root) new ResizeObserver(scheduleResize).observe(root);
  });
  window.addEventListener('load', scheduleResize);
})();
</script>
</head>
<body><div id="__pig_root__"${rootAttrs}>${unwrapped.bodyHtml}</div></body>
</html>`
}
