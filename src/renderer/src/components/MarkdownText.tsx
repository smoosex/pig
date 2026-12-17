import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { Components, Options } from 'react-markdown'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import type { Element } from 'hast'
import { Streamdown, preprocessLaTeX } from '@lobehub/streamdown'
import { isChatPassthroughHref, isChatPassthroughImageSrc } from '../../../shared/file-links'
import { useKatexRehypePlugins } from '../lib/lazy-assets'
import { getCachedMermaidSvg, renderMermaid } from '../lib/mermaid-renderer'
import { useDarkMode } from '../lib/useDarkMode'
import { cn } from '../lib/utils'
import { HighlightedCode } from './HighlightedCode'
import { Separator } from './ui/separator'

const gfmRemarkPlugins = [remarkGfm]
export const markdownRemarkPlugins = [remarkGfm, remarkMath]
const emptyRehypePlugins: NonNullable<Options['rehypePlugins']> = []

const chatUrlTransform: Options['urlTransform'] = (url, key, node) => {
  if (node.tagName === 'a' && key === 'href' && isChatPassthroughHref(url)) return url
  if (node.tagName === 'img' && key === 'src' && isChatPassthroughImageSrc(url)) return url
  return defaultUrlTransform(url)
}

export const INLINE_CODE_CLASS =
  'rounded-sm bg-foreground/8 px-1 py-px font-mono text-xs text-code-foreground shadow-glass-inline-code box-decoration-clone solid:bg-inline-code-background solid:shadow-none'

export const MarkdownLinkContext = createContext<Components['a'] | null>(null)
export const MarkdownImageContext = createContext<Components['img'] | null>(null)
export const MarkdownInlineCodeContext = createContext<
  ((props: { text: string; children: import('react').ReactNode }) => import('react').ReactNode) | null
>(null)
const MarkdownStreamingContext = createContext(false)
const STREAMING_MERMAID_DEBOUNCE_MS = 350

const MAX_LATEX_PROSE_SEGMENT_CHARS = 16_384

function preprocessSmallProse(segment: string): string {
  if (!segment || segment.length > MAX_LATEX_PROSE_SEGMENT_CHARS) return segment
  if (!segment.includes('$') && !segment.includes('\\')) return segment
  return preprocessLaTeX(segment)
}

function preprocessProseSegment(segment: string): string {
  if (!segment || (!segment.includes('$') && !segment.includes('\\'))) return segment
  if (segment.length <= MAX_LATEX_PROSE_SEGMENT_CHARS) return preprocessLaTeX(segment)
  // Split oversized prose on blank lines outside `$$` so valid multi-paragraph replies still
  // render LaTeX while a single >16KB unbroken blob cannot trigger V8 quadratic regex backtracking.
  let out = ''
  let chunkStart = 0
  let inDisplayMath = false
  let i = 0
  const n = segment.length
  while (i < n) {
    const nl = segment.indexOf('\n', i)
    const lineEnd = nl === -1 ? n : nl
    for (let k = i; k < lineEnd - 1; k++) {
      if (segment.charCodeAt(k) === 36 && segment.charCodeAt(k + 1) === 36 && (k === 0 || segment.charCodeAt(k - 1) !== 92)) {
        inDisplayMath = !inDisplayMath
        k++
      }
    }
    if (nl !== -1 && nl + 1 < n && segment.charCodeAt(nl + 1) === 10 && !inDisplayMath) {
      const end = nl + 2
      out += preprocessSmallProse(segment.slice(chunkStart, end))
      chunkStart = end
      i = end
      continue
    }
    if (nl === -1) break
    i = nl + 1
  }
  if (chunkStart < n) out += preprocessSmallProse(segment.slice(chunkStart))
  return out
}

function isValidFenceOpen(text: string, marker: '`' | '~', afterMarker: number, lineEnd: number): boolean {
  if (marker !== '`') return true
  for (let k = afterMarker; k < lineEnd; k++) {
    if (text.charCodeAt(k) === 96) return false
  }
  return true
}

/**
 * Runs `preprocessLaTeX` only on prose outside fenced code blocks (both closed and still-open
 * streaming fences). `@lobehub/streamdown`'s `escapeCurrencyDollars` only skips closed backtick
 * fences and backtracks quadratically in V8 when an unclosed code block contains `$` and `\`.
 */
export function fastPreprocessLaTeX(text: string): string {
  if (!text.includes('$') && !text.includes('\\')) return text
  if (!text.includes('```') && !text.includes('~~~')) return preprocessProseSegment(text)
  let out = ''
  let proseStart = 0
  let inFence = false
  let fenceChar: '`' | '~' = '`'
  let fenceLen = 0
  let fenceStart = 0
  let i = 0
  const n = text.length
  while (i < n) {
    const nl = text.indexOf('\n', i)
    const lineEnd = nl === -1 ? n : nl
    const nextLine = nl === -1 ? n : nl + 1
    let p = i
    while (p < lineEnd && (text.charCodeAt(p) === 32 || text.charCodeAt(p) === 9)) p++
    const ch = p < lineEnd ? text.charCodeAt(p) : 0
    if (ch === 96 || ch === 126) {
      const marker: '`' | '~' = ch === 96 ? '`' : '~'
      let count = 0
      while (p + count < lineEnd && text[p + count] === marker) count++
      if (count >= 3) {
        if (!inFence) {
          if (isValidFenceOpen(text, marker, p + count, lineEnd)) {
            if (i > proseStart) out += preprocessProseSegment(text.slice(proseStart, i))
            inFence = true
            fenceChar = marker
            fenceLen = count
            fenceStart = i
          }
        } else if (marker === fenceChar && count >= fenceLen) {
          let restBlank = true
          for (let k = p + count; k < lineEnd; k++) {
            const c = text.charCodeAt(k)
            if (c !== 32 && c !== 9 && c !== 13) {
              restBlank = false
              break
            }
          }
          if (restBlank) {
            out += text.slice(fenceStart, nextLine)
            inFence = false
            proseStart = nextLine
          }
        }
      }
    }
    if (nl === -1) break
    i = nextLine
  }
  if (inFence) {
    out += text.slice(fenceStart)
  } else if (proseStart < n) {
    out += preprocessProseSegment(text.slice(proseStart))
  }
  return out
}

/**
 * Find the latest paragraph break outside open code fences or `$$` display math so streaming
 * preprocessing only scans newly appended tail paragraphs instead of re-scanning all 50KB per frame.
 */
function findSafePreprocessSplit(text: string, fromOffset: number): number {
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  let inDisplayMath = false
  let lastSafe = fromOffset
  let lineStart = 0

  if (fromOffset > 0) lineStart = fromOffset
  let i = lineStart
  const n = text.length
  while (i < n) {
    const nl = text.indexOf('\n', i)
    const lineEnd = nl === -1 ? n : nl
    let p = i
    while (p < lineEnd && (text.charCodeAt(p) === 32 || text.charCodeAt(p) === 9)) p++
    const ch = p < lineEnd ? text.charCodeAt(p) : 0
    if (ch === 96 || ch === 126) {
      const marker: '`' | '~' = ch === 96 ? '`' : '~'
      let count = 0
      while (p + count < lineEnd && text[p + count] === marker) count++
      if (count >= 3) {
        if (!inFence) {
          if (isValidFenceOpen(text, marker, p + count, lineEnd)) {
            inFence = true
            fenceChar = marker
            fenceLen = count
          }
        } else if (marker === fenceChar && count >= fenceLen) {
          let restBlank = true
          for (let k = p + count; k < lineEnd; k++) {
            const c = text.charCodeAt(k)
            if (c !== 32 && c !== 9 && c !== 13) {
              restBlank = false
              break
            }
          }
          if (restBlank) inFence = false
        }
      }
    }
    if (!inFence) {
      for (let k = i; k < lineEnd - 1; k++) {
        if (text.charCodeAt(k) === 36 && text.charCodeAt(k + 1) === 36 && (k === 0 || text.charCodeAt(k - 1) !== 92)) {
          inDisplayMath = !inDisplayMath
          k++
        }
      }
      if (nl !== -1 && nl + 1 < n && text.charCodeAt(nl + 1) === 10 && !inDisplayMath) {
        lastSafe = nl + 2
      }
    }
    if (nl === -1) break
    i = nl + 1
  }
  return lastSafe
}

/** `align` on block HTML, the way READMEs center a logo or a title. */
export function markdownAlignClass(node: Element | undefined): string | undefined {
  const align = node?.properties.align
  return align === 'center' ? 'text-center' : align === 'right' ? 'text-right' : undefined
}

function CodeFence({ lang, code }: { lang: string; code: string }) {
  const streaming = useContext(MarkdownStreamingContext)
  return <HighlightedCode code={code} lang={lang || 'plaintext'} variant="markdown" streaming={streaming} />
}

function InlineCodeRenderer({ text, children }: { text: string; children: import('react').ReactNode }) {
  const custom = useContext(MarkdownInlineCodeContext)
  if (custom) return <>{custom({ text, children })}</>
  return <code className={INLINE_CODE_CLASS}>{children}</code>
}

function MermaidBlock({ code }: { code: string }) {
  const dark = useDarkMode()
  const streaming = useContext(MarkdownStreamingContext)
  const cachedSvg = getCachedMermaidSvg(code, dark)
  const [result, setResult] = useState<{ code: string; dark: boolean; svg: string | null }>()

  useEffect(() => {
    if (cachedSvg !== undefined) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const run = () => {
      void renderMermaid(code, dark, controller.signal).then(
        (svg) => { if (!controller.signal.aborted) setResult({ code, dark, svg }) },
        () => { if (!controller.signal.aborted) setResult({ code, dark, svg: null }) }
      )
    }
    if (streaming) {
      timer = setTimeout(run, STREAMING_MERMAID_DEBOUNCE_MS)
    } else {
      run()
    }
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      controller.abort()
    }
  }, [cachedSvg, code, dark, streaming])

  const svg = cachedSvg ?? (result?.code === code && result.dark === dark ? result.svg : null)
  if (!svg) return <CodeFence lang="plaintext" code={code} />
  return (
    <div
      className="my-2 max-w-full overflow-auto"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}

export const markdownBaseComponents: Components = {
  p: ({ node, children }) => <p className={cn('mb-2 whitespace-pre-wrap last:mb-0', markdownAlignClass(node))}>{children}</p>,
  div: ({ node, children }) => <div className={markdownAlignClass(node)}>{children}</div>,
  a: ({ id, href, children }) => (
    <a id={id} href={href} className="text-link underline underline-offset-2" target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
  ul: ({ children }) => <ul className="mb-2 flex list-disc flex-col gap-1 pl-5 last:mb-0">{children}</ul>,
  ol: ({ children }) => <ol className="mb-2 flex list-decimal flex-col gap-1 pl-5 last:mb-0">{children}</ol>,
  // Footnote references and their back-links are anchors, so their ids have to reach the DOM.
  li: ({ id, children }) => <li id={id} className="leading-relaxed">{children}</li>,
  h1: ({ node, children }) => <h1 className={cn('mt-3 mb-2 text-base font-semibold first:mt-0', markdownAlignClass(node))}>{children}</h1>,
  h2: ({ node, children }) => <h2 className={cn('mt-3 mb-2 text-sm font-semibold first:mt-0', markdownAlignClass(node))}>{children}</h2>,
  h3: ({ node, children }) => <h3 className={cn('mt-2.5 mb-1.5 text-sm font-semibold first:mt-0', markdownAlignClass(node))}>{children}</h3>,
  blockquote: ({ children }) => (
    <blockquote className="mb-2 border-l-2 border-glass-border pl-3 text-muted-foreground last:mb-0 solid:border-border">{children}</blockquote>
  ),
  hr: () => <Separator className="my-3" />,
  // In glass the frame is a raised card and the table hides its own outer cell borders; the edge overlay sits
  // outside the scroller so it stays put while wide tables scroll horizontally.
  table: ({ children }) => (
    <div className="relative mb-2 overflow-hidden rounded-lg bg-glass-composer-background/60 shadow-glass-card ring-1 ring-glass-card-border after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:shadow-glass-card-edge last:mb-0 solid:overflow-visible solid:rounded-none solid:bg-transparent solid:shadow-none solid:ring-0 solid:after:shadow-none">
      <div className="overflow-auto">
        <table className="w-full border-collapse border-hidden text-sm solid:border-none">{children}</table>
      </div>
    </div>
  ),
  th: ({ children }) => <th className="border border-glass-border bg-glass-composer-background/60 px-2 py-1 text-left font-medium solid:border-border solid:bg-muted/50">{children}</th>,
  td: ({ children }) => <td className="border border-glass-border px-2 py-1 solid:border-border">{children}</td>,
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const lang = /language-([\w-]+)/.exec(className ?? '')?.[1]
    const raw = String(children)
    const text = raw.replace(/\n$/, '')
    if (lang === 'mermaid') return <MermaidBlock code={text} />
    if (!lang && !raw.includes('\n')) {
      return <InlineCodeRenderer text={text}>{children}</InlineCodeRenderer>
    }
    return <CodeFence lang={lang ?? 'plaintext'} code={text} />
  }
}

export const MarkdownText = memo(function MarkdownText({
  text,
  className,
  streaming = false,
  overrides
}: {
  text: string
  className?: string
  streaming?: boolean
  /** Element renderers that replace the defaults; pass a stable object, the renderer is memoized. */
  overrides?: Components
}) {
  const linkRenderer = useContext(MarkdownLinkContext)
  const imageRenderer = useContext(MarkdownImageContext)
  const merged = useMemo(() => {
    const contextual = linkRenderer || imageRenderer
      ? {
          ...(linkRenderer ? { a: linkRenderer } : {}),
          ...(imageRenderer ? { img: imageRenderer } : {})
        }
      : undefined
    if (!overrides && !contextual) return markdownBaseComponents
    return {
      ...markdownBaseComponents,
      ...contextual,
      ...overrides
    }
  }, [imageRenderer, linkRenderer, overrides])

  const preprocessCacheRef = useRef<{ rawPrefix: string; outPrefix: string }>({ rawPrefix: '', outPrefix: '' })
  const incrementalPreprocess = useCallback((content: string): string => {
    if (!content.includes('$') && !content.includes('\\')) {
      preprocessCacheRef.current = { rawPrefix: content, outPrefix: content }
      return content
    }
    const cache = preprocessCacheRef.current
    if (!content.startsWith(cache.rawPrefix)) {
      cache.rawPrefix = ''
      cache.outPrefix = ''
    }
    const splitAt = findSafePreprocessSplit(content, cache.rawPrefix.length)
    if (splitAt > cache.rawPrefix.length) {
      const newlyFrozen = content.slice(cache.rawPrefix.length, splitAt)
      cache.outPrefix += fastPreprocessLaTeX(newlyFrozen)
      cache.rawPrefix = content.slice(0, splitAt)
    }
    const tail = content.slice(cache.rawPrefix.length)
    return cache.outPrefix + fastPreprocessLaTeX(tail)
  }, [])

  const hasMathSyntax = text.includes('$') || text.includes('\\')
  const katexRehypePlugins = useKatexRehypePlugins(hasMathSyntax)
  const remarkPlugins = hasMathSyntax ? markdownRemarkPlugins : gfmRemarkPlugins
  const rehypePlugins = katexRehypePlugins ?? emptyRehypePlugins

  return (
    <div className={cn('min-w-0 [&_.katex]:text-foreground', className)}>
      {streaming ? (
        <MarkdownStreamingContext.Provider value={true}>
          <Streamdown
            content={text}
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            urlTransform={chatUrlTransform}
            components={merged}
            granularity="char"
            smoothing="balanced"
            latexGuard={hasMathSyntax}
            preprocess={incrementalPreprocess}
          />
        </MarkdownStreamingContext.Provider>
      ) : (
        <Markdown
          remarkPlugins={remarkPlugins}
          rehypePlugins={rehypePlugins}
          urlTransform={chatUrlTransform}
          components={merged}
        >
          {text}
        </Markdown>
      )}
    </div>
  )
})
