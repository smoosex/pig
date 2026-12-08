/**
 * On-demand asset loaders so cold-start JS/CSS omit heavy optional font packs and KaTeX (~300 KB)
 * until a surface actually renders them.
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { Options } from 'react-markdown'

type RehypePlugins = NonNullable<Options['rehypePlugins']>

let wenkaiLoaded = false
let katexCssLoaded = false
let katexRehypePlugins: RehypePlugins | null = null
let katexLoading = false
const katexListeners = new Set<() => void>()

export function loadWenkaiFont(): void {
  if (wenkaiLoaded) return
  wenkaiLoaded = true
  void import('lxgw-wenkai-lite-webfont/lxgwwenkailite-regular.css').catch(() => {
    wenkaiLoaded = false
  })
}

export function loadKatexCss(): void {
  if (katexCssLoaded) return
  katexCssLoaded = true
  void import('katex/dist/katex.min.css').catch(() => {
    katexCssLoaded = false
  })
}

function subscribeKatex(listener: () => void): () => void {
  katexListeners.add(listener)
  return () => {
    katexListeners.delete(listener)
  }
}

function getKatexRehypePlugins(): RehypePlugins | null {
  return katexRehypePlugins
}

function loadKatexBundle(): void {
  loadKatexCss()
  if (katexRehypePlugins || katexLoading) return
  katexLoading = true
  void import('rehype-katex')
    .then((mod) => {
      katexRehypePlugins = [mod.default]
      katexLoading = false
      for (const listener of katexListeners) listener()
    })
    .catch(() => {
      katexLoading = false
    })
}

export function useKatexRehypePlugins(enabled: boolean): RehypePlugins | null {
  const plugins = useSyncExternalStore(subscribeKatex, getKatexRehypePlugins, getKatexRehypePlugins)
  useEffect(() => {
    if (enabled) loadKatexBundle()
  }, [enabled])
  return enabled ? plugins : null
}
