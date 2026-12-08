/**
 * Global top-left header button to toggle the Kanban board from Workspace or Bot mode.
 * Sits immediately to the right of `BotOrbButton` so global stage switches stay at fixed coordinates.
 */
import { Columns3 } from 'lucide-react'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { instantPress } from '../../lib/instant-press'
import { ShortcutKbd } from '../ShortcutKbd'
import { glassOrbIconButton, glassOrbSlot } from '../sidebar/sidebar-surface'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'

export function KanbanToggleButton({
  active = false,
  onClick,
  className,
  ...rest
}: {
  active?: boolean
  onClick: () => void
  className?: string
  'data-bot-open-kanban'?: boolean
}) {
  const t = useT()
  const label = t(active ? 'kanban.closeBoard' : 'kanban.openBoard')

  return (
    <div className={glassOrbSlot}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-kanban-toggle
            {...rest}
            aria-label={label}
            aria-pressed={active}
            {...instantPress(onClick)}
            className={cn(
              'no-drag',
              glassOrbIconButton,
              'solid:text-muted-foreground solid:hover:text-foreground',
              active && 'text-primary solid:bg-sidebar-accent solid:text-sidebar-accent-foreground',
              className
            )}
          >
            <Columns3 />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="start">
          <span>{label}</span>
          <span className="ml-1.5 inline-flex">
            <ShortcutKbd action="kanban.toggle" />
          </span>
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
