/**
 * Sanitized raw-HTML Markdown renderer for workspace file previews (e.g. README `<p align>`, `<img>`,
 * `<details>`). Kept in its own module so `rehype-raw` / `parse5` (~215 KB) stay inside the lazy
 * `FileView` chunk instead of the cold-start chat bundle.
 */
import { memo, useEffect, useMemo } from 'react'
import type { Components, Options } from 'react-markdown'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import { loadKatexCss } from '../lib/lazy-assets'
import { cn } from '../lib/utils'
import {
  MarkdownInlineCodeContext,
  markdownAlignClass,
  markdownBaseComponents,
  markdownRemarkPlugins
} from './MarkdownText'

/**
 * Raw HTML is only for files a person wrote, such as a README laid out with `<p align>`, `<img>` and
 * `<details>`. GitHub's allowlist drops scripts, event handlers, styles and embeds; the math classes are
 * added because the sanitizer runs before KaTeX looks for them. Inline images are allowed as `data:`
 * sources, which `fileUrlTransform` narrows to image types on `<img>` alone.
 */
const htmlSchema = {
  ...defaultSchema,
  protocols: { ...defaultSchema.protocols, src: [...(defaultSchema.protocols?.src ?? []), 'data'] },
  attributes: {
    ...defaultSchema.attributes,
    code: [['className', /^language-./, 'math-inline', 'math-display']]
  }
}

const htmlRehypePlugins: Options['rehypePlugins'] = [
  rehypeRaw,
  [rehypeSanitize, htmlSchema],
  rehypeKatex
]

/** The sanitizer prefixes ids itself, so footnotes must not arrive already prefixed by remark. */
const htmlRemarkRehypeOptions: Options['remarkRehypeOptions'] = { clobberPrefix: '' }

const fileUrlTransform: Options['urlTransform'] = (url, key, node) =>
  node.tagName === 'img' && key === 'src' && /^data:image\//i.test(url) ? url : defaultUrlTransform(url)

// Follow CommonMark/GitHub soft-break collapsing in file previews so multi-line HTML paragraphs
// (e.g. badge rows in READMEs) stay inline instead of breaking like chat messages.
const fileMarkdownComponents: Components = {
  ...markdownBaseComponents,
  p: ({ node, children }) => <p className={cn('mb-2 last:mb-0', markdownAlignClass(node))}>{children}</p>
}

export const FileMarkdownText = memo(function FileMarkdownText({
  text,
  className,
  overrides
}: {
  text: string
  className?: string
  /** Element renderers that replace the defaults; pass a stable object, the renderer is memoized. */
  overrides?: Components
}) {
  const hasMathSyntax = text.includes('$') || text.includes('\\')
  useEffect(() => {
    if (hasMathSyntax) loadKatexCss()
  }, [hasMathSyntax])
  const merged = useMemo(
    () => (overrides ? { ...fileMarkdownComponents, ...overrides } : fileMarkdownComponents),
    [overrides]
  )
  return (
    <MarkdownInlineCodeContext.Provider value={null}>
      <div className={cn('min-w-0 [&_.katex]:text-foreground', className)}>
        <Markdown
          remarkPlugins={markdownRemarkPlugins}
          rehypePlugins={htmlRehypePlugins}
          urlTransform={fileUrlTransform}
          remarkRehypeOptions={htmlRemarkRehypeOptions}
          components={merged}
        >
          {text}
        </Markdown>
      </div>
    </MarkdownInlineCodeContext.Provider>
  )
})
