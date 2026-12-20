import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { TOOL_ORDER, TOOL_TEXTS } from "../../../core/src/mcp/texts.ts";
import { removeLumenFolders } from "../../../core/test/mcp/helpers.ts";
import {
  ErrorBody,
  EXIT,
  INSPECTOR,
  inspect,
  inspectorVersion,
  listedTools,
  shown,
  toolBody,
  type Era,
  type Target,
} from "../../../core/test/mcp/inspector.ts";
import { TOOL_CASES, type ToolCase } from "../../../core/test/mcp/tool-cases.ts";
import { lumenFolderInWeek } from "./lumen-week.ts";

// The built CLI as an AI tool starts it, checked with the official MCP
// Inspector (pnpm mcp:inspect): `node dist/cli.js mcp` with the Inspector's
// --cwd on a temp copy of Lumen, so the server finds its root as it would
// for a client, and no option after `mcp`. Each test gets a fresh copy. The
// server reads the machine's clock, so each copy is moved to the current
// local week first (lumen-week.ts): the tools answer as in Lumen's own week.

const CLI = join(import.meta.dirname, "../../dist/cli.js");

const empties: string[] = [];

/** The stdio target that serves `cwd`. */
function stdio(cwd: string): Target {
  return { transport: "stdio", command: process.execPath, args: [CLI, "mcp"], cwd };
}

async function lumen(): Promise<Target> {
  return stdio((await lumenFolderInWeek(new Date())).root);
}

function caseOf(tool: string): ToolCase {
  const found = TOOL_CASES.find((c) => c.tool === tool);
  if (!found) throw new Error(`no case for ${tool}`);
  return found;
}

beforeAll(async () => {
  // test:inspector builds the CLI first.
  await access(CLI);
  expect(await inspectorVersion()).toBe(INSPECTOR.split("@").at(-1));
}, 300_000);

afterEach(async () => {
  await removeLumenFolders();
});

afterAll(async () => {
  await Promise.all(empties.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function expectValid(era: Era, c: ToolCase): Promise<void> {
  const run = await inspect(await lumen(), era, {
    method: "tools/call",
    tool: c.tool,
    args: c.valid,
  });
  expect(run.code, shown(run)).toBe(EXIT.ok);
  const body = toolBody(run);
  expect(typeof body.message, shown(run)).toBe("string");
  expect(Object.keys(body), shown(run)).toEqual(expect.arrayContaining(["message", ...c.keys]));
}

describe.each<Era>(["legacy", "modern"])("upstairs mcp over stdio, %s era", (era) => {
  it("lists the ten tools with their approved texts under --strict", async () => {
    const run = await inspect(await lumen(), era, { method: "tools/list", strict: true });
    expect(run.code, shown(run)).toBe(EXIT.ok);
    const tools = listedTools(run);
    expect(tools.map((t) => t.name)).toEqual([...TOOL_ORDER]);
    for (const tool of tools) {
      const texts = TOOL_TEXTS[tool.name as keyof typeof TOOL_TEXTS];
      expect({ title: tool.title, description: tool.description }, tool.name).toEqual(texts);
    }
  });
});

describe("upstairs mcp over stdio, legacy era", () => {
  it.each(TOOL_CASES)("$tool answers its valid input with a message and its keys", (c) =>
    expectValid("legacy", c),
  );

  it.each(TOOL_CASES.filter((c) => c.invalid !== undefined))(
    "$tool refuses its invalid input as invalid_input with a fix",
    async (c) => {
      const run = await inspect(await lumen(), "legacy", {
        method: "tools/call",
        tool: c.tool,
        args: c.invalid ?? {},
      });
      expect(run.code, shown(run)).toBe(EXIT.toolError);
      const { error } = ErrorBody.parse(toolBody(run));
      expect(error.code, shown(run)).toBe("invalid_input");
      expect(error.fix.trim(), shown(run)).not.toBe("");
    },
  );

  it("answers not_set_up in a folder without upstairs/", async () => {
    const empty = await mkdtemp(join(tmpdir(), "upstairs-empty-"));
    empties.push(empty);
    const run = await inspect(stdio(empty), "legacy", {
      method: "tools/call",
      tool: "get_company_context",
      args: {},
    });
    expect(run.code, shown(run)).toBe(EXIT.toolError);
    expect(ErrorBody.parse(toolBody(run)).error.code, shown(run)).toBe("not_set_up");
  });
});

describe("upstairs mcp over stdio, modern era", () => {
  it.each(["get_company_context", "capture"])(
    "%s answers its valid input with a message and its keys",
    (tool) => expectValid("modern", caseOf(tool)),
  );
});
