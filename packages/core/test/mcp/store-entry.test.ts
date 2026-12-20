import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as mcp from "../../src/mcp/index.ts";
import * as entry from "../../src/mcp/store-entry.ts";

// `@upstairs/core/store`: the folder store for the CLI's write commands (team, desk, parked),
// which must not load the MCP SDK (packages/cli/src/main.ts loads it for `upstairs mcp` only).

const SRC = resolve(import.meta.dirname, "../../src");

/** Every module `from` imports, itself included, and the packages they name. */
async function graph(from: string): Promise<{ files: string[]; packages: string[] }> {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [from];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (files.has(file)) continue;
    files.add(file);
    const text = await readFile(file, "utf8");
    for (const match of text.matchAll(/(?:from\s+|import\()\s*["']([^"']+)["']/g)) {
      const spec = match[1] ?? "";
      if (spec.startsWith(".")) queue.push(join(dirname(file), spec));
      else packages.add(spec);
    }
  }
  return { files: [...files], packages: [...packages].sort() };
}

describe("@upstairs/core/store", () => {
  it("is the package's entry for it", async () => {
    const manifest: unknown = JSON.parse(
      await readFile(resolve(import.meta.dirname, "../../package.json"), "utf8"),
    );
    expect(manifest).toMatchObject({ exports: { "./store": "./src/mcp/store-entry.ts" } });
  });

  it("gives the same folder store and refusal as @upstairs/core/mcp", () => {
    expect(entry.FolderStore).toBe(mcp.FolderStore);
    expect(entry.StoreError).toBe(mcp.StoreError);
  });

  it("loads no MCP SDK and no server module", async () => {
    const { files, packages } = await graph(join(SRC, "mcp/store-entry.ts"));
    expect(packages.filter((p) => p.startsWith("@modelcontextprotocol"))).toEqual([]);
    expect(packages).toEqual([
      "node:crypto",
      "node:fs/promises",
      "node:path",
      "node:timers/promises",
      "yaml",
      "zod",
    ]);
    const names = files.map((f) => f.slice(SRC.length + 1));
    for (const server of ["mcp/register.ts", "mcp/frame.ts", "mcp/index.ts"]) {
      expect(names).not.toContain(server);
    }
  });
});
