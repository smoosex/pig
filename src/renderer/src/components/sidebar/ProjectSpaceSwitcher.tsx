/**
 * Lightweight space switcher strip centered in the Projects sidebar footer:
 * - Fixed slot widths with pure CSS compositor-only hover scale (zero width/height transitions,
 *   zero `pointermove` layout reads, and zero per-dot Radix Tooltip portal churn).
 * - When `spaces.length > 3`, inactive spaces with custom icons collapse to dots until hovered/focused,
 *   isolated to each memoized button so hovering never re-renders sibling items or the strip.
 * - Supports wheel / horizontal swipe directly over the strip.
 */
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { PenLine, Plus, Sparkles, Trash2 } from 'lucide-react'
import { resolveProjectSpaceId, type ProjectSpace } from '../../../../shared/project-spaces'
import { api } from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { cn, hideScroll } from '../../lib/utils'
import { instantPress } from '../../lib/instant-press'
import { spaceDisplayName, useProjectSpacesStore } from '../../stores/project-spaces'
import { useSessionsStore } from '../../stores/sessions'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '../ui/context-menu'
import { isOverlayFocusRestoreSuppressed } from '../ui/tooltip'
import { sidebarSurfaceHover } from './sidebar-surface'
import { SpaceGlyph } from './space-icons'
import { useSpaceWheelSwipe } from './use-space-swipe'

export function useProjectSpacesSync(): void {
  useEffect(() => {
    const store = useProjectSpacesStore.getState()
    void store.load()
    if (!api?.spaces?.onChanged) return
    return api.spaces.onChanged((snapshot) => {
      useProjectSpacesStore.getState().applySnapshot(snapshot)
    })
  }, [])
}

const SpaceTabItem = memo(function SpaceTabItem({
  space,
  active,
  collapseInactive,
  narrow,
  canDelete,
  onSelect,
  onRename,
  onChangeIcon,
  onDelete,
  onShowTip,
  onHideTip
}: {
  space: ProjectSpace
  active: boolean
  collapseInactive: boolean
  narrow: boolean
  canDelete: boolean
  onSelect: (spaceId: string) => void
  onRename: (spaceId: string) => void
  onChangeIcon: (spaceId: string) => void
  onDelete: (spaceId: string) => void
  onShowTip: (target: HTMLElement, label: string) => void
  onHideTip: () => void
}) {
  const t = useT()
  const [revealed, setRevealed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const label = spaceDisplayName(space, t)
  const hasCustomIcon = Boolean(space.icon && space.icon !== 'dot')
  const canRevealIcon = collapseInactive && !active && hasCustomIcon
  const iconRevealed = canRevealIcon && revealed
  const showIcon = !collapseInactive || active || iconRevealed
  const compactDotSlot = collapseInactive && !active && !iconRevealed

  return (
    <ContextMenu
      onOpenChange={(open) => {
        setMenuOpen(open)
        if (open) onHideTip()
      }}
    >
      <ContextMenuTrigger asChild>
        <button
          type="button"
          role="tab"
          data-space-id={space.id}
          data-space-compact-dot={compactDotSlot ? 'true' : undefined}
          aria-selected={active}
          aria-label={label}
          onPointerEnter={(event) => {
            if (canRevealIcon) setRevealed(true)
            onShowTip(event.currentTarget, label)
          }}
          onPointerLeave={() => {
            if (revealed) setRevealed(false)
          }}
          onFocus={(event) => {
            if (isOverlayFocusRestoreSuppressed()) return
            if (canRevealIcon) setRevealed(true)
            onShowTip(event.currentTarget, label)
          }}
          onBlur={() => {
            if (revealed) setRevealed(false)
            onHideTip()
          }}
          className={cn(
            'group/space-btn relative inline-flex h-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors duration-100 ease-out focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring motion-reduce:transition-none',
            narrow ? 'w-4.5' : 'w-5',
            active
              ? 'bg-sidebar-foreground/10 text-sidebar-foreground hover:bg-sidebar-foreground/12! solid:bg-sidebar-accent solid:text-sidebar-accent-foreground solid:hover:bg-sidebar-accent!'
              : cn(
                  sidebarSurfaceHover,
                  'hover:text-sidebar-foreground focus-visible:bg-sidebar-foreground/6 focus-visible:text-sidebar-foreground solid:hover:text-sidebar-accent-foreground solid:focus-visible:bg-sidebar-accent/70'
                )
          )}
          {...instantPress(() => onSelect(space.id))}
        >
          <span className="pointer-events-none relative flex items-center justify-center transition-transform duration-100 ease-out group-hover/space-btn:scale-115 group-focus-visible/space-btn:scale-115 motion-reduce:transition-none">
            <SpaceGlyph
              icon={space.icon}
              active={active || iconRevealed}
              forceDot={!showIcon}
              className={!active && !showIcon ? 'group-hover/space-btn:scale-100 group-hover/space-btn:opacity-100' : undefined}
            />
          </span>
        </button>
      </ContextMenuTrigger>
      {menuOpen ? (
        <ContextMenuContent>
          <ContextMenuItem onSelect={() => onRename(space.id)}>
            <PenLine data-icon="inline-start" />
            {t('common.rename')}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onChangeIcon(space.id)}>
            <Sparkles data-icon="inline-start" />
            {t('spaces.changeIcon')}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="destructive"
            disabled={!canDelete}
            onSelect={() => onDelete(space.id)}
          >
            <Trash2 data-icon="inline-start" />
            {t('common.delete')}
          </ContextMenuItem>
        </ContextMenuContent>
      ) : null}
    </ContextMenu>
  )
})

export function ProjectSpaceSwitcher() {
  const t = useT()
  const stripRef = useRef<HTMLDivElement | null>(null)
  const tipRef = useRef<HTMLDivElement | null>(null)
  const spaces = useProjectSpacesStore((s) => s.spaces)
  const activeSpaceId = useProjectSpacesStore((s) => s.activeSpaceId)
  const selectSpace = useProjectSpacesStore((s) => s.selectSpace)
  const openDialog = useProjectSpacesStore((s) => s.openDialog)
  const removeSpace = useProjectSpacesStore((s) => s.removeSpace)
  const handleWheel = useSpaceWheelSwipe({ allowVertical: true })

  const collapseInactive = spaces.length > 3
  const narrow = spaces.length > 4
  const canDelete = spaces.length > 1

  const hideTip = useCallback(() => {
    const tip = tipRef.current
    if (tip) tip.style.display = 'none'
  }, [])

  const showTip = useCallback((target: HTMLElement, label: string) => {
    const strip = stripRef.current
    const tip = tipRef.current
    if (!strip || !tip) return
    const stripRect = strip.getBoundingClientRect()
    const btnRect = target.getBoundingClientRect()
    const center = btnRect.left - stripRect.left + btnRect.width / 2
    tip.textContent = label
    tip.style.transform = `translate3d(${Math.round(center)}px, 0, 0) translateX(-50%)`
    tip.style.display = 'inline-flex'
  }, [])

  useEffect(() => {
    window.addEventListener('blur', hideTip)
    return () => window.removeEventListener('blur', hideTip)
  }, [hideTip])

  const handleSelect = useCallback((spaceId: string) => {
    void selectSpace(spaceId)
  }, [selectSpace])

  const handleRename = useCallback((spaceId: string) => {
    openDialog({ mode: 'rename', spaceId })
  }, [openDialog])

  const handleChangeIcon = useCallback((spaceId: string) => {
    openDialog({ mode: 'icon', spaceId })
  }, [openDialog])

  const handleDeleteRequest = useCallback((spaceId: string) => {
    const { spaces: currentSpaces, assignments } = useProjectSpacesStore.getState()
    if (currentSpaces.length <= 1) return
    const { projects } = useSessionsStore.getState()
    const count = projects.filter(
      (project) => resolveProjectSpaceId({ spaces: currentSpaces, assignments }, project.cwd) === spaceId
    ).length
    if (count === 0) {
      void removeSpace(spaceId).catch(() => {})
    } else {
      openDialog({ mode: 'delete', spaceId })
    }
  }, [openDialog, removeSpace])

  const createLabel = t('spaces.create')

  return (
    <div
      ref={stripRef}
      role="tablist"
      aria-label={t('spaces.switcherAria')}
      onWheel={handleWheel}
      onPointerLeave={hideTip}
      className="relative flex min-w-0 flex-1 items-center justify-center gap-0.5 px-0.5"
    >
      <div
        className={cn(
          'flex min-w-0 items-center gap-0.5',
          spaces.length > 8 && cn('overflow-x-auto', hideScroll)
        )}
      >
        {spaces.map((space) => (
          <SpaceTabItem
            key={space.id}
            space={space}
            active={space.id === activeSpaceId}
            collapseInactive={collapseInactive}
            narrow={narrow}
            canDelete={canDelete}
            onSelect={handleSelect}
            onRename={handleRename}
            onChangeIcon={handleChangeIcon}
            onDelete={handleDeleteRequest}
            onShowTip={showTip}
            onHideTip={hideTip}
          />
        ))}
      </div>
      <button
        type="button"
        data-space-create=""
        aria-label={createLabel}
        onPointerEnter={(event) => showTip(event.currentTarget, createLabel)}
        onFocus={(event) => {
          if (!isOverlayFocusRestoreSuppressed()) showTip(event.currentTarget, createLabel)
        }}
        onBlur={hideTip}
        onClick={() => {
          hideTip()
          openDialog({ mode: 'create' })
        }}
        className={cn(
          'group/space-btn relative inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors duration-100 ease-out hover:text-sidebar-foreground focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring motion-reduce:transition-none solid:hover:text-sidebar-accent-foreground',
          sidebarSurfaceHover
        )}
      >
        <Plus className="pointer-events-none size-3 transition-transform duration-100 ease-out group-hover/space-btn:scale-115 group-focus-visible/space-btn:scale-115 motion-reduce:transition-none" />
      </button>
      <div
        ref={tipRef}
        role="tooltip"
        aria-hidden="true"
        style={{ display: 'none' }}
        className="pointer-events-none absolute bottom-full left-0 z-50 mb-1.5 w-max max-w-40 items-center truncate rounded-md bg-glass-popover-background bg-[image:var(--glass-popover-sheen)] px-2.5 py-1 text-xs text-glass-prompt-foreground shadow-glass-popover ring-1 ring-glass-card-border solid:bg-foreground solid:bg-none solid:text-background solid:shadow-none solid:ring-0"
      />
    </div>
  )
}
