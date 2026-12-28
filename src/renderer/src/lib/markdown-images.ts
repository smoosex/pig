/** Extracts Markdown image destinations (`![alt](url)` and reference images) outside code blocks. */
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'

const parser = unified().use(remarkParse).use(remarkGfm)

interface MdNode {
  type: string
  url?: string
  identifier?: string
  children?: MdNode[]
}

export function extractMarkdownImageUrls(markdown: string): string[] {
  if (!markdown.includes('![')) return []
  const tree = parser.parse(markdown) as unknown as MdNode
  const definitions = new Map<string, string>()
  const imageNodes: MdNode[] = []

  const visit = (node: MdNode): void => {
    if (node.type === 'definition' && node.identifier && node.url) {
      const key = node.identifier.toLowerCase()
      if (!definitions.has(key)) definitions.set(key, node.url)
      return
    }
    if (node.type === 'image' || node.type === 'imageReference') {
      imageNodes.push(node)
      return
    }
    if (node.children) {
      for (const child of node.children) visit(child)
    }
  }

  visit(tree)
  const urls: string[] = []
  for (const node of imageNodes) {
    const url =
      node.type === 'image'
        ? node.url
        : node.identifier
          ? definitions.get(node.identifier.toLowerCase())
          : undefined
    if (url) urls.push(url)
  }
  return urls
}
