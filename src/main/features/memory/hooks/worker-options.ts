// Shared request options for background consolidation and synchronous compaction catch-up.
import { clampThinkingLevel, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ResolveResult, Runtime } from "../runtime.js";

type ResolvedModel = Extract<ResolveResult, { ok: true }>;

export function workerHeadersFor(
	ctx: { sessionManager: { getSessionId?: () => string } },
	resolved: ResolvedModel,
): ResolvedModel {
	// Console Go (opencode.ai) rejects requests without x-opencode-session
	// (400 MissingSessionID). Mirror pi's own session headers on worker calls.
	const model = (resolved.model ?? {}) as { provider?: string; baseUrl?: string };
	if (
		model.provider !== "opencode"
		&& model.provider !== "opencode-go"
		&& !(typeof model.baseUrl === "string" && model.baseUrl.includes("opencode.ai"))
	) {
		return resolved;
	}
	const sessionId = ctx.sessionManager.getSessionId?.();
	if (!sessionId) return resolved;
	return {
		...resolved,
		headers: {
			...(resolved.headers ?? {}),
			"x-opencode-session": sessionId,
			"x-opencode-client": "pi",
		},
	};
}

/**
 * Pick the lowest thinking level supported by `model` (e.g. `off` when allowed, else `minimal`
 * or `low` on mandatory-reasoning models), keeping final session-model fallback fast and low-cost.
 */
export function lowestSupportedThinkingLevel(model: unknown): ModelThinkingLevel {
	if (!model || typeof model !== "object" || (model as { reasoning?: unknown }).reasoning !== true) {
		return "off";
	}
	return clampThinkingLevel(model as Model<any>, "off");
}

/**
 * Resolve worker thinking level by active model tier:
 * - Final session-model fallback: lowest thinking level supported by the session model itself.
 * - Configured fallback model: `fallbackModel.thinking` -> `model.thinking` -> `"low"`.
 * - Primary model: `model.thinking` -> `"low"`.
 */
export function workerThinkingLevel(runtime: Runtime, resolved: ResolvedModel): ModelThinkingLevel {
	if (resolved.sessionFallbackUsed === true) {
		return lowestSupportedThinkingLevel(resolved.model);
	}
	if (resolved.fallbackUsed === true) {
		return runtime.config.fallbackModel?.thinking ?? runtime.config.model?.thinking ?? "low";
	}
	return runtime.config.model?.thinking ?? "low";
}
