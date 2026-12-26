import { execFile, spawn } from "node:child_process";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { copy } from "../src/copy.ts";
import { generate } from "../src/generate.ts";
import { run } from "../src/main.ts";
import { makeIo, snapshotTree, tempDir, tempRepo } from "./helpers.ts";

// The founder, 2026-12-24: "Der Test mit 0.1.2 gehört dazu." The published 0.1.2 reads a folder
// that `upstairs week new` changed as if nothing were new in it: its doctor and status pass, and
// its MCP server still gives the decisions, the plan and the memory. It runs the real cli.js from
// the registry, and skips where npm cannot fetch it.

const exec = promisify(execFile);
const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const dirs: string[] = [];

/** The cli.js of the published version, or undefined when the package cannot be fetched. */
async function published(version: string): Promise<string | undefined> {
  const dir = await tempDir();
  dirs.push(dir);
  try {
    await exec("npm", ["pack", `upstairs@${version}`, "--silent"], { cwd: dir, timeout: 30_000 });
    await exec("tar", ["xzf", `upstairs-${version}.tgz`], { cwd: dir });
  } catch {
    return undefined;
  }
  return join(dir, "package/dist/cli.js");
}
const OLD_CLI = await published("0.1.2");

afterAll(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** Signed out: an empty config folder, and a server address nothing listens on. */
async function env(): Promise<NodeJS.ProcessEnv> {
  const config = await tempDir();
  dirs.push(config);
  return { ...process.env, XDG_CONFIG_HOME: config, UPSTAIRS_URL: "http://localhost:9" };
}

type Ran = { code: number; stdout: string; stderr: string };
const Failed = z.object({ code: z.number(), stdout: z.string(), stderr: z.string() });

async function old(root: string, ...args: string[]): Promise<Ran> {
  if (OLD_CLI === undefined) throw new Error("0.1.2 is not here");
  try {
    return {
      code: 0,
      ...(await exec(process.execPath, [OLD_CLI, ...args], { cwd: root, env: await env() })),
    };
  } catch (error) {
    return Failed.parse(error);
  }
}

const Answer = z.looseObject({
  id: z.number().optional(),
  result: z.looseObject({}).optional(),
});
const Tool = z.object({
  content: z.tuple([z.object({ text: z.string() })]),
  isError: z.boolean().optional(),
});

/** The answers of the old MCP server to these tool calls, one after the other. */
async function ask(root: string, calls: [string, Record<string, unknown>][]): Promise<string[]> {
  if (OLD_CLI === undefined) throw new Error("0.1.2 is not here");
  const child = spawn(process.execPath, [OLD_CLI, "mcp", "--root", root], {
    cwd: root,
    env: await env(),
    stdio: ["pipe", "pipe", "ignore"],
  });
  const waiting = new Map<number, (result: unknown) => void>();
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at !== -1; at = buffer.indexOf("\n")) {
      const answer = Answer.parse(JSON.parse(buffer.slice(0, at)));
      buffer = buffer.slice(at + 1);
      if (answer.id !== undefined) waiting.get(answer.id)?.(answer.result);
    }
  });
  const send = (message: Record<string, unknown>): void => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  let id = 0;
  const request = (method: string, params: Record<string, unknown>): Promise<unknown> =>
    new Promise((resolve) => {
      id += 1;
      waiting.set(id, resolve);
      send({ id, method, params });
    });
  try {
    await request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "old-version-test", version: "1.0.0" },
    });
    send({ method: "notifications/initialized", params: {} });
    const out: string[] = [];
    for (const [name, args] of calls) {
      const result = Tool.parse(await request("tools/call", { name, arguments: args }));
      expect(result.isError ?? false, `${name}: ${result.content[0].text}`).toBe(false);
      out.push(result.content[0].text);
    }
    return out;
  } finally {
    child.kill();
  }
}

/** Lumen after `upstairs week new` of this version on its Friday. */
async function lumen(): Promise<string> {
  const root = await tempRepo();
  dirs.push(root);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  await writeFile(join(root, "upstairs/.upstairs-format"), "1\n");
  await generate(root, makeIo(root));
  const io = makeIo(root, {
    now: () => new Date("2026-11-13T11:00:00Z"),
    typed: ["y", "", ["Ship the yearly plan"], "y"],
  });
  expect(await run(["week", "new"], io)).toBe(0);
  return root;
}

describe.skipIf(OLD_CLI === undefined)("the published 0.1.2 on a folder with kept weeks", () => {
  it("is 0.1.2", async () => {
    expect((await old(await lumen(), "--version")).stdout.trim()).toBe("0.1.2");
  });

  it("passes doctor's check of upstairs/ and shows the new week in status", async () => {
    const root = await lumen();
    // AGENTS.md and the skills as 0.1.2 writes them: only the folder is under test.
    expect((await old(root, "team", "apply")).code).toBe(0);
    expect(await old(root, "doctor")).toMatchObject({ code: 0, stderr: "" });
    const status = await old(root, "status");
    expect(status).toMatchObject({ code: 0, stderr: "" });
    expect(status.stdout).toContain("Ship the yearly plan");

    // The brief's own folder: a week file beside a plan that never moved.
    await mkdir(join(root, "upstairs/weeks"), { recursive: true });
    await cp(join(root, "upstairs/plan.md"), join(root, "upstairs/weeks/2026-12-21.md"));
    expect((await old(root, "doctor")).code).toBe(0);
    expect((await old(root, "status")).code).toBe(0);
  });

  it("gives its MCP tools the decisions, the plan and the memory", async () => {
    const root = await lumen();
    const [context = "", memory = "", decision = ""] = await ask(root, [
      ["get_company_context", {}],
      ["search_memory", { query: "studios" }],
      ["search_memory", { query: "Newsletter" }],
    ]);
    expect(context).toContain("2026-11-16");
    expect(context).toContain("Ship the yearly plan");
    expect(context).toContain("Publish three onboarding articles");
    expect(context).toContain("Der Blog kommt vor dem Newsletter");
    expect(memory).toContain("memory/customers.md");
    expect(decision).toContain('"kind":"decision"');
  });

  it("reads the undo of a new week as none and changes nothing", async () => {
    const root = await lumen();
    const before = await snapshotTree(root);
    const undo = await old(root, "desk", "undo");
    expect(undo.code).toBe(1);
    expect(undo.stderr).toContain("There is no change to take back.");
    expect(await snapshotTree(root)).toEqual(before);
    // This version still takes it back after that.
    const io = makeIo(root);
    expect(await run(["desk", "undo"], io)).toBe(0);
    expect(io.stdout[0]).toBe(copy.week.back("2026-11-09"));
  });
});
