import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { localDate, localWeekStart, parseDecisions } from "@upstairs/core";
import { capture, getAgentBrief, getCompanyContext, type ToolContext } from "@upstairs/core/mcp";
import { afterEach, describe, expect, it } from "vitest";
import { LOCAL_SOURCE, mcpContext } from "../src/commands/mcp.ts";
import { copy } from "../src/copy.ts";
import { VERSION } from "../src/io.ts";
import { run } from "../src/main.ts";
import { makeIo, tempDir } from "./helpers.ts";

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const NOW = new Date("2026-11-11T09:00:00Z");
const USAGE = "Usage: npx upstairs mcp [--root <folder>]";

// Copied on purpose: the setup text is what the founder reads in the terminal.
const HELP = [
  USAGE,
  "",
  "Serves this project's upstairs/ folder to your AI tools over MCP, on stdin and stdout. Your tool starts it and stops it.",
  "",
  "Set it up once:",
  "  Claude Code:  claude mcp add upstairs -- npx -y upstairs mcp",
  "  Codex:        codex mcp add upstairs -- npx -y upstairs mcp",
  "  Other tools:  add a stdio server with the command npx -y upstairs mcp --root <your project folder>",
  "",
  "--root <folder>  The project folder that holds upstairs/. Without it, upstairs looks from the folder your tool starts it in.",
];

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function dir(): Promise<string> {
  const d = await tempDir();
  dirs.push(d);
  return d;
}

/** A temp folder with a copy of Lumen in `upstairs/`. */
async function lumen(): Promise<string> {
  const root = await dir();
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  return root;
}

async function traceLines(path: string): Promise<unknown[]> {
  const text = await readFile(path, "utf8");
  expect(text.endsWith("\n")).toBe(true);
  return text
    .slice(0, -1)
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);
}

describe("upstairs mcp in the help", () => {
  it("has its own help line, aligned with the others", async () => {
    const io = makeIo(await dir());
    expect(await run(["--help"], io)).toBe(0);
    const line = "  mcp [--root <folder>]        Serve upstairs/ to your AI tools over MCP.";
    expect(io.stdout).toContain(line);
    expect(copy.help(VERSION)).toContain(line);
    // Where the description starts: after the first run of two or more spaces.
    const column = (l: string): number => /^ {2}.*?\S {2,}(?=\S)/.exec(l)?.[0].length ?? -1;
    const commands = io.stdout.filter((l) => /^ {2}\S/.test(l));
    expect(commands.length).toBeGreaterThan(5);
    for (const l of commands) expect(column(l), l).toBe(column(line));
  });
});

describe("upstairs mcp arguments", () => {
  for (const flag of ["--help", "-h"]) {
    it(`prints the setup help for ${flag} and exits 0`, async () => {
      const io = makeIo(await dir());
      expect(await run(["mcp", flag], io)).toBe(0);
      expect(io.stdout).toEqual(HELP);
      expect(io.stderr).toEqual([]);
    });
  }

  it("refuses --root without a folder with exit 2", async () => {
    for (const args of [["--root"], ["--root", ""], ["--root", "--help"]]) {
      const io = makeIo(await dir());
      expect(await run(["mcp", ...args], io), args.join(" ")).toBe(2);
      expect(io.stderr).toEqual(["--root needs a folder.", USAGE]);
      expect(io.stdout).toEqual([]);
    }
  });

  it("refuses a folder that is not there with exit 1", async () => {
    const io = makeIo(await dir());
    expect(await run(["mcp", "--root", "/nope"], io)).toBe(1);
    expect(io.stderr).toEqual(["There is no folder /nope."]);
    expect(io.stdout).toEqual([]);
  });

  it("refuses a file as the folder, and resolves a relative --root", async () => {
    const cwd = await dir();
    await writeFile(join(cwd, "notes.txt"), "Ours\n");
    const io = makeIo(cwd);
    expect(await run(["mcp", "--root", "notes.txt"], io)).toBe(1);
    expect(io.stderr).toEqual([`There is no folder ${join(cwd, "notes.txt")}.`]);
  });

  it("refuses an unknown option or an extra argument with exit 2", async () => {
    const cases: [string[], string][] = [
      [["--verbose"], 'upstairs has no option "--verbose".'],
      [["now"], 'upstairs mcp takes no argument "now".'],
      [["--root", "/tmp", "extra"], 'upstairs mcp takes no argument "extra".'],
      [["--root", "/tmp", "\u001b[31m"], 'upstairs mcp takes no argument "\\u{1b}[31m".'],
    ];
    for (const [args, line] of cases) {
      const io = makeIo(await dir());
      expect(await run(["mcp", ...args], io), args.join(" ")).toBe(2);
      expect(io.stderr).toEqual([line, USAGE]);
      expect(io.stdout).toEqual([]);
    }
  });
});

describe("mcpContext", () => {
  // rc Task 11 (decision 743 item 6): the founder's own tool reads the brief's sections.
  it("gives get_agent_brief the brief's sections, built from the folder", async () => {
    const root = await lumen();
    const ctx = mcpContext(root, makeIo(root, { now: () => NOW }), () => "stdio-test");
    const result = await getAgentBrief.call({ agent: "juno" }, ctx);
    expect(result.status).toBe("ok");
    const brief = result.body.brief as {
      hash: string;
      cut: string[];
      sections: { title: string; text: string }[];
    };
    expect(brief.hash).toMatch(/^[0-9a-f]{64}$/);
    const titles = brief.sections.map((s) => s.title);
    expect(titles.slice(0, 3)).toEqual(["Task", "Fixed rules", "Company"]);
    expect(titles.at(-1)).toBe("Known gaps");
    expect(brief.sections[2]?.text).toContain("- Name: Lumen");
  });

  it("serves the folder with today and this week in local time", async () => {
    const root = await lumen();
    const ctx = mcpContext(root, makeIo(root, { now: () => NOW }), () => "stdio-test");
    expect(ctx.today()).toBe(localDate(NOW));
    expect(ctx.thisWeek()).toBe(localWeekStart(NOW));
    const result = await getCompanyContext.call({}, ctx);
    expect(result.status).toBe("ok");
    expect(ctx.onCall).toBeUndefined();
  });

  it("writes the start line, then one line per call with exactly at, tool, status and ms", async () => {
    const root = await lumen();
    const trace = join(await dir(), "trace.jsonl");
    const io = makeIo(root, { now: () => NOW, env: { UPSTAIRS_MCP_TRACE: trace } });
    const ctx = mcpContext(root, io, () => "stdio-test");
    expect(await traceLines(trace)).toEqual([{ at: NOW.toISOString(), event: "start" }]);

    expect((await getCompanyContext.call({}, ctx)).status).toBe("ok");
    expect((await capture.call({ kind: "decision", origin: "ai", text: "No." }, ctx)).status).toBe(
      "invalid_input",
    );
    const lines = await traceLines(trace);
    expect(lines).toHaveLength(3);
    const calls = lines.slice(1);
    for (const line of calls) {
      expect(Object.keys(line as object)).toEqual(["at", "tool", "status", "ms"]);
      expect(line).toMatchObject({ at: NOW.toISOString() });
      expect((line as { ms: unknown }).ms).toEqual(expect.any(Number));
    }
    expect(calls.map((l) => (l as { tool: string; status: string }).tool)).toEqual([
      "get_company_context",
      "capture",
    ]);
    expect(calls.map((l) => (l as { status: string }).status)).toEqual(["ok", "invalid_input"]);
    // Without content: the call's text never reaches the trace.
    expect(await readFile(trace, "utf8")).not.toContain("No.");
  });

  it("resolves a relative trace path from the folder the server starts in", async () => {
    const root = await lumen();
    const cwd = await dir();
    mcpContext(
      root,
      makeIo(cwd, { now: () => NOW, env: { UPSTAIRS_MCP_TRACE: "trace.jsonl" } }),
      () => undefined,
    );
    expect(await traceLines(join(cwd, "trace.jsonl"))).toHaveLength(1);
  });

  it("names the client from the handshake as the source, cleaned and at most 120 characters", () => {
    const sources = (name: string | undefined): string =>
      mcpContext("/nowhere", makeIo("/nowhere"), () => name).source();
    expect(sources("stdio-test")).toBe("stdio-test");
    expect(sources("Claude\nCode\u0007 ")).toBe("Claude Code");
    expect(sources("**bold**")).toBe("bold");
    expect(sources("x".repeat(300))).toBe("x".repeat(120));
    expect(Array.from(sources("€".repeat(300)))).toHaveLength(120);
    for (const empty of [undefined, "", "  \n\t", "\u0000\u001b"]) {
      expect(sources(empty), JSON.stringify(empty)).toBe(LOCAL_SOURCE);
    }
    expect(LOCAL_SOURCE).toBe("local assistant");
  });

  it("reads the client's name at each call, after the handshake", () => {
    let name: string | undefined;
    const ctx: ToolContext = mcpContext("/nowhere", makeIo("/nowhere"), () => name);
    expect(ctx.source()).toBe(LOCAL_SOURCE);
    name = "stdio-test";
    expect(ctx.source()).toBe("stdio-test");
  });

  it("prefers the name of the request's envelope, cleaned, over the handshake's (decision 217)", () => {
    const ctx: ToolContext = mcpContext("/nowhere", makeIo("/nowhere"), () => "handshake");
    expect(ctx.source("envelope-client")).toBe("envelope-client");
    expect(ctx.source("Claude\nCode\u0007 ")).toBe("Claude Code");
    expect(ctx.source("x".repeat(300))).toBe("x".repeat(120));
    expect(ctx.source()).toBe("handshake");
    // An envelope name with nothing left after cleaning gives the fallback, as a handshake's does.
    expect(ctx.source(" \u0000 ")).toBe(LOCAL_SOURCE);
  });

  it("writes the cleaned client name into the decision log", async () => {
    const root = await lumen();
    const ctx = mcpContext(root, makeIo(root, { now: () => NOW }), () => "Claude\nCode");
    const text = "We answer support emails within one working day.";
    const result = await capture.call({ kind: "decision", origin: "founder", text }, ctx);
    expect(result.status).toBe("ok");
    const parsed = parseDecisions(
      await readFile(join(root, "upstairs/decisions.md"), "utf8"),
      "upstairs/decisions.md",
    );
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    expect(parsed.value.map((d) => d.id)).toEqual(["D1", "D2", "D3"]);
    expect(parsed.value.find((d) => d.id === "D3")).toMatchObject({
      id: "D3",
      origin: "founder",
      source: "Claude Code",
      text,
    });
  });
});
