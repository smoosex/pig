import type { ReactNode } from 'react'
import {
  Bot,
  Brain,
  ChevronRight,
  FilePenLine,
  FileText,
  FolderOpen,
  Globe,
  Search,
  SquareTerminal,
  Wrench,
  type LucideIcon
} from 'lucide-react'
import { cn, hideScroll } from '../../lib/utils'
import type { IconKind } from './process-model'

export const pre = `mt-2 max-h-60 overflow-auto font-mono text-xs leading-snug break-words whitespace-pre-wrap ${hideScroll}`
export const statusMarker = 'pointer-events-none h-7 min-w-0 gap-1.5 px-1 text-xs font-normal'
export const disclosureButton =
  'h-7 w-full min-w-0 justify-start gap-1.5 rounded-md px-1 text-xs font-normal text-muted-foreground hover:bg-glass-prompt-foreground/8 aria-expanded:bg-transparent hover:aria-expanded:bg-glass-prompt-foreground/8 solid:hover:bg-muted solid:aria-expanded:bg-transparent solid:hover:aria-expanded:bg-muted solid:dark:hover:bg-muted/50 solid:dark:aria-expanded:bg-transparent solid:dark:hover:aria-expanded:bg-muted'

export function VerbLabel({ text, failed, active }: { text: string; failed?: boolean; active?: boolean }) {
  return (
    <span className={cn('min-w-0 flex-1 truncate text-left', failed && 'text-destructive')}>
      <span className={cn(!failed && 'text-foreground')}>{text.slice(0, 2)}</span>
      <span className={cn(active && !failed && 'shimmer')}>{text.slice(2)}</span>
    </span>
  )
}

export function ThinkingLabel({
  title,
  preview,
  active
}: {
  title: string
  preview: string
  active?: boolean
}) {
  if (!preview) {
    return (
      <span className={cn('min-w-0 flex-1 truncate text-left', active && 'shimmer')}>
        {title}
      </span>
    )
  }
  return (
    <span className="min-w-0 flex-1 truncate text-left">
      <span className="text-foreground">{title}</span>
      <span className="text-muted-foreground">{' · '}</span>
      <span className={cn('text-muted-foreground', active && 'shimmer')}>{preview}</span>
    </span>
  )
}

export function Chevron({ open }: { open: boolean }) {
  return <ChevronRight className={cn('shrink-0 transition-transform duration-150', open && 'rotate-90')} />
}

export function iconForToolName(name: string): LucideIcon {
  if (name === 'bash' || name.startsWith('terminal') || name.startsWith('process')) return SquareTerminal
  if (name === 'read' || name === 'memory_read' || name === 'session_read' || name === 'dream_history_read') {
    return FileText
  }
  if (
    name === 'edit' ||
    name === 'write' ||
    name === 'memory_add' ||
    name === 'memory_edit' ||
    name === 'kanban_create' ||
    name === 'kanban_update'
  ) {
    return FilePenLine
  }
  if (
    name === 'grep' ||
    name === 'ffgrep' ||
    name === 'find' ||
    name === 'fffind' ||
    name === 'tool_search' ||
    name === 'web_search' ||
    name === 'dream_history_search' ||
    name.endsWith('_search')
  ) {
    return Search
  }
  if (name === 'ls' || name === 'session_list' || name === 'kanban_list') return FolderOpen
  if (name === 'web_fetch' || name === 'web_read' || name.startsWith('browser')) return Globe
  if (name === 'spawn') return Bot
  return Wrench
}

export function ToolStepIcon({
  name,
  failed,
  active
}: {
  name: string
  failed?: boolean
  active?: boolean
}) {
  const Icon = iconForToolName(name)
  return (
    <span data-step-icon={name} className="flex size-4 shrink-0 items-center justify-center">
      <Icon
        className={cn(
          'size-3.5 shrink-0',
          failed ? 'text-destructive' : active ? 'text-primary' : 'text-muted-foreground'
        )}
      />
    </span>
  )
}

const ICONS: Record<IconKind, LucideIcon> = {
  thinking: Brain,
  bash: SquareTerminal,
  file: FileText,
  tool: Wrench
}

export function Rail({ children }: { children: ReactNode }) {
  return (
    <div className="relative">
      <div className="absolute inset-y-0 left-3.5 w-px -translate-x-1/2 bg-glass-border solid:bg-border" />
      <div className="min-w-0 py-1 pl-6">{children}</div>
    </div>
  )
}

export function StackedIcons({ kinds, activeKind }: { kinds: IconKind[]; activeKind?: IconKind }) {
  return (
    <span className="flex shrink-0 items-center">
      {kinds.map((kind, i) => {
        const Icon = ICONS[kind]
        const active = kind === activeKind
        return (
          <span
            key={`${kind}-${i}`}
            data-icon-kind={kind}
            data-active={active || undefined}
            className={cn(
              'relative flex size-5 items-center justify-center rounded-full border bg-glass-button-hover-background bg-[image:var(--glass-button-sheen)] solid:bg-card solid:bg-none',
              active
                ? 'step-icon-glow border-primary/65 text-primary solid:border-primary/65'
                : 'border-glass-button-border shadow-glass-button solid:border-border solid:shadow-none',
              i > 0 && '-ml-1.5'
            )}
            style={{ zIndex: active ? kinds.length : i }}
          >
            <Icon className="size-2.5" />
          </span>
        )
      })}
    </span>
  )
}
