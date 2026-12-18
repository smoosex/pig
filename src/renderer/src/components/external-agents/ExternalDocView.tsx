/**
 * Editable workspace tab for out-of-workspace plans and documents created or linked by an external
 * CLI agent session. Reads and writes go strictly through the session's main-process artifact
 * allowlist with stamp-checked atomic saves and automatic refresh when the agent edits the file.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Code, Copy, Eye, SquareArrowOutUpRight } from 'lucide-react'
import {
  Editor,
  type EditorChangeEvent,
  type EditorFactory,
  type FileEditCompleteEvent
} from '@pierre/diffs/edit'
import {
  EditProvider,
  File as FileCode,
  Virtualizer,
  type FileOptions
} from '@pierre/diffs/react'
import { toast } from 'sonner'
import { externalPathComparisonKey, matchExternalArtifact } from '../../../../shared/external-agents-reducer'
import { api, type FileStamp } from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { failureMessage } from '../../lib/ipc-error'
import { isComposingKey, isShortcutRecording, matchesShortcut } from '../../lib/shortcuts'
import { useDarkMode } from '../../lib/useDarkMode'
import { cn } from '../../lib/utils'
import { useExternalAgentsStore } from '../../stores/external-agents'
import { useSessionsStore } from '../../stores/sessions'
import { FileMarkdownText } from '../FileMarkdownText'
import { FileMentionProvider, LocalFileOpenOverrideContext } from '../FileMentionChip'
import { fileCodeOptions } from '../diff/diff-options'
import { splitPath } from '../diff/file-entry'
import { FileTypeIcon } from '../files/FileTypeIcon'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { Separator } from '../ui/separator'

const MARKDOWN_PATH = /\.(md|markdown)$/i

const createEditor: EditorFactory<undefined, undefined> = (type, options, editStateKey) =>
  new Editor(type, options, editStateKey)

interface ArtifactDocState {
  status: 'loading' | 'ready' | 'error'
  preview: 'text' | 'binary' | 'too-large' | 'link' | 'missing'
  /** Snapshot loaded from disk for the current `revision`; kept stable across saves so the live editor retains cursor and undo state. */
  loadedText: string
  text: string
  saved: string
  stamp: FileStamp | null
  revision: number
  stale: boolean
  saving: boolean
  error?: string
  saveError?: string
}

const ExternalDocEditorSurface = memo(function ExternalDocEditorSurface({
  surfaceKey,
  path,
  revision,
  loadedText,
  dark,
  hidden,
  onEditChange
}: {
  surfaceKey: string
  path: string
  revision: number
  loadedText: string
  dark: boolean
  hidden: boolean
  onEditChange: (text: string) => void
}) {
  const file = useMemo(() => ({ name: path, contents: loadedText }), [loadedText, path, revision])
  const options = useMemo<FileOptions<undefined, undefined>>(() => fileCodeOptions(dark), [dark])
  return (
    <EditProvider createEditor={createEditor}>
      <Virtualizer
        className={cn(
          'min-h-0 flex-1 overflow-auto [--diffs-gap-block:0px]',
          hidden && 'invisible'
        )}
      >
        <FileCode
          file={file}
          options={options}
          editStateKey={`${surfaceKey}:${revision}`}
          edit
          onEditChange={(event: EditorChangeEvent<'file', undefined, undefined>) =>
            onEditChange(event.file.contents)
          }
          onEditComplete={(_event: FileEditCompleteEvent<undefined, undefined>) => 'accept' as const}
        />
      </Virtualizer>
    </EditProvider>
  )
})

export default function ExternalDocView({
  cwd,
  sourceTabId,
  path
}: {
  cwd: string
  sourceTabId: string
  path: string
}) {
  const t = useT()
  const dark = useDarkMode()
  const artifactRevision = useExternalAgentsStore((s) => s.sessions[sourceTabId]?.artifactRevision ?? 0)
  const artifactKey = useMemo(() => externalPathComparisonKey(path), [path])
  const fileWatchRevision = useExternalAgentsStore((s) => s.sessions[sourceTabId]?.artifactFileRevisions[artifactKey] ?? 0)
  const [doc, setDoc] = useState<ArtifactDocState>({
    status: 'loading',
    preview: 'text',
    loadedText: '',
    text: '',
    saved: '',
    stamp: null,
    revision: 0,
    stale: false,
    saving: false
  })
  const [sourceChosen, setSourceChosen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const docRef = useRef(doc)
  docRef.current = doc
  const loadSeqRef = useRef(0)

  const loadFromDisk = useCallback(
    async (mode: 'replace' | 'refresh') => {
      const seq = ++loadSeqRef.current
      if (mode === 'replace') {
        setDoc((prev) => ({
          ...prev,
          status: prev.revision === 0 ? 'loading' : prev.status,
          error: undefined,
          saveError: undefined
        }))
      }
      try {
        const result = await api.externalAgents.readArtifact(sourceTabId, path)
        if (loadSeqRef.current !== seq) return
        setDoc((prev) => {
          const dirty = prev.text !== prev.saved
          if (result.kind !== 'text') {
            const preview = result.kind === 'image' ? 'binary' : result.kind
            return {
              ...prev,
              status: 'ready',
              preview,
              stale: false,
              error: undefined
            }
          }
          const unchanged =
            prev.stamp &&
            prev.stamp.mtimeMs === result.mtimeMs &&
            prev.stamp.size === result.size &&
            prev.saved === result.contents
          if (mode === 'refresh' && unchanged) return prev
          if (mode === 'refresh' && dirty) {
            return { ...prev, stale: true }
          }
          return {
            status: 'ready',
            preview: 'text',
            loadedText: result.contents,
            text: result.contents,
            saved: result.contents,
            stamp: { mtimeMs: result.mtimeMs, size: result.size },
            revision: prev.revision + 1,
            stale: false,
            saving: false,
            error: undefined,
            saveError: undefined
          }
        })
      } catch (error) {
        if (loadSeqRef.current !== seq) return
        setDoc((prev) => ({
          ...prev,
          status: prev.revision === 0 ? 'error' : prev.status,
          error: failureMessage(error)
        }))
      }
    },
    [path, sourceTabId]
  )

  useEffect(() => {
    setSourceChosen(false)
    setActionError(null)
    void loadFromDisk('replace')
  }, [loadFromDisk])

  useEffect(() => {
    void api.externalAgents.watchArtifact(sourceTabId, path).catch(() => {})
    return () => {
      void api.externalAgents.unwatchArtifact(sourceTabId, path).catch(() => {})
    }
  }, [path, sourceTabId])

  // Auto-refresh on real disk changes (`fs.watch`) as well as agent tool/turn updates.
  const combinedRev = `${artifactRevision}:${fileWatchRevision}`
  const prevRevRef = useRef(combinedRev)
  useEffect(() => {
    if (prevRevRef.current === combinedRev) return
    prevRevRef.current = combinedRev
    void loadFromDisk('refresh')
  }, [combinedRev, loadFromDisk])

  const save = useCallback(
    async (overwrite = false) => {
      const cur = docRef.current
      if (cur.status !== 'ready' || cur.preview !== 'text' || cur.saving) return
      if (!overwrite && cur.text === cur.saved && !cur.stale) return
      const draft = cur.text
      const expected = cur.stamp ?? undefined
      setDoc((prev) => ({ ...prev, saving: true, saveError: undefined }))
      try {
        const result = await api.externalAgents.writeArtifact(sourceTabId, path, draft, {
          ...(expected ? { expected } : {}),
          overwrite
        })
        if (result.kind === 'conflict') {
          setDoc((prev) => ({ ...prev, saving: false, stale: true }))
          return
        }
        setDoc((prev) => ({
          ...prev,
          saving: false,
          saved: draft,
          stamp: { mtimeMs: result.mtimeMs, size: result.size },
          stale: false,
          saveError: undefined
        }))
      } catch (error) {
        setDoc((prev) => ({ ...prev, saving: false, saveError: failureMessage(error) }))
      }
    },
    [path, sourceTabId]
  )

  const mentionContext = useMemo(() => ({ cwd, sessionId: null }), [cwd])
  const tryOpenArtifact = useCallback(
    (absolutePath: string) => {
      const artifacts = useExternalAgentsStore.getState().sessions[sourceTabId]?.artifacts
      const matched = artifacts ? matchExternalArtifact(artifacts, absolutePath) : null
      if (!matched) return false
      useSessionsStore.getState().openExternalArtifactTab(cwd, sourceTabId, matched.path)
      return true
    },
    [cwd, sourceTabId]
  )

  const { name, directory } = splitPath(path)
  const dirty = doc.text !== doc.saved
  const markdown = MARKDOWN_PATH.test(path) && doc.status === 'ready' && doc.preview === 'text'
  const previewing = markdown && !sourceChosen
  const surfaceKey = `ext-doc:${sourceTabId}:${path}`

  const runAction = (fn: () => Promise<unknown>) => {
    setActionError(null)
    void fn().catch((error: unknown) => setActionError(failureMessage(error)))
  }

  return (
    <div
      className="glass-code-surface flex min-h-0 flex-1 flex-col overflow-hidden"
      onKeyDownCapture={(event) => {
        if (
          isShortcutRecording() ||
          isComposingKey(event.nativeEvent) ||
          !matchesShortcut(event.nativeEvent, 'file.save')
        ) {
          return
        }
        event.preventDefault()
        if (dirty && !doc.saving) void save(false)
      }}
    >
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-glass-border px-3 solid:border-border">
        <div className="flex min-w-0 items-center gap-2" title={path}>
          <FileTypeIcon path={name} className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate text-xs font-medium">{name}</span>
          {dirty ? (
            <span aria-label={t('tabBar.unsaved')} className="size-1.5 shrink-0 rounded-full bg-primary" />
          ) : null}
          {directory ? (
            <span className="hidden truncate font-mono text-[11px] text-muted-foreground sm:inline">
              {directory}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {markdown ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground"
              aria-label={t(previewing ? 'file.showSource' : 'file.showPreview')}
              title={t(previewing ? 'file.showSource' : 'file.showPreview')}
              onClick={() => setSourceChosen((v) => !v)}
            >
              {previewing ? <Code /> : <Eye />}
            </Button>
          ) : null}
          {doc.status === 'ready' && doc.preview === 'text' ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="text-muted-foreground"
              disabled={!dirty || doc.saving}
              onClick={() => void save(false)}
            >
              {t(doc.saving ? 'file.saving' : 'file.save')}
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
              onClick={() => runAction(() => api.externalAgents.openArtifactExternally(sourceTabId, path))}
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
              <DropdownMenuContent align="end" onCloseAutoFocus={(event) => event.preventDefault()}>
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    onSelect={() => runAction(() => api.externalAgents.openArtifactExternally(sourceTabId, path))}
                  >
                    {t('file.openDefault')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => runAction(() => api.externalAgents.revealArtifactExternally(sourceTabId, path))}
                  >
                    {t('file.reveal')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => runAction(() => api.externalAgents.saveArtifactAs(sourceTabId, path))}
                  >
                    {t('file.saveAs')}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => {
                      void navigator.clipboard.writeText(path).then(
                        () => toast.success(t('common.copied')),
                        (err) => toast.error(failureMessage(err))
                      )
                    }}
                  >
                    <Copy className="size-3.5" />
                    {t('file.copyPath')}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      {doc.stale ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-border bg-warning-background px-3 py-1.5 text-xs text-warning">
          <span className="min-w-0 flex-1 truncate">{t('file.changedOnDisk')}</span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-warning"
            onClick={() => void loadFromDisk('replace')}
          >
            {t('file.reload')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-warning"
            disabled={doc.saving}
            onClick={() => void save(true)}
          >
            {t('file.overwrite')}
          </Button>
        </div>
      ) : null}

      {actionError ? (
        <p className="shrink-0 border-b border-border px-3 py-1.5 text-xs text-destructive" role="alert">
          {t('file.openFailed', { error: actionError })}
        </p>
      ) : null}

      {doc.saveError ? (
        <p className="shrink-0 border-b border-border px-3 py-1.5 text-xs text-destructive" role="alert">
          {t('file.saveFailed', { error: doc.saveError })}
        </p>
      ) : null}

      {doc.status === 'loading' ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">{t('file.loading')}</p>
      ) : doc.status === 'ready' && doc.preview === 'text' ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          {previewing ? (
            <div className="absolute inset-0 z-10 overflow-y-auto px-6 py-4">
              <FileMentionProvider value={mentionContext}>
                <LocalFileOpenOverrideContext.Provider value={tryOpenArtifact}>
                  <FileMarkdownText className="mx-auto max-w-3xl text-sm" text={doc.text} />
                </LocalFileOpenOverrideContext.Provider>
              </FileMentionProvider>
            </div>
          ) : null}
          <ExternalDocEditorSurface
            key={surfaceKey}
            surfaceKey={surfaceKey}
            path={path}
            revision={doc.revision}
            loadedText={doc.loadedText}
            dark={dark}
            hidden={previewing}
            onEditChange={(nextText) =>
              setDoc((prev) => (prev.text === nextText ? prev : { ...prev, text: nextText }))
            }
          />
        </div>
      ) : (
        <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">
            {doc.error ||
              t(
                doc.preview === 'missing'
                  ? 'file.missing'
                  : doc.preview === 'too-large'
                    ? 'file.ignoredLarge'
                    : doc.preview === 'link'
                      ? 'file.ignoredSymlink'
                      : 'file.ignoredBinary'
              )}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0"
            onClick={() => void loadFromDisk('replace')}
          >
            {t('file.reload')}
          </Button>
        </div>
      )}
    </div>
  )
}
