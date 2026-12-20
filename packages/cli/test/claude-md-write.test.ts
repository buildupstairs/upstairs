import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generate } from "../src/generate.ts";
import { run } from "../src/main.ts";
import { makeIo, tempRepo } from "./helpers.ts";

// The rename that puts the new CLAUDE.md in place fails here with `failing.code`,
// as it would on a read-only file system or a file another program holds.
const failing = vi.hoisted(() => ({ code: undefined as string | undefined }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const rename = ((
    from: Parameters<typeof real.rename>[0],
    to: Parameters<typeof real.rename>[1],
  ) => {
    if (failing.code !== undefined && /CLAUDE\.md$/.test(String(to))) {
      return Promise.reject(
        Object.assign(new Error(`${failing.code}: rename failed`), { code: failing.code }),
      );
    }
    return real.rename(from, to);
  }) as typeof real.rename;
  return { ...real, rename, default: { ...real, rename } };
});

const dirs: string[] = [];

afterEach(async () => {
  failing.code = undefined;
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const OWN = "# Ours\n";

async function lumenRepo(): Promise<string> {
  const root = await tempRepo();
  dirs.push(root);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  await mkdir(join(root, ".claude"));
  await writeFile(join(root, "CLAUDE.md"), OWN);
  return root;
}

describe("a CLAUDE.md upstairs cannot write", () => {
  for (const code of ["EACCES", "EPERM", "EBUSY", "EROFS"]) {
    it(`is left alone and reported on ${code}, and the command goes on`, async () => {
      const root = await lumenRepo();
      failing.code = code;
      const result = await generate(root, makeIo(root));
      expect(result.skipped).toEqual(["CLAUDE.md"]);
      expect(result.imported).toBeUndefined();
      expect(result.written).toContain(".claude/skills/writing-rules");
      expect(result.written).toContain(".claude/agents/juno.md");
      expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe(OWN);
      // The temp file is gone.
      expect((await readdir(root)).filter((n) => n.includes("upstairs-"))).toEqual([]);
    });
  }

  it("lets team apply finish with the left-alone line", async () => {
    const root = await lumenRepo();
    failing.code = "EROFS";
    const io = makeIo(root);
    expect(await run(["team", "apply"], io)).toBe(0);
    // Lumen's agent lists only skills upstairs ships, so this is the only line.
    expect(io.stderr).toEqual(["Left CLAUDE.md alone: it was not written by upstairs."]);
    expect(io.stdout).toContain("Wrote .claude/agents/juno.md.");
    expect(io.stdout.some((l) => l.startsWith("Added @AGENTS.md"))).toBe(false);
  });

  it("writes the import last: another write error stops only after every other file", async () => {
    const root = await lumenRepo();
    failing.code = "EIO";
    await expect(generate(root, makeIo(root))).rejects.toThrow("EIO: rename failed");
    expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe(OWN);
    await expect(readFile(join(root, ".claude/agents/juno.md"), "utf8")).resolves.toContain(
      "name: juno",
    );
    await expect(
      readFile(join(root, ".claude/skills/writing-rules/SKILL.md"), "utf8"),
    ).resolves.not.toBe("");
  });
});
