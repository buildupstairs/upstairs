import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { capture, FolderStore, getCompanyContext } from "@upstairs/core/mcp";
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

// Row 1 of the plan to 2027-01-19: a tool never answers from an old plan without saying so. The
// practice test of 2026-12-21 saw a draft for the wrong audience, because an open session never
// saw the Desk's decision and a new one answered before its first sync was done.
describe("a read tool reads the Desk first", () => {
  const DECIDED = "We write to freelancers first.";
  const decide = (server: FakeSync): void =>
    server.desk((s) => {
      s.decisions.push({
        id: `D${s.decisions.length + 1}`,
        date: "2026-11-11",
        origin: "founder",
        text: DECIDED,
        source: "upstairs desk G01",
      });
    });
  const context = async (ctx: Parameters<typeof getCompanyContext.call>[1]) => {
    const started = Date.now();
    const result = await getCompanyContext.call({}, ctx);
    return { result, text: JSON.stringify(result.body), ms: Date.now() - started };
  };

  it("an open session sees a Desk decision at its next call", async () => {
    const { root, server, io } = await project(true);
    const sync = await startMcpSync(root, io);
    await sync?.settled();
    const ctx = mcpContext(root, io, () => "claude-code", sync);
    // Longer than two calls share one sync.
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    decide(server);
    const { result, text } = await context(ctx);
    expect(result.status).toBe("ok");
    expect(text).toContain(DECIDED);
    expect(result.body).not.toHaveProperty("desk_sync");
    expect(io.stderr).toEqual([]);
  });

  it("a new session sees it at its first call, before the start's sync is done", async () => {
    const { root, server, io } = await project(true);
    decide(server);
    const release = server.holdNext("GET");
    const sync = await startMcpSync(root, io);
    const ctx = mcpContext(root, io, () => "claude-code", sync);
    setTimeout(release, 300);
    const { result, text } = await context(ctx);
    expect(text).toContain(DECIDED);
    expect(result.body).not.toHaveProperty("desk_sync");
    await sync?.settled();
  });

  it("a burst of reads is one sync, so the server's limit holds", async () => {
    const { root, server, io } = await project(true);
    const sync = await startMcpSync(root, io, { atStart: false });
    const ctx = mcpContext(root, io, () => "claude-code", sync);
    const before = server.requests.length;
    await Promise.all(Array.from({ length: 8 }, () => context(ctx)));
    await context(ctx);
    expect(server.requests.length - before).toBe(1);
  });

  it("answers in under 4 seconds when the network hangs, and says how old its state is", async () => {
    const { root, server, io } = await project(true);
    decide(server);
    const release = server.holdNext("GET");
    const sync = await startMcpSync(root, io, { atStart: false });
    const ctx = mcpContext(root, io, () => "claude-code", sync);
    const first = await context(ctx);
    expect(first.ms).toBeLessThan(4_000);
    expect(first.result.status).toBe("ok");
    expect(first.text).not.toContain(DECIDED);
    expect(first.result.body.desk_sync).toEqual({
      current: false,
      last_synced: NOW.toISOString(),
    });
    // The hanging sync is not waited for again.
    const second = await context(ctx);
    expect(second.ms).toBeLessThan(500);
    expect(second.result.body.desk_sync).toBeDefined();
    release();
    await sync?.settled();
    // Once it is through, the state is current.
    expect((await context(ctx)).text).toContain(DECIDED);
  });

  it("offline, answers at once from the files with the time of the last sync", async () => {
    const { root, server, io } = await project(true);
    server.offline.get = true;
    const sync = await startMcpSync(root, io, { atStart: false });
    const { result, ms } = await context(mcpContext(root, io, () => "claude-code", sync));
    expect(ms).toBeLessThan(1_000);
    expect(result.status).toBe("ok");
    expect(result.body.desk_sync).toEqual({ current: false, last_synced: NOW.toISOString() });
  });

  it("a slow pull of one tool never takes back what another tool's sync brought", async () => {
    const { root, server, io } = await project(true);
    // Tool B asks first, and its answer, from before the decision, comes last.
    const b = await startMcpSync(root, io, { atStart: false });
    const release = server.answerLateNext();
    const slow = context(mcpContext(root, io, () => "codex", b));
    await until(() => server.waiting() === 1, 2_000);
    decide(server);
    const a = await startMcpSync(root, io, { atStart: false });
    expect((await context(mcpContext(root, io, () => "claude-code", a))).text).toContain(DECIDED);
    release();
    const late = await slow;
    expect(late.text).toContain(DECIDED);
    expect(late.result.body).not.toHaveProperty("desk_sync");
    expect(await readFile(join(root, "upstairs/decisions.md"), "utf8")).toContain(DECIDED);
  });

  it("stops asking for a while after the server said too many, and says how old the state is", async () => {
    const { root, server, io } = await project(true);
    server.answerNext("GET", 429, { error: "too_many" });
    const sync = await startMcpSync(root, io, { atStart: false });
    const ctx = mcpContext(root, io, () => "claude-code", sync);
    expect((await context(ctx)).result.body.desk_sync).toBeDefined();
    const asked = server.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    expect((await context(ctx)).result.body.desk_sync).toBeDefined();
    expect(server.requests.length).toBe(asked);
  });

  it("signed out, reads the files alone and says nothing about a Desk", async () => {
    const { root, io } = await project(false);
    const sync = await startMcpSync(root, io);
    const { result } = await context(mcpContext(root, io, () => "claude-code", sync));
    expect(result.status).toBe("ok");
    expect(result.body).not.toHaveProperty("desk_sync");
  });
});

describe("AGENTS.md after a sync", () => {
  const agentsFile = (root: string): Promise<string> => readFile(join(root, "AGENTS.md"), "utf8");

  it("shows the new week once the Desk started it, through sync and through upstairs mcp", async () => {
    for (const how of ["sync", "mcp"] as const) {
      const { root, server, io } = await project(true);
      expect(await run(["team", "apply"], io)).toBe(0);
      expect(await agentsFile(root)).toContain("2026-11-09");
      server.desk((s) => {
        const plan = s.plan;
        if (plan === undefined) throw new Error("no plan");
        s.plan = {
          ...plan,
          week_start: "2026-11-16",
          items: [{ id: "P1", text: "Call ten freelancers", done: false }],
        };
      });
      if (how === "sync") expect(await run(["sync"], io)).toBe(0);
      else await (await startMcpSync(root, io))?.settled();
      const text = await agentsFile(root);
      expect(text).toContain("2026-11-16");
      expect(text).toContain("Call ten freelancers");
      expect(text).not.toContain("2026-11-09");
    }
  });

  it("follows a plan item the founder's tool ticked off in plan.md", async () => {
    const { root, io } = await project(true);
    expect(await run(["team", "apply"], io)).toBe(0);
    const path = join(root, "upstairs/plan.md");
    const plan = await readFile(path, "utf8");
    const open = /- id: (P\d+)\n {4}text: (.+)\n(?: {4}.+\n)*? {4}done: false/.exec(plan);
    if (open?.[2] === undefined) throw new Error("no open item");
    expect(await agentsFile(root)).toContain(open[2]);
    await writeFile(path, plan.replace(open[0], open[0].replace("done: false", "done: true")));
    expect(await run(["sync"], io)).toBe(0);
    expect(await agentsFile(root)).not.toContain(open[2]);
  });

  it("is tried again by the next sync when it could not be written", async () => {
    const { root, server, io } = await project(true);
    expect(await run(["team", "apply"], io)).toBe(0);
    const good = await agentsFile(root);
    await writeFile(join(root, "AGENTS.md"), good.replace("<!-- upstairs:end -->", ""));
    server.desk((s) => {
      s.company!.offer = "Bookkeeping for painters.";
    });
    const sync = await startMcpSync(root, io);
    await sync?.settled();
    expect(io.stderr).toEqual([copy.sync.mcpFailed(copy.sync.generatedFailed)]);
    await writeFile(join(root, "AGENTS.md"), good);
    sync?.written();
    await sync?.flush();
    expect(await agentsFile(root)).toContain("Bookkeeping for painters.");
  });

  it("stays as it is after a sync that touched only a card or a fact", async () => {
    const { root, server, io } = await project(true);
    expect(await run(["team", "apply"], io)).toBe(0);
    await rm(join(root, "AGENTS.md"));
    server.desk((s) => {
      s.memory[0]!.title = "Our customers";
    });
    expect(await run(["sync"], io)).toBe(0);
    await expect(agentsFile(root)).rejects.toThrow();
  });
});
