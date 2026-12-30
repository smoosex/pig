import { Activity, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { EditorContent } from '@tiptap/react'
import { motion, useReducedMotion } from 'motion/react'
import { Folder, GitBranch } from 'lucide-react'
import { chatColumn } from '../chat/layout'
import { cn } from '../lib/utils'
import { useT } from '../hooks/useT'
import { Button } from './ui/button'
import { Popover, PopoverAnchor } from './ui/popover'
import { FollowUpQueue } from './FollowUpQueue'
import { ImagePreview } from './ImagePreview'
import { ApprovalPrompt, useApprovalPrompt } from './composer/ApprovalPrompt'
import { CompactionStatus } from './composer/CompactionStatus'
import { ComposerDropHint } from './composer/ComposerDropHint'
import { ComposerImages } from './composer/ComposerImages'
import { ComposerToolbar } from './composer/ComposerToolbar'
import { MentionSuggestions } from './composer/MentionSuggestions'
import { FileMentionContext } from './FileMentionChip'
import { ReviewFeedback } from './composer/ReviewFeedback'
import { RetryNotice } from './composer/RetryNotice'
import { SlashSuggestions } from './composer/SlashSuggestions'
import { SteerHint } from './composer/SteerHint'
import { useWorkspaceVisible } from './WorkspaceLayout'
import { useComposer } from './composer/useComposer'
import { composerEditorClass, ComposerSurface, composerTextLayout } from './composer/ComposerSurface'
import { activeFileDrag, classifyComposerDrag, type ComposerDragKind } from './composer/file-drag'
import { tabMentions, type TabMention } from './composer/tab-mentions'
import { useTabReferenceDrop } from './composer/useTabReferenceDrop'
import { useSessionsStore } from '../stores/sessions'
import { registerVoiceSurface, type VoiceTarget } from '../stores/voice'
import { VoiceLiveBar } from './voice/VoiceControls'

export interface ComposerProps {
  centered?: boolean
  draftCwd?: string
  draftSessionId?: string | null
  explicitSessionId?: string | null
  isActive?: boolean
  workspace?: { project: string; branch: string } | null
}

/** Composes the input surface; session commands and editor lifecycle live in hooks. */
export const Composer = memo(function Composer({
  draftCwd,
  draftSessionId,
  explicitSessionId,
  isActive: paneActive = true,
  centered = false,
  workspace
}: ComposerProps) {
  const t = useT()
  const visible = useWorkspaceVisible()
  const isActive = paneActive && visible
  const { sessionId, isDraftSession, isStreaming, inputDisabled, bashMode, canRunBash, editor, dropExternal, insertTabReference, hasDraft, commands, mentions, attachments, send, sendVoiceText, abort, error, canRestore, restore } = useComposer(draftCwd, draftSessionId, explicitSessionId, isActive)
  const voiceTarget = useMemo<VoiceTarget | null>(
    () => (sessionId ? { kind: 'session', sessionId } : null),
    [sessionId]
  )
  const sendVoiceTextRef = useRef(sendVoiceText)
  sendVoiceTextRef.current = sendVoiceText
  const handleVoiceCommit = useCallback((text: string) => sendVoiceTextRef.current(text), [])
  const mentionContext = useMemo(() => ({ cwd: mentions.cwd, sessionId: sessionId ?? null }), [mentions.cwd, sessionId])
  const boxRef = useRef<HTMLDivElement>(null)
  const reducedMotion = useReducedMotion()
  const approval = useApprovalPrompt(sessionId)
  const [htmlDragKind, setHtmlDragKind] = useState<ComposerDragKind | null>(null)
  const acceptsTab = useCallback((reference: TabMention) => {
    const { openTabs } = useSessionsStore.getState()
    return tabMentions(openTabs, sessionId, mentions.cwd)
      .some((item) => item.kind === reference.kind && item.id === reference.id)
  }, [sessionId, mentions.cwd])
  const tabDragOver = useTabReferenceDrop({
    boxRef,
    enabled: Boolean(editor && !inputDisabled && !bashMode && approval === undefined),
    acceptsTab,
    onDropTab: insertTabReference,
    resetKey: sessionId
  })
  const dragKind: ComposerDragKind | null = tabDragOver ? 'tab' : htmlDragKind

  useEffect(() => {
    setHtmlDragKind(null)
  }, [sessionId, inputDisabled, bashMode, approval])

  useEffect(() => {
    if (!htmlDragKind) return
    const clear = () => setHtmlDragKind(null)
    window.addEventListener('dragend', clear)
    window.addEventListener('drop', clear)
    return () => {
      window.removeEventListener('dragend', clear)
      window.removeEventListener('drop', clear)
    }
  }, [htmlDragKind])
  // Answering hands the keyboard back to the prompt it replaced.
  const hadApproval = useRef(false)
  useEffect(() => {
    if (hadApproval.current && !approval && isActive) editor?.commands.focus()
    hadApproval.current = approval !== undefined
  }, [approval, editor, isActive])
  useEffect(() => {
    if (!voiceTarget || !isActive || approval !== undefined || inputDisabled || bashMode) return
    return registerVoiceSurface(voiceTarget, handleVoiceCommit)
  }, [voiceTarget, isActive, approval, inputDisabled, bashMode, handleVoiceCommit])
  // A home draft keeps its id when it becomes a tab, so an unchanged id means the same conversation got its first
  // message. A changed id is a tab switch: the transcript appears at once, and the box must not trail behind it.
  const [renderedSessionId, setRenderedSessionId] = useState(sessionId)
  const switchedSession = renderedSessionId !== sessionId
  useEffect(() => {
    if (renderedSessionId !== sessionId) setRenderedSessionId(sessionId)
  }, [renderedSessionId, sessionId])

  return (
    // Home screens and empty sessions centre the box; only the same session leaving that state glides it to the
    // bottom. Tab switches, queue growth, resizes and pane changes stay instant.
    <motion.div
      layout="position"
      layoutDependency={centered}
      transition={{ duration: reducedMotion || switchedSession || centered ? 0 : 0.5, ease: [0.22, 1, 0.36, 1] }}
      className={cn(chatColumn, '@container/composer-column relative isolate shrink-0 pb-3.5')}
    >
      <Activity mode={visible ? 'visible' : 'hidden'}>
      <FollowUpQueue key={sessionId ?? 'none'} sessionId={sessionId} />
      <CompactionStatus sessionId={sessionId} />
      <RetryNotice sessionId={sessionId} />
      <ReviewFeedback sessionId={sessionId} />
      <ApprovalPrompt sessionId={sessionId} autoFocus={isActive} />
      </Activity>
      {visible && !approval && !bashMode && voiceTarget ? (
        <VoiceLiveBar target={voiceTarget} isStreaming={isStreaming} onCommit={handleVoiceCommit} />
      ) : null}
      {/* Hidden rather than unmounted while a permission request stands in for it, keeping the draft. */}
      <Popover open={visible && !approval && !dragKind && (commands.open || mentions.open)} onOpenChange={(open) => { if (!open) { commands.dismiss(); mentions.dismiss() } }}>
        <PopoverAnchor asChild>
          <ComposerSurface
            ref={boxRef}
            data-tab-reference-target
            hidden={approval !== undefined}
            bashMode={bashMode}
            dragOver={dragKind !== null}
            onDragOver={(event) => {
              const native = event.nativeEvent
              const kind = classifyComposerDrag(native, {
                editable: Boolean(editor?.isEditable) && approval === undefined,
                disabled: inputDisabled,
                cwd: mentions.cwd,
                bashMode,
                internalDragging: Boolean(editor?.view.dragging)
              })
              setHtmlDragKind(kind)
              if (kind) {
                if (!event.defaultPrevented) {
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'copy'
                }
              } else if (activeFileDrag(native) && !event.defaultPrevented) {
                event.preventDefault()
                event.dataTransfer.dropEffect = 'none'
              }
            }}
            onDragLeave={(event) => {
              if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
              setHtmlDragKind(null)
            }}
            onDrop={(event) => {
              setHtmlDragKind(null)
              if (!event.defaultPrevented) dropExternal(event.nativeEvent)
            }}
            before={(
              <>
                <ComposerDropHint kind={approval === undefined ? dragKind : null} />
                <SteerHint visible={!dragKind && !inputDisabled && isStreaming && hasDraft && !bashMode && !commands.open && !mentions.open} />
              </>
            )}
            toolbar={(
              <Activity mode={visible ? 'visible' : 'hidden'}>
                <ComposerToolbar
                  sessionId={sessionId}
                  isStreaming={isStreaming}
                  bashMode={bashMode}
                  canRunBash={canRunBash}
                  hasDraft={hasDraft}
                  isDraftSession={isDraftSession}
                  inputDisabled={inputDisabled}
                  voiceTarget={voiceTarget}
                  onVoiceCommit={handleVoiceCommit}
                  onSend={send}
                  onAbort={abort}
                />
              </Activity>
            )}
          >
            {bashMode ? (
              <p role="status" className="px-3.5 pt-3 text-xs text-muted-foreground">
                {t('composer.bashModeHint')}
              </p>
            ) : null}
            <FileMentionContext.Provider value={mentionContext}>
              <EditorContent
                editor={editor}
                className={cn(composerTextLayout, composerEditorClass, dragKind && '[&_.ProseMirror]:caret-transparent', bashMode && 'font-mono')}
              />
            </FileMentionContext.Provider>
            <ComposerImages images={attachments.images} onPreview={attachments.setPreview} onRemove={attachments.remove} disabled={inputDisabled} />
            {attachments.error ? <p role="alert" className="px-3.5 pb-1.5 text-xs text-destructive">{attachments.error}</p> : null}
            {error ? <p role="alert" className="px-3.5 pb-1.5 text-xs text-destructive">{error}</p> : null}
            {canRestore ? (
              <Button type="button" variant="link" size="xs" className="mx-2.5 mb-1.5" disabled={inputDisabled} onClick={restore}>
                {t('composer.restoreDraft')}
              </Button>
            ) : null}
          </ComposerSurface>
        </PopoverAnchor>
        {!approval && commands.open ? <SlashSuggestions commands={commands} anchorRef={boxRef} /> : null}
        {!approval && mentions.open ? <MentionSuggestions mentions={mentions} anchorRef={boxRef} /> : null}
      </Popover>
      {/* Where a new conversation will start matters before it exists; inside one the sidebar already says so. */}
      {centered && workspace ? (
        <div data-composer-status className="flex min-h-8 min-w-0 items-center gap-5 px-3.5 pt-2 text-xs text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            <Folder className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate" title={workspace.project}>{workspace.project}</span>
          </span>
          <span className="flex min-w-0 items-center gap-1.5">
            <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate" title={workspace.branch}>{workspace.branch}</span>
          </span>
        </div>
      ) : null}
      <ImagePreview src={visible ? attachments.preview : null} onClose={() => attachments.setPreview(null)} />
    </motion.div>
  )
})
