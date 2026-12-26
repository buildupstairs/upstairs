import { renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { cp, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  LOCK_FILE,
  parseBaseCopy,
  parseConflicts,
  parseSyncFile,
  type SyncedState,
} from "@upstairs/core";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { saveCredential } from "../src/credentials.ts";
import { failureLine } from "../src/commands/sync.ts";
import { SYNC_ROUNDS } from "../src/sync/engine.ts";
import { run } from "../src/main.ts";
import {
  makeIo,
  snapshotTree,
  tempDir,
  tempRepo,
  type MakeIoOptions,
  type TestIo,
} from "./helpers.ts";
import { COMPANY, fakeSync, ORIGIN, TOKEN, type FakeSync } from "./sync-server.ts";

// `npx upstairs sync` (Task A5, calls 350 to 356) against a fake server: the first sync imports
// the files, later syncs merge base, files and Desk with core's mergeState, send the file side's
// changes, write the merged files and the conflict notes, and save the new base, all under the
// folder's lock. The fake server keeps the company in memory (sync-server.ts).

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const NOW = new Date("2026-11-11T09:30:00Z");

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function dir(make: () => Promise<string> = tempDir): Promise<string> {
  const d = await make();
  dirs.push(d);
  return d;
}

type World = { root: string; config: string; server: FakeSync; io: () => TestIo };

/** A project with Lumen in upstairs/, signed in on this device, and a fake server. */
async function world(opts: { signedIn?: boolean; server?: FakeSync } = {}): Promise<World> {
  const root = await dir(tempRepo);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  const config = await dir();
  const env = { XDG_CONFIG_HOME: config };
  if (opts.signedIn ?? true) {
    await saveCredential(env, ORIGIN, {
      token: TOKEN,
      companyId: COMPANY,
      companyName: "Lumen",
      label: "laptop",
      createdAt: NOW.toISOString(),
    });
  }
  const server = opts.server ?? fakeSync();
  return {
    root,
    config,
    server,
    io: () => makeIo(root, { env, fetch: server.fetch, now: () => NOW }),
  };
}

async function sync(w: World): Promise<{ code: number; io: TestIo }> {
  const io = w.io();
  const code = await run(["sync"], io);
  return { code, io };
}

/** Every file under `upstairs/` with its mtime, to tell a write from none. */
async function times(root: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const base = join(root, "upstairs");
  for (const entry of await readdir(base, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    out[relative(base, path)] = (await stat(path)).mtimeMs;
  }
  return out;
}

async function base(root: string): Promise<{ revision: number; state: SyncedState }> {
  const read = parseBaseCopy(await readFile(join(root, ".upstairs/base.json"), "utf8"));
  if (!read.ok) throw new Error("base.json does not read");
  return read.value;
}

/** Polls `check` every 10 ms; fails after 5 seconds. */
async function until(check: () => boolean): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 5_000) throw new Error("Not within 5 seconds");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const file = (root: string, path: string): Promise<string> =>
  readFile(join(root, "upstairs", path), "utf8");

describe("a misspelt known field (0.1.2 keeps unknown keys)", () => {
  it.each([
    ["plan.md", "\nitems:\n", "\nitem:\n", "items is gone"],
    ["agents/juno.md", "\nschedule:", "\nschedulee:", "schedule is gone"],
    ["agents/juno.md", "\nskills:\n", "\nskill:\n", "skills is gone"],
  ])("stops the sync in %s and deletes nothing on the Desk (%s)", async (path, from, to, line) => {
    const w = await world();
    expect((await sync(w)).code).toBe(0);
    const held = structuredClone(w.server.state());
    const pushes = w.server.pushes().length;
    const text = await file(w.root, path);
    expect(text).toContain(from);
    await writeFile(join(w.root, "upstairs", path), text.replace(from, to));
    const { code, io } = await sync(w);
    expect(code).toBe(1);
    expect([...io.stdout, ...io.stderr].join("\n")).toContain(line);
    expect(w.server.pushes()).toHaveLength(pushes);
    expect(w.server.state()).toEqual(held);
    // Spelt right again, the sync goes on.
    await writeFile(join(w.root, "upstairs", path), text);
    expect((await sync(w)).code).toBe(0);
    expect(w.server.state()).toEqual(held);
  });
});

describe("the first sync", () => {
  it("imports a plan item's tool and unknown keys to no one: the files keep them (plan shares, 0.1.2)", async () => {
    const w = await world();
    const plan = join(w.root, "upstairs", "plan.md");
    const text = await readFile(plan, "utf8");
    const from = "    agent: juno\n    done: false\n";
    expect(text).toContain(from);
    await writeFile(
      plan,
      text.replace(from, "    agent: juno\n    tool: codex\n    reach: weekly\n    done: false\n"),
    );
    const { code } = await sync(w);
    expect(code).toBe(0);
    const pushed = w.server.pushes()[0] as { op: string; state: SyncedState };
    expect(pushed.op).toBe("import");
    for (const item of pushed.state.plan?.items ?? []) {
      expect(item).not.toHaveProperty("tool");
      expect(item).not.toHaveProperty("unknown");
      expect(item).not.toHaveProperty("reach");
    }
    const after = await readFile(plan, "utf8");
    expect(after).toContain("    tool: codex\n");
    expect(after).toContain("    reach: weekly\n");
  });

  it("imports the files once, writes no file of upstairs/, and saves the base", async () => {
    const w = await world();
    const before = await snapshotTree(join(w.root, "upstairs"));
    const { code, io } = await sync(w);
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([
      "Imported your upstairs/ files into Lumen. From now on, npx upstairs sync keeps them in step with your Desk.",
    ]);
    expect(w.server.pushes()).toHaveLength(1);
    expect(w.server.pushes()[0]).toMatchObject({ op: "import" });
    expect(w.server.state().company?.name).toBe("Lumen");
    expect(await snapshotTree(join(w.root, "upstairs"))).toEqual(before);

    const saved = parseSyncFile(await readFile(join(w.root, ".upstairs/sync.json"), "utf8"));
    expect(saved).toEqual({
      ok: true,
      value: {
        version: 1,
        origin: ORIGIN,
        company_id: COMPANY,
        revision: w.server.revision(),
        synced_at: NOW.toISOString(),
        notes: 0,
      },
    });
    expect((await base(w.root)).state).toEqual(w.server.state());
    // The token never lands in the project.
    const project = JSON.stringify(await snapshotTree(w.root));
    expect(project).not.toContain(TOKEN);
    expect(await readFile(join(w.root, ".gitignore"), "utf8")).toContain(".upstairs/\n");
  });

  it("checks the database's bounds first, and imports nothing over one", async () => {
    const w = await world();
    const company = await file(w.root, "company.md");
    await writeFile(
      join(w.root, "upstairs/company.md"),
      company.replace("name: Lumen", `name: ${"L".repeat(201)}`),
    );
    const { code, io } = await sync(w);
    expect(code).toBe(1);
    expect(w.server.requests.filter((r) => r.method === "POST")).toEqual([]);
    expect(io.stderr[0]).toBe(copy.sync.overBounds);
    expect(io.stderr.slice(1).join("\n")).toContain("upstairs/company.md");
    expect(io.stderr.slice(1).join("\n")).toContain("name");
  });
});

describe(".upstairs/ as a link or a blocked folder", () => {
  it("refuses a linked .upstairs, makes no request and writes nothing through the link", async () => {
    const w = await world();
    const target = await dir();
    symlinkSync(target, join(w.root, ".upstairs"), "dir");
    const { code, io } = await sync(w);
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.sync.stateLinked]);
    expect(w.server.requests).toEqual([]);
    expect(await readdir(target)).toEqual([]);
    await expect(readFile(join(w.root, ".gitignore"), "utf8")).rejects.toThrow();
  });

  it("refuses a .upstairs that turns into a link after a signed-in server answered", async () => {
    const w = await world();
    await sync(w);
    const target = await dir();
    // The folder is swapped for a link right after the GET, before the round's check.
    const server = w.server;
    const io = makeIo(w.root, {
      env: { XDG_CONFIG_HOME: w.config },
      now: () => NOW,
      fetch: async (input, init) => {
        const answer = await server.fetch(input, init);
        if ((init?.method ?? "GET") === "GET") {
          rmSync(join(w.root, ".upstairs"), { recursive: true });
          symlinkSync(target, join(w.root, ".upstairs"), "dir");
        }
        return answer;
      },
    });
    const code = await run(["sync"], io);
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.sync.stateLinked]);
    expect(await readdir(target)).toEqual([]);
    expect(w.server.requests.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  it("writes the git-ignore line before the first write into .upstairs/", async () => {
    const w = await world();
    // A folder where base.json should be: the write into .upstairs/ fails there, after the
    // ignore line, whatever the rest of the round did.
    await mkdir(join(w.root, ".upstairs/base.json"), { recursive: true });
    const io = w.io();
    await run(["sync"], io).catch(() => 1);
    expect(await readFile(join(w.root, ".gitignore"), "utf8")).toContain(".upstairs/\n");
    // The import's pending round went in after the ignore line, and stays: the server took the
    // import, and the base could not be written.
    expect((await readdir(join(w.root, ".upstairs"))).sort()).toEqual([
      "base.json",
      "pending.json",
    ]);
  });
});

describe("a later sync", () => {
  it("with nothing changed sends nothing and writes no file", async () => {
    const w = await world();
    await sync(w);
    const before = await times(w.root);
    const baseBefore = await readFile(join(w.root, ".upstairs/base.json"), "utf8");
    const { code, io } = await sync(w);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.sync.inStep]);
    expect(w.server.requests.filter((r) => r.method === "POST")).toHaveLength(1);
    expect(await times(w.root)).toEqual(before);
    expect(await readFile(join(w.root, ".upstairs/base.json"), "utf8")).toBe(baseBefore);
  });

  it("brings a change of each side to the other", async () => {
    const w = await world();
    await sync(w);
    w.server.desk((s) => {
      s.agents[0]!.goal = "5 articles live this week";
    });
    const facts = await file(w.root, "memory/customers.md");
    await writeFile(
      join(w.root, "upstairs/memory/customers.md"),
      `${facts.trimEnd()}\n- Two studios asked for a yearly plan.\n`,
    );

    const { code, io } = await sync(w);
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(io.stdout).toContain("Synced: 1 change sent, 1 received.");
    expect(w.server.state().memory[0]?.facts).toContain("Two studios asked for a yearly plan.");
    expect(await file(w.root, "agents/juno.md")).toContain("goal: 5 articles live this week");
    expect((await base(w.root)).revision).toBe(w.server.revision());

    // And then nothing is left to send or take.
    const again = await sync(w);
    expect(again.io.stdout).toEqual([copy.sync.inStep]);
  });

  describe("a round that lost its lock after its POST (another writer took the lock)", () => {
    const FOREIGN = `${JSON.stringify({ pid: 1, time: NOW.toISOString(), id: "other" })}\n`;
    const WRITER_FACT = "- The other writer added this fact.";

    /**
     * Runs a sync whose POST the server holds; meanwhile a writer takes the folder's lock and
     * appends a fact, then lets go once the POST is answered. No real-time wait: the POST is the
     * one point the test steps in.
     */
    async function syncWithTakeover(
      w: World,
      during: () => Promise<void> = async () => {
        const facts = await file(w.root, "memory/customers.md");
        await writeFile(
          join(w.root, "upstairs/memory/customers.md"),
          `${facts.trimEnd()}\n${WRITER_FACT}\n`,
        );
      },
    ): Promise<{ code: number; io: TestIo }> {
      const lock = join(w.root, "upstairs", LOCK_FILE);
      const posts = (): number => w.server.requests.filter((r) => r.method === "POST").length;
      const release = w.server.holdNext("POST");
      const before = posts();
      const running = sync(w);
      await until(() => posts() > before);
      await rm(lock);
      await writeFile(lock, FOREIGN);
      await during();
      release();
      await rm(lock);
      return running;
    }

    const notesOf = async (root: string): Promise<{ record: string; message: string }[]> => {
      const read = parseConflicts(await file(root, "sync-conflicts.md"), "x");
      if (!read.ok) throw new Error("sync-conflicts.md does not read");
      return read.value.map(({ record, message }) => ({ record, message }));
    };

    it("sends a renumbered decision once, renumbers the file once and keeps its note", async () => {
      const w = await world();
      await sync(w);
      w.server.desk((s) => {
        s.decisions.push({
          id: "D3",
          date: "2026-11-10",
          origin: "founder",
          source: "desk",
          text: "The Desk's decision.",
        });
      });
      const log = await file(w.root, "decisions.md");
      await writeFile(
        join(w.root, "upstairs/decisions.md"),
        `${log.trimEnd()}\n\n## D3 · 2026-11-11 · founder\nsource: test\n\nThe file's decision.\n`,
      );

      const { code, io } = await syncWithTakeover(w);
      expect(io.stderr).toEqual([]);
      expect(code).toBe(0);
      const posts = w.server.requests.filter((r) => r.method === "POST");
      // The import, then this sync's one push: the lost round is not sent again.
      expect(posts).toHaveLength(2);
      const decisions = w.server.state().decisions;
      expect(decisions.map((d) => d.id)).toEqual(["D1", "D2", "D3", "D4"]);
      expect(decisions.filter((d) => d.text === "The file's decision.")).toHaveLength(1);
      expect(decisions.find((d) => d.id === "D4")?.text).toBe("The file's decision.");
      const written = await file(w.root, "decisions.md");
      expect(written).toMatch(
        /## D3 · 2026-11-10 · founder\nsource: desk\n\nThe Desk's decision\./,
      );
      expect(written).toMatch(
        /## D4 · 2026-11-11 · founder\nsource: test\n\nThe file's decision\./,
      );
      expect(written).not.toContain("## D5");
      expect(await notesOf(w.root)).toEqual([
        {
          record: "decisions.md D3",
          message: "D3 from your files is now D4, because your Desk already holds that number.",
        },
      ]);
      // The other writer's fact stays in the files, and the next sync sends it, and only it.
      expect(await file(w.root, "memory/customers.md")).toContain(WRITER_FACT);
      expect((await base(w.root)).revision).toBe(w.server.revision());
      const next = await sync(w);
      expect(next.io.stdout).toEqual([copy.sync.synced(1, 0)]);
      expect(w.server.state().memory[0]?.facts).toContain(WRITER_FACT.slice(2));
      expect(w.server.state().decisions).toHaveLength(4);
      expect(await notesOf(w.root)).toHaveLength(1);
    });

    it("finishes an import whose lock was taken, and imports once", async () => {
      const w = await world();
      const { code, io } = await syncWithTakeover(w);
      expect(io.stderr).toEqual([]);
      expect(code).toBe(0);
      expect(io.stdout).toEqual([copy.sync.imported("Lumen")]);
      expect(w.server.requests.filter((r) => r.method === "POST")).toHaveLength(1);
      expect((await base(w.root)).revision).toBe(w.server.revision());
      // The other writer's fact came after the import: the next sync sends it.
      const next = await sync(w);
      expect(next.io.stdout).toEqual([copy.sync.synced(1, 0)]);
      expect(w.server.state().memory[0]?.facts).toContain(WRITER_FACT.slice(2));
    });

    it("names the notes no round could write, so none is lost without a word", () => {
      expect(failureLine({ kind: "lost", unwritten: 2, taken: true })).toBe(copy.sync.lostNotes(2));
      // The Desk took the round, though it had no note: the line says so (final review, item 4).
      expect(failureLine({ kind: "lost", unwritten: 0, taken: true })).toBe(copy.sync.lostNotes(0));
      expect(copy.sync.lostNotes(2)).toContain("2 conflict notes");
      expect(failureLine({ kind: "lost", unwritten: 0, taken: false })).toBe(copy.sync.lost);
      // The update alone is "the update"; the update and its notes are "both".
      expect(copy.sync.lostNotes(0)).toContain("kept the update in .upstairs/");
      expect(copy.sync.lostNotes(1)).toContain("kept both in .upstairs/");
      expect(copy.sync.issuesAfter(0)).toContain("kept the update in .upstairs/");
      expect(copy.sync.issuesAfter(2)).toContain("kept both in .upstairs/");
    });

    it("keeps the note of a conflict the files won", async () => {
      const w = await world();
      await sync(w);
      w.server.desk((s) => {
        s.agents[0]!.skills = ["seo-brief", "article-writing"];
      });
      const juno = await file(w.root, "agents/juno.md");
      await writeFile(
        join(w.root, "upstairs/agents/juno.md"),
        juno.replace("  - article-writing\n", ""),
      );

      const { code, io } = await syncWithTakeover(w);
      expect(io.stderr).toEqual([]);
      expect(code).toBe(0);
      expect(w.server.state().agents[0]?.skills).toEqual(["seo-brief", "writing-rules"]);
      const notes = parseConflicts(await file(w.root, "sync-conflicts.md"), "x");
      expect(notes.ok && notes.value).toEqual([
        expect.objectContaining({
          record: "agents/juno.md",
          won: "files",
          lost: expect.stringContaining("article-writing") as unknown,
        }),
      ]);
      expect(await file(w.root, "agents/juno.md")).not.toContain("article-writing");
      // The next sync writes no second note.
      await sync(w);
      expect(await notesOf(w.root)).toHaveLength(1);
    });

    it("rebases an edit made during the POST on the carried state and notes the loser", async () => {
      const w = await world();
      await sync(w);
      w.server.desk((s) => {
        s.company!.voice = "Plain and kind";
      });
      // The round sends this fact; the other writer's edit of the voice comes during the POST.
      const facts = await file(w.root, "memory/customers.md");
      await writeFile(
        join(w.root, "upstairs/memory/customers.md"),
        `${facts.trimEnd()}\n- Sent with the round.\n`,
      );
      const { code, io } = await syncWithTakeover(w, async () => {
        const company = await file(w.root, "company.md");
        await writeFile(
          join(w.root, "upstairs/company.md"),
          company.replace("voice: Plain, warm, short sentences", "voice: Loud"),
        );
      });
      expect(io.stderr).toEqual([]);
      expect(code).toBe(0);
      expect(w.server.requests.filter((r) => r.method === "POST")).toHaveLength(2);
      expect(w.server.state().company?.voice).toBe("Plain and kind");
      expect(await file(w.root, "company.md")).toContain("voice: Plain and kind");
      const notes = parseConflicts(await file(w.root, "sync-conflicts.md"), "x");
      expect(notes.ok && notes.value).toEqual([
        expect.objectContaining({ record: "company.md", won: "database", lost: "Loud" }),
      ]);
      expect((await base(w.root)).revision).toBe(w.server.revision());
    });

    describe("a finish that cannot write", () => {
      /**
       * Runs a sync that has one conflict and one change to send. Once the server answered the
       * POST, and then each time the sync reads the clock (each finish), `onClock` runs and the
       * folder's lock file is gone, as when another writer judged it stale and took it and let
       * go: the sync's next confirm reads "not mine". No timer: every step follows the sync. (The
       * round reads its clock before the POST now, for the pending file's notes, so the answer
       * itself is the round's step.)
       */
      async function syncLosingTheLock(
        w: World,
        onClock: (count: number) => void,
      ): Promise<{ code: number; io: TestIo; takes: number }> {
        w.server.desk((s) => {
          s.company!.voice = "Plain and kind";
        });
        const company = await file(w.root, "company.md");
        await writeFile(
          join(w.root, "upstairs/company.md"),
          company.replace("voice: Plain, warm, short sentences", "voice: Loud"),
        );
        const facts = await file(w.root, "memory/customers.md");
        await writeFile(
          join(w.root, "upstairs/memory/customers.md"),
          `${facts.trimEnd()}\n- Sent with the round.\n`,
        );
        const lock = join(w.root, "upstairs", LOCK_FILE);
        let posted = false;
        let takes = 0;
        const server = w.server;
        const io = makeIo(w.root, {
          env: { XDG_CONFIG_HOME: w.config },
          now: () => {
            if (posted) {
              takes += 1;
              onClock(takes);
              rmSync(lock, { force: true });
            }
            return NOW;
          },
          fetch: async (input, init) => {
            const answer = await server.fetch(input, init);
            if (init?.method === "POST") {
              posted = true;
              takes += 1;
              onClock(takes);
              rmSync(lock, { force: true });
            }
            return answer;
          },
        });
        const code = await run(["sync"], io);
        return { code, io, takes };
      }

      it("loses the lock on every try: says so, with the notes it did not write", async () => {
        const w = await world();
        await sync(w);
        const { code, io, takes } = await syncLosingTheLock(w, () => undefined);
        // The round, then each of the tries.
        expect(takes).toBe(SYNC_ROUNDS + 1);
        expect(code).toBe(1);
        expect(io.stderr).toEqual([copy.sync.lostNotes(1)]);
        // The Desk took the push once; the files got nothing.
        expect(w.server.requests.filter((r) => r.method === "POST")).toHaveLength(2);
        expect(await file(w.root, "company.md")).toContain("voice: Loud");
        await expect(file(w.root, "sync-conflicts.md")).rejects.toThrow();
        // The line says the notes are kept: the next sync writes them, and sends nothing again.
        expect(io.stderr[0]).toContain("kept");
        const next = await sync(w);
        expect(next.io.stderr).toEqual([]);
        expect(next.code).toBe(0);
        expect(w.server.requests.filter((r) => r.method === "POST")).toHaveLength(2);
        const notes = parseConflicts(await file(w.root, "sync-conflicts.md"), "x");
        expect(notes.ok && notes.value).toEqual([
          expect.objectContaining({ record: "company.md", won: "database", lost: "Loud" }),
        ]);
        expect(await file(w.root, "company.md")).toContain("voice: Plain and kind");
      });

      it("a file broken during the POST is no lost lock: names the issues and the notes", async () => {
        const w = await world();
        await sync(w);
        const { code, io } = await syncLosingTheLock(w, (count) => {
          if (count === 1) {
            writeFileSync(join(w.root, "upstairs/parked.md"), "## I1 · not a date · open\n");
          }
        });
        expect(code).toBe(1);
        expect(io.stderr[0]).toBe(copy.sync.issuesAfter(1));
        expect(io.stderr.slice(1).join("\n")).toContain("upstairs/parked.md");
        expect(io.stderr.join("\n")).not.toContain("Another writer");
        expect(w.server.requests.filter((r) => r.method === "POST")).toHaveLength(2);
      });
    });
  });

  describe("an answer that never arrived: .upstairs/pending.json", () => {
    const PENDING = ".upstairs/pending.json";
    const FILE_DECISION = "The file's decision.";

    /** The Desk took D3 since the last sync, and the files added their own D3. */
    async function renumbering(): Promise<World> {
      const w = await world();
      await sync(w);
      w.server.desk((s) => {
        s.decisions.push({
          id: "D3",
          date: "2026-11-10",
          origin: "founder",
          source: "desk",
          text: "The Desk's decision.",
        });
      });
      const log = await file(w.root, "decisions.md");
      await writeFile(
        join(w.root, "upstairs/decisions.md"),
        `${log.trimEnd()}\n\n## D3 · 2026-11-11 · founder\nsource: test\n\n${FILE_DECISION}\n`,
      );
      return w;
    }

    const exists = (path: string): Promise<boolean> =>
      stat(path).then(
        () => true,
        () => false,
      );

    /** One decision on the server, the file renumbered once, its note once, nothing pending. */
    async function settledOnce(w: World): Promise<void> {
      // The import, then the one push of the file's decision.
      expect(w.server.pushes()).toHaveLength(2);
      const decisions = w.server.state().decisions;
      expect(decisions.map((d) => d.id)).toEqual(["D1", "D2", "D3", "D4"]);
      expect(decisions.filter((d) => d.text === FILE_DECISION).map((d) => d.id)).toEqual(["D4"]);
      const written = await file(w.root, "decisions.md");
      expect(written).toMatch(
        /## D4 · 2026-11-11 · founder\nsource: test\n\nThe file's decision\./,
      );
      expect(written).not.toContain("## D5");
      const notes = parseConflicts(await file(w.root, "sync-conflicts.md"), "x");
      expect(notes.ok && notes.value.map((n) => n.message)).toEqual([
        "D3 from your files is now D4, because your Desk already holds that number.",
      ]);
      expect(await exists(join(w.root, PENDING))).toBe(false);
      expect((await base(w.root)).revision).toBe(w.server.revision());
      // And a further sync has nothing left to send or write.
      const again = await sync(w);
      expect(again.io.stdout).toEqual([copy.sync.inStep]);
      expect(w.server.pushes()).toHaveLength(2);
    }

    it("(a) the server committed and the answer was lost: the next sync sends nothing twice", async () => {
      const w = await renumbering();
      w.server.dropAnswerNext();
      const lost = await sync(w);
      expect(lost.code).toBe(1);
      expect(lost.io.stderr).toEqual([copy.sync.offline("buildupstairs.com")]);
      expect(await exists(join(w.root, PENDING))).toBe(true);
      expect(await readFile(join(w.root, PENDING), "utf8")).not.toContain(TOKEN);
      // The server holds D4 already; the files do not know.
      expect(w.server.state().decisions).toHaveLength(4);
      expect(await file(w.root, "decisions.md")).not.toContain("## D4");

      const next = await sync(w);
      expect(next.io.stderr).toEqual([]);
      expect(next.code).toBe(0);
      expect(next.io.stdout).toContain(copy.sync.conflicted(1));
      await settledOnce(w);
    });

    it("(a2) a field misspelt before the next sync stops it too, and the Desk keeps its plan", async () => {
      const w = await renumbering();
      w.server.desk((s) => {
        s.plan?.items.push({ id: "P9", text: "Added on the Desk", done: false });
      });
      w.server.dropAnswerNext();
      expect((await sync(w)).code).toBe(1);
      const held = structuredClone(w.server.state());
      const pushes = w.server.pushes().length;
      const plan = await file(w.root, "plan.md");
      const path = join(w.root, "upstairs/plan.md");
      await writeFile(path, plan.replace("\nitems:\n", "\nitem:\n"));
      for (let i = 0; i < 2; i += 1) {
        const { code, io } = await sync(w);
        expect(code).toBe(1);
        expect([...io.stdout, ...io.stderr].join("\n")).toContain("items is gone");
        expect(await exists(join(w.root, PENDING))).toBe(true);
      }
      expect(w.server.pushes()).toHaveLength(pushes);
      // Spelt right again, the round ends and the Desk's items are all there.
      await writeFile(path, plan);
      expect((await sync(w)).code).toBe(0);
      expect(w.server.state()).toEqual(held);
      expect(await file(w.root, "plan.md")).toContain("Added on the Desk");
    });

    it("(b) the process stopped between the POST and the writes: the next sync finishes it", async () => {
      const w = await renumbering();
      const before = await snapshotTree(w.root);
      // The round as it stood when its POST went out: its pending file, as the process left it.
      const release = w.server.holdNext("POST");
      const running = sync(w);
      await until(() => w.server.requests.filter((r) => r.method === "POST").length > 1);
      const pending = await readFile(join(w.root, PENDING), "utf8");
      release();
      expect((await running).code).toBe(0);
      // The process "stopped": nothing after the POST happened. The server keeps what it took.
      await rm(join(w.root, "upstairs"), { recursive: true });
      await rm(join(w.root, ".upstairs"), { recursive: true });
      for (const [path, text] of Object.entries(before)) {
        if (path.endsWith("/")) await mkdir(join(w.root, path), { recursive: true });
        else await writeFile(join(w.root, path), text);
      }
      await writeFile(join(w.root, PENDING), pending);

      const next = await sync(w);
      expect(next.io.stderr).toEqual([]);
      expect(next.code).toBe(0);
      await settledOnce(w);
    });

    it("(c) the POST never reached the server: the file goes and the change is sent once", async () => {
      const w = await renumbering();
      w.server.offline.push = true;
      const failed = await sync(w);
      expect(failed.io.stderr).toEqual([copy.sync.offline("buildupstairs.com")]);
      expect(await exists(join(w.root, PENDING))).toBe(true);
      expect(w.server.pushes()).toHaveLength(1);
      w.server.offline.push = false;

      const next = await sync(w);
      expect(next.io.stderr).toEqual([]);
      expect(next.code).toBe(0);
      await settledOnce(w);
    });

    it("(d) a pending file that does not read is dropped with one line, and the sync goes on", async () => {
      for (const garbage of ["{not json", '{"version":1,"id":"nope"}\n']) {
        const w = await renumbering();
        await writeFile(join(w.root, PENDING), garbage);
        const { code, io } = await sync(w);
        expect(io.stderr).toEqual([copy.sync.pendingDropped]);
        expect(code).toBe(0);
        await settledOnce(w);
      }
    });

    it("(e) the Desk acted on the card the lost round added: the round is taken, nothing is resent", async () => {
      const w = await world();
      await sync(w);
      const TITLE = "Read the pricing page";
      const desk = await file(w.root, "desk.md");
      await writeFile(
        join(w.root, "upstairs/desk.md"),
        desk.replace(
          "# Desk\n\n",
          `# Desk\n\n## G08 · 2026-11-11 · review\nstatus: open\nsource: test\n\n**${TITLE}**\n\nIt changed this week.\n\n`,
        ),
      );
      w.server.dropAnswerNext();
      expect((await sync(w)).code).toBe(1);
      // The founder marks the new card done on the Desk before the next sync.
      w.server.desk((s) => {
        const card = s.desk.find((c) => c.title === TITLE);
        if (card === undefined) throw new Error("the server lacks the card");
        card.status = "done";
      });

      const next = await sync(w);
      expect(next.io.stderr).toEqual([]);
      expect(next.code).toBe(0);
      expect(w.server.pushes()).toHaveLength(2);
      const cards = w.server.state().desk.filter((c) => c.title === TITLE);
      expect(cards.map((c) => [c.code, c.status])).toEqual([["G08", "done"]]);
      const written = await file(w.root, "desk.md");
      expect(written.match(new RegExp(TITLE, "g"))).toHaveLength(1);
      expect(written).toMatch(/## G08 · 2026-11-11 · review\nstatus: done/);
      expect(await exists(join(w.root, PENDING))).toBe(false);
      await expect(file(w.root, "sync-conflicts.md")).rejects.toThrow();
    });

    it("(f) no additions, and the Desk changed the record since: the resend is a plain conflict", async () => {
      const w = await world();
      await sync(w);
      const juno = await file(w.root, "agents/juno.md");
      await writeFile(
        join(w.root, "upstairs/agents/juno.md"),
        juno.replace(/^goal: .*$/m, "goal: The file's goal"),
      );
      w.server.dropAnswerNext();
      expect((await sync(w)).code).toBe(1);
      w.server.desk((s) => {
        s.agents[0]!.goal = "The Desk's goal";
      });

      const next = await sync(w);
      expect(next.io.stderr).toEqual([]);
      expect(next.code).toBe(0);
      // The round counts as not taken; the normal round meets the Desk's later change: the
      // database wins, the file's value goes to a note, and nothing more is sent.
      expect(w.server.pushes()).toHaveLength(2);
      expect(w.server.state().agents[0]?.goal).toBe("The Desk's goal");
      expect(await file(w.root, "agents/juno.md")).toContain("goal: The Desk's goal");
      const notes = parseConflicts(await file(w.root, "sync-conflicts.md"), "x");
      expect(notes.ok && notes.value).toEqual([
        expect.objectContaining({
          record: "agents/juno.md",
          won: "database",
          lost: expect.stringContaining("The file's goal") as unknown,
        }),
      ]);
      expect(await exists(join(w.root, PENDING))).toBe(false);
    });

    it("(g) .upstairs turns into a link during the POST: one line, no file written, then recovered", async () => {
      const w = await renumbering();
      const before = await file(w.root, "decisions.md");
      const state = join(w.root, ".upstairs");
      const real = join(w.root, ".upstairs-real");
      const release = w.server.holdNext("POST");
      const running = sync(w);
      await until(() => w.server.requests.filter((r) => r.method === "POST").length > 1);
      await rename(state, real);
      symlinkSync(real, state, "dir");
      release();
      const { code, io } = await running;
      expect(code).toBe(1);
      expect(io.stderr).toEqual([copy.sync.stateLinked]);
      // Nothing was written: not the files, not through the link.
      expect(await file(w.root, "decisions.md")).toBe(before);
      expect((await readdir(real)).sort()).toEqual(["base.json", "pending.json", "sync.json"]);
      // The founder puts the folder back; the next sync finishes the round the server took.
      await rm(state);
      await rename(real, state);
      const next = await sync(w);
      expect(next.io.stderr).toEqual([]);
      expect(next.code).toBe(0);
      await settledOnce(w);
    });

    it("(g) a link that appears right before a write into .upstairs is caught, never thrown raw", async () => {
      const w = await renumbering();
      const state = join(w.root, ".upstairs");
      const real = join(w.root, ".upstairs-real");
      let swapped = false;
      const io = makeIo(w.root, {
        env: { XDG_CONFIG_HOME: w.config },
        fetch: w.server.fetch,
        // The round reads its clock after its own check of .upstairs and before its first
        // write there, the pending file: the folder is swapped for a link at that moment.
        now: () => {
          if (!swapped && w.server.requests.length > 1) {
            swapped = true;
            renameSync(state, real);
            symlinkSync(real, state, "dir");
          }
          return NOW;
        },
      });
      const code = await run(["sync"], io);
      expect(code).toBe(1);
      expect(io.stderr).toEqual([copy.sync.stateLinked]);
      expect(w.server.pushes()).toHaveLength(1);
      expect((await readdir(real)).sort()).toEqual(["base.json", "sync.json"]);
    });

    it("(h) a base.json that is a link is never read, and the sync replaces the link with a file", async () => {
      const w = await world();
      await sync(w);
      const outside = join(await dir(), "base.json");
      const text = await readFile(join(w.root, ".upstairs/base.json"), "utf8");
      await writeFile(outside, text);
      await rm(join(w.root, ".upstairs/base.json"));
      symlinkSync(outside, join(w.root, ".upstairs/base.json"));
      const { code, io } = await sync(w);
      expect(io.stderr).toEqual([]);
      expect(code).toBe(0);
      // Read as no base: a first sync on this machine, which finds both sides alike.
      expect(io.stdout).toEqual([copy.sync.inStep]);
      expect((await lstat(join(w.root, ".upstairs/base.json"))).isFile()).toBe(true);
      expect(await readFile(outside, "utf8")).toBe(text);
    });

    it("(i) a pending.json that is a link is never read: dropped with one line, its target untouched", async () => {
      const w = await renumbering();
      w.server.dropAnswerNext();
      await sync(w);
      // A valid pending round, moved out of the folder and linked back in.
      const outside = join(await dir(), "pending.json");
      await rename(join(w.root, PENDING), outside);
      const text = await readFile(outside, "utf8");
      symlinkSync(outside, join(w.root, PENDING));
      const { io } = await sync(w);
      expect(io.stderr[0]).toBe(copy.sync.pendingDropped);
      expect(await readFile(outside, "utf8")).toBe(text);
      expect(await lstat(join(w.root, PENDING)).catch(() => undefined)).toBeUndefined();
    });

    it("(j) a Desk decision with the same text as a lost one is no proof: nothing is lost or doubled", async () => {
      const w = await world();
      await sync(w);
      const log = await file(w.root, "decisions.md");
      await writeFile(
        join(w.root, "upstairs/decisions.md"),
        `${log.trimEnd()}\n\n## D3 · 2026-11-11 · founder\nsource: test\n\nShared text.\n\n## D4 · 2026-11-11 · founder\nsource: test\n\nOnly in the files.\n`,
      );
      // The POST never reaches the server; the Desk then adds its own D3 with the same words.
      w.server.offline.push = true;
      expect((await sync(w)).code).toBe(1);
      w.server.offline.push = false;
      w.server.desk((s) => {
        s.decisions.push({
          id: "D3",
          date: "2026-11-10",
          origin: "founder",
          source: "desk",
          text: "Shared text.",
        });
      });

      const next = await sync(w);
      expect(next.io.stderr).toEqual([]);
      expect(next.code).toBe(0);
      const decisions = w.server.state().decisions;
      const byId = [...decisions].sort((x, y) => Number(x.id.slice(1)) - Number(y.id.slice(1)));
      expect(byId.map((d) => [d.id, d.source, d.text])).toEqual([
        ["D1", expect.any(String), expect.any(String)],
        ["D2", expect.any(String), expect.any(String)],
        ["D3", "desk", "Shared text."],
        // The file's D4 was free and keeps its number; its D3 takes the next free one.
        ["D4", "test", "Only in the files."],
        ["D5", "test", "Shared text."],
      ]);
      const written = await file(w.root, "decisions.md");
      expect(written.match(/Only in the files\./g)).toHaveLength(1);
      expect(written).toMatch(/## D4 · 2026-11-11 · founder\nsource: test\n\nOnly in the files\./);
      expect(written).toMatch(/## D5 · 2026-11-11 · founder\nsource: test\n\nShared text\./);
      const notes = parseConflicts(await file(w.root, "sync-conflicts.md"), "x");
      expect(notes.ok && notes.value.map((n) => n.message)).toEqual([
        "D3 from your files is now D5, because your Desk already holds that number.",
      ]);
      expect(await exists(join(w.root, PENDING))).toBe(false);
      const again = await sync(w);
      expect(again.io.stdout).toEqual([copy.sync.inStep]);
    });

    it("(j) another device's identical D3 is no proof either: the round needs every added decision", async () => {
      const w = await world();
      await sync(w);
      const D3 = {
        date: "2026-11-11",
        origin: "founder" as const,
        source: "test",
        text: "Shared text.",
      };
      const log = await file(w.root, "decisions.md");
      await writeFile(
        join(w.root, "upstairs/decisions.md"),
        `${log.trimEnd()}\n\n## D3 · ${D3.date} · ${D3.origin}\nsource: ${D3.source}\n\n${D3.text}\n\n## D4 · 2026-11-11 · founder\nsource: test\n\nOnly in the files.\n`,
      );
      // The POST never reaches the server; another device then sends the very same D3, not D4.
      w.server.offline.push = true;
      expect((await sync(w)).code).toBe(1);
      w.server.offline.push = false;
      w.server.desk((s) => {
        s.decisions.push({ id: "D3", ...D3 });
      });
      const before = await file(w.root, "decisions.md");

      const next = await sync(w);
      expect(next.io.stderr).toEqual([]);
      expect(next.code).toBe(0);
      // D4 is sent once; D3 was alike on both sides; nothing left the files and no note.
      expect(w.server.pushes()).toHaveLength(2);
      const decisions = w.server.state().decisions;
      expect(decisions.map((d) => d.id)).toEqual(["D1", "D2", "D3", "D4"]);
      expect(decisions.filter((d) => d.text === "Only in the files.").map((d) => d.id)).toEqual([
        "D4",
      ]);
      expect(await file(w.root, "decisions.md")).toBe(before);
      await expect(file(w.root, "sync-conflicts.md")).rejects.toThrow();
      expect(await exists(join(w.root, PENDING))).toBe(false);
      expect((await sync(w)).io.stdout).toEqual([copy.sync.inStep]);
    });

    it("(k) a report the round sent and the founder discarded since leaves the files with a note", async () => {
      const w = await world();
      await sync(w);
      await writeFile(
        join(w.root, "upstairs/memory/ops.md"),
        "---\ntitle: Operations\nupdated: 2026-11-11\n---\nInvoices go out on the first.\n",
      );
      const log = await file(w.root, "decisions.md");
      await writeFile(
        join(w.root, "upstairs/decisions.md"),
        `${log.trimEnd()}\n\n## D3 · 2026-11-11 · founder\nsource: test\n\n${FILE_DECISION}\n`,
      );
      w.server.dropAnswerNext();
      expect((await sync(w)).code).toBe(1);
      const discarded = await w.server.fetch(`${ORIGIN}/api/sync/settle`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ op: "discard", decision: 3, text: FILE_DECISION }),
      });
      expect(discarded.status).toBe(200);

      const next = await sync(w);
      expect([next.code, next.io.stderr]).toEqual([0, []]);
      expect(w.server.pushes()).toHaveLength(2);
      expect(await file(w.root, "decisions.md")).not.toContain(FILE_DECISION);
      expect(await file(w.root, "memory/ops.md")).toContain("Invoices go out on the first.");
      const notes = parseConflicts(await file(w.root, "sync-conflicts.md"), "x");
      expect(notes.ok && notes.value).toEqual([
        expect.objectContaining({
          record: "decisions.md D3",
          won: "database",
          lost: expect.stringContaining(FILE_DECISION) as unknown,
        }),
      ]);
    });

    it("(k2) a topic that is not there is sent again: it may never have arrived", async () => {
      const w = await world();
      await sync(w);
      await writeFile(
        join(w.root, "upstairs/memory/ops.md"),
        "---\ntitle: Operations\nupdated: 2026-11-11\n---\nInvoices go out on the first.\n",
      );
      const log = await file(w.root, "decisions.md");
      await writeFile(
        join(w.root, "upstairs/decisions.md"),
        `${log.trimEnd()}\n\n## D3 · 2026-11-11 · founder\nsource: test\n\n${FILE_DECISION}\n`,
      );
      w.server.dropAnswerNext();
      expect((await sync(w)).code).toBe(1);
      // The Desk removes the new topic before the next sync.
      w.server.desk((s) => {
        s.memory = s.memory.filter((m) => m.slug !== "ops");
      });

      const next = await sync(w);
      expect(next.io.stderr).toEqual([]);
      expect(next.code).toBe(0);
      expect(w.server.state().decisions.filter((d) => d.text === FILE_DECISION)).toHaveLength(1);
      expect(await file(w.root, "memory/ops.md")).toContain("Invoices go out on the first.");
      expect(w.server.state().memory.map((m) => m.slug)).toContain("ops");
      expect(await exists(join(w.root, "upstairs/sync-conflicts.md"))).toBe(false);
    });

    it("(l) a 500 after the commit keeps the pending round: nothing is sent twice", async () => {
      const w = await renumbering();
      w.server.failAfterApplyNext();
      const failed = await sync(w);
      expect(failed.code).toBe(1);
      expect(await exists(join(w.root, PENDING))).toBe(true);
      const next = await sync(w);
      expect(next.io.stderr).toEqual([]);
      expect(next.code).toBe(0);
      await settledOnce(w);
    });

    // A round that renumbered one entry of every kind, sent again because one of its changes no
    // longer stands on the server: what the server holds under the new numbers is not sent twice.
    describe("sent again after it renumbered one entry of every kind", () => {
      const VOICE = "voice: Plain, warm, short sentences";
      const texts = {
        decision: "Mine: we answer within a day.",
        idea: "Mine: a podcast for studios.",
        card: "Mine: read the draft.",
        run: "Mine: wrote the article.",
        plan_item: "Mine: ship the calculator",
      };

      async function everyKind(): Promise<World> {
        const w = await world();
        await sync(w);
        w.server.desk((s) => {
          const at = { date: "2026-11-10" };
          s.decisions.push({ ...at, id: "D3", origin: "founder", source: "desk", text: "Theirs." });
          s.parked.push({
            ...at,
            ...{ id: "I2", status: "open", plan_week: "2026-11-09", reason: "later" },
            text: "Theirs.",
          });
          s.desk.unshift({
            ...at,
            ...{ code: "G08", kind: "review", status: "open", source: "desk", title: "Theirs" },
            text: "Theirs.",
          });
          s.runs.push({
            ...at,
            ...{ id: "A1", status: "done", source: "desk", task: "Theirs", text: "Theirs." },
          });
          s.plan?.items.push({ id: "P3", text: "Theirs", done: false });
        });
        const change = async (name: string, edit: (text: string) => string): Promise<void> => {
          const old = await file(w.root, name).catch(() => "# Runs\n");
          await writeFile(join(w.root, "upstairs", name), edit(old));
        };
        const add = (entry: string) => (text: string) => `${text.trimEnd()}\n\n${entry}\n`;
        await change(
          "decisions.md",
          add(
            `## D3 · 2026-11-11 · rule\nsource: CLAUDE.md\nconfirmed: founder\n\n${texts.decision}`,
          ),
        );
        await change(
          "parked.md",
          add(`## I2 · 2026-11-11 · open\nplan_week: 2026-11-09\nreason: later\n\n${texts.idea}`),
        );
        await change(
          "desk.md",
          add(
            `## G08 · 2026-11-11 · review\nstatus: open\nplan_item: P3\nsource: codex\n\n**Mine**\n\n${texts.card}`,
          ),
        );
        await change(
          "runs.md",
          add(
            `## A1 · 2026-11-11 · done\nplan_item: P3\nsource: codex\ntask: Mine\n\n${texts.run}`,
          ),
        );
        await change("plan.md", (t) =>
          t
            .replace(/( {4}text: Call five trial users\n {4}done: )true\n/, "$1false\n")
            .replace(
              /\n---\n(?!week)/,
              `\n  - id: P3\n    text: "${texts.plan_item}"\n    tool: codex\n    done: false\n---\n`,
            ),
        );
        await change("company.md", (t) => t.replace(VOICE, "voice: Kind"));
        return w;
      }

      /** How often the state holds each of the texts, and the plan item the card and run name. */
      function mine(s: SyncedState) {
        const count = (list: { text: string }[], text: string): number =>
          list.filter((e) => e.text.startsWith(text)).length;
        const item = s.plan?.items.find((i) => i.text === texts.plan_item)?.id;
        return {
          counts: [
            count(s.decisions, texts.decision),
            count(s.parked, texts.idea),
            count(s.desk, texts.card),
            count(s.runs, texts.run),
            count(s.plan?.items ?? [], texts.plan_item),
          ],
          linked: [
            s.desk.find((c) => c.text.startsWith(texts.card))?.plan_item === item,
            s.runs.find((r) => r.text.startsWith(texts.run))?.plan_item === item,
          ],
        };
      }
      const ONCE = { counts: [1, 1, 1, 1, 1], linked: [true, true] };

      async function once(w: World): Promise<void> {
        const end = await sync(w);
        expect(end.code, end.io.stderr.join("\n")).toBe(0);
        const server = w.server.state();
        expect(mine(server)).toEqual(ONCE);
        for (const [name, list] of [
          ["decisions.md", server.decisions],
          ["parked.md", server.parked],
          ["runs.md", server.runs],
        ] as const) {
          const text = await file(w.root, name);
          for (const e of list) expect(text.split(e.text).length, `${name} ${e.id}`).toBe(2);
        }
        expect(await file(w.root, "plan.md")).toMatch(/calculator"?\n {4}tool: codex\n/);
        expect((await base(w.root)).state.decisions).toEqual(server.decisions);
        expect(await exists(join(w.root, PENDING))).toBe(false);
        const pushes = w.server.pushes().length;
        const again = await sync(w);
        expect(again.io.stdout).toEqual([copy.sync.inStep]);
        expect(w.server.pushes()).toHaveLength(pushes);
      }
      const lose = async (w: World): Promise<void> => {
        w.server.dropAnswerNext();
        expect((await sync(w)).code).toBe(1);
        expect(mine(w.server.state())).toEqual(ONCE);
      };
      const voice = (w: World, words: string): void =>
        w.server.desk((s) => s.company && (s.company.voice = words));

      it("the Desk changed the company's voice since", async () => {
        const w = await everyKind();
        await lose(w);
        voice(w, "The Desk's own");
        await once(w);
        expect(w.server.state().company?.voice).toBe("The Desk's own");
        const notes = parseConflicts(await file(w.root, "sync-conflicts.md"), "x");
        const seen = (notes.ok ? notes.value : []).map((n) => n.record);
        expect(seen).toHaveLength(new Set(seen).size);
        expect(seen).toContain("decisions.md D3");
      });

      it("the Desk changed the item P2 back since", async () => {
        const w = await everyKind();
        await lose(w);
        w.server.desk((s) => {
          for (const i of s.plan?.items ?? []) if (i.id === "P2") i.done = true;
        });
        await once(w);
      });

      it("another computer deleted the run since: it comes back once, and nothing doubles", async () => {
        const w = await everyKind();
        await lose(w);
        w.server.desk((s) => {
          s.runs = s.runs.filter((r) => r.text !== texts.run);
        });
        await once(w);
      });

      it("two answers were lost in a row, each with a change on the Desk after it", async () => {
        const w = await everyKind();
        await lose(w);
        voice(w, "First");
        const log = await file(w.root, "memory/customers.md");
        await writeFile(join(w.root, "upstairs/memory/customers.md"), `${log.trimEnd()}\nNew.\n`);
        await lose(w);
        w.server.desk((s) => {
          s.memory = s.memory.map((m) => ({ ...m, title: "Clients" }));
        });
        voice(w, "Second");
        await once(w);
        const facts = w.server.state().memory.find((m) => m.slug === "customers")?.facts ?? "";
        expect(facts.split("New.")).toHaveLength(2);
      });

      it("the files gained entries since, one under a number the round had given", async () => {
        const w = await everyKind();
        await lose(w);
        voice(w, "The Desk's own");
        const log = await file(w.root, "decisions.md");
        await writeFile(
          join(w.root, "upstairs/decisions.md"),
          `${log.trimEnd()}\n\n## D4 · 2026-11-12 · founder\nsource: codex\n\nLater.\n`,
        );
        await once(w);
        const decisions = w.server.state().decisions;
        expect(decisions.filter((d) => d.text === "Later.").map((d) => d.id)).toEqual(["D5"]);
      });

      it("nothing of the round arrived: all of it is sent, once", async () => {
        const w = await everyKind();
        w.server.offline.push = true;
        expect((await sync(w)).code).toBe(1);
        w.server.offline.push = false;
        voice(w, "The Desk's own");
        w.server.desk((s) => {
          const at = { date: "2026-11-12", source: "desk" };
          s.decisions.push({ ...at, id: "D4", origin: "founder", text: "Theirs too." });
        });
        await once(w);
      });

      it("a report of the round got its yes since: it leaves the files with a note, and asks no more", async () => {
        const w = await everyKind();
        const log = await file(w.root, "decisions.md");
        await writeFile(
          join(w.root, "upstairs/decisions.md"),
          `${log.trimEnd()}\n\n## D4 · 2027-01-05 · founder\nsource: codex\n\nA report.\n`,
        );
        await lose(w);
        const sent = w.server.state().decisions.find((d) => d.text === "A report.");
        const yes = await w.server.fetch(`${ORIGIN}/api/sync/settle`, {
          method: "POST",
          headers: { authorization: `Bearer ${TOKEN}` },
          body: JSON.stringify({
            op: "confirm",
            decision: Number(sent?.id.slice(1)),
            text: "A report.",
          }),
        });
        expect(yes.status).toBe(200);
        voice(w, "The Desk's own");
        await once(w);
        const reports = w.server.state().decisions.filter((d) => d.text === "A report.");
        expect(reports.map((d) => d.source)).toEqual([`upstairs desk ${sent?.id ?? ""}`]);
      });
    });

    it("(m) a refusal before the commit drops the pending round", async () => {
      const w = await renumbering();
      w.server.answerNext("POST", 422, { error: "bad_change", detail: "upstairs/decisions.md" });
      expect((await sync(w)).code).toBe(1);
      expect(await exists(join(w.root, PENDING))).toBe(false);
    });

    it("(n) a recovered round that meets a broken file says the Desk has it, and keeps it", async () => {
      const w = await renumbering();
      w.server.dropAnswerNext();
      expect((await sync(w)).code).toBe(1);
      const parked = await file(w.root, "parked.md");
      await writeFile(join(w.root, "upstairs/parked.md"), "## I1 · not a date · open\n");
      const broken = await sync(w);
      expect(broken.code).toBe(1);
      expect(broken.io.stderr[0]).toBe(copy.sync.issuesAfter(1));
      expect(await exists(join(w.root, PENDING))).toBe(true);
      await writeFile(join(w.root, "upstairs/parked.md"), parked);
      const next = await sync(w);
      expect(next.io.stderr).toEqual([]);
      await settledOnce(w);
    });

    it("(o) a recovered round, then a normal round that fails: says what the recovery wrote", async () => {
      const w = await renumbering();
      w.server.dropAnswerNext();
      expect((await sync(w)).code).toBe(1);
      // A new fact for the normal round to send, which then finds the network gone.
      const facts = await file(w.root, "memory/customers.md");
      await writeFile(
        join(w.root, "upstairs/memory/customers.md"),
        `${facts.trimEnd()}\n- Later fact.\n`,
      );
      w.server.offline.push = true;
      const { code, io } = await sync(w);
      expect(code).toBe(1);
      // The recovered round's result first, then the failure, never a bare "files are unchanged".
      expect(io.stdout[0]).toMatch(/^upstairs finished your last sync/);
      expect(io.stdout).toContain(copy.sync.conflicted(1));
      expect(io.stderr).toEqual([copy.sync.restStopped, copy.sync.offline("buildupstairs.com")]);
      expect(await file(w.root, "decisions.md")).toContain("## D4 · 2026-11-11 · founder");
      expect(
        failureLine({
          kind: "partial",
          done: { kind: "synced", sent: 1, received: 1, notes: 1, generatedStale: false },
          failure: { kind: "offline", host: "h" },
        }),
      ).toBe(copy.sync.partial(copy.sync.offline("h")));
    });

    it("(d) a pending file of another company is dropped the same way", async () => {
      const w = await renumbering();
      w.server.dropAnswerNext();
      await sync(w);
      const path = join(w.root, PENDING);
      const pending = await readFile(path, "utf8");
      await writeFile(path, pending.replace(COMPANY, "11111111-2222-4333-8444-555555555555"));
      const { code, io } = await sync(w);
      expect(io.stderr).toEqual([copy.sync.pendingDropped]);
      expect(code).toBe(0);
      expect(await exists(path)).toBe(false);
    });
  });

  it("a card removed from desk.md is dismissed on both sides at once, with a note, and stays so", async () => {
    const w = await world();
    await sync(w);
    const desk = await file(w.root, "desk.md");
    const start = desk.indexOf("## G07");
    const end = desk.indexOf("## P12");
    await writeFile(join(w.root, "upstairs/desk.md"), desk.slice(0, start) + desk.slice(end));
    const { code, io } = await sync(w);
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(w.server.state().desk.map((c) => [c.code, c.status])).toEqual([
      ["G07", "dismissed"],
      ["P12", "open"],
    ]);
    expect(await file(w.root, "desk.md")).toMatch(
      /## G07 · 2026-11-07 · review\nstatus: dismissed/,
    );
    const notes = parseConflicts(await file(w.root, "sync-conflicts.md"), "x");
    expect(notes.ok && notes.value.map((n) => [n.record, n.won])).toEqual([
      ["desk.md G07", "files"],
    ]);
    const again = await sync(w);
    expect(again.io.stdout).toEqual([copy.sync.inStep]);
  });

  it("a decision edited on a machine with no base sends no new decision: one note (principle 4)", async () => {
    const w = await world();
    await sync(w);
    // This machine's sync state is gone (a fresh clone); its files edit an existing decision.
    await rm(join(w.root, ".upstairs"), { recursive: true });
    const log = await file(w.root, "decisions.md");
    const edited = log.replace(
      "weil Suchanfragen schneller Antworten bringen.",
      "weil Suchanfragen schneller Antworten bringen. (edited)",
    );
    expect(edited).not.toBe(log);
    await writeFile(join(w.root, "upstairs/decisions.md"), edited);
    const { code, io } = await sync(w);
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(w.server.pushes()).toHaveLength(1);
    expect(w.server.state().decisions.map((d) => d.id)).toEqual(["D1", "D2"]);
    expect(await file(w.root, "decisions.md")).toBe(log);
    const notes = parseConflicts(await file(w.root, "sync-conflicts.md"), "x");
    expect(notes.ok && notes.value.map((n) => [n.record, n.won])).toEqual([
      ["decisions.md D2", "database"],
    ]);
  });

  it("writes a conflict's note and says so", async () => {
    const w = await world();
    await sync(w);
    w.server.desk((s) => {
      s.company!.voice = "Plain and kind";
    });
    const company = await file(w.root, "company.md");
    await writeFile(
      join(w.root, "upstairs/company.md"),
      company.replace("voice: Plain, warm, short sentences", "voice: Loud"),
    );

    const { code, io } = await sync(w);
    expect(code).toBe(0);
    expect(io.stdout.slice(0, 3)).toEqual([
      "Synced: 0 changes sent, 1 received.",
      "1 change conflicted. Read upstairs/sync-conflicts.md to see which version upstairs kept for each one.",
      copy.team.wrote("AGENTS.md"),
    ]);
    expect(await file(w.root, "company.md")).toContain("voice: Plain and kind");
    const notes = parseConflicts(await file(w.root, "sync-conflicts.md"), "x");
    expect(notes.ok && notes.value).toEqual([
      expect.objectContaining({
        date: "2026-11-11",
        record: "company.md",
        won: "database",
        lost: "Loud",
      }),
    ]);
    const saved = parseSyncFile(await readFile(join(w.root, ".upstairs/sync.json"), "utf8"));
    expect(saved.ok && saved.value.notes).toBe(1);
  });

  it("stops after three stale rounds with a line to run sync again, and writes nothing", async () => {
    const w = await world();
    await sync(w);
    const facts = await file(w.root, "memory/customers.md");
    await writeFile(join(w.root, "upstairs/memory/customers.md"), `${facts}- New fact.\n`);
    const before = await snapshotTree(w.root);
    w.server.staleNext(3);
    const { code, io } = await sync(w);
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.sync.stale]);
    expect(io.stderr[0]).toContain("npx upstairs sync again");
    expect(w.server.requests.filter((r) => r.method === "POST")).toHaveLength(4);
    expect(await snapshotTree(w.root)).toEqual(before);
    // A stale round starts again at once: the Desk moved, it is not busy.
    expect(io.slept).toEqual([]);
  });

  it("goes on when a round was stale once", async () => {
    const w = await world();
    await sync(w);
    const facts = await file(w.root, "memory/customers.md");
    await writeFile(join(w.root, "upstairs/memory/customers.md"), `${facts}- New fact.\n`);
    w.server.staleNext(1);
    const { code } = await sync(w);
    expect(code).toBe(0);
    expect(w.server.state().memory[0]?.facts).toContain("New fact.");
  });

  it("offline, leaves the files and the base untouched", async () => {
    const w = await world();
    await sync(w);
    w.server.desk((s) => {
      s.agents[0]!.goal = "Offline goal";
    });
    const facts = await file(w.root, "memory/customers.md");
    await writeFile(join(w.root, "upstairs/memory/customers.md"), `${facts}- New fact.\n`);
    const before = await snapshotTree(w.root);
    for (const way of ["get", "push"] as const) {
      w.server.offline.get = way === "get";
      w.server.offline.push = way === "push";
      const { code, io } = await sync(w);
      expect(code).toBe(1);
      expect(io.stderr).toEqual([copy.sync.offline("buildupstairs.com")]);
      // A POST with no answer keeps its pending round beside the base, for the next sync.
      const tree = await snapshotTree(w.root);
      expect(".upstairs/pending.json" in tree).toBe(way === "push");
      delete tree[".upstairs/pending.json"];
      expect(tree).toEqual(before);
    }
  });

  it("writes back a missing company.md and sends no removal", async () => {
    const w = await world();
    await sync(w);
    const company = await file(w.root, "company.md");
    await rm(join(w.root, "upstairs/company.md"));
    const { code, io } = await sync(w);
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(w.server.requests.filter((r) => r.method === "POST")).toHaveLength(1);
    expect(await file(w.root, "company.md")).toBe(company);
  });

  it("writes back a missing plan.md and sends nothing", async () => {
    const w = await world();
    await sync(w);
    const plan = await file(w.root, "plan.md");
    await rm(join(w.root, "upstairs/plan.md"));
    const { code, io } = await sync(w);
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    // The import was the only push: a missing plan.md is no removal.
    expect(w.server.requests.filter((r) => r.method === "POST")).toHaveLength(1);
    expect(await file(w.root, "plan.md")).toBe(plan);
  });

  it("writes back a broken company.md, with its text in a note", async () => {
    const w = await world();
    await sync(w);
    await writeFile(join(w.root, "upstairs/company.md"), "---\nname: [broken\n---\nMy notes.\n");
    const { code } = await sync(w);
    expect(code).toBe(0);
    expect(w.server.requests.filter((r) => r.method === "POST")).toHaveLength(1);
    expect(await file(w.root, "company.md")).toContain("name: Lumen");
    const notes = parseConflicts(await file(w.root, "sync-conflicts.md"), "x");
    expect(notes.ok && notes.value).toEqual([
      expect.objectContaining({
        record: "company.md",
        won: "database",
        lost: "---\nname: [broken\n---\nMy notes.\n",
      }),
    ]);
  });

  it("writes plan.md whole when the Desk moved to a new week", async () => {
    const w = await world();
    await sync(w);
    w.server.desk((s) => {
      s.plan = {
        week_start: "2026-11-16",
        small_minutes: 30,
        items: [{ id: "P1", text: "Ship the yearly plan", done: false }],
        notes: "",
      };
    });
    const { code } = await sync(w);
    expect(code).toBe(0);
    const plan = await file(w.root, "plan.md");
    expect(plan).toContain("week_start: 2026-11-16");
    expect(plan).toContain("Ship the yearly plan");
    expect(plan).not.toContain("Call five trial users");
  });

  it("refuses a folder with a broken file other than company.md and plan.md, and sends nothing", async () => {
    const w = await world();
    await sync(w);
    await writeFile(join(w.root, "upstairs/agents/juno.md"), "---\nrole: [\n---\n");
    const { code, io } = await sync(w);
    expect(code).toBe(1);
    expect(io.stderr[0]).toBe(copy.sync.issues);
    expect(io.stderr.join("\n")).toContain("upstairs/agents/juno.md");
    expect(w.server.requests.filter((r) => r.method === "POST")).toHaveLength(1);
    expect(w.server.state().agents).toHaveLength(1);
  });
});

describe("a week started with `upstairs week new`", () => {
  const FRIDAY = new Date("2026-11-13T11:00:00Z");
  const WEEK = "2026-11-16";

  /** A command on the Friday of Lumen's week, signed in, with the answers at its questions. */
  async function onFriday(
    w: World,
    args: string[],
    typed: MakeIoOptions["typed"] = [],
  ): Promise<{ code: number; io: TestIo }> {
    const env = { XDG_CONFIG_HOME: w.config };
    const io = makeIo(w.root, { env, fetch: w.server.fetch, now: () => FRIDAY, typed });
    return { code: await run(args, io), io };
  }
  /** I1 goes in, the goal stays, one priority. */
  const ANSWERS = ["y", "", ["Ship the yearly plan"], "y"];
  const ids = (w: World): string[] => (w.server.state().plan?.items ?? []).map((i) => i.id);

  it("goes to the Desk as a plan of its own, and the old week stays there as it was", async () => {
    const w = await world();
    await sync(w);
    const { code, io } = await onFriday(w, ["week", "new"], ANSWERS);
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(io.stdout[0]).toBe(copy.week.syncing);
    expect(io.stdout).toContain(copy.week.syncs);
    expect(io.stdout.at(-1)).toBe(copy.week.synced);
    expect(io.stdout).not.toContain(copy.desk.undoHint);
    // Where the old plan is kept is said once.
    expect(io.stdout.filter((line) => line.includes("weeks/"))).toHaveLength(1);

    // Each record of the new week is an addition under that week; nothing names the old one.
    const push = w.server.pushes().at(-1) as { changes: { key: string; before?: unknown }[] };
    expect(push.changes.map((c) => [c.key, "before" in c])).toEqual([
      [`plan.md ${WEEK}`, false],
      [`plan.md ${WEEK} P1`, false],
      [`plan.md ${WEEK} P3`, false],
      [`plan.md ${WEEK} P4`, false],
      ["parked.md I1", true],
    ]);
    expect(w.server.state().plan?.week_start).toBe(WEEK);
    expect(w.server.state().parked.map((i) => i.status)).toEqual(["done"]);
    // The week files are this folder's own: no request holds one.
    expect(JSON.stringify(w.server.requests)).not.toContain("weeks/");

    // The next sync has nothing to send and leaves the kept week alone.
    const files = await snapshotTree(join(w.root, "upstairs"));
    const pushes = w.server.pushes().length;
    expect((await sync(w)).code).toBe(0);
    expect(w.server.pushes()).toHaveLength(pushes);
    expect(await snapshotTree(join(w.root, "upstairs"))).toEqual(files);
  });

  it("is not taken back by desk undo once it is on the Desk", async () => {
    const w = await world();
    await sync(w);
    await onFriday(w, ["week", "new"], ANSWERS);
    const before = await snapshotTree(w.root);
    const { code, io } = await onFriday(w, ["desk", "undo"]);
    expect([code, io.stderr]).toEqual([1, [copy.week.onDesk(WEEK)]]);
    expect(await snapshotTree(w.root)).toEqual(before);
  });

  /** onFriday with something that happens at question `at`, or a server that answers `gets` GETs. */
  async function weekNew(
    w: World,
    opts: { at?: [number, () => Promise<void> | void]; gets?: number },
  ): Promise<{ code: number; io: TestIo }> {
    let gets = opts.gets ?? Infinity;
    const io = makeIo(w.root, {
      env: { XDG_CONFIG_HOME: w.config },
      now: () => FRIDAY,
      typed: ANSWERS,
      beforeTyped: async (at) => {
        if (at === opts.at?.[0]) await opts.at[1]();
      },
      fetch: (input, init) => {
        if ((init?.method ?? "GET") === "GET" && gets-- <= 0) throw new TypeError("fetch failed");
        return w.server.fetch(input, init);
      },
    });
    return { code: await run(["week", "new"], io), io };
  }
  /** What the founder did on the Desk and this folder has not seen. */
  const editDesk = (w: World): void =>
    w.server.desk((s) => {
      const plan = s.plan;
      if (plan === undefined) throw new Error("no plan");
      plan.quarter_goal = "40 customers";
      plan.notes = "From the Desk.\n";
      plan.items[0]!.done = true;
      plan.items.push({ id: "P3", text: "Added on the Desk", done: false });
    });

  it("starts from the Desk's plan: its goal, notes, ticks and items", async () => {
    const w = await world();
    await sync(w);
    editDesk(w);
    const { code, io } = await weekNew(w, {});
    expect([code, io.stderr]).toEqual([0, []]);
    expect(w.server.state().plan).toMatchObject({
      week_start: WEEK,
      quarter_goal: "40 customers",
      notes: "From the Desk.\n",
    });
    expect(ids(w)).toEqual(["P3", "P4", "P5"]);
    expect(await file(w.root, "weeks/2026-11-09.md")).toContain("Added on the Desk");
  });

  it("starts no week over an edit on the Desk made while it asks", async () => {
    const w = await world();
    await sync(w);
    const { code, io } = await weekNew(w, { at: [2, () => editDesk(w)] });
    expect([code, io.stderr]).toEqual([1, [copy.week.changedMeanwhile]]);
    expect(w.server.state().plan?.week_start).toBe("2026-11-09");
    const plan = await file(w.root, "plan.md");
    expect(plan).toContain("week_start: 2026-11-09");
    // The founder's next run starts from it.
    expect(plan).toContain("Added on the Desk");
    expect(await snapshotTree(join(w.root, "upstairs"))).not.toHaveProperty("weeks/");
  });

  it("does nothing offline, before the first question and after the yes", async () => {
    const w = await world();
    await sync(w);
    const files = await snapshotTree(w.root);
    const before = await weekNew(w, { gets: 0 });
    expect([before.code, before.io.asked]).toEqual([1, []]);
    expect(before.io.stderr).toEqual([copy.sync.offline(new URL(ORIGIN).host), copy.week.noSync]);
    const after = await weekNew(w, { gets: 1 });
    expect([after.code, after.io.asked.length]).toEqual([1, 4]);
    expect(after.io.stderr.at(-1)).toBe(copy.week.noSync);
    const now = await snapshotTree(w.root);
    // The first sync may note its time in .upstairs/; the company's files are as they were.
    for (const name of Object.keys(now).filter((n) => !n.startsWith(".upstairs/"))) {
      expect(now[name]).toBe(files[name]);
    }
    expect(w.server.state().plan?.week_start).toBe("2026-11-09");
  });

  it("is taken back while its own sync has not gone through, and the Desk never sees it", async () => {
    const w = await world();
    await sync(w);
    const files = await snapshotTree(join(w.root, "upstairs"));
    const { code, io } = await weekNew(w, { gets: 2 });
    expect(code).toBe(0);
    expect(io.stdout.at(-1)).toBe(copy.desk.undoHint);
    expect((await onFriday(w, ["desk", "undo"])).code).toBe(0);
    expect(await snapshotTree(join(w.root, "upstairs"))).toEqual(files);
    expect(w.server.state().plan?.week_start).toBe("2026-11-09");
    expect(w.server.pushes()).toHaveLength(1);
  });

  it("signed out it stays local, says so, and the next sync notes what the Desk changed", async () => {
    const w = await world();
    await sync(w);
    editDesk(w);
    const env = { XDG_CONFIG_HOME: await dir() };
    const io = makeIo(w.root, { env, now: () => FRIDAY, typed: ANSWERS });
    expect(await run(["week", "new"], io)).toBe(0);
    expect(io.stdout[0]).toBe(copy.week.signedOut);
    expect((await sync(w)).code).toBe(0);
    const notes = await file(w.root, "sync-conflicts.md");
    expect(notes).toContain("Added on the Desk");
    expect(notes).toContain("40 customers");
  });

  it.each([
    ["before the questions", 0],
    ["during the questions", 1],
  ])("goes on locally when sync closed %s", async (_when, opened) => {
    const w = await world();
    await sync(w);
    const synced = await snapshotTree(join(w.root, "upstairs"));
    const held = w.server.state();
    // The account's plan no longer includes sync: every request is refused from here on.
    let open = opened;
    const io = makeIo(w.root, {
      env: { XDG_CONFIG_HOME: w.config },
      now: () => FRIDAY,
      typed: ANSWERS,
      fetch: async (input, init) =>
        open-- > 0
          ? w.server.fetch(input, init)
          : new Response(JSON.stringify({ error: "not_open" }), {
              status: 403,
              headers: { "content-type": "application/json" },
            }),
    });
    expect(await run(["week", "new"], io)).toBe(0);
    expect(io.stdout.filter((line) => line === copy.week.notOpen)).toHaveLength(1);
    expect(io.stdout.includes(copy.week.syncs)).toBe(opened === 1);
    expect(io.stdout.at(-1)).toBe(copy.desk.undoHint);
    // The sync after the write says once that the change stays here.
    expect(io.stderr).toEqual([copy.sync.afterWriteFailed(copy.sync.notOpen)]);
    expect(await file(w.root, "plan.md")).toContain(`week_start: ${WEEK}`);
    expect(w.server.state()).toEqual(held);

    expect((await onFriday(w, ["desk", "undo"])).code).toBe(0);
    expect(await snapshotTree(join(w.root, "upstairs"))).toEqual(synced);
  });

  it("in a folder that never synced, a signed-in device names the sync", async () => {
    const w = await world();
    const { code, io } = await onFriday(w, ["week", "new"], ANSWERS);
    expect([code, io.stdout[0]]).toEqual([0, copy.week.neverSynced]);
    expect(w.server.requests).toEqual([]);
  });

  it("says so when the Desk started that week already", async () => {
    const w = await world();
    await sync(w);
    // The Desk's "Start next week": the open items under their numbers.
    w.server.desk((s) => {
      const plan = s.plan;
      if (plan === undefined) throw new Error("no plan");
      s.plan = { ...plan, week_start: WEEK, items: plan.items.filter((i) => !i.done) };
    });
    const { code, io } = await onFriday(w, ["week", "new"]);
    expect([code, io.asked, io.stdout.at(-1)]).toEqual([0, [], copy.week.already(WEEK)]);
    expect(ids(w)).toEqual(["P1"]);
  });

  it("says nothing of a Desk in a folder that never synced", async () => {
    const w = await world({ signedIn: false });
    const { io } = await onFriday(w, ["week", "new"], ANSWERS);
    expect(io.stdout).not.toContain(copy.week.syncs);
    expect(io.stdout.at(-1)).toBe(copy.desk.undoHint);
    expect(w.server.requests).toEqual([]);
  });
});

describe("skills and generated files (call 351)", () => {
  async function skillsTree(root: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const path of [".agents/skills", ".claude/skills", ".claude/agents"]) {
      for (const [k, v] of Object.entries(await snapshotTree(join(root, path)))) {
        out[`${path}/${k}`] = v;
      }
    }
    return out;
  }

  async function withSkills(w: World): Promise<void> {
    await mkdir(join(w.root, ".agents/skills/my-skill"), { recursive: true });
    await writeFile(join(w.root, ".agents/skills/my-skill/SKILL.md"), "My own skill.\n");
    await mkdir(join(w.root, ".claude/skills/seo-brief"), { recursive: true });
    await writeFile(join(w.root, ".claude/skills/seo-brief/SKILL.md"), "Edited by hand.\n");
    await mkdir(join(w.root, ".claude/agents"), { recursive: true });
    await writeFile(join(w.root, ".claude/agents/mine.md"), "My own subagent.\n");
  }

  it("a sync never touches .agents/skills, .claude/skills or .claude/agents", async () => {
    const w = await world();
    await withSkills(w);
    const before = await skillsTree(w.root);
    await sync(w);
    w.server.desk((s) => {
      s.memory[0]!.facts += "- From the Desk.\n";
    });
    const facts = await file(w.root, "memory/customers.md");
    await writeFile(join(w.root, "upstairs/memory/customers.md"), `${facts}- From the files.\n`);
    const { code } = await sync(w);
    expect(code).toBe(0);
    expect(await skillsTree(w.root)).toEqual(before);
    await expect(stat(join(w.root, "AGENTS.md"))).rejects.toThrow();
  });

  it("updates AGENTS.md when the answered card behind a decision changed, not for an open one", async () => {
    const w = await world();
    const text = "Ship Thursday: old exports show an error.";
    await sync(w);
    w.server.desk((s) => {
      const card = {
        date: "2026-11-10",
        kind: "decision" as const,
        source: "mcp",
        text: `Options:\n1. ${text}\n2. Wait: it goes next week.`,
      };
      s.desk.unshift({ ...card, code: "P90", status: "done", title: "Ship it?" });
      s.desk.unshift({ ...card, code: "P91", status: "open", title: "Ask again?" });
      s.decisions.push({
        id: "D3",
        date: "2026-11-10",
        origin: "founder",
        source: "upstairs desk P90",
        text,
      });
    });
    await sync(w);
    const agents = (): Promise<string> => readFile(join(w.root, "AGENTS.md"), "utf8");
    expect(await agents()).toContain(`"Ship it?" Answer: ${text}`);
    const retitle = (code: string, title: string): void =>
      w.server.desk((s) => {
        for (const card of s.desk) if (card.code === code) card.title = title;
      });
    retitle("P90", "Ship the import?");
    await sync(w);
    expect(await agents()).toContain(`"Ship the import?" Answer: ${text}`);
    await rm(join(w.root, "AGENTS.md"));
    retitle("P91", "Ask once more?");
    await sync(w);
    await expect(stat(join(w.root, "AGENTS.md"))).rejects.toThrow();
  });

  it("runs team apply's generators when an agent changed, and leaves the founder's own files", async () => {
    const w = await world();
    await withSkills(w);
    await sync(w);
    w.server.desk((s) => {
      s.agents[0]!.goal = "5 articles live this week";
    });
    const { code, io } = await sync(w);
    expect(code).toBe(0);
    expect(io.stdout).toContain(copy.team.wrote("AGENTS.md"));
    // The founder's own skill folder is left alone, and said so, as team apply does.
    expect(io.stderr).toContain(copy.leftAlone(".claude/skills/seo-brief"));
    expect(await readFile(join(w.root, "AGENTS.md"), "utf8")).toContain(
      "5 articles live this week",
    );
    expect(await readFile(join(w.root, ".claude/agents/juno.md"), "utf8")).toContain(
      "5 articles live this week",
    );
    expect(await readFile(join(w.root, ".agents/skills/my-skill/SKILL.md"), "utf8")).toBe(
      "My own skill.\n",
    );
    expect(await readFile(join(w.root, ".claude/skills/seo-brief/SKILL.md"), "utf8")).toBe(
      "Edited by hand.\n",
    );
    expect(await readFile(join(w.root, ".claude/agents/mine.md"), "utf8")).toBe(
      "My own subagent.\n",
    );
  });
});

describe("who may sync", () => {
  it("signed out, says to sign in and makes no network call", async () => {
    const w = await world({ signedIn: false });
    const io = makeIo(w.root, { env: { XDG_CONFIG_HOME: w.config }, now: () => NOW });
    expect(await run(["sync"], io)).toBe(1);
    expect(io.stderr).toEqual([copy.sync.signedOut("buildupstairs.com")]);
  });

  it("an account off the allowlist hears that sync is not open yet", async () => {
    const w = await world();
    w.server.answerNext("GET", 403, { error: "not_open" });
    const { code, io } = await sync(w);
    expect(code).toBe(1);
    expect(io.stderr).toEqual(["Sync is not open for your account yet."]);
  });

  it("a revoked token says to sign in again", async () => {
    const w = await world();
    w.server.answerNext("GET", 401, { error: "unauthorized" });
    const { code, io } = await sync(w);
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.sync.unauthorized("buildupstairs.com")]);
  });

  it("a read that did not settle is tried again, and after three says to try again", async () => {
    const w = await world();
    for (const after of ["30", "1", "2"]) {
      w.server.answerNext("GET", 503, { error: "try_again" }, { "retry-after": after });
    }
    const { code, io } = await sync(w);
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.sync.tryAgain]);
    expect(w.server.requests.filter((r) => r.method === "GET")).toHaveLength(3);
    // It waits the server's retry-after, at most 5 seconds, and not after the last round.
    expect(io.slept).toEqual([5_000, 1_000]);
  });

  it("waits 5 seconds before the next round when a 503 names no retry-after", async () => {
    const w = await world();
    w.server.answerNext("GET", 503, { error: "try_again" });
    const { code, io } = await sync(w);
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(io.slept).toEqual([5_000]);
  });

  it("a refusal names its code and its place", async () => {
    const w = await world();
    await sync(w);
    const facts = await file(w.root, "memory/customers.md");
    await writeFile(join(w.root, "upstairs/memory/customers.md"), `${facts}- New fact.\n`);
    w.server.answerNext("POST", 422, {
      error: "bound_exceeded",
      detail: "upstairs/memory/customers.md.facts",
    });
    const { code, io } = await sync(w);
    expect(code).toBe(1);
    expect(io.stderr).toEqual([
      copy.sync.refused("bound_exceeded", "upstairs/memory/customers.md.facts"),
    ]);
  });

  it("a refusal of the cloud bound or the credit names the cap's file and what to do", async () => {
    const place = "upstairs/agents/ninth.md budget.monthly_eur";
    for (const error of ["over_cloud_agents", "over_credit"] as const) {
      const w = await world();
      await sync(w);
      const facts = await file(w.root, "memory/customers.md");
      await writeFile(join(w.root, "upstairs/memory/customers.md"), `${facts}- New fact.\n`);
      w.server.answerNext("POST", 422, { error, detail: place });
      const { code, io } = await sync(w);
      expect(code).toBe(1);
      expect(io.stderr).toEqual([
        error === "over_cloud_agents"
          ? copy.sync.overCloudAgents(place)
          : copy.sync.overCredit(place),
      ]);
    }
    expect(copy.sync.overCloudAgents(place)).toBe(
      "upstairs/agents/ninth.md budget.monthly_eur: at most 8 agents can run in the cloud. Set this one to 0 to run it in your own tool.",
    );
  });

  it("takes no argument but --help", async () => {
    const w = await world();
    const io = w.io();
    expect(await run(["sync", "--help"], io)).toBe(0);
    expect(io.stdout).toEqual([copy.sync.usage]);
    const bad = w.io();
    expect(await run(["sync", "now"], bad)).toBe(2);
    expect(w.server.requests).toEqual([]);
  });
});

describe("no network call outside the commands that need one", () => {
  // Free stays local and accountless (spec 7.2, decision 145): only init --from, login,
  // logout, sync and mcp's sync reach the network.
  const SRC = join(import.meta.dirname, "../src");
  const CORE = join(import.meta.dirname, "../../core/src");
  const TEMPLATES = join(import.meta.dirname, "../../templates/src");

  async function sources(root: string): Promise<string[]> {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.endsWith(".ts"))
      .map((e) => join(e.parentPath, e.name));
  }

  it("finds fetch only in init --from, login (with logout's revoke) and the sync client", async () => {
    const found: string[] = [];
    const network =
      /\bfetch\s*\(|\.fetch\b|node:(https?|net|tls|dgram|http2)\b|from\s+["'](undici|axios|node-fetch)["']|new\s+WebSocket\b|XMLHttpRequest/;
    for (const root of [SRC, CORE, TEMPLATES]) {
      for (const path of await sources(root)) {
        const lines = (await readFile(path, "utf8")).split("\n");
        lines.forEach((line, i) => {
          if (line.trim().startsWith("//") || line.trim().startsWith("*")) return;
          if (network.test(line)) found.push(`${relative(join(SRC, "../.."), path)}:${i + 1}`);
        });
      }
    }
    const files = [...new Set(found.map((f) => f.split(":")[0]))].sort();
    expect(files).toEqual([
      "cli/src/bin.ts",
      "cli/src/commands/init-from.ts",
      "cli/src/commands/login.ts",
      "cli/src/sync/client.ts",
    ]);
    // bin.ts hands globalThis.fetch to the commands as io.fetch; it calls nothing.
    for (const f of found.filter((x) => x.startsWith("cli/src/bin.ts"))) {
      const [path = "", line = ""] = f.split(":");
      const text = (await readFile(join(SRC, "../..", path), "utf8")).split("\n")[Number(line) - 1];
      expect(text, f).toMatch(/^\s*fetch: globalThis\.fetch,$/);
    }
    // Of the commands, only these reach io.fetch, and mcp only through the sync engine.
    const mcp = await readFile(join(SRC, "commands/mcp.ts"), "utf8");
    expect(mcp).not.toMatch(network);
  });

  it("reaches the sync client only from upstairs sync, upstairs mcp, and the sync after a write", async () => {
    // Who imports a module of src/, by the module's path relative to src/.
    const importers = new Map<string, string[]>();
    for (const path of await sources(SRC)) {
      const from = relative(SRC, path).split("\\").join("/");
      const text = await readFile(path, "utf8");
      for (const match of text.matchAll(/(?:from\s+|import\()\s*["'](\.[^"']+)["']/g)) {
        const target = join(path, "..", match[1] ?? "");
        const key = relative(SRC, target).split("\\").join("/");
        importers.set(key, [...(importers.get(key) ?? []), from]);
      }
    }
    const of = (key: string): string[] => [...(importers.get(key) ?? [])].sort();
    // upstairs desk undo loads the client only for a choice on the Desk, signed in (decision 430).
    // decide <id> --confirm asks the folder's own Desk, signed in, and so does its undo (row 6).
    expect(of("sync/client.ts")).toEqual([
      "commands/desk.ts",
      "commands/settle.ts",
      "commands/settle.ts",
      "sync/engine.ts",
    ]);
    const settle = await readFile(join(SRC, "commands/settle.ts"), "utf8");
    expect(settle).not.toMatch(/from\s+["']\.\.\/sync\/(mcp-sync|engine|client)\.ts["']/);
    // mcp.ts takes one constant from the engine, the lock wait; its sync runs in mcp-sync.ts.
    expect(of("sync/engine.ts")).toEqual([
      "commands/mcp.ts",
      "commands/sync.ts",
      "sync/mcp-sync.ts",
    ]);
    // upstairs desk and parked sync after a write through after-write.ts (call 358), which loads
    // mcp-sync.ts only once the credentials file says this device is signed in.
    expect(of("sync/mcp-sync.ts")).toEqual([
      "commands/mcp.ts",
      "commands/settle.ts",
      "commands/settle.ts",
      "commands/week-new.ts",
      "sync/after-write.ts",
    ]);
    // desk undo runs the same sync after the Desk answers not_undoable (ruling R11), and
    // skills import after it changed an agent or decisions.md (plan P9).
    // settle.ts takes one function from it, the line for a credentials file it cannot use.
    expect(of("sync/after-write.ts")).toEqual([
      "commands/desk.ts",
      "commands/settle.ts",
      "commands/skills.ts",
      "folder-write.ts",
      "sync/mcp-sync.ts",
      "sync/own-desk.ts",
    ]);
    const afterWrite = await readFile(join(SRC, "sync/after-write.ts"), "utf8");
    expect(afterWrite).not.toMatch(/from\s+["']\.\/(mcp-sync|engine|client)\.ts["']/);
    // The caller's answer from syncsAfterWrite, else the credentials file, before any import.
    const signedIn = afterWrite.indexOf(
      "if (!(signedIn ?? (await signedInHere(io, failed)))) return false;",
    );
    expect(signedIn).toBeGreaterThan(-1);
    expect(afterWrite.indexOf('await import("./mcp-sync.ts")')).toBeGreaterThan(signedIn);
    expect(of("commands/sync.ts")).toEqual(["main.ts", "sync/mcp-sync.ts"]);
    expect(of("commands/init-from.ts")).toEqual(["commands/init.ts"]);
  });

  it("loads no MCP SDK for the write commands team, desk and parked", async () => {
    // They take the folder's lock from @upstairs/core/store, which pulls in no MCP server.
    for (const file of [
      "commands/team.ts",
      "commands/desk.ts",
      "commands/parked.ts",
      "folder-write.ts",
    ]) {
      const text = await readFile(join(SRC, file), "utf8");
      expect(text, file).not.toMatch(/["']@upstairs\/core\/mcp["']|@modelcontextprotocol/);
    }
  });
});
