/**
 * Unified model + thinking-effort picker shared across composers, external agents, settings, and onboarding.
 * Renders one searchable model list above a pinned stepped thinking bar with theme-colored effort labels.
 */
import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Pin, RotateCw } from 'lucide-react'
import { Slider as SliderPrimitive } from 'radix-ui'
import { api, type SessionModelInfo, type ThinkingLevel } from '../ipc/api'
import { useModelNavigation } from '../hooks/useModelNavigation'
import { useScopedModels } from '../hooks/useScopedModels'
import { useT } from '../hooks/useT'
import { failureMessage } from '../lib/ipc-error'
import { thinkingLevelKeys } from '../lib/thinking-levels'
import { cn, popoverTightScroll } from '../lib/utils'
import { ModelBrandIcon } from './composer/ModelBrandIcon'
import { Button } from './ui/button'
import { InputGroupButton } from './ui/input-group'
import { Label } from './ui/label'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { SearchInput } from './ui/search-input'
import { Separator } from './ui/separator'
import { SmoothHoverHighlight } from './ui/smooth-hover-highlight'
import { Switch } from './ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'

const toolbarBtn =
  "h-6 rounded-full px-2 text-xs font-light [&_svg:not([class*='size-'])]:size-3"

function modelKey(item: SessionModelInfo): string {
  return `${item.provider}::${item.id}`
}

function stopNonEscapeKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape') event.stopPropagation()
}

export function supportedThinking(model: SessionModelInfo, level: ThinkingLevel | null): ThinkingLevel | null {
  return level && model.thinkingLevels.includes(level) ? level : null
}

export interface ModelMenuOption {
  key: string
  name: string
  subtitle?: string
  searchText?: string
  icon?: ReactNode
  dataModel?: string
}

export interface ModelThinkingControl {
  items: ReadonlyArray<{ value: string; label: string }>
  value: string | null
  onChange: (value: string) => void
  emptyText?: string
  remember?: {
    remembered: boolean
    onChange: (remember: boolean) => void
  }
}

export interface ModelThinkingMenuProps {
  variant: 'field' | 'toolbar'
  trigger: {
    icon?: ReactNode
    label: string
    thinkingLabel?: string | null
    ariaLabel?: string
    title?: string
  }
  options: ReadonlyArray<ModelMenuOption>
  selectedKey?: string | null
  onSelect: (option: ModelMenuOption) => void
  thinking: ModelThinkingControl | null
  searchable?: boolean
  headerTrailing?: ReactNode
  error?: string | null
  emptyMessage: string
  noMatchMessage: string
  locked?: boolean
  disabled?: boolean
  pending?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

/** Shared popover menu shell used directly by external agents and wrapped by `ModelThinkingPicker`. */
export function ModelThinkingMenu({
  variant,
  trigger,
  options,
  selectedKey = null,
  onSelect,
  thinking,
  searchable = true,
  headerTrailing,
  error = null,
  emptyMessage,
  noMatchMessage,
  locked = false,
  disabled = false,
  pending = false,
  open: controlledOpen,
  onOpenChange
}: ModelThinkingMenuProps) {
  const t = useT()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const [query, setQuery] = useState('')
  const open = controlledOpen ?? uncontrolledOpen
  const busy = disabled || pending

  const handleOpenChange = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
    if (!next) setQuery('')
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return options
    return options.filter((item) =>
      (item.searchText ?? `${item.name} ${item.subtitle ?? ''}`).toLowerCase().includes(q)
    )
  }, [options, query])

  const selectOption = (option: ModelMenuOption) => {
    if (locked || busy) return
    onSelect(option)
  }

  // Keep filtered stable while pending so saving a preference does not wipe hover/keyboard navigation.
  const navigation = useModelNavigation(locked || disabled ? [] : filtered, open, selectOption)

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        {variant === 'toolbar' ? (
          <InputGroupButton
            size="xs"
            variant="ghost"
            className={cn(toolbarBtn, 'min-w-0 max-w-60 shrink justify-start gap-0 overflow-hidden')}
            disabled={disabled}
            aria-label={trigger.ariaLabel ?? trigger.label}
            title={trigger.title ?? trigger.ariaLabel ?? trigger.label}
          >
            {trigger.icon}
            <span
              className={cn(
                'min-w-0 truncate',
                trigger.icon && 'ml-1.5',
                trigger.thinkingLabel && 'hidden @[12rem]/composer-tools:inline'
              )}
            >
              {trigger.label}
            </span>
            {trigger.thinkingLabel ? (
              <span
                className={cn(
                  'min-w-0 truncate font-normal text-primary @[12rem]/composer-tools:shrink-0',
                  (trigger.icon || trigger.label) && 'ml-1.5'
                )}
              >
                {trigger.thinkingLabel}
              </span>
            ) : null}
          </InputGroupButton>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            aria-label={trigger.ariaLabel}
            title={trigger.title}
            className="max-w-64 font-normal"
          >
            {trigger.icon}
            <span className="truncate">{trigger.label}</span>
            {trigger.thinkingLabel ? (
              <span className="shrink-0 text-primary">{trigger.thinkingLabel}</span>
            ) : null}
            <ChevronDown data-icon="inline-end" />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align={variant === 'toolbar' ? 'start' : 'end'}
        side={variant === 'toolbar' ? 'top' : undefined}
        collisionPadding={8}
        className="max-h-[min(28rem,var(--radix-popover-content-available-height))] w-80 gap-1 rounded-2xl p-1.5"
        onKeyDown={navigation.onKeyDown}
        // A locked menu has a disabled search box, so Radix would focus the 默认 switch and pop its tooltip.
        onOpenAutoFocus={(event) => { if (locked) event.preventDefault() }}
        onCloseAutoFocus={variant === 'toolbar' ? (event) => event.preventDefault() : undefined}
      >
        {searchable || headerTrailing ? (
          <div className="flex shrink-0 items-center gap-1">
            {searchable ? (
              <SearchInput
                autoFocus
                containerClassName="flex-1"
                aria-label={t('model.search')}
                value={query}
                disabled={locked || disabled}
                placeholder={t('model.search')}
                className="h-7 md:text-xs"
                onChange={(event) => setQuery(event.target.value)}
                onClear={() => setQuery('')}
              />
            ) : null}
            {headerTrailing}
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="px-3 py-1.5 text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <div
          aria-disabled={locked || undefined}
          className={cn(
            'min-h-0 flex-1 overflow-y-auto',
            popoverTightScroll,
            locked && 'pointer-events-none opacity-50'
          )}
        >
          <SmoothHoverHighlight activeKey={navigation.index} highlightClassName="bg-glass-prompt-foreground/8 solid:bg-accent">
            {filtered.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                {options.length === 0 ? emptyMessage : noMatchMessage}
              </p>
            ) : (
              filtered.map((item, index) => {
                const selected = selectedKey !== null && item.key === selectedKey
                return (
                <Button
                  key={item.key}
                  type="button"
                  variant="ghost"
                  data-model={item.dataModel}
                  data-hover-highlight-row
                  data-hover-highlight-active={navigation.index === index ? '' : undefined}
                  ref={navigation.index === index ? navigation.activeRef : undefined}
                  onPointerMove={() => navigation.hover(index)}
                  aria-current={selected || undefined}
                  disabled={locked || disabled}
                  aria-disabled={busy || undefined}
                  className="relative h-auto w-full items-center justify-start gap-2 rounded-lg px-2 py-2 text-left font-normal transition-none hover:bg-transparent! hover:text-glass-prompt-foreground! solid:hover:text-accent-foreground!"
                  onClick={() => selectOption(item)}
                >
                  {item.icon ? (
                    <span className="shrink-0 text-muted-foreground [&_svg]:size-3.5">{item.icon}</span>
                  ) : null}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-xs">{item.name}</span>
                    {item.subtitle ? (
                      <span className="truncate text-xs text-muted-foreground">{item.subtitle}</span>
                    ) : null}
                  </span>
                  {selected ? <Check className="size-3.5 shrink-0" /> : null}
                </Button>
                )
              })
            )}
          </SmoothHoverHighlight>
        </div>
        {thinking ? (
          <>
            <Separator className="my-0.5 shrink-0" />
            <div className="shrink-0 px-1 py-0.5" onKeyDown={stopNonEscapeKey}>
              {thinking.emptyText ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-xs text-muted-foreground">{t('model.thinking')}</span>
                  <span className="py-1 text-xs text-muted-foreground">{thinking.emptyText}</span>
                </div>
              ) : thinking.remember ? (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 text-xs text-muted-foreground">{t('model.thinking')}</span>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={t('model.rememberThinking')}
                          aria-pressed={thinking.remember.remembered}
                          disabled={disabled}
                          aria-disabled={busy || undefined}
                          className={cn(
                            'rounded-full',
                            thinking.remember.remembered &&
                              'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary solid:bg-primary/10 solid:text-primary solid:hover:bg-primary/15 solid:hover:text-primary'
                          )}
                          onClick={() => {
                            if (!busy) thinking.remember?.onChange(!thinking.remember.remembered)
                          }}
                        >
                          <Pin />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>
                        {t(thinking.remember.remembered ? 'model.forgetThinkingTooltip' : 'model.rememberThinkingTooltip')}
                      </TooltipContent>
                    </Tooltip>
                  </div>
                  <SteppedLevelSlider
                    items={thinking.items}
                    value={thinking.value}
                    disabled={disabled}
                    busy={pending}
                    onChange={(next) => {
                      if (!busy && next !== thinking.value) thinking.onChange(next)
                    }}
                  />
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-xs text-muted-foreground">{t('model.thinking')}</span>
                  <SteppedLevelSlider
                    items={thinking.items}
                    value={thinking.value}
                    disabled={disabled}
                    busy={pending}
                    onChange={(next) => {
                      if (!busy && next !== thinking.value) thinking.onChange(next)
                    }}
                  />
                </div>
              )}
            </div>
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

export interface ModelThinkingPickerProps {
  variant?: 'field' | 'toolbar'
  model: SessionModelInfo | null
  models: SessionModelInfo[]
  /** Fallback text when the configured model is not in the catalog (field variant). */
  label?: string
  thinking: ThinkingLevel | null
  /** Explicit selectable levels (composers filter per-session); defaults to `model.thinkingLevels`. */
  thinkingLevels?: ThinkingLevel[]
  defaultOption?: {
    active: boolean
    description: string
    onSelect: () => void
  }
  scoped?: boolean
  refreshing?: boolean
  rememberThinking?: {
    remembered: boolean
    onChange: (remember: boolean) => void | Promise<unknown>
  }
  pending?: boolean
  error?: string | null
  disabled?: boolean
  onModelChange: (model: SessionModelInfo) => void | Promise<unknown>
  onThinkingChange: (level: ThinkingLevel) => void | Promise<unknown>
}

/** Unified Pi model + thinking picker for settings, onboarding, native sessions, and Bot. */
export function ModelThinkingPicker(props: ModelThinkingPickerProps) {
  return props.scoped ? <ScopedModelThinkingPicker {...props} /> : <InnerModelThinkingPicker {...props} />
}

function ScopedModelThinkingPicker(props: ModelThinkingPickerProps) {
  const [open, setOpen] = useState(false)
  const scope = useScopedModels(open)
  return <InnerModelThinkingPicker {...props} open={open} onOpenChange={setOpen} scope={scope} />
}

function InnerModelThinkingPicker({
  variant = 'field',
  model,
  models,
  label,
  thinking,
  thinkingLevels,
  defaultOption,
  refreshing,
  rememberThinking,
  pending = false,
  error = null,
  disabled = false,
  onModelChange,
  onThinkingChange,
  open: controlledOpen,
  onOpenChange,
  scope
}: ModelThinkingPickerProps & {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  scope?: ReturnType<typeof useScopedModels>
}) {
  const t = useT()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const [unlocked, setUnlocked] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const defaultSwitchId = useId()
  const scopeSwitchId = useId()
  const open = controlledOpen ?? uncontrolledOpen
  const locked = Boolean(defaultOption?.active) && !unlocked
  const visibleModels = scope && scope.mode === 'scoped' && scope.patterns.length ? scope.models : models
  const levels = thinkingLevels ?? model?.thinkingLevels ?? []

  const options = useMemo<ModelMenuOption[]>(
    () =>
      visibleModels.map((item) => {
        const key = modelKey(item)
        return {
          key,
          dataModel: key,
          name: item.name,
          subtitle: `${item.providerName} · ${item.provider}/${item.id}`,
          searchText: `${item.name} ${item.providerName} ${item.provider} ${item.id}`,
          icon: <ModelBrandIcon model={item} />
        }
      }),
    [visibleModels]
  )
  const modelsByKey = useMemo(
    () => new Map(visibleModels.map((item) => [modelKey(item), item])),
    [visibleModels]
  )
  const thinkingItems = useMemo(
    () => levels.map((level) => ({ value: level, label: t(thinkingLevelKeys[level]) })),
    [levels, t]
  )

  const refresh = async () => {
    if (refreshing) return
    setRefreshError(null)
    try {
      await api.refreshModelCatalog()
    } catch (failure) {
      setRefreshError(failureMessage(failure))
    }
  }

  const handleOpenChange = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
    if (!next) setUnlocked(false)
  }

  const isToolbar = variant === 'toolbar'
  const showThinkingLabel = isToolbar
    ? Boolean(model && thinking && levels.length > 1)
    : Boolean(!defaultOption?.active && thinking)
  const thinkingText = showThinkingLabel && thinking ? t(thinkingLevelKeys[thinking]) : null
  const triggerLabel = isToolbar
    ? (model?.name ?? t('model.pickerFallback'))
    : (defaultOption?.active ? t('model.default') : model?.name ?? label ?? t('model.select'))

  const emptyThinkingText = locked
    ? t('model.default')
    : !model
      ? (label ? t('model.unavailable') : t('model.chooseModelFirst'))
      : (isToolbar ? levels.length <= 1 : levels.length === 0)
        ? t('model.thinkingUnsupported')
        : undefined

  const headerTrailing = (defaultOption || scope || refreshing !== undefined) ? (
    <>
      {defaultOption ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <div className="flex shrink-0 items-center gap-1.5 px-1 text-xs text-muted-foreground">
              <Label htmlFor={defaultSwitchId} className="cursor-pointer text-xs font-normal">{t('model.default')}</Label>
              <Switch
                id={defaultSwitchId}
                size="sm"
                aria-label={t('model.default')}
                checked={locked}
                disabled={disabled}
                onKeyDown={stopNonEscapeKey}
                onCheckedChange={(checked) => {
                  setUnlocked(!checked)
                  if (checked) defaultOption.onSelect()
                }}
              />
            </div>
          </TooltipTrigger>
          <TooltipContent>{defaultOption.description}</TooltipContent>
        </Tooltip>
      ) : null}
      {scope ? (
        <div className="flex shrink-0 items-center gap-1.5 px-1">
          <Label htmlFor={scopeSwitchId} className="text-xs font-normal text-muted-foreground">Scoped</Label>
          <Switch
            id={scopeSwitchId}
            size="sm"
            checked={scope.mode === 'scoped'}
            aria-label={t('model.scope')}
            onKeyDown={stopNonEscapeKey}
            onCheckedChange={(checked) => scope.setMode(checked ? 'scoped' : 'all')}
          />
        </div>
      ) : null}
      {refreshing !== undefined ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('model.refresh')}
          disabled={refreshing}
          onKeyDown={stopNonEscapeKey}
          onClick={() => void refresh()}
        >
          <RotateCw className={refreshing ? 'animate-spin' : undefined} />
        </Button>
      ) : null}
    </>
  ) : undefined

  return (
    <ModelThinkingMenu
      variant={variant}
      open={open}
      onOpenChange={handleOpenChange}
      locked={locked}
      disabled={disabled}
      pending={pending}
      headerTrailing={headerTrailing}
      error={scope?.error ?? refreshError ?? error}
      emptyMessage={scope && scope.mode === 'scoped' && scope.patterns.length ? t('model.scopeEmpty') : t('model.empty')}
      noMatchMessage={t('model.noMatch')}
      trigger={{
        icon: isToolbar ? <ModelBrandIcon model={model} /> : undefined,
        label: triggerLabel,
        thinkingLabel: thinkingText,
        ariaLabel: isToolbar ? (thinkingText ? `${triggerLabel} · ${thinkingText}` : triggerLabel) : undefined,
        title: isToolbar ? (thinkingText ? `${triggerLabel} · ${thinkingText}` : triggerLabel) : undefined
      }}
      options={options}
      selectedKey={model ? modelKey(model) : null}
      onSelect={(option) => {
        const picked = modelsByKey.get(option.key)
        if (!picked) return
        if (!defaultOption && model?.provider === picked.provider && model.id === picked.id) return
        void onModelChange(picked)
      }}
      thinking={{
        items: thinkingItems,
        value: thinking,
        emptyText: emptyThinkingText,
        onChange: (next) => { void onThinkingChange(next as ThinkingLevel) },
        remember: rememberThinking
          ? {
              remembered: rememberThinking.remembered,
              onChange: (checked) => { void rememberThinking.onChange(checked) }
            }
          : undefined
      }}
    />
  )
}

/** Half the thumb width: Radix keeps the thumb in bounds, so stop centres sit on a track inset by this much. */
const THUMB_INSET = '0.5rem'

/** Stepped level slider: drag, click a segment, use the arrows or the keyboard. Higher segments fill deeper. */
function SteppedLevelSlider({
  items,
  value,
  disabled,
  busy = false,
  onChange
}: {
  items: ReadonlyArray<{ value: string; label: string }>
  disabled: boolean
  busy?: boolean
  value: string | null
  onChange: (value: string) => void
}) {
  const t = useT()
  const committed = value ? items.findIndex((item) => item.value === value) : -1
  const [dragging, setDragging] = useState<number | null>(null)
  // Radix only commits a changed value, so a click on the first stop while unset would otherwise do nothing.
  const moved = useRef(false)
  const blocked = disabled || busy
  const index = dragging ?? committed
  const last = items.length - 1
  const step = (next: number) => {
    if (blocked) return
    const item = items[next]
    if (item) onChange(item.value)
  }
  const label = index >= 0 ? items[index].label : t('model.thinkingUnset')

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <Button type="button" variant="ghost" size="icon-xs" aria-label={t('model.thinkingDown')}
        disabled={disabled || index <= 0} aria-disabled={blocked || undefined} onClick={() => step(index - 1)}><ChevronLeft /></Button>
      {last > 0 ? (
        <SliderPrimitive.Root
          disabled={disabled}
          aria-disabled={blocked || undefined}
          min={0}
          max={last}
          step={1}
          value={[Math.max(index, 0)]}
          aria-label={t('model.thinking')}
          className="relative flex h-5 min-w-0 flex-1 touch-none items-center select-none"
          onPointerDown={() => { moved.current = false }}
          onPointerUp={() => { if (!blocked && !moved.current && committed < 0) step(0) }}
          onValueChange={([next]) => {
            if (blocked) return
            moved.current = true
            setDragging(next)
          }}
          onValueCommit={([next]) => {
            setDragging(null)
            step(next)
          }}
        >
          <SliderPrimitive.Track className="relative h-1.5 grow">
            {items.slice(1).map((item, segment) => (
              <span
                key={item.value}
                className={cn(
                  'absolute inset-y-0 rounded-full transition-colors',
                  segment >= index && 'bg-glass-prompt-foreground/10 solid:bg-primary/15'
                )}
                style={{
                  left: `calc(${THUMB_INSET} + (100% - 2 * ${THUMB_INSET}) * ${segment / last} + 1px)`,
                  width: `calc((100% - 2 * ${THUMB_INSET}) / ${last} - 2px)`,
                  backgroundColor: segment < index
                    ? `color-mix(in srgb, var(--primary) ${Math.round(40 + 60 * (segment + 1) / last)}%, transparent)`
                    : undefined
                }}
              />
            ))}
          </SliderPrimitive.Track>
          <SliderPrimitive.Thumb
            aria-valuetext={label}
            className={cn(
              'block size-4 rounded-full border-[3px] border-primary bg-background shadow-sm outline-none transition-[opacity,scale] focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-focus-ring',
              index < 0 && 'scale-75 border-muted-foreground opacity-60'
            )}
          />
        </SliderPrimitive.Root>
      ) : (
        <span className="min-w-0 flex-1" />
      )}
      <Button type="button" variant="ghost" size="icon-xs" aria-label={t('model.thinkingUp')}
        disabled={disabled || index >= last} aria-disabled={blocked || undefined} onClick={() => step(index + 1)}><ChevronRight /></Button>
      <span className={cn('w-12 shrink-0 truncate text-right text-xs font-medium', index >= 0 ? 'text-primary' : 'text-muted-foreground')}>
        {label}
      </span>
    </div>
  )
}
