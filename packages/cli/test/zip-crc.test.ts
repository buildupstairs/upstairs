import { rm } from "node:fs/promises";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { copy } from "../src/copy.ts";
import { run } from "../src/main.ts";
import { readBundle } from "../src/zip.ts";
import { makeIo, snapshotTree, tempRepo } from "./helpers.ts";

// A Node without zlib.crc32, such as 20.14 or 22.1.
vi.mock("node:zlib", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:zlib")>();
  return { ...real, crc32: undefined };
});

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("a Node without zlib.crc32", () => {
  it("makes readBundle stop with a clear error instead of skipping the checksum", () => {
    const bytes = zipSync({ "upstairs/company.md": strToU8("x\n") });
    expect(() => readBundle(bytes)).toThrow(copy.bundle.noCrc32);
  });

  it("names the same Node to install as doctor does", () => {
    expect(copy.bundle.noCrc32).toBe(
      "This Node cannot check zip files because it has no zlib.crc32, so upstairs wrote nothing. Install Node 22.2 or newer, then run the command again.",
    );
    expect(copy.doctor.oldNode("22.1.0")).toContain("Install Node 22.2 or newer, then run");
  });

  it("makes init --from stop before it fetches or writes anything", async () => {
    const root = await tempRepo();
    dirs.push(root);
    const fetch: typeof globalThis.fetch = () => {
      throw new Error("init --from fetched on a Node it cannot check the zip on");
    };
    const io = makeIo(root, { fetch });
    expect(await run(["init", "--from", "abc123"], io)).toBe(1);
    expect(io.stdout).toEqual([]);
    expect(io.stderr).toEqual([copy.bundle.noCrc32]);
    expect(await snapshotTree(root)).toEqual({});
  });
});
