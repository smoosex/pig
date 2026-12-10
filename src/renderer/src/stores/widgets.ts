/**
 * Renderer helpers for inline widget inline cards: cross-surface settings navigation,
 * clipboard copy, safe draft pre-filling, and non-blocking replies back into sessions or Bot.
 */
import { create } from 'zustand'
import { toast } from 'sonner'
import type { WidgetSettingsTarget, WidgetSurface } from '../../../shared/widgets'
import { api } from '../ipc/api'
import { composerUserMessage, restoredPromptToComposerDocument } from '../components/composer/document'
import { useBotStore } from './bot'
import { useComposerDraftsStore } from './composer-drafts'
import { useSessionsStore } from './sessions'
import { useSystemUIStore } from './system-ui'

let settingsNavToken = 0

export const useWidgetStore = create<{
  settingsNav: { target: WidgetSettingsTarget; token: number; sectionConsumed: boolean; subtargetConsumed: boolean } | null
  requestSettings(target: WidgetSettingsTarget): void
  markSettingsConsumed(part: 'section' | 'subtarget'): void
}>((set) => ({
  settingsNav: null,
  requestSettings: (target) => set({ settingsNav: { target, token: ++settingsNavToken, sectionConsumed: false, subtargetConsumed: false } }),
  markSettingsConsumed: (part) => set((s) =>
    s.settingsNav ? { settingsNav: { ...s.settingsNav, [part === 'section' ? 'sectionConsumed' : 'subtargetConsumed']: true } } : s
  )
}))

export const requestOpenSettings = (target: WidgetSettingsTarget): void => useWidgetStore.getState().requestSettings(target)

export function copyWidgetText(text: string, successLabel: string, errorLabel?: string, onCopied?: () => void): void {
  void navigator.clipboard.writeText(text).then(
    () => { onCopied?.(); toast.success(successLabel) },
    () => { if (errorLabel) toast.error(errorLabel) }
  )
}

export function fillWidgetPromptDraft(surface: WidgetSurface, sessionId: string | null | undefined, text: string): boolean {
  if (surface === 'bot') { useBotStore.getState().setDraftInput(text); return true }
  if (!sessionId) return false
  const drafts = useComposerDraftsStore.getState()
  drafts.restoreDraft(sessionId, { content: restoredPromptToComposerDocument(text, [], [], []), images: drafts.drafts[sessionId]?.images ?? [] })
  return true
}

/** Sends a user-confirmed inline inline widget submission as the next message without touching composer drafts. */
export async function sendWidgetReply(surface: WidgetSurface, sessionId: string | null | undefined, text: string): Promise<boolean> {
  const trimmed = text.trim()
  if (!trimmed) return false
  if (surface === 'bot') { await useBotStore.getState().sendMessage({ text: trimmed }); return true }
  if (!sessionId || useSystemUIStore.getState().returningReviewSessions[sessionId]) return false
  const state = useSessionsStore.getState()
  const runtime = state.runtime[sessionId]
  if (!runtime || runtime.isNavigatingBranch) return false

  const { instanceId, isStreaming: streaming, agentRunRevision } = runtime
  const isCurrent = () => useSessionsStore.getState().runtime[sessionId]?.instanceId === instanceId
  const optimistic = composerUserMessage(trimmed, [], [], [], [])
  if (!streaming) state.beginPrompt(sessionId, optimistic)

  let cwd: string
  try {
    const prepared = await api.prepareSession(sessionId)
    if (!isCurrent()) return false
    cwd = prepared.cwd
    if (prepared.created) void useSessionsStore.getState().refreshCwd(cwd).catch(() => {})
    await api.prompt(sessionId, trimmed, undefined, undefined, 'followUp')
  } catch (error) {
    if (isCurrent() && !streaming && useSessionsStore.getState().runtime[sessionId]?.pendingUserMessage) {
      useSessionsStore.getState().rollbackPrompt(sessionId, optimistic, agentRunRevision)
    }
    throw error
  }

  if (!isCurrent()) return true
  const current = useSessionsStore.getState()
  const consumedCommand = !streaming && Boolean(current.runtime[sessionId]?.pendingUserMessage)
  if (consumedCommand) current.rollbackPrompt(sessionId, optimistic, agentRunRevision)
  await Promise.allSettled([
    current.refreshCwd(cwd), current.loadControls(sessionId),
    ...(consumedCommand ? [current.hydrateTurns(sessionId, { keepOlderTurns: true })] : [])
  ])
  return true
}
