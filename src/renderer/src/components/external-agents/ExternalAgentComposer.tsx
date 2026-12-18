/**
 * Capability-driven composer for external CLI agents (`agy` and future providers).
 * Shares Pig's native Tiptap composer kernel (inline file & skill chips, long-paste folding,
 * workspace & OS drag-and-drop, image attachments, `composer.focus` shortcut, per-tab drafts) while
 * rendering only the provider's live `configOptions` / `commands` / `usage` toolbar controls.
 */
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { EditorContent, type JSONContent } from '@tiptap/react'
import { ArrowUp, Check, ChevronDown, FoldVertical, LoaderCircle, RotateCw, Shield, ShieldOff, SlidersHorizontal } from 'lucide-react'
import { toast } from 'sonner'
import { EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE } from '../../../../shared/external-agents'
import { createInlinePastedTextDisplayMetadata, type PastedTextDisplayMetadata } from '../../../../shared/pasted-text'
import type {
  ExternalAgentCapabilities as Capabilities,
  ExternalAgentCommand,
  ExternalAgentConfigCategory,
  ExternalAgentConfigChoice,
  ExternalAgentConfigOption,
  ExternalAgentPromptImage,
  ExternalAgentPromptPayload,
  ExternalAgentProviderId,
  ExternalAgentQueuedItem,
  ExternalAgentUsage,
  FollowUpAction,
  PromptStreamingBehavior,
  SlashCommand
} from '../../ipc/api'
import { useModelNavigation } from '../../hooks/useModelNavigation'
import { useT } from '../../hooks/useT'
import { formatTokens } from '../../lib/format'
import { failureMessage } from '../../lib/ipc-error'
import { matchesShortcut } from '../../lib/shortcuts'
import { cn, popoverTightScroll } from '../../lib/utils'
import { useExternalAgentsStore } from '../../stores/external-agents'
import { useSettingsStore } from '../../stores/settings'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { SearchInput } from '../ui/search-input'
import { InputGroupButton } from '../ui/input-group'
import { Popover, PopoverAnchor, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from '../ui/popover'
import { Progress } from '../ui/progress'
import { Separator } from '../ui/separator'
import { SmoothHoverHighlight } from '../ui/smooth-hover-highlight'
import { Textarea } from '../ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { FileMentionContext } from '../FileMentionChip'
import { QueuedMessagesBar } from '../FollowUpQueue'
import { ImagePreview } from '../ImagePreview'
import { useWorkspaceVisible } from '../WorkspaceLayout'
import { ComposerDropHint } from '../composer/ComposerDropHint'
import { ComposerImages } from '../composer/ComposerImages'
import { ComposerControls, composerEditorClass, ComposerSurface, composerTextLayout } from '../composer/ComposerSurface'
import { ContextMeter } from '../composer/ContextUsageButton'
import { trimComposer } from '../composer/document'
import { activeFileDrag, classifyComposerDrag, type ComposerDragKind } from '../composer/file-drag'
import { MentionSuggestions } from '../composer/MentionSuggestions'
import { inferModelBrandProvider, ModelBrandIcon } from '../composer/ModelBrandIcon'
import { SlashSuggestions } from '../composer/SlashSuggestions'
import { SteerHint } from '../composer/SteerHint'
import { useComposerEditor } from '../composer/useComposerEditor'
import { useComposerImages } from '../composer/useComposerImages'
import { useFileMentions } from '../composer/useFileMentions'
import { useSlashCommands } from '../composer/useSlashCommands'
import { SteppedLevelSlider } from '../settings/ModelThinkingPicker'
import { ExternalAgentIcon } from './ExternalAgentIcon'

const NOOP_PASTE_IMAGES = async () => {}
const EMPTY_QUEUE_ITEMS: ExternalAgentQueuedItem[] = []

const CATEGORY_ORDER: Record<ExternalAgentConfigCategory, number> = {
  model: 0,
  thought_level: 1,
  mode: 2,
  other: 3
}

const toolbarBtn =
  "h-6 rounded-full px-2 text-xs font-light [&_svg:not([class*='size-'])]:size-3"

function ConfigOptionIcon({ category, skipPermissions }: { category: ExternalAgentConfigCategory; skipPermissions?: boolean }) {
  switch (category) {
    case 'mode': return skipPermissions ? <ShieldOff data-icon="inline-start" /> : <Shield data-icon="inline-start" />
    default: return <SlidersHorizontal data-icon="inline-start" />
  }
}

/** Combined model list + bottom stepped thinking bar matching Pig's `ModelThinkingPicker`. */
function ExternalModelThinkingPicker({
  provider,
  modelOption,
  thoughtOption,
  disabled,
  onSelect
}: {
  provider: ExternalAgentProviderId
  modelOption: ExternalAgentConfigOption
  thoughtOption?: ExternalAgentConfigOption
  disabled: boolean
  onSelect: (configId: string, value: string) => Promise<void>
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)

  const currentModel = modelOption.options.find((item) => item.value === modelOption.currentValue)
  const modelLabel = currentModel?.name ?? modelOption.currentValue ?? modelOption.name
  const currentThought = thoughtOption?.options.find((item) => item.value === thoughtOption.currentValue)
  const thoughtLabel = currentThought?.name ?? thoughtOption?.currentValue ?? null
  const brandProvider = inferModelBrandProvider(`${modelLabel} ${modelOption.currentValue}`, provider)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return modelOption.options
    return modelOption.options.filter((item) =>
      `${item.name} ${item.value} ${item.description ?? ''}`.toLowerCase().includes(q)
    )
  }, [modelOption.options, query])

  const selectValue = (configId: string, currentValue: string, nextValue: string) => {
    if (nextValue === currentValue || busy) return
    setBusy(true)
    void onSelect(configId, nextValue)
      .catch((error: unknown) => toast.error(failureMessage(error)))
      .finally(() => setBusy(false))
  }

  const pickModel = (choice: ExternalAgentConfigChoice) => {
    selectValue(modelOption.id, modelOption.currentValue, choice.value)
  }

  const navigation = useModelNavigation(disabled || busy ? [] : filtered, open, pickModel)
  const thoughtItems = useMemo(
    () => (thoughtOption?.options ?? []).map((item) => ({ value: item.value, label: item.name })),
    [thoughtOption?.options]
  )

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setQuery('')
      }}
    >
      <PopoverTrigger asChild>
        <InputGroupButton
          size="xs"
          variant="ghost"
          disabled={disabled || busy || modelOption.options.length === 0}
          className={cn(toolbarBtn, 'max-w-60 gap-1.5 text-muted-foreground hover:text-foreground')}
          title={currentModel?.description || modelOption.name}
        >
          <ModelBrandIcon provider={brandProvider} />
          <span className="truncate">{modelLabel}</span>
          {thoughtLabel ? (
            <span className="shrink-0 text-muted-foreground/75">{thoughtLabel}</span>
          ) : null}
        </InputGroupButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        collisionPadding={8}
        className="max-h-[min(28rem,var(--radix-popover-content-available-height))] w-80 gap-1 p-1.5"
        onCloseAutoFocus={(event) => event.preventDefault()}
        onKeyDown={navigation.onKeyDown}
      >
        {modelOption.options.length > 4 ? (
          <div className="flex shrink-0 items-center">
            <SearchInput
              autoFocus
              containerClassName="flex-1"
              aria-label={t('model.search')}
              value={query}
              disabled={disabled || busy}
              placeholder={t('model.search')}
              className="h-7 md:text-xs"
              onChange={(event) => setQuery(event.target.value)}
              onClear={() => setQuery('')}
            />
          </div>
        ) : null}
        <div className={cn('min-h-0 flex-1 overflow-y-auto', popoverTightScroll)}>
          <SmoothHoverHighlight activeKey={navigation.index} highlightClassName="bg-glass-prompt-foreground/8 solid:bg-accent">
            {filtered.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                {modelOption.options.length === 0 ? t('model.empty') : t('model.noMatch')}
              </p>
            ) : (
              filtered.map((choice, index) => {
                const choiceBrand = inferModelBrandProvider(`${choice.name} ${choice.value}`, provider)
                const selected = choice.value === modelOption.currentValue
                return (
                  <Button
                    key={choice.value}
                    type="button"
                    variant="ghost"
                    disabled={disabled || busy}
                    data-hover-highlight-row
                    data-hover-highlight-active={navigation.index === index ? '' : undefined}
                    ref={navigation.index === index ? navigation.activeRef : undefined}
                    className="relative h-auto w-full justify-start gap-2 px-2 py-2 text-left font-normal hover:bg-transparent! hover:text-glass-prompt-foreground! solid:hover:text-accent-foreground!"
                    onPointerMove={() => navigation.hover(index)}
                    onClick={() => pickModel(choice)}
                  >
                    <span className="shrink-0 text-muted-foreground [&_svg]:size-3.5">
                      <ModelBrandIcon provider={choiceBrand} />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-xs">{choice.name}</span>
                      {choice.description ? (
                        <span className="truncate text-xs text-muted-foreground">{choice.description}</span>
                      ) : null}
                    </span>
                    {selected ? <Check className="size-3.5 shrink-0" /> : null}
                  </Button>
                )
              })
            )}
          </SmoothHoverHighlight>
        </div>
        {thoughtOption && thoughtItems.length > 0 ? (
          <>
            <Separator className="my-0.5 shrink-0" />
            <div className="flex shrink-0 items-center justify-between gap-2 px-1 py-0.5">
              <span className="shrink-0 text-xs text-muted-foreground">{t('model.thinking')}</span>
              <SteppedLevelSlider
                items={thoughtItems}
                value={thoughtOption.currentValue || null}
                disabled={disabled || busy}
                onChange={(next) => selectValue(thoughtOption.id, thoughtOption.currentValue, next)}
              />
            </div>
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

function ConfigOptionPicker({
  option,
  disabled,
  onSelect
}: {
  option: ExternalAgentConfigOption
  disabled: boolean
  onSelect: (value: string) => Promise<void>
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const isSkipActive = option.category === 'mode' && option.currentValue === EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE
  const current = option.options.find((item) => item.value === option.currentValue)
  const label = isSkipActive
    ? t('externalAgents.skipPermissions')
    : (current?.name ?? option.currentValue ?? option.name)
  const triggerTitle = isSkipActive
    ? t('externalAgents.skipPermissionsDesc')
    : (current?.description || option.name)

  const handleChange = (value: string) => {
    if (value === option.currentValue || busy) return
    setBusy(true)
    void onSelect(value)
      .catch((error: unknown) => toast.error(failureMessage(error)))
      .finally(() => setBusy(false))
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <InputGroupButton
          size="xs"
          variant="ghost"
          disabled={disabled || busy || option.options.length === 0}
          className={cn(
            toolbarBtn,
            'max-w-44 gap-1',
            isSkipActive
              ? 'text-warning hover:text-warning'
              : 'text-muted-foreground hover:text-foreground'
          )}
          title={triggerTitle}
        >
          {busy ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <ConfigOptionIcon category={option.category} skipPermissions={isSkipActive} />}
          <span className="truncate">{label}</span>
        </InputGroupButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        className="max-h-72 min-w-56 overflow-y-auto"
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <DropdownMenuRadioGroup value={option.currentValue} onValueChange={handleChange}>
          {option.options.map((choice, index) => {
            const isSkipChoice = option.category === 'mode' && choice.value === EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE
            const choiceName = isSkipChoice ? t('externalAgents.skipPermissions') : choice.name
            const choiceDesc = isSkipChoice ? t('externalAgents.skipPermissionsDesc') : choice.description
            return (
              <Fragment key={choice.value}>
                {isSkipChoice && index > 0 ? <DropdownMenuSeparator /> : null}
                <DropdownMenuRadioItem value={choice.value} className="flex flex-col items-start gap-0.5">
                  <span className={cn('inline-flex items-center gap-1 text-xs font-medium', isSkipChoice && 'text-warning')}>
                    {isSkipChoice ? <ShieldOff className="size-3 shrink-0" /> : null}
                    <span>{choiceName}</span>
                  </span>
                  {choiceDesc ? (
                    <span className="text-[11px] text-muted-foreground">{choiceDesc}</span>
                  ) : null}
                </DropdownMenuRadioItem>
              </Fragment>
            )
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function StatRow({ label, value, muted = true }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className={cn('flex items-center justify-between text-xs', muted && 'text-muted-foreground')}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  )
}

function formatResetCountdown(iso?: string): string | null {
  if (!iso) return null
  const target = Date.parse(iso)
  if (!Number.isFinite(target)) return null
  const mins = Math.max(1, Math.round((target - Date.now()) / 60_000))
  const days = Math.floor(mins / (60 * 24))
  const hours = Math.floor((mins % (60 * 24)) / 60)
  const remMins = mins % 60
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`
  if (hours > 0) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`
  return `${remMins}m`
}

function ExternalContextUsageButton({
  provider,
  usage,
  canCompact,
  canQueryQuota,
  isRunning,
  disabled,
  onCompact
}: {
  provider: ExternalAgentProviderId
  usage: ExternalAgentUsage | null
  canCompact: boolean
  canQueryQuota: boolean
  isRunning: boolean
  disabled: boolean
  onCompact: (instructions?: string) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [instructionsOpen, setInstructionsOpen] = useState(false)
  const [instructions, setInstructions] = useState('')
  const quota = useExternalAgentsStore((s) => s.quotaByProvider[provider] ?? null)
  const quotaLoading = useExternalAgentsStore((s) => Boolean(s.quotaLoading[provider]))
  const loadAccountQuota = useExternalAgentsStore((s) => s.loadAccountQuota)

  const used = usage && usage.size > 0 ? usage.used : null
  const windowSize = usage?.size ?? 0
  const percent = used != null && windowSize > 0 ? Math.min(100, Math.round((used / windowSize) * 100)) : null
  const tokens = usage?.tokens ?? null

  const compactBlockedKey = isRunning
    ? 'context.compactRunning'
    : !used
      ? 'context.compactEmpty'
      : null
  const compactDisabled = disabled || compactBlockedKey !== null

  const triggerCompact = (custom?: string) => {
    if (compactDisabled) return
    setOpen(false)
    setInstructionsOpen(false)
    setInstructions('')
    onCompact(custom)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next && canQueryQuota) void loadAccountQuota(provider)
        if (!next) setInstructionsOpen(false)
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <InputGroupButton
              size="icon-xs"
              variant="outline"
              className="rounded-full"
              aria-label={t('context.window')}
            >
              <ContextMeter percent={percent} />
            </InputGroupButton>
          </PopoverTrigger>
        </TooltipTrigger>
        {!open ? <TooltipContent>{t('context.usage')}</TooltipContent> : null}
      </Tooltip>
      <PopoverContent
        align="end"
        side="top"
        className="w-72"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <PopoverHeader className="flex-row items-center justify-between gap-2">
          <PopoverTitle className="text-xs">{t('context.title')}</PopoverTitle>
          {usage?.tier ? (
            <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-normal">
              {usage.tier}
            </Badge>
          ) : null}
        </PopoverHeader>
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm tabular-nums">
              <span className="font-medium">{used == null ? '–' : formatTokens(used)}</span>
              <span className="text-muted-foreground">
                {' / '}{windowSize > 0 ? formatTokens(windowSize) : '–'}
              </span>
            </div>
            {canCompact ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="flex">
                    <Button
                      size="xs"
                      variant="outline"
                      className="rounded-r-none"
                      disabled={compactDisabled}
                      onClick={() => triggerCompact()}
                    >
                      <FoldVertical data-icon="inline-start" />
                      {t('context.compact')}
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="outline"
                      className="-ml-px rounded-l-none"
                      disabled={compactDisabled}
                      aria-label={t('context.compactInstructionsToggle')}
                      aria-expanded={instructionsOpen}
                      onClick={() => setInstructionsOpen((v) => !v)}
                    >
                      <ChevronDown className={cn('transition-transform', instructionsOpen && 'rotate-180')} />
                    </Button>
                  </span>
                </TooltipTrigger>
                {compactBlockedKey ? <TooltipContent>{t(compactBlockedKey)}</TooltipContent> : null}
              </Tooltip>
            ) : null}
          </div>
          {instructionsOpen && !compactDisabled ? (
            <div className="flex flex-col gap-1.5">
              <Textarea
                aria-label={t('context.compactInstructions')}
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
                placeholder={t('context.compactPlaceholder')}
                className="min-h-16 text-xs md:text-xs"
                autoFocus
              />
              <div className="flex justify-end gap-1.5">
                <Button size="xs" variant="ghost" onClick={() => setInstructionsOpen(false)}>{t('common.cancel')}</Button>
                <Button size="xs" disabled={!instructions.trim()} onClick={() => triggerCompact(instructions.trim())}>
                  {t('context.compactWithInstructions')}
                </Button>
              </div>
            </div>
          ) : null}
          <Progress value={percent ?? 0} />
          <div className="flex flex-col gap-1.5">
            <StatRow label={t('context.snapshot')} value={percent == null ? '–' : `${percent}%`} />
            {tokens ? (
              <>
                <StatRow label={t('context.input')} value={formatTokens(tokens.input)} />
                <StatRow label={t('context.cacheRead')} value={formatTokens(tokens.cacheRead)} />
                <StatRow label={t('context.cacheWrite')} value={formatTokens(tokens.cacheWrite)} />
                <StatRow label={t('context.output')} value={formatTokens(tokens.output)} />
              </>
            ) : null}
          </div>
          {tokens ? (
            <>
              <Separator />
              <StatRow label={t('context.total')} value={formatTokens(tokens.total)} muted={false} />
            </>
          ) : null}
          {canQueryQuota ? (
            <>
              <Separator />
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">{t('externalAgents.accountQuota')}</span>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={t('common.refresh')}
                    disabled={quotaLoading}
                    onClick={() => void loadAccountQuota(provider, true)}
                  >
                    <RotateCw className={cn('size-3', quotaLoading && 'animate-spin')} />
                  </Button>
                </div>
                {quotaLoading && !quota ? (
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <LoaderCircle className="size-3 animate-spin" />
                    <span>{t('externalAgents.quotaLoading')}</span>
                  </div>
                ) : quota?.error ? (
                  <p role="alert" className="text-xs text-destructive">{quota.error}</p>
                ) : !quota || quota.groups.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t('externalAgents.quotaEmpty')}</p>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {quota.groups.map((group) => (
                      <div key={group.name} className="flex flex-col gap-1.5">
                        <span className="text-[11px] font-medium text-foreground/85">{group.name}</span>
                        {group.buckets.map((bucket) => {
                          const rem = Math.round(bucket.remainingFraction * 100)
                          const label = bucket.window === '5h'
                            ? t('externalAgents.quotaWindow5h')
                            : bucket.window === 'weekly'
                              ? t('externalAgents.quotaWindowWeekly')
                              : bucket.name
                          const countdown = formatResetCountdown(bucket.resetTime)
                          return (
                            <div key={bucket.id} className="flex flex-col gap-1">
                              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                                <span className="truncate">{label}</span>
                                <span className="shrink-0 tabular-nums">
                                  <span className="font-medium text-foreground">{rem}%</span>
                                  {countdown ? ` · ${t('externalAgents.quotaResetIn', { time: countdown })}` : ''}
                                </span>
                              </div>
                              <Progress value={rem} className="h-1" />
                            </div>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function ExternalAgentComposer({
  tabId,
  provider,
  providerName,
  cwd,
  capabilities,
  configOptions,
  commands,
  usage,
  steeringQueue = EMPTY_QUEUE_ITEMS,
  followUpQueue = EMPTY_QUEUE_ITEMS,
  approvalPrompt,
  isRunning,
  syncing = false,
  disabled,
  controlsDisabled = disabled || isRunning,
  active = true,
  onSend,
  onQueueAction,
  onCancel,
  onSetConfigOption
}: {
  tabId: string
  provider: ExternalAgentProviderId
  providerName: string
  cwd: string
  capabilities: Capabilities
  configOptions: ExternalAgentConfigOption[]
  commands: ExternalAgentCommand[]
  usage: ExternalAgentUsage | null
  steeringQueue?: ExternalAgentQueuedItem[]
  followUpQueue?: ExternalAgentQueuedItem[]
  /** Rendered in place of the composer surface while an approval request is pending (surface stays mounted & hidden to preserve drafts). */
  approvalPrompt?: ReactNode
  isRunning: boolean
  syncing?: boolean
  disabled: boolean
  /** Disables toolbar config/compact controls (e.g. while connecting) without locking text input. */
  controlsDisabled?: boolean
  active?: boolean
  onSend: (
    payload: ExternalAgentPromptPayload,
    options?: {
      behavior?: PromptStreamingBehavior
      userDisplay?: PastedTextDisplayMetadata
      draftJson?: JSONContent
    }
  ) => Promise<void>
  onQueueAction?: (queueId: string, action: FollowUpAction) => Promise<void>
  onCancel: () => Promise<void>
  onSetConfigOption: (configId: string, value: string) => Promise<void>
}) {
  const t = useT()
  const visible = useWorkspaceVisible()
  const hasApproval = Boolean(approvalPrompt)
  const isActive = active && visible && !hasApproval
  const sendShortcut = useSettingsStore((s) => s.sendShortcut)
  const boxRef = useRef<HTMLDivElement>(null)
  const keyHandlerRef = useRef<(event: KeyboardEvent) => boolean>(() => false)
  const [dragKind, setDragKind] = useState<ComposerDragKind | null>(null)

  const canMentionFiles = capabilities.fileContext
  const canAttachImages = capabilities.images
  const mentionCwd = canMentionFiles ? cwd : null
  const placeholderText = t('externalAgents.composerPlaceholder', { name: providerName })

  const attachments = useComposerImages(tabId)
  const document = useComposerEditor({
    sessionId: tabId,
    isActive,
    disabled,
    cwd: mentionCwd,
    acceptFiles: canMentionFiles,
    acceptImages: canAttachImages,
    placeholderText,
    ariaLabel: placeholderText,
    trackDraft: false,
    onKeyDown: (event) => keyHandlerRef.current(event),
    onPasteImages: canAttachImages ? attachments.add : NOOP_PASTE_IMAGES
  })
  const { editor, draftFlags, dropExternal } = document

  const { modelOption, thoughtOption, otherOptions } = useMemo(() => {
    const sorted = [...configOptions].sort((a, b) => CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category])
    const model = sorted.find((opt) => opt.category === 'model')
    const thought = model ? sorted.find((opt) => opt.category === 'thought_level') : undefined
    const rest = sorted.filter((opt) => opt !== model && opt !== thought)
    return { modelOption: model, thoughtOption: thought, otherOptions: rest }
  }, [configOptions])

  const slashList = useMemo<SlashCommand[]>(
    () => commands.map((cmd) => ({
      name: cmd.name,
      description: cmd.description,
      source: cmd.category === 'skill' ? 'skill' : cmd.category === 'prompt' ? 'prompt' : 'extension'
    })),
    [commands]
  )
  const providerSkillNames = useMemo(
    () => new Set(commands.filter((cmd) => cmd.category === 'skill' && cmd.origin === 'provider').map((cmd) => cmd.name)),
    [commands]
  )
  const slashPriority = useCallback(
    (cmd: SlashCommand) => (cmd.source === 'skill' && providerSkillNames.has(cmd.name) ? 0 : 1),
    [providerSkillNames]
  )
  const buildSkillNodeAttrs = useCallback(
    (cmd: SlashCommand) =>
      cmd.source === 'skill'
        ? {
            name: cmd.name,
            ...(cmd.description ? { description: cmd.description } : {}),
            command: `/${cmd.name}`,
            ...(providerSkillNames.has(cmd.name) ? { provider } : {})
          }
        : null,
    [provider, providerSkillNames]
  )
  const slashCommands = useSlashCommands(
    tabId,
    editor,
    disabled || !capabilities.slashCommands || slashList.length === 0,
    { externalCommands: slashList, priority: slashPriority, buildSkillNodeAttrs }
  )
  const mentions = useFileMentions({
    resetKey: tabId,
    cwd: mentionCwd,
    editor,
    disabled: slashCommands.open || disabled || !canMentionFiles,
    includeTabs: false,
    includeIssues: false
  })
  const mentionContext = useMemo(() => ({ cwd: mentions.cwd, sessionId: tabId }), [mentions.cwd, tabId])

  useEffect(() => {
    setDragKind(null)
  }, [tabId, disabled])

  useEffect(() => {
    if (!dragKind) return
    const clear = () => setDragKind(null)
    window.addEventListener('dragend', clear)
    window.addEventListener('drop', clear)
    return () => {
      window.removeEventListener('dragend', clear)
      window.removeEventListener('drop', clear)
    }
  }, [dragKind])

  const hasContent = Boolean(
    draftFlags.hasText ||
    draftFlags.hasAttachments ||
    attachments.images.length > 0
  )

  const steeringTexts = useMemo(() => steeringQueue.map((item) => item.text), [steeringQueue])
  const followUpTexts = useMemo(() => followUpQueue.map((item) => item.text), [followUpQueue])

  const submit = useCallback(async (behavior: PromptStreamingBehavior = 'followUp') => {
    if (disabled || !editor) return
    const serialized = document.getDraft()
    const currentImages = attachments.getImages()
    const prompt = trimComposer(serialized)
    if (!prompt.text && prompt.attachments.length === 0 && currentImages.length === 0) return

    const draftJson = editor.getJSON()
    const savedImages = currentImages.map(({ id, mimeType, data }) => ({ id, mimeType, data }))
    const promptImages: ExternalAgentPromptImage[] = savedImages.map(({ data, mimeType }) => ({ data, mimeType }))
    const payload: ExternalAgentPromptPayload = {
      text: prompt.text,
      ...(promptImages.length > 0 ? { images: promptImages } : {})
    }
    const allSkills = [
      ...prompt.skillMentions,
      ...(prompt.externalSkillMentions ?? [])
    ]
    const userDisplay =
      prompt.attachments.length > 0 || prompt.mentions.length > 0 || allSkills.length > 0
        ? createInlinePastedTextDisplayMetadata(prompt.text, prompt.attachments, prompt.mentions, allSkills)
        : undefined

    document.clear()
    attachments.clear()
    try {
      await onSend(payload, { behavior, userDisplay, draftJson })
    } catch (error) {
      if (!document.getDraft().text && attachments.getImages().length === 0) {
        document.restore(draftJson)
        if (savedImages.length > 0) attachments.restore(savedImages)
      }
      toast.error(failureMessage(error))
    }
  }, [disabled, editor, document, attachments, onSend])

  useLayoutEffect(() => {
    keyHandlerRef.current = (event: KeyboardEvent): boolean => {
      if (disabled) return false
      if (matchesShortcut(event, 'composer.focus')) {
        event.preventDefault()
        return true
      }
      if (slashCommands.handleKeyDown(event)) return true
      if (mentions.handleKeyDown(event)) return true
      if (
        event.key === 'Tab' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey &&
        isRunning && hasContent
      ) {
        event.preventDefault()
        void submit('steer')
        return true
      }
      if (event.key !== 'Enter') return false
      const sendNow = sendShortcut === 'enter'
        ? !event.shiftKey && !event.metaKey && !event.ctrlKey
        : event.shiftKey && !event.metaKey && !event.ctrlKey
      if (!sendNow) return false
      event.preventDefault()
      void submit('followUp')
      return true
    }
  })

  return (
    <>
      {onQueueAction ? (
        <QueuedMessagesBar
          steering={steeringTexts}
          followUp={followUpTexts}
          allowSendSteering={!isRunning}
          onAction={async (index, action, mode) => {
            const list = mode === 'steer' ? steeringQueue : followUpQueue
            const target = list[index]
            if (!target) return
            await onQueueAction(target.id, action)
          }}
        />
      ) : null}
      {approvalPrompt}
      {/* Hidden rather than unmounted while a permission request stands in for it, keeping the draft. */}
      <Popover
        open={visible && !hasApproval && !dragKind && (slashCommands.open || mentions.open)}
        onOpenChange={(open) => {
          if (!open) {
            slashCommands.dismiss()
            mentions.dismiss()
          }
        }}
      >
        <PopoverAnchor asChild>
          <ComposerSurface
            ref={boxRef}
            hidden={hasApproval}
            before={(
              <>
                <ComposerDropHint kind={dragKind} />
                <SteerHint visible={!dragKind && !disabled && isRunning && hasContent && !slashCommands.open && !mentions.open} />
              </>
            )}
            dragOver={dragKind !== null}
            onDragOver={(event) => {
              const native = event.nativeEvent
              const kind = classifyComposerDrag(native, {
                editable: Boolean(editor?.isEditable) && !hasApproval,
                disabled,
                cwd: mentionCwd,
                acceptFiles: canMentionFiles,
                acceptImages: canAttachImages,
                internalDragging: Boolean(editor?.view.dragging)
              })
              setDragKind(kind)
              if (kind) {
                if (!event.defaultPrevented) {
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'copy'
                }
              } else if (activeFileDrag(native) && !event.defaultPrevented) {
                event.preventDefault()
                event.dataTransfer.dropEffect = 'none'
              }
            }}
            onDragLeave={(event) => {
              if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
              setDragKind(null)
            }}
            onDrop={(event) => {
              setDragKind(null)
              if (!event.defaultPrevented) dropExternal(event.nativeEvent)
            }}
            toolbar={
              <ComposerControls
                leading={
                  <>
                    {modelOption ? (
                      <ExternalModelThinkingPicker
                        provider={provider}
                        modelOption={modelOption}
                        thoughtOption={thoughtOption}
                        disabled={controlsDisabled}
                        onSelect={onSetConfigOption}
                      />
                    ) : null}
                    {otherOptions.map((option) => (
                      <ConfigOptionPicker
                        key={option.id}
                        option={option}
                        disabled={controlsDisabled}
                        onSelect={(value) => onSetConfigOption(option.id, value)}
                      />
                    ))}
                  </>
                }
                trailing={
                  <>
                    {capabilities.usage && (usage || capabilities.accountQuota) ? (
                      <ExternalContextUsageButton
                        provider={provider}
                        usage={usage}
                        canCompact={commands.some((cmd) => cmd.name === 'compact')}
                        canQueryQuota={Boolean(capabilities.accountQuota)}
                        isRunning={isRunning}
                        disabled={controlsDisabled}
                        onCompact={(instructions) => {
                          const command = instructions ? `/compact ${instructions}` : '/compact'
                          void onSend({ text: command })
                        }}
                      />
                    ) : null}
                    {isRunning && !hasContent ? (
                      <InputGroupButton
                        size="icon-xs"
                        variant="secondary"
                        className="rounded-full"
                        aria-label={t('externalAgents.stop')}
                        onClick={() => void onCancel()}
                      >
                        <span aria-hidden className="size-2.5 rounded-xs bg-destructive bg-(image:--glass-badge-sheen) shadow-glass-badge" />
                      </InputGroupButton>
                    ) : syncing ? (
                      <InputGroupButton
                        size="icon-xs"
                        variant="secondary"
                        className="rounded-full"
                        aria-label={t('externalAgents.statusConnecting')}
                        disabled
                      >
                        <LoaderCircle className="animate-spin" />
                      </InputGroupButton>
                    ) : (
                      <InputGroupButton
                        size="icon-xs"
                        variant="default"
                        className="rounded-full"
                        aria-label={isRunning ? t('composer.queue') : t('composer.send')}
                        disabled={disabled || !hasContent}
                        onClick={() => void submit('followUp')}
                      >
                        <ArrowUp />
                      </InputGroupButton>
                    )}
                  </>
                }
              />
            }
          >
            <FileMentionContext.Provider value={mentionContext}>
              <EditorContent
                editor={editor}
                className={cn(composerTextLayout, composerEditorClass, dragKind && '[&_.ProseMirror]:caret-transparent')}
              />
            </FileMentionContext.Provider>
            <ComposerImages
              images={attachments.images}
              onPreview={attachments.setPreview}
              onRemove={attachments.remove}
              disabled={disabled}
            />
            {attachments.error ? (
              <p role="alert" className="px-3.5 pb-1.5 text-xs text-destructive">{attachments.error}</p>
            ) : null}
          </ComposerSurface>
        </PopoverAnchor>
        {slashCommands.open ? (
          <SlashSuggestions
            commands={slashCommands}
            anchorRef={boxRef}
            groupLabels={{ extension: t('externalAgents.commandsGroup') }}
            renderSkillIcon={(cmd) =>
              providerSkillNames.has(cmd.name) ? <ExternalAgentIcon provider={provider} className="text-chart-4" /> : null
            }
          />
        ) : null}
        {mentions.open ? (
          <MentionSuggestions
            mentions={mentions}
            anchorRef={boxRef}
          />
        ) : null}
      </Popover>
      <ImagePreview src={visible ? attachments.preview : null} onClose={() => attachments.setPreview(null)} />
    </>
  )
}
