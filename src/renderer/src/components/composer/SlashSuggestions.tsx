import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { BookOpen } from 'lucide-react'
import type { SlashCommand } from '../../ipc/api'
import { cn, popoverTightScroll } from '../../lib/utils'
import { useT } from '../../hooks/useT'
import { Button } from '../ui/button'
import { PopoverContent } from '../ui/popover'
import { slashGroups } from './commands'
import type { SlashCommands } from './useSlashCommands'

export function SlashSuggestions({
  commands,
  anchorRef,
  groupLabels,
  renderSkillIcon
}: {
  commands: Pick<SlashCommands, 'open' | 'filtered' | 'index' | 'setIndex' | 'select'>
  anchorRef: RefObject<HTMLDivElement | null>
  /** Optional per-source group label overrides (e.g. external agents label built-in commands as "Commands"). */
  groupLabels?: Partial<Record<SlashCommand['source'], string>>
  /** Optional per-command icon renderer for `skill` entries; returns null/undefined to use the default BookOpen. */
  renderSkillIcon?: (command: SlashCommand) => ReactNode
}) {
  const t = useT()
  const listRef = useRef<HTMLDivElement>(null)
  const selectedRef = useRef<HTMLButtonElement>(null)
  const [width, setWidth] = useState(0)
  const { open, filtered, index: selectedIndex } = commands

  useEffect(() => {
    if (!open) return
    // Keep the top group header visible whenever the first item is selected.
    if (selectedIndex === 0 && listRef.current) {
      listRef.current.scrollTop = 0
      return
    }
    selectedRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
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
      <div ref={listRef} className={cn('max-h-80 overflow-y-auto', popoverTightScroll)}>
        {filtered.map((command, index) => {
          const description = command.description
          const startsGroup = index === 0 || filtered[index - 1].source !== command.source
          const header = startsGroup
            ? (groupLabels?.[command.source] ?? t(slashGroups[command.source].labelKey))
            : null
          return (
            <Fragment key={`${command.source}:${command.name}`}>
              {header ? (
                <div className={cn('px-3 pb-1 text-[10px] font-medium text-muted-foreground', index > 0 ? 'pt-2.5' : 'pt-1.5')}>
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
                {command.source === 'skill' ? (renderSkillIcon?.(command) ?? <BookOpen className="text-chart-4" />) : null}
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
