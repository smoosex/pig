/**
 * One file in the conversation area: a header that names it and hands it to the desktop, the library's
 * own editor filling the rest.
 *
 * The editor owns the document for as long as its surface is mounted, so the store takes the draft from
 * `onEditChange` rather than feeding it back — and a reload becomes a new surface, keyed by the document
 * and its revision, instead of an update handed to a session that is already in progress. ⌘S is caught on
 * the way down: the editor has a keymap of its own, and saving is the tab's business rather than the
 * editor's. A diff row followed into the tab lands the editor on that line, which is what
 * `useFileLineReveal` holds.
 *
 * Markdown opens on a rendered preview of the draft. The editor stays mounted behind it, so switching
 * views keeps unsaved edits and undo history, and a line reveal switches to the source it needs. The
 * preview resolves relative links and images against the file's own directory, the way a repository
 * browser reads a README, and renders the sanitized HTML READMEs use for layout.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Components } from 'react-markdown'
import { extractFileLinesSnippet, type CodeAnnotation } from '../../../../shared/code-annotations'
import type { Translate } from '../../../../shared/i18n'
import { formatPastedTextSize } from '../../../../shared/pasted-text'
import { worktreeFileUrl, worktreeImageMimeType } from '../../../../shared/worktree-files'
import {
  Editor,
  type EditorChangeEvent,
  type EditorFactory,
  type EditorOptions,
  type FileEditCompleteEvent
} from '@pierre/diffs/edit'
import {
  EditProvider,
  File as FileCode,
  Virtualizer,
  type FileOptions,
  type SelectedLineRange
} from '@pierre/diffs/react'
import { api } from '../../ipc/api'
import {
  clearMarkdownPreviewHighlights,
  resolveClickedGutterAnnotationIcon,
  syncFileShadowAnnotations,
  syncMarkdownPreviewHighlights,
  type MarkdownHighlightHit
} from '../annotations/code-annotation-markers'
import {
  FloatingAnnotationPopover,
  measureShadowSelectionRect,
  type FloatingAnnotationState
} from '../annotations/FloatingAnnotationPopover'
import { createFileSelectionActionElement } from '../annotations/selection-action'
import { splitPath } from '../diff/file-entry'
import { FileImagePreview, type ImageDimensions } from './FileImagePreview'
import { FileTypeIcon } from './FileTypeIcon'
import { fileCodeOptions } from '../diff/diff-options'
import { selectWorktreeAnnotations, useCodeAnnotationsStore } from '../../stores/code-annotations'
import { useDiffStore } from '../../stores/diff'
import {
  fileKey,
  isDirty,
  rememberFileScroll,
  rememberMarkdownPreviewScroll,
  savedFileScroll,
  useFilesStore,
  watchWorktreeFiles,
  type FileDocument
} from '../../stores/files'
import { useT } from '../../hooks/useT'
import { failureMessage } from '../../lib/ipc-error'
import { useDarkMode } from '../../lib/useDarkMode'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { Separator } from '../ui/separator'
import { useFileLineReveal } from './useFileLineReveal'
import { ChevronDown, Code, Eye, MessageSquareText, SquareArrowOutUpRight } from 'lucide-react'
import { FileMarkdownText } from '../FileMarkdownText'
import { cn } from '../../lib/utils'
import { isComposingKey, isShortcutRecording, matchesShortcut } from '../../lib/shortcuts'
import { useSessionsStore } from '../../stores/sessions'
import { fileTabId } from '../../stores/sessions/tabs-slice'
import { headingSlug, markdownImageSrc, markdownImageSrcSet, markdownTarget } from './markdown-links'

const MARKDOWN_PATH = /\.(md|markdown)$/i
const SVG_PATH = /\.svg$/i

function svgDraftUrl(text: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`
}

function normalizeMarkdownLine(line: string): string {
  return line
    .replace(/^\s*(?:>+|\*|-|\+|\d+\.|#+)\s*/, '')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function locateSnippetLines(contents: string, snippet: string): { startLine: number; endLine: number } {
  const index = contents.indexOf(snippet)
  if (index >= 0) {
    const startLine = contents.slice(0, index).split(/\r?\n/).length
    const span = snippet.split(/\r?\n/).length
    return { startLine, endLine: startLine + Math.max(0, span - 1) }
  }
  const sourceLines = contents.split(/\r?\n/).map(normalizeMarkdownLine)
  const targetLines = snippet
    .split(/\r?\n/)
    .map(normalizeMarkdownLine)
    .filter(Boolean)
  if (targetLines.length > 0) {
    const first = targetLines[0]!
    const last = targetLines.at(-1)!
    const startIdx = sourceLines.findIndex((line) => line.length > 0 && line.includes(first))
    if (startIdx >= 0) {
      let endIdx = startIdx
      if (targetLines.length > 1) {
        const searchLimit = Math.min(sourceLines.length - 1, startIdx + targetLines.length * 3)
        for (let i = startIdx + 1; i <= searchLimit; i += 1) {
          if (sourceLines[i]!.includes(last)) {
            endIdx = i
            break
          }
        }
      }
      return { startLine: startIdx + 1, endLine: Math.max(startIdx + 1, endIdx + 1) }
    }
  }
  return { startLine: 1, endLine: Math.max(1, snippet.split(/\r?\n/).length) }
}

const createEditor: EditorFactory<undefined, undefined> = (type, options, editStateKey) =>
  new Editor(type, options, editStateKey)

export default function FileView({ cwd, path }: { cwd: string; path: string }) {
  const document = useFilesStore((state) => state.documents[fileKey(cwd, path)])
  const openDocument = useFilesStore((state) => state.openDocument)
  const setDraft = useFilesStore((state) => state.setDraft)
  const saveDocument = useFilesStore((state) => state.saveDocument)
  const reloadDocument = useFilesStore((state) => state.reloadDocument)
  const worktreeAnnotations = useCodeAnnotationsStore((state) =>
    selectWorktreeAnnotations(state, cwd)
  )
  const fileAnnotations = useMemo(
    () => worktreeAnnotations.filter((item) => item.source === 'file' && item.path === path),
    [path, worktreeAnnotations]
  )
  const allPathAnnotationsCount = useMemo(
    () => worktreeAnnotations.filter((item) => item.path === path).length,
    [path, worktreeAnnotations]
  )
  const t = useT()
  const dark = useDarkMode()
  // The menu's answer arrives after it closes, so it is the pane that has to say anything about it. The
  // header is not remounted when the tab switches to another file, so the message is dropped on the way.
  const [actionError, setActionError] = useState<string | null>(null)
  const [previewFloating, setPreviewFloating] = useState<FloatingAnnotationState | null>(null)
  const markdownHitsRef = useRef<MarkdownHighlightHit[]>([])

  useEffect(() => {
    watchWorktreeFiles()
    void openDocument(cwd, path)
  }, [cwd, path, openDocument])

  useEffect(() => {
    setActionError(null)
    setPreviewFloating(null)
  }, [cwd, path])

  // View mode and scroll offsets live in the files store so switching tabs (or refreshing on disk)
  // preserves the reader's exact place until the file tab itself is closed.
  const key = fileKey(cwd, path)
  const sourceChosen = useFilesStore((state) => Boolean(state.sourceViews[key]))
  const setShowSource = useFilesStore((state) => state.setShowSource)
  const showSource = (source: boolean) => {
    setPreviewFloating(null)
    setShowSource(cwd, path, source)
  }
  const revealPending = useFilesStore((state) => state.reveal?.cwd === cwd && state.reveal?.path === path)
  useEffect(() => {
    if (revealPending) setShowSource(cwd, path, true)
  }, [revealPending, cwd, path, setShowSource])

  // The line a diff row asked for, and the editor that can be told about it.
  const reveal = useFileLineReveal(cwd, path, document)

  const handleEditChange = useCallback(
    (text: string) => {
      if (useFilesStore.getState().documents[key]?.text === text) return
      setDraft(cwd, path, text)
      useSessionsStore.getState().pinFileTab?.(fileTabId(cwd, path))
    },
    [cwd, key, path, setDraft]
  )

  const runExternal = (run: () => Promise<unknown>) => {
    setActionError(null)
    void run().catch((error: unknown) => setActionError(failureMessage(error)))
  }

  const previewRef = useRef<HTMLDivElement>(null)
  const openFileTab = useSessionsStore((state) => state.openFileTab)
  const previewComponents = useMemo<Components>(() => {
    // Footnotes and HTML anchors carry ids, which the sanitizer prefixes with `user-content-`;
    // headings have none, so they are matched by GitHub's slug of their text.
    const scrollToAnchor = (slug: string) => {
      const preview = previewRef.current
      if (!preview) return
      const ids = new Set([slug, `user-content-${slug}`])
      const target =
        [...preview.querySelectorAll<HTMLElement>('[id]')].find((element) => ids.has(element.id)) ??
        [...preview.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')].find(
          (heading) => headingSlug(heading.textContent ?? '') === slug.toLowerCase()
        )
      target?.scrollIntoView({ block: 'start' })
    }
    return {
      a: ({ id, href = '', children }) => {
        const target = markdownTarget(path, href)
        return (
          <a
            id={id}
            href={href}
            className="text-link underline underline-offset-2"
            {...(target.kind === 'external' ? { target: '_blank', rel: 'noreferrer' } : {})}
            onClick={(event) => {
              if (target.kind === 'external') return
              // Everything else stays inside the app: the window would resolve it against its own URL.
              event.preventDefault()
              if (target.kind === 'anchor') scrollToAnchor(target.slug)
              else if (target.kind === 'file' && target.path === path) {
                if (target.slug) scrollToAnchor(target.slug)
              } else if (target.kind === 'file') {
                runExternal(() => openFileTab(cwd, target.path, { preview: true }))
              }
            }}
          >
            {children}
          </a>
        )
      },
      img: ({ src, alt, title, width, height }) => (
        <img
          src={typeof src === 'string' ? markdownImageSrc(cwd, path, src) : undefined}
          alt={alt}
          title={title}
          width={width}
          height={height}
          className="inline max-w-full"
        />
      ),
      source: ({ srcSet, media, type, sizes }) => {
        const resolved = typeof srcSet === 'string' ? markdownImageSrcSet(cwd, path, srcSet) : undefined
        return resolved ? <source srcSet={resolved} media={media} type={type} sizes={sizes} /> : null
      }
    }
  }, [cwd, path, openFileTab])

  const { name, directory } = splitPath(path)
  const imageMime = worktreeImageMimeType(path)
  const rasterImagePath = imageMime !== null && imageMime !== 'image/svg+xml'
  const dirty = document ? isDirty(document) : false
  const saving = document?.saving === true
  const markdown = MARKDOWN_PATH.test(path) && document?.status === 'ready' && document.preview === 'text'
  const svgText = SVG_PATH.test(path) && document?.status === 'ready' && document.preview === 'text'
  const canTogglePreview = markdown || svgText
  // A pending reveal shows the source in the same commit, so the editor is visible when it is focused.
  const previewing = canTogglePreview && !sourceChosen && !revealPending
  const imageOnly = document?.status === 'ready' && document.preview === 'image'
  const showingImage = imageOnly || (svgText && previewing)
  const [imageDimensions, setImageDimensions] = useState<({ key: string } & ImageDimensions) | null>(null)
  const activeDimensions = imageDimensions?.key === key ? imageDimensions : null
  const imageMeta = showingImage
    ? [
        activeDimensions ? `${activeDimensions.width} × ${activeDimensions.height}` : null,
        document?.bytes !== null && document?.bytes !== undefined
          ? formatPastedTextSize(document.bytes)
          : null
      ]
        .filter(Boolean)
        .join(' · ')
    : ''
  const [editorWarmKey, setEditorWarmKey] = useState<string | null>(null)
  const mountEditor = !previewing || dirty || editorWarmKey === key

  useEffect(() => {
    if (document?.status !== 'ready' || document.preview !== 'text') return
    if (editorWarmKey === key) return
    if (!previewing || dirty) {
      setEditorWarmKey(key)
      return
    }
    if (typeof window.requestIdleCallback === 'function') {
      const idle = window.requestIdleCallback(() => setEditorWarmKey(key), { timeout: 300 })
      return () => window.cancelIdleCallback(idle)
    }
    const timer = window.setTimeout(() => setEditorWarmKey(key), 0)
    return () => window.clearTimeout(timer)
  }, [dirty, document?.preview, document?.status, editorWarmKey, key, previewing])

  // Sync W3C CSS Custom Highlights on rendered Markdown preview whenever text or saved annotations change.
  useLayoutEffect(() => {
    if (!markdown || !previewing) {
      markdownHitsRef.current = []
      clearMarkdownPreviewHighlights()
      return
    }
    markdownHitsRef.current = syncMarkdownPreviewHighlights(previewRef.current, fileAnnotations)
    return () => clearMarkdownPreviewHighlights()
  }, [document?.text, fileAnnotations, markdown, previewing])

  // Restore and track Markdown preview scroll position across tab switches, preview toggles, and disk updates.
  useLayoutEffect(() => {
    if (!markdown || !previewing) return
    const preview = previewRef.current
    if (!preview) return
    const targetTop = savedFileScroll(key).previewScrollTop
    let frame = 0
    let tries = 0
    let cancelled = false
    const stop = () => {
      cancelled = true
      if (frame) cancelAnimationFrame(frame)
    }
    if (targetTop > 0) {
      const restore = () => {
        if (cancelled || !preview.isConnected) return
        preview.scrollTop = targetTop
        if (preview.scrollTop < targetTop && tries++ < 30) {
          frame = requestAnimationFrame(restore)
        }
      }
      restore()
    }
    const onScroll = () => {
      if (!preview.isConnected) return
      // Avoid overwriting a saved offset before async layout has given the container scrollable height.
      if (preview.scrollTop === 0 && targetTop > 0 && !cancelled && preview.scrollHeight <= preview.clientHeight) {
        return
      }
      rememberMarkdownPreviewScroll(key, preview.scrollTop)
    }
    preview.addEventListener('scroll', onScroll, { passive: true })
    preview.addEventListener('wheel', stop, { passive: true })
    preview.addEventListener('pointerdown', stop)
    preview.addEventListener('touchstart', stop, { passive: true })
    return () => {
      stop()
      preview.removeEventListener('scroll', onScroll)
      preview.removeEventListener('wheel', stop)
      preview.removeEventListener('pointerdown', stop)
      preview.removeEventListener('touchstart', stop)
    }
  }, [markdown, previewing, key, document?.revision])

  const handleMarkdownPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !document) return
    const target = event.target
    if (target instanceof Element && target.closest('a, button, textarea, input, [role="menuitem"]')) {
      return
    }
    const preview = previewRef.current
    const selection = window.getSelection()
    if (!preview || !selection) return
    if (selection.rangeCount === 0 || selection.isCollapsed) {
      // Single click on highlighted annotated Markdown text opens the floating inspector.
      const x = event.clientX
      const y = event.clientY
      if (Number.isFinite(x) && Number.isFinite(y)) {
        const matched = markdownHitsRef.current.filter(({ range }) =>
          [...range.getClientRects()].some(
            (r) => x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2
          )
        )
        if (matched.length > 0) {
          const box = matched[0]!.range.getBoundingClientRect()
          setPreviewFloating({
            stage: 'inspect',
            cwd,
            annotationIds: matched.map((m) => m.annotation.id),
            anchorRect: { left: x - 16, top: box.top || y, width: 32, height: box.height || 18 }
          })
        }
      }
      return
    }
    const range = selection.getRangeAt(0)
    if (!preview.contains(range.commonAncestorContainer)) return
    const snippet = selection.toString().trim()
    if (!snippet) return
    const { startLine, endLine } = locateSnippetLines(document.text, snippet)
    const clonedRange = range.cloneRange()
    const readRect = () => {
      const box = clonedRange.getBoundingClientRect()
      if (box.width > 0 || box.height > 0) {
        return { left: box.left, top: box.top, width: box.width, height: box.height }
      }
      return {
        left: Number.isFinite(event.clientX) ? event.clientX : 64,
        top: Number.isFinite(event.clientY) ? event.clientY : 64,
        width: 1,
        height: 1
      }
    }
    setPreviewFloating({
      stage: 'trigger',
      anchorRect: readRect(),
      resolveAnchorRect: readRect,
      selectionSource: 'text',
      draft: {
        cwd,
        path,
        source: 'file',
        startLine,
        endLine,
        snippet
      }
    })
  }

  return (
    <div
      className="glass-code-surface flex min-h-0 flex-1 flex-col"
      onKeyDownCapture={(event) => {
        if (isShortcutRecording() || isComposingKey(event.nativeEvent) || !matchesShortcut(event.nativeEvent, 'file.save')) return
        event.preventDefault()
        if (dirty && !saving) void saveDocument(cwd, path)
      }}
    >
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-glass-border px-3 solid:border-border">
        <FileTypeIcon path={path} className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate text-xs font-medium" title={path}>
          {name}
        </span>
        {directory ? (
          <span className="min-w-0 truncate text-xs text-muted-foreground">{directory}</span>
        ) : null}
        <span className="flex-1" />
        {allPathAnnotationsCount > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-file-annotation-badge
            aria-label={t('annotations.fileCountAria', { count: allPathAnnotationsCount })}
            title={t('annotations.fileCountAria', { count: allPathAnnotationsCount })}
            className="gap-1 rounded-full px-2 text-warning hover:text-warning solid:hover:text-warning"
            onClick={() => {
              const diffStore = useDiffStore.getState()
              diffStore.setReviewOpen(true)
              diffStore.setPanelTab(cwd, 'annotations')
            }}
          >
            <MessageSquareText className="size-3.5" />
            <span className="tabular-nums">{allPathAnnotationsCount}</span>
          </Button>
        ) : null}
        {imageMeta ? (
          <span data-file-image-meta className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {imageMeta}
          </span>
        ) : null}
        {canTogglePreview ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground"
            data-markdown-view-toggle
            aria-label={previewing ? t('file.showSource') : t('file.showPreview')}
            title={previewing ? t('file.showSource') : t('file.showPreview')}
            onClick={() => showSource(previewing)}
          >
            {previewing ? <Code /> : <Eye />}
          </Button>
        ) : null}
        {!rasterImagePath && document?.preview !== 'image' ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-muted-foreground"
            disabled={!dirty || saving}
            onClick={() => void saveDocument(cwd, path)}
          >
            {saving ? t('file.saving') : t('file.save')}
          </Button>
        ) : null}
        <div className="inline-flex h-6 shrink-0 items-center rounded-full border border-glass-button-border bg-glass-button-background bg-[image:var(--glass-button-sheen)] shadow-glass-button solid:border-border solid:bg-background solid:bg-none solid:shadow-none solid:dark:border-input solid:dark:bg-input/30">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={t('file.openDefault')}
            title={t('file.openDefault')}
            className="h-full rounded-l-full rounded-r-none border-0 pl-2.5 pr-1.5 text-glass-prompt-foreground active:translate-y-0 solid:text-foreground"
            onClick={() => runExternal(() => api.openFileExternally(cwd, path))}
          >
            <SquareArrowOutUpRight className="size-3.5" />
          </Button>
          <Separator orientation="vertical" className="my-1 bg-glass-border solid:bg-border" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label={t('file.openWith')}
                title={t('file.openWith')}
                className="h-full rounded-l-none rounded-r-full border-0 pl-1.5 pr-2 text-muted-foreground"
              >
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => runExternal(() => api.openFileExternally(cwd, path))}>
                  {t('file.openDefault')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => runExternal(() => api.revealFileExternally(cwd, path))}>
                  {t('file.reveal')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => runExternal(() => api.saveFileAs(cwd, path))}>
                  {t('file.saveAs')}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {document?.stale ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-border bg-warning-background px-3 py-1.5 text-xs text-warning">
          <span className="min-w-0 flex-1 truncate">{t('file.changedOnDisk')}</span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-warning"
            onClick={() => void reloadDocument(cwd, path)}
          >
            {t('file.reload')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-warning"
            disabled={saving}
            onClick={() => void saveDocument(cwd, path, true)}
          >
            {t('file.overwrite')}
          </Button>
        </div>
      ) : document?.refreshError ? (
        // No overwrite here: nothing is known about the bytes on disk, so the only honest offer is a retry.
        <div className="flex shrink-0 items-center gap-2 border-b border-border bg-warning-background px-3 py-1.5 text-xs text-warning">
          <span className="min-w-0 flex-1 truncate">
            {t('file.readFailed', { error: document.refreshError })}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-warning"
            onClick={() => void reloadDocument(cwd, path)}
          >
            {t('file.reload')}
          </Button>
        </div>
      ) : null}

      {actionError ? (
        <p className="shrink-0 border-b border-border px-3 py-1.5 text-xs text-destructive" role="alert">
          {t('file.openFailed', { error: actionError })}
        </p>
      ) : null}

      {document?.saveError ? (
        <p className="shrink-0 border-b border-border px-3 py-1.5 text-xs text-destructive" role="alert">
          {t('file.saveFailed', { error: document.saveError })}
        </p>
      ) : null}

      {document?.status === 'ready' && document.preview === 'text' ? (
        // The editor keeps its layout under the preview: hiding it with display would make the virtualizer
        // measure and paint from scratch when the source comes back, which shows as a flash.
        <div className="relative flex min-h-0 flex-1 flex-col">
          {markdown && previewing ? (
            <>
              <div
                ref={previewRef}
                data-markdown-preview
                onPointerUp={handleMarkdownPointerUp}
                className="absolute inset-0 z-10 overflow-y-auto px-6 py-4"
              >
                <FileMarkdownText
                  className="mx-auto max-w-3xl text-sm"
                  text={document.text}
                  overrides={previewComponents}
                />
              </div>
              <FloatingAnnotationPopover
                state={previewFloating}
                onOpenComposer={() =>
                  setPreviewFloating((current) =>
                    current && current.stage === 'trigger'
                      ? { ...current, stage: 'composer' }
                      : current
                  )
                }
                onClose={() => setPreviewFloating(null)}
              />
            </>
          ) : svgText && previewing ? (
            <FileImagePreview
              key={`preview:${key}`}
              surfaceKey={key}
              src={dirty ? svgDraftUrl(document.text) : worktreeFileUrl(cwd, path, document.revision)}
              alt={name}
              className="absolute inset-0 z-10"
              onDimensions={(dims) => setImageDimensions(dims ? { key, ...dims } : null)}
              onReload={() => void reloadDocument(cwd, path)}
            />
          ) : null}
          {mountEditor ? (
            <FileSurface
              key={key}
              cwd={cwd}
              surfaceKey={key}
              path={path}
              revision={document.revision}
              dark={dark}
              hidden={previewing}
              revealPending={Boolean(revealPending)}
              annotateSelectionLabel={t('annotations.annotateSelection')}
              markedLabel={t('annotations.markedLabel')}
              annotations={fileAnnotations}
              editorOptions={reveal.editorOptions}
              onDetach={reveal.onDetach}
              onEditChange={handleEditChange}
            />
          ) : null}
        </div>
      ) : imageOnly ? (
        <FileImagePreview
          key={key}
          surfaceKey={key}
          src={worktreeFileUrl(cwd, path, document.revision)}
          alt={name}
          onDimensions={(dims) => setImageDimensions(dims ? { key, ...dims } : null)}
          onReload={() => void reloadDocument(cwd, path)}
        />
      ) : (
        // A read that failed is the one preview with a way out of it: nothing about the file itself says
        // it is unreadable, so the tab offers the read again rather than making the reader close it.
        <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">{notice(document, imageMime !== null, t)}</span>
          {document?.status === 'error' ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="shrink-0"
              onClick={() => void reloadDocument(cwd, path)}
            >
              {t('file.reload')}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  )
}

/**
 * Editable code surface keyed by `fileKey(cwd, path)` (without revision) so external disk updates
 * replace `file` in place inside the live `<Virtualizer>` rather than tearing down the scroll viewport.
 * Across tab switches or explicit reloads, `editStateKey` retains same-revision editor state while
 * `savedFileScroll` restores the exact `scrollTop` / `scrollLeft` once virtualized content settles.
 */
const FileSurface = memo(function FileSurface({
  cwd,
  surfaceKey,
  path,
  revision,
  dark,
  hidden,
  revealPending,
  annotateSelectionLabel,
  markedLabel,
  annotations,
  editorOptions,
  onDetach,
  onEditChange
}: {
  cwd: string
  surfaceKey: string
  path: string
  revision: number
  dark: boolean
  hidden: boolean
  revealPending: boolean
  annotateSelectionLabel: string
  markedLabel: string
  annotations: readonly CodeAnnotation[]
  editorOptions: { onAttach: (editor: Editor<'file', undefined, undefined>) => void }
  onDetach: () => void
  onEditChange: (text: string) => void
}) {
  // Recompute `file` only when `revision` changes (load / disk reload); typing updates the store
  // draft without changing `revision`, so memo keeps `FileSurface` quiet across keystrokes.
  const file = useMemo(
    () => ({ name: path, contents: useFilesStore.getState().documents[surfaceKey]?.text ?? '' }),
    [path, revision, surfaceKey]
  )
  const labelRef = useRef(annotateSelectionLabel)
  labelRef.current = annotateSelectionLabel
  const markedLabelRef = useRef(markedLabel)
  markedLabelRef.current = markedLabel
  const annotationsRef = useRef(annotations)
  annotationsRef.current = annotations
  const hasSyncedAnnotationsRef = useRef(false)
  const hostRef = useRef<HTMLDivElement>(null)
  const lastPointerRef = useRef({ x: 64, y: 64 })

  const [floating, setFloating] = useState<{
    state: FloatingAnnotationState
    selectedLines: SelectedLineRange | null
  } | null>(null)
  const closeFloating = useCallback(() => setFloating(null), [])

  useEffect(() => {
    setFloating(null)
  }, [cwd, path, hidden])

  useLayoutEffect(() => {
    if (annotations.length === 0 && !hasSyncedAnnotationsRef.current) return
    syncFileShadowAnnotations(hostRef.current, annotations, markedLabel)
    hasSyncedAnnotationsRef.current = annotations.length > 0
  }, [annotations, markedLabel, revision])

  const options = useMemo<FileOptions<undefined, undefined>>(
    () => ({
      ...fileCodeOptions(dark),
      enableLineSelection: true,
      onLineSelectionEnd: (range: SelectedLineRange | null) => {
        if (!range) {
          setFloating(null)
          return
        }
        const startLine = Math.min(range.start, range.end)
        const endLine = Math.max(range.start, range.end)
        const pointerSnapshot = { ...lastPointerRef.current }
        const resolveAnchorRect = () =>
          measureShadowSelectionRect(hostRef.current, pointerSnapshot)
        const currentText = useFilesStore.getState().documents[surfaceKey]?.text ?? ''
        setFloating({
          selectedLines: { start: startLine, end: endLine },
          state: {
            stage: 'trigger',
            anchorRect: resolveAnchorRect(),
            resolveAnchorRect,
            selectionSource: 'lines',
            draft: {
              cwd,
              path,
              source: 'file',
              startLine,
              endLine,
              snippet: extractFileLinesSnippet(currentText, startLine, endLine)
            }
          }
        })
      },
      onPostRender: (_node, _instance, phase) => {
        if (phase === 'unmount') return
        if (annotationsRef.current.length === 0 && !hasSyncedAnnotationsRef.current) return
        syncFileShadowAnnotations(
          hostRef.current,
          annotationsRef.current,
          markedLabelRef.current
        )
        hasSyncedAnnotationsRef.current = annotationsRef.current.length > 0
      }
    }),
    [cwd, dark, path, surfaceKey]
  )

  const mergedEditorOptions = useMemo<EditorOptions<'file', undefined, undefined>>(
    () => ({
      ...editorOptions,
      enabledSelectionAction: true,
      renderSelectionAction: (context) =>
        createFileSelectionActionElement(
          context,
          labelRef.current,
          ({ startLine, endLine, snippet, anchorRect }) => {
            const currentText = useFilesStore.getState().documents[surfaceKey]?.text ?? ''
            setFloating({
              selectedLines: { start: startLine, end: endLine },
              state: {
                stage: 'composer',
                anchorRect,
                draft: {
                  cwd,
                  path,
                  source: 'file',
                  startLine,
                  endLine,
                  snippet: extractFileLinesSnippet(currentText, startLine, endLine, snippet)
                }
              }
            })
          }
        )
    }),
    [cwd, editorOptions, path, surfaceKey]
  )

  const revealRef = useRef(revealPending)
  revealRef.current = revealPending

  useEffect(() => () => onDetach(), [onDetach])

  useLayoutEffect(() => {
    const scroller = hostRef.current?.firstElementChild
    if (!(scroller instanceof HTMLElement)) return
    const target = savedFileScroll(surfaceKey)
    let frame = 0
    let tries = 0
    let cancelled = false
    const stop = () => {
      cancelled = true
      if (frame) cancelAnimationFrame(frame)
    }

    if (!revealRef.current && (target.scrollTop > 0 || target.scrollLeft > 0)) {
      const restore = () => {
        if (cancelled || revealRef.current || !scroller.isConnected) return
        if (target.scrollTop > 0) scroller.scrollTop = target.scrollTop
        if (target.scrollLeft > 0) scroller.scrollLeft = target.scrollLeft
        const needsMore =
          (target.scrollTop > 0 && scroller.scrollTop < target.scrollTop) ||
          (target.scrollLeft > 0 && scroller.scrollLeft < target.scrollLeft)
        if (needsMore && tries++ < 60) {
          frame = requestAnimationFrame(restore)
        }
      }
      restore()
    }

    const onScroll = () => {
      if (hidden || !scroller.isConnected) return
      // Ignore transient 0,0 scroll events before the virtualizer has expanded its content height.
      if (
        scroller.scrollTop === 0 &&
        scroller.scrollLeft === 0 &&
        (target.scrollTop > 0 || target.scrollLeft > 0) &&
        !cancelled &&
        scroller.scrollHeight <= scroller.clientHeight
      ) {
        return
      }
      rememberFileScroll(surfaceKey, scroller.scrollTop, scroller.scrollLeft)
    }

    scroller.addEventListener('scroll', onScroll, { passive: true })
    scroller.addEventListener('wheel', stop, { passive: true })
    scroller.addEventListener('pointerdown', stop)
    scroller.addEventListener('touchstart', stop, { passive: true })
    scroller.addEventListener('keydown', stop)
    return () => {
      stop()
      scroller.removeEventListener('scroll', onScroll)
      scroller.removeEventListener('wheel', stop)
      scroller.removeEventListener('pointerdown', stop)
      scroller.removeEventListener('touchstart', stop)
      scroller.removeEventListener('keydown', stop)
    }
  }, [surfaceKey, revision, hidden])

  return (
    <EditProvider createEditor={createEditor}>
      <div
        ref={hostRef}
        className="flex min-h-0 flex-1 flex-col"
        onPointerDownCapture={(event) => {
          if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
            lastPointerRef.current = { x: event.clientX, y: event.clientY }
          }
          const hit = resolveClickedGutterAnnotationIcon(event.nativeEvent, annotations)
          if (!hit) return
          event.preventDefault()
          event.stopPropagation()
          setFloating({
            selectedLines: null,
            state: {
              stage: 'inspect',
              cwd,
              annotationIds: hit.annotations.map((ann) => ann.id),
              anchorRect: hit.anchorRect
            }
          })
        }}
      >
        {/* No block gap around the code: the opaque gutter would otherwise stop short of the header and the
            card edge, with the glass backplate showing through above and below it. */}
        <Virtualizer
          className={cn(
            'min-h-0 flex-1 overflow-auto [--diffs-gap-block:0px]',
            hidden && 'invisible'
          )}
        >
          <FileCode
            file={file}
            options={options}
            editorOptions={mergedEditorOptions}
            editStateKey={`${surfaceKey}:${revision}`}
            edit
            selectedLines={floating?.selectedLines ?? null}
            onEditChange={(event: EditorChangeEvent<'file', undefined, undefined>) =>
              onEditChange(event.file.contents)
            }
            onEditComplete={(_event: FileEditCompleteEvent<undefined, undefined>) =>
              'accept' as const
            }
          />
        </Virtualizer>
        {!hidden ? (
          <FloatingAnnotationPopover
            state={floating?.state ?? null}
            onOpenComposer={() =>
              setFloating((current) =>
                current && current.state.stage === 'trigger'
                  ? { ...current, state: { ...current.state, stage: 'composer' } }
                  : current
              )
            }
            onClose={closeFloating}
          />
        ) : null}
      </div>
    </EditProvider>
  )
})

function notice(document: FileDocument | undefined, isImage: boolean, t: Translate): string {
  if (!document || document.status === 'loading') return t('file.loading')
  if (document.status === 'error') return document.error ?? t('file.unreadable')
  switch (document.preview) {
    case 'binary':
      return t('file.ignoredBinary')
    case 'too-large':
      return isImage ? t('file.ignoredLargeImage') : t('file.ignoredLarge')
    case 'link':
      return t('file.ignoredSymlink')
    default:
      return t('file.missing')
  }
}
