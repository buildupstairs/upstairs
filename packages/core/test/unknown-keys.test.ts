import { describe, expect, it } from "vitest";
import { type Agent, parseAgent, renderAgent, unknownAgentKeys } from "../src/agent.ts";
import { type Plan, parsePlan, renderPlan, unknownPlanFields } from "../src/plan.ts";
import type { Result } from "../src/result.ts";
import { mergeState } from "../src/sync/merge.ts";
import { misspeltFields } from "../src/sync/misspelt.ts";
import { type SyncedState, stateRecords } from "../src/sync/records.ts";
import { parseBaseCopy, renderBaseCopy, wireState } from "../src/sync/state.ts";
import { SyncPullSchema, SyncPushSchema, SyncRecordSchema } from "../src/sync/wire.ts";
import { baseState, clone } from "./sync/fixture.ts";

// 0.1.2 reads keys it does not know at the top of plan.md and in an agent file, `metric` and
// `budget` included (founder, 2026-12-21, 21:43): they stay when the file is written again, sync
// keeps them in the files and sends them nowhere, and the known fields stay strict.

const PLAN = "upstairs/plan.md";
const AGENT = "upstairs/agents/juno.md";

function must<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.issues.map((i) => i.message).join("; "));
  return result.value;
}

const planText = (extra = "") =>
  `---\nweek_start: 2026-12-14\n${extra}items:\n  - id: P1\n    text: x\n    done: false\n---\nNotes.\n`;
const agentText = (extra = "", metric = "", budget = "") =>
  `---\nrole: growth-seo\nname: Juno\nroom: growth\ngoal: Three articles\nmetric:\n  source: search_console\n  key: clicks_7d\n${metric}budget:\n  monthly_eur: 10\n${budget}${extra}---\nWrite.\n`;

describe("the plan's own unknown keys", () => {
  it("are kept apart and written back, whatever their shape", () => {
    const plan = must(parsePlan(planText("theme: launch\nreview:\n  day: friday\n"), PLAN));
    expect(plan.unknown).toEqual({ theme: "launch", review: { day: "friday" } });
    expect(must(parsePlan(renderPlan(plan), PLAN))).toEqual(plan);
    expect(unknownPlanFields(plan)).toEqual([{ keys: ["theme", "review"] }]);
  });

  it("never replace the body's notes, though a key has that name", () => {
    const plan = must(parsePlan(planText("notes: from a key\n"), PLAN));
    expect(plan.notes).toBe("Notes.\n");
    expect(plan.unknown).toEqual({ notes: "from a key" });
    expect(must(parsePlan(renderPlan(plan), PLAN))).toEqual(plan);
  });

  it("leave the known fields strict, and a plan without them as it was", () => {
    for (const bad of ["small_minutes: soon\n", "small_minutes: 0\n", "quarter_goal: 3\n"])
      expect(parsePlan(planText(bad), PLAN).ok, bad).toBe(false);
    expect(parsePlan("---\nweek_starts: 2026-12-14\n---\n", PLAN).ok).toBe(false);
    expect(must(parsePlan(planText(), PLAN))).not.toHaveProperty("unknown");
  });
});

describe("an agent file's unknown keys", () => {
  it("are kept apart and written back, in metric and budget too", () => {
    const text = agentText("tone: calm\n", "  window: 7\n", "  share: 40\n");
    const agent = must(parseAgent(text, AGENT));
    expect(agent.unknown).toEqual({ tone: "calm", metric: { window: 7 }, budget: { share: 40 } });
    expect(agent.metric).toEqual({ source: "search_console", key: "clicks_7d" });
    expect(agent.budget).toEqual({ monthly_eur: 10 });
    expect(must(parseAgent(renderAgent(agent), AGENT))).toEqual(agent);
    expect(unknownAgentKeys(agent)).toEqual(["tone", "metric.window", "budget.share"]);
  });

  it("never replace the slug or the job, though a key has that name", () => {
    const agent = must(parseAgent(agentText("slug: other\njob: none\n"), AGENT));
    expect([agent.slug, agent.job]).toEqual(["juno", "Write.\n"]);
    expect(agent.unknown).toEqual({ slug: "other", job: "none" });
  });

  it("leave the known fields strict, and an agent without them as it was", () => {
    const text = agentText();
    for (const [from, to] of [
      ["room: growth", "room: attic"],
      ["name: Juno", "nam: Juno"],
      ["monthly_eur: 10", "monthly_eur: ten"],
      ["monthly_eur: 10", "monthly: 10"],
      ["  key: clicks_7d", "  keys: clicks_7d"],
    ] as const)
      expect(parseAgent(text.replace(from, to), AGENT).ok, to).toBe(false);
    expect(must(parseAgent(text, AGENT))).not.toHaveProperty("unknown");
  });
});

describe("sync", () => {
  const firstPlan = (s: SyncedState): Plan => {
    if (s.plan === undefined) throw new Error("the fixture has no plan");
    return s.plan;
  };
  const firstAgent = (s: SyncedState): Agent => {
    const [agent] = s.agents;
    if (agent === undefined) throw new Error("the fixture has no agent");
    return agent;
  };
  const files = (): SyncedState => {
    const s = clone(baseState());
    firstPlan(s).unknown = { theme: "launch" };
    firstAgent(s).unknown = { tone: "calm", metric: { window: 7 } };
    return s;
  };

  it("keeps them in the files with nothing to send, with and without a base", () => {
    const local = files();
    for (const base of [null, baseState(), local]) {
      const result = mergeState(base, local, baseState());
      expect(result.state).toEqual(local);
      expect([result.toRemote, result.toFiles, result.notes]).toEqual([[], [], []]);
    }
  });

  it("keeps them beside a Desk edit of the same plan and agent", () => {
    const local = files();
    const remote = baseState();
    firstPlan(remote).quarter_goal = "50 paying customers";
    firstAgent(remote).goal = "Edited on the Desk";
    const { state, notes } = mergeState(local, local, remote);
    expect(firstPlan(state)).toMatchObject({
      quarter_goal: "50 paying customers",
      unknown: { theme: "launch" },
    });
    expect(firstAgent(state)).toMatchObject({
      goal: "Edited on the Desk",
      unknown: { tone: "calm", metric: { window: 7 } },
    });
    expect(notes).toEqual([]);
  });

  it("keeps the plan's own ones when the Desk starts a later week", () => {
    const local = files();
    const remote = baseState();
    firstPlan(remote).week_start = "2026-11-23";
    const plan = firstPlan(mergeState(local, local, remote).state);
    expect(plan.week_start).toBe("2026-11-23");
    expect(plan.unknown).toEqual({ theme: "launch" });
  });

  it("removes an agent the Desk removed, though its file has unknown keys", () => {
    const local = files();
    const remote = baseState();
    const { slug } = firstAgent(remote);
    remote.agents = remote.agents.filter((a) => a.slug !== slug);
    const result = mergeState(baseState(), local, remote);
    expect(result.state.agents.some((a) => a.slug === slug)).toBe(false);
    expect(result.notes).toEqual([]);
  });

  it("carries none over the wire, which stays strict", () => {
    const state = files();
    for (const record of stateRecords(state)) {
      expect(JSON.stringify(record)).not.toMatch(/"unknown"|"theme"|"tone"|"window"/);
      expect(SyncRecordSchema.safeParse(record).success, record.key).toBe(true);
    }
    const pull = {
      company_id: "ad516070-8e92-43a4-aebf-3a4b5c6d7e8f",
      revision: 1,
      revisions: {},
      held: { decisions: [], nextSeq: {} },
    };
    const planOnly = { ...baseState(), plan: firstPlan(state) };
    const agentOnly = { ...baseState(), agents: state.agents };
    for (const s of [planOnly, agentOnly]) {
      expect(SyncPushSchema.safeParse({ op: "import", state: s }).success).toBe(false);
      expect(SyncPullSchema.safeParse({ ...pull, state: s }).success).toBe(false);
      expect(SyncPushSchema.safeParse({ op: "import", state: wireState(s) }).success).toBe(true);
    }
    expect(wireState(state)).toEqual(baseState());
  });

  it("sees a known field lost to a new unknown key, and names both", () => {
    const base = baseState();
    firstAgent(base).schedule = "weekdays 09:00";
    const local = clone(base);
    firstPlan(local).items = [];
    firstPlan(local).unknown = { item: [] };
    delete firstAgent(local).schedule;
    firstAgent(local).unknown = { schedulee: "weekdays 09:00" };
    const issues = misspeltFields(base, local);
    expect(issues.map((i) => i.path)).toEqual([
      "upstairs/plan.md",
      `upstairs/agents/${firstAgent(base).slug}.md`,
    ]);
    expect(issues[0]?.message).toContain("items is gone since your last sync, and item is new");
    expect(issues[1]?.message).toContain("schedule is gone since your last sync, and schedulee");
  });

  it("sees small_minutes fall back to its default beside a new unknown key", () => {
    const base = baseState();
    firstPlan(base).small_minutes = 45;
    const local = clone(base);
    firstPlan(local).small_minutes = 30;
    expect(misspeltFields(base, local)).toEqual([]);
    firstPlan(local).unknown = { small_minute: 45 };
    expect(misspeltFields(base, local)[0]?.message).toContain("small_minutes is gone");
  });

  it("lets a new unknown key alone, a field taken out alone, a new week and a first sync pass", () => {
    const base = baseState();
    const extra = files();
    const without = clone(base);
    firstPlan(without).items = [];
    const both = clone(without);
    firstPlan(both).unknown = { item: [] };
    const nextWeek = clone(both);
    firstPlan(nextWeek).week_start = "2026-11-23";
    for (const local of [extra, without, nextWeek]) expect(misspeltFields(base, local)).toEqual([]);
    expect(misspeltFields(null, both)).toEqual([]);
    // Known at the last sync already: the field was then taken out on its own.
    const kept = clone(base);
    firstPlan(kept).unknown = { item: [] };
    expect(misspeltFields(kept, both)).toEqual([]);
  });

  it("round-trips them in this machine's base", () => {
    const copy = { revision: 3, state: files() };
    expect(must(parseBaseCopy(renderBaseCopy(copy)))).toEqual(copy);
  });
});
