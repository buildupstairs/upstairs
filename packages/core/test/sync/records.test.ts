import { describe, expect, it } from "vitest";
import {
  diffStates,
  sameValue,
  stateRecords,
  syncedState,
  type SyncedState,
} from "../../src/sync/records.ts";
import { baseState, clone } from "./fixture.ts";

describe("stateRecords", () => {
  it("lists a state as records by identity, in file order", () => {
    const records = stateRecords(baseState());
    expect(records.map((r) => r.key)).toEqual([
      "company.md",
      "plan.md 2026-11-16",
      "plan.md 2026-11-16 P1",
      "plan.md 2026-11-16 P2",
      "plan.md 2026-11-16 P3",
      "plan.md 2026-11-16 P4",
      "agents/juno.md",
      "memory/customers.md",
      "decisions.md D1",
      "decisions.md D2",
      "decisions.md D3",
      "decisions.md D4",
      "decisions.md D5",
      "decisions.md D6",
      "parked.md I1",
      "desk.md G07",
      "desk.md P12",
      "runs.md A1",
    ]);
  });

  it("gives the plan record no items and each item its week", () => {
    const records = stateRecords(baseState());
    const plan = records.find((r) => r.key === "plan.md 2026-11-16");
    expect(plan?.kind).toBe("plan");
    expect(plan?.value).not.toHaveProperty("items");
    const item = records.find((r) => r.key === "plan.md 2026-11-16 P2");
    expect(item).toEqual({
      kind: "plan_item",
      key: "plan.md 2026-11-16 P2",
      week_start: "2026-11-16",
      value: { id: "P2", text: "Call five trial users", done: true },
    });
  });

  it("keeps an agent's skills inside its record", () => {
    const agent = stateRecords(baseState()).find((r) => r.key === "agents/juno.md");
    expect(agent?.kind === "agent" && agent.value.skills).toEqual(["seo-brief", "writing-rules"]);
  });

  it("gives a company without a profile or a plan no record for them", () => {
    const state: SyncedState = { ...clone(baseState()) };
    delete state.company;
    delete state.plan;
    expect(stateRecords(state).map((r) => r.key)[0]).toBe("agents/juno.md");
  });
});

describe("diffStates", () => {
  it("finds no change between equal states", () => {
    expect(diffStates(baseState(), baseState())).toEqual([]);
  });

  it("lists changes and additions in the new state's order, then removals", () => {
    const from = baseState();
    const to = clone(from);
    to.desk.shift();
    to.runs.push({ ...clone(from.runs[0]!), id: "A2" });
    to.company!.voice = "Short";
    const changes = diffStates(from, to);
    expect(changes.map((c) => [c.key, c.before !== undefined, c.after !== undefined])).toEqual([
      ["company.md", true, true],
      ["runs.md A2", false, true],
      ["desk.md G07", true, false],
    ]);
  });

  it("sends new cards in number order within each room, whatever the file's order", () => {
    const from = baseState();
    const to = clone(from);
    const card = (code: string) => ({ ...clone(from.desk[0]!), code, title: `Card ${code}` });
    // desk.md lists the newest first: C91 above C90, and G09 above G08 around a change.
    to.desk = [card("C91"), card("G09"), card("C90"), card("G08"), ...to.desk];
    to.company!.voice = "Short";
    const keys = diffStates(from, to).map((c) => c.key);
    expect(keys).toEqual([
      "company.md",
      "desk.md C90",
      "desk.md C91",
      "desk.md G08",
      "desk.md G09",
    ]);
  });
});

describe("diffStates and the weeks", () => {
  it("lists a new week's plan as additions, and never an older week's removal", () => {
    const from = baseState();
    const to = clone(from);
    to.plan = {
      week_start: "2026-11-23",
      small_minutes: 30,
      items: [{ id: "P1", text: "New", done: false }],
      notes: "",
    };
    expect(diffStates(from, to).map((c) => [c.key, c.before === undefined])).toEqual([
      ["plan.md 2026-11-23", true],
      ["plan.md 2026-11-23 P1", true],
    ]);
  });

  it("sends no plan removal when plan.md is missing, and keeps the week's items", () => {
    // The database refuses any plan removal (older_week): one would fail every sync until
    // plan.md is back.
    const from = baseState();
    const to = clone(from);
    delete to.plan;
    to.runs.push({ ...clone(from.runs[0]!), id: "A2" });
    expect(diffStates(from, to).map((c) => c.key)).toEqual(["runs.md A2"]);
  });

  it("sends no company removal when company.md is missing or broken", () => {
    // The database refuses it with bad_change: one would block every sync until company.md is
    // back, which is office work for the founder (A3's review).
    const from = baseState();
    const to = clone(from);
    delete to.company;
    expect(diffStates(from, to)).toEqual([]);
  });

  it("never sends a plan removal, whatever week the new state's plan has", () => {
    const from = baseState();
    const to = clone(from);
    to.plan = { ...clone(from.plan!), week_start: "2026-11-09", items: [] };
    expect(
      diffStates(from, to).filter((c) => c.after === undefined && c.before?.kind === "plan"),
    ).toEqual([]);
  });

  it("still removes an item of the same week", () => {
    const from = baseState();
    const to = clone(from);
    to.plan!.items.pop();
    expect(diffStates(from, to).map((c) => [c.key, c.after === undefined])).toEqual([
      ["plan.md 2026-11-16 P4", true],
    ]);
  });
});

describe("sameValue", () => {
  it("compares objects by their keys, whatever the order, and arrays by order", () => {
    expect(sameValue({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(sameValue({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    expect(sameValue({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameValue(undefined, null)).toBe(false);
  });
});

describe("syncedState", () => {
  it("refuses a state with a list that did not load", () => {
    const { decisions: _left, ...rest } = baseState();
    expect(syncedState(rest)).toBeUndefined();
    expect(syncedState(baseState())).toEqual(baseState());
  });
});
