import { cp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { parseDesk } from "@upstairs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { copy } from "../src/copy.ts";
import { run } from "../src/main.ts";
import { makeIo, tempRepo, type TestIo } from "./helpers.ts";

// The undo journal never outlives its change (B4 fix round 1): when the new journal cannot be
// saved after the files were written, the old one is gone already, so `desk undo` never takes
// back the change before, and the command says the change is saved, never that nothing changed.

const fail = vi.hoisted(() => ({ journal: false }));

vi.mock("../src/sync/state-files.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/sync/state-files.ts")>();
  return {
    ...real,
    // .upstairs turns into a link right after the files were written: the journal's save fails.
    writeSyncFile: async (root: string, name: string, text: string): Promise<void> => {
      if (fail.journal && name === "undo.json") throw new real.StateFolderLinked();
      return real.writeSyncFile(root, name, text);
    },
  };
});

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const NOW = new Date("2026-11-11T09:30:00Z");
const dirs: string[] = [];

afterEach(async () => {
  fail.journal = false;
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function desk(root: string, args: string[]): Promise<{ code: number; io: TestIo }> {
  const io = makeIo(root, { now: () => NOW });
  return { code: await run(["desk", ...args], io), io };
}

async function status(root: string, code: string): Promise<string | undefined> {
  const read = parseDesk(await readFile(join(root, "upstairs/desk.md"), "utf8"), "d");
  if (!read.ok) throw new Error(JSON.stringify(read.issues));
  return read.value.find((c) => c.code === code)?.status;
}

describe("a journal that cannot be saved after the files", () => {
  it("leaves no older journal behind and never says that nothing changed", async () => {
    const root = await tempRepo();
    dirs.push(root);
    await cp(LUMEN, join(root, "upstairs"), { recursive: true });
    expect((await desk(root, ["done", "G07"])).code).toBe(0);

    fail.journal = true;
    const { code, io } = await desk(root, ["drop", "P12"]);
    expect(await status(root, "P12")).toBe("dismissed");
    expect(code).toBe(1);
    // The change is said, without the undo hint, and the line says it is saved.
    expect(io.stdout).toEqual([copy.desk.dropped("P12")]);
    expect(io.stderr).toEqual([copy.desk.notKept(".upstairs is not a folder")]);
    expect(io.stderr.join("\n")).not.toContain("changed nothing");

    fail.journal = false;
    const undo = await desk(root, ["undo"]);
    expect(undo.code).toBe(1);
    expect(undo.io.stderr).toEqual([copy.desk.nothingToUndo]);
    expect(await status(root, "G07")).toBe("done");
    expect(await status(root, "P12")).toBe("dismissed");
  });
});
