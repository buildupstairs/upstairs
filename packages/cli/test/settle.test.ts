import { readFileSync } from "node:fs";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  decisionStatus,
  parseCompany,
  parseDecisions,
  renderDecisions,
  type Decision,
  type SyncedState,
} from "@upstairs/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { saveCredential } from "../src/credentials.ts";
import { generate } from "../src/generate.ts";
import { run } from "../src/main.ts";
import { makeIo, snapshotTree, tempDir, tempRepo, type TestIo } from "./helpers.ts";
import { COMPANY, fakeSync, ORIGIN, TOKEN, type FakeSync } from "./sync-server.ts";

// `npx upstairs decide D4 --confirm` and `--discard` (row 6, decisions 791, 793 and 795): the
// founder's yes or no to a decision a tool reported. A folder that has synced goes through the
// Desk (POST /api/sync/settle, built to the contract against the fake server); a folder that
// never synced writes the file. `npx upstairs desk undo` takes each back.

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const NOW = new Date("2027-01-06T09:30:00Z");

const OLD: Decision = {
  id: "D3",
  date: "2026-12-21",
  origin: "founder",
  source: "claude-code",
  text: "We write to agencies first.",
};
const CLICK: Decision = {
  id: "D4",
  date: "2027-01-04",
  origin: "founder",
  source: "upstairs desk G01",
  text: "We write to freelancers first.",
};
const REPORT: Decision = {
  id: "D5",
  date: "2027-01-05",
  origin: "founder",
  source: "codex-mcp-client",
  text: "The trial lasts 14 days.\n\n> Let's do 14 days.",
};
const LATER: Decision = { ...CLICK, id: "D6", source: "upstairs desk G02", text: "Prices stay." };

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
async function dir(make: () => Promise<string> = tempDir): Promise<string> {
  const d = await make();
  dirs.push(d);
  return d;
}

const LUMEN_COMPANY = ((): NonNullable<SyncedState["company"]> => {
  const read = parseCompany(readFileSync(join(LUMEN, "company.md"), "utf8"), "company.md");
  if (!read.ok) throw new Error(JSON.stringify(read.issues));
  return read.value;
})();

const file = (root: string): string => join(root, "upstairs/decisions.md");
async function log(root: string): Promise<Decision[]> {
  const read = parseDecisions(await readFile(file(root), "utf8"), "decisions.md");
  if (!read.ok) throw new Error(JSON.stringify(read.issues));
  return read.value;
}
const ids = async (root: string): Promise<string[]> => (await log(root)).map((d) => d.id);

/** Lumen with the four decisions after its own two, and an AGENTS.md of upstairs. */
async function project(): Promise<string> {
  const root = await dir(tempRepo);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  await writeFile(file(root), renderDecisions([...(await log(root)), OLD, CLICK, REPORT, LATER]));
  await generate(root, makeIo(root, { now: () => NOW }));
  return root;
}

/** What the founder reads before the question: who reported it, when, and every line of it. */
const SHOWN = {
  D3: ["D3, reported by claude-code on 2026-12-21:", "  We write to agencies first."],
  D5: [
    "D5, reported by codex-mcp-client on 2027-01-05:",
    "  The trial lasts 14 days.",
    "",
    "  > Let's do 14 days.",
  ],
};

type Ran = { code: number; io: TestIo };
type Opts = {
  env?: Record<string, string>;
  fetch?: typeof fetch;
  terminal?: boolean;
  now?: Date;
  answer?: string | (() => Promise<string>);
};
async function cli(root: string, args: string[], opts: Opts = {}): Promise<Ran> {
  const io = makeIo(root, { ...opts, now: () => opts.now ?? NOW });
  return { code: await run(args, io), io };
}

describe("decide D5 --confirm in a folder that never synced", () => {
  it("confirms a later report as a new entry at the end, and takes the old one out", async () => {
    const root = await project();
    const { code, io } = await cli(root, ["decide", "D5", "--confirm"]);
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    const now = await log(root);
    expect(now.map((d) => d.id)).toEqual(["D1", "D2", "D3", "D4", "D6", "D7"]);
    expect(now.at(-1)).toEqual({
      id: "D7",
      date: "2027-01-06",
      origin: "founder",
      source: "upstairs desk D5",
      text: REPORT.text,
    });
    expect(io.stdout).toEqual([
      ...SHOWN.D5,
      copy.decide.confirmedAs("D5", "D7"),
      copy.desk.undoHint,
    ]);
    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    expect(agents).toContain("- D7 (2027-01-06): The trial lasts 14 days.");
  });

  it("confirms an old report where it stands, so it never beats a later click", async () => {
    const root = await project();
    const { code, io } = await cli(root, ["decide", "d3", "--confirm"]);
    expect(code).toBe(0);
    const now = await log(root);
    expect(now.map((d) => d.id)).toEqual(["D1", "D2", "D3", "D4", "D5", "D6"]);
    expect(now[2]).toEqual({ ...OLD, confirmed: "founder" });
    expect(io.stdout).toEqual([...SHOWN.D3, copy.decide.confirmed("D3"), copy.desk.undoHint]);
    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    expect(agents.indexOf("- D4 (")).toBeLessThan(agents.indexOf("- D3 ("));
    expect(agents.indexOf("- D3 (")).toBeGreaterThan(-1);
  });

  it("--discard takes the entry out", async () => {
    const root = await project();
    const { code, io } = await cli(root, ["decide", "D5", "--discard"]);
    expect(code).toBe(0);
    expect(await ids(root)).toEqual(["D1", "D2", "D3", "D4", "D6"]);
    expect(io.stdout).toEqual([...SHOWN.D5, copy.decide.discarded("D5"), copy.desk.undoHint]);
    expect(io.asked).toEqual(["Discard D5? [y/N] "]);
  });

  it("desk undo takes each of them back, once", async () => {
    for (const args of [
      ["D3", "--confirm"],
      ["D5", "--confirm"],
      ["D3", "--discard"],
      ["D5", "--discard"],
    ]) {
      const root = await project();
      const before = await snapshotTree(root);
      expect((await cli(root, ["decide", ...args])).code).toBe(0);
      const undone = await cli(root, ["desk", "undo"]);
      expect(undone.io.stderr, args.join(" ")).toEqual([]);
      expect(undone.io.stdout).toEqual([copy.decide.waitsAgain(args[0] ?? "")]);
      expect(await readFile(file(root), "utf8")).toBe(before["upstairs/decisions.md"]);
      expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(before["AGENTS.md"]);
      const again = await cli(root, ["desk", "undo"]);
      expect(again.code).toBe(1);
      expect(again.io.stderr).toEqual([copy.desk.nothingToUndo]);
    }
  });

  it("the undo keeps what a tool saved since", async () => {
    const root = await project();
    await cli(root, ["decide", "D5", "--confirm"]);
    const added: Decision = { ...REPORT, id: "D8", text: "Something new." };
    await writeFile(file(root), renderDecisions([...(await log(root)), added]));
    expect((await cli(root, ["desk", "undo"])).code).toBe(0);
    expect(await ids(root)).toEqual(["D1", "D2", "D3", "D4", "D5", "D6", "D8"]);
  });

  it("the undo refuses when the entry changed or its number is taken again", async () => {
    const changed = await project();
    await cli(changed, ["decide", "D5", "--confirm"]);
    const edited = (await log(changed)).map((d) => (d.id === "D7" ? { ...d, text: "X." } : d));
    await writeFile(file(changed), renderDecisions(edited));
    const first = await cli(changed, ["desk", "undo"]);
    expect([first.code, first.io.stderr]).toEqual([1, [copy.desk.changedSince("D7")]]);

    const taken = await project();
    await writeFile(file(taken), renderDecisions((await log(taken)).slice(0, 5)));
    await cli(taken, ["decide", "D5", "--discard"]);
    await writeFile(
      file(taken),
      renderDecisions([...(await log(taken)), { ...REPORT, text: "New." }]),
    );
    const second = await cli(taken, ["desk", "undo"]);
    expect([second.code, second.io.stderr]).toEqual([1, [copy.desk.changedSince("D5")]]);
    expect((await log(taken)).at(-1)?.text).toBe("New.");
  });

  it("refuses a decision that is not there or confirmed already, and changes nothing", async () => {
    const root = await project();
    const before = await snapshotTree(root);
    for (const [id, line] of [
      ["D9", copy.decide.notFound("D9")],
      ["D4", copy.decide.confirmedAlready("D4")],
      ["D2", copy.decide.confirmedAlready("D2")],
    ] as const) {
      for (const flag of ["--confirm", "--discard"]) {
        const { code, io } = await cli(root, ["decide", id, flag]);
        expect([code, io.stdout, io.stderr], `${id} ${flag}`).toEqual([1, [], [line]]);
      }
    }
    await cli(root, ["decide", "D5", "--confirm"]);
    const again = await cli(root, ["decide", "D5", "--confirm"]);
    expect(again.io.stderr).toEqual([copy.decide.confirmedAlready("D5", "D7")]);
    expect(Object.keys(await snapshotTree(root))).toEqual(
      expect.arrayContaining(Object.keys(before)),
    );
  });

  it("runs only in a terminal: an assistant never confirms", async () => {
    const root = await project();
    const before = await snapshotTree(root);
    const { code, io } = await cli(root, ["decide", "D5", "--confirm"], { terminal: false });
    expect([code, io.stderr]).toEqual([1, [copy.decide.noTerminal]]);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("shows the whole text and asks first; anything but a yes changes nothing", async () => {
    const root = await project();
    const before = await snapshotTree(root);
    for (const flag of ["--confirm", "--discard"]) {
      for (const answer of ["", "n", "no", "nope", "yy", " "]) {
        const { code, io } = await cli(root, ["decide", "D5", flag], { answer });
        expect([code, io.stdout, io.stderr]).toEqual([1, SHOWN.D5, [copy.decide.stillWaits("D5")]]);
        expect(io.asked).toEqual([
          flag === "--confirm" ? "Confirm D5? [y/N] " : "Discard D5? [y/N] ",
        ]);
      }
    }
    expect(await snapshotTree(root)).toEqual(before);
    expect((await cli(root, ["decide", "D5", "--confirm"], { answer: " Yes " })).code).toBe(0);
  });

  it("answers only what was shown: an entry that changed while it asked stays", async () => {
    const root = await project();
    const answer = async (): Promise<string> => {
      const now = (await log(root)).map((d) => (d.id === "D5" ? { ...d, text: "Else." } : d));
      await writeFile(file(root), renderDecisions(now));
      return "y";
    };
    const { code, io } = await cli(root, ["decide", "D5", "--confirm"], { answer });
    expect([code, io.stderr]).toEqual([1, [copy.decide.changedMeanwhile("D5")]]);
    expect((await log(root)).find((d) => d.id === "D5")?.text).toBe("Else.");
  });

  it("the undo of a yes or a no runs only in a terminal; the undo of a card's choice as before", async () => {
    const root = await project();
    await cli(root, ["decide", "D5", "--discard"]);
    const after = await snapshotTree(root);
    const { code, io } = await cli(root, ["desk", "undo"], { terminal: false });
    expect([code, io.stderr]).toEqual([1, [copy.desk.undoNoTerminal]]);
    expect(await snapshotTree(root)).toEqual(after);
    expect((await cli(root, ["desk", "undo"])).code).toBe(0);

    expect((await cli(root, ["desk", "drop", "G07"])).code).toBe(0);
    expect((await cli(root, ["desk", "undo"], { terminal: false })).code).toBe(0);
  });

  it("changes nothing in a folder this device never synced, once it is signed in: the Desk may have it", async () => {
    // As a fresh git clone: the files are there, .upstairs/ is not.
    const root = await project();
    const env = { XDG_CONFIG_HOME: await dir() };
    await saveCredential(env, ORIGIN, {
      token: TOKEN,
      companyId: COMPANY,
      companyName: "Lumen",
      label: "laptop",
      createdAt: NOW.toISOString(),
    });
    const before = await snapshotTree(root);
    for (const flag of ["--confirm", "--discard"]) {
      const { code, io } = await cli(root, ["decide", "D5", flag], { env });
      expect([code, io.stdout, io.stderr, io.asked]).toEqual([
        1,
        [],
        [copy.decide.syncFirst, copy.decide.stillWaits("D5")],
        [],
      ]);
    }
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("names the way out for another company's folder: a sign-in of its own, then the sync", async () => {
    const root = await project();
    const env = { XDG_CONFIG_HOME: await dir() };
    const signIn = (token: string, companyId: string, companyName: string): Promise<void> =>
      saveCredential(env, ORIGIN, {
        ...{ token, companyId, companyName, label: "laptop" },
        createdAt: NOW.toISOString(),
      });
    // Signed in to a company of another name, whose Desk refuses this folder at the sync.
    await signIn(TOKEN, COMPANY, "Morgen Studio");
    const morgen = fakeSync();
    morgen.desk((s) => {
      s.company = { ...LUMEN_COMPANY, name: "Morgen Studio" };
    });
    const refusedFirst = await cli(root, ["decide", "D5", "--confirm"], { env });
    expect(refusedFirst.io.stderr[0]).toContain("npx upstairs sync");
    expect(refusedFirst.io.stderr[0]).toContain("npx upstairs login --another");
    expect((await cli(root, ["sync"], { env, fetch: morgen.fetch })).io.stderr).toEqual([
      copy.sync.otherName("Lumen", "Morgen Studio"),
    ]);

    // What the line says helps: this folder's own sign-in, the sync, then the answer.
    const own = "11111111-8e92-43a4-aebf-3a4b5c6d7e8f";
    const ownToken = TOKEN.replace("dG9r", "b3Ro");
    const lumen = fakeSync(undefined, { company: own, token: ownToken });
    await signIn(ownToken, own, "Lumen");
    const both: typeof fetch = (input, init) => {
      const token = new Headers(init?.headers).get("authorization");
      return (token === `Bearer ${ownToken}` ? lumen : morgen).fetch(input, init);
    };
    expect((await cli(root, ["sync"], { env, fetch: both })).code).toBe(0);
    expect((await cli(root, ["decide", "D5", "--confirm"], { env, fetch: both })).code).toBe(0);
  });

  it("prints its usage for wrong arguments", async () => {
    const root = await project();
    for (const args of [
      ["D5"],
      ["D5", "--yes"],
      ["D5", "--confirm", "--discard"],
      ["D0", "--confirm"],
      ["G07", "--confirm"],
      ["--confirm", "D5"],
    ]) {
      const { code, io } = await cli(root, ["decide", ...args]);
      expect([code, io.stderr], args.join(" ")).toEqual([2, [copy.decide.usage]]);
    }
  });
});

describe("decide D5 --confirm in a folder that has synced", () => {
  let root: string;
  let server: FakeSync;
  let env: Record<string, string>;
  const settles = () => server.requests.filter((r) => r.url === `${ORIGIN}/api/sync/settle`);
  const decide = (args: string[], over: Opts = {}): Promise<Ran> =>
    cli(root, ["decide", ...args], { env, fetch: server.fetch, ...over });
  const undo = (over: Opts = {}): Promise<Ran> =>
    cli(root, ["desk", "undo"], { env, fetch: server.fetch, ...over });
  const onDesk = (): SyncedState["decisions"] => server.state().decisions;

  beforeEach(async () => {
    root = await project();
    server = fakeSync();
    env = { XDG_CONFIG_HOME: await dir() };
    await saveCredential(env, ORIGIN, {
      token: TOKEN,
      companyId: COMPANY,
      companyName: "Lumen",
      label: "laptop",
      createdAt: NOW.toISOString(),
    });
    const first = await cli(root, ["sync"], { env, fetch: server.fetch });
    expect(first.io.stderr).toEqual([]);
    server.requests.length = 0;
  });

  it("syncs first, then goes through the Desk, shows the text and brings the files in step", async () => {
    const { code, io } = await decide(["D5", "--confirm"]);
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(server.requests.map((r) => [r.method, r.url.replace(ORIGIN, "")])).toEqual([
      ["GET", "/api/sync"],
      ["POST", "/api/sync/settle"],
      ["GET", "/api/sync"],
    ]);
    expect(settles()[0]?.body).toEqual({ op: "confirm", decision: 5, text: REPORT.text });
    expect(onDesk().at(-1)).toMatchObject({ id: "D7", source: "upstairs desk D5" });
    expect(await log(root)).toEqual(onDesk());
    expect(io.stdout).toEqual([
      ...SHOWN.D5,
      copy.decide.confirmedAs("D5", "D7"),
      copy.decide.undoInTime,
    ]);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toContain("- D7 (2027-01-06): ");
    // Nothing of it is sent as a change of the files: one record, one undo, no double yes.
    expect(server.requests.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  it("confirms an old report in place", async () => {
    const { code, io } = await decide(["D3", "--confirm"]);
    expect(code).toBe(0);
    expect(io.stdout).toContain(copy.decide.confirmed("D3"));
    expect((await log(root))[2]).toEqual({ ...OLD, confirmed: "founder" });
    expect(await log(root)).toEqual(onDesk());
  });

  it("--discard takes it off the Desk and out of the files, and it stays out", async () => {
    expect((await decide(["D5", "--discard"])).code).toBe(0);
    expect(settles()[0]?.body).toMatchObject({ op: "discard", decision: 5 });
    expect(await ids(root)).toEqual(["D1", "D2", "D3", "D4", "D6"]);
    await cli(root, ["sync"], { env, fetch: server.fetch });
    expect(await ids(root)).toEqual(["D1", "D2", "D3", "D4", "D6"]);
    expect(server.held()).toEqual([5]);
  });

  it("sends a report the Desk does not have yet, then confirms it", async () => {
    const fresh: Decision = { ...REPORT, id: "D7", text: "We hire nobody this year." };
    await writeFile(file(root), renderDecisions([...(await log(root)), fresh]));
    expect((await decide(["D7", "--confirm"])).code).toBe(0);
    expect(onDesk().at(-1)).toMatchObject({ id: "D8", text: fresh.text });
    expect(await log(root)).toEqual(onDesk());
  });

  it("names the new number when the sync renumbered it, and changes nothing", async () => {
    const fresh: Decision = { ...REPORT, id: "D7", text: "We hire nobody this year." };
    await writeFile(file(root), renderDecisions([...(await log(root)), fresh]));
    server.desk((s) => {
      s.decisions.push({ ...CLICK, id: "D7", source: "upstairs desk G03", text: "Another word." });
    });
    for (const flag of ["--confirm", "--discard"] as const) {
      const { code, io } = await decide([flag === "--confirm" ? "D7" : "D8", flag]);
      if (flag === "--confirm") {
        expect(code).toBe(1);
        expect(io.stdout).toEqual([
          "D8, reported by codex-mcp-client on 2027-01-05:",
          "  We hire nobody this year.",
        ]);
        expect(io.asked).toEqual([]);
        expect(io.stderr).toEqual([
          copy.sync.conflicted(1),
          copy.decide.renumbered("D7", "D8", "--confirm"),
        ]);
        expect(settles()).toEqual([]);
        expect((await log(root)).at(-1)).toEqual({ ...fresh, id: "D8" });
      } else {
        expect(code).toBe(0);
      }
    }
  });

  it("shows another tool's decision that took the number, and sends nothing without a yes", async () => {
    // The tool said "Saved as D7", and an earlier sync has made it D8 since.
    const mine: Decision = { ...REPORT, id: "D7", text: "We hire nobody this year." };
    await writeFile(file(root), renderDecisions([...(await log(root)), mine]));
    server.desk((s) => {
      s.decisions.push({ ...OLD, id: "D7", date: "2027-01-05", text: "We hire two people." });
    });
    await cli(root, ["sync"], { env, fetch: server.fetch });
    const { code, io } = await decide(["D7", "--confirm"], { answer: "" });
    expect([code, io.stdout, io.stderr]).toEqual([
      1,
      ["D7, reported by claude-code on 2027-01-05:", "  We hire two people."],
      [copy.decide.stillWaits("D7")],
    ]);
    expect(settles()).toEqual([]);
  });

  it("holds no lock while it asks", async () => {
    const answer = async (): Promise<string> => {
      const other = await cli(root, ["desk", "drop", "G07"], { env, fetch: server.fetch });
      expect(other.code).toBe(0);
      return "y";
    };
    expect((await decide(["D5", "--confirm"], { answer })).code).toBe(0);
  });

  it("the undo on the Desk needs a terminal too", async () => {
    await decide(["D5", "--confirm"]);
    const sent = settles().length;
    const { code, io } = await undo({ terminal: false });
    expect([code, io.stderr]).toEqual([1, [copy.desk.undoNoTerminal]]);
    expect(settles()).toHaveLength(sent);
  });

  it("changes nothing when the founder answered it on the Desk meanwhile", async () => {
    server.desk((s) => {
      s.decisions = s.decisions.map((d) => (d.id === "D3" ? { ...d, confirmed: "founder" } : d));
    });
    const old = await decide(["D3", "--discard"]);
    expect([old.code, old.io.stderr]).toEqual([1, [copy.decide.confirmedAlready("D3")]]);
    server.desk((s) => {
      s.decisions = s.decisions.filter((d) => d.id !== "D5");
    });
    const gone = await decide(["D5", "--confirm"]);
    expect([gone.code, gone.io.stderr]).toEqual([1, [copy.decide.gone("D5")]]);
    expect(settles()).toEqual([]);
  });

  it("without a sign-in says so and changes nothing", async () => {
    const before = await snapshotTree(root);
    const { code, io } = await decide(["D5", "--confirm"], {
      env: { XDG_CONFIG_HOME: await dir() },
    });
    expect(code).toBe(1);
    expect(io.stderr).toEqual([
      copy.sync.signedOut("buildupstairs.com"),
      copy.decide.stillWaits("D5"),
    ]);
    expect(await snapshotTree(root)).toEqual(before);
    expect(server.requests).toEqual([]);
  });

  it("without a network says so and changes nothing", async () => {
    const before = await snapshotTree(root);
    server.offline.get = true;
    const { code, io } = await decide(["D5", "--confirm"]);
    expect(code).toBe(1);
    expect(io.stderr).toEqual([
      copy.sync.offline("buildupstairs.com"),
      copy.decide.stillWaits("D5"),
    ]);
    expect(await snapshotTree(root)).toEqual(before);
    expect(settles()).toEqual([]);
  });

  it("changes nothing when the server refuses", async () => {
    const before = await snapshotTree(root);
    for (const [status, error, lines] of [
      [404, "decision_not_found", [copy.decide.gone("D5")]],
      [409, "not_reported", [copy.decide.gone("D5")]],
      [409, "decision_changed", [copy.decide.changed("D5")]],
      [
        401,
        "unauthorized",
        [copy.sync.unauthorized("buildupstairs.com"), copy.decide.stillWaits("D5")],
      ],
      [403, "not_open", [copy.sync.notOpen, copy.decide.stillWaits("D5")]],
      [429, "too_many", [copy.sync.tooMany, copy.decide.stillWaits("D5")]],
      [500, "failed", [copy.decide.failed("D5", "buildupstairs.com")]],
    ] as const) {
      server.answerSettleNext(status, { error });
      const { code, io } = await decide(["D5", "--confirm"]);
      expect([code, io.stdout, io.stderr], error).toEqual([1, SHOWN.D5, lines]);
      const now = await snapshotTree(root);
      expect(now["upstairs/decisions.md"], error).toBe(before["upstairs/decisions.md"]);
      expect(now[".upstairs/undo.json"], error).toBeUndefined();
    }
  });

  it("says that it cannot tell when the answer is lost, and a sync shows it", async () => {
    server.dropSettleAnswerNext();
    const { code, io } = await decide(["D5", "--confirm"]);
    expect([code, io.stderr]).toEqual([1, [copy.decide.noAnswer("D5", "buildupstairs.com")]]);
    const again = await decide(["D5", "--confirm"]);
    expect(again.io.stderr).toEqual([copy.decide.confirmedAlready("D5", "D7")]);
    expect((await log(root)).filter((d) => d.text === REPORT.text)).toHaveLength(1);
  });

  it("desk undo takes each back on the Desk and in the files, once", async () => {
    for (const args of [
      ["D3", "--confirm"],
      ["D5", "--confirm"],
      ["D5", "--discard"],
    ]) {
      const before = await log(root);
      const agents = await readFile(join(root, "AGENTS.md"), "utf8");
      expect((await decide(args)).code).toBe(0);
      const { code, io } = await undo();
      expect([code, io.stderr], args.join(" ")).toEqual([0, []]);
      expect(io.stdout).toEqual([copy.decide.waitsAgain(args[0] ?? "")]);
      expect(await log(root)).toEqual(before);
      expect(onDesk()).toEqual(before);
      expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(agents);
      expect((await undo()).io.stderr).toEqual([copy.desk.nothingToUndo]);
    }
  });

  it("the undo changes nothing when the Desk refuses, and works later where it can", async () => {
    await decide(["D5", "--confirm"]);
    const after = await log(root);
    for (const [status, error, line] of [
      [410, "undo_expired", copy.decide.undoTooLate("D5")],
      [404, "event_not_found", copy.decide.noAnswerThere("D5")],
      [500, "failed", copy.desk.undoFailed("buildupstairs.com")],
      [429, "too_many", copy.sync.tooMany],
      [401, "unauthorized", copy.sync.unauthorized("buildupstairs.com")],
    ] as const) {
      server.answerSettleNext(status, { error });
      const { code, io } = await undo();
      expect([code, io.stderr], error).toEqual([1, [line]]);
      expect(await log(root)).toEqual(after);
    }
    const out = await undo({ env: { XDG_CONFIG_HOME: await dir() } });
    expect(out.io.stderr).toEqual([copy.sync.signedOut("buildupstairs.com")]);
    expect((await undo()).code).toBe(0);
  });

  it("the undo whose answer was lost is settled by one sync", async () => {
    await decide(["D5", "--confirm"]);
    server.dropSettleAnswerNext();
    expect((await undo()).io.stderr).toEqual([copy.desk.undoFailed("buildupstairs.com")]);
    const { code, io } = await undo();
    expect([code, io.stdout, io.stderr]).toEqual([0, [copy.decide.waitsAgain("D5")], []]);
    const back = (await log(root)).find((d) => d.id === "D5");
    expect(back && decisionStatus(back)).toBe("reported");
    expect((await undo()).io.stderr).toEqual([copy.desk.nothingToUndo]);
  });

  it("an answer that no longer can be undone stands", async () => {
    await decide(["D5", "--confirm"]);
    server.answerSettleNext(409, { error: "not_undoable" });
    const { code, io } = await undo();
    expect([code, io.stderr]).toEqual([1, [copy.decide.stands("D5")]]);
    expect((await log(root)).at(-1)?.id).toBe("D7");
  });

  it("says whose folder it is when this device is signed in to another company", async () => {
    const other = { XDG_CONFIG_HOME: await dir() };
    await saveCredential(other, ORIGIN, {
      token: TOKEN.replace("dG9r", "b3Ro"),
      companyId: "11111111-8e92-43a4-aebf-3a4b5c6d7e8f",
      companyName: "Morgen Studio",
      label: "laptop",
      createdAt: NOW.toISOString(),
    });
    const { code, io } = await decide(["D5", "--confirm"], { env: other });
    expect([code, io.stderr]).toEqual([
      1,
      [copy.sync.otherCompany(undefined), copy.decide.stillWaits("D5")],
    ]);
    expect(server.requests).toEqual([]);
  });
});
