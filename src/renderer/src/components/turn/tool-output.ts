import type { ToolStep } from '../../chat/turns'

export function toolInput(step: ToolStep): string {
  const command = typeof step.args.command === 'string' ? step.args.command : undefined
  if (command) return `$ ${command}`
  const path = typeof step.args.path === 'string' ? step.args.path : undefined
  if (path) return path
  const pattern = typeof step.args.pattern === 'string' ? step.args.pattern : undefined
  if (pattern) return pattern
  return Object.keys(step.args).length > 0 ? JSON.stringify(step.args, null, 2) : ''
}

export function editList(args: Record<string, unknown>): { oldText: string; newText: string }[] {
  const edits = args.edits
  if (Array.isArray(edits)) {
    return edits.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const row = item as { oldText?: unknown; newText?: unknown }
      if (typeof row.oldText === 'string' && typeof row.newText === 'string') {
        return [{ oldText: row.oldText, newText: row.newText }]
      }
      return []
    })
  }
  if (typeof args.oldText === 'string' && typeof args.newText === 'string') {
    return [{ oldText: args.oldText, newText: args.newText }]
  }
  return []
}

export function splitReadOutput(text: string): { code: string; notice?: string } {
  const idx = text.lastIndexOf('\n\n[')
  if (idx === -1) return { code: text }
  const tail = text.slice(idx + 2)
  if (tail.startsWith('[') && tail.endsWith(']') && /offset=|exceeds /.test(tail)) {
    return { code: text.slice(0, idx), notice: tail }
  }
  return { code: text }
}
