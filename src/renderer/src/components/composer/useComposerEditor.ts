import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useEditor } from '@tiptap/react'
import { selectionToInsertionEnd, type JSONContent } from '@tiptap/core'
import { Fragment, Slice, type Node as ProseMirrorNode, type Schema } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import Document from '@tiptap/extension-document'
import HardBreak from '@tiptap/extension-hard-break'
import Paragraph from '@tiptap/extension-paragraph'
import Placeholder from '@tiptap/extension-placeholder'
import Text from '@tiptap/extension-text'
import { Gapcursor, TrailingNode, UndoRedo } from '@tiptap/extensions'
import { fileMentionText } from '../../../../shared/file-mentions'
import { createPastedTextFilename, isLongPastedText, normalizeNewlines, utf8ByteLength } from '../../../../shared/pasted-text'
import { parseLeadingSkillCommand } from '../../../../shared/skill-mentions'
import { useT } from '../../hooks/useT'
import { FileMentionNode } from '../FileMentionNode'
import { IssueMentionNode } from '../IssueMentionNode'
import { SkillMentionNode } from '../SkillMentionNode'
import { TabMentionNode } from '../TabMentionNode'
import type { TabMention } from './tab-mentions'
import { PastedTextNode } from '../PastedTextNode'
import { EMPTY_COMPOSER, serializeComposerDocument, textToComposerDocument, type SerializedComposer } from './document'
import { clipboardImages } from './useComposerImages'
import {
  activeFileDrag,
  draggedFiles,
  droppedFilePath,
  isDraggedImageFile,
  type FileDrag
} from './file-drag'
import { useComposerDraftsStore } from '../../stores/composer-drafts'
import { isComposingKey, isShortcutRecording, matchesShortcut, shortcutText, useShortcut } from '../../lib/shortcuts'

export interface ComposerDraftFlags {
  hasText: boolean
  hasAttachments: boolean
  startsWithBang: boolean
  hasTextAfterBang: boolean
}

const EMPTY_DRAFT_FLAGS: ComposerDraftFlags = {
  hasText: false,
  hasAttachments: false,
  startsWithBang: false,
  hasTextAfterBang: false
}

function deriveDraftFlags(draft: SerializedComposer): ComposerDraftFlags {
  const startsWithBang = draft.text.startsWith('!') && draft.attachments[0]?.start !== 0
  return {
    hasText: draft.text.trim().length > 0,
    hasAttachments: draft.attachments.length > 0,
    startsWithBang,
    hasTextAfterBang: startsWithBang ? draft.text.slice(1).trim().length > 0 : draft.text.trim().length > 0
  }
}

function sameDraftFlags(a: ComposerDraftFlags, b: ComposerDraftFlags): boolean {
  return (
    a.hasText === b.hasText &&
    a.hasAttachments === b.hasAttachments &&
    a.startsWithBang === b.startsWithBang &&
    a.hasTextAfterBang === b.hasTextAfterBang
  )
}

interface ComposerEditorOptions {
  sessionId: string | null
  isActive?: boolean
  receivePromotionFocus?: boolean
  disabled?: boolean
  /** The worktree `@` paths are relative to; a dragged row from any other one is refused unless `acceptAnyWorkspaceFileDrag` is set. */
  cwd?: string | null
  acceptAnyWorkspaceFileDrag?: boolean
  /** Whether dropped workspace or OS files may be inserted as file mentions (defaults to true). */
  acceptFiles?: boolean
  /** Whether pasted or dropped raster images are accepted (defaults to true). */
  acceptImages?: boolean
  placeholderText?: string
  ariaLabel?: string
  /** When false, skip per-keystroke full-draft React state updates and expose coarse `draftFlags` instead. */
  trackDraft?: boolean
  onDraftChange?: (draft: SerializedComposer) => void
  isBashMode?: () => boolean
  onKeyDown: (event: KeyboardEvent) => boolean
  onPasteImages: (files: File[]) => Promise<void>
}

/** Newlines become hard breaks so blank lines survive; the only deliberate transform is CRLF → LF. */
function plainTextSlice(schema: Schema, text: string): Slice {
  const content: ProseMirrorNode[] = []
  text.split('\n').forEach((line, index) => {
    if (index > 0) content.push(schema.nodes.hardBreak.create())
    if (line) content.push(schema.text(line))
  })
  return new Slice(Fragment.fromArray(content), 0, 0)
}

function insertPastedText(view: EditorView, text: string, at?: number): void {
  const { schema } = view.state
  const normalized = normalizeNewlines(text)
  const insertFrom = at ?? view.state.selection.from
  const leadingSkill = !isLongPastedText(normalized) && insertFrom === 1 && !callbacksBashMode(view)
    ? parseLeadingSkillCommand(normalized)
    : null
  const slice = isLongPastedText(normalized)
    // The trailing space keeps the caret in text: beside an atom the browser sizes it to the chip.
    ? Slice.maxOpen(Fragment.fromArray([
        schema.nodes.pastedText.create({
          id: crypto.randomUUID(),
          text: normalized,
          byteSize: utf8ByteLength(normalized),
          filename: createPastedTextFilename()
        }),
        schema.text(' ')
      ]))
    : leadingSkill
      ? Slice.maxOpen(Fragment.fromArray([
          schema.nodes.skillMention.create({ name: leadingSkill.name }),
          ...(leadingSkill.rest
            ? plainTextSlice(schema, leadingSkill.rest).content.content
            : [schema.text(' ')])
        ]))
      : plainTextSlice(schema, normalized)
  insertSlice(view, slice, at)
}

function callbacksBashMode(view: EditorView): boolean {
  return view.dom.closest('.font-mono') !== null
}

function shellWord(text: string): string {
  return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`
}

function normalizeDroppedPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/')
  if (normalized === '/' || /^[a-zA-Z]:\/$/.test(normalized)) return normalized
  return normalized.replace(/\/+$/, '')
}

/** Relativizes an OS-dropped path when strictly inside `cwd`, keeping the full `/`-normalized path otherwise. */
export function resolveExternalDropPath(rawPath: string, cwd: string | null | undefined): string {
  const target = normalizeDroppedPath(rawPath)
  if (!cwd) return target
  const root = normalizeDroppedPath(cwd)
  if (!root || target.length <= root.length) return target
  const windowsDrive = /^[a-zA-Z]:\//.test(root) && /^[a-zA-Z]:\//.test(target)
  const prefix = root.endsWith('/') ? root : `${root}/`
  const matches = windowsDrive
    ? target.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase()
    : target.startsWith(prefix)
  return matches ? target.slice(prefix.length) : target
}

/**
 * A file becomes the same chip `@` completion leaves; a directory stays `@dir/` text, as completion
 * leaves it too. In bash mode the shell gets the bare path, since `@` means nothing to it.
 */
function insertFileDrags(
  view: EditorView,
  drags: ReadonlyArray<Pick<FileDrag, 'path' | 'isDirectory'>>,
  bashMode: boolean,
  at: number
): void {
  if (drags.length === 0) return
  const { schema, doc } = view.state
  const before = doc.textBetween(Math.max(0, at - 1), at, '\n', '\ufffc')
  const nodes: ProseMirrorNode[] = []
  if (before && !/\s/.test(before)) nodes.push(schema.text(' '))
  for (const drag of drags) {
    const cleanDir = drag.path.replace(/\/+$/, '')
    if (bashMode) nodes.push(schema.text(`${shellWord(drag.path)} `))
    else if (drag.isDirectory) nodes.push(schema.text(`${fileMentionText(`${cleanDir}/`)} `))
    else nodes.push(schema.nodes.fileMention.create({ path: drag.path }), schema.text(' '))
  }
  insertSlice(view, Slice.maxOpen(Fragment.fromArray(nodes)), at)
}

function insertTabDrag(view: EditorView, reference: TabMention, at: number): void {
  const { schema, doc } = view.state
  const before = doc.textBetween(Math.max(0, at - 1), at, '\n', '\ufffc')
  const nodes: ProseMirrorNode[] = []
  if (before && !/\s/.test(before)) nodes.push(schema.text(' '))
  nodes.push(schema.nodes.tabMention.create(reference), schema.text(' '))
  insertSlice(view, Slice.maxOpen(Fragment.fromArray(nodes)), at)
}

function insertSlice(view: EditorView, slice: Slice, at?: number): void {
  const { tr } = view.state
  if (at == null) {
    view.dispatch(tr.replaceSelection(slice).scrollIntoView())
    return
  }
  const startLength = tr.steps.length
  tr.replace(at, at, slice)
  selectionToInsertionEnd(tr, startLength, -1)
  view.dispatch(tr.scrollIntoView())
}

const editorPlaceholders = new WeakMap<object, string>()

/** Keeps Tiptap, clipboard input, and IME handling behind one editor boundary. */
export function useComposerEditor(options: ComposerEditorOptions) {
  const t = useT()
  const trackDraft = options.trackDraft !== false
  const [draft, setDraft] = useState(EMPTY_COMPOSER)
  const [draftFlags, setDraftFlags] = useState<ComposerDraftFlags>(EMPTY_DRAFT_FLAGS)
  const currentDraft = useRef(EMPTY_COMPOSER)
  const callbacks = useRef(options)
  const composing = useRef(false)
  const compositionFrame = useRef<number | null>(null)
  // Unfocused ProseMirror documents default selection to pos 1; drops should append at the end
  // until the user explicitly places the caret (or a previous drop leaves it after inserted content).
  const hasPlacedCaret = useRef(false)
  const focusShortcut = useShortcut('composer.focus')
  const placeholderText = options.placeholderText ?? (focusShortcut ? t('composer.focusPlaceholder', { key: shortcutText(focusShortcut) }) : '')
  useLayoutEffect(() => {
    callbacks.current = options
  })

  const commitDraft = useCallback((next: SerializedComposer, notifyChange: boolean) => {
    currentDraft.current = next
    const flags = deriveDraftFlags(next)
    setDraftFlags((prev) => (sameDraftFlags(prev, flags) ? prev : flags))
    if (callbacks.current.trackDraft !== false) setDraft(next)
    if (notifyChange) callbacks.current.onDraftChange?.(next)
  }, [])

  const dropInsertionPos = (view: EditorView): number => {
    const endPos = Math.max(1, view.state.doc.content.size - 1)
    return view.hasFocus() || hasPlacedCaret.current ? view.state.selection.to : endPos
  }

  const handleExternalDrop = (view: EditorView, drag: Pick<DragEvent, 'dataTransfer' | 'preventDefault'>): boolean => {
    const at = dropInsertionPos(view)
    const bashMode = callbacks.current.isBashMode?.() ?? false
    const targetCwd = callbacks.current.cwd
    const targetSessionId = callbacks.current.sessionId
    const workspaceFile = activeFileDrag(drag)
    if (workspaceFile) {
      drag.preventDefault()
      if (callbacks.current.acceptFiles === false) return true
      let resolvedPath: string | null = null
      if (workspaceFile.cwd === targetCwd) {
        resolvedPath = workspaceFile.path
      } else if (callbacks.current.acceptAnyWorkspaceFileDrag) {
        resolvedPath = `${normalizeDroppedPath(workspaceFile.cwd)}/${workspaceFile.path}`
      }
      if (!resolvedPath) return true
      insertFileDrags(view, [{ path: resolvedPath, isDirectory: workspaceFile.isDirectory }], bashMode, at)
      hasPlacedCaret.current = true
      view.focus()
      return true
    }

    const files = draggedFiles(drag.dataTransfer)
    if (files.length > 0) {
      if (bashMode) {
        drag.preventDefault()
        if (callbacks.current.acceptFiles === false) return true
        const shellDrags = files
          .map((file) => droppedFilePath(file))
          .filter(Boolean)
          .map((absPath) => ({ path: resolveExternalDropPath(absPath, targetCwd), isDirectory: false }))
        if (shellDrags.length > 0) {
          insertFileDrags(view, shellDrags, true, at)
          hasPlacedCaret.current = true
          view.focus()
        }
        return true
      }

      const images = callbacks.current.acceptImages === false ? [] : files.filter(isDraggedImageFile)
      const localPaths = callbacks.current.acceptFiles === false
        ? []
        : files
            .filter((file) => !isDraggedImageFile(file))
            .map((file) => droppedFilePath(file))
            .filter(Boolean)

      drag.preventDefault()
      if (images.length > 0) {
        void callbacks.current.onPasteImages(images)
      }
      if (localPaths.length > 0) {
        const inspectLocal = typeof window !== 'undefined' ? window.api?.localFileMentionInfo : undefined
        if (typeof inspectLocal === 'function') {
          void Promise.all(
            localPaths.map(async (absPath) => {
              const info = await inspectLocal(absPath).catch(() => null)
              return {
                path: resolveExternalDropPath(absPath, targetCwd),
                isDirectory: info?.kind === 'directory'
              }
            })
          ).then((drags) => {
            if (
              view.isDestroyed ||
              !view.editable ||
              callbacks.current.disabled ||
              callbacks.current.sessionId !== targetSessionId
            ) {
              return
            }
            const safeAt = Math.min(Math.max(1, at), Math.max(1, view.state.doc.content.size - 1))
            insertFileDrags(view, drags, false, safeAt)
            hasPlacedCaret.current = true
            view.focus()
          })
        } else {
          insertFileDrags(
            view,
            localPaths.map((absPath) => ({ path: resolveExternalDropPath(absPath, targetCwd), isDirectory: false })),
            false,
            at
          )
          hasPlacedCaret.current = true
          view.focus()
        }
      } else if (images.length > 0) {
        view.focus()
      }
      return true
    }

    const dropped = drag.dataTransfer?.getData('text/plain') ?? ''
    if (!dropped) return false
    drag.preventDefault()
    insertPastedText(view, dropped, at)
    hasPlacedCaret.current = true
    view.focus()
    return true
  }

  const editor = useEditor({
    editable: Boolean(options.sessionId) && !options.disabled,
    // ProseMirror joins blocks with a blank line when it writes text/plain to the clipboard, which
    // would add one newline per paragraph on the way back in. The draft's own form is a single '\n'.
    coreExtensionOptions: { clipboardTextSerializer: { blockSeparator: '\n' } },
    extensions: [
      // The composer is a plain-text field: include only the core plain-text nodes and undo/cursor
      // extensions instead of pulling in StarterKit's unused rich-text marks, lists, and linkifier.
      Document,
      Paragraph,
      Text,
      HardBreak,
      Gapcursor,
      UndoRedo,
      TrailingNode,
      Placeholder.configure({ placeholder: ({ editor: instance }) => editorPlaceholders.get(instance) ?? '' }),
      PastedTextNode,
      FileMentionNode,
      SkillMentionNode,
      TabMentionNode,
      IssueMentionNode
    ],
    content: textToComposerDocument(''),
    onFocus: () => {
      hasPlacedCaret.current = true
    },
    onSelectionUpdate: ({ editor: nextEditor }) => {
      if (nextEditor.isFocused) hasPlacedCaret.current = true
    },
    onUpdate: ({ editor: nextEditor }) => {
      const json = nextEditor.getJSON()
      const next = serializeComposerDocument(json)
      commitDraft(next, true)
      const sessionId = callbacks.current.sessionId
      if (sessionId) useComposerDraftsStore.getState().setContent(sessionId, json)
    },
    editorProps: {
      attributes: {
        'data-slot': 'input-group-control',
        'aria-label': options.ariaLabel ?? t('composer.messageLabel'),
        'aria-multiline': 'true',
        'aria-disabled': String(!options.sessionId || Boolean(options.disabled)),
        class: 'min-h-16 outline-none whitespace-pre-wrap break-words'
      },
      handleDOMEvents: {
        compositionstart: () => {
          if (compositionFrame.current != null) cancelAnimationFrame(compositionFrame.current)
          composing.current = true
          return false
        },
        compositionend: () => {
          // Some IMEs dispatch Enter before the composition-end frame completes.
          compositionFrame.current = requestAnimationFrame(() => {
            composing.current = false
            compositionFrame.current = null
          })
          return false
        },
        dragover: (view, event) => {
          const drag = event as DragEvent
          const file = activeFileDrag(drag)
          if (file) {
            event.preventDefault()
            const accepted =
              view.editable &&
              !callbacks.current.disabled &&
              callbacks.current.acceptFiles !== false &&
              (Boolean(callbacks.current.acceptAnyWorkspaceFileDrag) || file.cwd === callbacks.current.cwd)
            drag.dataTransfer!.dropEffect = accepted ? 'copy' : 'none'
            return true
          }
          if (drag.dataTransfer?.types.includes('Files')) {
            if (
              !view.editable ||
              callbacks.current.disabled ||
              (callbacks.current.acceptFiles === false && callbacks.current.acceptImages === false)
            ) {
              return false
            }
            event.preventDefault()
            drag.dataTransfer.dropEffect = 'copy'
            return true
          }
          if (!view.dragging && drag.dataTransfer?.types.includes('text/plain')) {
            if (!view.editable || callbacks.current.disabled) return false
            event.preventDefault()
            drag.dataTransfer.dropEffect = 'copy'
            return true
          }
          return false
        },
        drop: (view, event) => {
          if (callbacks.current.disabled || !view.editable) {
            event.preventDefault()
            return true
          }
          if (view.dragging) return false
          return handleExternalDrop(view, event as DragEvent)
        }
      },
      handleKeyDown: (view, event) => {
        if (callbacks.current.disabled || !view.editable) return false
        if (event.isComposing || composing.current || event.keyCode === 229) {
          return event.key === 'Enter'
        }
        return callbacks.current.onKeyDown(event)
      },
      handlePaste: (view, event) => {
        if (callbacks.current.disabled || !view.editable) {
          event.preventDefault()
          return true
        }
        const data = event.clipboardData
        const pastedText = data?.getData('text/plain') ?? ''
        const markup = Boolean(data?.getData('text/html'))
        const files = callbacks.current.acceptImages === false ? [] : clipboardImages(event)
        if (pastedText) {
          event.preventDefault()
          insertPastedText(view, pastedText)
        } else if (markup) {
          // Markup with no text behind it (styled wrappers, images): nothing worth importing.
          event.preventDefault()
        }
        if (files.length > 0) {
          if (!pastedText) event.preventDefault()
          void callbacks.current.onPasteImages(files)
        }
        return Boolean(pastedText || markup || files.length > 0)
      }
    }
  })

  const clear = useCallback(() => {
    hasPlacedCaret.current = false
    commitDraft(EMPTY_COMPOSER, false)
    if (editor && !editor.isDestroyed) editor.commands.clearContent(false)
    const sessionId = callbacks.current.sessionId
    if (sessionId) useComposerDraftsStore.getState().setContent(sessionId, textToComposerDocument(''))
  }, [commitDraft, editor])

  const replaceText = useCallback((text: string) => {
    hasPlacedCaret.current = false
    if (editor && !editor.isDestroyed) editor.commands.setContent(textToComposerDocument(text))
  }, [editor])

  const restore = useCallback((content: JSONContent) => {
    hasPlacedCaret.current = false
    if (!editor?.isDestroyed) editor?.commands.setContent(content)
  }, [editor])

  const restoreBashPrefix = useCallback(() => {
    if (!editor || editor.isDestroyed) return
    const { state, view } = editor
    const transaction = state.tr.insertText('!', 1)
    transaction.setSelection(TextSelection.between(
      transaction.doc.resolve(transaction.mapping.map(state.selection.anchor, 1)),
      transaction.doc.resolve(transaction.mapping.map(state.selection.head, 1))
    ))
    view.dispatch(transaction)
  }, [editor])

  const restoreVersion = useComposerDraftsStore((state) => options.sessionId
    ? state.drafts[options.sessionId]?.restoreVersion ?? 0 : 0)
  const appliedRestore = useRef({ sessionId: options.sessionId, version: restoreVersion })
  useLayoutEffect(() => {
    const saved = options.sessionId ? useComposerDraftsStore.getState().drafts[options.sessionId] : undefined
    const content = saved?.content ?? textToComposerDocument('')
    // React 19 Suspense reappear can run layout effects before Tiptap recreates a destroyed Editor.
    const liveEditor = editor && !editor.isDestroyed && editor.schema ? editor : null
    if (liveEditor && !liveEditor.state.doc.eq(liveEditor.schema.nodeFromJSON(content))) {
      liveEditor.commands.setContent(content, { emitUpdate: false })
    }
    const next = serializeComposerDocument(content)
    commitDraft(next, false)
    // Only a new external restoration in this active editor moves focus, not ordinary tab hydration.
    const previous = appliedRestore.current
    if (previous.sessionId !== options.sessionId) {
      hasPlacedCaret.current = false
    }
    if (saved?.focusOnRestore && previous.sessionId === options.sessionId && restoreVersion > previous.version && options.isActive !== false && !options.disabled) {
      hasPlacedCaret.current = true
      liveEditor?.commands.focus('end')
    }
    appliedRestore.current = { sessionId: options.sessionId, version: restoreVersion }
  }, [options.sessionId, editor, restoreVersion])

  // Editability changes must not rehydrate the document: locking a return preserves its draft.
  useLayoutEffect(() => {
    if (editor && !editor.isDestroyed) {
      editor.setEditable(Boolean(options.sessionId) && !options.disabled, false)
    }
  }, [editor, options.sessionId, options.disabled])

  // Sync live placeholder text through WeakMap and refresh decorations when locale/shortcut changes.
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return
    const prev = editorPlaceholders.get(editor)
    editorPlaceholders.set(editor, placeholderText)
    if (prev !== placeholderText) editor.view.dispatch(editor.state.tr)
  }, [editor, placeholderText])

  useLayoutEffect(() => {
    const sessionId = options.sessionId
    if (!options.receivePromotionFocus || !sessionId || !editor || editor.isDestroyed ||
      !useComposerDraftsStore.getState().drafts[sessionId]?.focusAfterPromotion) return
    // Only the tab's editor may take the request, after the outgoing home has committed its removal.
    const frame = requestAnimationFrame(() => {
      const current = callbacks.current
      if (editor.isDestroyed || current.sessionId !== sessionId || !current.receivePromotionFocus) return
      const dom = editor.view.dom
      if (!dom.isConnected || !useComposerDraftsStore.getState().takePromotionFocus(sessionId)) return
      if (current.isActive === false || current.disabled || !editor.isEditable || dom.closest('[hidden], [inert]')) return
      const { activeElement, body, documentElement } = dom.ownerDocument
      if (!activeElement || activeElement === body || activeElement === documentElement || !activeElement.isConnected) {
        editor.view.focus()
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [editor, options.sessionId, options.receivePromotionFocus, restoreVersion])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (callbacks.current.isActive === false || callbacks.current.disabled || !editor || editor.isDestroyed || !editor.isEditable) return
      if (isShortcutRecording() || event.defaultPrevented || isComposingKey(event) || !matchesShortcut(event, 'composer.focus')) return
      event.preventDefault()
      if (!event.repeat) editor.commands.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editor])

  useEffect(() => () => {
    if (compositionFrame.current != null) cancelAnimationFrame(compositionFrame.current)
  }, [])

  const dropExternal = useCallback((drag: Pick<DragEvent, 'dataTransfer' | 'preventDefault'>): boolean => {
    if (!editor || editor.isDestroyed || callbacks.current.disabled || !editor.view.editable || editor.view.dragging) {
      return false
    }
    return handleExternalDrop(editor.view, drag)
  }, [editor])

  const insertTabReference = useCallback((reference: TabMention): void => {
    if (!editor || editor.isDestroyed || callbacks.current.disabled || !editor.view.editable) return
    const { view } = editor
    insertTabDrag(view, reference, dropInsertionPos(view))
    hasPlacedCaret.current = true
    view.focus()
  }, [editor])

  const getDraft = useCallback(() => currentDraft.current, [])

  return {
    editor,
    draft: trackDraft ? draft : EMPTY_COMPOSER,
    draftFlags,
    getDraft,
    clear,
    replaceText,
    restore,
    restoreBashPrefix,
    dropExternal,
    insertTabReference
  }
}
