import { describe, expect, it } from "vitest";
import {
  OUTCOME_CODES,
  SKIP_REASONS,
  outcomeOfRun,
  outcomeOfSkip,
  type OutcomeCode,
} from "../src/outcomes.ts";

describe("outcomeOfRun", () => {
  it.each([
    ["running", null, null],
    ["done", null, "done"],
    ["failed", "run_stale", "failed_stale"],
    ["failed", "agent_no_input", "stopped_no_input"],
    ["failed", "over_run_cap", "stopped_run_limit"],
    ["failed", "over_call_cap", "stopped_run_limit"],
    ["failed", "sandbox_failed", "failed_system"],
    ["failed", "agent_whatever", "failed_system"],
    ["failed", null, "failed_system"],
    ["paused", "over_agent_cap", "paused_cap"],
    ["paused", "something_else", "paused_cap"],
    ["paused", null, "paused_cap"],
    ["paused", "over_credit", "paused_credit"],
    ["paused", "no_credit", "paused_credit"],
    ["deferred", "over_daily_cap", "waits_tomorrow"],
    ["deferred", "over_pool_cap", "waits_tomorrow"],
    ["deferred", "over_pool_month_cap", "waits_month"],
  ] as const)("%s + %s -> %s", (status, reason, code) => {
    expect(outcomeOfRun({ status, reason })).toBe(code);
  });
});

describe("outcomeOfSkip", () => {
  const table: Record<(typeof SKIP_REASONS)[number], OutcomeCode> = {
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
  it("maps every skip reason to a known code", () => {
    for (const reason of SKIP_REASONS) {
      expect(outcomeOfSkip(reason)).toBe(table[reason]);
      expect(OUTCOME_CODES).toContain(outcomeOfSkip(reason));
    }
  });
  it("lists the codes verbatim", () => {
    expect([...OUTCOME_CODES]).toEqual([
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
    ]);
  });
});
