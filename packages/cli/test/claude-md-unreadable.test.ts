import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claudeImport, localImport } from "../src/claude-md.ts";
import { generate } from "../src/generate.ts";
import { makeIo, tempRepo } from "./helpers.ts";

// The tests may run as root, where chmod 000 does not stop a read, so the
// read of CLAUDE.md and CLAUDE.local.md fails here as it would for EACCES.
const denied = vi.hoisted(() => ({ on: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = ((path: Parameters<typeof real.readFile>[0], ...rest: unknown[]) => {
    if (denied.on && /CLAUDE(\.local)?\.md$/.test(String(path))) {
      return Promise.reject(
        Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }),
      );
    }
    return (real.readFile as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
  }) as typeof real.readFile;
  return { ...real, readFile, default: { ...real, readFile } };
});

const dirs: string[] = [];

afterEach(async () => {
  denied.on = false;
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");

describe("a CLAUDE.md upstairs cannot read", () => {
  it("is left alone and reported", async () => {
    const root = await tempRepo();
    dirs.push(root);
    await cp(LUMEN, join(root, "upstairs"), { recursive: true });
    await writeFile(join(root, "CLAUDE.md"), "# Ours\n");
    await writeFile(join(root, "CLAUDE.local.md"), "# Mine\n");
    denied.on = true;
    expect(await claudeImport(root)).toEqual({ kind: "leftAlone", path: "CLAUDE.md" });
    // Read only, and left alone like an unreadable CLAUDE.md: doctor notes it.
    expect(await localImport(root)).toBe("leftAlone");
    const result = await generate(root, makeIo(root));
    expect(result.skipped).toContain("CLAUDE.md");
    expect(result.imported).toBeUndefined();
    denied.on = false;
    expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe("# Ours\n");
  });
});
