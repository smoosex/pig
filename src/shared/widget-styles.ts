/**
 * Compact Pig design-system stylesheet injected into inline widget sandboxed iframes.
 * Rules live in `@layer pig-base, pig-ui` so unlayered widget CSS overrides cleanly.
 * Never uses `backdrop-filter` (Pig's Glass translucency comes from native window vibrancy).
 */
export const WIDGET_SANDBOX_STYLES = `
@layer pig-base, pig-ui;
@layer pig-base {
  :root {
    --bg: #ffffff; --fg: #111827; --card: #ffffff; --card-fg: var(--fg); --popover: var(--card); --popover-fg: var(--fg);
    --muted: #f3f4f6; --muted-fg: #6b7280; --border: #e5e7eb; --input: #d1d5db; --ring: var(--primary);
    --primary: #2563eb; --primary-fg: #ffffff; --secondary: #f3f4f6; --secondary-fg: var(--fg); --accent: #f3f4f6; --accent-fg: var(--fg);
    --success: #16a34a; --success-bg: color-mix(in srgb, var(--success) 14%, transparent);
    --warning: #d97706; --warning-bg: color-mix(in srgb, var(--warning) 15%, transparent);
    --info: #2563eb; --info-bg: color-mix(in srgb, var(--info) 14%, transparent);
    --destructive: #dc2626; --destructive-fg: #ffffff; --destructive-bg: color-mix(in srgb, var(--destructive) 14%, transparent);
    --link: var(--primary); --selection-bg: color-mix(in srgb, var(--primary) 22%, transparent); --selection-fg: var(--fg);
    --code-bg: var(--muted); --inline-code-bg: var(--muted); --code-fg: var(--fg); --code-border: var(--border);
    --dot-base: color-mix(in srgb, var(--muted-fg) 18%, transparent); --radius: 0.5rem;
    --chart-1: #2563eb; --chart-2: #16a34a; --chart-3: #d97706; --chart-4: #9333ea; --chart-5: #e11d48; --chart-6: #0891b2; --chart-7: #65a30d;
    --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --background: var(--bg); --foreground: var(--fg); --card-foreground: var(--card-fg); --popover-foreground: var(--popover-fg);
    --muted-foreground: var(--muted-fg); --primary-foreground: var(--primary-fg); --secondary-foreground: var(--secondary-fg);
    --accent-foreground: var(--accent-fg); --destructive-foreground: var(--destructive-fg); --success-background: var(--success-bg);
    --warning-background: var(--warning-bg); --info-background: var(--info-bg); --destructive-background: var(--destructive-bg);
    --code-background: var(--code-bg); --inline-code-background: var(--inline-code-bg); --code-foreground: var(--code-fg);
    --ui-radius-sm: calc(var(--radius) * 0.7); --ui-radius: var(--radius); --ui-radius-lg: calc(var(--radius) * 1.35);
    --ui-surface: var(--card); --ui-surface-subtle: color-mix(in srgb, var(--muted) 72%, transparent); --ui-surface-hover: var(--accent);
    --ui-border: var(--border); --ui-border-strong: var(--input); --ui-btn-bg: var(--card); --ui-btn-hover: var(--accent); --ui-btn-border: var(--border);
    --ui-control-bg: color-mix(in srgb, var(--input) 26%, var(--card)); --ui-control-border: color-mix(in srgb, var(--input) 70%, var(--border));
    --ui-btn-shadow: none; --ui-primary-shadow: none; --ui-card-sheen: none; --ui-focus-ring: 0 0 0 2px color-mix(in srgb, var(--ring) 38%, transparent);
  }
  html[data-surface="glass"] {
    --ui-surface: color-mix(in srgb, var(--glass-button-bg, var(--card)) 48%, transparent);
    --ui-surface-subtle: color-mix(in srgb, var(--glass-button-bg, var(--muted)) 30%, transparent);
    --ui-surface-hover: color-mix(in srgb, var(--glass-button-hover-bg, var(--accent)) 68%, transparent);
    --ui-border: var(--glass-card-border, var(--border)); --ui-border-strong: var(--glass-button-border, var(--border));
    --ui-control-bg: color-mix(in srgb, var(--fg) 5.5%, transparent); --ui-control-border: var(--glass-border, var(--border));
    --ui-btn-bg: color-mix(in srgb, var(--glass-button-bg, var(--card)) 78%, transparent);
    --ui-btn-hover: var(--glass-button-hover-bg, var(--accent)); --ui-btn-border: var(--glass-button-border, var(--border));
    --ui-btn-shadow: 0 1px 2px rgb(0 0 0 / 0.06); --ui-primary-shadow: var(--glass-primary-button-shadow, none); --ui-card-sheen: var(--glass-popover-sheen, none);
  }
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; width: 100%; background: transparent; color: var(--fg); font-family: var(--font-sans); font-size: 13px; line-height: 1.5; -webkit-font-smoothing: antialiased; accent-color: var(--primary); }
  ::selection { background: var(--selection-bg); color: var(--selection-fg); }
  * { scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--muted-fg) 35%, transparent) transparent; }
  h1, h2, h3, h4, p, ul, ol, dl, figure { margin: 0; }
  h1 { font-size: 17px; font-weight: 600; line-height: 1.3; letter-spacing: -0.015em; } h2 { font-size: 15px; font-weight: 600; line-height: 1.35; }
  h3 { font-size: 13.5px; font-weight: 600; } h4 { font-size: 12.5px; font-weight: 600; }
  a { color: var(--link); text-underline-offset: 2px; } a:hover { opacity: 0.85; } hr { border: 0; border-top: 1px solid var(--ui-border); margin: 10px 0; }
  code { font-family: var(--font-mono); font-size: 0.9em; background: var(--inline-code-bg); color: var(--code-fg); border: 1px solid color-mix(in srgb, var(--code-border) 65%, transparent); border-radius: calc(var(--ui-radius-sm) * 0.75); padding: 1px 5px; }
  pre { margin: 0; font-family: var(--font-mono); font-size: 12px; line-height: 1.55; background: var(--code-bg); color: var(--code-fg); border: 1px solid var(--code-border); border-radius: var(--ui-radius); padding: 10px 12px; overflow-x: auto; }
  pre code { background: transparent; border: 0; padding: 0; font-size: inherit; }
  button, input, select, textarea { font: inherit; color: inherit; } button:not(:disabled), [role="button"]:not([aria-disabled="true"]), summary { cursor: pointer; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; } th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid var(--ui-border); vertical-align: middle; }
  thead th { font-size: 11.5px; font-weight: 600; color: var(--muted-fg); background: var(--ui-surface-subtle); }
  tbody tr:last-child td { border-bottom: 0; } tbody tr:hover { background: color-mix(in srgb, var(--ui-surface-hover) 55%, transparent); }
  progress { appearance: none; width: 100%; height: 7px; border: 0; border-radius: 999px; overflow: hidden; background: var(--ui-surface-subtle); }
  progress::-webkit-progress-bar { background: var(--ui-surface-subtle); border-radius: 999px; } progress::-webkit-progress-value { background: var(--primary); border-radius: 999px; }
  details { border: 1px solid var(--ui-border); border-radius: var(--ui-radius); background: var(--ui-surface-subtle); padding: 8px 11px; }
  summary { font-weight: 500; list-style: none; } summary::-webkit-details-marker { display: none; }
}
@layer pig-ui {
  .ui-root, .ui-stack, .ui-tabs, .ui-field { display: flex; flex-direction: column; }
  .ui-root { gap: 12px; padding: 14px; } .ui-stack, .ui-tabs { gap: 10px; } .ui-field { gap: 5px; min-width: 0; }
  .ui-row, .ui-wrap, .ui-between, .ui-controls { display: flex; align-items: center; gap: 8px; }
  .ui-wrap, .ui-controls { flex-wrap: wrap; } .ui-between { justify-content: space-between; }
  .ui-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
  .ui-grid-2, .ui-grid-3, .ui-grid-4 { display: grid; grid-template-columns: repeat(var(--_cols), minmax(0, 1fr)); gap: 10px; }
  .ui-grid-2 { --_cols: 2; } .ui-grid-3 { --_cols: 3; } .ui-grid-4 { --_cols: 4; }
  @media (max-width: 520px) { .ui-grid-2, .ui-grid-3, .ui-grid-4 { grid-template-columns: minmax(0, 1fr); } }
  .ui-card, .ui-panel, .ui-stat { background: var(--ui-surface); background-image: var(--ui-card-sheen); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-lg); }
  .ui-card, .ui-panel { padding: 12px 14px; color: var(--card-fg); } .ui-card-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
  .ui-card-title { font-size: 13.5px; font-weight: 600; color: var(--fg); } .ui-card-desc { font-size: 12px; color: var(--muted-fg); margin-top: 2px; }
  .ui-card-footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--ui-border); }
  .ui-well, .ui-callout { background: var(--ui-surface-subtle); border: 1px solid var(--ui-border); border-radius: var(--ui-radius); }
  .ui-well { padding: 10px 12px; } .ui-callout { padding: 9px 12px; font-size: 12.5px; }
  :is(.ui-callout, .ui-badge, .ui-pill).is-info { --_c: var(--info); --_bg: var(--info-bg); --_ba: 35%; }
  :is(.ui-callout, .ui-badge, .ui-pill).is-success { --_c: var(--success); --_bg: var(--success-bg); --_ba: 35%; }
  :is(.ui-callout, .ui-badge, .ui-pill).is-warning { --_c: var(--warning); --_bg: var(--warning-bg); --_ba: 38%; }
  :is(.ui-callout, .ui-badge, .ui-pill).is-destructive { --_c: var(--destructive); --_bg: var(--destructive-bg); --_ba: 38%; }
  .ui-callout:is(.is-info, .is-success, .is-warning, .is-destructive) { border-color: color-mix(in srgb, var(--_c) var(--_ba), transparent); background: var(--_bg); }
  .ui-callout.is-destructive { color: var(--destructive); }
  .ui-muted { color: var(--muted-fg); } .ui-mono { font-family: var(--font-mono); } .ui-nums { font-variant-numeric: tabular-nums; }
  .ui-stat { display: flex; flex-direction: column; gap: 3px; min-width: 0; padding: 11px 13px; }
  .ui-stat-label { font-size: 11.5px; color: var(--muted-fg); } .ui-stat-value { font-size: 20px; font-weight: 600; line-height: 1.2; font-variant-numeric: tabular-nums; }
  .ui-stat-delta { font-size: 11.5px; font-variant-numeric: tabular-nums; color: var(--muted-fg); } .ui-stat-delta.is-up { color: var(--success); } .ui-stat-delta.is-down { color: var(--destructive); }
  .ui-badge, .ui-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 500; border: 1px solid var(--ui-border); background: var(--ui-surface-subtle); white-space: nowrap; }
  :is(.ui-badge, .ui-pill).is-primary { border-color: transparent; background: var(--primary); color: var(--primary-fg); }
  :is(.ui-badge, .ui-pill):is(.is-info, .is-success, .is-warning, .is-destructive) { border-color: transparent; background: var(--_bg); color: var(--_c); }
  .ui-table-wrap { width: 100%; overflow-x: auto; border: 1px solid var(--ui-border); border-radius: var(--ui-radius-lg); background: var(--ui-surface); }
  .ui-table { width: 100%; border-collapse: collapse; } .ui-table .is-num { text-align: right; font-variant-numeric: tabular-nums; }
  .ui-progress { width: 100%; height: 7px; border-radius: 999px; overflow: hidden; background: var(--ui-surface-subtle); } .ui-progress-bar { height: 100%; border-radius: 999px; background: var(--primary); transition: width 180ms ease; }
  .ui-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 30px; padding: 5px 11px; border-radius: var(--ui-radius); border: 1px solid var(--ui-btn-border); background: var(--ui-btn-bg); color: var(--fg); font-size: 12.5px; font-weight: 500; line-height: 1.2; box-shadow: var(--ui-btn-shadow); white-space: nowrap; transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease; }
  .ui-btn:hover:not(:disabled) { background: var(--ui-btn-hover); } .ui-btn:focus-visible { outline: none; box-shadow: var(--ui-focus-ring); } .ui-btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .ui-btn-group, .ui-tablist { display: inline-flex; align-items: center; border-radius: calc(var(--ui-radius) + 2px); border: 1px solid var(--ui-border); background: var(--ui-surface-subtle); }
  .ui-btn-group { gap: 2px; padding: 2px; }
  :where(.ui-btn-group) .ui-btn { min-height: 24px; padding: 3px 9px; font-size: 12px; border-color: transparent; background: transparent; box-shadow: none; }
  .ui-btn.is-sm { min-height: 25px; padding: 3px 8px; font-size: 11.5px; }
  .ui-btn.is-primary, .ui-btn.is-active, .ui-btn[aria-pressed="true"] { border-color: transparent; background: var(--primary); color: var(--primary-fg); box-shadow: var(--ui-primary-shadow); }
  .ui-btn.is-primary:hover:not(:disabled), .ui-btn.is-active:hover:not(:disabled), .ui-btn[aria-pressed="true"]:hover:not(:disabled) { background: color-mix(in srgb, var(--primary) 90%, var(--fg)); }
  .ui-btn.is-secondary { border-color: transparent; background: var(--secondary); color: var(--secondary-fg); box-shadow: none; }
  .ui-btn.is-secondary:hover:not(:disabled) { background: color-mix(in srgb, var(--secondary) 88%, var(--fg)); }
  .ui-btn.is-ghost { border-color: transparent; background: transparent; box-shadow: none; } .ui-btn.is-ghost:hover:not(:disabled) { background: var(--ui-surface-hover); }
  .ui-btn.is-destructive { border-color: transparent; background: var(--destructive); color: var(--destructive-fg); box-shadow: none; }
  .ui-btn.is-destructive:hover:not(:disabled) { background: color-mix(in srgb, var(--destructive) 88%, var(--fg)); }
  .ui-input, .ui-select, .ui-textarea { width: 100%; border: 1px solid var(--ui-control-border); border-radius: var(--ui-radius); background: var(--ui-control-bg); color: var(--fg); padding: 6px 9px; font-size: 12.5px; line-height: 1.4; outline: none; }
  .ui-input::placeholder, .ui-textarea::placeholder { color: var(--muted-fg); opacity: 0.8; } .ui-input:focus, .ui-select:focus, .ui-textarea:focus { border-color: var(--ring); box-shadow: var(--ui-focus-ring); }
  .ui-textarea { min-height: 72px; resize: vertical; } .ui-range { appearance: none; width: 100%; height: 6px; border-radius: 999px; background: var(--ui-control-border); outline: none; cursor: pointer; }
  .ui-range::-webkit-slider-thumb { appearance: none; width: 15px; height: 15px; border-radius: 999px; background: var(--primary); border: 2px solid var(--card); box-shadow: 0 1px 3px rgb(0 0 0 / 0.25); }
  .ui-check, .ui-switch { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; cursor: pointer; user-select: none; } .ui-check input { width: 15px; height: 15px; margin: 0; accent-color: var(--primary); cursor: pointer; }
  .ui-switch input { appearance: none; position: relative; width: 32px; height: 18px; margin: 0; border-radius: 999px; border: 1px solid var(--ui-control-border); background: var(--ui-surface-subtle); transition: background-color 160ms ease; cursor: pointer; flex-shrink: 0; }
  .ui-switch input::after { content: ""; position: absolute; top: 1px; left: 1px; width: 14px; height: 14px; border-radius: 999px; background: var(--glass-switch-thumb, var(--card)); box-shadow: 0 1px 2px rgb(0 0 0 / 0.24); transition: transform 160ms ease; }
  .ui-switch input:checked { background: var(--primary); border-color: transparent; } .ui-switch input:checked::after { transform: translateX(14px); background: var(--primary-fg); }
  .ui-tablist { flex-wrap: wrap; gap: 3px; padding: 3px; width: fit-content; max-width: 100%; } .ui-tab { border: 0; background: transparent; color: var(--muted-fg); border-radius: var(--ui-radius-sm); padding: 4px 10px; font-size: 12px; font-weight: 500; }
  .ui-tab:hover { color: var(--fg); } .ui-tab.is-active, .ui-tab[aria-selected="true"] { background: var(--ui-surface); color: var(--fg); box-shadow: 0 1px 2px rgb(0 0 0 / 0.08); }
  [data-tab-panel][hidden] { display: none !important; }
  .ui-tooltip { position: fixed; z-index: 9999; max-width: 240px; padding: 5px 8px; border-radius: var(--ui-radius-sm); border: 1px solid var(--ui-border); background: var(--popover); color: var(--popover-fg); font-size: 11.5px; line-height: 1.35; box-shadow: 0 6px 18px -6px rgb(0 0 0 / 0.28); pointer-events: none; white-space: pre-wrap; }
  .ui-chart { width: 100%; overflow: hidden; } .ui-chart svg { display: block; width: 100%; height: auto; }
  .ui-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; font-size: 11.5px; color: var(--muted-fg); } .ui-legend-item { display: inline-flex; align-items: center; gap: 6px; }
  .ui-dot { width: 8px; height: 8px; border-radius: 999px; flex-shrink: 0; background: var(--primary); }
  .ui-dot.c1 { background: var(--chart-1); } .ui-dot.c2 { background: var(--chart-2); } .ui-dot.c3 { background: var(--chart-3); } .ui-dot.c4 { background: var(--chart-4); } .ui-dot.c5 { background: var(--chart-5); } .ui-dot.c6 { background: var(--chart-6); } .ui-dot.c7 { background: var(--chart-7); }
}
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; } }
`
