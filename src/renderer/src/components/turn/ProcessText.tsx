import { memo, useState } from 'react'
import { Brain } from 'lucide-react'
import { SUBAGENT_RESULT_TYPE } from '../../../../shared/api'
import type { CustomMessage, TextContent } from '../../pi/types'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible'
import { Marker, MarkerContent } from '../ui/marker'
import { SubagentResultNotice } from '../subagents/SubagentLinks'
import { Chevron, disclosureButton, pre, statusMarker, ThinkingLabel } from './ProcessChrome'
import { formatThinkingTitle, stripThoughtHeading, thinkingPreview } from './process-model'
import { useFollowScroll } from './useFollowScroll'

export { stripThoughtHeading }

/**
 * One thinking block. Live rows track the newest line of reasoning until the reader scrolls away
 * from it; settled rows only render once expanded.
 *
 * Memoized on the rendered text and its timing: a live turn re-renders every frame, and only the
 * row currently receiving reasoning deltas can change. `text` is compared by value because the SDK
 * mutates the block objects it shares with the store, so a block reference would look unchanged
 * while its contents moved.
 */
export const ThinkingRow = memo(function ThinkingRow({
  text,
  durationMs = 0,
  live,
  streaming
}: {
  text: string
  durationMs?: number
  live?: boolean
  streaming?: boolean
}) {
  const [open, setOpen] = useState(false)
  const t = useT()
  const body = stripThoughtHeading(text)
  const preview = thinkingPreview(text)
  const { ref: bodyRef, onScroll } = useFollowScroll<HTMLPreElement>(Boolean(open && live), body)
  const title = formatThinkingTitle(live, durationMs, preview.length > 0, t)

  const isRunning = Boolean(live && streaming)
  const icon = (
    <span data-step-icon="thinking" className="flex size-4 shrink-0 items-center justify-center">
      <Brain className={cn('size-3.5 shrink-0', isRunning ? 'text-primary' : 'text-muted-foreground')} />
    </span>
  )
  const label = <ThinkingLabel title={title} preview={preview} active={isRunning} />

  if (live && !body) {
    return (
      <Marker className={statusMarker}>
        {icon}
        <MarkerContent className="flex-1 truncate">{label}</MarkerContent>
      </Marker>
    )
  }

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="min-w-0"
    >
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className={cn(disclosureButton, 'w-full')}>
          {icon}
          {label}
          <Chevron open={open} />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="px-1 pt-1">
        {body ? (
          <pre
            ref={bodyRef}
            onScroll={onScroll}
            className={cn(pre, 'mt-0 ml-2 border-l border-glass-border px-3 py-1 text-muted-foreground solid:border-border')}
          >
            {body}
          </pre>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  )
})

export const CustomProcess = memo(function CustomProcess({ message }: { message: CustomMessage }) {
  if (message.customType === SUBAGENT_RESULT_TYPE) return <SubagentResultNotice message={message} />
  const text =
    typeof message.content === 'string'
      ? message.content
      : message.content
          .filter((b): b is TextContent => b.type === 'text')
          .map((b) => b.text)
          .join('')
  return (
    <div className="text-sm">
      <div className="font-medium text-muted-foreground">{message.customType}</div>
      {text ? <p className="mt-1 whitespace-pre-wrap">{text}</p> : null}
    </div>
  )
})
