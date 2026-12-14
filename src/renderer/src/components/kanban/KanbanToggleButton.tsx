/**
 * Global top-left header entry button to open the Kanban stage from Workspace or Bot.
 * Registers its DOM center as the radial reveal anchor for the active host stage.
 */
import { useLayoutEffect, useRef } from 'react'
import { Columns3 } from 'lucide-react'
import { useT } from '../../hooks/useT'
import { instantPress } from '../../lib/instant-press'
import { clearStageAnchor, registerStageAnchor } from '../../lib/radial-reveal'
import { cn } from '../../lib/utils'
import { ShortcutKbd } from '../ShortcutKbd'
import { glassOrbIconButton, glassOrbSlot } from '../sidebar/sidebar-surface'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'

export function KanbanToggleButton({
  registerAnchor = true,
  onClick,
  className,
  ...rest
}: {
  registerAnchor?: boolean
  onClick: (originEl?: HTMLElement | null) => void
  className?: string
  'data-bot-open-kanban'?: boolean
}) {
  const t = useT()
  const label = t('kanban.openBoard')
  const buttonRef = useRef<HTMLButtonElement | null>(null)

  useLayoutEffect(() => {
    if (!registerAnchor) return
    const el = buttonRef.current
    registerStageAnchor('kanban', el)
    return () => clearStageAnchor('kanban', el)
  }, [registerAnchor])

  return (
    <div className={glassOrbSlot}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            ref={buttonRef}
            type="button"
            data-kanban-toggle
            {...rest}
            aria-label={label}
            {...instantPress(() => onClick(buttonRef.current))}
            className={cn(
              'no-drag',
              glassOrbIconButton,
              'solid:text-muted-foreground solid:hover:text-foreground',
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
