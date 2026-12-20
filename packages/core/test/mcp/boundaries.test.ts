import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { FolderStore, TOOLS, type Tool } from "../../src/mcp/index.ts";
import { lumenFolder, removeLumenFolders, testContext } from "./helpers.ts";
import { TOOL_CASES } from "./tool-cases.ts";

// What the tool core may not do: load the SDK from the root entry, call a
// model, or let any tool but capture touch the decision log.

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));

/** Every file under `dir`, as paths relative to it with `/` between the parts. */
async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}

/** The TypeScript sources of core, by their path under src/. */
async function sources(): Promise<Map<string, string>> {
  const paths = (await filesUnder(SRC)).filter((path) => path.endsWith(".ts"));
  const texts = await Promise.all(paths.map((path) => readFile(join(SRC, path), "utf8")));
  return new Map(paths.map((path, i) => [path, texts[i] ?? ""]));
}

/** Every file of a folder, by its relative path; latin1 keeps one character per byte. */
async function snapshot(root: string): Promise<Record<string, string>> {
  const paths = await filesUnder(root);
  const texts = await Promise.all(paths.map((path) => readFile(join(root, path), "latin1")));
  return Object.fromEntries(paths.map((path, i) => [path, texts[i] ?? ""]));
}

function toolOf(name: string): Tool {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool;
}

afterEach(removeLumenFolders);

describe("the tool core's boundaries", () => {
  it("the root entry does not load the SDK", async () => {
    const all = await sources();
    const outside = [...all].filter(([path]) => !path.startsWith("mcp/"));
    expect(outside.length).toBeGreaterThan(10);
    for (const [path, text] of outside) {
      expect(text, path).not.toMatch(/@modelcontextprotocol/);
    }
    expect(all.get("index.ts")).not.toMatch(/["']\.\/mcp(\/|["'])/);
    // The scan finds the SDK where it is.
    expect(all.get("mcp/register.ts")).toMatch(/["']@modelcontextprotocol\/server["']/);
  });

  it("no tool calls a model", async () => {
    const mcp = [...(await sources())].filter(([path]) => path.startsWith("mcp/"));
    expect(mcp.filter(([path]) => path.startsWith("mcp/tools/")).length).toBeGreaterThan(10);
    for (const [path, text] of mcp) {
      expect(text, path).not.toMatch(/["'][^"'\n]*\bmodels(\.ts)?["']/);
      expect(text, path).not.toMatch(/\bfetch\s*\(/);
      expect(text, path).not.toMatch(/anthropic/i);
    }
  });

  it("only capture changes the decision log", async () => {
    // On a Friday the frame puts the weekly review card on the desk before a
    // write tool runs (parked idea I1 is due), and a read tool never writes.
    for (const c of TOOL_CASES) {
      const root = await lumenFolder();
      const before = await snapshot(root);
      const ctx = testContext(new FolderStore(root), { today: () => "2026-11-13" });
      const tool = toolOf(c.tool);

      const result = await tool.call(c.valid, ctx);
      expect(result.status, `${c.tool}: ${JSON.stringify(result.body)}`).toBe("ok");
      const after = await snapshot(root);

      const decisions = "upstairs/decisions.md";
      if (c.tool === "capture") {
        expect(after[decisions], c.tool).not.toBe(before[decisions]);
      } else {
        expect(after[decisions], c.tool).toBe(before[decisions]);
      }
      if (tool.readOnly) {
        expect(after, c.tool).toEqual(before);
      } else {
        expect(after["upstairs/desk.md"], c.tool).not.toBe(before["upstairs/desk.md"]);
      }
    }
  });
});
