/**
 * Minimalist top-right Kanban controls rendered in `data-header-trailing` while the center titlebar stays clear:
 * 1. On-demand expandable search (`🔍` icon -> smooth pill input on click or `⌘F`; collapses on empty blur / `Esc`)
 * 2. Single-icon Board / List view toggle
 * 3. `+` New issue button
 */
import { useEffect, useRef, useState } from 'react'
import { Columns3, List, Plus, Search, X } from 'lucide-react'
import { useT } from '../../hooks/useT'
import { isComposingKey, isShortcutRecording, matchesShortcut } from '../../lib/shortcuts'
import { cn } from '../../lib/utils'
import { useKanbanStore } from '../../stores/kanban'
import { ShortcutKbd } from '../ShortcutKbd'
import { glassOrbIconButton, glassOrbSlot } from '../sidebar/sidebar-surface'
import { inputPlaceholder, inputSurface } from '../ui/input-surface'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'

export function KanbanHeader({ active = true }: { active?: boolean }) {
  const t = useT()
  const viewMode = useKanbanStore((s) => s.viewMode)
  const setViewMode = useKanbanStore((s) => s.setViewMode)
  const searchQuery = useKanbanStore((s) => s.searchQuery)
  const setSearchQuery = useKanbanStore((s) => s.setSearchQuery)
  const openCreateDialog = useKanbanStore((s) => s.openCreateDialog)
  const dialogOpen = useKanbanStore((s) => s.dialog !== null)

  const [searchOpen, setSearchOpen] = useState(() => Boolean(searchQuery))
  const inputRef = useRef<HTMLInputElement>(null)
  const expanded = searchOpen || Boolean(searchQuery)

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (dialogOpen || isShortcutRecording() || isComposingKey(event)) return
      if (matchesShortcut(event, 'kanban.search')) {
        event.preventDefault()
        setSearchOpen(true)
        requestAnimationFrame(() => {
          inputRef.current?.focus()
          inputRef.current?.select()
        })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, dialogOpen])

  const openSearch = () => {
    setSearchOpen(true)
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  const closeSearch = () => {
    setSearchQuery('')
    setSearchOpen(false)
  }

  const nextViewLabel = t(viewMode === 'board' ? 'kanban.switchToList' : 'kanban.switchToBoard')

  return (
    <>
      {expanded ? (
        <div
          className={cn(
            'no-drag flex h-7 w-48 items-center rounded-full border px-2.5 text-xs transition-[width] duration-150 ease-out motion-reduce:transition-none',
            inputSurface
          )}
        >
          <Search className="mr-1.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.currentTarget.value)}
            onBlur={() => {
              if (!searchQuery.trim()) setSearchOpen(false)
            }}
            onKeyDown={(e) => {
              if (isComposingKey(e.nativeEvent)) return
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                closeSearch()
                inputRef.current?.blur()
              }
            }}
            placeholder={t('kanban.searchPlaceholder')}
            aria-label={t('kanban.searchPlaceholder')}
            className={cn('min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none', inputPlaceholder)}
          />
          <button
            type="button"
            aria-label={t('bot.actions.dismiss')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={closeSearch}
            className="ml-1 shrink-0 text-muted-foreground hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        </div>
      ) : (
        <div className={glassOrbSlot}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t('kanban.searchIssues')}
                onClick={openSearch}
                className={cn('no-drag', glassOrbIconButton)}
              >
                <Search />
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {t('kanban.searchIssues')} <ShortcutKbd action="kanban.search" />
            </TooltipContent>
          </Tooltip>
        </div>
      )}

      <div className={glassOrbSlot}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={nextViewLabel}
              onClick={() => setViewMode(viewMode === 'board' ? 'list' : 'board')}
              className={cn('no-drag', glassOrbIconButton)}
            >
              {viewMode === 'board' ? <List /> : <Columns3 />}
            </button>
          </TooltipTrigger>
          <TooltipContent>{nextViewLabel}</TooltipContent>
        </Tooltip>
      </div>

      <div className={glassOrbSlot}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={t('kanban.newIssue')}
              onClick={() => openCreateDialog()}
              className={cn('no-drag', glassOrbIconButton)}
            >
              <Plus />
            </button>
          </TooltipTrigger>
          <TooltipContent>
            {t('kanban.newIssue')} <ShortcutKbd action="tab.new" />
          </TooltipContent>
        </Tooltip>
      </div>
    </>
  )
}
