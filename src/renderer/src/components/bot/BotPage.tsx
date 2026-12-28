/**
 * Sidebarless full-window Bot conversation stage:
 * - Minimal h-10 draggable top bar (glass-orb Tasks button + BotOrbButton aligned with Workspace, status, session export)
 * - Floating BotLiveTaskBar (renders only while active or queued-report tasks exist)
 * - Centered max-w-3xl MessageScroller projecting ONLY user messages, send_message bubbles (+ delivery cards),
 *   mirrored approval prompts, and system fallback cards — never internal thinking or QueuedMessageRow.
 */
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties } from 'react'
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  FileText,
  FolderKanban,
  Layers,
  MoreHorizontal,
  Reply,
  SmilePlus,
  XCircle
} from 'lucide-react'
import { BotAvatar } from 'bot-avatars'
import { toast } from 'sonner'
import {
  composePromptText,
  createInlinePastedTextDisplayMetadata,
  formatPastedTextSize,
  isInlinePastedTextAttachments,
  utf8ByteLength
} from '../../../../shared/pasted-text'
import { isFileMentionAt } from '../../../../shared/file-mentions'
import { baseName } from '../../../../shared/paths'
import {
  BOT_REACTION_EMOJIS,
  DEFAULT_BOT_AVATAR,
  isBotTaskActive,
  type BotAttachmentItem,
  type BotAvatarId,
  type BotMessageReaction,
  type BotReactionEmoji,
  type BotReplyReference,
  type BotTask,
  type BotTimelineItem
} from '../../../../shared/bot'
import { useCopyFeedback } from '../../hooks/useCopyFeedback'
import { useT } from '../../hooks/useT'
import { useWindowActive } from '../../hooks/useWindowActive'
import { resolveChatMarkdownImageSrc, resolveLocalImagePathSrc } from '../../../../shared/file-links'
import { api } from '../../ipc/api'
import { failureMessage } from '../../lib/ipc-error'
import { extractMarkdownImageUrls } from '../../lib/markdown-images'
import { markdownToPlainText } from '../../lib/markdown-plain-text'
import { cn } from '../../lib/utils'
import { TITLEBAR_LEADING_INSET, TITLEBAR_TRAILING_INSET } from '../../lib/platform'
import { useBotStore } from '../../stores/bot'
import { usePersonaMoodStore } from '../../stores/persona-mood'
import { moodToAvatarVisual } from '../../lib/persona-mood'
import { useSessionsStore } from '../../stores/sessions'
import { useSettingsStore } from '../../stores/settings'
import type { ExternalAgentProviderId } from '../../../../shared/external-agents'
import { parseExternalAgentTabId } from '../../../../shared/tab-ids'
import { ExternalAgentPermissionCard } from '../external-agents/ExternalAgentPrompts'
import { ExternalAgentIcon } from '../external-agents/ExternalAgentIcon'
import { ApprovalPrompt, useApprovalPrompt } from '../composer/ApprovalPrompt'
import { WidgetCardView, WidgetPendingCardView } from '../widgets/WidgetCardView'
import { botColumn } from '../../chat/layout'
import { SCROLL_END } from '../../chat/scroll-state'
import { FileTypeIcon } from '../files/FileTypeIcon'
import { FileMentionChip, FileMentionContext, FileMentionProvider } from '../FileMentionChip'
import { ImageCopyContextMenu } from '../ImageCopyContextMenu'
import { ImageGalleryContext, ImageGalleryScope, ImagePreview } from '../ImagePreview'
import { pairedUserBubbleWidthClass, UserMessageImages, UserMessageMediaStack } from '../UserMessageImages'
import { IssueMentionChip, renderTextWithIssueChips } from '../IssueMentionNode'
import { MarkdownText } from '../MarkdownText'
import { PastedTextChip } from '../PastedTextChip'
import { PastedTextPreview } from '../PastedTextPreview'
import { ShortcutKbd } from '../ShortcutKbd'
import { userBubbleSurface } from '../turn/TurnMessages'
import { FileChangeCounts } from '../turn/TurnFileChanges'
import { WaitLine } from '../turn/WaitLine'
import { Bubble, BubbleContent, BubbleReactions } from '../ui/bubble'
import { Button } from '../ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible'
import { Message, MessageContent } from '../ui/message'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import { StageTooltip, Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport
} from '../ui/message-scroller'
import { BotOrbButton } from './BotOrbButton'
import { KanbanToggleButton } from '../kanban/KanbanToggleButton'
import { glassOrbIconButton, glassOrbSlot } from '../sidebar/sidebar-surface'
import { BotLiveTaskBar } from './BotLiveTaskBar'
import { BotTaskCard, type BotTaskNavigation } from './BotTaskCard'
import { BotTaskDrawer } from './BotTaskDrawer'
import { BotComposer } from './BotComposer'
import { useBotTimelineScroll } from './useBotTimelineScroll'

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })
/** Overrides MessageScrollerItem's `content-visibility: auto` (`contain: paint`) so bubble/card shadows and rings are never clipped. */
const unclippedItem = '[content-visibility:visible] [contain-intrinsic-size:none]'
const MAX_INLINE_REACTION_EMOJIS = 3
const REACTION_CUTOUT_GAP = 3
const REACTION_MASK_PAD = 28
const REACTION_RIGHT_OFFSET = 12
const REACTION_OVERHANG_RATIO = 0.58

/**
 * 3D Glass/Solid surface for Bot's incoming `Bubble`:
 * - Glass shares `userBubbleSurface`'s 3D bevel & shadow (`shadow-glass-bubble` + `--glass-popover-sheen`)
 *   with a lighter frosted fill (`bg-glass-button-background`) to distinguish speaker roles.
 * - Solid uses `bg-muted`.
 */
const botBubbleSurface =
  'max-w-9/10 **:data-[slot=bubble-content]:rounded-2xl **:data-[slot=bubble-content]:bg-glass-button-background **:data-[slot=bubble-content]:bg-[image:var(--glass-popover-sheen)] **:data-[slot=bubble-content]:px-3.5 **:data-[slot=bubble-content]:py-2.5 **:data-[slot=bubble-content]:text-glass-prompt-foreground **:data-[slot=bubble-content]:shadow-glass-bubble **:data-[slot=bubble-content]:transition-[background-color,box-shadow] **:data-[slot=bubble-content]:duration-200 **:data-[slot=bubble-content]:motion-reduce:transition-none solid:**:data-[slot=bubble-content]:bg-muted solid:**:data-[slot=bubble-content]:bg-none solid:**:data-[slot=bubble-content]:text-foreground solid:**:data-[slot=bubble-content]:shadow-none'

/**
 * Carves a real 3px transparent stadium-pill pocket out of the bubble's bottom-right corner so
 * `BubbleReactions` nests coplanarly into the bubble instead of floating on top of it.
 */
function buildReactionCutoutMaskStyle(size: { width: number; height: number } | null): CSSProperties | undefined {
  if (!size || size.width <= 0 || size.height <= 0) return undefined
  const cw = Math.round((size.width + REACTION_CUTOUT_GAP * 2) * 100) / 100
  const ch = Math.round((size.height + REACTION_CUTOUT_GAP * 2) * 100) / 100
  const rx = ch / 2
  const cr = REACTION_MASK_PAD + REACTION_RIGHT_OFFSET - REACTION_CUTOUT_GAP
  const cb = Math.round((REACTION_MASK_PAD - REACTION_OVERHANG_RATIO * size.height - REACTION_CUTOUT_GAP) * 100) / 100
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${cw}' height='${ch}'><rect width='${cw}' height='${ch}' rx='${rx}' ry='${rx}' fill='black'/></svg>`
  const maskUrl = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
  return {
    maskImage: `linear-gradient(#000, #000), ${maskUrl}`,
    maskSize: `100% 100%, ${cw}px ${ch}px`,
    maskPosition: `0 0, right ${cr}px bottom ${cb}px`,
    maskRepeat: 'no-repeat, no-repeat',
    maskComposite: 'exclude'
  }
}

export interface BotWorkspaceJumpOptions {
  cwd: string
  projectCwd?: string
  sessionId?: string
  openChanges?: boolean
  openFilePath?: string
  openFileLine?: number
  externalAgent?: {
    provider: ExternalAgentProviderId
    externalSessionId?: string
    title?: string
    skipPermissions?: boolean
    startLogin?: boolean
  }
}

/**
 * Resolves an absolute attachment file path to the most specific active workspace or opened project root
 * so clicking an attachment opens its file tab directly inside Pig's workspace.
 */
export function resolveWorkspaceFileTarget(
  filePath: string,
  preferredCwds: readonly string[],
  projects: readonly { cwd: string; missing?: boolean; worktrees?: readonly { cwd: string; missing: boolean }[] }[],
  tasks: readonly BotTask[]
): { cwd: string; relativePath: string } | null {
  const openedProjectRoots: string[] = []
  const openedProjectSet = new Set<string>()
  const openedRootSet = new Set<string>()
  const candidates: string[] = []
  const seen = new Set<string>()
  const normalize = (cwd: string) => cwd.replace(/[\\/]+$/, '').replace(/\\/g, '/')
  const push = (cwd: string | undefined) => {
    if (!cwd) return
    const trimmed = cwd.replace(/[\\/]+$/, '')
    const norm = trimmed.replace(/\\/g, '/')
    if (!trimmed || seen.has(norm)) return
    seen.add(norm)
    candidates.push(trimmed)
  }

  for (const proj of projects) {
    if (!proj.missing) {
      const norm = normalize(proj.cwd)
      if (norm) {
        openedProjectRoots.push(norm)
        openedProjectSet.add(norm)
        openedRootSet.add(norm)
      }
    }
    for (const wt of proj.worktrees ?? []) {
      if (!wt.missing) {
        const norm = normalize(wt.cwd)
        if (norm) openedRootSet.add(norm)
      }
    }
  }
  if (openedRootSet.size === 0) return null

  const taskWorktreeRoots = new Set<string>()
  for (const task of tasks) {
    if (!task.workspace.cleanedUpAt && openedProjectSet.has(normalize(task.projectCwd))) {
      const norm = normalize(task.workspace.cwd)
      if (norm) taskWorktreeRoots.add(norm)
    }
  }

  const isOpenedOrNestedWorktree = (cwd: string): boolean => {
    const norm = normalize(cwd)
    if (!norm) return false
    if (openedRootSet.has(norm) || taskWorktreeRoots.has(norm)) return true
    return openedProjectRoots.some((root) => norm.startsWith(`${root}/`))
  }

  for (const cwd of preferredCwds) {
    if (isOpenedOrNestedWorktree(cwd)) push(cwd)
  }
  for (const task of tasks) {
    if (!openedProjectSet.has(normalize(task.projectCwd))) continue
    if (!task.workspace.cleanedUpAt) push(task.workspace.cwd)
    push(task.projectCwd)
  }
  for (const proj of projects) {
    if (!proj.missing) push(proj.cwd)
    for (const wt of proj.worktrees ?? []) {
      if (!wt.missing) push(wt.cwd)
    }
  }

  const normalizedFile = filePath.replace(/\\/g, '/')
  let best: { cwd: string; relativePath: string; rootLen: number } | null = null
  for (const cwd of candidates) {
    const normalizedRoot = cwd.replace(/\\/g, '/')
    const prefix = normalizedRoot === '' ? '/' : `${normalizedRoot}/`
    if (normalizedFile.startsWith(prefix) && normalizedFile.length > prefix.length) {
      if (!best || normalizedRoot.length > best.rootLen) {
        best = {
          cwd,
          relativePath: normalizedFile.slice(prefix.length),
          rootLen: normalizedRoot.length
        }
      }
    }
  }
  return best ? { cwd: best.cwd, relativePath: best.relativePath } : null
}

function buildBotReplyReference(
  item: Extract<BotTimelineItem, { kind: 'user' | 'assistant' }>,
  tasksById: Map<string, BotTask>,
  fallbackImageLabel: string
): BotReplyReference {
  const taskIds =
    item.kind === 'assistant' && item.taskIds?.length
      ? [...new Set(item.taskIds)]
      : undefined
  const projectCwds =
    item.kind === 'assistant'
      ? [
          ...new Set(
            (item.taskIds ?? [])
              .map((id) => tasksById.get(id)?.projectCwd)
              .filter((cwd): cwd is string => Boolean(cwd))
          )
        ]
      : item.projectMentions?.length
        ? [...new Set(item.projectMentions)]
        : item.replyTo?.projectCwds?.length
          ? [...new Set(item.replyTo.projectCwds)]
          : []

  let fullText = ''
  if (item.kind === 'assistant') {
    fullText = markdownToPlainText(item.content).replace(/\s+/g, ' ').trim()
    if (!fullText && item.attachments?.length) {
      fullText = item.attachments.map((att) => att.name).join(', ')
    }
  } else {
    const normalized = (item.textAttachments ?? []).map((att) => ({
      ...att,
      byteSize: att.byteSize ?? utf8ByteLength(att.text)
    }))
    const hasInline =
      (normalized.length > 0 && isInlinePastedTextAttachments(item.text, normalized)) ||
      Boolean(item.fileMentions?.some((m) => isFileMentionAt(item.text, m)))
    const source = !hasInline && normalized.length > 0 ? composePromptText(item.text, normalized) : item.text
    fullText = source.replace(/\s+/g, ' ').trim()
    if (!fullText && item.issueMentions?.length) {
      fullText = item.issueMentions.map((n) => `#${n}`).join(' ')
    }
    if (!fullText && item.images?.length) {
      fullText = fallbackImageLabel
    }
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && selection.anchorNode && selection.focusNode) {
      const rowEl = Array.from(document.querySelectorAll<HTMLElement>('[data-bot-row-id]')).find(
        (el) => el.dataset.botRowId === item.id
      )
      const quotable = rowEl?.querySelector('[data-bot-quotable]')
      if (
        quotable &&
        quotable.contains(selection.anchorNode) &&
        quotable.contains(selection.focusNode)
      ) {
        const selected = selection.toString().replace(/\s+/g, ' ').trim()
        if (selected.length > 0) {
          const partial = !fullText || selected.length < fullText.length
          const excerpt = selected.length > 280 ? `${selected.slice(0, 280).trimEnd()}…` : selected
          selection.removeAllRanges()
          return {
            id: item.id,
            kind: item.kind,
            excerpt,
            ...(partial ? { partial: true } : {}),
            ...(taskIds?.length ? { taskIds } : {}),
            ...(projectCwds.length ? { projectCwds } : {})
          }
        }
      }
    }
  }

  const fallbackExcerpt = fullText || fallbackImageLabel
  const excerpt = fallbackExcerpt.length > 200 ? `${fallbackExcerpt.slice(0, 200).trimEnd()}…` : fallbackExcerpt
  return {
    id: item.id,
    kind: item.kind,
    excerpt,
    ...(taskIds?.length ? { taskIds } : {}),
    ...(projectCwds.length ? { projectCwds } : {})
  }
}

/** Isolates BotAvatar's dependency-less layout effect so streaming text updates never repaint the canvas. */
const IsolatedBotAvatar = memo(function IsolatedBotAvatar(props: ComponentProps<typeof BotAvatar>) {
  return <BotAvatar {...props} />
})

async function runExportSession(onError: (error: unknown) => void, onFinally: () => void): Promise<void> {
  try {
    await api.bot.exportSession()
  } catch (error) {
    onError(error)
  } finally {
    onFinally()
  }
}

export const BotPage = memo(function BotPage({
  active = true,
  revealing = false,
  onJumpToWorkspace,
  onOpenKanban
}: {
  active?: boolean
  revealing?: boolean
  onJumpToWorkspace: (options: BotWorkspaceJumpOptions) => void
  onOpenKanban?: (originEl?: HTMLElement | null) => void
}) {
  const t = useT()
  const windowActive = useWindowActive()
  const moodActive = usePersonaMoodStore((s) => s.active)
  const mood = usePersonaMoodStore((s) => s.mood)
  const moodReaction = usePersonaMoodStore((s) => s.reaction)
  const heroMoodVisual = useMemo(
    () => (moodActive && mood ? moodToAvatarVisual(mood, { reaction: moodReaction?.kind ?? null }) : null),
    [moodActive, mood, moodReaction?.kind]
  )
  const botOpen = useBotStore((s) => s.open)
  const visible = active && botOpen
  const rendered = visible || revealing
  const state = useBotStore((s) => s.state)
  const timeline = useBotStore((s) => s.timeline)
  const timelineStart = useBotStore((s) => s.timelineStart)
  const loadingOlderTimeline = useBotStore((s) => s.loadingOlderTimeline)
  const loadOlderTimelineError = useBotStore((s) => s.loadOlderTimelineError)
  const loadOlderTimeline = useBotStore((s) => s.loadOlderTimeline)
  const tasks = useBotStore((s) => s.tasks)
  const streaming = useBotStore((s) => s.streaming)
  const activityPhase = useBotStore((s) => s.activityPhase)
  const reportingTaskIds = useBotStore((s) => s.reportingTaskIds)
  // Subscribe only to the active streaming reply id here so 60fps streaming chunks only re-render BotStreamingAssistantRow.
  const visibleStreamingReplyId = useBotStore((s) =>
    s.streamingReply && !s.timeline.some((item) => item.id === s.streamingReply!.id) ? s.streamingReply.id : null
  )
  const streamingUiCard = useBotStore((s) => s.streamingUiCard)
  const approvals = useBotStore((s) => s.approvals)
  const drawerOpen = useBotStore((s) => s.drawerOpen)
  const closeBot = useBotStore((s) => s.closeBot)
  const toggleDrawer = useBotStore((s) => s.toggleDrawer)
  const setDraftInput = useBotStore((s) => s.setDraftInput)
  const retryLastMessage = useBotStore((s) => s.retryLastMessage)

  const projects = useSessionsStore((s) => s.projects)
  const [exporting, setExporting] = useState(false)
  const exportingRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const botSessionId = state?.sessionId ?? null
  const avatar = state?.avatar ?? DEFAULT_BOT_AVATAR
  const directApprovalPrompt = useApprovalPrompt(botSessionId)
  const firstMirroredApproval = directApprovalPrompt ? null : (approvals[0] ?? null)
  const externalApproval =
    firstMirroredApproval?.source === 'external' && firstMirroredApproval.externalRequest
      ? firstMirroredApproval
      : null
  const fallbackApprovalSessionId =
    directApprovalPrompt || externalApproval ? null : (firstMirroredApproval?.sessionId ?? null)
  const fallbackApprovalPrompt = useApprovalPrompt(fallbackApprovalSessionId)
  const activeApprovalPrompt = directApprovalPrompt ?? fallbackApprovalPrompt
  const approvalSessionId = directApprovalPrompt ? botSessionId : fallbackApprovalSessionId
  const hasAnyActiveApproval = Boolean(activeApprovalPrompt || externalApproval)

  const activeTaskCount = useMemo(() => tasks.filter((item) => isBotTaskActive(item.status)).length, [tasks])
  const tasksById = useMemo(() => new Map(tasks.map((item) => [item.taskId, item])), [tasks])

  // Show each task's full card only under the latest timeline entry that references it, avoiding duplicate stacked cards.
  const latestCardItemByTaskId = useMemo(() => {
    const owners = new Map<string, string>()
    for (const item of timeline) {
      if (item.kind === 'user' || item.kind === 'ui_card' || !item.taskIds?.length) continue
      for (const id of item.taskIds) {
        owners.set(id, item.id)
      }
    }
    return owners
  }, [timeline])

  // Preserve calm inline feedback right at the user's gaze point after answering a mirrored background-task approval,
  // bridging the quiet window while the background task finishes its remaining work before Bot replies.
  const prevApprovalsRef = useRef(approvals)
  const [resumedApproval, setResumedApproval] = useState<{ taskId: string; timelineLen: number } | null>(null)

  useEffect(() => {
    const prev = prevApprovalsRef.current
    prevApprovalsRef.current = approvals
    const currentIds = new Set(approvals.map((a) => a.requestId))
    const resolvedWithTask = prev.find((a) => a.taskId && !currentIds.has(a.requestId))
    if (resolvedWithTask?.taskId) {
      const task = tasksById.get(resolvedWithTask.taskId)
      if (task && isBotTaskActive(task.status)) {
        setResumedApproval({ taskId: task.taskId, timelineLen: timeline.length })
      }
    }
  }, [approvals, tasksById, timeline.length])

  useEffect(() => {
    if (!resumedApproval) return
    const task = tasksById.get(resumedApproval.taskId)
    if (
      hasAnyActiveApproval ||
      timeline.length > resumedApproval.timelineLen ||
      !task ||
      !isBotTaskActive(task.status)
    ) {
      setResumedApproval(null)
    }
  }, [resumedApproval, hasAnyActiveApproval, timeline.length, tasksById])

  const resumedApprovalTask = resumedApproval ? tasksById.get(resumedApproval.taskId) ?? null : null

  const navigation: BotTaskNavigation = useMemo(
    () => ({
      onOpenSession: (task: BotTask) => {
        const latestRun = [...task.runs].reverse().find((r) => r.sessionId)
        const targetCwd = task.workspace.cleanedUpAt ? task.projectCwd : task.workspace.cwd
        const parsedExt = latestRun?.sessionId ? parseExternalAgentTabId(latestRun.sessionId) : null
        const externalProvider =
          task.executor && task.executor !== 'pi'
            ? task.executor
            : (latestRun?.externalMeta?.provider ?? parsedExt?.provider)
        closeBot()
        onJumpToWorkspace({
          cwd: targetCwd,
          projectCwd: task.projectCwd,
          sessionId: latestRun?.sessionId,
          openChanges: false,
          ...(externalProvider
            ? {
                externalAgent: {
                  provider: externalProvider,
                  externalSessionId: latestRun?.externalMeta?.externalSessionId ?? parsedExt?.externalSessionId,
                  title: task.title,
                  ...(latestRun?.externalMeta?.skipPermissions ? { skipPermissions: true } : {})
                }
              }
            : {})
        })
      },
      onViewChanges: (task: BotTask) => {
        const latestRun = [...task.runs].reverse().find((r) => r.sessionId)
        const targetCwd = task.workspace.cleanedUpAt ? task.projectCwd : task.workspace.cwd
        closeBot()
        onJumpToWorkspace({
          cwd: targetCwd,
          projectCwd: task.projectCwd,
          sessionId: latestRun?.sessionId,
          openChanges: true
        })
      },
      onLoginExternal: (task: BotTask) => {
        if (!task.executor || task.executor === 'pi') return
        const latestRun = [...task.runs].reverse().find((r) => r.sessionId)
        const parsedExt = latestRun?.sessionId ? parseExternalAgentTabId(latestRun.sessionId) : null
        const targetCwd = task.workspace.cleanedUpAt ? task.projectCwd : task.workspace.cwd
        closeBot()
        onJumpToWorkspace({
          cwd: targetCwd,
          projectCwd: task.projectCwd,
          sessionId: latestRun?.sessionId,
          externalAgent: {
            provider: task.executor,
            externalSessionId: latestRun?.externalMeta?.externalSessionId ?? parsedExt?.externalSessionId,
            title: task.title,
            startLogin: true
          }
        })
      }
    }),
    [closeBot, onJumpToWorkspace]
  )

  const handleOpenAttachmentFile = useCallback(
    (cwd: string, relativePath: string, line?: number | null) => {
      closeBot()
      onJumpToWorkspace({
        cwd,
        openFilePath: relativePath,
        ...(line ? { openFileLine: line } : {})
      })
    },
    [closeBot, onJumpToWorkspace]
  )

  // Esc inside BotPage returns to workspace when no modal/drawer is open and composer is not focused
  useEffect(() => {
    if (!visible) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (drawerOpen) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [data-slot="popover-content"], [role="menu"]')) {
        return
      }
      const active = document.activeElement
      if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement || (active instanceof HTMLElement && active.isContentEditable)) {
        return
      }
      if (useBotStore.getState().replyTarget) {
        event.preventDefault()
        useBotStore.getState().clearReplyTarget()
        return
      }
      event.preventDefault()
      closeBot()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [visible, drawerOpen, closeBot])

  const handleRetryLastMessage = useCallback(() => {
    void retryLastMessage()
  }, [retryLastMessage])

  const handleLoadOlderTimeline = useCallback(() => {
    void loadOlderTimeline()
  }, [loadOlderTimeline])

  const handleExportSession = useCallback(async () => {
    if (exportingRef.current) return
    exportingRef.current = true
    setExporting(true)
    await runExportSession(
      (error) => toast.error(failureMessage(error)),
      () => {
        exportingRef.current = false
        if (mountedRef.current) setExporting(false)
      }
    )
  }, [])

  const statusLine =
    approvals.length > 0
      ? t('bot.statusApproval', { count: approvals.length })
      : activeTaskCount > 0
        ? t('bot.statusBusy', { count: activeTaskCount })
        : streaming
          ? t('bot.statusThinking')
          : t('bot.statusIdle')

  const mirroredApprovalMeta = useMemo(() => {
    if (!activeApprovalPrompt) return null
    return approvals.find((item) => item.requestId === activeApprovalPrompt.id) ?? null
  }, [activeApprovalPrompt, approvals])

  const emptySuggestions = useMemo(() => {
    const first = projects[0]
    if (first) {
      return [
        t('bot.empty.suggestionCheck', { project: first.name }),
        t('bot.empty.suggestionFix', { project: first.name }),
        t('bot.empty.suggestionChat')
      ]
    }
    return [t('bot.empty.suggestionChat')]
  }, [projects, t])

  const isEmpty = timeline.length === 0 && !streaming && !visibleStreamingReplyId && !streamingUiCard && !hasAnyActiveApproval
  const tasksButtonLabel = activeTaskCount > 0
    ? `${t('bot.tasksButtonAll')} · ${t('bot.tasksButton', { count: activeTaskCount })}`
    : t('bot.tasksButtonAll')

  return (
    <div
      data-bot-page
      data-bot-overlay={visible ? '' : undefined}
      data-stage-overlay={visible ? '' : undefined}
      inert={!visible && !revealing}
      aria-hidden={!visible}
      className={cn('h-full min-h-0 flex-1 flex-col', rendered ? 'flex' : 'hidden', revealing && 'absolute inset-0')}
    >
      {/* Minimal h-10 draggable top bar */}
      <header data-bot-header className={cn('drag relative flex h-10 shrink-0 items-center justify-between', TITLEBAR_LEADING_INSET, TITLEBAR_TRAILING_INSET)}>
        {/* Mirror Workspace's [SidebarToggle, KanbanToggleButton, divider, BotOrbButton] slots so BotOrbButton stays pixel-aligned */}
        <div className="flex h-full shrink-0 items-center gap-1">
          <div className={glassOrbSlot}>
            <StageTooltip
              active={visible}
              content={
                <TooltipContent side="bottom" align="start">
                  <span>{t('bot.tasksButtonAll')}</span>
                  {activeTaskCount > 0 ? (
                    <span className="ml-1.5 text-muted-foreground">· {t('bot.tasksButton', { count: activeTaskCount })}</span>
                  ) : null}
                  <span className="ml-1.5 inline-flex"><ShortcutKbd action="bot.toggleTasks" /></span>
                </TooltipContent>
              }
            >
              <button
                type="button"
                data-bot-tasks-trigger
                aria-label={tasksButtonLabel}
                aria-expanded={drawerOpen}
                onClick={() => toggleDrawer()}
                className={cn(
                  'no-drag relative flex size-5.5 shrink-0 cursor-pointer items-center justify-center rounded-full bg-glass-orb-background bg-[image:var(--glass-orb-sheen)] text-glass-prompt-foreground shadow-glass-orb outline-none transition-transform duration-150 hover:scale-105 active:scale-95 focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring motion-reduce:transition-none solid:bg-background solid:bg-none solid:text-foreground solid:shadow-none solid:ring-1 solid:ring-sidebar-border',
                  drawerOpen && 'text-primary solid:ring-primary/50',
                  approvals.length > 0 && 'text-warning'
                )}
              >
                <Layers className="size-3" aria-hidden="true" />
                {approvals.length > 0 ? (
                  <span
                    aria-hidden="true"
                    data-bot-tasks-badge="approval"
                    className="pointer-events-none absolute -inset-px rounded-full ring-1 ring-warning/75 shadow-[0_0_7px_color-mix(in_srgb,var(--warning)_45%,transparent)] bot-orb-pulse motion-reduce:animate-none"
                  />
                ) : activeTaskCount > 0 ? (
                  <svg
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    data-bot-tasks-badge="running"
                    className="pointer-events-none absolute -inset-px size-6 animate-spin text-primary/75 [animation-duration:1.4s] motion-reduce:animate-none"
                  >
                    <circle
                      cx="12"
                      cy="12"
                      r="11"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeDasharray="18 52"
                    />
                  </svg>
                ) : null}
              </button>
            </StageTooltip>
          </div>
          {onOpenKanban ? (
            <KanbanToggleButton registerAnchor={visible} onClick={onOpenKanban} data-bot-open-kanban />
          ) : (
            <span aria-hidden="true" className="size-7 shrink-0" />
          )}
          <span aria-hidden="true" className="mx-1 h-3.5 w-px shrink-0 bg-glass-card-border solid:bg-border/80" />
          <BotOrbButton registerAnchor={visible} />
        </div>

        <div className="pointer-events-none absolute inset-x-48 flex items-center justify-center">
          <span className="truncate text-xs font-medium text-muted-foreground">
            {statusLine}
          </span>
        </div>

        <div className="no-drag flex items-center gap-1">
          <div className={glassOrbSlot}>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-bot-export-session
                  disabled={exporting || timeline.length === 0}
                  aria-label={t('sessions.export')}
                  onClick={() => void handleExportSession()}
                  className={cn(glassOrbIconButton, 'solid:text-muted-foreground solid:hover:text-foreground')}
                >
                  <Download />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" align="end">
                {t('sessions.export')}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      </header>

      {/* Main single-axis content surface matching Workspace glass/solid vibrancy */}
      <div className="relative flex min-h-0 flex-1">
        <div
          data-content-surface
          data-image-preview-surface
          className="relative m-2 mt-0 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-glass-content-background bg-(image:--glass-content-sheen) shadow-glass-content ring-1 ring-glass-content-border solid:bg-chat-background solid:bg-none solid:shadow-md solid:ring-0"
        >
          <div
            data-bot-stage
            data-overlay-clip={visible && drawerOpen ? 'left' : undefined}
            className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <BotLiveTaskBar onOpenSession={navigation.onOpenSession} />

        {isEmpty ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-10">
            <div className="flex w-full max-w-2xl flex-col items-center">
              <div className="mb-3 flex items-center justify-center">
                <IsolatedBotAvatar
                  type={avatar}
                  size={96}
                  state={heroMoodVisual?.state}
                  face={heroMoodVisual?.face}
                  brightness={heroMoodVisual?.brightness}
                  saturation={heroMoodVisual?.saturation}
                  speed={heroMoodVisual?.speed}
                  paused={!windowActive || !visible}
                />
              </div>
              <h1 className="text-center text-lg font-semibold text-foreground">{t('bot.empty.greeting')}</h1>
              <p className="mt-1.5 max-w-md text-center text-sm text-muted-foreground">{t('bot.empty.subtitle')}</p>

              <div className="mt-6 w-full">
                <BotComposer autoFocus isActive={visible} />
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {emptySuggestions.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => setDraftInput(prompt)}
                    className="rounded-full border border-glass-card-border bg-glass-pane-background/60 px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground solid:border-border solid:bg-card"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
              <MessageScrollerProvider autoScroll defaultScrollPosition="end" scrollEdgeThreshold={SCROLL_END}>
                <BotTimelineViewport
                  visible={visible}
                  windowActive={windowActive}
                  timeline={timeline}
                  timelineStart={timelineStart}
                  loadingOlder={loadingOlderTimeline}
                  loadOlderError={loadOlderTimelineError}
                  onLoadOlder={handleLoadOlderTimeline}
                  avatar={avatar}
                  tasks={tasks}
                  projects={projects}
                  tasksById={tasksById}
                  latestCardItemByTaskId={latestCardItemByTaskId}
                  navigation={navigation}
                  visibleStreamingReplyId={visibleStreamingReplyId}
                  streaming={streaming}
                  activityPhase={activityPhase}
                  reportingTaskIds={reportingTaskIds}
                  resumedApprovalTask={!hasAnyActiveApproval ? resumedApprovalTask : null}
                  onOpenAttachmentFile={handleOpenAttachmentFile}
                  onRetry={handleRetryLastMessage}
                />
              </MessageScrollerProvider>
            </div>

            <div className={cn(botColumn, 'shrink-0 pb-3.5')}>
              {externalApproval && externalApproval.externalRequest ? (
                <div className="mb-2" data-bot-external-approval={externalApproval.requestId}>
                  {externalApproval.taskTitle ? (
                    <div className="mb-1 flex items-center gap-1.5 px-1 text-xs font-medium text-warning">
                      <span className="size-1.5 rounded-full bg-warning" />
                      {(() => {
                        const task = externalApproval.taskId ? tasksById.get(externalApproval.taskId) : undefined
                        return task?.executor && task.executor !== 'pi' ? (
                          <ExternalAgentIcon provider={task.executor} className="size-3" />
                        ) : null
                      })()}
                      <span>
                        {t('bot.approvalSource', {
                          project: externalApproval.projectName ?? '',
                          title: externalApproval.taskTitle
                        })}
                      </span>
                    </div>
                  ) : null}
                  <ExternalAgentPermissionCard
                    request={externalApproval.externalRequest}
                    cwd={externalApproval.cwd ?? externalApproval.projectCwd ?? ''}
                    autoFocus={visible}
                    queuedCount={approvals.length}
                    onReply={async (optionId) => {
                      try {
                        await api.bot.replyExternalApproval(
                          externalApproval.sessionId,
                          externalApproval.requestId,
                          optionId
                        )
                      } catch (error) {
                        toast.error(failureMessage(error))
                      }
                    }}
                  />
                </div>
              ) : activeApprovalPrompt && approvalSessionId ? (
                <div className="mb-2">
                  {mirroredApprovalMeta?.taskTitle ? (
                    <div className="mb-1 flex items-center gap-1.5 px-1 text-xs font-medium text-warning">
                      <span className="size-1.5 rounded-full bg-warning" />
                      <span>
                        {t('bot.approvalSource', {
                          project: mirroredApprovalMeta.projectName ?? '',
                          title: mirroredApprovalMeta.taskTitle
                        })}
                      </span>
                    </div>
                  ) : null}
                  <ApprovalPrompt sessionId={approvalSessionId} autoFocus={visible} />
                </div>
              ) : (
                <BotComposer autoFocus isActive={visible} />
              )}
            </div>
          </>
        )}
          </div>
        </div>

        <BotTaskDrawer active={visible} navigation={navigation} />
      </div>
    </div>
  )
})

const BotTimelineViewport = memo(function BotTimelineViewport({
  visible,
  windowActive,
  timeline,
  timelineStart,
  loadingOlder,
  loadOlderError,
  onLoadOlder,
  avatar,
  tasks,
  projects,
  tasksById,
  latestCardItemByTaskId,
  navigation,
  visibleStreamingReplyId,
  streaming,
  activityPhase,
  reportingTaskIds,
  resumedApprovalTask,
  onOpenAttachmentFile,
  onRetry
}: {
  visible: boolean
  windowActive: boolean
  timeline: BotTimelineItem[]
  timelineStart: number
  loadingOlder: boolean
  loadOlderError: string | null
  onLoadOlder: () => void
  avatar: BotAvatarId
  tasks: readonly BotTask[]
  projects: readonly { cwd: string; worktrees?: readonly { cwd: string; missing: boolean }[] }[]
  tasksById: Map<string, BotTask>
  latestCardItemByTaskId: Map<string, string>
  navigation: BotTaskNavigation
  visibleStreamingReplyId: string | null
  streaming: boolean
  activityPhase: import('../../../../shared/bot').BotActivityPhase
  reportingTaskIds: readonly string[]
  resumedApprovalTask: BotTask | null
  onOpenAttachmentFile: (cwd: string, relativePath: string, line?: number | null) => void
  onRetry: () => void
}) {
  const t = useT()
  const streamingUiCard = useBotStore((s) => s.streamingUiCard)
  const reportingHintText = useMemo(() => {
    if (!streaming || reportingTaskIds.length === 0) return null
    const resolved = reportingTaskIds
      .map((id) => tasksById.get(id))
      .filter((item): item is BotTask => item !== undefined)
    if (resolved.length === 0) return t('bot.reportingFallback')
    if (resolved.length === 1) {
      const only = resolved[0]
      if (only.status === 'failed') return t('bot.reportingFailedOne', { title: only.title })
      if (only.status === 'stopped' || only.status === 'interrupted') {
        return t('bot.reportingStoppedOne', { title: only.title })
      }
      return t('bot.reportingCompletedOne', { title: only.title })
    }
    const allCompleted = resolved.every((item) => item.status === 'completed')
    return allCompleted
      ? t('bot.reportingCompletedMany', { title: resolved[0].title, count: resolved.length })
      : t('bot.reportingSettledMany', { title: resolved[0].title, count: resolved.length })
  }, [streaming, reportingTaskIds, tasksById, t])
  const {
    viewportRef,
    contentRef,
    visibleItems,
    hasMoreAbove,
    hasMoreBelow,
    loadEarlier,
    requestOlderAtTop,
    jumpToLatest,
    scrollToMessage,
    onScroll,
    registerRow
  } = useBotTimelineScroll({
    visible,
    timeline,
    timelineStart,
    loadingOlder,
    onLoadOlder
  })

  const mountedAtRef = useRef(Date.now())

  const [selectedRowId, setSelectedRowId] = useState<string | null>(null)
  const [highlightedRowId, setHighlightedRowId] = useState<string | null>(null)
  const highlightTimerRef = useRef<number | null>(null)

  useEffect(() => {
    if (!visible || typeof document === 'undefined' || typeof window === 'undefined') {
      setSelectedRowId(null)
      return
    }
    const updateSelection = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || !sel.anchorNode || !sel.focusNode) {
        setSelectedRowId((prev) => (prev === null ? prev : null))
        return
      }
      const anchorEl = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode.parentElement
      const focusEl = sel.focusNode instanceof Element ? sel.focusNode : sel.focusNode.parentElement
      const anchorQuotable = anchorEl?.closest('[data-bot-quotable]')
      const focusQuotable = focusEl?.closest('[data-bot-quotable]')
      if (anchorQuotable && anchorQuotable === focusQuotable && sel.toString().trim().length > 0) {
        const nextId = anchorQuotable.closest('[data-bot-row-id]')?.getAttribute('data-bot-row-id') ?? null
        setSelectedRowId((prev) => (prev === nextId ? prev : nextId))
      } else {
        setSelectedRowId((prev) => (prev === null ? prev : null))
      }
    }
    document.addEventListener('selectionchange', updateSelection)
    return () => document.removeEventListener('selectionchange', updateSelection)
  }, [visible])

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current)
      }
    }
  }, [])

  const handleToggleReaction = useCallback(
    (messageId: string, emoji: BotReactionEmoji) => {
      void useBotStore.getState().toggleReaction(messageId, emoji).catch((error) => {
        toast.error(t('turn.messageActionFailed'), { description: failureMessage(error) })
      })
    },
    [t]
  )

  const handleReplyToItem = useCallback(
    (item: Extract<BotTimelineItem, { kind: 'user' | 'assistant' }>) => {
      const reference = buildBotReplyReference(item, tasksById, t('turn.imageMessage'))
      setSelectedRowId(null)
      useBotStore.getState().setReplyTarget(reference)
    },
    [tasksById, t]
  )

  const handleJumpToMessage = useCallback(
    (targetId: string) => {
      const found = scrollToMessage(targetId)
      if (!found) {
        toast.info(t('bot.actions.quotedMissing'))
        return
      }
      setHighlightedRowId(targetId)
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current)
      }
      highlightTimerRef.current = window.setTimeout(() => {
        highlightTimerRef.current = null
        setHighlightedRowId((prev) => (prev === targetId ? null : prev))
      }, 1500)
    },
    [scrollToMessage, t]
  )

  return (
    <MessageScroller className="min-h-0 flex-1 py-2">
      <MessageScrollerViewport
        ref={viewportRef}
        preserveScrollOnPrepend={false}
        className="[--chat-edge-fade:1rem] mask-[linear-gradient(to_bottom,rgb(0_0_0/0.0),rgb(0_0_0)_var(--chat-edge-fade),rgb(0_0_0)_calc(100%-var(--chat-edge-fade)),rgb(0_0_0/0.0))]"
        onScroll={onScroll}
        onWheel={(event) => {
          if (event.deltaY < 0 && !loadingOlder) requestOlderAtTop()
        }}
        onKeyDown={(event) => {
          if (!loadingOlder && (event.key === 'ArrowUp' || event.key === 'PageUp' || event.key === 'Home')) {
            requestOlderAtTop()
          }
        }}
      >
        <MessageScrollerContent ref={contentRef} className={cn(botColumn, 'gap-3 py-(--chat-edge-fade)')}>
          {loadOlderError ? (
            <div className="flex flex-col items-center gap-1 py-2">
              <p role="alert" className="text-center text-xs text-destructive">
                {t('conversation.loadFailed', { error: loadOlderError })}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="text-xs font-normal text-muted-foreground/80"
                disabled={loadingOlder}
                onClick={onLoadOlder}
              >
                {t('common.retry')}
              </Button>
            </div>
          ) : hasMoreAbove || timelineStart > 0 ? (
            <div className="flex justify-center py-2">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-bot-load-older
                className="text-xs font-normal text-muted-foreground/80"
                disabled={loadingOlder}
                onClick={loadEarlier}
              >
                {loadingOlder ? t('conversation.loadingOlder') : t('conversation.loadOlder')}
              </Button>
            </div>
          ) : null}

          {visibleItems.map((item) => (
            <BotTimelineRow
              key={item.id}
              item={item}
              animateUiCard={item.kind === 'ui_card' && item.createdAt >= mountedAtRef.current}
              avatar={avatar}
              tasks={tasks}
              projects={projects}
              tasksById={tasksById}
              latestCardItemByTaskId={latestCardItemByTaskId}
              navigation={navigation}
              hasSelection={selectedRowId === item.id}
              isHighlighted={highlightedRowId === item.id}
              registerRow={registerRow}
              onOpenAttachmentFile={onOpenAttachmentFile}
              onToggleReaction={handleToggleReaction}
              onReply={handleReplyToItem}
              onJumpToMessage={handleJumpToMessage}
              onRetry={onRetry}
            />
          ))}

          {hasMoreBelow ? (
            <div data-bot-scroll-down className="py-2 text-center text-xs text-muted-foreground/60">
              {t('conversation.scrollDown')}
            </div>
          ) : null}

          {!hasMoreBelow && visibleStreamingReplyId ? (
            <BotStreamingAssistantRow
              key={visibleStreamingReplyId}
              replyId={visibleStreamingReplyId}
              avatar={avatar}
              visible={visible}
              tasksById={tasksById}
              onOpenAttachmentFile={onOpenAttachmentFile}
            />
          ) : null}

          {!hasMoreBelow && streamingUiCard ? (
            <MessageScrollerItem messageId={`bot-streaming-ui-${streamingUiCard.id}`} className={cn(unclippedItem, 'flex justify-start')}>
              <div className="w-full max-w-2xl"><WidgetPendingCardView card={streamingUiCard} /></div>
            </MessageScrollerItem>
          ) : null}

          {!hasMoreBelow && !visibleStreamingReplyId && !streamingUiCard && (streaming || resumedApprovalTask) ? (
            <MessageScrollerItem
              messageId="bot-working-hint"
              data-bot-post-approval-hint={!streaming ? resumedApprovalTask?.taskId : undefined}
              className={cn(unclippedItem, 'flex items-center gap-2 py-1')}
            >
              <IsolatedBotAvatar type={avatar} size={24} state="working" paused={!windowActive || !visible} interactive={false} className="shrink-0" />
              <span className="min-w-0 truncate text-xs text-muted-foreground">
                {streaming ? (
                  reportingHintText ? (
                    <span data-bot-reporting-hint className="shimmer">
                      {reportingHintText}
                    </span>
                  ) : (
                    <WaitLine streaming phase={activityPhase} />
                  )
                ) : (
                  <span className="motion-safe:animate-pulse">
                    {t('bot.statusApprovalContinuing', { title: resumedApprovalTask!.title })}
                  </span>
                )}
              </span>
            </MessageScrollerItem>
          ) : null}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <MessageScrollerButton behavior="smooth" onClick={jumpToLatest} />
    </MessageScroller>
  )
})

const BotStreamingAssistantRow = memo(function BotStreamingAssistantRow({
  replyId,
  avatar,
  visible,
  tasksById,
  onOpenAttachmentFile
}: {
  replyId: string
  avatar: BotAvatarId
  visible: boolean
  tasksById: Map<string, BotTask>
  onOpenAttachmentFile: (cwd: string, relativePath: string, line?: number | null) => void
}) {
  const reply = useBotStore((s) => (s.streamingReply?.id === replyId ? s.streamingReply : null))
  const windowActive = useWindowActive()
  const taskIds = reply?.taskIds
  const mentionContext = useMemo(() => {
    const referencedTasks = [...new Set(taskIds ?? [])]
      .map((id) => tasksById.get(id))
      .filter((task): task is BotTask => task !== undefined)
    const preferredCwds = referencedTasks.flatMap((task) =>
      task.workspace.cleanedUpAt ? [task.projectCwd] : [task.workspace.cwd, task.projectCwd]
    )
    const singleTaskSessionId =
      referencedTasks.length === 1
        ? ([...referencedTasks[0].runs].reverse().find((run) => run.sessionId)?.sessionId ?? null)
        : null
    return {
      cwd: preferredCwds[0] ?? null,
      sessionId: singleTaskSessionId,
      preferredCwds,
      onOpenWorkspaceFile: onOpenAttachmentFile
    }
  }, [taskIds, tasksById, onOpenAttachmentFile])

  if (!reply) return null

  return (
    <MessageScrollerItem
      messageId={reply.id}
      className={unclippedItem}
    >
      <Message align="start" className="group/bot-reply">
        <div data-bot-assistant-header className="mt-1.5 shrink-0 self-start">
          <IsolatedBotAvatar type={avatar} size={24} state="working" paused={!windowActive || !visible} interactive={false} />
        </div>

        <MessageContent className="gap-1.5">
          <Bubble
            variant="muted"
            align="start"
            data-bot-assistant-bubble
            data-bot-streaming-reply
            className={botBubbleSurface}
          >
            <BubbleContent data-bot-assistant-body className="max-w-full">
              <ImageGalleryScope>
                <FileMentionProvider value={mentionContext}>
                  <MarkdownText text={reply.content} streaming />
                </FileMentionProvider>
              </ImageGalleryScope>
            </BubbleContent>
          </Bubble>
        </MessageContent>
      </Message>
    </MessageScrollerItem>
  )
})

const BotTimelineRow = memo(function BotTimelineRow({
  item,
  animateUiCard,
  avatar,
  tasks,
  projects,
  tasksById,
  latestCardItemByTaskId,
  navigation,
  hasSelection,
  isHighlighted,
  registerRow,
  onOpenAttachmentFile,
  onToggleReaction,
  onReply,
  onJumpToMessage,
  onRetry
}: {
  item: BotTimelineItem
  animateUiCard?: boolean
  avatar: BotAvatarId
  tasks: readonly BotTask[]
  projects: readonly { cwd: string; worktrees?: readonly { cwd: string; missing: boolean }[] }[]
  tasksById: Map<string, BotTask>
  latestCardItemByTaskId: Map<string, string>
  navigation: BotTaskNavigation
  hasSelection: boolean
  isHighlighted: boolean
  registerRow: (id: string, element: HTMLDivElement | null) => void
  onOpenAttachmentFile: (cwd: string, relativePath: string, line?: number | null) => void
  onToggleReaction: (messageId: string, emoji: BotReactionEmoji) => void
  onReply: (item: Extract<BotTimelineItem, { kind: 'user' | 'assistant' }>) => void
  onJumpToMessage: (targetId: string) => void
  onRetry: () => void
}) {
  const t = useT()
  const [reactionOpen, setReactionOpen] = useState(false)
  const [reactionPillSize, setReactionPillSize] = useState<{ width: number; height: number } | null>(null)
  const rowRef = useCallback((element: HTMLDivElement | null) => registerRow(item.id, element), [registerRow, item.id])

  const mentionScope = useMemo(() => {
    if (item.kind === 'user' || item.kind === 'ui_card') return null
    if (item.kind === 'system_fallback') {
      const relatedTasks = [...new Set(item.taskIds ?? [])]
        .filter((id) => latestCardItemByTaskId.get(id) === item.id)
        .map((id) => tasksById.get(id))
        .filter((task): task is BotTask => task !== undefined)
      const preferredCwds = relatedTasks.flatMap((task) =>
        task.workspace.cleanedUpAt ? [task.projectCwd] : [task.workspace.cwd, task.projectCwd]
      )
      return {
        relatedTasks,
        linkedTasks: [] as BotTask[],
        preferredCwds,
        context: {
          cwd: preferredCwds[0] ?? null,
          sessionId: null,
          preferredCwds,
          onOpenWorkspaceFile: onOpenAttachmentFile
        }
      }
    }
    const referencedTasks = [...new Set(item.taskIds ?? [])]
      .map((id) => tasksById.get(id))
      .filter((task): task is BotTask => task !== undefined)
    const linkedTasks = referencedTasks.filter((task) => latestCardItemByTaskId.get(task.taskId) === item.id)
    const preferredCwds = referencedTasks.flatMap((task) =>
      task.workspace.cleanedUpAt ? [task.projectCwd] : [task.workspace.cwd, task.projectCwd]
    )
    const singleTaskSessionId =
      referencedTasks.length === 1
        ? ([...referencedTasks[0].runs].reverse().find((run) => run.sessionId)?.sessionId ?? null)
        : null
    return {
      relatedTasks: [] as BotTask[],
      linkedTasks,
      preferredCwds,
      context: {
        cwd: preferredCwds[0] ?? null,
        sessionId: singleTaskSessionId,
        preferredCwds,
        onOpenWorkspaceFile: onOpenAttachmentFile
      }
    }
  }, [item, latestCardItemByTaskId, onOpenAttachmentFile, tasksById])

  const attachmentDisplay = useMemo(() => {
    if (item.kind !== 'assistant' || !item.attachments?.length) {
      return { images: [] as Array<{ attachment: BotAttachmentItem; src: string }>, files: [] as BotAttachmentItem[] }
    }
    const ctx = mentionScope!.context
    const resolveOpts = { cwd: ctx.cwd, preferredCwds: mentionScope!.preferredCwds, projects }
    const images: Array<{ attachment: BotAttachmentItem; src: string }> = []
    const files: BotAttachmentItem[] = []
    let inlineImageSrcs: Set<string> | null = null
    const seenImageSrcs = new Set<string>()

    for (const att of item.attachments) {
      const imageSrc = att.exists ? resolveLocalImagePathSrc(att.path, resolveOpts) : undefined
      if (!imageSrc) {
        files.push(att)
        continue
      }
      if (inlineImageSrcs === null) {
        inlineImageSrcs = new Set<string>()
        for (const rawUrl of extractMarkdownImageUrls(item.content)) {
          const resolved = resolveChatMarkdownImageSrc(rawUrl, resolveOpts)
          if (resolved) inlineImageSrcs.add(resolved)
        }
      }
      if (inlineImageSrcs.has(imageSrc) || seenImageSrcs.has(imageSrc)) continue
      seenImageSrcs.add(imageSrc)
      images.push({ attachment: att, src: imageSrc })
    }
    return { images, files }
  }, [item, mentionScope, projects])

  if (item.kind === 'user') {
    return (
      <BotUserRow
        item={item}
        rowRef={rowRef}
        hasSelection={hasSelection}
        isHighlighted={isHighlighted}
        onOpenAttachmentFile={onOpenAttachmentFile}
        onToggleReaction={onToggleReaction}
        onReply={onReply}
        onJumpToMessage={onJumpToMessage}
      />
    )
  }

  if (item.kind === 'ui_card') {
    return (
      <MessageScrollerItem ref={rowRef} messageId={item.id} data-bot-row-id={item.id} className={cn(unclippedItem, 'flex justify-start')}>
        <div className="w-full max-w-2xl"><WidgetCardView card={item.card} surface="bot" animateIn={animateUiCard} /></div>
      </MessageScrollerItem>
    )
  }

  if (item.kind === 'system_fallback') {
    const label =
      item.reason === 'delivery_fallback'
        ? t('bot.fallback.deliveryLabel')
        : t('bot.fallback.noMessageLabel')
    const relatedTasks = mentionScope!.relatedTasks

    return (
      <MessageScrollerItem
        ref={rowRef}
        messageId={item.id}
        data-bot-row-id={item.id}
        className={cn(unclippedItem, 'flex justify-center')}
      >
        <div
          data-bot-fallback-card={item.reason}
          className="w-full max-w-2xl rounded-xl border border-warning/40 bg-warning-background/40 px-3.5 py-2.5 text-xs text-foreground"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="size-3.5 shrink-0 text-warning" />
            <span className="font-medium text-warning">{label}</span>
            {item.retryable ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={onRetry}
                className="ml-auto h-6 px-2 text-xs"
              >
                {t('bot.actions.retry')}
              </Button>
            ) : null}
          </div>
          <div className="mt-1.5 text-foreground/90">
            <FileMentionProvider value={mentionScope!.context}>
              <MarkdownText text={item.text} />
            </FileMentionProvider>
          </div>
          {relatedTasks.length === 1 ? (
            <div className="mt-2">
              <BotTaskCard task={relatedTasks[0]} compact navigation={navigation} />
            </div>
          ) : relatedTasks.length > 1 ? (
            <div className="mt-2">
              <BotMergedTaskGroup tasks={relatedTasks} navigation={navigation} />
            </div>
          ) : null}
        </div>
      </MessageScrollerItem>
    )
  }

  const { linkedTasks, preferredCwds, context: assistantMentionContext } = mentionScope!
  const hasReactions = Boolean(item.reactions?.length)
  const cutoutStyle = hasReactions ? buildReactionCutoutMaskStyle(reactionPillSize) : undefined
  const cutoutRimNode =
    hasReactions && reactionPillSize && reactionPillSize.width > 0 ? (
      <span
        aria-hidden="true"
        style={{
          width: reactionPillSize.width + REACTION_CUTOUT_GAP * 2 + 2,
          height: reactionPillSize.height + REACTION_CUTOUT_GAP * 2 + 2,
          right: REACTION_RIGHT_OFFSET - REACTION_CUTOUT_GAP - 1,
          bottom: -(REACTION_OVERHANG_RATIO * reactionPillSize.height) - REACTION_CUTOUT_GAP - 1
        }}
        className="pointer-events-none absolute rounded-full ring-1 ring-inset ring-glass-card-border solid:hidden"
      />
    ) : null
  const assistantBubbleContent = (
    <BubbleContent data-bot-assistant-body data-bot-quotable className="pointer-events-auto relative w-full max-w-full border-0">
      <FileMentionProvider value={assistantMentionContext}>
        <MarkdownText text={item.content} />
      </FileMentionProvider>
      {cutoutRimNode}
    </BubbleContent>
  )

  return (
    <MessageScrollerItem
      ref={rowRef}
      messageId={item.id}
      data-bot-row-id={item.id}
      data-bot-highlighted={isHighlighted ? '' : undefined}
      className={cn(
        unclippedItem,
        'rounded-xl transition-colors duration-300 motion-reduce:transition-none',
        isHighlighted && 'bg-primary/6 px-2 py-1.5 ring-2 ring-primary/40'
      )}
    >
      <Message align="start" className="group/bot-reply">
        <div data-bot-assistant-header className="mt-1.5 shrink-0 self-start">
          <IsolatedBotAvatar type={avatar} size={24} paused interactive={false} />
        </div>

        <MessageContent className="gap-1.5">
          <ImageGalleryScope>
            <Bubble
              variant="muted"
              align="start"
              data-bot-assistant-bubble
              className={cn(
                botBubbleSurface,
                hasReactions && 'mb-3.5'
              )}
            >
              <div
                data-bot-bubble-anchor
                style={hasReactions && reactionPillSize ? { minWidth: reactionPillSize.width + 24 } : undefined}
                className={cn('relative w-fit max-w-full min-w-0', hasReactions && 'min-w-18')}
              >
                {hasReactions ? (
                  <div data-bot-bubble-cutout style={cutoutStyle} className="pointer-events-none box-content w-full p-7 -m-7">
                    {assistantBubbleContent}
                  </div>
                ) : (
                  assistantBubbleContent
                )}

                <BotBubbleReactions
                  messageId={item.id}
                  tone="assistant"
                  reactions={item.reactions}
                  onSizeChange={setReactionPillSize}
                  onToggleReaction={onToggleReaction}
                  onOpenPicker={() => setReactionOpen(true)}
                />
              </div>
            </Bubble>

            {attachmentDisplay.images.length > 0 ? (
              <div data-bot-attachment-images className="flex flex-wrap items-start gap-2">
                {attachmentDisplay.images.map(({ attachment, src }) => (
                  <BotAttachmentImage
                    key={attachment.path}
                    attachment={attachment}
                    src={src}
                    multiple={attachmentDisplay.images.length > 1}
                    onOpenFile={onOpenAttachmentFile}
                  />
                ))}
              </div>
            ) : null}

            {attachmentDisplay.files.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {attachmentDisplay.files.map((att) => (
                  <BotAttachmentChip
                    key={att.path}
                    attachment={att}
                    target={resolveWorkspaceFileTarget(att.path, preferredCwds, projects, tasks)}
                    onOpenFile={onOpenAttachmentFile}
                  />
                ))}
              </div>
            ) : null}
          </ImageGalleryScope>

          {linkedTasks.length === 1 ? (
            <div className="w-full max-w-xl">
              <BotTaskCard task={linkedTasks[0]} compact navigation={navigation} />
            </div>
          ) : linkedTasks.length > 1 ? (
            <div className="w-full max-w-xl">
              <BotMergedTaskGroup tasks={linkedTasks} navigation={navigation} />
            </div>
          ) : null}

          <BotMessageActions
            align="start"
            messageId={item.id}
            text={item.content}
            timestamp={item.createdAt}
            reactions={item.reactions}
            reactionOpen={reactionOpen}
            onReactionOpenChange={setReactionOpen}
            hasSelection={hasSelection}
            onToggleReaction={onToggleReaction}
            onReply={() => onReply(item)}
          />
        </MessageContent>
      </Message>
    </MessageScrollerItem>
  )
})

function BotMergedTaskGroup({
  tasks,
  navigation
}: {
  tasks: readonly BotTask[]
  navigation: BotTaskNavigation
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const hasFailed = tasks.some((item) => item.status === 'failed')
  const allCompleted = tasks.every((item) => item.status === 'completed')
  const projects = [...new Set(tasks.map((item) => baseName(item.projectCwd)))].join(' · ')
  let totalAdded = 0
  let totalRemoved = 0
  for (const item of tasks) {
    if (item.mode !== 'write' || !item.latestReceipt) continue
    totalAdded += item.latestReceipt.totalAdded
    totalRemoved += item.latestReceipt.totalRemoved
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen} data-bot-merged-tasks>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          aria-expanded={open}
          data-bot-merged-tasks-trigger
          className={cn(
            'flex w-full min-w-0 items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors',
            'border-glass-card-border bg-glass-pane-background/70 hover:bg-accent/50 solid:border-border solid:bg-card/85 solid:hover:bg-accent/60'
          )}
        >
          {hasFailed ? (
            <XCircle className="size-3.5 shrink-0 text-destructive" />
          ) : (
            <CheckCircle2 className="size-3.5 shrink-0 text-success" />
          )}
          <span className="shrink-0 font-medium text-foreground">
            {allCompleted
              ? t('bot.mergedTasksCompleted', { count: tasks.length })
              : t('bot.mergedTasksSettled', { count: tasks.length })}
          </span>
          {projects ? (
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {projects}
            </span>
          ) : (
            <span className="flex-1" />
          )}
          {totalAdded > 0 || totalRemoved > 0 ? (
            <FileChangeCounts
              file={{ added: totalAdded, removed: totalRemoved, unknownOperations: 0 }}
              className="shrink-0 text-[11px]"
            />
          ) : null}
          <ChevronRight
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150',
              open && 'rotate-90'
            )}
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2">
        <div className="flex flex-col gap-2">
          {tasks.map((task) => (
            <BotTaskCard key={task.taskId} task={task} compact navigation={navigation} />
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function BotAttachmentImage({
  attachment,
  src,
  multiple,
  onOpenFile
}: {
  attachment: BotAttachmentItem
  src: string
  multiple: boolean
  onOpenFile: (cwd: string, relativePath: string) => void
}) {
  const t = useT()
  const gallery = useContext(ImageGalleryContext)
  const [previewSrc, setPreviewSrc] = useState<string | null>(null)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)

  if (failedSrc === src) {
    return (
      <BotAttachmentChip
        attachment={{ ...attachment, exists: false }}
        target={null}
        onOpenFile={onOpenFile}
      />
    )
  }

  const openPreview = (triggerEl: HTMLElement | null) => {
    if (gallery) gallery.open(src, triggerEl)
    else setPreviewSrc(src)
  }

  return (
    <>
      <ImageCopyContextMenu src={src}>
        <img
          src={src}
          data-bot-attachment-image={attachment.path}
          data-gallery-image-src={src}
          alt={attachment.name}
          title={attachment.name}
          loading="lazy"
          decoding="async"
          role="button"
          tabIndex={0}
          aria-label={attachment.name || t('composer.previewImage')}
          onClick={(event) => openPreview(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              openPreview(event.currentTarget)
            }
          }}
          onError={() => setFailedSrc(src)}
          className={cn(
            'block max-w-full cursor-zoom-in rounded-xl object-contain ring-1 ring-glass-card-border shadow-glass-bubble',
            'focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-ring focus-visible:outline-none',
            'solid:ring-border/60 solid:shadow-none',
            multiple ? 'max-h-72 sm:max-w-sm' : 'max-h-96 sm:max-w-lg'
          )}
        />
      </ImageCopyContextMenu>
      {!gallery && previewSrc ? <ImagePreview src={previewSrc} onClose={() => setPreviewSrc(null)} /> : null}
    </>
  )
}

function BotAttachmentChip({
  attachment,
  target,
  onOpenFile
}: {
  attachment: BotAttachmentItem
  target: { cwd: string; relativePath: string } | null
  onOpenFile: (cwd: string, relativePath: string) => void
}) {
  const t = useT()
  const missing = !attachment.exists
  const tooltipText = missing
    ? `${t('fileMention.missing')} · ${attachment.path}`
    : target
      ? `${t('turnChanges.openFile')} · ${attachment.path}`
      : `${t('file.openDefault')} · ${attachment.path}`

  const handleClick = async () => {
    if (missing) return
    if (target) {
      onOpenFile(target.cwd, target.relativePath)
      return
    }
    try {
      await api.openLocalFileExternally(attachment.path)
    } catch (error) {
      toast.error(t('turn.messageActionFailed'), { description: failureMessage(error) })
    }
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          data-bot-attachment={attachment.path}
          aria-disabled={missing || undefined}
          aria-label={attachment.name}
          onClick={() => void handleClick()}
          className="h-6 max-w-72 gap-1.5 rounded-lg px-2 text-xs font-normal aria-disabled:cursor-default aria-disabled:opacity-60"
        >
          <FileTypeIcon path={attachment.name} className="size-3.5 shrink-0" />
          <span className={cn('min-w-0 truncate font-medium', missing && 'text-muted-foreground line-through')}>
            {attachment.name}
          </span>
          {attachment.size !== undefined ? (
            <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">
              {formatPastedTextSize(attachment.size)}
            </span>
          ) : null}
          {!missing ? (
            <ArrowUpRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
          ) : null}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="max-w-md break-all">
        {tooltipText}
      </TooltipContent>
    </Tooltip>
  )
}

function BotBubbleReactions({
  messageId,
  tone,
  reactions,
  onSizeChange,
  onToggleReaction,
  onOpenPicker
}: {
  messageId: string
  tone: 'user' | 'assistant'
  reactions: readonly BotMessageReaction[] | undefined
  onSizeChange?: (size: { width: number; height: number } | null) => void
  onToggleReaction: (messageId: string, emoji: BotReactionEmoji) => void
  onOpenPicker?: () => void
}) {
  const t = useT()
  const pillRef = useRef<HTMLDivElement>(null)
  const lastSizeRef = useRef<{ width: number; height: number } | null>(null)
  const groups = useMemo(() => {
    if (!reactions?.length) return []
    const map = new Map<BotReactionEmoji, { emoji: BotReactionEmoji; count: number; userReacted: boolean; botReacted: boolean }>()
    for (const entry of reactions) {
      const existing = map.get(entry.emoji)
      if (existing) {
        existing.count += 1
        if (entry.actor === 'user') existing.userReacted = true
        if (entry.actor === 'bot') existing.botReacted = true
      } else {
        map.set(entry.emoji, {
          emoji: entry.emoji,
          count: 1,
          userReacted: entry.actor === 'user',
          botReacted: entry.actor === 'bot'
        })
      }
    }
    return [...map.values()]
  }, [reactions])

  useLayoutEffect(() => {
    if (!onSizeChange) return
    if (groups.length === 0) {
      if (lastSizeRef.current !== null) {
        lastSizeRef.current = null
        onSizeChange(null)
      }
      return
    }
    const el = pillRef.current
    if (!el) return
    const update = () => {
      const width = el.offsetWidth
      const height = el.offsetHeight
      const prev = lastSizeRef.current
      if (prev && prev.width === width && prev.height === height) return
      lastSizeRef.current = { width, height }
      onSizeChange({ width, height })
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [groups.length, reactions?.length, onSizeChange])

  if (groups.length === 0) return null

  const totalCount = reactions?.length ?? 0
  const visibleGroups = groups.slice(0, MAX_INLINE_REACTION_EMOJIS)
  const extraCount = totalCount - visibleGroups.length
  const hasOverflowEmojis = groups.length > MAX_INLINE_REACTION_EMOJIS

  return (
    <BubbleReactions
      ref={pillRef}
      side="bottom"
      align="end"
      data-bot-reactions
      className={cn(
        'right-3 translate-y-[58%] gap-0.5 border-transparent bg-[image:var(--glass-popover-sheen)] text-glass-prompt-foreground shadow-glass-bubble ring-0 has-[button]:h-6.5 has-[button]:min-w-7.5 has-[button]:px-1.5 has-[button]:py-0.5 solid:bg-none solid:shadow-none solid:ring-0',
        tone === 'assistant'
          ? 'bg-glass-button-background solid:bg-muted solid:text-foreground'
          : 'bg-glass-popover-background solid:bg-user-message-background solid:text-user-message-foreground'
      )}
    >
      {visibleGroups.map((group) => (
        <button
          key={group.emoji}
          type="button"
          data-bot-reaction-pill={group.emoji}
          data-user-reacted={group.userReacted ? '' : undefined}
          data-bot-reacted={group.botReacted ? '' : undefined}
          aria-pressed={group.userReacted}
          aria-label={t('bot.actions.toggleReaction', { emoji: group.emoji })}
          onClick={() => onToggleReaction(messageId, group.emoji)}
          className="inline-flex size-5.5 cursor-pointer items-center justify-center rounded-full text-sm leading-none transition-transform duration-150 hover:scale-115 hover:bg-foreground/8 active:scale-95 focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring focus-visible:outline-none motion-reduce:transition-none"
        >
          {group.emoji}
        </button>
      ))}
      {extraCount > 0 ? (
        hasOverflowEmojis && onOpenPicker ? (
          <button
            type="button"
            data-bot-reaction-overflow
            aria-label={t('bot.actions.react')}
            onClick={onOpenPicker}
            className="cursor-pointer rounded-full px-0.5 text-xs leading-none font-medium tabular-nums text-foreground/85 transition-colors hover:text-foreground focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring focus-visible:outline-none"
          >
            +{extraCount}
          </button>
        ) : (
          <span
            data-bot-reaction-count
            className="px-0.5 text-xs leading-none font-medium tabular-nums text-foreground/85"
          >
            +{extraCount}
          </span>
        )
      ) : null}
    </BubbleReactions>
  )
}

function BotMessageActions({
  messageId,
  text,
  timestamp,
  align,
  reactions,
  reactionOpen: controlledReactionOpen,
  onReactionOpenChange,
  hasSelection,
  onToggleReaction,
  onReply
}: {
  messageId: string
  text: string
  timestamp: number
  align: 'start' | 'end'
  reactions?: readonly BotMessageReaction[]
  reactionOpen?: boolean
  onReactionOpenChange?: (open: boolean) => void
  hasSelection: boolean
  onToggleReaction: (messageId: string, emoji: BotReactionEmoji) => void
  onReply: () => void
}) {
  const t = useT()
  const locale = useSettingsStore((state) => state.locale)
  const timestampFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        weekday: 'long',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
      }),
    [locale]
  )
  const fullTimestamp = timestampFormat.format(timestamp)
  const { copied, copy } = useCopyFeedback(text)
  const [menuOpen, setMenuOpen] = useState(false)
  const [uncontrolledReactionOpen, setUncontrolledReactionOpen] = useState(false)
  const reactionOpen = controlledReactionOpen ?? uncontrolledReactionOpen
  const setReactionOpen = onReactionOpenChange ?? setUncontrolledReactionOpen
  const userReactionSet = useMemo(() => {
    const set = new Set<BotReactionEmoji>()
    for (const entry of reactions ?? []) {
      if (entry.actor === 'user') set.add(entry.emoji)
    }
    return set
  }, [reactions])

  async function copyContent(format: 'markdown' | 'plain' = 'markdown'): Promise<void> {
    const content = format === 'plain' ? markdownToPlainText(text) : text
    try {
      await copy(content)
    } catch (error) {
      toast.error(t('turn.messageActionFailed'), { description: failureMessage(error) })
    }
  }

  const replyLabel = hasSelection ? t('bot.actions.quoteSelection') : t('bot.actions.quoteReply')

  const timeNode = (
    <Tooltip>
      <TooltipTrigger asChild>
        <time
          dateTime={new Date(timestamp).toISOString()}
          tabIndex={0}
          aria-label={fullTimestamp}
          className={cn(
            'rounded-sm text-xs tabular-nums outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-ring',
            align === 'start' ? 'ml-1.5' : 'mr-1.5'
          )}
        >
          {clock.format(timestamp)}
        </time>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="max-w-none whitespace-nowrap">
        {fullTimestamp}
      </TooltipContent>
    </Tooltip>
  )

  return (
    <div
      data-bot-message-actions={align}
      className={cn(
        'relative z-20 -mt-1 flex h-6 items-center gap-0.5 text-muted-foreground opacity-0 transition-opacity duration-150 motion-reduce:transition-none',
        align === 'end'
          ? 'justify-end group-hover/user-message:opacity-100 group-focus-within/user-message:opacity-100'
          : 'justify-start group-hover/bot-reply:opacity-100 group-focus-within/bot-reply:opacity-100',
        (menuOpen || reactionOpen || copied || hasSelection) && 'opacity-100'
      )}
    >
      {align === 'end' ? timeNode : null}

      <Popover open={reactionOpen} onOpenChange={setReactionOpen}>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                data-bot-react-trigger
                aria-label={t('bot.actions.react')}
              >
                <SmilePlus />
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {t('bot.actions.react')}
          </TooltipContent>
        </Tooltip>
        <PopoverContent
          side="top"
          align={align}
          sideOffset={6}
          data-bot-reaction-picker
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="w-auto flex-row items-center gap-0.5 rounded-full p-1"
        >
          {BOT_REACTION_EMOJIS.map((emoji) => {
            const active = userReactionSet.has(emoji)
            return (
              <button
                key={emoji}
                type="button"
                data-bot-reaction-option={emoji}
                aria-pressed={active}
                aria-label={t('bot.actions.toggleReaction', { emoji })}
                onClick={() => {
                  onToggleReaction(messageId, emoji)
                  setReactionOpen(false)
                }}
                className={cn(
                  'flex size-7 cursor-pointer items-center justify-center rounded-full text-base leading-none transition-transform duration-150 hover:scale-115 hover:bg-accent active:scale-95 focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring focus-visible:outline-none motion-reduce:transition-none',
                  active && 'bg-primary/15 ring-1 ring-primary/40'
                )}
              >
                {emoji}
              </button>
            )
          })}
        </PopoverContent>
      </Popover>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-bot-reply-button
            data-selection-active={hasSelection ? '' : undefined}
            aria-label={replyLabel}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onReply}
            className={cn(hasSelection && 'text-primary hover:text-primary')}
          >
            <Reply />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {replyLabel}
        </TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-bot-copy-button
            aria-label={t(copied ? 'common.copied' : 'common.copy')}
            disabled={!text}
            onClick={() => void copyContent()}
          >
            {copied ? <Check /> : <Copy />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {t(copied ? 'common.copied' : 'common.copy')}
        </TooltipContent>
      </Tooltip>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon-xs" aria-label={t('turn.moreActions')}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>{t('turn.moreActions')}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align={align} side="bottom">
          <DropdownMenuGroup>
            <DropdownMenuItem disabled={!text} onSelect={() => void copyContent('markdown')}>
              <Copy />
              {t('turn.copyMarkdown')}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!text} onSelect={() => void copyContent('plain')}>
              <Copy />
              {t('turn.copyPlainText')}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {align === 'start' ? timeNode : null}
    </div>
  )
}

function BotUserRow({
  item,
  rowRef,
  hasSelection,
  isHighlighted,
  onOpenAttachmentFile,
  onToggleReaction,
  onReply,
  onJumpToMessage
}: {
  item: Extract<BotTimelineItem, { kind: 'user' }>
  rowRef: (element: HTMLDivElement | null) => void
  hasSelection: boolean
  isHighlighted: boolean
  onOpenAttachmentFile?: (cwd: string, relativePath: string, line?: number | null) => void
  onToggleReaction: (messageId: string, emoji: BotReactionEmoji) => void
  onReply: (item: Extract<BotTimelineItem, { kind: 'user' | 'assistant' }>) => void
  onJumpToMessage: (targetId: string) => void
}) {
  const t = useT()
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const [reactionOpen, setReactionOpen] = useState(false)
  const [reactionPillSize, setReactionPillSize] = useState<{ width: number; height: number } | null>(null)
  const hasReactions = Boolean(item.reactions?.length)
  const cutoutStyle = hasReactions ? buildReactionCutoutMaskStyle(reactionPillSize) : undefined
  const images = (item.images ?? []).flatMap((image, i) => {
    const src = image.data && image.mimeType ? `data:${image.mimeType};base64,${image.data}` : null
    return src ? [{ key: i, src }] : []
  })
  const normalizedAttachments = (item.textAttachments ?? []).map((attachment) => ({
    ...attachment,
    byteSize: attachment.byteSize ?? utf8ByteLength(attachment.text)
  }))
  const inlineAttachments =
    normalizedAttachments.length > 0 && isInlinePastedTextAttachments(item.text, normalizedAttachments)
      ? normalizedAttachments
      : undefined
  const fileMentions = (item.fileMentions ?? []).filter((mention) => isFileMentionAt(item.text, mention))
  const hasInlineSegments = Boolean(inlineAttachments || fileMentions.length > 0)
  const inlineSegments = hasInlineSegments
    ? createInlinePastedTextDisplayMetadata(item.text, inlineAttachments ?? [], fileMentions).segments
    : undefined
  const legacyAttachments = hasInlineSegments ? [] : normalizedAttachments
  const projectMentions = item.projectMentions ?? []
  const issueMentions = item.issueMentions ?? []
  const mentionContext = useMemo(
    () => ({
      cwd: projectMentions[0] ?? null,
      sessionId: null,
      preferredCwds: projectMentions,
      onOpenWorkspaceFile: onOpenAttachmentFile
    }),
    [projectMentions, onOpenAttachmentFile]
  )
  const hasTextBubble =
    Boolean(item.replyTo) ||
    projectMentions.length > 0 ||
    issueMentions.length > 0 ||
    Boolean(inlineSegments?.length) ||
    legacyAttachments.length > 0 ||
    item.text.length > 0
  const copyText = legacyAttachments.length > 0 ? composePromptText(item.text, legacyAttachments) : item.text
  const cutoutRimNode =
    hasReactions && reactionPillSize && reactionPillSize.width > 0 ? (
      <span
        aria-hidden="true"
        style={{
          width: reactionPillSize.width + REACTION_CUTOUT_GAP * 2 + 2,
          height: reactionPillSize.height + REACTION_CUTOUT_GAP * 2 + 2,
          right: REACTION_RIGHT_OFFSET - REACTION_CUTOUT_GAP - 1,
          bottom: -(REACTION_OVERHANG_RATIO * reactionPillSize.height) - REACTION_CUTOUT_GAP - 1
        }}
        className="pointer-events-none absolute rounded-full ring-1 ring-inset ring-glass-card-border solid:hidden"
      />
    ) : null
  const userBubbleContent = hasTextBubble ? (
    <BubbleContent
      className={cn(
        'pointer-events-auto relative flex w-full max-w-full flex-col gap-1.5 border-0 px-3.5 py-2.5',
        images.length > 0 ? 'rounded-t-sm rounded-b-2xl' : 'rounded-2xl'
      )}
    >
      {item.replyTo ? (
        <button
          type="button"
          data-bot-reply-quote={item.replyTo.id}
          aria-label={t('bot.actions.jumpToQuoted')}
          onClick={() => onJumpToMessage(item.replyTo!.id)}
          className="flex w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-lg border-l-2 border-primary/70 bg-glass-button-background/70 px-2.5 py-1.5 text-left text-xs shadow-2xs ring-1 ring-glass-card-border transition-colors hover:bg-glass-button-hover-background/85 focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring focus-visible:outline-none motion-reduce:transition-none solid:bg-foreground/6 solid:shadow-none solid:ring-0 solid:hover:bg-foreground/10"
        >
          <span className="flex items-center gap-1.5 font-medium text-foreground">
            <span>
              {item.replyTo.kind === 'assistant'
                ? t('bot.composer.replyingToBot')
                : t('bot.composer.replyingToYou')}
            </span>
            {item.replyTo.partial ? (
              <span className="rounded-sm bg-primary/14 px-1 py-0.5 text-[10px] font-medium text-primary">
                {t('bot.composer.replyingToSelection')}
              </span>
            ) : null}
          </span>
          <span className="line-clamp-2 break-words text-muted-foreground">
            {item.replyTo.excerpt}
          </span>
        </button>
      ) : null}
      {projectMentions.length > 0 || issueMentions.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {projectMentions.map((cwd) => (
            <span
              key={`proj:${cwd}`}
              className="inline-flex h-5 max-w-60 items-center gap-1 rounded-md border border-glass-button-border bg-glass-button-background bg-[image:var(--glass-button-sheen)] px-1.5 text-xs font-medium text-glass-prompt-foreground shadow-glass-button solid:border-transparent solid:bg-secondary solid:bg-none solid:text-secondary-foreground solid:shadow-none"
            >
              <FolderKanban className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 truncate">@{baseName(cwd)}</span>
            </span>
          ))}
          {issueMentions.map((num) => (
            <IssueMentionChip key={`issue:${num}`} number={num} className="h-5 max-w-60" />
          ))}
        </div>
      ) : null}
      {inlineSegments ? (
        <FileMentionContext.Provider value={mentionContext}>
          <div className="whitespace-pre-wrap break-words">
            {inlineSegments.map((segment, index) =>
              segment.type === 'text' ? (
                <span key={index}>{renderTextWithIssueChips(segment.text)}</span>
              ) : segment.type === 'file' ? (
                <FileMentionChip key={index} path={segment.path} opensFile />
              ) : segment.type === 'attachment' ? (
                <PastedTextChip key={segment.attachment.id} attachment={segment.attachment} />
              ) : (
                <span key={index}>{segment.text}</span>
              )
            )}
          </div>
        </FileMentionContext.Provider>
      ) : (
        <>
          {legacyAttachments.map((attachment) => (
            <PastedTextPreview
              key={attachment.id}
              text={attachment.text}
              byteSize={attachment.byteSize}
              title={attachment.filename}
            >
              <Button
                type="button"
                variant="outline"
                className="h-auto w-full min-w-0 max-w-full justify-start gap-2 rounded-lg px-2.5 py-2 text-left font-normal whitespace-normal"
              >
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    <FileText data-icon="inline-start" />
                    <span>{attachment.filename ?? t('composer.pastedText')}</span>
                  </span>
                  <span className="line-clamp-3 max-h-15 block overflow-hidden whitespace-pre-wrap break-words text-xs text-muted-foreground">
                    {attachment.text}
                  </span>
                  <span className="mt-1 block text-[10px] text-muted-foreground">
                    UTF-8 {formatPastedTextSize(attachment.byteSize)}
                  </span>
                </span>
              </Button>
            </PastedTextPreview>
          ))}
          {item.text ? (
            <div className="whitespace-pre-wrap break-words">{renderTextWithIssueChips(item.text)}</div>
          ) : null}
        </>
      )}
      {cutoutRimNode}
    </BubbleContent>
  ) : null

  const imageSrcs = useMemo(() => images.map((img) => img.src), [images])
  const previewSrc = previewIndex !== null ? imageSrcs[previewIndex] ?? null : null
  const hasPairedMedia = images.length > 0 && hasTextBubble

  const textBubble = hasTextBubble ? (
    <Bubble
      align="end"
      data-bot-user-bubble
      data-bot-quotable
      className={cn(
        userBubbleSurface,
        hasPairedMedia && pairedUserBubbleWidthClass,
        '**:data-[slot=bubble-content]:bg-glass-popover-background **:data-[slot=bubble-content]:bg-[image:var(--glass-popover-sheen)] **:data-[slot=bubble-content]:text-glass-prompt-foreground **:data-[slot=bubble-content]:shadow-glass-bubble solid:**:data-[slot=bubble-content]:bg-user-message-background solid:**:data-[slot=bubble-content]:bg-none solid:**:data-[slot=bubble-content]:text-user-message-foreground solid:**:data-[slot=bubble-content]:shadow-none',
        hasReactions && 'mb-3.5'
      )}
    >
      <div
        data-bot-bubble-anchor
        style={hasReactions && reactionPillSize ? { minWidth: reactionPillSize.width + 24 } : undefined}
        className={cn(
          'relative max-w-full min-w-0 group-data-[align=end]/bubble:self-end',
          hasPairedMedia ? 'w-full' : 'w-fit',
          hasReactions && 'min-w-18'
        )}
      >
        {hasReactions ? (
          <div
            data-bot-bubble-cutout
            style={cutoutStyle}
            className="pointer-events-none box-content w-full p-7 -m-7"
          >
            {userBubbleContent}
          </div>
        ) : (
          userBubbleContent
        )}
        <BotBubbleReactions
          messageId={item.id}
          tone="user"
          reactions={item.reactions}
          onSizeChange={setReactionPillSize}
          onToggleReaction={onToggleReaction}
          onOpenPicker={() => setReactionOpen(true)}
        />
      </div>
    </Bubble>
  ) : null

  return (
    <MessageScrollerItem
      ref={rowRef}
      messageId={item.id}
      data-bot-row-id={item.id}
      data-bot-highlighted={isHighlighted ? '' : undefined}
      className={cn(
        unclippedItem,
        'rounded-xl transition-colors duration-300 motion-reduce:transition-none',
        isHighlighted && 'bg-primary/6 px-2 py-1.5 ring-2 ring-primary/40'
      )}
    >
      <Message align="end" className="group/user-message">
        <MessageContent className="w-fit max-w-9/10 gap-1.5">
          {hasPairedMedia ? (
            <UserMessageMediaStack>
              <UserMessageImages
                images={images}
                attachedToText
                captionLength={item.text.length}
                onSelect={setPreviewIndex}
                className="self-end"
              />
              {textBubble}
            </UserMessageMediaStack>
          ) : (
            <>
              {images.length > 0 ? (
                <Bubble
                  variant="ghost"
                  align="end"
                  className={cn('w-fit max-w-full', hasReactions && 'mb-3.5 min-w-18')}
                >
                  <UserMessageImages
                    images={images}
                    attachedToText={false}
                    onSelect={setPreviewIndex}
                  />
                  <BotBubbleReactions
                    messageId={item.id}
                    tone="user"
                    reactions={item.reactions}
                    onToggleReaction={onToggleReaction}
                    onOpenPicker={() => setReactionOpen(true)}
                  />
                </Bubble>
              ) : null}
              {textBubble}
            </>
          )}
          <BotMessageActions
            align="end"
            messageId={item.id}
            text={copyText}
            timestamp={item.createdAt}
            reactions={item.reactions}
            reactionOpen={reactionOpen}
            onReactionOpenChange={setReactionOpen}
            hasSelection={hasSelection}
            onToggleReaction={onToggleReaction}
            onReply={() => onReply(item)}
          />
          <ImagePreview
            src={previewSrc}
            images={imageSrcs}
            initialIndex={previewIndex ?? 0}
            onClose={() => setPreviewIndex(null)}
          />
        </MessageContent>
      </Message>
    </MessageScrollerItem>
  )
}
