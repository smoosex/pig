/**
 * The right column: a worktree's files, its changes, and its code annotations, one at a time. A shared
 * pill follows the selected icon as its label expands; the changes and annotations tabs carry counts.
 *
 * It shares the left sidebar's fixed width and keeps its contents mounted while the outer rail collapses
 * to zero. The inner rail stays full width, so collapsing either sidebar does not reflow its rows.
 *
 * The worktree watch belongs to the column rather than to the 变更 view: the file tree is refreshed from
 * the same events, and it runs only while the column is open.
 */
import { useEffect, useId } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { Files, FileDiff, MessageSquareText } from 'lucide-react'
import { selectWorktreeAnnotations, useCodeAnnotationsStore } from '../../stores/code-annotations'
import { retainWorktreeWatch, useDiffStore, type PanelTab } from '../../stores/diff'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { AnnotationsPanel } from '../annotations/AnnotationsPanel'
import { FileTree } from '../files/FileTree'
import { ChangesPanel } from '../diff/ChangesPanel'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { isPrimaryMousePress } from '../../lib/instant-press'

const TAB_ICONS = {
  files: Files,
  changes: FileDiff,
  annotations: MessageSquareText
} as const

export function WorkspacePanel({
  cwd,
  defaultTab = 'changes',
  hidden = false,
  floating = false
}: {
  cwd: string
  defaultTab?: PanelTab
  hidden?: boolean
  floating?: boolean
}) {
  const t = useT()
  const switchId = useId()
  const reduced = useReducedMotion()
  const tab = useDiffStore((s) => s.panelTab[cwd] ?? defaultTab)
  const setPanelTab = useDiffStore((s) => s.setPanelTab)
  const changed = useDiffStore((s) => s.worktrees[cwd]?.diff?.all.length ?? null)
  const annotationCount = useCodeAnnotationsStore((s) => selectWorktreeAnnotations(s, cwd).length)

  useEffect(() => {
    if (hidden) return
    return retainWorktreeWatch(cwd)
  }, [cwd, hidden])

  return (
    <aside
      inert={hidden}
      aria-hidden={hidden}
      className={cn(
        'flex min-w-0 overflow-hidden [contain:layout_style] bg-transparent solid:bg-sidebar text-sidebar-foreground duration-120 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none',
        floating && hidden ? 'transition-[background-color]' : 'transition-[width,background-color]',
        hidden ? 'w-0' : 'w-62'
      )}
    >
      <div className={cn('flex w-62 shrink-0 flex-col', floating ? 'px-2 pt-1' : 'pr-2')}>
        <header className="mb-1 flex h-9 shrink-0 items-center justify-center gap-2 pr-1 pl-1.5 whitespace-nowrap">
          <ToggleGroup
            type="single"
            size="xs"
            value={tab}
            onValueChange={(value) => value && setPanelTab(cwd, value as PanelTab)}
            aria-label={t('panel.viewAria')}
          >
            {(['files', 'changes', 'annotations'] as const).map((value) => {
              const active = value === tab
              const Icon = TAB_ICONS[value]
              const count =
                value === 'changes'
                  ? changed
                  : value === 'annotations' && annotationCount > 0
                    ? annotationCount
                    : null
              return (
                <ToggleGroupItem
                  key={value}
                  value={value}
                  aria-label={t(`panel.${value}`)}
                  title={t(`panel.${value}`)}
                  onPointerDown={(event) => {
                    if (isPrimaryMousePress(event) && !active) setPanelTab(cwd, value)
                  }}
                  className="relative gap-0 rounded-full px-2 font-normal data-[state=on]:bg-transparent! solid:data-[state=on]:bg-transparent! solid:data-[state=on]:text-sidebar-foreground"
                >
                  {active ? (
                    <motion.span
                      layoutId={switchId}
                      data-panel-pill
                      aria-hidden
                      className="pointer-events-none absolute inset-0 rounded-full border border-glass-button-border bg-glass-button-background bg-[image:var(--glass-button-sheen)] shadow-glass-button solid:border-border solid:bg-sidebar-accent solid:bg-none solid:shadow-none"
                      transition={
                        reduced ? { duration: 0 } : { type: 'spring', visualDuration: 0.14, bounce: 0 }
                      }
                    />
                  ) : null}
                  <Icon className="relative" />
                  {!active && value === 'annotations' && annotationCount > 0 ? (
                    <span
                      data-annotations-badge
                      className="relative pl-1 text-xs text-muted-foreground tabular-nums"
                    >
                      {annotationCount}
                    </span>
                  ) : null}
                  <motion.span
                    initial={false}
                    animate={{ width: active ? 'auto' : 0, opacity: active ? 1 : 0 }}
                    transition={{ duration: reduced ? 0 : 0.1, ease: 'easeOut' }}
                    className="relative overflow-hidden"
                  >
                    <span className="flex items-center gap-1.5 pl-1.5">
                      {t(`panel.${value}`)}
                      {count !== null ? (
                        <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
                      ) : null}
                    </span>
                  </motion.span>
                </ToggleGroupItem>
              )
            })}
          </ToggleGroup>
        </header>

        {tab === 'files' ? (
          <FileTree cwd={cwd} hidden={hidden} />
        ) : tab === 'annotations' ? (
          <AnnotationsPanel cwd={cwd} />
        ) : (
          <ChangesPanel cwd={cwd} />
        )}
      </div>
    </aside>
  )
}
