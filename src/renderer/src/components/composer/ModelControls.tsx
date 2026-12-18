import { useId, useMemo, useRef, useState } from 'react'
import { Check, Pin, RotateCw } from 'lucide-react'
import { toast } from 'sonner'
import { api, type SessionModelInfo, type ThinkingLevel } from '../../ipc/api'
import { useModelNavigation } from '../../hooks/useModelNavigation'
import { thinkingLevelKeys } from '../../lib/thinking-levels'
import { useT } from '../../hooks/useT'
import { cn, popoverTightScroll } from '../../lib/utils'
import { Button } from '../ui/button'
import { SearchInput } from '../ui/search-input'
import { InputGroupButton } from '../ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import { Separator } from '../ui/separator'
import { SmoothHoverHighlight } from '../ui/smooth-hover-highlight'
import { Label } from '../ui/label'
import { Switch } from '../ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { useSessionsStore } from '../../stores/sessions'
import { useScopedModels } from '../../hooks/useScopedModels'
import { SteppedLevelSlider } from '../settings/ModelThinkingPicker'
import { ModelBrandIcon } from './ModelBrandIcon'
import type { ModelControlActions } from './useModelControls'
import { failureMessage } from '../../lib/ipc-error'

const thinkingBarHeights: Record<3 | 4 | 5, string[]> = {
  3: ['h-1.5', 'h-2.5', 'h-3'],
  4: ['h-1.5', 'h-2', 'h-2.5', 'h-3'],
  5: ['h-1', 'h-1.5', 'h-2', 'h-2.5', 'h-3']
}

function ThinkingStrengthIcon({
  level,
  levels,
  active = false
}: {
  level: ThinkingLevel
  levels: ThinkingLevel[]
  active?: boolean
}) {
  const bars = levels.length === 4 || levels.length === 3 ? levels.length : 5
  const filled = Math.max(levels.indexOf(level) + 1, 0)
  const heights = thinkingBarHeights[bars]

  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex h-3 shrink-0 items-end gap-px',
        bars === 5 ? 'w-6' : bars === 4 ? 'w-5' : 'w-4'
      )}
    >
      {heights.map((height, index) => (
        <span
          key={height}
          className={cn(
            'w-1 rounded-xs',
            height,
            index < filled
              ? active
                ? 'bg-primary'
                : 'bg-muted-foreground/40'
              : 'bg-muted-foreground/20'
          )}
        />
      ))}
    </span>
  )
}

const toolbarBtn =
  "h-6 rounded-full px-2 text-xs font-light [&_svg:not([class*='size-'])]:size-3"

function modelKey(item: SessionModelInfo): string {
  return `${item.provider}::${item.id}`
}

export function ModelPicker({
  sessionId,
  model,
  models,
  refreshing,
  actions,
  onSelectModel,
  pending,
  error,
  disabled
}: {
  sessionId?: string | null
  model: SessionModelInfo | null
  models: SessionModelInfo[]
  /** A catalog refresh is running, wherever it was started from. */
  refreshing: boolean
  actions?: ModelControlActions
  onSelectModel?: (item: SessionModelInfo) => Promise<boolean>
  pending?: boolean
  error?: string | null
  disabled?: boolean
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const scope = useScopedModels(open)
  const scopeId = useId()
  const isPending = pending ?? actions?.pending ?? false
  const actionError = error ?? actions?.error ?? null
  const visibleModels = scope.mode === 'scoped' && scope.patterns.length ? scope.models : models

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return visibleModels
    return visibleModels.filter((item) =>
      `${item.name} ${item.providerName} ${item.provider} ${item.id}`.toLowerCase().includes(q)
    )
  }, [visibleModels, query])

  // The switch applies to the next request, not to the turn already streaming: say so, since the
  // toolbar alone gives no sign that the running turn keeps its previous model.
  const select = async (item: SessionModelInfo) => {
    if (isPending) return
    if (model?.provider === item.provider && model.id === item.id) {
      setOpen(false)
      return
    }
    const switched = onSelectModel
      ? await onSelectModel(item)
      : (sessionId && actions ? await actions.run(() => api.setModel(sessionId, item.provider, item.id)) : false)
    if (switched) {
      setOpen(false)
      toast.success(t('model.switched', { name: item.name }), { description: t('model.appliesNextRequest') })
    }
  }

  const navigation = useModelNavigation(filtered, open, (item) => { void select(item) })

  const refresh = async () => {
    if (refreshing) return
    setRefreshError(null)
    try {
      await api.refreshModelCatalog()
    } catch (error) {
      setRefreshError(failureMessage(error))
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setQuery('')
        }
      }}
    >
      <PopoverTrigger asChild>
        <InputGroupButton
          className={cn(toolbarBtn, 'max-w-44')}
          disabled={disabled}
          aria-label={model?.name ?? t('model.pickerFallback')}
          title={model?.name ?? t('model.pickerFallback')}
        >
          <ModelBrandIcon model={model} />
          <span className="hidden min-w-0 truncate @min-[22rem]/composer-tools:block">{model?.name ?? t('model.pickerFallback')}</span>
        </InputGroupButton>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-80 gap-1 rounded-2xl p-1.5" onKeyDown={navigation.onKeyDown}>
        <div className="flex items-center gap-1">
          <SearchInput
            autoFocus
            containerClassName="flex-1"
            value={query}
            placeholder={t('model.search')}
            className="h-7 md:text-xs"
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery('')}
          />
          <div className="flex shrink-0 items-center gap-1.5 px-1">
            <Label htmlFor={scopeId} className="text-xs font-normal text-muted-foreground">Scoped</Label>
            <Switch
              id={scopeId}
              size="sm"
              checked={scope.mode === 'scoped'}
              aria-label={t('model.scope')}
              onKeyDown={(event) => event.stopPropagation()}
              onCheckedChange={(checked) => scope.setMode(checked ? 'scoped' : 'all')}
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('model.refresh')}
            disabled={refreshing}
            onClick={() => void refresh()}
          >
            <RotateCw className={refreshing ? 'animate-spin' : undefined} />
          </Button>
        </div>
        {scope.error ? <p role="alert" className="px-3 py-1.5 text-xs text-destructive">{scope.error}</p> : null}
        {refreshError ?? actionError ? (
          <p role="alert" className="px-3 py-1.5 text-xs text-destructive">
            {refreshError ?? actionError}
          </p>
        ) : null}
        <div className={cn('max-h-80 overflow-y-auto', popoverTightScroll)}>
          <SmoothHoverHighlight activeKey={navigation.index} highlightClassName="bg-glass-prompt-foreground/8 solid:bg-accent">
            {filtered.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                {scope.mode === 'scoped' && scope.patterns.length && !visibleModels.length ? t('model.scopeEmpty') : models.length === 0 ? t('model.empty') : t('model.noMatch')}
              </p>
            ) : (
              filtered.map((item, index) => {
                const key = modelKey(item)
                const selected = model?.provider === item.provider && model.id === item.id
                return (
                  <Button
                  key={key}
                  type="button"
                  variant="ghost"
                  data-model={key}
                  data-hover-highlight-row
                  data-hover-highlight-active={navigation.index === index ? '' : undefined}
                  ref={navigation.index === index ? navigation.activeRef : undefined}
                  onPointerMove={() => navigation.hover(index)}
                  aria-current={selected || undefined}
                  disabled={isPending}
                  className="relative h-auto w-full items-baseline justify-start gap-3 whitespace-normal rounded-lg px-3 py-2 transition-none hover:bg-transparent!"
                  onClick={() => void select(item)}
                >
                  <span className="w-6 shrink-0 text-left text-xs tabular-nums text-muted-foreground">
                    {index + 1}
                  </span>
                  <span className="min-w-0 flex-1 text-left">
                    <span className="block text-xs font-normal">{item.name}</span>
                    <span className="block text-xs font-normal text-muted-foreground">
                      {item.providerName} · {item.provider}/{item.id}
                    </span>
                  </span>
                  </Button>
                )
              })
            )}
          </SmoothHoverHighlight>
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function ThinkingPicker({
  sessionId,
  thinkingLevel,
  thinkingLevels,
  actions,
  onSelectThinking,
  pending,
  error,
  disabled
}: {
  sessionId?: string | null
  thinkingLevel: ThinkingLevel
  thinkingLevels: ThinkingLevel[]
  actions?: ModelControlActions
  onSelectThinking?: (level: ThinkingLevel) => Promise<boolean>
  pending?: boolean
  error?: string | null
  disabled?: boolean
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const isPending = pending ?? actions?.pending ?? false
  const actionError = error ?? actions?.error ?? null
  const canRemember = Boolean(sessionId && actions)
  const remembered = useSessionsStore((state) =>
    sessionId ? state.runtime[sessionId]?.modelThinkingLevel != null : false)
  const preferenceDisabled = disabled || isPending || !canRemember

  const remember = async (checked: boolean) => {
    if (sessionId && actions) await actions.run(() => api.setModelThinkingPreference(sessionId, checked))
  }

  const select = async (level: ThinkingLevel) => {
    if (isPending) return
    if (level === thinkingLevel) {
      setOpen(false)
      return
    }
    const switched = onSelectThinking
      ? await onSelectThinking(level)
      : (sessionId && actions ? await actions.run(() => api.setThinking(sessionId, level)) : false)
    if (switched) {
      setOpen(false)
      toast.success(t('model.thinkingSwitched', { level: t(thinkingLevelKeys[level]) }), {
        description: t('model.appliesNextRequest')
      })
    }
  }
  const contentRef = useRef<HTMLDivElement>(null)
  const navigation = useModelNavigation(thinkingLevels, open, (level) => { void select(level) })

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>
        <InputGroupButton
          className={toolbarBtn}
          disabled={disabled}
          aria-label={t(thinkingLevelKeys[thinkingLevel])}
          title={t(thinkingLevelKeys[thinkingLevel])}
        >
          <ThinkingStrengthIcon level={thinkingLevel} levels={thinkingLevels} active />
          <span className="hidden @min-[22rem]/composer-tools:inline">{t(thinkingLevelKeys[thinkingLevel])}</span>
        </InputGroupButton>
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        tabIndex={-1}
        align="start"
        side="top"
        className="w-auto min-w-44 gap-0.5 rounded-2xl p-1.5"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          contentRef.current?.focus()
        }}
        onKeyDown={navigation.onKeyDown}
      >
        <div className="flex items-center justify-between gap-2 py-1 pr-1 pl-3">
          <p className="text-xs text-muted-foreground">{t('model.thinking')}</p>
          {canRemember ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('model.rememberThinking')}
                  aria-pressed={remembered}
                  disabled={disabled || !sessionId}
                  aria-disabled={preferenceDisabled}
                  className={cn('rounded-full', remembered && 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary solid:bg-primary/10 solid:text-primary solid:hover:bg-primary/15 solid:hover:text-primary')}
                  onKeyDown={(event) => event.stopPropagation()}
                  onClick={() => void remember(!remembered)}
                >
                  <Pin />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t(remembered ? 'model.forgetThinkingTooltip' : 'model.rememberThinkingTooltip')}</TooltipContent>
            </Tooltip>
          ) : null}
        </div>
        {actionError ? <p role="alert" className="px-3 py-1.5 text-xs text-destructive">{actionError}</p> : null}
        <SmoothHoverHighlight
          activeKey={navigation.index}
          className="flex flex-col gap-0.5"
          highlightClassName="rounded-lg bg-glass-prompt-foreground/8 solid:bg-accent"
        >
          {thinkingLevels.map((level, index) => {
            const selected = level === thinkingLevel
            return (
              <Button
                key={level}
                type="button"
                variant="ghost"
                disabled={disabled}
                aria-disabled={isPending}
                data-hover-highlight-row
                data-hover-highlight-active={navigation.index === index ? '' : undefined}
                className="relative h-8 w-full justify-start gap-3 rounded-lg px-3 font-normal transition-none hover:bg-transparent!"
                ref={navigation.index === index ? navigation.activeRef : undefined}
                onPointerMove={() => navigation.hover(index)}
                onClick={() => void select(level)}
              >
                <span className="w-4 shrink-0 text-left text-xs tabular-nums text-muted-foreground">
                  {index + 1}
                </span>
                <ThinkingStrengthIcon level={level} levels={thinkingLevels} active={selected} />
                {t(thinkingLevelKeys[level])}
              </Button>
            )
          })}
        </SmoothHoverHighlight>
      </PopoverContent>
    </Popover>
  )
}

/** Combined composer toolbar picker: searchable model list above, stepped thinking bar pinned below. */
export function ComposerModelThinkingPicker({
  model,
  models,
  thinkingLevel,
  thinkingLevels,
  refreshing,
  onSelectModel,
  onSelectThinking,
  pending = false,
  error = null,
  disabled = false
}: {
  model: SessionModelInfo | null
  models: SessionModelInfo[]
  thinkingLevel: ThinkingLevel
  thinkingLevels: ThinkingLevel[]
  refreshing: boolean
  onSelectModel: (item: SessionModelInfo) => Promise<boolean>
  onSelectThinking: (level: ThinkingLevel) => Promise<boolean>
  pending?: boolean
  error?: string | null
  disabled?: boolean
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const scope = useScopedModels(open)
  const scopeId = useId()
  const busy = disabled || pending
  const visibleModels = scope.mode === 'scoped' && scope.patterns.length ? scope.models : models

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return visibleModels
    return visibleModels.filter((item) =>
      `${item.name} ${item.providerName} ${item.provider} ${item.id}`.toLowerCase().includes(q)
    )
  }, [visibleModels, query])

  const selectModel = async (item: SessionModelInfo) => {
    if (busy) return
    if (model?.provider === item.provider && model.id === item.id) return
    await onSelectModel(item)
  }

  const selectThinking = async (level: ThinkingLevel) => {
    if (busy || level === thinkingLevel) return
    await onSelectThinking(level)
  }

  const navigation = useModelNavigation(busy ? [] : filtered, open, (item) => { void selectModel(item) })

  const refresh = async () => {
    if (refreshing) return
    setRefreshError(null)
    try {
      await api.refreshModelCatalog()
    } catch (failure) {
      setRefreshError(failureMessage(failure))
    }
  }

  const thinkingItems = useMemo(
    () => thinkingLevels.map((level) => ({ value: level, label: t(thinkingLevelKeys[level]) })),
    [thinkingLevels, t]
  )
  const modelLabel = model?.name ?? t('model.pickerFallback')
  const showThinking = Boolean(model && thinkingLevels.length > 1)
  const thinkingLabel = t(thinkingLevelKeys[thinkingLevel])
  const triggerLabel = showThinking ? `${modelLabel} · ${thinkingLabel}` : modelLabel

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
          className={cn(toolbarBtn, 'max-w-60 gap-1.5')}
          disabled={disabled}
          aria-label={triggerLabel}
          title={triggerLabel}
        >
          <ModelBrandIcon model={model} />
          <span className="truncate">{modelLabel}</span>
          {showThinking ? (
            <span className="shrink-0 text-muted-foreground/75">{thinkingLabel}</span>
          ) : null}
        </InputGroupButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        collisionPadding={8}
        className="max-h-[min(28rem,var(--radix-popover-content-available-height))] w-80 gap-1 rounded-2xl p-1.5"
        onKeyDown={navigation.onKeyDown}
      >
        <div className="flex shrink-0 items-center gap-1">
          <SearchInput
            autoFocus
            containerClassName="flex-1"
            aria-label={t('model.search')}
            value={query}
            placeholder={t('model.search')}
            className="h-7 md:text-xs"
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery('')}
          />
          <div className="flex shrink-0 items-center gap-1.5 px-1">
            <Label htmlFor={scopeId} className="text-xs font-normal text-muted-foreground">Scoped</Label>
            <Switch
              id={scopeId}
              size="sm"
              checked={scope.mode === 'scoped'}
              aria-label={t('model.scope')}
              onKeyDown={(event) => event.stopPropagation()}
              onCheckedChange={(checked) => scope.setMode(checked ? 'scoped' : 'all')}
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('model.refresh')}
            disabled={refreshing}
            onClick={() => void refresh()}
          >
            <RotateCw className={refreshing ? 'animate-spin' : undefined} />
          </Button>
        </div>
        {scope.error ? <p role="alert" className="px-3 py-1.5 text-xs text-destructive">{scope.error}</p> : null}
        {refreshError ?? error ? (
          <p role="alert" className="px-3 py-1.5 text-xs text-destructive">
            {refreshError ?? error}
          </p>
        ) : null}
        <div className={cn('min-h-0 flex-1 overflow-y-auto', popoverTightScroll)}>
          <SmoothHoverHighlight activeKey={navigation.index} highlightClassName="bg-glass-prompt-foreground/8 solid:bg-accent">
            {filtered.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                {scope.mode === 'scoped' && scope.patterns.length && !visibleModels.length ? t('model.scopeEmpty') : models.length === 0 ? t('model.empty') : t('model.noMatch')}
              </p>
            ) : (
              filtered.map((item, index) => {
                const key = modelKey(item)
                const selected = model?.provider === item.provider && model.id === item.id
                return (
                  <Button
                    key={key}
                    type="button"
                    variant="ghost"
                    data-model={key}
                    data-hover-highlight-row
                    data-hover-highlight-active={navigation.index === index ? '' : undefined}
                    ref={navigation.index === index ? navigation.activeRef : undefined}
                    onPointerMove={() => navigation.hover(index)}
                    aria-current={selected || undefined}
                    disabled={busy}
                    className="relative h-auto w-full items-center justify-start gap-2 rounded-lg px-2 py-2 text-left font-normal transition-none hover:bg-transparent! hover:text-glass-prompt-foreground! solid:hover:text-accent-foreground!"
                    onClick={() => void selectModel(item)}
                  >
                    <span className="shrink-0 text-muted-foreground [&_svg]:size-3.5">
                      <ModelBrandIcon model={item} />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-xs">{item.name}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {item.providerName} · {item.provider}/{item.id}
                      </span>
                    </span>
                    {selected ? <Check className="size-3.5 shrink-0" /> : null}
                  </Button>
                )
              })
            )}
          </SmoothHoverHighlight>
        </div>
        <Separator className="my-0.5 shrink-0" />
        <div className="flex shrink-0 items-center justify-between gap-2 px-1 py-0.5">
          <span className="shrink-0 text-xs text-muted-foreground">{t('model.thinking')}</span>
          {!model ? (
            <span className="py-1 text-xs text-muted-foreground">{t('model.chooseModelFirst')}</span>
          ) : thinkingLevels.length <= 1 ? (
            <span className="py-1 text-xs text-muted-foreground">{t('model.thinkingUnsupported')}</span>
          ) : (
            <SteppedLevelSlider
              items={thinkingItems}
              value={thinkingLevel}
              disabled={busy}
              onChange={(next) => void selectThinking(next as ThinkingLevel)}
            />
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
