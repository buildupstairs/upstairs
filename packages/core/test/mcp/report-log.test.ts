import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { parseDesk, parseRuns, type DeskCard, type Result, type Run } from "../../src/index.ts";
import {
  FolderStore,
  MemoryStore,
  type CompanyState,
  type Tool,
  type ToolContext,
  type ToolResult,
} from "../../src/mcp/index.ts";
import { logRun } from "../../src/mcp/tools/log-run.ts";
import { reportResult } from "../../src/mcp/tools/report-result.ts";
import { lumenFolder, lumenState, removeLumenFolders, testContext } from "./helpers.ts";

// The texts are copied here on purpose: a change to one shows in two places.
const ready = (code: string): string =>
  `The result is back on the founder's desk with ${code}. Nothing was sent to anyone. Tell them in one sentence that it waits there for their review, and do not say that you sent it.`;
const missing = (code: string): string =>
  `What is missing is on the founder's desk with ${code}. Tell them it needs their input.`;
const attached = (id: string): string =>
  `Attached to run ${id}. Call send_upstairs with kind review and run ${id} only when the founder must see this output before it is used.`;
const logged = (id: string): string => `Logged as run ${id}.`;
const CLOSED_FIX =
  "Tell the founder that this card is closed. If the work is still needed, put it on the desk with send_upstairs.";
const ONE_OF = "Name a card or a run, one of the two.";
const ONE_OF_FIX = "Correct the input and call report_result again.";
const CARD_NOT_FOUND_FIX = "Check the card code with the founder. Do not guess another code.";
const RUN_NOT_FOUND_FIX = "Check the run id with the founder. Do not guess another id.";
const brokenFix = (path: string): string =>
  `Tell the founder that ${path} needs a fix; npx upstairs doctor shows it. Continue without Upstairs for this step.`;

/** G07's text in Lumen's desk.md. */
const G07_TEXT = "The draft on pricing for founders is ready for your read.";
/** A1's summary in the runs.md fixture. */
const A1_TEXT = "The draft is in the drafts folder.";
const BROKEN_RUNS = "# Runs\n\n## A1 2026-11-10 done\n";
const BROKEN_RUNS_MESSAGE =
  "upstairs/runs.md has a problem: line 3: entry heading must look like ## A1 · 2026-11-10 · done.";

let quiet: MockInstance<typeof console.error>;

beforeEach(() => {
  // A broken file also fails the frame's review before a write tool, which logs to stderr.
  quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  quiet.mockRestore();
  await removeLumenFolders();
});

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

/** A MemoryStore over Lumen, with `over` in place of its files, and a context on it. */
function memory(
  over: Partial<CompanyState> = {},
  ctx: Partial<ToolContext> = {},
): { store: MemoryStore; ctx: ToolContext } {
  const store = new MemoryStore({ ...lumenState(), ...over });
  return { store, ctx: testContext(store, ctx) };
}

/** A FolderStore over a fresh copy of Lumen, and a function that reads one of its files. */
async function folder(): Promise<{
  root: string;
  ctx: ToolContext;
  read: (rel: string) => Promise<string>;
}> {
  const root = await lumenFolder();
  return {
    root,
    ctx: testContext(new FolderStore(root)),
    read: (rel) => readFile(join(root, "upstairs", rel), "utf8"),
  };
}

/** The body of a call that must succeed. */
async function ok(tool: Tool, input: unknown, ctx: ToolContext): Promise<Record<string, unknown>> {
  const result = await tool.call(input, ctx);
  expect(result.status, JSON.stringify(result.body)).toBe("ok");
  return result.body;
}

function refused(code: string, message: string, fix: string): ToolResult {
  return { status: code as ToolResult["status"], body: { error: { code, message, fix } } };
}

/**
 * The cards on a desk that were there before the call: the Friday review card
 * is left out, because Lumen's idea I1 is due on every test date and the frame
 * puts that card on the desk before a write tool runs.
 */
function ownCards(desk: readonly DeskCard[] | undefined): DeskCard[] {
  return (desk ?? []).filter((card) => card.kind !== "parked_review");
}

function cardOf(state: CompanyState, code: string): DeskCard | undefined {
  return state.desk?.find((c) => c.code === code);
}

function lumenCard(code: string): DeskCard {
  const found = lumenState().desk?.find((c) => c.code === code);
  if (!found) throw new Error(`Lumen has card ${code}`);
  return found;
}

function a1(): Run {
  const run = lumenState().runs?.[0];
  if (!run) throw new Error("Lumen has run A1");
  return run;
}

const RESULT = {
  card: "G07",
  status: "ready",
  content: "The draft is tighter now.\n\nIt names three onboarding steps.",
};

describe("report_result", () => {
  it("is a write tool", () => {
    expect(reportResult.name).toBe("report_result");
    expect(reportResult.readOnly).toBe(false);
  });

  it("appends the result block to an open card and keeps it open", async () => {
    const { store, ctx } = memory();
    expect(await ok(reportResult, RESULT, ctx)).toEqual({ card: "G07", message: ready("G07") });
    const after = store.snapshot();
    expect(cardOf(after, "G07")).toEqual({
      ...lumenCard("G07"),
      status: "open",
      text: `${G07_TEXT}\n\n### Result, 2026-11-11, test-client\n\n${RESULT.content}`,
    });
    expect(cardOf(after, "P12")).toEqual(lumenCard("P12"));
    expect(ownCards(after.desk).map((c) => c.code)).toEqual(["G07", "P12"]);
    expect(after.runs).toEqual(lumenState().runs);
  });

  it("uses a Blocked block when the work is not finished", async () => {
    const { store, ctx } = memory();
    const blocked = { card: "P12", status: "blocked", content: "The repo has no access for me." };
    expect(await ok(reportResult, blocked, ctx)).toEqual({ card: "P12", message: missing("P12") });
    expect(cardOf(store.snapshot(), "P12")).toEqual({
      ...lumenCard("P12"),
      status: "open",
      text: "Search console or the repo first?\n\n### Blocked, 2026-11-11, test-client\n\nThe repo has no access for me.",
    });
  });

  it("puts the output of a card's result in its block", async () => {
    const { store, ctx } = memory();
    await ok(reportResult, { ...RESULT, output: "drafts/pricing\npost.md" }, ctx);
    expect(cardOf(store.snapshot(), "G07")?.text).toBe(
      `${G07_TEXT}\n\n### Result, 2026-11-11, test-client\n\nOutput: drafts/pricing post.md\n\n${RESULT.content}`,
    );
  });

  it("appends one block per report", async () => {
    const { store, ctx } = memory();
    await ok(
      reportResult,
      { ...RESULT, status: "blocked", content: "The prices are missing." },
      ctx,
    );
    await ok(reportResult, { ...RESULT, content: "Done with the prices." }, ctx);
    expect(cardOf(store.snapshot(), "G07")?.text).toBe(
      [
        G07_TEXT,
        "### Blocked, 2026-11-11, test-client",
        "The prices are missing.",
        "### Result, 2026-11-11, test-client",
        "Done with the prices.",
      ].join("\n\n"),
    );
  });

  it("writes a result with headings and CRLF that the desk reads back", async () => {
    const { ctx, read } = await folder();
    const draft = { ...RESULT, content: "## Draft\r\n**Hi**  \u0007\r\nBye" };
    expect(await ok(reportResult, draft, ctx)).toEqual({ card: "G07", message: ready("G07") });
    const desk = value(parseDesk(await read("desk.md"), "upstairs/desk.md"));
    expect(desk.find((c) => c.code === "G07")).toMatchObject({
      status: "open",
      text: `${G07_TEXT}\n\n### Result, 2026-11-11, test-client\n\n### Draft\n**Hi**\nBye`,
    });
  });

  it("caps the source in the block heading at 120 characters", async () => {
    const { store } = memory();
    const long = testContext(store, { source: () => "c".repeat(150) });
    await ok(reportResult, RESULT, long);
    expect(cardOf(store.snapshot(), "G07")?.text).toContain(
      `\n\n### Result, 2026-11-11, ${"c".repeat(120)}\n\n`,
    );
  });

  it("gives the closed texts for a card that is done or dismissed", async () => {
    for (const status of ["done", "dismissed"] as const) {
      const desk = [{ ...lumenCard("G07"), status }, lumenCard("P12")];
      const { store, ctx } = memory({ desk });
      expect(await reportResult.call(RESULT, ctx), status).toEqual(
        refused("invalid_input", "G07 is already closed.", CLOSED_FIX),
      );
      expect(ownCards(store.snapshot().desk), status).toEqual(desk);
    }
  });

  it("answers not_found for a card that is not on the desk", async () => {
    const { store, ctx } = memory();
    expect(await reportResult.call({ ...RESULT, card: "G99" }, ctx)).toEqual(
      refused("not_found", "There is no card G99 on this desk.", CARD_NOT_FOUND_FIX),
    );
    expect(ownCards(store.snapshot().desk)).toEqual(lumenState().desk);
  });

  it("needs a card or a run, one of the two", async () => {
    const { card: _card, ...neither } = RESULT;
    const sent: Record<string, unknown>[] = [
      neither,
      { ...neither, card: null, run: null },
      { ...RESULT, run: "A1" },
    ];
    for (const input of sent) {
      const { store, ctx } = memory();
      expect(await reportResult.call(input, ctx), JSON.stringify(input)).toEqual(
        refused("invalid_input", ONE_OF, ONE_OF_FIX),
      );
      expect(ownCards(store.snapshot().desk), JSON.stringify(input)).toEqual(lumenState().desk);
      expect(store.snapshot().runs, JSON.stringify(input)).toEqual(lumenState().runs);
    }
  });

  it("updates a run's status and output and appends the block", async () => {
    const { store, ctx } = memory();
    const sent = {
      run: "A1",
      status: "blocked",
      content: "The prices for 2027 are missing.",
      output: "drafts/pricing-post-2.md",
    };
    expect(await ok(reportResult, sent, ctx)).toEqual({ run: "A1", message: attached("A1") });
    const after = store.snapshot();
    expect(after.runs).toEqual([
      {
        ...a1(),
        status: "blocked",
        output: "drafts/pricing-post-2.md",
        text: `${A1_TEXT}\n\n### Blocked, 2026-11-11, test-client\n\nThe prices for 2027 are missing.`,
      },
    ]);
    expect(ownCards(after.desk)).toEqual(lumenState().desk);
  });

  it("marks a run done when its result is ready, and keeps its output when none is sent", async () => {
    const runs = [{ ...a1(), status: "blocked" as const }];
    const { store, ctx } = memory({ runs });
    const sent = { run: "A1", status: "ready", content: "The prices are in." };
    expect(await ok(reportResult, sent, ctx)).toEqual({ run: "A1", message: attached("A1") });
    expect(store.snapshot().runs?.[0]).toEqual({
      ...a1(),
      status: "done",
      output: "drafts/pricing-post.md",
      text: `${A1_TEXT}\n\n### Result, 2026-11-11, test-client\n\nThe prices are in.`,
    });
  });

  it("writes a run's result that runs.md reads back", async () => {
    const { ctx, read } = await folder();
    const sent = { run: "A1", status: "ready", content: "## Notes\r\nAll set.", output: "x.md" };
    await ok(reportResult, sent, ctx);
    const runs = value(parseRuns(await read("runs.md"), "upstairs/runs.md"));
    expect(runs).toEqual([
      {
        ...a1(),
        output: "x.md",
        text: `${A1_TEXT}\n\n### Result, 2026-11-11, test-client\n\n### Notes\nAll set.`,
      },
    ]);
  });

  it("answers not_found for a run that is not in the run log", async () => {
    const { store, ctx } = memory();
    const sent = { run: "A9", status: "ready", content: "Done." };
    expect(await reportResult.call(sent, ctx)).toEqual(
      refused("not_found", "There is no run A9 in the run log.", RUN_NOT_FOUND_FIX),
    );
    expect(store.snapshot().runs).toEqual(lumenState().runs);
  });

  it("names a broken runs.md and keeps its bytes", async () => {
    const { ctx, read, root } = await folder();
    await writeFile(join(root, "upstairs/runs.md"), BROKEN_RUNS);
    expect(await reportResult.call(RESULT, ctx)).toEqual(
      refused("broken_file", BROKEN_RUNS_MESSAGE, brokenFix("upstairs/runs.md")),
    );
    expect(await read("runs.md")).toBe(BROKEN_RUNS);
    const desk = value(parseDesk(await read("desk.md"), "upstairs/desk.md"));
    expect(ownCards(desk)).toEqual(lumenState().desk);
  });

  it("checks its input", async () => {
    const bad: [Record<string, unknown>, string][] = [
      [{ ...RESULT, card: "7" }, "card: Invalid string: must match pattern /^[PGRC][0-9]{2,4}$/"],
      [
        { status: "ready", content: "x", run: "A0" },
        "run: Invalid string: must match pattern /^A[1-9][0-9]{0,5}$/",
      ],
      [{ ...RESULT, status: "done" }, 'status: Invalid option: expected one of "ready"|"blocked"'],
      [{ card: "G07", status: "ready" }, "content is missing"],
      [{ ...RESULT, content: "" }, "content: Too small: expected string to have >=1 characters"],
      [
        { ...RESULT, content: "\u0001" },
        "content: Too small: expected string to have >=1 characters",
      ],
      [
        { ...RESULT, content: "x".repeat(8001) },
        "content: Too big: expected string to have <=8000 characters",
      ],
      [
        { ...RESULT, output: "x".repeat(501) },
        "output: Too big: expected string to have <=500 characters",
      ],
    ];
    for (const [input, message] of bad) {
      const { store, ctx } = memory();
      const result = await reportResult.call(input, ctx);
      expect(result.status, JSON.stringify(input)).toBe("invalid_input");
      expect((result.body.error as { message: string }).message, JSON.stringify(input)).toBe(
        message,
      );
      expect(ownCards(store.snapshot().desk), JSON.stringify(input)).toEqual(lumenState().desk);
      expect(store.snapshot().runs, JSON.stringify(input)).toEqual(lumenState().runs);
    }
  });

  it("counts a field sent as null as left out", async () => {
    const { store, ctx } = memory();
    expect(await ok(reportResult, { ...RESULT, run: null, output: null }, ctx)).toEqual({
      card: "G07",
      message: ready("G07"),
    });
    expect(cardOf(store.snapshot(), "G07")?.text).toBe(
      `${G07_TEXT}\n\n### Result, 2026-11-11, test-client\n\n${RESULT.content}`,
    );
  });
});

const RUN = {
  task: "Outline the second onboarding article",
  agent: "juno",
  plan_item: "P1",
  minutes: 25,
  cost_eur: 0.3,
  output: "drafts/onboarding-2.md",
  summary: "The outline has five sections.",
};

describe("log_run", () => {
  it("is a write tool", () => {
    expect(logRun.name).toBe("log_run");
    expect(logRun.readOnly).toBe(false);
  });

  it("logs A2 with its fields in order", async () => {
    const { ctx, read } = await folder();
    const before = await read("runs.md");
    expect(await ok(logRun, RUN, ctx)).toEqual({ id: "A2", message: logged("A2") });
    const entry = [
      "## A2 · 2026-11-11 · done",
      "agent: juno",
      "plan_item: P1",
      "minutes: 25",
      "cost_eur: 0.30",
      "output: drafts/onboarding-2.md",
      "source: juno via test-client",
      "task: Outline the second onboarding article",
      "",
      "The outline has five sections.",
      "",
    ].join("\n");
    expect(await read("runs.md")).toBe(`${before}\n${entry}`);
  });

  it("logs a run with only a task as done, from the connection", async () => {
    const { store, ctx } = memory();
    expect(await ok(logRun, { task: "Answer the founder's question" }, ctx)).toEqual({
      id: "A2",
      message: logged("A2"),
    });
    expect(store.snapshot().runs?.[1]).toEqual({
      id: "A2",
      date: "2026-11-11",
      status: "done",
      source: "test-client",
      task: "Answer the founder's question",
      text: "",
    });
  });

  it("logs a blocked run", async () => {
    const { store, ctx } = memory();
    await ok(logRun, { ...RUN, status: "blocked" }, ctx);
    expect(store.snapshot().runs?.[1]).toMatchObject({ id: "A2", status: "blocked" });
  });

  it("logs A1 when there is no run yet", async () => {
    const { store, ctx } = memory({ runs: [] });
    expect(await ok(logRun, RUN, ctx)).toEqual({ id: "A1", message: logged("A1") });
    expect(store.snapshot().runs?.map((r) => r.id)).toEqual(["A1"]);
  });

  it("rounds the cost to the cent, as runs.md keeps it", async () => {
    const cases: [number, number, string][] = [
      [0.126, 0.13, "0.13"],
      [0.123, 0.12, "0.12"],
      [0.12, 0.12, "0.12"],
      [0.125, 0.13, "0.13"],
      [0.004, 0, "0"],
      [999.999, 1000, "1000"],
      [12, 12, "12"],
    ];
    for (const [sent, kept, written] of cases) {
      const { store, ctx } = memory();
      await ok(logRun, { ...RUN, cost_eur: sent }, ctx);
      expect(store.snapshot().runs?.[1]?.cost_eur, String(sent)).toBe(kept);

      const { ctx: onDisk, read } = await folder();
      await ok(logRun, { ...RUN, cost_eur: sent }, onDisk);
      const text = await read("runs.md");
      expect(text, String(sent)).toContain(`\ncost_eur: ${written}\n`);
      const runs = value(parseRuns(text, "upstairs/runs.md"));
      expect(runs[1]?.cost_eur, String(sent)).toBe(kept);
      expect(runs[1], String(sent)).toEqual(store.snapshot().runs?.[1]);
    }
  });

  it("writes the task as one line and the summary as a block that reads back", async () => {
    const { ctx, read } = await folder();
    const sent = {
      task: "Draft\r\nthe **pricing** post",
      summary: "## Notes\r\nIt went well.  \u0007",
      output: "drafts/\npost.md",
    };
    await ok(logRun, sent, ctx);
    const runs = value(parseRuns(await read("runs.md"), "upstairs/runs.md"));
    expect(runs[1]).toEqual({
      id: "A2",
      date: "2026-11-11",
      status: "done",
      output: "drafts/ post.md",
      source: "test-client",
      task: "Draft the pricing post",
      text: "### Notes\nIt went well.",
    });
  });

  it("answers not_found for an agent that is not on the team", async () => {
    const { store, ctx } = memory();
    expect(await logRun.call({ ...RUN, agent: "nova" }, ctx)).toEqual(
      refused("not_found", "There is no agent nova on this team.", "Use one of: juno."),
    );
    expect(store.snapshot().runs).toEqual(lumenState().runs);
  });

  it("refuses a plan item that is not in this week's plan", async () => {
    const { store, ctx } = memory();
    expect(await logRun.call({ ...RUN, plan_item: "P9" }, ctx)).toEqual(
      refused(
        "invalid_input",
        "P9 is not in this week's plan.",
        "Use one of: P1, P2, or leave plan_item out.",
      ),
    );
    expect(store.snapshot().runs).toEqual(lumenState().runs);
  });

  it("names a broken runs.md and keeps its bytes", async () => {
    const { ctx, read, root } = await folder();
    await writeFile(join(root, "upstairs/runs.md"), BROKEN_RUNS);
    expect(await logRun.call(RUN, ctx)).toEqual(
      refused("broken_file", BROKEN_RUNS_MESSAGE, brokenFix("upstairs/runs.md")),
    );
    expect(await read("runs.md")).toBe(BROKEN_RUNS);
  });

  it("checks its input", async () => {
    const bad: [Record<string, unknown>, string][] = [
      [{ minutes: 20 }, "task is missing"],
      [{ ...RUN, task: "ab" }, "task: Too small: expected string to have >=3 characters"],
      [{ ...RUN, task: "**a**" }, "task: Too small: expected string to have >=3 characters"],
      [
        { ...RUN, task: "x".repeat(301) },
        "task: Too big: expected string to have <=300 characters",
      ],
      [{ ...RUN, status: "ready" }, 'status: Invalid option: expected one of "done"|"blocked"'],
      [
        { ...RUN, agent: "Juno" },
        "agent: must be a slug: lower-case letters and digits joined by dashes",
      ],
      [
        { ...RUN, plan_item: "P0" },
        "plan_item: Invalid string: must match pattern /^P[1-9][0-9]{0,3}$/",
      ],
      [{ ...RUN, minutes: -1 }, "minutes: Too small: expected number to be >=0"],
      [{ ...RUN, minutes: 1441 }, "minutes: Too big: expected number to be <=1440"],
      [{ ...RUN, minutes: 2.5 }, "minutes: Invalid input: expected int, received number"],
      [{ ...RUN, cost_eur: -0.01 }, "cost_eur: Too small: expected number to be >=0"],
      [{ ...RUN, cost_eur: 1000.01 }, "cost_eur: Too big: expected number to be <=1000"],
      [{ ...RUN, cost_eur: "0.40" }, "cost_eur: Invalid input: expected number, received string"],
      [
        { ...RUN, output: "x".repeat(501) },
        "output: Too big: expected string to have <=500 characters",
      ],
      [{ ...RUN, summary: "" }, "summary: Too small: expected string to have >=1 characters"],
      [{ ...RUN, summary: "\u0001" }, "summary: Too small: expected string to have >=1 characters"],
      [
        { ...RUN, summary: "x".repeat(2001) },
        "summary: Too big: expected string to have <=2000 characters",
      ],
    ];
    for (const [input, message] of bad) {
      const { store, ctx } = memory();
      const result = await logRun.call(input, ctx);
      expect(result.status, JSON.stringify(input)).toBe("invalid_input");
      expect((result.body.error as { message: string }).message, JSON.stringify(input)).toBe(
        message,
      );
      expect(store.snapshot().runs, JSON.stringify(input)).toEqual(lumenState().runs);
    }
  });

  it("counts a field sent as null as left out", async () => {
    const { store, ctx } = memory();
    const sent = {
      task: RUN.task,
      status: null,
      agent: null,
      plan_item: null,
      minutes: null,
      cost_eur: null,
      output: null,
      summary: null,
    };
    await ok(logRun, sent, ctx);
    expect(store.snapshot().runs?.[1]).toEqual({
      id: "A2",
      date: "2026-11-11",
      status: "done",
      source: "test-client",
      task: RUN.task,
      text: "",
    });
  });
});
