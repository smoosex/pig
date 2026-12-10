import { createPastedTextDeliveryMetadata, PASTED_TEXT_CUSTOM_TYPE } from '../../shared/pasted-text'
import { extractIssueMentionNumbers } from '../../shared/kanban'
import { awaitCompactionBeforePrompt } from '../features/memory/proactive-compaction'
import { kanban } from '../features/kanban/service'
import { worktrees } from '../project-worktrees'
import { nameWorktreeBranch } from './branch-namer'
import { queuePendingUserMessage } from './event-bridge'
import { normalizeSessionPrompt, type SessionPromptInput } from './prompt-input'
import { activateSessionInput } from './session-registry'
import { sessionStopCoordinator } from './session-stop'
import { isReviewReturning } from '../features/ui-bridge'

const compactionWaiters = new Map<string, Set<AbortController>>()
sessionStopCoordinator.registerParticipant({
  onBeforeStop: (sessionId) => {
    for (const controller of compactionWaiters.get(sessionId) ?? []) controller.abort()
  }
})

/**
 * Submit a prompt and attach display metadata when Pi accepts its user message.
 * Queued follow-ups must not persist metadata or rename a worktree before delivery.
 */
export async function promptSession(sessionId: string, input: SessionPromptInput, options: { controlToken?: symbol; literal?: boolean; beforeSubmit?: () => void } = {}): Promise<void> {
  const {
    session: { cwd, agentSession },
    releaseInput
  } = await activateSessionInput(sessionId, options.controlToken)
  try {
    options.beforeSubmit?.()
    if (isReviewReturning(sessionId)) throw new Error('Cannot submit a prompt while returning from review. Wait for the return to finish and retry.')
    const prompt = normalizeSessionPrompt(input)
    if (!options.literal && /^\/mcp(?:\s|$)/.test(prompt.modelText)) {
      throw new Error('Manage MCP servers in Settings instead of using /mcp.')
    }
    worktrees.assertAvailable(cwd)
    if (agentSession.isBashRunning) throw new Error('Session is running a bash command')
    if (agentSession.isCompacting) {
      const waiter = new AbortController()
      let set = compactionWaiters.get(sessionId)
      if (!set) {
        set = new Set()
        compactionWaiters.set(sessionId, set)
      }
      set.add(waiter)
      try {
        await awaitCompactionBeforePrompt(sessionId, agentSession, waiter.signal)
      } finally {
        set.delete(waiter)
        if (set.size === 0) compactionWaiters.delete(sessionId)
      }
      options.beforeSubmit?.()
      if (isReviewReturning(sessionId)) throw new Error('Cannot submit a prompt while returning from review. Wait for the return to finish and retry.')
      worktrees.assertAvailable(cwd)
      if (agentSession.isBashRunning) throw new Error('Session is running a bash command')
    }
    // Pi decides whether to start or queue after its input hooks; a preflight busy snapshot can be stale.
    const streamingBehavior =
      input.streamingBehavior === 'steer' || input.streamingBehavior === 'followUp'
        ? input.streamingBehavior
        : undefined
    // Extension commands execute directly in Pi; this input never becomes a queued user message.
    const isExtensionCommand =
      !options.literal && prompt.modelText.startsWith('/') &&
      agentSession.extensionRunner.getCommand(prompt.modelText.slice(1).split(' ', 1)[0]) !==
        undefined
    const pending = isExtensionCommand
      ? undefined
      : queuePendingUserMessage(
          agentSession,
          prompt.modelText,
          prompt.displayMetadata,
          (deliveredText) => {
            if (prompt.metadata) {
              agentSession.sessionManager.appendCustomEntry(
                PASTED_TEXT_CUSTOM_TYPE,
                createPastedTextDeliveryMetadata(prompt.modelText, prompt.metadata, deliveredText)
              )
            }
            const mentionedIssues = extractIssueMentionNumbers(deliveredText)
            if (mentionedIssues.length > 0) {
              void kanban
                .linkSession(mentionedIssues, { sessionId, cwd })
                .catch((error) => console.error('Kanban session link failed:', error))
            }
            void worktrees
              .nameOnFirstPrompt(cwd, prompt.namingText, nameWorktreeBranch)
              .catch((error) => console.error('Worktree naming failed:', error))
          },
          streamingBehavior,
          prompt.images
        )
    try {
      const submit = () => agentSession.prompt(prompt.piModelText, {
        ...(options.literal ? { expandPromptTemplates: false, source: 'extension' as const } : {}),
        ...(prompt.images.length > 0 ? { images: prompt.images } : {}),
        ...(streamingBehavior ? { streamingBehavior } : {}),
        beforeStart: options.beforeSubmit,
        preflightResult: (disposition) => {
          if (disposition === 'handled') pending?.cancel()
        }
      })
      await (pending ? pending.submit(submit) : submit())
    } catch (error) {
      pending?.cancel()
      throw error
    }
  } finally {
    releaseInput()
  }
}
