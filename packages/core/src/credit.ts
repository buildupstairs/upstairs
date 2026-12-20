export const CREDIT_REFUSALS = [
  "no_credit",
  "agent_local",
  "agent_not_found",
  "run_not_found",
  "run_closed",
  "over_call_cap",
  "over_run_cap",
  "over_agent_cap",
  "over_credit",
  "over_daily_cap",
  "over_pool_cap",
  "over_pool_month_cap",
  "slot_taken",
  "agent_running",
  "run_timeout",
  "provider_unavailable",
  "review_waiting",
  "desk_full",
  "calls_open",
  "not_rewritable",
  "rewrite_taken",
] as const;
export type CreditRefusal = (typeof CREDIT_REFUSALS)[number];

export type RunEnd = "done" | "paused" | "deferred" | "failed";

/**
 * How a run ends when a call is refused: paused (the founder can act), deferred (tomorrow), failed.
 * RunEnd has no "no run": a begin refusal (slot_taken, agent_running, review_waiting, desk_full,
 * and provider_unavailable when refused at begin) writes no run, so the caller must not end one;
 * they map to "failed". over_daily_cap and over_pool_cap also refuse a begin (O-6 of P10b-2):
 * deferred, so no card, and the start counts them as skipped. over_pool_month_cap (Phase H, H11:
 * all companies' spend of the UTC month, the monthly pool cap) is mapped like over_pool_cap.
 * calls_open (a reserve while the run holds RUN_MAX_OPEN_CALLS open calls, P10b-2) fails the run. not_rewritable and rewrite_taken (P10b-3) refuse a rewrite's begin and
 * write no run: failed.
 */
export function endFor(refusal: CreditRefusal): RunEnd {
  switch (refusal) {
    case "over_agent_cap":
    case "over_credit":
      return "paused";
    case "over_daily_cap":
    case "over_pool_cap":
    case "over_pool_month_cap":
      return "deferred";
    case "no_credit":
    case "agent_local":
    case "agent_not_found":
    case "run_not_found":
    case "run_closed":
    case "over_call_cap":
    case "over_run_cap":
    case "slot_taken":
    case "agent_running":
    case "run_timeout":
    case "provider_unavailable":
    case "review_waiting":
    case "desk_full":
    case "calls_open":
    case "not_rewritable":
    case "rewrite_taken":
      return "failed";
    default: {
      const unreachable: never = refusal;
      return unreachable;
    }
  }
}

function partsIn(date: Date, timeZone: string): Record<string, number> {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(date);
  const out: Record<string, number> = {};
  for (const p of parts) if (p.type !== "literal") out[p.type] = Number(p.value);
  return out;
}

/** Offset of the zone from UTC at an instant, in ms. */
function offsetMs(date: Date, timeZone: string): number {
  const p = partsIn(date, timeZone);
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The instant the calendar month containing `now` began in `timeZone`. */
export function monthStart(now: Date, timeZone: string): Date {
  const p = partsIn(now, timeZone);
  const localMidnight = Date.UTC(p.year!, p.month! - 1, 1);
  let guess = localMidnight - offsetMs(now, timeZone);
  // One correction: the offset at the guess may differ from the offset at `now` (a clock change).
  guess = localMidnight - offsetMs(new Date(guess), timeZone);
  return new Date(guess);
}
