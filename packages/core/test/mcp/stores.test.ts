import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LOCK_FILE, STALE_LOCK_MS, type ParkedIdea } from "../../src/index.ts";
import { pauseBeforeWrite } from "../../src/mcp/folder-store.ts";
import {
  FolderStore,
  loadState,
  MemoryStore,
  StoreError,
  type Change,
} from "../../src/mcp/index.ts";
import { lumenFolder, lumenState, refusal, removeLumenFolders } from "./helpers.ts";
import { storeContract } from "./store-contract.ts";

const empties: string[] = [];

afterEach(async () => {
  await removeLumenFolders();
  await Promise.all(empties.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

storeContract(
  "MemoryStore",
  async (over = {}) => new MemoryStore({ ...lumenState(), ...over }),
  (store) => store,
);
storeContract(
  "FolderStore",
  async (over = {}) => new FolderStore(await lumenFolder(over)),
  (store) => new FolderStore(store.root),
);

/** An open idea of the week of 2026-11-09: due on Friday 2026-11-13. */
const DUE: ParkedIdea = {
  id: "I1",
  date: "2026-11-10",
  status: "open",
  plan_week: "2026-11-09",
  reason: "not on this week's plan",
  text: "A newsletter for studios.",
};

function decision(text: string): Change {
  return {
    kind: "decision",
    decision: { date: "2026-11-10", origin: "founder", source: "test-client", text },
  };
}

const FOREIGN_LOCK = `${JSON.stringify({ pid: 1, time: "2026-11-10T09:00:00.000Z", id: "other" })}\n`;

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function files(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await files(join(dir, entry.name), rel)));
    else out.push(rel);
  }
  return out.sort();
}

async function setAge(path: string, ms: number): Promise<void> {
  const then = new Date(Date.now() - ms);
  await utimes(path, then, then);
}

describe("lock constants", () => {
  it("names the lock file and its stale age", () => {
    expect(LOCK_FILE).toBe(".upstairs-lock");
    expect(STALE_LOCK_MS).toBe(10_000);
  });
});

describe("MemoryStore", () => {
  it("gives a copy of its state", async () => {
    const store = new MemoryStore(lumenState());
    const snapshot = store.snapshot();
    snapshot.agents.length = 0;
    (await store.load()).state.memory.length = 0;
    expect(store.snapshot()).toEqual(lumenState());
  });

  it("keeps no reference to the state it starts from", async () => {
    const start = lumenState();
    const store = new MemoryStore(start);
    await store.apply(decision("We keep the price."));
    expect(start.decisions?.map((d) => d.id)).toEqual(["D1", "D2"]);
    expect(store.snapshot().decisions?.map((d) => d.id)).toEqual(["D1", "D2", "D3"]);
  });

  it("refuses a change for a file that did not load", async () => {
    const { decisions: _broken, ...rest } = lumenState();
    const store = new MemoryStore(rest);
    const error = await refusal(store.apply(decision("We keep the price.")));
    expect(error.code).toBe("broken_file");
    expect(error.path).toBe("upstairs/decisions.md");
    expect(store.snapshot().decisions).toBeUndefined();
  });

  it("refuses to review when parked.md or desk.md did not load", async () => {
    for (const key of ["parked", "desk"] as const) {
      const store = new MemoryStore({ ...lumenState(), parked: [DUE], [key]: undefined });
      const error = await refusal(store.reviewParked("2026-11-13"));
      expect(error.code, key).toBe("broken_file");
      expect(error.path, key).toBe(`upstairs/${key}.md`);
      expect(store.snapshot()[key], key).toBeUndefined();
    }
  });

  it("two reviews in one process write one card", async () => {
    const store = new MemoryStore({ ...lumenState(), parked: [DUE] });
    const codes = await Promise.all([
      store.reviewParked("2026-11-13"),
      store.reviewParked("2026-11-13"),
    ]);
    expect(codes).toEqual(["C01", null]);
  });
});

describe("FolderStore", () => {
  it("refuses to write into a broken file", async () => {
    const root = await lumenFolder();
    const path = join(root, "upstairs/decisions.md");
    const broken = (await readFile(path, "utf8")).replace(
      "## D1 · 2026-11-02 · founder",
      "## D1 2026-11-02 founder",
    );
    await writeFile(path, broken);
    const error = await refusal(new FolderStore(root).apply(decision("We keep the price.")));
    expect(error).toBeInstanceOf(StoreError);
    expect(error.code).toBe("broken_file");
    expect(error.path).toBe("upstairs/decisions.md");
    expect(error.message).toBe(
      "upstairs/decisions.md has a problem: line 3: entry heading must look like ## D1 · 2026-11-08 · founder.",
    );
    expect(await readFile(path, "utf8")).toBe(broken);
  });

  it("refuses a fact for a broken memory file", async () => {
    const root = await lumenFolder();
    const path = join(root, "upstairs/memory/pricing.md");
    const broken = "Lumen costs €49 a month per studio.\n";
    await writeFile(path, broken);
    const { state, issues } = await loadState(root);
    expect(state.memory.map((m) => m.slug)).toEqual(["customers"]);
    expect(issues.map((i) => i.path)).toEqual(["upstairs/memory/pricing.md"]);
    const error = await refusal(
      new FolderStore(root).apply({
        kind: "fact",
        topic: "pricing",
        line: "- There is no yearly plan.",
        date: "2026-11-10",
      }),
    );
    expect(error.code).toBe("broken_file");
    expect(error.path).toBe("upstairs/memory/pricing.md");
    expect(await readFile(path, "utf8")).toBe(broken);
  });

  it("two writers both land", async () => {
    const root = await lumenFolder();
    // Twenty writes queue on one lock; the wait leaves room for a slow machine.
    const one = new FolderStore(root, { lockWaitMs: 10_000 });
    const two = new FolderStore(root, { lockWaitMs: 10_000 });
    const texts = Array.from({ length: 10 }, (_, i) => [`One ${i}.`, `Two ${i}.`]).flat();
    const ids = await Promise.all(
      texts.map((text, i) => (i % 2 === 0 ? one : two).apply(decision(text))),
    );
    expect(new Set(ids).size).toBe(20);
    expect([...ids].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))).toEqual(
      Array.from({ length: 20 }, (_, i) => `D${i + 3}`),
    );
    const { state, issues } = await loadState(root);
    expect(issues).toEqual([]);
    expect(state.decisions).toHaveLength(22);
    for (const [i, text] of texts.entries()) {
      expect(state.decisions?.find((d) => d.text === text)?.id).toBe(ids[i]);
    }
    expect(await exists(join(root, "upstairs", LOCK_FILE))).toBe(false);
  });

  it("replaces a stale lock", async () => {
    const root = await lumenFolder();
    const lock = join(root, "upstairs", LOCK_FILE);
    await writeFile(lock, FOREIGN_LOCK);
    await setAge(lock, 20_000);
    expect(await new FolderStore(root).apply(decision("We keep the price."))).toBe("D3");
    expect(await exists(lock)).toBe(false);
  });

  it("is busy behind a fresh lock", async () => {
    const root = await lumenFolder();
    const lock = join(root, "upstairs", LOCK_FILE);
    const path = join(root, "upstairs/decisions.md");
    const before = await readFile(path, "utf8");
    await writeFile(lock, FOREIGN_LOCK);
    const started = Date.now();
    const error = await refusal(
      new FolderStore(root, { lockWaitMs: 100 }).apply(decision("We keep the price.")),
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
    expect(error.code).toBe("busy");
    expect(error.path).toBe("upstairs/.upstairs-lock");
    expect(error.message).toBe("Another assistant is writing to upstairs/ right now.");
    expect(await readFile(path, "utf8")).toBe(before);
    // The other server's lock is not this store's to remove.
    expect(await readFile(lock, "utf8")).toBe(FOREIGN_LOCK);
  });

  it("waits while another server replaces a stale lock", async () => {
    const root = await lumenFolder();
    const lock = join(root, "upstairs", LOCK_FILE);
    await writeFile(lock, FOREIGN_LOCK);
    await setAge(lock, 20_000);
    await writeFile(`${lock}.break`, FOREIGN_LOCK);
    const error = await refusal(
      new FolderStore(root, { lockWaitMs: 100 }).apply(decision("We keep the price.")),
    );
    expect(error.code).toBe("busy");
    expect(await readFile(lock, "utf8")).toBe(FOREIGN_LOCK);
  });

  it("clears a stale lock left while replacing one", async () => {
    const root = await lumenFolder();
    const lock = join(root, "upstairs", LOCK_FILE);
    await writeFile(lock, FOREIGN_LOCK);
    await writeFile(`${lock}.break`, FOREIGN_LOCK);
    await setAge(lock, 20_000);
    await setAge(`${lock}.break`, 20_000);
    expect(await new FolderStore(root).apply(decision("We keep the price."))).toBe("D3");
    expect((await files(join(root, "upstairs"))).filter((f) => f.startsWith(LOCK_FILE))).toEqual(
      [],
    );
  });

  it("uses the stale age it is given", async () => {
    const root = await lumenFolder();
    const lock = join(root, "upstairs", LOCK_FILE);
    await writeFile(lock, FOREIGN_LOCK);
    await setAge(lock, 2_000);
    const patient = new FolderStore(root, { lockWaitMs: 100 });
    expect((await refusal(patient.apply(decision("First.")))).code).toBe("busy");
    const quick = new FolderStore(root, { staleLockMs: 1_000 });
    expect(await quick.apply(decision("Second."))).toBe("D3");
  });

  it("holds the lock for a whole sync, keeps it fresh, and lets a write wait for it", async () => {
    // Sync takes the folder's lock for a round (Task A5): a tool call waits, and a sync that
    // waits on the network longer than the stale age keeps its lock.
    const root = await lumenFolder();
    const lock = join(root, "upstairs", LOCK_FILE);
    const store = new FolderStore(root, { staleLockMs: 300 });
    let writeDone = false;
    const result = await store.withLock(async () => {
      expect(await exists(lock)).toBe(true);
      const waiting = new FolderStore(root, { lockWaitMs: 5_000, staleLockMs: 300 })
        .apply(decision("Waited."))
        .then((id) => {
          writeDone = true;
          return id;
        });
      await new Promise((resolve) => setTimeout(resolve, 900));
      expect(writeDone).toBe(false);
      expect(Date.now() - (await stat(lock)).mtimeMs).toBeLessThan(300);
      // Wrapped, so the lock goes before the write's answer is awaited.
      return { waiting };
    });
    expect(await result.waiting).toBe("D3");
    expect(await exists(lock)).toBe(false);
  });

  it("confirms a sync still holds its lock, and freshens it, before the sync writes", async () => {
    const root = await lumenFolder();
    const lock = join(root, "upstairs", LOCK_FILE);
    const store = new FolderStore(root);
    const held = await store.withLock(async (own) => {
      // As after a long POST: the lock looks old to a waiter.
      await setAge(lock, STALE_LOCK_MS - 100);
      const still = await own.confirm();
      return { still, age: Date.now() - (await stat(lock)).mtimeMs };
    });
    expect(held.still).toBe(true);
    expect(held.age).toBeLessThan(1_000);
    expect(await exists(lock)).toBe(false);
  });

  it("says the sync lost its lock when another writer replaced it, and leaves that lock", async () => {
    const root = await lumenFolder();
    const lock = join(root, "upstairs", LOCK_FILE);
    const store = new FolderStore(root);
    const still = await store.withLock(async (own) => {
      // A writer judged the lock stale and took it, as after a sleeping laptop.
      await rm(lock);
      await writeFile(lock, FOREIGN_LOCK);
      await setAge(lock, 50);
      return own.confirm();
    });
    expect(still).toBe(false);
    // The other writer's lock stays: the sync neither removes nor rewrites it.
    expect(await readFile(lock, "utf8")).toBe(FOREIGN_LOCK);
  });

  it("says the sync lost its lock when the lock is gone", async () => {
    const root = await lumenFolder();
    const lock = join(root, "upstairs", LOCK_FILE);
    const still = await new FolderStore(root).withLock(async (own) => {
      await rm(lock);
      return own.confirm();
    });
    expect(still).toBe(false);
    expect(await exists(lock)).toBe(false);
  });

  it("releases the sync's lock when its work throws", async () => {
    const root = await lumenFolder();
    const store = new FolderStore(root);
    await expect(
      store.withLock(async () => {
        throw new Error("offline");
      }),
    ).rejects.toThrow("offline");
    expect(await exists(join(root, "upstairs", LOCK_FILE))).toBe(false);
  });

  it("never leaves the lock behind", async () => {
    const root = await lumenFolder();
    const base = join(root, "upstairs");
    const store = new FolderStore(root);
    const locks = async (): Promise<string[]> =>
      (await files(base)).filter((f) => f.startsWith(LOCK_FILE));
    await store.apply(decision("We keep the price."));
    expect(await locks()).toEqual([]);
    await refusal(store.apply({ kind: "card_block", code: "G99", block: "x" }));
    expect(await locks()).toEqual([]);
    await writeFile(join(base, "decisions.md"), "# Decisions\n\n## D1 2026-11-02 founder\n");
    expect((await refusal(store.apply(decision("Again.")))).code).toBe("broken_file");
    expect(await locks()).toEqual([]);
    await expect(
      store.apply({ kind: "fact", topic: "pricing", line: "- x", date: "2026-13-01" }),
    ).rejects.toThrow("would not read back");
    expect(await locks()).toEqual([]);
  });

  it("writes only the file it changes", async () => {
    const root = await lumenFolder();
    const base = join(root, "upstairs");
    const old = new Date("2020-01-01T00:00:00Z");
    const names = await files(base);
    for (const name of names) await utimes(join(base, name), old, old);
    await new FolderStore(root).apply(decision("We keep the price."));
    const changed: string[] = [];
    for (const name of await files(base)) {
      if ((await stat(join(base, name))).mtime.getTime() !== old.getTime()) changed.push(name);
    }
    expect(changed).toEqual(["decisions.md"]);
    expect(await files(base)).toEqual(names);
  });

  it("writes nothing outside upstairs/ for a topic that is not a slug", async () => {
    const root = await lumenFolder();
    const before = await files(root);
    await expect(
      new FolderStore(root).apply({ kind: "fact", topic: "../x", line: "- x", date: "2026-11-10" }),
    ).rejects.toThrow("memory topic ../x is not a slug");
    expect(await files(root)).toEqual(before);
  });

  it("creates the memory folder for the first fact", async () => {
    const root = await lumenFolder();
    await rm(join(root, "upstairs/memory"), { recursive: true });
    const store = new FolderStore(root);
    expect(
      await store.apply({ kind: "fact", topic: "pricing", line: "- x", date: "2026-11-10" }),
    ).toBe("memory/pricing.md");
    expect(await readFile(join(root, "upstairs/memory/pricing.md"), "utf8")).toBe(
      "---\ntitle: Pricing\nupdated: 2026-11-10\n---\n- x\n",
    );
  });

  it("two servers write one card", async () => {
    const root = await lumenFolder({ parked: [DUE] });
    const codes = await Promise.all([
      new FolderStore(root).reviewParked("2026-11-13"),
      new FolderStore(root).reviewParked("2026-11-13"),
    ]);
    expect(codes.filter((c) => c === "C01")).toHaveLength(1);
    expect(codes.filter((c) => c === null)).toHaveLength(1);
    const { state, issues } = await loadState(root);
    expect(issues).toEqual([]);
    expect(state.desk?.filter((c) => c.kind === "parked_review").map((c) => c.code)).toEqual([
      "C01",
    ]);
    expect(await exists(join(root, "upstairs", LOCK_FILE))).toBe(false);
  });

  it("reviews only behind the lock", async () => {
    const root = await lumenFolder({ parked: [DUE] });
    const lock = join(root, "upstairs", LOCK_FILE);
    const desk = join(root, "upstairs/desk.md");
    const before = await readFile(desk, "utf8");
    await writeFile(lock, FOREIGN_LOCK);
    const error = await refusal(
      new FolderStore(root, { lockWaitMs: 100 }).reviewParked("2026-11-13"),
    );
    expect(error.code).toBe("busy");
    expect(await readFile(desk, "utf8")).toBe(before);
    expect(await readFile(lock, "utf8")).toBe(FOREIGN_LOCK);
  });

  it("refuses to review a broken parked.md or desk.md and keeps its bytes", async () => {
    const broken = {
      "parked.md": "# Parked ideas\n\n## I1 2026-11-04 open\n",
      "desk.md": "# Desk\n\n## G01 2026-11-02 decision\n",
    };
    for (const [name, text] of Object.entries(broken)) {
      const root = await lumenFolder({ parked: [DUE] });
      const path = join(root, "upstairs", name);
      await writeFile(path, text);
      const error = await refusal(new FolderStore(root).reviewParked("2026-11-13"));
      expect(error.code, name).toBe("broken_file");
      expect(error.path, name).toBe(`upstairs/${name}`);
      expect(await readFile(path, "utf8"), name).toBe(text);
      expect(await exists(join(root, "upstairs", LOCK_FILE)), name).toBe(false);
    }
  });

  it("reviews nothing without parked.md", async () => {
    const root = await lumenFolder();
    await rm(join(root, "upstairs/parked.md"));
    const before = await files(root);
    const desk = await readFile(join(root, "upstairs/desk.md"), "utf8");
    expect(await new FolderStore(root).reviewParked("2026-11-13")).toBeNull();
    expect(await files(root)).toEqual(before);
    expect(await readFile(join(root, "upstairs/desk.md"), "utf8")).toBe(desk);
  });

  it("creates desk.md for the first card", async () => {
    const root = await lumenFolder({ parked: [DUE] });
    await rm(join(root, "upstairs/desk.md"));
    expect(await new FolderStore(root).reviewParked("2026-11-13")).toBe("C01");
    const { state, issues } = await loadState(root);
    expect(issues).toEqual([]);
    expect(state.desk?.map((c) => c.code)).toEqual(["C01"]);
  });

  it("review writes only desk.md", async () => {
    const root = await lumenFolder({ parked: [DUE] });
    const base = join(root, "upstairs");
    const old = new Date("2020-01-01T00:00:00Z");
    const names = await files(base);
    for (const name of names) await utimes(join(base, name), old, old);
    expect(await new FolderStore(root).reviewParked("2026-11-13")).toBe("C01");
    const changed: string[] = [];
    for (const name of await files(base)) {
      if ((await stat(join(base, name))).mtime.getTime() !== old.getTime()) changed.push(name);
    }
    expect(changed).toEqual(["desk.md"]);
    expect(await files(base)).toEqual(names);
  });

  it("creates nothing without an upstairs folder", async () => {
    const root = await mkdtemp(join(tmpdir(), "upstairs-empty-"));
    empties.push(root);
    await expect(new FolderStore(root).reviewParked("2026-11-13")).rejects.toThrow();
    expect(await files(root)).toEqual([]);
  });

  it("refuses a write when its file changed after the parse", async () => {
    const root = await lumenFolder();
    const path = join(root, "upstairs/decisions.md");
    const byHand = (await readFile(path, "utf8")).replace("Wir starten", "Wir beginnen");
    const store = new FolderStore(root);
    const seen: string[] = [];
    pauseBeforeWrite(store, async (target) => {
      seen.push(target);
      await writeFile(path, byHand);
    });
    const error = await refusal(store.apply(decision("We keep the price.")));
    expect(seen).toEqual(["upstairs/decisions.md"]);
    expect(error.code).toBe("busy");
    expect(error.path).toBe("upstairs/decisions.md");
    expect(error.message).toBe("Another assistant is writing to upstairs/ right now.");
    expect(await readFile(path, "utf8")).toBe(byHand);
    expect(await exists(join(root, "upstairs", LOCK_FILE))).toBe(false);
  });

  it("refuses a write when its file appeared after the parse", async () => {
    const root = await lumenFolder();
    const path = join(root, "upstairs/runs.md");
    const theirs = await readFile(path, "utf8");
    await rm(path);
    const store = new FolderStore(root);
    pauseBeforeWrite(store, () => writeFile(path, theirs));
    const error = await refusal(
      store.apply({
        kind: "run",
        run: { date: "2026-11-10", status: "done", source: "s", task: "Draft it", text: "" },
      }),
    );
    expect(error.code).toBe("busy");
    expect(await readFile(path, "utf8")).toBe(theirs);
  });

  it("writes nothing after a paused holder's lock was replaced as stale", async () => {
    const root = await lumenFolder();
    const lock = join(root, "upstairs", LOCK_FILE);
    const paused = new FolderStore(root);
    const other = new FolderStore(root, { staleLockMs: 1_000 });
    let landed: string | undefined;
    pauseBeforeWrite(paused, async () => {
      // The holder stopped so long that its lock looks stale to the other server.
      await setAge(lock, 20_000);
      landed = await other.apply(decision("Second."));
    });
    const error = await refusal(paused.apply(decision("First.")));
    expect(landed).toBe("D3");
    expect(error.code).toBe("busy");
    const { state } = await loadState(root);
    expect(state.decisions?.map((d) => d.text).slice(2)).toEqual(["Second."]);
    expect(await exists(lock)).toBe(false);
  });

  it("refuses a review when desk.md changed after the parse", async () => {
    const root = await lumenFolder({ parked: [DUE] });
    const path = join(root, "upstairs/desk.md");
    const byHand = (await readFile(path, "utf8")).replace("Blog draft", "Blog post");
    const store = new FolderStore(root);
    pauseBeforeWrite(store, () => writeFile(path, byHand));
    const error = await refusal(store.reviewParked("2026-11-13"));
    expect(error.code).toBe("busy");
    expect(error.path).toBe("upstairs/desk.md");
    expect(await readFile(path, "utf8")).toBe(byHand);
    pauseBeforeWrite(store, undefined);
    expect(await store.reviewParked("2026-11-13")).toBe("C01");
  });

  it("creates runs.md for the first run", async () => {
    const root = await lumenFolder();
    await rm(join(root, "upstairs/runs.md"));
    const id = await new FolderStore(root).apply({
      kind: "run",
      run: { date: "2026-11-10", status: "done", source: "s", task: "Draft it", text: "" },
    });
    expect(id).toBe("A1");
    const { state, issues } = await loadState(root);
    expect(issues).toEqual([]);
    expect(state.runs).toEqual([
      { id: "A1", date: "2026-11-10", status: "done", source: "s", task: "Draft it", text: "" },
    ]);
  });
});
