import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeFolderFile } from "../src/index.ts";

// Lets a test choose the random suffixes of the temp files, as 8 hex characters each.
const random = vi.hoisted(() => ({ queue: [] as string[], calls: 0 }));
vi.mock("node:crypto", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:crypto")>();
  return {
    ...real,
    randomBytes: (size: number): Buffer => {
      random.calls += 1;
      const next = random.queue.shift();
      return next === undefined ? real.randomBytes(size) : Buffer.from(next, "hex");
    },
  };
});

const dirs: string[] = [];

afterEach(async () => {
  random.queue = [];
  random.calls = 0;
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function temp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "upstairs-core-"));
  dirs.push(dir);
  return dir;
}

const agents = (root: string): string => join(root, "upstairs/agents");
const tempName = (suffix: string): string => `juno.md.tmp-${process.pid}-${suffix}`;

describe("writeFolderFile's temp file", () => {
  it("has the pid and 8 random hex characters in its name, and is gone after the write", async () => {
    const root = await temp();
    await writeFolderFile(root, "agents/juno.md", "hello");
    expect(random.calls).toBe(1);
    expect(await readdir(agents(root))).toEqual(["juno.md"]);

    // A file at the name it would pick makes it pick another one.
    random.queue = ["a1b2c3d4", "0f0f0f0f"];
    await writeFile(join(agents(root), tempName("a1b2c3d4")), "someone else's");
    await writeFolderFile(root, "agents/juno.md", "again");
    expect(await readFile(join(agents(root), "juno.md"), "utf8")).toBe("again");
    expect((await readdir(agents(root))).sort()).toEqual(["juno.md", tempName("a1b2c3d4")].sort());
  });

  it("never writes through a file or symlink that is there already", async () => {
    const root = await temp();
    const outside = join(await temp(), "secret.txt");
    await writeFile(outside, "keep me");
    await mkdir(agents(root), { recursive: true });
    random.queue = ["deadbeef", "c0ffee00"];
    await symlink(outside, join(agents(root), tempName("deadbeef")));

    await writeFolderFile(root, "agents/juno.md", "hello");
    expect(await readFile(outside, "utf8")).toBe("keep me");
    expect(await readFile(join(agents(root), "juno.md"), "utf8")).toBe("hello");
    // The symlink is not ours, so it stays.
    expect((await lstat(join(agents(root), tempName("deadbeef")))).isSymbolicLink()).toBe(true);
    expect(random.calls).toBe(2);
  });

  it("tries once more, then fails and leaves both files alone", async () => {
    const root = await temp();
    await mkdir(agents(root), { recursive: true });
    random.queue = ["11111111", "22222222", "33333333"];
    await writeFile(join(agents(root), tempName("11111111")), "first");
    await writeFile(join(agents(root), tempName("22222222")), "second");

    await expect(writeFolderFile(root, "agents/juno.md", "hello")).rejects.toMatchObject({
      code: "EEXIST",
    });
    expect(random.calls).toBe(2);
    expect((await readdir(agents(root))).sort()).toEqual(
      [tempName("11111111"), tempName("22222222")].sort(),
    );
    expect(await readFile(join(agents(root), tempName("11111111")), "utf8")).toBe("first");
    expect(await readFile(join(agents(root), tempName("22222222")), "utf8")).toBe("second");
  });
});
