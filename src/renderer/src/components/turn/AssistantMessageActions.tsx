/** Reply toolbar: regenerating resends the turn's prompt in place, forking keeps the whole turn. */
import { useMemo, useState } from 'react'
import { Bookmark, Check, Copy, GitFork, MoreHorizontal, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import type { Turn } from '../../chat/turns'
import { useCopyFeedback } from '../../hooks/useCopyFeedback'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { failureMessage } from '../../lib/ipc-error'
import { markdownToPlainText } from '../../lib/markdown-plain-text'
import { useSessionsStore } from '../../stores/sessions'
import { useSettingsStore } from '../../stores/settings'
import { useBookmarksStore } from '../../stores/bookmarks'
import { replyBookmarkId } from '../../../../shared/bookmarks'
import { Button } from '../ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { TurnSubagentUsage } from '../subagents/TurnSubagentUsage'
import { UsagePopover } from './UsagePopover'

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })

export function answerText(turn: Turn): string {
  return turn.answer.flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n\n').trim()
}

export function AssistantMessageActions({
  turn, sessionId, bookmarkSessionId, tps, sessionActions = true, onFork, forkDisabled = false
}: {
  turn: Turn
  sessionId?: string
  /** Enables reply bookmarks independently from Pi-only `sessionActions` (retry/fork). */
  bookmarkSessionId?: string
  tps: string | null
  sessionActions?: boolean
  /** Custom fork callback for non-Pi conversations (e.g. external CLI agents with ACP `session/fork`). */
  onFork?: () => Promise<void>
  forkDisabled?: boolean
}) {
  const t = useT()
  const locale = useSettingsStore((state) => state.locale)
  const timestampFormat = useMemo(() => new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }), [locale])
  const text = answerText(turn)
  const { copied, copy } = useCopyFeedback(text)
  const [menuOpen, setMenuOpen] = useState(false)
  const [usageOpen, setUsageOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const busy = useSessionsStore((state) => {
    const runtime = sessionId ? state.runtime[sessionId] : undefined
    return Boolean(runtime?.isStreaming || runtime?.bashExecution || runtime?.isNavigatingBranch)
  })
  const persisted = Boolean(sessionId && turn.id && !turn.id.startsWith('live:') && turn.lastEntryId)
  const effectiveBookmarkSession = bookmarkSessionId ?? (sessionActions ? sessionId : undefined)
  const bookmarkId = effectiveBookmarkSession && turn.replyEntryId ? replyBookmarkId(effectiveBookmarkSession, turn.replyEntryId) : ''
  const bookmarked = useBookmarksStore(state => Boolean(bookmarkId) && state.items.some(item => item.id === bookmarkId))
  const bookmarkPending = useBookmarksStore(state => Boolean(bookmarkId && state.pending[bookmarkId]))
  const bookmarksReady = useBookmarksStore(state => state.ready)
  const canBookmark = Boolean(
    effectiveBookmarkSession &&
    turn.replyEntryId &&
    (sessionActions ? persisted : Boolean(turn.lastEntryId)) &&
    (turn.answer.length > 0 || Boolean(turn.errorMessage)) &&
    bookmarksReady &&
    !bookmarkPending
  )
  const canChange = persisted && !busy && !pending

  async function toggleBookmark(): Promise<void> {
    if (!effectiveBookmarkSession || !turn.replyEntryId) return
    const targetTurnId = sessionActions ? turn.id : turn.replyEntryId
    if (!targetTurnId) return
    try {
      const store = useBookmarksStore.getState()
      if (bookmarked) await store.remove(bookmarkId)
      else await store.add(effectiveBookmarkSession, targetTurnId, turn.replyEntryId,
        useSessionsStore.getState().openTabs.find(tab => tab.id === effectiveBookmarkSession)?.title ?? '')
    } catch (error) {
      toast.error(t('bookmarks.failed'), { description: failureMessage(error) })
    }
  }
  const canRegenerate = canChange && Boolean(turn.user)
  const fullTimestamp = timestampFormat.format(turn.endedAt)

  async function copyAnswer(format: 'markdown' | 'plain' = 'markdown'): Promise<void> {
    try {
      await copy(format === 'plain' ? markdownToPlainText(text) : text)
    } catch (error) {
      toast.error(t('turn.messageActionFailed'), {
        description: error instanceof Error ? error.message : String(error)
      })
    }
  }

  async function change(action: 'retry' | 'fork'): Promise<void> {
    if (!sessionId || !turn.id || !turn.lastEntryId || !canChange) return
    setPending(true)
    try {
      const store = useSessionsStore.getState()
      if (action === 'fork') await store.forkSession(sessionId, turn.lastEntryId, 'at')
      else await store.retryUserMessage(sessionId, turn.id)
    } catch (error) {
      toast.error(t(action === 'fork' ? 'turn.forkFailed' : 'turn.messageActionFailed'), {
        description: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setPending(false)
    }
  }

  async function forkExternal(): Promise<void> {
    if (!onFork || forkDisabled || pending || !turn.replyEntryId) return
    setPending(true)
    try {
      await onFork()
    } catch (error) {
      toast.error(t('turn.forkFailed'), { description: failureMessage(error) })
    } finally {
      setPending(false)
    }
  }

  return (
    <div
      data-slot="assistant-message-actions"
      className={cn(
        'flex min-w-0 flex-wrap items-center gap-0.5 opacity-0 transition-opacity group-hover/agent-reply:opacity-100 group-focus-within/agent-reply:opacity-100',
        (menuOpen || usageOpen || bookmarked) && 'opacity-100'
      )}
    >
      {effectiveBookmarkSession ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" aria-pressed={bookmarked}
              aria-label={t(bookmarked ? 'bookmarks.remove' : 'bookmarks.add')}
              disabled={!canBookmark}
              className={cn(bookmarked && 'text-foreground')}
              onClick={() => void toggleBookmark()}>
              <Bookmark className={cn(bookmarked && 'fill-current')} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>{t(bookmarked ? 'bookmarks.remove' : 'bookmarks.add')}</TooltipContent>
        </Tooltip>
      ) : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button type="button" variant="ghost" size="icon-xs"
            aria-label={t(copied ? 'common.copied' : 'common.copy')}
            disabled={!text} onClick={() => void copyAnswer()}>
            {copied ? <Check /> : <Copy />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {t(copied ? 'common.copied' : 'common.copy')}
        </TooltipContent>
      </Tooltip>
      {sessionActions ? (
        <Tooltip>
          <TooltipTrigger asChild>
            {/* aria-disabled instead of disabled: the tooltip has to explain a prompt-less turn. */}
            <Button type="button" variant="ghost" size="icon-xs"
              aria-label={t('turn.retryMessage')} aria-disabled={!canRegenerate}
              className="aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
              onClick={() => { if (canRegenerate) void change('retry') }}>
              <RotateCcw />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {t(turn.user ? 'turn.retryMessage' : 'turn.regenerateNoPrompt')}
          </TooltipContent>
        </Tooltip>
      ) : null}
      <UsagePopover usage={turn.usage} tps={tps} open={usageOpen} onOpenChange={setUsageOpen}>
        {sessionId && turn.id && turn.usage ? <TurnSubagentUsage sessionId={sessionId} turnId={turn.id} usage={turn.usage} /> : null}
      </UsagePopover>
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
        <DropdownMenuContent align="end" side="bottom">
          <DropdownMenuGroup>
            <DropdownMenuItem disabled={!text} onSelect={() => void copyAnswer('markdown')}>
              <Copy />
              {t('turn.copyMarkdown')}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!text} onSelect={() => void copyAnswer('plain')}>
              <Copy />
              {t('turn.copyPlainText')}
            </DropdownMenuItem>
            {sessionActions ? (
              <DropdownMenuItem disabled={!canChange} onSelect={() => void change('fork')}>
                <GitFork />
                {t('turn.createFork')}
              </DropdownMenuItem>
            ) : onFork ? (
              <DropdownMenuItem disabled={forkDisabled || pending || !turn.replyEntryId} onSelect={() => void forkExternal()}>
                <GitFork />
                {t('turn.createFork')}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {turn.endedAt > 0 ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <time
              dateTime={new Date(turn.endedAt).toISOString()}
              tabIndex={0}
              aria-label={fullTimestamp}
              className="ml-1.5 whitespace-nowrap rounded-sm text-xs tabular-nums outline-none focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-ring"
            >
              {clock.format(turn.endedAt)}
            </time>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4} className="max-w-none whitespace-nowrap">
            {fullTimestamp}
          </TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  )
}
