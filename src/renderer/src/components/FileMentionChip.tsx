import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Components } from 'react-markdown'
import { Check, Copy, Folder } from 'lucide-react'
import { toast } from 'sonner'
import {
  isOpenedWorkspaceRoot,
  matchOpenedWorkspaceFile,
  parseInlineCodeFileLink,
  parseMarkdownFileLink,
  resolveChatMarkdownImageSrc,
  type ParsedFileTarget
} from '../../../shared/file-links'
import { baseName } from '../../../shared/paths'
import { api, type FileMentionInfo } from '../ipc/api'
import { useT } from '../hooks/useT'
import { relativeTime } from '../lib/relative-time'
import { failureMessage } from '../lib/ipc-error'
import { cn } from '../lib/utils'
import { useSessionFileChanges } from '../stores/file-changes'
import { useFilesStore } from '../stores/files'
import { useSessionsStore, type ProjectGroup } from '../stores/sessions'
import { FileTypeIcon } from './files/FileTypeIcon'
import { ImageCopyContextMenu } from './ImageCopyContextMenu'
import { ImageGalleryContext, ImagePreview } from './ImagePreview'
import {
  INLINE_CODE_CLASS,
  MarkdownImageContext,
  MarkdownInlineCodeContext,
  MarkdownLinkContext
} from './MarkdownText'
import { Button } from './ui/button'
import { HoverCard, HoverCardContent, HoverCardTrigger } from './ui/hover-card'
import { INLINE_CHIP_CLASS } from './inline-chip'
import { FileChangeCounts } from './turn/TurnFileChanges'

export interface FileMentionContextValue {
  cwd: string | null
  sessionId: string | null
  preferredCwds?: readonly string[]
  onOpenWorkspaceFile?: (cwd: string, relativePath: string, line?: number | null) => void
}

/**
 * The worktree a chip or reply link resolves relative paths against, and the session whose recorded
 * edits the hover card counts. Tiptap renders node views through portals inside EditorContent, so the
 * composer provides it around the editor the same way a turn or Bot reply does.
 */
export const FileMentionContext = createContext<FileMentionContextValue>({ cwd: null, sessionId: null })

/**
 * Optional interceptor for out-of-workspace local file links (e.g. external agent plans/documents).
 * Provided separately from `FileMentionContext` so per-turn `FileMentionProvider` wrappers do not
 * clobber it; returning `true` handles the click inside Pig instead of launching the OS default app.
 */
export const LocalFileOpenOverrideContext = createContext<((absolutePath: string) => boolean) | null>(null)

/** Suppresses nested inline-code file hover cards when `` [`window.ts`](src/main/window.ts) `` is already wrapped by `<a>`. */
const InsideMarkdownLinkContext = createContext(false)

/** Provides `@file` chip scope plus Markdown link and inline-code file reference rendering for a conversation surface. */
export function FileMentionProvider({
  value,
  children
}: {
  value: FileMentionContextValue
  children?: ReactNode
}) {
  return (
    <FileMentionContext.Provider value={value}>
      <MarkdownLinkContext.Provider value={MarkdownFileLink}>
        <MarkdownImageContext.Provider value={MarkdownChatImage}>
          <MarkdownInlineCodeContext.Provider value={MarkdownInlineCode}>
            {children}
          </MarkdownInlineCodeContext.Provider>
        </MarkdownImageContext.Provider>
      </MarkdownLinkContext.Provider>
    </FileMentionContext.Provider>
  )
}

type InfoState =
  | { status: 'loading' }
  | { status: 'ready'; info: FileMentionInfo }
  | { status: 'error'; message: string }

/** Splits the absolute path so the directory can truncate while the name stays whole. */
function splitPath(path: string): { directory: string; name: string } {
  const name = baseName(path)
  return { directory: path.slice(0, path.length - name.length), name }
}

// Coalesces `projects` subscriptions behind a single store listener so 60fps `runtime` streaming
// updates do not wake every inline `<code>`, link, image, and `@file` chip in a conversation.
const projectListeners = new Set<() => void>()
let unsubscribeProjectsStore: (() => void) | null = null
const emptyProjects: ProjectGroup[] = []

function subscribeProjects(listener: () => void): () => void {
  if (projectListeners.size === 0 && typeof useSessionsStore.subscribe === 'function') {
    unsubscribeProjectsStore = useSessionsStore.subscribe((state, previous) => {
      if (state.projects === previous.projects) return
      for (const notify of projectListeners) notify()
    })
  }
  projectListeners.add(listener)
  return () => {
    projectListeners.delete(listener)
    if (projectListeners.size === 0 && unsubscribeProjectsStore) {
      unsubscribeProjectsStore()
      unsubscribeProjectsStore = null
    }
  }
}

function readProjects(): ProjectGroup[] {
  return typeof useSessionsStore.getState === 'function'
    ? (useSessionsStore.getState().projects ?? emptyProjects)
    : emptyProjects
}

function useOpenedProjects(): ProjectGroup[] {
  if (typeof useSessionsStore.subscribe !== 'function') {
    return useSessionsStore((state) => state.projects)
  }
  return useSyncExternalStore(subscribeProjects, readProjects, () => emptyProjects)
}

function FileHoverEdits({
  editsCwd,
  editsRelativePath
}: {
  editsCwd: string | null
  editsRelativePath: string | null
}) {
  const t = useT()
  const { cwd, sessionId } = useContext(FileMentionContext)
  const matchesSession = editsRelativePath && (!cwd || editsCwd === cwd)
  const sessionFiles = useSessionFileChanges(matchesSession ? sessionId : null)?.files
  const edits = sessionFiles?.find((file) => file.relativePath === editsRelativePath)
  if (!edits) return null
  return (
    <p className="flex gap-1.5 text-xs text-muted-foreground">
      <span>{t('fileMention.edited')}</span>
      <FileChangeCounts file={edits} />
    </p>
  )
}

const HOVER_OPEN_DELAY = 300
const HOVER_CLOSE_DELAY = 100

type AnchorRect = { top: number; left: number; width: number; height: number }

type HoverTriggerProps = {
  ref: (element: HTMLElement | null) => void
  onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerLeave: () => void
  onFocus: () => void
  onBlur: () => void
}

function MountedFileHoverCard({
  anchor,
  displayPath,
  line,
  editsCwd,
  editsRelativePath,
  canLoad,
  state,
  onEnterContent,
  onLeaveContent,
  onDismiss
}: {
  anchor: AnchorRect
  displayPath: string
  line?: number | null
  editsCwd: string | null
  editsRelativePath: string | null
  canLoad: boolean
  state: InfoState
  onEnterContent: () => void
  onLeaveContent: () => void
  onDismiss: () => void
}) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const readyInfo = state.status === 'ready' ? state.info : null
  const absolutePath = readyInfo && readyInfo.kind !== 'missing' ? readyInfo.absolutePath : displayPath
  const { directory, name } = splitPath(absolutePath)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDismiss()
    }
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && contentRef.current?.contains(event.target)) return
      onDismiss()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [onDismiss])

  const copy = async () => {
    await navigator.clipboard.writeText(absolutePath)
    setCopied(true)
  }

  // Portal the fixed anchor to document.body so viewport coordinates from getBoundingClientRect()
  // are not shifted by ancestor layout-containment blocks (SplitPaneContainer, MessageScroller).
  return createPortal(
    <HoverCard open>
      <HoverCardTrigger asChild>
        <span
          aria-hidden="true"
          className="pointer-events-none fixed"
          style={{ top: anchor.top, left: anchor.left, width: anchor.width, height: anchor.height }}
        />
      </HoverCardTrigger>
      <HoverCardContent
        ref={contentRef}
        side="top"
        align="start"
        collisionPadding={12}
        className="flex w-auto max-w-[min(28rem,calc(100vw-2rem))] min-w-56 flex-col gap-1.5 rounded-xl p-3"
        onPointerEnter={onEnterContent}
        onPointerLeave={onLeaveContent}
      >
        <div className="flex min-w-0 items-center gap-1.5 text-sm">
          {readyInfo?.kind === 'directory' ? (
            <Folder className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <FileTypeIcon path={absolutePath} className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 truncate text-muted-foreground">{directory}</span>
          <span className="shrink-0 font-medium">{name}</span>
          {line ? <span className="shrink-0 text-xs tabular-nums text-muted-foreground">:{line}</span> : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="ml-auto shrink-0"
            aria-label={copied ? t('common.copied') : t('fileMention.copyPath')}
            title={copied ? t('common.copied') : t('fileMention.copyPath')}
            onClick={() => void copy()}
          >
            {copied ? <Check /> : <Copy />}
          </Button>
        </div>
        <FileMentionFacts state={state} hasCwd={canLoad} />
        <FileHoverEdits editsCwd={editsCwd} editsRelativePath={editsRelativePath} />
      </HoverCardContent>
    </HoverCard>,
    document.body
  )
}

/**
 * Mounts the Radix HoverCard only after the trigger is hovered/focused for the open delay, so a
 * transcript with dozens of file references pays zero popover setup on initial paint while keeping
 * the trigger DOM node and focus stable.
 */
function FileHoverCard({
  displayPath,
  line,
  editsCwd,
  editsRelativePath,
  canLoad,
  loadInfo,
  children
}: {
  displayPath: string
  line?: number | null
  editsCwd: string | null
  editsRelativePath: string | null
  canLoad: boolean
  loadInfo: () => Promise<FileMentionInfo>
  children: (controls: {
    missing: boolean
    readyInfo: FileMentionInfo | null
    dismiss: () => void
    triggerProps: HoverTriggerProps
  }) => ReactNode
}) {
  const [anchor, setAnchor] = useState<AnchorRect | null>(null)
  const [state, setState] = useState<InfoState | null>(null)
  const triggerEl = useRef<HTMLElement | null>(null)
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const request = useRef(0)

  const clearTimers = () => {
    if (openTimer.current !== null) {
      clearTimeout(openTimer.current)
      openTimer.current = null
    }
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }

  useEffect(() => clearTimers, [])

  const openCard = () => {
    const rect = triggerEl.current?.getBoundingClientRect()
    setAnchor(rect ? { top: rect.top, left: rect.left, width: rect.width, height: rect.height } : { top: 0, left: 0, width: 0, height: 0 })
    const id = ++request.current
    if (!canLoad) return
    setState({ status: 'loading' })
    loadInfo().then(
      (info) => {
        if (request.current === id) setState({ status: 'ready', info })
      },
      (error: unknown) => {
        if (request.current === id) setState({ status: 'error', message: failureMessage(error) })
      }
    )
  }

  const scheduleOpen = () => {
    clearTimers()
    if (anchor) return
    openTimer.current = setTimeout(() => {
      openTimer.current = null
      openCard()
    }, HOVER_OPEN_DELAY)
  }

  const scheduleClose = () => {
    if (openTimer.current !== null) {
      clearTimeout(openTimer.current)
      openTimer.current = null
    }
    if (!anchor || closeTimer.current !== null) return
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null
      request.current++
      setAnchor(null)
    }, HOVER_CLOSE_DELAY)
  }

  const dismiss = () => {
    clearTimers()
    request.current++
    setAnchor(null)
  }

  const readyInfo = state?.status === 'ready' ? state.info : null
  const missing = readyInfo?.kind === 'missing'
  const triggerProps: HoverTriggerProps = {
    ref: (element) => { triggerEl.current = element },
    onPointerEnter: (event) => {
      if (event.pointerType === 'touch') return
      scheduleOpen()
    },
    onPointerLeave: scheduleClose,
    onFocus: scheduleOpen,
    onBlur: scheduleClose
  }

  return (
    <>
      {children({ missing, readyInfo, dismiss, triggerProps })}
      {anchor ? (
        <MountedFileHoverCard
          anchor={anchor}
          displayPath={displayPath}
          line={line}
          editsCwd={editsCwd}
          editsRelativePath={editsRelativePath}
          canLoad={canLoad}
          state={state ?? { status: 'loading' }}
          onEnterContent={clearTimers}
          onLeaveContent={scheduleClose}
          onDismiss={dismiss}
        />
      ) : null}
    </>
  )
}

function isExplicitLocalPath(path: string): boolean {
  return path.startsWith('/') || path.startsWith('~/') || path.startsWith('~\\') || /^[a-zA-Z]:[\\/]/.test(path)
}

/**
 * A file referenced with `@`: the name to scan, a hover card with where it lives and how big it is,
 * and, in a sent message, a click that opens it in a file tab (or via the OS when outside workspaces).
 * In the composer a click only places the caret. Facts are read on every hover rather than cached,
 * since the agent may have just changed the file.
 */
export function FileMentionChip({ path, opensFile = false, className }: { path: string; opensFile?: boolean; className?: string }) {
  const { cwd, preferredCwds, onOpenWorkspaceFile } = useContext(FileMentionContext)
  const localOpenOverride = useContext(LocalFileOpenOverrideContext)
  const projects = useOpenedProjects()
  const isExplicitLocal = isExplicitLocalPath(path)
  const cwdIsOpen = isOpenedWorkspaceRoot(cwd, projects)
  const resolvedRelativeLocal = !isExplicitLocal && cwd && !cwdIsOpen ? `${cwd.replace(/[\\/]+$/, '')}/${path}` : null
  const matchedWorkspace = isExplicitLocal
    ? matchOpenedWorkspaceFile(path, cwd ? [cwd, ...(preferredCwds ?? [])] : (preferredCwds ?? []), projects)
    : cwd && cwdIsOpen
      ? { cwd, relativePath: path }
      : null
  const localPath = isExplicitLocal ? path : resolvedRelativeLocal
  const canLoad = Boolean(localPath || matchedWorkspace)
  const editsCwd = matchedWorkspace?.cwd ?? null
  const editsRelativePath = matchedWorkspace?.relativePath ?? null

  return (
    <FileHoverCard
      displayPath={localPath ?? path}
      editsCwd={editsCwd}
      editsRelativePath={editsRelativePath}
      canLoad={canLoad}
      loadInfo={() =>
        matchedWorkspace
          ? api.fileMentionInfo(matchedWorkspace.cwd, matchedWorkspace.relativePath)
          : api.localFileMentionInfo(localPath!)
      }
    >
      {({ missing, dismiss, triggerProps }) => (
        <Button
          {...triggerProps}
          type="button"
          variant="secondary"
          size="xs"
          className={cn(INLINE_CHIP_CLASS, missing && 'text-muted-foreground line-through', className)}
          aria-label={path}
          onClick={
            opensFile
              ? () => {
                  if (missing) return
                  if (matchedWorkspace) {
                    dismiss()
                    if (onOpenWorkspaceFile) onOpenWorkspaceFile(matchedWorkspace.cwd, matchedWorkspace.relativePath)
                    else void useSessionsStore.getState().openFileTab(matchedWorkspace.cwd, matchedWorkspace.relativePath, { preview: true })
                    return
                  }
                  if (!localPath) return
                  dismiss()
                  if (!localOpenOverride?.(localPath)) {
                    void api.openLocalFileExternally(localPath).catch((error) => toast.error(failureMessage(error)))
                  }
                }
              : undefined
          }
        >
          <FileTypeIcon path={path} className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">{baseName(path)}</span>
        </Button>
      )}
    </FileHoverCard>
  )
}

function InteractiveFileReference({
  target,
  resetKey,
  children
}: {
  target: ParsedFileTarget
  resetKey: string | undefined
  children: (handlers: {
    onClick: (event: MouseEvent<HTMLAnchorElement>) => void
    onAuxClick: (event: MouseEvent<HTMLAnchorElement>) => void
    triggerProps: HoverTriggerProps
  }) => ReactNode
}) {
  const t = useT()
  const { cwd, preferredCwds, onOpenWorkspaceFile } = useContext(FileMentionContext)
  const localOpenOverride = useContext(LocalFileOpenOverrideContext)
  const projects = useOpenedProjects()
  const [resolvedAbsPath, setResolvedAbsPath] = useState<string | null>(null)

  useEffect(() => {
    setResolvedAbsPath(null)
  }, [resetKey])

  const baseCwd = cwd ?? preferredCwds?.[0] ?? null
  const directWorkspace = target.relativeToCwd
    ? baseCwd && isOpenedWorkspaceRoot(baseCwd, projects)
      ? { cwd: baseCwd, relativePath: target.path }
      : null
    : matchOpenedWorkspaceFile(target.path, cwd ? [cwd] : [], projects)

  const externalTargetPath = target.relativeToCwd && baseCwd
    ? `${baseCwd.replace(/[\\/]+$/, '')}/${target.path}`
    : target.path

  const effectiveWorkspace =
    directWorkspace ??
    (resolvedAbsPath ? matchOpenedWorkspaceFile(resolvedAbsPath, cwd ? [cwd] : [], projects) : null)

  const loadInfo = async (): Promise<FileMentionInfo> => {
    if (directWorkspace) {
      return api.fileMentionInfo(directWorkspace.cwd, directWorkspace.relativePath)
    }
    const info = await api.localFileMentionInfo(externalTargetPath)
    if (info.kind !== 'missing') setResolvedAbsPath(info.absolutePath)
    return info
  }

  const openInWorkspace = async (targetCwd: string, relativePath: string): Promise<void> => {
    if (onOpenWorkspaceFile) {
      onOpenWorkspaceFile(targetCwd, relativePath, target.line)
      return
    }
    await useSessionsStore.getState().openFileTab(targetCwd, relativePath, { preview: true })
    if (target.line) useFilesStore.getState().revealLine(targetCwd, relativePath, target.line)
  }

  return (
    <FileHoverCard
      displayPath={externalTargetPath}
      line={target.line}
      editsCwd={effectiveWorkspace?.cwd ?? null}
      editsRelativePath={effectiveWorkspace?.relativePath ?? null}
      canLoad={true}
      loadInfo={loadInfo}
    >
      {({ readyInfo, dismiss, triggerProps }) =>
        children({
          triggerProps,
          onAuxClick: (event) => event.preventDefault(),
          onClick: (event) => {
            event.preventDefault()
            dismiss()
            void (async () => {
              try {
                if (directWorkspace) {
                  const info =
                    readyInfo ?? (await api.fileMentionInfo(directWorkspace.cwd, directWorkspace.relativePath))
                  if (info.kind === 'missing') {
                    toast.error(t('fileMention.missing'))
                    return
                  }
                  if (info.kind === 'directory') {
                    await api.openFileExternally(directWorkspace.cwd, directWorkspace.relativePath)
                    return
                  }
                  await openInWorkspace(directWorkspace.cwd, directWorkspace.relativePath)
                  return
                }

                const info = readyInfo ?? (await api.localFileMentionInfo(externalTargetPath))
                if (info.kind === 'missing') {
                  toast.error(t('fileMention.missing'))
                  return
                }
                const matched = matchOpenedWorkspaceFile(
                  info.absolutePath,
                  cwd ? [cwd] : [],
                  useSessionsStore.getState().projects
                )
                if (matched && info.kind === 'file') {
                  await openInWorkspace(matched.cwd, matched.relativePath)
                  return
                }
                if (
                  info.kind === 'file' &&
                  (localOpenOverride?.(info.absolutePath) || localOpenOverride?.(externalTargetPath))
                ) {
                  return
                }
                await api.openLocalFileExternally(info.absolutePath)
              } catch (error) {
                toast.error(failureMessage(error))
              }
            })()
          }
        })
      }
    </FileHoverCard>
  )
}

/**
 * Markdown `<a>` renderer for assistant replies: external URLs open in the browser, while local file
 * paths (`正文/002.md`, `/Users/...`, `file:///...`, `~/...`) show the file hover card and open in a
 * Pig file tab when inside an open workspace (or via the OS default app otherwise).
 */
export const MarkdownFileLink: NonNullable<Components['a']> = function MarkdownFileLink({ id, href, children }) {
  const { cwd, preferredCwds } = useContext(FileMentionContext)
  const baseCwd = cwd ?? preferredCwds?.[0] ?? null
  const parsed = parseMarkdownFileLink(href, baseCwd)
  const wrappedChildren = <InsideMarkdownLinkContext.Provider value={true}>{children}</InsideMarkdownLinkContext.Provider>

  if (parsed.kind === 'external') {
    return (
      <a id={id} href={parsed.href} className="text-link underline underline-offset-2" target="_blank" rel="noreferrer">
        {wrappedChildren}
      </a>
    )
  }

  if (parsed.kind === 'anchor') {
    return (
      <a id={id} href={parsed.href} className="text-link underline underline-offset-2">
        {wrappedChildren}
      </a>
    )
  }

  if (parsed.kind === 'blocked') {
    return (
      <a
        id={id}
        href={href || undefined}
        className="text-link underline underline-offset-2"
        onClick={(event) => event.preventDefault()}
      >
        {wrappedChildren}
      </a>
    )
  }

  return (
    <InteractiveFileReference target={parsed} resetKey={href}>
      {({ onClick, onAuxClick, triggerProps }) => (
        <a
          {...triggerProps}
          id={id}
          href={href}
          draggable={false}
          data-file-link={parsed.path}
          className="cursor-pointer text-link underline underline-offset-2"
          onAuxClick={onAuxClick}
          onClick={onClick}
        >
          {wrappedChildren}
        </a>
      )}
    </InteractiveFileReference>
  )
}

/**
 * Markdown `<img>` renderer for chat and Bot replies: rewrites local workspace and disk image paths
 * (`地图/王城.png`, `/Users/...`, `file:///...`, `~/...`) to `pig-file:` URLs and opens `ImagePreview`
 * on click when standalone.
 */
export const MarkdownChatImage: NonNullable<Components['img']> = function MarkdownChatImage({
  src,
  alt,
  title,
  width,
  height
}) {
  const t = useT()
  const insideLink = useContext(InsideMarkdownLinkContext)
  const gallery = useContext(ImageGalleryContext)
  const { cwd, preferredCwds } = useContext(FileMentionContext)
  const projects = useOpenedProjects()
  const [preview, setPreview] = useState<string | null>(null)

  const resolvedSrc =
    typeof src === 'string'
      ? resolveChatMarkdownImageSrc(src, { cwd, preferredCwds, projects })
      : undefined

  if (!resolvedSrc || insideLink) {
    const img = (
      <img
        src={resolvedSrc}
        alt={alt ?? ''}
        title={title}
        width={width}
        height={height}
        loading="lazy"
        decoding="async"
        className="my-1.5 block max-h-96 max-w-full rounded-lg object-contain sm:max-w-lg"
      />
    )
    return resolvedSrc ? <ImageCopyContextMenu src={resolvedSrc}>{img}</ImageCopyContextMenu> : img
  }

  const openPreview = (triggerEl: HTMLElement | null) => {
    if (gallery) gallery.open(resolvedSrc, triggerEl)
    else setPreview(resolvedSrc)
  }

  return (
    <>
      <ImageCopyContextMenu src={resolvedSrc}>
        <img
          src={resolvedSrc}
          data-gallery-image-src={resolvedSrc}
          alt={alt ?? ''}
          title={title}
          width={width}
          height={height}
          loading="lazy"
          decoding="async"
          role="button"
          tabIndex={0}
          aria-label={alt || t('composer.previewImage')}
          onClick={(event) => openPreview(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              openPreview(event.currentTarget)
            }
          }}
          className="my-1.5 block max-h-96 max-w-full cursor-zoom-in rounded-lg object-contain focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-ring focus-visible:outline-none sm:max-w-lg"
        />
      </ImageCopyContextMenu>
      {!gallery && preview ? <ImagePreview src={preview} onClose={() => setPreview(null)} /> : null}
    </>
  )
}

/**
 * Inline backtick `<code>` renderer for assistant replies: turns recognized file paths (such as
 * `` `/Users/.../红线啦啦啦.md` `` or `` `src/main/window.ts:67` ``) into clickable file references with
 * the same hover card, while leaving commands, API routes, and code snippets as plain `<code>`.
 */
export function MarkdownInlineCode({ text, children }: { text: string; children: ReactNode }): ReactNode {
  const insideLink = useContext(InsideMarkdownLinkContext)
  const { cwd, preferredCwds } = useContext(FileMentionContext)
  const projects = useOpenedProjects()

  if (insideLink) {
    return <code className={INLINE_CODE_CLASS}>{children}</code>
  }

  const baseCwd = cwd ?? preferredCwds?.[0] ?? null
  const target = parseInlineCodeFileLink(text, baseCwd, projects)
  if (!target) {
    return <code className={INLINE_CODE_CLASS}>{children}</code>
  }

  return (
    <InteractiveFileReference target={target} resetKey={text}>
      {({ onClick, onAuxClick, triggerProps }) => (
        <a
          {...triggerProps}
          href={`#${encodeURIComponent(target.path)}`}
          draggable={false}
          data-file-code={target.path}
          className="cursor-pointer rounded-sm no-underline focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-ring focus-visible:outline-none"
          onAuxClick={onAuxClick}
          onClick={onClick}
        >
          <code
            className={cn(
              INLINE_CODE_CLASS,
              'text-link underline decoration-link/40 underline-offset-2 transition-colors hover:bg-foreground/14 hover:decoration-link solid:hover:bg-foreground/12'
            )}
          >
            {children}
          </code>
        </a>
      )}
    </InteractiveFileReference>
  )
}

function FileMentionFacts({ state, hasCwd }: { state: InfoState; hasCwd: boolean }) {
  const t = useT()
  if (!hasCwd) return null
  if (state.status === 'loading') return <p className="text-xs text-muted-foreground">{t('fileMention.loading')}</p>
  if (state.status === 'error') return <p role="alert" className="text-xs text-destructive">{state.message}</p>
  const { info } = state
  if (info.kind === 'missing') return <p className="text-xs text-muted-foreground">{t('fileMention.missing')}</p>
  const modified = t('fileMention.modified', { time: relativeTime(new Date(info.modifiedAt).toISOString(), t) })
  return (
    <p className="flex gap-3 text-xs text-muted-foreground">
      {info.kind === 'file' && info.lineCount !== null ? <span>{t('fileMention.lines', { n: info.lineCount })}</span> : null}
      <span>{modified}</span>
    </p>
  )
}
