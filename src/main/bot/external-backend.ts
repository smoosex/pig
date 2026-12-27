/**
 * Adapter connecting Pig Bot's task lifecycle (`BotTaskManager`) to external CLI coding agents
 * via `ExternalAgentHost` (GUI / ACP protocol only). Keeps external-agent runtime details,
 * permission ceilings, approval mirroring, and read-mode drift detection isolated from `BotService`.
 */
import { basename } from 'node:path'
import type { PromptStreamingBehavior } from '../../shared/api'
import type {
  BotMirroredApproval,
  BotRunExternalMeta,
  BotStopOrigin,
  BotTask,
  BotTaskMode
} from '../../shared/bot'
import type {
  ExternalAgentArtifact,
  ExternalAgentEvent,
  ExternalAgentPermissionRequest,
  ExternalAgentProviderId,
  ExternalAgentProviderStatus
} from '../../shared/external-agents'
import { isSafeExternalArtifactPath } from '../../shared/external-agents-reducer'
import type { PermissionMode } from '../../shared/permissions'
import type {
  ExternalAgentCloseReason,
  ExternalAgentHost,
  ExternalAgentRunSettledInfo,
  ExternalAgentWindow
} from '../external-agents/host'
import { isAcpAuthError } from '../external-agents/transports/acp-session'
import { diffUnexpectedGitChanges, snapshotGitStatusLines } from './worktree-policy'

export interface BotExternalRunOutcome {
  taskId: string
  runId: string
  tabId: string
  status: 'completed' | 'aborted' | 'failed'
  reply: string
  error?: string
  errorCode?: string
  stopOrigin?: BotStopOrigin
  artifactPaths?: string[]
  /** Files newly modified during a `mode: 'read'` external run (drift detected against pre-run git snapshot). */
  unexpectedReadChanges?: string[]
}

export interface BotExternalBackendCallbacks {
  getHost: () => ExternalAgentHost | undefined
  getWindow: () => ExternalAgentWindow | undefined
  isTaskActiveForSession: (tabId: string) => Promise<boolean>
  onProgressEvent: (taskId: string, runId: string, event: ExternalAgentEvent) => void
  onPermissionCreated: (taskId: string, tabId: string, request: ExternalAgentPermissionRequest) => Promise<void> | void
  onPermissionCleared: (taskId: string, tabId: string, requestId: string) => Promise<void> | void
  onRunSettled: (outcome: BotExternalRunOutcome) => Promise<void> | void
  onExternalSessionClosed: (tabId: string, origin: BotStopOrigin, error?: Error) => Promise<void> | void
  onUserTakeoverInIdleSession: (tabId: string) => Promise<void> | void
}

interface ActiveExternalBinding {
  taskId: string
  runId: string
  tabId: string
  provider: ExternalAgentProviderId
  cwd: string
  mode: BotTaskMode
  preRunGitStatus: Set<string> | null
  settled: boolean
  unsubEvent: () => void
  unsubSettled: () => void
}

/**
 * Permission ceiling for external CLI agents:
 * - `full-access`: honors the provider's own `skipPermissions` preference for both `read` and `write`
 *   (reusing the same resident ACP daemon rather than forcing a jarring split where read tasks prompt
 *   while write tasks auto-approve). Read tasks still get read-only instructions + post-run drift check.
 * - `default` / `read-only`: forces `skipPermissions: false` so external agents cannot bypass Pig ceilings.
 */
export function resolveExternalSkipPermissions(
  callerPermissionMode: PermissionMode,
  providerSkipPermissions: boolean
): boolean {
  if (callerPermissionMode !== 'full-access') return false
  return providerSkipPermissions
}

export function buildExternalTaskPrompt(intent: string, mode: BotTaskMode): string {
  if (mode !== 'read') return intent
  return [
    '[READ-ONLY TASK: Inspect and analyze only. Do NOT edit, create, delete, or format any files, and do NOT run commands that mutate repository state or install packages.]',
    '',
    intent
  ].join('\n')
}

function mapCloseReasonToStopOrigin(reason: ExternalAgentCloseReason): BotStopOrigin {
  switch (reason) {
    case 'app_shutdown':
      return 'app_shutdown'
    case 'cwd_removed':
      return 'worktree_deleted'
    case 'window_closed':
    case 'session_closed':
    case 'process_exit':
    default:
      return 'session_closed'
  }
}

function extractSafeArtifactPaths(artifacts: readonly ExternalAgentArtifact[]): string[] | undefined {
  const paths: string[] = []
  for (const item of artifacts) {
    const safe = isSafeExternalArtifactPath(item.path)
    if (safe && !paths.includes(safe)) paths.push(safe)
  }
  return paths.length > 0 ? paths.slice(0, 20) : undefined
}

function makeCodedError(message: string, code: 'EXTERNAL_CLI_MISSING' | 'EXTERNAL_AUTH_REQUIRED'): Error {
  return Object.assign(new Error(message), { code })
}

export class BotExternalBackend {
  private readonly activeByTab = new Map<string, ActiveExternalBinding>()
  private readonly gatedTabs = new Set<string>()

  constructor(private readonly callbacks: BotExternalBackendCallbacks) {}

  async listExecutors(refresh = false): Promise<ExternalAgentProviderStatus[]> {
    const host = this.callbacks.getHost()
    if (!host) return []
    return host.listProviders(refresh)
  }

  async launch(params: {
    task: BotTask
    runId: string
    provider: ExternalAgentProviderId
    cwd: string
    prompt: string
    callerPermissionMode: PermissionMode
    model?: string
    thoughtLevel?: string
    skipPermissionsOverride?: boolean
  }): Promise<{ tabId: string; externalMeta: BotRunExternalMeta; startPrompt: () => void }> {
    const host = this.callbacks.getHost()
    if (!host) throw new Error('External agent host is unavailable')
    const win = this.callbacks.getWindow()
    if (!win || win.isDestroyed()) {
      throw new Error('An open Pig window is required to run background external agent sessions')
    }

    const providers = await host.listProviders(false)
    const providerStatus = providers.find((item) => item.id === params.provider)
    if (!providerStatus || !providerStatus.installed) {
      throw makeCodedError(
        `${providerStatus?.name ?? params.provider} CLI is not installed or could not be found on PATH.`,
        'EXTERNAL_CLI_MISSING'
      )
    }
    if (!providerStatus.capabilities.gui) {
      throw new Error(`${providerStatus.name} does not support structured GUI execution required by Bot`)
    }

    if (params.skipPermissionsOverride === true && !providerStatus.capabilities.skipPermissions) {
      throw new Error(`${providerStatus.name} does not support skipping permissions`)
    }
    const desiredSkip = params.skipPermissionsOverride ?? providerStatus.skipPermissions
    const skipPermissions = resolveExternalSkipPermissions(params.callerPermissionMode, desiredSkip)
    const previousRun = params.task.runs.findLast((run) => run.externalMeta?.externalSessionId)
    const preRunGitStatus = params.task.mode === 'read' ? await snapshotGitStatusLines(params.cwd) : null

    let sessionInfo: {
      tabId: string
      provider: ExternalAgentProviderId
      externalSessionId: string
      skipPermissions: boolean
    }
    try {
      if (previousRun?.externalMeta && previousRun.sessionId) {
        if (previousRun.externalMeta.provider !== params.provider) {
          throw new Error('Cannot switch external agent providers within the same Bot task')
        }
        sessionInfo = await host.resumeManagedSession({
          win,
          tabId: previousRun.sessionId,
          provider: params.provider,
          externalSessionId: previousRun.externalMeta.externalSessionId,
          cwd: params.cwd,
          title: `[Bot] ${params.task.title}`,
          skipPermissions,
          model: params.model,
          thoughtLevel: params.thoughtLevel
        })
      } else {
        sessionInfo = await host.createManagedSession({
          win,
          provider: params.provider,
          cwd: params.cwd,
          title: `[Bot] ${params.task.title}`,
          skipPermissions,
          model: params.model,
          thoughtLevel: params.thoughtLevel
        })
      }
    } catch (error) {
      if (isAcpAuthError(error)) {
        const msg = error instanceof Error ? error.message : String(error)
        throw makeCodedError(msg, 'EXTERNAL_AUTH_REQUIRED')
      }
      throw error
    }

    const { tabId } = sessionInfo
    this.ensureGate(host, tabId)

    // Clean up any stale binding on this tab before attaching the new generation.
    this.detachActiveBinding(tabId)

    const unsubEvent = host.subscribeSession(tabId, (event) => {
      const current = this.activeByTab.get(tabId)
      if (!current || current.runId !== params.runId || current.settled) return
      this.callbacks.onProgressEvent(params.task.taskId, params.runId, event)
      if (event.kind === 'permission-request') {
        void this.callbacks.onPermissionCreated(params.task.taskId, tabId, event.request)
      } else if (event.kind === 'permission-cleared') {
        void this.callbacks.onPermissionCleared(params.task.taskId, tabId, event.requestId)
      }
    })

    const unsubSettled = host.subscribeRunSettled(tabId, (info) => {
      void this.handleRunSettled(tabId, params.runId, info)
    })

    const binding: ActiveExternalBinding = {
      taskId: params.task.taskId,
      runId: params.runId,
      tabId,
      provider: params.provider,
      cwd: params.cwd,
      mode: params.task.mode,
      preRunGitStatus,
      settled: false,
      unsubEvent,
      unsubSettled
    }
    this.activeByTab.set(tabId, binding)

    const promptText = buildExternalTaskPrompt(params.prompt, params.task.mode)
    const startPrompt = () => {
      const current = this.activeByTab.get(tabId)
      if (!current || current.runId !== params.runId || current.settled) return
      try {
        host.sendManagedPrompt(tabId, { text: promptText }, 'followUp')
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        void this.handleRunSettled(tabId, params.runId, {
          tabId,
          status: 'error',
          reply: msg,
          error: msg,
          ...(isAcpAuthError(error) ? { authRequired: true } : {}),
          artifacts: []
        })
      }
    }

    return {
      tabId,
      externalMeta: {
        provider: params.provider,
        externalSessionId: sessionInfo.externalSessionId,
        ...(params.model ? { model: params.model } : {}),
        ...(params.thoughtLevel ? { thoughtLevel: params.thoughtLevel } : {}),
        ...(sessionInfo.skipPermissions ? { skipPermissions: true } : {})
      },
      startPrompt
    }
  }

  steer(tabId: string, instruction: string, behavior: PromptStreamingBehavior = 'followUp'): void {
    const host = this.callbacks.getHost()
    if (!host) throw new Error('External agent host is unavailable')
    const binding = this.activeByTab.get(tabId)
    if (!binding || binding.settled) {
      throw new Error('External agent run is no longer active')
    }
    host.sendManagedPrompt(tabId, { text: instruction }, behavior)
  }

  async stop(tabId: string): Promise<void> {
    const host = this.callbacks.getHost()
    if (!host) return
    await host.cancelManagedTurn(tabId)
  }

  releaseOwnership(tabId: string): void {
    this.detachActiveBinding(tabId)
    this.gatedTabs.delete(tabId)
    this.callbacks.getHost()?.setSessionGate(tabId, null)
  }

  inspectMessages(tabId: string): Array<{ role: string; text: string }> {
    const host = this.callbacks.getHost()
    if (!host) return []
    const turns = host.getManagedSessionHistory(tabId).slice(-4)
    const messages: Array<{ role: string; text: string }> = []
    for (const turn of turns) {
      if (turn.userText) {
        messages.push({ role: 'user', text: turn.userText.slice(0, 1500) })
      }
      const assistantText = turn.blocks
        .filter((b): b is Extract<typeof b, { kind: 'text' }> => b.kind === 'text' && Boolean(b.text))
        .map((b) => b.text)
        .join('\n')
        .slice(0, 1500)
      if (assistantText) {
        messages.push({ role: 'assistant', text: assistantText })
      }
    }
    return messages.slice(-8)
  }

  listPendingApprovals(tasks: readonly BotTask[]): BotMirroredApproval[] {
    const host = this.callbacks.getHost()
    if (!host) return []
    const mirrored: BotMirroredApproval[] = []
    for (const task of tasks) {
      if (!task.activeRunId || !task.executor || task.executor === 'pi') continue
      const run = task.runs.find((item) => item.runId === task.activeRunId)
      if (!run?.sessionId) continue
      const pending = host.getPendingPermissions(run.sessionId)
      for (const req of pending) {
        mirrored.push({
          requestId: req.requestId,
          sessionId: run.sessionId,
          source: 'external',
          externalRequest: req,
          cwd: run.cwd,
          taskId: task.taskId,
          taskTitle: task.title,
          projectCwd: task.projectCwd,
          projectName: basename(task.projectCwd),
          summary: req.title || req.description || 'Permission required',
          kind: req.kind,
          createdAt: Date.now()
        })
      }
    }
    return mirrored
  }

  replyApproval(tabId: string, requestId: string, optionId: string | null): void {
    const host = this.callbacks.getHost()
    if (!host) throw new Error('External agent host is unavailable')
    if (!this.activeByTab.has(tabId)) {
      throw new Error('External agent session is not currently managed by Bot')
    }
    host.replyManagedPermission(tabId, requestId, optionId)
  }

  dispose(): void {
    const host = this.callbacks.getHost()
    for (const tabId of [...this.activeByTab.keys()]) this.detachActiveBinding(tabId)
    for (const tabId of [...this.gatedTabs]) host?.setSessionGate(tabId, null)
    this.gatedTabs.clear()
  }

  private ensureGate(host: ExternalAgentHost, tabId: string): void {
    if (this.gatedTabs.has(tabId)) return
    this.gatedTabs.add(tabId)
    host.setSessionGate(tabId, {
      suppressNotifications: () => this.activeByTab.has(tabId),
      beforeUserAction: async () => {
        if (this.activeByTab.has(tabId) || (await this.callbacks.isTaskActiveForSession(tabId))) {
          throw new Error('Stop or take over the Bot task before interacting with this session.')
        }
      },
      onUserAction: async () => {
        if (!this.activeByTab.has(tabId)) {
          this.gatedTabs.delete(tabId)
          host.setSessionGate(tabId, null)
          await this.callbacks.onUserTakeoverInIdleSession(tabId)
        }
      },
      onClosed: (reason, error) => {
        const activeBinding = this.activeByTab.get(tabId)
        if (activeBinding && !activeBinding.settled) {
          this.detachActiveBinding(tabId)
          if (reason === 'process_exit') {
            const msg = error?.message || 'External agent process exited unexpectedly.'
            void this.callbacks.onRunSettled({
              taskId: activeBinding.taskId,
              runId: activeBinding.runId,
              tabId,
              status: 'failed',
              reply: msg,
              error: msg
            })
            return
          }
        }
        void this.callbacks.onExternalSessionClosed(tabId, mapCloseReasonToStopOrigin(reason), error)
      }
    })
  }

  private detachActiveBinding(tabId: string): void {
    const existing = this.activeByTab.get(tabId)
    if (!existing) return
    existing.settled = true
    existing.unsubEvent()
    existing.unsubSettled()
    this.activeByTab.delete(tabId)
  }

  private async handleRunSettled(tabId: string, runId: string, info: ExternalAgentRunSettledInfo): Promise<void> {
    const binding = this.activeByTab.get(tabId)
    if (!binding || binding.runId !== runId || binding.settled) return
    this.detachActiveBinding(tabId)

    const unexpectedReadChanges =
      binding.mode === 'read' ? await diffUnexpectedGitChanges(binding.cwd, binding.preRunGitStatus) : []
    const artifactPaths = extractSafeArtifactPaths(info.artifacts)
    const status =
      info.status === 'completed' ? 'completed' : info.status === 'cancelled' ? 'aborted' : 'failed'

    await this.callbacks.onRunSettled({
      taskId: binding.taskId,
      runId: binding.runId,
      tabId,
      status,
      reply: info.reply,
      ...(info.error ? { error: info.error } : {}),
      ...(info.authRequired ? { errorCode: 'EXTERNAL_AUTH_REQUIRED' } : {}),
      ...(artifactPaths ? { artifactPaths } : {}),
      ...(unexpectedReadChanges.length > 0 ? { unexpectedReadChanges } : {})
    })
  }
}
