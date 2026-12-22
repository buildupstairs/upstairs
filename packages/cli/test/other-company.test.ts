import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SyncedState } from "@upstairs/core";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "../src/copy.ts";
import { loginWith } from "../src/commands/login.ts";
import { logoutWith } from "../src/commands/logout.ts";
import { credentialsPath, readCredentials, saveCredential, signIns } from "../src/credentials.ts";
import { run } from "../src/main.ts";
import { syncOnce } from "../src/sync/mcp-sync.ts";
import { makeIo, snapshotTree, tempDir, tempRepo, type TestIo } from "./helpers.ts";
import { COMPANY, fakeSync, ORIGIN, TOKEN, type FakeSync } from "./sync-server.ts";

// Two companies on one computer (plan to 2027-01-19, row 5): a folder syncs only with the company
// it was synced with, and a folder that was never synced only with a company of its name. The
// device can be signed in to both, and each folder uses its own; nothing of one company reaches
// the other, whichever command syncs.

const LUMEN = join(import.meta.dirname, "../../core/test/fixtures/lumen/upstairs");
const OTHER = "11111111-2222-4333-8444-555555555555";
const OTHER_TOKEN = "h".repeat(43);
const NOW = new Date("2026-11-11T09:30:00Z");

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

type Who = "Lumen" | "Harbor";
type World = {
  root: string;
  /** Signs this device in to exactly these companies, the last one last. */
  signIn: (...who: Who[]) => Promise<void>;
  io: (...desks: FakeSync[]) => TestIo;
};

/** Harbor's Desk: `state` under Harbor's name, or empty. */
const harborDesk = (state?: SyncedState): FakeSync => {
  const own = structuredClone(state);
  if (own?.company !== undefined) own.company.name = "Harbor";
  return fakeSync(own, { company: OTHER, token: OTHER_TOKEN, revision: 7 });
};

/** Lumen's folder in a project of its own, on a computer with its own config folder. */
async function world(config?: string): Promise<World> {
  const root = await tempRepo();
  const home = config ?? (await tempDir());
  dirs.push(root, home);
  await cp(LUMEN, join(root, "upstairs"), { recursive: true });
  const env = { XDG_CONFIG_HOME: home };
  return {
    root,
    async signIn(...who) {
      await rm(credentialsPath(env), { force: true });
      for (const name of who) {
        await saveCredential(env, ORIGIN, {
          token: name === "Lumen" ? TOKEN : OTHER_TOKEN,
          companyId: name === "Lumen" ? COMPANY : OTHER,
          // What the web app calls every new account's company until its first import.
          companyName: "My company",
          label: "laptop",
          createdAt: NOW.toISOString(),
        });
      }
    },
    // One server with both companies: the token says whose Desk answers.
    io: (...desks) =>
      makeIo(root, {
        env,
        now: () => NOW,
        fetch: (input, init) => {
          const token = new Headers(init?.headers).get("authorization");
          const desk = desks.find((d) => `Bearer ${d.token}` === token);
          if (desk === undefined) throw new Error("a request for a company that is not here");
          return desk.fetch(input, init);
        },
      }),
  };
}

/** Lumen's folder after its first sync, and Lumen's Desk. */
async function synced(): Promise<{ w: World; lumen: FakeSync }> {
  const w = await world();
  await w.signIn("Lumen");
  const lumen = fakeSync();
  expect(await run(["sync"], w.io(lumen))).toBe(0);
  return { w, lumen };
}

/** Runs `work` and checks that the folder and both Desks stay as they are, with no request. */
async function changesNothing(
  w: World,
  desks: FakeSync[],
  work: () => Promise<unknown>,
  gets = 0,
): Promise<void> {
  const before = await snapshotTree(w.root);
  const held = desks.map((d) => d.state());
  const asked = desks.reduce((n, d) => n + d.requests.length, 0);
  await work();
  expect(await snapshotTree(w.root)).toEqual(before);
  expect(desks.map((d) => d.state())).toEqual(held);
  expect(desks.reduce((n, d) => n + d.requests.length, 0) - asked).toBe(gets);
}

describe("a folder of a company this device is not signed in to", () => {
  it("does not sync, asks nothing of the server and says how to go on", async () => {
    const { w, lumen } = await synced();
    const harbor = harborDesk(lumen.state());
    await w.signIn("Harbor");
    const io = w.io(lumen, harbor);
    await changesNothing(w, [lumen, harbor], async () => expect(await run(["sync"], io)).toBe(1));
    expect(io.stderr).toEqual([copy.sync.otherCompany(undefined)]);
  });

  it("is not imported into the other company's empty Desk", async () => {
    const { w } = await synced();
    const harbor = harborDesk();
    await w.signIn("Harbor");
    await changesNothing(w, [harbor], async () =>
      expect(await run(["sync"], w.io(harbor))).toBe(1),
    );
  });

  it("holds for upstairs mcp and for the sync after a write, as one line", async () => {
    const { w, lumen } = await synced();
    const harbor = harborDesk(lumen.state());
    await w.signIn("Harbor");
    const io = w.io(harbor);
    await changesNothing(w, [harbor], async () =>
      expect(await syncOnce(w.root, io, copy.sync.mcpFailed)).toBe(false),
    );
    expect(io.stderr).toEqual([copy.sync.mcpFailed(copy.sync.otherCompany(undefined))]);
  });

  it("holds when only an unanswered first sync names its company", async () => {
    const w = await world();
    await w.signIn("Lumen");
    const lumen = fakeSync();
    lumen.dropAnswerNext();
    expect(await run(["sync"], w.io(lumen))).toBe(1);
    const harbor = harborDesk(lumen.state());
    await w.signIn("Harbor");
    await changesNothing(w, [harbor], async () =>
      expect(await run(["sync"], w.io(harbor))).toBe(1),
    );
    // Back with its own company, the unanswered sync is finished.
    await w.signIn("Lumen");
    expect(await run(["sync"], w.io(lumen))).toBe(0);
  });

  it("does not undo a choice on the other company's Desk", async () => {
    const w = await world();
    await w.signIn("Lumen");
    const path = join(w.root, "upstairs/desk.md");
    const card = `## G08 · 2026-11-08 · decision
status: open
source: mcp

**Which channel first?**

Options:
1. Blog: two posts.
2. Calls: five founders.
`;
    await writeFile(path, (await readFile(path, "utf8")).replace("# Desk\n", `# Desk\n\n${card}`));
    const lumen = fakeSync();
    expect(await run(["sync"], w.io(lumen))).toBe(0);
    expect(await run(["desk", "choose", "G08", "1"], w.io(lumen))).toBe(0);
    // Harbor's Desk holds a card with the same code and a choice on it.
    const harbor = harborDesk(lumen.state());
    await w.signIn("Harbor");
    let io = w.io(harbor);
    const undo = async (): Promise<unknown> => expect(await run(["desk", "undo"], io)).toBe(1);
    await changesNothing(w, [harbor], undo);
    expect(io.stderr).toEqual([copy.sync.otherCompany(undefined)]);
    await writeFile(join(w.root, ".upstairs/sync.json"), "{");
    io = w.io(harbor);
    await changesNothing(w, [harbor], undo);
    expect(io.stderr).toEqual([copy.sync.ownerUnknown]);
  });

  it.each(["missing", "broken"])("holds when sync.json is %s: it is no new folder", async (how) => {
    const { w } = await synced();
    await w.signIn("Harbor");
    const file = join(w.root, ".upstairs/sync.json");
    if (how === "missing") await rm(file);
    else await writeFile(file, "{");
    const harbor = harborDesk();
    const io = w.io(harbor);
    await changesNothing(w, [harbor], async () => expect(await run(["sync"], io)).toBe(1));
    expect(io.stderr).toEqual([copy.sync.ownerUnknown]);
  });

  it("names the server when the folder syncs with another one", async () => {
    const { w } = await synced();
    const file = join(w.root, ".upstairs/sync.json");
    await writeFile(file, (await readFile(file, "utf8")).replace(ORIGIN, "http://localhost:3000"));
    await w.signIn("Harbor");
    const harbor = harborDesk();
    const io = w.io(harbor);
    await changesNothing(w, [harbor], async () => expect(await run(["sync"], io)).toBe(1));
    expect(io.stderr).toEqual([copy.sync.otherServer("localhost:3000", "buildupstairs.com")]);
  });

  it("believes the server over the credentials file about whose token it is", async () => {
    const { w, lumen } = await synced();
    // The token kept for Lumen opens Harbor's Desk.
    const wrong = fakeSync(harborDesk(lumen.state()).state(), { company: OTHER });
    await changesNothing(
      w,
      [wrong],
      async () => expect(await run(["sync"], w.io(wrong))).toBe(1),
      1,
    );
  });
});

describe("two companies side by side", () => {
  it("each folder syncs with its own company, without signing out and in", async () => {
    const config = await tempDir();
    const a = await world(config);
    const b = await world(config);
    const company = join(b.root, "upstairs/company.md");
    await writeFile(
      company,
      (await readFile(company, "utf8")).replace("name: Lumen", "name: Harbor"),
    );
    const lumen = fakeSync();
    const harbor = harborDesk();
    await a.signIn("Lumen");
    expect(await run(["sync"], a.io(lumen, harbor))).toBe(0);
    await a.signIn("Lumen", "Harbor");
    expect(await run(["sync"], b.io(lumen, harbor))).toBe(0);
    expect(lumen.state().company?.name).toBe("Lumen");
    expect(harbor.state().company?.name).toBe("Harbor");

    // A change in each folder, synced by the tool's server, reaches its own Desk only.
    for (const [w, line] of [
      [a, "Only Lumen."],
      [b, "Only Harbor."],
    ] as const) {
      const facts = join(w.root, "upstairs/memory/customers.md");
      await writeFile(facts, `${(await readFile(facts, "utf8")).trimEnd()}\n- ${line}\n`);
      expect(await syncOnce(w.root, w.io(lumen, harbor), copy.sync.mcpFailed)).toBe(true);
    }
    expect(JSON.stringify(lumen.state())).toContain("Only Lumen.");
    expect(JSON.stringify(lumen.state())).not.toContain("Only Harbor.");
    expect(JSON.stringify(harbor.state())).toContain("Only Harbor.");
    expect(JSON.stringify(harbor.state())).not.toContain("Only Lumen.");
  });

  /** The device flow, allowed at once for `who`. */
  function flow(who: Who): { fetch: typeof fetch; revoked: string[] } {
    const revoked: string[] = [];
    const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200 });
    return {
      revoked,
      fetch: async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (init?.method === "DELETE") {
          revoked.push(new Headers(init.headers).get("authorization") ?? "");
          return new Response(null, { status: 204 });
        }
        if (url.endsWith("/api/cli/device")) {
          const code = { device_code: "d".repeat(43), user_code: "WDJB-MJHT" };
          return json({ ...code, expires_in: 600, interval: 5 });
        }
        const company = { id: who === "Lumen" ? COMPANY : OTHER, name: who };
        return json({
          status: "allowed",
          token: (who === "Lumen" ? "n" : "h").repeat(43),
          company,
        });
      },
    };
  }
  const deps = { sleep: async () => undefined, hostname: () => "laptop" };
  const kept = async (io: TestIo): Promise<string[]> => {
    const read = await readCredentials(io.env);
    if (!read.ok) throw new Error(read.reason);
    return signIns(read, ORIGIN).map((c) => (c.companyId === COMPANY ? "Lumen" : "Harbor"));
  };
  const withFlow = (w: World, who: Who): { io: TestIo; revoked: string[] } => {
    const { fetch, revoked } = flow(who);
    return { io: { ...w.io(), fetch }, revoked };
  };

  it("login signs in once more in a folder of another company, and keeps the other sign-in", async () => {
    const { w } = await synced();
    await w.signIn("Harbor");
    const { io } = withFlow(w, "Lumen");
    expect(await loginWith([], io, deps)).toBe(0);
    expect(io.stdout[0]).toBe(copy.login.forThisFolder);
    expect(await kept(io)).toEqual(["Lumen", "Harbor"]);
  });

  it("login asks nothing in a folder that was never synced: it cannot know whose it is", async () => {
    const w = await world();
    await w.signIn("Harbor");
    const { io } = withFlow(w, "Lumen");
    expect(await loginWith([], io, deps)).toBe(0);
    expect(io.stdout).toEqual([copy.login.already("buildupstairs.com")]);
    expect(await kept(io)).toEqual(["Harbor"]);
  });

  it("login says so when the browser allowed the wrong company, so a sync after && stops", async () => {
    const { w } = await synced();
    await w.signIn("Harbor");
    const { io } = withFlow(w, "Harbor");
    expect(await loginWith([], io, deps)).toBe(1);
    expect(io.stderr).toEqual([copy.sync.otherCompany(undefined)]);
  });

  it("login --another signs in anywhere, and a company's older token stops working", async () => {
    const { w } = await synced();
    const { io, revoked } = withFlow(w, "Lumen");
    expect(await loginWith([], io, deps)).toBe(0);
    expect(io.stdout).toEqual([copy.login.already("buildupstairs.com")]);
    expect(await loginWith(["--another"], io, deps)).toBe(0);
    expect(await kept(io)).toEqual(["Lumen"]);
    expect(revoked).toEqual([`Bearer ${TOKEN}`]);
  });

  it("login names the devices page when the replaced token could not be revoked", async () => {
    const { w } = await synced();
    const { io } = withFlow(w, "Lumen");
    const answer = io.fetch;
    const offline: TestIo = {
      ...io,
      fetch: async (input, init) => {
        if (init?.method === "DELETE") throw new TypeError("fetch failed");
        return answer(input, init);
      },
    };
    expect(await loginWith(["--another"], offline, deps)).toBe(0);
    expect(io.stderr).toEqual([
      copy.logout.serverCopyStays("buildupstairs.com", `${ORIGIN}/v2/settings/devices`),
    ]);
  });

  it("logout signs out the folder's company; elsewhere it asks, or --all signs out both", async () => {
    const { w } = await synced();
    await w.signIn("Lumen", "Harbor");
    const { io, revoked } = withFlow(w, "Lumen");
    expect(await logoutWith([], io)).toBe(0);
    expect(revoked).toEqual([`Bearer ${TOKEN}`]);
    expect(await kept(io)).toEqual(["Harbor"]);

    await w.signIn("Lumen", "Harbor");
    const elsewhere = await tempDir();
    dirs.push(elsewhere);
    const away = { ...io, cwd: elsewhere, stderr: io.stderr };
    expect(await logoutWith([], away)).toBe(2);
    expect(io.stderr.at(-1)).toBe(copy.logout.which("buildupstairs.com", 2));
    expect(await kept(io)).toHaveLength(2);
    expect(await logoutWith(["--all"], away)).toBe(0);
    expect(await kept(io)).toEqual([]);
  });
});

describe("a folder that was never synced", () => {
  it("does not join a Desk with another company's name", async () => {
    const { lumen } = await synced();
    const harbor = harborDesk(lumen.state());
    const w = await world();
    await w.signIn("Harbor");
    const io = w.io(harbor);
    await changesNothing(w, [harbor], async () => expect(await run(["sync"], io)).toBe(1), 1);
    expect(io.stderr).toEqual([copy.sync.otherName("Lumen", "Harbor")]);
  });

  it("joins its own company's Desk, whatever the name's case and spaces", async () => {
    const { lumen } = await synced();
    lumen.desk((s) => {
      if (s.company !== undefined) s.company.name = "  LUMEN ";
    });
    const w = await world();
    // The last sign-in is the other company's, with an empty Desk or a filled one.
    await w.signIn("Lumen", "Harbor");
    for (const harbor of [harborDesk(), harborDesk(lumen.state())]) {
      await rm(join(w.root, ".upstairs"), { recursive: true, force: true });
      const held = harbor.state();
      expect(await run(["sync"], w.io(lumen, harbor))).toBe(0);
      expect(harbor.state()).toEqual(held);
      expect(harbor.pushes()).toEqual([]);
    }
  });

  it("does not guess between two empty Desks, nor when one Desk does not answer", async () => {
    const w = await world();
    await w.signIn("Lumen", "Harbor");
    const [lumen, harbor] = [fakeSync(), harborDesk()];
    let io = w.io(lumen, harbor);
    await changesNothing(
      w,
      [lumen, harbor],
      async () => expect(await run(["sync"], io)).toBe(1),
      2,
    );
    expect(io.stderr).toEqual([copy.sync.whichCompany(2)]);
    lumen.offline.get = true;
    io = w.io(lumen, harbor);
    await changesNothing(
      w,
      [lumen, harbor],
      async () => expect(await run(["sync"], io)).toBe(1),
      2,
    );
    expect(io.stderr).toEqual([copy.sync.offline("buildupstairs.com")]);
  });

  it("does not join without company.md, or a Desk without a name", async () => {
    const { lumen } = await synced();
    const w = await world();
    await w.signIn("Harbor");
    const harbor = harborDesk(lumen.state());
    const company = join(w.root, "upstairs/company.md");
    const text = await readFile(company, "utf8");
    await rm(company);
    const alone = w.io(harbor);
    await changesNothing(w, [harbor], async () => expect(await run(["sync"], alone)).toBe(1), 1);
    expect(alone.stderr).toEqual([copy.sync.noFileName]);
    await writeFile(company, text);
    const { company: _name, ...rest } = lumen.state();
    const nameless = harborDesk(rest);
    const io = w.io(nameless);
    await changesNothing(w, [nameless], async () => expect(await run(["sync"], io)).toBe(1), 1);
    expect(io.stderr).toEqual([copy.sync.noDeskName]);
  });

  it("receives its Desk's files when it holds nothing yet", async () => {
    const { lumen } = await synced();
    const w = await world();
    await rm(join(w.root, "upstairs"), { recursive: true });
    await mkdir(join(w.root, "upstairs"));
    await w.signIn("Lumen");
    expect(await run(["sync"], w.io(lumen))).toBe(0);
    expect(await readFile(join(w.root, "upstairs/company.md"), "utf8")).toContain("name: Lumen");
  });

  it("does not guess when company.md is broken", async () => {
    const { lumen } = await synced();
    const harbor = harborDesk(lumen.state());
    const w = await world();
    await w.signIn("Harbor");
    const path = join(w.root, "upstairs/company.md");
    await writeFile(path, (await readFile(path, "utf8")).replace("name: Lumen", "name:"));
    const io = w.io(harbor);
    await changesNothing(w, [harbor], async () => expect(await run(["sync"], io)).toBe(1), 1);
    expect(io.stderr.join("\n")).toContain("upstairs/company.md");
  });

  it.each(["a filled", "an empty"])(
    "is connected to %s Desk only by npx upstairs sync, never by upstairs mcp",
    async (desk) => {
      const { lumen: filled } = await synced();
      const lumen = desk === "an empty" ? fakeSync() : filled;
      const w = await world();
      await w.signIn("Lumen");
      const io = w.io(lumen);
      await changesNothing(w, [lumen], async () =>
        expect(await syncOnce(w.root, io, copy.sync.mcpFailed)).toBe(false),
      );
      expect(io.stderr).toEqual([copy.sync.mcpFailed(copy.sync.neverSynced)]);
      expect(await run(["sync"], w.io(lumen))).toBe(0);
      expect(await syncOnce(w.root, w.io(lumen), copy.sync.mcpFailed)).toBe(true);
    },
  );

  it("a second company's new project does not fill with the first one's files", async () => {
    const { lumen } = await synced();
    const w = await world();
    await rm(join(w.root, "upstairs"), { recursive: true });
    await w.signIn("Lumen");
    expect(await run(["init"], w.io(lumen))).toBe(0);
    await changesNothing(w, [lumen], async () =>
      expect(await syncOnce(w.root, w.io(lumen), copy.sync.mcpFailed)).toBe(false),
    );
  });
});
