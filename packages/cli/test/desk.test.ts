import { cp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  parseDecisions,
  parseDesk,
  renderDesk,
  writeFolderFile,
  type DeskCard,
} from "@upstairs/core";
import { FolderStore } from "@upstairs/core/mcp";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { saveCredential } from "../src/credentials.ts";
import { run } from "../src/main.ts";
import {
  makeIo,
  signedInMachine,
  snapshotTree,
  tempDir,
  tempRepo,
  type TestIo,
} from "./helpers.ts";
import type { SyncedState } from "@upstairs/core";
import { COMPANY, fakeSync, ORIGIN, TOKEN } from "./sync-server.ts";

// `upstairs desk` (call 363, decision 208) on the Lumen folder: the open cards, done, drop,
// choose and the one-entry undo, each write under the folder's lock.

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
/** A Wednesday of Lumen's plan week. */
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

/** A decision with two options, from send_upstairs (decision 194). */
const CHOICE: DeskCard = {
  code: "G08",
  date: "2026-11-10",
  kind: "decision",
  status: "open",
  agent: "juno",
  source: "juno via claude-code",
  title: "Pick the next article",
  text: [
    "Two drafts are ready to go next.",
    "",
    "Options:",
    "1. Pricing for studios: it answers the question trial users ask most.",
    "2. Onboarding checklist: it helps the five trial users this week.",
  ].join("\n"),
};

const CLOSED: DeskCard = {
  code: "R03",
  date: "2026-11-10",
  kind: "review",
  status: "done",
  source: "run 2026-11-10",
  title: "Invoice run checked",
  text: "",
};

/** A temp repo with Lumen in `upstairs/`, with `extra` cards put first on its desk. */
async function lumen(extra: DeskCard[] = [CHOICE, CLOSED]): Promise<string> {
  const root = await dir(tempRepo);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  if (extra.length > 0) {
    const desk = await readDesk(root);
    await writeFile(join(root, "upstairs/desk.md"), renderDesk([...extra, ...desk]));
  }
  return root;
}

async function readDesk(root: string): Promise<DeskCard[]> {
  const read = parseDesk(await readFile(join(root, "upstairs/desk.md"), "utf8"), "desk.md");
  if (!read.ok) throw new Error(JSON.stringify(read.issues));
  return read.value;
}

async function status(root: string, code: string): Promise<string | undefined> {
  return (await readDesk(root)).find((c) => c.code === code)?.status;
}

/** Every fetch the command made: none, for a Free founder. */
function recordingFetch(): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetch: typeof globalThis.fetch = async (input) => {
    calls.push(String(input));
    throw new Error("no network in this test");
  };
  return { fetch, calls };
}

async function desk(
  root: string,
  args: string[],
  opts: { env?: Record<string, string>; fetch?: typeof fetch; now?: () => Date } = {},
): Promise<{ code: number; io: TestIo }> {
  const io = makeIo(root, { now: () => NOW, ...opts });
  const code = await run(["desk", ...args], io);
  return { code, io };
}

describe("upstairs desk", () => {
  it("lists the open cards newest first, with code, kind, title, source and a decision's options", async () => {
    const root = await lumen();
    const { code, io } = await desk(root, []);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([
      "G08 · decision · Pick the next article · from juno via claude-code",
      "    1. Pricing for studios: it answers the question trial users ask most.",
      "    2. Onboarding checklist: it helps the five trial users this week.",
      "G07 · review · Blog draft is ready · from run 2026-11-07",
      "P12 · decision · Pick the first integration · from guard",
      "",
      copy.desk.howTo,
    ]);
    expect(io.stderr).toEqual([]);
  });

  it("says so when no card is open, and writes nothing", async () => {
    const root = await lumen([]);
    await rm(join(root, "upstairs/desk.md"));
    const before = await snapshotTree(root);
    const { code, io } = await desk(root, []);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.desk.empty]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("done closes a card; nothing else changes, and the journal waits in .upstairs/", async () => {
    const root = await lumen();
    const before = await readDesk(root);
    const { code, io } = await desk(root, ["done", "g07"]);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.desk.done("G07"), copy.desk.undoHint]);
    const after = await readDesk(root);
    expect(after).toEqual(before.map((c) => (c.code === "G07" ? { ...c, status: "done" } : c)));
    // The git-ignore line comes with the first file in .upstairs/ (call 355).
    expect(await readFile(join(root, ".gitignore"), "utf8")).toBe(".upstairs/\n");
    const journal: unknown = JSON.parse(await readFile(join(root, ".upstairs/undo.json"), "utf8"));
    expect(journal).toMatchObject({
      version: 1,
      changes: [
        { kind: "card", before: { code: "G07", status: "open" }, after: { status: "done" } },
      ],
    });
  });

  it("done refuses a decision card with a line that names choose", async () => {
    const root = await lumen();
    const before = await snapshotTree(root);
    for (const card of ["G08", "P12"]) {
      const { code, io } = await desk(root, ["done", card]);
      expect(code).toBe(1);
      expect(io.stderr).toEqual([copy.desk.needsChoose(card)]);
      expect(io.stderr[0]).toContain(`npx upstairs desk choose ${card}`);
    }
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("refuses a card that is not there or closed already", async () => {
    const root = await lumen();
    const before = await snapshotTree(root);
    expect((await desk(root, ["done", "G99"])).io.stderr).toEqual([copy.desk.notFound("G99")]);
    expect((await desk(root, ["drop", "R03"])).io.stderr).toEqual([
      copy.desk.closed("R03", "done"),
    ]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("drop dismisses a card of any kind, a decision without its decision, with a reason", async () => {
    const root = await lumen();
    const decisions = await readFile(join(root, "upstairs/decisions.md"), "utf8");
    const first = await desk(root, ["drop", "P12", "--reason", "not-needed"]);
    expect(first.code).toBe(0);
    expect(first.io.stdout).toEqual(["Dropped P12 as not needed.", copy.desk.undoHint]);
    expect(await status(root, "P12")).toBe("dismissed");
    expect(await readFile(join(root, "upstairs/decisions.md"), "utf8")).toBe(decisions);
    expect((await desk(root, ["drop", "G07"])).io.stdout[0]).toBe(copy.desk.dropped("G07"));
    expect(await status(root, "G07")).toBe("dismissed");
  });

  it("choose records the option as a founder decision with source upstairs desk <code>", async () => {
    const root = await lumen();
    const { code, io } = await desk(root, ["choose", "G08", "2"]);
    expect(code).toBe(0);
    const line = "Onboarding checklist: it helps the five trial users this week.";
    expect(io.stdout).toEqual([
      `Recorded D3: "Pick the next article" Answer: ${line}`,
      "G08 is done.",
      copy.desk.undoHint,
    ]);
    const log = parseDecisions(await readFile(join(root, "upstairs/decisions.md"), "utf8"), "d");
    expect(log.ok && log.value.at(-1)).toEqual({
      id: "D3",
      date: "2026-11-11",
      origin: "founder",
      source: "upstairs desk G08",
      text: line,
    });
    expect(await status(root, "G08")).toBe("done");
  });

  it("choose refuses an option the card does not list, a card without options and a card that is no decision", async () => {
    const root = await lumen();
    const before = await snapshotTree(root);
    expect((await desk(root, ["choose", "G08", "3"])).io.stderr).toEqual([
      copy.desk.noOption("G08", 3, 2),
    ]);
    expect((await desk(root, ["choose", "P12", "1"])).io.stderr).toEqual([
      copy.desk.noOptions("P12"),
    ]);
    expect((await desk(root, ["choose", "G07", "1"])).io.stderr).toEqual([
      copy.desk.notDecision("G07"),
    ]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("undo takes back the last change once, and refuses a second undo", async () => {
    const root = await lumen();
    const files = await snapshotTree(join(root, "upstairs"));
    await desk(root, ["choose", "G08", "1"]);
    const { code, io } = await desk(root, ["undo"]);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.desk.decisionBack("D3"), copy.desk.reopened("G08")]);
    expect(await snapshotTree(join(root, "upstairs"))).toEqual(files);
    const again = await desk(root, ["undo"]);
    expect(again.code).toBe(1);
    expect(again.io.stderr).toEqual([copy.desk.nothingToUndo]);
    expect(await snapshotTree(join(root, "upstairs"))).toEqual(files);
  });

  it("undo takes back only the latest of two changes", async () => {
    const root = await lumen();
    await desk(root, ["done", "G07"]);
    await desk(root, ["drop", "G08"]);
    expect((await desk(root, ["undo"])).io.stdout).toEqual([copy.desk.reopened("G08")]);
    expect(await status(root, "G08")).toBe("open");
    expect(await status(root, "G07")).toBe("done");
    expect((await desk(root, ["undo"])).io.stderr).toEqual([copy.desk.nothingToUndo]);
  });

  it("undo refuses after another write changed what it would take back", async () => {
    // A hand edit of the closed card.
    const root = await lumen();
    await desk(root, ["done", "G07"]);
    const cards = await readDesk(root);
    const edited = cards.map((c) => (c.code === "G07" ? { ...c, text: `${c.text} Read.` } : c));
    await writeFile(join(root, "upstairs/desk.md"), renderDesk(edited));
    const before = await snapshotTree(root);
    const refused = await desk(root, ["undo"]);
    expect(refused.code).toBe(1);
    expect(refused.io.stderr).toEqual([copy.desk.changedSince("G07")]);
    expect(await snapshotTree(root)).toEqual(before);

    // An assistant's decision after the choice: the choice's decision is no longer the last.
    const other = await lumen();
    await desk(other, ["choose", "G08", "1"]);
    const store = new FolderStore(other);
    const decision = {
      kind: "decision" as const,
      decision: {
        date: "2026-11-11",
        origin: "founder" as const,
        source: "claude-code",
        text: "x",
      },
    };
    expect(await store.apply(decision)).toBe("D4");
    const kept = await snapshotTree(other);
    expect((await desk(other, ["undo"])).io.stderr).toEqual([copy.desk.changedSince("D3")]);
    expect(await snapshotTree(other)).toEqual(kept);
  });

  it("undo keeps what another writer added beside the change", async () => {
    const root = await lumen();
    await desk(root, ["done", "G07"]);
    const store = new FolderStore(root);
    const card = {
      kind: "card" as const,
      room: "growth" as const,
      card: { date: "2026-11-11", kind: "review" as const, source: "s", title: "New", text: "" },
    };
    expect(await store.apply(card)).toBe("G09");
    expect((await desk(root, ["undo"])).code).toBe(0);
    expect((await readDesk(root)).map((c) => [c.code, c.status])).toEqual([
      ["G09", "open"],
      ["G08", "open"],
      ["R03", "done"],
      ["G07", "open"],
      ["P12", "open"],
    ]);
  });

  it("two writers at once leave both changes", async () => {
    const root = await lumen();
    const store = new FolderStore(root);
    const card = {
      kind: "card" as const,
      room: "product" as const,
      card: { date: "2026-11-11", kind: "review" as const, source: "s", title: "New", text: "" },
    };
    const [a, b, c] = await Promise.all([
      desk(root, ["done", "G07"]),
      desk(root, ["choose", "G08", "1"]),
      store.apply(card),
    ]);
    expect([a.code, b.code, c]).toEqual([0, 0, "P13"]);
    const cards = await readDesk(root);
    expect(cards.find((x) => x.code === "G07")?.status).toBe("done");
    expect(cards.find((x) => x.code === "G08")?.status).toBe("done");
    expect(cards.find((x) => x.code === "P13")?.status).toBe("open");
  });

  it("waits for the folder's lock and reads the file again under it", async () => {
    // Another writer holds the lock, read desk.md before the command started and writes it
    // after: without the lock the command's change would be lost.
    const root = await lumen();
    const store = new FolderStore(root);
    let started!: () => void;
    const holding = new Promise<void>((resolve) => (started = resolve));
    const other = store.withLock(async () => {
      const cards = await readDesk(root);
      started();
      await new Promise((resolve) => setTimeout(resolve, 150));
      const added: DeskCard = { ...CLOSED, code: "R04", status: "open", title: "Held write" };
      await writeFolderFile(root, "desk.md", renderDesk([added, ...cards]));
    });
    await holding;
    const done = await desk(root, ["done", "G07"]);
    await other;
    expect(done.code).toBe(0);
    const cards = await readDesk(root);
    expect(cards.find((x) => x.code === "R04")?.status).toBe("open");
    expect(cards.find((x) => x.code === "G07")?.status).toBe("done");
  });

  it("never writes through a .upstairs that is a link", async () => {
    const root = await lumen();
    const elsewhere = await dir();
    await symlink(elsewhere, join(root, ".upstairs"));
    const before = await snapshotTree(root);
    const { code, io } = await desk(root, ["done", "G07"]);
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.desk.stateLinked]);
    expect(await snapshotTree(root)).toEqual(before);
    expect(await snapshotTree(elsewhere)).toEqual({});
  });

  it("reads a journal only when it passes its schema", async () => {
    const root = await lumen();
    await desk(root, ["done", "G07"]);
    const path = join(root, ".upstairs/undo.json");
    const journal = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    for (const bad of ["{", JSON.stringify({ ...journal, token: "x" }), JSON.stringify([])]) {
      await writeFile(path, bad);
      const { code, io } = await desk(root, ["undo"]);
      expect(code, bad).toBe(1);
      expect(io.stderr).toEqual([copy.desk.nothingToUndo]);
      expect(await status(root, "G07")).toBe("done");
    }
  });

  it("refuses a desk.md that does not read, and changes nothing", async () => {
    const root = await lumen();
    await writeFile(join(root, "upstairs/desk.md"), "# Desk\n\n## G07 · 2026-11-07 · review\n");
    const before = await snapshotTree(root);
    const { code, io } = await desk(root, ["done", "G07"]);
    expect(code).toBe(1);
    expect(io.stderr[0]).toBe(copy.desk.issues);
    expect(io.stderr.slice(1).every((l) => l.startsWith("upstairs/desk.md: "))).toBe(true);
    expect(await snapshotTree(root)).toEqual(before);
    expect((await desk(root, [])).io.stderr[0]).toBe(copy.desk.issuesRead);
  });

  it("refuses a missing upstairs folder, and wrong arguments with a usage line", async () => {
    const empty = await dir(tempRepo);
    expect((await desk(empty, [])).io.stderr).toEqual([copy.team.noFolder]);
    const root = await lumen();
    const before = await snapshotTree(root);
    const cases: [string[], string][] = [
      [["close"], copy.desk.unknownSubcommand("close")],
      [["done"], copy.desk.needsCode("done")],
      [["done", "X1"], copy.desk.notCode("X1")],
      [["done", "G07", "now"], copy.unexpectedArgument("desk done", "now")],
      [["choose", "G08"], copy.desk.needsOption("G08")],
      [["choose", "G08", "two"], copy.desk.notOption("two")],
      [["drop", "G07", "--reason"], copy.desk.needsReason],
      [["drop", "G07", "--reason", "boring"], copy.desk.unknownReason("boring")],
      [["drop", "G07", "--force"], copy.unknownOption("--force")],
      [["undo", "G07"], copy.unexpectedArgument("desk undo", "G07")],
    ];
    for (const [args, line] of cases) {
      const { code, io } = await desk(root, args);
      expect(code, args.join(" ")).toBe(2);
      expect(io.stderr).toEqual([line, copy.desk.usage]);
    }
    expect(await snapshotTree(root)).toEqual(before);
    const help = await desk(root, ["--help"]);
    expect(help.io.stdout).toEqual([copy.desk.usage]);
  });
});

describe("upstairs desk and sync", () => {
  it("signed out, makes no network call", async () => {
    const root = await lumen();
    const { fetch, calls } = recordingFetch();
    const env = { XDG_CONFIG_HOME: await dir() };
    expect((await desk(root, ["done", "G07"], { env, fetch })).code).toBe(0);
    expect((await desk(root, ["undo"], { env, fetch })).code).toBe(0);
    expect((await desk(root, [], { env, fetch })).code).toBe(0);
    expect(calls).toEqual([]);
  });

  async function signedIn(): Promise<{
    root: string;
    env: Record<string, string>;
    server: ReturnType<typeof fakeSync>;
  }> {
    const root = await lumen();
    const env = { XDG_CONFIG_HOME: await dir() };
    await saveCredential(env, ORIGIN, {
      token: TOKEN,
      companyId: COMPANY,
      companyName: "Lumen",
      label: "laptop",
      createdAt: NOW.toISOString(),
    });
    const server = fakeSync();
    expect(await run(["sync"], makeIo(root, { env, fetch: server.fetch, now: () => NOW }))).toBe(0);
    return { root, env, server };
  }

  it("signed in, syncs the change after the write", async () => {
    const { root, env, server } = await signedIn();
    const { code, io } = await desk(root, ["done", "G07"], { env, fetch: server.fetch });
    expect(code).toBe(0);
    expect(io.stderr).toEqual([]);
    expect(server.state().desk.find((c) => c.code === "G07")?.status).toBe("done");
    expect((await desk(root, ["undo"], { env, fetch: server.fetch })).code).toBe(0);
    expect(server.state().desk.find((c) => c.code === "G07")?.status).toBe("open");
  });

  it("a sync that fails is one line, and the command still succeeds", async () => {
    const { root, env, server } = await signedIn();
    server.offline.get = true;
    const { code, io } = await desk(root, ["drop", "G07"], { env, fetch: server.fetch });
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.desk.dropped("G07"), copy.desk.undoHint]);
    expect(io.stderr).toEqual([copy.sync.afterWriteFailed(copy.sync.offline("buildupstairs.com"))]);
    expect(await status(root, "G07")).toBe("dismissed");
  });

  it("after a choice, a signed-in device says undo works for 10 minutes", async () => {
    const { root, env, server } = await signedIn();
    const { code, io } = await desk(root, ["choose", "G08", "1"], { env, fetch: server.fetch });
    expect(code).toBe(0);
    expect(io.stdout).toEqual([
      'Recorded D3: "Pick the next article" Answer: Pricing for studios: it answers the question trial users ask most.',
      "G08 is done.",
      copy.desk.choseSynced("D3"),
    ]);
    expect(io.stdout).not.toContain(copy.desk.undoHint);
    expect(copy.desk.choseSynced("D3")).toContain("npx upstairs desk undo within 10 minutes");
    // done and drop still name undo: it takes a card back on the Desk too.
    expect((await desk(root, ["done", "G07"], { env, fetch: server.fetch })).io.stdout).toEqual([
      copy.desk.done("G07"),
      copy.desk.undoHint,
    ]);
  });

  /** Chooses G08 option 1 on a signed-in device, so the choice is on the Desk. */
  async function chosen(): Promise<Awaited<ReturnType<typeof signedIn>>> {
    const here = await signedIn();
    const { code, io } = await desk(here.root, ["choose", "G08", "1"], {
      env: here.env,
      fetch: here.server.fetch,
    });
    expect(code).toBe(0);
    expect(io.stdout.at(-1)).toBe(copy.desk.choseSynced("D3"));
    // The wire holds the option's words alone; the question stays on the card.
    expect(here.server.state().decisions.at(-1)).toEqual({
      id: "D3",
      date: "2026-11-11",
      origin: "founder",
      source: "upstairs desk G08",
      text: "Pricing for studios: it answers the question trial users ask most.",
    });
    return here;
  }

  const undoCalls = (server: ReturnType<typeof fakeSync>) =>
    server.requests.filter((r) => r.url === `${ORIGIN}/api/sync/undo`);

  it("takes back a choice that reached the Desk, then syncs, and says so", async () => {
    const { root, env, server } = await chosen();
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(code).toBe(0);
    expect(io.stderr).toEqual([]);
    expect(io.stdout).toEqual([copy.desk.tookBackSynced("G08", 3)]);
    expect(undoCalls(server)).toHaveLength(1);
    expect(undoCalls(server)[0]).toMatchObject({
      method: "POST",
      body: { code: "G08" },
      authorization: `Bearer ${TOKEN}`,
    });
    // The sync after it took the decision out of decisions.md and reopened the card.
    expect(server.state().decisions.map((d) => d.id)).toEqual(["D1", "D2"]);
    expect(await status(root, "G08")).toBe("open");
    const log = parseDecisions(await readFile(join(root, "upstairs/decisions.md"), "utf8"), "d");
    expect(log.ok && log.value.map((d) => d.id)).toEqual(["D1", "D2"]);
    // It works once: the journal is gone.
    const again = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(again.code).toBe(1);
    expect(again.io.stderr).toEqual([copy.desk.nothingToUndo]);
    expect(undoCalls(server)).toHaveLength(1);
  });

  it("a sync that fails after the undo still says the choice was taken back", async () => {
    const { root, env, server } = await chosen();
    server.offline.pull = true;
    // The undo's POST goes through; the sync's pull does not.
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.desk.tookBackSynced("G08", 3)]);
    // Nothing was saved in upstairs/ by the undo, so the line must not say so (decision 430).
    expect(io.stderr).toEqual([copy.sync.afterUndoFailed(copy.sync.offline("buildupstairs.com"))]);
    expect(io.stderr.join("")).not.toContain("saved in upstairs/");
    expect(copy.sync.afterUndoFailed("x")).toBe("The sync after your undo reported a problem: x");
  });

  async function refusedUndo(
    status: number,
    body: unknown,
  ): Promise<{ code: number; io: TestIo; before: unknown; root: string }> {
    const { root, env, server } = await chosen();
    server.answerUndoNext(status, body);
    const before = await snapshotTree(join(root, "."));
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(await snapshotTree(join(root, "."))).toEqual(before);
    return { code, io, before, root };
  }

  it("410 leaves everything and names a new decision", async () => {
    const { code, io } = await refusedUndo(410, { error: "undo_expired" });
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.desk.onDesk("D3")]);
    expect(io.stdout).toEqual([]);
  });

  it("409 not_undoable keeps the on-the-Desk line", async () => {
    const { code, io } = await refusedUndo(409, { error: "not_undoable" });
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.desk.onDesk("D3")]);
  });

  it("409 not_latest says the card changed on the Desk since the choice", async () => {
    const { code, io } = await refusedUndo(409, { error: "not_latest" });
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.desk.changedOnDesk("G08")]);
    expect(copy.desk.changedOnDesk("G08")).toContain("record a new decision");
  });

  it("offline makes no change and says it could not reach the Desk", async () => {
    const { root, env, server } = await chosen();
    server.offline.push = true;
    const before = await snapshotTree(join(root, "."));
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.sync.offline("buildupstairs.com")]);
    expect(await snapshotTree(join(root, "."))).toEqual(before);
  });

  it("other refusals leave everything, one line each", async () => {
    for (const [status, body, line] of [
      [401, { error: "unauthorized" }, copy.sync.unauthorized("buildupstairs.com")],
      [403, { error: "not_open" }, copy.sync.notOpen],
      [429, { error: "too_many" }, copy.sync.tooMany],
      [500, { error: "failed" }, copy.desk.undoFailed("buildupstairs.com")],
      [200, { nope: 1 }, copy.desk.undoFailed("buildupstairs.com")],
    ] as const) {
      const { code, io } = await refusedUndo(status, body);
      expect(code, String(status)).toBe(1);
      expect(io.stderr, String(status)).toEqual([line]);
    }
  });

  it("offline keeps the journal, and a retry within the window takes the choice back", async () => {
    const { root, env, server } = await chosen();
    server.offline.push = true;
    const before = await snapshotTree(join(root, "."));
    const first = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(first.code).toBe(1);
    expect(await snapshotTree(join(root, "."))).toEqual(before);
    server.offline.push = false;
    const retry = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(retry.code).toBe(0);
    expect(retry.io.stderr).toEqual([]);
    expect(retry.io.stdout).toEqual([copy.desk.tookBackSynced("G08", 3)]);
    expect(server.state().decisions.map((d) => d.id)).toEqual(["D1", "D2"]);
    expect(await status(root, "G08")).toBe("open");
  });

  it("a lost answer: the Desk took it back, the retry gets not_undoable, one sync settles it (R11)", async () => {
    const { root, env, server } = await chosen();
    server.dropUndoAnswerNext();
    const first = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(first.code).toBe(1);
    expect(first.io.stderr).toEqual([copy.sync.offline("buildupstairs.com")]);
    // The server has it back; the files and the journal still say the choice stands.
    expect(server.state().decisions.map((d) => d.id)).toEqual(["D1", "D2"]);
    expect((await readFile(join(root, "upstairs/decisions.md"), "utf8")).includes("D3")).toBe(true);
    const retry = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(retry.code).toBe(0);
    expect(retry.io.stderr).toEqual([]);
    expect(retry.io.stdout).toEqual([copy.desk.tookBackSynced("G08", 3)]);
    expect(undoCalls(server)).toHaveLength(2);
    const log = parseDecisions(await readFile(join(root, "upstairs/decisions.md"), "utf8"), "d");
    expect(log.ok && log.value.map((d) => d.id)).toEqual(["D1", "D2"]);
    expect(await status(root, "G08")).toBe("open");
    // The journal is gone: it worked once.
    const again = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(again.io.stderr).toEqual([copy.desk.nothingToUndo]);
  });

  it("not_undoable with the decision still on the Desk: a sync, then the on-the-Desk line, journal kept", async () => {
    const { root, env, server } = await chosen();
    server.answerUndoNext(409, { error: "not_undoable" });
    const first = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(first.code).toBe(1);
    expect(first.io.stdout).toEqual([]);
    expect(first.io.stderr).toEqual([copy.desk.onDesk("D3")]);
    expect(server.state().decisions.at(-1)?.id).toBe("D3");
    expect((await readFile(join(root, "upstairs/decisions.md"), "utf8")).includes("D3")).toBe(true);
    // The journal stays: a later undo still reads it.
    const next = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(next.code).toBe(0);
    expect(next.io.stdout).toEqual([copy.desk.tookBackSynced("G08", 3)]);
  });

  it("not_undoable, and the sync fails: the on-the-Desk line, journal kept", async () => {
    const { root, env, server } = await chosen();
    server.answerUndoNext(409, { error: "not_undoable" });
    server.offline.pull = true;
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(code).toBe(1);
    expect(io.stdout).toEqual([]);
    expect(io.stderr).toEqual([
      copy.sync.afterUndoFailed(copy.sync.offline("buildupstairs.com")),
      copy.desk.onDesk("D3"),
    ]);
    expect((await readFile(join(root, ".upstairs/undo.json"), "utf8")).length).toBeGreaterThan(0);
  });

  it("the choseSynced line comes only after the sync went through", async () => {
    const { root, env, server } = await signedIn();
    let saidEarly = false;
    const io = makeIo(root, {
      env,
      now: () => NOW,
      fetch: async (input, init) => {
        // No line says "goes to your Desk" before the sync has run. Recorded, not thrown: the
        // sync swallows a throw.
        if (io.stdout.includes(copy.desk.choseSynced("D3"))) saidEarly = true;
        return server.fetch(input, init);
      },
    });
    expect(await run(["desk", "choose", "G08", "1"], io)).toBe(0);
    expect(saidEarly).toBe(false);
    expect(io.stdout.at(-1)).toBe(copy.desk.choseSynced("D3"));
    expect(server.requests.length).toBeGreaterThan(0);
  });

  it("a choice whose sync fails never says it goes to the Desk, and keeps the undo hint", async () => {
    const { root, env, server } = await signedIn();
    server.offline.get = true;
    const { code, io } = await desk(root, ["choose", "G08", "1"], { env, fetch: server.fetch });
    expect(code).toBe(0);
    expect(io.stdout.join("\n")).not.toContain("goes to your Desk");
    expect(io.stdout.at(-1)).toBe(copy.desk.undoHint);
    expect(io.stderr).toEqual([copy.sync.afterWriteFailed(copy.sync.offline("buildupstairs.com"))]);
  });

  it("signed out, a choice then its undo stay local and make no network call", async () => {
    const root = await lumen();
    const { fetch, calls } = recordingFetch();
    const env = { XDG_CONFIG_HOME: await dir() };
    const chose = await desk(root, ["choose", "G08", "1"], { env, fetch });
    expect(chose.code).toBe(0);
    expect(chose.io.stdout.at(-1)).toBe(copy.desk.undoHint);
    expect(chose.io.stderr).toEqual([]);
    const undone = await desk(root, ["undo"], { env, fetch });
    expect(undone.code).toBe(0);
    expect(undone.io.stdout).toEqual([copy.desk.decisionBack("D3"), copy.desk.reopened("G08")]);
    expect(undone.io.stderr).toEqual([]);
    expect(await status(root, "G08")).toBe("open");
    expect(calls).toEqual([]);
  });

  it("the network client is reached only through a dynamic import", async () => {
    // A static import would load the client for a signed-out founder too (decision 145).
    const source = await readFile(join(import.meta.dirname, "../src/commands/desk.ts"), "utf8");
    expect(source).not.toMatch(/^\s*import[^;]*sync\/client\.ts/m);
    expect(source).toMatch(/await import\("\.\.\/sync\/client\.ts"\)/);
  });

  it("a decision edited after a synced choice: no call, files unchanged, changedSince (R13)", async () => {
    const { root, env, server } = await chosen();
    const path = join(root, "upstairs/decisions.md");
    const text = await readFile(path, "utf8");
    const edited = text.replace("Pricing for studios", "Pricing for solo studios");
    expect(edited).not.toBe(text);
    await writeFile(path, edited);
    const before = await snapshotTree(join(root, "."));
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(code).toBe(1);
    expect(io.stdout).toEqual([]);
    expect(io.stderr).toEqual([copy.desk.changedSince("D3")]);
    expect(undoCalls(server)).toEqual([]);
    expect(await snapshotTree(join(root, "."))).toEqual(before);
  });

  it("choose again after an undo on the Desk records a new decision and reaches the Desk", async () => {
    const { root, env, server } = await chosen();
    expect((await desk(root, ["undo"], { env, fetch: server.fetch })).code).toBe(0);
    const { code, io } = await desk(root, ["choose", "G08", "2"], { env, fetch: server.fetch });
    expect(code).toBe(0);
    expect(io.stderr).toEqual([]);
    expect(io.stdout.at(-1)).toBe(copy.desk.choseSynced("D3"));
    expect(await status(root, "G08")).toBe("done");
    expect(server.state().decisions.at(-1)?.source).toBe("upstairs desk G08");
    expect((await desk(root, ["undo"], { env, fetch: server.fetch })).code).toBe(0);
    expect(undoCalls(server)).toHaveLength(2);
  });

  it("a sync renumbered the choice (D3 became D4): undo still finds it and reaches the Desk (R14)", async () => {
    const { root, env, server } = await chosen();
    server.desk((state) => {
      for (const d of state.decisions) if (d.id === "D3") d.id = "D4";
    });
    const synced = await run(["sync"], makeIo(root, { env, fetch: server.fetch, now: () => NOW }));
    expect(synced).toBe(0);
    const text = await readFile(join(root, "upstairs/decisions.md"), "utf8");
    expect(text).toContain("## D4");
    expect(text).not.toContain("## D3");
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.desk.tookBackSynced("G08", 4)]);
    expect(undoCalls(server)).toHaveLength(1);
    expect(await status(root, "G08")).toBe("open");
  });

  it("two decisions with the same content: no call, changedSince", async () => {
    const { root, env, server } = await chosen();
    const path = join(root, "upstairs/decisions.md");
    const text = await readFile(path, "utf8");
    const start = text.indexOf("## D3");
    await writeFile(
      path,
      `${text.trimEnd()}\n\n${text.slice(start).trimEnd().replace("## D3", "## D4")}\n`,
    );
    const before = await snapshotTree(join(root, "."));
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.desk.changedSince("D3")]);
    expect(undoCalls(server)).toEqual([]);
    expect(await snapshotTree(join(root, "."))).toEqual(before);
  });

  /** The Desk's own decision, as the web records one (no source of a CLI choice). */
  const webDecision = (id: string): SyncedState["decisions"][number] => ({
    id,
    date: "2026-11-11",
    origin: "founder",
    source: "web desk",
    text: `A decision made on the web, ${id}.`,
  });

  it("a later decision from the web does not block the undo, and stays in decisions.md (I1)", async () => {
    const { root, env, server } = await chosen();
    server.desk((state) => state.decisions.push(webDecision("D4")));
    expect(await run(["sync"], makeIo(root, { env, fetch: server.fetch, now: () => NOW }))).toBe(0);
    expect(await readFile(join(root, "upstairs/decisions.md"), "utf8")).toContain("## D4");
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.desk.tookBackSynced("G08", 3)]);
    expect(undoCalls(server)).toHaveLength(1);
    const log = parseDecisions(await readFile(join(root, "upstairs/decisions.md"), "utf8"), "d");
    expect(log.ok && log.value.map((d) => d.id)).toEqual(["D1", "D2", "D4"]);
    expect(await status(root, "G08")).toBe("open");
  });

  it("the same after a renumber: D3 became D4 and a later decision is D5 (I1)", async () => {
    const { root, env, server } = await chosen();
    server.desk((state) => {
      for (const d of state.decisions) if (d.id === "D3") d.id = "D4";
      state.decisions.push(webDecision("D5"));
    });
    expect(await run(["sync"], makeIo(root, { env, fetch: server.fetch, now: () => NOW }))).toBe(0);
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.desk.tookBackSynced("G08", 4)]);
    const log = parseDecisions(await readFile(join(root, "upstairs/decisions.md"), "utf8"), "d");
    expect(log.ok && log.value.map((d) => d.id)).toEqual(["D1", "D2", "D5"]);
  });

  it("a choice whose push was lost: the undo is not_undoable, the settle sync renumbers it, the choice stays (M1)", async () => {
    const { root, env, server } = await signedIn();
    // The Desk already holds a D3 the files do not know, and the choice's push never arrives.
    server.desk((state) => state.decisions.push(webDecision("D3")));
    server.offline.push = true;
    const chose = await desk(root, ["choose", "G08", "1"], { env, fetch: server.fetch });
    expect(chose.code).toBe(0);
    server.offline.push = false;
    expect((await readdir(join(root, ".upstairs"))).includes("pending.json")).toBe(true);
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(code).toBe(1);
    expect(io.stdout).toEqual([]);
    expect(io.stderr.at(-1)).toBe(copy.desk.onDesk("D4"));
    expect(server.state().decisions.map((d) => d.id)).toEqual(["D1", "D2", "D3", "D4"]);
    expect(await readFile(join(root, "upstairs/decisions.md"), "utf8")).toContain("## D4");
    expect((await readFile(join(root, ".upstairs/undo.json"), "utf8")).length).toBeGreaterThan(0);
  });

  it("a journal older than 10 minutes makes no call, and leaves everything", async () => {
    const { root, env, server } = await chosen();
    const before = await snapshotTree(join(root, "."));
    const later = new Date(NOW.getTime() + 10 * 60_000);
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch, now: () => later });
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.desk.onDesk("D3")]);
    expect(undoCalls(server)).toEqual([]);
    expect(await snapshotTree(join(root, "."))).toEqual(before);
  });

  it("a journal time that does not parse makes no call either", async () => {
    const { root, env, server } = await chosen();
    const path = join(root, ".upstairs/undo.json");
    const journal = JSON.parse(await readFile(path, "utf8")) as { at: string };
    await writeFile(path, JSON.stringify({ ...journal, at: "yesterday" }));
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(code).toBe(1);
    expect(io.stderr).toEqual([copy.desk.onDesk("D3")]);
    expect(undoCalls(server)).toEqual([]);
  });

  it("after a later change, undo takes back that change with no call", async () => {
    const { root, env, server } = await chosen();
    expect((await desk(root, ["done", "G07"], { env, fetch: server.fetch })).code).toBe(0);
    const calls = undoCalls(server).length;
    // The last change is now G07's: its undo is a card on the Desk, not a choice.
    expect((await desk(root, ["undo"], { env, fetch: server.fetch })).code).toBe(0);
    expect(undoCalls(server)).toHaveLength(calls);
  });

  it("takes back a choice the sync could not send yet", async () => {
    const { root, env, server } = await signedIn();
    server.offline.get = true;
    await desk(root, ["choose", "G08", "1"], { env, fetch: server.fetch });
    const { code, io } = await desk(root, ["undo"], { env, fetch: server.fetch });
    expect(code).toBe(0);
    expect(io.stdout).toEqual([copy.desk.decisionBack("D3"), copy.desk.reopened("G08")]);
    server.offline.get = false;
    expect(await run(["sync"], makeIo(root, { env, fetch: server.fetch, now: () => NOW }))).toBe(0);
    expect(server.state().decisions.map((d) => d.id)).toEqual(["D1", "D2"]);
  });
});

describe("a test never uses the machine's credentials", () => {
  it("an in-process desk choose on a signed-in machine reads no credentials and makes no call", async () => {
    const machine = await signedInMachine();
    try {
      const root = await lumen();
      const { fetch, calls } = recordingFetch();
      // No env named: the helper's own, which must not find the machine's credentials.
      const io = makeIo(root, { now: () => NOW, fetch });
      expect(await run(["desk", "choose", "G08", "1"], io)).toBe(0);
      expect(io.stderr).toEqual([]);
      expect(io.stdout.at(-1)).toBe(copy.desk.undoHint);
      expect(calls).toEqual([]);
      // The same with an env that names only a server address.
      const dead = makeIo(root, {
        now: () => NOW,
        fetch,
        env: { UPSTAIRS_URL: "http://localhost:9" },
      });
      expect(await run(["desk", "undo"], dead)).toBe(0);
      expect(dead.stderr).toEqual([]);
      expect(calls).toEqual([]);
    } finally {
      await machine.restore();
    }
  });
});

describe("the weekly review after upstairs desk (ruling R7)", () => {
  const REVIEW: DeskCard = {
    code: "C01",
    date: "2026-11-06",
    kind: "parked_review",
    status: "open",
    source: "upstairs focus guard",
    title: "Review parked ideas",
    text: [
      "Parked ideas to review: keep, drop or plan each one.",
      "- I1: Ein Rechner für den Stundensatz als Lead-Magnet. (not on this week's plan)",
    ].join("\n"),
  };

  it("brings a dropped review's ideas back on the next Friday, and not a done one's", async () => {
    const dropped = await lumen([REVIEW]);
    expect((await desk(dropped, ["drop", "C01"])).code).toBe(0);
    expect(await new FolderStore(dropped).reviewParked("2026-11-13")).toBe("C02");

    const done = await lumen([REVIEW]);
    expect((await desk(done, ["done", "C01"])).code).toBe(0);
    expect(await new FolderStore(done).reviewParked("2026-11-13")).toBeNull();
  });
});

describe("the journal's place", () => {
  it("is .upstairs/undo.json, beside the sync state, and never in upstairs/", async () => {
    const root = await lumen();
    await mkdir(join(root, ".upstairs"));
    await desk(root, ["done", "G07"]);
    const files = Object.keys(await snapshotTree(root)).filter((k) => !k.endsWith("/"));
    expect(files.filter((k) => k.startsWith(".upstairs/"))).toEqual([".upstairs/undo.json"]);
    // No journal, temp file or lock is left in upstairs/.
    expect(files.filter((k) => k.startsWith("upstairs/") && /undo|tmp|lock/.test(k))).toEqual([]);
  });
});
