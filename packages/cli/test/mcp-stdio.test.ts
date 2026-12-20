import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { FORMAT_FILE, parseDecisions } from "@upstairs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import pkg from "../package.json" with { type: "json" };
import { FINISH_CALLS_MS } from "../src/commands/mcp.ts";
import { signedInMachine, tempDir } from "./helpers.ts";

// The built bundle as an AI tool runs it: `upstairs mcp` on plain node,
// JSON-RPC over stdin and stdout, one message per line.

const exec = promisify(execFile);
const pkgDir = join(import.meta.dirname, "..");
const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");

// Copied on purpose (spec 6.6 and 12): a change to the names shows in two places.
const NAMES = [
  "get_company_context",
  "search_memory",
  "get_agent_brief",
  "get_card",
  "check_plan",
  "park_idea",
  "capture",
  "send_upstairs",
  "report_result",
  "log_run",
];
const NOT_SET_UP_FIX =
  "Tell the founder to run npx upstairs init and then the upstairs-interview skill with their coding agent.";
// Copied on purpose: the founder reads it in the tool's server log.
const noCompanyFolder = (folder: string): string =>
  `upstairs mcp serves ${folder}, which has no upstairs/ folder, so the tools answer that this project is not set up. If your project is in another folder, add --root <your project folder> to the command your tool starts.`;

let out = "";
const dirs: string[] = [];

beforeAll(async () => {
  const base = await tempDir();
  dirs.push(base);
  out = join(base, "dist");
  await exec(process.execPath, [join(pkgDir, "build.mjs"), out], { cwd: pkgDir });
}, 60_000);

afterAll(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function dir(): Promise<string> {
  const d = await tempDir();
  dirs.push(d);
  return d;
}

const Message = z.looseObject({ jsonrpc: z.literal("2.0") });
const Response = z.looseObject({
  jsonrpc: z.literal("2.0"),
  id: z.number(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.unknown().optional(),
});
type Response = z.infer<typeof Response>;
const CallResult = z.object({
  content: z.tuple([z.object({ type: z.literal("text"), text: z.string() })]),
  isError: z.boolean(),
});

type Server = {
  request(method: string, params?: Record<string, unknown>): Promise<Response>;
  notify(method: string, params?: Record<string, unknown>): void;
  /** Sends a request without waiting for its answer. */
  post(id: number, method: string, params?: Record<string, unknown>): void;
  /** Every line the server wrote to stdout so far. */
  lines: string[];
  stderr(): string;
  /** Closes stdin and resolves with the exit code and the time the server took to exit. */
  end(): Promise<{ code: number | null; ms: number }>;
};

/** Starts `upstairs mcp` from the built bundle. */
function start(args: string[], cwd: string, env: Record<string, string> = {}): Server {
  const child: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    ["--no-experimental-strip-types", join(out, "cli.js"), "mcp", ...args],
    {
      cwd,
      env: {
        ...process.env,
        // Signed out unless a test signs the child in: an empty config folder, and a server
        // address nothing listens on, so a child never syncs with the machine's real Desk.
        XDG_CONFIG_HOME: join(tmpdir(), `upstairs-cli-config-${randomUUID()}`),
        UPSTAIRS_URL: "http://localhost:9",
        UPSTAIRS_MCP_TRACE: "",
        ...env,
      },
    },
  );
  const lines: string[] = [];
  type Waiter = { done: (response: Response) => void; fail: (error: Error) => void };
  const waiting = new Map<number, Waiter>();
  let buffer = "";
  let stderr = "";
  let nextId = 1;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at !== -1; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      lines.push(line);
      let json: unknown;
      try {
        json = JSON.parse(line);
      } catch {
        continue;
      }
      const parsed = Response.safeParse(json);
      if (parsed.success) waiting.get(parsed.data.id)?.done(parsed.data);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  // A write after the server exited fails with EPIPE; the exit handler reports it.
  child.stdin.on("error", () => undefined);
  const exited = new Promise<number | null>((done) =>
    child.on("exit", (code) => {
      // A request the server never answered fails the test at once, with its stderr.
      for (const waiter of waiting.values()) {
        waiter.fail(new Error(`upstairs mcp exited with ${String(code)}: ${stderr}`));
      }
      done(code);
    }),
  );
  const send = (message: Record<string, unknown>): void => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  return {
    request: (method, params = {}) =>
      new Promise((done, fail) => {
        const id = nextId++;
        waiting.set(id, {
          done: (response) => {
            waiting.delete(id);
            done(response);
          },
          fail,
        });
        send({ id, method, params });
      }),
    notify: (method, params = {}) => send({ method, params }),
    post: (id, method, params = {}) => send({ id, method, params }),
    lines,
    stderr: () => stderr,
    end: async () => {
      const started = performance.now();
      child.stdin.end();
      const code = await exited;
      if (buffer !== "") lines.push(buffer);
      return { code, ms: performance.now() - started };
    },
  };
}

/** The handshake as a client opens it, with `stdio-test` as its name. */
async function initialize(server: Server): Promise<Response> {
  const response = await server.request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "stdio-test", version: "1.0.0" },
  });
  server.notify("notifications/initialized");
  return response;
}

/**
 * What a client on the 2026-07-28 protocol sends in every request instead of
 * a handshake: the revision, its capabilities and its name.
 */
const ENVELOPE = {
  _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": { name: "stdio-test", version: "1.0.0" },
  },
};

async function toolNames(server: Server, extra: Record<string, unknown> = {}): Promise<string[]> {
  const { result } = await server.request("tools/list", extra);
  return z
    .object({ tools: z.array(z.object({ name: z.string() }).loose()) })
    .parse(result)
    .tools.map((t) => t.name);
}

async function call(
  server: Server,
  name: string,
  args: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Promise<{ isError: boolean; body: Record<string, unknown> }> {
  const { result } = await server.request("tools/call", { name, arguments: args, ...extra });
  const parsed = CallResult.parse(result);
  return {
    isError: parsed.isError,
    body: z.record(z.string(), z.unknown()).parse(JSON.parse(parsed.content[0].text)),
  };
}

function expectOnlyProtocol(lines: string[]): void {
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) expect(Message.safeParse(JSON.parse(line)).success, line).toBe(true);
}

describe("npx upstairs mcp over stdio", () => {
  it("writes only protocol to stdout", { timeout: 30_000 }, async () => {
    const root = await dir();
    await cp(LUMEN, join(root, "upstairs"), { recursive: true });
    const trace = join(await dir(), "trace.jsonl");
    // Started elsewhere: --root names the project.
    const server = start(["--root", root], await dir(), { UPSTAIRS_MCP_TRACE: trace });

    const hello = await initialize(server);
    expect(hello.result).toMatchObject({
      serverInfo: { name: "upstairs", version: pkg.version },
      capabilities: { tools: {} },
    });
    expect(await toolNames(server)).toEqual(NAMES);

    const text = "We answer support emails within one working day.";
    const saved = await call(server, "capture", { kind: "decision", origin: "founder", text });
    expect(saved).toEqual({ isError: false, body: expect.objectContaining({ saved: "D3" }) });

    const { code, ms } = await server.end();
    expect(code).toBe(0);
    expect(ms).toBeLessThan(2000);
    expectOnlyProtocol(server.lines);
    expect(server.stderr()).toBe("");

    const decisions = parseDecisions(
      await readFile(join(root, "upstairs/decisions.md"), "utf8"),
      "upstairs/decisions.md",
    );
    if (!decisions.ok) throw new Error(JSON.stringify(decisions.issues));
    expect(decisions.value.map((d) => d.id)).toEqual(["D1", "D2", "D3"]);
    expect(decisions.value.find((d) => d.id === "D3")).toMatchObject({
      origin: "founder",
      source: "stdio-test",
      text,
    });
    // The write lock is gone once the call is done.
    expect(
      (await readdir(join(root, "upstairs"))).filter((n) => n.startsWith(".") && n !== FORMAT_FILE),
    ).toEqual([]);

    const traced = (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(traced.map((t) => t.event ?? `${String(t.tool)}:${String(t.status)}`)).toEqual([
      "start",
      "capture:ok",
    ]);
  });

  it("answers a client on the 2026-07-28 protocol", { timeout: 30_000 }, async () => {
    const root = await dir();
    await cp(LUMEN, join(root, "upstairs"), { recursive: true });
    const server = start(["--root", root], await dir());

    const discover = await server.request("server/discover", ENVELOPE);
    expect(discover.result).toMatchObject({
      supportedVersions: expect.arrayContaining(["2026-07-28"]),
      capabilities: { tools: {} },
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "upstairs", version: pkg.version } },
    });
    expect(await toolNames(server, ENVELOPE)).toEqual(NAMES);

    const text = "We answer support emails within one working day.";
    const saved = await call(
      server,
      "capture",
      { kind: "decision", origin: "founder", text },
      ENVELOPE,
    );
    expect(saved).toEqual({ isError: false, body: expect.objectContaining({ saved: "D3" }) });

    const { code } = await server.end();
    expect(code).toBe(0);
    expectOnlyProtocol(server.lines);
    expect(server.stderr()).toBe("");

    const decisions = parseDecisions(
      await readFile(join(root, "upstairs/decisions.md"), "utf8"),
      "upstairs/decisions.md",
    );
    if (!decisions.ok) throw new Error(JSON.stringify(decisions.issues));
    // SDK 2.4.0 fills getClientVersion() on stdio only from an initialize
    // handshake, so the name comes from the request's envelope (decision 217).
    expect(decisions.value.find((d) => d.id === "D3")).toMatchObject({
      origin: "founder",
      source: "stdio-test",
      text,
    });
  });

  it("keeps the debug output of its libraries off stdout", { timeout: 30_000 }, async () => {
    const root = await dir();
    await cp(LUMEN, join(root, "upstairs"), { recursive: true });
    // Clients hand the founder's environment on to the server. With these
    // two set, yaml prints every token and document it parses.
    const server = start(["--root", root], await dir(), { LOG_TOKENS: "1", LOG_STREAM: "1" });
    await initialize(server);
    expect((await call(server, "get_company_context", {})).isError).toBe(false);

    const { code } = await server.end();
    expect(code).toBe(0);
    expectOnlyProtocol(server.lines);
    // The debug lines went to stderr instead.
    expect(server.stderr()).toMatch(/^\| /m);
    expect(server.stderr()).toContain("type: 'document'");
  });

  it("finishes a tool call that still runs when stdin closes", { timeout: 30_000 }, async () => {
    const root = await dir();
    await cp(LUMEN, join(root, "upstairs"), { recursive: true });
    const server = start(["--root", root], await dir());
    // As when the founder pipes a file of messages into the server: stdin
    // ends right after the last one.
    const text = "We answer support emails within one working day.";
    server.post(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "stdio-test", version: "1.0.0" },
    });
    server.notify("notifications/initialized");
    server.post(2, "tools/call", {
      name: "capture",
      arguments: { kind: "decision", origin: "founder", text },
    });

    const { code, ms } = await server.end();
    expect(code).toBe(0);
    expect(ms).toBeLessThan(FINISH_CALLS_MS);
    expectOnlyProtocol(server.lines);
    expect(server.stderr()).toBe("");
    const answers = server.lines.map((l) => Response.parse(JSON.parse(l)));
    expect(answers.map((a) => a.id)).toEqual([1, 2]);
    expect(CallResult.parse(answers[1]?.result).isError).toBe(false);

    const decisions = parseDecisions(
      await readFile(join(root, "upstairs/decisions.md"), "utf8"),
      "upstairs/decisions.md",
    );
    if (!decisions.ok) throw new Error(JSON.stringify(decisions.issues));
    expect(decisions.value.find((d) => d.id === "D3")).toMatchObject({
      origin: "founder",
      source: "stdio-test",
      text,
    });
    // No write lock and no temp file are left behind.
    expect(
      (await readdir(join(root, "upstairs"))).filter(
        (n) => (n.startsWith(".") && n !== FORMAT_FILE) || n.includes(".tmp-"),
      ),
    ).toEqual([]);
  });

  it(
    "answers a call that waits for the write lock before it exits",
    { timeout: 30_000 },
    async () => {
      const root = await dir();
      await cp(LUMEN, join(root, "upstairs"), { recursive: true });
      // Another server holds the lock: the call waits twice, for the review
      // card and for its change, and then answers busy.
      const lock = join(root, "upstairs/.upstairs-lock");
      await writeFile(lock, '{"pid":1}\n');
      const server = start(["--root", root], await dir());
      server.post(1, "initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "stdio-test", version: "1.0.0" },
      });
      server.notify("notifications/initialized");
      server.post(2, "tools/call", {
        name: "capture",
        arguments: { kind: "decision", origin: "founder", text: "We keep the price." },
      });

      const { code, ms } = await server.end();
      expect(code).toBe(0);
      expect(ms).toBeLessThan(FINISH_CALLS_MS);
      expectOnlyProtocol(server.lines);
      const answers = server.lines.map((l) => Response.parse(JSON.parse(l)));
      expect(answers.map((a) => a.id)).toEqual([1, 2]);
      const answer = CallResult.parse(answers[1]?.result);
      expect(answer.isError).toBe(true);
      expect(JSON.parse(answer.content[0].text)).toMatchObject({ error: { code: "busy" } });
      // The lock is the other server's: it stays as it was.
      expect(await readFile(lock, "utf8")).toBe('{"pid":1}\n');
    },
  );

  it("serves a folder without a company, and says which", { timeout: 30_000 }, async () => {
    // No --root, no .git and no upstairs/: the server serves the folder it starts in.
    const cwd = await dir();
    const server = start([], cwd);
    await initialize(server);

    const context = await call(server, "get_company_context", {});
    expect(context.isError).toBe(true);
    expect(context.body).toEqual({
      error: {
        code: "not_set_up",
        message: "This project has no company in upstairs/ yet.",
        fix: NOT_SET_UP_FIX,
      },
    });
    // The connection stays up after the refusal.
    expect(await toolNames(server)).toEqual(NAMES);

    const { code } = await server.end();
    expect(code).toBe(0);
    expectOnlyProtocol(server.lines);
    expect(server.stderr()).toBe(`${noCompanyFolder(cwd)}\n`);
    // A read tool on an empty folder writes nothing.
    expect(await readdir(cwd)).toEqual([]);

    // The same line when --root names a folder without upstairs/.
    const other = await dir();
    const named = start(["--root", other], cwd);
    expect(await named.end()).toMatchObject({ code: 0 });
    expect(named.stderr()).toBe(`${noCompanyFolder(other)}\n`);
  });
});

describe("a test never uses the machine's credentials", () => {
  it(
    "the server a test starts stays signed out on a signed-in machine",
    { timeout: 30_000 },
    async () => {
      const machine = await signedInMachine();
      try {
        const root = await dir();
        await cp(LUMEN, join(root, "upstairs"), { recursive: true });
        const server = start(["--root", root], await dir());
        await initialize(server);
        const text = "We answer support emails within one working day.";
        const saved = await call(server, "capture", { kind: "decision", origin: "founder", text });
        expect(saved.isError).toBe(false);
        const { code } = await server.end();
        expect(code).toBe(0);
        // A signed-in server would have synced after the write and said why it could not
        // (nothing listens on the address).
        expect(server.stderr()).toBe("");
      } finally {
        await machine.restore();
      }
    },
  );
});
