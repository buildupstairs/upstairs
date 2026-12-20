import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { z } from "zod";
import {
  addCard,
  parseDesk,
  renderDesk,
  type DeskCard,
  type ParkedIdea,
  type Result,
} from "../../src/index.ts";
import {
  defineTool,
  FolderStore,
  loadState,
  MemoryStore,
  parkedReviewCard,
  periodStart,
  StoreError,
  type Change,
  type CompanyState,
  type CompanyStore,
  type Tool,
} from "../../src/mcp/index.ts";
import { capture } from "../../src/mcp/tools/capture.ts";
import { checkPlan } from "../../src/mcp/tools/check-plan.ts";
import { getAgentBrief } from "../../src/mcp/tools/get-agent-brief.ts";
import { getCard } from "../../src/mcp/tools/get-card.ts";
import { getCompanyContext } from "../../src/mcp/tools/get-company-context.ts";
import { parkIdea } from "../../src/mcp/tools/park-idea.ts";
import { reportResult } from "../../src/mcp/tools/report-result.ts";
import { searchMemory } from "../../src/mcp/tools/search-memory.ts";
import { lumenFolder, lumenState, removeLumenFolders, testContext } from "./helpers.ts";

// The card's texts are copied here on purpose: a change to one shows in two places.
const TEXT = "Parked ideas to review: keep, drop or plan each one.";
const LUMEN_LINE =
  "- I1: Ein Rechner für den Stundensatz als Lead-Magnet. (not on this week's plan)";

/** An open idea of the plan week `plan_week`, parked on its Monday unless `over` says otherwise. */
function idea(id: string, plan_week: string, over: Partial<ParkedIdea> = {}): ParkedIdea {
  return {
    id,
    date: plan_week,
    status: "open",
    plan_week,
    reason: `reason ${id}`,
    text: `Idea ${id}.`,
    ...over,
  };
}

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

/** The desk with the card put on it as the stores put it, or the desk as it was. */
function withCard(desk: DeskCard[], change: Change | undefined): DeskCard[] {
  if (change === undefined) return desk;
  if (change.kind !== "card") throw new Error(`expected a card, got ${change.kind}`);
  return value(addCard(desk, change.card, change.room));
}

/** The ids a card lists, in its order. */
function listed(change: Change | undefined): string[] {
  if (change?.kind !== "card") return [];
  return change.card.text
    .split("\n")
    .slice(1)
    .map((line) => line.split(":")[0]?.slice(2) ?? "");
}

function reviewCard(code: string, date: string, text: string, over: Partial<DeskCard> = {}) {
  return {
    code,
    date,
    kind: "parked_review",
    status: "open",
    source: "upstairs focus guard",
    title: "Review parked ideas",
    text,
    ...over,
  } satisfies DeskCard;
}

describe("periodStart", () => {
  it("is the latest Friday on or before the day", () => {
    const days: [string, string][] = [
      ["2026-11-12", "2026-11-06"],
      ["2026-11-13", "2026-11-13"],
      ["2026-11-14", "2026-11-13"],
      ["2026-11-15", "2026-11-13"],
      ["2026-11-16", "2026-11-13"],
      ["2026-11-17", "2026-11-13"],
      ["2026-11-19", "2026-11-13"],
      ["2026-11-20", "2026-11-20"],
    ];
    for (const [today, friday] of days) expect(periodStart(today), today).toBe(friday);
  });

  it("crosses a month and a year", () => {
    expect(periodStart("2026-12-03")).toBe("2026-11-27");
    expect(periodStart("2026-12-31")).toBe("2026-12-25");
    expect(periodStart("2027-01-03")).toBe("2027-01-01");
  });
});

describe("parkedReviewCard", () => {
  it("is a company card that lists the due idea", () => {
    expect(parkedReviewCard([idea("I2", "2026-11-09")], [], "2026-11-13")).toEqual({
      kind: "card",
      room: "company",
      card: {
        date: "2026-11-13",
        kind: "parked_review",
        source: "upstairs focus guard",
        title: "Review parked ideas",
        text: `${TEXT}\n- I2: Idea I2. (reason I2)`,
      },
    });
  });

  it("waits until the Friday of the idea's plan week", () => {
    const parked = [idea("I1", "2026-11-09")];
    expect(parkedReviewCard(parked, [], "2026-11-12")).toBeUndefined();
    expect(listed(parkedReviewCard(parked, [], "2026-11-13"))).toEqual(["I1"]);
  });

  it("one card per period", () => {
    let desk = withCard([], parkedReviewCard([idea("I1", "2026-11-09")], [], "2026-11-13"));
    expect(desk.map((c) => c.code)).toEqual(["C01"]);
    const parked = [idea("I1", "2026-11-09"), idea("I2", "2026-11-09", { date: "2026-11-14" })];
    expect(parkedReviewCard(parked, desk, "2026-11-13")).toBeUndefined();
    expect(parkedReviewCard(parked, desk, "2026-11-14")).toBeUndefined();
    expect(parkedReviewCard(parked, desk, "2026-11-19")).toBeUndefined();
    const next = parkedReviewCard(parked, desk, "2026-11-20");
    expect(listed(next)).toEqual(["I2"]);
    desk = withCard(desk, next);
    expect(desk.map((c) => c.code)).toEqual(["C02", "C01"]);
    expect(parkedReviewCard(parked, desk, "2026-11-27")).toBeUndefined();
  });

  it("a quiet weekend loses no idea", () => {
    const parked = [idea("I1", "2026-11-09")];
    const card = parkedReviewCard(parked, [], "2026-11-16");
    expect(listed(card)).toEqual(["I1"]);
    expect(card?.kind === "card" ? card.card.date : undefined).toBe("2026-11-16");
  });

  it("a Saturday plan for the next week loses no idea", () => {
    const parked = [idea("I1", "2026-11-09"), idea("I2", "2026-11-16", { date: "2026-11-14" })];
    const first = parkedReviewCard(parked, [], "2026-11-14");
    expect(listed(first)).toEqual(["I1"]);
    const desk = withCard([], first);
    for (const today of ["2026-11-15", "2026-11-16", "2026-11-19"]) {
      expect(parkedReviewCard(parked, desk, today), today).toBeUndefined();
    }
    expect(listed(parkedReviewCard(parked, desk, "2026-11-20"))).toEqual(["I2"]);
  });

  it("never lists a done or dropped idea", () => {
    const closed = [
      idea("I1", "2026-11-02", { status: "done" }),
      idea("I2", "2026-11-02", { status: "dropped" }),
    ];
    expect(parkedReviewCard(closed, [], "2026-11-13")).toBeUndefined();
    const parked = [...closed, idea("I3", "2026-11-09")];
    expect(listed(parkedReviewCard(parked, [], "2026-11-13"))).toEqual(["I3"]);
    expect(listed(parkedReviewCard(parked, [], "2026-11-20"))).toEqual(["I3"]);
  });

  it("lists every due idea that no review card lists, oldest first", () => {
    const parked = [
      idea("I1", "2026-11-02", { date: "2026-11-10" }),
      idea("I2", "2026-11-02", { date: "2026-11-04" }),
      idea("I3", "2026-11-02", { date: "2026-11-05" }),
      idea("I10", "2026-11-02", { date: "2026-11-04" }),
    ];
    const older = reviewCard("C01", "2026-11-06", `${TEXT}\n- I3: Idea I3. (reason I3)`, {
      status: "done",
    });
    expect(listed(parkedReviewCard(parked, [older], "2026-11-13"))).toEqual(["I2", "I10", "I1"]);
  });

  it("counts an idea as listed only by a review card line that starts with - <id>:", () => {
    const parked = [idea("I1", "2026-11-02")];
    const elsewhere = [
      reviewCard("C01", "2026-11-06", `${TEXT}\n- I10: Idea I10. (reason I10)`),
      reviewCard("C02", "2026-11-06", `${TEXT}\nAs in - I1: no list line.`),
      reviewCard("C03", "2026-11-06", `${TEXT}\n  - I1: indented`),
      { ...reviewCard("G01", "2026-11-06", "- I1: Idea I1. (reason I1)"), kind: "review" },
    ] satisfies DeskCard[];
    expect(listed(parkedReviewCard(parked, elsewhere, "2026-11-13"))).toEqual(["I1"]);
    const listedBefore = [reviewCard("C04", "2026-11-06", `${TEXT}\n- I1: anything`)];
    expect(parkedReviewCard(parked, listedBefore, "2026-11-13")).toBeUndefined();
  });

  it("counts only the lines before a result block as listed", () => {
    const parked = [idea("I1", "2026-11-02"), idea("I2", "2026-11-02"), idea("I3", "2026-11-02")];
    const reported = [
      reviewCard(
        "C01",
        "2026-11-06",
        [
          TEXT,
          "- I1: Idea I1. (reason I1)",
          "",
          "### Result, 2026-11-06, test-client",
          "",
          "- I2: keep for later",
          "",
          "### Blocked, 2026-11-06, test-client",
          "",
          "- I3: drop it",
        ].join("\n"),
      ),
    ];
    expect(listed(parkedReviewCard(parked, reported, "2026-11-13"))).toEqual(["I2", "I3"]);
  });

  it("lists again at the next Friday the open ideas of a review that was closed (ruling R7)", () => {
    // "Close the review" on the Desk dismisses the card and leaves its ideas parked: they were
    // not reviewed, so the next period's card lists them again. A done or open card's ideas
    // count as reviewed.
    const parked = [idea("I1", "2026-11-09"), idea("I2", "2026-11-09")];
    const lines = `${TEXT}\n- I1: Idea I1. (reason I1)\n- I2: Idea I2. (reason I2)`;
    const closed = [reviewCard("C01", "2026-11-13", lines, { status: "dismissed" })];
    expect(parkedReviewCard(parked, closed, "2026-11-19")).toBeUndefined();
    expect(listed(parkedReviewCard(parked, closed, "2026-11-20"))).toEqual(["I1", "I2"]);
    for (const status of ["open", "done"] as const) {
      const desk = [reviewCard("C01", "2026-11-13", lines, { status })];
      expect(parkedReviewCard(parked, desk, "2026-11-20"), status).toBeUndefined();
    }
    // An idea a later, open card lists again stays listed once, whatever the closed card says.
    const again = [
      reviewCard("C02", "2026-11-20", lines),
      reviewCard("C01", "2026-11-13", lines, { status: "dismissed" }),
    ];
    expect(parkedReviewCard(parked, again, "2026-11-27")).toBeUndefined();
  });

  it("puts no card while a review card of this period is on the desk, in any status", () => {
    const parked = [idea("I1", "2026-11-09")];
    for (const status of ["open", "done", "dismissed"] as const) {
      const desk = [reviewCard("C01", "2026-11-13", TEXT, { status })];
      expect(parkedReviewCard(parked, desk, "2026-11-14"), status).toBeUndefined();
    }
    const before = [reviewCard("C01", "2026-11-12", TEXT)];
    expect(listed(parkedReviewCard(parked, before, "2026-11-13"))).toEqual(["I1"]);
  });

  it("the card parses with parseDesk", () => {
    const parked = [
      idea("I1", "2026-11-09", {
        text: "A calculator for the hourly rate.\r\n\n## Not a heading\n**Bold** \u0007 idea   here",
        reason: "It waits for **next** week.",
      }),
      idea("I2", "2026-11-09", { text: "" }),
    ];
    const lumen = lumenState().desk ?? [];
    const desk = withCard(lumen, parkedReviewCard(parked, lumen, "2026-11-13"));
    expect(value(parseDesk(renderDesk(desk), "upstairs/desk.md"))).toEqual(desk);
    expect(desk[0]?.text).toBe(
      [
        TEXT,
        "- I1: A calculator for the hourly rate. ## Not a heading Bold idea here (It waits for next week.)",
        "- I2: (reason I2)",
      ].join("\n"),
    );
  });
});

let quiet: MockInstance<typeof console.error>;

beforeEach(() => {
  quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  quiet.mockRestore();
  await removeLumenFolders();
});

const NEWSLETTER = { idea: "A newsletter for studios.", reason: "It is not on this week's plan." };
const PRICE = { kind: "decision", text: "We keep the price at 24 € a month.", origin: "founder" };
const FRIDAY = { today: () => "2026-11-13" };

describe("the frame's review before a write tool", () => {
  it("read tools never write", async () => {
    /** A fresh copy of Lumen on a Friday, after every read tool ran on it and left desk.md as it was. */
    const afterReads = async () => {
      const root = await lumenFolder();
      const desk = join(root, "upstairs/desk.md");
      const before = await readFile(desk, "utf8");
      const ctx = testContext(new FolderStore(root), FRIDAY);
      const reads: [Tool, unknown][] = [
        [getCompanyContext, {}],
        [searchMemory, { query: "pricing" }],
        [getAgentBrief, { agent: "juno" }],
        [getCard, { card: "G07" }],
        [checkPlan, { task: "Build a mobile app" }],
      ];
      for (const [tool, input] of reads) {
        expect((await tool.call(input, ctx)).status, tool.name).toBe("ok");
        expect(await readFile(desk, "utf8"), tool.name).toBe(before);
      }
      return { root, ctx };
    };

    const parked = await afterReads();
    expect((await parkIdea.call(NEWSLETTER, parked.ctx)).status).toBe("ok");
    const { state } = await loadState(parked.root);
    expect(state.desk?.map((c) => c.code)).toEqual(["C01", "G07", "P12"]);
    expect(state.desk?.[0]).toEqual(reviewCard("C01", "2026-11-13", `${TEXT}\n${LUMEN_LINE}`));
    // The idea parked after the review waits for the next period.
    expect(state.parked?.map((p) => p.id)).toEqual(["I1", "I2"]);
    const podcast = { ...NEWSLETTER, idea: "A podcast." };
    expect((await parkIdea.call(podcast, parked.ctx)).status).toBe("ok");
    expect((await loadState(parked.root)).state.desk?.map((c) => c.code)).toEqual([
      "C01",
      "G07",
      "P12",
    ]);

    const captured = await afterReads();
    expect((await capture.call(PRICE, captured.ctx)).body).toMatchObject({
      saved: "D3",
      duplicate: false,
    });
    const after = (await loadState(captured.root)).state;
    expect(after.desk?.map((c) => c.code)).toEqual(["C01", "G07", "P12"]);
    expect(after.desk?.[0]).toEqual(reviewCard("C01", "2026-11-13", `${TEXT}\n${LUMEN_LINE}`));
    expect(after.decisions?.map((d) => d.id)).toEqual(["D1", "D2", "D3"]);
  });

  it.each([
    ["MemoryStore", async (): Promise<CompanyStore> => new MemoryStore(lumenState())],
    ["FolderStore", async (): Promise<CompanyStore> => new FolderStore(await lumenFolder())],
  ])(
    "an idea a result on the review card names is reviewed next Friday, in a %s",
    async (_name, make) => {
      const store = await make();
      const friday = testContext(store, FRIDAY);
      // The frame puts C01 with Lumen's I1 before park_idea runs, so I2 waits.
      expect((await parkIdea.call(NEWSLETTER, friday)).body).toMatchObject({ id: "I2" });
      const result = { card: "C01", status: "ready", content: "- I2: keep for later" };
      expect((await reportResult.call(result, friday)).status).toBe("ok");
      const next = testContext(store, { today: () => "2026-11-20" });
      expect((await capture.call(PRICE, next)).status).toBe("ok");
      const { state } = await store.load();
      expect(state.desk?.map((c) => c.code)).toEqual(["C02", "C01", "G07", "P12"]);
      expect(state.desk?.[0]).toEqual(
        reviewCard(
          "C02",
          "2026-11-20",
          `${TEXT}\n- I2: A newsletter for studios. (It is not on this week's plan.)`,
        ),
      );
    },
  );

  it("a failed review never fails the call", async () => {
    const failures = [new Error("disk full"), new StoreError("busy", "busy"), "plain text"];
    /** A store over Lumen whose review always fails. */
    const failing = (failure: unknown): { lumen: MemoryStore; store: CompanyStore } => {
      const lumen = new MemoryStore(lumenState());
      const store: CompanyStore = {
        load: () => lumen.load(),
        apply: (change) => lumen.apply(change),
        reviewParked: async () => {
          throw failure;
        },
      };
      return { lumen, store };
    };
    for (const failure of failures) {
      const parked = failing(failure);
      const result = await parkIdea.call(NEWSLETTER, testContext(parked.store, FRIDAY));
      expect(result.status).toBe("ok");
      expect(result.body).toMatchObject({ id: "I2", duplicate: false });
      expect(parked.lumen.snapshot().parked?.map((p) => p.id)).toEqual(["I1", "I2"]);

      const captured = failing(failure);
      const saved = await capture.call(PRICE, testContext(captured.store, FRIDAY));
      expect(saved.status).toBe("ok");
      expect(saved.body).toMatchObject({ saved: "D3", duplicate: false });
      expect(captured.lumen.snapshot().decisions?.map((d) => d.id)).toEqual(["D1", "D2", "D3"]);
    }
    expect(quiet).toHaveBeenCalledTimes(failures.length * 2);
  });

  it("goes on when the day cannot be read", async () => {
    const lumen = new MemoryStore(lumenState());
    const ctx = testContext(lumen, {
      today: () => {
        throw new Error("no clock");
      },
    });
    // park_idea reads the day itself, so the call fails there, not in the review.
    const tool = defineTool({
      name: "log_run",
      readOnly: false,
      input: z.object({}),
      needs: [],
      run: async () => ({ message: "Done." }),
    });
    expect((await tool.call({}, ctx)).status).toBe("ok");
    expect(lumen.snapshot()).toEqual(lumenState());
  });

  it("reviews after the input check and before the tool loads the company", async () => {
    let seen: string[] | undefined;
    const tool = defineTool({
      name: "send_upstairs",
      readOnly: false,
      input: z.object({ title: z.string().min(3).max(120) }),
      needs: ["desk"],
      run: async (_input, _ctx, state) => {
        seen = state.desk.map((c) => c.code);
        return { message: "Done." };
      },
    });
    const store = new MemoryStore(lumenState());
    const ctx = testContext(store, FRIDAY);
    expect((await tool.call({ title: "ab" }, ctx)).status).toBe("invalid_input");
    expect(store.snapshot().desk).toEqual(lumenState().desk);
    expect((await tool.call({ title: "Pricing page" }, ctx)).status).toBe("ok");
    expect(seen).toEqual(["C01", "G07", "P12"]);
  });

  it("the review card is not the tool's change", async () => {
    const tool = defineTool({
      name: "capture",
      readOnly: false,
      input: z.object({}),
      needs: [],
      run: async (_input, ctx) => {
        const saved = await ctx.store.apply({
          kind: "decision",
          decision: { date: "2026-11-13", origin: "founder", source: "test-client", text: "Yes." },
        });
        return { message: "Saved.", saved };
      },
    });
    const store = new MemoryStore(lumenState());
    expect(await tool.call({}, testContext(store, FRIDAY))).toEqual({
      status: "ok",
      body: { message: "Saved.", saved: "D3" },
    });
    expect(store.snapshot().desk?.[0]?.code).toBe("C01");
    expect(store.snapshot().decisions?.map((d) => d.id)).toEqual(["D1", "D2", "D3"]);
  });

  it("a tool cannot review the parked ideas itself", async () => {
    for (const readOnly of [true, false]) {
      const state: CompanyState = { ...lumenState(), parked: [] };
      const store = new MemoryStore(state);
      const tool = defineTool({
        name: readOnly ? "get_company_context" : "log_run",
        readOnly,
        input: z.object({}),
        needs: [],
        run: async (_input, ctx) => {
          // A due idea parked behind the frame: a review now would put a card on the desk.
          await store.apply({
            kind: "parked",
            idea: { date: "2026-11-09", plan_week: "2026-11-09", reason: "r", text: "Idea." },
          });
          return { message: "Done.", code: await ctx.store.reviewParked("2026-11-13") };
        },
      });
      expect((await tool.call({}, testContext(store, FRIDAY))).status, String(readOnly)).toBe(
        "error",
      );
      expect(store.snapshot().desk, String(readOnly)).toEqual(lumenState().desk);
    }
  });
});
