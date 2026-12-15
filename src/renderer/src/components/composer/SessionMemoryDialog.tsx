/** Unified session observational memory viewer: structured overview plus searchable, localized records. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity, AlertCircle, Check, ChevronRight, Clock, Copy, Eye, Info, Layers,
  LoaderCircle, PauseCircle, RotateCw, ScrollText, Search, Sparkles, X
} from 'lucide-react'
import { api } from '../../ipc/api'
import type {
  SessionMemoryCompactionKind,
  SessionMemoryConsolidationPhase,
  SessionMemoryDetail,
  SessionMemoryObservation,
  SessionMemoryReflection,
  SessionMemoryRelevance
} from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { formatTokens } from '../../lib/format'
import { failureMessage } from '../../lib/ipc-error'
import { cn, dialogScroll } from '../../lib/utils'
import { Alert, AlertDescription, AlertTitle } from '../ui/alert'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../ui/empty'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '../ui/input-group'
import { Progress } from '../ui/progress'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'

type MemoryTab = 'status' | 'content'
type MemoryScope = 'visible' | 'full'
type RelevanceFilter = 'all' | SessionMemoryRelevance

const RELEVANCE_ORDER: readonly SessionMemoryRelevance[] = ['critical', 'high', 'medium', 'low']

function ratioPercent(current: number, target: number): number {
  return target > 0 ? Math.round((current / target) * 100) : 0
}

function relevanceBadgeProps(relevance: SessionMemoryRelevance): {
  variant: 'destructive' | 'outline' | 'secondary'
  className?: string
  labelKey: 'sessionMemory.relevanceCritical' | 'sessionMemory.relevanceHigh' | 'sessionMemory.relevanceMedium' | 'sessionMemory.relevanceLow'
} {
  switch (relevance) {
    case 'critical':
      return { variant: 'destructive', labelKey: 'sessionMemory.relevanceCritical' }
    case 'high':
      return { variant: 'outline', className: 'border-warning/40 bg-warning-background text-warning', labelKey: 'sessionMemory.relevanceHigh' }
    case 'medium':
      return { variant: 'outline', className: 'border-info/40 bg-info-background text-info', labelKey: 'sessionMemory.relevanceMedium' }
    case 'low':
      return { variant: 'secondary', className: 'text-muted-foreground', labelKey: 'sessionMemory.relevanceLow' }
  }
}

function compactionKindKey(kind: SessionMemoryCompactionKind) {
  switch (kind) {
    case 'context': return 'sessionMemory.compactionKindContext' as const
    case 'observed': return 'sessionMemory.compactionKindObserved' as const
    case 'estimated': return 'sessionMemory.compactionKindEstimated' as const
  }
}

function phaseKey(phase: SessionMemoryConsolidationPhase) {
  switch (phase) {
    case 'observer': return 'sessionMemory.phaseObserver' as const
    case 'reflector': return 'sessionMemory.phaseReflector' as const
    case 'dropper': return 'sessionMemory.phaseDropper' as const
  }
}

function CopyIdButton({ id }: { id: string }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const copy = () => {
    void navigator.clipboard?.writeText(id).then(() => {
      setCopied(true)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1500)
    }, () => {})
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="xs"
          variant="ghost"
          aria-label={copied ? t('sessionMemory.copiedId') : t('sessionMemory.copyId')}
          className="h-5 gap-1 px-1.5 font-mono text-[11px] text-muted-foreground"
          onClick={copy}
        >
          {copied ? <Check data-icon="inline-start" className="text-success" /> : <Copy data-icon="inline-start" />}
          <span>#{id.slice(0, 6)}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent>{copied ? t('sessionMemory.copiedId') : id}</TooltipContent>
    </Tooltip>
  )
}

function TriggerRow({
  label,
  description,
  current,
  target,
  badge
}: {
  label: string
  description: string
  current: number
  target: number
  badge?: string
}) {
  const percent = ratioPercent(current, target)
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="text-xs font-medium">{label}</span>
          {badge ? <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-normal">{badge}</Badge> : null}
        </div>
        <div className="shrink-0 text-xs tabular-nums">
          <span className="font-medium">~{formatTokens(current)}</span>
          <span className="text-muted-foreground"> / {formatTokens(target)} ({percent}%)</span>
        </div>
      </div>
      <Progress value={Math.min(100, Math.max(0, percent))} />
      <p className="text-xs text-muted-foreground">{description}</p>
    </div>
  )
}

function PoolStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-xs font-medium tabular-nums">{value}</span>
    </div>
  )
}

function OverviewPanel({ detail }: { detail: SessionMemoryDetail }) {
  const t = useT()
  const { counts, triggers, pools, inFlight, errors } = detail
  const inFlightItems = [
    inFlight.consolidation
      ? inFlight.consolidationPhase
        ? t('sessionMemory.inFlightConsolidationPhase', { phase: t(phaseKey(inFlight.consolidationPhase)) })
        : t('sessionMemory.inFlightConsolidation')
      : null,
    inFlight.autoCompaction ? t('sessionMemory.inFlightAutoCompaction') : null,
    inFlight.compactionHook ? t('sessionMemory.inFlightCompactionHook') : null
  ].filter((item): item is string => item !== null)
  const errorItems = [
    errors.observer ? `${t('sessionMemory.workerObserver')}: ${errors.observer}` : null,
    errors.reflector ? `${t('sessionMemory.workerReflector')}: ${errors.reflector}` : null,
    errors.dropper ? `${t('sessionMemory.workerDropper')}: ${errors.dropper}` : null
  ].filter((item): item is string => item !== null)
  const visiblePoolPct = ratioPercent(pools.visibleObservationTokens, pools.visibleObservationMaxTokens)
  const activePoolPct = ratioPercent(pools.activeObservationTokens, pools.activeObservationTargetTokens)

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-0.5', dialogScroll, 'pr-2.5')}>
      {errorItems.length > 0 ? (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertTitle>{t('sessionMemory.errorTitle')}</AlertTitle>
          <AlertDescription className="flex flex-col gap-1">
            {errorItems.map((line) => <span key={line} className="break-words">{line}</span>)}
          </AlertDescription>
        </Alert>
      ) : null}

      {inFlightItems.length > 0 ? (
        <Alert>
          <LoaderCircle className="animate-spin text-primary" />
          <AlertTitle>{t('sessionMemory.inFlightTitle')}</AlertTitle>
          <AlertDescription>{inFlightItems.join(' · ')}</AlertDescription>
        </Alert>
      ) : null}

      {detail.passive ? (
        <Alert>
          <PauseCircle className="text-muted-foreground" />
          <AlertTitle>{t('sessionMemory.passiveTitle')}</AlertTitle>
          <AlertDescription>{t('sessionMemory.passiveDescription')}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Card size="sm" className="gap-2">
          <CardHeader className="gap-1">
            <CardTitle className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Eye className="size-3.5 shrink-0" />
              {t('sessionMemory.observations')}
            </CardTitle>
            <div className="text-2xl leading-none font-semibold tracking-tight tabular-nums">
              {counts.observationsActive}
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="secondary" className="tabular-nums">
                {t('sessionMemory.countVisible', { count: counts.observationsVisible })}
              </Badge>
              {counts.observationsPendingAdd > 0 ? (
                <Badge variant="outline" className="border-info/40 bg-info-background text-info tabular-nums">
                  {t('sessionMemory.countPendingAdd', { count: counts.observationsPendingAdd })}
                </Badge>
              ) : null}
              {counts.observationsPendingDrop > 0 ? (
                <Badge variant="outline" className="border-warning/40 bg-warning-background text-warning tabular-nums">
                  {t('sessionMemory.countPendingDrop', { count: counts.observationsPendingDrop })}
                </Badge>
              ) : null}
              {counts.observationsDropped > 0 ? (
                <Badge variant="outline" className="text-muted-foreground tabular-nums">
                  {t('sessionMemory.countDropped', { count: counts.observationsDropped })}
                </Badge>
              ) : null}
            </div>
            {counts.observationsVisible === 0 && counts.observationsPendingAdd > 0 ? (
              <p className="text-xs text-muted-foreground">{t('sessionMemory.pendingCompactionHint')}</p>
            ) : counts.observationsActive === 0 ? (
              <p className="text-xs text-muted-foreground">{t('sessionMemory.observationsEmptyHint')}</p>
            ) : null}
          </CardContent>
        </Card>

        <Card size="sm" className="gap-2">
          <CardHeader className="gap-1">
            <CardTitle className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Sparkles className="size-3.5 shrink-0" />
              {t('sessionMemory.reflections')}
            </CardTitle>
            <div className="text-2xl leading-none font-semibold tracking-tight tabular-nums">
              {counts.reflectionsRecorded}
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="secondary" className="tabular-nums">
                {t('sessionMemory.countVisible', { count: counts.reflectionsVisible })}
              </Badge>
              {counts.reflectionsPendingAdd > 0 ? (
                <Badge variant="outline" className="border-info/40 bg-info-background text-info tabular-nums">
                  {t('sessionMemory.countPendingAdd', { count: counts.reflectionsPendingAdd })}
                </Badge>
              ) : null}
            </div>
            {counts.reflectionsRecorded === 0 ? (
              <p className="text-xs text-muted-foreground">{t('sessionMemory.reflectionsEmptyHint')}</p>
            ) : counts.reflectionsVisible === 0 && counts.reflectionsPendingAdd > 0 ? (
              <p className="text-xs text-muted-foreground">{t('sessionMemory.pendingCompactionHint')}</p>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <Card size="sm" className="gap-3">
        <CardHeader>
          <CardTitle className="text-xs font-medium text-muted-foreground">{t('sessionMemory.triggersTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3.5">
          <TriggerRow
            label={t('sessionMemory.nextObservation')}
            description={t('sessionMemory.nextObservationDesc')}
            current={triggers.observation.current}
            target={triggers.observation.target}
          />
          <TriggerRow
            label={t('sessionMemory.nextReflection')}
            description={t('sessionMemory.nextReflectionDesc')}
            current={triggers.reflection.current}
            target={triggers.reflection.target}
          />
          <TriggerRow
            label={t('sessionMemory.nextCompaction')}
            description={t('sessionMemory.nextCompactionDesc')}
            current={triggers.compaction.current}
            target={triggers.compaction.target}
            badge={t(compactionKindKey(triggers.compaction.kind))}
          />
        </CardContent>
      </Card>

      <Collapsible className="flex flex-col gap-2">
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="group w-fit px-2 text-xs text-muted-foreground">
            <ChevronRight data-icon="inline-start" className="transition-transform group-data-[state=open]:rotate-90" />
            {t('sessionMemory.poolMetrics')}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="grid grid-cols-2 gap-3 rounded-xl border border-glass-card-border bg-glass-composer-background/40 p-3 solid:border-border solid:bg-muted/30">
            <PoolStat
              label={t('sessionMemory.poolBacklog')}
              value={`~${formatTokens(pools.observerBacklogTokens)} tok`}
            />
            <PoolStat
              label={t('sessionMemory.poolReflections')}
              value={`~${formatTokens(pools.reflectionTokens)} tok`}
            />
            <PoolStat
              label={t('sessionMemory.poolVisibleObservations')}
              value={`~${formatTokens(pools.visibleObservationTokens)} / ${formatTokens(pools.visibleObservationMaxTokens)} (${visiblePoolPct}%)`}
            />
            <PoolStat
              label={t('sessionMemory.poolActiveObservations')}
              value={`~${formatTokens(pools.activeObservationTokens)} / ${formatTokens(pools.activeObservationTargetTokens)} (${activePoolPct}%)`}
            />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

function ReflectionCard({ item }: { item: SessionMemoryReflection }) {
  const t = useT()
  return (
    <Card size="sm" className="gap-2">
      <CardContent className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary" className="gap-1">
              <Sparkles className="text-primary" />
              {t('sessionMemory.supportingCount', { count: item.supportingCount })}
            </Badge>
            {!item.visible ? (
              <Badge variant="outline" className="border-info/40 bg-info-background text-info">
                {t('sessionMemory.statusPending')}
              </Badge>
            ) : null}
          </div>
          <div className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
            <span>~{formatTokens(item.tokenCount)} tok</span>
            <CopyIdButton id={item.id} />
          </div>
        </div>
        <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">{item.content}</p>
      </CardContent>
    </Card>
  )
}

function ObservationCard({ item }: { item: SessionMemoryObservation }) {
  const t = useT()
  const badge = relevanceBadgeProps(item.relevance)
  return (
    <Card size="sm" className="gap-2">
      <CardContent className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={badge.variant} className={badge.className}>
              {t(badge.labelKey)}
            </Badge>
            {item.state === 'pending' ? (
              <Badge variant="outline" className="border-info/40 bg-info-background text-info">
                {t('sessionMemory.statusPending')}
              </Badge>
            ) : null}
            {item.state === 'pendingDrop' ? (
              <Badge variant="outline" className="border-warning/40 bg-warning-background text-warning">
                {t('sessionMemory.statusPendingDrop')}
              </Badge>
            ) : null}
            <span className="text-xs text-muted-foreground tabular-nums">{item.timestamp}</span>
          </div>
          <div className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
            <span>~{formatTokens(item.tokenCount)} tok</span>
            <CopyIdButton id={item.id} />
          </div>
        </div>
        <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">{item.content}</p>
      </CardContent>
    </Card>
  )
}

function RecordsPanel({
  detail,
  scope,
  onScopeChange,
  query,
  onQueryChange,
  relevance,
  onRelevanceChange
}: {
  detail: SessionMemoryDetail
  scope: MemoryScope
  onScopeChange: (scope: MemoryScope) => void
  query: string
  onQueryChange: (value: string) => void
  relevance: RelevanceFilter
  onRelevanceChange: (value: RelevanceFilter) => void
}) {
  const t = useT()
  const visibleObservations = useMemo(() => detail.observations.filter((item) => item.state !== 'pending'), [detail.observations])
  const fullObservations = useMemo(() => detail.observations.filter((item) => item.state !== 'pendingDrop'), [detail.observations])
  const visibleReflections = useMemo(() => detail.reflections.filter((item) => item.visible), [detail.reflections])
  const fullReflections = detail.reflections

  const visibleTotal = visibleObservations.length + visibleReflections.length
  const fullTotal = fullObservations.length + fullReflections.length
  const scopedObservations = scope === 'visible' ? visibleObservations : fullObservations
  const scopedReflections = scope === 'visible' ? visibleReflections : fullReflections

  const presentRelevances = useMemo(() => {
    const present = new Set(scopedObservations.map((item) => item.relevance))
    return RELEVANCE_ORDER.filter((level) => present.has(level))
  }, [scopedObservations])

  const normalizedQuery = query.trim().toLowerCase()
  const filteredReflections = useMemo(() => {
    if (relevance !== 'all') return []
    if (!normalizedQuery) return scopedReflections
    return scopedReflections.filter(
      (item) => item.content.toLowerCase().includes(normalizedQuery) || item.id.toLowerCase().includes(normalizedQuery)
    )
  }, [normalizedQuery, relevance, scopedReflections])

  const filteredObservations = useMemo(() => {
    return scopedObservations.filter((item) => {
      if (relevance !== 'all' && item.relevance !== relevance) return false
      if (!normalizedQuery) return true
      return (
        item.content.toLowerCase().includes(normalizedQuery)
        || item.id.toLowerCase().includes(normalizedQuery)
        || item.timestamp.toLowerCase().includes(normalizedQuery)
      )
    })
  }, [normalizedQuery, relevance, scopedObservations])

  const hasFilters = normalizedQuery.length > 0 || relevance !== 'all'
  const showPendingFallbackHint = scope === 'full' && visibleTotal === 0 && fullTotal > 0

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="xs"
            spacing={0.5}
            value={scope}
            onValueChange={(value) => { if (value) onScopeChange(value as MemoryScope) }}
          >
            <ToggleGroupItem value="visible" className="tabular-nums">
              {t('sessionMemory.scopeVisible')} ({visibleTotal})
            </ToggleGroupItem>
            <ToggleGroupItem value="full" className="tabular-nums">
              {t('sessionMemory.scopeFull')} ({fullTotal})
            </ToggleGroupItem>
          </ToggleGroup>

          {visibleTotal > 0 || fullTotal > 0 || query ? (
            <InputGroup className="h-7 w-full sm:w-52">
              <InputGroupAddon><Search /></InputGroupAddon>
              <InputGroupInput
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
                placeholder={t('sessionMemory.searchPlaceholder')}
                className="text-xs md:text-xs"
              />
              {query ? (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    size="icon-xs"
                    aria-label={t('sessionMemory.clearSearch')}
                    onClick={() => onQueryChange('')}
                  >
                    <X />
                  </InputGroupButton>
                </InputGroupAddon>
              ) : null}
            </InputGroup>
          ) : null}
        </div>

        {showPendingFallbackHint ? (
          <div className="flex items-center gap-1.5 rounded-lg bg-info-background/80 px-2.5 py-1.5 text-xs text-info">
            <Info className="size-3.5 shrink-0" />
            <span>{t('sessionMemory.pendingFallbackHint')}</span>
          </div>
        ) : null}

        {presentRelevances.length > 1 || relevance !== 'all' ? (
          <ToggleGroup
            type="single"
            variant="outline"
            size="xs"
            spacing={0.5}
            value={relevance}
            onValueChange={(value) => { if (value) onRelevanceChange(value as RelevanceFilter) }}
            className="flex-wrap"
          >
            <ToggleGroupItem value="all">{t('sessionMemory.relevanceAll')}</ToggleGroupItem>
            {presentRelevances.map((level) => (
              <ToggleGroupItem key={level} value={level}>
                {t(relevanceBadgeProps(level).labelKey)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        ) : null}
      </div>

      <div className={cn('flex min-h-56 flex-1 flex-col gap-4 overflow-y-auto p-0.5', dialogScroll, 'pr-2.5')}>
        {visibleTotal === 0 && fullTotal === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon"><Layers /></EmptyMedia>
              <EmptyTitle>{t('sessionMemory.emptyAllTitle')}</EmptyTitle>
              <EmptyDescription>{t('sessionMemory.emptyAllDesc')}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : scope === 'visible' && visibleTotal === 0 && fullTotal > 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon"><Clock /></EmptyMedia>
              <EmptyTitle>{t('sessionMemory.emptyVisibleTitle')}</EmptyTitle>
              <EmptyDescription>{t('sessionMemory.emptyVisibleDesc', { count: fullTotal })}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button size="sm" variant="outline" onClick={() => onScopeChange('full')}>
                {t('sessionMemory.switchToFull')} ({fullTotal})
              </Button>
            </EmptyContent>
          </Empty>
        ) : filteredReflections.length === 0 && filteredObservations.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon"><Search /></EmptyMedia>
              <EmptyTitle>{t('sessionMemory.emptyFilterTitle')}</EmptyTitle>
              <EmptyDescription>{t('sessionMemory.emptyFilterDesc')}</EmptyDescription>
            </EmptyHeader>
            {hasFilters ? (
              <EmptyContent>
                <Button size="sm" variant="outline" onClick={() => { onQueryChange(''); onRelevanceChange('all') }}>
                  {t('sessionMemory.clearFilters')}
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        ) : (
          <>
            {filteredReflections.length > 0 ? (
              <section className="flex flex-col gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Sparkles className="size-3.5 shrink-0 text-primary" />
                  <span>{t('sessionMemory.reflections')}</span>
                  <span className="tabular-nums">({filteredReflections.length})</span>
                </h3>
                <div className="flex flex-col gap-2">
                  {filteredReflections.map((item) => <ReflectionCard key={item.id} item={item} />)}
                </div>
              </section>
            ) : null}

            {filteredObservations.length > 0 ? (
              <section className="flex flex-col gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Eye className="size-3.5 shrink-0" />
                  <span>{t('sessionMemory.observations')}</span>
                  <span className="tabular-nums">({filteredObservations.length})</span>
                </h3>
                <div className="flex flex-col gap-2">
                  {filteredObservations.map((item) => <ObservationCard key={item.id} item={item} />)}
                </div>
              </section>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}

export function SessionMemoryDialog({
  open,
  onOpenChange,
  sessionId
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  sessionId: string | null
}) {
  const t = useT()
  const [tab, setTab] = useState<MemoryTab>('status')
  const [scope, setScope] = useState<MemoryScope>('visible')
  const [query, setQuery] = useState('')
  const [relevance, setRelevance] = useState<RelevanceFilter>('all')
  const [detail, setDetail] = useState<SessionMemoryDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestId = useRef(0)

  const load = useCallback((targetSessionId: string, resetView: boolean) => {
    const id = ++requestId.current
    setLoading(true)
    setError(null)
    if (resetView) setDetail(null)
    void api.getMemoryDetail(targetSessionId).then((value) => {
      if (id !== requestId.current) return
      setDetail(value)
      if (resetView) {
        const visibleCount = value.counts.observationsVisible + value.counts.reflectionsVisible
        const fullCount = value.observations.filter((item) => item.state !== 'pendingDrop').length + value.reflections.length
        setScope(visibleCount === 0 && fullCount > 0 ? 'full' : 'visible')
      }
    }, (failure) => {
      if (id !== requestId.current) return
      setError(failureMessage(failure))
    }).finally(() => {
      if (id === requestId.current) setLoading(false)
    })
  }, [])

  useEffect(() => {
    if (!open || !sessionId) {
      requestId.current++
      setDetail(null)
      setError(null)
      setLoading(false)
      return
    }
    setTab('status')
    setQuery('')
    setRelevance('all')
    load(sessionId, true)
    return () => { requestId.current++ }
  }, [load, open, sessionId])

  const totalRecords = useMemo(() => {
    if (!detail) return 0
    const visibleTotal = detail.counts.observationsVisible + detail.counts.reflectionsVisible
    const fullTotal = detail.observations.filter((item) => item.state !== 'pendingDrop').length + detail.reflections.length
    return Math.max(visibleTotal, fullTotal)
  }, [detail])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('context.sessionMemory')}</DialogTitle>
          <DialogDescription className="text-xs">{t('sessionMemory.description')}</DialogDescription>
        </DialogHeader>

        {error && !detail ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertDescription>{t('context.memoryFailed', { error })}</AlertDescription>
          </Alert>
        ) : null}

        {loading && !detail ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground" role="status">
            <LoaderCircle className="size-4 animate-spin" />
            <span>{t('context.memoryLoading')}</span>
          </div>
        ) : null}

        {detail ? (
          <Tabs
            value={tab}
            onValueChange={(value) => setTab(value as MemoryTab)}
            className="flex min-h-0 flex-1 flex-col gap-3"
          >
            <div className="flex shrink-0 items-center justify-between gap-2">
              <TabsList>
                <TabsTrigger value="status">
                  <Activity />
                  {t('sessionMemory.tabOverview')}
                </TabsTrigger>
                <TabsTrigger value="content">
                  <ScrollText />
                  <span>{t('sessionMemory.tabContent')}</span>
                  {totalRecords > 0 ? (
                    <span className="text-[11px] text-muted-foreground tabular-nums">{totalRecords}</span>
                  ) : null}
                </TabsTrigger>
              </TabsList>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t('sessionMemory.refresh')}
                    disabled={loading || !sessionId}
                    onClick={() => { if (sessionId) load(sessionId, false) }}
                  >
                    <RotateCw className={cn(loading && 'animate-spin')} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t('sessionMemory.refresh')}</TooltipContent>
              </Tooltip>
            </div>

            {error ? (
              <Alert variant="destructive" className="shrink-0">
                <AlertCircle />
                <AlertDescription>{t('context.memoryFailed', { error })}</AlertDescription>
              </Alert>
            ) : null}

            <TabsContent value="status" className="min-h-0 flex-1 gap-0 overflow-hidden">
              <OverviewPanel detail={detail} />
            </TabsContent>

            <TabsContent value="content" className="min-h-0 flex-1 gap-0 overflow-hidden">
              <RecordsPanel
                detail={detail}
                scope={scope}
                onScopeChange={setScope}
                query={query}
                onQueryChange={setQuery}
                relevance={relevance}
                onRelevanceChange={setRelevance}
              />
            </TabsContent>
          </Tabs>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
