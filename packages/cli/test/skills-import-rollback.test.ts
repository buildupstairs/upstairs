import { cp, mkdir, readFile, rm } from "node:fs/promises";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/main.ts";
import { makeIo, snapshotTree, tempDir, tempRepo, type TestIo } from "./helpers.ts";

// `upstairs skills import` lands whole or not at all (plan P9, Task 3 fix round 1). A failure is
// injected into one rename of node:fs/promises, the call that puts each file and folder in place,
// and the project must be as it was before the command: no new folder, the earlier import back
// in its place, decisions.md and the agent file unchanged.

/** The one rename that fails, by its source and target; undefined lets every rename through. */
let failRename: ((from: string, to: string) => boolean) | undefined;

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const rename: typeof real.rename = async (from, to) => {
    if (failRename?.(String(from), String(to)) === true) {
      // Once: the rename that takes the step back goes through.
      failRename = undefined;
      throw Object.assign(new Error("injected rename failure"), { code: "EIO" });
    }
    return real.rename(from, to);
  };
  return { ...real, rename, default: { ...real, rename } };
});

const FIXTURES = join(import.meta.dirname, "../../core/test/fixtures/skill-check");
const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const NOW = new Date("2026-11-11T09:30:00Z");

const dirs: string[] = [];

afterEach(async () => {
  failRename = undefined;
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function track(make: Promise<string>): Promise<string> {
  const d = await make;
  dirs.push(d);
  return d;
}

async function fixture(name: string): Promise<string> {
  const base = await track(tempDir());
  await cp(join(FIXTURES, "good", name), join(base, name), {
    recursive: true,
    filter: (source) => !source.endsWith("/EXPECT"),
  });
  return join(base, name);
}

/** A Claude Code project with Lumen in `upstairs/`. */
async function project(): Promise<string> {
  const root = await track(tempRepo());
  await mkdir(join(root, ".claude"));
  expect((await cli(root, "init")).code).toBe(0);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  return root;
}

async function cli(cwd: string, ...argv: string[]): Promise<{ code: number; io: TestIo }> {
  const io = makeIo(cwd, { now: () => NOW });
  const code = await run(argv, io);
  return { code, io };
}

const ends = (path: string, tail: string): boolean => path.split("\\").join("/").endsWith(tail);

describe("upstairs skills import after a failure part way", () => {
  const steps: [string, (from: string, to: string) => boolean][] = [
    ["the decision", (_from, to) => ends(to, "upstairs/decisions.md")],
    ["the .agents/skills folder", (_from, to) => ends(to, ".agents/skills/format-script")],
    ["the .claude/skills folder", (_from, to) => ends(to, ".claude/skills/format-script")],
    ["the agent file", (_from, to) => ends(to, "upstairs/agents/juno.md")],
  ];

  for (const [step, fails] of steps) {
    it(`takes back every step when ${step} fails`, async () => {
      const root = await project();
      const source = await fixture("format-script");
      const before = await snapshotTree(root);
      failRename = fails;
      const { code, io } = await cli(
        root,
        "skills",
        "import",
        source,
        "--agent",
        "juno",
        "--accept",
      );
      expect(code).toBe(1);
      expect(io.stderr.at(-1)).toMatch(/injected rename failure/);
      failRename = undefined;
      expect(await snapshotTree(root)).toEqual(before);
    });
  }

  for (const [step, fails] of steps) {
    it(`puts the earlier import back when ${step} fails on a re-import`, async () => {
      const root = await project();
      const source = await fixture("format-script");
      expect((await cli(root, "skills", "import", source, "--accept")).code).toBe(0);
      await fs.writeFile(
        join(source, "SKILL.md"),
        `${await readFile(join(source, "SKILL.md"), "utf8")}\nA second version.\n`,
      );
      const before = await snapshotTree(root);
      failRename = fails;
      const { code } = await cli(root, "skills", "import", source, "--agent", "juno", "--accept");
      expect(code).toBe(1);
      failRename = undefined;
      expect(await snapshotTree(root)).toEqual(before);
    });
  }

  it("puts the earlier import back when the new folder cannot take its place", async () => {
    const root = await project();
    const source = await fixture("plain-writing");
    expect((await cli(root, "skills", "import", source)).code).toBe(0);
    const before = await snapshotTree(root);
    // The new folder's move into place fails after the earlier import was moved aside.
    failRename = (from, to) =>
      from.includes(".import-") && ends(to, ".agents/skills/plain-writing");
    expect((await cli(root, "skills", "import", source)).code).toBe(1);
    failRename = undefined;
    expect(await snapshotTree(root)).toEqual(before);
  });
});
