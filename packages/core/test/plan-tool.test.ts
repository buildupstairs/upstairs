import { describe, expect, it } from "vitest";
import { PLAN_TOOLS, parsePlan, renderPlan, type Plan, unknownPlanFields } from "../src/plan.ts";
import { mergeState, type RemoteState } from "../src/sync/merge.ts";
import { type SyncedState, stateRecords } from "../src/sync/records.ts";
import { wireState } from "../src/sync/state.ts";
import { SyncPullSchema, SyncPushSchema, SyncRecordSchema } from "../src/sync/wire.ts";
import { baseState, clone } from "./sync/fixture.ts";

// Plan shares per tool, option A (founder, 2026-12-21): an optional `tool` on a plan item at
// format 1, one of five fixed values, that the file owns (the database does not hold it). And
// 0.1.2 reads a plan item's unknown keys tolerantly: they stay when the file is written again,
// and doctor notes them with a hint to update; the known fields stay strict.

const PATH = "upstairs/plan.md";
const planText = (item: string) => `---\nweek_start: 2026-12-14\nitems:\n${item}---\nNotes.\n`;

function must(text: string): Plan {
  const parsed = parsePlan(text, PATH);
  if (!parsed.ok) throw new Error(parsed.issues.map((i) => i.message).join("; "));
  return parsed.value;
}

describe("a plan item's tool", () => {
  it("is one of five fixed values", () => {
    expect(PLAN_TOOLS).toEqual(["claude", "claude-code", "codex", "chatgpt", "other"]);
  });

  it("is read at format 1 and written back in its place", () => {
    const text = planText(
      "  - id: P1\n    text: Write the tests\n    tool: codex\n    done: false\n",
    );
    const plan = must(text);
    expect(plan.items[0]).toEqual({
      id: "P1",
      text: "Write the tests",
      tool: "codex",
      done: false,
    });
    expect(renderPlan(plan)).toBe(text);
  });

  it("refuses any other value, a tool by another name included", () => {
    for (const tool of ["cursor", "Codex", "claude code", ""]) {
      const text = planText(`  - id: P1\n    text: x\n    tool: "${tool}"\n    done: false\n`);
      expect(parsePlan(text, PATH).ok, tool).toBe(false);
    }
  });
});

describe("a plan item's unknown keys (0.1.2)", () => {
  const text = planText(
    "  - id: P1\n    text: x\n    agent: wren\n    owner_note: from a newer upstairs\n    reach: [1, 2]\n    done: false\n",
  );

  it("are read, kept apart and written back unchanged", () => {
    const plan = must(text);
    expect(plan.items[0]?.unknown).toEqual({ owner_note: "from a newer upstairs", reach: [1, 2] });
    expect(must(renderPlan(plan))).toEqual(plan);
    expect(unknownPlanFields(plan)).toEqual([{ id: "P1", keys: ["owner_note", "reach"] }]);
  });

  it("leave the known fields strict", () => {
    expect(parsePlan(planText("  - id: P1\n    text: 3\n    done: false\n"), PATH).ok).toBe(false);
    expect(parsePlan(planText("  - id: X1\n    text: x\n    done: false\n"), PATH).ok).toBe(false);
    expect(parsePlan(planText("  - id: P1\n    text: x\n    done: maybe\n"), PATH).ok).toBe(false);
    // Format 2's fields are known to this version, so format 1 still refuses them.
    expect(
      parsePlan(planText("  - id: P1\n    text: x\n    mode: quick\n    done: false\n"), PATH).ok,
    ).toBe(false);
  });
});

describe("sync keeps what the file owns", () => {
  const withShares = (s: SyncedState): SyncedState => {
    const copy = clone(s);
    const [first, second] = copy.plan?.items ?? [];
    if (first) first.tool = "claude-code";
    if (second) second.unknown = { owner_note: "kept" };
    return copy;
  };
  const stripped = (s: SyncedState): RemoteState => {
    const copy = clone(s);
    for (const item of copy.plan?.items ?? []) {
      delete item.tool;
      delete item.unknown;
    }
    return copy;
  };

  it("sends neither to the database: the records carry the database's fields only", () => {
    const records = stateRecords(withShares(baseState())).filter((r) => r.kind === "plan_item");
    expect(records.length).toBeGreaterThan(0);
    for (const record of records) {
      expect(record.value).not.toHaveProperty("tool");
      expect(record.value).not.toHaveProperty("unknown");
      expect(SyncRecordSchema.safeParse(record).success).toBe(true);
    }
  });

  it("keeps both in the files after a sync, with no change to send and no note", () => {
    const local = withShares(baseState());
    for (const base of [null, local]) {
      const result = mergeState(base, local, stripped(local));
      expect(result.state.plan?.items).toEqual(local.plan?.items);
      expect(result.notes).toEqual([]);
      expect(result.toRemote).toEqual([]);
      expect(result.toFiles).toEqual([]);
    }
  });

  it("keeps them beside a Desk edit of the same item", () => {
    const local = withShares(baseState());
    const remote = stripped(local);
    const first = remote.plan?.items[0];
    if (first) first.text = "Edited on the Desk";
    const result = mergeState(local, local, remote);
    expect(result.state.plan?.items[0]).toMatchObject({
      text: "Edited on the Desk",
      tool: "claude-code",
    });
  });

  it("sends no change when only a tool was set in the file", () => {
    const base = baseState();
    const local = withShares(base);
    const result = mergeState(base, local, stripped(base));
    expect(result.toRemote).toEqual([]);
    expect(result.toFiles).toEqual([]);
    expect(result.notes).toEqual([]);
    expect(result.state.plan?.items[0]?.tool).toBe("claude-code");
  });

  it.each([
    ["with a base", true],
    ["on a first sync, with no base", false],
  ])(
    "moves an item's own fields to its new number, and gives the Desk's item none (%s)",
    (_name, withBase) => {
      // The fixture holds P1 to P4, so both sides add their own P5 and P6.
      const base = baseState();
      const local = clone(base);
      local.plan?.items.push(
        { id: "P5", text: "Write the tests", tool: "codex", done: false },
        { id: "P6", text: "Fix the date field", unknown: { reach: 1 }, done: false },
      );
      const remote = clone(base);
      remote.plan?.items.push(
        { id: "P5", text: "A Desk item", done: false },
        { id: "P6", text: "Another Desk item", done: false },
      );
      const result = mergeState(withBase ? base : null, local, remote);
      expect(result.state.plan?.items.slice(4)).toEqual([
        { id: "P5", text: "A Desk item", done: false },
        { id: "P6", text: "Another Desk item", done: false },
        { id: "P7", text: "Write the tests", tool: "codex", done: false },
        { id: "P8", text: "Fix the date field", unknown: { reach: 1 }, done: false },
      ]);
      for (const change of result.toRemote)
        expect(JSON.stringify(change)).not.toMatch(/"tool"|"unknown"/);
    },
  );

  it("keeps a later week of the files whole, and takes the Desk's later week as it is", () => {
    const local = withShares(baseState());
    const earlier = stripped(local);
    if (earlier.plan) earlier.plan.week_start = "2026-11-02";
    expect(mergeState(local, local, earlier).state.plan?.items[0]?.tool).toBe("claude-code");
    const later = stripped(local);
    if (later.plan) later.plan.week_start = "2026-11-23";
    expect(mergeState(local, local, later).state.plan?.items[0]).not.toHaveProperty("tool");
  });
});

describe("the sync wire", () => {
  it("carries the database's fields of a plan item only, strictly, in the import and the pull", () => {
    const state = withSharesState();
    expect(SyncPushSchema.safeParse({ op: "import", state }).success).toBe(false);
    expect(SyncPushSchema.safeParse({ op: "import", state: wireState(state) }).success).toBe(true);
    const pull = {
      company_id: "ad516070-8e92-43a4-aebf-3a4b5c6d7e8f",
      revision: 1,
      revisions: {},
      held: { decisions: [], nextSeq: {} },
    };
    expect(SyncPullSchema.safeParse({ ...pull, state }).success).toBe(false);
    expect(SyncPullSchema.safeParse({ ...pull, state: wireState(state) }).success).toBe(true);
  });
});

function withSharesState(): SyncedState {
  const s = clone(baseState());
  const first = s.plan?.items[0];
  if (first) {
    first.tool = "codex";
    first.unknown = { reach: "weekly" };
  }
  return s;
}
