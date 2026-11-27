/**
 * Appends file/diff annotations as a structured Markdown attachment in a target session's composer
 * draft and switches to that session, matching browser annotations' explicit-send flow.
 */
import { buildCodeAnnotationsPrompt, type CodeAnnotation } from '../../../../shared/code-annotations'
import { utf8ByteLength } from '../../../../shared/pasted-text'
import { t } from '../../lib/i18n'
import { useCodeAnnotationsStore } from '../../stores/code-annotations'
import { useComposerDraftsStore, type FailedDraft } from '../../stores/composer-drafts'
import { useFilesStore } from '../../stores/files'
import { useSessionsStore } from '../../stores/sessions'
import type { OpenTab } from '../../stores/sessions/types'

type ExistingDraft = Partial<FailedDraft> | undefined

export function appendCodeAnnotationsDraft(
  draft: ExistingDraft,
  annotations: CodeAnnotation[],
  filename: string
): FailedDraft {
  const text = buildCodeAnnotationsPrompt(annotations)
  const attachment = [
    { type: 'pastedText', attrs: { id: crypto.randomUUID(), text, byteSize: utf8ByteLength(text), filename } },
    { type: 'text', text: ' ' }
  ]
  const blocks = draft?.content?.content ?? []
  const last = blocks.at(-1)
  const content =
    last?.type === 'paragraph' && !last.content?.length
      ? [...blocks.slice(0, -1), { type: 'paragraph', content: attachment }]
      : [...blocks, { type: 'paragraph', content: attachment }]
  return {
    content: { ...(draft?.content ?? { type: 'doc' }), content },
    images: [...(draft?.images ?? [])]
  }
}

/** Open conversation tabs eligible to receive annotations from `cwd`. */
export function annotationDestinationTabs(openTabs: readonly OpenTab[], cwd: string): OpenTab[] {
  return openTabs.filter(
    (tab) => (tab.kind === 'project' || tab.kind === 'chat') && tab.cwd === cwd
  )
}

export async function addCodeAnnotationsToSession(
  cwd: string,
  sessionId: string,
  annotations: CodeAnnotation[]
): Promise<void> {
  if (!annotations.length) return
  const sessions = useSessionsStore.getState()
  if (
    !sessions.openTabs.some(
      (tab) => tab.id === sessionId && (tab.kind === 'project' || tab.kind === 'chat')
    )
  ) {
    throw new Error(t('annotations.sessionClosed'))
  }
  const drafts = useComposerDraftsStore.getState()
  const label =
    annotations.length === 1
      ? `${annotations[0]!.path}`
      : t('annotations.attachmentTitle')
  drafts.restoreDraft(
    sessionId,
    appendCodeAnnotationsDraft(drafts.drafts[sessionId], annotations, label)
  )
  useCodeAnnotationsStore.getState().setTargetSession(cwd, sessionId)
  await sessions.activateTab(sessionId)
}

export async function addCodeAnnotationsToNewSession(
  cwd: string,
  annotations: CodeAnnotation[]
): Promise<string> {
  if (!annotations.length) throw new Error(t('annotations.emptyTitle'))
  const sessions = useSessionsStore.getState()
  const isChatCwd =
    !sessions.projects.some(
      (project) =>
        project.cwd === cwd || project.worktrees?.some((worktree) => worktree.cwd === cwd)
    ) && sessions.openTabs.some((tab) => tab.kind === 'chat' && tab.cwd === cwd)
  const created = isChatCwd ? await sessions.newChat() : await sessions.newSession(cwd)
  if (!created) throw new Error(t('annotations.createSessionFailed'))
  await addCodeAnnotationsToSession(cwd, created, annotations)
  return created
}

export function openAnnotationLocation(annotation: CodeAnnotation): void {
  const sessions = useSessionsStore.getState()
  if (annotation.source === 'diff') {
    void sessions.openChangesTab(annotation.cwd, annotation.path, annotation.diffScope ?? 'all')
    return
  }
  void sessions.openFileTab(annotation.cwd, annotation.path, { preview: true })
  useFilesStore.getState().revealLine(annotation.cwd, annotation.path, annotation.startLine)
}
