import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { checkPlan, getCompanyContext, loadState, type Tool } from "@upstairs/core/mcp";
import { afterEach, describe, expect, it } from "vitest";
import { lumenFolder, removeLumenFolders } from "../../core/test/mcp/helpers.ts";
import { TOOL_CASES } from "../../core/test/mcp/tool-cases.ts";
import { mcpContext } from "../src/commands/mcp.ts";
import { makeIo } from "./helpers.ts";
import { lumenFolderInWeek, moveDate, moveDates } from "./inspector/lumen-week.ts";

// The helper of the stdio Inspector suite that moves Lumen to the current
// week. Its "today" here is fixed in a later week; the tools run on a
// FolderStore with that clock, through the context `upstairs mcp` builds.

/** Wednesday 2026-11-11, noon local time: in Lumen's own plan week. */
const FIXTURE_DAY = new Date(2026, 10, 11, 12);
/** Monday 2026-11-23, noon local time: two weeks later. */
const LATER_DAY = new Date(2026, 10, 23, 12);

afterEach(async () => {
  await removeLumenFolders();
});

/** What `tool` answers to `input` in the folder at `root` on `now`, as the stdio server would. */
function answer(tool: Tool, input: Record<string, unknown>, root: string, now: Date) {
  return tool.call(
    input,
    mcpContext(root, makeIo(root, { now: () => now }), () => "test"),
  );
}

function caseOf(name: string): Record<string, unknown> {
  const found = TOOL_CASES.find((c) => c.tool === name);
  if (!found) throw new Error(`no case for ${name}`);
  return found.valid;
}

/** The answer with every date moved by `days`, as the fixture's dates moved. */
function moved<T>(value: T, days: number): T {
  return JSON.parse(moveDates(JSON.stringify(value), days)) as T;
}

describe("moveDate", () => {
  it("moves a date by whole days across a month", () => {
    expect(moveDate("2026-11-30", 1)).toBe("2026-12-01");
    expect(moveDate("2026-11-09", 14)).toBe("2026-11-23");
    expect(moveDate("2026-11-09", -7)).toBe("2026-11-02");
  });

  it("refuses a string that is no calendar date", () => {
    expect(() => moveDate("2026-02-30", 7)).toThrow("2026-02-30 is not a calendar date");
  });
});

describe("lumenFolderInWeek", () => {
  it("moves every date of Lumen to the week of today, and the copy loads cleanly", async () => {
    const { root, week, days } = await lumenFolderInWeek(LATER_DAY);
    expect(week).toBe("2026-11-23");
    expect(days).toBe(14);
    const { state, issues } = await loadState(root);
    expect(issues).toEqual([]);
    expect(state.plan?.week_start).toBe("2026-11-23");
    expect(state.parked?.map((i) => [i.id, i.date, i.plan_week])).toEqual([
      ["I1", "2026-11-18", "2026-11-16"],
    ]);
    expect(state.desk?.map((c) => [c.code, c.date, c.source])).toEqual([
      ["G07", "2026-11-21", "run 2026-11-21"],
      ["P12", "2026-11-20", "guard"],
    ]);
    expect(state.decisions?.map((d) => [d.id, d.date])).toEqual([
      ["D1", "2026-11-16"],
      ["D2", "2026-11-19"],
    ]);
    expect(state.runs?.map((r) => [r.id, r.date, r.source])).toEqual([
      ["A1", "2026-11-24", "run 2026-11-24"],
    ]);
    const customers = await readFile(join(root, "upstairs/memory/customers.md"), "utf8");
    expect(customers).toContain("updated: 2026-11-22");
  });

  it("leaves the copy as the fixture in Lumen's own week", async () => {
    const { root, days } = await lumenFolderInWeek(FIXTURE_DAY);
    expect(days).toBe(0);
    expect(await loadState(root)).toEqual(await loadState(await lumenFolder()));
  });

  it.each([
    ["check_plan", checkPlan],
    ["get_company_context", getCompanyContext],
  ])("%s answers on the moved copy as on the fixture in its own week", async (name, tool) => {
    const input = caseOf(name);
    const own = await answer(tool, input, await lumenFolder(), FIXTURE_DAY);
    const { root, days } = await lumenFolderInWeek(LATER_DAY);
    const later = await answer(tool, input, root, LATER_DAY);
    expect(own.status, JSON.stringify(own.body)).toBe("ok");
    expect(later).toEqual(moved(own, days));
  });

  it("is needed: on the unmoved fixture two weeks later the plan is no longer current", async () => {
    const own = await answer(checkPlan, caseOf("check_plan"), await lumenFolder(), LATER_DAY);
    expect(own.body).toMatchObject({ plan_week: "2026-11-09", plan_current: false });
  });
});
