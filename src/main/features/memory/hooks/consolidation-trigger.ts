import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { runDropper } from "../agents/dropper/agent.js";
import { observationPoolMetrics } from "../agents/dropper/pool.js";
import { ObserverStreamError, runObserver } from "../agents/observer/agent.js";
import { runReflector } from "../agents/reflector/agent.js";
import { debugLog, withDebugLogContext } from "../debug-log.js";
import { resolveObserverChunkMaxTokens, resolveWorkerMemoryMaxTokens } from "../config.js";
import type { ConsolidationPhase, ResolveCtx, ResolveResult, Runtime } from "../runtime.js";
import { serializeSourceAddressedBranchEntries } from "../serialize.js";
import { workerHeadersFor, workerThinkingLevel } from "./worker-options.js";
import {
	OM_OBSERVATIONS_DROPPED,
	OM_OBSERVATIONS_RECORDED,
	OM_REFLECTIONS_RECORDED,
	boundWorkerMemory,
	buildObservationsDroppedData,
	buildObservationsRecordedData,
	buildReflectionsRecordedData,
	earlierCoverageMarkerId,
	foldLedger,
	fullProjection,
	isSourceEntry,
	latestCoverageIndex,
	latestCoverageMarkerId,
	observationToSummaryLine,
	realTokensSinceAnchor,
	observedTokensSinceReflectionCoverage,
	rawTokensSinceObservationCoverage,
	reflectionToSummaryLine,
	type Entry,
	type Observation,
	type Reflection,
	type V3MemoryCustomType,
} from "../session-ledger/index.js";

type ResolvedModel = Extract<ResolveResult, { ok: true }>;

type ConsolidationCtx = {
	signal: AbortSignal;
	cwd: string;
	model: unknown;
	modelRegistry: any;
	getContextUsage?: () => { tokens?: number | null; contextWindow?: number } | undefined;
	sessionManager: {
		getBranch: () => unknown;
		getSessionId?: () => string;
		getSessionFile?: () => string | undefined;
	};
};

type ConsolidationEventCtx = Omit<ConsolidationCtx, "signal">;

type StageOutcome = "continue" | "abort";

type ReflectorStageResult = {
	outcome: StageOutcome;
	sameRunReflections: Reflection[];
	effectiveReflectionCoverageId?: string;
};

function sourceEntriesAfter(entries: Entry[], index: number): Entry[] {
	return entries.slice(index + 1).filter(isSourceEntry);
}

function stillOnBranch(ctx: ConsolidationCtx, branch: Entry[]): boolean {
	const current = ctx.sessionManager.getBranch() as Entry[];
	return branch.every((entry, index) => current[index]?.id === entry.id);
}

function mergeReflections(existing: Reflection[], additional: Reflection[]): Reflection[] {
	const seen = new Set(existing.map((reflection) => reflection.id));
	const merged = [...existing];
	for (const reflection of additional) {
		if (seen.has(reflection.id)) continue;
		seen.add(reflection.id);
		merged.push(reflection);
	}
	return merged;
}

/**
 * Real current context tokens from the session (provider-reported usage, the
 * same basis the footer percentage uses). Falls back to undefined when the
 * host pi lacks getContextUsage or the count is unknown (e.g. right after a
 * compaction, before the next valid assistant response).
 */
function realContextTokens(ctx: ConsolidationEventCtx): number | undefined {
	const usage = typeof ctx.getContextUsage === "function" ? ctx.getContextUsage() : undefined;
	const tokens = usage?.tokens;
	return typeof tokens === "number" && Number.isFinite(tokens) ? tokens : undefined;
}

function stageDue(
	entries: Entry[],
	currentTokens: number | undefined,
	customType: V3MemoryCustomType,
	rawEstimateFn: (entries: Entry[]) => number,
	threshold: number,
): boolean {
	// The raw estimate counts every source entry this stage has not covered yet,
	// including entries a compaction has already removed from context. When coverage lags behind
	// the latest compaction, the provider delta only measures growth since that
	// compaction and would starve the stage forever (a small window that Pi
	// compacts every few thousand tokens never accumulates a threshold's worth
	// of growth), so a due raw backlog always counts.
	if (rawEstimateFn(entries) >= threshold) return true;
	if (currentTokens !== undefined) {
		const real = realTokensSinceAnchor(entries, customType, currentTokens);
		if (real !== undefined) return real >= threshold;
	}
	// Real delta unmeasurable (no usage baseline, or accounting basis changed) or
	// old pi host without getContextUsage — the raw estimate above already
	// decided, and it cannot over-fire or starve.
	return false;
}

/**
 * Progress toward one stage's threshold: the larger of the raw uncovered backlog
 * and the provider-reported delta. The raw side is what un-starves a stage whose
 * frontier fell behind a compaction; the provider side measures real context
 * growth when the estimate drifts.
 */
function stageTokens(entries: Entry[], customType: V3MemoryCustomType, currentTokens: number | undefined, rawEstimateFn: (entries: Entry[]) => number): number {
	const raw = rawEstimateFn(entries);
	const real = currentTokens !== undefined ? realTokensSinceAnchor(entries, customType, currentTokens) : undefined;
	return real !== undefined ? Math.max(raw, real) : raw;
}

function anyStageDue(entries: Entry[], runtime: Runtime, currentTokens: number | undefined): boolean {
	return stageDue(entries, currentTokens, OM_OBSERVATIONS_RECORDED, rawTokensSinceObservationCoverage, runtime.config.observeAfterTokens)
		|| stageDue(entries, currentTokens, OM_REFLECTIONS_RECORDED, observedTokensSinceReflectionCoverage, runtime.config.reflectAfterTokens);
}

function shouldNotifyWorker(runtime: Runtime): boolean {
	return runtime.config.showWorkerNotifications;
}

/**
 * Context window the observer chunk is sized against. The chunk is serialized
 * once and reused verbatim if the run falls back mid-call, so cap it to the
 * smaller of the primary and fallback windows: otherwise a large-context primary
 * plus a small-context fallback would send the fallback an over-context chunk and
 * make the retry fail for a reason the fallback cannot fix. When no fallback is
 * configured this is exactly the primary model's window.
 */
function observerChunkContextWindow(runtime: Runtime, ctx: ConsolidationCtx, resolved: ResolvedModel): number | undefined {
	const windows: number[] = [];
	const pushWindow = (model: unknown) => {
		const w = (model as { contextWindow?: unknown } | undefined)?.contextWindow;
		if (typeof w === "number" && w > 0) windows.push(w);
	};
	pushWindow(resolved.model);
	if (resolved.fallbackUsed !== true && runtime.config.fallbackModel) {
		pushWindow(ctx.modelRegistry.find?.(runtime.config.fallbackModel.provider, runtime.config.fallbackModel.id));
	}
	if (resolved.sessionFallbackUsed !== true) {
		pushWindow(ctx.model);
	}
	return windows.length > 0 ? Math.min(...windows) : undefined;
}

type ModelResolver = {
	resolve: (stage: ConsolidationPhase) => Promise<ResolvedModel | undefined>;
	/** Resolve the configured fallback, caching it for the rest of the pass. */
	resolveFallback: (stage: ConsolidationPhase) => Promise<ResolvedModel | undefined>;
	/** Resolve the current session model as a final fallback, caching it for the rest of the pass. */
	resolveSessionFallback: (stage: ConsolidationPhase) => Promise<ResolvedModel | undefined>;
};

function makeModelResolver(runtime: Runtime, ctx: ConsolidationCtx): ModelResolver {
	let cached: ResolveResult | undefined;
	// Once a fallback proves usable, keep it for the rest of the pass so later
	// stages do not re-pay a known-broken higher tier.
	let fallbackActive: ResolvedModel | undefined;
	let sessionFallbackActive: ResolvedModel | undefined;

	const resolve = async (stage: ConsolidationPhase): Promise<ResolvedModel | undefined> => {
		if (sessionFallbackActive) {
			runtime.resolveFailureNotified = false;
			return sessionFallbackActive;
		}
		if (fallbackActive) {
			runtime.resolveFailureNotified = false;
			return fallbackActive;
		}
		cached ??= await runtime.resolveModel({
			model: ctx.model,
			modelRegistry: ctx.modelRegistry,
			signal: ctx.signal,
		});
		ctx.signal.throwIfAborted();
		if (cached.ok) {
			runtime.resolveFailureNotified = false;
			const resolved = workerHeadersFor(ctx, cached);
			if (resolved.sessionFallbackUsed) sessionFallbackActive = resolved;
			else if (resolved.fallbackUsed) fallbackActive = resolved;
			return resolved;
		}
		debugLog(`${stage}.model_unavailable`, {});
		if (!runtime.resolveFailureNotified) {
			runtime.notify(`Observational memory: ${stage} skipped — ${cached.reason}`, "warning");
			runtime.resolveFailureNotified = true;
		}
		return undefined;
	};

	const resolveFallback = async (stage: ConsolidationPhase): Promise<ResolvedModel | undefined> => {
		if (fallbackActive) return fallbackActive;
		const resolveFallbackModel = runtime.resolveFallbackModel;
		if (typeof resolveFallbackModel !== "function") {
			debugLog(`${stage}.fallback_unavailable`, { reason: "runtime exposes no resolveFallbackModel" });
			return undefined;
		}
		const resolvedCtx: ResolveCtx = {
			model: ctx.model,
			modelRegistry: ctx.modelRegistry,
			signal: ctx.signal,
		};
		const result = await resolveFallbackModel.call(runtime, resolvedCtx);
		ctx.signal.throwIfAborted();
		if (!result.ok) {
			debugLog(`${stage}.fallback_unavailable`, {});
			return undefined;
		}
		const resolved = workerHeadersFor(ctx, { ...result, fallbackUsed: true });
		fallbackActive = resolved;
		debugLog(`${stage}.fallback_active`, {
			provider: (resolved.model as { provider?: string })?.provider,
			id: (resolved.model as { id?: string })?.id,
		});
		return resolved;
	};

	const resolveSessionFallback = async (stage: ConsolidationPhase): Promise<ResolvedModel | undefined> => {
		if (sessionFallbackActive) return sessionFallbackActive;
		const resolveSessionFallbackModel = runtime.resolveSessionFallbackModel;
		if (typeof resolveSessionFallbackModel !== "function") {
			debugLog(`${stage}.session_fallback_unavailable`, { reason: "runtime exposes no resolveSessionFallbackModel" });
			return undefined;
		}
		const resolvedCtx: ResolveCtx = {
			model: ctx.model,
			modelRegistry: ctx.modelRegistry,
			signal: ctx.signal,
		};
		const result = await resolveSessionFallbackModel.call(runtime, resolvedCtx);
		ctx.signal.throwIfAborted();
		if (!result.ok) {
			debugLog(`${stage}.session_fallback_unavailable`, {});
			return undefined;
		}
		const resolved = workerHeadersFor(ctx, { ...result, fallbackUsed: true, sessionFallbackUsed: true });
		sessionFallbackActive = resolved;
		debugLog(`${stage}.session_fallback_active`, {
			provider: (resolved.model as { provider?: string })?.provider,
			id: (resolved.model as { id?: string })?.id,
		});
		return resolved;
	};

	return { resolve, resolveFallback, resolveSessionFallback };
}

/**
 * Run one worker stage with 3-tier fallback:
 * primary -> configured `fallbackModel` -> current session model (at its lowest supported thinking).
 * Any stage already running on a lower tier only falls through to strictly lower tiers; the final
 * error thrown propagates so existing stream-error classification and failure recording stay intact.
 */
async function runStageWithFallback<T>(
	runtime: Runtime,
	ctx: ConsolidationCtx,
	stage: ConsolidationPhase,
	resolved: ResolvedModel,
	resolver: ModelResolver,
	work: (model: ResolvedModel) => Promise<T>,
): Promise<T> {
	let active = resolved;
	let lastError: unknown;
	try {
		return await work(active);
	} catch (error) {
		if (ctx.signal.aborted) throw error;
		lastError = error;
	}

	if (active.fallbackUsed !== true) {
		const fallback = await resolver.resolveFallback(stage);
		if (fallback) {
			const message = lastError instanceof Error ? lastError.message : String(lastError);
			debugLog(`${stage}.fallback_retry`, {
				provider: (fallback.model as { provider?: string })?.provider,
				id: (fallback.model as { id?: string })?.id,
			});
			if (shouldNotifyWorker(runtime)) runtime.notify(
				`Observational memory: ${stage} failed (${message}); retrying with fallback model`,
				"warning",
			);
			try {
				return await work(fallback);
			} catch (error) {
				if (ctx.signal.aborted) throw error;
				active = fallback;
				lastError = error;
			}
		}
	}

	if (active.sessionFallbackUsed !== true) {
		const sessionFallback = await resolver.resolveSessionFallback(stage);
		if (sessionFallback) {
			const message = lastError instanceof Error ? lastError.message : String(lastError);
			debugLog(`${stage}.session_fallback_retry`, {
				provider: (sessionFallback.model as { provider?: string })?.provider,
				id: (sessionFallback.model as { id?: string })?.id,
			});
			if (shouldNotifyWorker(runtime)) runtime.notify(
				`Observational memory: ${stage} failed (${message}); retrying with session model at lowest thinking`,
				"warning",
			);
			return await work(sessionFallback);
		}
	}

	throw lastError;
}

export type ConsolidationTriggerHooks = {
	/**
	 * Runs after an idle-mode consolidation finishes, so proactive compaction is
	 * evaluated on the same settled event that memory work deferred.
	 */
	afterIdleConsolidation?: (ctx: ConsolidationEventCtx) => void;
};

export function registerConsolidationTrigger(pi: ExtensionAPI, runtime: Runtime, hooks: ConsolidationTriggerHooks = {}): void {
	const idleMode = (ctx: ConsolidationEventCtx): boolean => {
		runtime.ensureConfig(ctx.cwd);
		return runtime.config.consolidateWhenIdle === true;
	};

	pi.on("agent_start", (_event: unknown, ctx: ConsolidationEventCtx) => {
		if (!idleMode(ctx)) {
			maybeLaunchConsolidation(pi, runtime, ctx, () => hooks.afterIdleConsolidation?.(ctx));
			return;
		}
		// The session model is about to be called: get memory workers off the
		// shared server. Coverage markers are only appended on success, so an
		// aborted run simply retries after the next settled event.
		if (runtime.cancelConsolidation()) {
			debugLog("consolidation.aborted", { reason: "agent_start" });
			if (shouldNotifyWorker(runtime)) runtime.notify(
				"Observational memory: memory workers paused while the agent runs (consolidateWhenIdle)",
				"info",
			);
		}
	});
	pi.on("turn_end", (_event: unknown, ctx: ConsolidationEventCtx) => {
		if (idleMode(ctx)) return;
		maybeLaunchConsolidation(pi, runtime, ctx, () => hooks.afterIdleConsolidation?.(ctx));
	});
	pi.on("agent_settled", (_event: unknown, ctx: ConsolidationEventCtx) => {
		const launched = maybeLaunchConsolidation(pi, runtime, ctx, () => hooks.afterIdleConsolidation?.(ctx));
		if (!launched && idleMode(ctx)) hooks.afterIdleConsolidation?.(ctx);
	});
}

function debugSessionMetadata(ctx: ConsolidationEventCtx): { sessionId?: string; sessionFile?: string } {
	try {
		return {
			sessionId: ctx.sessionManager.getSessionId?.(),
			sessionFile: ctx.sessionManager.getSessionFile?.(),
		};
	} catch {
		return {};
	}
}

function maybeLaunchConsolidation(pi: ExtensionAPI, runtime: Runtime, ctx: ConsolidationEventCtx, onComplete?: () => void): Promise<void> | undefined {
	runtime.ensureConfig(ctx.cwd);
	if (runtime.config.passive) return undefined;
	if (runtime.consolidationInFlight) return undefined;

	const entries = ctx.sessionManager.getBranch() as Entry[];
	if (!anyStageDue(entries, runtime, realContextTokens(ctx))) return undefined;

	const runId = `consolidation-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
	const consolidationCtx = {
		cwd: ctx.cwd,
		model: ctx.model,
		modelRegistry: ctx.modelRegistry,
		getContextUsage: ctx.getContextUsage,
		sessionManager: ctx.sessionManager,
	};

	const sessionMetadata = debugSessionMetadata(ctx);
	return runtime.launchConsolidationTask(async (signal) => withDebugLogContext({
		enabled: runtime.config.debugLog === true,
		cwd: consolidationCtx.cwd,
		...sessionMetadata,
		runId,
	}, async () => {
		await runConsolidationPipeline(pi, runtime, { ...consolidationCtx, signal });
	}), onComplete);
}

export async function runConsolidationPipeline(
	pi: ExtensionAPI,
	runtime: Runtime,
	ctx: ConsolidationCtx,
): Promise<void> {
	const resolver = makeModelResolver(runtime, ctx);
	runtime.consolidationPhase = "observer";
	try {
		const observerOutcome = await runObserverStage(pi, runtime, ctx, resolver);
		if (observerOutcome === "abort") return;
	} catch (error) {
		if (ctx.signal.aborted) return;
		runtime.recordConsolidationStageError("observer", error);
		debugLog("observer.error");
		return;
	}

	runtime.consolidationPhase = "reflector";
	let reflectorResult: ReflectorStageResult;
	try {
		reflectorResult = await runReflectorStage(pi, runtime, ctx, resolver);
		if (reflectorResult.outcome === "abort") return;
	} catch (error) {
		if (ctx.signal.aborted) return;
		runtime.recordConsolidationStageError("reflector", error);
		debugLog("reflector.error");
		return;
	}

	runtime.consolidationPhase = "dropper";
	try {
		await runDropperStage(pi, runtime, ctx, resolver, reflectorResult.sameRunReflections, reflectorResult.effectiveReflectionCoverageId);
	} catch (error) {
		if (ctx.signal.aborted) return;
		runtime.recordConsolidationStageError("dropper", error);
		debugLog("dropper.error");
	}
}

async function runObserverStage(
	pi: ExtensionAPI,
	runtime: Runtime,
	ctx: ConsolidationCtx,
	resolver: ModelResolver,
): Promise<StageOutcome> {
	ctx.signal.throwIfAborted();
	const entries = ctx.sessionManager.getBranch() as Entry[];
	const tokens = stageTokens(entries, OM_OBSERVATIONS_RECORDED, realContextTokens(ctx), rawTokensSinceObservationCoverage);
	if (tokens < runtime.config.observeAfterTokens) return "continue";

	const sessionMetadata = debugSessionMetadata(ctx);
	const sessionIdentity = sessionMetadata.sessionId ?? sessionMetadata.sessionFile;
	const coverageId = latestCoverageMarkerId(entries, OM_OBSERVATIONS_RECORDED);

	// Deliberate-empty backoff (#23): an intentional "nothing to record" verdict
	// must not re-fire the observer every turn over the same span. Retry only
	// after another observeAfterTokens worth of new source tokens arrives, and
	// drop the backoff as soon as coverage advances.
	const backoff = runtime.observerEmptyBackoff;
	if (backoff) {
		if (
			sessionIdentity !== backoff.sessionIdentity
			|| coverageId !== backoff.coverageId
			|| tokens >= backoff.tokensAtEmpty + runtime.config.observeAfterTokens
		) {
			runtime.observerEmptyBackoff = undefined;
		} else {
			debugLog("observer.empty_backoff", { tokens, resumeAtTokens: backoff.tokensAtEmpty + runtime.config.observeAfterTokens });
			return "continue";
		}
	}

	// Resolve the model before building the chunk: the default chunk cap
	// derives from the resolved model's context window.
	const resolved = await resolver.resolve("observer");
	if (!resolved) return "abort";

	const lastCoverageIdx = latestCoverageIndex(entries, OM_OBSERVATIONS_RECORDED);
	const backlogEntries = sourceEntriesAfter(entries, lastCoverageIdx);

	// Budget the text that is actually sent to the observer, including source
	// labels and rendered message content. Complete entries are kept intact.
	// Only a first entry that cannot fit by itself is represented by a clearly
	// marked head/tail excerpt; the original ledger entry remains untouched.
	const contextWindow = observerChunkContextWindow(runtime, ctx, resolved);
	const maxChunkTokens = resolveObserverChunkMaxTokens(runtime.config, contextWindow);
	const {
		text: chunk,
		sourceEntryIds,
		estimatedTokens: chunkTokens,
		truncatedSourceEntryIds,
	} = serializeSourceAddressedBranchEntries(backlogEntries, { maxTokens: maxChunkTokens });
	if (!chunk.trim() || sourceEntryIds.length === 0) return "continue";
	const coversUpToId = sourceEntryIds.at(-1);
	if (!coversUpToId) return "continue";

	if (sourceEntryIds.length < backlogEntries.length || truncatedSourceEntryIds.length > 0) {
		debugLog("observer.chunk_capped", {
			maxChunkTokens,
			backlogEntries: backlogEntries.length,
			backlogTokens: tokens,
			chunkEntries: sourceEntryIds.length,
			chunkTokens,
			truncatedSourceEntryIds,
		});
	}

	const fullMemory = fullProjection(entries);
	const memory = boundWorkerMemory(fullMemory.reflections, fullMemory.observations, resolveWorkerMemoryMaxTokens(runtime.config, contextWindow));
	const priorReflections = memory.reflections.map(reflectionToSummaryLine);
	const priorObservations = memory.observations.map(observationToSummaryLine);

	if (shouldNotifyWorker(runtime)) runtime.notify(
		`Observational memory: observer running on ~${chunkTokens.toLocaleString()}-token chunk`,
		"info",
	);
	debugLog("observer.start", {
		tokens,
		chunkTokens,
		coversUpToId,
		sourceEntryIds,
		sourceEntryCount: sourceEntryIds.length,
		priorReflections: priorReflections.length,
		priorObservations: priorObservations.length,
	});

	let observations: Observation[] | undefined;
	try {
		observations = await runStageWithFallback(runtime, ctx, "observer", resolved, resolver, (worker) => runObserver({
			model: worker.model as any,
			apiKey: worker.apiKey,
			headers: worker.headers,
			env: worker.env,
			priorReflections,
			priorObservations,
			chunk,
			allowedSourceEntryIds: sourceEntryIds,
			maxTurns: runtime.config.agentMaxTurns,
			maxOutputTokens: runtime.config.agentMaxTokens,
			thinkingLevel: workerThinkingLevel(runtime, worker),
			modelRegistry: ctx.modelRegistry,
			signal: ctx.signal,
		}));
		ctx.signal.throwIfAborted();
	} catch (error) {
		if (ctx.signal.aborted) throw error;
		if (error instanceof ObserverStreamError) {
			// API/stream failure is not a clean empty (#32): surface it as a real
			// failure instead of the "no observations" path. Coverage stays put.
			runtime.recordConsolidationStageError("observer", error);
			return "abort";
		}
		throw error;
	}
	if (!observations || observations.length === 0) {
		// Deliberate empty: routine info, not a warning, and back off re-fires
		// over the same span (#23).
		debugLog("observer.empty", { coversUpToId });
		runtime.observerEmptyBackoff = { sessionIdentity, coverageId, tokensAtEmpty: tokens };
		if (shouldNotifyWorker(runtime)) runtime.notify(
			"Observational memory: observer found nothing new in this chunk (coverage unchanged; will retry later)",
			"info",
		);
		return "continue";
	}
	runtime.observerEmptyBackoff = undefined;

	const data = buildObservationsRecordedData(observations, coversUpToId);
	if (!data) return "continue";
	debugLog("observer.records", {
		count: observations.length,
		observationTokens: observations.reduce((sum, observation) => sum + observation.tokenCount, 0),
		coversUpToId,
	});
	if (!stillOnBranch(ctx, entries)) return "abort";
	pi.appendEntry(OM_OBSERVATIONS_RECORDED, data);
	debugLog("observer.appended", { count: observations.length, coversUpToId });
	if (shouldNotifyWorker(runtime)) runtime.notify(
		`Observational memory: ${observations.length} observation${observations.length === 1 ? "" : "s"} recorded`,
		"info",
	);
	return "continue";
}

async function runReflectorStage(
	pi: ExtensionAPI,
	runtime: Runtime,
	ctx: ConsolidationCtx,
	resolver: ModelResolver,
): Promise<ReflectorStageResult> {
	ctx.signal.throwIfAborted();
	const entries = ctx.sessionManager.getBranch() as Entry[];
	const reflectionTokens = stageTokens(entries, OM_REFLECTIONS_RECORDED, realContextTokens(ctx), observedTokensSinceReflectionCoverage);
	if (reflectionTokens < runtime.config.reflectAfterTokens) return { outcome: "continue", sameRunReflections: [] };

	const observationCoverageId = latestCoverageMarkerId(entries, OM_OBSERVATIONS_RECORDED);
	if (!observationCoverageId) return { outcome: "continue", sameRunReflections: [] };

	if (shouldNotifyWorker(runtime)) runtime.notify(
		`Observational memory: reflector running (~${reflectionTokens.toLocaleString()} tokens)`,
		"info",
	);
	const resolved = await resolver.resolve("reflector");
	if (!resolved) return { outcome: "abort", sameRunReflections: [] };

	const folded = foldLedger(entries);
	const reflections = await runStageWithFallback(runtime, ctx, "reflector", resolved, resolver, (worker) => {
		const reflectorMemory = boundWorkerMemory(
			folded.reflections,
			folded.activeObservations,
			resolveWorkerMemoryMaxTokens(runtime.config, (worker.model as { contextWindow?: number }).contextWindow),
		);
		return runReflector({
			model: worker.model as any,
			apiKey: worker.apiKey,
			headers: worker.headers,
			env: worker.env,
			reflections: reflectorMemory.reflections,
			observations: reflectorMemory.observations,
			maxTurns: runtime.config.agentMaxTurns,
			maxOutputTokens: runtime.config.agentMaxTokens,
			thinkingLevel: workerThinkingLevel(runtime, worker),
			modelRegistry: ctx.modelRegistry,
			signal: ctx.signal,
		});
	});
	ctx.signal.throwIfAborted();
	if (!reflections) return { outcome: "continue", sameRunReflections: [] };

	const data = buildReflectionsRecordedData(reflections, observationCoverageId);
	if (!data) return { outcome: "continue", sameRunReflections: [] };
	if (!stillOnBranch(ctx, entries)) return { outcome: "abort", sameRunReflections: [] };
	pi.appendEntry(OM_REFLECTIONS_RECORDED, data);
	return {
		outcome: "continue",
		sameRunReflections: reflections,
		effectiveReflectionCoverageId: data.coversUpToId,
	};
}

async function runDropperStage(
	pi: ExtensionAPI,
	runtime: Runtime,
	ctx: ConsolidationCtx,
	resolver: ModelResolver,
	sameRunReflections: Reflection[],
	sameRunReflectionCoverageId: string | undefined,
): Promise<StageOutcome> {
	ctx.signal.throwIfAborted();
	if (!sameRunReflectionCoverageId || sameRunReflections.length === 0) {
		debugLog("dropper.waiting_for_reflection", { sameRunReflections: sameRunReflections.length });
		return "continue";
	}

	const entries = ctx.sessionManager.getBranch() as Entry[];
	const observationCoverageId = latestCoverageMarkerId(entries, OM_OBSERVATIONS_RECORDED);
	if (!observationCoverageId) return "continue";

	const folded = foldLedger(entries);
	const metrics = observationPoolMetrics(folded.activeObservations, runtime.config.observationsPoolTargetTokens);
	if (!metrics.ready) {
		debugLog("dropper.not_ready", {
			observationTokens: metrics.observationTokens,
			targetTokens: metrics.targetTokens,
			tokensOverTarget: metrics.tokensOverTarget,
			fullness: metrics.fullness,
			activeObservationCount: metrics.activeObservationCount,
			droppableCount: metrics.droppableCount,
			maxDropsAllowed: metrics.maxDropsAllowed,
		});
		return "continue";
	}
	debugLog("dropper.stage_start", {
		observationCoverageId,
		sameRunReflectionCoverageId,
		sameRunReflectionCount: sameRunReflections.length,
		activeObservationCount: metrics.activeObservationCount,
		observationTokens: metrics.observationTokens,
		targetTokens: metrics.targetTokens,
		tokensOverTarget: metrics.tokensOverTarget,
		fullness: metrics.fullness,
		maxDropsAllowed: metrics.maxDropsAllowed,
	});

	if (shouldNotifyWorker(runtime)) runtime.notify(
		`Observational memory: dropper running after reflection — active observation pool ~${metrics.observationTokens.toLocaleString()} / ${metrics.targetTokens.toLocaleString()} target tokens (${Math.round(metrics.fullness * 100).toLocaleString()}%)`,
		"info",
	);
	const resolved = await resolver.resolve("dropper");
	if (!resolved) return "abort";

	const reflectionsForDropper = mergeReflections(folded.reflections, sameRunReflections);
	const droppedIds = await runStageWithFallback(runtime, ctx, "dropper", resolved, resolver, (worker) => {
		// The dropper prunes old observations, so it sees the oldest ones that fit.
		const dropperMemory = boundWorkerMemory(
			reflectionsForDropper,
			folded.activeObservations,
			resolveWorkerMemoryMaxTokens(runtime.config, (worker.model as { contextWindow?: number }).contextWindow),
			{ observationsFrom: "oldest" },
		);
		return runDropper({
			model: worker.model as any,
			apiKey: worker.apiKey,
			headers: worker.headers,
			env: worker.env,
			reflections: dropperMemory.reflections,
			observations: dropperMemory.observations,
			targetTokens: runtime.config.observationsPoolTargetTokens,
			poolMetrics: metrics,
			maxTurns: runtime.config.agentMaxTurns,
			maxOutputTokens: runtime.config.agentMaxTokens,
			thinkingLevel: workerThinkingLevel(runtime, worker),
			modelRegistry: ctx.modelRegistry,
			signal: ctx.signal,
		});
	});
	ctx.signal.throwIfAborted();
	const coversUpToId = earlierCoverageMarkerId(entries, observationCoverageId, sameRunReflectionCoverageId);
	const data = coversUpToId && droppedIds ? buildObservationsDroppedData(droppedIds, coversUpToId) : undefined;
	debugLog("dropper.append", {
		droppedIdsCount: droppedIds?.length ?? 0,
		coversUpToId,
		dataBuilt: data !== undefined,
		appended: data !== undefined,
	});
	if (!stillOnBranch(ctx, entries)) return "abort";
	if (data) pi.appendEntry(OM_OBSERVATIONS_DROPPED, data);
	return "continue";
}
