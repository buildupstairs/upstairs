import { cp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { copy } from "../src/copy.ts";
import { run } from "../src/main.ts";
import { makeIo, snapshotTree, tempRepo, type MakeIoOptions, type TestIo } from "./helpers.ts";

// `upstairs week new` that stops between two of its writes: the week file comes first, then
// plan.md, then parked.md, so the old plan and every idea are always in a file.

const stop = vi.hoisted(() => ({ at: "", written: [] as string[] }));

vi.mock("@upstairs/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@upstairs/core")>();
  return {
    ...real,
    writeFolderFile: async (root: string, path: string, text: string): Promise<void> => {
      if (path === stop.at) throw new Error("the disk is full");
      stop.written.push(path);
      return real.writeFolderFile(root, path, text);
    },
  };
});

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const KEPT = "weeks/2026-11-09.md";
const dirs: string[] = [];

afterEach(async () => {
  stop.at = "";
  stop.written = [];
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function weekNew(
  root: string,
  typed: MakeIoOptions["typed"],
): Promise<{ code: number; io: TestIo }> {
  const io = makeIo(root, { now: () => new Date("2026-11-13T11:00:00Z"), typed });
  return { code: await run(["week", "new"], io), io };
}

async function lumen(): Promise<string> {
  const root = await tempRepo();
  dirs.push(root);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  return root;
}

describe("a new week that stops on the way", () => {
  it("before plan.md leaves the old plan in place, and the next run goes through", async () => {
    const root = await lumen();
    const before = await snapshotTree(join(root, "upstairs"));
    stop.at = "plan.md";
    const { code, io } = await weekNew(root, ["y", "", [], "y"]);
    expect([code, io.stderr]).toEqual([1, [copy.stopped("the disk is full")]]);
    expect(await snapshotTree(join(root, "upstairs"))).toEqual({
      ...before,
      "weeks/": "",
      [KEPT]: before["plan.md"],
    });
    stop.at = "";
    expect((await weekNew(root, ["y", "", [], "y"])).code).toBe(0);
    expect(stop.written).toEqual([KEPT, "plan.md", "parked.md"]);
  });

  it("before parked.md leaves the idea in the plan and parked, never in neither", async () => {
    const root = await lumen();
    const before = await snapshotTree(join(root, "upstairs"));
    stop.at = "parked.md";
    expect((await weekNew(root, ["y", "", [], "y"])).code).toBe(1);
    const after = await snapshotTree(join(root, "upstairs"));
    expect(after["parked.md"]).toBe(before["parked.md"]);
    expect(after["plan.md"]).toContain("Ein Rechner");
    expect(await readFile(join(root, "upstairs", KEPT), "utf8")).toBe(before["plan.md"]);
  });
});
