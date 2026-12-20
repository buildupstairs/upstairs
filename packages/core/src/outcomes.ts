// Why a scheduled run did not start (X1b). The runner writes one of these through
// record_agent_skip; the database refuses any other (unknown_reason).
export const SKIP_REASONS = [
  "closed",
  "review_waiting",
  "desk_full",
  "over_daily_cap",
  "over_pool_cap",
  "over_pool_month_cap",
  "no_founder",
  "not_configured",
  "over_agent_cap",
  "over_credit",
  "no_credit",
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

// What the founder reads as an agent's last outcome. The web app's copy file holds each code's
// text under `office.outcome`; core holds codes only.
export const OUTCOME_CODES = [
  "done",
  "failed_system",
  "failed_stale",
  "stopped_no_input",
  "stopped_run_limit",
  "paused_cap",
  "paused_credit",
  "waits_tomorrow",
  "waits_month",
  "waits_review",
  "waits_room",
  "not_open",
  "could_not_start",
] as const;
export type OutcomeCode = (typeof OUTCOME_CODES)[number];

export type RunStatus = "running" | "done" | "paused" | "deferred" | "failed";

/** The outcome of a cloud run; null while it is running. */
export function outcomeOfRun(run: {
  status: RunStatus;
  reason: string | null;
}): OutcomeCode | null {
  switch (run.status) {
    case "running":
      return null;
    case "done":
      return "done";
    case "failed":
      if (run.reason === "run_stale") return "failed_stale";
      if (run.reason === "agent_no_input") return "stopped_no_input";
      if (run.reason === "over_run_cap" || run.reason === "over_call_cap") {
        return "stopped_run_limit";
      }
      return "failed_system";
    case "paused":
      return run.reason === "over_credit" || run.reason === "no_credit"
        ? "paused_credit"
        : "paused_cap";
    case "deferred":
      return run.reason === "over_pool_month_cap" ? "waits_month" : "waits_tomorrow";
  }
}

const SKIP_OUTCOME: Record<SkipReason, OutcomeCode> = {
  closed: "not_open",
  review_waiting: "waits_review",
  desk_full: "waits_room",
  over_daily_cap: "waits_tomorrow",
  over_pool_cap: "waits_tomorrow",
  over_pool_month_cap: "waits_month",
  no_founder: "could_not_start",
  not_configured: "could_not_start",
  over_agent_cap: "paused_cap",
  over_credit: "paused_credit",
  no_credit: "paused_credit",
};

export function outcomeOfSkip(reason: SkipReason): OutcomeCode {
  return SKIP_OUTCOME[reason];
}
