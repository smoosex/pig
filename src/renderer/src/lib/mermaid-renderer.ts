const MAX_MERMAID_CACHE = 64
const svgCache = new Map<string, string>()

let ready: Promise<typeof import('mermaid')> | undefined
let queue: Promise<unknown> = Promise.resolve()
let nextId = 0

function cacheKey(code: string, dark: boolean): string {
  return `${dark ? 'd' : 'l'}\0${code}`
}

/** Synchronous cache lookup so settled/remounted Mermaid blocks paint without flashing raw source. */
export function getCachedMermaidSvg(code: string, dark: boolean): string | undefined {
  const key = cacheKey(code, dark)
  const cached = svgCache.get(key)
  if (cached !== undefined) {
    svgCache.delete(key)
    svgCache.set(key, cached)
  }
  return cached
}

/** Mermaid's configuration is global, so initialization and rendering share one queue. */
export function renderMermaid(code: string, dark: boolean, signal: AbortSignal): Promise<string> {
  const cached = getCachedMermaidSvg(code, dark)
  if (cached !== undefined) return Promise.resolve(cached)
  const key = cacheKey(code, dark)
  const result = queue.then(async () => {
    signal.throwIfAborted()
    const hit = svgCache.get(key)
    if (hit !== undefined) return hit
    ready ??= import('mermaid').catch((error) => {
      ready = undefined
      throw error
    })
    const { default: mermaid } = await ready
    signal.throwIfAborted()
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: dark ? 'dark' : 'default'
    })
    const { svg } = await mermaid.render(`pig-mermaid-${++nextId}`, code)
    signal.throwIfAborted()
    if (svgCache.size >= MAX_MERMAID_CACHE && !svgCache.has(key)) {
      svgCache.delete(svgCache.keys().next().value!)
    }
    svgCache.set(key, svg)
    return svg
  })
  queue = result.catch(() => {})
  return result
}
