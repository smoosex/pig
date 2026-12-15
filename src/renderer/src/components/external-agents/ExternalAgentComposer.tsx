/**
 * Dedicated composer for external CLI agents (`agy` and future providers).
 * Driven purely by the provider's capability flags and live `configOptions` / `commands` / `usage`:
 * intentionally excludes all Pi-only controls (Pi permissions, session tree, OM memory, bash mode).
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { ArrowUp, Check, LoaderCircle, Shield, ShieldOff, SlidersHorizontal, X } from 'lucide-react'
import { toast } from 'sonner'
import { EXTERNAL_AGENT_SKIP_PERMISSIONS_MODE } from '../../../../shared/external-agents'
import { api } from '../../ipc/api'
import type {
  ExternalAgentCapabilities as Capabilities,
  ExternalAgentCommand,
  ExternalAgentConfigCategory,
  ExternalAgentConfigChoice,
  ExternalAgentConfigOption,
  ExternalAgentPromptImage,
  ExternalAgentPromptPayload,
  ExternalAgentProviderId,
  ExternalAgentUsage,
  FileSuggestion,
  SlashCommand
} from '../../ipc/api'
import { useModelNavigation } from '../../hooks/useModelNavigation'
import { useT } from '../../hooks/useT'
import { formatTokens } from '../../lib/format'
import { failureMessage } from '../../lib/ipc-error'
import { isComposingKey } from '../../lib/shortcuts'
import { cn, popoverTightScroll } from '../../lib/utils'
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
import { Input } from '../ui/input'
import { InputGroupButton } from '../ui/input-group'
import { Popover, PopoverAnchor, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from '../ui/popover'
import { Progress } from '../ui/progress'
import { Separator } from '../ui/separator'
import { SmoothHoverHighlight } from '../ui/smooth-hover-highlight'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { ImagePreview } from '../ImagePreview'
import { FileTypeIcon } from '../files/FileTypeIcon'
import { filterSlashCommands, slashQuery as parseSlashQuery } from '../composer/commands'
import { atMentionToken } from '../composer/mentions'
import { ComposerDropHint } from '../composer/ComposerDropHint'
import { ComposerImages } from '../composer/ComposerImages'
import { ComposerControls, ComposerSurface } from '../composer/ComposerSurface'
import { ContextMeter } from '../composer/ContextUsageButton'
import { MentionSuggestions } from '../composer/MentionSuggestions'
import { inferModelBrandProvider, ModelBrandIcon } from '../composer/ModelBrandIcon'
import { SlashSuggestions } from '../composer/SlashSuggestions'
import { clipboardImages, readImage, type PastedImage } from '../composer/useComposerImages'
import type { MentionItem } from '../composer/useFileMentions'
import { SteppedLevelSlider } from '../settings/ModelThinkingPicker'
import { ExternalAgentCapabilities } from './ExternalAgentCapabilities'
import { ExternalAgentIcon } from './ExternalAgentIcon'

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
            <Input
              autoFocus
              aria-label={t('model.search')}
              value={query}
              disabled={disabled || busy}
              placeholder={t('model.search')}
              className="h-7 md:text-xs"
              onChange={(event) => setQuery(event.target.value)}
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

function ExternalContextUsageButton({ usage }: { usage: ExternalAgentUsage }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const percent = usage.size > 0 ? Math.min(100, Math.round((usage.used / usage.size) * 100)) : null

  return (
    <Popover open={open} onOpenChange={setOpen}>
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
        className="w-64"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <PopoverHeader>
          <PopoverTitle className="text-xs">{t('context.title')}</PopoverTitle>
        </PopoverHeader>
        <div className="flex flex-col gap-2">
          <div className="text-sm tabular-nums">
            <span className="font-medium">{formatTokens(usage.used)}</span>
            <span className="text-muted-foreground">
              {' / '}{usage.size > 0 ? formatTokens(usage.size) : '–'}
            </span>
          </div>
          <Progress value={percent ?? 0} />
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{t('context.snapshot')}</span>
            <span className="tabular-nums">{percent == null ? '–' : `${percent}%`}</span>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function ExternalAgentComposer({
  provider,
  providerName,
  cwd,
  capabilities,
  configOptions,
  commands,
  usage,
  isRunning,
  syncing = false,
  disabled,
  onSend,
  onCancel,
  onSetConfigOption,
  onSwitchToTerminal
}: {
  provider: ExternalAgentProviderId
  providerName: string
  cwd: string
  capabilities: Capabilities
  configOptions: ExternalAgentConfigOption[]
  commands: ExternalAgentCommand[]
  usage: ExternalAgentUsage | null
  isRunning: boolean
  syncing?: boolean
  disabled: boolean
  onSend: (payload: ExternalAgentPromptPayload) => Promise<void>
  onCancel: () => Promise<void>
  onSetConfigOption: (configId: string, value: string) => Promise<void>
  onSwitchToTerminal?: () => void
}) {
  const t = useT()
  const sendShortcut = useSettingsStore((s) => s.sendShortcut)
  const boxRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [images, setImages] = useState<PastedImage[]>([])
  const imagesRef = useRef(images)
  imagesRef.current = images
  const [previewImage, setPreviewImage] = useState<string | null>(null)
  const [files, setFiles] = useState<string[]>([])
  const [dragOver, setDragOver] = useState(false)
  const [slashIndex, setSlashIndex] = useState(0)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [mentionDismissed, setMentionDismissed] = useState(false)
  const [fileSuggestions, setFileSuggestions] = useState<FileSuggestion[]>([])

  useEffect(() => () => {
    for (const img of imagesRef.current) URL.revokeObjectURL(img.url)
  }, [])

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
  const textBeforeCaret = text.slice(0, caret)
  const slashQuery = capabilities.slashCommands && slashList.length > 0 ? parseSlashQuery(textBeforeCaret) : null
  const filteredSlash = useMemo(() => filterSlashCommands(slashList, slashQuery), [slashList, slashQuery])
  useEffect(() => {
    setSlashIndex(0)
    setSlashDismissed(false)
  }, [slashQuery, slashList])
  const slashOpen = !disabled && !dragOver && slashQuery !== null && !slashDismissed && filteredSlash.length > 0
  const safeSlashIndex = Math.min(slashIndex, Math.max(0, filteredSlash.length - 1))

  const mentionToken = useMemo(() => {
    if (!capabilities.fileContext || slashQuery !== null) return null
    return atMentionToken(textBeforeCaret)
  }, [capabilities.fileContext, slashQuery, textBeforeCaret])
  const fileQuery = mentionToken?.query ?? null

  useEffect(() => {
    setMentionDismissed(false)
  }, [fileQuery])

  useEffect(() => {
    if (fileQuery === null) {
      setFileSuggestions([])
      return
    }
    let active = true
    const timer = window.setTimeout(() => {
      void api.suggestFiles(cwd, fileQuery).then((items) => {
        if (active) setFileSuggestions(items)
      }, () => {
        if (active) setFileSuggestions([])
      })
    }, 100)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [cwd, fileQuery])

  const mentionItems = useMemo<MentionItem[]>(
    () => fileSuggestions.map((file) => ({ kind: 'file', file })),
    [fileSuggestions]
  )
  useEffect(() => {
    setMentionIndex(0)
  }, [fileQuery, mentionItems.length])
  const mentionOpen = !disabled && !dragOver && !slashOpen && fileQuery !== null && !mentionDismissed && mentionItems.length > 0
  const safeMentionIndex = Math.min(mentionIndex, Math.max(0, mentionItems.length - 1))

  // Auto-resize textarea cleanly up to ComposerSurface max height.
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(180, Math.max(56, el.scrollHeight))}px`
  }, [text])

  const focusAt = (pos: number) => {
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(pos, pos)
      setCaret(pos)
    })
  }

  const acceptSlash = (cmd: SlashCommand) => {
    const after = text.slice(caret)
    const inserted = `/${cmd.name} `
    setText(`${inserted}${after}`)
    setSlashDismissed(true)
    focusAt(inserted.length)
  }

  const acceptMention = (item: MentionItem) => {
    if (item.kind !== 'file' || !mentionToken) return
    const before = text.slice(0, mentionToken.start)
    const after = text.slice(caret)
    if (item.file.isDirectory) {
      const prefix = mentionToken.quoted || /\s/.test(item.file.path) ? `@"${item.file.path}/` : `@${item.file.path}/`
      setText(`${before}${prefix}${after}`)
      focusAt(before.length + prefix.length)
      return
    }
    setText(`${before}${after}`)
    setFiles((prev) => (prev.includes(item.file.path) ? prev : [...prev, item.file.path]))
    setMentionDismissed(true)
    focusAt(before.length)
  }

  const hasContent = Boolean(text.trim() || images.length > 0 || files.length > 0)

  const submit = async () => {
    if (disabled || isRunning || !hasContent) return
    const promptImages: ExternalAgentPromptImage[] = images.map(({ data, mimeType }) => ({ data, mimeType }))
    const payload: ExternalAgentPromptPayload = {
      text: text.trim(),
      ...(promptImages.length > 0 ? { images: promptImages } : {}),
      ...(files.length > 0 ? { files } : {})
    }
    for (const img of images) URL.revokeObjectURL(img.url)
    setText('')
    setCaret(0)
    setImages([])
    setFiles([])
    await onSend(payload)
  }

  const activePopup = slashOpen
    ? {
        count: filteredSlash.length,
        setIndex: setSlashIndex,
        accept: () => acceptSlash(filteredSlash[safeSlashIndex]!),
        dismiss: () => setSlashDismissed(true)
      }
    : mentionOpen
      ? {
          count: mentionItems.length,
          setIndex: setMentionIndex,
          accept: () => acceptMention(mentionItems[safeMentionIndex]!),
          dismiss: () => setMentionDismissed(true)
        }
      : null

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingKey(event.nativeEvent)) return
    if (activePopup) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const dir = event.key === 'ArrowDown' ? 1 : -1
        activePopup.setIndex((prev) => (prev + dir + activePopup.count) % activePopup.count)
        return
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault()
        activePopup.accept()
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        activePopup.dismiss()
        return
      }
    }
    if (event.key === 'Enter') {
      const shouldSend = sendShortcut === 'enter'
        ? !event.shiftKey && !event.metaKey && !event.ctrlKey
        : event.shiftKey && !event.metaKey && !event.ctrlKey
      if (shouldSend) {
        event.preventDefault()
        void submit()
      }
    }
  }

  const addImageFiles = async (fileList: File[]) => {
    if (!capabilities.images || fileList.length === 0) return
    const results = await Promise.allSettled(fileList.map(readImage))
    const valid = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    if (valid.length > 0) setImages((prev) => [...prev, ...valid])
    if (results.some((r) => r.status === 'rejected')) toast.error(t('composer.imageReadFailed'))
  }

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!capabilities.images) return
    const pasted = clipboardImages(event.nativeEvent)
    if (pasted.length > 0) {
      event.preventDefault()
      void addImageFiles(pasted)
    }
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragOver(false)
    const dropped = [...(event.dataTransfer?.files ?? [])].filter((file) => file.type.startsWith('image/'))
    if (dropped.length > 0) void addImageFiles(dropped)
  }

  const removeImage = (id: string) => {
    setImages((prev) => {
      const target = prev.find((img) => img.id === id)
      if (target) {
        URL.revokeObjectURL(target.url)
        setPreviewImage((cur) => (cur === target.url ? null : cur))
      }
      return prev.filter((img) => img.id !== id)
    })
  }

  return (
    <div
      className="flex flex-col gap-1.5"
      onDragOver={(e) => { if (capabilities.images) { e.preventDefault(); setDragOver(true) } }}
      onDragLeave={(e) => {
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
        setDragOver(false)
      }}
      onDrop={handleDrop}
    >
      <Popover
        open={slashOpen || mentionOpen}
        onOpenChange={(open) => {
          if (!open) {
            setSlashDismissed(true)
            setMentionDismissed(true)
          }
        }}
      >
        <PopoverAnchor asChild>
          <ComposerSurface
            ref={boxRef}
            before={<ComposerDropHint kind={dragOver ? 'files' : null} />}
            dragOver={dragOver}
            toolbar={
              <ComposerControls
                leading={
                  <>
                    {modelOption ? (
                      <ExternalModelThinkingPicker
                        provider={provider}
                        modelOption={modelOption}
                        thoughtOption={thoughtOption}
                        disabled={disabled || isRunning}
                        onSelect={onSetConfigOption}
                      />
                    ) : null}
                    {otherOptions.map((option) => (
                      <ConfigOptionPicker
                        key={option.id}
                        option={option}
                        disabled={disabled || isRunning}
                        onSelect={(value) => onSetConfigOption(option.id, value)}
                      />
                    ))}
                    {capabilities.environmentInfo || capabilities.slashCommands ? (
                      <ExternalAgentCapabilities
                        provider={provider}
                        commands={commands}
                        canOpenTerminal={capabilities.terminal}
                        onInsertCommand={(name) => {
                          const inserted = `/${name} `
                          setText(inserted)
                          setSlashDismissed(true)
                          focusAt(inserted.length)
                        }}
                        onSwitchToTerminal={onSwitchToTerminal}
                      />
                    ) : null}
                  </>
                }
                trailing={
                  <>
                    {capabilities.usage && usage ? <ExternalContextUsageButton usage={usage} /> : null}
                    {isRunning ? (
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
                        aria-label={t('composer.send')}
                        disabled={disabled || !hasContent}
                        onClick={() => void submit()}
                      >
                        <ArrowUp />
                      </InputGroupButton>
                    )}
                  </>
                }
              />
            }
          >
            {files.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 px-3.5 pt-2.5">
                {files.map((filePath) => (
                  <Badge key={filePath} variant="secondary" className="gap-1 pr-1 font-mono text-[11px]">
                    <FileTypeIcon path={filePath} className="size-3 shrink-0" />
                    <span className="max-w-48 truncate">{filePath}</span>
                    <button
                      type="button"
                      aria-label={t('common.remove')}
                      className="rounded-full p-0.5 hover:bg-foreground/10"
                      onClick={() => setFiles((prev) => prev.filter((item) => item !== filePath))}
                    >
                      <X className="size-2.5" />
                    </button>
                  </Badge>
                ))}
              </div>
            ) : null}
            <textarea
              ref={textareaRef}
              rows={2}
              value={text}
              disabled={disabled}
              onChange={(event) => {
                setText(event.target.value)
                setCaret(event.target.selectionStart ?? event.target.value.length)
              }}
              onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? text.length)}
              onClick={(event) => setCaret(event.currentTarget.selectionStart ?? text.length)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={t('externalAgents.composerPlaceholder', { name: providerName })}
              className="min-h-14 w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-sm leading-snug outline-none placeholder:text-muted-foreground disabled:opacity-60"
            />
            <ComposerImages
              images={images}
              onPreview={setPreviewImage}
              onRemove={removeImage}
              disabled={disabled}
            />
          </ComposerSurface>
        </PopoverAnchor>
        {slashOpen ? (
          <SlashSuggestions
            commands={{
              open: slashOpen,
              filtered: filteredSlash,
              index: safeSlashIndex,
              setIndex: setSlashIndex,
              select: acceptSlash
            }}
            anchorRef={boxRef}
            groupLabels={{ extension: t('externalAgents.commandsGroup') }}
            renderSkillIcon={(cmd) =>
              providerSkillNames.has(cmd.name) ? <ExternalAgentIcon provider={provider} className="text-chart-4" /> : null
            }
          />
        ) : null}
        {mentionOpen ? (
          <MentionSuggestions
            mentions={{
              open: mentionOpen,
              items: mentionItems,
              index: safeMentionIndex,
              setIndex: setMentionIndex,
              select: acceptMention
            }}
            anchorRef={boxRef}
          />
        ) : null}
      </Popover>
      <ImagePreview src={previewImage} onClose={() => setPreviewImage(null)} />
    </div>
  )
}
