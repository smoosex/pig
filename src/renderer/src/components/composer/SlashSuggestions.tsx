import { Fragment, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { WandSparkles } from 'lucide-react'
import { cn, popoverTightScroll } from '../../lib/utils'
import { useT } from '../../hooks/useT'
import { Button } from '../ui/button'
import { PopoverContent } from '../ui/popover'
import { slashGroups } from './commands'
import type { SlashCommands } from './useSlashCommands'

export function SlashSuggestions({
  commands,
  anchorRef,
  groupLabel
}: {
  commands: Pick<SlashCommands, 'open' | 'filtered' | 'index' | 'setIndex' | 'select'>
  anchorRef: RefObject<HTMLDivElement | null>
  /** Overrides Pi's per-source group headers when displaying commands from an external agent. */
  groupLabel?: string | null
}) {
  const t = useT()
  const selectedRef = useRef<HTMLButtonElement>(null)
  const [width, setWidth] = useState(0)
  const { open, filtered, index: selectedIndex } = commands

  useEffect(() => {
    if (open) selectedRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [open, selectedIndex, filtered])

  useLayoutEffect(() => {
    if (open) setWidth(anchorRef.current?.offsetWidth ?? 0)
  }, [open, anchorRef])

  return (
    <PopoverContent
      align="start"
      side="top"
      onOpenAutoFocus={(event) => event.preventDefault()}
      onCloseAutoFocus={(event) => event.preventDefault()}
      className="max-w-none gap-0.5 rounded-2xl p-1.5"
      style={width > 0 ? { width } : undefined}
    >
      <div className={cn('max-h-80 overflow-y-auto', popoverTightScroll)}>
        {filtered.map((command, index) => {
          const description = command.description
          const header = groupLabel !== undefined
            ? (index === 0 ? groupLabel : null)
            : (index === 0 || filtered[index - 1].source !== command.source ? t(slashGroups[command.source].labelKey) : null)
          return (
            <Fragment key={`${command.source}:${command.name}`}>
              {header ? (
                <div className="px-3 pt-2 pb-1 text-[10px] font-medium text-muted-foreground">
                  {header}
                </div>
              ) : null}
              <Button
                ref={index === selectedIndex ? selectedRef : undefined}
                type="button"
                variant="ghost"
                className={cn(
                  'h-8 w-full min-w-0 justify-start gap-2 rounded-lg px-3 text-xs font-normal transition-none hover:bg-glass-prompt-foreground/8 solid:hover:bg-accent',
                  index === selectedIndex && 'bg-glass-prompt-foreground/8 solid:bg-accent'
                )}
                onMouseEnter={() => commands.setIndex(index)}
                onClick={() => commands.select(command)}
              >
                {command.source === 'skill' ? <WandSparkles className="text-chart-4" /> : null}
                <span className={cn('shrink-0 font-normal', index === selectedIndex && 'font-medium', command.source === 'skill' && 'text-chart-4')}>
                  /{command.name}
                </span>
                {description ? <span className="min-w-0 truncate font-normal text-muted-foreground">{description}</span> : null}
              </Button>
            </Fragment>
          )
        })}
      </div>
    </PopoverContent>
  )
}
