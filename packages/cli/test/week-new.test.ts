import { cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseParked, parsePlan, renderParked, type ParkedIdea, type Plan } from "@upstairs/core";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { generate } from "../src/generate.ts";
import { run } from "../src/main.ts";
import {
  makeIo,
  snapshotTree,
  tempDir,
  tempRepo,
  type MakeIoOptions,
  type TestIo,
} from "./helpers.ts";

// `npx upstairs week new` (the founder, 2026-12-24): what is open moves along, parked ideas go in
// when he says so, and the old plan.md stays as upstairs/weeks/<its Monday>.md, byte for byte.

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
/** Lumen's plan is the week of 2026-11-09; this is its Friday. */
const FRIDAY = new Date("2026-11-13T11:00:00Z");
const OLD = "2026-11-09";
const NEXT = "2026-11-16";
const KEPT = `upstairs/weeks/${OLD}.md`;
const c = copy.week;

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const LATER: ParkedIdea = {
  id: "I2",
  date: "2026-11-10",
  status: "open",
  plan_week: OLD,
  reason: "not on this week's plan",
  text: "A webinar\nfor studios,   live.",
};
const DROPPED: ParkedIdea = { ...LATER, id: "I3", date: "2026-11-01", status: "dropped" };

/** A temp repo with Lumen in `upstairs/`, and the ideas I1 (juno's, open), I2 (open) and I3. */
async function lumen(): Promise<string> {
  const root = await tempRepo();
  dirs.push(root);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  await writeFile(
    join(root, "upstairs/parked.md"),
    renderParked([...(await ideas(root)), LATER, DROPPED]),
  );
  return root;
}

const read = (root: string, path: string): Promise<string> => readFile(join(root, path), "utf8");
const write = (root: string, path: string, text: string): Promise<void> =>
  writeFile(join(root, path), text);

async function ideas(root: string): Promise<ParkedIdea[]> {
  const parsed = parseParked(await read(root, "upstairs/parked.md"), "p");
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.value;
}

async function plan(root: string): Promise<Plan> {
  const parsed = parsePlan(await read(root, "upstairs/plan.md"), "p");
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.value;
}

async function cli(
  root: string,
  args: string[],
  opts: MakeIoOptions = {},
): Promise<{ code: number; io: TestIo }> {
  const io = makeIo(root, { now: () => FRIDAY, ...opts });
  return { code: await run(args, io), io };
}

const weekNew = (
  root: string,
  typed: MakeIoOptions["typed"] = [],
  opts: MakeIoOptions = {},
): Promise<{ code: number; io: TestIo }> => cli(root, ["week", "new"], { typed, ...opts });

/** Both ideas left parked, the goal kept, no priority, and the yes. */
const PLAIN = ["", "", "", [], "y"];

describe("upstairs week new", () => {
  it("starts the coming week: open items, a parked idea, the goal and new priorities", async () => {
    const root = await lumen();
    const before = await read(root, "upstairs/plan.md");
    const { code, io } = await weekNew(root, [
      "y",
      "",
      "30 paying customers by the end of January",
      ["Ship the yearly plan", "  Ask \u001b[31mfive studios\t why  "],
      "yes",
    ]);
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);

    expect(await plan(root)).toEqual({
      week_start: NEXT,
      small_minutes: 30,
      quarter_goal: "30 paying customers by the end of January",
      items: [
        // P2 is done and stays behind; its number is not given again.
        { id: "P1", text: "Publish three onboarding articles", agent: "juno", done: false },
        {
          id: "P3",
          text: "Ein Rechner für den Stundensatz als Lead-Magnet.",
          agent: "juno",
          done: false,
        },
        { id: "P4", text: "Ship the yearly plan", done: false },
        { id: "P5", text: "Ask [31mfive studios why", done: false },
      ],
      notes: "Keep the week small.\n",
    });
    expect(await read(root, KEPT)).toBe(before);
    expect((await ideas(root)).map((i) => [i.id, i.status])).toEqual([
      ["I1", "done"],
      ["I2", "open"],
      ["I3", "dropped"],
    ]);

    expect(io.asked).toEqual([
      c.askIdea("I1"),
      c.askIdea("I2"),
      c.askGoal,
      c.askPriorities,
      c.ask(NEXT),
    ]);
    expect(io.stdout).toEqual([
      c.moves(OLD, NEXT),
      "  P1 Publish three onboarding articles",
      c.staysDone(["P2"]),
      c.notesMove,
      c.keeps(KEPT),
      c.untilYes,
      "",
      c.ideas,
      "I1 · 2026-11-04 · Ein Rechner für den Stundensatz als Lead-Magnet. (not on this week's plan)",
      "I2 · 2026-11-10 · A webinar for studios, live. (not on this week's plan)",
      "",
      c.goal("25 paying customers by the end of the year"),
      "",
      "",
      c.week(NEXT),
      c.goal("30 paying customers by the end of January"),
      "  P1 Publish three onboarding articles",
      "  P3 Ein Rechner für den Stundensatz als Lead-Magnet.",
      "  P4 Ship the yearly plan",
      "  P5 Ask [31mfive studios why",
      "",
      c.started(NEXT, 4),
      copy.desk.undoHint,
    ]);
  });

  it("Enter at every question leaves the ideas parked and the goal as it is", async () => {
    const root = await lumen();
    const parked = await read(root, "upstairs/parked.md");
    expect((await weekNew(root, PLAIN)).code).toBe(0);
    const next = await plan(root);
    expect(next.week_start).toBe(NEXT);
    expect(next.quarter_goal).toBe("25 paying customers by the end of the year");
    expect(next.items.map((i) => i.id)).toEqual(["P1"]);
    expect(await read(root, "upstairs/parked.md")).toBe(parked);
  });

  it("moves an item with its tool and the keys this version does not know, in order", async () => {
    const root = await lumen();
    const text = [
      "---",
      `week_start: ${OLD}`,
      "small_minutes: 45",
      "theme: focus",
      "items:",
      "  - id: P7",
      "    text: Second",
      "    tool: codex",
      "    reach: weekly",
      "    done: false",
      "  - id: P9",
      "    text: Over",
      "    done: true",
      "  - id: P2",
      "    text: First",
      "    done: false",
      "---",
      "",
    ].join("\r\n");
    await write(root, "upstairs/plan.md", text);
    const { io } = await weekNew(root, ["", "", "", ["More"], "y"]);
    expect(io.stdout).toContain(c.noGoal);
    expect(io.asked).toContain(c.askGoalNone);
    expect(io.stdout).not.toContain(c.notesMove);
    expect(await read(root, KEPT)).toBe(text);
    const next = await plan(root);
    expect(next).toEqual({
      week_start: NEXT,
      small_minutes: 45,
      unknown: { theme: "focus" },
      items: [
        { id: "P7", text: "Second", tool: "codex", done: false, unknown: { reach: "weekly" } },
        { id: "P2", text: "First", done: false },
        { id: "P10", text: "More", done: false },
      ],
      notes: "",
    });
  });

  it("writes AGENTS.md anew when upstairs has its section there", async () => {
    const root = await lumen();
    await generate(root, makeIo(root));
    expect(await read(root, "AGENTS.md")).toContain(OLD);
    expect((await weekNew(root, ["", "", "", ["Ship the yearly plan"], "y"])).code).toBe(0);
    const agents = await read(root, "AGENTS.md");
    expect(agents).toContain(NEXT);
    expect(agents).toContain("Ship the yearly plan");
    expect(agents).not.toContain(OLD);
    expect((await cli(root, ["doctor"])).code).toBe(0);
  });

  it("starts empty when nothing is open", async () => {
    const root = await lumen();
    const text = (await read(root, "upstairs/plan.md")).replace("done: false", "done: true");
    await write(root, "upstairs/plan.md", text);
    const { io } = await weekNew(root, PLAIN);
    expect(io.stdout[0]).toBe(c.nothingOpen(OLD, NEXT));
    expect(io.stdout).toContain(c.staysDone(["P1", "P2"]));
    expect(io.stdout).toContain(c.empty);
    expect((await plan(root)).items).toEqual([]);
  });

  it("asks about no idea when none is open", async () => {
    const root = await lumen();
    await rm(join(root, "upstairs/parked.md"));
    const { code, io } = await weekNew(root, ["", [], "y"]);
    expect(code).toBe(0);
    expect(io.stdout).not.toContain(c.ideas);
    expect(await snapshotTree(join(root, "upstairs"))).not.toHaveProperty("parked.md");
  });
});

describe("the numbers of the old weeks", () => {
  /** Lumen with P1, the item of the open card G07, done. */
  async function ticked(): Promise<string> {
    const root = await lumen();
    const text = await read(root, "upstairs/plan.md");
    await write(root, "upstairs/plan.md", text.replace("done: false", "done: true"));
    return root;
  }

  it("are not given again by parked plan", async () => {
    const root = await ticked();
    expect((await weekNew(root, PLAIN)).code).toBe(0);
    expect((await plan(root)).items).toEqual([]);
    const { code, io } = await cli(root, ["parked", "plan", "I1"]);
    expect([code, io.stdout[0]]).toEqual([0, copy.parked.planned("I1", "P3")]);
    expect((await plan(root)).items.map((i) => i.id)).toEqual(["P3"]);
  });

  it("are not given again by the week after", async () => {
    const root = await ticked();
    await weekNew(root, PLAIN);
    const later = () => new Date("2026-11-20T11:00:00Z");
    expect((await weekNew(root, ["", "", "", ["One"], "y"], { now: later })).code).toBe(0);
    expect((await plan(root)).items.map((i) => i.id)).toEqual(["P3"]);
  });

  it("are not given again where only a card still names them, as on a second device", async () => {
    const root = await ticked();
    await weekNew(root, PLAIN);
    await rm(join(root, "upstairs/weeks"), { recursive: true });
    await cli(root, ["parked", "plan", "I1"]);
    expect((await plan(root)).items.map((i) => i.id)).toEqual(["P2"]);
  });

  it("names the open cards of the items that stay behind", async () => {
    const root = await ticked();
    const { io } = await weekNew(root, PLAIN);
    expect(io.stdout).toContain(c.openCards(["G07"]));
    expect((await weekNew(await lumen(), PLAIN)).io.stdout).not.toContain(c.openCards(["G07"]));
  });
});

describe("which week", () => {
  it("is this week from Monday to Thursday when plan.md is older", async () => {
    const root = await lumen();
    const thursday = new Date("2026-11-26T11:00:00Z");
    expect((await weekNew(root, PLAIN, { now: () => thursday })).code).toBe(0);
    expect((await plan(root)).week_start).toBe("2026-11-23");
    expect(await snapshotTree(join(root, "upstairs/weeks"))).toHaveProperty([`${OLD}.md`]);
  });

  it("changes nothing when plan.md is that week already, or a later one", async () => {
    const root = await lumen();
    const before = await snapshotTree(root);
    const tuesday = await weekNew(root, [], { now: () => new Date("2026-11-10T11:00:00Z") });
    expect([tuesday.code, tuesday.io.stdout, tuesday.io.stderr]).toEqual([
      0,
      [c.already(OLD), c.fromFriday],
      [],
    ]);
    const earlier = await weekNew(root, [], { now: () => new Date("2026-11-06T11:00:00Z") });
    expect([earlier.code, earlier.io.stdout]).toEqual([0, [c.already(OLD)]]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("run twice on a Friday starts one week", async () => {
    const root = await lumen();
    await weekNew(root, PLAIN);
    const before = await snapshotTree(root);
    const again = await weekNew(root);
    expect([again.code, again.io.stdout]).toEqual([0, [c.already(NEXT)]]);
    expect(await snapshotTree(root)).toEqual(before);
  });
});

describe("nothing is written before the yes", () => {
  it("holds at every question, and a no changes nothing", async () => {
    const root = await lumen();
    const before = await snapshotTree(root);
    const seen: number[] = [];
    const { code, io } = await weekNew(root, ["y", "y", "A goal", ["One"], ""], {
      beforeTyped: async (at) => {
        expect(await snapshotTree(root)).toEqual(before);
        seen.push(at);
      },
    });
    expect(seen).toEqual([0, 1, 2, 3, 4]);
    expect(code).toBe(1);
    expect(io.stderr).toEqual([c.stopped]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it.each([0, 1, 2, 3, 4])("Ctrl+C at question %i ends the command there", async (at) => {
    const root = await lumen();
    const before = await snapshotTree(root);
    const typed = ["y", "y", "A goal", ["One"], "y"].slice(0, at);
    const { code, io } = await weekNew(root, [...typed, undefined]);
    expect(io.asked).toHaveLength(at + 1);
    expect(code).toBe(1);
    expect(io.stderr).toEqual([c.stopped]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it.each([
    [
      "plan.md",
      async (root: string) => {
        const text = await read(root, "upstairs/plan.md");
        await write(root, "upstairs/plan.md", text.replace("three", "four"));
      },
    ],
    ["an idea he took", (root: string) => cli(root, ["parked", "drop", "I1"])],
  ])("refuses when %s changed while it asked", async (_what, change) => {
    const root = await lumen();
    let before: Record<string, string> = {};
    const { code, io } = await weekNew(root, ["y", "", "", [], "y"], {
      beforeTyped: async (at) => {
        if (at !== 4) return;
        await change(root);
        before = await snapshotTree(root);
      },
    });
    expect(code).toBe(1);
    expect(io.stderr).toEqual([c.changedMeanwhile]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("keeps an idea a tool parked while it asked", async () => {
    const root = await lumen();
    const { code } = await weekNew(root, ["y", "", "", [], "y"], {
      beforeTyped: async (at) => {
        if (at !== 4) return;
        const more = renderParked([...(await ideas(root)), { ...LATER, id: "I4" }]);
        await write(root, "upstairs/parked.md", more);
      },
    });
    expect(code).toBe(0);
    expect((await ideas(root)).map((i) => i.status)).toEqual(["done", "open", "dropped", "open"]);
  });
});

describe("the kept week", () => {
  it("is never overwritten: a file there that differs stops the command", async () => {
    const root = await lumen();
    await mkdir(join(root, "upstairs/weeks"));
    await write(root, KEPT, "my own notes\n");
    const before = await snapshotTree(root);
    const { code, io } = await weekNew(root);
    expect([code, io.asked, io.stderr]).toEqual([1, [], [c.keptDiffers(KEPT)]]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("is checked again at the write", async () => {
    const root = await lumen();
    const { code, io } = await weekNew(root, PLAIN, {
      beforeTyped: async (at) => {
        if (at !== 4) return;
        await mkdir(join(root, "upstairs/weeks"));
        await write(root, KEPT, "my own notes\n");
      },
    });
    expect([code, io.stderr]).toEqual([1, [c.keptDiffers(KEPT)]]);
    expect(await read(root, KEPT)).toBe("my own notes\n");
    expect((await plan(root)).week_start).toBe(OLD);
  });

  it("may be there with the same bytes, as after a crash, and desk undo leaves it then", async () => {
    const root = await lumen();
    await mkdir(join(root, "upstairs/weeks"));
    await write(root, KEPT, await read(root, "upstairs/plan.md"));
    const before = await snapshotTree(join(root, "upstairs"));
    expect((await weekNew(root, PLAIN)).code).toBe(0);
    const undo = await cli(root, ["desk", "undo"]);
    expect(undo.io.stdout).toEqual([c.back(OLD)]);
    expect(await snapshotTree(join(root, "upstairs"))).toEqual(before);
  });

  it.each(["weeks", `weeks/${OLD}.md`])("is never written through a link at %s", async (at) => {
    const root = await lumen();
    const target = await tempDir();
    dirs.push(target);
    if (at !== "weeks") await mkdir(join(root, "upstairs/weeks"));
    await symlink(at === "weeks" ? target : join(target, "x.md"), join(root, "upstairs", at));
    const { code, io } = await weekNew(root);
    expect([code, io.asked]).toEqual([1, []]);
    expect(io.stderr).toEqual([c.notAFile(`upstairs/${at}`)]);
    expect(await snapshotTree(target)).toEqual({});
  });
});

describe("npx upstairs desk undo", () => {
  it("takes the whole step back: the plan, the ideas and the week file", async () => {
    const root = await lumen();
    const before = await snapshotTree(join(root, "upstairs"));
    await weekNew(root, ["y", "y", "A goal", ["One"], "y"]);
    const { code, io } = await cli(root, ["desk", "undo"]);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([
      c.back(OLD),
      c.keptGone(KEPT),
      copy.desk.parkedAgain("I1"),
      copy.desk.parkedAgain("I2"),
    ]);
    expect(await snapshotTree(join(root, "upstairs"))).toEqual(before);
    expect((await cli(root, ["desk", "undo"])).io.stderr).toEqual([copy.desk.nothingToUndo]);
  });

  it("leaves other kept weeks alone, and a later idea too", async () => {
    const root = await lumen();
    await mkdir(join(root, "upstairs/weeks"));
    await write(root, "upstairs/weeks/2026-11-02.md", "older\n");
    await weekNew(root, ["y", "", "", [], "y"]);
    const more = renderParked([...(await ideas(root)), { ...LATER, id: "I4" }]);
    await write(root, "upstairs/parked.md", more);
    expect((await cli(root, ["desk", "undo"])).code).toBe(0);
    expect(await snapshotTree(join(root, "upstairs/weeks"))).toEqual({
      "2026-11-02.md": "older\n",
    });
    expect((await ideas(root)).map((i) => i.status)).toEqual(["open", "open", "dropped", "open"]);
  });

  it.each([
    ["upstairs/plan.md", "upstairs/plan.md", "three", "four"],
    [KEPT, KEPT, "three", "four"],
    ["upstairs/parked.md", "I1", "2026-11-04 · done", "2026-11-04 · dropped"],
  ])("takes nothing back when %s changed since", async (path, named, from, to) => {
    const root = await lumen();
    await weekNew(root, ["y", "", "", [], "y"]);
    const text = await read(root, path);
    expect(text).toContain(from);
    await write(root, path, text.replace(from, to));
    const before = await snapshotTree(root);
    const { code, io } = await cli(root, ["desk", "undo"]);
    expect([code, io.stderr]).toEqual([1, [copy.desk.changedSince(named)]]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("runs only in a terminal, as the week did", async () => {
    const root = await lumen();
    await weekNew(root, PLAIN);
    const { code, io } = await cli(root, ["desk", "undo"], { terminal: false });
    expect([code, io.stderr]).toEqual([1, [copy.desk.undoNoTerminal]]);
    expect((await plan(root)).week_start).toBe(NEXT);
  });

  it("reads a journal whose plans are not the weeks it names as none", async () => {
    const root = await lumen();
    await weekNew(root, PLAIN);
    const path = join(root, ".upstairs/undo.json");
    const text = await readFile(path, "utf8");
    await writeFile(path, text.replace(`"from": "${OLD}"`, '"from": "2026-11-02"'));
    const { code, io } = await cli(root, ["desk", "undo"]);
    expect([code, io.stderr]).toEqual([1, [copy.desk.nothingToUndo]]);
    expect((await plan(root)).week_start).toBe(NEXT);
  });
});

describe("refusals", () => {
  it("refuses without a terminal and changes nothing", async () => {
    const root = await lumen();
    const before = await snapshotTree(root);
    const { code, io } = await weekNew(root, [], { terminal: false });
    expect([code, io.asked, io.stderr]).toEqual([1, [], [c.noTerminal]]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("refuses without plan.md, and without upstairs/", async () => {
    const root = await lumen();
    await rm(join(root, "upstairs/plan.md"));
    expect((await weekNew(root)).io.stderr).toEqual([c.noPlan]);
    const bare = await tempRepo();
    dirs.push(bare);
    expect((await weekNew(bare)).io.stderr).toEqual([copy.team.noFolder]);
  });

  it("names the line of a plan.md that does not read", async () => {
    const root = await lumen();
    const text = await read(root, "upstairs/plan.md");
    await write(root, "upstairs/plan.md", text.replace("    agent: juno", "    agent: [juno"));
    const { code, io } = await weekNew(root);
    expect([code, io.asked]).toEqual([1, []]);
    expect(io.stderr[0]).toBe(copy.desk.issues);
    expect(io.stderr[1]).toMatch(/^upstairs\/plan\.md: .*line \d+/);
  });

  it("refuses a plan.md that is not UTF-8, which it could not keep byte for byte", async () => {
    const root = await lumen();
    const text = await read(root, "upstairs/plan.md");
    const bytes = Buffer.from(text.replace("Keep the week small.", "Caf\u00e9."), "latin1");
    await writeFile(join(root, "upstairs/plan.md"), bytes);
    const { code, io } = await weekNew(root);
    expect([code, io.asked, io.stderr]).toEqual([1, [], [c.notUtf8]]);
    expect((await readFile(join(root, "upstairs/plan.md"))).equals(bytes)).toBe(true);
  });

  it("names a parked.md that does not read before it asks", async () => {
    const root = await lumen();
    await write(root, "upstairs/parked.md", "# Parked ideas\n\n## I1 · someday · open\n");
    const { code, io } = await weekNew(root);
    expect([code, io.asked]).toEqual([1, []]);
    expect(io.stderr.join("\n")).toContain("upstairs/parked.md");
  });

  it("refuses a folder of a newer format before it asks", async () => {
    const root = await lumen();
    await write(root, "upstairs/.upstairs-format", "2\n");
    const { code, io } = await weekNew(root);
    expect([code, io.asked, io.stderr]).toEqual([1, [], [copy.formatTooNew]]);
  });

  it("answers wrong arguments with a usage line", async () => {
    const root = await lumen();
    for (const [args, line] of [
      [["week", "--last", "--all"], copy.unknownOption("--all")],
      [["week", "old"], c.unknownSubcommand("old")],
      [["week", "--all"], copy.unknownOption("--all")],
      [["week", "new", "now"], copy.unexpectedArgument("week new", "now")],
      [["week", "new", "--yes"], copy.unknownOption("--yes")],
    ] as const) {
      const { code, io } = await cli(root, [...args]);
      expect([code, io.stderr]).toEqual([2, line === undefined ? [c.usage] : [line, c.usage]]);
    }
    for (const args of [
      ["week", "-h"],
      ["week", "new", "--help"],
    ]) {
      expect((await cli(root, args)).io.stdout).toEqual([c.usage]);
    }
  });
});
