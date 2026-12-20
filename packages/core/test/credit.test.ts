import { describe, expect, it } from "vitest";
import {
  CREDIT_REFUSALS,
  CREDIT_STALE_MS,
  endFor,
  inputTokensBound,
  monthStart,
  RUN_MAX_INPUT_TOKENS,
  RUN_MAX_OPEN_CALLS,
  RUN_SANDBOX_MS,
  RUN_STALE_MS,
} from "../src/index.ts";

describe("endFor", () => {
  it("maps refusals to run ends", () => {
    expect(endFor("over_agent_cap")).toBe("paused");
    expect(endFor("over_credit")).toBe("paused");
    expect(endFor("over_daily_cap")).toBe("deferred");
    expect(endFor("over_pool_cap")).toBe("deferred");
    expect(endFor("over_pool_month_cap")).toBe("deferred");
    expect(endFor("over_call_cap")).toBe("failed");
    expect(endFor("no_credit")).toBe("failed");
  });
  it("covers all 21 refusals, P10b's ending failed", () => {
    expect(CREDIT_REFUSALS).toHaveLength(21);
    for (const refusal of CREDIT_REFUSALS) {
      expect(["done", "paused", "deferred", "failed"]).toContain(endFor(refusal));
    }
    for (const refusal of [
      "slot_taken",
      "agent_running",
      "run_timeout",
      "provider_unavailable",
      "review_waiting",
      "desk_full",
      "calls_open",
      "not_rewritable",
      "rewrite_taken",
    ] as const) {
      expect(CREDIT_REFUSALS).toContain(refusal);
      expect(endFor(refusal)).toBe("failed");
    }
  });
});

describe("run constants", () => {
  it("lets a run hold two calls open at once (D5)", () => {
    expect(RUN_MAX_OPEN_CALLS).toBe(2);
  });
  it("gives a run five minutes of sandbox (decision 695)", () => {
    expect(RUN_SANDBOX_MS).toBe(300_000);
    expect(RUN_STALE_MS).toBe(900_000);
  });
  it("makes a reservation stale after 10 minutes", () => {
    expect(CREDIT_STALE_MS).toBe(600_000);
  });
  it("makes a run stale after its sandbox time and a stale call", () => {
    expect(RUN_STALE_MS).toBe(RUN_SANDBOX_MS + CREDIT_STALE_MS);
  });
  it("bounds input tokens by the body bytes: a token is at least one byte (I-3)", () => {
    expect(inputTokensBound(5)).toBe(5);
    expect(inputTokensBound(0)).toBe(0);
    expect(inputTokensBound(41_230)).toBe(41_230);
  });
  it("accepts a 200 KB body and no more (I-3)", () => {
    expect(RUN_MAX_INPUT_TOKENS).toBe(200_000);
    expect(inputTokensBound(200_000)).toBeLessThanOrEqual(RUN_MAX_INPUT_TOKENS);
    expect(inputTokensBound(200_001)).toBeGreaterThan(RUN_MAX_INPUT_TOKENS);
  });
});

describe("monthStart", () => {
  it("finds the local month start across a clock change", () => {
    expect(monthStart(new Date("2026-10-31T23:10:00Z"), "Europe/Brussels").toISOString()).toBe(
      "2026-10-31T23:00:00.000Z",
    );
    expect(monthStart(new Date("2026-10-31T22:30:00Z"), "Europe/Brussels").toISOString()).toBe(
      "2026-09-30T22:00:00.000Z",
    );
    expect(monthStart(new Date("2026-11-15T12:00:00Z"), "UTC").toISOString()).toBe(
      "2026-11-01T00:00:00.000Z",
    );
  });
});
