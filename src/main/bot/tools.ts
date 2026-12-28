/**
 * Bot-exclusive tools (`send_message` + 8 `bot_*` orchestration tools) using @earendil-works/pi-schema.
 * Enforces §5.2/§5.5 permission and approval boundaries, including mandatory confirmation for dirty/unmerged
 * worktree cleanup even in `full-access` mode.
 */
import { randomUUID } from 'node:crypto'
import { arr, bool, compile, int, obj, oneOf, opt, str, type Schema } from '@earendil-works/pi-schema'
import { defineTool, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent'
import { THINKING_LEVELS } from '../../shared/api'
import type { ExternalAgentProviderStatus } from '../../shared/external-agents'
import { WIDGET_TOOL_NAME } from '../../shared/widgets'
import type { PermissionMode } from '../../shared/permissions'
import { restrictPermissionMode } from '../permissions/mode'
import {
  BOT_EXECUTOR_KINDS,
  BOT_REACTION_EMOJIS,
  type BotDelegateTaskInput,
  type BotExecutorKind,
  type BotReactionEmoji,
  type BotTask,
  type BotTaskLiveStage,
  type BotTimelineItem
} from '../../shared/bot'
import { BOT_SYSTEM_PROMPT, buildBotExecutorsPromptNote, buildBotStyleReminder } from './prompt'
import { resolveBotAttachments, stripHiddenBotTags } from './projection'
import type { BotTaskManager } from './task-manager'

const PERSONA_MOOD_RE = /^\[Style reminder: Let your SOUL set the tone, and let your current mood \((.+)\) color it\./

export const SEND_MESSAGE_PROMPT_SNIPPET =
  'Send a visible message to the user (the ONLY user-visible output channel in this session)'
export const SEND_MESSAGE_PROMPT_GUIDELINES = [
  'Plain assistant text is private internal reasoning and is NEVER visible to the user; only content sent with `send_message` can be seen by the user (plus optional emoji tapbacks via `react_message` on brief closing sign-offs).'
]

export const BOT_MAIN_DISABLED_TOOLS = {
  edit: false,
  write: false,
  bash: false,
  powershell: false,
  grep: false,
  find: false,
  ls: false
} as const satisfies Record<string, boolean>

const BOT_DISABLED_MAIN_TOOL_NAMES = new Set<string>(Object.keys(BOT_MAIN_DISABLED_TOOLS))

const BOT_EXTERNAL_MUTATING_TOOLS = new Set<string>([
  'memory_add',
  'memory_edit',
  'memory_delete',
  'settings_update',
  'kanban_create',
  'kanban_update',
  'kanban_delete',
  WIDGET_TOOL_NAME
])

export interface BotToolsHost {
  taskManager: BotTaskManager
  getPermissionMode: () => PermissionMode
  onPermissionsChanged?: (listener: () => void) => () => void
  getDefaultExecutor?: () => BotExecutorKind
  listExecutors?: (refresh?: boolean) => Promise<ExternalAgentProviderStatus[]>
  listOpenedProjects: () => Promise<Array<{ cwd: string; name: string; hasGit?: boolean; branch?: string; inSidebar?: boolean }>>
  openProject: (path: string, check?: () => void) => Promise<{ cwd: string; name: string }>
  requestMoveProject?: (input: {
    projectCwd: string
    suggestedFolderName?: string
    suggestedParentDir?: string
  }) => Promise<{ cwd: string; name: string; status: 'dialog_opened' }>
  inspectTaskSession: (task: BotTask) => Promise<{
    recentMessages: Array<{ role: string; text: string }>
    diffSummary?: string
    liveStage?: BotTaskLiveStage
    liveDetail?: string
    editedFiles?: string[]
    recentSteps?: string[]
    activeToolDurationMs?: number
  }>
  confirmAction: (title: string, message: string, ctx?: ExtensionContext, signal?: AbortSignal) => Promise<boolean>
  consumeStreamingReplyId?: (toolCallId: string) => string | undefined
  onSendMessage: (item: Extract<BotTimelineItem, { kind: 'assistant' }>) => Promise<void>
  onReactMessage?: (input: {
    emoji: BotReactionEmoji
    messageId?: string
  }) => Promise<{ messageId: string; emoji: BotReactionEmoji } | null>
  onSideEffect: (toolName: string) => void
  onProjectTouched?: (projectCwd: string) => void
  onTaskDelegated?: (taskId: string, issueNumbers?: number[]) => void
}

const sendMessageSchema = obj({
  type: oneOf(['text', 'delivery', 'attachment'] as const),
  content: str({
    minLength: 1,
    description: 'Visible reply written strictly in your SOUL’s character, mood, catchphrases, and form of address for the user — even right after technical tool calls like bot_start_task, never slip into a dry engineer/assistant status-report voice.'
  }),
  taskIds: opt(arr(str({ minLength: 1 }))),
  attachments: opt(arr(str({ minLength: 1 }), {
    description: 'Verified absolute local file paths to attach. Image/GIF paths render directly as inline previews (no need to repeat the same image with Markdown `![...]` unless placing it mid-text); non-image files render as clickable chips.'
  })),
  reactToUser: opt(oneOf(BOT_REACTION_EMOJIS, {
    description: 'Optional Tapback emoji reaction placed on the user’s latest message alongside this reply. Keep sparse (~10-20% of turns) for warm, celebratory, or playful moments.'
  }))
})

const reactMessageSchema = obj({
  emoji: oneOf(BOT_REACTION_EMOJIS),
  messageId: opt(str({
    minLength: 1,
    description: 'Optional timeline message ID to react to; omit to react to the user’s latest message.'
  }))
})

const newProjectSchema = obj({
  folderName: str({
    minLength: 1,
    description: 'New project folder name (no slashes, e.g. "snake-game"), created under ~/pig_projects/<folderName> and written directly in place on main.'
  })
})

const startTaskSchema = obj({
  projectCwd: opt(str({
    minLength: 1,
    description: 'Absolute path of an existing opened/managed project directory. Provide EITHER projectCwd OR newProject (never both).'
  })),
  newProject: opt(newProjectSchema),
  title: str({ minLength: 1 }),
  intent: str({ minLength: 1, description: 'Clear, self-contained specification of what to investigate, run, or change in the project workspace.' }),
  mode: oneOf(['read', 'write'] as const),
  executor: opt(oneOf(BOT_EXECUTOR_KINDS, {
    description: 'Optional execution backend override ("pi" or an installed external agent id such as "agy", "codex", "claude"). Omit to use Bot’s configured default task executor.'
  })),
  externalModel: opt(str({
    minLength: 1,
    description: 'Optional model option value for an external agent executor (look up via bot_list_executors; never guess).'
  })),
  externalThoughtLevel: opt(str({
    minLength: 1,
    description: 'Optional thought_level option value for an external agent executor (look up via bot_list_executors; never guess).'
  })),
  externalSkipPermissions: opt(bool({
    description: 'Optional per-task external CLI permission override. Set true ONLY on explicit user request to skip permission prompts (--dangerously-skip-permissions; always prompts user confirmation first); set false to require prompts.'
  })),
  inPlace: opt(bool({
    description: 'Optional (default false). Leave unset/false so existing Git repos use an isolated bot/<slug>-<id> worktree; set true ONLY when the user explicitly asks to modify main / the primary project checkout directly without a worktree.'
  })),
  slug: opt(str({ minLength: 1 })),
  capabilities: opt(obj({ browser: opt(bool()) })),
  modelOverride: opt(obj({ provider: str({ minLength: 1 }), id: str({ minLength: 1 }) })),
  thinkingOverride: opt(oneOf(THINKING_LEVELS)),
  issueNumbers: opt(arr(int({ minimum: 1 }), { description: 'Optional Kanban issue numbers (#N / @[issue:N]) this task addresses, linking the task on the board.' }))
})

const followupSchema = obj({
  delivery: opt(oneOf(['auto', 'steer', 'interrupt'] as const, {
    description: 'auto (default): continue an idle task or steer its current run. steer: active run only. interrupt: stop obsolete work first, then resume with the new instruction. Never use to bypass approval.'
  })),
  taskId: str({ minLength: 1 }),
  instruction: str({ minLength: 1, description: 'Clear specification of what to continue, fix, or verify next in this task’s workspace.' }),
  modelOverride: opt(obj({ provider: str({ minLength: 1 }), id: str({ minLength: 1 }) })),
  thinkingOverride: opt(oneOf(THINKING_LEVELS)),
  externalModel: opt(str({ minLength: 1 })),
  externalThoughtLevel: opt(str({ minLength: 1 })),
  externalSkipPermissions: opt(bool({
    description: 'Optional external CLI permission override for this follow-up run (true requires user confirmation; changing permission mode on a running or approval-blocked task requires delivery="interrupt").'
  })),
  issueNumbers: opt(arr(int({ minimum: 1 }), { description: 'Optional Kanban issue numbers (#N / @[issue:N]) this task addresses, linking the task on the board.' }))
})

const openProjectSchema = obj({ path: str({ minLength: 1 }) })
const requestMoveProjectSchema = obj({
  projectCwd: str({
    minLength: 1,
    description: 'Absolute path of an opened project directory to move.'
  }),
  suggestedFolderName: opt(str({
    minLength: 1,
    description: 'Optional suggested folder name pre-filled in the Move Project dialog.'
  })),
  suggestedParentDir: opt(str({
    minLength: 1,
    description: 'Optional suggested parent directory (absolute path or ~/...) pre-filled in the Move Project dialog.'
  }))
})
const taskIdSchema = obj({ taskId: str({ minLength: 1 }) })
const listTasksSchema = obj({
  status: opt(oneOf(['active', 'all', 'completed', 'failed', 'stopped'] as const))
})
const emptySchema = obj({})

function assertValid<T>(schema: Schema<T>, value: unknown, name: string): T {
  const validator = compile(schema)
  if (!validator.check(value)) {
    throw new Error(`Invalid arguments for ${name}`)
  }
  return value as T
}

function jsonResult(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
    details: undefined
  }
}

function guardPermission(host: BotToolsHost, signal?: AbortSignal) {
  const mode = host.getPermissionMode()
  const downgraded = new AbortController()
  const guardedSignal = AbortSignal.any([downgraded.signal, ...(signal ? [signal] : [])])
  const check = () => {
    guardedSignal.throwIfAborted()
    if (restrictPermissionMode(mode, host.getPermissionMode()) !== mode) {
      throw new Error('Bot permission mode changed; request the operation again')
    }
  }
  const dispose = host.onPermissionsChanged?.(() => {
    try { check() } catch (error) { downgraded.abort(error) }
  })
  return { mode, signal: guardedSignal, check, dispose: () => dispose?.() }
}

async function authorizeExternalSkipPermissions(
  host: BotToolsHost,
  guard: ReturnType<typeof guardPermission>,
  executor: BotExecutorKind,
  externalSkipPermissions: boolean | undefined,
  ctx?: ExtensionContext
): Promise<void> {
  if (externalSkipPermissions === undefined) return
  if (executor === 'pi') {
    throw new Error('externalSkipPermissions is only supported for external CLI agent tasks')
  }
  if (externalSkipPermissions === true) {
    if (guard.mode !== 'full-access') {
      throw new Error('Skipping external agent permissions requires Bot full-access mode')
    }
    const ok = await host.confirmAction(
      'Skip external agent permission prompts?',
      `Allow "${executor}" to run this task with --dangerously-skip-permissions (auto-approving tool permissions for this task)?`,
      ctx,
      guard.signal
    )
    guard.check()
    if (!ok) throw new Error('User declined skipping external agent permissions')
  }
}

export function createBotExtension(host: BotToolsHost) {
  return function botExtension(pi: ExtensionAPI): void {
    let turnTimestamp = 0

    pi.on('session_start', () => {
      pi.setActiveTools(pi.getActiveTools().filter((name) => !BOT_DISABLED_MAIN_TOOL_NAMES.has(name)))
    })

    pi.on('before_agent_start', async (event) => {
      turnTimestamp = Date.now()
      let section = BOT_SYSTEM_PROMPT
      if (host.listExecutors) {
        try {
          const defaultExecutor = host.getDefaultExecutor?.() ?? 'pi'
          const providers = await host.listExecutors(false)
          const note = buildBotExecutorsPromptNote(defaultExecutor, providers)
          if (note) section = `${section}\n\n${note}`
        } catch {
          // Non-fatal: fall back to base prompt if executor probing fails.
        }
      }
      event.systemPromptOptions.sections.bot = section
    })

    // Consolidate into a single dynamic style reminder pinned right after the latest user/summary input:
    // merges live SOUL mood (when personaExtension injected `persona-mood`) with the Bot `send_message` channel rule,
    // and still supplies the reminder when no SOUL.md is active.
    pi.on('context_with_system', (event) => {
      const existingMood = event.messages.findLast(
        (m): m is Extract<typeof m, { role: 'custom' }> => m.role === 'custom' && m.customType === 'persona-mood'
      )
      const rawMoodText = typeof existingMood?.content === 'string' ? existingMood.content : ''
      const mood = PERSONA_MOOD_RE.exec(rawMoodText)?.[1]
      const messages = event.messages.filter(
        (m) => m.role !== 'custom' || m.customType !== 'persona-mood'
      )
      const input = messages.findLastIndex(
        (m) => m.role === 'user' || m.role === 'custom' || m.role === 'compactionSummary' || m.role === 'branchSummary'
      )
      if (input < 0 && !existingMood) {
        return messages.length === event.messages.length ? undefined : { messages }
      }
      const position = input >= 0 ? input + 1 : messages[0]?.role === 'system' ? 1 : 0
      messages.splice(position, 0, {
        role: 'custom',
        customType: 'persona-mood',
        display: false,
        content: buildBotStyleReminder(mood),
        timestamp: existingMood?.timestamp ?? (turnTimestamp || Date.now())
      })
      return { messages }
    })

    // Enforce Bot main-session boundary: disable file-writing, shell, and repository search tools.
    pi.on('tool_call', async (event) => {
      if (BOT_DISABLED_MAIN_TOOL_NAMES.has(event.toolName)) {
        return {
          block: true,
          reason: 'File-writing, shell, and repository search tools are disabled in the Bot main session. Use persona_soul / persona_user for persona documents, memory_* for memories, or start a project run via bot_start_task.'
        }
      }
      if (
        BOT_EXTERNAL_MUTATING_TOOLS.has(event.toolName) ||
        ((event.toolName === 'persona_soul' || event.toolName === 'persona_user') &&
          (event.input as { action?: unknown } | undefined)?.action !== 'read')
      ) {
        host.onSideEffect(event.toolName)
      }
      return undefined
    })

    pi.registerTool(defineTool({
      name: 'send_message',
      label: 'Send message to user',
      description: 'Send a visible message bubble to the user in the Bot conversation. Plain assistant text is hidden; this tool is the ONLY user-visible channel. Always stay fully in your character, mood, and how you address the user — never fall back into a stiff, generic assistant or checklist tone after calling technical tools.',
      promptSnippet: SEND_MESSAGE_PROMPT_SNIPPET,
      promptGuidelines: SEND_MESSAGE_PROMPT_GUIDELINES,
      parameters: sendMessageSchema,
      async execute(toolCallId, rawParams) {
        const params = assertValid(sendMessageSchema, rawParams, 'send_message')
        const content = stripHiddenBotTags(params.content)
        if (!content) throw new Error('send_message content cannot be empty')

        let verifiedTaskIds: string[] | undefined
        if (params.taskIds?.length) {
          const allTasks = await host.taskManager.listTasks()
          const known = new Set(allTasks.map((t) => t.taskId))
          for (const tid of params.taskIds) {
            if (!known.has(tid)) throw new Error(`Unknown taskId in send_message: ${tid}`)
          }
          verifiedTaskIds = [...new Set(params.taskIds)]
        }

        let resolvedAttachments: Awaited<ReturnType<typeof resolveBotAttachments>> | undefined
        if (params.type === 'attachment' || params.attachments?.length) {
          if (!params.attachments?.length) {
            throw new Error('attachment messages require at least one local file path')
          }
          resolvedAttachments = await resolveBotAttachments(params.attachments)
        }

        const item: Extract<BotTimelineItem, { kind: 'assistant' }> = {
          id: host.consumeStreamingReplyId?.(toolCallId) ?? randomUUID(),
          kind: 'assistant',
          messageType: params.type,
          content,
          ...(verifiedTaskIds ? { taskIds: verifiedTaskIds } : {}),
          ...(resolvedAttachments ? { attachments: resolvedAttachments } : {}),
          createdAt: Date.now()
        }
        host.onSideEffect('send_message')
        if (params.reactToUser && host.onReactMessage) {
          await host.onReactMessage({ emoji: params.reactToUser })
        }
        await host.onSendMessage(item)
        return jsonResult({ ok: true, messageId: item.id })
      }
    }))

    pi.registerTool(defineTool({
      name: 'react_message',
      label: 'React to message with emoji',
      description: 'Place a Tapback emoji reaction on a message (defaults to the user’s latest message when messageId is omitted). For brief closing banter or acknowledgments where a verbal bubble would feel redundant (e.g. "thanks, ttyl!", "got it"), you may call react_message alone to conclude your turn naturally without calling send_message. NEVER use react_message alone when the user asked a question, requested project work, or expects information.',
      parameters: reactMessageSchema,
      async execute(_id, rawParams) {
        const params = assertValid(reactMessageSchema, rawParams, 'react_message')
        if (!host.onReactMessage) throw new Error('Message reactions are unavailable in this session')
        const reacted = await host.onReactMessage({ emoji: params.emoji, messageId: params.messageId })
        if (!reacted) throw new Error('Target message not found for react_message')
        host.onSideEffect('react_message')
        return jsonResult({ ok: true, ...reacted })
      }
    }))

    pi.registerTool(defineTool({
      name: 'bot_list_executors',
      label: 'List Bot task executors',
      description: 'List Pig’s default task executor and installed external CLI agents, including cached model and thought_level options for external agents.',
      parameters: emptySchema,
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
      async execute() {
        const defaultExecutor = host.getDefaultExecutor?.() ?? 'pi'
        const providers = (await host.listExecutors?.(false)) ?? []
        return jsonResult({
          defaultExecutor,
          executors: [
            { id: 'pi', name: 'Pig built-in', installed: true, supportsGui: true },
            ...providers.map((p) => {
              const modelOpt = p.cachedConfigOptions?.find((opt) => opt.category === 'model')
              const thoughtOpt = p.cachedConfigOptions?.find((opt) => opt.category === 'thought_level')
              return {
                id: p.id,
                name: p.name,
                installed: p.installed,
                supportsGui: p.capabilities.gui,
                skipPermissions: p.skipPermissions,
                ...(modelOpt ? { models: modelOpt.options.map((c) => ({ value: c.value, name: c.name })) } : {}),
                ...(thoughtOpt ? { thoughtLevels: thoughtOpt.options.map((c) => ({ value: c.value, name: c.name })) } : {})
              }
            })
          ]
        })
      }
    }))

    pi.registerTool(defineTool({
      name: 'bot_list_projects',
      label: 'List open projects',
      description: 'Find opened and managed projects, including those hidden from the sidebar, with recent task topics. Check before creating a project; reuse the matching taskId or project cwd.',
      parameters: emptySchema,
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
      async execute() {
        const [projects, tasks] = await Promise.all([host.listOpenedProjects(), host.taskManager.listTasks()])
        const topics = new Map<string, BotTask[]>()
        for (const task of tasks.sort((a, b) => b.updatedAt - a.updatedAt)) {
          const recent = topics.get(task.projectCwd) ?? []
          if (recent.length < 6) recent.push(task)
          topics.set(task.projectCwd, recent)
        }
        return jsonResult({ projects: projects.map(project => ({
          ...project,
          recentTasks: (topics.get(project.cwd) ?? []).map(({ taskId, title, mode, status, workspace }) => ({
            taskId, title, mode, status, cleanedUp: Boolean(workspace.cleanedUpAt)
          }))
        })) })
      }
    }))

    pi.registerTool(defineTool({
      name: 'bot_open_project',
      label: 'Open existing project directory',
      description: 'Register an existing local directory in Pig’s opened projects list. Never creates directories or clones repositories.',
      parameters: openProjectSchema,
      async execute(_id, rawParams, signal, _update, ctx) {
        const params = assertValid(openProjectSchema, rawParams, 'bot_open_project')
        const guard = guardPermission(host, signal)
        try {
          guard.check()
          if (guard.mode === 'read-only') throw new Error('Read-only mode cannot register new projects')
          if (guard.mode === 'default') {
            const ok = await host.confirmAction(
              'Open project directory?',
              `Allow Bot to register existing directory ${params.path} in Pig?`,
              ctx,
              guard.signal
            )
            guard.check()
            if (!ok) throw new Error('User declined opening project directory')
          }
          host.onSideEffect('bot_open_project')
          const opened = await host.openProject(params.path, guard.check)
          host.onProjectTouched?.(opened.cwd)
          return jsonResult({ ok: true, project: opened })
        } finally {
          guard.dispose()
        }
      }
    }))

    pi.registerTool(defineTool({
      name: 'bot_request_move_project',
      label: 'Open Move Project dialog',
      description: 'Open Pig’s Move Project UI dialog for an idle opened or managed project so the user can choose or confirm a custom parent directory and folder name on disk (migrating all sessions, Git worktrees, memory, and tasks). Returns immediately once the dialog opens.',
      parameters: requestMoveProjectSchema,
      async execute(_id, rawParams) {
        const params = assertValid(requestMoveProjectSchema, rawParams, 'bot_request_move_project')
        if (!host.requestMoveProject) throw new Error('Move project dialog is unavailable in this session')
        host.onSideEffect('bot_request_move_project')
        const opened = await host.requestMoveProject(params)
        host.onProjectTouched?.(opened.cwd)
        return jsonResult({ ok: true, ...opened })
      }
    }))

    pi.registerTool(defineTool({
      name: 'bot_start_task',
      label: 'Start project task',
      description: 'Only for a distinct task. For continuations, confirmations and corrections use bot_followup_task instead. Check bot_list_projects before creating a folder. Start working on an existing project (`projectCwd`) OR create and start building a brand-new project (`newProject: { folderName }`) asynchronously (<50ms Fast Ack; existing Git repos default to an isolated bot/<slug>-<shortId> worktree, or modify the primary checkout directly when inPlace=true upon explicit user request; newly created projects run directly in ~/pig_projects/<folderName> without cluttering Pig’s sidebar). Returns immediately with status="starting"; call send_message (type="text") in the SAME turn to tell the user in first person that YOU are working on it now (never say "background" or "delegating") and end your turn without polling.',
      parameters: startTaskSchema,
      async execute(_id, rawParams, signal, _update, ctx) {
        const params = assertValid(startTaskSchema, rawParams, 'bot_start_task')
        const hasProjectCwd = Boolean(params.projectCwd?.trim())
        const hasNewProject = Boolean(params.newProject)
        if (hasProjectCwd === hasNewProject) {
          throw new Error('Provide exactly one of projectCwd or newProject in bot_start_task')
        }
        if (hasNewProject && params.mode !== 'write') {
          throw new Error('Creating a new project via bot_start_task requires mode="write"')
        }
        if (params.inPlace && params.mode !== 'write') {
          throw new Error('inPlace is only supported when mode="write"')
        }
        const guard = guardPermission(host, signal)
        try {
          guard.check()
          if ((params.mode === 'write' || hasNewProject) && guard.mode === 'read-only') {
            throw new Error('Read-only mode cannot start write tasks or create projects')
          }
          const resolvedExecutor: BotExecutorKind =
            params.executor ?? host.getDefaultExecutor?.() ?? 'pi'
          if (params.externalSkipPermissions !== undefined) {
            await authorizeExternalSkipPermissions(host, guard, resolvedExecutor, params.externalSkipPermissions, ctx)
          }
          if (resolvedExecutor !== 'pi' && params.mode === 'write' && guard.mode === 'default') {
            const ok = await host.confirmAction(
              'Run write task with external agent?',
              `Allow Bot to run a write task via external agent "${resolvedExecutor}"? External agents manage their own permissions outside Pig’s sandbox.`,
              ctx,
              guard.signal
            )
            guard.check()
            if (!ok) throw new Error('User declined running write task with external agent')
          }
          let confirmSharedNonGitWrite = false
          if (params.newProject) {
            if (guard.mode === 'default') {
              const ok = await host.confirmAction(
                'Create new project directory?',
                `Create ~/pig_projects/${params.newProject.folderName} and start working in it?`,
                ctx,
                guard.signal
              )
              guard.check()
              if (!ok) throw new Error('User declined creating project directory')
            }
          } else {
            const projects = await host.listOpenedProjects()
            guard.check()
            const target = projects.find((p) => p.cwd === params.projectCwd)
            if (target && target.hasGit === false && params.mode === 'write') {
              const ok = await host.confirmAction(
                'Write directly in non-Git directory?',
                `${target.cwd} is not a Git repository. Allow Bot to run a write task directly in this directory?`,
                ctx,
                guard.signal
              )
              guard.check()
              if (!ok) throw new Error('User declined writing in non-Git directory')
              confirmSharedNonGitWrite = true
            } else if (params.inPlace && params.mode === 'write' && guard.mode === 'default') {
              const branchHint = target?.branch ? ` (${target.branch})` : ''
              const ok = await host.confirmAction(
                'Modify project checkout directly?',
                `Allow Bot to modify ${params.projectCwd}${branchHint} directly in place without an isolated Git worktree?`,
                ctx,
                guard.signal
              )
              guard.check()
              if (!ok) throw new Error('User declined writing directly in project checkout')
            }
          }
          host.onSideEffect('bot_start_task')
          const input: BotDelegateTaskInput = {
            ...(params.projectCwd ? { projectCwd: params.projectCwd } : {}),
            ...(params.newProject ? { newProject: params.newProject } : {}),
            title: params.title,
            intent: params.intent,
            mode: params.mode,
            ...(params.executor ? { executor: params.executor } : {}),
            ...(params.externalModel ? { externalModel: params.externalModel } : {}),
            ...(params.externalThoughtLevel ? { externalThoughtLevel: params.externalThoughtLevel } : {}),
            ...(params.externalSkipPermissions !== undefined ? { externalSkipPermissions: params.externalSkipPermissions } : {}),
            ...(params.inPlace ? { inPlace: true } : {}),
            slug: params.slug,
            capabilities: params.capabilities,
            modelOverride: params.modelOverride,
            thinkingOverride: params.thinkingOverride,
            confirmSharedNonGitWrite,
            ...(params.issueNumbers?.length ? { issueNumbers: params.issueNumbers } : {})
          }
          const ack = await host.taskManager.delegateTask(input, guard.mode, guard.check)
          host.onProjectTouched?.(ack.projectCwd)
          host.onTaskDelegated?.(ack.taskId, params.issueNumbers)
          return jsonResult(ack)
        } finally {
          guard.dispose()
        }
      }
    }))

    pi.registerTool(defineTool({
      name: 'bot_list_tasks',
      label: 'List Bot tasks',
      description: 'List Bot tasks tracked in the persistent task ledger.',
      parameters: listTasksSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
      async execute(_id, rawParams) {
        const params = assertValid(listTasksSchema, rawParams ?? {}, 'bot_list_tasks')
        const all = await host.taskManager.listTasks()
        const filtered = all.filter((t) => {
          if (!params.status || params.status === 'all') return true
          if (params.status === 'active') return t.status === 'starting' || t.status === 'running' || t.status === 'blocked_approval'
          return t.status === params.status
        })
        return jsonResult({ tasks: filtered.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 50) })
      }
    }))

    pi.registerTool(defineTool({
      name: 'bot_get_task',
      label: 'Get Bot task details',
      description: 'Get full ledger state, runs, workspace, and latest receipt for a single Bot task.',
      parameters: taskIdSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
      async execute(_id, rawParams) {
        const params = assertValid(taskIdSchema, rawParams, 'bot_get_task')
        const task = await host.taskManager.getTask(params.taskId)
        if (!task) throw new Error(`Bot task not found: ${params.taskId}`)
        host.onProjectTouched?.(task.projectCwd)
        return jsonResult({ task })
      }
    }))

    pi.registerTool(defineTool({
      name: 'bot_inspect_task',
      label: 'Inspect Bot task output',
      description: 'Read bounded recent output from an active Bot run, plus a summary of the latest saved diff receipt.',
      parameters: taskIdSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
      async execute(_id, rawParams) {
        const params = assertValid(taskIdSchema, rawParams, 'bot_inspect_task')
        const task = await host.taskManager.getTask(params.taskId)
        if (!task) throw new Error(`Bot task not found: ${params.taskId}`)
        host.onProjectTouched?.(task.projectCwd)
        const details = await host.inspectTaskSession(task)
        return jsonResult({ taskId: task.taskId, status: task.status, workspace: task.workspace, ...details })
      }
    }))

    pi.registerTool(defineTool({
      name: 'bot_stop_task',
      label: 'Stop Bot task',
      description: 'Stop a running or starting Bot task. If a settled receipt is returned, report it via send_message in this turn; no separate stop notice will follow.',
      parameters: taskIdSchema,
      async execute(_id, rawParams) {
        const params = assertValid(taskIdSchema, rawParams, 'bot_stop_task')
        host.onSideEffect('bot_stop_task')
        const { task, runId, receipt } = await host.taskManager.stopTaskFromTool(params.taskId)
        host.onProjectTouched?.(task.projectCwd)
        return jsonResult({ ok: true, taskId: task.taskId, status: task.status, runId, receipt })
      }
    }))

    pi.registerTool(defineTool({
      name: 'bot_followup_task',
      label: 'Follow up on project task',
      description: 'Use the SAME task and session for confirmations, corrections, follow-ups and retries. By default steer a running task or start a new run in its existing session if idle. Use delivery="interrupt" to stop and redirect obsolete work; stop does not undo prior effects. Model changes require a new run. Tell the user in first person that YOU are continuing/retrying it now without mentioning "background" or "delegating". Omit modelOverride/thinkingOverride to use the Bot default execution model & thinking setting (or Pig global default if unset); pass them when the user explicitly requests a specific model or thinking level for this run.',
      parameters: followupSchema,
      async execute(_id, rawParams, signal, _update, ctx) {
        const params = assertValid(followupSchema, rawParams, 'bot_followup_task')
        const { taskId, instruction, delivery = 'auto' } = params
        if (!instruction.trim()) throw new Error('Follow-up instruction is required')
        const guard = guardPermission(host, signal)
        try {
          const manager = host.taskManager
          const task = await manager.getTask(taskId)
          guard.check()
          if (!task) throw new Error(`Bot task not found: ${taskId}`)
          if (task.mode === 'write' && guard.mode === 'read-only') throw new Error('Read-only mode cannot redirect write tasks')
          if (task.status === 'blocked_approval' && delivery !== 'interrupt') throw new Error('Approval is pending. Ask the user to resolve it or explicitly change direction.')
          const runId = task.activeRunId
          if (delivery === 'steer' || (runId && delivery === 'auto')) {
            if (!runId) throw new Error('No active run to steer')
            if (
              params.modelOverride ||
              params.thinkingOverride ||
              params.externalModel ||
              params.externalThoughtLevel ||
              params.externalSkipPermissions !== undefined
            ) {
              throw new Error('Cannot switch models or permission mode while steering; use delivery="interrupt" or wait for completion')
            }
            host.onSideEffect('bot_followup_task')
            if (task.status === 'starting') await manager.waitForLaunch(runId)
            const behavior = delivery === 'steer' ? 'steer' : 'followUp'
            const ack = await manager.steerTask(taskId, instruction, guard.mode, guard.check, runId, behavior)
            host.onProjectTouched?.(task.projectCwd)
            return jsonResult({ ...ack, delivery: task.executor && task.executor !== 'pi' && delivery === 'auto' ? 'follow_up' : 'steer' })
          }
          // Confirm permission elevation BEFORE interrupting any active run so a denial leaves the running task untouched.
          if (params.externalSkipPermissions !== undefined) {
            await authorizeExternalSkipPermissions(host, guard, task.executor ?? 'pi', params.externalSkipPermissions, ctx)
          }
          host.onSideEffect('bot_followup_task')
          if (runId) {
            const stopped = await manager.stopTaskFromTool(taskId, runId, guard.check)
            if (stopped.task.status !== 'stopped' || stopped.task.runs.at(-1)?.stopOrigin !== 'bot') {
              throw new Error('Task stopped or changed independently; inspect it before continuing')
            }
          }
          try {
            guard.check()
            const ack = await manager.followupTask(taskId, instruction, guard.mode, {
              modelOverride: params.modelOverride,
              thinkingOverride: params.thinkingOverride,
              externalModel: params.externalModel,
              externalThoughtLevel: params.externalThoughtLevel,
              externalSkipPermissions: params.externalSkipPermissions,
              expectedLastRunId: task.runs.at(-1)?.runId,
              check: guard.check
            })
            host.onProjectTouched?.(ack.projectCwd)
            host.onTaskDelegated?.(taskId, params.issueNumbers)
            return jsonResult(ack)
          } catch (error) {
            if (runId) throw new Error(`Previous run stopped; follow-up failed: ${error instanceof Error ? error.message : String(error)}`)
            throw error
          }
        } finally {
          guard.dispose()
        }
      }
    }))

    pi.registerTool(defineTool({
      name: 'bot_cleanup_worktree',
      label: 'Clean up Bot worktree',
      description: 'Delete a finished Bot-owned worktree. Requires explicit user confirmation whenever uncommitted changes or unmerged commits exist, even in full-access mode.',
      parameters: taskIdSchema,
      async execute(_id, rawParams, signal, _update, ctx) {
        const params = assertValid(taskIdSchema, rawParams, 'bot_cleanup_worktree')
        const guard = guardPermission(host, signal)
        try {
        guard.check()
        const mode = guard.mode
        if (mode === 'read-only') throw new Error('Read-only mode cannot delete worktrees')
        const safety = await host.taskManager.checkWorktreeCleanupSafety(params.taskId)
        // Mandatory confirmation whenever dirty or unmerged, even in full-access; default mode always confirms.
        let confirmation: string | undefined
        if (safety.needsForceConfirm || mode === 'default') {
          const reasons: string[] = []
          if (safety.dirty) reasons.push('uncommitted changes')
          if (safety.unmerged) reasons.push('unmerged commits')
          const detail = reasons.length > 0
            ? `Worktree ${safety.branch} still has ${reasons.join(' and ')}. Permanently delete it?`
            : `Delete Bot worktree ${safety.branch}?`
          const ok = await host.confirmAction('Delete Bot worktree?', detail, ctx, guard.signal)
          guard.check()
          if (!ok) throw new Error('User declined deleting Bot worktree')
          if (!safety.snapshot) throw new Error('Worktree confirmation snapshot is unavailable')
          confirmation = safety.snapshot
        }
        guard.check()
        host.onSideEffect('bot_cleanup_worktree')
        const result = await host.taskManager.cleanupWorktree(params.taskId, confirmation, guard.check)
        return jsonResult({ ok: true, ...result })
        } finally {
          guard.dispose()
        }
      }
    }))
  }
}
