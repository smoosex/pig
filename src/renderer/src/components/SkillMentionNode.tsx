import { mergeAttributes, Node } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { isExternalAgentProviderId } from '../../../shared/external-agents'
import { skillMentionText } from '../../../shared/skill-mentions'
import { ExternalAgentIcon } from './external-agents/ExternalAgentIcon'
import { SkillMentionChip } from './SkillMentionChip'

function skillNodeCommandText(attrs: Record<string, unknown>): string {
  const custom = attrs.command ? String(attrs.command) : ''
  return custom || skillMentionText(String(attrs.name ?? ''))
}

function SkillMentionNodeView({ node, selected }: NodeViewProps) {
  const name = String(node.attrs.name ?? '')
  const description = node.attrs.description ? String(node.attrs.description) : undefined
  const command = node.attrs.command ? String(node.attrs.command) : undefined
  const provider = isExternalAgentProviderId(node.attrs.provider) ? node.attrs.provider : null
  return (
    <NodeViewWrapper
      as="span"
      contentEditable={false}
      className="inline-flex align-middle"
    >
      <SkillMentionChip
        name={name}
        description={description}
        command={command}
        icon={provider ? <ExternalAgentIcon provider={provider} className="size-3.5 shrink-0 text-chart-4" /> : undefined}
        className={selected ? 'ring-2 ring-ring/50' : undefined}
      />
    </NodeViewWrapper>
  )
}

export function hasSkillMention(doc: ProseMirrorNode): boolean {
  let found = false
  doc.descendants((node) => {
    if (node.type.name === 'skillMention') {
      found = true
      return false
    }
    return !found
  })
  return found
}

/** A `/skill:<name>` (or external agent `/<name>`) completion chip in the composer. */
export const SkillMentionNode = Node.create({
  name: 'skillMention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      name: { default: '' },
      description: { default: '' },
      command: { default: '' },
      provider: { default: '' }
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-skill-mention-node]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-skill-mention-node': '' }),
      skillNodeCommandText(node.attrs)
    ]
  },

  renderText({ node }) {
    return skillNodeCommandText(node.attrs)
  },

  addNodeView() {
    return ReactNodeViewRenderer(SkillMentionNodeView)
  }
})
