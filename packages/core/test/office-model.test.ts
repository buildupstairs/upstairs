import { describe, expect, it } from "vitest";
import { buildOffice, type OfficeFacts } from "../src/office.ts";

const NOW = new Date("2026-12-09T07:00:00Z");
const agent = (slug: string, over: Partial<OfficeFacts["agents"][number]> = {}) => ({
  id: `id-${slug}`,
  slug,
  name: slug.toUpperCase(),
  role: "Role",
  room: "Growth",
  budgetMonthlyEur: 20,
  schedule: "daily 09:00",
  ...over,
});
const run = (
  slug: string,
  over: Partial<OfficeFacts["cloudRuns"][number]> = {},
): OfficeFacts["cloudRuns"][number] => ({
  agentId: `id-${slug}`,
  agentSlug: slug,
  status: "done",
  reason: null,
  startedAt: "2026-12-08T09:00:00Z",
  finishedAt: "2026-12-08T09:05:00Z",
  cardCode: "G04",
  ...over,
});
const facts = (over: Partial<OfficeFacts> = {}): OfficeFacts => ({
  companyId: "c1",
  timezone: "Europe/Brussels",
  now: NOW,
  version: 3,
  agents: [agent("ana")],
  cloudRuns: [],
  skips: [],
  openCards: [],
  reportsToday: [],
  plan: null,
  pausedSlugs: [],
  reviewWaiting: [],
  weekStarts: [],
  ...over,
});
const one = (f: OfficeFacts) => {
  const a = buildOffice(f).agents[0];
  if (!a) throw new Error("no agent");
  return a;
};

describe("buildOffice", () => {
  it("a running run is working", () => {
    const a = one(
      facts({
        cloudRuns: [run("ana", { status: "running", finishedAt: null, cardCode: null })],
      }),
    );
    expect(a.state).toBe("working");
    expect(a.outcome).toBeNull();
  });
  it("a failed run after a done run is failed, never idle", () => {
    const a = one(
      facts({
        cloudRuns: [
          run("ana"),
          run("ana", {
            status: "failed",
            reason: "sandbox_failed",
            startedAt: "2026-12-09T05:00:00Z",
            finishedAt: "2026-12-09T05:01:00Z",
            cardCode: null,
          }),
        ],
      }),
    );
    expect(a.state).toBe("failed");
    expect(a.outcome?.code).toBe("failed_system");
  });
  it("a skip older than a later done run loses", () => {
    const a = one(
      facts({
        cloudRuns: [run("ana")],
        skips: [{ agentId: "id-ana", reason: "closed", at: "2026-12-08T08:00:00Z" }],
      }),
    );
    expect(a.outcome?.code).toBe("done");
    expect(a.outcome?.cardCode).toBe("G04");
  });
  it("a skip newer than the last run wins (waits_review with the card code)", () => {
    const a = one(
      facts({
        cloudRuns: [run("ana")],
        skips: [{ agentId: "id-ana", reason: "review_waiting", at: "2026-12-09T06:00:00Z" }],
        reviewWaiting: [{ slug: "ana", cardCode: "G03" }],
      }),
    );
    expect(a.state).toBe("waits");
    expect(a.outcome).toMatchObject({ code: "waits_review", cardCode: "G03" });
  });
  it("desk_full carries the room and its open count", () => {
    const m = buildOffice(
      facts({
        skips: [{ agentId: "id-ana", reason: "desk_full", at: "2026-12-09T06:00:00Z" }],
        openCards: [
          { code: "G1", room: "Growth" },
          { code: "G2", room: "Growth" },
          { code: "S1", room: "Sales" },
        ],
      }),
    );
    expect(m.agents[0]?.outcome).toMatchObject({
      code: "waits_room",
      room: "Growth",
      openCount: 2,
    });
    expect(m.openCards).toBe(3);
    expect(m.openByRoom).toEqual({ Growth: 2, Sales: 1 });
  });
  // A present-tense outcome sets the state only while its cause holds (X1b-1 review I-1); the
  // outcome stays as the history line. NOW is 08:00 on Dec 9 in Brussels.
  describe("a past skip or deferral is no current state", () => {
    const skip = (reason: OfficeFacts["skips"][number]["reason"], at: string) => ({
      skips: [{ agentId: "id-ana", reason, at }],
    });
    it("waits_review only while that card is open", () => {
      const at = "2026-12-09T06:00:00Z";
      const approved = one(facts({ cloudRuns: [run("ana")], ...skip("review_waiting", at) }));
      expect(approved.state).toBe("idle");
      expect(approved.outcome).toMatchObject({ code: "waits_review", cardCode: null });
      const open = one(
        facts({ ...skip("review_waiting", at), reviewWaiting: [{ slug: "ana", cardCode: "G03" }] }),
      );
      expect(open.state).toBe("waits");
    });
    it("outcome.current says whether the outcome still holds", () => {
      const at = "2026-12-09T06:00:00Z";
      const approved = one(facts({ cloudRuns: [run("ana")], ...skip("review_waiting", at) }));
      expect(approved.outcome?.current).toBe(false);
      const open = one(
        facts({ ...skip("review_waiting", at), reviewWaiting: [{ slug: "ana", cardCode: "G03" }] }),
      );
      expect(open.outcome?.current).toBe(true);
      // a done run of an earlier day is history; one of today is current; a failure is current
      expect(one(facts({ cloudRuns: [run("ana")] })).outcome?.current).toBe(false);
      const today = run("ana", {
        startedAt: "2026-12-09T05:00:00Z",
        finishedAt: "2026-12-09T05:05:00Z",
      });
      expect(one(facts({ cloudRuns: [today] })).outcome?.current).toBe(true);
      const failed = run("ana", { status: "failed", reason: "error" });
      expect(one(facts({ cloudRuns: [failed] })).outcome?.current).toBe(true);
    });
    it("a deferred run waits for tomorrow only on the day it was deferred", () => {
      const deferred = (at: string) =>
        one(
          facts({
            cloudRuns: [
              run("ana", {
                status: "deferred",
                reason: "over_daily_cap",
                startedAt: at,
                finishedAt: at,
                cardCode: null,
              }),
            ],
          }),
        );
      const yesterday = deferred("2026-12-08T09:00:00Z");
      expect(yesterday.state).toBe("idle");
      expect(yesterday.outcome?.code).toBe("waits_tomorrow");
      expect(deferred("2026-12-09T06:00:00Z").state).toBe("waits");
    });
    it("a skip waits for tomorrow only on its day in the company's time zone", () => {
      // 22:30Z on Dec 8 is 23:30 in Brussels, still Dec 8; 23:30Z is 00:30 on Dec 9.
      expect(one(facts(skip("over_daily_cap", "2026-12-08T22:30:00Z"))).state).toBe("idle");
      expect(one(facts(skip("over_pool_cap", "2026-12-08T23:30:00Z"))).state).toBe("waits");
    });
    it("desk_full waits for room only on its day", () => {
      expect(one(facts(skip("desk_full", "2026-12-08T09:00:00Z"))).state).toBe("idle");
      expect(one(facts(skip("desk_full", "2026-12-09T06:00:00Z"))).state).toBe("waits");
    });
    it("waits for next month only within that month", () => {
      // 22:30Z on Nov 30 is 23:30 in Brussels, November; 23:30Z is 00:30 on Dec 1.
      expect(one(facts(skip("over_pool_month_cap", "2026-11-30T22:30:00Z"))).state).toBe("idle");
      expect(one(facts(skip("over_pool_month_cap", "2026-11-30T23:30:00Z"))).state).toBe("waits");
    });
    it("a past pause holds only while the agent is still paused", () => {
      const before = skip("over_agent_cap", "2026-12-08T09:00:00Z");
      const raised = one(facts(before));
      expect(raised.state).toBe("idle");
      expect(raised.outcome?.code).toBe("paused_cap");
      expect(one(facts({ ...before, pausedSlugs: ["ana"] })).state).toBe("paused");
      expect(one(facts(skip("over_credit", "2026-12-09T06:00:00Z"))).state).toBe("paused");
      const pausedRun = one(
        facts({
          cloudRuns: [run("ana", { status: "paused", reason: "over_agent_cap", cardCode: null })],
        }),
      );
      expect(pausedRun.state).toBe("idle");
    });
  });
  it("paused from the paused list without an outcome", () => {
    const a = one(facts({ pausedSlugs: ["ana"] }));
    expect(a.state).toBe("paused");
    expect(a.outcome).toBeNull();
  });
  it("cap 0 is own_tool", () => {
    expect(one(facts({ agents: [agent("ana", { budgetMonthlyEur: 0 })] })).state).toBe("own_tool");
  });
  it("a run finished today in the company's time zone is worked_today, yesterday's is not", () => {
    const tz = "America/Los_Angeles"; // 07:00Z is 23:00 on Dec 8
    const today = one(
      facts({
        timezone: tz,
        cloudRuns: [
          run("ana", { startedAt: "2026-12-09T06:00:00Z", finishedAt: "2026-12-09T06:30:00Z" }),
        ],
      }),
    );
    expect(today.state).toBe("worked_today");
    const yesterday = one(
      facts({
        timezone: tz,
        cloudRuns: [
          run("ana", { startedAt: "2026-12-08T06:00:00Z", finishedAt: "2026-12-08T06:30:00Z" }),
        ],
      }),
    );
    expect(yesterday.state).toBe("idle");
  });
  it("a local report today is worked_today", () => {
    const a = one(facts({ reportsToday: [{ agent: "ana", createdAt: "2026-12-09T06:00:00Z" }] }));
    expect(a.state).toBe("worked_today");
  });
  it("schedule null is not_scheduled", () => {
    expect(one(facts({ agents: [agent("ana", { schedule: null })] })).state).toBe("not_scheduled");
  });
  it("every agent idle renders no working state", () => {
    const m = buildOffice(facts({ agents: [agent("ana"), agent("bo")] }));
    expect(m.agents.map((a) => a.state)).toEqual(["idle", "idle"]);
    expect(m.agents.every((a) => a.nextRun !== null)).toBe(true);
  });
  it("plan items attach to their agent by slug", () => {
    const m = buildOffice(
      facts({
        agents: [agent("ana"), agent("bo")],
        plan: {
          weekStart: "2026-12-07",
          items: [
            { itemId: "i1", text: "A", agent: "ana", done: false },
            { itemId: "i2", text: "B", agent: "bo", done: true },
            { itemId: "i3", text: "C", agent: null, done: false },
          ],
        },
      }),
    );
    expect(m.agents[0]?.planItems).toEqual([{ itemId: "i1", text: "A" }]);
    expect(m.agents[1]?.planItems).toEqual([{ itemId: "i2", text: "B" }]);
    expect(m.plan?.items).toHaveLength(3);
  });
  it("recent holds drafts, non-done outcomes and week starts of the last 7 days, newest first", () => {
    const m = buildOffice(
      facts({
        cloudRuns: [
          run("ana", {
            startedAt: "2026-12-05T09:00:00Z",
            finishedAt: "2026-12-05T09:05:00Z",
            cardCode: "G01",
          }),
          run("ana", {
            startedAt: "2026-12-07T09:00:00Z",
            finishedAt: "2026-12-07T09:05:00Z",
            cardCode: "G02",
          }),
          run("ana", {
            startedAt: "2026-11-20T09:00:00Z",
            finishedAt: "2026-11-20T09:05:00Z",
            cardCode: "G00",
          }),
        ],
        skips: [{ agentId: "id-ana", reason: "closed", at: "2026-12-08T08:00:00Z" }],
        weekStarts: [
          { weekStart: "2026-11-30", at: "2026-12-03T08:00:00Z" },
          { weekStart: "2026-12-07", at: "2026-12-08T08:00:00Z" },
          { weekStart: "2026-11-23", at: "2026-11-24T08:00:00Z" },
        ],
      }),
    );
    expect(m.recent.drafts).toEqual([
      { code: "G02", at: "2026-12-07T09:05:00Z" },
      { code: "G01", at: "2026-12-05T09:05:00Z" },
    ]);
    expect(m.recent.outcomes).toEqual([
      { slug: "ana", code: "not_open", at: "2026-12-08T08:00:00Z" },
    ]);
    expect(m.recent.weekStarts.map((w) => w.weekStart)).toEqual(["2026-12-07", "2026-11-30"]);
  });
});
