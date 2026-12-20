import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  addItem,
  findItem,
  isPlanCurrent,
  newWeek,
  nextItemId,
  parsePlan,
  setItemDone,
  weekStart,
  type Plan,
} from "../src/index.ts";

const text = readFileSync(new URL("./fixtures/lumen/upstairs/plan.md", import.meta.url), "utf8");
const parsed = parsePlan(text, "upstairs/plan.md");
if (!parsed.ok) throw new Error("fixture plan does not parse");
const lumen: Plan = parsed.value;

function plan(items: Plan["items"]): Plan {
  return { week_start: "2026-11-09", small_minutes: 30, items, notes: "n\n" };
}

describe("plan logic", () => {
  it("finds the Monday", () => {
    expect(weekStart(new Date("2026-11-08T23:30:00Z"))).toBe("2026-11-02");
    expect(weekStart(new Date("2026-11-09T00:00:00Z"))).toBe("2026-11-09");
    expect(weekStart(new Date("2026-12-31T12:00:00Z"))).toBe("2026-12-28");
  });

  it("knows a stale plan", () => {
    expect(isPlanCurrent(lumen, new Date("2026-11-13T10:00:00Z"))).toBe(true);
    expect(isPlanCurrent(lumen, new Date("2026-11-16T10:00:00Z"))).toBe(false);
  });

  it("numbers items after the highest id", () => {
    expect(nextItemId(plan([]))).toBe("P1");
    const p = plan([
      { id: "P1", text: "a", done: false },
      { id: "P4", text: "b", done: false },
    ]);
    expect(nextItemId(p)).toBe("P5");
  });

  it("carries open items into a new week", () => {
    const p = plan([
      { id: "P1", text: "a", done: true },
      { id: "P2", text: "b", agent: "x", done: false },
    ]);
    const next = newWeek(p, new Date("2026-11-16T09:00:00Z"));
    expect(next.items).toEqual([{ id: "P2", text: "b", agent: "x", done: false }]);
    expect(next.week_start).toBe("2026-11-16");
    expect(next.small_minutes).toBe(30);
    expect(next.notes).toBe("n\n");
  });

  it("drops done items even in the same week", () => {
    const p = plan([{ id: "P1", text: "a", done: true }]);
    expect(newWeek(p, new Date("2026-11-10T09:00:00Z")).items).toEqual([]);
  });

  it("does not change its input", () => {
    const before = structuredClone(lumen);
    const added = addItem(lumen, { text: "new" });
    expect(lumen).toEqual(before);
    expect(lumen.items).toHaveLength(before.items.length);
    expect(added.items).toHaveLength(before.items.length + 1);
    const last = added.items[added.items.length - 1];
    expect(last).toEqual({ id: nextItemId(lumen), text: "new", done: false });
    expect("agent" in (last ?? {})).toBe(false);
    setItemDone(lumen, lumen.items[0]?.id ?? "P1", true);
    expect(lumen).toEqual(before);
  });

  it("keeps the agent when given", () => {
    const added = addItem(plan([]), { text: "t", agent: "scout" });
    expect(added.items[0]).toEqual({ id: "P1", text: "t", agent: "scout", done: false });
  });

  it("sets an item done and finds it", () => {
    const p = plan([{ id: "P1", text: "a", done: false }]);
    const r = setItemDone(p, "P1", true);
    expect(r.ok && r.value.items[0]?.done).toBe(true);
    expect(findItem(p, "P1")?.text).toBe("a");
    expect(findItem(p, "P2")).toBeUndefined();
  });

  it("refuses an unknown item", () => {
    const r = setItemDone(lumen, "P9", true);
    expect(r).toEqual({
      ok: false,
      issues: [{ path: "upstairs/plan.md", message: "P9 is not in the plan" }],
    });
  });
});
