import { failureMessage } from '../../lib/ipc-error'
import { useEffect, useRef } from 'react'
import { t } from '../../lib/i18n'
import { stripPastedTextAttachments } from '../../../../shared/pasted-text'
import { api, type PromptStreamingBehavior, type SessionPreviewFallback } from '../../ipc/api'
import { useSessionsStore } from '../../stores/sessions'
import { composerUserMessage, textToComposerDocument, trimComposer } from './document'
import type { useComposerEditor } from './useComposerEditor'
import { hasIssueMention } from './issue-mentions'
import { hasSkillMention } from '../SkillMentionNode'
import { hasTabMention } from './tab-mentions'
import type { useComposerImages } from './useComposerImages'
import { useComposerDraftsStore } from '../../stores/composer-drafts'
import { useSystemUIStore } from '../../stores/system-ui'

interface SubmissionOptions {
  sessionId: string | null
  draftCwd?: string
  isDraftSession?: boolean
  document: ReturnType<typeof useComposerEditor>
  attachments: ReturnType<typeof useComposerImages>
  bashMode?: boolean
  onBashSubmitted?: () => void
}

/** IPC failures are a UI boundary: report them per session and retain unaccepted drafts.
 * Runtime-instance checks keep late failures from resurrecting closed or replaced sessions. */
export function useComposerSubmission({ sessionId, draftCwd, isDraftSession, document, attachments, bashMode = false, onBashSubmitted }: SubmissionOptions) {
  const errors = useComposerDraftsStore((state) => state.errors)
  const failedDrafts = useComposerDraftsStore((state) => state.failedDrafts)
  const setErrors = useComposerDraftsStore((state) => state.setErrors)
  const setFailedDrafts = useComposerDraftsStore((state) => state.setFailedDrafts)
  const bashInFlight = useRef(new Set<string>())
  const stopEpochs = useRef(new Map<string, number>())
  const recoverable = sessionId ? failedDrafts[sessionId] : undefined
  const errorKey = sessionId ?? (draftCwd ? `draft:${draftCwd}` : '')

  function stopEpoch(target: string): number {
    return stopEpochs.current.get(target) ?? 0
  }

  function report(target: string, cause: unknown): void {
    setErrors((current) => ({ ...current, [target]: failureMessage(cause) }))
  }

  function restore(): void {
    if (!sessionId || !recoverable?.length || !document.editor || document.editor.isDestroyed) return
    const current = document.getDraft()
    const content = recoverable.flatMap((draft) => draft.content.content ?? [])
    if (current.text || current.attachments.length) content.push(...(document.editor.getJSON().content ?? []))
    document.restore({ type: 'doc', content })
    attachments.restore(recoverable.flatMap((draft) => draft.images))
    setFailedDrafts((current) => {
      const next = { ...current }
      delete next[sessionId]
      return next
    })
  }

  useEffect(() => {
    if (recoverable?.length && !document.getDraft().text && attachments.getImages().length === 0) restore()
  }, [recoverable, document.draft, attachments.images, sessionId])

  async function send(streamingBehavior: PromptStreamingBehavior = 'followUp'): Promise<void> {
    if (!document.editor || (sessionId && (useSystemUIStore.getState().returningReviewSessions[sessionId] ||
      useSessionsStore.getState().runtime[sessionId]?.isNavigatingBranch))) return
    const serialized = document.getDraft()
    const images = attachments.getImages()
    const hasAttachments = serialized.attachments.length > 0
    const trimmed = serialized.text.trim()
    if (!trimmed && !hasAttachments && images.length === 0) return
    const target = sessionId
    if (!target || bashInFlight.current.has(target)) return
    const command = bashMode ? serialized.text.trim() : null
    if (command !== null) {
      const refusal = hasAttachments || images.length > 0 ? 'composer.bashAttachments'
        : (hasTabMention(document.editor.state.doc) || hasIssueMention(document.editor.state.doc) || hasSkillMention(document.editor.state.doc)) ? 'composer.bashReferences' : null
      if (refusal) setErrors((current) => ({ ...current, [target]: t(refusal) }))
      if (!command || refusal) return
    }

    const saved = { content: command !== null ? textToComposerDocument(`!${serialized.text}`) : document.editor.getJSON(), images: images.map(({ id, mimeType, data }) => ({ id, mimeType, data })) }
    const submittedContent = useComposerDraftsStore.getState().drafts[target]?.content
    const consumePromotedDraft = () => useComposerDraftsStore.getState().consumeDraft(
      target, submittedContent, saved.images.map(image => image.id), command !== null,
      useSessionsStore.getState().activeTabId === target
    )
    const payload = images.map(({ mimeType, data }) => ({ mimeType, data }))
    const prompt = trimComposer(serialized)
    const titleText = hasAttachments ? stripPastedTextAttachments(prompt.text, prompt.attachments).trim() : trimmed
    // An attachments/images-only first message has no text to show: the title is a marker the store
    // translates, never a frozen word.
    const fallback: SessionPreviewFallback | undefined = hasAttachments ? 'pastedText' : images.length > 0 ? 'image' : undefined
    const title = titleText.slice(0, 500) || (fallback === 'pastedText' ? t('composer.pastedText') : fallback === 'image' ? t('common.image') : '')
    const text = prompt.text
    if (command !== null) bashInFlight.current.add(target)

    if (isDraftSession) {
      if (!draftCwd) {
        bashInFlight.current.delete(target)
        return
      }
      try {
        if (!await useSessionsStore.getState().promoteDraft(draftCwd, target)) {
          bashInFlight.current.delete(target)
          return
        }
      } catch (error) {
        bashInFlight.current.delete(target)
        report(errorKey, error)
        return
      }
    }

    if (command !== null) {
      const initial = useSessionsStore.getState().runtime[target]
      if (!initial) {
        bashInFlight.current.delete(target)
        return
      }
      if (initial.isStreaming || initial.bashExecution) {
        bashInFlight.current.delete(target)
        report(target, new Error(t('composer.bashBusy')))
        return
      }
      const instanceId = initial.instanceId
      const isCurrent = () => useSessionsStore.getState().runtime[target]?.instanceId === instanceId
      const id = crypto.randomUUID()
      let begun = false
      let cleared = false
      let result: Awaited<ReturnType<typeof api.executeBash>> | undefined
      let persistedTurnId: string | undefined
      setErrors((current) => ({ ...current, [target]: undefined }))
      try {
        const prepared = await api.prepareSession(target)
        if (!isCurrent()) return
        if (useSessionsStore.getState().runtime[target]?.isStreaming) {
          report(target, new Error(t('composer.bashBusy')))
          return
        }
        if (prepared.created) {
          void useSessionsStore.getState().refreshCwd(prepared.cwd).catch((error) => {
            if (isCurrent()) report(target, error)
          })
        }
        useSessionsStore.getState().beginBash(target, id, command)
        begun = true
        if (isDraftSession) {
          cleared = consumePromotedDraft()
        } else if (document.getDraft() === serialized) {
          document.clear()
          onBashSubmitted?.()
          cleared = true
        }
        useSessionsStore.getState().previewSessionTitle(target, `!${command.slice(0, 499)}`)
        result = await api.executeBash(target, command, id)
        if (!isCurrent()) return
        const results = await Promise.allSettled([
          useSessionsStore.getState().hydrateTurns(target, { keepOlderTurns: true }),
          useSessionsStore.getState().refreshCwd(prepared.cwd)
        ])
        if (results[0].status === 'fulfilled' && results[0].value) {
          const last = useSessionsStore.getState().runtime[target]?.turns.at(-1)
          if (last?.bash?.command === command) persistedTurnId = last.id
        }
        const failed = results.find((item) => item.status === 'rejected')
        if (failed?.status === 'rejected') report(target, failed.reason)
      } catch (error) {
        if (isCurrent()) {
          if (cleared && !result) setFailedDrafts((current) => ({ ...current, [target]: [...(current[target] ?? []), saved] }))
          report(target, error)
        }
      } finally {
        if (begun) useSessionsStore.getState().endBash(target, id, result, persistedTurnId)
        bashInFlight.current.delete(target)
      }
      return
    }

    const state = useSessionsStore.getState()
    const runtime = state.runtime[target]
    if (!runtime) return
    const instanceId = runtime.instanceId
    const isCurrent = () => useSessionsStore.getState().runtime[target]?.instanceId === instanceId
    const streaming = runtime.isStreaming
    const agentRunRevision = runtime.agentRunRevision
    setErrors((current) => ({ ...current, [target]: undefined }))

    const optimistic = composerUserMessage(text, payload, prompt.attachments, prompt.mentions, prompt.skillMentions)
    if (!streaming) state.beginPrompt(target, optimistic)
    if (title) state.previewSessionTitle(target, title, fallback)
    // The home editor can already be gone; clear the submitted session and rehydrate its new editor.
    if (isDraftSession) consumePromotedDraft()
    else {
      document.clear()
      attachments.clear()
    }

    const startedAt = stopEpoch(target)
    let cwd: string
    try {
      const prepared = await api.prepareSession(target)
      if (!isCurrent()) return
      if (stopEpoch(target) !== startedAt) {
        if (!streaming) useSessionsStore.getState().rollbackPrompt(target, optimistic, agentRunRevision)
        setFailedDrafts((current) => ({ ...current, [target]: [...(current[target] ?? []), saved] }))
        return
      }
      cwd = prepared.cwd
      if (prepared.created) {
        void useSessionsStore.getState().refreshCwd(cwd).catch((error) => {
          if (isCurrent()) report(target, error)
        })
      }
      await api.prompt(
        target,
        text,
        payload.length > 0 ? payload : undefined,
        hasAttachments ? prompt.attachments : undefined,
        streamingBehavior,
        prompt.mentions.length > 0 ? prompt.mentions : undefined,
        prompt.skillMentions.length > 0 ? prompt.skillMentions : undefined
      )
    } catch (error) {
      if (!isCurrent()) return
      const current = useSessionsStore.getState()
      const activeRuntime = current.runtime[target]
      const unaccepted = streaming || activeRuntime?.pendingUserMessage
      if (unaccepted) {
        if (!streaming) current.rollbackPrompt(target, optimistic, agentRunRevision)
        setFailedDrafts((current) => ({ ...current, [target]: [...(current[target] ?? []), saved] }))
      }
      report(target, error)
      return
    }

    if (!isCurrent()) return
    const current = useSessionsStore.getState()
    const consumedCommand = !streaming && current.runtime[target]?.pendingUserMessage
    if (consumedCommand) current.rollbackPrompt(target, optimistic, agentRunRevision)
    const results = await Promise.allSettled([
      useSessionsStore.getState().refreshCwd(cwd),
      useSessionsStore.getState().loadControls(target),
      ...(consumedCommand ? [useSessionsStore.getState().hydrateTurns(target, { keepOlderTurns: true })] : [])
    ])
    const failed = results.find((result) => result.status === 'rejected')
    if (isCurrent() && failed?.status === 'rejected') report(target, failed.reason)
  }

  async function sendVoiceText(rawText: string): Promise<'send' | 'steer' | 'ignored'> {
    const trimmed = rawText.trim()
    if (!trimmed) return 'ignored'
    const target = sessionId
    if (
      !target ||
      bashMode ||
      bashInFlight.current.has(target) ||
      useSystemUIStore.getState().returningReviewSessions[target] ||
      useSessionsStore.getState().runtime[target]?.isNavigatingBranch
    ) {
      return 'ignored'
    }

    if (isDraftSession) {
      if (!draftCwd) return 'ignored'
      try {
        if (!(await useSessionsStore.getState().promoteDraft(draftCwd, target))) {
          return 'ignored'
        }
      } catch (error) {
        report(errorKey, error)
        return 'ignored'
      }
    }

    const state = useSessionsStore.getState()
    const runtime = state.runtime[target]
    if (!runtime || runtime.bashExecution) return 'ignored'
    const instanceId = runtime.instanceId
    const isCurrent = () => useSessionsStore.getState().runtime[target]?.instanceId === instanceId
    const streaming = runtime.isStreaming
    const streamingBehavior: PromptStreamingBehavior = streaming ? 'steer' : 'followUp'
    const agentRunRevision = runtime.agentRunRevision
    setErrors((current) => ({ ...current, [target]: undefined }))

    const optimistic = composerUserMessage(trimmed, [], [], [], [])
    if (!streaming) state.beginPrompt(target, optimistic)
    state.previewSessionTitle(target, trimmed.slice(0, 500))

    const startedAt = stopEpoch(target)
    let cwd: string
    try {
      const prepared = await api.prepareSession(target)
      if (!isCurrent()) return 'ignored'
      if (stopEpoch(target) !== startedAt) {
        if (!streaming) useSessionsStore.getState().rollbackPrompt(target, optimistic, agentRunRevision)
        return 'ignored'
      }
      cwd = prepared.cwd
      if (prepared.created) {
        void useSessionsStore.getState().refreshCwd(cwd).catch((error) => {
          if (isCurrent()) report(target, error)
        })
      }
      await api.prompt(target, trimmed, undefined, undefined, streamingBehavior)
    } catch (error) {
      if (!isCurrent()) return 'ignored'
      if (!streaming && useSessionsStore.getState().runtime[target]?.pendingUserMessage) {
        useSessionsStore.getState().rollbackPrompt(target, optimistic, agentRunRevision)
      }
      report(target, error)
      throw error
    }

    if (!isCurrent()) return streaming ? 'steer' : 'send'
    const current = useSessionsStore.getState()
    const consumedCommand = !streaming && current.runtime[target]?.pendingUserMessage
    if (consumedCommand) current.rollbackPrompt(target, optimistic, agentRunRevision)
    const results = await Promise.allSettled([
      useSessionsStore.getState().refreshCwd(cwd),
      useSessionsStore.getState().loadControls(target),
      ...(consumedCommand ? [useSessionsStore.getState().hydrateTurns(target, { keepOlderTurns: true })] : [])
    ])
    const failed = results.find((result) => result.status === 'rejected')
    if (isCurrent() && failed?.status === 'rejected') report(target, failed.reason)
    return streaming ? 'steer' : 'send'
  }

  async function abort(): Promise<void> {
    if (!sessionId) return
    if (useSessionsStore.getState().runtime[sessionId]?.bashExecution) {
      try {
        await api.abortBash(sessionId)
      } catch (error) {
        report(sessionId, error)
      }
      return
    }
    stopEpochs.current.set(sessionId, stopEpoch(sessionId) + 1)
    try {
      await api.abort(sessionId)
    } catch (error) {
      report(sessionId, error)
    }
  }

  return {
    send,
    sendVoiceText,
    abort,
    error: errorKey ? errors[errorKey] : undefined,
    canRestore: Boolean(recoverable?.length),
    restore
  }
}
