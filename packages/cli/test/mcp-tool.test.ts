import { execFile, spawn } from "node:child_process";
import { cp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { saveCredential } from "../src/credentials.ts";
import { run } from "../src/main.ts";
import { makeIo, tempDir, tempRepo } from "./helpers.ts";
import { COMPANY, fakeSync, ORIGIN, TOKEN } from "./sync-server.ts";

// Which AI tool syncs (row 12): the built `upstairs mcp` sends the tool's word from a fixed list
// with each of its sync requests, and the client's own name never leaves the device. One folder
// and one CLI token, two clients named as Claude Code and Codex name themselves.

const exec = promisify(execFile);
const pkgDir = join(import.meta.dirname, "..");
const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");

type Seen = { method: string; url: string; headers: Record<string, string>; body: string };

const dirs: string[] = [];
const servers: Server[] = [];
let out = "";

beforeAll(async () => {
  const base = await tempDir();
  dirs.push(base);
  out = join(base, "dist");
  await exec(process.execPath, [join(pkgDir, "build.mjs"), out], { cwd: pkgDir });
}, 60_000);

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

afterAll(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** The fake /api/sync on a local port, keeping every request as it arrived. */
async function served(): Promise<{ origin: string; seen: Seen[] }> {
  const fake = fakeSync();
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      const method = request.method ?? "GET";
      const url = request.url ?? "";
      const headers = Object.fromEntries(
        Object.entries(request.headers).map(([k, v]) => [k, String(v)]),
      );
      seen.push({ method, url, headers, body });
      void fake
        .fetch(`${ORIGIN}${url}`, { method, headers, ...(body === "" ? {} : { body }) })
        .then(async (answer) => {
          response.writeHead(answer.status, { "content-type": "application/json" });
          response.end(await answer.text());
        });
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, seen };
}

const CALL = { name: "get_company_context", arguments: {} };

/** One session of one client, with a read tool call, as an AI tool runs the server. */
async function session(
  root: string,
  env: Record<string, string>,
  client: string,
  protocol: "handshake" | "envelope",
): Promise<void> {
  const child = spawn(
    process.execPath,
    ["--no-experimental-strip-types", join(out, "cli.js"), "mcp"],
    { cwd: root, env: { ...process.env, UPSTAIRS_MCP_TRACE: "", ...env } },
  );
  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  const exited = new Promise((done) => child.on("exit", done));
  const send = (message: Record<string, unknown>): void => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const clientInfo = { name: client, version: "1.0.0" };
  if (protocol === "handshake") {
    send({
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo },
    });
    send({ method: "notifications/initialized" });
    send({ id: 2, method: "tools/call", params: CALL });
  } else {
    const _meta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {},
      "io.modelcontextprotocol/clientInfo": clientInfo,
    };
    send({ id: 2, method: "tools/call", params: { ...CALL, _meta } });
  }
  const start = Date.now();
  while (!stdout.includes('"id":2')) {
    if (Date.now() - start > 8_000) throw new Error(`No answer: ${stdout}`);
    await new Promise((done) => setTimeout(done, 20));
  }
  child.stdin.end();
  await exited;
}

describe("upstairs mcp names its AI tool to the sync", () => {
  it("sends claude-code and codex from one folder and one token, never a raw name", async () => {
    const root = await tempRepo();
    const config = await tempDir();
    dirs.push(root, config);
    await cp(LUMEN, join(root, "upstairs"), { recursive: true });
    const { origin, seen } = await served();
    const env = { XDG_CONFIG_HOME: config, UPSTAIRS_URL: origin };
    await saveCredential(env, origin, {
      token: TOKEN,
      companyId: COMPANY,
      companyName: "Lumen",
      label: "laptop",
      createdAt: "2026-11-11T09:30:00Z",
    });

    // A sync by hand in the terminal names no tool.
    expect(await run(["sync"], makeIo(root, { env, fetch: globalThis.fetch }))).toBe(0);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((r) => "x-upstairs-tool" in r.headers)).toEqual([]);

    const tools = (): string[] => [
      ...new Set(seen.flatMap((r) => r.headers["x-upstairs-tool"] ?? [])),
    ];
    await session(root, env, "claude-code", "handshake");
    expect(tools()).toEqual(["claude-code"]);
    await session(root, env, "codex-mcp-client", "envelope");
    expect(tools()).toEqual(["claude-code", "codex"]);
    await session(root, env, "Secret Client 9000", "handshake");
    expect(tools()).toEqual(["claude-code", "codex", "other"]);
    const all = JSON.stringify(seen);
    expect(all).not.toContain("codex-mcp-client");
    expect(all).not.toContain("Secret Client");
  }, 40_000);
});
