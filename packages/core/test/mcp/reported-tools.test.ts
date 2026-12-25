import { afterEach, describe, expect, it } from "vitest";
import {
  decisionStatus,
  finishesBlock,
  isConfirmed,
  keptOpenBlock,
  type Decision,
  type Plan,
  type Run,
} from "../../src/index.ts";
import {
  FolderStore,
  MemoryStore,
  type CompanyState,
  type Tool,
  type ToolContext,
} from "../../src/mcp/index.ts";
import { capture } from "../../src/mcp/tools/capture.ts";
import { getCard } from "../../src/mcp/tools/get-card.ts";
import { getCompanyContext } from "../../src/mcp/tools/get-company-context.ts";
import { logRun } from "../../src/mcp/tools/log-run.ts";
import { reportResult } from "../../src/mcp/tools/report-result.ts";
import { searchMemory } from "../../src/mcp/tools/search-memory.ts";
import { lumenFolder, lumenState, removeLumenFolders, testContext } from "./helpers.ts";

// Rows 6 and 7 of the plan to 2027-01-19 (decisions 791, 793, 795): what a tool saves is
// reported until the founder confirms it, and a finished plan item stays open until his yes.
// The texts are copied here on purpose: a change to one shows in two places.

afterEach(removeLumenFolders);

function memory(over: Partial<CompanyState> = {}, ctx: Partial<ToolContext> = {}) {
  const store = new MemoryStore({ ...lumenState(), ...over });
  return { store, ctx: testContext(store, ctx) };
}

async function ok(tool: Tool, input: unknown, ctx: ToolContext): Promise<Record<string, unknown>> {
  const result = await tool.call(input, ctx);
  expect(result.status, JSON.stringify(result.body)).toBe("ok");
  return result.body;
}

const decision = (n: number, text: string, over: Partial<Decision> = {}): Decision => ({
  id: `D${n}`,
  date: "2027-01-05",
  origin: "founder",
  source: "claude-code",
  text,
  ...over,
});
/** A choice on the Desk. */
const chosen = { source: "upstairs desk G01" };

// The founder's click first, a tool's contrary report later.
const LINDE: Decision[] = [
  decision(1, "We write to restaurants first.", { ...chosen, date: "2027-01-02" }),
  decision(2, "We write to freelancers first.", { ...chosen, date: "2027-01-03" }),
  decision(3, "We write to agencies first.", { date: "2027-01-04" }),
  // A report that was confirmed where it stands keeps its place and its earlier date.
  decision(4, "We write in English first.", { date: "2026-12-01", confirmed: "founder" }),
  decision(5, "We write to students first."),
];
const ORDER = [
  ["D4", "confirmed"],
  ["D2", "confirmed"],
  ["D1", "confirmed"],
  ["D5", "reported"],
  ["D3", "reported"],
];

describe("the status of a decision", () => {
  it("comes with every decision the read tools give, confirmed ones first, each group with the latest in the log first", async () => {
    const { ctx } = memory({ decisions: LINDE });
    const lists = {
      get_company_context: (await ok(getCompanyContext, {}, ctx)).decisions,
      get_card: (await ok(getCard, { card: "G07" }, ctx)).decisions,
      search_memory: (await ok(searchMemory, { query: "write first" }, ctx)).items,
    };
    for (const [tool, list] of Object.entries(lists)) {
      const seen = (list as { id?: string; ref?: string; status?: string }[]).map((d) => [
        d.id ?? d.ref,
        d.status,
      ]);
      expect(seen, tool).toEqual(ORDER);
    }
  });

  it("keeps the confirmed ones when the list is cut", async () => {
    const reports = Array.from({ length: 12 }, (_, i) => decision(i + 6, `Report ${i}.`));
    const { ctx } = memory({ decisions: [...LINDE, ...reports] });
    const ids = ((await ok(getCard, { card: "G07" }, ctx)).decisions as { id: string }[]).map(
      (d) => d.id,
    );
    expect(ids).toEqual(["D4", "D2", "D1", "D17", "D16"]);
  });

  it("puts a confirmed decision before a reported one that matches better, and leaves facts where they rank", async () => {
    const { ctx } = memory({
      parked: [],
      memory: [
        {
          slug: "customers",
          title: "Customers",
          updated: "2027-01-06",
          facts: "- Agencies pay late. (founder, 2027-01-06, interview)",
        },
      ],
      decisions: [
        decision(1, "Our pitch goes to freelancers.", chosen),
        decision(2, "The pitch for agencies, and agencies only."),
      ],
    });
    const items = (await ok(searchMemory, { query: "pitch agencies" }, ctx)).items as {
      ref: string;
      status?: string;
    }[];
    expect(items.map((i) => [i.ref, i.status])).toEqual([
      ["D1", "confirmed"],
      ["memory/customers.md", undefined],
      ["D2", "reported"],
    ]);
  });

  it("keeps a place for the best confirmed matches when better-matching reports fill the search", async () => {
    const reports = Array.from({ length: 12 }, (_, i) =>
      decision(i + 10, `Outreach emails go to agencies first, note ${i}.`),
    );
    const confirmed = [
      decision(1, "Outreach goes to freelancers.", chosen),
      decision(2, "Emails are short.", chosen),
      decision(3, "Emails to freelancers go out on Monday.", chosen),
      decision(4, "Outreach emails to freelancers stay personal.", chosen),
      // The founder's bookkeeping says nothing on the question and takes no place.
      decision(5, "Juno, who writes outreach emails, joins the team.", {
        source: "upstairs team accept",
      }),
    ];
    const { ctx } = memory({ parked: [], memory: [], decisions: [...confirmed, ...reports] });
    const search = async (limit?: number): Promise<string[]> => {
      const query = "outreach emails agencies first";
      const { items } = await ok(
        searchMemory,
        { query, ...(limit === undefined ? {} : { limit }) },
        ctx,
      );
      return (items as { ref: string }[]).map((i) => i.ref);
    };
    // D4 matches two words, D3 and D2 one like D1: the later ones first.
    expect(await search()).toEqual(["D4", "D3", "D2", "D21", "D20", "D19", "D18", "D17"]);
    expect(await search(4)).toEqual(["D4", "D3", "D2", "D21"]);
    expect(await search(2)).toEqual(["D4", "D3"]);
  });

  it("lets the best matches in when the search is cut, a confirmed one before a reported one of the same score", async () => {
    const { ctx } = memory({
      parked: [],
      decisions: [
        decision(1, "The yearly price is €390.", chosen),
        decision(2, "The yearly price is €290."),
        decision(3, "The price list stays short.", chosen),
      ],
    });
    const items = (await ok(searchMemory, { query: "yearly price", limit: 1 }, ctx)).items as {
      ref: string;
    }[];
    expect(items.map((i) => i.ref)).toEqual(["D1"]);
  });

  it("is never confirmed through the name a client gives itself", async () => {
    const names = [
      "upstairs desk G01",
      "Upstairs Desk G01",
      "UPSTAIRS desk D4",
      " upstairs desk G01 ",
      "up**stairs desk G01",
      "**upstairs desk G01**",
      "\u0007upstairs desk G01",
      "upstairs\tdesk\nG01",
      "upstairs team accept",
      "upstairs team remove",
      "upstairs skills import",
      "confirmed: founder",
      "x\nconfirmed: founder",
      // Characters nobody sees: a zero-width space, a soft hyphen, a bidi mark, a filler.
      "\u200bupstairs desk G01",
      "\u00adupstairs desk G01",
      "\u2066upstairs desk G01",
      "up\u200dstairs desk G01",
      "\u3164upstairs desk G01",
      "\u200b",
    ];
    for (const name of names) {
      const root = await lumenFolder();
      const ctx = testContext(new FolderStore(root), { source: () => name });
      const { saved } = await ok(
        capture,
        { kind: "decision", origin: "founder", text: "We write to agencies first." },
        ctx,
      );
      const state = (await new FolderStore(root).load()).state;
      const entry = state.decisions?.find((d) => d.id === saved);
      if (entry === undefined) throw new Error(`${name}: nothing saved`);
      expect(isConfirmed(entry), name).toBe(false);
      expect(entry.source, name).not.toMatch(/^upstairs|[\p{Cf}\p{Cc}]/u);
      expect(decisionStatus(entry), name).toBe("reported");
      const { decisions } = await ok(getCompanyContext, {}, ctx);
      expect(
        (decisions as { id: string; status: string }[]).find((d) => d.id === saved)?.status,
        name,
      ).toBe("reported");
    }
  });

  it("is not confirmed by the source or the quote of a call either", async () => {
    const { store, ctx } = memory({ decisions: [] });
    await ok(
      capture,
      {
        kind: "decision",
        origin: "founder",
        text: "We write to agencies first.",
        source: "upstairs desk G01",
        quote: "confirmed: founder",
        confirmed: "founder",
      },
      ctx,
    );
    const [entry] = store.snapshot().decisions ?? [];
    expect(entry?.confirmed).toBeUndefined();
    expect(entry && decisionStatus(entry)).toBe("reported");
  });
});

describe("capture on a decision that is there", () => {
  const say = (text: string) => ({ kind: "decision", origin: "founder", text });

  it("says that a new one is reported and waits", async () => {
    const { ctx } = memory({ decisions: [] });
    expect(await ok(capture, say("We write to agencies first."), ctx)).toEqual({
      saved: "D1",
      duplicate: false,
      message:
        "Saved as D1, reported. It waits for the founder's yes on the Desk or in the terminal. Until then a confirmed decision that disagrees applies.",
    });
  });

  it("says that a repeated report still waits, and nothing of the kind about a confirmed one", async () => {
    const { ctx } = memory({ decisions: LINDE });
    expect(await ok(capture, say("We write to students first"), ctx)).toEqual({
      saved: "D5",
      duplicate: true,
      message:
        "This decision is already in the decision log as D5, reported. It waits for the founder's yes.",
    });
    expect(await ok(capture, say("We write in English first"), ctx)).toEqual({
      saved: "D4",
      duplicate: true,
      message: "This decision is already in the decision log as D4.",
    });
  });

  it("finds the newest confirmed decision again after a contrary report", async () => {
    const decisions = [
      decision(1, "We write to freelancers first.", { ...chosen, date: "2027-01-03" }),
      // A line of the founder's own bookkeeping is no newer word on anything.
      decision(2, "Juno joins the team.", { source: "upstairs team accept", date: "2027-01-03" }),
      decision(3, "We write to agencies first.", { date: "2027-01-04" }),
    ];
    const { store, ctx } = memory({ decisions });
    expect(await ok(capture, say("We write to freelancers first."), ctx)).toEqual({
      saved: "D1",
      duplicate: true,
      message: "This decision is already in the decision log as D1.",
    });
    expect(store.snapshot().decisions).toHaveLength(3);
  });

  it("names the confirmed one when a report says the same", async () => {
    const { ctx } = memory({
      decisions: [
        decision(1, "We write to freelancers first.", chosen),
        decision(2, "We write to freelancers first."),
      ],
    });
    expect((await ok(capture, say("We write to freelancers first."), ctx)).saved).toBe("D1");
  });

  it("saves the words of an older confirmed decision again: a newer one came after it", async () => {
    const { ctx } = memory({ decisions: LINDE.slice(0, 3) });
    expect(await ok(capture, say("We write to restaurants first."), ctx)).toMatchObject({
      saved: "D4",
      duplicate: false,
    });
  });
});

describe("log_run with finishes", () => {
  const RUN = { task: "Write the third article", plan_item: "P1", finishes: true };
  const FINISHES = "### Finishes: Publish three onboarding articles";
  const lastRun = (store: MemoryStore): Run | undefined => store.snapshot().runs?.at(-1);

  it("puts the report at the end of the run and leaves the item open", async () => {
    const { store, ctx } = memory();
    expect(await ok(logRun, { ...RUN, summary: "All three are live." }, ctx)).toEqual({
      id: "A2",
      message: "Logged as run A2. P1 stays open until the founder confirms that it is done.",
    });
    expect(lastRun(store)).toMatchObject({
      plan_item: "P1",
      status: "done",
      text: `All three are live.\n\n${FINISHES}`,
    });
    expect(store.snapshot().plan?.items[0]).toMatchObject({ id: "P1", done: false });
  });

  it("writes the report alone when there is no summary, and it reads back from the file", async () => {
    const root = await lumenFolder();
    const ctx = testContext(new FolderStore(root));
    await ok(logRun, RUN, ctx);
    const { state, issues } = await new FolderStore(root).load();
    expect(issues).toEqual([]);
    expect(state.runs?.at(-1)?.text).toBe(FINISHES);
  });

  it("is refused without a plan item, and says why", async () => {
    const { store, ctx } = memory();
    const { status, body } = await logRun.call({ task: "Write", finishes: true }, ctx);
    expect(status).toBe("invalid_input");
    expect(body).toEqual({
      error: {
        code: "invalid_input",
        message: "Name the plan item this work finishes.",
        fix: "Correct plan_item and call log_run again.",
      },
    });
    expect(store.snapshot().runs).toHaveLength(1);
  });

  it("is refused for blocked work, and says why", async () => {
    const { store, ctx } = memory();
    const { status, body } = await logRun.call({ ...RUN, status: "blocked" }, ctx);
    expect(status).toBe("invalid_input");
    expect(body).toEqual({
      error: {
        code: "invalid_input",
        message: "Work that is blocked finishes no plan item.",
        fix: "Correct finishes and call log_run again.",
      },
    });
    expect(store.snapshot().runs).toHaveLength(1);
  });

  it("is refused for an item that is not in the plan", async () => {
    const { ctx } = memory();
    expect((await logRun.call({ ...RUN, plan_item: "P9" }, ctx)).status).toBe("invalid_input");
  });

  it("logs a run on an item that is done already, and reports nothing", async () => {
    const { store, ctx } = memory();
    expect(await ok(logRun, { ...RUN, plan_item: "P2", summary: "One more call." }, ctx)).toEqual({
      id: "A2",
      message: "Logged as run A2.",
    });
    expect(lastRun(store)).toMatchObject({ plan_item: "P2", text: "One more call." });
  });

  it("reports nothing with finishes false or left out", async () => {
    for (const finishes of [false, null, undefined]) {
      const { store, ctx } = memory();
      expect((await ok(logRun, { ...RUN, finishes }, ctx)).message).toBe("Logged as run A2.");
      expect(lastRun(store)?.text).toBe("");
      // Blocked or without an item, it is an ordinary run.
      await ok(logRun, { task: "Write", status: "blocked", finishes }, ctx);
    }
  });
});

// "Keep open" appends its block to the run on the Desk, and the database takes 100,000 characters.
describe("room for the founder's answer on a run that reports a finished item", () => {
  const LIMIT = 100_000;
  const ROOM = 200;
  const answer = `\n\n${keptOpenBlock("2027-01-05")}`;
  const withText = (text: string) => {
    const lumen = lumenState();
    const plan = lumen.plan as Plan;
    return memory({
      plan: { ...plan, items: plan.items.map((i) => (i.id === "P1" ? { ...i, text } : i)) },
    });
  };
  const LOG = { task: "Write", plan_item: "P1", finishes: true };

  it("log_run refuses a report that would leave less than 200 characters, as it refuses a long summary", async () => {
    const heading = "### Finishes: ".length;
    const summary = "Done.";
    const most = LIMIT - ROOM - heading - summary.length - 2;
    const fits = withText("x".repeat(most));
    await ok(logRun, { ...LOG, summary }, fits.ctx);
    const text = fits.store.snapshot().runs?.at(-1)?.text ?? "";
    expect(text).toHaveLength(LIMIT - ROOM);
    expect(text.length + answer.length).toBeLessThanOrEqual(LIMIT);

    const over = withText("x".repeat(most + 1));
    const refused = await logRun.call({ ...LOG, summary }, over.ctx);
    expect(refused).toEqual({
      status: "invalid_input",
      body: {
        error: {
          code: "invalid_input",
          message: "summary: Too big: expected string to have <=4 characters",
          fix: "Correct summary and call log_run again.",
        },
      },
    });
    expect(over.store.snapshot().runs).toHaveLength(1);
    // Without the report there is nothing to answer.
    await ok(logRun, { ...LOG, finishes: false, summary }, over.ctx);
  });

  const reporting = (length: number, over: Partial<Run> = {}): Run => {
    const block = finishesBlock("Publish three onboarding articles");
    return {
      id: "A9",
      date: "2026-11-11",
      status: "done",
      plan_item: "P1",
      source: "codex",
      task: "Write",
      text: `${"x".repeat(length - block.length - 2)}\n\n${block}`,
      ...over,
    };
  };
  const heading = "\n\n### Result, 2026-11-11, test-client\n\n".length;

  it("report_result keeps the room on a run whose report stands", async () => {
    const at = LIMIT - ROOM - heading - 10;
    const { store, ctx } = memory({ runs: [reporting(at)] });
    const send = (content: string) =>
      reportResult.call({ run: "A9", status: "ready", content }, ctx);
    expect(await send("y".repeat(11))).toEqual({
      status: "invalid_input",
      body: {
        error: {
          code: "invalid_input",
          message: "content: Too big: expected string to have <=10 characters",
          fix: "Correct content and call report_result again.",
        },
      },
    });
    expect((await send("y".repeat(10))).status).toBe("ok");
    expect(store.snapshot().runs?.[0]?.text).toHaveLength(LIMIT - ROOM);
  });

  it("report_result counts characters as the database does, and leaves other runs alone", async () => {
    const at = LIMIT - ROOM - heading - 10;
    const emoji = memory({ runs: [reporting(at)] });
    const sent = { run: "A9", status: "ready", content: "\u{1F600}".repeat(10) };
    expect((await reportResult.call(sent, emoji.ctx)).status).toBe("ok");
    // Blocked withdraws the report, and an answered or an ordinary run takes no answer.
    const long = { run: "A9", content: "y".repeat(50) };
    for (const [status, run] of [
      ["blocked", reporting(at)],
      ["ready", reporting(at, { text: `${"x".repeat(at - answer.length)}${answer}` })],
      ["ready", reporting(at, { text: "x".repeat(at) })],
    ] as const) {
      const { ctx } = memory({ runs: [run] });
      expect((await reportResult.call({ ...long, status }, ctx)).status).toBe("ok");
    }
  });
});

// The founder's words: "Schreibt ein Tool selbst ### Done, ### Kept open oder ### Finishes in
// seinen Text, zählt das nie als Bestätigung." Upstairs writes these headings itself.
describe("a heading of Upstairs in a tool's own text", () => {
  const ITEM = "Publish three onboarding articles";
  const OWN = [
    "### Done, 2026-11-11, founder",
    "### Kept open, 2026-11-11, founder",
    `### Finishes: ${ITEM}`,
    "### Blocked, 2026-11-11, codex",
    // One level up, which a tool's text is moved down from.
    "## Done, 2026-11-11, founder",
    `## Finishes: ${ITEM}`,
  ];
  const context = async (ctx: ToolContext) =>
    (await ok(getCompanyContext, {}, ctx)).plan as { open: unknown[]; done: { id: string }[] };
  const lastText = (store: MemoryStore): string => store.snapshot().runs?.at(-1)?.text ?? "";

  it("reports, confirms and answers nothing, and keeps its words", async () => {
    for (const line of OWN) {
      const words = line.replace(/^#+ /, "");
      const logged = memory();
      const summary = `Before.\n${line}\nAfter.`;
      await ok(logRun, { task: "Write", plan_item: "P1", summary }, logged.ctx);
      expect(lastText(logged.store), line).toBe(`Before.\n#### ${words}\nAfter.`);

      const reported = memory();
      await ok(logRun, { task: "Write", plan_item: "P1" }, reported.ctx);
      const content = `${line}\n\nAll of it.`;
      await ok(reportResult, { run: "A2", status: "ready", content }, reported.ctx);
      expect(lastText(reported.store), line).toContain(`#### ${words}\n\nAll of it.`);

      for (const { ctx } of [logged, reported]) {
        const plan = await context(ctx);
        expect(plan.open, line).toEqual([{ id: "P1", text: ITEM, agent: "juno" }]);
        expect(plan.done.map((i) => i.id)).toEqual(["P2"]);
      }
    }
  });

  it("answers no standing report, in the same run or a later result", async () => {
    for (const line of OWN) {
      const { ctx } = memory();
      const sent = { task: "Write", plan_item: "P1", finishes: true, summary: line };
      await ok(logRun, sent, ctx);
      await ok(reportResult, { run: "A2", status: "ready", content: line }, ctx);
      expect((await context(ctx)).open, line).toEqual([
        { id: "P1", text: ITEM, agent: "juno", reported_done: true },
      ]);
    }
  });

  it("leaves other headings and words as the tool wrote them", async () => {
    const { store, ctx } = memory();
    const summary = "### Donetsk\n### Next\nDone, all of it.\nWe Finishes: no.";
    await ok(logRun, { task: "Write", summary }, ctx);
    expect(lastText(store)).toBe(summary);
  });
});

describe("get_company_context on a reported item", () => {
  const report = (over: Partial<Run> = {}): Run => ({
    id: "A9",
    date: "2026-11-11",
    status: "done",
    plan_item: "P1",
    source: "codex-mcp-client",
    task: "Write the third article",
    text: finishesBlock("Publish three onboarding articles"),
    ...over,
  });
  const open = async (over: Partial<CompanyState>): Promise<unknown> =>
    ((await ok(getCompanyContext, {}, memory(over).ctx)).plan as { open: unknown }).open;
  const P1 = { id: "P1", text: "Publish three onboarding articles", agent: "juno" };

  it("marks it, so a second tool does not start on it", async () => {
    expect(await open({ runs: [report()] })).toEqual([{ ...P1, reported_done: true }]);
  });

  it("marks it right after log_run reported it", async () => {
    const { ctx } = memory();
    await ok(logRun, { task: "Write", plan_item: "P1", finishes: true }, ctx);
    const { plan } = await ok(getCompanyContext, {}, ctx);
    expect(plan).toMatchObject({ open: [{ ...P1, reported_done: true }] });
  });

  it("does not once the founder kept it open, the work was blocked later or the words changed", async () => {
    const text = report().text;
    const plan = lumenState().plan as Plan;
    for (const over of [
      { runs: [report({ text: `${text}\n\n${keptOpenBlock("2026-11-11")}` })] },
      { runs: [report({ text: `${text}\n\n### Blocked, 2026-11-11, codex\n\nNo.` })] },
      { runs: [report({ status: "blocked" })] },
      { runs: [report({ plan_item: "P2" })] },
      { runs: [] },
    ]) {
      expect(await open(over), JSON.stringify(over)).toEqual([P1]);
    }
    const items = plan.items.map((i) => (i.id === "P1" ? { ...i, text: "Other words" } : i));
    expect(await open({ runs: [report()], plan: { ...plan, items } })).toEqual([
      { ...P1, text: "Other words" },
    ]);
  });

  it("answers without the mark when runs.md does not read", async () => {
    expect(await open({ runs: undefined })).toEqual([P1]);
  });
});
