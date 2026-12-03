/**
 * Right-sidebar list of pending file and diff annotations for the active worktree: renders each
 * annotation as a distinct card with a glass-adapted code preview, click-to-jump navigation, inline
 * comment editing, per-item send, and batch send from the footer.
 */
import { useState } from 'react'
import { ChevronDown, LoaderCircle, MessageSquareText, Pencil, Send, Trash2 } from 'lucide-react'
import { formatAnnotationRange, type CodeAnnotation } from '../../../../shared/code-annotations'
import { useT } from '../../hooks/useT'
import { isComposingKey } from '../../lib/shortcuts'
import { cn } from '../../lib/utils'
import { selectWorktreeAnnotations, useCodeAnnotationsStore } from '../../stores/code-annotations'
import { splitPath } from '../diff/file-entry'
import { FileTypeIcon } from '../files/FileTypeIcon'
import { WorkspaceFilter } from '../panel/WorkspaceFilter'
import { Button } from '../ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../ui/empty'
import { Separator } from '../ui/separator'
import { Textarea } from '../ui/textarea'
import { openAnnotationLocation } from './code-annotation-delivery'
import { SessionDestinationMenu } from './SessionDestinationMenu'

export function AnnotationsPanel({ cwd }: { cwd: string }) {
  const t = useT()
  const annotations = useCodeAnnotationsStore((state) => selectWorktreeAnnotations(state, cwd))
  const updateAnnotation = useCodeAnnotationsStore((state) => state.updateAnnotation)
  const removeAnnotations = useCodeAnnotationsStore((state) => state.removeAnnotations)
  const clearWorktree = useCodeAnnotationsStore((state) => state.clearWorktree)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)

  const needle = query.trim().toLocaleLowerCase()
  const filtered = needle
    ? annotations.filter(
        (item) =>
          item.path.toLocaleLowerCase().includes(needle) ||
          item.comment.toLocaleLowerCase().includes(needle) ||
          item.snippet.toLocaleLowerCase().includes(needle)
      )
    : annotations

  function renderBody() {
    if (annotations.length === 0) {
      return (
        <Empty className="min-h-full px-4">
          <EmptyHeader>
            <EmptyMedia className="size-12 rounded-full border border-glass-border bg-glass-button-background text-sidebar-foreground shadow-xs solid:border-border solid:bg-background">
              <MessageSquareText className="size-5" aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{t('annotations.emptyTitle')}</EmptyTitle>
            <EmptyDescription>{t('annotations.emptyDescription')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )
    }
    if (filtered.length === 0) {
      return <div className="px-3 py-2 text-xs text-muted-foreground">{t('file.noMatch')}</div>
    }
    return (
      <div className="flex flex-col gap-2 px-2 pt-0.5 pb-1">
        {filtered.map((annotation) => (
          <AnnotationCard
            key={annotation.id}
            annotation={annotation}
            onUpdate={(comment) => updateAnnotation(cwd, annotation.id, comment)}
            onRemove={() => removeAnnotations(cwd, [annotation.id])}
            onError={setError}
          />
        ))}
      </div>
    )
  }

  return (
    <div data-annotations-panel className="flex min-h-0 flex-1 flex-col">
      <WorkspaceFilter
        label={t('panel.filterAnnotations')}
        value={query}
        onChange={setQuery}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-none pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {renderBody()}
        </div>
      </div>

      {error ? (
        <p role="alert" className="shrink-0 px-3 py-1.5 text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <div className="shrink-0 px-2">
        <Separator />
      </div>
      <footer className="flex shrink-0 items-center gap-2 px-2 py-2">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={annotations.length === 0}
          aria-label={t('annotations.clearAll')}
          className="text-muted-foreground hover:text-destructive solid:hover:text-destructive"
          onClick={() => {
            setError(null)
            clearWorktree(cwd)
          }}
        >
          <Trash2 className="size-3.5" />
          <span>{t('annotations.clear')}</span>
        </Button>
        <span className="flex-1" />
        <SessionDestinationMenu
          cwd={cwd}
          onError={setError}
          disabled={annotations.length === 0}
          getPayload={() => {
            const batch = useCodeAnnotationsStore.getState().byCwd[cwd] ?? []
            if (!batch.length) return null
            return { annotations: [...batch] }
          }}
        >
          {({ busy }) => (
            <Button
              type="button"
              size="xs"
              data-annotations-send-all
              disabled={annotations.length === 0 || busy}
              className="gap-1 rounded-full px-2.5"
            >
              {busy ? (
                <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
              ) : (
                <Send className="size-3" />
              )}
              <span>
                {annotations.length > 0
                  ? t('annotations.sendToAgentCount', { count: annotations.length })
                  : t('annotations.sendToAgent')}
              </span>
              <ChevronDown className="size-3 opacity-75" />
            </Button>
          )}
        </SessionDestinationMenu>
      </footer>
    </div>
  )
}

function previewSnippetLines(snippet: string): string[] {
  return snippet
    .split(/\r?\n/)
    .map((line) => line.replace(/\t/g, '  ').trimEnd())
    .filter((line) => line.trim().length > 0)
    .slice(0, 2)
}

function AnnotationCard({
  annotation,
  onUpdate,
  onRemove,
  onError
}: {
  annotation: CodeAnnotation
  onUpdate: (comment: string) => void
  onRemove: () => void
  onError: (message: string | null) => void
}) {
  const t = useT()
  const { name, directory } = splitPath(annotation.path)
  const rangeLabel = formatAnnotationRange(annotation)
  const [editing, setEditing] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [draftComment, setDraftComment] = useState(annotation.comment)
  const snippetLines = previewSnippetLines(annotation.snippet)

  const saveEdit = () => {
    onUpdate(draftComment)
    setEditing(false)
  }

  return (
    <div
      data-annotation-item={annotation.id}
      data-menu-open={menuOpen || undefined}
      className="group relative flex flex-col gap-1.5 rounded-lg border border-glass-card-border bg-glass-button-background/70 p-2.5 text-xs shadow-glass-card-edge transition-colors hover:bg-glass-button-hover-background/85 solid:border-border solid:bg-card solid:shadow-xs solid:hover:bg-accent/35"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          title={annotation.path}
          onClick={() => openAnnotationLocation(annotation)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          <FileTypeIcon path={annotation.path} className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-medium text-sidebar-foreground">{name}</span>
          {directory ? (
            <span className="min-w-0 shrink truncate text-[11px] text-muted-foreground">
              {directory}
            </span>
          ) : null}
        </button>
        <span className="shrink-0 rounded bg-glass-prompt-foreground/7 px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground tabular-nums transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 group-data-[menu-open]:opacity-0 solid:bg-muted">
          {rangeLabel}
        </span>
      </div>

      <div className="pointer-events-none absolute top-1.5 right-1.5 flex items-center gap-0.5 rounded-md border border-glass-border bg-glass-popover-background/95 p-0.5 opacity-0 shadow-xs transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-data-[menu-open]:pointer-events-auto group-data-[menu-open]:opacity-100 solid:border-border solid:bg-popover">
        <SessionDestinationMenu
          cwd={annotation.cwd}
          onError={onError}
          onOpenChange={setMenuOpen}
          getPayload={() => ({ annotations: [annotation] })}
        >
          {({ busy }) => (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              data-annotation-send-one={annotation.id}
              aria-label={t('annotations.sendOne')}
              title={t('annotations.sendOne')}
              className="size-5 text-muted-foreground hover:text-sidebar-foreground"
            >
              {busy ? (
                <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
              ) : (
                <Send className="size-3" />
              )}
            </Button>
          )}
        </SessionDestinationMenu>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-annotation-edit={annotation.id}
          aria-label={t('annotations.editComment')}
          title={t('annotations.editComment')}
          className="size-5 text-muted-foreground hover:text-sidebar-foreground"
          onClick={() => {
            setDraftComment(annotation.comment)
            setEditing((prev) => !prev)
          }}
        >
          <Pencil className="size-3" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-annotation-remove={annotation.id}
          aria-label={t('annotations.remove')}
          title={t('annotations.remove')}
          className="size-5 text-muted-foreground hover:text-destructive solid:hover:text-destructive"
          onClick={onRemove}
        >
          <Trash2 className="size-3" />
        </Button>
      </div>

      {editing ? (
        <div className="flex flex-col gap-1.5 pt-0.5">
          <Textarea
            autoFocus
            value={draftComment}
            onChange={(event) => setDraftComment(event.target.value)}
            placeholder={t('annotations.commentPlaceholder')}
            className="min-h-14 text-xs"
            onKeyDown={(event) => {
              if (isComposingKey(event.nativeEvent)) return
              if (event.key === 'Escape') {
                event.preventDefault()
                setDraftComment(annotation.comment)
                setEditing(false)
              } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                saveEdit()
              }
            }}
          />
          <div className="flex items-center justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                setDraftComment(annotation.comment)
                setEditing(false)
              }}
            >
              {t('annotations.cancel')}
            </Button>
            <Button type="button" size="xs" onClick={saveEdit}>
              {t('annotations.save')}
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => openAnnotationLocation(annotation)}
          className="flex flex-col gap-1.5 text-left"
        >
          <p
            className={cn(
              'line-clamp-3 leading-relaxed break-words whitespace-pre-wrap text-sidebar-foreground',
              !annotation.comment && 'italic text-muted-foreground'
            )}
          >
            {annotation.comment || t('annotations.noComment')}
          </p>
          {snippetLines.length > 0 ? (
            <div
              data-annotation-snippet
              className="overflow-hidden rounded-md border border-glass-border bg-glass-prompt-foreground/6 px-2 py-1.5 font-mono text-[11px] leading-snug text-sidebar-foreground/80 solid:border-code-border solid:bg-code-background solid:text-code-foreground"
            >
              {snippetLines.map((line, index) => (
                <div
                  key={index}
                  className={cn(
                    'truncate',
                    annotation.source === 'diff' && line.startsWith('+') && 'text-success',
                    annotation.source === 'diff' && line.startsWith('-') && 'text-destructive'
                  )}
                >
                  {line}
                </div>
              ))}
            </div>
          ) : null}
        </button>
      )}
    </div>
  )
}
