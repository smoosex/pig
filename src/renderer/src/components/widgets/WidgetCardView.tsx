/**
 * Unified inline inline widget card renderer for project sessions and the Bot timeline.
 * Renders in-flight placeholders, sandboxed HTML/CSS/SVG/JS widgets, native inline forms, and actions.
 */
import { Component, memo, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, AlertTriangle, ArrowUpRight, Blocks, Check, CheckCircle2, Copy, CornerDownLeft, Info, LayoutGrid, Maximize2, Send, Wrench } from 'lucide-react'
import { toast } from 'sonner'
import { WIDGET_CARD_MARKER, formatWidgetMessage, type WidgetAction, type WidgetCardTone, type WidgetPendingCard, type WidgetSurface, type WidgetTurnCard } from '../../../../shared/widgets'
import { useT } from '../../hooks/useT'
import { failureMessage } from '../../lib/ipc-error'
import { cn } from '../../lib/utils'
import { copyWidgetText, fillWidgetPromptDraft, requestOpenSettings, sendWidgetReply } from '../../stores/widgets'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog'
import { WaitLine } from '../turn/WaitLine'
import { WidgetInlineForm } from './WidgetInlineForm'
import { WidgetSandboxFrame, type WidgetDraftState } from './WidgetSandboxFrame'

const barBase = 'flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2'
const cardSurface = 'rounded-xl border border-glass-card-border bg-glass-pane-background/70 bg-[image:var(--glass-popover-sheen)] px-3.5 py-3 text-glass-prompt-foreground shadow-glass-bubble solid:border-border solid:bg-card solid:bg-none solid:text-foreground solid:shadow-none'
const TONE_META: Record<WidgetCardTone, { border: string; icon: typeof Info; color: string }> = {
  default: { border: '', icon: LayoutGrid, color: 'text-primary' },
  info: { border: 'border-l-2 border-l-info', icon: Info, color: 'text-info' },
  success: { border: 'border-l-2 border-l-success', icon: CheckCircle2, color: 'text-success' },
  warning: { border: 'border-l-2 border-l-warning', icon: AlertTriangle, color: 'text-warning' }
}

interface WidgetCardProps { card: WidgetTurnCard; surface: WidgetSurface; sessionId?: string | null; animateIn?: boolean; className?: string }

function WidgetActionButton({ action, surface, sessionId, size = 'sm' }: { action: WidgetAction; surface: WidgetSurface; sessionId?: string | null; size?: 'xs' | 'sm' }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const variant = action.variant ?? (action.type === 'open_settings' ? 'secondary' : 'outline')
  const handleClick = () => {
    if (action.type === 'open_settings') requestOpenSettings({ section: action.section, ...(action.subtarget ? { subtarget: action.subtarget } : {}) })
    else if (action.type === 'copy_text') copyWidgetText(action.text, t('widget.copiedText'), t('common.copy'), () => { setCopied(true); window.setTimeout(() => setCopied(false), 1500) })
    else if (fillWidgetPromptDraft(surface, sessionId, action.text)) toast.success(t('widget.filledPrompt'))
  }
  return (
    <Button type="button" variant={variant} size={size} data-widget-action={action.type} onClick={handleClick}>
      {action.type === 'copy_text' ? (copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />) : action.type === 'fill_prompt' ? <CornerDownLeft data-icon="inline-start" /> : null}
      <span>{action.label}</span>
      {action.type === 'open_settings' ? <ArrowUpRight data-icon="inline-end" /> : null}
    </Button>
  )
}

class WidgetCardErrorBoundary extends Component<{ resetKey: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidUpdate(prev: { resetKey: string }) { if (prev.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false }) }
  render() { return this.state.failed ? null : this.props.children }
}

export const WidgetPendingCardView = memo(function WidgetPendingCardView({ card, className }: { card: WidgetPendingCard; className?: string }) {
  const t = useT()
  const stageHeight = card.kind === 'form' ? 132 : Math.max(148, Math.min(250, card.height ? Math.round(card.height * 0.7) : 176))
  return (
    <div data-widget-pending-card={card.id} aria-busy="true" className={cn(cardSurface, 'widget-reveal flex flex-col gap-2.5', className)}>
      <div className="flex items-start gap-2">
        <Blocks className="mt-0.5 size-4 shrink-0 text-primary motion-safe:animate-pulse" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-sm font-medium leading-snug text-foreground">{card.title || t('widget.generatingTitle')}</p>
            <Badge variant="secondary" className="gap-1.5 border-transparent bg-primary/12 text-primary">
              <span className="size-1.5 rounded-full bg-primary motion-safe:animate-pulse" aria-hidden="true" />{t('widget.generatingBadge')}
            </Badge>
          </div>
          {card.description ? <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{card.description}</p> : null}
        </div>
      </div>
      <div className="relative flex flex-col justify-between overflow-hidden rounded-lg border border-glass-card-border/75 bg-glass-button-background/30 p-3.5 solid:border-border/80 solid:bg-muted/35"
        style={{ minHeight: `${stageHeight}px`, backgroundImage: 'radial-gradient(circle, var(--dot-base) 1.2px, transparent 1.2px)', backgroundSize: '16px 16px' }}>
        <div aria-hidden="true" className="widget-sweep pointer-events-none absolute inset-0" style={{ background: 'linear-gradient(105deg, transparent 20%, color-mix(in srgb, var(--primary) 11%, transparent) 50%, transparent 80%)' }} />
        <div aria-hidden="true" className="relative flex flex-1 flex-col gap-2">
          <div className="widget-breathe h-2.5 w-32 rounded-full bg-muted-foreground/20" />
          <div className="widget-breathe flex-1 rounded-lg border border-border/55 bg-card/45" style={{ minHeight: '54px', animationDelay: '180ms' }} />
        </div>
        <div className="relative mt-3 flex items-center gap-2 text-xs text-muted-foreground"><WaitLine streaming phase="tool_ui" /></div>
      </div>
    </div>
  )
})

function WidgetCardBody({ card, surface, sessionId, animateIn, className }: WidgetCardProps) {
  const t = useT()
  const { spec } = card, tone = spec.tone ?? 'default', { border, icon: ToneIcon, color } = TONE_META[tone]
  const [expanded, setExpanded] = useState(false)
  const [widgetDraft, setWidgetDraft] = useState<WidgetDraftState | null>(null)
  const [widgetError, setWidgetError] = useState<string | null>(null)
  const [sending, setSending] = useState<'widget' | 'repair' | null>(null)
  const [sentBadge, setSentBadge] = useState(false)
  const formatLabels = { boolOn: t('widget.boolOn'), boolOff: t('widget.boolOff') }

  const sendReply = async (kind: 'widget' | 'repair', text: string, onSuccess: () => void) => {
    if (sending) return
    setSending(kind)
    try { if (await sendWidgetReply(surface, sessionId, text)) onSuccess(); else toast.error(t('widget.sessionUnavailable')) }
    catch (error) { toast.error(failureMessage(error)) } finally { setSending(null) }
  }

  const renderFrame = (isExpanded = false) => (
    <WidgetSandboxFrame title={spec.title} html={spec.html!} initialHeight={spec.height} expanded={isExpanded}
      onStateChange={(draft) => { setWidgetDraft(draft); if (draft) setSentBadge(false) }}
      onRuntimeError={(msg) => setWidgetError((prev) => prev ?? msg)} />
  )

  const widgetStateBar = widgetDraft ? (
    <div className={cn(barBase, 'border-glass-card-border/80 bg-glass-button-background/45 solid:border-border solid:bg-muted/50')}>
      <div className="min-w-0 flex-1 text-xs text-muted-foreground">
        {widgetDraft.summary ? <span className="line-clamp-2 text-foreground">{widgetDraft.summary}</span> : <span>{t('widget.widgetStateReady')}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button type="button" variant="ghost" size="xs" disabled={sending === 'widget'} onClick={() => { if (fillWidgetPromptDraft(surface, sessionId, formatWidgetMessage(spec.title, widgetDraft, formatLabels))) { toast.success(t('widget.filledPrompt')); setExpanded(false) } }}><CornerDownLeft data-icon="inline-start" />{t('widget.fillComposer')}</Button>
        <Button type="button" size="xs" disabled={sending === 'widget'} onClick={() => void sendReply('widget', formatWidgetMessage(spec.title, widgetDraft, formatLabels), () => { setSentBadge(true); setExpanded(false) })}><Send data-icon="inline-start" />{sending === 'widget' ? t('widget.submitting') : (spec.submitLabel ?? t('widget.sendSelection'))}</Button>
      </div>
    </div>
  ) : null

  const widgetErrorBar = widgetError ? (
    <div role="alert" className={cn(barBase, 'border-destructive/35 bg-destructive-background/70 text-xs text-destructive')}>
      <div className="flex min-w-0 flex-1 items-start gap-1.5"><AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /><span className="line-clamp-2 break-words">{widgetError}</span></div>
      <Button type="button" variant="outline" size="xs" disabled={sending === 'repair'} onClick={() => void sendReply('repair', `「${spec.title}」${t('widget.repairPromptPrefix')}\n${widgetError}`, () => setExpanded(false))}><Wrench data-icon="inline-start" />{sending === 'repair' ? t('widget.submitting') : t('widget.askAgentToFix')}</Button>
    </div>
  ) : null

  const actions = spec.actions ?? [], settingsActions = actions.filter((a) => a.type === 'open_settings')
  const headerAction = settingsActions.length === 1 ? settingsActions[0] : null
  const footerActions = headerAction ? actions.filter((a) => a !== headerAction) : actions
  const footerButtons = footerActions.length ? footerActions.map((a, i) => <WidgetActionButton key={`${a.type}:${i}`} action={a} surface={surface} sessionId={sessionId} />) : undefined

  return (
    <div data-widget-card={card.id} data-widget-tone={tone} className={cn(cardSurface, border, animateIn && 'widget-reveal', 'flex flex-col gap-2.5', className)}>
      <div className="flex items-start gap-2">
        <ToneIcon className={cn('mt-0.5 size-4 shrink-0', color)} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium leading-snug text-foreground">{spec.title}</p>
            {sentBadge ? <Badge variant="secondary" className="border-transparent bg-success-background text-success">{t('widget.sentBadge')}</Badge> : null}
          </div>
          {spec.description ? <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{spec.description}</p> : null}
        </div>
        {headerAction || spec.html ? (
          <div className={cn('flex shrink-0 items-center gap-1', !spec.html && !spec.fields?.length && !footerActions.length && 'self-center')}>
            {headerAction ? <WidgetActionButton action={headerAction} surface={surface} sessionId={sessionId} size="xs" /> : null}
            {spec.html ? <Button type="button" variant="ghost" size="icon-xs" aria-label={t('widget.expandWidget')} title={t('widget.expandWidget')} onClick={() => setExpanded(true)}><Maximize2 /></Button> : null}
          </div>
        ) : null}
      </div>
      {spec.html ? <div className="flex flex-col gap-2">{renderFrame()}{widgetErrorBar}{widgetStateBar}</div> : null}
      {spec.fields?.length ? <WidgetInlineForm title={spec.title} fields={spec.fields} submitLabel={spec.submitLabel} surface={surface} sessionId={sessionId} footerLeading={footerButtons} onSubmitted={() => setSentBadge(true)} />
        : footerButtons ? <div className="flex flex-wrap items-center gap-2 pt-0.5">{footerButtons}</div> : null}
      {spec.html && expanded ? (
        <Dialog open={expanded} onOpenChange={setExpanded}>
          <DialogContent className="flex max-h-[88vh] max-w-[calc(100%-2rem)] flex-col gap-3 sm:max-w-4xl">
            <DialogHeader className="shrink-0 pr-8">
              <DialogTitle>{spec.title}</DialogTitle>
              {spec.description ? <DialogDescription>{spec.description}</DialogDescription> : null}
            </DialogHeader>
            {renderFrame(true)}{widgetErrorBar}{widgetStateBar}
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}

export const WidgetCardView = memo(function WidgetCardView(props: WidgetCardProps) {
  if (props.card?.marker !== WIDGET_CARD_MARKER || !props.card.spec?.title) return null
  return <WidgetCardErrorBoundary resetKey={props.card.id}><WidgetCardBody {...props} /></WidgetCardErrorBoundary>
})

export const WidgetCardList = memo(function WidgetCardList({ cards, pendingCards, surface, sessionId, className }: {
  cards?: readonly WidgetTurnCard[]; pendingCards?: readonly WidgetPendingCard[]; surface: WidgetSurface; sessionId?: string | null; className?: string
}) {
  const initialIds = useRef<Set<string> | null>(null)
  initialIds.current ??= new Set(cards?.map((c) => c.id) ?? [])
  if (!cards?.length && !pendingCards?.length) return null
  return (
    <div data-widget-card-list className={cn('mt-2.5 mb-2 flex flex-col gap-2', className)}>
      {cards?.map((card) => <WidgetCardView key={card.id} card={card} surface={surface} sessionId={sessionId} animateIn={!initialIds.current!.has(card.id)} />)}
      {pendingCards?.map((pending) => <WidgetPendingCardView key={pending.id} card={pending} />)}
    </div>
  )
})
