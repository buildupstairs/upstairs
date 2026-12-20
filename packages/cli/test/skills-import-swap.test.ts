import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { copy } from "../src/copy.ts";
import { run } from "../src/main.ts";
import { makeIo, snapshotTree, tempDir, tempRepo, type TestIo } from "./helpers.ts";

// `upstairs skills import` copies a media file only when it is still the file the check judged
// (call 532, the review): a PNG swapped for an ELF program of the same size between the check and
// the copy refuses the import, and nothing is copied. The swap is injected into `open`.

/** The open of the media file, counted from 0, before which it is swapped; undefined: none. */
let swapAt: number | undefined;
let opens = 0;
const ELF = Buffer.from("7f454c460201010000000000000000000300", "hex");

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const open: typeof real.open = async (path, flags, mode) => {
    if (String(path).endsWith("/source/with-images/assets/logo.webp")) {
      if (opens === swapAt) {
        const size = (await real.stat(String(path))).size;
        await real.writeFile(String(path), Buffer.concat([ELF, Buffer.alloc(size - ELF.length)]));
      }
      opens += 1;
    }
    return real.open(path, flags, mode);
  };
  return { ...real, open, default: { ...real, open } };
});

const FIXTURES = join(import.meta.dirname, "../../core/test/fixtures/skill-check");
const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");

const dirs: string[] = [];

afterEach(async () => {
  swapAt = undefined;
  opens = 0;
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function cli(cwd: string, ...argv: string[]): Promise<{ code: number; io: TestIo }> {
  const io = makeIo(cwd, { now: () => new Date("2026-11-11T09:30:00Z") });
  return { code: await run(argv, io), io };
}

describe("upstairs skills import of a media file swapped after the check", () => {
  // Open 0 is the reader's, open 1 the hash before the lock, open 2 the copy.
  for (const [when, at] of [
    ["before the hash", 1],
    ["before the copy", 2],
  ] as const) {
    it(`refuses the import and copies nothing when the swap comes ${when}`, async () => {
      const root = await tempRepo();
      dirs.push(root);
      await mkdir(join(root, ".claude"));
      expect((await cli(root, "init")).code).toBe(0);
      await cp(LUMEN, join(root, "upstairs"), { recursive: true });
      const base = await tempDir();
      dirs.push(base);
      const source = join(base, "source", "with-images");
      await cp(join(FIXTURES, "good", "with-images"), source, {
        recursive: true,
        filter: (path) => !path.endsWith("/EXPECT"),
      });
      const before = await snapshotTree(root);
      swapAt = at;
      const { code, io } = await cli(root, "skills", "import", source, "--accept");
      expect(code).toBe(1);
      expect(io.stderr).toEqual([copy.skills.problems.unreadable(source, "assets/logo.webp")]);
      expect(await snapshotTree(root)).toEqual(before);
      // The swap happened: the source holds the ELF now.
      expect((await readFile(join(source, "assets/logo.webp"))).subarray(0, 4)).toEqual(
        ELF.subarray(0, 4),
      );
    });
  }
});
