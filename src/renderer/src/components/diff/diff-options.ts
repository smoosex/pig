import type { FileDiffOptions, FileOptions } from '@pierre/diffs/react'
import type { DiffStyle } from '../../stores/diff'

/**
 * Every diff and file surface in Pig renders through @pierre/diffs with the same options: the app draws
 * its own file headers, long lines soft-wrap, the shared highlighter is asked for the WASM engine, and
 * inner code scrollers share the app's ultra-thin hover scrollbar tokens.
 */

/**
 * A code surface takes the color of the container it sits in. The library would fill it with the Shiki
 * theme's own background instead (github-dark's #24292e), which is a color from outside Pig's palette;
 * `--diffs-bg` is the single variable every part of the surface derives from — gutter, buffer, separators
 * and the mixed diff-line colors — so pointing it at the code background is what makes the whole area the
 * same color as the pane. The override rides in the library's `unsafe` layer, which is the one that wins
 * over its own defaults.
 *
 * Reading panes opt into `glass-code-surface`, which makes the base transparent in glass: the library's
 * color-mix derivations then turn into translucent tints of the same hues over the conversation material.
 * The edit tool's diff in the conversation opts in too; anything outside the utility keeps the opaque code background.
 *
 * The sticky gutter overlays horizontally scrolled code. Reading panes give it a translucent neutral fill in
 * glass, without a backdrop blur (it cannot work over the transparent window); solid and surfaces outside the
 * utility retain their opaque gutter.
 */
const ANNOTATION_ICON_MASK =
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'/%3E%3C/svg%3E")`

const codeSurfaceCSS = [
  ':host { --diffs-bg: var(--code-surface-background, var(--code-background)) }',
  '[data-gutter] { background-color: var(--code-surface-gutter-background, var(--diffs-bg)) }',
  'code::-webkit-scrollbar { width: var(--scrollbar-size, 6px); height: var(--scrollbar-size, 6px) } code::-webkit-scrollbar-track, code::-webkit-scrollbar-corner { background: transparent } code::-webkit-scrollbar-thumb { background-color: transparent; border-radius: 9999px; border: 1px solid transparent; background-clip: content-box } code:hover::-webkit-scrollbar-thumb { background-color: var(--scrollbar-thumb-hover) } code::-webkit-scrollbar-thumb:hover, code::-webkit-scrollbar-thumb:active { background-color: var(--scrollbar-thumb-active) }',
  '[data-editor-widget][data-selection-action-popover] { padding: 0 !important; border: 0 !important; border-radius: 9999px !important; background: transparent !important; box-shadow: none !important }',
  '[data-column-number][data-pig-annotated] { box-shadow: inset 3px 0 0 var(--warning); background-color: color-mix(in lab, var(--warning) 14%, var(--code-surface-gutter-background, var(--diffs-bg))) }',
  `[data-column-number][data-pig-annotation-head]::after { content: ''; position: absolute; left: 5px; top: 50%; transform: translateY(-50%); width: 10px; height: 10px; background-color: var(--warning); -webkit-mask-image: ${ANNOTATION_ICON_MASK}; mask-image: ${ANNOTATION_ICON_MASK}; -webkit-mask-size: contain; mask-size: contain; -webkit-mask-repeat: no-repeat; mask-repeat: no-repeat; pointer-events: auto; cursor: pointer; z-index: 2 }`,
  '[data-line][data-pig-annotated] { --diffs-line-bg: color-mix(in lab, var(--warning) 12%, var(--diffs-bg)); background-color: color-mix(in lab, var(--warning) 11%, transparent) }'
].join('\n')

export function fileDiffOptions<LAnnotation = undefined>(
  dark: boolean,
  style: DiffStyle
): FileDiffOptions<LAnnotation, undefined> {
  return {
    theme: { light: 'github-light', dark: 'github-dark' },
    themeType: dark ? 'dark' : 'light',
    overflow: 'wrap',
    preferredHighlighter: 'shiki-wasm',
    diffStyle: style,
    diffIndicators: 'bars',
    hunkSeparators: 'line-info-basic',
    disableFileHeader: true,
    unsafeCSS: codeSurfaceCSS
  }
}

/**
 * A whole file for a file tab: the same theme contract and highlighter as the diff surfaces, with the
 * library's header off because the tab draws the file's name and its own actions itself.
 */
export function fileCodeOptions<LAnnotation = undefined>(
  dark: boolean
): FileOptions<LAnnotation, undefined> {
  return {
    theme: { light: 'github-light', dark: 'github-dark' },
    themeType: dark ? 'dark' : 'light',
    overflow: 'wrap',
    preferredHighlighter: 'shiki-wasm',
    disableFileHeader: true,
    unsafeCSS: codeSurfaceCSS
  }
}
