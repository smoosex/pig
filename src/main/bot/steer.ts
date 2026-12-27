/** Literal steering into an already streaming, tracker-owned Bot session. */
import type { AgentSession } from '@earendil-works/pi-coding-agent'
import type { PermissionMode } from '../../shared/permissions'
import { hasPendingApproval } from '../extension-ui'
import { restrictPermissionMode } from '../permissions/mode'
import { sessionPermission } from '../permissions/store'
import { managedOverlays } from '../pi/managed-overlay'
import type { SessionTaskTracker } from '../pi/session-agent-tasks'
import { getLive } from '../pi/session-registry'
import type { BotBackendSteerParams } from './task-manager'

interface BackendBinding {
  tracker: SessionTaskTracker
  controllerId: string
  sessionTaskId: string
  mode: PermissionMode
}

// Tracker status can still be running for a tick after a same-ID runtime replacement.
const bindings = new WeakMap<AgentSession, BackendBinding>()

export function bindBackendSteer(session: AgentSession, binding: BackendBinding): void {
  bindings.set(session, binding)
}

export function steerBackendSession(params: BotBackendSteerParams): void {
  const { sessionId, sessionTaskId, callerPermissionMode } = params
  const session = getLive(sessionId)?.agentSession
  const binding = session && bindings.get(session)
  if (!session || !binding || !sessionTaskId || binding.sessionTaskId !== sessionTaskId || managedOverlays.get(sessionId)?.mode !== params.mode) {
    throw new Error('Bot session is no longer managed or was replaced')
  }
  const { tracker, controllerId, mode } = binding
  tracker.assertSubmissionActive(sessionTaskId)
  const task = tracker.status(controllerId, sessionTaskId)
  if (task.sessionId !== sessionId || task.status !== 'running' || task.blockedBy || hasPendingApproval(sessionId)) {
    throw new Error('Bot session is not running or is awaiting approval')
  }
  const ceiling = restrictPermissionMode(callerPermissionMode, sessionPermission(controllerId).mode)
  if (sessionPermission(sessionId).mode !== mode || restrictPermissionMode(mode, ceiling) !== mode ||
      (params.mode === 'read') !== (mode === 'read-only')) {
    throw new Error('Bot session permissions changed or exceed the caller’s permissions')
  }
  const { agent } = session
  if (!session.isStreaming || session.isCompacting || session.isRetrying || !agent.signal || agent.signal.aborted) {
    throw new Error('Bot session has no active stream to steer')
  }

  // AgentSession.prompt can start a new turn; AgentSession.steer awaits input hooks
  // and expands templates. The core queue accepts a literal user message synchronously.
  const message = { role: 'user' as const, content: [{ type: 'text' as const, text: params.instruction }], timestamp: Date.now() }
  agent.steer(message)
  void session.waitForIdle().then(() => {
    // Aborts can leave undrained messages. Never leak one into a later manual turn
    // or drop another producer's queued messages. peek only exposes one by default.
    if (!agent.hasQueuedMessages()) return
    const previousMode = agent.steeringMode
    agent.steeringMode = 'all'
    const queued = agent.peekQueuedMessages()
    agent.steeringMode = previousMode
    if (!queued.includes(message)) return
    agent.clearSteeringQueue()
    for (const pending of queued) if (pending !== message) agent.steer(pending)
  })
}
