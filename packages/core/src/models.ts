// Model ids and prices live here and nowhere else (spec 12).
// A change of provider or price touches this one file.

import type { Mode } from "./plan.ts";

export type Tier = "cheap" | "strong";

export type ThinkingOff = "between_tools" | "disabled";

export interface ModelTier {
  /** Model id as the provider names it. */
  id: string;
  /** USD per million input tokens. */
  usdPerMInput: number;
  /** USD per million output tokens. */
  usdPerMOutput: number;
  /**
   * How the model turns thinking off. Both 5.5 models think adaptively by default, and thinking
   * tokens count against max_tokens, so the gateway always turns it off. The migration guides for
   * Claude Sonnet 5.5 and Claude Haiku 5.5 name the value: Sonnet takes "between_tools" (and
   * answers "disabled" with a 400), Haiku takes "disabled".
   */
  thinkingOff: ThinkingOff;
  /**
   * What a cache read costs, as a share of the input price. Anthropic pricing page, read
   * 2026-11-25 (P10b-3 D4): 0.1 for Haiku 5.5, 0.05 for Sonnet 5.5.
   */
  cacheReadFactor: number;
  /**
   * The long-context price: a call whose input (all four input counts together) is above
   * aboveInputTokens costs factor times its whole base cost, output included. Financial plan 2.7
   * [A1], read 2026-12-08: Haiku 5.5 above 100,000 input tokens costs 5 times. Null: no such
   * price (Sonnet 5.5, 1M-context at the standard price).
   */
  longContext: Readonly<{ aboveInputTokens: number; factor: number }> | null;
}

const LONG_CONTEXT_CHEAP = Object.freeze({ aboveInputTokens: 100_000, factor: 5 });

export const MODEL_TIERS: Readonly<Record<Tier, Readonly<ModelTier>>> = Object.freeze({
  cheap: Object.freeze({
    id: "claude-haiku-5-5",
    usdPerMInput: 0.1,
    usdPerMOutput: 0.5,
    thinkingOff: "disabled",
    cacheReadFactor: 0.1,
    longContext: LONG_CONTEXT_CHEAP,
  }),
  strong: Object.freeze({
    id: "claude-sonnet-5-5",
    usdPerMInput: 2,
    usdPerMOutput: 10,
    thinkingOff: "between_tools",
    cacheReadFactor: 0.05,
    longContext: null,
  }),
});

// The models the gateway calls on Anthropic's own API. Anthropic's API, inference geo "global"
// (the default, no surcharge); there is no EU-only option (decision 286). Same ids and global
// prices as MODEL_TIERS, one source.
export const ANTHROPIC_MODELS: Readonly<Record<Tier, Readonly<ModelTier>>> = MODEL_TIERS;

// The models the gateway calls on Amazon Bedrock in Frankfurt (decision 274).
// Ids: the AWS model cards for Claude Sonnet 5.5 and Claude Haiku 5.5, their EU geographic
// inference profiles. From eu-central-1 an EU profile routes only to EU regions; in-region
// calls are not offered there, so the profile id is the model id the request names.
// Prices: the provider's Bedrock price list, where geographic and in-region calls cost
// 10 percent more than the global prices MODEL_TIERS holds (controller ruling, 2026-11-12).
// Bedrock's long-context factor for the cheap tier is not verified; the Anthropic factor is
// used, the safe side (CM-08).
// A live smoke call on the maintainers' account proves the strong id.
export const BEDROCK_MODELS: Readonly<Record<Tier, Readonly<ModelTier>>> = Object.freeze({
  cheap: Object.freeze({
    id: "eu.anthropic.claude-haiku-5-5",
    usdPerMInput: 0.11,
    usdPerMOutput: 0.55,
    thinkingOff: "disabled",
    cacheReadFactor: 0.1,
    longContext: LONG_CONTEXT_CHEAP,
  }),
  strong: Object.freeze({
    id: "eu.anthropic.claude-sonnet-5-5",
    usdPerMInput: 2.2,
    usdPerMOutput: 11,
    thinkingOff: "between_tools",
    cacheReadFactor: 0.05,
    longContext: null,
  }),
});

/** The tier a provider's model id belongs to, or null for any other id (P10b-3). */
export function tierOfModel(id: string, provider: "anthropic" | "bedrock"): Tier | null {
  const models = provider === "bedrock" ? BEDROCK_MODELS : ANTHROPIC_MODELS;
  if (id === models.cheap.id) return "cheap";
  if (id === models.strong.id) return "strong";
  return null;
}

/** Euro per US dollar. Set on 2026-11-08. Review it when the rate moves or when prices change. */
export const USD_TO_EUR = 0.92;

/** The most cloud agents a company may run, on every path and every plan (decision 697). */
export const CLOUD_AGENTS_MAX = 8;

function assertTokens(name: string, n: number): void {
  if (!Number.isFinite(n) || n < 0) {
    throw new RangeError(`${name} must be a finite number of tokens, 0 or more (got ${n})`);
  }
}

/** True when a call of this many raw input tokens is priced at the long-context price. */
export function longContextApplies(model: Readonly<ModelTier>, rawInputTokens: number): boolean {
  return model.longContext !== null && rawInputTokens > model.longContext.aboveInputTokens;
}

function baseCostEur(model: ModelTier, weightedInput: number, outputTokens: number): number {
  const usd = (weightedInput * model.usdPerMInput + outputTokens * model.usdPerMOutput) / 1_000_000;
  return usd * USD_TO_EUR;
}

/**
 * Cost of one call to the given model entry in euro, before any markup. inputTokens is the raw
 * input; above the model's long-context threshold the whole cost is multiplied (CM-08).
 */
export function costEurFor(model: ModelTier, inputTokens: number, outputTokens: number): number {
  assertTokens("inputTokens", inputTokens);
  assertTokens("outputTokens", outputTokens);
  const base = baseCostEur(model, inputTokens, outputTokens);
  return longContextApplies(model, inputTokens) && model.longContext !== null
    ? base * model.longContext.factor
    : base;
}

/** Cost of one call on a tier of MODEL_TIERS in euro, before any markup. */
export function costEur(tier: Tier, inputTokens: number, outputTokens: number): number {
  return costEurFor(MODEL_TIERS[tier], inputTokens, outputTokens);
}

/**
 * After 10 minutes an unsettled reservation is stale (an agent call streams longer than an
 * interview call's 2 minutes): the hourly sweep settles it at its reserve once its run is over
 * (D6 of P10b-2). Until it is settled it counts at its reserve, whatever its age (O-1).
 */
export const CREDIT_STALE_MS = 600_000;

// Cloud runs (P10b). Each constant has its reason on the line above it.
/** The tier cloud runs use (decision D7). */
export const RUN_TIER: Tier = "cheap";
/**
 * The tier per mode. Option A (decision 592, confirmed for the release candidate by decision
 * 743): every mode runs cheap, and the strong tier runs only on the founder's press. Option B
 * (Flagship on strong) waits for the funding route and his blind read of tier pairs (C3 2.4).
 */
export const MODE_TIER: Readonly<Record<Mode, Tier>> = Object.freeze({
  quick: "cheap",
  standard: "cheap",
  flagship: "cheap",
});
/** A run's sandbox time cap (answer 3), also enforced by the proxy. */
export const RUN_SANDBOX_MS = 300_000;
/** RUN_SANDBOX_MS + CREDIT_STALE_MS: after this no call of the run can still be open. */
export const RUN_STALE_MS = 900_000;
/** How long the hourly sweep waits for each sandbox call it makes (Sandbox.get, stop; M-4). */
export const RUN_SWEEP_SANDBOX_TIMEOUT_MS = 30_000;
/**
 * The model calls a run may hold reserved at once (D5 of P10b-2): reserve_credit refuses a third
 * with calls_open, so a burst of parallel calls cannot sit in flight at its worst case unbounded.
 */
export const RUN_MAX_OPEN_CALLS = 2;
/** Most times of day one schedule line holds (decision D1). */
export const SCHEDULE_MAX_TIMES = 4;
/** Runs the schedule's tick starts at once (D10 of P10b-2). */
export const SCHEDULE_CONCURRENCY = 4;
/** How long one schedule tick works before it stops starting runs, under the route's maxDuration. */
export const SCHEDULE_BUDGET_MS = 240_000;
/** How long a run token opens after the run's sandbox time ends (D10). */
export const TOKEN_GRACE_MS = 60_000;
/** How often the proxy pings while it waits for the provider (D5). */
export const PING_MS = 15_000;
/** How long a count_tokens call may take. */
export const COUNT_TOKENS_TIMEOUT_MS = 30_000;
/**
 * The margin over the provider's token count that a strong call's reserve covers (P10b-3, D3):
 * the provider's count is an estimate that can differ slightly from the billed input, so the
 * reserve prices 10 percent more tokens than counted, rounded up.
 */
export const COUNT_TOKENS_MARGIN = 1.1;
/**
 * The floor under the provider's count (QAS-25 F-3): a count below one token per 16 bytes of the
 * request body is no count, and the proxy keeps the byte bound. A token of text is a few bytes,
 * and the body's JSON adds more bytes than tokens, so a true count of a run's body is far above
 * it; a count of 0, or one far below the body, would reserve the output alone while the call can
 * settle up to its byte bound's worst case, and two such calls could pass the run cap. A run's
 * bodies are text (its workspace holds text files and WebFetch is blocked); a falsely low count
 * of anything else only falls back to the larger byte bound, the safe side.
 */
export const COUNT_TOKENS_MAX_BYTES_PER_TOKEN = 16;
/** How long a result waits for the run's open reservations to settle. */
export const RESULT_WAIT_MS = 15_000;
/** How often the result looks while it waits. */
export const RESULT_WAIT_STEP_MS = 250;
/**
 * The SDK's maxTurns for a rewrite with the stronger model (P10b-3; the controller's ruling in the
 * final review): a rewrite needs three memory reads, a skill, previous-draft.md and the answer.
 */
export const RUN_REWRITE_MAX_TURNS = 8;
/** The SDK's maxTurns. */
export const RUN_MAX_TURNS = 12;
/**
 * The turns a run may take per mode (C3 2.1; rc Task 3, WM-4). Quick asks for a short answer, so
 * it gets 8, like a rewrite; Standard and Flagship keep today's limit, which every cap already
 * holds at its edge. A mode is a prompt variant of one run, so no mode adds a cap kind.
 */
export const MODE_MAX_TURNS: Readonly<Record<Mode, number>> = Object.freeze({
  quick: 8,
  standard: RUN_MAX_TURNS,
  flagship: RUN_MAX_TURNS,
});
/**
 * The turns of the one revise run a Standard run gets when a code check fails (C3 2.1): it has
 * the draft and the findings in hand, so it needs fewer turns than any mode.
 */
export const RUN_REVISE_MAX_TURNS = 6;
/**
 * The input bound above which the proxy refuses with 413. With inputTokensBound's one token per
 * byte this is a 200 KB body; the cheap tier's worst turn at it stays under the per-call charge cap.
 */
export const RUN_MAX_INPUT_TOKENS = 200_000;
/** The max_tokens limit; the sandbox sets CLAUDE_CODE_MAX_OUTPUT_TOKENS to it. */
export const RUN_MAX_OUTPUT_TOKENS = 8_000;
/**
 * The calls a run may make in a minute on the model route, count_tokens and its result route
 * together, keyed by its run id (I-2): the run's MCP allows the same 120, and a turn makes a
 * few calls at most, so only a sandbox gone wrong reaches it.
 */
export const RUN_MAX_CALLS_PER_MINUTE = 120;
/** A request body above this gets 413. */
export const RUN_MAX_REQUEST_BYTES = 1_000_000;
/**
 * The anthropic-beta values the metering proxy forwards; any other gets 400 (D4, fix round 1 of
 * P10b-1 Task 5). Taken from the betas the pinned CLI bundles (Agent SDK 0.3.332, Claude Code
 * 2.1.332), without any that raises the price (context-1m, fast-mode, extended-cache-ttl,
 * server-side fallback, advisor-tool) or lets the provider reach out or hold state for the agent
 * (web search, web fetch, mcp-servers, files-api, code execution, tool search, computer use,
 * skills, containers, environments, memory). Each kept beta, with its reason:
 */
export const RUN_ALLOWED_BETAS: readonly string[] = Object.freeze([
  // Marks a Claude Code request; it adds no tool and changes no price.
  "claude-code-20250219",
  // Thinking between tool calls; its tokens are output tokens, within max_tokens.
  "interleaved-thinking-2025-05-14",
  // The reply's thinking comes back redacted; nothing is fetched, no price changes.
  "redact-thinking-2026-02-12",
  // The provider clears old tool results from the context; it can only shrink the input.
  "context-management-2025-06-27",
  // The output follows a JSON schema the request gives; standard prices, nothing fetched.
  "structured-outputs-2025-12-15",
  // output_config.effort: how much the model thinks; standard prices, within max_tokens.
  "effort-2025-11-24",
  // The effort per turn, as effort-2025-11-24.
  "per-turn-control-2026-07-01",
  // The usage names the thinking tokens; the prices do not change.
  "thinking-token-count-2026-05-13",
  // count_tokens, which costs nothing.
  "token-counting-2024-11-01",
]);
/**
 * Upper bound of a request's input tokens from its body size: a token is at least one byte of
 * the body, for any text (I-3 of P10b-1's final review). A tighter bound (half the bytes) held
 * for English but not for every text, so the reserve was no hard bound; this one is. Images and
 * PDFs, whose tokens the bytes do not bound, the proxy refuses (QAS-23).
 */
export function inputTokensBound(bodyBytes: number): number {
  return Math.ceil(bodyBytes);
}
