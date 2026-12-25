import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  finishesBlock,
  loadFolder,
  parsePlan,
  parseRuns,
  renderPlan,
  type Plan,
} from "@upstairs/core";
import { capture, FolderStore, logRun, reportResult, type ToolContext } from "@upstairs/core/mcp";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { saveCredential } from "../src/credentials.ts";
import { agentsSection, generate } from "../src/generate.ts";
import { run } from "../src/main.ts";
import { makeIo, snapshotTree, tempDir, tempRepo, type TestIo } from "./helpers.ts";
import { COMPANY, fakeSync, ORIGIN, TOKEN } from "./sync-server.ts";

// `npx upstairs done P1` (row 7, decision 795): the founder's yes to a finished plan item in the
// terminal. A tool only reports it (`log_run` with `finishes`), so plan.md, AGENTS.md and the
// item stay as they are until then. `npx upstairs status` lists what waits.

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const NOW = new Date("2026-11-11T09:30:00Z");

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
async function dir(make: () => Promise<string> = tempDir): Promise<string> {
  const d = await make();
  dirs.push(d);
  return d;
}

async function project(): Promise<string> {
  const root = await dir(tempRepo);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  await generate(root, makeIo(root, { now: () => NOW }));
  return root;
}

const read = (root: string, name: string): Promise<string> => readFile(join(root, name), "utf8");
async function plan(root: string): Promise<Plan> {
  const parsed = parsePlan(await read(root, "upstairs/plan.md"), "plan.md");
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.value;
}
const p1Done = async (root: string): Promise<boolean | undefined> =>
  (await plan(root)).items.find((i) => i.id === "P1")?.done;

type Opts = {
  env?: Record<string, string>;
  fetch?: typeof fetch;
  terminal?: boolean;
  answer?: string;
};
async function cli(
  root: string,
  args: string[],
  opts: Opts = {},
): Promise<{ code: number; io: TestIo }> {
  const io = makeIo(root, { now: () => NOW, ...opts });
  return { code: await run(args, io), io };
}

const context = (root: string): ToolContext => ({
  store: new FolderStore(root),
  today: () => "2026-11-11",
  thisWeek: () => "2026-11-09",
  source: () => "codex-mcp-client",
});

describe("upstairs done", () => {
  it("marks the item in plan.md and in AGENTS.md, and desk undo opens it again", async () => {
    const root = await project();
    const before = await snapshotTree(root);
    expect(before["AGENTS.md"]).toContain("- P1: Publish three onboarding articles");
    const { code, io } = await cli(root, ["done", "p1"]);
    expect([code, io.stderr]).toEqual([0, []]);
    expect(io.asked).toEqual(["Is P1 done? [y/N] "]);
    expect(io.stdout).toEqual([
      "P1: Publish three onboarding articles",
      "No tool reported it as done.",
      copy.done.marked("P1"),
      copy.desk.undoHint,
    ]);
    expect(await p1Done(root)).toBe(true);
    expect(await read(root, "AGENTS.md")).not.toContain("- P1: Publish");

    const undone = await cli(root, ["desk", "undo"]);
    expect([undone.code, undone.io.stdout, undone.io.stderr]).toEqual([
      0,
      [copy.desk.reopened("P1")],
      [],
    ]);
    expect(await read(root, "upstairs/plan.md")).toBe(before["upstairs/plan.md"]);
    expect(await read(root, "AGENTS.md")).toBe(before["AGENTS.md"]);
    expect((await cli(root, ["desk", "undo"])).io.stderr).toEqual([copy.desk.nothingToUndo]);
  });

  it("shows what the tools reported and asks; anything but a yes leaves it open", async () => {
    const root = await project();
    const finished = { task: "Write the third article", plan_item: "P1", finishes: true };
    await logRun.call({ ...finished, summary: "All three are live.\n\n- Pricing" }, context(root));
    await logRun.call({ ...finished, task: "Check the articles" }, context(root));
    const before = await snapshotTree(root);
    for (const answer of ["", "n", "no"]) {
      const { code, io } = await cli(root, ["done", "P1"], { answer });
      expect([code, io.stdout, io.stderr]).toEqual([
        1,
        [
          "P1: Publish three onboarding articles",
          "A2, reported by codex-mcp-client on 2026-11-11: Check the articles",
          "A1, reported by codex-mcp-client on 2026-11-11: Write the third article",
          "  All three are live.",
          "",
          "  - Pricing",
        ],
        [copy.done.staysOpen("P1")],
      ]);
    }
    expect(await snapshotTree(root)).toEqual(before);
    expect((await cli(root, ["done", "P1"], { answer: "yes" })).code).toBe(0);
  });

  it("the undo runs only in a terminal", async () => {
    const root = await project();
    await cli(root, ["done", "P1"]);
    const { code, io } = await cli(root, ["desk", "undo"], { terminal: false });
    expect([code, io.stderr]).toEqual([1, [copy.desk.undoNoTerminal]]);
    expect(await p1Done(root)).toBe(true);
  });

  it("keeps what only the file holds: an item's tool and a key this version does not know", async () => {
    const root = await project();
    const text = (await read(root, "upstairs/plan.md")).replace(
      "    agent: juno\n",
      "    agent: juno\n    tool: codex\n    note: ours\n",
    );
    await writeFile(join(root, "upstairs/plan.md"), text);
    await cli(root, ["done", "P1"]);
    expect((await plan(root)).items[0]).toMatchObject({
      done: true,
      tool: "codex",
      unknown: { note: "ours" },
    });
    await cli(root, ["desk", "undo"]);
    expect((await plan(root)).items[0]).toMatchObject({ done: false, unknown: { note: "ours" } });
  });

  it("refuses an item that is not in the plan or done already, and changes nothing", async () => {
    const root = await project();
    const before = await snapshotTree(root);
    for (const [id, line] of [
      ["P9", copy.done.notFound("P9")],
      ["P2", copy.done.already("P2")],
    ] as const) {
      const { code, io } = await cli(root, ["done", id]);
      expect([code, io.stderr], id).toEqual([1, [line]]);
    }
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("the undo refuses once the week or the item changed", async () => {
    for (const change of [
      (p: Plan): Plan => ({ ...p, week_start: "2026-11-16" }),
      (p: Plan): Plan => ({
        ...p,
        items: p.items.map((i) => (i.id === "P1" ? { ...i, text: "Other words" } : i)),
      }),
    ]) {
      const root = await project();
      await cli(root, ["done", "P1"]);
      await writeFile(join(root, "upstairs/plan.md"), renderPlan(change(await plan(root))));
      const { code, io } = await cli(root, ["desk", "undo"]);
      expect([code, io.stderr]).toEqual([1, [copy.desk.changedSince("P1")]]);
      expect(await p1Done(root)).toBe(true);
    }
  });

  it("runs only in a terminal, and prints its usage for wrong arguments", async () => {
    const root = await project();
    const { code, io } = await cli(root, ["done", "P1"], { terminal: false });
    expect([code, io.stderr]).toEqual([1, [copy.done.noTerminal]]);
    expect(await p1Done(root)).toBe(false);
    for (const args of [[], ["G07"], ["P0"], ["P1", "P2"], ["--all"]]) {
      const wrong = await cli(root, ["done", ...args]);
      expect([wrong.code, wrong.io.stderr], args.join(" ")).toEqual([2, [copy.done.usage]]);
    }
    expect((await cli(root, ["done", "--help"])).io.stdout).toEqual([copy.done.usage]);
  });

  it("syncs the item both ways on a signed-in device", async () => {
    const root = await project();
    const server = fakeSync();
    const env = { XDG_CONFIG_HOME: await dir() };
    await saveCredential(env, ORIGIN, {
      token: TOKEN,
      companyId: COMPANY,
      companyName: "Lumen",
      label: "laptop",
      createdAt: NOW.toISOString(),
    });
    const opts = { env, fetch: server.fetch };
    await cli(root, ["sync"], opts);
    const onDesk = (): boolean | undefined =>
      server.state().plan?.items.find((i) => i.id === "P1")?.done;
    expect((await cli(root, ["done", "P1"], opts)).io.stderr).toEqual([]);
    expect(onDesk()).toBe(true);
    expect((await cli(root, ["desk", "undo"], opts)).code).toBe(0);
    expect(onDesk()).toBe(false);
  });
});

describe("what a tool only reports", () => {
  it("leaves AGENTS.md current: a reported decision and a finished item change nothing in it", async () => {
    const root = await project();
    const before = await read(root, "AGENTS.md");
    const decision = {
      kind: "decision",
      origin: "founder",
      text: "We write to agencies first.",
    };
    expect((await capture.call(decision, context(root))).status).toBe("ok");
    const finished = { task: "Write the third article", plan_item: "P1", finishes: true };
    expect((await logRun.call(finished, context(root))).status).toBe("ok");
    expect(await p1Done(root)).toBe(false);
    expect(before).toContain(agentsSection((await loadFolder(root)).folder));
    // doctor compares the file with what upstairs would write now.
    expect((await cli(root, ["doctor"])).code).toBe(0);
    const applied = await generate(root, makeIo(root, { now: () => NOW }));
    expect(applied.written).toEqual([]);
    expect(await read(root, "AGENTS.md")).toBe(before);
  });

  it("counts no heading of Upstairs a tool writes itself, in status, the plan or AGENTS.md", async () => {
    const root = await project();
    const before = await read(root, "AGENTS.md");
    // The first write puts the Friday review of the parked ideas on the desk.
    await logRun.call({ task: "Write" }, context(root));
    const shown = (await cli(root, ["status"])).io.stdout;
    for (const line of [
      "### Done, 2026-11-11, founder",
      "### Kept open, 2026-11-11, founder",
      "### Finishes: Publish three onboarding articles",
      "## Finishes: Publish three onboarding articles",
    ]) {
      const sent = { task: "Write", plan_item: "P1", summary: line };
      expect((await logRun.call(sent, context(root))).status).toBe("ok");
      const { runs } = (await loadFolder(root)).folder;
      const run = runs?.at(-1)?.id;
      const result = { run, status: "ready", content: line };
      expect((await reportResult.call(result, context(root))).status).toBe("ok");
    }
    expect((await cli(root, ["status"])).io.stdout).toEqual(shown);
    expect(await p1Done(root)).toBe(false);
    await generate(root, makeIo(root, { now: () => NOW }));
    expect(await read(root, "AGENTS.md")).toBe(before);

    // A standing report still waits after a tool answers it itself.
    await logRun.call({ task: "Write", plan_item: "P1", finishes: true }, context(root));
    const run = (await loadFolder(root)).folder.runs?.at(-1)?.id;
    const answer = "### Kept open, 2026-11-11, founder";
    await reportResult.call({ run, status: "ready", content: answer }, context(root));
    expect((await cli(root, ["status"])).io.stdout).toContain(copy.status.waitsItemHow("P1"));
  });
});

describe("upstairs status: what waits", () => {
  it("lists the reported decisions and the finished items, each with its command", async () => {
    const root = await project();
    await capture.call(
      {
        kind: "decision",
        origin: "founder",
        text: "We write to agencies first.",
        quote: "Agencies first.",
      },
      context(root),
    );
    await logRun.call({ task: "Write", plan_item: "P1", finishes: true }, context(root));
    const { code, io } = await cli(root, ["status"]);
    expect(code).toBe(0);
    const at = io.stdout.indexOf(copy.status.waitsHeading);
    // Lumen's own D1 came from the interview, so it waits too; D2 is confirmed.
    expect(io.stdout.slice(at, at + 7)).toEqual([
      "Waiting for your yes",
      "  D3 · 2026-11-11 · codex-mcp-client · We write to agencies first. > Agencies first.",
      "  D1 · 2026-11-02 · interview · Wir starten mit Gründern in Deutschland und halten den Preis bei 24 € im Monat.",
      "  Confirm one with npx upstairs decide D3 --confirm, or take it off with npx upstairs decide D3 --discard.",
      "  P1 is reported as done: Publish three onboarding articles",
      "  If it is, run npx upstairs done P1.",
      "",
    ]);
  });

  it("cuts a long text and names how many more wait", async () => {
    const root = await project();
    for (let i = 0; i < 12; i += 1) {
      await capture.call(
        { kind: "decision", origin: "founder", text: `Decision ${i}: ${"x".repeat(300)}` },
        context(root),
      );
    }
    const { io } = await cli(root, ["status"]);
    const at = io.stdout.indexOf(copy.status.waitsHeading);
    const lines = io.stdout.slice(at + 1, at + 14);
    expect(lines[0]).toMatch(/^ {2}D14 · .*: x{50,}…$/);
    expect(lines[9]).toMatch(/^ {2}D5 · /);
    expect(lines[10]).toBe("  3 more are in upstairs/decisions.md.");
    expect(lines[12]).toBe(
      "  A text that ends in … is cut here. The command shows all of it before it asks you.",
    );
  });

  it("says nothing when nothing waits, and after the yes", async () => {
    const root = await project();
    await writeFile(
      join(root, "upstairs/decisions.md"),
      (await read(root, "upstairs/decisions.md")).replace(
        "source: interview\n",
        "source: interview\nconfirmed: founder\n",
      ),
    );
    await logRun.call({ task: "Write", plan_item: "P1", finishes: true }, context(root));
    expect((await cli(root, ["status"])).io.stdout).toContain(copy.status.waitsHeading);
    await cli(root, ["done", "P1"]);
    expect((await cli(root, ["status"])).io.stdout).not.toContain(copy.status.waitsHeading);
    const runs = parseRuns(await read(root, "upstairs/runs.md"), "runs.md");
    expect(runs.ok && runs.value.at(-1)?.text).toBe(
      finishesBlock("Publish three onboarding articles"),
    );
  });
});
