import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseParked, parsePlan, renderParked, type ParkedIdea, type Plan } from "@upstairs/core";
import { FolderStore } from "@upstairs/core/mcp";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { run } from "../src/main.ts";
import { makeIo, snapshotTree, tempDir, tempRepo, type TestIo } from "./helpers.ts";

// `upstairs parked` (call 363, decision 208) on the Lumen folder: the open ideas, and keep, drop
// or plan one, as the Desk's parked review answers it (call 360).

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
/** A Wednesday of Lumen's plan week (2026-11-09). */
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

const LATER: ParkedIdea = {
  id: "I2",
  date: "2026-11-10",
  status: "open",
  plan_week: "2026-11-09",
  reason: "not on this week's plan",
  text: "A webinar\nfor studios,   live.",
};
const DROPPED: ParkedIdea = { ...LATER, id: "I3", date: "2026-11-01", status: "dropped" };

/** A temp repo with Lumen in `upstairs/`, with `extra` ideas after its I1. */
async function lumen(extra: ParkedIdea[] = [LATER, DROPPED]): Promise<string> {
  const root = await dir(tempRepo);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  if (extra.length > 0) {
    await writeFile(
      join(root, "upstairs/parked.md"),
      renderParked([...(await ideas(root)), ...extra]),
    );
  }
  return root;
}

async function ideas(root: string): Promise<ParkedIdea[]> {
  const read = parseParked(await readFile(join(root, "upstairs/parked.md"), "utf8"), "p");
  if (!read.ok) throw new Error(JSON.stringify(read.issues));
  return read.value;
}

async function plan(root: string): Promise<Plan> {
  const read = parsePlan(await readFile(join(root, "upstairs/plan.md"), "utf8"), "p");
  if (!read.ok) throw new Error(JSON.stringify(read.issues));
  return read.value;
}

async function parked(
  root: string,
  args: string[],
  now: Date = NOW,
): Promise<{ code: number; io: TestIo }> {
  const io = makeIo(root, { now: () => now });
  const code = await run(["parked", ...args], io);
  return { code, io };
}

describe("upstairs parked", () => {
  it("lists the open ideas, oldest first", async () => {
    const root = await lumen();
    const { code, io } = await parked(root, []);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([
      "I1 · 2026-11-04 · Ein Rechner für den Stundensatz als Lead-Magnet. (not on this week's plan)",
      "I2 · 2026-11-10 · A webinar for studios, live. (not on this week's plan)",
      "",
      copy.parked.howTo,
    ]);
  });

  it("says so when no idea is open", async () => {
    const root = await lumen([]);
    await rm(join(root, "upstairs/parked.md"));
    expect((await parked(root, [])).io.stdout).toEqual([copy.parked.empty]);
  });

  it("keep leaves the idea parked and writes nothing", async () => {
    const root = await lumen();
    const before = await snapshotTree(root);
    const { code, io } = await parked(root, ["keep", "i1"]);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.parked.kept("I1")]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("drop drops the idea, and desk undo takes it back", async () => {
    const root = await lumen();
    const files = await snapshotTree(join(root, "upstairs"));
    const { code, io } = await parked(root, ["drop", "I2"]);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.parked.dropped("I2"), copy.desk.undoHint]);
    expect((await ideas(root)).find((i) => i.id === "I2")?.status).toBe("dropped");
    expect(await readFile(join(root, ".gitignore"), "utf8")).toBe(".upstairs/\n");

    const io2 = makeIo(root, { now: () => NOW });
    expect(await run(["desk", "undo"], io2)).toBe(0);
    expect(io2.stdout).toEqual([copy.desk.parkedAgain("I2")]);
    expect(await snapshotTree(join(root, "upstairs"))).toEqual(files);
  });

  it("plan adds the idea to this week's plan with the next item id and its agent", async () => {
    const root = await lumen();
    const before = await plan(root);
    const { code, io } = await parked(root, ["plan", "I1"]);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.parked.planned("I1", "P3"), copy.desk.undoHint]);
    expect(await plan(root)).toEqual({
      ...before,
      items: [
        ...before.items,
        {
          id: "P3",
          text: "Ein Rechner für den Stundensatz als Lead-Magnet.",
          agent: "juno",
          done: false,
        },
      ],
    });
    expect((await ideas(root)).find((i) => i.id === "I1")?.status).toBe("done");

    // The text on one line; an idea with no agent gives an item with none.
    expect((await parked(root, ["plan", "I2"])).io.stdout[0]).toBe(copy.parked.planned("I2", "P4"));
    expect((await plan(root)).items.at(-1)).toEqual({
      id: "P4",
      text: "A webinar for studios, live.",
      done: false,
    });
  });

  it("desk undo takes a planned idea off the plan and parks it again", async () => {
    const root = await lumen();
    const files = await snapshotTree(join(root, "upstairs"));
    await parked(root, ["plan", "I1"]);
    const io = makeIo(root, { now: () => NOW });
    expect(await run(["desk", "undo"], io)).toBe(0);
    expect(io.stdout).toEqual([copy.desk.itemBack("P3"), copy.desk.parkedAgain("I1")]);
    expect(await snapshotTree(join(root, "upstairs"))).toEqual(files);
  });

  it("plan refuses a plan of an older week, and changes nothing", async () => {
    const root = await lumen();
    const before = await snapshotTree(root);
    const { code, io } = await parked(root, ["plan", "I1"], new Date("2026-11-17T09:00:00Z"));
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.parked.oldWeek("2026-11-09", "I1")]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("refuses an idea that is not there or closed already", async () => {
    const root = await lumen();
    const before = await snapshotTree(root);
    expect((await parked(root, ["drop", "I9"])).io.stderr).toEqual([copy.parked.notFound("I9")]);
    expect((await parked(root, ["plan", "I3"])).io.stderr).toEqual([
      copy.parked.closed("I3", "dropped"),
    ]);
    expect((await parked(root, ["keep", "I3"])).io.stderr).toEqual([
      copy.parked.closed("I3", "dropped"),
    ]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("two writers at once leave both changes", async () => {
    const root = await lumen();
    const store = new FolderStore(root);
    const idea = {
      kind: "parked" as const,
      idea: { date: "2026-11-11", plan_week: "2026-11-09", reason: "later", text: "A podcast." },
    };
    const [a, b, c, d] = await Promise.all([
      parked(root, ["drop", "I1"]),
      parked(root, ["plan", "I2"]),
      store.apply(idea),
      run(["desk", "done", "G07"], makeIo(root, { now: () => NOW })),
    ]);
    expect([a.code, b.code, c, d]).toEqual([0, 0, "I4", 0]);
    expect((await ideas(root)).map((i) => [i.id, i.status])).toEqual([
      ["I1", "dropped"],
      ["I2", "done"],
      ["I3", "dropped"],
      ["I4", "open"],
    ]);
    expect((await plan(root)).items.map((i) => i.id)).toEqual(["P1", "P2", "P3"]);
  });

  it("refuses wrong arguments with a usage line", async () => {
    const root = await lumen();
    const before = await snapshotTree(root);
    const cases: [string[], string][] = [
      [["park"], copy.parked.unknownSubcommand("park")],
      [["drop"], copy.parked.needsId("drop")],
      [["drop", "G07"], copy.parked.notId("G07")],
      [["plan", "I1", "now"], copy.unexpectedArgument("parked plan", "now")],
      [["--all"], copy.unknownOption("--all")],
    ];
    for (const [args, line] of cases) {
      const { code, io } = await parked(root, args);
      expect(code, args.join(" ")).toBe(2);
      expect(io.stderr).toEqual([line, copy.parked.usage]);
    }
    expect(await snapshotTree(root)).toEqual(before);
    expect((await parked(root, ["-h"])).io.stdout).toEqual([copy.parked.usage]);
  });

  it("lets a Free founder answer every parked idea and clear desk.md without editing a file", async () => {
    // Decision 208's bar: the weekly review card and each idea it lists, by command alone.
    const root = await lumen([LATER]);
    expect(await new FolderStore(root).reviewParked("2026-11-13")).toBe("C01");
    const friday = new Date("2026-11-13T09:00:00Z");
    expect((await parked(root, ["keep", "I1"], friday)).code).toBe(0);
    expect((await parked(root, ["plan", "I2"], friday)).code).toBe(0);
    for (const args of [
      ["done", "C01"],
      ["done", "G07"],
      ["drop", "P12"],
    ]) {
      expect(await run(["desk", ...args], makeIo(root, { now: () => friday }))).toBe(0);
    }
    const io = makeIo(root, { now: () => friday });
    expect(await run(["desk"], io)).toBe(0);
    expect(io.stdout).toEqual([copy.desk.empty]);
    expect((await ideas(root)).filter((i) => i.status === "open").map((i) => i.id)).toEqual(["I1"]);
    // A kept idea counts as reviewed: the next Friday puts no card for it.
    expect(await new FolderStore(root).reviewParked("2026-11-20")).toBeNull();
  });
});
