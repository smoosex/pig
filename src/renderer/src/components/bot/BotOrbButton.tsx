/**
 * Top-left header entry button shared by Workspace and Bot mode to toggle Bot.
 * Encases the animated `bot-avatars` creature inside a 24px translucent glass orb shell
 * (matching `SurfaceStyleToggle` optics inside the 28px hit target) with priority status cues.
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BotAvatar, type BotAvatarFace, type BotAvatarState, type BotAvatarType } from 'bot-avatars'

import { DEFAULT_BOT_AVATAR, isBotTaskActive } from '../../../../shared/bot'
import { useT } from '../../hooks/useT'
import { useWindowActive } from '../../hooks/useWindowActive'
import { moodToAvatarVisual, type MoodAvatarPose } from '../../lib/persona-mood'
import { clearStageAnchor } from '../../lib/radial-reveal'
import { registerBotOrbAnchor, useBotStore } from '../../stores/bot'
import { usePersonaMoodStore } from '../../stores/persona-mood'
import { cn } from '../../lib/utils'
import { instantPress } from '../../lib/instant-press'
import { StageTooltip, TooltipContent } from '../ui/tooltip'
import { ShortcutKbd } from '../ShortcutKbd'
import { stageSwitcherPillActive, stageSwitcherPillBase, stageSwitcherPillInactive } from '../sidebar/sidebar-surface'

const IDLE_POSE: MoodAvatarPose = Object.freeze({})
const SETTLE_MS = 1_500

// `BotAvatar` runs a dependency-less `useLayoutEffect` that reads `clientWidth` and repaints the
// canvas on every render; isolating primitive props prevents unrelated UI updates from flushing layout.
const OrbAvatar = memo(function OrbAvatar({
  type,
  state,
  face,
  brightness,
  saturation,
  speed,
  restPose,
  paused
}: {
  type: BotAvatarType
  state: BotAvatarState
  face?: BotAvatarFace
  brightness?: number
  saturation?: number
  speed?: number
  restPose: MoodAvatarPose
  paused: boolean
}) {
  return (
    <BotAvatar
      type={type}
      size={16}
      state={state}
      face={face}
      brightness={brightness}
      saturation={saturation}
      speed={speed}
      paused={paused}
      pose={paused ? restPose : undefined}
      aria-hidden="true"
      className="pointer-events-none relative"
    />
  )
})

export const BotOrbButton = memo(function BotOrbButton({
  registerAnchor = true,
  active,
  inSwitcher = false,
  onSelect,
  className
}: {
  registerAnchor?: boolean
  active?: boolean
  inSwitcher?: boolean
  onSelect?: (originEl?: HTMLElement | null) => void
  className?: string
}) {
  const t = useT()

  const open = useBotStore((s) => s.open)
  const isActive = active ?? open
  const avatar = useBotStore((s) => s.state?.avatar ?? DEFAULT_BOT_AVATAR)
  const tasks = useBotStore((s) => s.tasks)
  const approvals = useBotStore((s) => s.approvals)
  const unreadCount = useBotStore((s) => s.unreadCount)
  const streaming = useBotStore((s) => s.streaming)
  const messagePeekOpen = useBotStore((s) => !s.open && s.peek !== null && s.peek.message.kind !== 'approval')
  const approvalPeekId = useBotStore((s) => (!s.open && s.peek?.message.kind === 'approval' ? s.peek.message.id : null))
  const openBot = useBotStore((s) => s.openBot)

  const moodActive = usePersonaMoodStore((s) => s.active)
  const mood = usePersonaMoodStore((s) => s.mood)
  const moodReaction = usePersonaMoodStore((s) => s.reaction)
  const moodNoticeOpen = usePersonaMoodStore((s) => s.notice !== null)

  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const [bouncing, setBouncing] = useState(false)
  const [moodMotion, setMoodMotion] = useState<'bounce' | 'settle' | null>(null)
  const [settling, setSettling] = useState(false)
  const [hovered, setHovered] = useState(false)
  const windowActive = useWindowActive()
  const prevUnreadRef = useRef(unreadCount)
  const prevMoodReactionIdRef = useRef<number | null>(moodReaction?.id ?? null)

  useEffect(() => {
    const grew = unreadCount > prevUnreadRef.current && !open
    prevUnreadRef.current = unreadCount
    if (!grew) return
    setBouncing(true)
    const timer = window.setTimeout(() => setBouncing(false), 360)
    return () => window.clearTimeout(timer)
  }, [unreadCount, open])

  useEffect(() => {
    const reactionId = moodReaction?.id ?? null
    if (reactionId === null || reactionId === prevMoodReactionIdRef.current) {
      prevMoodReactionIdRef.current = reactionId
      return
    }
    prevMoodReactionIdRef.current = reactionId
    const nextMotion =
      moodReaction!.kind === 'bright' || moodReaction!.kind === 'lively' ? 'bounce' : 'settle'
    setMoodMotion(nextMotion)
    const timer = window.setTimeout(() => setMoodMotion(null), nextMotion === 'bounce' ? 360 : 460)
    return () => window.clearTimeout(timer)
  }, [moodReaction])

  useLayoutEffect(() => {
    if (!registerAnchor) return
    const el = buttonRef.current
    registerBotOrbAnchor(el)
    return () => clearStageAnchor('bot', el)
  }, [registerAnchor])

  const activeCount = useMemo(() => tasks.filter((item) => isBotTaskActive(item.status)).length, [tasks])
  const failedCount = useMemo(() => tasks.filter((item) => item.status === 'failed' && item.delivery.state !== 'delivered').length, [tasks])
  const approvalCount = approvals.length

  const statusKind: 'approval' | 'attention' | 'running' | 'unread' | 'idle' =
    approvalCount > 0 ? 'approval'
      : failedCount > 0 ? 'attention'
        : activeCount > 0 ? 'running'
          : unreadCount > 0 && !open ? 'unread'
            : 'idle'

  const isWorking = statusKind === 'running' || streaming
  const moodVisual = useMemo(
    () => (moodActive && mood ? moodToAvatarVisual(mood, { working: isWorking, reaction: moodReaction?.kind ?? null }) : null),
    [moodActive, mood, isWorking, moodReaction?.kind]
  )
  const avatarState: BotAvatarState = moodVisual ? moodVisual.state : isWorking ? 'working' : 'default'
  const moodTone = moodVisual?.tone ?? 'neutral'
  const moodAwake = Boolean(moodReaction) || moodNoticeOpen
  const liveDemand = registerAnchor && (avatarState === 'working' || hovered || bouncing || messagePeekOpen || moodAwake)
  const prevLiveDemandRef = useRef(liveDemand)
  const prevApprovalPeekRef = useRef(approvalPeekId)
  const settleTimerRef = useRef<number | null>(null)
  const startingSettle =
    registerAnchor &&
    ((prevLiveDemandRef.current && !liveDemand) ||
      (approvalPeekId !== null && approvalPeekId !== prevApprovalPeekRef.current))

  useEffect(() => {
    // Hidden/collapsing surface instances keep mounted; drop hover & settle timers immediately so
    // a delayed pointerleave on display:none cannot arm a background settle window for the next entry.
    if (!registerAnchor) {
      prevLiveDemandRef.current = false
      prevApprovalPeekRef.current = approvalPeekId
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current)
        settleTimerRef.current = null
      }
      setHovered(false)
      setSettling(false)
      return
    }
    const shouldStart =
      (prevLiveDemandRef.current && !liveDemand) ||
      (approvalPeekId !== null && approvalPeekId !== prevApprovalPeekRef.current)
    prevLiveDemandRef.current = liveDemand
    prevApprovalPeekRef.current = approvalPeekId
    if (liveDemand) {
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current)
        settleTimerRef.current = null
      }
      setSettling(false)
      return
    }
    if (!shouldStart) return
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current)
    setSettling(true)
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null
      setSettling(false)
    }, SETTLE_MS)
  }, [registerAnchor, liveDemand, approvalPeekId])

  useEffect(() => () => {
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current)
  }, [])

  // Idle 2D fabric canvas runs at 60–120fps and forces full glass window recompositing;
  // pause at rest and on window blur, keeping it alive across peek popups + landing settle,
  // and pass `IDLE_POSE` while paused so it never freezes mid-hop or mid-blink.
  const avatarPaused = !registerAnchor || !windowActive || (!liveDemand && !settling && !startingSettle)

  const ariaLabel =
    approvalCount > 0 ? t('bot.orbAriaApproval', { count: approvalCount })
      : failedCount > 0 ? t('bot.orbAriaAttention', { count: failedCount })
        : activeCount > 0 ? t('bot.orbAriaRunning', { count: activeCount })
          : unreadCount > 0 && !open ? t('bot.orbAriaUnread', { count: unreadCount })
            : t('bot.orbAriaIdle')

  const tooltipTitle = t('app.stageBot')
  const tooltipStatus =
    approvalCount > 0 ? t('bot.statusApproval', { count: approvalCount })
      : failedCount > 0 ? t('bot.tasksFailed', { count: failedCount })
        : activeCount > 0 ? t('bot.tasksButton', { count: activeCount })
          : null

  const showBadge = statusKind === 'approval' || statusKind === 'attention' || statusKind === 'unread'
  const handleSelect = () => {
    if (isActive) return
    if (onSelect) onSelect(buttonRef.current)
    else openBot(buttonRef.current)
  }

  return (
    <StageTooltip
      active={registerAnchor}
      content={
        <TooltipContent side="bottom" align="start">
          <span>{tooltipTitle}</span>
          {tooltipStatus ? <span className="ml-1.5 opacity-75">· {tooltipStatus}</span> : null}
          <span className="ml-1.5 inline-flex"><ShortcutKbd action="bot.toggle" /></span>
        </TooltipContent>
      }
    >
      <button
        ref={buttonRef}
        type="button"
        data-stage-button="bot"
        data-stage-active={isActive ? '' : undefined}
        data-bot-orb-button
        data-bot-mood-tone={moodTone}
        aria-expanded={open}
        aria-pressed={isActive}
        aria-current={isActive ? 'page' : undefined}
        aria-label={ariaLabel}
        {...(isActive ? {} : instantPress(handleSelect))}
        onPointerEnter={() => { if (registerAnchor) setHovered(true) }}
        onPointerLeave={() => setHovered(false)}
        className={cn(
          inSwitcher
            ? [
                stageSwitcherPillBase,
                'group',
                isActive ? stageSwitcherPillActive : stageSwitcherPillInactive
              ]
            : [
                'no-drag group relative inline-flex size-7 shrink-0 items-center justify-center rounded-full outline-none transition-transform duration-150 focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring motion-reduce:transition-none',
                isActive ? 'cursor-default' : 'cursor-pointer hover:scale-105 active:scale-95'
              ],
          (bouncing || moodMotion === 'bounce') && 'bot-orb-bounce motion-reduce:animate-none',
          !bouncing && moodMotion === 'settle' && 'bot-orb-settle motion-reduce:animate-none',
          className
        )}
      >
        {/* Soft ambient glow radiating behind the crystal orb for priority status and mood cues */}
        <span
          aria-hidden="true"
          data-bot-orb-aura={statusKind}
          className={cn(
            'pointer-events-none absolute inset-0 rounded-full transition-[background-color,box-shadow] duration-300 motion-reduce:transition-none',
            statusKind === 'approval' && 'bg-warning/16 shadow-[0_0_10px_2px_color-mix(in_srgb,var(--warning)_38%,transparent)] bot-orb-pulse motion-reduce:animate-none',
            statusKind === 'attention' && 'bg-destructive/14 shadow-[0_0_9px_1px_color-mix(in_srgb,var(--destructive)_36%,transparent)]',
            statusKind === 'unread' && 'bg-bot-orb-glow/40 shadow-[0_0_10px_var(--bot-orb-glow)]',
            statusKind === 'idle' && (
              (moodTone === 'warm' || moodTone === 'lively') && (moodAwake || moodTone === 'warm')
                ? 'bg-primary/14 shadow-[0_0_10px_color-mix(in_srgb,var(--primary)_36%,transparent)]'
                : (moodTone === 'subdued' || moodTone === 'tired') && moodAwake
                  ? 'bg-muted-foreground/14 shadow-[0_0_9px_color-mix(in_srgb,var(--muted-foreground)_28%,transparent)]'
                  : !isActive && 'group-hover:bg-bot-orb-glow/40 group-hover:shadow-[0_0_10px_var(--bot-orb-glow)]'
            )
          )}
        />
        {!inSwitcher ? (
          /* Translucent 24px crystal glass orb base matching SurfaceStyleToggle (Glass only) */
          <span
            aria-hidden="true"
            data-bot-orb-shell
            className="pointer-events-none absolute inset-0.5 rounded-full bg-glass-orb-background shadow-glass-orb solid:hidden"
          />
        ) : null}
        {/* Animated Bot avatar (16px body, 24px overscan canvas) seated inside the orb/pill */}
        <OrbAvatar
          type={avatar}
          state={avatarState}
          face={moodVisual?.face}
          brightness={moodVisual?.brightness}
          saturation={moodVisual?.saturation}
          speed={moodVisual?.speed}
          restPose={moodVisual?.restPose ?? IDLE_POSE}
          paused={avatarPaused}
        />
        {!inSwitcher ? (
          /* Curved top glass lens reflection sweeping over the avatar (Glass only) */
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0.5 rounded-full bg-[image:var(--glass-orb-sheen)] solid:hidden"
          />
        ) : null}
        {/* Corner status micro-dot for actionable/unread cues only; running is already expressed by the hopping avatar */}
        {showBadge ? (
          <span
            aria-hidden="true"
            data-bot-orb-badge={statusKind}
            className={cn(
              'pointer-events-none absolute right-0.5 bottom-0.5 size-1.5 rounded-full bg-[image:var(--glass-badge-sheen)] solid:bg-none solid:ring-1 solid:ring-background solid:shadow-none',
              statusKind === 'approval' && 'bg-warning shadow-[0_0_6px_color-mix(in_srgb,var(--warning)_65%,transparent)]',
              statusKind === 'attention' && 'bg-destructive shadow-[0_0_6px_color-mix(in_srgb,var(--destructive)_60%,transparent)]',
              statusKind === 'unread' && 'bg-primary shadow-[0_0_6px_color-mix(in_srgb,var(--primary)_55%,transparent)]'
            )}
          />
        ) : null}
      </button>
    </StageTooltip>
  )
})
