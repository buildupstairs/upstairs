import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { capture, FolderStore } from "@upstairs/core/mcp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mcpContext } from "../src/commands/mcp.ts";
import { copy } from "../src/copy.ts";
import { saveCredential } from "../src/credentials.ts";
import { run } from "../src/main.ts";
import { startMcpSync } from "../src/sync/mcp-sync.ts";
import { makeIo, tempDir, tempRepo, type TestIo } from "./helpers.ts";
import { COMPANY, fakeSync, ORIGIN, TOKEN, type FakeSync } from "./sync-server.ts";

// `upstairs mcp` syncs when the founder is signed in (call 358): at its start and within 5
// seconds after a write tool. A failed sync is one line on stderr and never fails the tool
// call; signed out, the server makes no network call at all.

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const NOW = new Date("2026-11-11T09:30:00Z");
const TEXT = "We answer support emails within one working day.";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function dir(make: () => Promise<string> = tempDir): Promise<string> {
  const d = await make();
  dirs.push(d);
  return d;
}

async function project(signedIn: boolean): Promise<{
  root: string;
  server: FakeSync;
  io: TestIo;
}> {
  const root = await dir(tempRepo);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  const config = await dir();
  const env = { XDG_CONFIG_HOME: config };
  const server = fakeSync();
  if (signedIn) {
    await saveCredential(env, ORIGIN, {
      token: TOKEN,
      companyId: COMPANY,
      companyName: "Lumen",
      label: "laptop",
      createdAt: NOW.toISOString(),
    });
    // The first sync, by hand: the company is imported.
    expect(await run(["sync"], makeIo(root, { env, fetch: server.fetch, now: () => NOW }))).toBe(0);
  }
  const io = makeIo(root, {
    env,
    now: () => NOW,
    ...(signedIn ? { fetch: server.fetch } : {}),
  });
  return { root, server, io };
}

async function until(check: () => boolean, ms: number): Promise<number> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`Not within ${String(ms)} ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return Date.now() - start;
}

describe("upstairs mcp, signed in", () => {
  it("syncs at its start and brings a write tool's change to the server within 5 seconds", async () => {
    const { root, server, io } = await project(true);
    server.desk((s) => {
      s.agents[0]!.goal = "5 articles live this week";
    });
    const sync = await startMcpSync(root, io);
    expect(sync).toBeDefined();
    await sync?.settled();
    // The start's sync brought the Desk's change to the files.
    expect(await readFile(join(root, "upstairs/agents/juno.md"), "utf8")).toContain(
      "goal: 5 articles live this week",
    );

    const ctx = mcpContext(root, io, () => "claude-code", sync);
    const pushes = server.pushes().length;
    const started = Date.now();
    const result = await capture.call({ kind: "decision", origin: "founder", text: TEXT }, ctx);
    expect(result.status).toBe("ok");
    await until(() => server.pushes().length > pushes, 5_000);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(server.state().decisions.at(-1)?.text).toBe(TEXT);
    await sync?.settled();
    expect(io.stdout).toEqual([]);
    expect(io.stderr).toEqual([]);
  });

  it("a failed sync is one line on stderr and never fails the tool call", async () => {
    const { root, server, io } = await project(true);
    server.offline.get = true;
    const sync = await startMcpSync(root, io);
    await sync?.settled();
    expect(io.stderr).toEqual([copy.sync.mcpFailed(copy.sync.offline("buildupstairs.com"))]);

    const ctx = mcpContext(root, io, () => "claude-code", sync);
    const result = await capture.call({ kind: "decision", origin: "founder", text: TEXT }, ctx);
    expect(result.status).toBe("ok");
    await until(() => io.stderr.length === 2, 5_000);
    await sync?.settled();
    expect(io.stderr).toHaveLength(2);
    for (const line of io.stderr) expect(line).not.toContain("\n");
    expect(io.stdout).toEqual([]);
    // The decision is in the file; the next sync takes it.
    expect(await readFile(join(root, "upstairs/decisions.md"), "utf8")).toContain(TEXT);
  });

  it("a write during a slow push still answers ok: the store outwaits the sync's request", async () => {
    const { root, server, io } = await project(true);
    const sync = await startMcpSync(root, io, { atStart: false, delayMs: 0 });
    const ctx = mcpContext(root, io, () => "claude-code", sync);
    // A hand edit for the sync to send, and a POST the network holds.
    const facts = join(root, "upstairs/memory/customers.md");
    await writeFile(facts, `${await readFile(facts, "utf8")}- Most trials start on a Monday.\n`);
    const release = server.holdNext("POST");
    const posts = server.requests.filter((r) => r.method === "POST").length;
    sync?.written();
    // The sync now holds the folder's lock while its POST waits on the network.
    await until(() => server.requests.filter((r) => r.method === "POST").length > posts, 5_000);
    const call = capture.call({ kind: "decision", origin: "founder", text: TEXT }, ctx);
    // The frame's parked review and the capture each wait for the lock: longer than the folder
    // store's own 2 seconds twice, shorter than the request's 10.
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 4_500));
    release();
    expect((await call).status).toBe("ok");
    // The write's own sync follows the slow one.
    await until(() => server.state().decisions.at(-1)?.text === TEXT, 5_000);
    await sync?.settled();
    const state = server.state();
    expect(state.decisions.at(-1)?.text).toBe(TEXT);
    expect(state.memory.find((m) => m.slug === "customers")?.facts).toContain(
      "Most trials start on a Monday.",
    );
    expect(io.stderr).toEqual([]);
    // Not even the parked review gave up on the lock.
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  }, 20_000);

  it("sends a pending change at once when the server stops", async () => {
    const { root, server, io } = await project(true);
    const sync = await startMcpSync(root, io, { atStart: false, delayMs: 60_000 });
    const ctx = mcpContext(root, io, () => "claude-code", sync);
    await capture.call({ kind: "decision", origin: "founder", text: TEXT }, ctx);
    await sync?.flush();
    expect(server.state().decisions.at(-1)?.text).toBe(TEXT);
  });
});

describe("upstairs mcp, signed out", () => {
  it("makes no network call", async () => {
    const { root, io } = await project(false);
    // makeIo's fetch throws on any call.
    expect(await startMcpSync(root, io)).toBeUndefined();
    const ctx = mcpContext(root, io, () => "claude-code", undefined);
    expect(ctx.store).toBeInstanceOf(FolderStore);
    const result = await capture.call({ kind: "decision", origin: "founder", text: TEXT }, ctx);
    expect(result.status).toBe("ok");
    expect(io.stderr).toEqual([]);
  });
});
