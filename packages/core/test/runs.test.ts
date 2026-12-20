import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  addRun,
  appendFact,
  appendToCard,
  floorName,
  isPlanCurrentFor,
  localDate,
  localWeekStart,
  parseDesk,
  parseMemory,
  parseRuns,
  renderMemory,
  renderRuns,
  updateRun,
  type Plan,
  type Result,
} from "../src/index.ts";

const runsText = readFileSync(new URL("./fixtures/runs.md", import.meta.url), "utf8");
const deskText = readFileSync(
  new URL("./fixtures/lumen/upstairs/desk.md", import.meta.url),
  "utf8",
);

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}
function issues<T>(result: Result<T>): { path: string; message: string }[] {
  if (result.ok) throw new Error("expected issues");
  return result.issues;
}

const base = {
  date: "2026-11-11",
  status: "done" as const,
  source: "run",
  task: "Do it",
  text: "",
};

describe("runs", () => {
  it("round-trips the runs fixture", () => {
    const runs = value(parseRuns(runsText, "upstairs/runs.md"));
    expect(runs).toEqual([
      {
        id: "A1",
        date: "2026-11-10",
        status: "done",
        agent: "juno",
        plan_item: "P1",
        minutes: 20,
        cost_eur: 0.4,
        output: "drafts/pricing-post.md",
        source: "run 2026-11-10",
        task: "Draft the pricing post",
        text: "The draft is in the drafts folder.",
      },
    ]);
    expect(renderRuns(runs)).toBe(runsText);
  });

  it("numbers runs in order", () => {
    const one = value(addRun([], base));
    expect(one[0]?.id).toBe("A1");
    const two = value(addRun(one, { ...base, task: "Second" }));
    expect(two.map((r) => r.id)).toEqual(["A1", "A2"]);
  });

  it("reads minutes and cost as numbers", () => {
    const bad = runsText.replace("minutes: 20", "minutes: twenty");
    expect(issues(parseRuns(bad, "upstairs/runs.md"))[0]?.message.startsWith("A1: minutes:")).toBe(
      true,
    );
    const badCost = runsText.replace("cost_eur: 0.40", "cost_eur: a lot");
    expect(
      issues(parseRuns(badCost, "upstairs/runs.md"))[0]?.message.startsWith("A1: cost_eur:"),
    ).toBe(true);
  });

  it("appends a result to a run", () => {
    const runs = value(parseRuns(runsText, "upstairs/runs.md"));
    const next = value(
      updateRun(runs, "A1", { status: "blocked", output: "x.md", block: "It stopped." }),
    );
    expect(next[0]?.status).toBe("blocked");
    expect(next[0]?.output).toBe("x.md");
    expect(next[0]?.text).toBe("The draft is in the drafts folder.\n\nIt stopped.");
    expect(value(parseRuns(renderRuns(next), "upstairs/runs.md"))).toEqual(next);
    expect(issues(updateRun(runs, "A9", { status: "done", block: "x" }))[0]?.message).toBe(
      "A9 is not in runs.md",
    );
  });

  it("refuses a run that would not read back", () => {
    expect(issues(addRun([], { ...base, text: "## no" })).length).toBeGreaterThan(0);
  });
});

describe("appendToCard", () => {
  it("appends a block to a card and keeps it open", () => {
    const cards = value(parseDesk(deskText, "upstairs/desk.md"));
    const next = value(appendToCard(cards, "G07", "More news."));
    expect(next[0]?.status).toBe("open");
    expect(next.map((c) => c.code)).toEqual(cards.map((c) => c.code));
    expect(next[0]?.text.endsWith("\n\nMore news.")).toBe(true);
    expect(issues(appendToCard(cards, "G99", "x"))[0]?.message).toBe("G99 is not on the desk");
  });
});

describe("appendFact", () => {
  it("creates a memory file for a new topic", () => {
    const file = appendFact(undefined, "open-questions", "- x", "2026-11-11");
    expect(file.title).toBe("Open questions");
    expect(file.updated).toBe("2026-11-11");
    expect(value(parseMemory(renderMemory(file), "upstairs/memory/open-questions.md"))).toEqual(
      file,
    );
  });

  it("adds a line to an existing file", () => {
    const first = appendFact(undefined, "customers", "- a", "2026-11-10");
    const second = appendFact(first, "customers", "- b", "2026-11-11");
    expect(second.facts).toBe("- a\n- b\n");
    expect(second.updated).toBe("2026-11-11");
    expect(second.title).toBe("Customers");
  });
});

describe("floors and week", () => {
  it("names the floors", () => {
    expect(floorName(3)).toBe("Studio");
    expect(floorName(1)).toBe("Garage");
    expect(floorName(6)).toBe("Penthouse");
  });

  it("finds the local date", () => {
    expect(localDate(new Date("2026-11-08T23:30:00Z"), 60)).toBe("2026-11-09");
  });

  it("gives the Monday of the founder's local week", () => {
    expect(localWeekStart(new Date("2026-11-08T23:30:00Z"), 60)).toBe("2026-11-09");
    expect(localWeekStart(new Date("2026-11-09T01:00:00Z"), -480)).toBe("2026-11-02");
    expect(localWeekStart(new Date("2026-11-15T22:59:00Z"), 60)).toBe("2026-11-09");
    expect(localWeekStart(new Date("2026-12-31T12:00:00Z"), 0)).toBe("2026-12-28");
    expect(localWeekStart(new Date("2027-01-03T12:00:00Z"), 0)).toBe("2026-12-28");
  });

  it("uses the local date of this machine by default", () => {
    expect(localWeekStart(new Date(2026, 10, 9, 0, 30))).toBe("2026-11-09");
    expect(localWeekStart(new Date(2026, 10, 8, 23, 30))).toBe("2026-11-02");
    expect(localDate(new Date(2026, 10, 8, 23, 30))).toBe("2026-11-08");
  });

  it("a later week counts as current", () => {
    const plan = { week_start: "2026-11-09", items: [] } as unknown as Plan;
    expect(isPlanCurrentFor(plan, "2026-11-09")).toBe(true);
    expect(isPlanCurrentFor(plan, "2026-11-02")).toBe(true);
    expect(isPlanCurrentFor(plan, "2026-11-16")).toBe(false);
  });
});
