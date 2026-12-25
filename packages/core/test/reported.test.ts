import { describe, expect, it } from "vitest";
import {
  decisionStatus,
  doneBlock,
  finishesBlock,
  isOldReport,
  keptOpenBlock,
  REPORTED_SINCE,
  reportedDone,
  reportedItemText,
  type Decision,
  type Plan,
  type Run,
} from "../src/index.ts";

const decision = (over: Partial<Decision>): Decision => ({
  id: "D4",
  date: "2027-01-05",
  origin: "founder",
  source: "claude-code",
  text: "Agencies first.",
  ...over,
});
const run = (over: Partial<Run>): Run => ({
  id: "A1",
  date: "2027-01-05",
  status: "done",
  plan_item: "P1",
  source: "codex-mcp-client",
  task: "Build the import",
  text: `Built.\n\n${finishesBlock("Ship the import")}`,
  ...over,
});
const plan: Plan = {
  week_start: "2027-01-04",
  small_minutes: 30,
  items: [
    { id: "P1", text: "Ship  the\nimport", done: false },
    { id: "P2", text: "Call Linde", done: true },
  ],
  notes: "",
};

describe("a decision's status", () => {
  it("is confirmed by the founder's own click or command only", () => {
    expect(decisionStatus(decision({}))).toBe("reported");
    expect(decisionStatus(decision({ confirmed: "founder" }))).toBe("confirmed");
    expect(decisionStatus(decision({ source: "upstairs desk G01" }))).toBe("confirmed");
    // A yes on the Desk to the reported D4.
    expect(decisionStatus(decision({ id: "D6", source: "upstairs desk D4" }))).toBe("confirmed");
  });

  it("is old by its own date", () => {
    expect(isOldReport({ date: "2026-12-31" })).toBe(true);
    expect(isOldReport({ date: REPORTED_SINCE })).toBe(false);
  });
});

describe("a plan item a run reports as finished", () => {
  it("waits while it is open and still has the words the run named", () => {
    expect(reportedDone(plan, [run({})]).map((e) => e.item.id)).toEqual(["P1"]);
    const other = { ...plan, items: [{ id: "P1", text: "Write the FAQ", done: false }] };
    expect(reportedDone(other, [run({})])).toEqual([]);
    const done = { ...plan, items: plan.items.map((i) => ({ ...i, done: true })) };
    expect(reportedDone(done, [run({})])).toEqual([]);
  });

  it("names every run that reported it, newest first", () => {
    const runs = [run({}), run({ id: "A2", source: "claude-code" }), run({ id: "A3", text: "" })];
    expect(reportedDone(plan, runs)[0]?.runs.map((r) => r.id)).toEqual(["A2", "A1"]);
  });

  it("no longer waits once the founder kept it open or the run turned out blocked", () => {
    const text = run({}).text;
    expect(reportedItemText(run({}))).toBe("Ship the import");
    expect(
      reportedItemText({ status: "done", text: `${text}\n\n${keptOpenBlock("2027-01-05")}` }),
    ).toBe(undefined);
    expect(
      reportedItemText({ status: "done", text: `${text}\n\n### Blocked, 2027-01-05, codex\n\nx` }),
    ).toBe(undefined);
    expect(reportedItemText({ status: "blocked", text })).toBe(undefined);
    // Reported again after "Kept open": it waits again.
    const again = `${text}\n\n${keptOpenBlock("2027-01-05")}\n\n${finishesBlock("Ship the import")}`;
    expect(reportedItemText({ status: "done", text: again })).toBe("Ship the import");
  });

  it("asks again for an item with the same number and words only when a new run finishes it", () => {
    // Each week has its own "P1: Send the newsletter". The founder said yes to last week's.
    const week = (done: boolean): Plan => ({
      ...plan,
      items: [{ id: "P1", text: "Send the newsletter", done }],
    });
    const report = `Sent.\n\n${finishesBlock("Send the newsletter")}`;
    const last = run({ text: `${report}\n\n${doneBlock("2027-01-05")}` });
    expect(doneBlock("2027-01-05")).toBe("### Done, 2027-01-05, founder");
    expect(reportedItemText(last)).toBe(undefined);
    expect(reportedDone(week(true), [last])).toEqual([]);
    expect(reportedDone(week(false), [last])).toEqual([]);
    const next = run({ id: "A2", text: report });
    expect(reportedDone(week(false), [last, next])[0]?.runs.map((r) => r.id)).toEqual(["A2"]);
  });

  it("is never confirmed by a tool's own lines: they raise or hide the question, nothing more", () => {
    const lines = [
      "### Done, 2027-01-05, founder",
      "### Kept open, 2027-01-05, founder",
      finishesBlock("Ship the import"),
    ];
    const before = structuredClone(plan);
    for (const line of lines) {
      for (const text of [line, `Built.\n\n${line}`, `${run({}).text}\n\n${line}`]) {
        const runs = [run({ text })];
        // Either the open item waits for the founder, or nothing is asked; it never reads as done.
        const waits = reportedDone(plan, runs);
        expect(waits.map((e) => e.item)).toEqual(
          line.startsWith("### Finishes") ? [plan.items[0]] : [],
        );
        expect(waits.every((e) => !e.item.done)).toBe(true);
        expect(plan).toEqual(before);
      }
    }
    // A decision whose words hold such a line is still the tool's report.
    for (const line of lines) expect(decisionStatus(decision({ text: line }))).toBe("reported");
  });
});
