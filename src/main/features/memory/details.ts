/** Structured snapshot of a session's observational memory status, triggers, pools, and records. */
import type {
  SessionMemoryCompactionKind,
  SessionMemoryDetail,
  SessionMemoryObservation,
  SessionMemoryObservationState,
  SessionMemoryReflection
} from '../../../shared/api'
import { observationPoolMetrics } from './agents/dropper/pool.js'
import { loadConfig, resolveCompactAfterTokens } from './config.js'
import { compactionProgress, progressLabel, usesContextRatioProgress } from './hooks/compaction-trigger.js'
import { memoryRuntime } from './runtime.js'
import {
  diffProjection, foldLedger, fullProjection,
  observedTokensSinceLastCompaction, observedTokensSinceReflectionCoverage,
  rawTokensSinceLastCompaction, rawTokensSinceObservationCoverage,
  visibleProjection, type Entry, type Observation, type Reflection
} from './session-ledger/index.js'

function totalTokens(items: { tokenCount: number }[]): number {
  return items.reduce((sum, item) => sum + item.tokenCount, 0)
}

function toObservation(item: Observation, state: SessionMemoryObservationState): SessionMemoryObservation {
  return {
    id: item.id,
    content: item.content,
    timestamp: item.timestamp,
    relevance: item.relevance,
    tokenCount: item.tokenCount,
    sourceCount: item.sourceEntryIds.length,
    state
  }
}

function toReflection(item: Reflection, visible: boolean): SessionMemoryReflection {
  return {
    id: item.id,
    content: item.content,
    tokenCount: item.tokenCount,
    supportingCount: item.supportingObservationIds.length,
    visible
  }
}

export function sessionMemoryDetail(
  sessionId: string,
  entries: Entry[],
  contextWindow?: number,
  cwd?: string,
  contextTokens?: number | null
): SessionMemoryDetail {
  const runtime = memoryRuntime(sessionId)
  const config = runtime?.configLoaded ? runtime.config : loadConfig(cwd)
  const folded = foldLedger(entries)
  const visible = visibleProjection(entries)
  const full = fullProjection(entries)
  const drift = diffProjection(visible, full)
  const pool = observationPoolMetrics(folded.activeObservations, config.observationsPoolTargetTokens)
  const compactThreshold = resolveCompactAfterTokens(config, contextWindow)
  const observationProgress = rawTokensSinceObservationCoverage(entries)
  const reflectionProgress = observedTokensSinceReflectionCoverage(entries)
  const progressCtx = { contextTokens, contextWindow }
  const compactionProgressTokens = runtime
    ? compactionProgress(runtime, entries, progressCtx)
    : usesContextRatioProgress(config, progressCtx)
      ? progressCtx.contextTokens
      : rawTokensSinceLastCompaction(entries)
  const unobservedSinceCompaction = Math.max(0, rawTokensSinceLastCompaction(entries) - observedTokensSinceLastCompaction(entries))
  const progressKind: SessionMemoryCompactionKind = runtime
    ? progressLabel(runtime, progressCtx)
    : usesContextRatioProgress(config, progressCtx)
      ? 'context'
      : 'estimated'
  const fullObsIds = new Set(full.observations.map((item) => item.id))

  return {
    passive: config.passive,
    counts: {
      observationsRecorded: folded.observations.length,
      observationsDropped: folded.droppedObservationIds.size,
      observationsActive: folded.activeObservations.length,
      observationsVisible: visible.observations.length,
      observationsPendingAdd: drift.observationsOnlyInFull.length,
      observationsPendingDrop: drift.droppedOnlyInFull.length,
      reflectionsRecorded: folded.reflections.length,
      reflectionsVisible: visible.reflections.length,
      reflectionsPendingAdd: drift.reflectionsOnlyInFull.length
    },
    triggers: {
      observation: { current: observationProgress, target: config.observeAfterTokens },
      reflection: { current: reflectionProgress, target: config.reflectAfterTokens },
      compaction: { current: compactionProgressTokens, target: compactThreshold, kind: progressKind }
    },
    pools: {
      observerBacklogTokens: unobservedSinceCompaction,
      visibleObservationTokens: totalTokens(visible.observations),
      visibleObservationMaxTokens: config.observationsPoolMaxTokens,
      activeObservationTokens: pool.observationTokens,
      activeObservationTargetTokens: config.observationsPoolTargetTokens,
      reflectionTokens: totalTokens(visible.reflections)
    },
    inFlight: {
      consolidation: Boolean(runtime?.consolidationInFlight),
      ...(runtime?.consolidationPhase ? { consolidationPhase: runtime.consolidationPhase } : {}),
      autoCompaction: Boolean(runtime?.compactInFlight),
      compactionHook: Boolean(runtime?.compactHookInFlight)
    },
    errors: {
      ...(runtime?.lastObserverError ? { observer: runtime.lastObserverError } : {}),
      ...(runtime?.lastReflectorError ? { reflector: runtime.lastReflectorError } : {}),
      ...(runtime?.lastDropperError ? { dropper: runtime.lastDropperError } : {})
    },
    observations: [
      ...visible.observations.map((item) => toObservation(item, fullObsIds.has(item.id) ? 'visible' : 'pendingDrop')),
      ...drift.observationsOnlyInFull.map((item) => toObservation(item, 'pending'))
    ],
    reflections: [
      ...visible.reflections.map((item) => toReflection(item, true)),
      ...drift.reflectionsOnlyInFull.map((item) => toReflection(item, false))
    ]
  }
}
